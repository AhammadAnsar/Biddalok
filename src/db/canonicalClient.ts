import type { Table } from 'dexie';
import type { BiddalokDB } from './database';
import { DatabaseProvider, DbTransactionOp, DbTransactionPrecondition } from './DatabaseProvider';
import { resolveCanonicalDomainSpec } from '../store/domainRegistry';

interface TxContext {
  ops: DbTransactionOp[];
  /** Per-domain in-flight overlay for read-your-own-writes within an uncommitted transaction */
  overlays: Map<string, Map<string, any | null>>;
  /** Domains cleared inside this transaction before subsequent puts */
  clearedDomains: Set<string>;
  /**
   * Read-set baseline snapshots (domain -> id -> canonical JSON string or null if absent)
   * recorded from the authoritative store on first read inside this transaction.
   * Validated atomically at commit time by the authoritative SQLite/Dexie adapter to prevent lost updates.
   */
  readSet: Map<string, Map<string, string | null>>;
  /** Record keys mutated inside this transaction (domain -> Set<id>) */
  writtenKeys: Map<string, Set<string>>;
  /** Parent context ONLY for explicit nested savepoints via tx.transaction(...) */
  parent: TxContext | null;
}

function createTxContext(parent: TxContext | null): TxContext {
  return {
    ops: [],
    overlays: new Map(),
    clearedDomains: new Set(),
    readSet: new Map(),
    writtenKeys: new Map(),
    parent,
  };
}

function canonicalDomain(domainOrTable: string): string {
  const spec = resolveCanonicalDomainSpec(domainOrTable);
  return spec ? spec.domain : domainOrTable;
}

function recordReadBaseline(tx: TxContext, domain: string, id: string, row: any | null | undefined): void {
  if (!id) return;
  const key = String(id);
  // If any ancestor already captured the first-read baseline for this key, keep that earliest baseline
  let cursor: TxContext | null = tx;
  while (cursor) {
    const existing = cursor.readSet.get(domain);
    if (existing && existing.has(key)) return;
    cursor = cursor.parent;
  }
  let domainReads = tx.readSet.get(domain);
  if (!domainReads) {
    domainReads = new Map();
    tx.readSet.set(domain, domainReads);
  }
  domainReads.set(key, row !== undefined && row !== null ? JSON.stringify(row) : null);
}

function markWrittenKey(tx: TxContext, domain: string, id: string): void {
  if (!id) return;
  let set = tx.writtenKeys.get(domain);
  if (!set) {
    set = new Set();
    tx.writtenKeys.set(domain, set);
  }
  set.add(String(id));
}

function recordOverlayPut(tx: TxContext, domain: string, item: any): void {
  if (!item || typeof item !== 'object' || !item.id) return;
  let map = tx.overlays.get(domain);
  if (!map) {
    map = new Map();
    tx.overlays.set(domain, map);
  }
  map.set(String(item.id), item);
  markWrittenKey(tx, domain, String(item.id));
}

function recordOverlayDelete(tx: TxContext, domain: string, id: string): void {
  if (!id) return;
  let map = tx.overlays.get(domain);
  if (!map) {
    map = new Map();
    tx.overlays.set(domain, map);
  }
  map.set(String(id), null);
  markWrittenKey(tx, domain, String(id));
}

function mergeChildContextIntoParent(child: TxContext, parent: TxContext): void {
  for (const op of child.ops) {
    parent.ops.push(op);
  }
  for (const cleared of child.clearedDomains) {
    parent.clearedDomains.add(cleared);
    parent.overlays.set(cleared, new Map());
  }
  child.overlays.forEach((childDomainMap, domain) => {
    let parentDomainMap = parent.overlays.get(domain);
    if (!parentDomainMap) {
      parentDomainMap = new Map();
      parent.overlays.set(domain, parentDomainMap);
    }
    childDomainMap.forEach((val, key) => {
      parentDomainMap!.set(key, val);
    });
  });
  child.readSet.forEach((childReads, domain) => {
    let parentReads = parent.readSet.get(domain);
    if (!parentReads) {
      parentReads = new Map();
      parent.readSet.set(domain, parentReads);
    }
    childReads.forEach((snapshot, key) => {
      if (!parentReads!.has(key)) {
        parentReads!.set(key, snapshot);
      }
    });
  });
  child.writtenKeys.forEach((ids, domain) => {
    ids.forEach((id) => markWrittenKey(parent, domain, id));
  });
}

