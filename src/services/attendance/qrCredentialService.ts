import { DatabaseProvider } from '../../db/DatabaseProvider';
import { assertPermission } from '../../security/guard';
import type {
  AttendancePersonType,
  AttendanceRawSource,
  Institution,
  StaffMember,
  Student,
} from '../../types';
import { ingestRawEventsAndDeriveDaily } from './attendanceStudioService';
import { getLocalDateString } from './attendanceRulesEngine';

const REVOKED_TOKENS_KEY = 'attendanceQrRevokedTokens';

export interface ParsedQrCredential {
  format: 'bdlk_v1' | 'legacy_url' | 'legacy_id';
  institutionKey?: string;
  personType?: AttendancePersonType;
  tokenOrId: string;
}

export interface ResolvedQrPerson {
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  code: string;
  format: ParsedQrCredential['format'];
  token: string;
}

/**
 * Generates a short, deterministic, non-PII institution key from EIIN or institution ID.
 */
export function resolveInstitutionQrKey(institution?: Institution | null): string {
  const raw = String(institution?.eiin || institution?.id || 'BDLK').trim().toUpperCase();
  const clean = raw.replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return clean || 'BDLK';
}

/**
 * Generates a deterministic, opaque, non-PII card token from canonical person ID and optional card version.
 * Does NOT embed phone numbers, NID, DOB, or address.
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
 * Issues a canonical versioned QR credential payload:
 *   BDLK:1:<institutionKey>:STU|STAFF:<opaqueCardToken>
 */
export function issueVersionedQrPayload(params: {
  institution?: Institution | null;
  personType: AttendancePersonType;
  personId: string;
  cardVersion?: number;
}): string {
  const instKey = resolveInstitutionQrKey(params.institution);
  const typeCode = params.personType === 'student' ? 'STU' : 'STAFF';
  const token = buildOpaqueCardToken(params.personId, params.cardVersion ?? 1);
  return `BDLK:1:${instKey}:${typeCode}:${token}`;
}

/**
 * Parses a scanned QR string supporting:
 * 1. Canonical Biddalok v1: BDLK:1:<instKey>:STU|STAFF:<opaqueCardToken>
 * 2. Legacy verify URL: https://.../verify?id=<id> or #/verify/student/<id>
 * 3. Legacy plain ID / Roll / CustomId fallback
 */
export function parseQrPayload(raw: string): ParsedQrCredential | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  // 1. Canonical BDLK:1 format
  const v1Match = /^BDLK:1:([A-Z0-9_-]{1,16}):(STU|STAFF):([A-Z0-9_-]{6,32})$/i.exec(text);
  if (v1Match) {
    return {
      format: 'bdlk_v1',
      institutionKey: v1Match[1].toUpperCase(),
      personType: v1Match[2].toUpperCase() === 'STU' ? 'student' : 'staff',
      tokenOrId: v1Match[3].toUpperCase(),
    };
  }

  // 2. Legacy URL verification QR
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

  // 3. Legacy ID / Custom ID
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

/**
 * Resolves a parsed QR credential against live canonical students & staff,
 * validating institution scope and checking token revocation.
 */
