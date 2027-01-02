import { canonicalDb as db } from '../../db/canonicalClient';
import {
  computeApplicableWorkingDays,
  getLocalDateString,
  hasApprovedLeaveOnDate,
  isPersonActiveOnDate,
} from './attendanceRulesEngine';
import { getAttendanceStudioSettings, getHolidays, getLeaveRequests } from './attendanceStudioService';
import type {
  AcademicClass,
  AcademicSection,
  AttendancePersonType,
  StaffMember,
  Student,
  StudentAttendance,
} from '../../types';
import type { Holiday, LeaveRequest, StaffAttendanceRecord } from '../../types/staffHr';
import { isActiveStudent } from '../../utils/studentStatus';
import { findClass, findSection, isClassMatch, isSectionMatch } from '../../utils/academicRelations';

export type ConsecutiveAbsencePreset = '3d' | '4d' | '5d' | '1w' | '15d' | '1m' | 'custom';

export interface ConsecutiveAbsenceRow {
  personId: string;
  personType: AttendancePersonType;
  name: string;
  nameBn?: string;
  rollOrId: string;
  classId?: string;
  className: string;
  sectionName?: string;
  guardianPhone?: string;
  workingDays: number;
  totalAbsentDays: number;
  unmarkedDays: number;
  currentConsecutiveAbsent: number;
  maxConsecutiveAbsent: number;
  streakStartDate?: string;
  streakEndDate?: string;
  hasIncompleteData: boolean;
}

export interface HighestAttendanceRow {
  rank: number;
  personId: string;
  personType: AttendancePersonType;
  name: string;
  nameBn?: string;
  rollOrId: string;
  classId?: string;
  className: string;
  sectionName?: string;
  workingDays: number;
  markedDays: number;
  coveragePct: number;
  presentDays: number;
  lateDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  unmarkedDays: number;
  attendancePct: number;
  isIncomplete: boolean;
}

function shiftCalendarDays(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return getLocalDateString(dt);
}

/**
 * Resolves absence preset thresholds dynamically using the institution's actual applicable
 * working days (accounting for configurable weekly holidays and person-scoped annual holidays)
 * instead of hardcoded 6 / 12 / 22 day assumptions.
 */
export function resolveConsecutivePresetThreshold(
  preset: ConsecutiveAbsencePreset,
  customDays = 3,
  calendarContext?: {
    referenceDate?: string;
    holidays?: Holiday[];
    weeklyHolidays?: number[];
    personType?: AttendancePersonType;
  }
): { minWorkingDays: number; lookbackCalendarDays: number; labelBn: string; labelEn: string } {
  const refDate = calendarContext?.referenceDate || getLocalDateString();
  const holidays = calendarContext?.holidays || [];
  const weeklyHolidays = calendarContext?.weeklyHolidays ?? [5, 6];
  const personType = calendarContext?.personType;

  const countWorkingDaysInLast = (calendarSpan: number): number => {
    const start = shiftCalendarDays(refDate, -(calendarSpan - 1));
    const days = computeApplicableWorkingDays({
      startDate: start,
      endDate: refDate,
      holidays,
      weeklyHolidays,
      capAtDate: refDate,
      personType,
    });
    return Math.max(1, days.length);
  };

  switch (preset) {
    case '3d':
      return { minWorkingDays: 3, lookbackCalendarDays: 30, labelBn: 'টানা ৩ কার্যদিবস', labelEn: '3 Working Days' };
    case '4d':
      return { minWorkingDays: 4, lookbackCalendarDays: 30, labelBn: 'টানা ৪ কার্যদিবস', labelEn: '4 Working Days' };
    case '5d':
      return { minWorkingDays: 5, lookbackCalendarDays: 30, labelBn: 'টানা ৫ কার্যদিবস', labelEn: '5 Working Days' };
    case '1w': {
      const wd = countWorkingDaysInLast(7);
      return {
        minWorkingDays: wd,
        lookbackCalendarDays: 30,
        labelBn: `টানা ১ সপ্তাহ (${wd} কার্যদিবস)`,
        labelEn: `1 Week (${wd} Working Days)`,
      };
    }
    case '15d': {
      const wd = countWorkingDaysInLast(15);
      return {
        minWorkingDays: wd,
        lookbackCalendarDays: 45,
        labelBn: `টানা ১৫ দিন (${wd} কার্যদিবস)`,
        labelEn: `15 Days (${wd} Working Days)`,
      };
    }
    case '1m': {
      const wd = countWorkingDaysInLast(30);
      return {
        minWorkingDays: wd,
        lookbackCalendarDays: 60,
        labelBn: `টানা ১ মাস (${wd} কার্যদিবস)`,
        labelEn: `1 Month (${wd} Working Days)`,
      };
    }
    case 'custom':
    default: {
      const days = Math.max(1, Math.min(180, Math.floor(Number(customDays) || 3)));
      return {
        minWorkingDays: days,
        lookbackCalendarDays: Math.max(30, days * 2),
        labelBn: `টানা ${days} কার্যদিবস`,
        labelEn: `${days} Working Days`,
      };
    }
  }
}