function buildOccPreconditions(ctx: TxContext): DbTransactionPrecondition[] {
  const preconditions: DbTransactionPrecondition[] = [];
  ctx.writtenKeys.forEach((ids, domain) => {
    const domainReads = ctx.readSet.get(domain);
    if (!domainReads) return;
    ids.forEach((id) => {
      if (domainReads.has(id)) {
        preconditions.push({
          domain,
          id,
          expectedJson: domainReads.get(id) ?? null,
        });
      }
    });
  });
  return preconditions;
}

/** Collect ancestor-to-descendant chain [outermost, ..., tx] for read-your-own-writes resolution */
function getContextChain(tx: TxContext | null): TxContext[] {
  const chain: TxContext[] = [];
  let cursor = tx;
  while (cursor) {
    chain.push(cursor);
    cursor = cursor.parent;
  }
  chain.reverse();
  return chain;
}

function lookupIdInContextChain(tx: TxContext | null, domain: string, id: string): { found: boolean; value: any | undefined } {
  const key = String(id);
  let cursor = tx;
  while (cursor) {
    const overlay = cursor.overlays.get(domain);
    if (overlay && overlay.has(key)) {
      const val = overlay.get(key);
      return { found: true, value: val === null ? undefined : val };
    }
    if (cursor.clearedDomains.has(domain)) {
      return { found: true, value: undefined };
    }
    cursor = cursor.parent;
  }
  return { found: false, value: undefined };
}

function applyContextChainToRows<T extends { id?: string }>(tx: TxContext | null, domain: string, rows: T[]): T[] {
  const chain = getContextChain(tx);
  if (chain.length === 0) return rows;

  const byId = new Map<string, T>();
  for (const r of rows) {
    if (r && r.id !== undefined) byId.set(String(r.id), r);
  }

  for (const ctx of chain) {
    if (ctx.clearedDomains.has(domain)) {
      byId.clear();
    }
    const overlay = ctx.overlays.get(domain);
    if (overlay && overlay.size > 0) {
      overlay.forEach((val, key) => {
        if (val === null) byId.delete(key);
        else byId.set(key, val);
      });
    }
  }

  return Array.from(byId.values());
}

function extractFieldValue(row: any, fieldSpec: string): any {
  if (fieldSpec.startsWith('[') && fieldSpec.endsWith(']')) {
    const keys = fieldSpec.slice(1, -1).split('+');
    return keys.map((k) => row?.[k]);
  }
  return row?.[fieldSpec];
}

function valuesEqual(a: any, b: any): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, idx) => v === b[idx]);
  }
  return a === b;
}

export class CanonicalQuery<T extends Record<string, any> = any> {
  private predicates: Array<(item: T) => boolean> = [];
  private reverseOrder = false;
  private sortField: string | null = null;

  constructor(private readonly loader: () => Promise<T[]>) {}

  filter(fn: (item: T) => boolean): CanonicalQuery<T> {
    this.predicates.push(fn);
    return this;
  }

  and(fn: (item: T) => boolean): CanonicalQuery<T> {
    return this.filter(fn);
  }

  reverse(): CanonicalQuery<T> {
    this.reverseOrder = !this.reverseOrder;
    return this;
  }

  async toArray(): Promise<T[]> {
    let rows = await this.loader();
    for (const pred of this.predicates) {
      rows = rows.filter(pred);
    }
    if (this.sortField) {
      const f = this.sortField;
      rows = [...rows].sort((a, b) => {
        const av = a?.[f] ?? '';
        const bv = b?.[f] ?? '';
        return av < bv ? -1 : av > bv ? 1 : 0;
      });
    }
    if (this.reverseOrder) {
      rows = [...rows].reverse();
    }
    return rows;
  }

  async sortBy(field: string): Promise<T[]> {
    this.sortField = field;
    return this.toArray();
  }

  async first(): Promise<T | undefined> {
    const rows = await this.toArray();
    return rows[0];
  }

  async last(): Promise<T | undefined> {
    const rows = await this.toArray();
    return rows.length > 0 ? rows[rows.length - 1] : undefined;
  }

