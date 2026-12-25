import { useAppStore } from '../store/useAppStore';
import { DatabaseProvider } from '../db/DatabaseProvider';
import {
  db,
  syncClassesToDexie,
  syncGroupsToDexie,
  syncSectionsToDexie,
  syncSessionsToDexie,
  syncAdmissionYearsToDexie,
  syncStudentsToDexie,
} from '../db/database';
import { APP_VERSION } from '../version';
import { formatRollRRR } from '../utils/generateId';
import { Student } from '../types';

/**
 * Bump this revision whenever UI layout, academic default invariants, bilingual location fields,
 * or form/tab workflows change so existing installations automatically merge without losing data.
 */
export const UI_LAYOUT_SCHEMA_REVISION = `${APP_VERSION}-layout-r3`;
const APPLIED_LAYOUT_REVISION_KEY = 'biddalok_applied_layout_revision';

export interface LegacyDriftReport {
  hasDrift: boolean;
  reasonsBn: string[];
  reasonsEn: string[];
}

function normalizeSingleDefaultList<T extends { id: string; isDefault?: boolean }>(
  list: T[]
): { next: T[]; changed: boolean } {
  if (!Array.isArray(list) || list.length === 0) return { next: list || [], changed: false };
  const defaults = list.filter((i) => i && i.isDefault === true);
  if (defaults.length === 1) return { next: list, changed: false };
  // Keep first explicit default, or if none set and only 1 active item exists, leave unset unless >1 defaults existed
  if (defaults.length > 1) {
    const keepId = defaults[0].id;
    return {
      next: list.map((item) => ({ ...item, isDefault: item.id === keepId })),
      changed: true,
    };
  }
  return { next: list, changed: false };
}

export function detectLegacyLayoutOrStructureDrift(): LegacyDriftReport {
  const state = useAppStore.getState();
  const reasonsBn: string[] = [];
  const reasonsEn: string[] = [];

  let appliedRev = '';
  try {
    if (typeof localStorage !== 'undefined') {
      appliedRev = localStorage.getItem(APPLIED_LAYOUT_REVISION_KEY) || '';
    }
  } catch {
    // ignore
  }

  if (appliedRev !== UI_LAYOUT_SCHEMA_REVISION) {
    reasonsBn.push('নতুন সংস্করণের লেআউট ও ওয়ার্কফ্লো সমন্বয় প্রয়োজন');
    reasonsEn.push('Latest UI layout & workflow merge pending');
  }

  const dupDefaultChecks = [
    { list: state.admissionYears || [], bn: 'ভর্তি সাল', en: 'Admission Year' },
    { list: state.academicSessions || [], bn: 'সেশন', en: 'Session' },
    { list: state.academicClasses || [], bn: 'শ্রেণি', en: 'Class' },
    { list: state.academicGroups || [], bn: 'বিভাগ', en: 'Group' },
    { list: state.academicSections || [], bn: 'শাখা', en: 'Section' },
  ];
  for (const chk of dupDefaultChecks) {
    const defCount = chk.list.filter((x: any) => x && x.isDefault === true).length;
    if (defCount > 1) {
      reasonsBn.push(`${chk.bn}-এ একাধিক ডিফল্ট নির্বাচিত আছে`);
      reasonsEn.push(`Multiple defaults detected in ${chk.en}`);
    }
  }

  const locs = state.learnedLocations || [];
  const locById = new Map<string, any>();
  const locByNameLower = new Map<string, any>();
  for (const l of locs) {
    if (!l) continue;
    if (l.id) locById.set(l.id, l);
    if (l.name) locByNameLower.set(String(l.name).trim().toLowerCase(), l);
    if (l.nameBn) locByNameLower.set(String(l.nameBn).trim().toLowerCase(), l);
  }

  let hasUnpaddedOrUnlocalizedStudent = false;
  for (const s of state.students || []) {
    if (!s) continue;
    const rawRoll = String(s.roll || '').trim();
    if (/^\d{1,2}$/.test(rawRoll)) {
      hasUnpaddedOrUnlocalizedStudent = true;
      break;
    }
    if (!s.districtBn && s.district && (locById.has(s.districtId || '') || locByNameLower.has(s.district.trim().toLowerCase()))) {
      hasUnpaddedOrUnlocalizedStudent = true;
      break;
    }
    if (!s.upazilaBn && s.upazila && (locById.has(s.upazilaId || '') || locByNameLower.has(s.upazila.trim().toLowerCase()))) {
      hasUnpaddedOrUnlocalizedStudent = true;
      break;
    }
  }

  if (hasUnpaddedOrUnlocalizedStudent) {
    reasonsBn.push('পুরাতন শিক্ষার্থী রেকর্ডে ৩-ডিজিট রোল ও বাংলা/ইংরেজি ঠিকানা সমন্বয় বাকি');
    reasonsEn.push('Legacy student records need 3-digit roll & bilingual location sync');
  }

  return {
    hasDrift: reasonsBn.length > 0,
    reasonsBn,
    reasonsEn,
  };
}

