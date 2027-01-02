import { isDesktopApp } from './sqliteBridge';
import {
  db as dexieDb,
  normalizeExamResultForDexie,
  normalizeStudentForDexie,
  queryStudentsIndexed,
} from '../db/database';
import { assertPermission, AuthorizationError, isSecurityBypassEnabled } from '../security/guard';
import { hasRolePermission, Permission } from '../security/permissions';
import { useAuthStore } from './useAuthStore';
import { resolveCanonicalDomainSpec } from './domainRegistry';

const hasIndexedDbRuntime = (): boolean => typeof indexedDB !== 'undefined';

const PUBLIC_BRANDING_SETTING_KEYS = new Set([
  'institution',
  'whiteLabel',
  'language',
  'theme',
  'onboardingState',
  'fontSettings',
  'systemFontSettings',
  'uiPreferences',
]);

const NON_ADMIN_READABLE_SETTING_KEYS = new Set([
  ...PUBLIC_BRANDING_SETTING_KEYS,
  'authorityLogos',
  'academicSettings',
  'academicClasses',
  'academicGroups',
  'academicSections',
  'academicSessions',
  'admissionYears',
  'curriculums',
  'activeCurriculumId',
  'masterSubjects',
  'curriculumMappings',
  'examTerms',
  'gradingRules',
  'examRankingPolicy',
  'examResultTombstones',
  'idCardSettings',
  'studentIdCardSettings',
  'websiteConfig',
  'masterData',
]);

const SENSITIVE_STAFF_FIELDS = [
  'bankAccount',
  'bankName',
  'routingNo',
  'nid',
  'basicSalary',
  'grossSalary',
  'netSalary',
  'payCode',
  'mobile',
  'email',
  'salary',
] as const;

function redactStaffRecord(row: Record<string, any>): Record<string, any> {
  if (!row || typeof row !== 'object') return row;
  const copy = { ...row };
  for (const field of SENSITIVE_STAFF_FIELDS) {
    if (field in copy) {
      delete copy[field];
    }
  }
  return copy;
}

function resolveDexieTableName(domain: string): string {
  const spec = resolveCanonicalDomainSpec(domain);
  return spec ? spec.dexieTable : domain;
}

function getDexieTableOrThrow(domain: string) {
  const tableName = resolveDexieTableName(domain);
  const table = (dexieDb as any)[tableName];
  if (!table || typeof table.toArray !== 'function') {
    throw new Error(`Unsupported or unregistered domain in Browser/PWA adapter: ${domain}`);
  }
  return { table, tableName };
}

function normalizeRecordForDomain(domain: string, item: any): any {
  const spec = resolveCanonicalDomainSpec(domain);
  const canonical = spec ? spec.domain : domain;
  if (canonical === 'students') return normalizeStudentForDexie(item);
  if (canonical === 'examResults') return normalizeExamResultForDexie(item);
  return item;
}

function getBrowserMutationPermission(action: string, domain: string): Permission | null {
  const spec = resolveCanonicalDomainSpec(domain);
  const canonical = spec ? spec.domain : domain;

  if (canonical === 'students') {
    if (action === 'delete' || action === 'bulkDelete') return 'students:delete';
    if (action === 'insert') return 'students:create';
    if (action === 'insertOrReplace' || action === 'bulkInsertOrReplace' || action === 'replaceAll') {
      return 'students:edit';
    }
  }
  if (canonical === 'staff') {
    if (
      action === 'insertOrReplace' ||
      action === 'bulkInsertOrReplace' ||
      action === 'replaceAll' ||
      action === 'delete' ||
      action === 'bulkDelete'
    ) {
      return 'hr:manage_staff';
    }
  }
  if (canonical === 'examResults') {
    if (
      action === 'insertOrReplace' ||
      action === 'bulkInsertOrReplace' ||
      action === 'replaceAll' ||
      action === 'delete' ||
      action === 'bulkDelete'
    ) {
      return 'examination:marks_entry';
    }
  }

  if (spec) {
    if (action === 'delete' || action === 'bulkDelete') return spec.deletePermission;
    if (
      action === 'insert' ||
      action === 'insertOrReplace' ||
      action === 'bulkInsertOrReplace' ||
      action === 'replaceAll'
    ) {
      return spec.writePermission;
    }
  }

  return null;
}