/**
 * Pure, deterministic streak evaluator over ordered applicable working days.
 * - Holidays & weekly offs are already excluded from `workingDays`, so Thu absent + Fri/Sat off + Sun absent = 2 consecutive working days.
 * - Unmarked working days break confirmed absence streaks and flag `hasIncompleteData = true`.
 * - Present, late, half_day, and approved leave reset the absence streak.
 */
export function evaluateAbsenceStreaks(
  workingDays: string[],
  statusByDate: Map<string, string>
): {
  totalAbsentDays: number;
  unmarkedDays: number;
  currentConsecutiveAbsent: number;
  maxConsecutiveAbsent: number;
  streakStartDate?: string;
  streakEndDate?: string;
  hasIncompleteData: boolean;
} {
  let totalAbsentDays = 0;
  let unmarkedDays = 0;
  let currentStreak = 0;
  let currentStart: string | undefined;
  let maxStreak = 0;
  let maxStart: string | undefined;
  let maxEnd: string | undefined;

  for (const date of workingDays) {
    const status = statusByDate.get(date);
    if (status === 'absent') {
      totalAbsentDays += 1;
      if (currentStreak === 0) currentStart = date;
      currentStreak += 1;
      if (currentStreak > maxStreak) {
        maxStreak = currentStreak;
        maxStart = currentStart;
        maxEnd = date;
      }
    } else if (!status || status === 'unmarked') {
      unmarkedDays += 1;
      currentStreak = 0;
      currentStart = undefined;
    } else {
      currentStreak = 0;
      currentStart = undefined;
    }
  }

  return {
    totalAbsentDays,
    unmarkedDays,
    currentConsecutiveAbsent: currentStreak,
    maxConsecutiveAbsent: maxStreak,
    streakStartDate: maxStart,
    streakEndDate: maxEnd,
    hasIncompleteData: unmarkedDays > 0,
  };
}

/**
 * Pure ranker for Highest Attendance reports.
 * - Weighted attendancePct = (present + late + halfDay * 0.5) / workingDays * 100
 * - Enforces minimum working days and coverage % so incomplete registers never produce fake 100% winners.
 * - Ties share the exact same rank (1, 1, 3...).
 */
export function rankHighestAttendanceRows(
  rows: Omit<HighestAttendanceRow, 'rank'>[],
  options?: { minWorkingDays?: number; minCoveragePct?: number; excludeIncomplete?: boolean }
): HighestAttendanceRow[] {
  const minWorkingDays = options?.minWorkingDays ?? 1;
  const minCoveragePct = options?.minCoveragePct ?? 80;
  const excludeIncomplete = options?.excludeIncomplete ?? true;

  const eligible = rows.filter((r) => {
    if (r.workingDays < minWorkingDays) return false;
    if (excludeIncomplete && r.coveragePct < minCoveragePct) return false;
    return true;
  });

  eligible.sort((a, b) => {
    if (b.attendancePct !== a.attendancePct) return b.attendancePct - a.attendancePct;
    if (b.presentDays !== a.presentDays) return b.presentDays - a.presentDays;
    if (a.lateDays !== b.lateDays) return a.lateDays - b.lateDays;
    return a.rollOrId.localeCompare(b.rollOrId, undefined, { numeric: true });
  });

  const ranked: HighestAttendanceRow[] = [];
  let prevScore: string | null = null;
  let currentRank = 0;

  eligible.forEach((row, idx) => {
    const scoreKey = `${row.attendancePct}|${row.presentDays}|${row.lateDays}`;
    if (scoreKey !== prevScore) {
      currentRank = idx + 1;
      prevScore = scoreKey;
    }
    ranked.push({ ...row, rank: currentRank });
  });

  return ranked;
}

