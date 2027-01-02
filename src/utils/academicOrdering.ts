/**
 * Canonical Academic Master Data Ordering, Immutable Class Code Policy,
 * Pagination & Dashboard Context Helpers for Biddalok ERP.
 *
 * Single source of truth for:
 * 1. Admission Year descending numeric sorting & validation
 * 2. Academic Session descending start-year sorting (single-year before range) & validation
 * 3. Institution-scoped, immutable, unique Academic Class codes (CXX / PXX / MXX master policy)
 * 4. ONE canonical class ordering function (`sortAcademicClasses`) used across the entire ERP
 * 5. Dashboard default year/session context resolution & entity matching
 */

import {
  AcademicClass,
  AcademicSession,
  AdmissionYearItem,
  ExamResult,
  FinancialTransaction,
  InstitutionType,
  Student,
} from '../types';
import { toBengaliNumber } from './bengaliUtils';
import {
  getLocalizedAcademicLabel,
  resolveCanonicalAcademicDefaults,
} from './academicDefaultsResolver';

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

/**
 * Converts Bengali numerals (০-৯) to ASCII digits (0-9).
 */
export function normalizeDigitsToAscii(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[০-৯]/g, (d) => {
    const idx = BN_DIGITS.indexOf(d);
    return idx >= 0 ? String(idx) : d;
  });
}

// ============================================================================
// 1. ADMISSION YEAR (ভর্তি সাল) — NUMERIC DESCENDING SORTING & VALIDATION
// ============================================================================

