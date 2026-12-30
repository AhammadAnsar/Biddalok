import type {
  AttendanceRawEvent,
  AttendanceShiftRule,
  AttendanceStudioSettings,
  DerivedDailyAttendance,
} from '../../types/attendance';
import type { Holiday, LeaveRequest } from '../../types/staffHr';

export const DEFAULT_ATTENDANCE_STUDIO_SETTINGS: AttendanceStudioSettings = {
  weeklyHolidays: [5, 6], // Configurable in Leave & Corrections -> Rules (never hardcoded in logic)
  autoMarkAbsentAfterClosing: false,
  stipendMinAttendancePct: null, // Configurable by institution; never hardcoded
  smsEnabled: false, // Strictly OFF by default until explicitly configured & tested
  smsTriggerOnIn: true,
  smsTriggerOnOut: true,
  smsTriggerOnAbsent: false,
  smsProviderType: 'disabled',
  smsTemplateInBn: '{name} আজ {time}-এ প্রতিষ্ঠানে প্রবেশ করেছে। - {institution}',
  smsTemplateOutBn: '{name} আজ {time}-এ প্রতিষ্ঠান ত্যাগ করেছে। - {institution}',
  smsTemplateAbsentBn: '{name} আজ ({date}) প্রতিষ্ঠানে অনুপস্থিত রয়েছে। - {institution}',
  smsMaxRetries: 3,
};