export async function buildConsecutiveAbsenceReport(params: {
  personType: AttendancePersonType;
  startDate: string;
  endDate: string;
  mode: 'consecutive' | 'total';
  streakScope?: 'current' | 'historical';
  minThreshold: number;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  sections: AcademicSection[];
  classId?: string;
  sectionId?: string;
  academicSessionId?: string;
  isBn?: boolean;
}): Promise<{ rows: ConsecutiveAbsenceRow[]; workingDaysCount: number }> {
  const today = getLocalDateString();
  const effectiveEnd = params.endDate > today ? today : params.endDate;
  if (params.startDate > effectiveEnd) {
    return { rows: [], workingDaysCount: 0 };
  }

  const [settings, holidays, leaveRequests] = await Promise.all([
    getAttendanceStudioSettings(),
    getHolidays(),
    params.personType === 'staff' ? getLeaveRequests() : Promise.resolve([] as LeaveRequest[]),
  ]);

  const baseWorkingDays = computeApplicableWorkingDays({
    startDate: params.startDate,
    endDate: effectiveEnd,
    holidays,
    weeklyHolidays: settings.weeklyHolidays,
    capAtDate: today,
    personType: params.personType,
  });

  if (baseWorkingDays.length === 0) {
    return { rows: [], workingDaysCount: 0 };
  }

  const streakScope = params.streakScope || 'historical';
  const pickMetric = (streak: ReturnType<typeof evaluateAbsenceStreaks>) =>
    params.mode === 'consecutive'
      ? streakScope === 'current'
        ? streak.currentConsecutiveAbsent
        : streak.maxConsecutiveAbsent
      : streak.totalAbsentDays;

  if (params.personType === 'student') {
    const rawRows = (await db.studentAttendance
      .where('date')
      .between(params.startDate, effectiveEnd, true, true)
      .toArray()) as StudentAttendance[];

    const byStudent = new Map<string, Map<string, string>>();
    for (const r of rawRows) {
      if (!r.studentId || !r.date) continue;
      let m = byStudent.get(r.studentId);
      if (!m) {
        m = new Map<string, string>();
        byStudent.set(r.studentId, m);
      }
      m.set(r.date, String(r.status || 'unmarked'));
    }

    const scopedStudents = params.students.filter((st) => {
      if (!isActiveStudent(st)) return false;
      if (params.classId && params.classId !== 'all' && !isClassMatch(st, params.classId, params.classes)) {
        return false;
      }
      if (params.sectionId && params.sectionId !== 'all' && !isSectionMatch(st, params.sectionId, params.sections)) {
        return false;
      }
      if (params.academicSessionId && params.academicSessionId !== 'all') {
        const sid = st.sessionId || st.session;
        if (sid && sid !== params.academicSessionId) return false;
      }
      return true;
    });

    const out: ConsecutiveAbsenceRow[] = [];
    for (const st of scopedStudents) {
      const personWorkingDays = baseWorkingDays.filter((d) => isPersonActiveOnDate('student', st, d));
      if (personWorkingDays.length === 0) continue;
      const statusMap = byStudent.get(st.id) || new Map<string, string>();
      const streak = evaluateAbsenceStreaks(personWorkingDays, statusMap);

      const metric = pickMetric(streak);
      if (metric < params.minThreshold) continue;

      const cls = findClass(st.classId || st.class, params.classes);
      const sec = findSection(st.sectionId || st.section, params.sections);
      out.push({
        personId: st.id,
        personType: 'student',
        name: st.name,
        nameBn: st.nameBn,
        rollOrId: st.roll || st.studentId || st.id,
        classId: cls?.id || st.classId,
        className: cls ? (params.isBn ? cls.nameBn || cls.name : cls.name) : st.class || '—',
        sectionName: sec ? (params.isBn ? sec.nameBn || sec.name : sec.name) : st.section || undefined,
        guardianPhone: st.guardianMobile || st.mobile || st.fatherMobile || st.motherMobile,
        workingDays: personWorkingDays.length,
        ...streak,
      });
    }

    out.sort((a, b) =>
      params.mode === 'consecutive'
        ? streakScope === 'current'
          ? b.currentConsecutiveAbsent - a.currentConsecutiveAbsent || b.maxConsecutiveAbsent - a.maxConsecutiveAbsent
          : b.maxConsecutiveAbsent - a.maxConsecutiveAbsent || b.totalAbsentDays - a.totalAbsentDays
        : b.totalAbsentDays - a.totalAbsentDays || b.maxConsecutiveAbsent - a.maxConsecutiveAbsent
    );
    return { rows: out, workingDaysCount: baseWorkingDays.length };
  }

  // Staff path
  const rawRows = (await db.staffAttendance
    .where('date')
    .between(params.startDate, effectiveEnd, true, true)
    .toArray()) as StaffAttendanceRecord[];

  const byStaff = new Map<string, Map<string, string>>();
  for (const r of rawRows) {
    if (!r.staffId || !r.date) continue;
    let m = byStaff.get(r.staffId);
    if (!m) {
      m = new Map<string, string>();
      byStaff.set(r.staffId, m);
    }
    m.set(r.date, String(r.status || 'unmarked'));
  }

  const activeStaff = params.staff.filter((s) => !s.status || s.status === 'active' || s.status === 'on_leave');
  const out: ConsecutiveAbsenceRow[] = [];

  for (const member of activeStaff) {
    const personWorkingDays = baseWorkingDays.filter((d) => isPersonActiveOnDate('staff', member, d));
    if (personWorkingDays.length === 0) continue;
    const statusMap = new Map(byStaff.get(member.id) || []);
    for (const d of personWorkingDays) {
      if (!statusMap.has(d) && hasApprovedLeaveOnDate(member.id, d, leaveRequests)) {
        statusMap.set(d, 'leave');
      }
    }
    const streak = evaluateAbsenceStreaks(personWorkingDays, statusMap);
    const metric = pickMetric(streak);
    if (metric < params.minThreshold) continue;

    out.push({
      personId: member.id,
      personType: 'staff',
      name: member.name,
      nameBn: member.nameBn,
      rollOrId: member.customStaffId || member.id,
      className: params.isBn ? member.designationBn || member.designation || '—' : member.designation || '—',
      guardianPhone: member.mobile,
      workingDays: personWorkingDays.length,
      ...streak,
    });
  }

  out.sort((a, b) =>
    params.mode === 'consecutive'
      ? streakScope === 'current'
        ? b.currentConsecutiveAbsent - a.currentConsecutiveAbsent || b.maxConsecutiveAbsent - a.maxConsecutiveAbsent
        : b.maxConsecutiveAbsent - a.maxConsecutiveAbsent || b.totalAbsentDays - a.totalAbsentDays
      : b.totalAbsentDays - a.totalAbsentDays || b.maxConsecutiveAbsent - a.maxConsecutiveAbsent
  );
  return { rows: out, workingDaysCount: baseWorkingDays.length };
}

