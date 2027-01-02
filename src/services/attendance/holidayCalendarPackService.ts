import type { Holiday } from '../../types/staffHr';
import { canonicalDb as db } from '../../db/canonicalClient';
import { assertPermission } from '../../security/guard';
import { generateId } from '../../utils/generateId';

export interface HolidayPackTemplate {
  id: string;
  nameBn: string;
  nameEn: string;
  descriptionBn: string;
  descriptionEn: string;
  buildEntries: (year: number) => Array<Omit<Holiday, 'id'>>;
}

const BD_NATIONAL_FIXED_HOLIDAYS = (year: number): Array<Omit<Holiday, 'id'>> => [
  {
    date: `${year}-02-21`,
    name: 'Shaheed Day & International Mother Language Day',
    nameBn: 'শহীদ দিবস ও আন্তর্জাতিক মাতৃভাষা দিবস',
    type: 'public',
    isWorkingDay: false,
    appliesTo: 'all',
    sourcePackId: `bd_national_${year}`,
  },
  {
    date: `${year}-03-26`,
    name: 'Independence & National Day',
    nameBn: 'স্বাধীনতা ও জাতীয় দিবস',
    type: 'public',
    isWorkingDay: false,
    appliesTo: 'all',
    sourcePackId: `bd_national_${year}`,
  },
  {
    date: `${year}-04-14`,
    name: 'Pahela Baishakh (Bengali New Year)',
    nameBn: 'পহেলা বৈশাখ (বাংলা নববর্ষ)',
    type: 'public',
    isWorkingDay: false,
    appliesTo: 'all',
    sourcePackId: `bd_national_${year}`,
  },
  {
    date: `${year}-05-01`,
    name: 'May Day',
    nameBn: 'মে দিবস',
    type: 'public',
    isWorkingDay: false,
    appliesTo: 'all',
    sourcePackId: `bd_national_${year}`,
  },
  {
    date: `${year}-12-16`,
    name: 'Victory Day',
    nameBn: 'মহান বিজয় দিবস',
    type: 'public',
    isWorkingDay: false,
    appliesTo: 'all',
    sourcePackId: `bd_national_${year}`,
  },
  {
    date: `${year}-12-25`,
    name: 'Christmas Day',
    nameBn: 'বড়দিন (যীশু খ্রিস্টের জন্মদিন)',
    type: 'public',
    isWorkingDay: false,
    appliesTo: 'all',
    sourcePackId: `bd_national_${year}`,
  },
];

export const OFFICIAL_HOLIDAY_PACKS: HolidayPackTemplate[] = [
  {
    id: 'bd_national_fixed',
    nameBn: 'বাংলাদেশ সরকারি জাতীয় ছুটি (নির্ধারিত তারিখ)',
    nameEn: 'Bangladesh Official National Holidays (Fixed Dates)',
    descriptionBn: '২১ ফেব্রুয়ারি, ২৬ মার্চ, পহেলা বৈশাখ, ১ মে, ১৬ ডিসেম্বর ও ২৫ ডিসেম্বর (চাঁদ দেখা সাপেক্ষে ধর্মীয় ছুটি আলাদাভাবে যোগ করা যাবে)।',
    descriptionEn: 'Feb 21, Mar 26, Apr 14, May 1, Dec 16 & Dec 25 (lunar/religious dates can be added individually).',
    buildEntries: BD_NATIONAL_FIXED_HOLIDAYS,
  },
];

/**
 * Non-destructively applies a holiday pack for the given year.
 * Preserves all existing holidays on the same date (never overwrites user/custom entries).
 */
export async function applyHolidayPackForYear(
  packId: string,
  year: number
): Promise<{ added: number; skipped: number }> {
  assertPermission('hr:manage_staff');
  const pack = OFFICIAL_HOLIDAY_PACKS.find((p) => p.id === packId);
  if (!pack) {
    throw new Error(`Unknown holiday pack: ${packId}`);
  }

  const existing = (await db.holidays.toArray()) as Holiday[];
  const existingDates = new Set(existing.map((h) => `${h.date}|${h.appliesTo || 'all'}`));
  const candidates = pack.buildEntries(year);
  const toInsert: Holiday[] = [];
  let skipped = 0;

  for (const entry of candidates) {
    const key = `${entry.date}|${entry.appliesTo || 'all'}`;
    if (existingDates.has(key)) {
      skipped += 1;
      continue;
    }
    toInsert.push({
      ...entry,
      id: generateId('hol_'),
    });
  }

  if (toInsert.length > 0) {
    await db.holidays.bulkPut(toInsert);
  }

  return { added: toInsert.length, skipped };
}

/**
 * Scope-aware holiday resolver (student vs staff/office).
 */
export function filterHolidaysForPersonType(
  holidays: Holiday[],
  personType: 'student' | 'staff'
): Holiday[] {
  return holidays.filter((h) => {
    const scope = h.appliesTo || 'all';
    if (scope === 'all') return true;
    return personType === 'student' ? scope === 'students' : scope === 'staff';
  });
}