export function createDefaultShiftRule(overrides?: Partial<AttendanceShiftRule>): AttendanceShiftRule {
  const now = new Date().toISOString();
  return {
    id: 'shift_default_morning',
    name: 'General Shift',
    nameBn: 'সাধারণ শিফট',
    targetType: 'all',
    startTime: '09:00',
    endTime: '16:00',
    graceMinutes: 15,
    earlyLeaveMinutes: 15,
    duplicatePunchWindowMinutes: 5,
    minOutGapMinutes: 30,
    closingTime: '11:30',
    allowFirstLastDerivation: true,
    isDefault: true,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export function buildRawEventIdempotencyKey(
  deviceId: string,
  deviceUserId: string,
  punchedAt: string,
  punchState: number
): string {
  return `${String(deviceId).trim()}|${String(deviceUserId).trim()}|${String(punchedAt).trim()}|${Number(punchState) || 0}`;
}

export function parseTimeToMinutes(hhmm: string | undefined): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const trimmed = hhmm.trim();
  const m24 = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (m24) {
    const h = Number(m24[1]);
    const m = Number(m24[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 60 + m;
  }
  const m12 = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m12) {
    let h = Number(m12[1]);
    const m = Number(m12[2]);
    const meridiem = m12[3].toUpperCase();
    if (meridiem === 'PM' && h < 12) h += 12;
    if (meridiem === 'AM' && h === 12) h = 0;
    return h * 60 + m;
  }
  return null;
}

export function extractHHmmFromIso(iso: string): string {
  if (!iso) return '';
  const m = iso.match(/T(\d{2}:\d{2})/);
  if (m) return m[1];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function getLocalDateString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isHolidayDate(
  dateStr: string,
  holidays: Holiday[],
  weeklyHolidays: number[]
): { isHoliday: boolean; holidayName?: string } {
  const explicit = holidays.find((h) => h.date === dateStr);
  if (explicit) {
    if (explicit.isWorkingDay) return { isHoliday: false };
    return { isHoliday: true, holidayName: explicit.nameBn || explicit.name };
  }
  const parts = dateStr.split('-').map(Number);
  if (parts.length === 3) {
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    if (weeklyHolidays.includes(dt.getDay())) {
      return { isHoliday: true, holidayName: 'Weekly Holiday' };
    }
  }
  return { isHoliday: false };
}

export function hasApprovedLeaveOnDate(
  personId: string,
  dateStr: string,
  leaveRequests: LeaveRequest[]
): LeaveRequest | undefined {
  return leaveRequests.find(
    (l) =>
      l.staffId === personId &&
      l.status === 'approved' &&
      l.startDate <= dateStr &&
      l.endDate >= dateStr
  );
}

/**
 * Deterministic IN/OUT & daily status derivation from raw punches.
 * Invariants:
 * 1. Explicit Check-Out (punchState === 1) is always honored as OUT (if distinct from IN or after duplicate window).
 * 2. A single punch is NEVER treated as OUT.
 * 3. Rapid duplicate punches within `duplicatePunchWindowMinutes` are ignored and NEVER treated as OUT.
 * 4. When `allowFirstLastDerivation` is enabled and all punches have default `punchState === 0`,
 *    a subsequent punch becomes OUT ONLY if elapsed time from IN >= `minOutGapMinutes`.
 * 5. When no punches exist, never mark absent before `closingTime` (or when `autoMarkAbsentAfterClosing` is false).
 */
export function deriveDailyAttendanceFromEvents(params: {
  date: string;
  events: AttendanceRawEvent[];
  shift: AttendanceShiftRule;
  isHoliday?: boolean;
  hasApprovedLeave?: boolean;
  now?: Date;
  autoMarkAbsentAfterClosing?: boolean;
}): DerivedDailyAttendance {
  const {
    date,
    events,
    shift,
    isHoliday = false,
    hasApprovedLeave = false,
    now = new Date(),
    autoMarkAbsentAfterClosing = false,
  } = params;

  const sorted = [...events]
    .filter((e) => e.date === date)
    .sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));

  if (sorted.length === 0) {
    if (hasApprovedLeave) {
      return {
        status: 'leave',
        inTime: '',
        outTime: '',
        isLate: false,
        lateMinutes: 0,
        isEarlyLeave: false,
        earlyLeaveMinutes: 0,
        missingIn: false,
        missingOut: false,
        leaveConflict: false,
        workedMinutes: null,
        rawEventCount: 0,
        validPunchCount: 0,
        ignoredDuplicateCount: 0,
      };
    }
    if (isHoliday) {
      return {
        status: 'holiday',
        inTime: '',
        outTime: '',
        isLate: false,
        lateMinutes: 0,
        isEarlyLeave: false,
        earlyLeaveMinutes: 0,
        missingIn: false,
        missingOut: false,
        leaveConflict: false,
        workedMinutes: null,
        rawEventCount: 0,
        validPunchCount: 0,
        ignoredDuplicateCount: 0,
      };
    }

    // Closing-rule check: never auto-mark future dates or pre-closing today as absent
    const todayStr = getLocalDateString(now);
    const closingMins = parseTimeToMinutes(shift.closingTime) ?? 11 * 60 + 30;
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const isPastClosing =
      date < todayStr || (date === todayStr && nowMins >= closingMins);

    return {
      status: autoMarkAbsentAfterClosing && isPastClosing ? 'absent' : 'unmarked',
      inTime: '',
      outTime: '',
      isLate: false,
      lateMinutes: 0,
      isEarlyLeave: false,
      earlyLeaveMinutes: 0,
      missingIn: false,
      missingOut: false,
      leaveConflict: false,
      workedMinutes: null,
      rawEventCount: 0,
      validPunchCount: 0,
      ignoredDuplicateCount: 0,
    };
  }

  // Deduplicate rapid double-punches within duplicatePunchWindowMinutes
  const dupWindowMs = Math.max(0, shift.duplicatePunchWindowMinutes) * 60_000;
  const minOutGapMs = Math.max(shift.duplicatePunchWindowMinutes, shift.minOutGapMinutes) * 60_000;

  const deduped: AttendanceRawEvent[] = [];
  let ignoredDuplicateCount = 0;

  for (const ev of sorted) {
    if (deduped.length === 0) {
      deduped.push(ev);
      continue;
    }
    const prev = deduped[deduped.length - 1];
    const diffMs = new Date(ev.punchedAt).getTime() - new Date(prev.punchedAt).getTime();
    if (ev.punchState === prev.punchState && diffMs >= 0 && diffMs < dupWindowMs) {
      ignoredDuplicateCount++;
      continue;
    }
    deduped.push(ev);
  }

  // Separate explicit IN (punchState === 0 or 3 or 4) vs explicit OUT (punchState === 1 or 2 or 5)
  const explicitIns = deduped.filter((e) => e.punchState === 0 || e.punchState === 3 || e.punchState === 4);
  const explicitOuts = deduped.filter((e) => e.punchState === 1 || e.punchState === 5);

  let inEvent: AttendanceRawEvent | null = explicitIns[0] || null;
  let outEvent: AttendanceRawEvent | null = null;

  if (explicitOuts.length > 0) {
    // Honor latest explicit OUT; if IN exists, ensure OUT is chronologically after IN
    const validOuts = inEvent
      ? explicitOuts.filter((e) => e.id !== inEvent!.id && e.punchedAt >= inEvent!.punchedAt)
      : explicitOuts;
    outEvent = validOuts[validOuts.length - 1] || null;
  } else if (inEvent && shift.allowFirstLastDerivation && deduped.length >= 2) {
    // First/last punch rule: NEVER treat a single punch or a punch within minOutGapMinutes as OUT
    const inMs = new Date(inEvent.punchedAt).getTime();
    const lastEvent = deduped[deduped.length - 1];
    const gapMs = new Date(lastEvent.punchedAt).getTime() - inMs;
    if (lastEvent.id !== inEvent.id && gapMs >= minOutGapMs) {
      outEvent = lastEvent;
    }
  }

  // CRITICAL INVARIANT: OUT-only punches MUST NOT invent IN
  const inTime = inEvent ? extractHHmmFromIso(inEvent.punchedAt) : '';
  const outTime = outEvent ? extractHHmmFromIso(outEvent.punchedAt) : '';
  const missingIn = !inTime && Boolean(outTime);
  const missingOut = Boolean(inTime) && !outTime;

  const startMins = parseTimeToMinutes(shift.startTime) ?? 9 * 60;
  const endMins = parseTimeToMinutes(shift.endTime) ?? 16 * 60;
  const inMins = parseTimeToMinutes(inTime);
  const outMins = parseTimeToMinutes(outTime);

  let isLate = false;
  let lateMinutes = 0;
  if (inMins !== null && inMins > startMins + shift.graceMinutes) {
    isLate = true;
    lateMinutes = inMins - startMins;
  }

  let isEarlyLeave = false;
  let earlyLeaveMinutes = 0;
  if (outMins !== null && outMins < endMins - shift.earlyLeaveMinutes) {
    isEarlyLeave = true;
    earlyLeaveMinutes = endMins - outMins;
  }

  const workedMinutes =
    inMins !== null && outMins !== null && outMins >= inMins ? outMins - inMins : null;

  const fullShiftMins = Math.max(60, endMins - startMins);
  const isHalfDay =
    workedMinutes !== null && workedMinutes > 0 && workedMinutes < Math.floor(fullShiftMins * 0.5);

  const status = isHalfDay ? 'half_day' : isLate ? 'late' : 'present';

  return {
    status,
    inTime,
    outTime,
    isLate,
    lateMinutes,
    isEarlyLeave,
    earlyLeaveMinutes,
    missingIn,
    missingOut,
    leaveConflict: Boolean(hasApprovedLeave),
    workedMinutes,
    rawEventCount: sorted.length,
    validPunchCount: deduped.length,
    ignoredDuplicateCount,
  };
}

/**
 * Computes actual applicable working days between startDate and endDate (inclusive),
 * respecting enrollment/joining date, holidays, and configurable weeklyHolidays.
 */
export function computeApplicableWorkingDays(params: {
  startDate: string;
  endDate: string;
  enrolledOrJoinedDate?: string;
  holidays: Holiday[];
  weeklyHolidays: number[];
  capAtDate?: string;
}): string[] {
  const { startDate, endDate, enrolledOrJoinedDate, holidays, weeklyHolidays, capAtDate } = params;
  const effectiveStart =
    enrolledOrJoinedDate && enrolledOrJoinedDate > startDate ? enrolledOrJoinedDate : startDate;
  const effectiveEnd = capAtDate && capAtDate < endDate ? capAtDate : endDate;

  if (effectiveStart > effectiveEnd) return [];

  const result: string[] = [];
  const [sy, sm, sd] = effectiveStart.split('-').map(Number);
  const [ey, em, ed] = effectiveEnd.split('-').map(Number);
  const cursor = new Date(sy, sm - 1, sd);
  const endDt = new Date(ey, em - 1, ed);

  while (cursor <= endDt) {
    const ds = getLocalDateString(cursor);
    if (!isHolidayDate(ds, holidays, weeklyHolidays).isHoliday) {
      result.push(ds);
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return result;
}
