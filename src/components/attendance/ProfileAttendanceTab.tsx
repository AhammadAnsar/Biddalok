import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Printer,
  UserCheck,
  UserMinus,
  UserX,
  AlertTriangle,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { canonicalDb } from '../../db/canonicalClient';
import { DatabaseProvider } from '../../db/DatabaseProvider';
import { useCanonicalQuery } from '../../hooks/useCanonicalQuery';
import { useAppStore } from '../../store/useAppStore';
import { useAuthStore } from '../../store/useAuthStore';
import { hasRolePermission } from '../../security/permissions';
import {
  computeApplicableWorkingDays,
  DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
  getLocalDateString,
  hasApprovedLeaveOnDate,
  isPersonActiveOnDate,
} from '../../services/attendance/attendanceRulesEngine';
import { exportAttendanceSummaryPdf } from '../../services/attendance/attendancePdfExporter';
import { listFaceTemplates } from '../../services/attendance/faceEnrollmentService';
import { FaceEnrollmentModal } from './FaceEnrollmentModal';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';
import type {
  AttendancePersonType,
  AttendanceStudioSettings,
  FaceTemplateRecord,
  StaffMember,
  Student,
  StudentAttendance,
} from '../../types';
import type { Holiday, LeaveRequest, StaffAttendanceRecord } from '../../types/staffHr';

interface ProfileAttendanceTabProps {
  personType: AttendancePersonType;
  personId: string;
  personName: string;
  subtitle?: string;
  student?: Student;
  staff?: StaffMember;
}

type PeriodMode = 'month' | 'year' | 'custom';

interface NormalizedDayRow {
  date: string;
  status: string;
  checkIn?: string;
  checkOut?: string;
  source?: string;
  note?: string;
}