export function parseAdmissionYearValue(
  item: Pick<AdmissionYearItem, 'year' | 'yearBn'> | string | number | null | undefined
): number | null {
  if (item === null || item === undefined) return null;
  const raw =
    typeof item === 'string' || typeof item === 'number'
      ? String(item)
      : item.year || item.yearBn || '';
  const ascii = normalizeDigitsToAscii(raw).trim();
  if (!ascii) return null;
  const match = ascii.match(/\b(\d{4})\b/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

export function compareAdmissionYearsDesc(a: AdmissionYearItem, b: AdmissionYearItem): number {
  const numA = parseAdmissionYearValue(a);
  const numB = parseAdmissionYearValue(b);

  if (numA !== null && numB !== null && numA !== numB) {
    return numB - numA; // Newest first (descending)
  }
  if (numA !== null && numB === null) return -1;
  if (numA === null && numB !== null) return 1;

  const strA = normalizeDigitsToAscii(a.year || a.yearBn || '').trim();
  const strB = normalizeDigitsToAscii(b.year || b.yearBn || '').trim();
  const cmp = strB.localeCompare(strA, 'en');
  if (cmp !== 0) return cmp;
  return (a.id || '').localeCompare(b.id || '', 'en');
}

export function sortAdmissionYearsDesc(years: readonly AdmissionYearItem[] = []): AdmissionYearItem[] {
  return [...(years || [])].sort(compareAdmissionYearsDesc);
}

export interface AdmissionYearValidationResult {
  valid: boolean;
  normalizedYear: string;
  normalizedYearBn: string;
  numericYear: number | null;
  errorEn?: string;
  errorBn?: string;
}

export function validateAdmissionYearInput(
  input: { year?: string; yearBn?: string },
  existing: readonly AdmissionYearItem[] = [],
  excludeId?: string
): AdmissionYearValidationResult {
  const rawEn = (input.year || '').trim();
  const rawBn = (input.yearBn || '').trim();
  const asciiEn = normalizeDigitsToAscii(rawEn || rawBn).trim();

  if (!asciiEn) {
    return {
      valid: false,
      normalizedYear: '',
      normalizedYearBn: '',
      numericYear: null,
      errorEn: 'Admission year is required.',
      errorBn: 'ভর্তি সাল প্রদান করা আবশ্যক।',
    };
  }

  if (!/^\d{4}$/.test(asciiEn)) {
    return {
      valid: false,
      normalizedYear: asciiEn,
      normalizedYearBn: rawBn || toBengaliNumber(asciiEn),
      numericYear: null,
      errorEn: 'Admission year must be a valid 4-digit year (e.g. 2026).',
      errorBn: 'ভর্তি সাল অবশ্যই ৪ অঙ্কের সঠিক বছর হতে হবে (যেমন: ২০২৬)।',
    };
  }

  const numericYear = Number(asciiEn);
  if (numericYear < 1900 || numericYear > 2199) {
    return {
      valid: false,
      normalizedYear: asciiEn,
      normalizedYearBn: rawBn || toBengaliNumber(asciiEn),
      numericYear: null,
      errorEn: 'Admission year must be between 1900 and 2199.',
      errorBn: 'ভর্তি সাল ১৯০০ থেকে ২১৯৯ এর মধ্যে হতে হবে।',
    };
  }

  const duplicate = (existing || []).find(
    (y) => y.id !== excludeId && parseAdmissionYearValue(y) === numericYear
  );
  if (duplicate) {
    return {
      valid: false,
      normalizedYear: asciiEn,
      normalizedYearBn: rawBn || toBengaliNumber(asciiEn),
      numericYear,
      errorEn: `Admission year "${asciiEn}" already exists.`,
      errorBn: `ভর্তি সাল "${toBengaliNumber(asciiEn)}" ইতিমধ্যে বিদ্যমান।`,
    };
  }

  return {
    valid: true,
    normalizedYear: asciiEn,
    normalizedYearBn: rawBn || toBengaliNumber(asciiEn),
    numericYear,
  };
}

// ============================================================================
// 2. ACADEMIC SESSION (একাডেমিক সেশন) — START YEAR DESC, SINGLE BEFORE RANGE
// ============================================================================

export interface ParsedAcademicSession {
  startYear: number;
  endYear: number | null;
  isRange: boolean;
  canonicalKey: string;
}

export function parseAcademicSession(
  item: Pick<AcademicSession, 'name' | 'nameBn'> | string | null | undefined
): ParsedAcademicSession | null {
  if (item === null || item === undefined) return null;
  const raw = typeof item === 'string' ? item : item.name || item.nameBn || '';
  const ascii = normalizeDigitsToAscii(raw).replace(/[–—]/g, '-').trim();
  if (!ascii) return null;

  // Exact single year: "2026"
  const singleExact = ascii.match(/^(\d{4})$/);
  if (singleExact) {
    const startYear = Number(singleExact[1]);
    return { startYear, endYear: null, isRange: false, canonicalKey: String(startYear) };
  }

  // Range: "2026-2027", "2026 - 2027", "2026/2027", "2026-27"
  const rangeMatch = ascii.match(/(\d{4})\s*[-/]\s*(\d{2,4})/);
  if (rangeMatch) {
    const startYear = Number(rangeMatch[1]);
    const endRaw = rangeMatch[2];
    const endYear =
      endRaw.length === 2
        ? Math.floor(startYear / 100) * 100 + Number(endRaw)
        : Number(endRaw);
    return {
      startYear,
      endYear,
      isRange: true,
      canonicalKey: `${startYear}-${endYear}`,
    };
  }

  // Fallback for legacy prefixed strings like "Session 2025" or "শিক্ষাবর্ষ ২০২৫"
  const embedded = ascii.match(/\b(\d{4})\b/);
  if (embedded) {
    const startYear = Number(embedded[1]);
    return { startYear, endYear: null, isRange: false, canonicalKey: String(startYear) };
  }

  return null;
}

export function compareAcademicSessionsDesc(a: AcademicSession, b: AcademicSession): number {
  const parsedA = parseAcademicSession(a);
  const parsedB = parseAcademicSession(b);

  if (parsedA && parsedB) {
    // 1. Starting year descending (newest first)
    if (parsedA.startYear !== parsedB.startYear) {
      return parsedB.startYear - parsedA.startYear;
    }
    // 2. Identical starting year: single-year FIRST, followed by ranges
    if (parsedA.isRange !== parsedB.isRange) {
      return parsedA.isRange ? 1 : -1;
    }
    // 3. Both ranges with same starting year: shorter/earlier end year first
    if (parsedA.isRange && parsedB.isRange && parsedA.endYear !== parsedB.endYear) {
      return (parsedA.endYear ?? 0) - (parsedB.endYear ?? 0);
    }
  } else if (parsedA && !parsedB) {
    return -1;
  } else if (!parsedA && parsedB) {
    return 1;
  }

  const nameA = normalizeDigitsToAscii(a.name || a.nameBn || '').trim();
  const nameB = normalizeDigitsToAscii(b.name || b.nameBn || '').trim();
  const cmp = nameB.localeCompare(nameA, 'en');
  if (cmp !== 0) return cmp;
  return (a.id || '').localeCompare(b.id || '', 'en');
}

export function sortAcademicSessionsDesc(
  sessions: readonly AcademicSession[] = []
): AcademicSession[] {
  return [...(sessions || [])].sort(compareAcademicSessionsDesc);
}

export interface AcademicSessionValidationResult {
  valid: boolean;
  normalizedName: string;
  normalizedNameBn: string;
  parsed: ParsedAcademicSession | null;
  errorEn?: string;
  errorBn?: string;
}

export function validateAcademicSessionInput(
  input: { name?: string; nameBn?: string },
  existing: readonly AcademicSession[] = [],
  excludeId?: string
): AcademicSessionValidationResult {
  const rawEn = (input.name || '').trim();
  const rawBn = (input.nameBn || '').trim();
  const asciiInput = normalizeDigitsToAscii(rawEn || rawBn)
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, '')
    .trim();

  if (!asciiInput) {
    return {
      valid: false,
      normalizedName: '',
      normalizedNameBn: '',
      parsed: null,
      errorEn: 'Academic session is required.',
      errorBn: 'একাডেমিক সেশন প্রদান করা আবশ্যক।',
    };
  }

  const singleMatch = asciiInput.match(/^(\d{4})$/);
  const rangeMatch = asciiInput.match(/^(\d{4})-(\d{4})$/);
  if (!singleMatch && !rangeMatch) {
    return {
      valid: false,
      normalizedName: asciiInput,
      normalizedNameBn: rawBn || toBengaliNumber(asciiInput),
      parsed: null,
      errorEn: 'Session must be YYYY (e.g. 2026) or YYYY-YYYY (e.g. 2026-2027).',
      errorBn: 'সেশন অবশ্যই YYYY (যেমন: ২০২৬) অথবা YYYY-YYYY (যেমন: ২০২৬-২০২৭) ফরম্যাটে হতে হবে।',
    };
  }

  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (start < 1900 || end > 2199 || end <= start) {
      return {
        valid: false,
        normalizedName: asciiInput,
        normalizedNameBn: rawBn || toBengaliNumber(asciiInput),
        parsed: null,
        errorEn: 'Session end year must be greater than start year (e.g. 2026-2027).',
        errorBn: 'সেশনের শেষ বছর অবশ্যই শুরুর বছরের চেয়ে বড় হতে হবে (যেমন: ২০২৬-২০২৭)।',
      };
    }
  } else if (singleMatch) {
    const yr = Number(singleMatch[1]);
    if (yr < 1900 || yr > 2199) {
      return {
        valid: false,
        normalizedName: asciiInput,
        normalizedNameBn: rawBn || toBengaliNumber(asciiInput),
        parsed: null,
        errorEn: 'Session year must be between 1900 and 2199.',
        errorBn: 'সেশনের বছর ১৯০০ থেকে ২১৯৯ এর মধ্যে হতে হবে।',
      };
    }
  }

  const parsed = parseAcademicSession(asciiInput);
  const normalizedName = parsed?.canonicalKey || asciiInput;
  const normalizedNameBn = rawBn
    ? rawBn.replace(/\s+/g, '')
    : toBengaliNumber(normalizedName);

  const duplicate = (existing || []).find((s) => {
    if (s.id === excludeId) return false;
    const existingParsed = parseAcademicSession(s);
    if (existingParsed && parsed) {
      return existingParsed.canonicalKey === parsed.canonicalKey;
    }
    return (s.name || '').trim().toLowerCase() === normalizedName.toLowerCase();
  });

  if (duplicate) {
    return {
      valid: false,
      normalizedName,
      normalizedNameBn,
      parsed,
      errorEn: `Academic session "${normalizedName}" already exists.`,
      errorBn: `একাডেমিক সেশন "${toBengaliNumber(normalizedName)}" ইতিমধ্যে বিদ্যমান।`,
    };
  }

  return {
    valid: true,
    normalizedName,
    normalizedNameBn,
    parsed,
  };
}

