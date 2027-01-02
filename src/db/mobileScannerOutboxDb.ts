import Dexie, { type Table } from 'dexie';
import type {
  AttendancePersonType,
  AttendanceScopeMode,
  FaceRecognitionSettings,
  MobileVerifiedIdentity,
  ProvisionedFaceTemplateEntry,
} from '../types';

export type OutboxSyncStatus = 'pending' | 'syncing' | 'synced' | 'rejected' | 'conflict';

export interface MobileOutboxRecord {
  eventId: string;
  qrPayload?: string;
  identificationMethod?: 'qr' | 'face_1to1' | 'face_1toN';
  scanMode: 'auto' | 'in' | 'out';
  personFilter: 'auto' | AttendancePersonType;
  attendanceScope: AttendanceScopeMode;
  scannedAt: string;
  date: string;
  scannerId: string;
  institutionKey?: string;
  personType?: AttendancePersonType;
  personId?: string;
  templateVersion?: string;
  matchScore?: number;
  livenessScore?: number;
  humanReviewed?: boolean;
  identity?: MobileVerifiedIdentity;
  syncStatus: OutboxSyncStatus;
  retryCount: number;
  lastAttemptAt?: string;
  syncedAt?: string;
  errorReason?: string;
  hostDuplicate?: boolean;
  createdAt: string;
}

export interface PersistentTrustedScannerSession {
  key: 'active';
  hostUrl: string;
  knownHosts: string[];
  scannerId: string;
  deviceSecret: string;
  sessionId: string;
  sessionToken: string;
  institutionName: string;
  institutionKey: string;
  allowedPersonTypes: AttendancePersonType[];
  allowedScopes: AttendanceScopeMode[];
  allowedClassIds?: string[];
  authorizationVersion?: number;
  offlineAuthorizationExpiresAt?: string;
  expiresAt: string;
  lastSyncedAt?: string;
  rosterVersion?: string;
  updatedAt: string;
}

export interface ProvisionedStudentEntry {
  id: string;
  studentId?: string;
  roll?: string;
  name: string;
  nameBn?: string;
  classId?: string;
  className?: string;
  sectionId?: string;
  sectionName?: string;
  cardVersion: number;
  cardTokenV1: string;
  cardTokenV2?: string;
}

export interface ProvisionedStaffEntry {
  id: string;
  customStaffId?: string;
  name: string;
  nameBn?: string;
  designation?: string;
  cardVersion: number;
  cardTokenV1: string;
  cardTokenV2?: string;
}

export interface ProvisionedAttendancePolicy {
  duplicateWindowMinutes: number;
  minOutGapMinutes: number;
  maxClockDriftMinutes: number;
  shiftStartTime: string;
  shiftEndTime: string;
  weeklyHolidays: number[];
  holidays: Array<{ date: string; endDate?: string; title?: string; appliesTo?: string }>;
}

export interface OfflineRosterCacheRecord {
  key: 'active';
  institutionName: string;
  institutionKey: string;
  rosterVersion: string;
  serverTime: string;
  provisionedAt: string;
  revokedCardTokens: string[];
  policy: ProvisionedAttendancePolicy;
  students: ProvisionedStudentEntry[];
  staff: ProvisionedStaffEntry[];
  /** Key: `${personType}:${personId}:${date}` */
  todayCommitted: Record<string, { firstIn?: string; lastOut?: string; status?: string }>;
  faceSettings?: FaceRecognitionSettings;
  faceTemplates?: ProvisionedFaceTemplateEntry[];
}

export interface MobileOutboxStats {
  totalCaptured: number;
  pendingCount: number;
  syncingCount: number;
  hostConfirmedCount: number;
  rejectedCount: number;
  conflictCount: number;
}

export class StoragePersistenceError extends Error {
  public readonly code: 'QUOTA_EXCEEDED' | 'STORAGE_UNAVAILABLE' | 'WRITE_FAILED';
  constructor(
    message: string,
    code: 'QUOTA_EXCEEDED' | 'STORAGE_UNAVAILABLE' | 'WRITE_FAILED' = 'WRITE_FAILED'
  ) {
    super(message);
    this.name = 'StoragePersistenceError';
    this.code = code;
  }
}

class BiddalokMobileScannerDB extends Dexie {
  outbox!: Table<MobileOutboxRecord, string>;
  trustedSession!: Table<PersistentTrustedScannerSession, string>;
  rosterCache!: Table<OfflineRosterCacheRecord, string>;

  constructor() {
    super('BiddalokMobileScannerDB');
    this.version(1).stores({
      outbox: '&eventId, syncStatus, scannedAt, date, [personType+personId+date]',
      trustedSession: '&key',
      rosterCache: '&key',
    });
  }
}

