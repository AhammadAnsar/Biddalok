/* global module */
/**
 * Shared Canonical Attendance Rules Contract (Single Source of Truth)
 *
 * Used identically by BOTH:
 * - Electron Main Process (electron/attendanceDerivation.cjs)
 * - Browser / PWA / Renderer (src/services/attendance/attendanceRulesEngine.ts)
 *
 * Zero runtime-specific dependencies (pure deterministic JS).
 */
'use strict';

const DEFAULT_ATTENDANCE_STUDIO_SETTINGS = {
  weeklyHolidays: [5, 6],
  autoMarkAbsentAfterClosing: false,
  stipendMinAttendancePct: null,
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

const DEFAULT_SHIFT_RULE_BASE = {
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
};

function buildRawEventIdempotencyKey(deviceId, deviceUserId, punchedAt, punchState) {
  return `${String(deviceId).trim()}|${String(deviceUserId).trim()}|${String(punchedAt).trim()}|${Number(punchState) || 0}`;
}

function parseTimeToMinutes(hhmm) {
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

function extractHHmmFromIso(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.match(/T(\d{2}:\d{2})/);
  if (m) return m[1];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function getLocalDateString(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizeDatePrefix(raw) {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  return undefined;
}

function holidayAppliesToPerson(holiday, personType) {
  if (!holiday) return false;
  const scope = holiday.appliesTo || 'all';
  if (scope === 'all' || !personType) return true;
  if (personType === 'student') return scope === 'students';
  if (personType === 'staff') return scope === 'staff';
  return true;
}

function isHolidayDate(dateStr, holidays, weeklyHolidays, personType) {
  const matching = (holidays || []).filter((h) => h.date === dateStr && holidayAppliesToPerson(h, personType));
  // Prefer a person-specific entry over a generic 'all' entry if both exist on the same date
  const explicit =
    matching.find((h) => h.appliesTo && h.appliesTo !== 'all') ||
    matching[0];
  if (explicit) {
    if (explicit.isWorkingDay) return { isHoliday: false };
    return { isHoliday: true, holidayName: explicit.nameBn || explicit.name };
  }
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length === 3) {
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    if (Array.isArray(weeklyHolidays) && weeklyHolidays.includes(dt.getDay())) {
      return { isHoliday: true, holidayName: 'Weekly Holiday' };
    }
  }
  return { isHoliday: false };
}

function hasApprovedLeaveOnDate(personId, dateStr, leaveRequests) {
  return (leaveRequests || []).find(
    (l) =>
      l.staffId === personId &&
      l.status === 'approved' &&
      l.startDate <= dateStr &&
      l.endDate >= dateStr
  );
}

/**
 * Validates whether a student or staff member was historically enrolled / employed on `dateStr`.
 */
function isPersonActiveOnDate(personType, person, dateStr, historicalEnrollment) {
  if (!person || !dateStr) return false;
  if (personType === 'student') {
    const startDate =
      normalizeDatePrefix(historicalEnrollment?.enrolledDate) ||
      normalizeDatePrefix(historicalEnrollment?.admissionDate) ||
      normalizeDatePrefix(person.admissionDate) ||
      normalizeDatePrefix(person.enrollmentDate);
    if (startDate && dateStr < startDate) return false;

    const endDate =
      normalizeDatePrefix(historicalEnrollment?.withdrawnDate) ||
      normalizeDatePrefix(historicalEnrollment?.endDate) ||
      normalizeDatePrefix(person.withdrawalDate) ||
      normalizeDatePrefix(person.tcDate) ||
      normalizeDatePrefix(person.leftDate);
    if (endDate && dateStr > endDate) return false;

    // If explicitly marked withdrawn/inactive without a date, treat as inactive only when no historical enrollment covers it
    if (!endDate && person.status && person.status !== 'active' && !historicalEnrollment) {
      return false;
    }
    return true;
  }

  // Staff member
  const joinDate = normalizeDatePrefix(person.joiningDate);
  if (joinDate && dateStr < joinDate) return false;

  const endDate =
    normalizeDatePrefix(person.resignationDate) ||
    normalizeDatePrefix(person.terminationDate) ||
    normalizeDatePrefix(person.endDate) ||
    normalizeDatePrefix(person.leftDate);
  if (endDate && dateStr > endDate) return false;

  if (!endDate && person.status && person.status !== 'active' && person.status !== 'on_leave') {
    return false;
  }
  return true;
}

/**
 * Deterministic IN/OUT & daily status derivation from raw punches.
 */
function deriveDailyAttendanceFromEvents(params) {
  const {
    date,
    events = [],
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
    if (hasApprovedLeave && !isHoliday) {
      return {
        status: 'leave',
        inTime: '',
        outTime: '',
        isExplicitOut: false,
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
        isExplicitOut: false,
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

    const todayStr = getLocalDateString(now);
    const closingMins = parseTimeToMinutes(shift.closingTime) ?? 11 * 60 + 30;
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const isPastClosing = date < todayStr || (date === todayStr && nowMins >= closingMins);

    return {
      status: autoMarkAbsentAfterClosing && isPastClosing ? 'absent' : 'unmarked',
      inTime: '',
      outTime: '',
      isExplicitOut: false,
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

  const dupWindowMs = Math.max(0, Number(shift.duplicatePunchWindowMinutes) || 0) * 60_000;
  const minOutGapMs =
    Math.max(Number(shift.duplicatePunchWindowMinutes) || 0, Number(shift.minOutGapMinutes) || 30) * 60_000;

  const deduped = [];
  let ignoredDuplicateCount = 0;

  for (const ev of sorted) {
    if (deduped.length === 0) {
      deduped.push(ev);
      continue;
    }
    const prev = deduped[deduped.length - 1];
    const diffMs = new Date(ev.punchedAt).getTime() - new Date(prev.punchedAt).getTime();
    const sameLogicalState =
      ev.punchState === prev.punchState ||
      (ev.punchState === 255 && (prev.punchState === 0 || prev.punchState === 255)) ||
      (prev.punchState === 255 && (ev.punchState === 0 || ev.punchState === 255));
    if (sameLogicalState && diffMs >= 0 && diffMs < dupWindowMs) {
      ignoredDuplicateCount++;
      continue;
    }
    deduped.push(ev);
  }

  const explicitIns = deduped.filter((e) => e.punchState === 0 || e.punchState === 3 || e.punchState === 4);
  const explicitOuts = deduped.filter((e) => e.punchState === 1 || e.punchState === 5);
  const autoPunches = deduped.filter((e) => e.punchState === 255);

  // First explicit IN wins; if none, first auto (punchState=255) punch serves as IN
  const inEvent = explicitIns[0] || autoPunches[0] || null;
  let outEvent = null;
  let isExplicitOut = false;

  if (explicitOuts.length > 0) {
    const validOuts = inEvent
      ? explicitOuts.filter((e) => e.id !== inEvent.id && e.punchedAt >= inEvent.punchedAt)
      : explicitOuts;
    outEvent = validOuts[validOuts.length - 1] || null;
    isExplicitOut = Boolean(outEvent);
  } else if (inEvent && shift.allowFirstLastDerivation && deduped.length >= 2) {
    const inMs = new Date(inEvent.punchedAt).getTime();
    const lastEvent = deduped[deduped.length - 1];
    const gapMs = new Date(lastEvent.punchedAt).getTime() - inMs;
    if (lastEvent.id !== inEvent.id && gapMs >= minOutGapMs) {
      outEvent = lastEvent;
    }
  }

  const inTime = inEvent ? extractHHmmFromIso(inEvent.punchedAt) : '';
  const outTime = outEvent ? extractHHmmFromIso(outEvent.punchedAt) : '';
  const missingIn = !inTime && Boolean(outTime);
  const missingOut = Boolean(inTime) && !outTime;

  const startMins = parseTimeToMinutes(shift.startTime) ?? 9 * 60;
  const endMins = parseTimeToMinutes(shift.endTime) ?? 16 * 60;
  const inMins = parseTimeToMinutes(inTime);
  const outMins = parseTimeToMinutes(outTime);

  const isLate = inMins !== null && inMins > startMins + (Number(shift.graceMinutes) || 0);
  const lateMinutes = isLate && inMins !== null ? inMins - startMins : 0;

  const isEarlyLeave = outMins !== null && outMins < endMins - (Number(shift.earlyLeaveMinutes) || 0);
  const earlyLeaveMinutes = isEarlyLeave && outMins !== null ? endMins - outMins : 0;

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
    isExplicitOut,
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
 * Resolves the authoritative daily attendance source from raw events without falsely
 * attributing QR or Mobile QR scans to a biometric terminal.
 */
function deriveDailySourceFromEvents(events) {
  const list = Array.isArray(events) ? events : [];
  if (list.some((e) => e.source === 'biometric_live' || e.source === 'biometric_sync')) {
    return { source: 'biometric', label: 'Biometric Terminal' };
  }
  if (list.some((e) => e.source === 'face_local')) {
    return { source: 'face_local', label: 'On-Device Face Recognition' };
  }
  if (list.some((e) => e.source === 'qr_remote')) {
    return { source: 'qr_mobile', label: 'Mobile QR Scanner' };
  }
  if (list.some((e) => e.source === 'qr_camera' || e.source === 'qr_usb')) {
    const isUsb = list.some((e) => e.source === 'qr_usb');
    return { source: 'qr', label: isUsb ? 'USB QR Scanner' : 'QR Camera Scanner' };
  }
  return { source: 'manual', label: 'Manual Entry' };
}

/**
 * Computes actual applicable working days between startDate and endDate (inclusive),
 * excluding dates before enrollment/joining, after withdrawal/termination, future dates (capAtDate),
 * and holidays/weeklyHolidays scoped to personType when provided.
 */
function computeApplicableWorkingDays(params) {
  const {
    startDate,
    endDate,
    enrolledOrJoinedDate,
    endedOrWithdrawnDate,
    holidays = [],
    weeklyHolidays = [],
    capAtDate,
    personType,
  } = params;

  const effStart =
    enrolledOrJoinedDate && enrolledOrJoinedDate > startDate ? enrolledOrJoinedDate : startDate;

  let effEnd = endDate;
  if (capAtDate && capAtDate < effEnd) effEnd = capAtDate;
  if (endedOrWithdrawnDate && endedOrWithdrawnDate < effEnd) effEnd = endedOrWithdrawnDate;

  if (effStart > effEnd) return [];

  const result = [];
  const [sy, sm, sd] = effStart.split('-').map(Number);
  const [ey, em, ed] = effEnd.split('-').map(Number);
  const cursor = new Date(sy, sm - 1, sd);
  const endDt = new Date(ey, em - 1, ed);

  while (cursor <= endDt) {
    const ds = getLocalDateString(cursor);
    if (!isHolidayDate(ds, holidays, weeklyHolidays, personType).isHoliday) {
      result.push(ds);
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return result;
}

module.exports = {
  DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
  DEFAULT_SHIFT_RULE_BASE,
  buildRawEventIdempotencyKey,
  parseTimeToMinutes,
  extractHHmmFromIso,
  getLocalDateString,
  normalizeDatePrefix,
  holidayAppliesToPerson,
  isHolidayDate,
  hasApprovedLeaveOnDate,
  isPersonActiveOnDate,
  deriveDailyAttendanceFromEvents,
  deriveDailySourceFromEvents,
  computeApplicableWorkingDays,
};
