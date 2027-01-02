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
  StaffMember,
  Student,
} from '../../types';
import { recordQrAttendanceScan } from './qrCredentialService';
import { assertPermission } from '../../security/guard';
import { useAuthStore } from '../../store/useAuthStore';

const MOBILE_QUEUE_STORAGE_KEY = 'biddalok_mobile_qr_queue_v1';
const MOBILE_SESSION_STORAGE_KEY = 'biddalok_mobile_scanner_session_v1';

export interface StoredConnectedScannerSession {
  hostUrl: string;
  scannerId: string;
  sessionId: string;
  sessionToken: string;
  institutionName: string;
  allowedPersonTypes: AttendancePersonType[];
  allowedScopes: AttendanceScopeMode[];
  allowedClassIds?: string[];
  expiresAt: string;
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
  sessionId?: string;
  institutionName?: string;
  allowedPersonTypes?: AttendancePersonType[];
  allowedScopes?: AttendanceScopeMode[];
  allowedClassIds?: string[];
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
  // Remove ONLY items that the authoritative host explicitly committed OR permanently rejected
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
): Promise<{ ok: boolean; unauthorized?: boolean }> {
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
    return { ok: resp.ok };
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
  session: StoredConnectedScannerSession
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
    // Clear local session even if host is unreachable
  } finally {
    saveStoredConnectedSession(null);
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
  certPath?: string;
  keyPath?: string;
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
