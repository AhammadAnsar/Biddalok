import { DatabaseProvider } from '../../db/DatabaseProvider';
import { assertPermission } from '../../security/guard';
import type {
  AcademicClass,
  AcademicSection,
  AttendancePersonType,
  AttendanceRawSource,
  AttendanceScopeMode,
  Institution,
  StaffMember,
  Student,
} from '../../types';
import { isActiveStudent } from '../../utils/studentStatus';
import { findClass, findSection } from '../../utils/academicRelations';
import { ingestRawEventsAndDeriveDaily } from './attendanceStudioService';
import { getLocalDateString } from './attendanceRulesEngine';

const REVOKED_TOKENS_KEY = 'attendanceQrRevokedTokens';
const QR_SECRET_KEY = 'attendanceQrSecret';

export interface ParsedQrCredential {
  format: 'bdlk_v2' | 'bdlk_v1' | 'legacy_url' | 'legacy_id';
  institutionKey?: string;
  personType?: AttendancePersonType;
  cardVersion?: number;
  tokenOrId: string;
}

export interface ResolvedQrPerson {
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  nameBn?: string;
  code: string;
  photo?: string;
  classId?: string;
  className?: string;
  sectionName?: string;
  designation?: string;
  format: ParsedQrCredential['format'];
  token: string;
}

export type QrRejectReason =
  | 'invalid_format'
  | 'wrong_institution'
  | 'revoked'
  | 'inactive_person'
  | 'wrong_person_type'
  | 'class_not_permitted'
  | 'ambiguous'
  | 'not_found';

/**
 * Generates a short, deterministic, non-PII institution key from EIIN or institution ID.
 */
export function resolveInstitutionQrKey(institution?: Institution | null): string {
  const raw = String(institution?.eiin || institution?.id || 'BDLK').trim().toUpperCase();
  const clean = raw.replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return clean || 'BDLK';
}

/**
 * Legacy v1 deterministic opaque token (preserved for 100% backward compatibility with
 * already-printed v1 ID cards).
 */
