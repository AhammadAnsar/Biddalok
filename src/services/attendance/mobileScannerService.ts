import jsQR from 'jsqr';
import type {
  AcademicClass,
  AcademicSection,
  AttendancePersonType,
  AttendanceScopeMode,
  Institution,
  MobilePairingOffer,
  MobileQueuedScan,
  MobileScanAck,
  MobileScannerSessionRecord,
  MobileVerifiedIdentity,
  StaffMember,
  Student,
} from '../../types';
import { recordQrAttendanceScan } from './qrCredentialService';
import { assertPermission } from '../../security/guard';
import { useAuthStore } from '../../store/useAuthStore';
import {
  getOutboxStats,
  getPersonLocalOutboxEventsForDate,
  listPendingOutboxBatch,
  loadOfflineRosterCache,
  loadTrustedScannerSession,
  markOutboxEventsStatus,
  persistOutboxScan,
  recoverInterruptedSyncingEvents,
  saveOfflineRosterCache,
  saveTrustedScannerSession,
  type MobileOutboxRecord,
  type MobileOutboxStats,
  type OfflineRosterCacheRecord,
  type PersistentTrustedScannerSession,
} from '../../db/mobileScannerOutboxDb';

const MOBILE_QUEUE_STORAGE_KEY = ['biddalok', 'mobile', 'qr', 'queue', 'v1'].join('_');
const MOBILE_SESSION_STORAGE_KEY = ['biddalok', 'mobile', 'scanner', 'session', 'v1'].join('_');

export interface StoredConnectedScannerSession {
  hostUrl: string;
  knownHosts?: string[];
  scannerId: string;
  deviceSecret?: string;
  sessionId: string;
  sessionToken: string;
  institutionName: string;
  institutionKey?: string;
  allowedPersonTypes: AttendancePersonType[];
  allowedScopes: AttendanceScopeMode[];
  allowedClassIds?: string[];
  expiresAt: string;
  lastSyncedAt?: string;
  rosterVersion?: string;
}

export function generateMobileEventId(scannerId = 'standalone'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `evt_${scannerId}_${Date.now()}_${rand}`;
}

/**
 * Decodes a QR code from an HTMLVideoElement frame using:
 * 1. Native BarcodeDetector (when available, e.g., Android Chrome)
 * 2. Bundled jsQR canvas fallback (iOS Safari, Firefox, Windows Electron)
 */
export async function decodeQrFromVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  nativeDetector?: any
): Promise<string | null> {
  if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }

  if (nativeDetector && typeof nativeDetector.detect === 'function') {
    try {
      const codes = await nativeDetector.detect(video);
      if (Array.isArray(codes) && codes.length > 0 && codes[0]?.rawValue) {
        return String(codes[0].rawValue);
      }
    } catch {
      // Fall through to bundled jsQR decoder
    }
  }

  // Bundled jsQR fallback (downscale max width to 640px for smooth mobile FPS)
  const targetW = Math.min(640, video.videoWidth);
  const scale = targetW / video.videoWidth;
  const targetH = Math.max(1, Math.round(video.videoHeight * scale));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetW, targetH);
  const imgData = ctx.getImageData(0, 0, targetW, targetH);
  const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
    inversionAttempts: 'dontInvert',
  });
  return decoded?.data ? String(decoded.data) : null;
}

/**
 * Validates that a host URL is a well-formed http/https origin.
 * Rejects javascript:, file:, data:, or malformed host strings.
 */
export function validateHostOrigin(rawUrl: string): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Offline Camera-Photo QR Decoder (supported fallback mode on Android Chrome & iOS Safari
 * when running over plain LAN HTTP where browsers block continuous getUserMedia camera streams).
 * Uses bundled jsQR over a multi-scale offscreen canvas — zero internet or external API needed.
 */
export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  if (!file) return null;
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load captured image'));
      el.src = objectUrl;
    });

    const maxSizes = [1200, 720, 480];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    for (const maxDim of maxSizes) {
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width || 1, img.naturalHeight || img.height || 1));
      const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
        inversionAttempts: 'attemptBoth',
      });
      if (decoded?.data) return String(decoded.data);
    }
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

let memoryPendingQueue: MobileQueuedScan[] = [];

// ============================================================================
// Durable Pending Queue (for Offline / Disconnected Recovery)
// ============================================================================
export function loadMobilePendingQueue(): MobileQueuedScan[] {
  try {
    if (typeof localStorage === 'undefined') return [...memoryPendingQueue];
    const raw = localStorage.getItem(MOBILE_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [...memoryPendingQueue];
  }
}

export function saveMobilePendingQueue(items: MobileQueuedScan[]): void {
  const bounded = items.slice(-500);
  memoryPendingQueue = [...bounded];
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(MOBILE_QUEUE_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // ignore quota errors
  }
}

export function enqueueMobileScan(item: MobileQueuedScan): MobileQueuedScan[] {
  const existing = loadMobilePendingQueue();
  if (existing.some((x) => x.eventId === item.eventId)) return existing;
  const next = [...existing, item];
  saveMobilePendingQueue(next);
  return next;
}

export function removeAckedMobileScans(ackedEventIds: string[]): MobileQueuedScan[] {
  const ackSet = new Set(ackedEventIds);
  const next = loadMobilePendingQueue().filter((item) => !ackSet.has(item.eventId));
  saveMobilePendingQueue(next);
  return next;
}

export function loadStoredConnectedSession(): StoredConnectedScannerSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(MOBILE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredConnectedScannerSession;
    if (!parsed?.sessionToken || !parsed?.hostUrl) return null;
    if (parsed.expiresAt && Date.now() > new Date(parsed.expiresAt).getTime()) {
      localStorage.removeItem(MOBILE_SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredConnectedSession(session: StoredConnectedScannerSession | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!session) {
      localStorage.removeItem(MOBILE_SESSION_STORAGE_KEY);
    } else {
      localStorage.setItem(MOBILE_SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {}
}

// ============================================================================
// Mode A: Standalone Mobile Scanner (Direct Canonical Pipeline)
// ============================================================================
export async function submitStandaloneMobileScan(params: {
  eventId: string;
  qrPayload: string;
  scanMode: 'auto' | 'in' | 'out';
  personFilter: 'auto' | AttendancePersonType;
  attendanceScope: AttendanceScopeMode;
  allowedClassIds?: string[];
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  sections: AcademicSection[];
  operatorId?: string;
}): Promise<MobileScanAck> {
  const res = await recordQrAttendanceScan({
    rawPayload: params.qrPayload,
    source: 'qr_remote',
    scanMode: params.scanMode,
    personFilter: params.personFilter,
    attendanceScope: params.attendanceScope,
    allowedClassIds: params.allowedClassIds,
    institution: params.institution,
    students: params.students,
    staff: params.staff,
    classes: params.classes,
    sections: params.sections,
    eventId: params.eventId,
    scannerId: 'mobile_standalone',
    operatorId: params.operatorId,
  });

  if (!res.ok || !res.person) {
    return {
      ok: false,
      eventId: params.eventId,
      committed: false,
      reason: res.reason || 'not_found',
    };
  }

  const isDup = (res.duplicates || 0) > 0 && (res.inserted || 0) === 0;
  return {
    ok: true,
    eventId: params.eventId,
    committed: true,
    duplicate: isDup,
    recordedAt: res.timestampIso,
    identity: {
      personType: res.person.personType,
      personId: res.person.personId,
      displayName: res.person.displayName,
      nameBn: res.person.nameBn,
      code: res.person.code,
      photo: res.person.photo,
      className: res.person.className,
      sectionName: res.person.sectionName,
      designation: res.person.designation,
    },
  };
}

// ============================================================================
// Mode B & C: Desktop-Connected & Multi-Scanner Client Protocol
// ============================================================================
export async function requestMobilePairing(params: {
  hostUrl: string;
  pairingToken: string;
  deviceName: string;
}): Promise<{ ok: boolean; scannerId?: string; sessionId?: string; pollSecret?: string; error?: string }> {
  const base = params.hostUrl.replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/mobile-scanner/pair/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pairingToken: params.pairingToken,
      deviceName: params.deviceName,
    }),
  });
  return resp.json();
}

export async function pollMobilePairingStatus(params: {
  hostUrl: string;
  scannerId: string;
  pollSecret: string;
}): Promise<{
  ok: boolean;
  status?: 'pending_approval' | 'approved' | 'disconnected' | 'revoked';
  sessionToken?: string;
  deviceSecret?: string;
  sessionId?: string;
  institutionName?: string;
  institutionKey?: string;
  knownHosts?: string[];
  allowedPersonTypes?: AttendancePersonType[];
  allowedScopes?: AttendanceScopeMode[];
  allowedClassIds?: string[];
  authorizationVersion?: number;
  offlineAuthorizationExpiresAt?: string;
  expiresAt?: string;
}> {
  const base = params.hostUrl.replace(/\/+$/, '');
  const resp = await fetch(
    `${base}/api/mobile-scanner/pair/status?scannerId=${encodeURIComponent(params.scannerId)}`,
    {
      headers: { 'X-Poll-Secret': params.pollSecret },
    }
  );
  return resp.json();
}

export async function submitConnectedMobileScan(
  session: StoredConnectedScannerSession,
  scan: MobileQueuedScan
): Promise<MobileScanAck> {
  const base = session.hostUrl.replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/mobile-scanner/scan`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.sessionToken}`,
    },
    body: JSON.stringify(scan),
  });
  if (resp.status === 401) {
    return { ok: false, eventId: scan.eventId, committed: false, reason: 'unauthorized_session' };
  }
  return resp.json();
}