// ============================================================================
// 3. ACADEMIC CLASS (একাডেমিক শ্রেণি) — IMMUTABLE CXX CODE & CANONICAL ORDERING
// ============================================================================

/**
 * Canonical Immutable Class Code Policy:
 * - Pre-Primary explicit master band (sorts strictly before C01):
 *   P01 = Play (প্লে)
 *   P02 = Nursery (নার্সারি)
 *   P03 = KG (কেজি)
 *   C00 = Pre-Primary (প্রাক-প্রাথমিক)
 * - Standard Grades 1–12 (General / Primary / Secondary / HSC / Ebtedayee / Dakhil / Alim):
 *   C01..C12 (e.g., C01=One/প্রথম, C06=Six/ষষ্ঠ, C10=Ten/দশম, C12=Twelve/দ্বাদশ)
 * - Dual-stream Madrasah collision band (only if an institution has BOTH General & Madrasah at the same grade):
 *   M01..M12 (sorts immediately alongside the same grade without code collision)
 * - Higher Education (Degree / Fazil / Kamil):
 *   C13=Degree/Fazil 1st Year, C14=2nd Year, C15=3rd Year, C16=Kamil 1st, C17=Kamil 2nd
 * - Custom / institution-specific classes (never guessed into C01–C12):
 *   C21, C22, ... sequentially allocated while skipping all occupied and retired codes.
 */
export const CANONICAL_CLASS_CODE_REGEX = /^(?:P|C|M)\d{2,}$/;
export const CUSTOM_CLASS_CODE_START = 21;

export function isValidCanonicalClassCode(code?: string | null): boolean {
  if (!code) return false;
  return CANONICAL_CLASS_CODE_REGEX.test(String(code).trim().toUpperCase());
}

export function normalizeClassCode(code?: string | null): string | null {
  if (!code) return null;
  const trimmed = String(code).trim().toUpperCase();
  if (CANONICAL_CLASS_CODE_REGEX.test(trimmed)) return trimmed;
  return null;
}

export interface ClassCodeSortKey {
  band: number; // 0 = P (Play/Nursery/KG), 1 = C/M (00..99+), 9 = uncoded fallback
  num: number;
  subRank: number; // 0 = C/P, 1 = M (dual-stream madrasah collision slot)
}

export function parseClassCodeSortKey(code?: string | null): ClassCodeSortKey | null {
  const normalized = normalizeClassCode(code);
  if (!normalized) return null;
  const prefix = normalized[0];
  const num = Number(normalized.slice(1));
  if (!Number.isFinite(num)) return null;

  if (prefix === 'P') {
    return { band: 0, num, subRank: 0 };
  }
  if (prefix === 'C') {
    return { band: 1, num, subRank: 0 };
  }
  if (prefix === 'M') {
    return { band: 1, num, subRank: 1 };
  }
  return null;
}