export const mobileScannerDb = new BiddalokMobileScannerDB();

const LEGACY_QUEUE_KEY = ['biddalok', 'mobile', 'qr', 'queue', 'v1'].join('_');
const LEGACY_SESSION_KEY = ['biddalok', 'mobile', 'scanner', 'session', 'v1'].join('_');

function classifyDexieError(err: any): StoragePersistenceError {
  const name = String(err?.name || err?.inner?.name || '');
  const msg = String(err?.message || err?.inner?.message || 'Durable local storage write failed');
  if (name === 'QuotaExceededError' || /quota/i.test(msg)) {
    return new StoragePersistenceError(
      'Local device storage is full (QuotaExceededError). Free space or synchronize pending attendance before scanning more cards.',
      'QUOTA_EXCEEDED'
    );
  }
  if (name === 'MissingAPIError' || /IndexedDB/i.test(msg)) {
    return new StoragePersistenceError(
      'Durable browser storage (IndexedDB) is unavailable in this browsing context.',
      'STORAGE_UNAVAILABLE'
    );
  }
  return new StoragePersistenceError(msg, 'WRITE_FAILED');
}

/**
 * Transactionally persists an accepted scan event into IndexedDB BEFORE any
 * network submission or success feedback. Never truncates, never falls back to
 * volatile memory, and throws StoragePersistenceError on quota/DB failure.
 */
export async function persistOutboxScan(
  record: Omit<MobileOutboxRecord, 'syncStatus' | 'createdAt' | 'date'> & {
    syncStatus?: OutboxSyncStatus;
    createdAt?: string;
    date?: string;
  }
): Promise<{ inserted: boolean; record: MobileOutboxRecord }> {
  const nowIso = new Date().toISOString();
  const dateStr = record.date || String(record.scannedAt || nowIso).slice(0, 10);
  const fullRecord: MobileOutboxRecord = {
    ...record,
    date: dateStr,
    syncStatus: record.syncStatus || 'pending',
    retryCount: Number(record.retryCount) || 0,
    createdAt: record.createdAt || nowIso,
  };

  try {
    return await mobileScannerDb.transaction('rw', mobileScannerDb.outbox, async () => {
      const existing = await mobileScannerDb.outbox.get(fullRecord.eventId);
      if (existing) {
        return { inserted: false, record: existing };
      }
      await mobileScannerDb.outbox.add(fullRecord);
      return { inserted: true, record: fullRecord };
    });
  } catch (err) {
    throw classifyDexieError(err);
  }
}

export async function getOutboxStats(): Promise<MobileOutboxStats> {
  const all = await mobileScannerDb.outbox.toArray();
  let pendingCount = 0;
  let syncingCount = 0;
  let hostConfirmedCount = 0;
  let rejectedCount = 0;
  let conflictCount = 0;

  for (const r of all) {
    if (r.syncStatus === 'pending') pendingCount += 1;
    else if (r.syncStatus === 'syncing') syncingCount += 1;
    else if (r.syncStatus === 'synced') hostConfirmedCount += 1;
    else if (r.syncStatus === 'rejected') rejectedCount += 1;
    else if (r.syncStatus === 'conflict') conflictCount += 1;
  }

  return {
    totalCaptured: all.length,
    pendingCount,
    syncingCount,
    hostConfirmedCount,
    rejectedCount,
    conflictCount,
  };
}

/**
 * Recovers any records stuck in 'syncing' (e.g., after an abrupt mobile crash/restart)
 * back into 'pending' so they are never stranded.
 */
export async function recoverInterruptedSyncingEvents(): Promise<number> {
  return mobileScannerDb.transaction('rw', mobileScannerDb.outbox, async () => {
    const stuck = await mobileScannerDb.outbox.where('syncStatus').equals('syncing').toArray();
    if (stuck.length === 0) return 0;
    for (const item of stuck) {
      await mobileScannerDb.outbox.update(item.eventId, { syncStatus: 'pending' });
    }
    return stuck.length;
  });
}

export async function listPendingOutboxBatch(limit = 50): Promise<MobileOutboxRecord[]> {
  const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
  const items = await mobileScannerDb.outbox
    .where('syncStatus')
    .equals('pending')
    .sortBy('scannedAt');
  return items.slice(0, bounded);
}

export async function listRecentOutboxRecords(limit = 30): Promise<MobileOutboxRecord[]> {
  const all = await mobileScannerDb.outbox.orderBy('scannedAt').reverse().limit(limit).toArray();
  return all;
}

