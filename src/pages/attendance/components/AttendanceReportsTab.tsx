import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, MessageSquare, RefreshCw, Save } from 'lucide-react';
import type {
  AcademicClass,
  AcademicSection,
  AcademicSession,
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
  buildConsecutiveAbsenceReport,
  buildHighestAttendanceReport,
  resolveConsecutivePresetThreshold,
  type ConsecutiveAbsencePreset,
  type ConsecutiveAbsenceRow,
  type HighestAttendanceRow,
} from '../../../services/attendance/attendanceAnalyticsReportService';
import {
  exportAttendanceExcel,
  exportAttendanceMonthlyPdf,
  exportAttendanceSummaryPdf,
} from '../../../services/attendance/attendancePdfExporter';
import { getAttendanceSmsOutbox } from '../../../services/attendance/attendanceSmsService';
import { AttendanceBookStudioPanel } from './AttendanceBookStudioPanel';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { toast } from '../../../utils/toast';

interface AttendanceReportsTabProps {
  isBn: boolean;
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  sections: AcademicSection[];
  sessions?: AcademicSession[];
  settings: AttendanceStudioSettings;
  canManageDevices: boolean;
  onRefreshSettings: () => Promise<void>;
}

type ReportType =
  | 'monthly_register'
  | 'class_summary'
  | 'irregular_absence'
  | 'monthly_highest'
  | 'annual_highest'
  | 'stipend_attendance'
  | 'staff_punctuality'
  | 'attendance_book'
  | 'sms_outbox';