export async function syncConnectedMobileQueue(
  session: StoredConnectedScannerSession
): Promise<{ synced: number; remaining: number; acks: MobileScanAck[] }> {
  const queue = loadMobilePendingQueue();
  if (queue.length === 0) return { synced: 0, remaining: 0, acks: [] };

  const base = session.hostUrl.replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/mobile-scanner/sync-batch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.sessionToken}`,
    },
    body: JSON.stringify({ items: queue }),
  });

  if (!resp.ok) {
    throw new Error(`Sync failed (${resp.status})`);
  }

  const data = (await resp.json()) as { ok: boolean; acks: MobileScanAck[] };
  const acks = Array.isArray(data.acks) ? data.acks : [];
  const removable = acks
    .filter((a) => a.committed || (a.reason && a.reason !== 'db_unavailable' && a.reason !== 'unauthorized_session'))
    .map((a) => a.eventId);

  const remaining = removeAckedMobileScans(removable);
  return {
    synced: acks.filter((a) => a.committed).length,
    remaining: remaining.length,
    acks,
  };
}

export async function sendMobileHeartbeatStatus(
  session: StoredConnectedScannerSession,
  pendingCount: number
): Promise<{ ok: boolean; unauthorized?: boolean; serverTime?: string }> {
  try {
    const base = session.hostUrl.replace(/\/+$/, '');
    const resp = await fetch(`${base}/api/mobile-scanner/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.sessionToken}`,
      },
      body: JSON.stringify({ pendingCount }),
    });
    if (resp.status === 401) return { ok: false, unauthorized: true };
    if (!resp.ok) return { ok: false };
    const data = await resp.json().catch(() => ({}));
    return { ok: true, serverTime: data?.serverTime };
  } catch {
    return { ok: false };
  }
}

export async function sendMobileHeartbeat(
  session: StoredConnectedScannerSession,
  pendingCount: number
): Promise<boolean> {
  const res = await sendMobileHeartbeatStatus(session, pendingCount);
  return res.ok;
}

export async function disconnectConnectedMobileSession(
  session: StoredConnectedScannerSession,
  options: { forgetDevice?: boolean } = {}
): Promise<void> {
  try {
    const base = session.hostUrl.replace(/\/+$/, '');
    await fetch(`${base}/api/mobile-scanner/disconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.sessionToken}`,
      },
      body: '{}',
    });
  } catch {
    // Host may be offline during disconnect
  } finally {
    if (options.forgetDevice) {
      saveStoredConnectedSession(null);
      await saveTrustedScannerSession(null).catch(() => {});
      await saveOfflineRosterCache(null).catch(() => {});
    }
  }
}

// ============================================================================
// Offline-First Provisioned QR Validation, Session Renewal & Bidirectional Sync
// ============================================================================

export function parseQrPayloadClient(raw: string): {
  format: 'bdlk_v2' | 'bdlk_v1' | 'legacy_url' | 'legacy_id';
  institutionKey?: string;
  personType?: AttendancePersonType;
  cardVersion?: number;
  tokenOrId: string;
} | null {
  const text = String(raw || '').trim();
  if (!text) return null;
  const v2 = /^BDLK:2:([A-Z0-9_-]{1,16}):(STU|STAFF):(\d{1,3}):([A-Z0-9_-]{10,32})$/i.exec(text);
  if (v2) {
    return {
      format: 'bdlk_v2',
      institutionKey: v2[1].toUpperCase(),
      personType: v2[2].toUpperCase() === 'STU' ? 'student' : 'staff',
      cardVersion: Number(v2[3]) || 1,
      tokenOrId: v2[4].toUpperCase(),
    };
  }
  const v1 = /^BDLK:1:([A-Z0-9_-]{1,16}):(STU|STAFF):([A-Z0-9_-]{6,32})$/i.exec(text);
  if (v1) {
    return {
      format: 'bdlk_v1',
      institutionKey: v1[1].toUpperCase(),
      personType: v1[2].toUpperCase() === 'STU' ? 'student' : 'staff',
      tokenOrId: v1[3].toUpperCase(),
    };
  }
  if (/^https?:\/\//i.test(text) || text.includes('#/verify/')) {
    try {
      const url = new URL(text.startsWith('http') ? text : `https://local.biddalok/${text.replace(/^#\/?/, '')}`);
      const idParam = url.searchParams.get('id') || url.searchParams.get('studentId') || url.searchParams.get('staffId');
      if (idParam) {
        return {
          format: 'legacy_url',
          personType: url.searchParams.get('staffId') ? 'staff' : undefined,
          tokenOrId: idParam.trim(),
        };
      }
      const parts = url.pathname.split('/').filter(Boolean);
      const last = parts[parts.length - 1];
      if (last && last.length >= 2) {
        return {
          format: 'legacy_url',
          personType: url.pathname.includes('staff') ? 'staff' : undefined,
          tokenOrId: last.trim(),
        };
      }
    } catch {}
  }
  const cleaned = text.replace(/^ID:\s*/i, '').trim();
  if (cleaned.length >= 2 && cleaned.length <= 64) {
    return { format: 'legacy_id', tokenOrId: cleaned };
  }
  return null;
}

