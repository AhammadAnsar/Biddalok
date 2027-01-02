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

const buildRange = (
  year: number,
  month: number,
  startDay: number,
  endDay: number,
  name: string,
  nameBn: string,
  appliesTo: 'all' | 'students' | 'staff',
  packId: string
): Array<Omit<Holiday, 'id'>> => {
  const out: Array<Omit<Holiday, 'id'>> = [];
  for (let d = startDay; d <= endDay; d += 1) {
    out.push({
      date: `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      name,
      nameBn,
      type: 'institution',
      isWorkingDay: false,
      appliesTo,
      sourcePackId: `${packId}_${year}`,
    });
  }
  return out;
};

export const OFFICIAL_HOLIDAY_PACKS: HolidayPackTemplate[] = [
  {
    id: 'bd_national_fixed',
    nameBn: 'বাংলাদেশ সরকারি জাতীয় ছুটি (নির্ধারিত তারিখ — সকল প্রতিষ্ঠান)',
    nameEn: 'Bangladesh Official National Holidays (Fixed Dates — All)',
    descriptionBn: '২১ ফেব্রুয়ারি, ২৬ মার্চ, পহেলা বৈশাখ, ১ মে, ১৬ ডিসেম্বর ও ২৫ ডিসেম্বর (চাঁদ দেখা সাপেক্ষে ধর্মীয় ছুটি আলাদাভাবে যোগ করা যাবে)।',
    descriptionEn: 'Feb 21, Mar 26, Apr 14, May 1, Dec 16 & Dec 25 (lunar/religious dates can be added individually).',
    buildEntries: BD_NATIONAL_FIXED_HOLIDAYS,
  },
  {
    id: 'bd_secondary_dshe',
    nameBn: 'মাধ্যমিক ও স্কুল অ্যান্ড কলেজ বার্ষিক ছুটি (মাউশি/DSHE)',
    nameEn: 'Secondary / School & College Annual Calendar (DSHE)',
    descriptionBn: 'জাতীয় ছুটি + শিক্ষার্থী-নির্দিষ্ট শীতকালীন অবকাশ (ডিসেম্বর ২১–৩১, শুধু শিক্ষার্থীদের জন্য; অফিস খোলা)।',
    descriptionEn: 'Fixed national holidays + student-scoped winter recess (Dec 21–31, applies to students only; staff/office remains open).',
    buildEntries: (year: number) => [
      ...BD_NATIONAL_FIXED_HOLIDAYS(year),
      ...buildRange(year, 12, 21, 31, 'Winter Recess (Students)', 'শীতকালীন অবকাশ (শিক্ষার্থী)', 'students', 'bd_secondary_dshe'),
    ],
  },
  {
    id: 'bd_madrasa_bmeb',
    nameBn: 'মাদ্রাসা বার্ষিক ছুটির ক্যালেন্ডার (বামাবো/BMEB)',
    nameEn: 'Madrasa Annual Holiday Calendar (BMEB)',
    descriptionBn: 'জাতীয় ছুটি + মাদ্রাসা শিক্ষার্থী শীতকালীন অবকাশ (ডিসেম্বর ২২–৩১, শুধু শিক্ষার্থী; চাঁদ দেখা সাপেক্ষে রমজান/ঈদ ছুটি আলাদাভাবে যুক্ত করুন)।',
    descriptionEn: 'Fixed national holidays + Madrasa student winter recess (Dec 22–31, students only; add lunar Ramadan/Eid dates separately).',
    buildEntries: (year: number) => [
      ...BD_NATIONAL_FIXED_HOLIDAYS(year),
      ...buildRange(year, 12, 22, 31, 'Madrasa Winter Vacation (Students)', 'মাদ্রাসা শীতকালীন অবকাশ (শিক্ষার্থী)', 'students', 'bd_madrasa_bmeb'),
    ],
  },
  {
    id: 'bd_primary_dpe',
    nameBn: 'প্রাথমিক বিদ্যালয় বার্ষিক ছুটি (প্রাশিঅ/DPE)',
    nameEn: 'Primary School Annual Calendar (DPE)',
    descriptionBn: 'জাতীয় ছুটি + প্রাথমিক বিদ্যালয় শিক্ষার্থী শীতকালীন ছুটি (ডিসেম্বর ২০–৩১, শুধু শিক্ষার্থী)।',
    descriptionEn: 'Fixed national holidays + Primary student winter vacation (Dec 20–31, students only).',
    buildEntries: (year: number) => [
      ...BD_NATIONAL_FIXED_HOLIDAYS(year),
      ...buildRange(year, 12, 20, 31, 'Primary Winter Vacation (Students)', 'প্রাথমিক শীতকালীন ছুটি (শিক্ষার্থী)', 'students', 'bd_primary_dpe'),
    ],
  },
];

export function recommendHolidayPackForInstitution(institutionType?: string | null): string {
  const t = String(institutionType || '').toLowerCase();
  if (t.includes('madrasa')) return 'bd_madrasa_bmeb';
  if (t.includes('primary')) return 'bd_primary_dpe';
  if (t.includes('secondary') || t.includes('school') || t.includes('college')) return 'bd_secondary_dshe';
  return 'bd_national_fixed';
}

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
