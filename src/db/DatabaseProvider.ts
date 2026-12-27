import { executeCommand } from '../store/commandBridge';

export type DbTransactionOp =
  | { type: 'put'; domain: string; payload: any }
  | { type: 'bulkPut'; domain: string; payload: any[] }
  | { type: 'replaceAll'; domain: string; payload: any[] }
  | { type: 'delete'; domain: string; id: string }
  | { type: 'bulkDelete'; domain: string; ids: string[] };

export interface DbTransactionPrecondition {
  domain: string;
  id: string;
  /** JSON snapshot of the record at transaction read time, or null if it did not exist */
  expectedJson: string | null;
}

type DomainChangeListener = (domains: string[]) => void;
const domainChangeListeners = new Set<DomainChangeListener>();

function emitDomainChange(domains: string[]): void {
  if (domains.length === 0 || domainChangeListeners.size === 0) return;
  for (const listener of domainChangeListeners) {
    try {
      listener(domains);
    } catch {
      // ignore subscriber errors
    }
  }
}

export const DatabaseProvider = {
  subscribe(listener: DomainChangeListener): () => void {
    domainChangeListeners.add(listener);
    return () => {
      domainChangeListeners.delete(listener);
    };
  },

  async queryStudents(filters: any, limit: number, offset: number): Promise<{ data: any[]; total: number }> {
    return executeCommand('queryStudents', 'students', { filters, limit, offset });
  },

  async getAll<T>(tableName: string): Promise<T[]> {
    return executeCommand<T[]>('getAll', tableName);
  },

  async getById<T>(tableName: string, id: string): Promise<T | null> {
    if (!id) return null;
    return executeCommand<T | null>('getById', tableName, { id });
  },

  async getSettings(key: string): Promise<any> {
    try {
      const all = await executeCommand<any[]>('getAll', 'system_settings');
      const row = all?.find((r) => r.key === key);
      if (!row) return null;
      return typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    } catch {
      return null;
    }
  },

  async saveSettings(key: string, value: any): Promise<void> {
    const valStr = typeof value === 'string' ? value : JSON.stringify(value);
    await executeCommand('insertOrReplace', 'system_settings', { key, value: valStr });
    emitDomainChange(['system_settings', key]);
  },

  async deleteSettings(key: string): Promise<void> {
    if (!key) return;
    await executeCommand('delete', 'system_settings', { id: key });
    emitDomainChange(['system_settings', key]);
  },

  async insertOrReplace(tableName: string, data: any): Promise<void> {
    await executeCommand('insertOrReplace', tableName, data);
    emitDomainChange([tableName]);
  },

  async bulkInsertOrReplace(tableName: string, items: any[]): Promise<void> {
    await executeCommand('bulkInsertOrReplace', tableName, { items });
    emitDomainChange([tableName]);
  },

  async replaceAll(tableName: string, items: any[]): Promise<void> {
    await executeCommand('replaceAll', tableName, { items });
    emitDomainChange([tableName]);
  },

  async delete(tableName: string, id: string): Promise<void> {
    await executeCommand('delete', tableName, { id });
    emitDomainChange([tableName]);
  },

  async bulkDelete(tableName: string, ids: string[]): Promise<void> {
    await executeCommand('bulkDelete', tableName, { ids });
    emitDomainChange([tableName]);
  },

  async transaction(
    operations: DbTransactionOp[],
    options?: { preconditions?: DbTransactionPrecondition[] }
  ): Promise<{ success: true; count: number }> {
    const preconditions = Array.isArray(options?.preconditions) ? options.preconditions : [];
    if ((!Array.isArray(operations) || operations.length === 0) && preconditions.length === 0) {
      return { success: true, count: 0 };
    }
    const res = await executeCommand<{ success: true; count: number }>('transaction', 'system_settings', {
      operations: operations || [],
      preconditions,
    });
    emitDomainChange(Array.from(new Set((operations || []).map((op) => op.domain))));
    return res;
  },

  async getOutboxPending(): Promise<any[]> {
    return executeCommand<any[]>('getOutboxPending', 'system_settings');
  },

  async markOutboxSynced(operationIds: string[]): Promise<void> {
    await executeCommand('markOutboxSynced', 'system_settings', { operationIds });
  },

  async getPendingSyncCount(): Promise<{ count: number }> {
    return executeCommand<{ count: number }>('getPendingSyncCount', 'system_settings');
  },

  async createPreUpgradeBackup(
    revision: number
  ): Promise<{ backedUp: boolean; path?: string; sizeBytes?: number; mode?: string; error?: string }> {
    const { isDesktopApp } = await import('../store/sqliteBridge');
    const desktop = isDesktopApp();
    try {
      const res = await executeCommand<any>('createPreUpgradeBackup', 'system_settings', { revision });
      if (res && typeof res === 'object') return res;
      return {
        backedUp: false,
        mode: desktop ? 'sqlite' : 'web',
        error: desktop ? 'Empty backup response from SQLite' : undefined,
      };
    } catch (err: any) {
      return {
        backedUp: false,
        mode: desktop ? 'sqlite' : 'web',
        error: err?.message || 'Pre-upgrade backup failed',
      };
    }
  },
};
