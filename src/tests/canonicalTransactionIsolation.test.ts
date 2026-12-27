import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { createRequire } from 'module';
import { db as dexieDb } from '../db/database';
import { canonicalDb } from '../db/canonicalClient';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { useAuthStore } from '../store/useAuthStore';

const requireCjs = createRequire(import.meta.url);
const ROOT = process.cwd();

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setAdminActor() {
  useAuthStore.setState({
    isAuthenticated: true,
    isOnboarded: true,
    activeRole: 'super_admin',
    currentUser: {
      id: 'usr_tx_admin',
      username: 'tx_admin',
      name: 'Transaction Admin',
      role: 'super_admin',
      isActive: true,
      passHash: '',
      salt: '',
      mustChangePassword: false,
    },
    sessionExpiresAt: Date.now() + 3600_000,
  });
}

function loadRealElectronSqliteEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-tx-sqlite-'));
  const handlers = new Map<string, (...args: any[]) => any>();

  const mockElectron = {
    ipcMain: {
      handle: (channel: string, fn: (...args: any[]) => any) => {
        handlers.set(channel, fn);
      },
    },
    app: {
      getPath: () => tmpDir,
      getAppPath: () => ROOT,
      isPackaged: false,
    },
    dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
    shell: { showItemInFolder: vi.fn(), openPath: vi.fn() },
  };

  const electronModulePath = requireCjs.resolve('electron');
  const prevElectron = requireCjs.cache[electronModulePath];
  const dbModulePath = requireCjs.resolve(path.join(ROOT, 'electron/database.cjs'));
  delete requireCjs.cache[dbModulePath];
  requireCjs.cache[electronModulePath] = {
    id: electronModulePath,
    filename: electronModulePath,
    loaded: true,
    exports: mockElectron,
  } as any;

  const { initDatabase, closeDatabase } = requireCjs(dbModulePath);

  const mockEvent = {
    senderFrame: { url: 'file:///app/index.html' },
    sender: { mainFrame: null as any },
  };
  mockEvent.sender.mainFrame = mockEvent.senderFrame;

  const cleanup = () => {
    try {
      closeDatabase();
    } catch {}
    if (prevElectron) requireCjs.cache[electronModulePath] = prevElectron;
    else delete requireCjs.cache[electronModulePath];
    delete requireCjs.cache[dbModulePath];
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  };

  return { tmpDir, handlers, initDatabase, closeDatabase, mockEvent, cleanup };
}

