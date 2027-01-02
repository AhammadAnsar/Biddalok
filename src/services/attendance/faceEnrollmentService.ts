/**
 * Canonical Shared Face Enrollment, Consent & Attendance Recording Service
 *
 * Accessible from:
 * - Attendance Studio -> Face Enrollment Studio
 * - Student Profile
 * - Teacher/Staff Profile
 *
 * Enforces:
 * - Face Recognition is OFF by default; only administrators can enable/configure it.
 * - Explicit consent required (staff_self for staff; guardian_minor/student_adult for students).
 * - Refuses static profile photo auto-enrollment — requires live multi-frame PAD + embeddings.
 * - Stores ONLY AES-256-GCM encrypted 128-D embeddings via canonical DatabaseProvider
 *   (zero raw face images/videos retained).
 * - Records immutable FaceConsentAuditLog entries for every lifecycle event.
 * - Records face attendance directly into the canonical attendance pipeline with source='face_local'
 *   (never generates fake QR payloads).
 */

import { DatabaseProvider } from '../../db/DatabaseProvider';
import { assertPermission } from '../../security/guard';
import { useAuthStore } from '../../store/useAuthStore';
import type {
  AttendancePersonType,
  AttendanceScopeMode,
  FaceConsentAuditLog,
  FaceConsentType,
  FaceRecognitionSettings,
  FaceTemplateRecord,
} from '../../types';
import {
  canProtectFaceTemplatesOnPlatform,
  decryptFaceVectors,
  encryptFaceVectors,
} from './faceTemplateCrypto';
import {
  DEFAULT_FACE_RECOGNITION_SETTINGS,
  type DecryptedEnrolledTemplate,
} from './faceMatcher';
import { FACE_MODEL_MANIFEST_FALLBACK } from './faceAiEngine';
import { ingestRawEventsAndDeriveDaily } from './attendanceStudioService';

const FACE_SETTINGS_KEY = 'faceRecognitionSettings';

function getCurrentActor(): { id: string; name: string } {
  const user = useAuthStore.getState().currentUser;
  return {
    id: user?.id || 'system',
    name: user?.name || user?.username || 'Administrator',
  };
}

