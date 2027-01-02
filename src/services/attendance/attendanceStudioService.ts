import { canonicalDb as db } from '../../db/canonicalClient';
import { DatabaseProvider } from '../../db/DatabaseProvider';
import { useAuthStore } from '../../store/useAuthStore';
import { assertPermission } from '../../security/guard';
import { markAttendance } from '../hrService';
import type {
  AttendanceCorrectionLog,
  AttendanceDeviceRecord,
  AttendanceDeviceUserMap,
  AttendancePersonType,
  AttendanceRawEvent,
  AttendanceShiftRule,
  AttendanceStudioSettings,
  DeviceConnectionTestResult,
  DeviceEnrollResult,
  DeviceSyncBatchResult,
  DeviceUserSummary,
  StaffMember,
  Student,
  StudentAttendance,
} from '../../types';
import type { AttendanceStatus, Holiday, LeaveRequest, LeaveType } from '../../types/staffHr';
import { generateId } from '../../utils/generateId';
import {
  buildRawEventIdempotencyKey,
  computeApplicableWorkingDays,
  createDefaultShiftRule,
  DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
  deriveDailyAttendanceFromEvents,
  deriveDailySourceFromEvents,
  getLocalDateString,
  hasApprovedLeaveOnDate,
  isHolidayDate,
  isPersonActiveOnDate,
  normalizeDatePrefix,
} from './attendanceRulesEngine';
import { enqueueAttendanceSmsIfEligible } from './attendanceSmsService';

const SETTINGS_KEY = 'attendanceStudioSettings';

function getDesktopAttendanceApi(): any | null {
  if (typeof window !== 'undefined' && (window as any).desktopApi?.attendance) {
    return (window as any).desktopApi.attendance;
  }
  return null;
}

function getDesktopToken(): string {
  return useAuthStore.getState().sessionToken || '';
}

function getActorInfo(): { actorId: string; actorName: string } {
  const user = useAuthStore.getState().currentUser;
  return {
    actorId: user?.id || 'system',
    actorName: user?.name || user?.username || 'System',
  };
}

export function isDesktopBiometricSupported(): boolean {
  return Boolean(getDesktopAttendanceApi());
}

// ============================================================================
// Settings & Shifts
// ============================================================================
export async function getAttendanceStudioSettings(): Promise<AttendanceStudioSettings> {
  const saved = (await DatabaseProvider.getSettings(SETTINGS_KEY)) as Partial<AttendanceStudioSettings> | null;
  return {
    ...DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
    ...(saved || {}),
    weeklyHolidays: Array.isArray(saved?.weeklyHolidays)
      ? saved.weeklyHolidays
      : DEFAULT_ATTENDANCE_STUDIO_SETTINGS.weeklyHolidays,
  };
}

export async function saveAttendanceStudioSettings(
  patch: Partial<AttendanceStudioSettings>
): Promise<AttendanceStudioSettings> {
  assertPermission('attendance:devices');
  const current = await getAttendanceStudioSettings();
  const next: AttendanceStudioSettings = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await DatabaseProvider.saveSettings(SETTINGS_KEY, next);
  return next;
}

export async function getAttendanceShifts(): Promise<AttendanceShiftRule[]> {
  const list = await db.attendanceShifts.toArray();
  if (list.length === 0) {
    return [createDefaultShiftRule()];
  }
  return list.sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || a.name.localeCompare(b.name));
}

export async function saveAttendanceShift(shift: AttendanceShiftRule): Promise<AttendanceShiftRule> {
  assertPermission('attendance:devices');
  const now = new Date().toISOString();
  const record: AttendanceShiftRule = {
    ...shift,
    id: shift.id || generateId('shift_'),
    createdAt: shift.createdAt || now,
    updatedAt: now,
  };
  await db.transaction('rw', db.attendanceShifts, async (tx) => {
    if (record.isDefault) {
      const all = await tx.attendanceShifts.toArray();
      const updates = all
        .filter((s) => s.id !== record.id && s.targetType === record.targetType && s.isDefault)
        .map((s) => ({ ...s, isDefault: false, updatedAt: now }));
      if (updates.length > 0) await tx.attendanceShifts.bulkPut(updates);
    }
    await tx.attendanceShifts.put(record);
  });
  return record;
}

export async function deleteAttendanceShift(id: string): Promise<void> {
  assertPermission('attendance:devices');
  await db.attendanceShifts.delete(id);
}

export function resolveShiftForTarget(
  shifts: AttendanceShiftRule[],
  targetType: AttendancePersonType,
  preferredId?: string
): AttendanceShiftRule {
  if (preferredId) {
    const exact = shifts.find((s) => s.id === preferredId && s.isActive);
    if (exact) return exact;
  }
  const matched =
    shifts.find((s) => s.targetType === targetType && s.isDefault && s.isActive) ||
    shifts.find((s) => s.targetType === targetType && s.isActive) ||
    shifts.find((s) => s.targetType === 'all' && s.isDefault && s.isActive) ||
    shifts.find((s) => s.isActive);
  return matched || createDefaultShiftRule();
}

// ============================================================================
// Holidays & Leave Requests (Reusing existing canonical tables)
// ============================================================================
export async function getHolidays(): Promise<Holiday[]> {
  const list = await db.holidays.toArray();
  return list.sort((a, b) => a.date.localeCompare(b.date));
}

export async function saveHoliday(holiday: Omit<Holiday, 'id'> & { id?: string }): Promise<Holiday> {
  assertPermission('hr:manage_staff');
  const record: Holiday = {
    id: holiday.id || generateId('hol_'),
    date: holiday.date,
    name: holiday.name.trim(),
    nameBn: holiday.nameBn?.trim() || holiday.name.trim(),
    type: holiday.type || 'institution',
    isWorkingDay: Boolean(holiday.isWorkingDay),
    appliesTo: holiday.appliesTo || 'all',
    sourcePackId: holiday.sourcePackId,
  };
  await db.holidays.put(record);
  return record;
}

export async function deleteHoliday(id: string): Promise<void> {
  assertPermission('hr:manage_staff');
  await db.holidays.delete(id);
}

export async function getLeaveRequests(): Promise<LeaveRequest[]> {
  const list = await db.leaveRequests.toArray();
  return list.sort((a, b) => b.appliedOn.localeCompare(a.appliedOn));
}

export async function createLeaveRequest(input: {
  staffId: string;
  startDate: string;
  endDate: string;
  type: LeaveType;
  reason: string;
}): Promise<LeaveRequest> {
  assertPermission('hr:attendance');
  if (!input.staffId || !input.startDate || !input.endDate) {
    throw new Error('Staff, start date, and end date are required.');
  }
  if (input.endDate < input.startDate) {
    throw new Error('End date cannot be before start date.');
  }
  const record: LeaveRequest = {
    id: generateId('lv_'),
    staffId: input.staffId,
    startDate: input.startDate,
    endDate: input.endDate,
    type: input.type,
    status: 'pending',
    reason: input.reason.trim(),
    appliedOn: getLocalDateString(),
  };
  await db.leaveRequests.put(record);
  return record;
}