  async count(): Promise<number> {
    const rows = await this.toArray();
    return rows.length;
  }

  async delete(): Promise<number> {
    const rows = await this.toArray();
    const ids = rows.map((r) => r?.id).filter(Boolean);
    return ids.length;
  }
}

export interface CanonicalTableClient<T extends Record<string, any> = any> {
  readonly domain: string;
  toArray(): Promise<T[]>;
  count(): Promise<number>;
  get(id: string): Promise<T | undefined>;
  bulkGet(ids: string[]): Promise<Array<T | undefined>>;
  put(item: T): Promise<string>;
  add(item: T): Promise<string>;
  update(id: string, changes: Partial<T>): Promise<number>;
  bulkPut(items: T[]): Promise<void>;
  bulkAdd(items: T[]): Promise<void>;
  delete(id: string): Promise<void>;
  bulkDelete(ids: string[]): Promise<void>;
  clear(): Promise<void>;
  filter(fn: (item: T) => boolean): CanonicalQuery<T>;
  orderBy(field: string): CanonicalQuery<T>;
  where(fieldOrObject: string | Record<string, any>): {
    equals(value: any): CanonicalQuery<T>;
    anyOf(values: any[]): CanonicalQuery<T>;
    between(lower: any, upper: any, includeLower?: boolean, includeUpper?: boolean): CanonicalQuery<T>;
    toArray(): Promise<T[]>;
    first(): Promise<T | undefined>;
    count(): Promise<number>;
  };
}