function generateId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now()}_${rand}`;
}

export async function loadFaceRecognitionSettings(): Promise<FaceRecognitionSettings> {
  try {
    const raw = (await DatabaseProvider.getSettings(FACE_SETTINGS_KEY)) as FaceRecognitionSettings | null;
    if (raw && typeof raw === 'object') {
      return { ...DEFAULT_FACE_RECOGNITION_SETTINGS, ...raw };
    }
  } catch {
    // Fallback to safe OFF defaults
  }
  return { ...DEFAULT_FACE_RECOGNITION_SETTINGS };
}

export async function saveFaceRecognitionSettings(
  patch: Partial<FaceRecognitionSettings>
): Promise<FaceRecognitionSettings> {
  assertPermission('attendance:devices');
  const current = await loadFaceRecognitionSettings();
  const actor = getCurrentActor();
  const next: FaceRecognitionSettings = {
    ...current,
    ...patch,
    matchThreshold: Math.max(0.30, Math.min(0.85, Number(patch.matchThreshold ?? current.matchThreshold) || 0.42)),
    marginThreshold: Math.max(0.02, Math.min(0.25, Number(patch.marginThreshold ?? current.marginThreshold) || 0.06)),
    minLivenessScore: Math.max(0.35, Math.min(0.95, Number(patch.minLivenessScore ?? current.minLivenessScore) || 0.55)),
    minQualityScore: Math.max(0.30, Math.min(0.90, Number(patch.minQualityScore ?? current.minQualityScore) || 0.50)),
    requireHumanReviewBelow: Math.max(
      0.35,
      Math.min(0.90, Number(patch.requireHumanReviewBelow ?? current.requireHumanReviewBelow) || 0.50)
    ),
    modelBundleVersion: FACE_MODEL_MANIFEST_FALLBACK.bundleVersion,
    templateVersion: FACE_MODEL_MANIFEST_FALLBACK.templateVersion,
    updatedAt: new Date().toISOString(),
    updatedBy: actor.name,
  };
  await DatabaseProvider.saveSettings(FACE_SETTINGS_KEY, next);
  return next;
}

export async function listFaceTemplates(institutionId?: string): Promise<FaceTemplateRecord[]> {
  const all = await DatabaseProvider.getAll<FaceTemplateRecord>('faceTemplates');
  if (!institutionId) return all;
  return all.filter((t) => t.institutionId === institutionId);
}

export async function listFaceConsentLogs(
  institutionId?: string,
  personId?: string
): Promise<FaceConsentAuditLog[]> {
  const all = await DatabaseProvider.getAll<FaceConsentAuditLog>('faceConsentLogs');
  return all
    .filter((l) => (!institutionId || l.institutionId === institutionId) && (!personId || l.personId === personId))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

export async function appendFaceConsentAuditLog(
  entry: Omit<FaceConsentAuditLog, 'id' | 'actorId' | 'actorName' | 'timestamp'>
): Promise<FaceConsentAuditLog> {
  const actor = getCurrentActor();
  const full: FaceConsentAuditLog = {
    ...entry,
    id: generateId('fclog'),
    actorId: actor.id,
    actorName: actor.name,
    timestamp: new Date().toISOString(),
  };
  await DatabaseProvider.insertOrReplace('faceConsentLogs', full);
  return full;
}

/**
 * Supervised live-frame Face Enrollment (individual or bulk sequential).
 * Strictly requires:
 * - Explicit consent reference + consent giver name
 * - At least 3 verified live embeddings (refuses single static profile photo)
 * - Passing PAD liveness & quality scores
 * - Platform WebCrypto AES-256-GCM protection
 */
export async function enrollPersonFaceTemplate(params: {
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  embeddings: number[][];
  qualityScore: number;
  livenessScore: number;
  consentType: FaceConsentType;
  consentGivenBy: string;
  consentRef?: string;
  isLiveCameraCapture: boolean;
}): Promise<FaceTemplateRecord> {
  assertPermission('attendance:manage');

  if (!canProtectFaceTemplatesOnPlatform()) {
    throw new Error('This device/browser context cannot securely encrypt biometric templates.');
  }
  if (!params.isLiveCameraCapture) {
    throw new Error('Automatic enrollment from static profile photos is prohibited. Live camera capture is required.');
  }
  if (!params.institutionId || !params.personId) {
    throw new Error('Valid institutionId and personId are required for face enrollment.');
  }
  if (!params.consentGivenBy || !params.consentGivenBy.trim()) {
    throw new Error('Explicit consent signer name is required before biometric enrollment.');
  }
  if (params.personType === 'student' && params.consentType === 'staff_self') {
    throw new Error('Student biometric enrollment requires guardian_minor or student_adult consent.');
  }
  if (!Array.isArray(params.embeddings) || params.embeddings.length < 3) {
    throw new Error('At least 3 verified live face embeddings are required for reliable enrollment.');
  }
  if (params.embeddings.some((v) => !Array.isArray(v) || v.length !== 128)) {
    throw new Error('Invalid face embedding dimensionality (expected 128-D SFace vectors).');
  }

  const settings = await loadFaceRecognitionSettings();
  if (params.qualityScore < settings.minQualityScore) {
    throw new Error(`Enrollment frame quality (${params.qualityScore}) is below minimum (${settings.minQualityScore}).`);
  }
  if (params.livenessScore < settings.minLivenessScore) {
    throw new Error(`Liveness verification score (${params.livenessScore}) is below minimum (${settings.minLivenessScore}).`);
  }

  const existing = await listFaceTemplates(params.institutionId);
  const prior = existing.find(
    (t) => t.personType === params.personType && t.personId === params.personId
  );

  const templateVersion = FACE_MODEL_MANIFEST_FALLBACK.templateVersion;
  const encrypted = await encryptFaceVectors({
    institutionId: params.institutionId,
    personType: params.personType,
    personId: params.personId,
    templateVersion,
    vectors: params.embeddings,
  });

  const actor = getCurrentActor();
  const nowIso = new Date().toISOString();
  const consentRef = params.consentRef?.trim() || generateId('consent');

  const record: FaceTemplateRecord = {
    id: prior?.id || `ftpl_${params.institutionId}_${params.personType}_${params.personId}`,
    institutionId: params.institutionId,
    personType: params.personType,
    personId: params.personId,
    encryptedPayload: encrypted.encryptedPayload,
    iv: encrypted.iv,
    keyVersion: encrypted.keyVersion,
    modelId: FACE_MODEL_MANIFEST_FALLBACK.embedder.id,
    templateVersion,
    embeddingCount: params.embeddings.length,
    qualityScore: Number(params.qualityScore.toFixed(3)),
    livenessScore: Number(params.livenessScore.toFixed(3)),
    consentRef,
    consentType: params.consentType,
    consentGivenBy: params.consentGivenBy.trim(),
    consentRecordedAt: nowIso,
    status: 'active',
    enrolledBy: actor.name,
    enrolledAt: nowIso,
    revokedAt: undefined,
    revokedReason: undefined,
    updatedAt: nowIso,
  };

  await DatabaseProvider.insertOrReplace('faceTemplates', record);
  await appendFaceConsentAuditLog({
    institutionId: params.institutionId,
    personType: params.personType,
    personId: params.personId,
    action: prior ? 're_enrolled' : 'enrolled',
    consentRef,
    details: `Consent: ${params.consentType} (${params.consentGivenBy.trim()}); embeddings=${params.embeddings.length}; quality=${record.qualityScore}; liveness=${record.livenessScore}`,
  });

  return record;
}

export async function revokePersonFaceTemplate(params: {
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  reason: string;
  withdrawConsent?: boolean;
}): Promise<void> {
  assertPermission('attendance:manage');
  const existing = await listFaceTemplates(params.institutionId);
  const target = existing.find(
    (t) => t.personType === params.personType && t.personId === params.personId
  );
  if (!target) return;

  const nowIso = new Date().toISOString();
  const updated: FaceTemplateRecord = {
    ...target,
    status: 'revoked',
    // Wipe encrypted embedding payload on revocation for strict data minimization
    encryptedPayload: '',
    iv: '',
    embeddingCount: 0,
    revokedAt: nowIso,
    revokedReason: params.reason || 'Revoked by administrator',
    updatedAt: nowIso,
  };
  await DatabaseProvider.insertOrReplace('faceTemplates', updated);
  await appendFaceConsentAuditLog({
    institutionId: params.institutionId,
    personType: params.personType,
    personId: params.personId,
    action: params.withdrawConsent ? 'consent_withdrawn' : 'revoked',
    consentRef: target.consentRef,
    details: params.reason,
  });
}

export async function deletePersonFaceTemplatePermanently(params: {
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  reason: string;
}): Promise<void> {
  assertPermission('attendance:devices');
  const existing = await listFaceTemplates(params.institutionId);
  const target = existing.find(
    (t) => t.personType === params.personType && t.personId === params.personId
  );
  if (!target) return;

  await DatabaseProvider.delete('faceTemplates', target.id);
  await appendFaceConsentAuditLog({
    institutionId: params.institutionId,
    personType: params.personType,
    personId: params.personId,
    action: 'deleted',
    consentRef: target.consentRef,
    details: params.reason || 'Permanent biometric template deletion',
  });
}

/**
 * Loads and decrypts active institution-scoped face templates for local on-device matching.
 */
export async function loadDecryptedActiveFaceTemplates(
  institutionId: string,
  personTypeFilter?: AttendancePersonType
): Promise<DecryptedEnrolledTemplate[]> {
  const templates = await listFaceTemplates(institutionId);
  const active = templates.filter(
    (t) =>
      t.status === 'active' &&
      Boolean(t.encryptedPayload) &&
      Boolean(t.iv) &&
      (!personTypeFilter || t.personType === personTypeFilter)
  );
  const out: DecryptedEnrolledTemplate[] = [];
  for (const t of active) {
    try {
      const vectors = await decryptFaceVectors({
        institutionId: t.institutionId,
        personType: t.personType,
        personId: t.personId,
        templateVersion: t.templateVersion,
        encryptedPayload: t.encryptedPayload,
        iv: t.iv,
      });
      if (vectors.length > 0) {
        out.push({
          personType: t.personType,
          personId: t.personId,
          templateVersion: t.templateVersion,
          vectors,
        });
      }
    } catch {
      // Skip corrupted/wrong-key templates safely without crashing matching
    }
  }
  return out;
}

/**
 * Commits a verified local Face Attendance event directly into the canonical
 * Attendance Engine with source='face_local' (never fabricates fake QR payloads).
 */
export async function recordLocalFaceAttendance(params: {
  personType: AttendancePersonType;
  personId: string;
  scanMode: 'auto' | 'in' | 'out';
  attendanceScope: AttendanceScopeMode;
  matchScore: number;
  livenessScore: number;
  humanReviewed?: boolean;
  scannerId?: string;
}): Promise<{ ok: boolean; inserted: number; duplicates: number; timestampIso: string }> {
  assertPermission('attendance:manage');
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hhmmss = now.toTimeString().slice(0, 8);
  const punchedAt = `${y}-${m}-${d}T${hhmmss}`;
  const punchState = params.scanMode === 'in' ? 0 : params.scanMode === 'out' ? 1 : 255;
  const actor = getCurrentActor();

  const [students, staff] = await Promise.all([
    DatabaseProvider.getAll<any>('students'),
    DatabaseProvider.getAll<any>('staff'),
  ]);
  const res = await ingestRawEventsAndDeriveDaily(
    [
      {
        deviceId: params.scannerId || 'face_local_desktop',
        deviceUserId: params.personId,
        punchedAt,
        punchState,
        verifyMode: 15, // Face verification code
        source: 'face_local',
        personType: params.personType,
        personId: params.personId,
        eventId: generateId('fevt'),
        scannerId: params.scannerId || 'face_local_desktop',
        operatorId: actor.id,
        attendanceScope: params.attendanceScope,
      },
    ],
    {
      students,
      staff,
      institutionName: 'Biddalok',
      isHistoricalSync: false,
      now,
    }
  );

  return {
    ok: true,
    inserted: res.inserted.length,
    duplicates: res.duplicates,
    timestampIso: punchedAt,
  };
}