export async function buildHighestAttendanceReport(params: {
  personType: AttendancePersonType;
  startDate: string;
  endDate: string;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  sections: AcademicSection[];
  classId?: string;
  sectionId?: string;
  academicSessionId?: string;
  minCoveragePct?: number;
  excludeIncomplete?: boolean;
  isBn?: boolean;
}): Promise<{ rows: HighestAttendanceRow[]; workingDaysCount: number }> {
  const today = getLocalDateString();
  const effectiveEnd = params.endDate > today ? today : params.endDate;
  if (params.startDate > effectiveEnd) {
    return { rows: [], workingDaysCount: 0 };
  }

  const [settings, holidays, leaveRequests] = await Promise.all([
    getAttendanceStudioSettings(),
    getHolidays(),
    params.personType === 'staff' ? getLeaveRequests() : Promise.resolve([] as LeaveRequest[]),
  ]);

  const baseWorkingDays = computeApplicableWorkingDays({
    startDate: params.startDate,
    endDate: effectiveEnd,
    holidays,
    weeklyHolidays: settings.weeklyHolidays,
    capAtDate: today,
    personType: params.personType,
  });

  if (baseWorkingDays.length === 0) {
    return { rows: [], workingDaysCount: 0 };
  }

  const rawDrafts: Omit<HighestAttendanceRow, 'rank'>[] = [];

  if (params.personType === 'student') {
    const rawRows = (await db.studentAttendance
      .where('date')
      .between(params.startDate, effectiveEnd, true, true)
      .toArray()) as StudentAttendance[];

    const byStudent = new Map<string, Map<string, string>>();
    for (const r of rawRows) {
      if (!r.studentId || !r.date) continue;
      let m = byStudent.get(r.studentId);
      if (!m) {
        m = new Map<string, string>();
        byStudent.set(r.studentId, m);
      }
      m.set(r.date, String(r.status || 'unmarked'));
    }

    const scopedStudents = params.students.filter((st) => {
      if (!isActiveStudent(st)) return false;
      if (params.classId && params.classId !== 'all' && !isClassMatch(st, params.classId, params.classes)) {
        return false;
      }
      if (params.sectionId && params.sectionId !== 'all' && !isSectionMatch(st, params.sectionId, params.sections)) {
        return false;
      }
      if (params.academicSessionId && params.academicSessionId !== 'all') {
        const sid = st.sessionId || st.session;
        if (sid && sid !== params.academicSessionId) return false;
      }
      return true;
    });

    for (const st of scopedStudents) {
      const personWorkingDays = baseWorkingDays.filter((d) => isPersonActiveOnDate('student', st, d));
      if (personWorkingDays.length === 0) continue;
      const statusMap = byStudent.get(st.id) || new Map<string, string>();

      let presentDays = 0;
      let lateDays = 0;
      let halfDays = 0;
      let absentDays = 0;
      let leaveDays = 0;
      let unmarkedDays = 0;

      for (const d of personWorkingDays) {
        const s = statusMap.get(d);
        if (s === 'present') presentDays += 1;
        else if (s === 'late') {
          presentDays += 1;
          lateDays += 1;
        } else if (s === 'half_day') halfDays += 1;
        else if (s === 'absent') absentDays += 1;
        else if (s === 'leave') leaveDays += 1;
        else unmarkedDays += 1;
      }

      const markedDays = personWorkingDays.length - unmarkedDays;
      const coveragePct = Math.round((markedDays / personWorkingDays.length) * 1000) / 10;
      const effectivePresent = presentDays + halfDays * 0.5;
      const attendancePct = Math.min(100, Math.round((effectivePresent / personWorkingDays.length) * 1000) / 10);

      const cls = findClass(st.classId || st.class, params.classes);
      const sec = findSection(st.sectionId || st.section, params.sections);

      rawDrafts.push({
        personId: st.id,
        personType: 'student',
        name: st.name,
        nameBn: st.nameBn,
        rollOrId: st.roll || st.studentId || st.id,
        classId: cls?.id || st.classId,
        className: cls ? (params.isBn ? cls.nameBn || cls.name : cls.name) : st.class || '—',
        sectionName: sec ? (params.isBn ? sec.nameBn || sec.name : sec.name) : st.section || undefined,
        workingDays: personWorkingDays.length,
        markedDays,
        coveragePct,
        presentDays,
        lateDays,
        halfDays,
        absentDays,
        leaveDays,
        unmarkedDays,
        attendancePct,
        isIncomplete: coveragePct < (params.minCoveragePct ?? 80),
      });
    }
  } else {
    const rawRows = (await db.staffAttendance
      .where('date')
      .between(params.startDate, effectiveEnd, true, true)
      .toArray()) as StaffAttendanceRecord[];

    const byStaff = new Map<string, Map<string, string>>();
    for (const r of rawRows) {
      if (!r.staffId || !r.date) continue;
      let m = byStaff.get(r.staffId);
      if (!m) {
        m = new Map<string, string>();
        byStaff.set(r.staffId, m);
      }
      m.set(r.date, String(r.status || 'unmarked'));
    }

    const activeStaff = params.staff.filter((s) => !s.status || s.status === 'active' || s.status === 'on_leave');
    for (const member of activeStaff) {
      const personWorkingDays = baseWorkingDays.filter((d) => isPersonActiveOnDate('staff', member, d));
      if (personWorkingDays.length === 0) continue;
      const statusMap = new Map(byStaff.get(member.id) || []);

      let presentDays = 0;
      let lateDays = 0;
      let halfDays = 0;
      let absentDays = 0;
      let leaveDays = 0;
      let unmarkedDays = 0;

      for (const d of personWorkingDays) {
        let s = statusMap.get(d);
        if (!s && hasApprovedLeaveOnDate(member.id, d, leaveRequests)) s = 'leave';
        if (s === 'present') presentDays += 1;
        else if (s === 'late') {
          presentDays += 1;
          lateDays += 1;
        } else if (s === 'half_day') halfDays += 1;
        else if (s === 'absent') absentDays += 1;
        else if (s === 'leave') leaveDays += 1;
        else unmarkedDays += 1;
      }

      const markedDays = personWorkingDays.length - unmarkedDays;
      const coveragePct = Math.round((markedDays / personWorkingDays.length) * 1000) / 10;
      const effectivePresent = presentDays + halfDays * 0.5;
      const attendancePct = Math.min(100, Math.round((effectivePresent / personWorkingDays.length) * 1000) / 10);

      rawDrafts.push({
        personId: member.id,
        personType: 'staff',
        name: member.name,
        nameBn: member.nameBn,
        rollOrId: member.customStaffId || member.id,
        className: params.isBn ? member.designationBn || member.designation || '—' : member.designation || '—',
        workingDays: personWorkingDays.length,
        markedDays,
        coveragePct,
        presentDays,
        lateDays,
        halfDays,
        absentDays,
        leaveDays,
        unmarkedDays,
        attendancePct,
        isIncomplete: coveragePct < (params.minCoveragePct ?? 80),
      });
    }
  }

  const ranked = rankHighestAttendanceRows(rawDrafts, {
    minWorkingDays: 1,
    minCoveragePct: params.minCoveragePct ?? 80,
    excludeIncomplete: params.excludeIncomplete ?? false,
  });

  return { rows: ranked, workingDaysCount: baseWorkingDays.length };
}