export async function decideLeaveRequest(
  id: string,
  status: 'approved' | 'rejected' | 'canceled'
): Promise<LeaveRequest> {
  assertPermission('attendance:manage');
  const existing = await db.leaveRequests.get(id);
  if (!existing) throw new Error('Leave request not found.');
  const { actorName } = getActorInfo();
  const updated: LeaveRequest = {
    ...existing,
    status,
    approvedBy: status === 'approved' ? actorName : existing.approvedBy,
  };
  await db.leaveRequests.put(updated);
  return updated;
}

// ============================================================================
// Devices & Device User Mappings
// ============================================================================
export async function getAttendanceDevices(): Promise<AttendanceDeviceRecord[]> {
  const list = await db.attendanceDevices.toArray();
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveAttendanceDevice(
  device: Partial<AttendanceDeviceRecord> & { name: string; host: string; port: number; commKey?: string }
): Promise<AttendanceDeviceRecord> {
  assertPermission('attendance:devices');
  const now = new Date().toISOString();
  const id = device.id || generateId('dev_');
  const existing = device.id ? await db.attendanceDevices.get(device.id) : undefined;

  const api = getDesktopAttendanceApi();
  let hasCommKey = existing?.hasCommKey ?? false;
  if (api && device.commKey !== undefined) {
    const secretRes = await api.saveDeviceSecret(getDesktopToken(), {
      deviceId: id,
      commKey: device.commKey,
      remove: device.commKey === '',
    });
    hasCommKey = Boolean(secretRes?.hasCommKey);
  }

  const record: AttendanceDeviceRecord = {
    id,
    name: device.name.trim(),
    vendor: device.vendor || existing?.vendor || 'zkteco_tcp',
    host: device.host.trim(),
    port: Number(device.port) || 4370,
    hasCommKey,
    serialNumber: device.serialNumber ?? existing?.serialNumber,
    model: device.model ?? existing?.model,
    firmware: device.firmware ?? existing?.firmware,
    platform: device.platform ?? existing?.platform,
    macAddress: device.macAddress ?? existing?.macAddress,
    userPacketSize: device.userPacketSize ?? existing?.userPacketSize,
    capabilities: device.capabilities ?? existing?.capabilities,
    status: device.status ?? existing?.status ?? 'disconnected',
    clockOffsetSec: device.clockOffsetSec ?? existing?.clockOffsetSec,
    deviceTimeIso: device.deviceTimeIso ?? existing?.deviceTimeIso,
    lastConnectedAt: device.lastConnectedAt ?? existing?.lastConnectedAt,
    lastSyncAt: device.lastSyncAt ?? existing?.lastSyncAt,
    lastCheckpointTs: device.lastCheckpointTs ?? existing?.lastCheckpointTs,
    lastError: device.lastError ?? existing?.lastError,
    totalUsersOnDevice: device.totalUsersOnDevice ?? existing?.totalUsersOnDevice,
    totalFingersOnDevice: device.totalFingersOnDevice ?? existing?.totalFingersOnDevice,
    totalLogsOnDevice: device.totalLogsOnDevice ?? existing?.totalLogsOnDevice,
    isEnabled: device.isEnabled ?? existing?.isEnabled ?? true,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  await db.attendanceDevices.put(record);
  return record;
}

export async function deleteAttendanceDevice(deviceId: string): Promise<void> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (api) {
    await api.disconnectDevice(getDesktopToken(), deviceId).catch(() => {});
    await api.saveDeviceSecret(getDesktopToken(), { deviceId, remove: true }).catch(() => {});
  }
  await db.transaction('rw', db.attendanceDevices, db.attendanceDeviceUsers, async (tx) => {
    const maps = await tx.attendanceDeviceUsers.where('deviceId').equals(deviceId).toArray();
    if (maps.length > 0) {
      await tx.attendanceDeviceUsers.bulkDelete(maps.map((m) => m.id));
    }
    await tx.attendanceDevices.delete(deviceId);
  });
}

export async function getDeviceUserMappings(deviceId?: string): Promise<AttendanceDeviceUserMap[]> {
  if (deviceId) {
    return db.attendanceDeviceUsers.where('deviceId').equals(deviceId).toArray();
  }
  return db.attendanceDeviceUsers.toArray();
}

export async function saveDeviceUserMapping(
  mapping: Omit<AttendanceDeviceUserMap, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }
): Promise<AttendanceDeviceUserMap> {
  assertPermission('attendance:devices');
  const now = new Date().toISOString();
  const existingForDevice = await db.attendanceDeviceUsers.where('deviceId').equals(mapping.deviceId).toArray();

  // Collision guard: prevent two different canonical people sharing the same deviceUserId on one device
  const collision = existingForDevice.find(
    (m) =>
      m.deviceUserId === mapping.deviceUserId &&
      !(m.personType === mapping.personType && m.personId === mapping.personId)
  );
  if (collision) {
    throw new Error(
      `Device User ID "${mapping.deviceUserId}" is already assigned to ${collision.displayName}.`
    );
  }

  const prev = existingForDevice.find(
    (m) => m.personType === mapping.personType && m.personId === mapping.personId
  );

  const record: AttendanceDeviceUserMap = {
    id: mapping.id || prev?.id || generateId('dmap_'),
    deviceId: mapping.deviceId,
    personType: mapping.personType,
    personId: mapping.personId,
    deviceUid: mapping.deviceUid,
    deviceUserId: mapping.deviceUserId,
    displayName: mapping.displayName,
    isDeviceAdmin: Boolean(mapping.isDeviceAdmin),
    enrollmentStatus: mapping.enrollmentStatus,
    uploadedAt: mapping.uploadedAt || prev?.uploadedAt || now,
    verifiedAt: mapping.verifiedAt || prev?.verifiedAt,
    createdAt: prev?.createdAt || now,
    updatedAt: now,
  };

  await db.attendanceDeviceUsers.put(record);
  return record;
}

// Desktop Hardware IPC Wrappers
export async function testAttendanceDevice(config: {
  vendor?: string;
  host: string;
  port: number;
  commKey?: string;
  deviceId?: string;
}): Promise<DeviceConnectionTestResult> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) {
    return {
      ok: false,
      host: config.host,
      port: config.port,
      error: 'Direct TCP biometric connections require the Biddalok Windows Desktop application.',
    };
  }
  return api.testDevice(getDesktopToken(), config);
}

