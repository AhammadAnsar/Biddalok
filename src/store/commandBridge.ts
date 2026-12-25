import { isDesktopApp } from './sqliteBridge';
import { db as dexieDb, queryStudentsIndexed } from '../db/database';
import { assertPermission } from '../security/guard';
import { Permission } from '../security/permissions';

const hasIndexedDbRuntime = (): boolean => typeof indexedDB !== 'undefined';

function getBrowserMutationPermission(action: string, domain: string): Permission | null {
  if (domain === 'students') {
    if (action === 'delete' || action === 'bulkDelete') return 'students:delete';
    if (action === 'insertOrReplace' || action === 'bulkInsertOrReplace') return 'students:edit';
  }
  if (domain === 'staff') {
    if (
      action === 'insertOrReplace' ||
      action === 'bulkInsertOrReplace' ||
      action === 'delete' ||
      action === 'bulkDelete'
    ) {
      return 'hr:manage_staff';
    }
  }
  if (domain === 'examResults') {
    if (
      action === 'insertOrReplace' ||
      action === 'bulkInsertOrReplace' ||
      action === 'delete' ||
      action === 'bulkDelete'
    ) {
      return 'examination:marks_entry';
    }
  }
  return null;
}

// Pure-Node (no indexedDB AND no localStorage) fallback ONLY for unit tests running without browser APIs.
// Whenever indexedDB or localStorage exists, durable writes are strictly required and quota/write errors ALWAYS throw.
const pureNodeMemorySettings = new Map<string, string>();

function isMissingIndexedDbApiError(err: unknown): boolean {
  const msg = String((err as any)?.message || '') + ' ' + String((err as any)?.inner?.message || '');
  return (err as any)?.name === 'MissingAPIError' || msg.includes('MissingAPIError') || msg.includes('IndexedDB API missing');
}

async function readAllBrowserSystemSettings(): Promise<Array<{ key: string; value: string }>> {
  if (hasIndexedDbRuntime()) {
    try {
      const dexieRows = await dexieDb.systemSettings.toArray();
      const map = new Map<string, string>();
      for (const row of dexieRows) {
        if (row && typeof row.key === 'string') {
          map.set(row.key, row.value);
        }
      }

      // Backfill any legacy localStorage keys not yet present in canonical Dexie table
      const legacyToMigrate: Array<{ key: string; value: string; updatedAt: string }> = [];
      if (typeof localStorage !== 'undefined' && typeof localStorage.length === 'number') {
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const lsKey = localStorage.key(i);
            if (lsKey && lsKey.startsWith('biddalok_setting_')) {
              const rawKey = lsKey.replace('biddalok_setting_', '');
              if (!map.has(rawKey)) {
                const val = localStorage.getItem(lsKey);
                if (val !== null) {
                  map.set(rawKey, val);
                  legacyToMigrate.push({
                    key: rawKey,
                    value: val,
                    updatedAt: new Date().toISOString(),
                  });
                }
              }
            }
          }
        } catch {
          // Ignore localStorage read errors when Dexie is already authoritative
        }
      }

      if (legacyToMigrate.length > 0) {
        try {
          await dexieDb.systemSettings.bulkPut(legacyToMigrate);
        } catch {
          // Non-fatal during read backfill
        }
      }

      const all: Array<{ key: string; value: string }> = [];
      map.forEach((value, key) => all.push({ key, value }));
      return all;
    } catch (err) {
      if (!isMissingIndexedDbApiError(err)) throw err;
    }
  }

  // Fallback only when IndexedDB API is absent in Node unit test runner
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
      // Durable read-back verification before claiming success
      const verified = await dexieDb.systemSettings.get(cleanKey);
      if (!verified || verified.value !== valStr) {
        throw new Error(`Durable settings read-back verification failed for key: ${cleanKey}`);
      }
      return { success: true };
    } catch (err) {
      if (!isMissingIndexedDbApiError(err)) throw err;
    }
  }

  // When localStorage exists (e.g. Node test with mocked localStorage), fail loudly if setItem throws (e.g. QuotaExceededError)
  if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
    localStorage.setItem(`biddalok_setting_${cleanKey}`, valStr);
    return { success: true };
  }

  // Pure Node test runner without indexedDB or localStorage
  pureNodeMemorySettings.set(cleanKey, valStr);
  return { success: true };
}

export const executeCommand = async <T = any>(action: string, domain: string, payload: any = {}): Promise<T> => {
  if (isDesktopApp() && (window as any).desktopApi?.db?.invoke) {
    const token = localStorage.getItem('sessionToken') || '';
    const result = await (window as any).desktopApi.db.invoke(action, domain, payload, token);
    if (!result.success) throw new Error(result.error);
    return result.data !== undefined ? result.data : result;
  }

  // Browser/PWA Authoritative Adapter (Dexie)
  const requiredPerm = getBrowserMutationPermission(action, domain);
  if (requiredPerm) {
    assertPermission(requiredPerm, `Browser DB ${action} on ${domain}`);
  }

  if (action === 'queryStudents') {
    const allFiltered = await queryStudentsIndexed(payload.filters);
    const total = allFiltered.length;
    let limit = payload.limit || 50;
    if (limit === -1) limit = total;
    const paginated = allFiltered.slice(payload.offset || 0, (payload.offset || 0) + limit);
    return { data: paginated, total } as unknown as T;
  }

  if (action === 'getAll') {
    if (domain === 'system_settings') {
      return (await readAllBrowserSystemSettings()) as unknown as T;
    }
    return (await (dexieDb as any)[domain].toArray()) as T;
  }

  if (action === 'insertOrReplace') {
    if (domain === 'system_settings') {
      return (await writeBrowserSystemSetting(payload?.key, payload?.value)) as unknown as T;
    }
    await (dexieDb as any)[domain].put(payload);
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
    if (items.length > 0) {
      await (dexieDb as any)[domain].bulkPut(items);
    }
    return { success: true, count: items.length } as unknown as T;
  }

  if (action === 'delete') {
    const id = typeof payload === 'string' ? payload : (payload.id || '');
    if (id) {
      await (dexieDb as any)[domain].delete(id);
    }
    return { success: true } as unknown as T;
  }

  if (action === 'bulkDelete') {
    const ids = Array.isArray(payload) ? payload : (payload.ids || []);
    if (ids.length > 0) {
      await (dexieDb as any)[domain].bulkDelete(ids);
    }
    return { success: true, count: ids.length } as unknown as T;
  }

  throw new Error('Unsupported command in browser adapter: ' + action);
};