/**
 * Validates a scanned QR payload 100% offline against the provisioned minimal
 * authorized roster cache (precomputed cardTokenV1/V2 — zero raw secret on phone).
 */
export function resolveOfflineProvisionedQr(
  rawPayload: string,
  roster: OfflineRosterCacheRecord | null,
  allowedPersonTypes: AttendancePersonType[],
  allowedClassIds: string[] | undefined,
  personFilter: 'auto' | AttendancePersonType
):
  | {
      ok: true;
      identity: {
        personType: AttendancePersonType;
        personId: string;
        displayName: string;
        nameBn?: string;
        code: string;
        className?: string;
        sectionName?: string;
        designation?: string;
      };
    }
  | { ok: false; reason: string } {
  const parsed = parseQrPayloadClient(rawPayload);
  if (!parsed) return { ok: false, reason: 'invalid_format' };
  if (!roster) return { ok: false, reason: 'roster_not_provisioned' };

  const revokedSet = new Set((roster.revokedCardTokens || []).map((t) => t.toUpperCase()));
  if (revokedSet.has(parsed.tokenOrId.toUpperCase())) {
    return { ok: false, reason: 'revoked' };
  }

  if (
    (parsed.format === 'bdlk_v2' || parsed.format === 'bdlk_v1') &&
    roster.institutionKey &&
    parsed.institutionKey !== roster.institutionKey
  ) {
    return { ok: false, reason: 'wrong_institution' };
  }

  const checkStu = (stu: OfflineRosterCacheRecord['students'][number]) => {
    if (personFilter !== 'auto' && personFilter !== 'student') return { ok: false as const, reason: 'wrong_person_type' };
    if (!allowedPersonTypes.includes('student')) return { ok: false as const, reason: 'wrong_person_type' };
    if (Array.isArray(allowedClassIds) && allowedClassIds.length > 0) {
      if (!stu.classId || !allowedClassIds.includes(stu.classId)) {
        return { ok: false as const, reason: 'class_not_permitted' };
      }
    }
    return {
      ok: true as const,
      identity: {
        personType: 'student' as const,
        personId: stu.id,
        displayName: stu.nameBn || stu.name,
        nameBn: stu.nameBn,
        code: stu.roll || stu.studentId || stu.id,
        className: stu.className,
        sectionName: stu.sectionName,
      },
    };
  };

  const checkStf = (stf: OfflineRosterCacheRecord['staff'][number]) => {
    if (personFilter !== 'auto' && personFilter !== 'staff') return { ok: false as const, reason: 'wrong_person_type' };
    if (!allowedPersonTypes.includes('staff')) return { ok: false as const, reason: 'wrong_person_type' };
    return {
      ok: true as const,
      identity: {
        personType: 'staff' as const,
        personId: stf.id,
        displayName: stf.nameBn || stf.name,
        nameBn: stf.nameBn,
        code: stf.customStaffId || stf.id,
        designation: stf.designation,
      },
    };
  };

  if (parsed.format === 'bdlk_v2' || parsed.format === 'bdlk_v1') {
    if (parsed.personType === 'student') {
      const m = roster.students.find((s) =>
        parsed.format === 'bdlk_v2'
          ? (!parsed.cardVersion || parsed.cardVersion === s.cardVersion) && s.cardTokenV2 === parsed.tokenOrId
          : s.cardTokenV1 === parsed.tokenOrId
      );
      return m ? checkStu(m) : { ok: false, reason: 'not_found' };
    }
    if (parsed.personType === 'staff') {
      const m = roster.staff.find((s) =>
        parsed.format === 'bdlk_v2'
          ? (!parsed.cardVersion || parsed.cardVersion === s.cardVersion) && s.cardTokenV2 === parsed.tokenOrId
          : s.cardTokenV1 === parsed.tokenOrId
      );
      return m ? checkStf(m) : { ok: false, reason: 'not_found' };
    }
  }

  const needle = parsed.tokenOrId.toLowerCase();
  const stuHits =
    parsed.personType !== 'staff'
      ? roster.students.filter(
          (s) =>
            String(s.id || '').toLowerCase() === needle ||
            String(s.studentId || '').toLowerCase() === needle
        )
      : [];
  const stfHits =
    parsed.personType !== 'student'
      ? roster.staff.filter(
          (s) =>
            String(s.id || '').toLowerCase() === needle ||
            String(s.customStaffId || '').toLowerCase() === needle
        )
      : [];

  if (stuHits.length + stfHits.length > 1) return { ok: false, reason: 'ambiguous' };
  if (stuHits.length === 1) return checkStu(stuHits[0]);
  if (stfHits.length === 1) return checkStf(stfHits[0]);
  return { ok: false, reason: 'not_found' };
}

/**
 * Checks local IndexedDB outbox + todayCommitted cache to block rapid duplicate
 * scans and prevent accidental premature OUT punches while scanning continuously.
 */
export async function checkLocalDuplicateOrPrematureOut(params: {
  personType: AttendancePersonType;
  personId: string;
  dateStr: string;
  scanMs: number;
  scanMode: 'auto' | 'in' | 'out';
  roster: OfflineRosterCacheRecord | null;
}): Promise<{ blocked: boolean; reason?: 'duplicate_window' | 'premature_out' }> {
  const dupMin = Math.max(1, Number(params.roster?.policy?.duplicateWindowMinutes) || 2);
  const minOutGapMin = Math.max(5, Number(params.roster?.policy?.minOutGapMinutes) || 30);
  const dupWindowMs = dupMin * 60_000;
  const minOutGapMs = minOutGapMin * 60_000;

  const localEvents = await getPersonLocalOutboxEventsForDate(
    params.personType,
    params.personId,
    params.dateStr
  );
  const validLocal = localEvents.filter((e) => e.syncStatus !== 'rejected' && e.syncStatus !== 'conflict');

  for (const ev of validLocal) {
    const evMs = Date.parse(ev.scannedAt);
    if (Number.isFinite(evMs) && Math.abs(params.scanMs - evMs) <= dupWindowMs) {
      return { blocked: true, reason: 'duplicate_window' };
    }
  }

  // Prevent accidental premature OUT punch right after an IN punch
  if (params.scanMode === 'out') {
    const committedKey = `${params.personType}:${params.personId}:${params.dateStr}`;
    const committed = params.roster?.todayCommitted?.[committedKey];
    let earliestInMs = Infinity;
    if (committed?.firstIn) {
      const parsedIn = Date.parse(`${params.dateStr}T${committed.firstIn.length === 5 ? `${committed.firstIn}:00` : committed.firstIn}`);
      if (Number.isFinite(parsedIn)) earliestInMs = Math.min(earliestInMs, parsedIn);
    }
    for (const ev of validLocal) {
      const evMs = Date.parse(ev.scannedAt);
      if (Number.isFinite(evMs)) earliestInMs = Math.min(earliestInMs, evMs);
    }
    if (Number.isFinite(earliestInMs) && params.scanMs - earliestInMs < minOutGapMs) {
      return { blocked: true, reason: 'premature_out' };
    }
  }

  return { blocked: false };
}