function createCanonicalTableForContext<T extends Record<string, any> = any>(
  domainOrTable: string,
  boundCtx: TxContext | null
): CanonicalTableClient<T> {
  const domain = canonicalDomain(domainOrTable);

  const loadAll = async (): Promise<T[]> => {
    const rows = await DatabaseProvider.getAll<T>(domain);
    const safeRows = Array.isArray(rows) ? rows : [];
    if (boundCtx) {
      for (const r of safeRows) {
        if (r && r.id !== undefined) {
          recordReadBaseline(boundCtx, domain, String(r.id), r);
        }
      }
    }
    return applyContextChainToRows(boundCtx, domain, safeRows);
  };

  return {
    domain,

    async toArray(): Promise<T[]> {
      return loadAll();
    },

    async count(): Promise<number> {
      const rows = await loadAll();
      return rows.length;
    },

    async get(id: string): Promise<T | undefined> {
      if (!id) return undefined;
      if (boundCtx) {
        const overlayHit = lookupIdInContextChain(boundCtx, domain, id);
        if (overlayHit.found) {
          return overlayHit.value as T | undefined;
        }
      }
      const row = await DatabaseProvider.getById<T>(domain, id);
      if (boundCtx) {
        recordReadBaseline(boundCtx, domain, id, row ?? null);
      }
      return row ?? undefined;
    },

    async bulkGet(ids: string[]): Promise<Array<T | undefined>> {
      if (!Array.isArray(ids) || ids.length === 0) return [];
      const rows = await loadAll();
      const byId = new Map<string, T>();
      for (const r of rows) {
        if (r?.id) byId.set(String(r.id), r);
      }
      if (boundCtx) {
        for (const id of ids) {
          if (id && !byId.has(String(id))) {
            recordReadBaseline(boundCtx, domain, String(id), null);
          }
        }
      }
      return ids.map((id) => byId.get(String(id)));
    },

    async put(item: T): Promise<string> {
      if (boundCtx) {
        boundCtx.ops.push({ type: 'put', domain, payload: item });
        recordOverlayPut(boundCtx, domain, item);
      } else {
        await DatabaseProvider.insertOrReplace(domain, item);
      }
      return String(item?.id || '');
    },

    async add(item: T): Promise<string> {
      if (boundCtx && item?.id) {
        recordReadBaseline(boundCtx, domain, String(item.id), null);
      }
      return this.put(item);
    },

    async update(id: string, changes: Partial<T>): Promise<number> {
      const existing = await this.get(id);
      if (!existing) return 0;
      const merged = { ...existing, ...changes, id } as T;
      await this.put(merged);
      return 1;
    },

    async bulkPut(items: T[]): Promise<void> {
      if (!Array.isArray(items) || items.length === 0) return;
      if (boundCtx) {
        boundCtx.ops.push({ type: 'bulkPut', domain, payload: items });
        for (const item of items) recordOverlayPut(boundCtx, domain, item);
      } else {
        await DatabaseProvider.bulkInsertOrReplace(domain, items);
      }
    },

    async bulkAdd(items: T[]): Promise<void> {
      if (boundCtx && Array.isArray(items)) {
        for (const item of items) {
          if (item?.id) recordReadBaseline(boundCtx, domain, String(item.id), null);
        }
      }
      return this.bulkPut(items);
    },

    async delete(id: string): Promise<void> {
      if (!id) return;
      if (boundCtx) {
        boundCtx.ops.push({ type: 'delete', domain, id });
        recordOverlayDelete(boundCtx, domain, id);
      } else {
        await DatabaseProvider.delete(domain, id);
      }
    },

    async bulkDelete(ids: string[]): Promise<void> {
      if (!Array.isArray(ids) || ids.length === 0) return;
      if (boundCtx) {
        boundCtx.ops.push({ type: 'bulkDelete', domain, ids });
        for (const id of ids) recordOverlayDelete(boundCtx, domain, id);
      } else {
        await DatabaseProvider.bulkDelete(domain, ids);
      }
    },

    async clear(): Promise<void> {
      if (boundCtx) {
        boundCtx.ops.push({ type: 'replaceAll', domain, payload: [] });
        boundCtx.clearedDomains.add(domain);
        boundCtx.overlays.set(domain, new Map());
      } else {
        await DatabaseProvider.replaceAll(domain, []);
      }
    },

    filter(fn: (item: T) => boolean): CanonicalQuery<T> {
      return new CanonicalQuery(loadAll).filter(fn);
    },

    orderBy(field: string): CanonicalQuery<T> {
      const q = new CanonicalQuery(loadAll);
      return {
        ...q,
        reverse: () => {
          q.reverse();
          return q;
        },
        toArray: () => q.sortBy(field),
        first: async () => (await q.sortBy(field))[0],
        last: async () => {
          const arr = await q.sortBy(field);
          return arr.length > 0 ? arr[arr.length - 1] : undefined;
        },
        count: () => q.count(),
        filter: (fn) => q.filter(fn),
        and: (fn) => q.filter(fn),
        sortBy: (f) => q.sortBy(f),
        delete: () => q.delete(),
      } as CanonicalQuery<T>;
    },

    where(fieldOrObject: string | Record<string, any>) {
      if (typeof fieldOrObject === 'object' && fieldOrObject !== null) {
        const entries = Object.entries(fieldOrObject);
        const matchedQuery = new CanonicalQuery(loadAll).filter((row) =>
          entries.every(([k, v]) => row?.[k] === v)
        );
        return {
          equals: () => matchedQuery,
          anyOf: () => matchedQuery,
          between: () => matchedQuery,
          toArray: () => matchedQuery.toArray(),
          first: () => matchedQuery.first(),
          count: () => matchedQuery.count(),
        };
      }

      const fieldSpec = String(fieldOrObject);
      return {
        equals(value: any): CanonicalQuery<T> {
          return new CanonicalQuery(loadAll).filter((row) =>
            valuesEqual(extractFieldValue(row, fieldSpec), value)
          );
        },
        anyOf(values: any[]): CanonicalQuery<T> {
          const valSet = new Set(values);
          return new CanonicalQuery(loadAll).filter((row) =>
            valSet.has(extractFieldValue(row, fieldSpec))
          );
        },
        between(lower: any, upper: any, includeLower = true, includeUpper = false): CanonicalQuery<T> {
          return new CanonicalQuery(loadAll).filter((row) => {
            const v = extractFieldValue(row, fieldSpec);
            if (v === undefined || v === null) return false;
            const okLow = includeLower ? v >= lower : v > lower;
            const okHigh = includeUpper ? v <= upper : v < upper;
            return okLow && okHigh;
          });
        },
        toArray: () => loadAll(),
        first: async () => (await loadAll())[0],
        count: async () => (await loadAll()).length,
      };
    },
  };
}

