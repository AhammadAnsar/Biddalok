import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  CalendarOff,
  CheckCircle2,
  Clock,
  GraduationCap,
  UserCheck,
  UserMinus,
  UserX,
} from 'lucide-react';
import { canonicalDb } from '../../db/canonicalClient';
import { DatabaseProvider } from '../../db/DatabaseProvider';
import { useCanonicalQuery } from '../../hooks/useCanonicalQuery';
import {
  DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
  getLocalDateString,
  hasApprovedLeaveOnDate,
  isHolidayDate,
  isPersonActiveOnDate,
} from '../../services/attendance/attendanceRulesEngine';
import type {
  AttendanceStudioSettings,
  StaffMember,
  Student,
  StudentAttendance,
} from '../../types';
import type { Holiday, LeaveRequest, StaffAttendanceRecord } from '../../types/staffHr';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { isActiveStudent } from '../../utils/studentStatus';

interface DashboardAttendanceSummaryProps {
  students: Student[];
  staff: StaffMember[];
  isBn: boolean;
  canViewStudents?: boolean;
  canViewStaff?: boolean;
}

interface CohortSummary {
  total: number;
  present: number; // includes late & half_day
  late: number;
  absent: number;
  leave: number;
  unmarked: number;
  rate: number;
  isProvisional: boolean;
}

const formatCount = (n: number, isBn: boolean) => (isBn ? toBengaliNumber(n) : String(n));