export async function connectAttendanceDevice(deviceId: string): Promise<AttendanceDeviceRecord> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) throw new Error('Biometric device live capture is only available in Biddalok Desktop.');
  const res = await api.connectDevice(getDesktopToken(), deviceId);
  return res.device;
}

export async function disconnectAttendanceDevice(deviceId: string): Promise<void> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) return;
  await api.disconnectDevice(getDesktopToken(), deviceId);
}

export async function syncAttendanceDeviceClock(deviceId: string): Promise<{ deviceTimeIso: string }> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) throw new Error('Clock sync requires Biddalok Desktop.');
  return api.syncDeviceClock(getDesktopToken(), deviceId);
}

export async function fetchDeviceUsersFromTerminal(
  deviceId: string
): Promise<{ users: DeviceUserSummary[]; sizes: { users: number; fingers: number; records: number } }> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) throw new Error('Reading terminal users requires Biddalok Desktop.');
  return api.getDeviceUsers(getDesktopToken(), deviceId);
}

export async function uploadPeopleToDevice(
  deviceId: string,
  people: Array<{
    personType: AttendancePersonType;
    personId: string;
    deviceUserId: string;
    displayName: string;
    deviceUid?: number;
  }>
): Promise<{ uploaded: AttendanceDeviceUserMap[]; errors: Array<{ deviceUserId: string; error: string }> }> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) throw new Error('Uploading users to terminal requires Biddalok Desktop.');

  const res = await api.upsertDeviceUsers(getDesktopToken(), deviceId, people);
  const uploaded: AttendanceDeviceUserMap[] = [];
  const errors: Array<{ deviceUserId: string; error: string }> = [];

  for (const r of res.results || []) {
    if (!r.ok) {
      errors.push({ deviceUserId: r.deviceUserId, error: r.error || 'Upload failed' });
      continue;
    }
    const person = people.find((p) => p.deviceUserId === r.deviceUserId);
    if (!person) continue;
    const nowUploadIso = new Date().toISOString();
    const saved = await saveDeviceUserMapping({
      deviceId,
      personType: person.personType,
      personId: person.personId,
      deviceUid: r.deviceUid,
      deviceUserId: person.deviceUserId,
      displayName: person.displayName,
      isDeviceAdmin: false,
      enrollmentStatus: 'uploaded',
      effectiveFrom: nowUploadIso,
      uploadedAt: nowUploadIso,
    });
    uploaded.push(saved);
  }
  return { uploaded, errors };
}

export async function removeUserFromDeviceOnly(
  mapping: AttendanceDeviceUserMap
): Promise<void> {
  assertPermission('attendance:devices');
  if (mapping.isDeviceAdmin) {
    throw new Error('Cannot delete a protected device administrator.');
  }
  const api = getDesktopAttendanceApi();
  if (api) {
    await api.deleteDeviceUser(getDesktopToken(), mapping.deviceId, {
      deviceUid: mapping.deviceUid,
      deviceUserId: mapping.deviceUserId,
    });
  }
  // Remove ONLY the device mapping — NEVER delete the canonical student/staff or attendance history!
  await db.attendanceDeviceUsers.delete(mapping.id);
}

/**
 * Deletes an unmapped non-admin user (e.g. legacy test ID 999901) strictly from the physical terminal
 * using exact UID + User ID match, preserving all ERP records and historical attendance logs.
 */
export async function removeUnmappedDeviceUser(params: {
  deviceId: string;
  deviceUid: number;
  deviceUserId: string;
  isAdmin?: boolean;
}): Promise<void> {
  assertPermission('attendance:devices');
  if (params.isAdmin) {
    throw new Error('Cannot delete a protected device administrator.');
  }
  const api = getDesktopAttendanceApi();
  if (!api) {
    throw new Error('Device user deletion requires Biddalok Desktop.');
  }
  await api.deleteDeviceUser(getDesktopToken(), params.deviceId, {
    deviceUid: params.deviceUid,
    deviceUserId: params.deviceUserId,
  });
}

export async function enrollDeviceUserFinger(
  mapping: AttendanceDeviceUserMap,
  fingerIdx = 0
): Promise<DeviceEnrollResult> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) {
    return {
      supported: false,
      enrolled: false,
      guidedOnDevice: true,
      message: 'Biometric enrollment requires Biddalok Desktop.',
      messageBn: 'ফিঙ্গারপ্রিন্ট এনরোলমেন্টের জন্য বিদ্যালোক ডেস্কটপ অ্যাপ প্রয়োজন।',
    };
  }
  const res: DeviceEnrollResult = await api.enrollDeviceFinger(getDesktopToken(), mapping.deviceId, {
    deviceUid: mapping.deviceUid,
    deviceUserId: mapping.deviceUserId,
    fingerIdx,
  });
  // Only mark per-user 'enrolled' when firmware actually confirmed remote enrollment (never from aggregate count)
  if (res.supported && res.enrolled) {
    await saveDeviceUserMapping({
      ...mapping,
      enrollmentStatus: 'enrolled',
      verifiedAt: new Date().toISOString(),
    });
  }
  return res;
}

export async function reconcileUnmappedTerminalUser(params: {
  deviceId: string;
  deviceUserId: string;
  deviceUid: number;
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  students: Student[];
  staff: StaffMember[];
  institutionName: string;
  effectiveFrom?: string;
}): Promise<{ updatedRawCount: number; derivedDays: number }> {
  assertPermission('attendance:devices');
  await saveDeviceUserMapping({
    deviceId: params.deviceId,
    personType: params.personType,
    personId: params.personId,
    deviceUid: params.deviceUid,
    deviceUserId: params.deviceUserId,
    displayName: params.displayName,
    isDeviceAdmin: false,
    enrollmentStatus: 'unknown',
    effectiveFrom: params.effectiveFrom,
    verifiedAt: new Date().toISOString(),
  });

  const api = getDesktopAttendanceApi();
  if (api && typeof api.reconcileUnmapped === 'function') {
    return api.reconcileUnmapped(getDesktopToken(), {
      deviceId: params.deviceId,
      deviceUserId: params.deviceUserId,
      personType: params.personType,
      personId: params.personId,
      effectiveFrom: params.effectiveFrom,
    });
  }

  // Browser/PWA fallback: update matching unmapped raw events & re-derive with ZERO historical SMS
  const all = await db.attendanceRawEvents
    .where('deviceUserId')
    .equals(params.deviceUserId)
    .toArray();
  const targets = all.filter(
    (e) => e.deviceId === params.deviceId && (e.personType === 'unknown' || !e.personId)
  );
  if (targets.length === 0) return { updatedRawCount: 0, derivedDays: 0 };

  const updated = targets.map((e) => ({
    ...e,
    personType: params.personType,
    personId: params.personId,
  }));
  await db.attendanceRawEvents.bulkPut(updated);
  await deriveDailyAttendanceForEvents(updated, {
    students: params.students,
    staff: params.staff,
    institutionName: params.institutionName,
    isHistoricalSync: true,
  });
  return {
    updatedRawCount: updated.length,
    derivedDays: new Set(updated.map((e) => e.date)).size,
  };
}

