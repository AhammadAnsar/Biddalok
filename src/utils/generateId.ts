import { AcademicClass, Student } from '../types';
import { findClass } from './academicRelations';

export interface StudentIdGenerationOptions {
  year?: string;
  session?: string;
  roll?: string | number;
  academicClasses?: AcademicClass[];
}

const BN_TO_EN_DIGITS: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

export function toAsciiDigits(input: string | number | undefined | null): string {
  if (input === undefined || input === null) return '';
  return String(input).replace(/[০-৯]/g, (ch) => BN_TO_EN_DIGITS[ch] || ch);
}

/**
 * Extracts 2-digit short year (YY) from selected Admission Year or Academic Session.
 * Examples: '2026' -> '26', '২০২৭' -> '27', '2028-2029' -> '28', '26' -> '26'.
 */
export function resolveShortYearYY(year?: string, session?: string): string {
  const candidates = [year, session].filter((v): v is string => Boolean(v && String(v).trim()));
  for (const raw of candidates) {
    const ascii = toAsciiDigits(raw).trim();
    const fourDigitMatch = ascii.match(/(?:19|20)\d{2}/);
    if (fourDigitMatch) {
      return fourDigitMatch[0].slice(-2);
    }
    const twoDigitMatch = ascii.match(/\b(\d{2})\b/);
    if (twoDigitMatch) {
      return twoDigitMatch[1];
    }
  }
  return new Date().getFullYear().toString().slice(-2);
}

function parseClassOrderFromText(rawText: string | undefined | null): string | null {
  if (!rawText) return null;
  const ascii = toAsciiDigits(rawText).toLowerCase().trim();
  if (!ascii) return null;

  // Check multi-digit classes (10, 11, 12) BEFORE single-digit classes (1, 2)
  if (/\b12\b|twelve|twelfth|xii|দ্বাদশ|cls_twelve|cls_12/.test(ascii)) return '12';
  if (/\b11\b|eleven|eleventh|\bxi\b|একাদশ|আলিম|alim|cls_eleven|cls_11/.test(ascii)) return '11';
  if (/\b10\b|10ম|ten|tenth|\bx\b|দশম|দাখিল|dakhil|cls_ten|cls_10/.test(ascii)) return '10';
  if (/\b0?9\b|9ম|nine|ninth|\bix\b|নবম|cls_nine|cls_9/.test(ascii)) return '09';
  if (/\b0?8\b|8ম|eight|eighth|viii|অষ্টম|cls_eight|cls_8/.test(ascii)) return '08';
  if (/\b0?7\b|7ম|seven|seventh|vii|সপ্তম|cls_seven|cls_7/.test(ascii)) return '07';
  if (/\b0?6\b|6ষ্ঠ|six|sixth|\bvi\b|ষষ্ঠ|cls_six|cls_6/.test(ascii)) return '06';
  if (/\b0?5\b|5ম|five|fifth|\bv\b|পঞ্চম|cls_five|cls_5/.test(ascii)) return '05';
  if (/\b0?4\b|4র্থ|four|fourth|\biv\b|চতুর্থ|cls_four|cls_4/.test(ascii)) return '04';
  if (/\b0?3\b|3য়|3য়|three|third|iii|তৃতীয়|তৃতীয়|cls_three|cls_3/.test(ascii)) return '03';
  if (/\b0?2\b|2য়|2য়|two|second|\bii\b|দ্বিতীয়|দ্বিতীয়|cls_two|cls_2/.test(ascii)) return '02';
  if (/\b0?1\b|1ম|one|first|\bi\b|প্রথম|cls_one|cls_1/.test(ascii)) return '01';
  if (/play|nursery|kg|প্লে|নার্সারি|কেজি/.test(ascii)) return '00';

  const fallbackDigits = ascii.match(/\d+/);
  if (fallbackDigits) {
    const num = parseInt(fallbackDigits[0], 10);
    if (Number.isFinite(num) && num >= 0 && num <= 99) {
      return String(num).padStart(2, '0');
    }
  }

  return null;
}

/**
 * Resolves 2-digit class code (CC), e.g. Class 6 / ৬ষ্ঠ শ্রেণি / cls_six -> '06'.
 */
export function resolveClassCodeCC(
  classNameOrId: string | undefined | null,
  academicClasses?: AcademicClass[]
): string {
  if (academicClasses && academicClasses.length > 0 && classNameOrId) {
    const matched = findClass(classNameOrId, academicClasses);
    if (matched) {
      const candidates = [matched.code, matched.id, matched.name, matched.nameEn, matched.nameBn];
      for (const c of candidates) {
        const parsed = parseClassOrderFromText(c);
        if (parsed !== null) return parsed;
      }
    }
  }

  const direct = parseClassOrderFromText(classNameOrId);
  return direct ?? '00';
}

/**
 * Formats roll portion (RRR) strictly per Student Master §5:
 * - Roll 1 -> '001', Roll 15 -> '015', Roll 999 -> '999'
 * - Rejects 0, 000, 1000+, letters, decimals, negatives (NEVER strips letters to yield a number).
 */
export function formatRollRRR(roll: string | number | undefined | null): string | null {
  if (roll === undefined || roll === null) return null;
  const ascii = toAsciiDigits(roll).trim();
  if (!ascii) return null;
  if (!/^\d+$/.test(ascii)) return null;
  const numeric = Number(ascii);
  if (!Number.isSafeInteger(numeric) || numeric < 1 || numeric > 999) {
    return null;
  }
  return String(numeric).padStart(3, '0');
}

/**
 * Generates Student ID strictly in 7-digit YYCCRRR format (§5):
 * - YY: 2-digit short Admission Year / Academic Session (e.g. 2026 -> 26)
 * - CC: 2-digit Class Order (e.g. Class 6 -> 06, Class 10 -> 10)
 * - RRR: 3-digit zero-padded Class Roll (001–999)
 *
 * Collision protection: if YYCC+roll is already occupied in currentStudents (e.g. across
 * different sections/groups), allocates the lowest free 3-digit serial 001–999 within YYCC.
 * Throws if all 999 slots are exhausted — NEVER overflows to 8 digits.
 */
export function generateStudentId(
  className: string,
  currentStudents: Student[] = [],
  options?: StudentIdGenerationOptions
): string {
  const yy = resolveShortYearYY(options?.year, options?.session).slice(-2).padStart(2, '0');
  const cc = resolveClassCodeCC(className, options?.academicClasses).slice(-2).padStart(2, '0');
  const prefix = `${yy}${cc}`;

  const occupiedIds = new Set(
    (currentStudents || [])
      .map((s) => String(s?.studentId || '').trim())
      .filter(Boolean)
  );

  const explicitRoll = formatRollRRR(options?.roll);
  if (explicitRoll !== null) {
    const candidate = `${prefix}${explicitRoll}`;
    if (!occupiedIds.has(candidate)) {
      return candidate;
    }
  }

  // Allocate next free 3-digit serial (001–999) within prefix without ever exceeding 7 digits
  for (let serial = 1; serial <= 999; serial++) {
    const candidate = `${prefix}${String(serial).padStart(3, '0')}`;
    if (!occupiedIds.has(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Student ID capacity exhausted for prefix ${prefix} (all 001–999 slots are occupied). Cannot exceed 7 digits.`
  );
}

export function generateId(prefix = ''): string {
  return `${prefix}${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 9)}`;
}