async function assertStudentWritePermission(action: string, payload: any): Promise<void> {
  if (isSecurityBypassEnabled()) return;
  if (action === 'delete' || action === 'bulkDelete') {
    assertPermission('students:delete', `Browser DB ${action} on students`);
    return;
  }
  if (action === 'insert') {
    assertPermission('students:create', `Browser DB insert on students`);
    return;
  }
  if (action === 'insertOrReplace') {
    const id = payload?.id;
    let exists = false;
    if (id && hasIndexedDbRuntime()) {
      try {
        exists = Boolean(await dexieDb.students.get(id));
      } catch {
        exists = false;
      }
    }
    assertPermission(exists ? 'students:edit' : 'students:create', `Browser DB ${action} on students`);
    return;
  }
  if (action === 'bulkInsertOrReplace' || action === 'replaceAll') {
    const items = Array.isArray(payload) ? payload : (payload?.items || []);
    let hasNew = false;
    let hasExisting = false;
    if (hasIndexedDbRuntime()) {
      for (const item of items) {
        if (!item?.id) {
          hasNew = true;
          continue;
        }
        try {
          const existing = await dexieDb.students.get(item.id);
          if (existing) hasExisting = true;
          else hasNew = true;
        } catch {
          hasNew = true;
        }
      }
    } else {
      hasNew = true;
    }
    if (hasNew) assertPermission('students:create', `Browser DB ${action} (create) on students`);
    if (hasExisting) assertPermission('students:edit', `Browser DB ${action} (edit) on students`);
  }
}

async function assertExamResultMutationAllowed(action: string, payload: any): Promise<void> {
  if (isSecurityBypassEnabled()) return;
  assertPermission('examination:marks_entry', `Browser DB ${action} on examResults`);

  const authState = useAuthStore.getState();
  if (authState.activeRole === 'super_admin') {
    return;
  }

  const affectedExamIds = new Set<string>();
  let hasUnresolvedExamId = false;

  if (action === 'insertOrReplace') {
    if (payload?.examId) affectedExamIds.add(String(payload.examId));
    else hasUnresolvedExamId = true;
  } else if (action === 'bulkInsertOrReplace' || action === 'replaceAll') {
    const items = Array.isArray(payload) ? payload : (payload?.items || []);
    for (const item of items) {
      if (item?.examId) affectedExamIds.add(String(item.examId));
      else hasUnresolvedExamId = true;
    }
  } else if (action === 'delete') {
    const id = typeof payload === 'string' ? payload : (payload?.id || '');
    if (id && hasIndexedDbRuntime()) {
      const existing = await dexieDb.examResults.get(id);
      if (existing) {
        if (existing.examId) affectedExamIds.add(String(existing.examId));
        else hasUnresolvedExamId = true;
      }
    }
  } else if (action === 'bulkDelete') {
    const ids = Array.isArray(payload) ? payload : (payload?.ids || []);
    if (ids.length > 0 && hasIndexedDbRuntime()) {
      const existingRows = await dexieDb.examResults.bulkGet(ids);
      for (const existing of existingRows) {
        if (existing) {
          if (existing.examId) affectedExamIds.add(String(existing.examId));
          else hasUnresolvedExamId = true;
        }
      }
    }
  }

  if (hasUnresolvedExamId) {
    throw new AuthorizationError(
      'FORBIDDEN',
      'Access denied: Exam status could not be verified for this result mutation.',
      'examination:marks_entry'
    );
  }

  if (affectedExamIds.size === 0) {
    return;
  }

  const termMap = new Map<string, { status?: string }>();
  try {
    const { useAppStore } = await import('./useAppStore');
    const storeTerms = useAppStore.getState().examTerms || [];
    for (const t of storeTerms) {
      if (t?.id) termMap.set(String(t.id), t);
    }
  } catch {
    // ignore circular import fallback
  }

  if (hasIndexedDbRuntime()) {
    try {
      const dbTerms = (dexieDb as any).examTerms ? await (dexieDb as any).examTerms.toArray() : [];
      for (const t of dbTerms) {
        if (t?.id && !termMap.has(String(t.id))) {
          termMap.set(String(t.id), t);
        }
      }
    } catch {
      // ignore if examTerms table unavailable in pure-Node
    }
  }

  const protectedStatuses = new Set(['published', 'approved', 'locked']);
  for (const examId of affectedExamIds) {
    const term = termMap.get(examId);
    const status = String(term?.status || '').toLowerCase().trim();
    if (!term || !status || protectedStatuses.has(status)) {
      throw new AuthorizationError(
        'FORBIDDEN',
        `Access denied: Only super_admin may modify or delete results for published, approved, locked, or unverified exam (${examId}).`,
        'examination:marks_entry'
      );
    }
  }
}