function formatCXX(prefix: 'C' | 'P' | 'M', num: number): string {
  return `${prefix}${String(num).padStart(2, '0')}`;
}

interface DetectedClassCandidate {
  preferredCode: string;
  collisionAlternateCode?: string;
  isMadrasahStream: boolean;
}

const WORD_GRADE_LOOKUP: Record<string, number> = {
  one: 1, first: 1, '1st': 1, '১': 1, '১ম': 1, 'প্রথম': 1,
  two: 2, second: 2, '2nd': 2, '২': 2, '২য়': 2, '২য়': 2, 'দ্বিতীয়': 2, 'দ্বিতীয়': 2,
  three: 3, third: 3, '3rd': 3, '৩': 3, '৩য়': 3, '৩য়': 3, 'তৃতীয়': 3, 'তৃতীয়': 3,
  four: 4, fourth: 4, '4th': 4, '৪': 4, '৪র্থ': 4, 'চতুর্থ': 4,
  five: 5, fifth: 5, '5th': 5, '৫': 5, '৫ম': 5, 'পঞ্চম': 5,
  six: 6, sixth: 6, '6th': 6, '৬': 6, '৬ষ্ঠ': 6, 'ষষ্ঠ': 6,
  seven: 7, seventh: 7, '7th': 7, '৭': 7, '৭ম': 7, 'সপ্তম': 7,
  eight: 8, eighth: 8, '8th': 8, '৮': 8, '৮ম': 8, 'অষ্টম': 8,
  nine: 9, ninth: 9, '9th': 9, '৯': 9, '৯ম': 9, 'নবম': 9,
  ten: 10, tenth: 10, '10th': 10, '১০': 10, '১০ম': 10, 'দশম': 10,
  eleven: 11, eleventh: 11, '11th': 11, '১১': 11, 'একাদশ': 11,
  twelve: 12, twelfth: 12, '12th': 12, '১২': 12, 'দ্বাদশ': 12,
};

/**
 * Deterministically maps well-known Bangladesh academic classes to their master policy code.
 * Returns null for custom/ambiguous class names (never guesses!).
 */