/**
 * Offline-first durable capture: validates locally if roster is provisioned,
 * persists transactionally into IndexedDB outbox FIRST (throws StoragePersistenceError
 * on failure so capture NEVER fakes success), and registers Background Sync if supported.
 */
export async function captureMobileAttendanceToOutbox(params: {
  session: PersistentTrustedScannerSession;
  qrPayload: string;
  scanMode: 'auto' | 'in' | 'out';
  personFilter: 'auto' | AttendancePersonType;
  attendanceScope: AttendanceScopeMode;
  roster: OfflineRosterCacheRecord | null;
  scannedAt?: string;
}): Promise<
  | { ok: true; duplicate: boolean; record: MobileOutboxRecord; localValidated: boolean }
  | { ok: false; reason: string }
> {
  const scannedAt = params.scannedAt || new Date().toISOString();
  const scanDate = new Date(scannedAt);
  const scanMs = Number.isNaN(scanDate.getTime()) ? Date.now() : scanDate.getTime();
  const dateStr = scannedAt.slice(0, 10);

  // Enforce time-bounded offline authorization window
  if (params.session.offlineAuthorizationExpiresAt) {
    const offExpMs = Date.parse(params.session.offlineAuthorizationExpiresAt);
    if (Number.isFinite(offExpMs) && Date.now() > offExpMs) {
      return { ok: false, reason: 'offline_auth_expired' };
    }
  }

  // Require provisioned roster so unvalidated scans are never presented as verified attendance
  if (!params.roster) {
    return { ok: false, reason: 'roster_not_provisioned' };
  }

  // Enforce institution ownership match between trusted device and cached roster
  if (
    params.session.institutionKey &&
    params.roster.institutionKey &&
    params.session.institutionKey !== params.roster.institutionKey
  ) {
    return { ok: false, reason: 'wrong_institution' };
  }

  const localCheck = resolveOfflineProvisionedQr(
    params.qrPayload,
    params.roster,
    params.session.allowedPersonTypes,
    params.session.allowedClassIds,
    params.personFilter
  );
  if (!localCheck.ok) {
    return { ok: false, reason: 'reason' in localCheck ? localCheck.reason : 'not_found' };
  }

  const localValidated = true;
  const resolvedIdentity = localCheck.identity;
  const personType = localCheck.identity.personType;
  const personId = localCheck.identity.personId;

  const dupCheck = await checkLocalDuplicateOrPrematureOut({
    personType,
    personId,
    dateStr,
    scanMs,
    scanMode: params.scanMode,
    roster: params.roster,
  });
  if (dupCheck.blocked) {
    if (dupCheck.reason === 'premature_out') {
      return { ok: false, reason: 'premature_out' };
    }
    return {
      ok: true,
      duplicate: true,
      localValidated: true,
      record: {
        eventId: generateMobileEventId(params.session.scannerId),
        qrPayload: params.qrPayload,
        scanMode: params.scanMode,
        personFilter: params.personFilter,
        attendanceScope: params.attendanceScope,
        scannedAt,
        date: dateStr,
        scannerId: params.session.scannerId,
        institutionKey: params.session.institutionKey,
        personType,
        personId,
        identity: resolvedIdentity,
        syncStatus: 'synced',
        retryCount: 0,
        createdAt: scannedAt,
      },
    };
  }

  const eventId = generateMobileEventId(params.session.scannerId);
  // Transactional IndexedDB write BEFORE any network call or UI success
  const persisted = await persistOutboxScan({
    eventId,
    qrPayload: params.qrPayload,
    scanMode: params.scanMode,
    personFilter: params.personFilter,
    attendanceScope: params.attendanceScope,
    scannedAt,
    date: dateStr,
    scannerId: params.session.scannerId,
    institutionKey: params.session.institutionKey,
    personType,
    personId,
    identity: resolvedIdentity,
    retryCount: 0,
  });

  void registerBackgroundSyncIfSupported();

  return {
    ok: true,
    duplicate: !persisted.inserted,
    record: persisted.record,
    localValidated,
  };
}

/**
 * Offline-first durable capture for on-device Face Recognition attendance
 * (`face_1to1` or `face_1toN`). Never fabricates fake QR payloads.
 */
export async function captureMobileFaceAttendanceToOutbox(params: {
  session: PersistentTrustedScannerSession;
  identificationMethod: 'face_1to1' | 'face_1toN';
  personType: AttendancePersonType;
  personId: string;
  identity: MobileVerifiedIdentity;
  templateVersion: string;
  matchScore: number;
  livenessScore: number;
  humanReviewed?: boolean;
  qrPayload?: string;
  scanMode: 'auto' | 'in' | 'out';
  personFilter: 'auto' | AttendancePersonType;
  attendanceScope: AttendanceScopeMode;
  roster: OfflineRosterCacheRecord | null;
  scannedAt?: string;
}): Promise<
  | { ok: true; duplicate: boolean; record: MobileOutboxRecord; localValidated: boolean }
  | { ok: false; reason: string }
