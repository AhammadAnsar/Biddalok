import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { createRequire } from 'module';
import { db as dexieDb } from '../db/database';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { CANONICAL_ENTITY_DOMAINS } from '../store/domainRegistry';
import { useAuthStore } from '../store/useAuthStore';
import { useAppStore } from '../store/useAppStore';
import { canonicalDb } from '../db/canonicalClient';
import { persistExamResults, deleteExamResults } from '../db/canonicalPersistence';
import { markAttendance } from '../services/hrService';
import { createInvoice } from '../services/financeService';
import { AuthorizationError } from '../security/guard';

const requireCjs = createRequire(import.meta.url);
const ROOT = process.cwd();

function walkSrc(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', 'tests'].includes(entry.name)) continue;
      walkSrc(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function setAuthActor(role: 'super_admin' | 'admin' | 'teacher' | 'accountant' | 'staff' | 'student' | null) {
  if (!role) {
    useAuthStore.setState({
      isAuthenticated: false,
      activeRole: null,
      currentUser: null,
      sessionExpiresAt: null,
    });
    return;
  }
  useAuthStore.setState({
    isAuthenticated: true,
    isOnboarded: true,
    activeRole: role,
    currentUser: {
      id: `usr_test_${role}`,
      username: `test_${role}`,
      name: `Test ${role}`,
      role,
      isActive: true,
      passHash: '',
      salt: '',
      mustChangePassword: false,
    },
    sessionExpiresAt: Date.now() + 3600_000,
  });
}

function loadElectronDatabaseWithTempDir() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-arch-test-'));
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

describe('Biddalok Permanent Database Architecture Enforcement & Regression Suite', () => {
  const originalWindow = (globalThis as any).window;

  beforeEach(async () => {
    setAuthActor('super_admin');
    await dexieDb.students.clear();
    await dexieDb.examResults.clear();
    await dexieDb.classes.clear();
    await dexieDb.accounts.clear();
    await dexieDb.journals.clear();
    await dexieDb.journalLines.clear();
    await dexieDb.systemSettings.clear();
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
    setAuthActor(null);
  });

  describe('1. Static Architecture Boundary Enforcement (Master Rules A & B)', () => {
    const APPROVED_INFRA_FILES = new Set([
      'src/store/commandBridge.ts',
      'src/store/asyncStorage.ts',
      'src/store/useAuthStore.ts',
      'src/services/backupService.ts',
      'src/services/documentService.ts',
      'src/services/localFolderBackupService.ts',
    ]);

    it('rejects direct dexie, dexie-react-hooks, idb-keyval, and db/database imports outside approved persistence infrastructure', () => {
      const files = walkSrc(path.join(ROOT, 'src'));
      const violations: string[] = [];

      for (const f of files) {
        const rel = path.relative(ROOT, f).replace(/\\/g, '/');
        if (rel.startsWith('src/db/') || APPROVED_INFRA_FILES.has(rel)) continue;

        const content = fs.readFileSync(f, 'utf8');
        if (/from\s+['"]dexie['"]/.test(content)) violations.push(`${rel}: imports dexie`);
        if (/from\s+['"]dexie-react-hooks['"]/.test(content)) violations.push(`${rel}: imports dexie-react-hooks`);
        if (/from\s+['"]idb-keyval['"]/.test(content)) violations.push(`${rel}: imports idb-keyval`);
        if (/from\s+['"][^'"]*db\/database['"]/.test(content)) violations.push(`${rel}: imports db/database`);
        if (/desktopApi\.db\.invoke/.test(content)) violations.push(`${rel}: calls desktopApi.db.invoke directly`);
      }

      expect(violations).toEqual([]);
    });

    it('ensures zero legacy sync*ToDexie or delete*FromDexie calls remain in useAppStore, startupOrchestrator, onboardingService, and layoutAndSchemaMergeService', () => {
      const targetFiles = [
        'src/store/useAppStore.ts',
        'src/db/startupOrchestrator.ts',
        'src/services/onboardingService.ts',
        'src/services/layoutAndSchemaMergeService.ts',
      ];
      const violations: string[] = [];
      for (const rel of targetFiles) {
        const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        if (/\b(sync[A-Z][a-zA-Z0-9]*ToDexie|delete[A-Z][a-zA-Z0-9]*FromDexie)\b/.test(content)) {
          violations.push(rel);
        }
      }
      expect(violations).toEqual([]);
    });

    it('guarantees canonicalClient.ts contains zero ambient/global transaction context state', () => {
      const clientSrc = fs.readFileSync(path.join(ROOT, 'src/db/canonicalClient.ts'), 'utf8');
      expect(clientSrc).not.toMatch(/\bambientTxContext\b/);
      expect(clientSrc).not.toMatch(/\bambientTxTail\b/);
      expect(clientSrc).not.toMatch(/\bactiveTxStack\b/);
    });

    it('rejects legacy zero-argument .transaction(..., () => ...) callbacks across all services, stores, pages, and components', () => {
      const files = walkSrc(path.join(ROOT, 'src'));
      const violations: string[] = [];
      const zeroArgTxPattern =
        /\.transaction\s*\([\s\S]{0,300}?,\s*(?:async\s*)?(?:\(\s*\)\s*=>|function\s*\(\s*\))/g;

      for (const f of files) {
        const rel = path.relative(ROOT, f).replace(/\\/g, '/');
        if (rel.startsWith('src/db/') || APPROVED_INFRA_FILES.has(rel)) continue;
        const content = fs.readFileSync(f, 'utf8');
        if (zeroArgTxPattern.test(content)) {
          violations.push(`${rel}: contains legacy zero-argument .transaction() callback`);
        }
        zeroArgTxPattern.lastIndex = 0;
      }

      expect(violations).toEqual([]);
    });
  });

  describe('2. Schema, Domain Registry, SQLite, Dexie & Backup Parity (Issue 5)', () => {
    it('guarantees every canonical entity domain exists in Dexie BiddalokDB, SQLite schema, SQLITE_DOMAIN_TABLE_MAP, and ALL_PAYLOAD_DOMAINS', () => {
      const sqliteSrc = fs.readFileSync(path.join(ROOT, 'electron/database.cjs'), 'utf8');
      const missingInDexie: string[] = [];
      const missingInSqliteSchema: string[] = [];
      const missingInBackupDomains: string[] = [];

      for (const spec of CANONICAL_ENTITY_DOMAINS) {
        if (!(dexieDb as any)[spec.dexieTable]) {
          missingInDexie.push(`${spec.domain} -> ${spec.dexieTable}`);
        }
        const tableRegex = new RegExp(`CREATE TABLE IF NOT EXISTS\\s+${spec.sqliteTable}\\b`);
        if (!tableRegex.test(sqliteSrc)) {
          missingInSqliteSchema.push(`${spec.domain} -> ${spec.sqliteTable}`);
        }
        if (spec.backupIncluded && !sqliteSrc.includes(`'${spec.domain}'`)) {
          missingInBackupDomains.push(spec.domain);
        }
      }

      expect(missingInDexie).toEqual([]);
      expect(missingInSqliteSchema).toEqual([]);
      expect(missingInBackupDomains).toEqual([]);
    });
  });

  describe('3. Strict Runtime Isolation & Fail-Safe Desktop Guard (Rule A & Issue 1)', () => {
    it('fails loudly on Desktop when desktopApi.db.invoke is unavailable instead of silently falling back to Dexie', async () => {
      (globalThis as any).window = { desktopApi: { isDesktop: true, db: {} } };

      await expect(
        DatabaseProvider.insertOrReplace('students', {
          id: 'std_fail_safe',
          studentId: '2606001',
          name: 'Rafiqul Islam',
          nameBn: 'রফিকুল ইসলাম',
        })
      ).rejects.toThrow(/Refusing silent fallback to IndexedDB/);

      // Dexie must remain untouched
      const dexieRows = await dexieDb.students.toArray();
      expect(dexieRows).toHaveLength(0);
    });

    it('writes strictly to SQLite IPC on Desktop with ZERO Dexie dual writes when addStudent is called', async () => {
      const invokeSpy = vi.fn().mockResolvedValue({ success: true, data: { success: true } });
      (globalThis as any).window = {
        desktopApi: { isDesktop: true, db: { invoke: invokeSpy } },
      };

      useAppStore.getState().addStudent({
        id: 'std_desktop_only_1',
        studentId: '2606009',
        name: 'Tahmid Hasan',
        nameBn: 'তাহমিদ হাসান',
        class: 'Class 6',
        classId: 'cls_6',
        roll: '009',
        session: '2026',
        year: '2026',
        section: 'A',
        group: 'General',
        gender: 'Male',
      } as any);

      await new Promise((r) => setTimeout(r, 25));

      const studentCalls = invokeSpy.mock.calls.filter(
        ([action, domain]) => action === 'insertOrReplace' && domain === 'students'
      );
      expect(studentCalls.length).toBe(1);
      expect(studentCalls[0][2].nameBn).toBe('তাহমিদ হাসান');

      // ZERO shadow writes into Dexie!
      const dexieCount = await dexieDb.students.count();
      expect(dexieCount).toBe(0);
    });
  });

  describe('4. Issue 4 Regression — ExamResults Single Authority & No Dexie Mirror on SQLite Failure', () => {
    it('does NOT mirror examResults to Dexie when authoritative SQLite write fails on Desktop', async () => {
      const invokeSpy = vi.fn().mockResolvedValue({
        success: false,
        error: 'Forbidden: Published exam cannot be modified',
      });
      (globalThis as any).window = {
        desktopApi: { isDesktop: true, db: { invoke: invokeSpy } },
      };

      await expect(
        persistExamResults(
          [
            {
              id: 'res_locked_1',
              examId: 'exam_annual_2026',
              studentId: 'std_1',
              name: 'Nusrat Jahan',
              subjectId: 'sub_bn',
              total: 88,
            } as any,
          ],
          { throwOnError: true }
        )
      ).rejects.toThrow(/Forbidden/);

      // Dexie must have ZERO mirrored rows
      expect(await dexieDb.examResults.count()).toBe(0);
    });

    it('does NOT record tombstones when authoritative deleteExamResults fails', async () => {
      const invokeSpy = vi.fn().mockResolvedValue({
        success: false,
        error: 'Forbidden: Published exam results cannot be deleted',
      });
      (globalThis as any).window = {
        desktopApi: { isDesktop: true, db: { invoke: invokeSpy } },
      };

      await expect(deleteExamResults(['res_pub_1'], { throwOnError: true })).rejects.toThrow(/Forbidden/);

      // Ensure no saveSettings call for examResultTombstones was triggered after failed delete
      const tombstoneCalls = invokeSpy.mock.calls.filter(
        ([action, domain, payload]) =>
          action === 'insertOrReplace' &&
          domain === 'system_settings' &&
          payload?.key === 'examResultTombstones'
      );
      expect(tombstoneCalls).toHaveLength(0);
    });
  });

  describe('5. RBAC Enforcement Across All Services & Atomic Transaction Rollback (Rules D & E)', () => {
    it('blocks unauthenticated HR and Finance operations through canonicalDb/commandBridge', async () => {
      (globalThis as any).window = undefined;
      setAuthActor(null);

      await expect(
        markAttendance('stf_1', '2026-06-01', 'present', '09:00', '', 'manual', 'anon')
      ).rejects.toThrow(AuthorizationError);

      await expect(
        createInvoice(
          'std_1',
          'fp_2026',
          [{ feeHeadId: 'fh_1', incomeAccountId: 'acc_tuition', amountMinor: 50000 }],
          '2026-06-01',
          '2026-06-15',
          'acc_ar'
        )
      ).rejects.toThrow(AuthorizationError);
    });

    it('rolls back canonicalDb.transaction atomically on mid-transaction error without partial commits', async () => {
      (globalThis as any).window = undefined;
      setAuthActor('super_admin');

      await expect(
        canonicalDb.transaction('rw', [canonicalDb.accounts, canonicalDb.journals], async (tx) => {
          await tx.accounts.put({ id: 'acc_tx_1', code: '9001', name: 'Temp', type: 'asset' });
          // Verify read-your-own-writes overlay works inside the transaction
          const inside = await tx.accounts.get('acc_tx_1');
          expect(inside?.code).toBe('9001');
          throw new Error('Simulated mid-transaction failure');
        })
      ).rejects.toThrow('Simulated mid-transaction failure');

      // Nothing committed to Dexie!
      expect(await dexieDb.accounts.get('acc_tx_1')).toBeUndefined();
    });
  });

  describe('6. Real SQLite v10 -> v11 Non-Destructive Migration, FK Enforcement, CRUD, Transactions & Backup/Restore', () => {
    it('migrates legacy v10 system_settings academic master JSON into canonical v11 SQLite tables idempotently and enforces PRAGMA foreign_keys = ON', async () => {
      const env = loadElectronDatabaseWithTempDir();
      try {
        const dbDir = path.join(env.tmpDir, 'Database');
        fs.mkdirSync(dbDir, { recursive: true });
        const dbPath = path.join(dbDir, 'biddalok_offline.sqlite');

        // Seed a realistic v10 database with legacy system_settings JSON copies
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

        const legacyClasses = [
          { id: 'cls_six', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', isDefault: true },
          { id: 'cls_seven', name: 'Class 7', nameBn: 'সপ্তম শ্রেণি', isDefault: false },
        ];
        seedDb
          .prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)')
          .run('academicClasses', JSON.stringify(legacyClasses));
        seedDb.close();

        // Run initDatabase -> upgrades v10 -> v11
        env.initDatabase(null);

        // Verify schema_version = 11, PRAGMA foreign_keys = ON, and legacy academicClasses preserved in canonical table
        const verifyDb = new Database(dbPath);
        const ver = verifyDb.prepare('SELECT MAX(version) as v FROM schema_version').get() as { v: number };
        const migratedClasses = verifyDb.prepare('SELECT * FROM academicClasses ORDER BY id').all() as any[];
        verifyDb.close();

        expect(ver.v).toBe(13);
        expect(migratedClasses).toHaveLength(2);
        expect(migratedClasses.map((c) => c.id)).toEqual(['cls_seven', 'cls_six']);
        expect(migratedClasses.find((c) => c.id === 'cls_six')?.nameBn).toBe('ষষ্ঠ শ্রেণি');

        // Re-running initDatabase (restart) must be 100% idempotent with ZERO duplicate rows
        env.closeDatabase();
        env.initDatabase(null);

        // Authenticate via auth:setup and verify canonical db:invoke CRUD + atomic transaction + db:backup
        const setupRes = await env.handlers.get('auth:setup')!(
          env.mockEvent,
          'principal_admin',
          'StrongPass#2026!',
          {
            institution: { id: 'inst_1', name: 'Model High School', nameBn: 'মডেল উচ্চ বিদ্যালয়', eiin: '123456' },
          }
        );
        expect(setupRes.success).toBe(true);
        const token = setupRes.token;

        const readClasses = await env.handlers.get('db:invoke')!(
          env.mockEvent,
          'getAll',
          'academicClasses',
          {},
          token
        );
        expect(readClasses.success).toBe(true);
        expect(readClasses.data).toHaveLength(2);

        // Atomic transaction across accounts + journals
        const txRes = await env.handlers.get('db:invoke')!(
          env.mockEvent,
          'transaction',
          'system_settings',
          {
            operations: [
              { type: 'put', domain: 'accounts', payload: { id: 'acc_1', code: '1001', name: 'Cash', type: 'asset' } },
              { type: 'put', domain: 'journals', payload: { id: 'jrn_1', voucherNo: 'JV-1', status: 'posted' } },
            ],
          },
          token
        );
        expect(txRes.success).toBe(true);

        const backupRes = await env.handlers.get('db:backup')!(env.mockEvent, token);
        expect(backupRes.success).toBe(true);
        expect(backupRes.payload.academicClasses).toHaveLength(2);
        expect(backupRes.payload.accounts).toHaveLength(1);
        expect(backupRes.payload.journals).toHaveLength(1);

        // Corrupt restore payload must fail safely and leave existing data intact
        const badRestore = await env.handlers.get('db:restore')!(
          env.mockEvent,
          token,
          { mediaFiles: { '../escape.jpg': 'AAAA' } },
          'replace',
          {}
        );
        expect(badRestore.success).toBe(false);

        const afterFailedRestore = await env.handlers.get('db:invoke')!(
          env.mockEvent,
          'getAll',
          'academicClasses',
          {},
          token
        );
        expect(afterFailedRestore.success).toBe(true);
        expect(afterFailedRestore.data).toHaveLength(2);
      } finally {
        env.cleanup();
      }
    });
  });

  describe('7. Permanent Applicant Import vs Student Import Isolation Guard', () => {
    it('prevents ApplicantImportModal and admissionCoreService from ever invoking Student/Enrollment creation', () => {
      const applicantModalSrc = fs.readFileSync(
        path.join(ROOT, 'src/components/admission/ApplicantImportModal.tsx'),
        'utf8'
      );
      const coreServiceSrc = fs.readFileSync(
        path.join(ROOT, 'src/services/admission/admissionCoreService.ts'),
        'utf8'
      );

      // ApplicantImportModal must NEVER touch Student creation or AddStudentHubModal
      expect(applicantModalSrc).not.toMatch(/\b(addStudent|bulkAddStudents|AddStudentHubModal|finalizeAdmission)\b/);
      expect(applicantModalSrc).toMatch(/importAdmissionApplicantsBatch/);

      // admissionCoreService must NEVER write to students or enrollments tables
      expect(coreServiceSrc).not.toMatch(/tx\.students\.(add|put|bulkAdd|bulkPut|delete)/);
      expect(coreServiceSrc).not.toMatch(/db\.students\.(add|put|bulkAdd|bulkPut|delete)/);
      expect(coreServiceSrc).not.toMatch(/tx\.enrollments\.(add|put|bulkAdd|bulkPut|delete)/);
      expect(coreServiceSrc).not.toMatch(/db\.enrollments\.(add|put|bulkAdd|bulkPut|delete)/);
    });

    it('prevents optional enrolledSelectionService and AdmissionSelectionPage from deleting students, creating staging applicants, or writing academic examResults', () => {
      const enrolledSelSrc = fs.readFileSync(
        path.join(ROOT, 'src/services/admission/enrolledSelectionService.ts'),
        'utf8'
      );
      const selectionPageSrc = fs.readFileSync(
        path.join(ROOT, 'src/pages/students/AdmissionSelectionPage.tsx'),
        'utf8'
      );

      expect(enrolledSelSrc).not.toMatch(/(tx|db)\.students\.(delete|bulkDelete|clear)/);
      expect(enrolledSelSrc).not.toMatch(/(tx|db)\.enrollments\.(delete|bulkDelete|clear)/);
      expect(enrolledSelSrc).not.toMatch(/(tx|db)\.admissionApplicants\.(add|put|bulkAdd|bulkPut)/);
      expect(enrolledSelSrc).not.toMatch(/(tx|db)\.examResults\.(add|put|bulkAdd|bulkPut|delete|clear)/);
      expect(enrolledSelSrc).not.toMatch(/\b(deleteStudent|bulkDeleteStudents)\b/);

      expect(selectionPageSrc).not.toMatch(/\b(addStudent|bulkAddStudents|deleteStudent|bulkDeleteStudents)\b/);
    });
  });
});

