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

export function resolveConsecutivePresetThreshold(
  preset: ConsecutiveAbsencePreset,
  customDays = 3
): { minWorkingDays: number; lookbackCalendarDays: number; labelBn: string; labelEn: string } {
  switch (preset) {
    case '3d':
      return { minWorkingDays: 3, lookbackCalendarDays: 30, labelBn: 'টানা ৩ কার্যদিবস', labelEn: '3 Working Days' };
    case '4d':
      return { minWorkingDays: 4, lookbackCalendarDays: 30, labelBn: 'টানা ৪ কার্যদিবস', labelEn: '4 Working Days' };
    case '5d':
      return { minWorkingDays: 5, lookbackCalendarDays: 30, labelBn: 'টানা ৫ কার্যদিবস', labelEn: '5 Working Days' };
    case '1w':
      return { minWorkingDays: 6, lookbackCalendarDays: 30, labelBn: 'টানা ১ সপ্তাহ (৬ কার্যদিবস)', labelEn: '1 Week (6 Working Days)' };
    case '15d':
      return { minWorkingDays: 12, lookbackCalendarDays: 45, labelBn: 'টানা ১৫ দিন (১২ কার্যদিবস)', labelEn: '15 Days (12 Working Days)' };
    case '1m':
      return { minWorkingDays: 22, lookbackCalendarDays: 60, labelBn: 'টানা ১ মাস (২২ কার্যদিবস)', labelEn: '1 Month (22 Working Days)' };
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
  });

  if (baseWorkingDays.length === 0) {
    return { rows: [], workingDaysCount: 0 };
  }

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

      const metric = params.mode === 'consecutive' ? streak.maxConsecutiveAbsent : streak.totalAbsentDays;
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
        ? b.maxConsecutiveAbsent - a.maxConsecutiveAbsent || b.totalAbsentDays - a.totalAbsentDays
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
    const metric = params.mode === 'consecutive' ? streak.maxConsecutiveAbsent : streak.totalAbsentDays;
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
      ? b.maxConsecutiveAbsent - a.maxConsecutiveAbsent || b.totalAbsentDays - a.totalAbsentDays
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