const STATUS_LABELS: Record<string, { bn: string; en: string; cls: string }> = {
  present: {
    bn: 'উপস্থিত',
    en: 'Present',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
  },
  late: {
    bn: 'বিলম্বিত',
    en: 'Late',
    cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
  },
  absent: {
    bn: 'অনুপস্থিত',
    en: 'Absent',
    cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800',
  },
  leave: {
    bn: 'ছুটি',
    en: 'Leave',
    cls: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800',
  },
  half_day: {
    bn: 'অর্ধদিবস',
    en: 'Half Day',
    cls: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-800',
  },
  unmarked: {
    bn: 'অচিহ্নিত',
    en: 'Unmarked',
    cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
};

const SOURCE_LABELS: Record<string, { bn: string; en: string }> = {
  biometric: { bn: 'বায়োমেট্রিক', en: 'Biometric' },
  device: { bn: 'বায়োমেট্রিক', en: 'Biometric' },
  qr_camera: { bn: 'QR ক্যামেরা', en: 'QR Camera' },
  qr_usb: { bn: 'QR স্ক্যানার', en: 'QR Scanner' },
  qr_remote: { bn: 'QR মোবাইল', en: 'QR Mobile' },
  face_local: { bn: 'ফেস (অন-ডিভাইস)', en: 'Face (On-Device)' },
  manual: { bn: 'ম্যানুয়াল', en: 'Manual' },
  correction: { bn: 'সংশোধিত', en: 'Corrected' },
};

export const ProfileAttendanceTab: React.FC<ProfileAttendanceTabProps> = ({
  personType,
  personId,
  personName,
  subtitle,
  student,
  staff,
}) => {
  const { language, institution } = useAppStore();
  const { activeRole, currentUser } = useAuthStore();
  const isBn = language === 'bn';

  const canView = hasRolePermission(activeRole, 'view:attendance', currentUser?.allowedModules);
  const canManage = hasRolePermission(activeRole, 'attendance:manage', currentUser?.allowedModules);
  const institutionId = institution?.id || institution?.eiin || 'default_institution';
  const today = getLocalDateString();
  const [periodMode, setPeriodMode] = useState<PeriodMode>('month');
  const [monthKey, setMonthKey] = useState<string>(() => today.slice(0, 7));
  const [yearKey, setYearKey] = useState<string>(() => today.slice(0, 4));
  const [customStart, setCustomStart] = useState<string>(() => `${today.slice(0, 7)}-01`);
  const [customEnd, setCustomEnd] = useState<string>(() => today);
  const [exporting, setExporting] = useState(false);
  const [faceModalOpen, setFaceModalOpen] = useState(false);
  const [faceTemplate, setFaceTemplate] = useState<FaceTemplateRecord | null>(null);

  const loadPersonFaceTemplate = useCallback(async () => {
    if (!personId) return;
    try {
      const all = await listFaceTemplates(institutionId);
      const found = all.find((t) => t.personType === personType && t.personId === personId) || null;
      setFaceTemplate(found);
    } catch {
      setFaceTemplate(null);
    }
  }, [institutionId, personId, personType]);

  useEffect(() => {
    void loadPersonFaceTemplate();
  }, [loadPersonFaceTemplate]);

  const { startDate, endDate } = useMemo(() => {
    if (periodMode === 'month') {
      const [y, m] = monthKey.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      return {
        startDate: `${monthKey}-01`,
        endDate: `${monthKey}-${String(lastDay).padStart(2, '0')}`,
      };
    }
    if (periodMode === 'year') {
      return {
        startDate: `${yearKey}-01-01`,
        endDate: `${yearKey}-12-31`,
      };
    }
    return {
      startDate: customStart <= customEnd ? customStart : customEnd,
      endDate: customEnd >= customStart ? customEnd : customStart,
    };
  }, [periodMode, monthKey, yearKey, customStart, customEnd]);

  const queryData = useCanonicalQuery(
    async () => {
      if (!canView || !personId) {
        return {
          records: [] as NormalizedDayRow[],
          holidays: [] as Holiday[],
          leaves: [] as LeaveRequest[],
          settings: DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
        };
      }

      const [rawRows, holidays, leaves, savedSettings] = await Promise.all([
        personType === 'student'
          ? canonicalDb.studentAttendance.where('studentId').equals(personId).toArray()
          : canonicalDb.staffAttendance.where('staffId').equals(personId).toArray(),
        canonicalDb.holidays.toArray() as Promise<Holiday[]>,
        personType === 'staff'
          ? (canonicalDb.leaveRequests.where('staffId').equals(personId).toArray() as Promise<LeaveRequest[]>)
          : Promise.resolve([] as LeaveRequest[]),
        DatabaseProvider.getSettings('attendanceStudioSettings') as Promise<Partial<AttendanceStudioSettings> | null>,
      ]);

      const settings: AttendanceStudioSettings = {
        ...DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
        ...(savedSettings || {}),
        weeklyHolidays: Array.isArray(savedSettings?.weeklyHolidays)
          ? savedSettings.weeklyHolidays
          : DEFAULT_ATTENDANCE_STUDIO_SETTINGS.weeklyHolidays,
      };

      const records: NormalizedDayRow[] =
        personType === 'student'
          ? (rawRows as StudentAttendance[]).map((r) => ({
              date: r.date,
              status: r.status || 'unmarked',
              checkIn: r.inTime,
              checkOut: r.outTime,
              source: r.source || 'manual',
              note: r.note,
            }))
          : (rawRows as StaffAttendanceRecord[]).map((r) => ({
              date: r.date,
              status: r.status || 'unmarked',
              checkIn: r.inTime,
              checkOut: r.outTime,
              source: r.source || 'manual',
              note: (r as any).notes || (r as any).note,
            }));

      return { records, holidays, leaves, settings };
    },
    ['studentAttendance', 'staffAttendance', 'holidays', 'leaveRequests', 'settings'],
    [canView, personType, personId]
  );

  const computed = useMemo(() => {
    const { records, holidays, leaves, settings } = queryData || {
      records: [] as NormalizedDayRow[],
      holidays: [] as Holiday[],
      leaves: [] as LeaveRequest[],
      settings: DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
    };
    const effectiveEnd = endDate > today ? today : endDate;
    const workingDates =
      startDate <= effectiveEnd
        ? computeApplicableWorkingDays({
            startDate,
            endDate: effectiveEnd,
            holidays,
            weeklyHolidays: settings.weeklyHolidays,
            capAtDate: today,
            personType,
          }).filter((d) => isPersonActiveOnDate(personType, personType === 'student' ? student : staff, d))
        : [];

    const byDate = new Map<string, NormalizedDayRow>();
    for (const r of records) {
      if (r.date >= startDate && r.date <= endDate) {
        byDate.set(r.date, r);
      }
    }

    let present = 0;
    let late = 0;
    let absent = 0;
    let leave = 0;
    let halfDay = 0;
    let unmarked = 0;
    let maxConsecutiveAbsent = 0;
    let currentStreak = 0;

    const timeline: NormalizedDayRow[] = [];

    for (const d of workingDates) {
      const rec = byDate.get(d);
      let status = rec?.status || 'unmarked';
      if (!rec && personType === 'staff' && hasApprovedLeaveOnDate(personId, d, leaves)) {
        status = 'leave';
      }

      if (status === 'present') {
        present += 1;
        currentStreak = 0;
      } else if (status === 'late') {
        present += 1;
        late += 1;
        currentStreak = 0;
      } else if (status === 'half_day') {
        halfDay += 1;
        present += 1;
        currentStreak = 0;
      } else if (status === 'leave') {
        leave += 1;
        currentStreak = 0;
      } else if (status === 'absent') {
        absent += 1;
        currentStreak += 1;
        if (currentStreak > maxConsecutiveAbsent) maxConsecutiveAbsent = currentStreak;
      } else {
        unmarked += 1;
        currentStreak = 0;
      }

      timeline.push(
        rec || {
          date: d,
          status,
          source: status === 'leave' ? 'manual' : undefined,
        }
      );
    }

    const recordedDays = present + absent + leave;
    const rate = recordedDays > 0 ? Math.round((present / workingDates.length) * 100) : 0;

    return {
      workingDays: workingDates.length,
      present,
      late,
      absent,
      leave,
      halfDay,
      unmarked,
      rate,
      maxConsecutiveAbsent,
      timeline: timeline.reverse(),
    };
  }, [queryData, startDate, endDate, today, personType, personId, student, staff]);

  if (!canView) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
        {isBn ? 'হাজিরা তথ্য দেখার অনুমতি নেই।' : 'You do not have permission to view attendance records.'}
      </div>
    );
  }

  const fmt = (n: number) => (isBn ? toBengaliNumber(n) : String(n));

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      await exportAttendanceSummaryPdf({
        institution,
        staff: staff ? [staff] : [],
        isBn,
        title: isBn ? `ব্যক্তিগত হাজিরা প্রতিবেদন — ${personName}` : `Individual Attendance Report — ${personName}`,
        subtitle: [
          subtitle,
          `${isBn ? 'সময়কাল' : 'Period'}: ${isBn ? toBengaliNumber(startDate) : startDate} — ${isBn ? toBengaliNumber(endDate) : endDate}`,
          `${isBn ? 'কার্যদিবস' : 'Working Days'}: ${fmt(computed.workingDays)} | ${isBn ? 'উপস্থিত' : 'Present'}: ${fmt(computed.present)} | ${isBn ? 'অনুপস্থিত' : 'Absent'}: ${fmt(computed.absent)} | ${isBn ? 'হার' : 'Rate'}: ${fmt(computed.rate)}%`,
        ]
          .filter(Boolean)
          .join(' • '),
        filename: `attendance_${personType}_${personId}_${startDate}_${endDate}.pdf`,
        columns: [
          { header: isBn ? 'তারিখ' : 'Date', width: '92px', align: 'left' },
          { header: isBn ? 'অবস্থা' : 'Status', width: '88px', align: 'center' },
          { header: isBn ? 'প্রবেশ' : 'In', width: '72px', align: 'center' },
          { header: isBn ? 'প্রস্থান' : 'Out', width: '72px', align: 'center' },
          { header: isBn ? 'উৎস' : 'Source', width: '86px', align: 'center' },
          { header: isBn ? 'মন্তব্য' : 'Remarks', width: '130px', align: 'left' },
        ],
        rows: computed.timeline.map((row) => {
          const st = STATUS_LABELS[row.status] || STATUS_LABELS.unmarked;
          const src = row.source ? SOURCE_LABELS[row.source] || { bn: row.source, en: row.source } : null;
          return [
            isBn ? toBengaliNumber(row.date) : row.date,
            isBn ? st.bn : st.en,
            row.checkIn ? (isBn ? toBengaliNumber(row.checkIn) : row.checkIn) : '—',
            row.checkOut ? (isBn ? toBengaliNumber(row.checkOut) : row.checkOut) : '—',
            src ? (isBn ? src.bn : src.en) : '—',
            row.note || '—',
          ];
        }),
      });
      toast.success(isBn ? 'ব্যক্তিগত হাজিরা PDF ডাউনলোড হয়েছে' : 'Personal attendance PDF downloaded');
    } catch (err) {
      console.error('Personal attendance PDF error:', err);
      toast.error(isBn ? 'PDF তৈরি করতে সমস্যা হয়েছে' : 'Failed to generate PDF');
    } finally {
      setExporting(false);
    }
  };

  const handleExportExcel = () => {
    const sheetRows = computed.timeline.map((row) => {
      const st = STATUS_LABELS[row.status] || STATUS_LABELS.unmarked;
      const src = row.source ? SOURCE_LABELS[row.source] || { bn: row.source, en: row.source } : null;
      return {
        [isBn ? 'তারিখ' : 'Date']: row.date,
        [isBn ? 'অবস্থা' : 'Status']: isBn ? st.bn : st.en,
        [isBn ? 'প্রবেশ' : 'Check In']: row.checkIn || '',
        [isBn ? 'প্রস্থান' : 'Check Out']: row.checkOut || '',
        [isBn ? 'উৎস' : 'Source']: src ? (isBn ? src.bn : src.en) : '',
        [isBn ? 'মন্তব্য' : 'Remarks']: row.note || '',
      };
    });
    const ws = XLSX.utils.json_to_sheet(sheetRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Attendance');
    XLSX.writeFile(wb, `attendance_${personType}_${personId}_${startDate}_${endDate}.xlsx`);
    toast.success(isBn ? 'এক্সেল ফাইল ডাউনলোড হয়েছে' : 'Excel file downloaded');
  };

  return (
    <div className="space-y-4">
      {/* Period Controls & Exports */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-xl p-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
            {(
              [
                { id: 'month', bn: 'মাসিক', en: 'Monthly' },
                { id: 'year', bn: 'বার্ষিক', en: 'Annual' },
                { id: 'custom', bn: 'তারিখ সীমা', en: 'Range' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriodMode(opt.id)}
                className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                  periodMode === opt.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {isBn ? opt.bn : opt.en}
              </button>
            ))}
          </div>

          {periodMode === 'month' && (
            <input
              type="month"
              value={monthKey}
              onChange={(e) => setMonthKey(e.target.value)}
              className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs"
            />
          )}
          {periodMode === 'year' && (
            <input
              type="number"
              min={2015}
              max={2040}
              value={yearKey}
              onChange={(e) => setYearKey(e.target.value)}
              className="w-24 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs"
            />
          )}
          {periodMode === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs"
              />
              <span>—</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {canManage && (
            <button
              type="button"
              onClick={() => setFaceModalOpen(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                faceTemplate?.status === 'active'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-700 dark:text-slate-200'
              }`}
            >
              <Camera className="w-3.5 h-3.5 text-emerald-600" />
              <span>
                {faceTemplate?.status === 'active'
                  ? isBn
                    ? 'ফেস সক্রিয় (পরিচালনা)'
                    : 'Face Enrolled'
                  : isBn
                    ? 'ফেস এনরোলমেন্ট'
                    : 'Face Enrollment'}
              </span>
            </button>
          )}
          <button
            type="button"
            disabled={exporting || computed.timeline.length === 0}
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{isBn ? 'PDF প্রিন্ট' : 'Export PDF'}</span>
          </button>
          <button
            type="button"
            disabled={computed.timeline.length === 0}
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer disabled:opacity-50"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            <span>{isBn ? 'এক্সেল' : 'Excel'}</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5 text-center">
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5">
          <div className="text-[11px] text-slate-500 flex items-center justify-center gap-1">
            <Calendar className="w-3 h-3" />
            <span>{isBn ? 'কার্যদিবস' : 'Working'}</span>
          </div>
          <div className="text-base font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
            {fmt(computed.workingDays)}
          </div>
        </div>
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/30 p-2.5">
          <div className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center justify-center gap-1">
            <UserCheck className="w-3 h-3" />
            <span>{isBn ? 'উপস্থিত' : 'Present'}</span>
          </div>
          <div className="text-base font-bold text-emerald-800 dark:text-emerald-300 tabular-nums mt-0.5">
            {fmt(computed.present)}
          </div>
          {computed.late > 0 && (
            <div className="text-[10px] text-amber-700 dark:text-amber-400">
              {isBn ? `বিলম্ব ${fmt(computed.late)}` : `${computed.late} late`}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/50 dark:bg-rose-950/30 p-2.5">
          <div className="text-[11px] text-rose-700 dark:text-rose-400 flex items-center justify-center gap-1">
            <UserX className="w-3 h-3" />
            <span>{isBn ? 'অনুপস্থিত' : 'Absent'}</span>
          </div>
          <div className="text-base font-bold text-rose-800 dark:text-rose-300 tabular-nums mt-0.5">
            {fmt(computed.absent)}
          </div>
        </div>
        <div className="rounded-xl border border-sky-200 dark:border-sky-800/60 bg-sky-50/50 dark:bg-sky-950/30 p-2.5">
          <div className="text-[11px] text-sky-700 dark:text-sky-400 flex items-center justify-center gap-1">
            <UserMinus className="w-3 h-3" />
            <span>{isBn ? 'ছুটি' : 'Leave'}</span>
          </div>
          <div className="text-base font-bold text-sky-800 dark:text-sky-300 tabular-nums mt-0.5">
            {fmt(computed.leave)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-2.5">
          <div className="text-[11px] text-slate-500 flex items-center justify-center gap-1">
            <Clock className="w-3 h-3" />
            <span>{isBn ? 'অচিহ্নিত' : 'Unmarked'}</span>
          </div>
          <div className="text-base font-bold text-slate-700 dark:text-slate-300 tabular-nums mt-0.5">
            {fmt(computed.unmarked)}
          </div>
        </div>
        <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/50 dark:bg-indigo-950/30 p-2.5">
          <div className="text-[11px] text-indigo-700 dark:text-indigo-300 flex items-center justify-center gap-1">
            <CheckCircle2 className="w-3 h-3" />
            <span>{isBn ? 'উপস্থিতির হার' : 'Rate'}</span>
          </div>
          <div className="text-base font-bold text-indigo-800 dark:text-indigo-200 tabular-nums mt-0.5">
            {computed.workingDays > 0 ? `${fmt(computed.rate)}%` : '—'}
          </div>
        </div>
      </div>

      {computed.maxConsecutiveAbsent >= 3 && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
          <span>
            {isBn
              ? `নির্বাচিত সময়কালে সর্বোচ্চ টানা ${fmt(computed.maxConsecutiveAbsent)} কার্যদিবস অনুপস্থিত ছিল।`
              : `Longest consecutive absence streak in selected period: ${computed.maxConsecutiveAbsent} working days.`}
          </span>
        </div>
      )}

      {/* Chronological Attendance Table */}
      <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
        <div className="max-h-80 overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
              <tr>
                <th className="px-3 py-2 font-semibold text-slate-600 dark:text-slate-300">
                  {isBn ? 'তারিখ' : 'Date'}
                </th>
                <th className="px-3 py-2 font-semibold text-slate-600 dark:text-slate-300">
                  {isBn ? 'অবস্থা' : 'Status'}
                </th>
                <th className="px-3 py-2 font-semibold text-slate-600 dark:text-slate-300">
                  {isBn ? 'প্রবেশ' : 'In'}
                </th>
                <th className="px-3 py-2 font-semibold text-slate-600 dark:text-slate-300">
                  {isBn ? 'প্রস্থান' : 'Out'}
                </th>
                <th className="px-3 py-2 font-semibold text-slate-600 dark:text-slate-300">
                  {isBn ? 'উৎস' : 'Source'}
                </th>
                <th className="px-3 py-2 font-semibold text-slate-600 dark:text-slate-300">
                  {isBn ? 'মন্তব্য' : 'Remarks'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {computed.timeline.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                    {isBn ? 'নির্বাচিত সময়কালে কোনো কার্যদিবস বা হাজিরা রেকর্ড পাওয়া যায়নি।' : 'No working days or attendance records found for this period.'}
                  </td>
                </tr>
              ) : (
                computed.timeline.map((row) => {
                  const st = STATUS_LABELS[row.status] || STATUS_LABELS.unmarked;
                  const src = row.source ? SOURCE_LABELS[row.source] || { bn: row.source, en: row.source } : null;
                  return (
                    <tr key={row.date} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {isBn ? toBengaliNumber(row.date) : row.date}
                      </td>
                      <td className="px-3 py-2">
                        <span className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-semibold ${st.cls}`}>
                          {isBn ? st.bn : st.en}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">
                        {row.checkIn ? (isBn ? toBengaliNumber(row.checkIn) : row.checkIn) : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">
                        {row.checkOut ? (isBn ? toBengaliNumber(row.checkOut) : row.checkOut) : '—'}
                      </td>
                      <td className="px-3 py-2 text-slate-500 dark:text-slate-400">
                        {src ? (isBn ? src.bn : src.en) : '—'}
                      </td>
                      <td className="px-3 py-2 text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
                        {row.note || '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <FaceEnrollmentModal
        open={faceModalOpen}
        institutionId={institutionId}
        target={{
          personType,
          personId,
          displayName: personName,
          subtitle,
          defaultGuardianName: student?.guardianName || student?.fatherName || student?.motherName || '',
        }}
        existingTemplate={faceTemplate}
        onClose={() => setFaceModalOpen(false)}
        onCompleted={() => {
          void loadPersonFaceTemplate();
        }}
      />
    </div>
  );
};