export async function syncAttendanceDeviceLogs(
  deviceId: string,
  _context?: {
    students: Student[];
    staff: StaffMember[];
    institutionName: string;
  }
): Promise<DeviceSyncBatchResult> {
  assertPermission('attendance:devices');
  const api = getDesktopAttendanceApi();
  if (!api) throw new Error('Device log sync requires Biddalok Desktop.');
  // Main process atomically persists raw logs & derives daily attendance inside SQLite
  return api.syncDeviceLogs(getDesktopToken(), deviceId);
}

export async function queryRawAttendanceEvents(filter: {
  deviceId?: string;
  personId?: string;
  personType?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}): Promise<{ rows: AttendanceRawEvent[]; total: number }> {
  const api = getDesktopAttendanceApi();
  if (api) {
    return api.queryRawEvents(getDesktopToken(), filter);
  }
  // Browser/PWA indexed query fallback (never full-scan when date range is provided)
  let base: AttendanceRawEvent[];
  if (filter.dateFrom && filter.dateTo) {
    base = await db.attendanceRawEvents
      .where('date')
      .between(filter.dateFrom, filter.dateTo, true, true)
      .toArray();
  } else if (filter.personId) {
    base = await db.attendanceRawEvents.where('personId').equals(filter.personId).toArray();
  } else {
    base = await db.attendanceRawEvents.toArray();
  }
  const filtered = base
    .filter((e) => {
      if (filter.deviceId && e.deviceId !== filter.deviceId) return false;
      if (filter.personId && e.personId !== filter.personId) return false;
      if (filter.personType && e.personType !== filter.personType) return false;
      if (filter.dateFrom && e.date < filter.dateFrom) return false;
      if (filter.dateTo && e.date > filter.dateTo) return false;
      return true;
    })
    .sort((a, b) => b.punchedAt.localeCompare(a.punchedAt));
  const offset = filter.offset || 0;
  const limit = filter.limit || 200;
  return { rows: filtered.slice(offset, offset + limit), total: filtered.length };
}

// ============================================================================
// Raw Event Ingestion & Canonical Daily Derivation (Shared Desktop + Web/PWA)
// ============================================================================
export async function ingestRawEventsAndDeriveDaily(
  rawInputs: Array<{
    deviceId: string;
    deviceSerial?: string;
    deviceUserId: string;
    punchedAt: string;
    punchState?: number;
    verifyMode?: number;
    source?: 'biometric_live' | 'biometric_sync' | 'qr_camera' | 'qr_usb' | 'qr_remote' | 'face_local' | 'manual';
    hostReceivedAt?: string;
    personType?: AttendancePersonType;
    personId?: string;
    eventId?: string;
    scannerId?: string;
    operatorId?: string;
    sessionId?: string;
    attendanceScope?: 'gate' | 'class' | 'staff_inout';
  }>,
  context: {
    students: Student[];
    staff: StaffMember[];
    institutionName: string;
    isHistoricalSync?: boolean;
    now?: Date;
  }
): Promise<{ inserted: AttendanceRawEvent[]; duplicates: number; unknownUsers: number }> {
  assertPermission('attendance:manage');
  if (rawInputs.length === 0) return { inserted: [], duplicates: 0, unknownUsers: 0 };

  const [mappings, shifts, settings] = await Promise.all([
    db.attendanceDeviceUsers.toArray(),
    getAttendanceShifts(),
    getAttendanceStudioSettings(),
  ]);
  const mapByDeviceUser = new Map<string, AttendanceDeviceUserMap>();
  for (const m of mappings) {
    mapByDeviceUser.set(`${m.deviceId}|${m.deviceUserId}`, m);
  }

  // Indexed per-key deduplication (zero full-table attendanceRawEvents.toArray() scan!)
  const seenInBatch = new Set<string>();
  const seenEventIdsInBatch = new Set<string>();
  const nowIso = (context.now || new Date()).toISOString();
  const inserted: AttendanceRawEvent[] = [];
  const duplicateMappedForReconcile: AttendanceRawEvent[] = [];
  let duplicates = 0;
  let unknownUsers = 0;

  for (const inp of rawInputs) {
    const punchState = Number(inp.punchState) || 0;
    const idempotencyKey = buildRawEventIdempotencyKey(
      inp.deviceId,
      inp.deviceUserId,
      inp.punchedAt,
      punchState
    );
    if (seenInBatch.has(idempotencyKey)) {
      duplicates++;
      continue;
    }
    if (inp.eventId && seenEventIdsInBatch.has(inp.eventId)) {
      duplicates++;
      continue;
    }
    seenInBatch.add(idempotencyKey);
    if (inp.eventId) seenEventIdsInBatch.add(inp.eventId);

    const existingHit = await db.attendanceRawEvents
      .where('idempotencyKey')
      .equals(idempotencyKey)
      .toArray();
    if (existingHit.length > 0) {
      duplicates++;
      const ex = existingHit[0];
      if (ex.personId && (ex.personType === 'student' || ex.personType === 'staff')) {
        duplicateMappedForReconcile.push(ex);
      }
      continue;
    }

    const mapped = mapByDeviceUser.get(`${inp.deviceId}|${inp.deviceUserId}`);
    const resolvedPersonType = inp.personType || (mapped ? mapped.personType : 'unknown');
    const resolvedPersonId = inp.personId || mapped?.personId;
    const eventDate = inp.punchedAt.slice(0, 10);

    // Cross-scanner & replay duplicate suppression:
    // If the same person was already scanned (or same eventId submitted) on the same date
    // within the shift's duplicatePunchWindowMinutes with the same logical punch state, treat as duplicate.
    if (resolvedPersonId && (resolvedPersonType === 'student' || resolvedPersonType === 'staff')) {
      const existingPersonDay = await db.attendanceRawEvents
        .where('[personId+date]')
        .equals([resolvedPersonId, eventDate])
        .toArray();
      if (inp.eventId && existingPersonDay.some((e) => e.eventId === inp.eventId)) {
        duplicates++;
        continue;
      }
      const shift = resolveShiftForTarget(
        shifts,
        resolvedPersonType,
        resolvedPersonType === 'student' ? settings.defaultStudentShiftId : settings.defaultStaffShiftId
      );
      const dupWindowMs = Math.max(0, Number(shift.duplicatePunchWindowMinutes) || 0) * 60_000;
      const incomingMs = new Date(inp.punchedAt).getTime();
      const isCrossScannerDup =
        dupWindowMs > 0 &&
        !Number.isNaN(incomingMs) &&
        existingPersonDay.some((ex) => {
          if (ex.deviceId === inp.deviceId && ex.punchedAt === inp.punchedAt) return true;
          // Only suppress cross-device/scanner duplicates within the duplicate window when logical state matches
          if (ex.deviceId === inp.deviceId && (inp.source === 'biometric_live' || inp.source === 'biometric_sync')) {
            return false; // Same biometric terminal raw log is kept for raw-event audit & derived dedup
          }
          const exMs = new Date(ex.punchedAt).getTime();
          if (Number.isNaN(exMs)) return false;
          const sameLogical =
            ex.punchState === punchState ||
            (ex.punchState === 255 && (punchState === 0 || punchState === 255)) ||
            (punchState === 255 && (ex.punchState === 0 || ex.punchState === 255));
          return sameLogical && Math.abs(incomingMs - exMs) < dupWindowMs;
        });
      if (isCrossScannerDup) {
        duplicates++;
        continue;
      }
    }

    if (resolvedPersonType === 'unknown') unknownUsers++;

    const ev: AttendanceRawEvent = {
      id: generateId('raw_'),
      idempotencyKey,
      deviceId: inp.deviceId,
      deviceSerial: inp.deviceSerial,
      deviceUserId: inp.deviceUserId,
      personType: resolvedPersonType,
      personId: resolvedPersonId,
      date: eventDate,
      punchedAt: inp.punchedAt,
      punchState,
      verifyMode: Number(inp.verifyMode) || 0,
      source: inp.source || 'biometric_live',
      hostReceivedAt: inp.hostReceivedAt || nowIso,
      eventId: inp.eventId,
      scannerId: inp.scannerId,
      operatorId: inp.operatorId,
      sessionId: inp.sessionId,
      attendanceScope: inp.attendanceScope,
      createdAt: nowIso,
    };
    inserted.push(ev);
  }

  if (inserted.length > 0) {
    await db.attendanceRawEvents.bulkPut(inserted);
    await deriveDailyAttendanceForEvents(inserted, context);
  }

  // Reconcile any duplicate raw events whose daily record is missing (e.g. from earlier builds) with ZERO historical SMS
  if (duplicateMappedForReconcile.length > 0) {
    await deriveDailyAttendanceForEvents(duplicateMappedForReconcile, {
      ...context,
      isHistoricalSync: true,
      onlyIfDailyMissing: true,
    });
  }

  return { inserted, duplicates, unknownUsers };
}