async function assertBrowserMutationAllowed(action: string, domain: string, payload: any): Promise<void> {
  const spec = resolveCanonicalDomainSpec(domain);
  const canonical = spec ? spec.domain : domain;

  if (canonical === 'students') {
    await assertStudentWritePermission(action, payload);
    return;
  }
  if (canonical === 'examResults') {
    await assertExamResultMutationAllowed(action, payload);
    return;
  }
  const requiredPerm = getBrowserMutationPermission(action, domain);
  if (requiredPerm) {
    assertPermission(requiredPerm, `Browser DB ${action} on ${domain}`);
  }
}

function assertBrowserReadAllowed(domain: string): { isAuthenticated: boolean; role: string | null } {
  if (isSecurityBypassEnabled()) {
    return { isAuthenticated: true, role: 'super_admin' };
  }

  const authState = useAuthStore.getState();
  const isAuth =
    Boolean(authState.isAuthenticated) &&
    Boolean(authState.activeRole) &&
    authState.currentUser?.isActive !== false &&
    (!authState.sessionExpiresAt || Date.now() <= authState.sessionExpiresAt);

  if (!isAuth) {
    if (domain === 'system_settings') {
      return { isAuthenticated: false, role: null };
    }
    throw new AuthorizationError(
      'UNAUTHENTICATED',
      `Access denied: Authentication required to read ${domain}.`,
      'view:dashboard'
    );
  }

  const spec = resolveCanonicalDomainSpec(domain);
  if (spec?.readPermission) {
    assertPermission(spec.readPermission, `Browser DB read on ${domain}`);
  }

  return { isAuthenticated: true, role: authState.activeRole };
}

// Pure-Node (no indexedDB AND no localStorage) fallback ONLY for unit tests running without browser APIs.
const pureNodeMemorySettings = new Map<string, string>();

function isMissingIndexedDbApiError(err: unknown): boolean {
  const msg = String((err as any)?.message || '') + ' ' + String((err as any)?.inner?.message || '');
  return (
    (err as any)?.name === 'MissingAPIError' ||
    msg.includes('MissingAPIError') ||
    msg.includes('IndexedDB API missing')
  );
}

async function readAllBrowserSystemSettings(): Promise<Array<{ key: string; value: string }>> {
  if (hasIndexedDbRuntime()) {
    try {
      const dexieRows = await dexieDb.systemSettings.toArray();
      return dexieRows
        .filter((row) => row && typeof row.key === 'string')
        .map((row) => ({ key: row.key, value: row.value }));
    } catch (err) {
      if (!isMissingIndexedDbApiError(err)) throw err;
    }
  }

  if (typeof localStorage !== 'undefined' && typeof localStorage.length === 'number') {
    const all: Array<{ key: string; value: string }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const lsKey = localStorage.key(i);
      if (lsKey && lsKey.startsWith('biddalok_setting_')) {
        const rawKey = lsKey.replace('biddalok_setting_', '');
        const val = localStorage.getItem(lsKey);
        if (val !== null) {
          all.push({ key: rawKey, value: val });
        }
      }
    }
    return all;
  }

  const all: Array<{ key: string; value: string }> = [];
  pureNodeMemorySettings.forEach((value, key) => all.push({ key, value }));
  return all;
}