export const AttendanceReportsTab: React.FC<AttendanceReportsTabProps> = ({
  isBn,
  institution,
  students,
  staff,
  classes,
  sections,
  sessions = [],
  settings,
  canManageDevices,
  onRefreshSettings,
}) => {
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  const defaultSessionId = useMemo(() => {
    const active = sessions.find((s) => (s as any).isActive || (s as any).isCurrent || (s as any).status === 'active');
    return active?.id || 'all';
  }, [sessions]);

  const [reportType, setReportType] = useState<ReportType>('class_summary');
  const [personType, setPersonType] = useState<AttendancePersonType>('student');
  const [yearMonth, setYearMonth] = useState(new Date().toISOString().slice(0, 7));
  const [annualYear, setAnnualYear] = useState(new Date().toISOString().slice(0, 4));
  const [academicSessionId, setAcademicSessionId] = useState<string>(defaultSessionId);
  const [classId, setClassId] = useState<string>('all');
  const [sectionId, setSectionId] = useState<string>('all');
  const [staffCategory, setStaffCategory] = useState<string>('all');
  const [minAbsences, setMinAbsences] = useState<number>(3);
  const [absenceMode, setAbsenceMode] = useState<'consecutive' | 'total'>('consecutive');
  const [absencePreset, setAbsencePreset] = useState<ConsecutiveAbsencePreset>('3d');
  const [excludeIncompleteTop, setExcludeIncompleteTop] = useState<boolean>(true);
  const [reportPage, setReportPage] = useState<number>(0);
  const [loading, setLoading] = useState(false);

  const staffCategories = useMemo(() => {
    const set = new Set<string>();
    for (const st of staff) {
      const cat = (st as any).category || (isBn ? st.designationBn || st.designation : st.designation || st.designationBn);
      if (cat) set.add(cat);
    }
    return Array.from(set).sort();
  }, [staff, isBn]);

  const [rows, setRows] = useState<MonthlyRegisterRow[]>([]);
  const [consecutiveRows, setConsecutiveRows] = useState<ConsecutiveAbsenceRow[]>([]);
  const [highestRows, setHighestRows] = useState<HighestAttendanceRow[]>([]);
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

  const needsClassSelectionForDetailed =
    reportType === 'monthly_register' && personType === 'student' && classId === 'all' && classes.length > 0;

  const loadReport = async () => {
    setLoading(true);
    try {
      if (reportType === 'sms_outbox') {
        setSmsOutbox(await getAttendanceSmsOutbox(100));
        return;
      }
      if (reportType === 'attendance_book') {
        return;
      }
      // Never load/render the entire institution's 1–31 detailed student register at once
      if (needsClassSelectionForDetailed) {
        setRows([]);
        return;
      }
      const targetType: AttendancePersonType =
        reportType === 'staff_punctuality'
          ? 'staff'
          : reportType === 'class_summary' || reportType === 'stipend_attendance'
          ? 'student'
          : personType;
      const filteredStaff =
        targetType === 'staff' && staffCategory !== 'all'
          ? staff.filter((st) => {
              const cat = (st as any).category || (isBn ? st.designationBn || st.designation : st.designation || st.designationBn);
              return cat === staffCategory;
            })
          : staff;

      if (reportType === 'irregular_absence') {
        const presetCfg = resolveConsecutivePresetThreshold(absencePreset, minAbsences);
        const [y, m] = yearMonth.split('-').map(Number);
        const endOfMonth = new Date(y, m, 0);
        const endDate = `${yearMonth}-${String(endOfMonth.getDate()).padStart(2, '0')}`;
        const startObj = new Date(endOfMonth.getTime() - presetCfg.lookbackCalendarDays * 86400000);
        const startDate =
          absenceMode === 'total'
            ? `${yearMonth}-01`
            : `${startObj.getFullYear()}-${String(startObj.getMonth() + 1).padStart(2, '0')}-${String(startObj.getDate()).padStart(2, '0')}`;
        const res = await buildConsecutiveAbsenceReport({
          personType: targetType,
          startDate,
          endDate,
          mode: absenceMode,
          minThreshold: absenceMode === 'consecutive' ? presetCfg.minWorkingDays : Math.max(1, minAbsences),
          students,
          staff: filteredStaff,
          classes,
          sections,
          classId,
          sectionId,
          academicSessionId,
          isBn,
        });
        setConsecutiveRows(res.rows);
        setTotalWorkingDays(res.workingDaysCount);
        setReportPage(0);
        return;
      }

      if (reportType === 'monthly_highest' || reportType === 'annual_highest') {
        const [y, m] = yearMonth.split('-').map(Number);
        const lastDay = new Date(y, m, 0).getDate();
        const startDate = reportType === 'annual_highest' ? `${annualYear}-01-01` : `${yearMonth}-01`;
        const endDate =
          reportType === 'annual_highest'
            ? `${annualYear}-12-31`
            : `${yearMonth}-${String(lastDay).padStart(2, '0')}`;
        const res = await buildHighestAttendanceReport({
          personType: targetType,
          startDate,
          endDate,
          students,
          staff: filteredStaff,
          classes,
          sections,
          classId,
          sectionId,
          academicSessionId,
          minCoveragePct: 80,
          excludeIncomplete: excludeIncompleteTop,
          isBn,
        });
        setHighestRows(res.rows);
        setTotalWorkingDays(res.workingDaysCount);
        setReportPage(0);
        return;
      }

      const res = await buildMonthlyRegisterReport({
        personType: targetType,
        yearMonth,
        students,
        staff: filteredStaff,
        classId,
        sectionId,
        academicSessionId,
      });
      setRows(res.rows);
      setReportPage(0);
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
  }, [
    reportType,
    personType,
    yearMonth,
    annualYear,
    academicSessionId,
    classId,
    sectionId,
    staffCategory,
    absenceMode,
    absencePreset,
    minAbsences,
    excludeIncompleteTop,
  ]);

  const classSummaryRows = useMemo(() => {
    if (reportType !== 'class_summary') return [];
    const byClass = new Map<
      string,
      { count: number; presentSum: number; effPresentSum: number; workingSum: number; absentSum: number; unmarkedSum: number }
    >();
    for (const r of rows) {
      const cid = r.classId || 'unassigned';
      const cur = byClass.get(cid) || { count: 0, presentSum: 0, effPresentSum: 0, workingSum: 0, absentSum: 0, unmarkedSum: 0 };
      cur.count++;
      cur.presentSum += r.presentDays;
      cur.effPresentSum += r.effectivePresentDays ?? r.presentDays;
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
        const avgPct = stats.workingSum > 0 ? Math.min(100, Math.round((stats.effPresentSum / stats.workingSum) * 1000) / 10) : 0;
        return {
          classId: cid,
          order: classOrder.get(cid) ?? 999,
          className: cls ? (isBn ? cls.nameBn || cls.name : cls.name) : cid,
          students: stats.count,
          presentDays: stats.presentSum,
          absentDays: stats.absentSum,
          unmarkedDays: stats.unmarkedSum,
          workingSum: stats.workingSum,
          effPresentSum: stats.effPresentSum,
          avgPct,
        };
      })
      .sort((a, b) => a.order - b.order || a.className.localeCompare(b.className));
  }, [reportType, rows, classes, isBn]);

  const irregularRows = useMemo(
    () => rows.filter((r) => r.absentDays >= minAbsences),
    [rows, minAbsences]
  );

  const activeRows = reportType === 'irregular_absence' ? irregularRows : rows;

  const activeTotals = useMemo(() => {
    const work = activeRows.reduce((s, r) => s + r.workingDays, 0);
    const present = activeRows.reduce((s, r) => s + r.presentDays, 0);
    const late = activeRows.reduce((s, r) => s + r.lateDays, 0);
    const half = activeRows.reduce((s, r) => s + (r.halfDays || 0), 0);
    const eff = activeRows.reduce((s, r) => s + (r.effectivePresentDays ?? r.presentDays), 0);
    const absent = activeRows.reduce((s, r) => s + r.absentDays, 0);
    const leave = activeRows.reduce((s, r) => s + r.leaveDays, 0);
    const unmarked = activeRows.reduce((s, r) => s + r.unmarkedDays, 0);
    const pct = work > 0 ? Math.min(100, Math.round((eff / work) * 1000) / 10) : 0;
    return { work, present, late, half, absent, leave, unmarked, pct };
  }, [activeRows]);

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

    if (reportType === 'irregular_absence') {
      const presetCfg = resolveConsecutivePresetThreshold(absencePreset, minAbsences);
      await exportAttendanceSummaryPdf({
        institution,
        staff,
        isBn,
        title:
          absenceMode === 'consecutive'
            ? isBn
              ? 'টানা অনুপস্থিতি প্রতিবেদন'
              : 'Consecutive Absence Report'
            : isBn
            ? 'মোট অনুপস্থিতি প্রতিবেদন'
            : 'Total Absence Report',
        subtitle:
          absenceMode === 'consecutive'
            ? isBn
              ? `শর্ত: ${presetCfg.labelBn} • কার্যদিবস: ${fmt(totalWorkingDays)}`
              : `Threshold: ${presetCfg.labelEn} • Working Days: ${totalWorkingDays}`
            : isBn
            ? `মাস: ${fmt(yearMonth)} • ন্যূনতম অনুপস্থিতি: ${fmt(minAbsences)} দিন`
            : `Month: ${yearMonth} • Min Absences: ${minAbsences} days`,
        columns: [
          { header: isBn ? 'রোল/আইডি' : 'Roll/ID', width: '65px', align: 'center' },
          { header: isBn ? 'নাম' : 'Name', width: '140px', align: 'left' },
          { header: isBn ? 'শ্রেণি/পদবি' : 'Class/Role', width: '95px', align: 'left' },
          { header: isBn ? 'সর্বোচ্চ টানা' : 'Max Streak', width: '65px', align: 'center' },
          { header: isBn ? 'মোট অনুপস্থিত' : 'Total Abs', width: '65px', align: 'center' },
          { header: isBn ? 'সময়কাল' : 'Streak Dates', width: '115px', align: 'center' },
          { header: isBn ? 'যোগাযোগ' : 'Contact', width: '85px', align: 'center' },
        ],
        rows: consecutiveRows.map((r) => [
          fmt(r.rollOrId),
          isBn ? r.nameBn || r.name : r.name,
          r.sectionName ? `${r.className} (${r.sectionName})` : r.className,
          fmt(r.maxConsecutiveAbsent),
          fmt(r.totalAbsentDays),
          r.streakStartDate && r.streakEndDate
            ? `${fmt(r.streakStartDate)} – ${fmt(r.streakEndDate)}`
            : '—',
          r.guardianPhone ? fmt(r.guardianPhone) : '—',
        ]),
        filename: `attendance-absence-${absenceMode}-${yearMonth}.pdf`,
      });
      return;
    }

    if (reportType === 'monthly_highest' || reportType === 'annual_highest') {
      const periodLabel = reportType === 'annual_highest' ? annualYear : yearMonth;
      await exportAttendanceSummaryPdf({
        institution,
        staff,
        isBn,
        title:
          reportType === 'annual_highest'
            ? isBn
              ? 'বার্ষিক সর্বোচ্চ উপস্থিতি তালিকা'
              : 'Annual Highest Attendance Report'
            : isBn
            ? 'মাসিক সর্বোচ্চ উপস্থিতি তালিকা'
            : 'Monthly Highest Attendance Report',
        subtitle: isBn
          ? `সময়কাল: ${fmt(periodLabel)} • কার্যদিবস: ${fmt(totalWorkingDays)}`
          : `Period: ${periodLabel} • Working Days: ${totalWorkingDays}`,
        columns: [
          { header: isBn ? 'মেধাক্রম' : 'Rank', width: '50px', align: 'center' },
          { header: isBn ? 'রোল/আইডি' : 'Roll/ID', width: '65px', align: 'center' },
          { header: isBn ? 'নাম' : 'Name', width: '150px', align: 'left' },
          { header: isBn ? 'শ্রেণি/পদবি' : 'Class/Role', width: '100px', align: 'left' },
          { header: isBn ? 'কার্যদিবস' : 'Work', width: '50px', align: 'center' },
          { header: isBn ? 'উপস্থিত' : 'Present', width: '55px', align: 'center' },
          { header: isBn ? 'অনুপস্থিত' : 'Absent', width: '55px', align: 'center' },
          { header: isBn ? 'হার %' : 'Rate %', width: '60px', align: 'right' },
        ],
        rows: highestRows.map((r) => [
          fmt(r.rank),
          fmt(r.rollOrId),
          isBn ? r.nameBn || r.name : r.name,
          r.sectionName ? `${r.className} (${r.sectionName})` : r.className,
          fmt(r.workingDays),
          fmt(r.presentDays),
          fmt(r.absentDays),
          `${fmt(r.attendancePct)}%`,
        ]),
        filename: `attendance-${reportType}-${periodLabel}.pdf`,
      });
      return;
    }

    const displayRows = activeRows;
    const baseCols = [
      { header: isBn ? 'রোল/আইডি' : 'Roll/ID', width: '65px', align: 'center' as const },
      { header: isBn ? 'নাম' : 'Name', width: '150px', align: 'left' as const },
      { header: isBn ? 'কার্য.' : 'Work', width: '44px', align: 'center' as const },
      { header: isBn ? 'উপ.' : 'P', width: '42px', align: 'center' as const },
      { header: isBn ? 'বিলম্ব' : 'L', width: '42px', align: 'center' as const },
      { header: isBn ? 'অর্ধ.' : 'HD', width: '42px', align: 'center' as const },
      { header: isBn ? 'অনু.' : 'A', width: '42px', align: 'center' as const },
      { header: isBn ? 'ছুটি' : 'LV', width: '42px', align: 'center' as const },
      { header: isBn ? 'অচিহ্নিত' : 'Unm.', width: '46px', align: 'center' as const },
      { header: '%', width: '50px', align: 'right' as const },
    ];
    if (reportType === 'stipend_attendance') {
      baseCols.push({ header: isBn ? 'যোগ্যতা' : 'Status', width: '82px', align: 'center' as const });
    }

    const pdfRows = displayRows.map((r) => {
      const line: (string | number)[] = [
        fmt(r.code),
        r.name,
        fmt(r.workingDays),
        fmt(r.presentDays),
        fmt(r.lateDays),
        fmt(r.halfDays || 0),
        fmt(r.absentDays),
        fmt(r.leaveDays),
        fmt(r.unmarkedDays),
        `${fmt(r.percentage)}%`,
      ];
      if (reportType === 'stipend_attendance') line.push(stipendStatusLabel(r.stipendStatus));
      return line;
    });

    if (displayRows.length > 0) {
      const totalLine: (string | number)[] = [
        '',
        isBn ? 'মোট / গড়' : 'Total / Avg',
        fmt(activeTotals.work),
        fmt(activeTotals.present),
        fmt(activeTotals.late),
        fmt(activeTotals.half),
        fmt(activeTotals.absent),
        fmt(activeTotals.leave),
        fmt(activeTotals.unmarked),
        `${fmt(activeTotals.pct)}%`,
      ];
      if (reportType === 'stipend_attendance') totalLine.push('');
      pdfRows.push(totalLine);
    }

    await exportAttendanceSummaryPdf({
      institution,
      staff,
      isBn,
      title:
        reportType === 'stipend_attendance'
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
      rows: pdfRows,
      filename: `attendance-${reportType}-${yearMonth}.pdf`,
    });
  };

  const handleExportExcel = async () => {
    if (reportType === 'class_summary') {
      const excelRows = classSummaryRows.map((c) => ({
        Class: c.className,
        Students: c.students,
        PresentDays: c.presentDays,
        AbsentDays: c.absentDays,
        UnmarkedDays: c.unmarkedDays,
        AveragePercentage: `${c.avgPct}%`,
      }));
      if (classSummaryRows.length > 0) {
        const totStu = classSummaryRows.reduce((s, c) => s + c.students, 0);
        const totP = classSummaryRows.reduce((s, c) => s + c.presentDays, 0);
        const totA = classSummaryRows.reduce((s, c) => s + c.absentDays, 0);
        const totU = classSummaryRows.reduce((s, c) => s + c.unmarkedDays, 0);
        const totW = classSummaryRows.reduce((s, c) => s + c.workingSum, 0);
        const totEff = classSummaryRows.reduce((s, c) => s + c.effPresentSum, 0);
        excelRows.push({
          Class: isBn ? 'মোট / গড়' : 'Total / Avg',
          Students: totStu,
          PresentDays: totP,
          AbsentDays: totA,
          UnmarkedDays: totU,
          AveragePercentage: `${totW > 0 ? Math.min(100, Math.round((totEff / totW) * 1000) / 10) : 0}%`,
        });
      }
      await exportAttendanceExcel({
        filename: `class-attendance-summary-${yearMonth}.xlsx`,
        sheetName: 'ClassSummary',
        rows: excelRows,
      });
      return;
    }

    if (reportType === 'monthly_register') {
      const excelRows = rows.map((r) => {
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
        obj.HalfDay = r.halfDays || 0;
        obj.Absent = r.absentDays;
        obj.Leave = r.leaveDays;
        obj.Unmarked = r.unmarkedDays;
        obj.Percentage = `${r.percentage}%`;
        return obj;
      });
      if (rows.length > 0) {
        const totObj: Record<string, string | number> = {
          Code: '',
          Name: isBn ? 'মোট / গড়' : 'Total / Avg',
        };
        for (let d = 1; d <= daysInMonth; d++) {
          totObj[`D${String(d).padStart(2, '0')}`] = '';
        }
        totObj.WorkingDays = activeTotals.work;
        totObj.Present = activeTotals.present;
        totObj.Late = activeTotals.late;
        totObj.HalfDay = activeTotals.half;
        totObj.Absent = activeTotals.absent;
        totObj.Leave = activeTotals.leave;
        totObj.Unmarked = activeTotals.unmarked;
        totObj.Percentage = `${activeTotals.pct}%`;
        excelRows.push(totObj);
      }
      await exportAttendanceExcel({
        filename: `attendance-register-${personType}-${yearMonth}.xlsx`,
        sheetName: 'MonthlyRegister',
        rows: excelRows,
      });
      return;
    }

    if (reportType === 'irregular_absence') {
      const excelRows = consecutiveRows.map((r) => ({
        RollOrId: r.rollOrId,
        Name: isBn ? r.nameBn || r.name : r.name,
        ClassOrRole: r.sectionName ? `${r.className} (${r.sectionName})` : r.className,
        MaxConsecutiveAbsent: r.maxConsecutiveAbsent,
        CurrentConsecutiveAbsent: r.currentConsecutiveAbsent,
        TotalAbsentDays: r.totalAbsentDays,
        WorkingDays: r.workingDays,
        UnmarkedDays: r.unmarkedDays,
        StreakStart: r.streakStartDate || '',
        StreakEnd: r.streakEndDate || '',
        Contact: r.guardianPhone || '',
      }));
      await exportAttendanceExcel({
        filename: `attendance-absence-${absenceMode}-${yearMonth}.xlsx`,
        sheetName: 'AbsenceReport',
        rows: excelRows,
      });
      return;
    }

    if (reportType === 'monthly_highest' || reportType === 'annual_highest') {
      const periodLabel = reportType === 'annual_highest' ? annualYear : yearMonth;
      const excelRows = highestRows.map((r) => ({
        Rank: r.rank,
        RollOrId: r.rollOrId,
        Name: isBn ? r.nameBn || r.name : r.name,
        ClassOrRole: r.sectionName ? `${r.className} (${r.sectionName})` : r.className,
        WorkingDays: r.workingDays,
        MarkedDays: r.markedDays,
        CoveragePct: `${r.coveragePct}%`,
        Present: r.presentDays,
        Late: r.lateDays,
        HalfDay: r.halfDays,
        Absent: r.absentDays,
        Leave: r.leaveDays,
        AttendancePct: `${r.attendancePct}%`,
      }));
      await exportAttendanceExcel({
        filename: `attendance-${reportType}-${periodLabel}.xlsx`,
        sheetName: 'HighestAttendance',
        rows: excelRows,
      });
      return;
    }

    const displayRows = activeRows;
    const excelRows = displayRows.map((r) => {
      const obj: Record<string, string | number> = {
        Code: r.code,
        Name: r.name,
        WorkingDays: r.workingDays,
        Present: r.presentDays,
        Late: r.lateDays,
        HalfDay: r.halfDays || 0,
        Absent: r.absentDays,
        Leave: r.leaveDays,
        Unmarked: r.unmarkedDays,
        Percentage: `${r.percentage}%`,
      };
      if (reportType === 'stipend_attendance') {
        obj.ThresholdPct = stipendThreshold ?? 'Not Configured';
        obj.Eligibility = stipendStatusLabel(r.stipendStatus);
      }
      return obj;
    });
    if (displayRows.length > 0) {
      const totObj: Record<string, string | number> = {
        Code: '',
        Name: isBn ? 'মোট / গড়' : 'Total / Avg',
        WorkingDays: activeTotals.work,
        Present: activeTotals.present,
        Late: activeTotals.late,
        HalfDay: activeTotals.half,
        Absent: activeTotals.absent,
        Leave: activeTotals.leave,
        Unmarked: activeTotals.unmarked,
        Percentage: `${activeTotals.pct}%`,
      };
      if (reportType === 'stipend_attendance') {
        totObj.ThresholdPct = stipendThreshold ?? 'Not Configured';
        totObj.Eligibility = '';
      }
      excelRows.push(totObj);
    }
    await exportAttendanceExcel({
      filename: `attendance-${reportType}-${yearMonth}.xlsx`,
      sheetName: 'AttendanceReport',
      rows: excelRows,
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
          { id: 'irregular_absence', bn: 'টানা ও দীর্ঘ অনুপস্থিতি', en: 'Consecutive & Irregular Absence' },
          { id: 'monthly_highest', bn: 'মাসিক সর্বোচ্চ উপস্থিতি', en: 'Monthly Highest' },
          { id: 'annual_highest', bn: 'বার্ষিক সর্বোচ্চ উপস্থিতি', en: 'Annual Highest' },
          { id: 'stipend_attendance', bn: 'উপবৃত্তি হাজিরা', en: 'Stipend Attendance' },
          { id: 'staff_punctuality', bn: 'স্টাফ সময়ানুবর্তিতা ও ছুটি', en: 'Staff Punctuality' },
          { id: 'attendance_book', bn: 'হাজিরা বহি প্রিন্ট', en: 'Attendance Book Print' },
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

      {reportType === 'attendance_book' ? (
        <AttendanceBookStudioPanel
          isBn={isBn}
          institution={institution}
          students={students}
          staff={staff}
          classes={classes}
          sections={sections}
          sessions={sessions}
          settings={settings}
        />
      ) : reportType === 'sms_outbox' ? (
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
              {reportType === 'annual_highest' ? (
                <input
                  type="number"
                  min={2015}
                  max={2040}
                  value={annualYear}
                  onChange={(e) => setAnnualYear(e.target.value)}
                  className="w-24 px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              ) : (
                <input
                  type="month"
                  value={yearMonth}
                  onChange={(e) => setYearMonth(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              )}
              {(reportType === 'monthly_register' ||
                reportType === 'irregular_absence' ||
                reportType === 'monthly_highest' ||
                reportType === 'annual_highest') && (
                <select
                  value={personType}
                  onChange={(e) => setPersonType(e.target.value as AttendancePersonType)}
                  className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                >
                  <option value="student">{isBn ? 'শিক্ষার্থী' : 'Students'}</option>
                  <option value="staff">{isBn ? 'শিক্ষক ও কর্মচারী' : 'Teachers & Staff'}</option>
                </select>
              )}
              {(personType === 'student' || reportType === 'stipend_attendance' || reportType === 'class_summary') && reportType !== 'staff_punctuality' && (
                <>
                  {sessions.length > 0 && (
                    <select value={academicSessionId} onChange={(e) => setAcademicSessionId(e.target.value)} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                      <option value="all">{isBn ? 'সকল শিক্ষাবর্ষ/সেশন' : 'All Sessions'}</option>
                      {sessions.map((s) => (
                        <option key={s.id} value={s.id}>{isBn ? s.nameBn || s.name : s.name}</option>
                      ))}
                    </select>
                  )}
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
              {(personType === 'staff' || reportType === 'staff_punctuality') && staffCategories.length > 0 && (
                <select
                  value={staffCategory}
                  onChange={(e) => setStaffCategory(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                >
                  <option value="all">{isBn ? 'সকল পদবি / ক্যাটাগরি' : 'All Staff Categories'}</option>
                  {staffCategories.map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              )}
              {reportType === 'irregular_absence' && (
                <>
                  <select
                    value={absenceMode}
                    onChange={(e) => setAbsenceMode(e.target.value as 'consecutive' | 'total')}
                    className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-medium"
                  >
                    <option value="consecutive">{isBn ? 'টানা অনুপস্থিতি (Consecutive)' : 'Consecutive Streak'}</option>
                    <option value="total">{isBn ? 'মোট অনুপস্থিতি (Total)' : 'Total Absences'}</option>
                  </select>
                  {absenceMode === 'consecutive' ? (
                    <select
                      value={absencePreset}
                      onChange={(e) => setAbsencePreset(e.target.value as ConsecutiveAbsencePreset)}
                      className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    >
                      <option value="3d">{isBn ? 'টানা ৩ কার্যদিবস' : '3 Working Days'}</option>
                      <option value="4d">{isBn ? 'টানা ৪ কার্যদিবস' : '4 Working Days'}</option>
                      <option value="5d">{isBn ? 'টানা ৫ কার্যদিবস' : '5 Working Days'}</option>
                      <option value="1w">{isBn ? 'টানা ১ সপ্তাহ (৬ কার্যদিবস)' : '1 Week (6 Days)'}</option>
                      <option value="15d">{isBn ? 'টানা ১৫ দিন (১২ কার্যদিবস)' : '15 Days (12 Working Days)'}</option>
                      <option value="1m">{isBn ? 'টানা ১ মাস (২২ কার্যদিবস)' : '1 Month (22 Working Days)'}</option>
                      <option value="custom">{isBn ? 'কাস্টম কার্যদিবস' : 'Custom Days'}</option>
                    </select>
                  ) : null}
                  {(absenceMode === 'total' || absencePreset === 'custom') && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                      {isBn ? 'ন্যূনতম দিন:' : 'Min Days:'}
                      <input
                        type="number"
                        min={1}
                        max={180}
                        value={minAbsences}
                        onChange={(e) => setMinAbsences(Math.max(1, Number(e.target.value) || 1))}
                        className="w-16 px-2 py-1 border border-slate-300 rounded-lg text-sm"
                      />
                    </label>
                  )}
                </>
              )}
              {(reportType === 'monthly_highest' || reportType === 'annual_highest') && (
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 font-medium">
                  <input
                    type="checkbox"
                    checked={excludeIncompleteTop}
                    onChange={(e) => setExcludeIncompleteTop(e.target.checked)}
                  />
                  <span>{isBn ? 'অসম্পূর্ণ রেজিস্টার (<৮০%) বাদ দিন' : 'Exclude incomplete (<80% marked)'}</span>
                </label>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button type="button" onClick={loadReport} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                disabled={needsClassSelectionForDetailed}
                onClick={handleExportPdf}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                {isBn ? 'A4 PDF প্রিন্ট' : 'Export A4 PDF'}
              </button>
              <button
                type="button"
                disabled={needsClassSelectionForDetailed}
                onClick={handleExportExcel}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40"
              >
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
            {reportType === 'irregular_absence' ? (
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'রোল/আইডি' : 'Roll/ID'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'নাম' : 'Name'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'শ্রেণি / পদবি' : 'Class / Role'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'সর্বোচ্চ টানা' : 'Max Streak'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'চলমান ধারা' : 'Current'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'মোট অনুপস্থিত' : 'Total Absent'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'অনুপস্থিতির সময়কাল' : 'Streak Dates'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'অচিহ্নিত' : 'Unmarked'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'যোগাযোগ' : 'Contact'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {consecutiveRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                        {isBn
                          ? 'নির্বাচিত শর্ত অনুযায়ী কোনো অনুপস্থিতির রেকর্ড পাওয়া যায়নি।'
                          : 'No matching absence streaks found for the selected criteria.'}
                      </td>
                    </tr>
                  ) : (
                    consecutiveRows.map((r) => (
                      <tr key={r.personId} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono">{fmt(r.rollOrId)}</td>
                        <td className="px-3 py-2 font-semibold text-slate-900">{isBn ? r.nameBn || r.name : r.name}</td>
                        <td className="px-3 py-2 text-slate-600">
                          {r.sectionName ? `${r.className} (${r.sectionName})` : r.className}
                        </td>
                        <td className="px-3 py-2 text-center font-bold text-rose-700">{fmt(r.maxConsecutiveAbsent)}</td>
                        <td className="px-3 py-2 text-center font-semibold text-amber-700">{fmt(r.currentConsecutiveAbsent)}</td>
                        <td className="px-3 py-2 text-center">{fmt(r.totalAbsentDays)}</td>
                        <td className="px-3 py-2 text-center font-mono text-slate-600">
                          {r.streakStartDate && r.streakEndDate
                            ? `${fmt(r.streakStartDate)} – ${fmt(r.streakEndDate)}`
                            : '—'}
                        </td>
                        <td className="px-3 py-2 text-center">
                          {r.hasIncompleteData ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 font-medium">
                              {fmt(r.unmarkedDays)}
                            </span>
                          ) : (
                            '০'
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600">{r.guardianPhone ? fmt(r.guardianPhone) : '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : reportType === 'monthly_highest' || reportType === 'annual_highest' ? (
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'ক্রম' : 'Rank'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'রোল/আইডি' : 'Roll/ID'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'নাম' : 'Name'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'শ্রেণি / পদবি' : 'Class / Role'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'কার্যদিবস' : 'Work'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'উপস্থিত' : 'Present'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'বিলম্ব' : 'Late'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'অনুপস্থিত' : 'Absent'}</th>
                    <th className="px-3 py-2.5 text-center font-semibold">{isBn ? 'তথ্য পূর্ণতা' : 'Coverage'}</th>
                    <th className="px-3 py-2.5 text-right font-semibold">{isBn ? 'উপস্থিতি %' : 'Rate %'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {highestRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                        {isBn
                          ? 'নির্বাচিত সময়কালে যোগ্য উপস্থিতি রেকর্ড পাওয়া যায়নি।'
                          : 'No eligible attendance records found for this period.'}
                      </td>
                    </tr>
                  ) : (
                    highestRows.slice(0, 100).map((r) => (
                      <tr key={r.personId} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 text-center font-bold text-indigo-700">#{fmt(r.rank)}</td>
                        <td className="px-3 py-2 font-mono">{fmt(r.rollOrId)}</td>
                        <td className="px-3 py-2 font-semibold text-slate-900">{isBn ? r.nameBn || r.name : r.name}</td>
                        <td className="px-3 py-2 text-slate-600">
                          {r.sectionName ? `${r.className} (${r.sectionName})` : r.className}
                        </td>
                        <td className="px-3 py-2 text-center">{fmt(r.workingDays)}</td>
                        <td className="px-3 py-2 text-center font-semibold text-emerald-700">{fmt(r.presentDays)}</td>
                        <td className="px-3 py-2 text-center text-amber-700">{fmt(r.lateDays)}</td>
                        <td className="px-3 py-2 text-center text-rose-700">{fmt(r.absentDays)}</td>
                        <td className="px-3 py-2 text-center">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                              r.isIncomplete
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {fmt(r.coveragePct)}%
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-bold text-slate-900">{fmt(r.attendancePct)}%</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : reportType === 'class_summary' ? (
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">{isBn ? 'শ্রেণি (বিস্তারিত দেখতে ক্লিক করুন)' : 'Class (click for 1–31 register)'}</th>
                    <th className="px-4 py-2.5 text-center">{isBn ? 'শিক্ষার্থী' : 'Students'}</th>
                    <th className="px-4 py-2.5 text-center">{isBn ? 'উপস্থিত দিন' : 'Present Days'}</th>
                    <th className="px-4 py-2.5 text-center">{isBn ? 'অনুপস্থিত দিন' : 'Absent Days'}</th>
                    <th className="px-4 py-2.5 text-center">{isBn ? 'অচিহ্নিত' : 'Unmarked'}</th>
                    <th className="px-4 py-2.5 text-right">{isBn ? 'গড় উপস্থিতি %' : 'Average %'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {classSummaryRows.map((c) => (
                    <tr
                      key={c.classId}
                      onClick={() => {
                        setClassId(c.classId);
                        setPersonType('student');
                        setReportType('monthly_register');
                      }}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="px-4 py-2.5 font-medium text-indigo-700 hover:underline">{c.className}</td>
                      <td className="px-4 py-2.5 text-center">{fmt(c.students)}</td>
                      <td className="px-4 py-2.5 text-center text-emerald-700">{fmt(c.presentDays)}</td>
                      <td className="px-4 py-2.5 text-center text-rose-700">{fmt(c.absentDays)}</td>
                      <td className="px-4 py-2.5 text-center text-slate-500">{fmt(c.unmarkedDays)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{fmt(c.avgPct)}%</td>
                    </tr>
                  ))}
                </tbody>
                {classSummaryRows.length > 0 && (
                  <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900">
                    <tr>
                      <td className="px-4 py-2.5">{isBn ? 'মোট / গড়' : 'Total / Avg'}</td>
                      <td className="px-4 py-2.5 text-center">{fmt(classSummaryRows.reduce((s, c) => s + c.students, 0))}</td>
                      <td className="px-4 py-2.5 text-center text-emerald-700">{fmt(classSummaryRows.reduce((s, c) => s + c.presentDays, 0))}</td>
                      <td className="px-4 py-2.5 text-center text-rose-700">{fmt(classSummaryRows.reduce((s, c) => s + c.absentDays, 0))}</td>
                      <td className="px-4 py-2.5 text-center text-slate-600">{fmt(classSummaryRows.reduce((s, c) => s + c.unmarkedDays, 0))}</td>
                      <td className="px-4 py-2.5 text-right">
                        {fmt(
                          (() => {
                            const w = classSummaryRows.reduce((s, c) => s + c.workingSum, 0);
                            const e = classSummaryRows.reduce((s, c) => s + c.effPresentSum, 0);
                            return w > 0 ? Math.min(100, Math.round((e / w) * 1000) / 10) : 0;
                          })()
                        )}%
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            ) : needsClassSelectionForDetailed ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800">
                  {isBn
                    ? 'বিস্তারিত মাসিক ১–৩১ রেজিস্টার দেখতে উপরের ফিল্টার থেকে একটি শ্রেণি নির্বাচন করুন।'
                    : 'Select a specific class above to load its detailed Monthly 1–31 Register.'}
                </p>
                <p className="text-xs text-slate-500">
                  {isBn
                    ? 'দ্রুতগতির পারফরম্যান্সের জন্য পুরো প্রতিষ্ঠানের বিস্তারিত রেজিস্টার একসাথে লোড করা হয় না। "শ্রেণিভিত্তিক সারসংক্ষেপ" থেকে যেকোনো শ্রেণিতে ক্লিক করেও সরাসরি রেজিস্টার খুলতে পারবেন।'
                    : 'For smooth performance, detailed 1–31 registers load per class. You can also click any class in Class Summary to open its register directly.'}
                </p>
              </div>
            ) : (
              <>
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'রোল/আইডি' : 'Roll/ID'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'নাম' : 'Name'}</th>
                      {reportType === 'monthly_register' &&
                        Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => (
                          <th key={d} className="px-1 py-2.5 text-center font-medium w-6">{fmt(d)}</th>
                        ))}
                      <th className="px-2 py-2.5 text-center">{isBn ? 'কার্য.' : 'Work'}</th>
                      <th className="px-2 py-2.5 text-center">{isBn ? 'উপ.' : 'P'}</th>
                      <th className="px-2 py-2.5 text-center">{isBn ? 'বিলম্ব' : 'L'}</th>
                      <th className="px-2 py-2.5 text-center">{isBn ? 'অর্ধ.' : 'HD'}</th>
                      <th className="px-2 py-2.5 text-center">{isBn ? 'অনু.' : 'A'}</th>
                      <th className="px-2 py-2.5 text-center">{isBn ? 'ছুটি' : 'LV'}</th>
                      <th className="px-2 py-2.5 text-center">{isBn ? 'অচি.' : 'Unm.'}</th>
                      <th className="px-3 py-2.5 text-right">%</th>
                      {reportType === 'stipend_attendance' && stipendThreshold !== null && (
                        <th className="px-3 py-2.5 text-center">{isBn ? 'যোগ্যতা' : 'Eligibility'}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeRows.length === 0 ? (
                      <tr>
                        <td colSpan={44} className="px-4 py-8 text-center text-slate-500">
                          {isBn ? 'এই ফিল্টারে কোনো তথ্য পাওয়া যায়নি।' : 'No attendance data for selected filter.'}
                        </td>
                      </tr>
                    ) : (
                      activeRows.slice(reportPage * 30, (reportPage + 1) * 30).map((r) => (
                        <tr key={r.personId} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2 font-mono text-slate-600">{fmt(r.code)}</td>
                          <td className="px-3 py-2 font-medium text-slate-900 whitespace-nowrap">{r.name}</td>
                          {reportType === 'monthly_register' &&
                            Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => {
                              const v = r.days[d] || '';
                              const color =
                                v === 'P' ? 'text-emerald-700' :
                                v === 'L' ? 'text-amber-700' :
                                v === 'HD' ? 'text-indigo-700 font-medium' :
                                v === 'A' ? 'text-rose-700 font-semibold' :
                                v === 'LV' ? 'text-sky-700' : 'text-slate-300';
                              return <td key={d} className={`px-1 py-2 text-center ${color}`}>{v || '·'}</td>;
                            })}
                          <td className="px-2 py-2 text-center text-slate-600">{fmt(r.workingDays)}</td>
                          <td className="px-2 py-2 text-center text-emerald-700 font-medium">{fmt(r.presentDays)}</td>
                          <td className="px-2 py-2 text-center text-amber-700">{fmt(r.lateDays)}</td>
                          <td className="px-2 py-2 text-center text-indigo-700">{fmt(r.halfDays || 0)}</td>
                          <td className="px-2 py-2 text-center text-rose-700">{fmt(r.absentDays)}</td>
                          <td className="px-2 py-2 text-center text-sky-700">{fmt(r.leaveDays)}</td>
                          <td className="px-2 py-2 text-center text-slate-500">{fmt(r.unmarkedDays)}</td>
                          <td className="px-3 py-2 text-right font-semibold text-slate-900">{fmt(r.percentage)}%</td>
                          {reportType === 'stipend_attendance' && stipendThreshold !== null && (
                            <td className="px-3 py-2 text-center">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                  r.stipendStatus === 'eligible'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : r.stipendStatus === 'incomplete'
                                    ? 'bg-amber-50 text-amber-700'
                                    : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {stipendStatusLabel(r.stipendStatus)}
                              </span>
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                  {activeRows.length > 0 && (
                    <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900">
                      <tr>
                        <td className="px-3 py-2" />
                        <td className="px-3 py-2">{isBn ? 'মোট / গড়' : 'Total / Avg'}</td>
                        {reportType === 'monthly_register' &&
                          Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => (
                            <td key={d} className="px-1 py-2" />
                          ))}
                        <td className="px-2 py-2 text-center">{fmt(activeTotals.work)}</td>
                        <td className="px-2 py-2 text-center text-emerald-700">{fmt(activeTotals.present)}</td>
                        <td className="px-2 py-2 text-center text-amber-700">{fmt(activeTotals.late)}</td>
                        <td className="px-2 py-2 text-center text-indigo-700">{fmt(activeTotals.half)}</td>
                        <td className="px-2 py-2 text-center text-rose-700">{fmt(activeTotals.absent)}</td>
                        <td className="px-2 py-2 text-center text-sky-700">{fmt(activeTotals.leave)}</td>
                        <td className="px-2 py-2 text-center text-slate-600">{fmt(activeTotals.unmarked)}</td>
                        <td className="px-3 py-2 text-right">{fmt(activeTotals.pct)}%</td>
                        {reportType === 'stipend_attendance' && stipendThreshold !== null && <td className="px-3 py-2" />}
                      </tr>
                    </tfoot>
                  )}
                </table>
                {activeRows.length > 30 && (
                  <div className="px-4 py-2.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                    <span>
                      {isBn
                        ? `পৃষ্ঠা ${fmt(reportPage + 1)} / ${fmt(Math.ceil(activeRows.length / 30))} (মোট ${fmt(activeRows.length)} জন)`
                        : `Page ${reportPage + 1} of ${Math.ceil(activeRows.length / 30)} (${activeRows.length} total)`}
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={reportPage === 0}
                        onClick={() => setReportPage((p) => Math.max(0, p - 1))}
                        className="px-2.5 py-1 rounded border border-slate-200 disabled:opacity-40"
                      >
                        {isBn ? 'পূর্ববর্তী' : 'Prev'}
                      </button>
                      <button
                        type="button"
                        disabled={(reportPage + 1) * 30 >= activeRows.length}
                        onClick={() => setReportPage((p) => p + 1)}
                        className="px-2.5 py-1 rounded border border-slate-200 disabled:opacity-40"
                      >
                        {isBn ? 'পরবর্তী' : 'Next'}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
};