export function detectPolicyClassCode(
  cls: Pick<AcademicClass, 'id' | 'name' | 'nameEn' | 'nameBn' | 'code'>
): DetectedClassCandidate | null {
  const idLower = String(cls.id || '').trim().toLowerCase();
  const nameEnLower = String(cls.nameEn || cls.name || '').trim().toLowerCase();
  const nameBn = String(cls.nameBn || '').trim();
  const combined = `${idLower} ${nameEnLower} ${nameBn.toLowerCase()}`.trim();
  const asciiCombined = normalizeDigitsToAscii(combined);

  // 1. Explicit Pre-Primary Master Policy (Play, Nursery, KG, Pre-Primary)
  if (idLower === 'cls_play' || /\bplay\b/.test(nameEnLower) || /প্লে/.test(nameBn)) {
    return { preferredCode: 'P01', isMadrasahStream: false };
  }
  if (idLower === 'cls_nursery' || /\bnursery\b/.test(nameEnLower) || /নার্সারি/.test(nameBn)) {
    return { preferredCode: 'P02', isMadrasahStream: false };
  }
  if (
    idLower === 'cls_kg' ||
    /\bkg\b|\bk\.g\.?\b|\bkindergarten\b/.test(nameEnLower) ||
    /কেজি/.test(nameBn)
  ) {
    return { preferredCode: 'P03', isMadrasahStream: false };
  }
  if (
    idLower === 'cls_pre_primary' ||
    /pre[\s-]*primary/.test(nameEnLower) ||
    /প্রাক[\s-]*প্রাথমিক/.test(nameBn)
  ) {
    return { preferredCode: 'C00', isMadrasahStream: false };
  }

  // 2. Madrasah Streams (Ebtedayee 1–5, Dakhil 6–10, Alim 1–2, Fazil 1–3, Kamil 1–2)
  const isEbtedayee =
    idLower.startsWith('cls_ebt') ||
    /ebteday|ibteday/.test(asciiCombined) ||
    /এবতেদ|ইবতেদ/.test(nameBn);
  const isDakhil =
    idLower.startsWith('cls_dak') || /dakhil/.test(asciiCombined) || /দাখিল/.test(nameBn);
  const isAlim =
    idLower.startsWith('cls_alim') || /\balim\b/.test(asciiCombined) || /আলিম/.test(nameBn);
  const isFazil =
    idLower.startsWith('cls_fazil') || /\bfazil\b/.test(asciiCombined) || /ফাজিল/.test(nameBn);
  const isKamil =
    idLower.startsWith('cls_kamil') || /\bkamil\b/.test(asciiCombined) || /কামিল/.test(nameBn);

  if (isAlim) {
    if (/(?:^|[^0-9])(1|1st|first)(?:[^0-9]|$)|১ম|প্রথম|_1$/.test(asciiCombined)) {
      return { preferredCode: 'C11', collisionAlternateCode: 'M11', isMadrasahStream: true };
    }
    if (/(?:^|[^0-9])(2|2nd|second)(?:[^0-9]|$)|২য়|২য়|দ্বিতীয়|দ্বিতীয়|_2$/.test(asciiCombined)) {
      return { preferredCode: 'C12', collisionAlternateCode: 'M12', isMadrasahStream: true };
    }
    return null;
  }

  if (isFazil) {
    if (/(?:^|[^0-9])(1|1st|first)(?:[^0-9]|$)|১ম|প্রথম/.test(asciiCombined)) {
      return { preferredCode: 'C13', collisionAlternateCode: 'M13', isMadrasahStream: true };
    }
    if (/(?:^|[^0-9])(2|2nd|second)(?:[^0-9]|$)|২য়|২য়|দ্বিতীয়|দ্বিতীয়/.test(asciiCombined)) {
      return { preferredCode: 'C14', collisionAlternateCode: 'M14', isMadrasahStream: true };
    }
    if (/(?:^|[^0-9])(3|3rd|third)(?:[^0-9]|$)|৩য়|৩য়|তৃতীয়|তৃতীয়/.test(asciiCombined)) {
      return { preferredCode: 'C15', collisionAlternateCode: 'M15', isMadrasahStream: true };
    }
    return null;
  }

  if (isKamil) {
    if (/(?:^|[^0-9])(1|1st|first)(?:[^0-9]|$)|১ম|প্রথম/.test(asciiCombined)) {
      return { preferredCode: 'C16', collisionAlternateCode: 'M16', isMadrasahStream: true };
    }
    if (/(?:^|[^0-9])(2|2nd|second)(?:[^0-9]|$)|২য়|২য়|দ্বিতীয়|দ্বিতীয়/.test(asciiCombined)) {
      return { preferredCode: 'C17', collisionAlternateCode: 'M17', isMadrasahStream: true };
    }
    return null;
  }

  // 3. Degree (Pass / Honours 1–3)
  const isDegree =
    idLower.startsWith('cls_deg') || /\bdegree\b/.test(asciiCombined) || /ডিগ্রি|স্নাতক/.test(nameBn);
  if (isDegree) {
    if (/(?:^|[^0-9])(1|1st|first)(?:[^0-9]|$)|১ম|প্রথম/.test(asciiCombined)) {
      return { preferredCode: 'C13', isMadrasahStream: false };
    }
    if (/(?:^|[^0-9])(2|2nd|second)(?:[^0-9]|$)|২য়|২য়|দ্বিতীয়|দ্বিতীয়/.test(asciiCombined)) {
      return { preferredCode: 'C14', isMadrasahStream: false };
    }
    if (/(?:^|[^0-9])(3|3rd|third)(?:[^0-9]|$)|৩য়|৩য়|তৃতীয়|তৃতীয়/.test(asciiCombined)) {
      return { preferredCode: 'C15', isMadrasahStream: false };
    }
    return null;
  }

  // 4. HSC 1st/2nd Year
  const isHsc = /\bhsc\b/.test(asciiCombined) || /এইচএসসি/.test(nameBn);
  if (isHsc) {
    if (/(?:^|[^0-9])(11|1|1st|first)(?:[^0-9]|$)|একাদশ|১ম/.test(asciiCombined)) {
      return { preferredCode: 'C11', isMadrasahStream: false };
    }
    if (/(?:^|[^0-9])(12|2|2nd|second)(?:[^0-9]|$)|দ্বাদশ|২য়|২য়/.test(asciiCombined)) {
      return { preferredCode: 'C12', isMadrasahStream: false };
    }
  }

  // 5. Standard Grades 1–12 (including Ebtedayee 1–5 and Dakhil 6–10)
  // Check exact legacy numeric code first if it's strictly 1..12 (e.g., code: '6' -> C06)
  const rawLegacyCode = normalizeDigitsToAscii(cls.code || '').trim();
  if (/^(?:1[0-2]|0?[1-9])$/.test(rawLegacyCode)) {
    const grade = Number(rawLegacyCode);
    const isMad = isEbtedayee || isDakhil;
    return {
      preferredCode: formatCXX('C', grade),
      collisionAlternateCode: isMad ? formatCXX('M', grade) : undefined,
      isMadrasahStream: isMad,
    };
  }

  // Check exact numeric grade in English/Bangla names first (10–12 before 1–9)
  const nameProbes = [nameEnLower, nameBn];
  for (const src of nameProbes) {
    const ascii = normalizeDigitsToAscii(src);
    const numMatch = ascii.match(/(?:^|[^0-9])(12|11|10|[1-9])(?:st|nd|rd|th)?(?:[^0-9]|$)/);
    if (numMatch) {
      const grade = Number(numMatch[1]);
      if (isEbtedayee && (grade < 1 || grade > 5)) continue;
      if (isDakhil && (grade < 6 || grade > 10)) continue;
      const isMad = isEbtedayee || isDakhil;
      return {
        preferredCode: formatCXX('C', grade),
        collisionAlternateCode: isMad ? formatCXX('M', grade) : undefined,
        isMadrasahStream: isMad,
      };
    }

    const tokens = src.split(/[\s_\-()/]+/).filter(Boolean);
    for (const tok of tokens) {
      const mapped = WORD_GRADE_LOOKUP[tok];
      if (mapped !== undefined) {
        const isMad = isEbtedayee || isDakhil;
        return {
          preferredCode: formatCXX('C', mapped),
          collisionAlternateCode: isMad ? formatCXX('M', mapped) : undefined,
          isMadrasahStream: isMad,
        };
      }
    }
  }

  // Only check explicit canonical profile class IDs (e.g. cls_6, cls_ebt_1, cls_dak_10, cls_six) — NEVER arbitrary custom IDs
  const canonicalIdNum = idLower.match(/^cls_(?:ebt_|dak_)?(12|11|10|[1-9])$/);
  if (canonicalIdNum) {
    const grade = Number(canonicalIdNum[1]);
    const isMad = isEbtedayee || isDakhil;
    return {
      preferredCode: formatCXX('C', grade),
      collisionAlternateCode: isMad ? formatCXX('M', grade) : undefined,
      isMadrasahStream: isMad,
    };
  }
  const canonicalIdWord = idLower.match(/^cls_([a-z]+)$/);
  if (canonicalIdWord && WORD_GRADE_LOOKUP[canonicalIdWord[1]] !== undefined) {
    const grade = WORD_GRADE_LOOKUP[canonicalIdWord[1]];
    return {
      preferredCode: formatCXX('C', grade),
      isMadrasahStream: false,
    };
  }

  // Do NOT guess ambiguous/custom class names!
  return null;
}

