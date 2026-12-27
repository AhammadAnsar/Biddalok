import type { Table } from 'dexie';
import type { BiddalokDB } from './database';
import { DatabaseProvider, DbTransactionOp } from './DatabaseProvider';
import { resolveCanonicalDomainSpec } from '../store/domainRegistry';

interface TxContext {
  ops: DbTransactionOp[];
  /** Per-domain in-flight overlay for read-your-own-writes within an uncommitted transaction */
  overlays: Map<string, Map<string, any | null>>;
  /** Domains cleared inside this transaction before subsequent puts */
  clearedDomains: Set<string>;
  /** Parent context ONLY for explicit nested savepoints via tx.transaction(...) */
  parent: TxContext | null;
}

/**
 * Ambient context used EXCLUSIVELY by top-level zero-arg legacy callbacks (`async () => { await db.foo.put(...); }`).
 * Serialized through `ambientTxTail` FIFO mutex so independent ambient transactions NEVER overlap,
 * NEVER get treated as nested, and NEVER share uncommitted overlays.
 * Explicit scoped transactions (`async (tx) => { ... }`) NEVER touch this variable and run truly concurrently.
 */
let ambientTxContext: TxContext | null = null;
let ambientTxTail: Promise<void> = Promise.resolve();

function createTxContext(parent: TxContext | null): TxContext {
  return {
    ops: [],
    overlays: new Map(),
    clearedDomains: new Set(),
    parent,
  };
}

function canonicalDomain(domainOrTable: string): string {
  const spec = resolveCanonicalDomainSpec(domainOrTable);
  return spec ? spec.domain : domainOrTable;
}

function recordOverlayPut(tx: TxContext, domain: string, item: any): void {
  if (!item || typeof item !== 'object' || !item.id) return;
  let map = tx.overlays.get(domain);
  if (!map) {
    map = new Map();
    tx.overlays.set(domain, map);
  }
  map.set(String(item.id), item);
}

function recordOverlayDelete(tx: TxContext, domain: string, id: string): void {
  if (!id) return;
  let map = tx.overlays.get(domain);
  if (!map) {
    map = new Map();
    tx.overlays.set(domain, map);
  }
  map.set(String(id), null);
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

function createCanonicalTableWithResolver<T extends Record<string, any> = any>(
  domainOrTable: string,
  resolveTx: () => TxContext | null
): CanonicalTableClient<T> {
  const domain = canonicalDomain(domainOrTable);

  const loadAll = async (): Promise<T[]> => {
    const tx = resolveTx();
    const rows = await DatabaseProvider.getAll<T>(domain);
    return applyContextChainToRows(tx, domain, Array.isArray(rows) ? rows : []);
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
      const tx = resolveTx();
      const overlayHit = lookupIdInContextChain(tx, domain, id);
      if (overlayHit.found) {
        return overlayHit.value as T | undefined;
      }
      const row = await DatabaseProvider.getById<T>(domain, id);
      return row ?? undefined;
    },

    async bulkGet(ids: string[]): Promise<Array<T | undefined>> {
      if (!Array.isArray(ids) || ids.length === 0) return [];
      const rows = await loadAll();
      const byId = new Map<string, T>();
      for (const r of rows) {
        if (r?.id) byId.set(String(r.id), r);
      }
      return ids.map((id) => byId.get(String(id)));
    },

    async put(item: T): Promise<string> {
      const tx = resolveTx();
      if (tx) {
        tx.ops.push({ type: 'put', domain, payload: item });
        recordOverlayPut(tx, domain, item);
      } else {
        await DatabaseProvider.insertOrReplace(domain, item);
      }
      return String(item?.id || '');
    },

    async add(item: T): Promise<string> {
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
      const tx = resolveTx();
      if (tx) {
        tx.ops.push({ type: 'bulkPut', domain, payload: items });
        for (const item of items) recordOverlayPut(tx, domain, item);
      } else {
        await DatabaseProvider.bulkInsertOrReplace(domain, items);
      }
    },

    async bulkAdd(items: T[]): Promise<void> {
      return this.bulkPut(items);
    },

    async delete(id: string): Promise<void> {
      if (!id) return;
      const tx = resolveTx();
      if (tx) {
        tx.ops.push({ type: 'delete', domain, id });
        recordOverlayDelete(tx, domain, id);
      } else {
        await DatabaseProvider.delete(domain, id);
      }
    },

    async bulkDelete(ids: string[]): Promise<void> {
      if (!Array.isArray(ids) || ids.length === 0) return;
      const tx = resolveTx();
      if (tx) {
        tx.ops.push({ type: 'bulkDelete', domain, ids });
        for (const id of ids) recordOverlayDelete(tx, domain, id);
      } else {
        await DatabaseProvider.bulkDelete(domain, ids);
      }
    },

    async clear(): Promise<void> {
      const tx = resolveTx();
      if (tx) {
        tx.ops.push({ type: 'replaceAll', domain, payload: [] });
        tx.clearedDomains.add(domain);
        tx.overlays.set(domain, new Map());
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

export function createCanonicalTable<T extends Record<string, any> = any>(
  domainOrTable: string
): CanonicalTableClient<T> {
  return createCanonicalTableWithResolver<T>(domainOrTable, () => ambientTxContext);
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
  const resolveTx = () => (boundCtx !== null ? boundCtx : ambientTxContext);

  const getScopedTable = (name: string): CanonicalTableClient<any> => {
    const key = canonicalDomain(name);
    let tbl = localTableCache.get(key);
    if (!tbl) {
      tbl = createCanonicalTableWithResolver(key, resolveTx);
      localTableCache.set(key, tbl);
    }
    return tbl;
  };

  async function runTransaction<R>(_mode: 'r' | 'rw', ...args: any[]): Promise<R> {
    const fn: (tx: CanonicalDbClient) => Promise<R> | R = args[args.length - 1];
    if (typeof fn !== 'function') {
      throw new Error('canonicalDb.transaction requires a callback function as its final argument.');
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

    // 2. Top-level explicit scoped transaction (`async (tx) => { ... }`):
    // Completely isolated from ambient state and other concurrent transactions!
    if (fn.length > 0) {
      const isolatedCtx = createTxContext(null);
      const txClient = createScopedClient(isolatedCtx);
      const result = await fn(txClient);
      if (isolatedCtx.ops.length > 0) {
        await DatabaseProvider.transaction(isolatedCtx.ops);
      }
      return result;
    }

    // 3. Top-level zero-arg ambient transaction (`async () => { await canonicalDb.foo.put(...); }`):
    // Strictly serialized via FIFO mutex so independent ambient transactions NEVER overlap,
    // NEVER treat each other as nested, and NEVER share uncommitted overlays.
    let releaseMutex!: () => void;
    const prevTail = ambientTxTail;
    ambientTxTail = new Promise<void>((resolve) => {
      releaseMutex = resolve;
    });

    await prevTail;
    const ambientCtx = createTxContext(null);
    const txClient = createScopedClient(ambientCtx);
    ambientTxContext = ambientCtx;
    try {
      const result = await fn(txClient);
      if (ambientCtx.ops.length > 0) {
        await DatabaseProvider.transaction(ambientCtx.ops);
      }
      return result;
    } finally {
      ambientTxContext = null;
      releaseMutex();
    }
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

export const canonicalDb: CanonicalDbClient = createScopedClient(null);