export async function listRejectedOrConflictOutbox(): Promise<MobileOutboxRecord[]> {
  const [rejected, conflict] = await Promise.all([
    mobileScannerDb.outbox.where('syncStatus').equals('rejected').toArray(),
    mobileScannerDb.outbox.where('syncStatus').equals('conflict').toArray(),
  ]);
  return [...rejected, ...conflict].sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
}

export async function getPersonLocalOutboxEventsForDate(
  personType: AttendancePersonType,
  personId: string,
  date: string
): Promise<MobileOutboxRecord[]> {
  return mobileScannerDb.outbox
    .where('[personType+personId+date]')
    .equals([personType, personId, date])
    .toArray();
}

export async function markOutboxEventsStatus(
  updates: Array<{
    eventId: string;
    syncStatus: OutboxSyncStatus;
    syncedAt?: string;
    lastAttemptAt?: string;
    errorReason?: string;
    incrementRetry?: boolean;
    hostDuplicate?: boolean;
    identity?: MobileVerifiedIdentity;
    personType?: AttendancePersonType;
    personId?: string;
  }>
): Promise<void> {
  if (updates.length === 0) return;
  try {
    await mobileScannerDb.transaction('rw', mobileScannerDb.outbox, async () => {
      for (const u of updates) {
        const existing = await mobileScannerDb.outbox.get(u.eventId);
        if (!existing) continue;
        await mobileScannerDb.outbox.update(u.eventId, {
          syncStatus: u.syncStatus,
          syncedAt: u.syncedAt ?? existing.syncedAt,
          lastAttemptAt: u.lastAttemptAt ?? new Date().toISOString(),
          errorReason: u.errorReason,
          retryCount: u.incrementRetry ? (existing.retryCount || 0) + 1 : existing.retryCount,
          hostDuplicate: u.hostDuplicate ?? existing.hostDuplicate,
          identity: u.identity ?? existing.identity,
          personType: u.personType ?? existing.personType,
          personId: u.personId ?? existing.personId,
        });
      }
    });
  } catch (err) {
    throw classifyDexieError(err);
  }
}

export async function retryRejectedOutboxEvent(eventId: string): Promise<void> {
  await mobileScannerDb.outbox.update(eventId, {
    syncStatus: 'pending',
    errorReason: undefined,
  });
}

export async function dismissRejectedOutboxEvent(eventId: string): Promise<void> {
  await mobileScannerDb.outbox.delete(eventId);
}

// ============================================================================
// Persistent Trusted Session & Offline Roster Cache
// ============================================================================

export async function loadTrustedScannerSession(): Promise<PersistentTrustedScannerSession | null> {
  try {
    const rec = await mobileScannerDb.trustedSession.get('active');
    return rec || null;
  } catch {
    return null;
  }
}