/** Creates an unscoped standalone table client (never joins any active transaction) */
export function createCanonicalTable<T extends Record<string, any> = any>(
  domainOrTable: string
): CanonicalTableClient<T> {
  return createCanonicalTableForContext<T>(domainOrTable, null);
}

type CanonicalTablesOf<DB> = {
  [K in keyof DB as DB[K] extends Table<any, any> ? K : never]: DB[K] extends Table<infer T, any>
    ? CanonicalTableClient<T extends Record<string, any> ? T : any>
    : CanonicalTableClient<any>;
};

export type CanonicalDbClient = CanonicalTablesOf<BiddalokDB> & {
  table<T extends Record<string, any> = any>(name: string): CanonicalTableClient<T>;
  transaction<R>(mode: 'r' | 'rw', tables: any, fn: (tx: CanonicalDbClient) => Promise<R> | R): Promise<R>;
  transaction<R>(mode: 'r' | 'rw', t1: any, t2: any, fn: (tx: CanonicalDbClient) => Promise<R> | R): Promise<R>;
  transaction<R>(mode: 'r' | 'rw', t1: any, t2: any, t3: any, fn: (tx: CanonicalDbClient) => Promise<R> | R): Promise<R>;
  transaction<R>(mode: 'r' | 'rw', t1: any, t2: any, t3: any, t4: any, fn: (tx: CanonicalDbClient) => Promise<R> | R): Promise<R>;
  transaction<R>(mode: 'r' | 'rw', ...args: any[]): Promise<R>;
};

function createScopedClient(boundCtx: TxContext | null): CanonicalDbClient {
  const localTableCache = new Map<string, CanonicalTableClient<any>>();

  const getScopedTable = (name: string): CanonicalTableClient<any> => {
    const key = canonicalDomain(name);
    let tbl = localTableCache.get(key);
    if (!tbl) {
      tbl = createCanonicalTableForContext(key, boundCtx);
      localTableCache.set(key, tbl);
    }
    return tbl;
  };

  async function runTransaction<R>(_mode: 'r' | 'rw', ...args: any[]): Promise<R> {
    const fn: (tx: CanonicalDbClient) => Promise<R> | R = args[args.length - 1];
    if (typeof fn !== 'function') {
      throw new Error('canonicalDb.transaction requires a callback function as its final argument.');
    }
    if (fn.length === 0) {
      throw new Error(
        'Legacy zero-argument transaction callbacks are forbidden. Accept an explicit scoped (tx) handle and perform all transactional reads/writes via tx.'
      );
    }

    // 1. Explicit nested savepoint via `tx.transaction(...)` on an already-scoped transaction client
    if (boundCtx !== null) {
      const childCtx = createTxContext(boundCtx);
      const childClient = createScopedClient(childCtx);
      const result = await fn(childClient);
      // Merge ONLY if nested callback succeeded; if it threw, childCtx is discarded (atomic savepoint rollback)
      mergeChildContextIntoParent(childCtx, boundCtx);
      return result;
    }

    // 2. Top-level isolated transaction (`canonicalDb.transaction(..., async (tx) => { ... })`):
    // Zero global/ambient state; validated OCC preconditions enforce conflict detection atomically on commit.
    const isolatedCtx = createTxContext(null);
    const txClient = createScopedClient(isolatedCtx);
    const result = await fn(txClient);
    if (isolatedCtx.ops.length > 0) {
      const preconditions = buildOccPreconditions(isolatedCtx);
      await DatabaseProvider.transaction(isolatedCtx.ops, { preconditions });
    }
    return result;
  }

  return new Proxy(
    {
      table<T extends Record<string, any> = any>(name: string): CanonicalTableClient<T> {
        return getScopedTable(name) as CanonicalTableClient<T>;
      },
      transaction: runTransaction,
    } as any,
    {
      get(target, prop: string | symbol) {
        if (typeof prop === 'symbol' || prop in target) {
          return target[prop];
        }
        return getScopedTable(prop);
      },
    }
  );
}

/**
 * Unscoped root canonical database client.
 * Standalone reads/writes on `canonicalDb` NEVER join an active transaction.
 * All transactional operations MUST accept and use the explicit scoped `(tx)` handle.
 */
export const canonicalDb: CanonicalDbClient = createScopedClient(null);