export async function deriveDailyAttendanceForEvents(
  events: AttendanceRawEvent[],
  context: {
    students: Student[];
    staff: StaffMember[];
    institutionName: string;
    isHistoricalSync?: boolean;
    onlyIfDailyMissing?: boolean;
    now?: Date;
  }
): Promise<void> {
  const mappedEvents = events.filter((e) => e.personId && (e.personType === 'student' || e.personType === 'staff'));
  if (mappedEvents.length === 0) return;

  const [settings, shifts, holidays, leaves] = await Promise.all([
    getAttendanceStudioSettings(),
    getAttendanceShifts(),
    getHolidays(),
    getLeaveRequests(),
  ]);

  // Unique (personType, personId, date) pairs affected
  const groups = new Map<string, { personType: AttendancePersonType; personId: string; date: string }>();
  for (const e of mappedEvents) {
    const key = `${e.personType}|${e.personId}|${e.date}`;
    if (!groups.has(key)) {
      groups.set(key, {
        personType: e.personType as AttendancePersonType,
        personId: e.personId!,
        date: e.date,
      });
    }
  }

  const now = context.now || new Date();
  const nowIso = now.toISOString();
  const studentById = new Map(context.students.map((s) => [s.id, s]));
  const staffById = new Map(context.staff.map((s) => [s.id, s]));

  for (const g of groups.values()) {
    const dayEvents = await db.attendanceRawEvents
      .where('[personId+date]')
      .equals([g.personId, g.date])
      .toArray();

    const shift = resolveShiftForTarget(
      shifts,
      g.personType,
      g.personType === 'student' ? settings.defaultStudentShiftId : settings.defaultStaffShiftId
    );
    const hol = isHolidayDate(g.date, holidays, settings.weeklyHolidays, g.personType);
    const leave = hasApprovedLeaveOnDate(g.personId, g.date, leaves);

    const derived = deriveDailyAttendanceFromEvents({
      date: g.date,
      events: dayEvents,
      shift,
      isHoliday: hol.isHoliday,
      hasApprovedLeave: Boolean(leave),
      now,
      autoMarkAbsentAfterClosing: settings.autoMarkAbsentAfterClosing,
    });

    if (derived.status === 'unmarked' || derived.status === 'holiday') continue;

    const sourceInfo = deriveDailySourceFromEvents(dayEvents);
    const effectiveRecordedBy = context.onlyIfDailyMissing
      ? `${sourceInfo.label} (Reconciled)`
      : sourceInfo.label;

    if (g.personType === 'student') {
      const stu = studentById.get(g.personId);
      if (!stu) continue;
      if (!isPersonActiveOnDate('student', stu, g.date)) continue;

      const existingList = await db.studentAttendance
        .where('[studentId+date]')
        .equals([g.personId, g.date])
        .toArray();
      const existing = existingList[0];
      if (context.onlyIfDailyMissing && existing) continue;
      // NEVER overwrite an authorized manual correction during later biometric sync
      if (existing && existing.source === 'manual' && existing.correctionReason) {
        continue;
      }

      const record: StudentAttendance = {
        id: existing?.id || `satt_${g.personId}_${g.date}`,
        studentId: g.personId,
        classId: stu.classId || '',
        sectionId: stu.sectionId || 'all',
        date: g.date,
        status:
          derived.status === 'half_day'
            ? 'half_day'
            : derived.status === 'late'
            ? 'late'
            : derived.status === 'leave'
            ? 'leave'
            : derived.status === 'absent'
            ? 'absent'
            : 'present',
        inTime: derived.inTime || existing?.inTime,
        outTime: derived.outTime || existing?.outTime,
        source: sourceInfo.source,
        attendanceScope: dayEvents.find((e) => e.attendanceScope)?.attendanceScope || existing?.attendanceScope,
        isLate: derived.isLate,
        lateMinutes: derived.lateMinutes,
        isEarlyLeave: derived.isEarlyLeave,
        earlyLeaveMinutes: derived.earlyLeaveMinutes,
        shiftId: shift.id,
        rawEventCount: derived.rawEventCount,
        note: existing?.note || (derived.missingIn ? 'OUT-only punch (missing IN)' : undefined),
        recordedBy: effectiveRecordedBy,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
      };
      await db.studentAttendance.put(record);

      // Durable guardian SMS outbox AFTER successful commit (never historical)
      if (!context.isHistoricalSync && !context.onlyIfDailyMissing) {
        const guardianPhone = stu.guardianMobile || stu.fatherMobile || stu.motherMobile || '';
        if (derived.inTime && (!existing || !existing.inTime)) {
          await enqueueAttendanceSmsIfEligible(
            {
              category: 'attendance_in',
              personType: 'student',
              personId: stu.id,
              personName: stu.nameBn || stu.name,
              contactNumber: guardianPhone,
              attendanceDate: g.date,
              timeLabel: derived.inTime,
              institutionName: context.institutionName,
              isHistoricalSync: false,
            },
            settings,
            now
          );
        }
        if (derived.outTime && (derived as any).isExplicitOut !== false && (!existing || !existing.outTime)) {
          await enqueueAttendanceSmsIfEligible(
            {
              category: 'attendance_out',
              personType: 'student',
              personId: stu.id,
              personName: stu.nameBn || stu.name,
              contactNumber: guardianPhone,
              attendanceDate: g.date,
              timeLabel: derived.outTime,
              institutionName: context.institutionName,
              isHistoricalSync: false,
            },
            settings,
            now
          );
        }
      }
    } else {
      const stf = staffById.get(g.personId);
      if (!stf) continue;
      if (!isPersonActiveOnDate('staff', stf, g.date)) continue;

      const existingStaff = await db.staffAttendance.get(`${g.personId}_${g.date}`);
      if (context.onlyIfDailyMissing && existingStaff) continue;
      if (existingStaff && existingStaff.source === 'manual' && existingStaff.correctionReason) {
        continue;
      }

      const mappedStatus: AttendanceStatus =
        derived.status === 'half_day'
          ? 'half_day'
          : derived.status === 'late'
          ? 'late'
          : derived.status === 'leave'
          ? 'leave'
          : derived.status === 'absent'
          ? 'absent'
          : 'present';
      const baseRec = await markAttendance(
        g.personId,
        g.date,
        mappedStatus,
        derived.inTime,
        derived.outTime,
        sourceInfo.source,
        effectiveRecordedBy
      );
      await db.staffAttendance.put({
        ...baseRec,
        isLate: derived.isLate,
        lateMinutes: derived.lateMinutes,
        isEarlyLeave: derived.isEarlyLeave,
        earlyLeaveMinutes: derived.earlyLeaveMinutes,
        shiftId: shift.id,
        rawEventCount: derived.rawEventCount,
      });
    }
  }
}