/**
 * Allocates the next unused custom class code (C21, C22, ...) skipping all occupied and retired codes.
 */
export function allocateNextCustomClassCode(
  occupiedCodes: ReadonlySet<string>,
  retiredCodes: ReadonlySet<string> = new Set()
): string {
  let num = CUSTOM_CLASS_CODE_START;
  while (num < 9999) {
    const candidate = formatCXX('C', num);
    if (!occupiedCodes.has(candidate) && !retiredCodes.has(candidate)) {
      return candidate;
    }
    num += 1;
  }
  return `C${Date.now()}`;
}

/**
 * Resolves a validated, unique, immutable class code for a new or migrating AcademicClass.
 * Never reuses occupied or retired codes; never guesses ambiguous names into C01–C12.
 */
export function resolveDeterministicClassCode(
  cls: Pick<AcademicClass, 'id' | 'name' | 'nameEn' | 'nameBn' | 'code'>,
  occupiedCodes: ReadonlySet<string>,
  retiredCodes: ReadonlySet<string> = new Set(),
  _institutionType?: InstitutionType
): string {
  // Preserve already-valid canonical code if unoccupied
  const existingValid = normalizeClassCode(cls.code);
  if (existingValid && !occupiedCodes.has(existingValid)) {
    return existingValid;
  }

  const detected = detectPolicyClassCode(cls);
  if (detected) {
    if (!occupiedCodes.has(detected.preferredCode) && !retiredCodes.has(detected.preferredCode)) {
      return detected.preferredCode;
    }
    if (
      detected.collisionAlternateCode &&
      !occupiedCodes.has(detected.collisionAlternateCode) &&
      !retiredCodes.has(detected.collisionAlternateCode)
    ) {
      return detected.collisionAlternateCode;
    }
  }

  return allocateNextCustomClassCode(occupiedCodes, retiredCodes);
}

/**
 * Canonical sort rank number for syncing legacy `orderIndex` with the immutable class code.
 */
export function getCanonicalClassOrderRank(code?: string | null): number {
  const key = parseClassCodeSortKey(code);
  if (!key) return 9999;
  if (key.band === 0) return -10 + key.num; // P01=-9, P02=-8, P03=-7
  return key.num * 2 + key.subRank; // C00=0, C01=2, M01=3, C06=12, C12=24, C21=42
}

/**
 * ONE reusable canonical class comparator across the entire Biddalok ERP.
 * Sorts strictly by the numeric component of the immutable class code.
 */
export function compareAcademicClasses(
  a: Pick<AcademicClass, 'id' | 'name' | 'nameEn' | 'nameBn' | 'code' | 'orderIndex'>,
  b: Pick<AcademicClass, 'id' | 'name' | 'nameEn' | 'nameBn' | 'code' | 'orderIndex'>
): number {
  const keyA =
    parseClassCodeSortKey(a.code) ||
    parseClassCodeSortKey(detectPolicyClassCode(a)?.preferredCode);
  const keyB =
    parseClassCodeSortKey(b.code) ||
    parseClassCodeSortKey(detectPolicyClassCode(b)?.preferredCode);

  if (keyA && keyB) {
    if (keyA.band !== keyB.band) return keyA.band - keyB.band;
    if (keyA.num !== keyB.num) return keyA.num - keyB.num;
    if (keyA.subRank !== keyB.subRank) return keyA.subRank - keyB.subRank;
  } else if (keyA && !keyB) {
    return -1;
  } else if (!keyA && keyB) {
    return 1;
  }

  const orderA = typeof a.orderIndex === 'number' ? a.orderIndex : 9999;
  const orderB = typeof b.orderIndex === 'number' ? b.orderIndex : 9999;
  if (orderA !== orderB) return orderA - orderB;

  const nameCmp = (a.name || '').localeCompare(b.name || '', 'en');
  if (nameCmp !== 0) return nameCmp;
  return (a.id || '').localeCompare(b.id || '', 'en');
}