export type AttendanceReportPeriod = 'daily' | 'weekly' | 'monthly' | 'annual';

export function resolvePeriodDateRange(
  period: AttendanceReportPeriod,
  referenceDate: string = getLocalDateString()
): { startDate: string; endDate: string } {
  const [y, m, d] = referenceDate.split('-').map(Number);
  if (period === 'daily') {
    return { startDate: referenceDate, endDate: referenceDate };
  }
  if (period === 'weekly') {
    return { startDate: shiftCalendarDays(referenceDate, -6), endDate: referenceDate };
  }
  if (period === 'monthly') {
    const ym = `${y}-${String(m || 1).padStart(2, '0')}`;
    const lastDay = new Date(y, m || 1, 0).getDate();
    return { startDate: `${ym}-01`, endDate: `${ym}-${String(lastDay).padStart(2, '0')}` };
  }
  return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
}

/**
 * Unified Daily / Weekly / Monthly / Annual Attendance Summary Report builder.
 * Uses the exact same working-day engine, person-scoped holidays, and weighted attendance %
 * across Dashboard, Student Profile, Staff Profile, Reports, PDF, and Excel.
 */
export async function buildPeriodAttendanceSummaryReport(params: {
  period: AttendanceReportPeriod;
  referenceDate?: string;
  personType: AttendancePersonType;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  sections: AcademicSection[];
  classId?: string;
  sectionId?: string;
  academicSessionId?: string;
  isBn?: boolean;
}): Promise<{
  period: AttendanceReportPeriod;
  startDate: string;
  endDate: string;
  workingDaysCount: number;
  rows: HighestAttendanceRow[];
  aggregate: {
    totalPeople: number;
    totalPresent: number;
    totalLate: number;
    totalHalfDay: number;
    totalAbsent: number;
    totalLeave: number;
    totalUnmarked: number;
    averageAttendancePct: number;
  };
}> {
  const { startDate, endDate } = resolvePeriodDateRange(params.period, params.referenceDate);
  const res = await buildHighestAttendanceReport({
    personType: params.personType,
    startDate,
    endDate,
    students: params.students,
    staff: params.staff,
    classes: params.classes,
    sections: params.sections,
    classId: params.classId,
    sectionId: params.sectionId,
    academicSessionId: params.academicSessionId,
    minCoveragePct: 0,
    excludeIncomplete: false,
    isBn: params.isBn,
  });

  let totalPresent = 0;
  let totalLate = 0;
  let totalHalfDay = 0;
  let totalAbsent = 0;
  let totalLeave = 0;
  let totalUnmarked = 0;
  let pctSum = 0;

  for (const r of res.rows) {
    totalPresent += r.presentDays;
    totalLate += r.lateDays;
    totalHalfDay += r.halfDays;
    totalAbsent += r.absentDays;
    totalLeave += r.leaveDays;
    totalUnmarked += r.unmarkedDays;
    pctSum += r.attendancePct;
  }

  return {
    period: params.period,
    startDate,
    endDate,
    workingDaysCount: res.workingDaysCount,
    rows: res.rows,
    aggregate: {
      totalPeople: res.rows.length,
      totalPresent,
      totalLate,
      totalHalfDay,
      totalAbsent,
      totalLeave,
      totalUnmarked,
      averageAttendancePct: res.rows.length > 0 ? Math.round((pctSum / res.rows.length) * 10) / 10 : 0,
    },
  };
}