// ============================================================================
// Audited Manual Corrections (Atomic record update + immutable audit log)
// ============================================================================
export async function applyAuditedAttendanceCorrection(input: {
  personType: AttendancePersonType;
  personId: string;
  personName: string;
  classId?: string;
  sectionId?: string;
  date: string;
  newStatus: 'present' | 'absent' | 'late' | 'leave' | 'half_day';
  newInTime?: string;
  newOutTime?: string;
  reason: string;
}): Promise<AttendanceCorrectionLog> {
  assertPermission('attendance:correct');
  if (!input.reason || input.reason.trim().length < 3) {
    throw new Error('A correction reason (at least 3 characters) is required for audit compliance.');
  }
  const { actorId, actorName } = getActorInfo();
  const nowIso = new Date().toISOString();

  return db.transaction(
    'rw',
    db.studentAttendance,
    db.staffAttendance,
    db.attendanceCorrectionLogs,
    async (tx) => {
      let prevStatus = 'unmarked';
      let prevIn = '';
      let prevOut = '';

      if (input.personType === 'student') {
        const list = await tx.studentAttendance
          .where('[studentId+date]')
          .equals([input.personId, input.date])
          .toArray();
        const existing = list[0];
        if (existing) {
          prevStatus = existing.status;
          prevIn = existing.inTime || '';
          prevOut = existing.outTime || '';
        }
        const studentStatus: StudentAttendance['status'] =
          input.newStatus === 'half_day' ? 'present' : input.newStatus;
        await tx.studentAttendance.put({
          id: existing?.id || `satt_${input.personId}_${input.date}`,
          studentId: input.personId,
          classId: input.classId || existing?.classId || '',
          sectionId: input.sectionId || existing?.sectionId || 'all',
          date: input.date,
          status: studentStatus,
          inTime: input.newInTime ?? existing?.inTime ?? '',
          outTime: input.newOutTime ?? existing?.outTime ?? '',
          source: 'manual',
          correctionReason: input.reason.trim(),
          note: input.reason.trim(),
          recordedBy: actorName,
          createdAt: existing?.createdAt || nowIso,
          updatedAt: nowIso,
        });
      } else {
        const recordId = `${input.personId}_${input.date}`;
        const existing = await tx.staffAttendance.get(recordId);
        if (existing) {
          prevStatus = existing.status;
          prevIn = existing.inTime || '';
          prevOut = existing.outTime || '';
        }
        await tx.staffAttendance.put({
          id: recordId,
          staffId: input.personId,
          date: input.date,
          status: input.newStatus as AttendanceStatus,
          inTime: input.newInTime ?? existing?.inTime ?? '',
          outTime: input.newOutTime ?? existing?.outTime ?? '',
          source: 'manual',
          updatedBy: actorName,
          correctionReason: input.reason.trim(),
          updatedAt: nowIso,
        });
      }

      const auditEntry: AttendanceCorrectionLog = {
        id: generateId('acorr_'),
        personType: input.personType,
        personId: input.personId,
        personName: input.personName,
        date: input.date,
        previousStatus: prevStatus,
        newStatus: input.newStatus,
        previousInTime: prevIn || undefined,
        newInTime: input.newInTime || undefined,
        previousOutTime: prevOut || undefined,
        newOutTime: input.newOutTime || undefined,
        reason: input.reason.trim(),
        actorId,
        actorName,
        createdAt: nowIso,
      };
      await tx.attendanceCorrectionLogs.put(auditEntry);
      return auditEntry;
    }
  );
}