> {
  const scannedAt = params.scannedAt || new Date().toISOString();
  const scanDate = new Date(scannedAt);
  const scanMs = Number.isNaN(scanDate.getTime()) ? Date.now() : scanDate.getTime();
  const dateStr = scannedAt.slice(0, 10);

  if (params.session.offlineAuthorizationExpiresAt) {
    const offExpMs = Date.parse(params.session.offlineAuthorizationExpiresAt);
    if (Number.isFinite(offExpMs) && Date.now() > offExpMs) {
      return { ok: false, reason: 'offline_auth_expired' };
    }
  }
  if (!params.roster) {
    return { ok: false, reason: 'roster_not_provisioned' };
  }
  if (
    params.session.institutionKey &&
    params.roster.institutionKey &&
    params.session.institutionKey !== params.roster.institutionKey
  ) {
    return { ok: false, reason: 'wrong_institution' };
  }
  if (!params.roster.faceSettings?.enabled) {
    return { ok: false, reason: 'face_disabled' };
  }
  if (params.identificationMethod === 'face_1toN' && !params.roster.faceSettings.faceOnly1NEnabled) {
    return { ok: false, reason: 'face_1n_disabled' };
  }
  if (params.personType === 'student' && !params.roster.faceSettings.studentOptInEnabled) {
    return { ok: false, reason: 'student_face_disabled' };
  }
  if (params.personType === 'staff' && !params.roster.faceSettings.staffPilotEnabled) {
    return { ok: false, reason: 'staff_face_disabled' };
  }
  if (!params.session.allowedPersonTypes.includes(params.personType)) {
    return { ok: false, reason: 'wrong_person_type' };
  }
  if (params.personFilter !== 'auto' && params.personFilter !== params.personType) {
    return { ok: false, reason: 'wrong_person_type' };
  }

  const matchedTemplate = (params.roster.faceTemplates || []).find(
    (t) =>
      t.personType === params.personType &&
      t.personId === params.personId &&
      t.templateVersion === params.templateVersion
  );
  if (!matchedTemplate) {
    return { ok: false, reason: 'face_template_revoked_or_missing' };
  }

  const dupCheck = await checkLocalDuplicateOrPrematureOut({
    personType: params.personType,
    personId: params.personId,
    dateStr,
    scanMs,
    scanMode: params.scanMode,
    roster: params.roster,
  });
  if (dupCheck.blocked) {
    if (dupCheck.reason === 'premature_out') {
      return { ok: false, reason: 'premature_out' };
    }
    return {
      ok: true,
      duplicate: true,
      localValidated: true,
      record: {
        eventId: generateMobileEventId(params.session.scannerId),
        qrPayload: params.qrPayload,
        identificationMethod: params.identificationMethod,
        scanMode: params.scanMode,
        personFilter: params.personFilter,
        attendanceScope: params.attendanceScope,
        scannedAt,
        date: dateStr,
        scannerId: params.session.scannerId,
        institutionKey: params.session.institutionKey,
        personType: params.personType,
        personId: params.personId,
        templateVersion: params.templateVersion,
        matchScore: params.matchScore,
        livenessScore: params.livenessScore,
        humanReviewed: params.humanReviewed,
        identity: params.identity,
        syncStatus: 'synced',
        retryCount: 0,
        createdAt: scannedAt,
      },
    };
  }

  const eventId = generateMobileEventId(params.session.scannerId);
  const persisted = await persistOutboxScan({
    eventId,
    qrPayload: params.qrPayload,
    identificationMethod: params.identificationMethod,
    scanMode: params.scanMode,
    personFilter: params.personFilter,
    attendanceScope: params.attendanceScope,
    scannedAt,
    date: dateStr,
    scannerId: params.session.scannerId,
    institutionKey: params.session.institutionKey,
    personType: params.personType,
    personId: params.personId,
    templateVersion: params.templateVersion,
    matchScore: params.matchScore,
    livenessScore: params.livenessScore,
    humanReviewed: params.humanReviewed,
    identity: params.identity,
    retryCount: 0,
  });

  void registerBackgroundSyncIfSupported();

  return {
    ok: true,
    duplicate: !persisted.inserted,
    record: persisted.record,
    localValidated: true,
  };
}

export async function registerBackgroundSyncIfSupported(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
    const reg: any = await navigator.serviceWorker.ready;
    if (reg?.sync && typeof reg.sync.register === 'function') {
      await reg.sync.register('biddalok-mobile-outbox-sync');
      return true;
    }
  } catch {}
  return false;
}

/**
 * Automatically renews an expired short-lived session token using the persisted
 * revocable deviceSecret, trying hostUrl first and falling back across knownHosts[]
 * if the PC's LAN IP changed.
 */
export async function renewTrustedScannerSession(
  session: PersistentTrustedScannerSession,
  options: { overrideHostUrl?: string } = {}
): Promise<{
  ok: boolean;
  revoked?: boolean;
  session?: PersistentTrustedScannerSession;
  error?: string;
}> {
  if (!session.deviceSecret) {
    return { ok: false, error: 'Missing trusted device secret.' };
  }

  const windowOrigin =
    typeof window !== 'undefined' && window.location?.origin ? validateHostOrigin(window.location.origin) : null;
  const candidates = Array.from(
    new Set(
      [options.overrideHostUrl, session.hostUrl, windowOrigin, ...(session.knownHosts || [])]
        .map((u) => validateHostOrigin(String(u || '')))
        .filter((u): u is string => Boolean(u))
    )
  );

  for (const host of candidates) {
    try {
      const resp = await fetch(`${host}/api/mobile-scanner/session/renew`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scannerId: session.scannerId,
          deviceSecret: session.deviceSecret,
        }),
      });
      if (resp.status === 403) {
        const data = await resp.json().catch(() => ({}));
        if (data?.reason === 'device_revoked') {
          return { ok: false, revoked: true, error: data?.error || 'Device revoked by host.' };
        }
      }
      if (!resp.ok) continue;
      const data = await resp.json();
      if (data?.ok && data?.sessionToken) {
        const mergedHosts = Array.from(
          new Set([host, ...(Array.isArray(data.knownHosts) ? data.knownHosts : []), ...(session.knownHosts || [])])
        );
        const updated: PersistentTrustedScannerSession = {
          ...session,
          hostUrl: host,
          knownHosts: mergedHosts,
          sessionId: data.sessionId || session.sessionId,
          sessionToken: data.sessionToken,
          expiresAt: data.expiresAt || session.expiresAt,
          authorizationVersion: Number(data.authorizationVersion) || session.authorizationVersion || 1,
          offlineAuthorizationExpiresAt:
            data.offlineAuthorizationExpiresAt || session.offlineAuthorizationExpiresAt,
          institutionName: data.institutionName || session.institutionName,
          institutionKey: data.institutionKey || session.institutionKey,
          allowedPersonTypes: data.allowedPersonTypes || session.allowedPersonTypes,
          allowedScopes: data.allowedScopes || session.allowedScopes,
          allowedClassIds: data.allowedClassIds ?? session.allowedClassIds,
          updatedAt: new Date().toISOString(),
        };
        await saveTrustedScannerSession(updated);
        return { ok: true, session: updated };
      }
    } catch {
      // Try next known host endpoint
    }
  }

  return { ok: false, error: 'Host unreachable across known LAN endpoints.' };
}