/**
 * Resolves a bilingual pair { en, bn } for a student location field using learnedLocations master data.
 */
export function resolveBilingualLocationPair(
  rawId: string | undefined,
  rawEn: string | undefined,
  rawBn: string | undefined,
  learnedLocations: Array<{ id: string; name: string; nameBn?: string }>
): { en: string; bn: string } {
  const cleanEn = String(rawEn || '').trim();
  const cleanBn = String(rawBn || '').trim();
  const hasBanglaInEn = /[\u0980-\u09FF]/.test(cleanEn);
  const hasLatinInBn = /[A-Za-z]/.test(cleanBn);

  let matched = rawId ? learnedLocations.find((l) => l.id === rawId) : undefined;
  if (!matched && cleanEn) {
    const low = cleanEn.toLowerCase();
    matched = learnedLocations.find(
      (l) => l.id === cleanEn || l.name?.trim().toLowerCase() === low || l.nameBn?.trim().toLowerCase() === low
    );
  }
  if (!matched && cleanBn) {
    const low = cleanBn.toLowerCase();
    matched = learnedLocations.find(
      (l) => l.id === cleanBn || l.nameBn?.trim().toLowerCase() === low || l.name?.trim().toLowerCase() === low
    );
  }

  if (matched) {
    return {
      en: matched.name || (!hasBanglaInEn ? cleanEn : ''),
      bn: matched.nameBn || (hasBanglaInEn ? cleanEn : !hasLatinInBn ? cleanBn : ''),
    };
  }

  return {
    en: !hasBanglaInEn ? cleanEn : '',
    bn: !hasLatinInBn && cleanBn ? cleanBn : hasBanglaInEn ? cleanEn : '',
  };
}

/**
 * Non-destructively merges latest UI layout, single-default academic rules, 3-digit rolls,
 * bilingual student locations, and purges outdated PWA caches while preserving 100% of records.
 */
