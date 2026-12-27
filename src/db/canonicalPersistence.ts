import { DatabaseProvider } from './DatabaseProvider';
import {
  clearAllDexieTables,
  clearCurriculumMappingTombstones,
  clearExamResultTombstones,
  getCurriculumMappingTombstones,
  getExamResultTombstones,
  readLocalCurriculumTombstonesSync,
  readLocalExamResultTombstonesSync,
  recordCurriculumMappingTombstones,
  recordExamResultTombstones,
} from './database';
import {
  DesignationRecruitmentSubjectMapping,
  ExamResult,
  InstitutionDesignationActivation,
  InstitutionSubjectActivation,
  PolicyRegulation,
  StaffDesignationItem,
} from '../types';
import { isDesktopApp } from '../store/sqliteBridge';

export {
  getExamResultTombstones,
  getCurriculumMappingTombstones,
  clearCurriculumMappingTombstones,
  readLocalCurriculumTombstonesSync,
  readLocalExamResultTombstonesSync,
};

export async function clearAuthoritativeLocalCacheOnReset(): Promise<void> {
  if (!isDesktopApp()) {
    await clearAllDexieTables();
  }
}

// Serialized write queue for examResults so rapid autosaves, subject switches, and deletions
// execute strictly in order without out-of-order stale overwrites.
let examResultWriteQueue: Promise<void> = Promise.resolve();

function enqueueExamResultWrite(op: () => Promise<void>): Promise<void> {
  const next = examResultWriteQueue.then(op, op);
  examResultWriteQueue = next.catch(() => {});
  return next;
}

/**
 * Single-authority examResults upsert via DatabaseProvider.
 * - Desktop: SQLite only (never mirrors to Dexie).
 * - Browser/PWA: Dexie via commandBridge (enforces RBAC & published-exam lock).
 */
export async function persistExamResults(
  results: ExamResult[],
  options?: { throwOnError?: boolean }
): Promise<void> {
  if (!results || results.length === 0) return;

  return enqueueExamResultWrite(async () => {
    const desktop = isDesktopApp();
    const reenteredIds = results.map((r) => r.id).filter(Boolean);
    if (reenteredIds.length > 0) {
      await clearExamResultTombstones(reenteredIds).catch((err) => {
        if (options?.throwOnError && (desktop || typeof indexedDB !== 'undefined')) throw err;
      });
    }

    try {
      await DatabaseProvider.bulkInsertOrReplace('examResults', results);
    } catch (err) {
      console.warn('[CanonicalPersistence] Failed to persist examResults:', err);
      if (options?.throwOnError && (desktop || typeof indexedDB !== 'undefined')) throw err;
    }
  });
}

/**
 * Single-authority examResults deletion via DatabaseProvider.
 * Authoritative deletion executes BEFORE recording tombstones so failed/unauthorized deletes
 * never poison tombstones or leave diverged state.
 */
export async function deleteExamResults(
  ids: string[],
  options?: { throwOnError?: boolean }
): Promise<void> {
  if (!ids || ids.length === 0) return;
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) return;

  return enqueueExamResultWrite(async () => {
    const desktop = isDesktopApp();
    try {
      await DatabaseProvider.bulkDelete('examResults', uniqueIds);
    } catch (err) {
      console.warn('[CanonicalPersistence] Failed to delete examResults:', err);
      if (options?.throwOnError && (desktop || typeof indexedDB !== 'undefined')) throw err;
      return;
    }

    await recordExamResultTombstones(uniqueIds).catch((err) => {
      if (options?.throwOnError && (desktop || typeof indexedDB !== 'undefined')) throw err;
    });
  });
}

/**
 * Single-authority curriculumMapping deletion with durable tombstone recording.
 */
export async function deleteCurriculumMapping(id: string, canonicalKey?: string): Promise<void> {
  const keys = [id, canonicalKey].filter((k): k is string => Boolean(k && k.trim()));
  await DatabaseProvider.delete('curriculumMappings', id);
  if (keys.length > 0) {
    await recordCurriculumMappingTombstones(keys);
  }
}

/**
 * Single-authority atomic persistence for education policy master catalogs.
 */
export async function persistEducationPolicyMaster(params: {
  policies: PolicyRegulation[];
  profiles: any[];
  designations: StaffDesignationItem[];
  mappings: DesignationRecruitmentSubjectMapping[];
}): Promise<void> {
  const ops: Array<{ type: 'bulkPut'; domain: string; payload: any[] }> = [];
  if (params.policies.length > 0) {
    ops.push({ type: 'bulkPut', domain: 'policyRegulations', payload: params.policies });
  }
  if (params.profiles.length > 0) {
    ops.push({ type: 'bulkPut', domain: 'institutionProfileMaster', payload: params.profiles });
  }
  if (params.designations.length > 0) {
    ops.push({ type: 'bulkPut', domain: 'designationMaster', payload: params.designations });
  }
  if (params.mappings.length > 0) {
    ops.push({ type: 'bulkPut', domain: 'designationSubjectMappings', payload: params.mappings });
  }
  if (ops.length > 0) {
    await DatabaseProvider.transaction(ops);
  }
}

/**
 * Single-authority atomic persistence for institution designation/subject activations.
 */
export async function persistInstitutionActivations(params: {
  institutionId: string;
  designationActivations: InstitutionDesignationActivation[];
  subjectActivations: InstitutionSubjectActivation[];
}): Promise<void> {
  const [existingDes, existingSub] = await Promise.all([
    DatabaseProvider.getAll<InstitutionDesignationActivation>('institutionDesignationActivations').catch(() => []),
    DatabaseProvider.getAll<InstitutionSubjectActivation>('institutionSubjectActivations').catch(() => []),
  ]);
  const delDesIds = existingDes.filter((d) => d.institutionId === params.institutionId).map((d) => d.id);
  const delSubIds = existingSub.filter((s) => s.institutionId === params.institutionId).map((s) => s.id);

  const ops: any[] = [];
  if (delDesIds.length > 0) {
    ops.push({ type: 'bulkDelete', domain: 'institutionDesignationActivations', ids: delDesIds });
  }
  if (delSubIds.length > 0) {
    ops.push({ type: 'bulkDelete', domain: 'institutionSubjectActivations', ids: delSubIds });
  }
  if (params.designationActivations.length > 0) {
    ops.push({ type: 'bulkPut', domain: 'institutionDesignationActivations', payload: params.designationActivations });
  }
  if (params.subjectActivations.length > 0) {
    ops.push({ type: 'bulkPut', domain: 'institutionSubjectActivations', payload: params.subjectActivations });
  }
  if (ops.length > 0) {
    await DatabaseProvider.transaction(ops);
  }
}