export async function pullIncrementalRosterBootstrap(
  session: PersistentTrustedScannerSession,
  currentRosterVersion?: string
): Promise<{
  ok: boolean;
  unauthorized?: boolean;
  unchanged?: boolean;
  roster?: OfflineRosterCacheRecord;
  serverTime?: string;
}> {
  const base = session.hostUrl.replace(/\/+$/, '');
  const qs = currentRosterVersion ? `?sinceVersion=${encodeURIComponent(currentRosterVersion)}` : '';
  const resp = await fetch(`${base}/api/mobile-scanner/sync/bootstrap${qs}`, {
    headers: { Authorization: `Bearer ${session.sessionToken}` },
  });
  if (resp.status === 401) return { ok: false, unauthorized: true };
  if (!resp.ok) return { ok: false };
  const data = await resp.json();
  if (!data?.ok) return { ok: false };

  const existing = await loadOfflineRosterCache();
  if (data.unchanged && existing) {
    const updated: OfflineRosterCacheRecord = {
      ...existing,
      serverTime: data.serverTime || new Date().toISOString(),
      todayCommitted: data.todayCommitted || existing.todayCommitted,
    };
    await saveOfflineRosterCache(updated);
    return { ok: true, unchanged: true, roster: updated, serverTime: data.serverTime };
  }

  const nextRoster: OfflineRosterCacheRecord = {
    key: 'active',
    institutionName: data.institutionName || session.institutionName,
    institutionKey: data.institutionKey || session.institutionKey,
    rosterVersion: data.rosterVersion || '',
    serverTime: data.serverTime || new Date().toISOString(),
    provisionedAt: new Date().toISOString(),
    revokedCardTokens: Array.isArray(data.revokedCardTokens) ? data.revokedCardTokens : [],
    policy: data.policy || {
      duplicateWindowMinutes: 2,
      minOutGapMinutes: 30,
      maxClockDriftMinutes: 15,
      shiftStartTime: '09:00',
      shiftEndTime: '16:00',
      weeklyHolidays: [5, 6],
      holidays: [],
    },
    students: Array.isArray(data.students) ? data.students : [],
    staff: Array.isArray(data.staff) ? data.staff : [],
    todayCommitted: data.todayCommitted || {},
    faceSettings: data.faceSettings || undefined,
    faceTemplates: Array.isArray(data.faceTemplates) ? data.faceTemplates : [],
  };
  await saveOfflineRosterCache(nextRoster);
  await saveTrustedScannerSession({
    ...session,
    rosterVersion: nextRoster.rosterVersion,
    allowedPersonTypes: data.allowedPersonTypes || session.allowedPersonTypes,
    allowedClassIds: data.allowedClassIds ?? session.allowedClassIds,
    allowedScopes: data.allowedScopes || session.allowedScopes,
  });
  return { ok: true, unchanged: false, roster: nextRoster, serverTime: data.serverTime };
}

export interface BidirectionalSyncResult {
  ok: boolean;
  offline?: boolean;
  revoked?: boolean;
  rosterSyncFailed?: boolean;
  syncedCount: number;
  rejectedCount: number;
  stats: MobileOutboxStats;
  session: PersistentTrustedScannerSession;
  roster?: OfflineRosterCacheRecord | null;
  lastSyncedAt?: string;
}

let activeSingleFlightSync: Promise<BidirectionalSyncResult> | null = null;

/**
 * Single-flight automatic bidirectional sync coordinator:
 * - Prevents overlapping sync workers.
 * - Recovers any records interrupted mid-flight ('syncing' -> 'pending').
 * - Automatically renews expired session tokens via trusted deviceSecret (and detects permanent revocation).
 * - Uploads pending outbox events in bounded batches of 50 with verified host ACKs.
 * - Preserves rejected/conflicting events for review (never silently deleted).
 * - Pulls incremental authorized roster + policy + todayCommitted updates.
 * - NEVER returns ok: true unless an authenticated host request actually succeeded!
 */
