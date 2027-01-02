import type {
  AttendanceRawEvent,
  AttendanceShiftRule,
  AttendanceStudioSettings,
  DerivedDailyAttendance,
} from '../../types/attendance';
import type { Holiday, LeaveRequest } from '../../types/staffHr';
import sharedRules from './sharedAttendanceRules.cjs';

export const DEFAULT_ATTENDANCE_STUDIO_SETTINGS =
  sharedRules.DEFAULT_ATTENDANCE_STUDIO_SETTINGS as AttendanceStudioSettings;

export function createDefaultShiftRule(overrides?: Partial<AttendanceShiftRule>): AttendanceShiftRule {
  const now = new Date().toISOString();
  return {
    ...(sharedRules.DEFAULT_SHIFT_RULE_BASE as Omit<AttendanceShiftRule, 'createdAt' | 'updatedAt'>),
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
  return sharedRules.buildRawEventIdempotencyKey(deviceId, deviceUserId, punchedAt, punchState);
}

export function parseTimeToMinutes(hhmm: string | undefined): number | null {
  return sharedRules.parseTimeToMinutes(hhmm);
}

export function extractHHmmFromIso(iso: string): string {
  return sharedRules.extractHHmmFromIso(iso);
}

export function getLocalDateString(d: Date = new Date()): string {
  return sharedRules.getLocalDateString(d);
}

export function normalizeDatePrefix(raw: string | undefined): string | undefined {
  return sharedRules.normalizeDatePrefix(raw);
}

export function isHolidayDate(
  dateStr: string,
  holidays: Holiday[],
  weeklyHolidays: number[],
  personType?: 'student' | 'staff'
): { isHoliday: boolean; holidayName?: string } {
  return sharedRules.isHolidayDate(dateStr, holidays, weeklyHolidays, personType);
}

export function hasApprovedLeaveOnDate(
  personId: string,
  dateStr: string,
  leaveRequests: LeaveRequest[]
): LeaveRequest | undefined {
  return sharedRules.hasApprovedLeaveOnDate(personId, dateStr, leaveRequests);
}

export function isPersonActiveOnDate(
  personType: 'student' | 'staff',
  person: Record<string, any> | undefined | null,
  dateStr: string,
  historicalEnrollment?: Record<string, any> | null
): boolean {
  return sharedRules.isPersonActiveOnDate(personType, person, dateStr, historicalEnrollment);
}

export function deriveDailyAttendanceFromEvents(params: {
  date: string;
  events: AttendanceRawEvent[];
  shift: AttendanceShiftRule;
  isHoliday?: boolean;
  hasApprovedLeave?: boolean;
  now?: Date;
  autoMarkAbsentAfterClosing?: boolean;
}): DerivedDailyAttendance {
  return sharedRules.deriveDailyAttendanceFromEvents(params) as DerivedDailyAttendance;
}

export function deriveDailySourceFromEvents(events: AttendanceRawEvent[]): {
  source: 'biometric' | 'qr' | 'qr_mobile' | 'manual';
  label: string;
} {
  return sharedRules.deriveDailySourceFromEvents(events) as {
    source: 'biometric' | 'qr' | 'qr_mobile' | 'manual';
    label: string;
  };
}

export function computeApplicableWorkingDays(params: {
  startDate: string;
  endDate: string;
  enrolledOrJoinedDate?: string;
  endedOrWithdrawnDate?: string;
  holidays: Holiday[];
  weeklyHolidays: number[];
  capAtDate?: string;
  personType?: 'student' | 'staff';
}): string[] {
  return sharedRules.computeApplicableWorkingDays(params);
}
