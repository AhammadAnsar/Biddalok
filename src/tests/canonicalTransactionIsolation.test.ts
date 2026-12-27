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

  describe('A. Dexie (Browser/PWA) Adapter — Strict Scoped Isolation, OCC & Atomicity', () => {
    it('0. rejects legacy zero-argument transaction callbacks immediately at runtime', async () => {
      await expect(
        (canonicalDb.transaction as any)('rw', [canonicalDb.accounts], async () => {
          await canonicalDb.accounts.put({ id: 'acc_legacy', code: 'L1', name: 'Legacy', type: 'asset' });
        })
      ).rejects.toThrow(/Legacy zero-argument transaction callbacks are forbidden/i);

      expect(await dexieDb.accounts.get('acc_legacy')).toBeUndefined();
    });

    it('1. overlapping independent transactions (failing txA + succeeding txB) do NOT lose txB writes or commit txA writes', async () => {
      const txA = canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
        await tx.accounts.put({ id: 'acc_a', code: 'A1', name: 'Tx A', type: 'asset' });
        await delay(30);
        throw new Error('txA intentional rollback');
      });

      const txB = (async () => {
        await delay(5); // Starts while txA is suspended mid-flight
        return canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          await tx.accounts.put({ id: 'acc_b', code: 'B1', name: 'Tx B', type: 'income' });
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
      const txA = canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
        await tx.accounts.put({ id: 'acc_ok', code: 'OK1', name: 'Good Tx', type: 'asset' });
        await delay(35);
        return 'A_OK';
      });

      const txB = (async () => {
        await delay(5);
        return canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          await tx.accounts.put({ id: 'acc_bad', code: 'BAD1', name: 'Aborted Tx', type: 'expense' });
          throw new Error('txB failed after partial write');
        });
      })();

      const [resA, resB] = await Promise.allSettled([txA, txB]);
      expect(resA.status).toBe('fulfilled');
      expect(resB.status).toBe('rejected');

      expect(await dexieDb.accounts.get('acc_ok')).toMatchObject({ id: 'acc_ok', code: 'OK1' });
      expect(await dexieDb.accounts.get('acc_bad')).toBeUndefined();
    });

    it('3. unscoped standalone canonicalDb reads and writes NEVER join an active transaction', async () => {
      let releaseTx!: () => void;
      const holdTx = new Promise<void>((r) => {
        releaseTx = r;
      });
      let txWrote!: () => void;
      const txWroteReady = new Promise<void>((r) => {
        txWrote = r;
      });

      const failingTx = canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
        await tx.accounts.put({ id: 'acc_in_tx', code: 'TX1', name: 'In Tx', type: 'asset' });
        txWrote();
        await holdTx;
        throw new Error('Rollback tx after standalone write');
      });

      await txWroteReady;

      // Standalone read must NOT see uncommitted tx write
      expect(await canonicalDb.accounts.get('acc_in_tx')).toBeUndefined();

      // Standalone write must commit immediately and independently (never absorbed or rolled back by failingTx)
      await canonicalDb.accounts.put({ id: 'acc_standalone', code: 'ST1', name: 'Standalone', type: 'income' });
      expect((await dexieDb.accounts.get('acc_standalone'))?.code).toBe('ST1');

      releaseTx();
      await expect(failingTx).rejects.toThrow('Rollback tx after standalone write');

      expect(await dexieDb.accounts.get('acc_in_tx')).toBeUndefined();
      expect((await dexieDb.accounts.get('acc_standalone'))?.code).toBe('ST1');
    });

    it('4. explicit scoped tx handles run truly concurrently with strict cross-transaction isolation and read-your-own-writes', async () => {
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

      expect((await dexieDb.accounts.get('acc_iso_a'))?.code).toBe('ISO-A');
      expect((await dexieDb.accounts.get('acc_iso_b'))?.code).toBe('ISO-B');
    });

    it('5. same-record concurrent RMW transactions detect conflict at authoritative Dexie boundary (zero lost updates)', async () => {
      await canonicalDb.accounts.put({ id: 'acc_rmw', code: 'BAL-100', name: 'Cash', type: 'asset' });

      let bothRead!: () => void;
      let readCount = 0;
      const allReadPromise = new Promise<void>((r) => {
        bothRead = r;
      });

      const tx1 = canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
        const current = await tx.accounts.get('acc_rmw');
        readCount++;
        if (readCount === 2) bothRead();
        await allReadPromise;
        await tx.accounts.put({ ...current!, code: 'BAL-150' });
        await tx.journals.put({ id: 'jrn_rmw_1', voucherNo: 'JV-RMW-1', status: 'posted' });
        return 'TX1_COMMITTED';
      });

      const tx2 = canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
        const current = await tx.accounts.get('acc_rmw');
        readCount++;
        if (readCount === 2) bothRead();
        await allReadPromise;
        await delay(10); // Ensure tx1 commits first
        await tx.accounts.put({ ...current!, code: 'BAL-200' });
        await tx.journals.put({ id: 'jrn_rmw_2', voucherNo: 'JV-RMW-2', status: 'posted' });
        return 'TX2_COMMITTED';
      });

      const [r1, r2] = await Promise.allSettled([tx1, tx2]);
      expect(r1.status).toBe('fulfilled');
      expect(r2.status).toBe('rejected');
      if (r2.status === 'rejected') {
        expect(String(r2.reason?.message || r2.reason)).toMatch(/CONFLICT:/i);
      }

      // tx1's update is preserved; tx2's conflicting update AND its side-effect journal are atomically rolled back!
      expect((await dexieDb.accounts.get('acc_rmw'))?.code).toBe('BAL-150');
      expect(await dexieDb.journals.get('jrn_rmw_1')).toBeDefined();
      expect(await dexieDb.journals.get('jrn_rmw_2')).toBeUndefined();
    });

    it('6. standalone write racing with an in-flight RMW transaction triggers OCC conflict and preserves standalone write', async () => {
      await canonicalDb.accounts.put({ id: 'acc_race', code: 'V1', name: 'Race', type: 'asset' });

      let txReadDone!: () => void;
      const txReadReady = new Promise<void>((r) => {
        txReadDone = r;
      });
      let resumeTx!: () => void;
      const waitResume = new Promise<void>((r) => {
        resumeTx = r;
      });

      const rmwTx = canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
        const row = await tx.accounts.get('acc_race');
        txReadDone();
        await waitResume;
        await tx.accounts.put({ ...row!, code: 'V2-TX' });
      });

      await txReadReady;
      // Standalone update commits while rmwTx is in-flight
      await canonicalDb.accounts.put({ id: 'acc_race', code: 'V2-STANDALONE', name: 'Race', type: 'asset' });
      resumeTx();

      await expect(rmwTx).rejects.toThrow(/CONFLICT:/i);
      expect((await dexieDb.accounts.get('acc_race'))?.code).toBe('V2-STANDALONE');
    });

    it('7. concurrent writes across 10 overlapping independent transactions commit all 10 records with zero lost updates', async () => {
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

    it('8. legitimate nested savepoint supports rollback without corrupting parent writes AND preserves OCC baseline', async () => {
      await canonicalDb.accounts.put({ id: 'acc_nested_occ', code: 'BASE', name: 'Nested OCC', type: 'asset' });

      await canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
        await tx.accounts.put({ id: 'acc_parent', code: 'P1', name: 'Parent', type: 'asset' });

        await expect(
          tx.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (nestedTx) => {
            expect((await nestedTx.accounts.get('acc_parent'))?.code).toBe('P1');
            await nestedTx.journals.put({ id: 'jrn_nested_fail', voucherNo: 'JV-FAIL', status: 'draft' });
            expect((await nestedTx.journals.get('jrn_nested_fail'))?.voucherNo).toBe('JV-FAIL');
            throw new Error('Nested savepoint aborted');
          })
        ).rejects.toThrow('Nested savepoint aborted');

        expect(await tx.journals.get('jrn_nested_fail')).toBeUndefined();
        expect((await tx.accounts.get('acc_parent'))?.code).toBe('P1');

        await tx.transaction('rw', [canonicalDb.journals], async (nestedOk) => {
          await nestedOk.journals.put({ id: 'jrn_nested_ok', voucherNo: 'JV-OK', status: 'posted' });
        });
        expect((await tx.journals.get('jrn_nested_ok'))?.voucherNo).toBe('JV-OK');
      });

      expect((await dexieDb.accounts.get('acc_parent'))?.code).toBe('P1');
      expect(await dexieDb.journals.get('jrn_nested_fail')).toBeUndefined();
      expect((await dexieDb.journals.get('jrn_nested_ok'))?.voucherNo).toBe('JV-OK');

      // Nested savepoint read baseline must also trigger OCC if modified concurrently
      await expect(
        canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          await tx.transaction('rw', [canonicalDb.accounts], async (nestedTx) => {
            const row = await nestedTx.accounts.get('acc_nested_occ');
            // Concurrent standalone modification
            await canonicalDb.accounts.put({ ...row!, code: 'EXTERNAL' });
            await nestedTx.accounts.put({ ...row!, code: 'NESTED_STALE' });
          });
        })
      ).rejects.toThrow(/CONFLICT:/i);

      expect((await dexieDb.accounts.get('acc_nested_occ'))?.code).toBe('EXTERNAL');
    });

    it('9. enforces RBAC authorization at authoritative boundary inside transactions', async () => {
      // Switch to student role (no finance:manage permission)
      useAuthStore.setState({
        isAuthenticated: true,
        activeRole: 'student',
        currentUser: {
          id: 'usr_student',
          username: 'student1',
          name: 'Student',
          role: 'student',
          isActive: true,
          passHash: '',
          salt: '',
          mustChangePassword: false,
        },
        sessionExpiresAt: Date.now() + 3600_000,
      });

      await expect(
        canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          await tx.accounts.put({ id: 'acc_unauth', code: 'NO', name: 'Denied', type: 'asset' });
        })
      ).rejects.toThrow(/denied|unauthorized|permission/i);

      expect(await dexieDb.accounts.get('acc_unauth')).toBeUndefined();
    });

    it('10. commit failure rejects loudly and leaves database clean for subsequent transactions', async () => {
      const txSpy = vi.spyOn(DatabaseProvider, 'transaction').mockRejectedValueOnce(new Error('Disk I/O commit failure'));

      await expect(
        canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
          await tx.accounts.put({ id: 'acc_commit_fail', code: 'CF1', name: 'Will Fail Commit', type: 'asset' });
        })
      ).rejects.toThrow('Disk I/O commit failure');

      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(await dexieDb.accounts.get('acc_commit_fail')).toBeUndefined();

      txSpy.mockRestore();

      await canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
        await tx.accounts.put({ id: 'acc_after_fail', code: 'AF1', name: 'Recovered', type: 'asset' });
      });
      expect((await dexieDb.accounts.get('acc_after_fail'))?.code).toBe('AF1');
    });
  });

  describe('B. Desktop SQLite (electron/database.cjs) Adapter — Concurrent Isolation, OCC, RBAC, Legacy Upgrade & Backup/Restore', () => {
    it('11. verifies overlapping transactions, standalone isolation, same-record OCC lost-update prevention, nested savepoints, RBAC, legacy v10->v11 upgrade, and backup/restore on real better-sqlite3', async () => {
      const env = loadRealElectronSqliteEnv();
      try {
        const dbDir = path.join(env.tmpDir, 'Database');
        fs.mkdirSync(dbDir, { recursive: true });
        const dbPath = path.join(dbDir, 'biddalok_offline.sqlite');

        // Seed legacy v10 SQLite database with Bengali academic class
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

        // 1. Verify legacy v10 academicClasses migrated cleanly into v11 SQLite table
        const classes = await canonicalDb.classes.toArray();
        expect(classes).toHaveLength(1);
        expect(classes[0].nameBn).toBe('নবম শ্রেণি');

        // 2. Overlapping independent transactions on real SQLite: txFail rolls back, txWin commits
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

        expect(await canonicalDb.accounts.get('sq_acc_fail')).toBeUndefined();
        expect((await canonicalDb.accounts.get('sq_acc_win'))?.code).toBe('SW1');
        expect((await canonicalDb.journals.get('sq_jrn_win'))?.voucherNo).toBe('JV-SQ-1');

        // 3. Same-record concurrent RMW conflict detection on real SQLite (prevents lost updates!)
        await canonicalDb.accounts.put({ id: 'sq_rmw', code: 'SQ-100', name: 'SQLite RMW', type: 'asset' });
        let sqReads = 0;
        let releaseSq!: () => void;
        const waitSqReads = new Promise<void>((r) => {
          releaseSq = r;
        });

        const sqTx1 = canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
          const row = await tx.accounts.get('sq_rmw');
          sqReads++;
          if (sqReads === 2) releaseSq();
          await waitSqReads;
          await tx.accounts.put({ ...row!, code: 'SQ-150' });
          await tx.journals.put({ id: 'sq_jrn_rmw_1', voucherNo: 'JV-SQRMW-1', status: 'posted' });
        });

        const sqTx2 = canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
          const row = await tx.accounts.get('sq_rmw');
          sqReads++;
          if (sqReads === 2) releaseSq();
          await waitSqReads;
          await delay(10);
          await tx.accounts.put({ ...row!, code: 'SQ-200' });
          await tx.journals.put({ id: 'sq_jrn_rmw_2', voucherNo: 'JV-SQRMW-2', status: 'posted' });
        });

        const [sr1, sr2] = await Promise.allSettled([sqTx1, sqTx2]);
        expect(sr1.status).toBe('fulfilled');
        expect(sr2.status).toBe('rejected');
        if (sr2.status === 'rejected') {
          expect(String(sr2.reason?.message || sr2.reason)).toMatch(/CONFLICT:/i);
        }
        expect((await canonicalDb.accounts.get('sq_rmw'))?.code).toBe('SQ-150');
        expect(await canonicalDb.journals.get('sq_jrn_rmw_1')).toBeDefined();
        expect(await canonicalDb.journals.get('sq_jrn_rmw_2')).toBeUndefined();

        // 4. Nested savepoint rollback on real SQLite
        await canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
          await tx.accounts.put({ id: 'sq_parent', code: 'SQP', name: 'Parent', type: 'asset' });
          await expect(
            tx.transaction('rw', [canonicalDb.journals], async (nested) => {
              await nested.journals.put({ id: 'sq_nested_aborted', voucherNo: 'JV-NO', status: 'draft' });
              throw new Error('SQLite nested rollback');
            })
          ).rejects.toThrow('SQLite nested rollback');
        });
        expect((await canonicalDb.accounts.get('sq_parent'))?.code).toBe('SQP');
        expect(await canonicalDb.journals.get('sq_nested_aborted')).toBeUndefined();

        // 5. Authorization enforcement on real SQLite (invalid/missing session token rejected)
        storageMap.set('sessionToken', 'invalid_token_xyz');
        await expect(
          canonicalDb.transaction('rw', [canonicalDb.accounts], async (tx) => {
            await tx.accounts.put({ id: 'sq_unauth', code: 'UA', name: 'Unauth', type: 'asset' });
          })
        ).rejects.toThrow(/Unauthorized|session|denied/i);
        storageMap.set('sessionToken', token);
        expect(await canonicalDb.accounts.get('sq_unauth')).toBeUndefined();

        // Zero Dexie shadow writes on Desktop!
        expect(await dexieDb.accounts.count()).toBe(0);

        // 6. Backup & restore round-trip on real SQLite preserves migrated v11 classes + committed tx rows
        const backup = await env.handlers.get('db:backup')!(env.mockEvent, token);
        expect(backup.success).toBe(true);
        expect(backup.payload.academicClasses).toHaveLength(1);
        expect(backup.payload.accounts.some((a: any) => a.id === 'sq_acc_win')).toBe(true);
        expect(backup.payload.accounts.some((a: any) => a.id === 'sq_rmw' && a.code === 'SQ-150')).toBe(true);
        expect(backup.payload.accounts.some((a: any) => a.id === 'sq_acc_fail')).toBe(false);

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
        expect((await canonicalDb.accounts.get('sq_rmw'))?.code).toBe('SQ-150');
        expect((await canonicalDb.classes.toArray())[0]?.nameBn).toBe('নবম শ্রেণি');
      } finally {
        env.cleanup();
      }
    });
  });
});