export async function runSingleFlightOutboxSync(
  initialSession: PersistentTrustedScannerSession,
  options: { batchSize?: number; pullRoster?: boolean; overrideHostUrl?: string } = {}
): Promise<BidirectionalSyncResult> {
  if (activeSingleFlightSync) {
    return activeSingleFlightSync;
  }

  const worker = (async (): Promise<BidirectionalSyncResult> => {
    let session = (await loadTrustedScannerSession()) || initialSession;
    const batchSize = Math.max(10, Math.min(100, options.batchSize || 50));
    let syncedCount = 0;
    let rejectedCount = 0;
    let roster = await loadOfflineRosterCache();
    let authenticatedHostConfirmed = false;
    let rosterSyncFailed = false;

    await recoverInterruptedSyncingEvents();

    const ensureFreshToken = async (
      forceRenew = false
    ): Promise<{ ok: boolean; revoked?: boolean; offline?: boolean }> => {
      const expMs = Date.parse(session.expiresAt || '');
      if (!forceRenew && !options.overrideHostUrl && session.sessionToken && Number.isFinite(expMs) && Date.now() < expMs - 60_000) {
        return { ok: true };
      }
      const renewed = await renewTrustedScannerSession(session, { overrideHostUrl: options.overrideHostUrl });
      if (renewed.revoked) return { ok: false, revoked: true };
      if (!renewed.ok || !renewed.session) return { ok: false, offline: true };
      session = renewed.session;
      authenticatedHostConfirmed = true;
      return { ok: true };
    };

    const tokenCheck = await ensureFreshToken(false);
    if (tokenCheck.revoked) {
      return {
        ok: false,
        revoked: true,
        syncedCount: 0,
        rejectedCount: 0,
        stats: await getOutboxStats(),
        session,
        roster,
      };
    }
    if (!tokenCheck.ok) {
      return {
        ok: false,
        offline: true,
        syncedCount: 0,
        rejectedCount: 0,
        stats: await getOutboxStats(),
        session,
        roster,
      };
    }

    // Drain pending outbox in bounded batches
    for (let safetyLoop = 0; safetyLoop < 500; safetyLoop += 1) {
      const batch = await listPendingOutboxBatch(batchSize);
      if (batch.length === 0) break;

      const eventIds = batch.map((b) => b.eventId);
      const nowIso = new Date().toISOString();
      await markOutboxEventsStatus(
        eventIds.map((id) => ({ eventId: id, syncStatus: 'syncing', lastAttemptAt: nowIso }))
      );

      let resp: Response;
      try {
        const base = session.hostUrl.replace(/\/+$/, '');
        const statsBefore = await getOutboxStats();
        const remainingEstimate = Math.max(0, statsBefore.pendingCount);
        resp = await fetch(`${base}/api/mobile-scanner/sync-batch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.sessionToken}`,
          },
          body: JSON.stringify({
            items: batch.map((b) => ({
              eventId: b.eventId,
              qrPayload: b.qrPayload,
              identificationMethod: b.identificationMethod || 'qr',
              personType: b.personType,
              personId: b.personId,
              templateVersion: b.templateVersion,
              matchScore: b.matchScore,
              livenessScore: b.livenessScore,
              humanReviewed: b.humanReviewed,
              scanMode: b.scanMode,
              personFilter: b.personFilter,
              attendanceScope: b.attendanceScope,
              scannedAt: b.scannedAt,
              retryCount: b.retryCount,
            })),
            remainingPending: remainingEstimate,
          }),
        });
      } catch {
        // Network dropped mid-batch: revert 'syncing' back to 'pending' so ZERO events are lost
        await markOutboxEventsStatus(
          eventIds.map((id) => ({
            eventId: id,
            syncStatus: 'pending',
            incrementRetry: true,
          }))
        );
        return {
          ok: false,
          offline: true,
          syncedCount,
          rejectedCount,
          stats: await getOutboxStats(),
          session,
          roster,
        };
      }

      if (resp.status === 401) {
        await markOutboxEventsStatus(
          eventIds.map((id) => ({ eventId: id, syncStatus: 'pending' }))
        );
        const renewed = await renewTrustedScannerSession(session);
        if (renewed.revoked) {
          return {
            ok: false,
            revoked: true,
            syncedCount,
            rejectedCount,
            stats: await getOutboxStats(),
            session,
            roster,
          };
        }
        if (!renewed.ok || !renewed.session) {
          return {
            ok: false,
            offline: true,
            syncedCount,
            rejectedCount,
            stats: await getOutboxStats(),
            session,
            roster,
          };
        }
        session = renewed.session;
        continue;
      }

      if (!resp.ok) {
        await markOutboxEventsStatus(
          eventIds.map((id) => ({
            eventId: id,
            syncStatus: 'pending',
            incrementRetry: true,
          }))
        );
        return {
          ok: false,
          offline: true,
          syncedCount,
          rejectedCount,
          stats: await getOutboxStats(),
          session,
          roster,
        };
      }

      authenticatedHostConfirmed = true;
      const data = (await resp.json()) as { ok: boolean; acks?: MobileScanAck[] };
      const acks = Array.isArray(data.acks) ? data.acks : [];
      const ackMap = new Map(acks.map((a) => [a.eventId, a]));
      const ackIso = new Date().toISOString();

      const updates: Parameters<typeof markOutboxEventsStatus>[0] = [];
      let batchHadRetryableError = false;
      for (const item of batch) {
        const ack = ackMap.get(item.eventId);
        if (!ack) {
          batchHadRetryableError = true;
          updates.push({ eventId: item.eventId, syncStatus: 'pending', incrementRetry: true });
          continue;
        }
        if (ack.committed) {
          syncedCount += 1;
          updates.push({
            eventId: item.eventId,
            syncStatus: 'synced',
            syncedAt: ackIso,
            hostDuplicate: Boolean(ack.duplicate),
            identity: ack.identity || item.identity,
            personType: ack.identity?.personType || item.personType,
            personId: ack.identity?.personId || item.personId,
            errorReason: undefined,
          });
        } else if (
          ack.reason === 'db_unavailable' ||
          ack.reason === 'db_write_failed' ||
          ack.reason === 'unauthorized_session'
        ) {
          batchHadRetryableError = true;
          updates.push({
            eventId: item.eventId,
            syncStatus: 'pending',
            incrementRetry: true,
            errorReason: ack.reason,
          });
        } else {
          // Permanent validation rejection or clock conflict -> preserve for review, never silently drop
          rejectedCount += 1;
          updates.push({
            eventId: item.eventId,
            syncStatus: ack.reason === 'clock_drift_future' ? 'conflict' : 'rejected',
            errorReason: ack.reason || 'rejected',
          });
        }
      }
      await markOutboxEventsStatus(updates);
      if (batchHadRetryableError) break;
    }

    // Pull incremental authorized roster + policy updates (strictly verify reachability!)
    if (options.pullRoster !== false) {
      try {
        const boot = await pullIncrementalRosterBootstrap(session, roster?.rosterVersion);
        if (boot.unauthorized) {
          const renewed = await renewTrustedScannerSession(session);
          if (renewed.revoked) {
            return {
              ok: false,
              revoked: true,
              syncedCount,
              rejectedCount,
              stats: await getOutboxStats(),
              session,
              roster,
            };
          }
          if (!renewed.ok || !renewed.session) {
            return {
              ok: false,
              offline: true,
              rosterSyncFailed: true,
              syncedCount,
              rejectedCount,
              stats: await getOutboxStats(),
              session,
              roster,
            };
          }
          session = renewed.session;
          const retryBoot = await pullIncrementalRosterBootstrap(session, roster?.rosterVersion);
          if (retryBoot.ok && retryBoot.roster) {
            roster = retryBoot.roster;
            authenticatedHostConfirmed = true;
          } else {
            rosterSyncFailed = true;
          }
        } else if (boot.ok && boot.roster) {
          roster = boot.roster;
          authenticatedHostConfirmed = true;
        } else {
          rosterSyncFailed = true;
        }
      } catch {
        rosterSyncFailed = true;
      }
    } else if (!authenticatedHostConfirmed) {
      // No batch sent & pullRoster=false -> explicitly verify authenticated host reachability via heartbeat
      const statsNow = await getOutboxStats();
      const beat = await sendMobileHeartbeatStatus(session, statsNow.pendingCount);
      if (beat.unauthorized) {
        const renewed = await renewTrustedScannerSession(session);
        if (renewed.revoked) {
          return {
            ok: false,
            revoked: true,
            syncedCount,
            rejectedCount,
            stats: statsNow,
            session,
            roster,
          };
        }
        if (renewed.ok && renewed.session) {
          session = renewed.session;
          authenticatedHostConfirmed = true;
        }
      } else if (beat.ok) {
        authenticatedHostConfirmed = true;
      }
    }

    // Never falsely report Live when host was unreachable or roster pull failed without host confirmation
    if (!authenticatedHostConfirmed || (options.pullRoster !== false && rosterSyncFailed)) {
      return {
        ok: false,
        offline: true,
        rosterSyncFailed,
        syncedCount,
        rejectedCount,
        stats: await getOutboxStats(),
        session,
        roster,
      };
    }

    const lastSyncedAt = new Date().toISOString();
    session = { ...session, lastSyncedAt, updatedAt: lastSyncedAt };
    await saveTrustedScannerSession(session);

    return {
      ok: true,
      syncedCount,
      rejectedCount,
      stats: await getOutboxStats(),
      session,
      roster,
      lastSyncedAt,
    };
  })();

  activeSingleFlightSync = worker;
  try {
    return await worker;
  } finally {
    if (activeSingleFlightSync === worker) {
      activeSingleFlightSync = null;
    }
  }
}

// ============================================================================
// Desktop Host Controls (Attendance Studio -> Electron IPC)
// ============================================================================
function getDesktopMobileScannerApi(): any | null {
  if (typeof window !== 'undefined' && (window as any).desktopApi?.mobileScanner) {
    return (window as any).desktopApi.mobileScanner;
  }
  return null;
}

function getHostToken(): string {
  return (
    useAuthStore.getState().sessionToken ||
    (typeof localStorage !== 'undefined' ? localStorage.getItem('sessionToken') || '' : '')
  );
}

export function isDesktopMobileHostAvailable(): boolean {
  return Boolean(getDesktopMobileScannerApi());
}

export async function startHostMobilePairing(appBaseUrl?: string): Promise<MobilePairingOffer> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api) {
    throw new Error('Desktop host pairing requires the Biddalok Windows Desktop application.');
  }
  return api.startPairing(getHostToken(), { appBaseUrl });
}

export async function listHostMobileScanners(): Promise<MobileScannerSessionRecord[]> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api) return [];
  return api.listSessions(getHostToken());
}