/**
 * ONE reusable canonical class ordering function across the entire Biddalok ERP.
 * Always returns a new sorted array without mutating the source array.
 */
export function sortAcademicClasses<
  T extends Pick<AcademicClass, 'id' | 'name' | 'nameEn' | 'nameBn' | 'code' | 'orderIndex'>
>(classes: readonly T[] = []): T[] {
  return [...(classes || [])].sort(compareAcademicClasses);
}

/**
 * Safe, deterministic, idempotent migration that assigns immutable canonical codes
 * to existing AcademicClass records without changing any internal primary key (`id`),
 * foreign key relationship, name, or default flag.
 */
export function migrateAcademicClassesWithCodes(
  classes: readonly AcademicClass[],
  options?: {
    institutionType?: InstitutionType;
    retiredCodes?: readonly string[];
  }
): {
  classes: AcademicClass[];
  changed: boolean;
  assignedCodes: Record<string, string>;
} {
  const retiredSet = new Set(
    (options?.retiredCodes || [])
      .map((c) => normalizeClassCode(c))
      .filter((c): c is string => Boolean(c))
  );
  const occupied = new Set<string>();
  const assignedCodes: Record<string, string> = {};
  let changed = false;

  // Pass 1: Reserve all already-valid, unique canonical codes so existing codes NEVER change
  const normalizedList: Array<{ cls: AcademicClass; preservedCode: string | null }> = (
    classes || []
  ).map((cls) => {
    const valid = normalizeClassCode(cls.code);
    if (valid && !occupied.has(valid)) {
      occupied.add(valid);
      return { cls, preservedCode: valid };
    }
    return { cls, preservedCode: null };
  });

  // Pass 2: Deterministically assign codes to classes lacking a valid unique canonical code
  const migrated: AcademicClass[] = normalizedList.map(({ cls, preservedCode }) => {
    const finalCode =
      preservedCode ||
      resolveDeterministicClassCode(cls, occupied, retiredSet, options?.institutionType);
    occupied.add(finalCode);

    const expectedRank = getCanonicalClassOrderRank(finalCode);
    if (cls.code !== finalCode) {
      changed = true;
      assignedCodes[cls.id] = finalCode;
    }
    if (cls.orderIndex !== expectedRank) {
      changed = true;
    }

    return {
      ...cls,
      code: finalCode,
      orderIndex: expectedRank,
    };
  });

  const sorted = sortAcademicClasses(migrated);
  return {
    classes: sorted,
    changed,
    assignedCodes,
  };
}

/**
 * Extracts the 2-digit numeric class code (e.g. '06' from 'C06', '00' from 'P01'/'C00')
 * for Admission Studio applicant number generation.
 */
export function extractNumericClassCodeForAdmission(
  cls?: Pick<AcademicClass, 'id' | 'name' | 'nameEn' | 'nameBn' | 'code'> | null
): string | null {
  if (!cls) return null;
  const key =
    parseClassCodeSortKey(cls.code) ||
    parseClassCodeSortKey(detectPolicyClassCode(cls)?.preferredCode);
  if (!key) return null;
  if (key.band === 0) return '00';
  return String(key.num % 100).padStart(2, '0');
}

// ============================================================================
// 4. PAGINATION HELPER (ALWAYS APPLIED AFTER SORTING)
// ============================================================================

export const ACADEMIC_LIST_PAGE_SIZE = 10;

export interface PaginatedSlice<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number; // 1-based inclusive display start (0 when empty)
  endIndex: number;   // 1-based inclusive display end (0 when empty)
}

export function paginateItems<T>(
  sortedItems: readonly T[],
  requestedPage: number,
  pageSize: number = ACADEMIC_LIST_PAGE_SIZE
): PaginatedSlice<T> {
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const totalItems = sortedItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage || 1)), totalPages);
  const offset = (page - 1) * safePageSize;
  const items = sortedItems.slice(offset, offset + safePageSize);
  return {
    items,
    page,
    pageSize: safePageSize,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : offset + 1,
    endIndex: totalItems === 0 ? 0 : offset + items.length,
  };
}

// ============================================================================
// 5. DASHBOARD DEFAULT YEAR / SESSION CONTEXT RESOLUTION
// ============================================================================

export interface DashboardAcademicContext {
  admissionYearId: string;
  admissionYear: string;
  admissionYearLabel: string;
  admissionYearNumeric: number | null;
  sessionId: string;
  sessionName: string;
  sessionLabel: string;
  parsedSession: ParsedAcademicSession | null;
  hasValidYearDefault: boolean;
  hasValidSessionDefault: boolean;
  hasValidDefaults: boolean;
  ambiguousCategories: string[];
}

/**
 * Resolves the authoritative default Admission Year and Academic Session
 * from Academic → Class & Section. Never silently guesses an arbitrary record
 * when no valid single default exists.
 */