export async function saveTrustedScannerSession(
  session: Omit<PersistentTrustedScannerSession, 'key' | 'updatedAt'> | null
): Promise<void> {
  try {
    if (!session) {
      await mobileScannerDb.trustedSession.delete('active');
      return;
    }
    await mobileScannerDb.trustedSession.put({
      ...session,
      key: 'active',
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    throw classifyDexieError(err);
  }
}

export async function loadOfflineRosterCache(): Promise<OfflineRosterCacheRecord | null> {
  try {
    const rec = await mobileScannerDb.rosterCache.get('active');
    return rec || null;
  } catch {
    return null;
  }
}

export async function saveOfflineRosterCache(
  cache: Omit<OfflineRosterCacheRecord, 'key'> | null
): Promise<void> {
  try {
    if (!cache) {
      await mobileScannerDb.rosterCache.delete('active');
      return;
    }
    await mobileScannerDb.rosterCache.put({
      ...cache,
      key: 'active',
    });
  } catch (err) {
    throw classifyDexieError(err);
  }
}

// ============================================================================
// Safe Migration of Legacy localStorage Pending Queue & Session (Zero Data Loss)
// ============================================================================

export async function migrateLegacyLocalStorageScannerData(): Promise<{
  migratedEvents: number;
  migratedSession: boolean;
}> {
  let migratedEvents = 0;
  let migratedSession = false;

  if (typeof localStorage === 'undefined') {
    return { migratedEvents: 0, migratedSession: false };
  }

  // 1. Migrate legacy pending queue atomically into IndexedDB before clearing localStorage
  try {
    const rawQueue = localStorage.getItem(LEGACY_QUEUE_KEY);
    if (rawQueue) {
      const parsed = JSON.parse(rawQueue);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const nowIso = new Date().toISOString();
        await mobileScannerDb.transaction('rw', mobileScannerDb.outbox, async () => {
          for (const item of parsed) {
            if (!item || !item.eventId || !item.qrPayload) continue;
            const exists = await mobileScannerDb.outbox.get(String(item.eventId));
            if (exists) continue;
            const scannedAt = String(item.scannedAt || nowIso);
            await mobileScannerDb.outbox.add({
              eventId: String(item.eventId),
              qrPayload: String(item.qrPayload),
              scanMode: item.scanMode === 'in' || item.scanMode === 'out' ? item.scanMode : 'auto',
              personFilter:
                item.personFilter === 'student' || item.personFilter === 'staff' ? item.personFilter : 'auto',
              attendanceScope:
                item.attendanceScope === 'class' || item.attendanceScope === 'staff_inout'
                  ? item.attendanceScope
                  : 'gate',
              scannedAt,
              date: scannedAt.slice(0, 10),
              scannerId: String(item.scannerId || 'migrated_legacy'),
              syncStatus: 'pending',
              retryCount: Number(item.retryCount) || 0,
              createdAt: nowIso,
            });
            migratedEvents += 1;
          }
        });
      }
      // Only remove legacy localStorage key AFTER IndexedDB transaction commits
      localStorage.removeItem(LEGACY_QUEUE_KEY);
    }
  } catch (err) {
    throw classifyDexieError(err);
  }

  // 2. Migrate legacy session if no IndexedDB trustedSession exists yet
  try {
    const existingSession = await mobileScannerDb.trustedSession.get('active');
    const rawSession = localStorage.getItem(LEGACY_SESSION_KEY);
    if (!existingSession && rawSession) {
      const parsed = JSON.parse(rawSession);
      if (parsed?.hostUrl && parsed?.scannerId && parsed?.sessionToken) {
        await mobileScannerDb.trustedSession.put({
          key: 'active',
          hostUrl: String(parsed.hostUrl),
          knownHosts: [String(parsed.hostUrl)],
          scannerId: String(parsed.scannerId),
          deviceSecret: String(parsed.deviceSecret || ''),
          sessionId: String(parsed.sessionId || ''),
          sessionToken: String(parsed.sessionToken),
          institutionName: String(parsed.institutionName || 'Biddalok'),
          institutionKey: String(parsed.institutionKey || 'BDLK'),
          allowedPersonTypes: Array.isArray(parsed.allowedPersonTypes)
            ? parsed.allowedPersonTypes
            : ['student', 'staff'],
          allowedScopes: Array.isArray(parsed.allowedScopes)
            ? parsed.allowedScopes
            : ['gate', 'class', 'staff_inout'],
          allowedClassIds: Array.isArray(parsed.allowedClassIds) ? parsed.allowedClassIds : undefined,
          expiresAt: String(parsed.expiresAt || new Date(Date.now() + 12 * 3600_000).toISOString()),
          updatedAt: new Date().toISOString(),
        });
        migratedSession = true;
      }
      localStorage.removeItem(LEGACY_SESSION_KEY);
    }
  } catch {
    // Non-fatal if legacy session JSON was malformed
  }

  return { migratedEvents, migratedSession };
}

/**
 * Exports all unsynchronized (pending/rejected/conflict) outbox records as a portable
 * JSON transfer bundle so no local data is abandoned during an HTTP->HTTPS origin migration.
 */
export async function exportPendingOutboxForMigration(): Promise<string> {
  const unsynced = await mobileScannerDb.outbox
    .filter((r) => r.syncStatus !== 'synced')
    .toArray();
  return JSON.stringify({
    format: 'biddalok_mobile_outbox_v1',
    exportedAt: new Date().toISOString(),
    count: unsynced.length,
    records: unsynced,
  });
}

/**
 * Imports a previously exported pending outbox transfer bundle into IndexedDB idempotently.
 */
export async function importPendingOutboxForMigration(rawJson: string): Promise<{ imported: number; skipped: number }> {
  const parsed = JSON.parse(rawJson);
  if (!parsed || parsed.format !== 'biddalok_mobile_outbox_v1' || !Array.isArray(parsed.records)) {
    throw new Error('Invalid Biddalok outbox migration file.');
  }
  let imported = 0;
  let skipped = 0;
  await mobileScannerDb.transaction('rw', mobileScannerDb.outbox, async () => {
    for (const r of parsed.records) {
      if (!r?.eventId || !r?.qrPayload) {
        skipped += 1;
        continue;
      }
      const existing = await mobileScannerDb.outbox.get(String(r.eventId));
      if (existing) {
        skipped += 1;
        continue;
      }
      await mobileScannerDb.outbox.add({
        ...r,
        syncStatus: r.syncStatus === 'rejected' || r.syncStatus === 'conflict' ? r.syncStatus : 'pending',
      });
      imported += 1;
    }
  });
  return { imported, skipped };
}
