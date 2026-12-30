import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, MessageSquare, RefreshCw, Save } from 'lucide-react';
import type {
  AcademicClass,
  AcademicSection,
  AttendancePersonType,
  AttendanceStudioSettings,
  Institution,
  MessageQueueRecord,
  StaffMember,
  Student,
} from '../../../types';
import {
  buildMonthlyRegisterReport,
  saveAttendanceStudioSettings,
  type MonthlyRegisterRow,
} from '../../../services/attendance/attendanceStudioService';
import {
  exportAttendanceExcel,
  exportAttendanceMonthlyPdf,
  exportAttendanceSummaryPdf,
} from '../../../services/attendance/attendancePdfExporter';
import { getAttendanceSmsOutbox } from '../../../services/attendance/attendanceSmsService';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { toast } from '../../../utils/toast';

interface AttendanceReportsTabProps {
  isBn: boolean;
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  sections: AcademicSection[];
  settings: AttendanceStudioSettings;
  canManageDevices: boolean;
  onRefreshSettings: () => Promise<void>;
}

type ReportType =
  | 'monthly_register'
  | 'class_summary'
  | 'irregular_absence'
  | 'stipend_attendance'
  | 'staff_punctuality'
  | 'sms_outbox';

export const AttendanceReportsTab: React.FC<AttendanceReportsTabProps> = ({
  isBn,
  institution,
  students,
  staff,
  classes,
  sections,
  settings,
  canManageDevices,
  onRefreshSettings,
}) => {
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  const [reportType, setReportType] = useState<ReportType>('monthly_register');
  const [personType, setPersonType] = useState<AttendancePersonType>('student');
  const [yearMonth, setYearMonth] = useState(new Date().toISOString().slice(0, 7));
  const [classId, setClassId] = useState<string>('all');
  const [sectionId, setSectionId] = useState<string>('all');
  const [minAbsences, setMinAbsences] = useState<number>(3);
  const [loading, setLoading] = useState(false);

  const [rows, setRows] = useState<MonthlyRegisterRow[]>([]);
  const [daysInMonth, setDaysInMonth] = useState(30);
  const [totalWorkingDays, setTotalWorkingDays] = useState(0);
  const [stipendThreshold, setStipendThreshold] = useState<number | null>(settings.stipendMinAttendancePct);
  const [smsOutbox, setSmsOutbox] = useState<MessageQueueRecord[]>([]);

  // SMS Settings Local State (strictly OFF by default)
  const [smsEnabled, setSmsEnabled] = useState(settings.smsEnabled);
  const [smsProviderType, setSmsProviderType] = useState(settings.smsProviderType);
  const [smsEndpointUrl, setSmsEndpointUrl] = useState(settings.smsEndpointUrl || '');
  const [smsSenderId, setSmsSenderId] = useState(settings.smsSenderId || '');
  const [smsTriggerOnIn, setSmsTriggerOnIn] = useState(settings.smsTriggerOnIn);
  const [smsTriggerOnOut, setSmsTriggerOnOut] = useState(settings.smsTriggerOnOut);

  const loadReport = async () => {
    setLoading(true);
    try {
      if (reportType === 'sms_outbox') {
        setSmsOutbox(await getAttendanceSmsOutbox(100));
        return;
      }
      const targetType: AttendancePersonType =
        reportType === 'staff_punctuality'
          ? 'staff'
          : reportType === 'class_summary' || reportType === 'stipend_attendance'
          ? 'student'
          : personType;
      const res = await buildMonthlyRegisterReport({
        personType: targetType,
        yearMonth,
        students,
        staff,
        classId,
        sectionId,
      });
      setRows(res.rows);
      setDaysInMonth(res.daysInMonth);
      setTotalWorkingDays(res.totalWorkingDays);
      setStipendThreshold(res.stipendThreshold);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate report');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport();
  }, [reportType, personType, yearMonth, classId, sectionId]);

  const classSummaryRows = useMemo(() => {
    if (reportType !== 'class_summary') return [];
    const stuClassMap = new Map(students.map((s) => [s.id, s.classId]));
    const byClass = new Map<string, { count: number; presentSum: number; workingSum: number; absentSum: number; unmarkedSum: number }>();
    for (const r of rows) {
      const cid = stuClassMap.get(r.personId) || 'unassigned';
      const cur = byClass.get(cid) || { count: 0, presentSum: 0, workingSum: 0, absentSum: 0, unmarkedSum: 0 };
      cur.count++;
      cur.presentSum += r.presentDays;
      cur.workingSum += r.workingDays;
      cur.absentSum += r.absentDays;
      cur.unmarkedSum += r.unmarkedDays;
      byClass.set(cid, cur);
    }
    const orderedClasses = [...classes].sort((a, b) => {
      const ca = Number((a as any).code || (a as any).serial || 999);
      const cb = Number((b as any).code || (b as any).serial || 999);
      if (ca !== cb) return ca - cb;
      return (a.name || '').localeCompare(b.name || '');
    });
    const classOrder = new Map(orderedClasses.map((c, i) => [c.id, i]));
    return Array.from(byClass.entries())
      .map(([cid, stats]) => {
        const cls = classes.find((c) => c.id === cid);
        const avgPct = stats.workingSum > 0 ? Math.round((stats.presentSum / stats.workingSum) * 1000) / 10 : 0;
        return {
          classId: cid,
          order: classOrder.get(cid) ?? 999,
          className: cls ? (isBn ? cls.nameBn || cls.name : cls.name) : cid,
          students: stats.count,
          presentDays: stats.presentSum,
          absentDays: stats.absentSum,
          unmarkedDays: stats.unmarkedSum,
          avgPct,
        };
      })
      .sort((a, b) => a.order - b.order || a.className.localeCompare(b.className));
  }, [reportType, rows, students, classes, isBn]);

  const irregularRows = useMemo(
    () => rows.filter((r) => r.absentDays >= minAbsences),
    [rows, minAbsences]
  );

  const stipendStatusLabel = (st: MonthlyRegisterRow['stipendStatus']) => {
    if (st === 'eligible') return isBn ? 'যোগ্য' : 'Eligible';
    if (st === 'incomplete') return isBn ? 'অসম্পূর্ণ তথ্য' : 'Incomplete';
    if (st === 'below_threshold') return isBn ? 'কম' : 'Below Threshold';
    return isBn ? 'নির্ধারিত নয়' : 'Not Configured';
  };

  const handleExportPdf = async () => {
    if (reportType === 'monthly_register') {
      await exportAttendanceMonthlyPdf({
        institution,
        staff,
        isBn,
        yearMonth,
        title:
          personType === 'student'
            ? isBn ? 'মাসিক শিক্ষার্থী হাজিরা রেজিস্টার (১–৩১)' : 'Monthly Student Attendance Register (1–31)'
            : isBn ? 'মাসিক শিক্ষক ও কর্মচারী হাজিরা রেজিস্টার (১–৩১)' : 'Monthly Staff Attendance Register (1–31)',
        subtitle: isBn ? `কার্যদিবস: ${fmt(totalWorkingDays)} দিন` : `Applicable Working Days: ${totalWorkingDays}`,
        rows,
        daysInMonth,
        filename: `attendance-register-${personType}-${yearMonth}.pdf`,
      });
      return;
    }

    if (reportType === 'class_summary') {
      await exportAttendanceSummaryPdf({
        institution,
        staff,
        isBn,
        title: isBn ? 'শ্রেণিভিত্তিক মাসিক হাজিরা সারসংক্ষেপ' : 'Class-wise Monthly Attendance Summary',
        subtitle: isBn ? `মাস: ${fmt(yearMonth)}` : `Month: ${yearMonth}`,
        columns: [
          { header: isBn ? 'শ্রেণি' : 'Class', width: '160px', align: 'left' },
          { header: isBn ? 'শিক্ষার্থী' : 'Students', width: '70px', align: 'center' },
          { header: isBn ? 'উপস্থিত দিন' : 'Present Days', width: '85px', align: 'center' },
          { header: isBn ? 'অনুপস্থিত দিন' : 'Absent Days', width: '85px', align: 'center' },
          { header: isBn ? 'অচিহ্নিত' : 'Unmarked', width: '75px', align: 'center' },
          { header: isBn ? 'গড় উপস্থিতি %' : 'Avg %', width: '80px', align: 'right' },
        ],
        rows: classSummaryRows.map((c) => [
          c.className,
          fmt(c.students),
          fmt(c.presentDays),
          fmt(c.absentDays),
          fmt(c.unmarkedDays),
          `${fmt(c.avgPct)}%`,
        ]),
        filename: `class-attendance-summary-${yearMonth}.pdf`,
      });
      return;
    }

    const displayRows = reportType === 'irregular_absence' ? irregularRows : rows;
    const baseCols = [
      { header: isBn ? 'রোল/আইডি' : 'Roll/ID', width: '70px', align: 'center' as const },
      { header: isBn ? 'নাম' : 'Name', width: '160px', align: 'left' as const },
      { header: isBn ? 'কার্য.' : 'Work', width: '50px', align: 'center' as const },
      { header: isBn ? 'উপ.' : 'P', width: '48px', align: 'center' as const },
      { header: isBn ? 'বিলম্ব' : 'L', width: '48px', align: 'center' as const },
      { header: isBn ? 'অনু.' : 'A', width: '48px', align: 'center' as const },
      { header: isBn ? 'ছুটি' : 'LV', width: '48px', align: 'center' as const },
      { header: isBn ? 'অচিহ্নিত' : 'Unm.', width: '52px', align: 'center' as const },
      { header: '%', width: '55px', align: 'right' as const },
    ];
    if (reportType === 'irregular_absence') {
      baseCols.push({ header: isBn ? 'টানা অনু.' : 'Streak', width: '60px', align: 'center' as const });
    }
    if (reportType === 'stipend_attendance') {
      baseCols.push({ header: isBn ? 'যোগ্যতা' : 'Status', width: '85px', align: 'center' as const });
    }

    await exportAttendanceSummaryPdf({
      institution,
      staff,
      isBn,
      title:
        reportType === 'irregular_absence'
          ? isBn ? 'অনিয়মিত / দীর্ঘ অনুপস্থিতি প্রতিবেদন' : 'Irregular / Long Absence Report'
          : reportType === 'stipend_attendance'
          ? isBn ? 'উপবৃত্তি হাজিরা যোগ্যতা প্রতিবেদন' : 'Stipend Attendance Eligibility Report'
          : isBn ? 'শিক্ষক ও কর্মচারী সময়ানুবর্তিতা ও ছুটি প্রতিবেদন' : 'Staff Punctuality & Leave Summary',
      subtitle:
        reportType === 'stipend_attendance' && stipendThreshold !== null
          ? isBn
            ? `মাস: ${fmt(yearMonth)} • কার্যদিবস: ${fmt(totalWorkingDays)} • ন্যূনতম শর্ত: ${fmt(stipendThreshold)}%`
            : `Month: ${yearMonth} • Working Days: ${totalWorkingDays} • Threshold: ${stipendThreshold}%`
          : isBn
          ? `মাস: ${fmt(yearMonth)} • কার্যদিবস: ${fmt(totalWorkingDays)}`
          : `Month: ${yearMonth} • Working Days: ${totalWorkingDays}`,
      columns: baseCols,
      rows: displayRows.map((r) => {
        const line: (string | number)[] = [
          fmt(r.code),
          r.name,
          fmt(r.workingDays),
          fmt(r.presentDays),
          fmt(r.lateDays),
          fmt(r.absentDays),
          fmt(r.leaveDays),
          fmt(r.unmarkedDays),
          `${fmt(r.percentage)}%`,
        ];
        if (reportType === 'irregular_absence') line.push(fmt(r.consecutiveAbsences));
        if (reportType === 'stipend_attendance') line.push(stipendStatusLabel(r.stipendStatus));
        return line;
      }),
      filename: `attendance-${reportType}-${yearMonth}.pdf`,
    });
  };

  const handleExportExcel = async () => {
    if (reportType === 'class_summary') {
      await exportAttendanceExcel({
        filename: `class-attendance-summary-${yearMonth}.xlsx`,
        sheetName: 'ClassSummary',
        rows: classSummaryRows.map((c) => ({
          Class: c.className,
          Students: c.students,
          PresentDays: c.presentDays,
          AbsentDays: c.absentDays,
          UnmarkedDays: c.unmarkedDays,
          AveragePercentage: `${c.avgPct}%`,
        })),
      });
      return;
    }

    if (reportType === 'monthly_register') {
      await exportAttendanceExcel({
        filename: `attendance-register-${personType}-${yearMonth}.xlsx`,
        sheetName: 'MonthlyRegister',
        rows: rows.map((r) => {
          const obj: Record<string, string | number> = {
            Code: r.code,
            Name: r.name,
          };
          for (let d = 1; d <= daysInMonth; d++) {
            obj[`D${String(d).padStart(2, '0')}`] = r.days[d] || '';
          }
          obj.WorkingDays = r.workingDays;
          obj.Present = r.presentDays;
          obj.Late = r.lateDays;
          obj.Absent = r.absentDays;
          obj.Leave = r.leaveDays;
          obj.Unmarked = r.unmarkedDays;
          obj.Percentage = `${r.percentage}%`;
          return obj;
        }),
      });
      return;
    }

    const displayRows = reportType === 'irregular_absence' ? irregularRows : rows;
    await exportAttendanceExcel({
      filename: `attendance-${reportType}-${yearMonth}.xlsx`,
      sheetName: 'AttendanceReport',
      rows: displayRows.map((r) => {
        const obj: Record<string, string | number> = {
          Code: r.code,
          Name: r.name,
          WorkingDays: r.workingDays,
          Present: r.presentDays,
          Late: r.lateDays,
          Absent: r.absentDays,
          Leave: r.leaveDays,
          Unmarked: r.unmarkedDays,
          Percentage: `${r.percentage}%`,
        };
        if (reportType === 'irregular_absence') {
          obj.ConsecutiveAbsences = r.consecutiveAbsences;
        }
        if (reportType === 'stipend_attendance') {
          obj.ThresholdPct = stipendThreshold ?? 'Not Configured';
          obj.Eligibility = stipendStatusLabel(r.stipendStatus);
        }
        return obj;
      }),
    });
  };

  const handleSaveSmsSettings = async () => {
    try {
      await saveAttendanceStudioSettings({
        smsEnabled,
        smsProviderType,
        smsEndpointUrl: smsEndpointUrl.trim() || undefined,
        smsSenderId: smsSenderId.trim() || undefined,
        smsTriggerOnIn,
        smsTriggerOnOut,
      });
      await onRefreshSettings();
      toast.success(isBn ? 'SMS আউটবক্স সেটিংস সংরক্ষিত হয়েছে।' : 'SMS outbox settings saved.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save SMS settings');
    }
  };

  return (
    <div className="space-y-4">
      {/* Report Type Selector */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'monthly_register', bn: 'মাসিক রেজিস্টার (১–৩১)', en: 'Monthly 1–31 Register' },
          { id: 'class_summary', bn: 'শ্রেণিভিত্তিক সারসংক্ষেপ', en: 'Class Summary' },
          { id: 'irregular_absence', bn: 'দীর্ঘ অনুপস্থিতি', en: 'Irregular Absence' },
          { id: 'stipend_attendance', bn: 'উপবৃত্তি হাজিরা', en: 'Stipend Attendance' },
          { id: 'staff_punctuality', bn: 'স্টাফ সময়ানুবর্তিতা ও ছুটি', en: 'Staff Punctuality' },
          { id: 'sms_outbox', bn: 'অভিভাবক SMS আউটবক্স', en: 'Guardian SMS Outbox' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setReportType(t.id as ReportType)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg border ${
              reportType === t.id
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {isBn ? t.bn : t.en}
          </button>
        ))}
      </div>

      {reportType === 'sms_outbox' ? (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-slate-600" />
                <h4 className="text-sm font-semibold text-slate-900">
                  {isBn ? 'অভিভাবক SMS আউটবক্স (ডিফল্ট: বন্ধ)' : 'Guardian SMS Outbox (Default: OFF)'}
                </h4>
              </div>
              <span className={`px-2.5 py-0.5 text-xs font-semibold rounded-full ${smsEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                {smsEnabled ? (isBn ? 'সক্রিয়' : 'Enabled') : isBn ? 'বন্ধ (OFF)' : 'Disabled (OFF)'}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              {isBn
                ? 'হাজিরা সফলভাবে ডাটাবেজে সংরক্ষিত হওয়ার পরেই কেবল আজকের লাইভ ইভেন্টের জন্য SMS কিউ হয়। পূর্বের/ঐতিহাসিক লগের জন্য কখনোই SMS পাঠানো হয় না এবং কোনো বায়োমেট্রিক তথ্য বাইরে পাঠানো হয় না।'
                : 'SMS is queued only AFTER durable attendance commit for live same-day events. Historical catch-up logs never trigger SMS, and biometric data is never transmitted externally.'}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <input type="checkbox" checked={smsEnabled} onChange={(e) => setSmsEnabled(e.target.checked)} />
                {isBn ? 'অভিভাবক SMS চালু করুন' : 'Enable Guardian SMS'}
              </label>
              <select
                value={smsProviderType}
                onChange={(e) => setSmsProviderType(e.target.value as any)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              >
                <option value="disabled">{isBn ? 'নিষ্ক্রিয় (Disabled)' : 'Disabled'}</option>
                <option value="test_stub">{isBn ? 'টেস্ট সিমুলেশন (কোনো বাস্তব SMS নয়)' : 'Test Stub (No Real SMS)'}</option>
                <option value="webhook_http">{isBn ? 'কাস্টম HTTP SMS গেটওয়ে' : 'HTTP SMS Gateway'}</option>
              </select>
              <input
                type="url"
                value={smsEndpointUrl}
                onChange={(e) => setSmsEndpointUrl(e.target.value)}
                placeholder="https://sms-gateway.example/send"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
              <input
                type="text"
                value={smsSenderId}
                onChange={(e) => setSmsSenderId(e.target.value)}
                placeholder={isBn ? 'Sender ID' : 'Sender ID'}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={smsTriggerOnIn} onChange={(e) => setSmsTriggerOnIn(e.target.checked)} />
                {isBn ? 'প্রবেশ (IN) SMS' : 'Send on IN'}
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={smsTriggerOnOut} onChange={(e) => setSmsTriggerOnOut(e.target.checked)} />
                {isBn ? 'প্রস্থান (OUT) SMS' : 'Send on OUT'}
              </label>
              {canManageDevices && (
                <button
                  type="button"
                  onClick={handleSaveSmsSettings}
                  className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800"
                >
                  <Save className="w-3.5 h-3.5" />
                  {isBn ? 'সংরক্ষণ' : 'Save SMS Config'}
                </button>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs font-semibold text-slate-700">
              {isBn ? 'আউটবক্স লগ' : 'Durable SMS Outbox'} ({fmt(smsOutbox.length)})
            </div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2">{isBn ? 'তারিখ' : 'Date'}</th>
                  <th className="px-4 py-2">{isBn ? 'নম্বর' : 'Phone'}</th>
                  <th className="px-4 py-2">{isBn ? 'বার্তা' : 'Message'}</th>
                  <th className="px-4 py-2">{isBn ? 'অবস্থা' : 'Status'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {smsOutbox.length === 0 ? (
                  <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-500">{isBn ? 'আউটবক্স খালি।' : 'Outbox is empty.'}</td></tr>
                ) : (
                  smsOutbox.map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2 font-mono">{m.attendanceDate || m.createdAt.slice(0, 10)}</td>
                      <td className="px-4 py-2 font-mono">{m.contactNumber}</td>
                      <td className="px-4 py-2 text-slate-700">{m.messageText}</td>
                      <td className="px-4 py-2 font-medium">{m.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          {/* Filters & Export Toolbar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="month"
                value={yearMonth}
                onChange={(e) => setYearMonth(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
              {(reportType === 'monthly_register' || reportType === 'irregular_absence') && (
                <select
                  value={personType}
                  onChange={(e) => setPersonType(e.target.value as AttendancePersonType)}
                  className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                >
                  <option value="student">{isBn ? 'শিক্ষার্থী' : 'Students'}</option>
                  <option value="staff">{isBn ? 'শিক্ষক ও কর্মচারী' : 'Teachers & Staff'}</option>
                </select>
              )}
              {(personType === 'student' || reportType === 'stipend_attendance') && reportType !== 'staff_punctuality' && (
                <>
                  <select value={classId} onChange={(e) => setClassId(e.target.value)} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                    <option value="all">{isBn ? 'সকল শ্রেণি' : 'All Classes'}</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>{isBn ? c.nameBn || c.name : c.name}</option>
                    ))}
                  </select>
                  <select value={sectionId} onChange={(e) => setSectionId(e.target.value)} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                    <option value="all">{isBn ? 'সকল শাখা' : 'All Sections'}</option>
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>{isBn ? s.nameBn || s.name : s.name}</option>
                    ))}
                  </select>
                </>
              )}
              {reportType === 'irregular_absence' && (
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                  {isBn ? 'ন্যূনতম অনুপস্থিতি:' : 'Min Absences:'}
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={minAbsences}
                    onChange={(e) => setMinAbsences(Math.max(1, Number(e.target.value) || 1))}
                    className="w-16 px-2 py-1 border border-slate-300 rounded-lg text-sm"
                  />
                </label>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button type="button" onClick={loadReport} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button type="button" onClick={handleExportPdf} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800">
                <Download className="w-3.5 h-3.5" />
                {isBn ? 'A4 PDF প্রিন্ট' : 'Export A4 PDF'}
              </button>
              <button type="button" onClick={handleExportExcel} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50">
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Excel
              </button>
            </div>
          </div>

          {reportType === 'stipend_attendance' && stipendThreshold === null && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900">
              {isBn
                ? 'উপবৃত্তি ন্যূনতম হাজিরা শতকরা হার এখনো নির্ধারণ করা হয়নি। "ছুটি ও সংশোধন → শিফট ও নীতিমালা" থেকে প্রতিষ্ঠানের নির্ধারিত হার সেট করুন।'
                : 'Stipend minimum attendance percentage is not configured yet. Set your applicable threshold in "Leave & Corrections → Shifts & Rules".'}
            </div>
          )}

          {/* Data Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            {reportType === 'class_summary' ? (
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">{isBn ? 'শ্রেণি' : 'Class'}</th>
                    <th className="px-4 py-2.5 text-center">{isBn ? 'শিক্ষার্থী' : 'Students'}</th>
                    <th className="px-4 py-2.5 text-center">{isBn ? 'উপস্থিত দিন' : 'Present Days'}</th>
                    <th className="px-4 py-2.5 text-center">{isBn ? 'অনুপস্থিত দিন' : 'Absent Days'}</th>
                    <th className="px-4 py-2.5 text-right">{isBn ? 'গড় উপস্থিতি %' : 'Average %'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {classSummaryRows.map((c) => (
                    <tr key={c.classId}>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{c.className}</td>
                      <td className="px-4 py-2.5 text-center">{fmt(c.students)}</td>
                      <td className="px-4 py-2.5 text-center text-emerald-700">{fmt(c.presentDays)}</td>
                      <td className="px-4 py-2.5 text-center text-rose-700">{fmt(c.absentDays)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{fmt(c.avgPct)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'রোল/আইডি' : 'Roll/ID'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'নাম' : 'Name'}</th>
                    {reportType === 'monthly_register' &&
                      Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => (
                        <th key={d} className="px-1 py-2.5 text-center font-medium w-6">{fmt(d)}</th>
                      ))}
                    <th className="px-2.5 py-2.5 text-center">{isBn ? 'কার্য.' : 'Work'}</th>
                    <th className="px-2.5 py-2.5 text-center">{isBn ? 'উপ.' : 'P'}</th>
                    <th className="px-2.5 py-2.5 text-center">{isBn ? 'বিলম্ব' : 'L'}</th>
                    <th className="px-2.5 py-2.5 text-center">{isBn ? 'অনু.' : 'A'}</th>
                    <th className="px-2.5 py-2.5 text-center">{isBn ? 'ছুটি' : 'LV'}</th>
                    <th className="px-3 py-2.5 text-right">%</th>
                    {reportType === 'stipend_attendance' && stipendThreshold !== null && (
                      <th className="px-3 py-2.5 text-center">{isBn ? 'যোগ্যতা' : 'Eligibility'}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(reportType === 'irregular_absence' ? irregularRows : rows).length === 0 ? (
                    <tr>
                      <td colSpan={40} className="px-4 py-8 text-center text-slate-500">
                        {isBn ? 'এই ফিল্টারে কোনো তথ্য পাওয়া যায়নি।' : 'No attendance data for selected filter.'}
                      </td>
                    </tr>
                  ) : (
                    (reportType === 'irregular_absence' ? irregularRows : rows).map((r) => (
                      <tr key={r.personId} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono text-slate-600">{fmt(r.code)}</td>
                        <td className="px-3 py-2 font-medium text-slate-900 whitespace-nowrap">{r.name}</td>
                        {reportType === 'monthly_register' &&
                          Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => {
                            const v = r.days[d] || '';
                            const color =
                              v === 'P' ? 'text-emerald-700' :
                              v === 'L' ? 'text-amber-700' :
                              v === 'A' ? 'text-rose-700 font-semibold' :
                              v === 'LV' ? 'text-sky-700' : 'text-slate-300';
                            return <td key={d} className={`px-1 py-2 text-center ${color}`}>{v || '·'}</td>;
                          })}
                        <td className="px-2.5 py-2 text-center text-slate-600">{fmt(r.workingDays)}</td>
                        <td className="px-2.5 py-2 text-center text-emerald-700 font-medium">{fmt(r.presentDays)}</td>
                        <td className="px-2.5 py-2 text-center text-amber-700">{fmt(r.lateDays)}</td>
                        <td className="px-2.5 py-2 text-center text-rose-700">{fmt(r.absentDays)}</td>
                        <td className="px-2.5 py-2 text-center text-sky-700">{fmt(r.leaveDays)}</td>
                        <td className="px-3 py-2 text-right font-semibold text-slate-900">{fmt(r.percentage)}%</td>
                        {reportType === 'stipend_attendance' && stipendThreshold !== null && (
                          <td className="px-3 py-2 text-center">
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${r.meetsStipendThreshold ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                              {r.meetsStipendThreshold ? (isBn ? 'যোগ্য' : 'Eligible') : isBn ? 'কম' : 'Below'}
                            </span>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
};