export const DashboardAttendanceSummary: React.FC<DashboardAttendanceSummaryProps> = React.memo(
  ({ students, staff, isBn, canViewStudents = true, canViewStaff = true }) => {
    const today = getLocalDateString();

    const queryResult = useCanonicalQuery(
      async () => {
        const [studentRows, staffRows, holidays, leaveRequests, savedSettings] = await Promise.all([
          canViewStudents
            ? canonicalDb.studentAttendance.where('date').equals(today).toArray()
            : Promise.resolve([] as StudentAttendance[]),
          canViewStaff
            ? canonicalDb.staffAttendance.where('date').equals(today).toArray()
            : Promise.resolve([] as StaffAttendanceRecord[]),
          canonicalDb.holidays.toArray() as Promise<Holiday[]>,
          canonicalDb.leaveRequests.toArray() as Promise<LeaveRequest[]>,
          DatabaseProvider.getSettings('attendanceStudioSettings') as Promise<Partial<AttendanceStudioSettings> | null>,
        ]);

        const settings: AttendanceStudioSettings = {
          ...DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
          ...(savedSettings || {}),
          weeklyHolidays: Array.isArray(savedSettings?.weeklyHolidays)
            ? savedSettings.weeklyHolidays
            : DEFAULT_ATTENDANCE_STUDIO_SETTINGS.weeklyHolidays,
        };

        return { studentRows, staffRows, holidays, leaveRequests, settings };
      },
      ['studentAttendance', 'staffAttendance', 'holidays', 'leaveRequests', 'settings'],
      [today, canViewStudents, canViewStaff]
    );

    const { studentSummary, staffSummary, holidayInfo } = useMemo(() => {
      const { studentRows, staffRows, holidays, leaveRequests, settings } = queryResult || {
        studentRows: [] as StudentAttendance[],
        staffRows: [] as StaffAttendanceRecord[],
        holidays: [] as Holiday[],
        leaveRequests: [] as LeaveRequest[],
        settings: DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
      };
      const studentHolidayCheck = isHolidayDate(today, holidays, settings.weeklyHolidays, 'student');
      const staffHolidayCheck = isHolidayDate(today, holidays, settings.weeklyHolidays, 'staff');
      const holidayCheck =
        studentHolidayCheck.isHoliday && staffHolidayCheck.isHoliday
          ? studentHolidayCheck
          : { isHoliday: false, holidayName: studentHolidayCheck.holidayName || staffHolidayCheck.holidayName };

      // Student summary (strictly active students eligible on today's date)
      const eligibleStudents = students.filter(
        (st) => isActiveStudent(st) && isPersonActiveOnDate('student', st, today)
      );
      const studentRowById = new Map<string, StudentAttendance>();
      for (const row of studentRows) {
        if (row.studentId) studentRowById.set(row.studentId, row);
      }

      let stPresent = 0;
      let stLate = 0;
      let stAbsent = 0;
      let stLeave = 0;
      let stUnmarked = 0;

      for (const st of eligibleStudents) {
        const rec = studentRowById.get(st.id);
        if (!rec) {
          stUnmarked += 1;
          continue;
        }
        const statusStr = String(rec.status || '');
        if (statusStr === 'present') {
          stPresent += 1;
        } else if (statusStr === 'late') {
          stPresent += 1;
          stLate += 1;
        } else if (statusStr === 'half_day') {
          stPresent += 1;
        } else if (statusStr === 'absent') {
          stAbsent += 1;
        } else if (statusStr === 'leave') {
          stLeave += 1;
        } else {
          stUnmarked += 1;
        }
      }

      const stTotal = eligibleStudents.length;
      const stMarkedDenominator = stTotal - stUnmarked;
      const stRate =
        stTotal > 0 && stMarkedDenominator > 0
          ? Math.round((stPresent / stTotal) * 100)
          : 0;

      // Staff summary (active or on_leave staff eligible on today's date)
      const eligibleStaff = staff.filter(
        (s) =>
          (!s.status || s.status === 'active' || s.status === 'on_leave') &&
          isPersonActiveOnDate('staff', s, today)
      );
      const staffRowById = new Map<string, StaffAttendanceRecord>();
      for (const row of staffRows) {
        if (row.staffId) staffRowById.set(row.staffId, row);
      }

      let sfPresent = 0;
      let sfLate = 0;
      let sfAbsent = 0;
      let sfLeave = 0;
      let sfUnmarked = 0;

      for (const member of eligibleStaff) {
        const rec = staffRowById.get(member.id);
        if (!rec) {
          if (hasApprovedLeaveOnDate(member.id, today, leaveRequests)) {
            sfLeave += 1;
          } else {
            sfUnmarked += 1;
          }
          continue;
        }
        if (rec.status === 'present') {
          sfPresent += 1;
        } else if (rec.status === 'late') {
          sfPresent += 1;
          sfLate += 1;
        } else if (rec.status === 'half_day') {
          sfPresent += 1;
        } else if (rec.status === 'absent') {
          sfAbsent += 1;
        } else if (rec.status === 'leave') {
          sfLeave += 1;
        } else {
          sfUnmarked += 1;
        }
      }

      const sfTotal = eligibleStaff.length;
      const sfMarkedDenominator = sfTotal - sfUnmarked;
      const sfRate =
        sfTotal > 0 && sfMarkedDenominator > 0
          ? Math.round((sfPresent / sfTotal) * 100)
          : 0;

      return {
        holidayInfo: holidayCheck,
        studentSummary: {
          total: stTotal,
          present: stPresent,
          late: stLate,
          absent: stAbsent,
          leave: stLeave,
          unmarked: stUnmarked,
          rate: stRate,
          isProvisional: stUnmarked > 0 && !holidayCheck.isHoliday,
        } satisfies CohortSummary,
        staffSummary: {
          total: sfTotal,
          present: sfPresent,
          late: sfLate,
          absent: sfAbsent,
          leave: sfLeave,
          unmarked: sfUnmarked,
          rate: sfRate,
          isProvisional: sfUnmarked > 0 && !holidayCheck.isHoliday,
        } satisfies CohortSummary,
      };
    }, [queryResult, students, staff, today]);

    if (!canViewStudents && !canViewStaff) return null;

    const renderCohortCard = (
      title: string,
      icon: React.ReactNode,
      summary: CohortSummary,
      to: string,
      accentBorder: string
    ) => (
      <Link
        to={to}
        className={`group block rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors ${accentBorder}`}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 min-w-0">
            {icon}
            <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
              {title}
            </h3>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {holidayInfo.isHoliday ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70">
                <CalendarOff className="w-3 h-3" />
                {isBn ? 'ছুটির দিন' : 'Holiday'}
              </span>
            ) : summary.total > 0 ? (
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border ${
                  summary.isProvisional
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                }`}
              >
                {summary.isProvisional
                  ? isBn
                    ? 'চলমান'
                    : 'In Progress'
                  : isBn
                  ? 'সম্পন্ন'
                  : 'Complete'}
              </span>
            ) : null}
            <span className="text-xs font-bold tabular-nums text-indigo-700 dark:text-indigo-300">
              {summary.total > 0 ? `${formatCount(summary.rate, isBn)}%` : '—'}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors" />
          </div>
        </div>

        <div className="grid grid-cols-5 gap-2 pt-3 text-center">
          <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-1.5 py-2">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate">
              {isBn ? 'মোট' : 'Total'}
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
              {formatCount(summary.total, isBn)}
            </div>
          </div>

          <div className="rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 px-1.5 py-2">
            <div className="text-[10px] font-medium text-emerald-700 dark:text-emerald-400 truncate flex items-center justify-center gap-0.5">
              <UserCheck className="w-3 h-3 shrink-0" />
              <span>{isBn ? 'উপস্থিত' : 'Present'}</span>
            </div>
            <div className="text-sm font-bold text-emerald-800 dark:text-emerald-300 tabular-nums mt-0.5">
              {formatCount(summary.present, isBn)}
            </div>
            {summary.late > 0 && (
              <div className="text-[9px] text-amber-700 dark:text-amber-400 tabular-nums">
                {isBn ? `বিলম্ব ${formatCount(summary.late, true)}` : `${summary.late} late`}
              </div>
            )}
          </div>

          <div className="rounded-lg bg-rose-50/70 dark:bg-rose-950/30 px-1.5 py-2">
            <div className="text-[10px] font-medium text-rose-700 dark:text-rose-400 truncate flex items-center justify-center gap-0.5">
              <UserX className="w-3 h-3 shrink-0" />
              <span>{isBn ? 'অনুপস্থিত' : 'Absent'}</span>
            </div>
            <div className="text-sm font-bold text-rose-800 dark:text-rose-300 tabular-nums mt-0.5">
              {formatCount(summary.absent, isBn)}
            </div>
          </div>

          <div className="rounded-lg bg-sky-50/70 dark:bg-sky-950/30 px-1.5 py-2">
            <div className="text-[10px] font-medium text-sky-700 dark:text-sky-400 truncate flex items-center justify-center gap-0.5">
              <UserMinus className="w-3 h-3 shrink-0" />
              <span>{isBn ? 'ছুটি' : 'Leave'}</span>
            </div>
            <div className="text-sm font-bold text-sky-800 dark:text-sky-300 tabular-nums mt-0.5">
              {formatCount(summary.leave, isBn)}
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-1.5 py-2">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate flex items-center justify-center gap-0.5">
              <Clock className="w-3 h-3 shrink-0" />
              <span>{isBn ? 'বাকি' : 'Unmarked'}</span>
            </div>
            <div className="text-sm font-bold text-slate-700 dark:text-slate-300 tabular-nums mt-0.5">
              {formatCount(summary.unmarked, isBn)}
            </div>
          </div>
        </div>
      </Link>
    );

    return (
      <section aria-label={isBn ? 'আজকের হাজিরা সারসংক্ষেপ' : "Today's Attendance Summary"}>
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'আজকের হাজিরা সারসংক্ষেপ' : "Today's Attendance Summary"}
            </h2>
            {holidayInfo.isHoliday && holidayInfo.holidayName && (
              <span className="text-[11px] text-amber-700 dark:text-amber-300 font-medium">
                • {holidayInfo.holidayName}
              </span>
            )}
          </div>
          <Link
            to="/attendance"
            className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1"
          >
            <span>{isBn ? 'হাজিরা স্টুডিও' : 'Attendance Studio'}</span>
            <ArrowRight className="w-3 h-3" />
          </Link>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {canViewStudents &&
            renderCohortCard(
              isBn ? 'শিক্ষার্থী হাজিরা' : 'Student Attendance',
              <GraduationCap className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />,
              studentSummary,
              '/attendance?tab=students',
              ''
            )}
          {canViewStaff &&
            renderCohortCard(
              isBn ? 'শিক্ষক ও কর্মচারী হাজিরা' : 'Teachers & Staff Attendance',
              <Building2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />,
              staffSummary,
              '/attendance?tab=staff',
              ''
            )}
        </div>
      </section>
    );
  }
);

DashboardAttendanceSummary.displayName = 'DashboardAttendanceSummary';