async function writeBrowserSystemSetting(key: string, value: unknown): Promise<{ success: true }> {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) {
    throw new Error('System setting key is required.');
  }
  const valStr = typeof value === 'string' ? value : JSON.stringify(value);

  if (hasIndexedDbRuntime()) {
    try {
      const updatedAt = new Date().toISOString();
      await dexieDb.systemSettings.put({ key: cleanKey, value: valStr, updatedAt });
      const verified = await dexieDb.systemSettings.get(cleanKey);
      if (!verified || verified.value !== valStr) {
        throw new Error(`Durable settings read-back verification failed for key: ${cleanKey}`);
      }
      return { success: true };
    } catch (err) {
      if (!isMissingIndexedDbApiError(err)) throw err;
    }
  }

  if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
    localStorage.setItem(`biddalok_setting_${cleanKey}`, valStr);
    return { success: true };
  }

  pureNodeMemorySettings.set(cleanKey, valStr);
  return { success: true };
}

export const executeCommand = async <T = any>(action: string, domain: string, payload: any = {}): Promise<T> => {
  // MASTER RULE A: Strict Runtime Isolation.
  // When running on Desktop (Electron), SQLite IPC is the ONLY authoritative engine.
  // If desktopApi.db.invoke is missing/unavailable, FAIL SAFELY — NEVER silently switch to IndexedDB/Dexie!
  if (isDesktopApp()) {
    const invoke = (window as any).desktopApi?.db?.invoke;
    if (typeof invoke !== 'function') {
      throw new Error(
        `Desktop SQLite IPC service is unavailable for ${action} on ${domain}. Refusing silent fallback to IndexedDB.`
      );
    }
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('sessionToken') || '' : '';
    const result = await invoke(action, domain, payload, token);
    if (!result || !result.success) {
      throw new Error(result?.error || `SQLite command ${action} on ${domain} failed.`);
    }
    return (result.data !== undefined ? result.data : result) as T;
  }

  // Browser/PWA Authoritative Adapter (Dexie)
  const isMutation =
    action === 'insert' ||
    action === 'insertOrReplace' ||
    action === 'bulkInsertOrReplace' ||
    action === 'replaceAll' ||
    action === 'delete' ||
    action === 'bulkDelete';

  if (isMutation) {
    await assertBrowserMutationAllowed(action, domain, payload);
  }

  if (action === 'getOutboxPending') {
    if (!hasIndexedDbRuntime()) return [] as unknown as T;
    const rows = await dexieDb.syncQueue.where('status').equals('pending').toArray().catch(() => []);
    return rows as unknown as T;
  }

  if (action === 'markOutboxSynced') {
    const opIds: string[] = Array.isArray(payload?.operationIds) ? payload.operationIds : [];
    if (hasIndexedDbRuntime() && opIds.length > 0) {
      await dexieDb.syncQueue.bulkDelete(opIds).catch(() => {});
    }
    return { success: true } as unknown as T;
  }

  if (action === 'getPendingSyncCount') {
    if (!hasIndexedDbRuntime()) return { count: 0 } as unknown as T;
    const count = await dexieDb.syncQueue.where('status').equals('pending').count().catch(() => 0);
    return { count } as unknown as T;
  }

  if (action === 'queryStudents') {
    assertBrowserReadAllowed('students');
    const allFiltered = await queryStudentsIndexed(payload.filters);
    const total = allFiltered.length;
    let limit = payload.limit || 50;
    if (limit === -1) limit = total;
    const paginated = allFiltered.slice(payload.offset || 0, (payload.offset || 0) + limit);
    return { data: paginated, total } as unknown as T;
  }

  if (action === 'getAll') {
    const readCtx = assertBrowserReadAllowed(domain);
    if (domain === 'system_settings') {
      const allSettings = await readAllBrowserSystemSettings();
      if (!readCtx.isAuthenticated) {
        const allowOnboardingDraft = !useAuthStore.getState().isOnboarded;
        return allSettings.filter(
          (row) =>
            PUBLIC_BRANDING_SETTING_KEYS.has(row.key) ||
            (allowOnboardingDraft && row.key === 'onboardingDraft')
        ) as unknown as T;
      }
      if (readCtx.role !== 'super_admin' && readCtx.role !== 'admin') {
        return allSettings.filter((row) => NON_ADMIN_READABLE_SETTING_KEYS.has(row.key)) as unknown as T;
      }
      return allSettings as unknown as T;
    }

    const { table, tableName } = getDexieTableOrThrow(domain);
    const rows = await table.toArray();
    if (tableName === 'staff' && readCtx.role && !hasRolePermission(readCtx.role as any, 'view:hr')) {
      return rows.map((r: any) => redactStaffRecord(r)) as unknown as T;
    }
    return rows as T;
  }

  if (action === 'getById') {
    const readCtx = assertBrowserReadAllowed(domain);
    const id = typeof payload === 'string' ? payload : (payload?.id || '');
    if (!id) return null as unknown as T;
    if (domain === 'system_settings') {
      const allSettings = await readAllBrowserSystemSettings();
      const found = allSettings.find((r) => r.key === id) || null;
      return found as unknown as T;
    }
    const { table, tableName } = getDexieTableOrThrow(domain);
    const row = (await table.get(id)) || null;
    if (row && tableName === 'staff' && readCtx.role && !hasRolePermission(readCtx.role as any, 'view:hr')) {
      return redactStaffRecord(row) as unknown as T;
    }
    return row as T;
  }

  if (action === 'insert' || action === 'insertOrReplace') {
    if (domain === 'system_settings') {
      return (await writeBrowserSystemSetting(payload?.key, payload?.value)) as unknown as T;
    }
    const { table } = getDexieTableOrThrow(domain);
    await table.put(normalizeRecordForDomain(domain, payload));
    return { success: true } as unknown as T;
  }

  if (action === 'bulkInsertOrReplace') {
    const items = Array.isArray(payload) ? payload : (payload.items || []);
    if (domain === 'system_settings') {
      for (const item of items) {
        if (item && item.key) {
          await writeBrowserSystemSetting(item.key, item.value);
        }
      }
      return { success: true, count: items.length } as unknown as T;
    }
    const { table } = getDexieTableOrThrow(domain);
    if (items.length > 0) {
      await table.bulkPut(items.map((item: any) => normalizeRecordForDomain(domain, item)));
    }
    return { success: true, count: items.length } as unknown as T;
  }

  if (action === 'replaceAll') {
    const items = Array.isArray(payload) ? payload : (payload.items || []);
    const { table } = getDexieTableOrThrow(domain);
    await dexieDb.transaction('rw', table, async () => {
      await table.clear();
      if (items.length > 0) {
        await table.bulkPut(items.map((item: any) => normalizeRecordForDomain(domain, item)));
      }
    });
    return { success: true, count: items.length } as unknown as T;
  }

  const deleteDexieStudentsFieldsInCurrentScope = async (rawIds: string[]) => {
    const cleanIds = Array.from(new Set((rawIds || []).filter((x) => typeof x === 'string' && x.trim().length > 0)));
    if (cleanIds.length === 0) return;
    const idSet = new Set(cleanIds);

    await dexieDb.admissionConversions.where('studentId').anyOf(cleanIds).delete();
    const linkedApps = await dexieDb.admissionApplications
      .filter((app) => Boolean(app?.finalStudentId && idSet.has(app.finalStudentId)))
      .toArray();
    if (linkedApps.length > 0) {
      await dexieDb.admissionApplications.bulkPut(
        linkedApps.map((app) => ({
          ...app,
          finalStudentId: undefined,
          finalEnrollmentId: undefined,
        }))
      );
    }
    const linkedEntries = await dexieDb.admissionTestEntries
      .filter((ent) => Boolean(ent && (idSet.has(ent.applicantId) || idSet.has(ent.applicationId))))
      .toArray();
    if (linkedEntries.length > 0) {
      await dexieDb.admissionTestEntries.bulkDelete(linkedEntries.map((e) => e.id));
    }
    await dexieDb.ccaClubMembers.where('studentId').anyOf(cleanIds).delete();
    await dexieDb.ccaEventParticipants.where('studentId').anyOf(cleanIds).delete();
    await dexieDb.ccaTeamEntries.where('captainStudentId').anyOf(cleanIds).delete();
    const linkedAssemblies = await dexieDb.ccaDailyAssemblyLogs
      .filter(
        (log) =>
          Boolean(
            log && (idSet.has(log.scriptureReaderStudentId) || idSet.has(log.oathReaderStudentId))
          )
      )
      .toArray();
    if (linkedAssemblies.length > 0) {
      await dexieDb.ccaDailyAssemblyLogs.bulkDelete(linkedAssemblies.map((l) => l.id));
    }
    await dexieDb.studentDocumentVerifications.where('studentId').anyOf(cleanIds).delete();
    await dexieDb.enrollments.where('studentId').anyOf(cleanIds).delete();
    await dexieDb.students.bulkDelete(cleanIds);
  };

  const deleteDexieStudentsWithDependencies = async (rawIds: string[]) => {
    const depTables = [
      dexieDb.students,
      dexieDb.enrollments,
      dexieDb.admissionConversions,
      dexieDb.admissionApplications,
      dexieDb.admissionTestEntries,
      dexieDb.ccaClubMembers,
      dexieDb.ccaEventParticipants,
      dexieDb.ccaTeamEntries,
      dexieDb.ccaDailyAssemblyLogs,
      dexieDb.studentDocumentVerifications,
    ];
    await dexieDb.transaction('rw', depTables, async () => {
      await deleteDexieStudentsFieldsInCurrentScope(rawIds);
    });
  };

  if (action === 'delete') {
    const id = typeof payload === 'string' ? payload : (payload.id || '');
    if (id) {
      if (domain === 'system_settings') {
        if (hasIndexedDbRuntime()) {
          try {
            await dexieDb.systemSettings.delete(id);
          } catch (err) {
            if (!isMissingIndexedDbApiError(err)) throw err;
          }
        }
        if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
          try {
            localStorage.removeItem(`biddalok_setting_${id}`);
          } catch {
            // ignore
          }
        }
        pureNodeMemorySettings.delete(id);
        return { success: true } as unknown as T;
      }
      const { table } = getDexieTableOrThrow(domain);
      if (domain === 'students') {
        await deleteDexieStudentsWithDependencies([id]);
      } else {
        await table.delete(id);
      }
    }
    return { success: true } as unknown as T;
  }

  if (action === 'bulkDelete') {
    const ids = Array.isArray(payload) ? payload : (payload.ids || []);
    if (ids.length > 0) {
      const { table } = getDexieTableOrThrow(domain);
      if (domain === 'students') {
        await deleteDexieStudentsWithDependencies(ids);
      } else {
        await table.bulkDelete(ids);
      }
    }
    return { success: true, count: ids.length } as unknown as T;
  }

  if (action === 'transaction') {
    const operations: Array<{
      type: 'put' | 'bulkPut' | 'replaceAll' | 'delete' | 'bulkDelete';
      domain: string;
      payload?: any;
      id?: string;
      ids?: string[];
    }> = Array.isArray(payload?.operations) ? payload.operations : [];
    const preconditions: Array<{
      domain: string;
      id: string;
      expectedJson: string | null;
    }> = Array.isArray(payload?.preconditions) ? payload.preconditions : [];

    if (operations.length === 0 && preconditions.length === 0) {
      return { success: true, count: 0 } as unknown as T;
    }

    // Pre-validate RBAC for every operation BEFORE opening transaction
    for (const op of operations) {
      const mappedAction =
        op.type === 'put'
          ? 'insertOrReplace'
          : op.type === 'bulkPut'
            ? 'bulkInsertOrReplace'
            : op.type;
      await assertBrowserMutationAllowed(
        mappedAction,
        op.domain,
        op.type === 'delete' ? { id: op.id } : op.type === 'bulkDelete' ? { ids: op.ids } : op.payload
      );
    }

    const deletesStudentsInTx = operations.some(
      (op) => op.domain === 'students' && (op.type === 'delete' || op.type === 'bulkDelete')
    );

    const tables = Array.from(
      new Set([
        ...operations.map((op) =>
          op.domain === 'system_settings' ? dexieDb.systemSettings : getDexieTableOrThrow(op.domain).table
        ),
        ...preconditions.map((pre) =>
          pre.domain === 'system_settings' ? dexieDb.systemSettings : getDexieTableOrThrow(pre.domain).table
        ),
        ...(deletesStudentsInTx
          ? [
              dexieDb.students,
              dexieDb.enrollments,
              dexieDb.admissionConversions,
              dexieDb.admissionApplications,
              dexieDb.admissionTestEntries,
              dexieDb.ccaClubMembers,
              dexieDb.ccaEventParticipants,
              dexieDb.ccaTeamEntries,
              dexieDb.ccaDailyAssemblyLogs,
              dexieDb.studentDocumentVerifications,
            ]
          : []),
      ])
    );

    await dexieDb.transaction('rw', tables, async () => {
      // Authoritative OCC conflict detection BEFORE applying any mutation
      for (const pre of preconditions) {
        const currentRow =
          pre.domain === 'system_settings'
            ? await dexieDb.systemSettings.get(pre.id)
            : await getDexieTableOrThrow(pre.domain).table.get(pre.id);
        const currentJson = currentRow !== undefined && currentRow !== null ? JSON.stringify(currentRow) : null;
        if (currentJson !== pre.expectedJson) {
          throw new Error(
            `CONFLICT: Concurrent modification detected on ${pre.domain}:${pre.id}. Transaction aborted to prevent lost update.`
          );
        }
      }

      for (const op of operations) {
        if (op.domain === 'system_settings') {
          if (op.type === 'put' && op.payload?.key) {
            const valStr = typeof op.payload.value === 'string' ? op.payload.value : JSON.stringify(op.payload.value);
            await dexieDb.systemSettings.put({
              key: op.payload.key,
              value: valStr,
              updatedAt: new Date().toISOString(),
            });
          } else if (op.type === 'delete' && op.id) {
            await dexieDb.systemSettings.delete(op.id);
          }
          continue;
        }
        const { table } = getDexieTableOrThrow(op.domain);
        if (op.type === 'put') {
          await table.put(normalizeRecordForDomain(op.domain, op.payload));
        } else if (op.type === 'bulkPut' && Array.isArray(op.payload) && op.payload.length > 0) {
          await table.bulkPut(op.payload.map((item: any) => normalizeRecordForDomain(op.domain, item)));
        } else if (op.type === 'replaceAll' && Array.isArray(op.payload)) {
          await table.clear();
          if (op.payload.length > 0) {
            await table.bulkPut(op.payload.map((item: any) => normalizeRecordForDomain(op.domain, item)));
          }
        } else if (op.type === 'delete' && op.id) {
          if (op.domain === 'students') {
            await deleteDexieStudentsFieldsInCurrentScope([op.id]);
          } else {
            await table.delete(op.id);
          }
        } else if (op.type === 'bulkDelete' && Array.isArray(op.ids) && op.ids.length > 0) {
          if (op.domain === 'students') {
            await deleteDexieStudentsFieldsInCurrentScope(op.ids);
          } else {
            await table.bulkDelete(op.ids);
          }
        }
      }
    });

    return { success: true, count: operations.length } as unknown as T;
  }

  throw new Error('Unsupported command in browser adapter: ' + action);
};