export async function executeSeamlessUpdateAndLayoutMerge(options?: {
  clearServiceWorkerCache?: boolean;
  reloadPage?: boolean;
}): Promise<{ updatedStudents: number; fixedDefaultCategories: number }> {
  const state = useAppStore.getState();
  let fixedDefaultCategories = 0;

  // 1. Enforce at most ONE default per academic category
  const yrNorm = normalizeSingleDefaultList(state.admissionYears || []);
  const sessNorm = normalizeSingleDefaultList(state.academicSessions || []);
  const clsNorm = normalizeSingleDefaultList(state.academicClasses || []);
  const grpNorm = normalizeSingleDefaultList(state.academicGroups || []);
  const secNorm = normalizeSingleDefaultList(state.academicSections || []);

  const statePatch: Record<string, any> = {};
  if (yrNorm.changed) {
    fixedDefaultCategories++;
    statePatch.admissionYears = yrNorm.next;
    await syncAdmissionYearsToDexie(yrNorm.next).catch(() => {});
    await DatabaseProvider.saveSettings('admissionYears', yrNorm.next).catch(() => {});
  }
  if (sessNorm.changed) {
    fixedDefaultCategories++;
    statePatch.academicSessions = sessNorm.next;
    await syncSessionsToDexie(sessNorm.next).catch(() => {});
    await DatabaseProvider.saveSettings('academicSessions', sessNorm.next).catch(() => {});
  }
  if (clsNorm.changed) {
    fixedDefaultCategories++;
    statePatch.academicClasses = clsNorm.next;
    await syncClassesToDexie(clsNorm.next).catch(() => {});
    await DatabaseProvider.saveSettings('academicClasses', clsNorm.next).catch(() => {});
  }
  if (grpNorm.changed) {
    fixedDefaultCategories++;
    statePatch.academicGroups = grpNorm.next;
    await syncGroupsToDexie(grpNorm.next).catch(() => {});
    await DatabaseProvider.saveSettings('academicGroups', grpNorm.next).catch(() => {});
  }
  if (secNorm.changed) {
    fixedDefaultCategories++;
    statePatch.academicSections = secNorm.next;
    await syncSectionsToDexie(secNorm.next).catch(() => {});
    await DatabaseProvider.saveSettings('academicSections', secNorm.next).catch(() => {});
  }

  // 2. Backfill bilingual location fields & 3-digit padded rolls on existing students non-destructively
  const locs = state.learnedLocations || [];
  let updatedStudents = 0;
  const changedStudents: Student[] = [];
  const nextStudents = (state.students || []).map((stu) => {
    if (!stu) return stu;
    let changed = false;
    const next: Student = { ...stu };

    const rawRoll = String(stu.roll || '').trim();
    if (/^\d{1,2}$/.test(rawRoll)) {
      const padded = formatRollRRR(rawRoll);
      if (padded && padded !== rawRoll) {
        next.roll = padded;
        changed = true;
      }
    }

    const locPairs: Array<{
      idKey: keyof Student;
      enKey: keyof Student;
      bnKey: keyof Student;
    }> = [
      { idKey: 'divisionId', enKey: 'division', bnKey: 'divisionBn' },
      { idKey: 'districtId', enKey: 'district', bnKey: 'districtBn' },
      { idKey: 'upazilaId', enKey: 'upazila', bnKey: 'upazilaBn' },
      { idKey: 'unionId', enKey: 'union', bnKey: 'unionBn' },
      { idKey: 'postOfficeId', enKey: 'postOffice', bnKey: 'postOfficeBn' },
      { idKey: 'villageId', enKey: 'village', bnKey: 'villageBn' },
    ];

    for (const lp of locPairs) {
      const resolved = resolveBilingualLocationPair(
        stu[lp.idKey] as string | undefined,
        stu[lp.enKey] as string | undefined,
        stu[lp.bnKey] as string | undefined,
        locs
      );
      if (resolved.en && resolved.en !== (stu[lp.enKey] || '')) {
        (next as any)[lp.enKey] = resolved.en;
        changed = true;
      }
      if (resolved.bn && resolved.bn !== (stu[lp.bnKey] || '')) {
        (next as any)[lp.bnKey] = resolved.bn;
        changed = true;
      }
    }

    if (changed) {
      updatedStudents++;
      changedStudents.push(next);
      return next;
    }
    return stu;
  });

  if (updatedStudents > 0) {
    statePatch.students = nextStudents;
    await syncStudentsToDexie(changedStudents).catch(() => {});
    await DatabaseProvider.bulkInsertOrReplace('students', changedStudents).catch(() => {});
  }

  if (Object.keys(statePatch).length > 0) {
    useAppStore.setState(statePatch);
  }

  // 3. Clear stale form/tab layout caches (never touching actual institutional data!)
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(APPLIED_LAYOUT_REVISION_KEY, UI_LAYOUT_SCHEMA_REVISION);
    }
    if (typeof indexedDB !== 'undefined') {
      await db.systemSettings.put({
        key: APPLIED_LAYOUT_REVISION_KEY,
        value: UI_LAYOUT_SCHEMA_REVISION,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    }
  } catch {
    // ignore
  }

  // 4. Purge outdated PWA Service Worker caches when explicitly requested
  if (options?.clearServiceWorkerCache && typeof window !== 'undefined') {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          await reg.update().catch(() => {});
          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
        }
      }
      if ('caches' in window) {
        const keys = await window.caches.keys();
        for (const key of keys) {
          if (key.includes('workbox') || key.includes('precache') || key.includes('biddalok')) {
            await window.caches.delete(key).catch(() => {});
          }
        }
      }
    } catch {
      // ignore SW cache cleanup errors
    }
  }

  if (options?.reloadPage && typeof window !== 'undefined') {
    window.location.reload();
  }

  return { updatedStudents, fixedDefaultCategories };
}