export function resolveDashboardAcademicContext(params: {
  admissionYears: AdmissionYearItem[];
  academicSessions: AcademicSession[];
  language?: 'bn' | 'en';
}): DashboardAcademicContext {
  const lang = params.language || 'bn';
  const resolved = resolveCanonicalAcademicDefaults({
    admissionYears: params.admissionYears || [],
    academicSessions: params.academicSessions || [],
    academicClasses: [],
    academicGroups: [],
    academicSections: [],
    language: lang,
  });

  const defYearObj = (params.admissionYears || []).find((y) => y.id === resolved.admissionYearId);
  const defSessionObj = (params.academicSessions || []).find((s) => s.id === resolved.sessionId);

  const hasValidYearDefault = Boolean(resolved.admissionYearId && defYearObj);
  const hasValidSessionDefault = Boolean(resolved.sessionId && defSessionObj);

  return {
    admissionYearId: resolved.admissionYearId,
    admissionYear: resolved.admissionYear,
    admissionYearLabel: defYearObj ? getLocalizedAcademicLabel(defYearObj, lang) : '',
    admissionYearNumeric: defYearObj ? parseAdmissionYearValue(defYearObj) : null,
    sessionId: resolved.sessionId,
    sessionName: resolved.sessionName,
    sessionLabel: defSessionObj ? getLocalizedAcademicLabel(defSessionObj, lang) : '',
    parsedSession: defSessionObj ? parseAcademicSession(defSessionObj) : null,
    hasValidYearDefault,
    hasValidSessionDefault,
    hasValidDefaults: hasValidYearDefault && hasValidSessionDefault,
    ambiguousCategories: resolved.ambiguousCategories.filter(
      (c) => c === 'admissionYear' || c === 'session'
    ),
  };
}

/**
 * Matches a student against the active Dashboard default year/session context.
 * Preserves compatibility across students that store `sessionId`, `session`, and/or `year`.
 */
export function studentMatchesAcademicContext(
  student: Pick<Student, 'sessionId' | 'session' | 'year'>,
  ctx: DashboardAcademicContext,
  sessions: readonly AcademicSession[] = []
): boolean {
  if (!ctx.hasValidYearDefault && !ctx.hasValidSessionDefault) {
    return false;
  }

  // Primary match: sessionId or canonical session key
  if (ctx.hasValidSessionDefault) {
    if (student.sessionId && student.sessionId === ctx.sessionId) {
      return true;
    }
    const studentSessionParsed = parseAcademicSession(student.session);
    if (studentSessionParsed && ctx.parsedSession) {
      if (studentSessionParsed.canonicalKey === ctx.parsedSession.canonicalKey) {
        return true;
      }
      // If student has a sessionId that resolves to the same session object
      if (student.sessionId) {
        const linked = sessions.find((s) => s.id === student.sessionId);
        if (linked && linked.id === ctx.sessionId) return true;
      }
      return false;
    }
    if (student.session && student.session.trim() === ctx.sessionName.trim()) {
      return true;
    }
  }

  // Fallback for legacy student rows that only populated `year` (admission year) without `session`
  if (ctx.hasValidYearDefault && !student.session && !student.sessionId && student.year) {
    const studentYearNum = parseAdmissionYearValue(student.year);
    if (studentYearNum !== null && ctx.admissionYearNumeric !== null) {
      return studentYearNum === ctx.admissionYearNumeric;
    }
  }

  return false;
}

/**
 * Matches an ExamResult against the active Dashboard default session context.
 */
export function examResultMatchesAcademicContext(
  result: Pick<ExamResult, 'sessionId' | 'session'>,
  ctx: DashboardAcademicContext
): boolean {
  if (!ctx.hasValidSessionDefault) return false;
  if (result.sessionId && result.sessionId === ctx.sessionId) return true;
  const resParsed = parseAcademicSession(result.session);
  if (resParsed && ctx.parsedSession) {
    return resParsed.canonicalKey === ctx.parsedSession.canonicalKey;
  }
  if (result.session && result.session.trim() === ctx.sessionName.trim()) return true;
  return false;
}

/**
 * Matches a FinancialTransaction against the active Dashboard default year/session context.
 */
export function financialTransactionMatchesAcademicContext(
  tx: Pick<FinancialTransaction, 'date'> & { sessionId?: string; session?: string; year?: string },
  ctx: DashboardAcademicContext
): boolean {
  if (!ctx.hasValidYearDefault && !ctx.hasValidSessionDefault) return false;
  if (ctx.hasValidSessionDefault && tx.sessionId && tx.sessionId === ctx.sessionId) return true;
  if (ctx.hasValidSessionDefault && tx.session) {
    const txParsed = parseAcademicSession(tx.session);
    if (txParsed && ctx.parsedSession) {
      return txParsed.canonicalKey === ctx.parsedSession.canonicalKey;
    }
  }
  const targetYear = ctx.admissionYearNumeric ?? ctx.parsedSession?.startYear ?? null;
  if (targetYear === null) return false;
  if (tx.year) {
    const parsedYear = parseAdmissionYearValue(tx.year);
    if (parsedYear !== null) return parsedYear === targetYear;
  }
  if (tx.date) {
    const dateYear = parseAdmissionYearValue(tx.date.slice(0, 4));
    if (dateYear !== null) return dateYear === targetYear;
  }
  return false;
}