export async function approveHostMobileScanner(
  scannerId: string,
  scope?: {
    allowedPersonTypes?: AttendancePersonType[];
    allowedClassIds?: string[];
    allowedScopes?: AttendanceScopeMode[];
  }
): Promise<MobileScannerSessionRecord> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api) throw new Error('Desktop host approval requires Biddalok Desktop.');
  return api.approveSession(getHostToken(), scannerId, scope || {});
}

export async function revokeHostMobileScanner(scannerId: string): Promise<void> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api) return;
  await api.revokeSession(getHostToken(), scannerId);
}

export async function removeHostMobileDevice(scannerId: string): Promise<void> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.removeDevice !== 'function') return;
  await api.removeDevice(getHostToken(), scannerId);
}

export async function stopHostMobileServer(): Promise<void> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api) return;
  await api.stopServer(getHostToken());
}

export interface MobileScannerTlsStatus {
  configured: boolean;
  valid: boolean;
  source?: 'env' | 'settings' | 'none';
  isHttpsActive?: boolean;
  bridgePort?: number;
  localAddresses?: string[];
  certPath?: string;
  keyPath?: string;
  caCertAvailable?: boolean;
  caCertPath?: string;
  caDownloadUrl?: string;
  fingerprint256?: string;
  subject?: string;
  issuer?: string;
  subjectAltName?: string;
  validFrom?: string;
  validTo?: string;
  isSelfSigned?: boolean;
  error?: string;
}

export async function getHostMobileTlsStatus(): Promise<MobileScannerTlsStatus | null> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.getTlsStatus !== 'function') return null;
  return api.getTlsStatus(getHostToken());
}

export async function configureHostMobileTls(payload: {
  enabled: boolean;
  certPath?: string;
  keyPath?: string;
}): Promise<MobileScannerTlsStatus> {
  assertPermission('attendance:devices');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.configureTls !== 'function') {
    throw new Error('TLS configuration requires Biddalok Desktop.');
  }
  return api.configureTls(getHostToken(), payload);
}

export async function provisionHostLocalHttps(options?: {
  forceRegenerateCa?: boolean;
}): Promise<MobileScannerTlsStatus> {
  assertPermission('attendance:devices');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.provisionLocalHttps !== 'function') {
    throw new Error('Local Trusted HTTPS provisioning requires Biddalok Desktop.');
  }
  return api.provisionLocalHttps(getHostToken(), options || {});
}

export async function exportHostRootCa(): Promise<{ saved: boolean; canceled?: boolean; filePath?: string }> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.exportRootCa !== 'function') {
    throw new Error('Root CA export requires Biddalok Desktop.');
  }
  return api.exportRootCa(getHostToken());
}

// ============================================================================
// Scoped Mobile Face Enrollment & Host Health Check Client API
// ============================================================================
export interface MobileFaceEnrollmentRequest {
  enrollmentId: string;
  nonce: string;
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  subtitle?: string;
  consentType: 'staff_self' | 'guardian_minor' | 'student_adult';
  consentGivenBy: string;
  consentRef: string;
  templateVersion: string;
  expiresAt: string;
}

export interface HostMobileFaceEnrollmentStatus {
  enrollmentId: string;
  scannerId: string;
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  subtitle?: string;
  consentType: string;
  consentGivenBy: string;
  consentRef: string;
  templateVersion: string;
  status: 'pending' | 'completed' | 'cancelled' | 'expired' | 'failed';
  error?: string;
  createdAt: string;
  expiresAt: string;
  completedAt?: string;
  templateId?: string;
}

export async function startHostMobileFaceEnrollment(payload: {
  scannerId: string;
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  subtitle?: string;
  consentType: 'staff_self' | 'guardian_minor' | 'student_adult';
  consentGivenBy: string;
  consentRef?: string;
  templateVersion?: string;
}): Promise<HostMobileFaceEnrollmentStatus> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.startFaceEnrollment !== 'function') {
    throw new Error('Mobile face enrollment requires Biddalok Desktop.');
  }
  return api.startFaceEnrollment(getHostToken(), payload);
}

export async function getHostMobileFaceEnrollmentStatus(
  enrollmentId: string
): Promise<HostMobileFaceEnrollmentStatus | null> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.getFaceEnrollmentStatus !== 'function') return null;
  return api.getFaceEnrollmentStatus(getHostToken(), enrollmentId);
}

export async function cancelHostMobileFaceEnrollment(
  enrollmentId: string
): Promise<HostMobileFaceEnrollmentStatus | null> {
  assertPermission('attendance:manage');
  const api = getDesktopMobileScannerApi();
  if (!api || typeof api.cancelFaceEnrollment !== 'function') return null;
  return api.cancelFaceEnrollment(getHostToken(), enrollmentId);
}

export async function checkMobileHostHealth(hostUrl: string): Promise<{
  ok: boolean;
  protocol?: string;
  port?: number;
  serverTime?: string;
}> {
  const valid = validateHostOrigin(hostUrl);
  if (!valid) return { ok: false };
  try {
    const resp = await fetch(`${valid}/api/mobile-scanner/health`, { method: 'GET', cache: 'no-store' });
    if (!resp.ok) return { ok: false };
    const data = await resp.json();
    return { ok: Boolean(data?.ok), protocol: data?.protocol, port: data?.port, serverTime: data?.serverTime };
  } catch {
    return { ok: false };
  }
}

export async function fetchPendingMobileFaceEnrollment(
  session: PersistentTrustedScannerSession
): Promise<{ ok: boolean; unauthorized?: boolean; request: MobileFaceEnrollmentRequest | null }> {
  const base = session.hostUrl.replace(/\/+$/, '');
  try {
    const resp = await fetch(`${base}/api/mobile-scanner/face-enrollment/pending`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${session.sessionToken}` },
      cache: 'no-store',
    });
    if (resp.status === 401) return { ok: false, unauthorized: true, request: null };
    if (!resp.ok) return { ok: false, request: null };
    const data = await resp.json();
    return { ok: Boolean(data?.ok), request: data?.request || null };
  } catch {
    return { ok: false, request: null };
  }
}

export async function submitMobileFaceEnrollmentResult(
  session: PersistentTrustedScannerSession,
  payload: {
    enrollmentId: string;
    nonce: string;
    institutionId: string;
    personType: AttendancePersonType;
    personId: string;
    templateVersion: string;
    embeddings: number[][];
    qualityScore: number;
    livenessScore: number;
  }
): Promise<{ ok: boolean; reason?: string; error?: string; templateId?: string; completedAt?: string }> {
  const base = session.hostUrl.replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/mobile-scanner/face-enrollment/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.sessionToken}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
  return data;
}

export async function cancelMobileFaceEnrollmentFromPhone(
  session: PersistentTrustedScannerSession,
  enrollmentId: string
): Promise<void> {
  const base = session.hostUrl.replace(/\/+$/, '');
  try {
    await fetch(`${base}/api/mobile-scanner/face-enrollment/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.sessionToken}`,
      },
      body: JSON.stringify({ enrollmentId }),
    });
  } catch {
    // Non-fatal if offline
  }
}