export function buildOpaqueCardToken(personId: string, cardVersion = 1): string {
  const input = `${personId}|v${cardVersion}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const part1 = h1.toString(36).toUpperCase().padStart(7, '0');
  const part2 = h2.toString(36).toUpperCase().padStart(7, '0');
  return `${part1}${part2}`;
}

/**
 * Keyed v2 opaque token bound to the institution's secret salt so tokens cannot be forged
 * off-device by guessing canonical IDs. Synchronous, zero-PII, and deterministic.
 */
export function buildKeyedCardTokenV2(
  personId: string,
  institutionSecret: string,
  cardVersion = 1
): string {
  const material = `${institutionSecret}|${personId}|v${cardVersion}|BDLK2`;
  let a = 0x6a09e667;
  let b = 0xbb67ae85;
  let c = 0x3c6ef372;
  let d = 0xa54ff53a;
  for (let i = 0; i < material.length; i += 1) {
    const ch = material.charCodeAt(i);
    a = Math.imul(a ^ ch, 0x27d4eb2d) >>> 0;
    b = Math.imul(b ^ (ch + i * 17), 0x165667b1) >>> 0;
    c = Math.imul(c ^ (a >>> 13), 0x85ebca6b) >>> 0;
    d = Math.imul(d ^ (b >>> 11) ^ ch, 0xc2b2ae35) >>> 0;
  }
  return (
    a.toString(36).toUpperCase().padStart(7, '0') +
    b.toString(36).toUpperCase().padStart(7, '0') +
    c.toString(36).toUpperCase().padStart(6, '0') +
    d.toString(36).toUpperCase().padStart(6, '0')
  ).slice(0, 20);
}

export async function getOrCreateInstitutionQrSecret(): Promise<string> {
  const existing = (await DatabaseProvider.getSettings(QR_SECRET_KEY)) as string | null;
  if (existing && typeof existing === 'string' && existing.length >= 16) {
    return existing;
  }
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const secret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    await DatabaseProvider.saveSettings(QR_SECRET_KEY, secret);
  } catch {
    // Allow read-only contexts to fall back gracefully without crashing
  }
  return secret;
}

/**
 * Issues a canonical versioned QR credential payload:
 * - When `institutionSecret` is supplied -> keyed v2: `BDLK:2:<instKey>:STU|STAFF:<ver>:<keyedToken>`
 * - Otherwise -> v1: `BDLK:1:<instKey>:STU|STAFF:<opaqueCardToken>`
 */
export function issueVersionedQrPayload(params: {
  institution?: Institution | null;
  personType: AttendancePersonType;
  personId: string;
  cardVersion?: number;
  institutionSecret?: string;
}): string {
  const instKey = resolveInstitutionQrKey(params.institution);
  const typeCode = params.personType === 'student' ? 'STU' : 'STAFF';
  const ver = Math.max(1, Math.floor(Number(params.cardVersion) || 1));
  if (params.institutionSecret && params.institutionSecret.length >= 16) {
    const token = buildKeyedCardTokenV2(params.personId, params.institutionSecret, ver);
    return `BDLK:2:${instKey}:${typeCode}:${ver}:${token}`;
  }
  const token = buildOpaqueCardToken(params.personId, ver);
  return `BDLK:1:${instKey}:${typeCode}:${token}`;
}

/**
 * Parses a scanned QR string supporting:
 * 1. Canonical keyed v2: BDLK:2:<instKey>:STU|STAFF:<ver>:<keyedToken>
 * 2. Canonical v1:       BDLK:1:<instKey>:STU|STAFF:<opaqueCardToken>
 * 3. Legacy verify URL:  https://.../verify?id=<id> or #/verify/student/<id>
 * 4. Legacy plain ID / CustomId fallback
 */
export function parseQrPayload(raw: string): ParsedQrCredential | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  // 1. Keyed BDLK:2 format
  const v2Match = /^BDLK:2:([A-Z0-9_-]{1,16}):(STU|STAFF):(\d{1,3}):([A-Z0-9_-]{10,32})$/i.exec(text);
  if (v2Match) {
    return {
      format: 'bdlk_v2',
      institutionKey: v2Match[1].toUpperCase(),
      personType: v2Match[2].toUpperCase() === 'STU' ? 'student' : 'staff',
      cardVersion: Number(v2Match[3]) || 1,
      tokenOrId: v2Match[4].toUpperCase(),
    };
  }

  // 2. Canonical BDLK:1 format
  const v1Match = /^BDLK:1:([A-Z0-9_-]{1,16}):(STU|STAFF):([A-Z0-9_-]{6,32})$/i.exec(text);
  if (v1Match) {
    return {
      format: 'bdlk_v1',
      institutionKey: v1Match[1].toUpperCase(),
      personType: v1Match[2].toUpperCase() === 'STU' ? 'student' : 'staff',
      tokenOrId: v1Match[3].toUpperCase(),
    };
  }

  // 3. Legacy URL verification QR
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
    } catch {
      // Fall through to legacy ID parsing
    }
  }

  // 4. Legacy ID / Custom ID
  const cleaned = text.replace(/^ID:\s*/i, '').trim();
  if (cleaned.length >= 2 && cleaned.length <= 64) {
    return {
      format: 'legacy_id',
      tokenOrId: cleaned,
    };
  }
  return null;
}

export async function getRevokedQrTokens(): Promise<string[]> {
  const saved = (await DatabaseProvider.getSettings(REVOKED_TOKENS_KEY)) as string[] | null;
  return Array.isArray(saved) ? saved : [];
}

export async function revokeQrToken(token: string): Promise<void> {
  assertPermission('attendance:devices');
  const existing = await getRevokedQrTokens();
  const normalized = token.trim().toUpperCase();
  if (!normalized || existing.includes(normalized)) return;
  await DatabaseProvider.saveSettings(REVOKED_TOKENS_KEY, [...existing, normalized]);
}

function isStaffCurrentlyActive(member: StaffMember): boolean {
  const st = String(member.status || 'active').toLowerCase();
  return st === 'active' || st === 'on_leave';
}

function buildResolvedStudent(
  stu: Student,
  format: ParsedQrCredential['format'],
  token: string,
  classes?: AcademicClass[],
  sections?: AcademicSection[]
): ResolvedQrPerson {
  const cls = classes ? findClass(stu.classId || stu.class, classes) : undefined;
  const sec = sections ? findSection(stu.sectionId || stu.section, sections) : undefined;
  return {
    personType: 'student',
    personId: stu.id,
    displayName: stu.nameBn || stu.name,
    nameBn: stu.nameBn,
    code: stu.roll || stu.studentId || stu.id,
    photo: stu.photo,
    classId: cls?.id || stu.classId,
    className: cls ? cls.nameBn || cls.name : stu.class,
    sectionName: sec ? sec.nameBn || sec.name : stu.section,
    format,
    token,
  };
}

function buildResolvedStaff(
  stf: StaffMember,
  format: ParsedQrCredential['format'],
  token: string
): ResolvedQrPerson {
  return {
    personType: 'staff',
    personId: stf.id,
    displayName: stf.nameBn || stf.name,
    nameBn: stf.nameBn,
    code: stf.customStaffId || stf.id,
    photo: stf.photo,
    designation: stf.designationBn || stf.designation,
    format,
    token,
  };
}

/**
 * Resolves a parsed QR credential against live canonical students & staff,
 * validating institution scope, token revocation, active enrollment/employment,
 * optional person-type filter, class-scoped permissions, and legacy ID ambiguity.
 */
export function resolvePersonFromQrPayload(params: {
  rawPayload: string;
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  classes?: AcademicClass[];
  sections?: AcademicSection[];
  revokedTokens?: string[];
  institutionSecret?: string;
  expectedPersonType?: 'auto' | AttendancePersonType;
  allowedClassIds?: string[];
}): { ok: true; person: ResolvedQrPerson } | { ok: false; reason: QrRejectReason } {
  const parsed = parseQrPayload(params.rawPayload);
  if (!parsed) return { ok: false, reason: 'invalid_format' };

  const revokedSet = new Set((params.revokedTokens || []).map((t) => t.toUpperCase()));
  if (revokedSet.has(parsed.tokenOrId.toUpperCase())) {
    return { ok: false, reason: 'revoked' };
  }

  const validateAndReturnStudent = (stu: Student): { ok: true; person: ResolvedQrPerson } | { ok: false; reason: QrRejectReason } => {
    if (params.expectedPersonType && params.expectedPersonType !== 'auto' && params.expectedPersonType !== 'student') {
      return { ok: false, reason: 'wrong_person_type' };
    }
    if (!isActiveStudent(stu)) {
      return { ok: false, reason: 'inactive_person' };
    }
    if (Array.isArray(params.allowedClassIds) && params.allowedClassIds.length > 0) {
      const stuClassId = stu.classId || '';
      if (!stuClassId || !params.allowedClassIds.includes(stuClassId)) {
        return { ok: false, reason: 'class_not_permitted' };
      }
    }
    return {
      ok: true,
      person: buildResolvedStudent(stu, parsed.format, parsed.tokenOrId, params.classes, params.sections),
    };
  };

  const validateAndReturnStaff = (stf: StaffMember): { ok: true; person: ResolvedQrPerson } | { ok: false; reason: QrRejectReason } => {
    if (params.expectedPersonType && params.expectedPersonType !== 'auto' && params.expectedPersonType !== 'staff') {
      return { ok: false, reason: 'wrong_person_type' };
    }
    if (!isStaffCurrentlyActive(stf)) {
      return { ok: false, reason: 'inactive_person' };
    }
    return {
      ok: true,
      person: buildResolvedStaff(stf, parsed.format, parsed.tokenOrId),
    };
  };

  if (parsed.format === 'bdlk_v2' || parsed.format === 'bdlk_v1') {
    const expectedInstKey = resolveInstitutionQrKey(params.institution);
    if (parsed.institutionKey && parsed.institutionKey !== expectedInstKey) {
      return { ok: false, reason: 'wrong_institution' };
    }

    if (parsed.personType === 'student') {
      const matched = params.students.find((s) => {
        const ver = Number((s as any).idCardVersion) || 1;
        if (parsed.format === 'bdlk_v2') {
          if (!params.institutionSecret) return false;
          if (parsed.cardVersion && parsed.cardVersion !== ver) return false;
          return buildKeyedCardTokenV2(s.id, params.institutionSecret, ver) === parsed.tokenOrId;
        }
        return buildOpaqueCardToken(s.id, ver) === parsed.tokenOrId;
      });
      if (!matched) return { ok: false, reason: 'not_found' };
      return validateAndReturnStudent(matched);
    }

    if (parsed.personType === 'staff') {
      const matched = params.staff.find((s) => {
        const ver = Number((s as any).idCardVersion) || 1;
        if (parsed.format === 'bdlk_v2') {
          if (!params.institutionSecret) return false;
          if (parsed.cardVersion && parsed.cardVersion !== ver) return false;
          return buildKeyedCardTokenV2(s.id, params.institutionSecret, ver) === parsed.tokenOrId;
        }
        return buildOpaqueCardToken(s.id, ver) === parsed.tokenOrId;
      });
      if (!matched) return { ok: false, reason: 'not_found' };
      return validateAndReturnStaff(matched);
    }
  }

  // Legacy URL or ID fallback — strictly reject ambiguous multi-person matches
  const needle = parsed.tokenOrId.toLowerCase();
  const matchedStudents =
    parsed.personType !== 'staff'
      ? params.students.filter(
          (s) =>
            s.id.toLowerCase() === needle ||
            (s.studentId && s.studentId.toLowerCase() === needle)
        )
      : [];
  const matchedStaff =
    parsed.personType !== 'student'
      ? params.staff.filter(
          (s) =>
            s.id.toLowerCase() === needle ||
            (s.customStaffId && s.customStaffId.toLowerCase() === needle)
        )
      : [];

  const totalMatches = matchedStudents.length + matchedStaff.length;
  if (totalMatches > 1) {
    return { ok: false, reason: 'ambiguous' };
  }
  if (matchedStudents.length === 1) {
    return validateAndReturnStudent(matchedStudents[0]);
  }
  if (matchedStaff.length === 1) {
    return validateAndReturnStaff(matchedStaff[0]);
  }

  return { ok: false, reason: 'not_found' };
}

/**
 * Ingests a verified QR attendance scan through the EXACT SAME canonical raw-event + daily derivation pipeline
 * used by biometric terminals — guaranteeing idempotency, cross-scanner duplicate suppression, and auditability.
 */
export async function recordQrAttendanceScan(params: {
  rawPayload: string;
  source: Extract<AttendanceRawSource, 'qr_camera' | 'qr_usb' | 'qr_remote'>;
  scanMode: 'auto' | 'in' | 'out';
  personFilter?: 'auto' | AttendancePersonType;
  attendanceScope?: AttendanceScopeMode;
  allowedClassIds?: string[];
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  classes?: AcademicClass[];
  sections?: AcademicSection[];
  eventId?: string;
  scannerId?: string;
  operatorId?: string;
  sessionId?: string;
  scannedAt?: Date;
}): Promise<{
  ok: boolean;
  reason?: QrRejectReason;
  person?: ResolvedQrPerson;
  inserted?: number;
  duplicates?: number;
  timestampIso?: string;
}> {
  assertPermission('attendance:manage');

  const [revokedTokens, institutionSecret] = await Promise.all([
    getRevokedQrTokens(),
    getOrCreateInstitutionQrSecret(),
  ]);

  const resolved = resolvePersonFromQrPayload({
    rawPayload: params.rawPayload,
    institution: params.institution,
    students: params.students,
    staff: params.staff,
    classes: params.classes,
    sections: params.sections,
    revokedTokens,
    institutionSecret,
    expectedPersonType: params.personFilter || 'auto',
    allowedClassIds: params.allowedClassIds,
  });

  if (resolved.ok === false) {
    return { ok: false, reason: resolved.reason };
  }

  const now = params.scannedAt || new Date();
  const localDate = getLocalDateString(now);
  const hhmmss = now.toTimeString().slice(0, 8);
  const punchedAt = `${localDate}T${hhmmss}`;
  const punchState = params.scanMode === 'in' ? 0 : params.scanMode === 'out' ? 1 : 255;
  const effectiveScope: AttendanceScopeMode =
    params.attendanceScope ||
    (resolved.person.personType === 'staff' ? 'staff_inout' : 'gate');

  const result = await ingestRawEventsAndDeriveDaily(
    [
      {
        deviceId: params.scannerId || `qr_scanner_${params.source}`,
        deviceUserId: resolved.person.personId,
        punchedAt,
        punchState,
        verifyMode: 99, // QR credential verification (distinct from biometric verifyMode)
        source: params.source,
        personType: resolved.person.personType,
        personId: resolved.person.personId,
        eventId: params.eventId,
        scannerId: params.scannerId,
        operatorId: params.operatorId,
        sessionId: params.sessionId,
        attendanceScope: effectiveScope,
      },
    ],
    {
      students: params.students,
      staff: params.staff,
      institutionName: params.institution?.nameBn || params.institution?.name || 'Biddalok',
      isHistoricalSync: false,
      now,
    }
  );

  return {
    ok: true,
    person: resolved.person,
    inserted: result.inserted.length,
    duplicates: result.duplicates,
    timestampIso: `${localDate} ${hhmmss}`,
  };
}