describe('Canonical Transaction Concurrency, Isolation & Atomicity Regression Suite', () => {
  const originalWindow = (globalThis as any).window;
  const originalLocalStorage = (globalThis as any).localStorage;

  beforeEach(async () => {
    (globalThis as any).window = undefined;
    setAdminActor();
    await dexieDb.accounts.clear();
    await dexieDb.journals.clear();
    await dexieDb.journalLines.clear();
    await dexieDb.students.clear();
    await dexieDb.classes.clear();
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
    (globalThis as any).localStorage = originalLocalStorage;
    vi.restoreAllMocks();
  });

  describe('A. Dexie (Browser/PWA) Adapter — Concurrent Isolation & Atomicity', () => {
    it('1. overlapping independent transactions (failing txA + succeeding txB) do NOT lose txB writes or commit txA writes', async () => {
      // Reproduces the global activeTxStack bug:
      // Previously txB joined txA as a "nested" tx, so when txA threw, txB's writes were silently lost!
      const txA = canonicalDb.transaction('rw', [canonicalDb.accounts], async () => {
        await canonicalDb.accounts.put({ id: 'acc_a', code: 'A1', name: 'Tx A', type: 'asset' });
        await delay(30);
        throw new Error('txA intentional rollback');
      });

      const txB = (async () => {
        await delay(5); // Starts while txA is suspended mid-flight
        return canonicalDb.transaction('rw', [canonicalDb.accounts], async () => {
          await canonicalDb.accounts.put({ id: 'acc_b', code: 'B1', name: 'Tx B', type: 'income' });
          await delay(5);
          return 'B_OK';
        });
      })();

      const [resA, resB] = await Promise.allSettled([txA, txB]);
      expect(resA.status).toBe('rejected');
      expect(resB.status).toBe('fulfilled');
      if (resB.status === 'fulfilled') expect(resB.value).toBe('B_OK');

      // txA MUST be rolled back; txB MUST be durably committed!
      expect(await dexieDb.accounts.get('acc_a')).toBeUndefined();
      expect(await dexieDb.accounts.get('acc_b')).toMatchObject({ id: 'acc_b', code: 'B1' });
    });

    it('2. succeeding txA + failing txB: txB partial writes MUST NOT leak into txA commit', async () => {
      // Reproduces the reverse global activeTxStack bug:
      // Previously txB pushed ops into txA's ctx.ops before throwing, so txA committed txB's aborted write!
      const txA = canonicalDb.transaction('rw', [canonicalDb.accounts], async () => {
        await canonicalDb.accounts.put({ id: 'acc_ok', code: 'OK1', name: 'Good Tx', type: 'asset' });
        await delay(35);
        return 'A_OK';
      });

      const txB = (async () => {
        await delay(5);
        return canonicalDb.transaction('rw', [canonicalDb.accounts], async () => {
          await canonicalDb.accounts.put({ id: 'acc_bad', code: 'BAD1', name: 'Aborted Tx', type: 'expense' });
          throw new Error('txB failed after partial write');
        });
      })();

      const [resA, resB] = await Promise.allSettled([txA, txB]);
      expect(resA.status).toBe('fulfilled');
      expect(resB.status).toBe('rejected');

      // txA MUST commit; txB's aborted partial write MUST NOT exist in Dexie!
      expect(await dexieDb.accounts.get('acc_ok')).toMatchObject({ id: 'acc_ok', code: 'OK1' });
      expect(await dexieDb.accounts.get('acc_bad')).toBeUndefined();
    });

    it('3. explicit scoped tx handles run truly concurrently with strict cross-transaction isolation and read-your-own-writes', async () => {
      let txASawOwnWrite: any = null;
      let txBSawTxAUncommitted: any = 'NOT_CHECKED';
      let txASawTxBUncommitted: any = 'NOT_CHECKED';
      let outsideSawUncommitted: any = 'NOT_CHECKED';

      let releaseA!: () => void;
      const aHold = new Promise<void>((r) => {
        releaseA = r;
      });
      let aWrote!: () => void;
      const aWroteReady = new Promise<void>((r) => {
        aWrote = r;
      });

      const txA = canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
        await tx.accounts.put({ id: 'acc_iso_a', code: 'ISO-A', name: 'Isolated A', type: 'asset' });
        txASawOwnWrite = await tx.accounts.get('acc_iso_a');
        aWrote();
        await aHold;
        txASawTxBUncommitted = await tx.accounts.get('acc_iso_b');
        return 'A_DONE';
      });

      const txB = (async () => {
        await aWroteReady;
        // Independent read outside both transactions must not see uncommitted txA write
        outsideSawUncommitted = await canonicalDb.accounts.get('acc_iso_a');

        return canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          txBSawTxAUncommitted = await tx.accounts.get('acc_iso_a');
          await tx.accounts.put({ id: 'acc_iso_b', code: 'ISO-B', name: 'Isolated B', type: 'liability' });
          expect((await tx.accounts.get('acc_iso_b'))?.code).toBe('ISO-B');
          releaseA();
          return 'B_DONE';
        });
      })();

      const [rA, rB] = await Promise.all([txA, txB]);
      expect(rA).toBe('A_DONE');
      expect(rB).toBe('B_DONE');

      expect(txASawOwnWrite?.code).toBe('ISO-A');
      expect(outsideSawUncommitted).toBeUndefined();
      expect(txBSawTxAUncommitted).toBeUndefined();
      expect(txASawTxBUncommitted).toBeUndefined();

      // Both committed durably after completion
      expect((await dexieDb.accounts.get('acc_iso_a'))?.code).toBe('ISO-A');
      expect((await dexieDb.accounts.get('acc_iso_b'))?.code).toBe('ISO-B');
    });

    it('4. concurrent writes across 10 overlapping independent transactions commit all 10 records with zero lost updates', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
            await delay((10 - idx) * 2);
            await tx.accounts.put({
              id: `acc_conc_${idx}`,
              code: `C-${idx}`,
              name: `Concurrent ${idx}`,
              type: 'asset',
            });
            return idx;
          })
        )
      );

      expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const all = await dexieDb.accounts.toArray();
      expect(all).toHaveLength(10);
    });

    it('5. legitimate nested transaction supports savepoint rollback without corrupting parent writes', async () => {
      await canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
        await tx.accounts.put({ id: 'acc_parent', code: 'P1', name: 'Parent', type: 'asset' });

        // Nested savepoint fails and is caught by parent
        await expect(
          tx.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (nestedTx) => {
            // Nested tx sees parent's uncommitted write
            expect((await nestedTx.accounts.get('acc_parent'))?.code).toBe('P1');
            await nestedTx.journals.put({ id: 'jrn_nested_fail', voucherNo: 'JV-FAIL', status: 'draft' });
            expect((await nestedTx.journals.get('jrn_nested_fail'))?.voucherNo).toBe('JV-FAIL');
            throw new Error('Nested savepoint aborted');
          })
        ).rejects.toThrow('Nested savepoint aborted');

        // Parent MUST NOT see rolled-back nested write, and MUST still see its own write
        expect(await tx.journals.get('jrn_nested_fail')).toBeUndefined();
        expect((await tx.accounts.get('acc_parent'))?.code).toBe('P1');

        // Second nested savepoint succeeds and merges into parent
        await tx.transaction('rw', [canonicalDb.journals], async (nestedOk) => {
          await nestedOk.journals.put({ id: 'jrn_nested_ok', voucherNo: 'JV-OK', status: 'posted' });
        });
        expect((await tx.journals.get('jrn_nested_ok'))?.voucherNo).toBe('JV-OK');
      });

      expect((await dexieDb.accounts.get('acc_parent'))?.code).toBe('P1');
      expect(await dexieDb.journals.get('jrn_nested_fail')).toBeUndefined();
      expect((await dexieDb.journals.get('jrn_nested_ok'))?.voucherNo).toBe('JV-OK');
    });

    it('6. commit failure rejects loudly and leaves database clean for subsequent transactions', async () => {
      const txSpy = vi.spyOn(DatabaseProvider, 'transaction').mockRejectedValueOnce(new Error('Disk I/O commit failure'));

      await expect(
        canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          await tx.accounts.put({ id: 'acc_commit_fail', code: 'CF1', name: 'Will Fail Commit', type: 'asset' });
        })
      ).rejects.toThrow('Disk I/O commit failure');

      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(await dexieDb.accounts.get('acc_commit_fail')).toBeUndefined();

      txSpy.mockRestore();

      // Next transaction succeeds cleanly
      await canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
        await tx.accounts.put({ id: 'acc_after_fail', code: 'AF1', name: 'Recovered', type: 'asset' });
      });
      expect((await dexieDb.accounts.get('acc_after_fail'))?.code).toBe('AF1');
    });
  });

  describe('B. Desktop SQLite (electron/database.cjs) Adapter — Concurrent Transactions, Legacy Upgrade & Backup/Restore', () => {
    it('7. runs overlapping independent canonicalDb transactions against real better-sqlite3 via IPC with strict isolation, legacy v10->v11 upgrade, and backup/restore parity', async () => {
      const env = loadRealElectronSqliteEnv();
      try {
        const dbDir = path.join(env.tmpDir, 'Database');
        fs.mkdirSync(dbDir, { recursive: true });
        const dbPath = path.join(dbDir, 'biddalok_offline.sqlite');

        // Seed legacy v10 SQLite database with Bengali academic class & student data
        const seedDb = new Database(dbPath);
        seedDb.exec(`
          CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
          CREATE TABLE auth_users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, passHash TEXT NOT NULL, salt TEXT NOT NULL, role TEXT NOT NULL, isActive INTEGER DEFAULT 1, mustChangePassword INTEGER DEFAULT 1, recoveryTokenHash TEXT, recoveryExpiresAt INTEGER);
          CREATE TABLE auth_sessions (token TEXT PRIMARY KEY, userId TEXT NOT NULL, expiresAt INTEGER NOT NULL);
          CREATE TABLE audit_logs (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, actor TEXT, command TEXT, resource TEXT, outcome TEXT, revision INTEGER);
          CREATE TABLE students (id TEXT PRIMARY KEY, studentId TEXT, name TEXT NOT NULL, nameBn TEXT, classId TEXT, className TEXT, sectionId TEXT, sectionName TEXT, groupId TEXT, groupName TEXT, roll TEXT, session TEXT, gender TEXT, mobile TEXT, religion TEXT, bloodGroup TEXT, studentStatus TEXT, rawJson TEXT);
          CREATE TABLE staff (id TEXT PRIMARY KEY, name TEXT NOT NULL, nameBn TEXT, designationId TEXT, mobile TEXT, staffType TEXT, rawJson TEXT);
          CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
          INSERT INTO schema_version (version, applied_at) VALUES (10, datetime('now'));
        `);
        seedDb
          .prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)')
          .run(
            'academicClasses',
            JSON.stringify([{ id: 'cls_legacy_9', name: 'Class 9', nameBn: 'নবম শ্রেণি', isDefault: true }])
          );
        seedDb.close();

        // Initialize -> upgrades v10 -> v11
        env.initDatabase(null);

        const setup = await env.handlers.get('auth:setup')!(
          env.mockEvent,
          'sqlite_admin',
          'StrongPass#2026!',
          { institution: { id: 'inst_sq', name: 'Dhaka Model High', nameBn: 'ঢাকা মডেল উচ্চ বিদ্যালয়', eiin: '108108' } }
        );
        expect(setup.success).toBe(true);
        const token = setup.token;

        // Wire window.desktopApi.db.invoke to real Electron IPC handler backed by better-sqlite3
        const storageMap = new Map<string, string>([['sessionToken', token]]);
        (globalThis as any).localStorage = {
          getItem: (k: string) => storageMap.get(k) ?? null,
          setItem: (k: string, v: string) => storageMap.set(k, v),
          removeItem: (k: string) => storageMap.delete(k),
        };
        (globalThis as any).window = {
          desktopApi: {
            isDesktop: true,
            db: {
              invoke: (action: string, domain: string, payload: any, tok: string) =>
                Promise.resolve(env.handlers.get('db:invoke')!(env.mockEvent, action, domain, payload, tok)),
            },
          },
        };

        // Verify legacy v10 academicClasses migrated cleanly into v11 SQLite table
        const classes = await canonicalDb.classes.toArray();
        expect(classes).toHaveLength(1);
        expect(classes[0].nameBn).toBe('নবম শ্রেণি');

        // Run overlapping independent transactions on real SQLite: txFail rolls back, txWin commits
        const txFail = canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          await tx.accounts.put({ id: 'sq_acc_fail', code: 'SF1', name: 'SQLite Fail', type: 'expense' });
          await delay(25);
          throw new Error('SQLite txFail rollback');
        });

        const txWin = (async () => {
          await delay(5);
          return canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
            await tx.accounts.put({ id: 'sq_acc_win', code: 'SW1', name: 'SQLite Win', type: 'asset' });
            await tx.journals.put({ id: 'sq_jrn_win', voucherNo: 'JV-SQ-1', status: 'posted' });
            return 'SQ_WIN';
          });
        })();

        const [rFail, rWin] = await Promise.allSettled([txFail, txWin]);
        expect(rFail.status).toBe('rejected');
        expect(rWin.status).toBe('fulfilled');

        // Authoritative SQLite has ONLY txWin's rows; Dexie has ZERO shadow writes!
        expect(await canonicalDb.accounts.get('sq_acc_fail')).toBeUndefined();
        expect((await canonicalDb.accounts.get('sq_acc_win'))?.code).toBe('SW1');
        expect((await canonicalDb.journals.get('sq_jrn_win'))?.voucherNo).toBe('JV-SQ-1');
        expect(await dexieDb.accounts.count()).toBe(0);

        // Backup & restore round-trip on real SQLite preserves migrated v11 classes + committed tx rows
        const backup = await env.handlers.get('db:backup')!(env.mockEvent, token);
        expect(backup.success).toBe(true);
        expect(backup.payload.academicClasses).toHaveLength(1);
        expect(backup.payload.accounts.some((a: any) => a.id === 'sq_acc_win')).toBe(true);
        expect(backup.payload.accounts.some((a: any) => a.id === 'sq_acc_fail')).toBe(false);

        // Reset + Restore from backup verifies full recoverability
        const resetRes = await env.handlers.get('db:reset')!(env.mockEvent, token);
        expect(resetRes.success).toBe(true);
        expect(await canonicalDb.accounts.count()).toBe(0);

        const restoreRes = await env.handlers.get('db:restore')!(
          env.mockEvent,
          token,
          backup.payload,
          'replace',
          {}
        );
        expect(restoreRes.success).toBe(true);
        expect((await canonicalDb.accounts.get('sq_acc_win'))?.code).toBe('SW1');
        expect((await canonicalDb.classes.toArray())[0]?.nameBn).toBe('নবম শ্রেণি');
      } finally {
        env.cleanup();
      }
    });
  });
});