export async function getAttendanceCorrectionLogs(limit = 200): Promise<AttendanceCorrectionLog[]> {
  const all = await db.attendanceCorrectionLogs.toArray();
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

// ============================================================================
// Dynamic Report Aggregators (Zero hardcoded schedules or thresholds)
// ============================================================================
export interface MonthlyRegisterRow {
  personId: string;
  classId?: string;
  sectionId?: string;
  code: string;
  name: string;
  subtitle: string;
  days: Record<number, string>; // 1..31 -> 'P' | 'L' | 'HD' | 'A' | 'LV' | 'H' | ''
  workingDays: number;
  presentDays: number;
  lateDays: number;
  halfDays: number;
  effectivePresentDays: number;
  absentDays: number;
  leaveDays: number;
  unmarkedDays: number;
  consecutiveAbsences: number;
  isIncomplete: boolean;
  percentage: number;
  meetsStipendThreshold?: boolean | null;
  stipendStatus: 'eligible' | 'below_threshold' | 'incomplete' | 'not_configured';
}

export async function buildMonthlyRegisterReport(params: {
  personType: AttendancePersonType;
  yearMonth: string; // YYYY-MM
  students: Student[];
  staff: StaffMember[];
  classId?: string;
  sectionId?: string;
  academicSessionId?: string;
  enrollments?: any[];
  now?: Date;
}): Promise<{ rows: MonthlyRegisterRow[]; daysInMonth: number; totalWorkingDays: number; stipendThreshold: number | null }> {
  const [yearStr, monthStr] = params.yearMonth.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const daysInMonth = new Date(year, month, 0).getDate();
  const startDate = `${params.yearMonth}-01`;
  const endDate = `${params.yearMonth}-${String(daysInMonth).padStart(2, '0')}`;
  const todayStr = getLocalDateString(params.now || new Date());
  const capDate = todayStr < endDate ? todayStr : endDate;

  const [settings, holidays, leaves] = await Promise.all([
    getAttendanceStudioSettings(),
    getHolidays(),
    getLeaveRequests(),
  ]);

  const monthWorkingDays = computeApplicableWorkingDays({
    startDate,
    endDate,
    holidays,
    weeklyHolidays: settings.weeklyHolidays,
    capAtDate: capDate,
    personType: params.personType,
  });

  const rows: MonthlyRegisterRow[] = [];

  if (params.personType === 'student') {
    const [allAtt, allEnrollments] = await Promise.all([
      db.studentAttendance.where('date').between(startDate, endDate, true, true).toArray(),
      params.enrollments ? Promise.resolve(params.enrollments) : db.enrollments.toArray().catch(() => []),
    ]);
    const byStudentDate = new Map<string, StudentAttendance>();
    for (const r of allAtt) {
      byStudentDate.set(`${r.studentId}|${r.date}`, r);
    }

    const enrollmentsByStudent = new Map<string, any[]>();
    for (const enr of allEnrollments) {
      if (!enr || !enr.studentId) continue;
      const list = enrollmentsByStudent.get(enr.studentId) || [];
      list.push(enr);
      enrollmentsByStudent.set(enr.studentId, list);
    }

    const resolvedCohort: Array<{
      stu: Student;
      classId: string;
      sectionId: string;
      roll: string;
      enrolledDate?: string;
      withdrawnDate?: string;
    }> = [];

    for (const s of params.students) {
      const stuEnrs = enrollmentsByStudent.get(s.id) || [];
      // Resolve historical enrollment matching requested academicSessionId or target yearMonth
      let histEnr: any = null;
      if (params.academicSessionId && params.academicSessionId !== 'all') {
        histEnr = stuEnrs.find(
          (e) => e.academicSessionId === params.academicSessionId || e.sessionId === params.academicSessionId
        );
        // If student has enrollments table records and none match the requested session, check student's own session
        const stuSess = (s as any).academicSessionId || (s as any).sessionId;
        if (!histEnr && stuSess !== params.academicSessionId) continue;
      } else if (stuEnrs.length > 0) {
        histEnr =
          stuEnrs.find((e) => {
            const st = normalizeDatePrefix(e.enrolledDate || e.admissionDate);
            const en = normalizeDatePrefix(e.withdrawnDate || e.endDate);
            if (st && st > endDate) return false;
            if (en && en < startDate) return false;
            if (e.academicYear && String(e.academicYear).includes(yearStr)) return true;
            return Boolean(st || en);
          }) || stuEnrs.find((e) => e.status === 'active') || null;
      }

      const effClassId = histEnr?.classId || s.classId || '';
      const effSectionId = histEnr?.sectionId || s.sectionId || '';
      const effRoll = histEnr?.roll || s.roll || s.studentId || '';
      const enrolledDate =
        normalizeDatePrefix(histEnr?.enrolledDate || histEnr?.admissionDate) ||
        normalizeDatePrefix((s as any).admissionDate || (s as any).enrollmentDate);
      const withdrawnDate =
        normalizeDatePrefix(histEnr?.withdrawnDate || histEnr?.endDate) ||
        normalizeDatePrefix((s as any).withdrawalDate || (s as any).tcDate || (s as any).leftDate);

      // Exclude students who were not yet enrolled by endDate or already withdrawn before startDate
      if (enrolledDate && enrolledDate > endDate) continue;
      if (withdrawnDate && withdrawnDate < startDate) continue;
      if (!withdrawnDate && s.status && s.status !== 'active' && !histEnr) continue;

      if (params.classId && params.classId !== 'all' && effClassId !== params.classId) continue;
      if (params.sectionId && params.sectionId !== 'all' && effSectionId !== params.sectionId) continue;

      resolvedCohort.push({
        stu: s,
        classId: effClassId,
        sectionId: effSectionId,
        roll: effRoll,
        enrolledDate,
        withdrawnDate,
      });
    }

    resolvedCohort.sort(
      (a, b) =>
        a.classId.localeCompare(b.classId) ||
        (parseInt(a.roll, 10) || 9999) - (parseInt(b.roll, 10) || 9999)
    );

    for (const item of resolvedCohort) {
      const { stu, classId: effClassId, sectionId: effSectionId, roll, enrolledDate, withdrawnDate } = item;
      const applicableWorking = computeApplicableWorkingDays({
        startDate,
        endDate,
        enrolledOrJoinedDate: enrolledDate,
        endedOrWithdrawnDate: withdrawnDate,
        holidays,
        weeklyHolidays: settings.weeklyHolidays,
        capAtDate: capDate,
      });
      const workingSet = new Set(applicableWorking);

      const days: Record<number, string> = {};
      let presentDays = 0;
      let lateDays = 0;
      let halfDays = 0;
      let effectivePresentDays = 0;
      let absentDays = 0;
      let leaveDays = 0;
      let unmarkedDays = 0;
      let curStreak = 0;
      let maxStreak = 0;

      for (let d = 1; d <= daysInMonth; d++) {
        const ds = `${params.yearMonth}-${String(d).padStart(2, '0')}`;

        // Strictly exclude future, pre-enrollment, and post-withdrawal dates from BOTH numerator and denominator
        const isOutOfTenureOrFuture =
          ds > capDate ||
          (enrolledDate ? ds < enrolledDate : false) ||
          (withdrawnDate ? ds > withdrawnDate : false);

        if (isOutOfTenureOrFuture) {
          days[d] = '';
          continue;
        }

        if (isHolidayDate(ds, holidays, settings.weeklyHolidays).isHoliday) {
          days[d] = 'H';
          continue;
        }

        // Applicable working day (in denominator)
        if (!workingSet.has(ds)) {
          days[d] = '';
          continue;
        }

        const rec = byStudentDate.get(`${stu.id}|${ds}`);
        if (rec) {
          if (rec.status === 'present') {
            days[d] = 'P';
            presentDays++;
            effectivePresentDays += 1;
            curStreak = 0;
          } else if (rec.status === 'late') {
            days[d] = 'L';
            presentDays++;
            lateDays++;
            effectivePresentDays += 1;
            curStreak = 0;
          } else if ((rec.status as string) === 'half_day') {
            days[d] = 'HD';
            halfDays++;
            effectivePresentDays += 0.5;
            curStreak = 0;
          } else if (rec.status === 'leave') {
            days[d] = 'LV';
            leaveDays++;
            curStreak = 0;
          } else {
            days[d] = 'A';
            absentDays++;
            curStreak++;
            if (curStreak > maxStreak) maxStreak = curStreak;
          }
        } else {
          // Unmarked working day: unknown status, never counts as confirmed consecutive absence
          days[d] = '';
          unmarkedDays++;
          curStreak = 0;
        }
      }

      const denom = applicableWorking.length;
      const pct = denom > 0 ? Math.min(100, Math.round((effectivePresentDays / denom) * 1000) / 10) : 0;
      const isIncomplete = denom === 0 || unmarkedDays > 0;

      let stipendStatus: MonthlyRegisterRow['stipendStatus'] = 'not_configured';
      let meetsStipendThreshold: boolean | null = null;
      if (settings.stipendMinAttendancePct !== null) {
        if (isIncomplete) {
          // Never report incomplete/unmarked or zero-working-day data as eligible or ineligible
          stipendStatus = 'incomplete';
          meetsStipendThreshold = null;
        } else if (pct >= settings.stipendMinAttendancePct) {
          stipendStatus = 'eligible';
          meetsStipendThreshold = true;
        } else {
          stipendStatus = 'below_threshold';
          meetsStipendThreshold = false;
        }
      }

      rows.push({
        personId: stu.id,
        classId: effClassId,
        sectionId: effSectionId,
        code: roll,
        name: stu.nameBn || stu.name,
        subtitle: stu.studentId || '',
        days,
        workingDays: denom,
        presentDays,
        lateDays,
        halfDays,
        effectivePresentDays,
        absentDays,
        leaveDays,
        unmarkedDays,
        consecutiveAbsences: maxStreak,
        isIncomplete,
        percentage: pct,
        meetsStipendThreshold,
        stipendStatus,
      });
    }
  } else {
    const allAtt = await db.staffAttendance.where('date').between(startDate, endDate, true, true).toArray();
    const byStaffDate = new Map<string, any>();
    for (const r of allAtt) {
      byStaffDate.set(`${r.staffId}|${r.date}`, r);
    }

    for (const stf of params.staff) {
      const joinedDate = normalizeDatePrefix(stf.joiningDate);
      const endedDate = normalizeDatePrefix(
        (stf as any).resignationDate || (stf as any).terminationDate || (stf as any).endDate || (stf as any).leftDate
      );
      if (joinedDate && joinedDate > endDate) continue;
      if (endedDate && endedDate < startDate) continue;
      if (!endedDate && (stf as any).status && (stf as any).status !== 'active' && (stf as any).status !== 'on_leave') continue;

      const applicableWorking = computeApplicableWorkingDays({
        startDate,
        endDate,
        enrolledOrJoinedDate: joinedDate,
        endedOrWithdrawnDate: endedDate,
        holidays,
        weeklyHolidays: settings.weeklyHolidays,
        capAtDate: capDate,
      });
      const workingSet = new Set(applicableWorking);

      const days: Record<number, string> = {};
      let presentDays = 0;
      let lateDays = 0;
      let halfDays = 0;
      let effectivePresentDays = 0;
      let absentDays = 0;
      let leaveDays = 0;
      let unmarkedDays = 0;
      let curStreak = 0;
      let maxStreak = 0;

      for (let d = 1; d <= daysInMonth; d++) {
        const ds = `${params.yearMonth}-${String(d).padStart(2, '0')}`;

        // Strictly exclude future, pre-joining, and post-employment dates from BOTH numerator and denominator
        const isOutOfTenureOrFuture =
          ds > capDate ||
          (joinedDate ? ds < joinedDate : false) ||
          (endedDate ? ds > endedDate : false);

        if (isOutOfTenureOrFuture) {
          days[d] = '';
          continue;
        }

        if (isHolidayDate(ds, holidays, settings.weeklyHolidays).isHoliday) {
          days[d] = 'H';
          continue;
        }

        if (!workingSet.has(ds)) {
          days[d] = '';
          continue;
        }

        const rec = byStaffDate.get(`${stf.id}|${ds}`);
        if (rec) {
          if (rec.status === 'present') {
            days[d] = 'P';
            presentDays++;
            effectivePresentDays += 1;
            curStreak = 0;
          } else if (rec.status === 'half_day') {
            days[d] = 'HD';
            halfDays++;
            effectivePresentDays += 0.5;
            curStreak = 0;
          } else if (rec.status === 'late') {
            days[d] = 'L';
            presentDays++;
            lateDays++;
            effectivePresentDays += 1;
            curStreak = 0;
          } else if (rec.status === 'leave') {
            days[d] = 'LV';
            leaveDays++;
            curStreak = 0;
          } else {
            days[d] = 'A';
            absentDays++;
            curStreak++;
            if (curStreak > maxStreak) maxStreak = curStreak;
          }
        } else if (hasApprovedLeaveOnDate(stf.id, ds, leaves)) {
          days[d] = 'LV';
          leaveDays++;
          curStreak = 0;
        } else {
          days[d] = '';
          unmarkedDays++;
          curStreak = 0;
        }
      }

      const denom = applicableWorking.length;
      const pct = denom > 0 ? Math.min(100, Math.round((effectivePresentDays / denom) * 1000) / 10) : 0;

      rows.push({
        personId: stf.id,
        code: stf.customStaffId || stf.pdsId || '',
        name: stf.nameBn || stf.name,
        subtitle: stf.designationBn || stf.designation || '',
        days,
        workingDays: denom,
        presentDays,
        lateDays,
        halfDays,
        effectivePresentDays,
        absentDays,
        leaveDays,
        unmarkedDays,
        consecutiveAbsences: maxStreak,
        isIncomplete: denom === 0 || unmarkedDays > 0,
        percentage: pct,
        meetsStipendThreshold: null,
        stipendStatus: 'not_configured',
      });
    }
  }

  return {
    rows,
    daysInMonth,
    totalWorkingDays: monthWorkingDays.length,
    stipendThreshold: settings.stipendMinAttendancePct,
  };
}