export function resolvePersonFromQrPayload(params: {
  rawPayload: string;
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  revokedTokens?: string[];
}): { ok: true; person: ResolvedQrPerson } | { ok: false; reason: 'invalid_format' | 'wrong_institution' | 'revoked' | 'not_found' } {
  const parsed = parseQrPayload(params.rawPayload);
  if (!parsed) return { ok: false, reason: 'invalid_format' };

  const revokedSet = new Set((params.revokedTokens || []).map((t) => t.toUpperCase()));
  if (revokedSet.has(parsed.tokenOrId.toUpperCase())) {
    return { ok: false, reason: 'revoked' };
  }

  if (parsed.format === 'bdlk_v1') {
    const expectedInstKey = resolveInstitutionQrKey(params.institution);
    if (parsed.institutionKey && parsed.institutionKey !== expectedInstKey) {
      return { ok: false, reason: 'wrong_institution' };
    }

    if (parsed.personType === 'student') {
      const matched = params.students.find((s) => {
        const ver = Number((s as any).idCardVersion) || 1;
        return buildOpaqueCardToken(s.id, ver) === parsed.tokenOrId;
      });
      if (!matched) return { ok: false, reason: 'not_found' };
      return {
        ok: true,
        person: {
          personType: 'student',
          personId: matched.id,
          displayName: matched.nameBn || matched.name,
          code: matched.roll || matched.studentId || matched.id,
          format: 'bdlk_v1',
          token: parsed.tokenOrId,
        },
      };
    }

    if (parsed.personType === 'staff') {
      const matched = params.staff.find((s) => {
        const ver = Number((s as any).idCardVersion) || 1;
        return buildOpaqueCardToken(s.id, ver) === parsed.tokenOrId;
      });
      if (!matched) return { ok: false, reason: 'not_found' };
      return {
        ok: true,
        person: {
          personType: 'staff',
          personId: matched.id,
          displayName: matched.nameBn || matched.name,
          code: matched.customStaffId || matched.id,
          format: 'bdlk_v1',
          token: parsed.tokenOrId,
        },
      };
    }
  }

  // Legacy URL or ID fallback
  const needle = parsed.tokenOrId.toLowerCase();
  if (parsed.personType !== 'staff') {
    const stu = params.students.find(
      (s) =>
        s.id.toLowerCase() === needle ||
        (s.studentId && s.studentId.toLowerCase() === needle)
    );
    if (stu) {
      return {
        ok: true,
        person: {
          personType: 'student',
          personId: stu.id,
          displayName: stu.nameBn || stu.name,
          code: stu.roll || stu.studentId || stu.id,
          format: parsed.format,
          token: parsed.tokenOrId,
        },
      };
    }
  }

  if (parsed.personType !== 'student') {
    const stf = params.staff.find(
      (s) =>
        s.id.toLowerCase() === needle ||
        (s.customStaffId && s.customStaffId.toLowerCase() === needle)
    );
    if (stf) {
      return {
        ok: true,
        person: {
          personType: 'staff',
          personId: stf.id,
          displayName: stf.nameBn || stf.name,
          code: stf.customStaffId || stf.id,
          format: parsed.format,
          token: parsed.tokenOrId,
        },
      };
    }
  }

  return { ok: false, reason: 'not_found' };
}

/**
 * Ingests a verified QR attendance scan through the EXACT SAME canonical raw-event + daily derivation pipeline
 * used by biometric terminals — guaranteeing idempotency, duplicate window suppression, and auditability.
 */
export async function recordQrAttendanceScan(params: {
  rawPayload: string;
  source: Extract<AttendanceRawSource, 'qr_camera' | 'qr_usb' | 'qr_remote'>;
  scanMode: 'auto' | 'in' | 'out';
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
}): Promise<{
  ok: boolean;
  reason?: string;
  person?: ResolvedQrPerson;
  inserted?: number;
  duplicates?: number;
  timestampIso?: string;
}> {
  assertPermission('attendance:manage');

  const revokedTokens = await getRevokedQrTokens();
  const resolved = resolvePersonFromQrPayload({
    rawPayload: params.rawPayload,
    institution: params.institution,
    students: params.students,
    staff: params.staff,
    revokedTokens,
  });

  if (resolved.ok === false) {
    return { ok: false, reason: resolved.reason };
  }

  const now = new Date();
  const localDate = getLocalDateString(now);
  const hhmmss = now.toTimeString().slice(0, 8);
  const punchedAt = `${localDate}T${hhmmss}`;
  const punchState = params.scanMode === 'in' ? 0 : params.scanMode === 'out' ? 1 : 255;

  const result = await ingestRawEventsAndDeriveDaily(
    [
      {
        deviceId: `qr_scanner_${params.source}`,
        deviceUserId: resolved.person.personId,
        punchedAt,
        punchState,
        verifyMode: 99, // QR credential verification
        source: params.source,
        personType: resolved.person.personType,
        personId: resolved.person.personId,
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
