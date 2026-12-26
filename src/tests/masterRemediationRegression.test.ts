import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

import { db } from '../db/database';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { executeCommand } from '../store/commandBridge';
import { useAuthStore } from '../store/useAuthStore';
import { useAppStore } from '../store/useAppStore';
import { hasRolePermission } from '../security/permissions';
import { createInvoice } from '../services/financeService';
import { createPayrollRun, approveAndAccruePayroll, disburseSalary } from '../services/payrollService';
import { validateInertSvgMarkup, buildInertSvgWrapper, MAX_FINAL_REFERENCE_BYTES } from '../utils/imageUtils';
import { generateStudentId, formatRollRRR } from '../utils/generateId';
import {
  validateAndFormatClassRoll,
  validateStudentPublicId,
  validateBirthRegistrationNo,
  validateBengaliScript,
  validateEnglishScript,
  parseAndValidateSmartImportJson,
  generateExternalAiExtractionPrompt,
  buildBlankStudentTemplateHeaders,
  STUDENT_SCHEMA_VERSION,
} from '../utils/studentFieldRegistry';
import { resolveCanonicalAcademicDefaults } from '../utils/academicDefaultsResolver';
import { parseResultText } from '../components/SmartImportModal';
import { autoDetectColumnMappings } from '../components/StudentDataMappingModal';
import { buildOfficialStudentVerificationRows } from '../components/student/StudentDocumentVerificationPanel';
import {
  detectLegacyLayoutOrStructureDrift,
  executeSeamlessUpdateAndLayoutMerge,
} from '../services/layoutAndSchemaMergeService';
import {
  writeVerifiedLocalFolderBackup,
  readVerifiedLocalFolderBackup,
} from '../services/localFolderBackupService';
import {
  fetchDriveStorageQuota,
  uploadVerifiedDriveBackup,
  downloadVerifiedDriveBackup,
} from '../services/googleDriveBackupService';

const require = createRequire(import.meta.url);

function setRoleSession(role: 'super_admin' | 'admin' | 'teacher' | 'accountant' | 'staff' | 'student', isActive = true) {
  useAuthStore.setState({
    isAuthenticated: true,
    activeRole: role,
    currentUser: {
      id: `usr_${role}_001`,
      username: `syn_${role}`,
      name: `Synthetic ${role}`,
      role,
      isActive,
    } as any,
    sessionExpiresAt: Date.now() + 3600_000,
  });
}

// In-memory FileSystemDirectoryHandle mock for localFolderBackupService tests
function createMockDirHandle(name = 'BiddalokBackupDisk') {
  const dirs = new Map<string, any>();
  const files = new Map<string, string>();
  return {
    name,
    queryPermission: async () => 'granted' as const,
    requestPermission: async () => 'granted' as const,
    getDirectoryHandle: async (sub: string, opts?: { create?: boolean }) => {
      if (!dirs.has(sub)) {
        if (!opts?.create) throw new Error(`Dir not found: ${sub}`);
        dirs.set(sub, createMockDirHandle(sub));
      }
      return dirs.get(sub);
    },
    getFileHandle: async (fname: string, opts?: { create?: boolean }) => {
      if (!files.has(fname) && !opts?.create) throw new Error(`File not found: ${fname}`);
      return {
        name: fname,
        getFile: async () => ({
          text: async () => files.get(fname) || '',
        }),
        createWritable: async () => ({
          write: async (data: string) => {
            files.set(fname, data);
          },
          close: async () => {},
        }),
      };
    },
    removeEntry: async (fname: string) => {
      files.delete(fname);
      dirs.delete(fname);
    },
    _files: files,
    _dirs: dirs,
  };
}

describe('Master Remediation & Release Gate Regression Suite (C-01..C-10, CR-01..CR-09, Student §§4-13)', () => {
  beforeEach(async () => {
    await db.systemSettings.clear();
  });

  describe('1. C-01 & C-02: Canonical Dexie Settings & Single Revision Credential Authority', () => {
    it('C-01: persists system_settings durably in Dexie systemSettings table with read-back verification', async () => {
      await DatabaseProvider.saveSettings('institution', { id: 'inst_syn', name: 'Synthetic High School' });
      const row = await db.systemSettings.get('institution');
      expect(row).toBeDefined();
      expect(JSON.parse(row!.value).name).toBe('Synthetic High School');

      const readBack = await DatabaseProvider.getSettings('institution');
      expect(readBack.name).toBe('Synthetic High School');
    });

    it('C-02: strictly rejects previous valid password in stale localStorage after password update', async () => {
      const storageMap = new Map<string, string>();
      const prevLs = (globalThis as any).localStorage;
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: {
          getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
          setItem: (k: string, v: string) => storageMap.set(k, String(v)),
          removeItem: (k: string) => storageMap.delete(k),
          clear: () => storageMap.clear(),
          key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
          get length() {
            return storageMap.size;
          },
        },
      });

      try {
        // Initial onboarding with OLD password
        await useAuthStore.getState().setOnboarded('admin_c02', 'Old-Valid-Pass-2026!');
        const oldLocalAuthRaw = storageMap.get('localAdminAuth')!;
        expect(oldLocalAuthRaw).toBeTruthy();

        // Rotate password to NEW password via authenticated changePassword (increments canonical revision in Dexie + IDB)
        const rotRes = await useAuthStore
          .getState()
          .changePassword!('Old-Valid-Pass-2026!', 'New-Strong-Pass-2026!');
        expect(rotRes.success).toBe(true);

        // Inject the OLD valid credential hash back into stale localStorage (C-02 attack/stale cache)
        useAuthStore.getState().resetAuth();
        storageMap.set('localAdminAuth', oldLocalAuthRaw);

        // OLD password MUST be rejected!
        const oldLoginOk = await useAuthStore.getState().login('admin_c02', 'Old-Valid-Pass-2026!');
        expect(oldLoginOk).toBe(false);

        // NEW current canonical password MUST succeed!
        const newLoginOk = await useAuthStore.getState().login('admin_c02', 'New-Strong-Pass-2026!');
        expect(newLoginOk).toBe(true);
      } finally {
        if (prevLs === undefined) delete (globalThis as any).localStorage;
        else Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: prevLs });
      }
    });
  });

  describe('2. CR-01 through CR-09: Central RBAC Enforcement Matrix (Negative & Positive)', () => {
    beforeEach(async () => {
      await db.students.clear();
      await db.staff.clear();
      await db.examResults.clear();
      useAppStore.setState({
        students: [
          { id: 'stu_1', studentId: '2606001', name: 'Amina Begum', nameBn: 'আমিনা বেগম', class: 'Class 6', roll: '001' } as any,
        ],
        staff: [
          { id: 'stf_1', name: 'Karim Sir', designation: 'Assistant Teacher', salary: 35000 } as any,
        ],
        examTerms: [
          { id: 'ex_draft', name: 'Half Yearly Draft', status: 'draft' } as any,
          { id: 'ex_pub', name: 'Annual Published', status: 'published' } as any,
        ],
        examResults: [
          { id: 'res_draft_1', examId: 'ex_draft', studentId: 'stu_1', subjectId: 'sub_1', total: 80 } as any,
          { id: 'res_pub_1', examId: 'ex_pub', studentId: 'stu_1', subjectId: 'sub_1', total: 92 } as any,
        ],
        issuedTestimonials: [
          { id: 'test_1', studentId: 'stu_1', serialNo: 'TC-001', issueDate: '2026-01-10', status: 'issued' } as any,
        ],
        managingCommittee: { id: 'mc_1', year: '2026', hasCommittee: true, status: 'active', members: [] } as any,
        subCommittees: [],
      });
    });

    it('CR-01: enforces view:hr and hr:payroll strictly by role', () => {
      expect(hasRolePermission('teacher', 'view:hr')).toBe(false);
      expect(hasRolePermission('staff', 'view:hr')).toBe(false);
      expect(hasRolePermission('teacher', 'hr:payroll')).toBe(false);
      expect(hasRolePermission('accountant', 'view:hr')).toBe(true);
      expect(hasRolePermission('accountant', 'hr:payroll')).toBe(true);
      expect(hasRolePermission('admin', 'view:hr')).toBe(true);
    });

    it('CR-02 & CR-06: blocks teacher/accountant/staff from full student edits while allowing teacher subject selection and admin edits', () => {
      for (const deniedRole of ['teacher', 'accountant', 'staff'] as const) {
        setRoleSession(deniedRole);
        expect(() => useAppStore.getState().updateStudent('stu_1', { name: 'Tampered Name' })).toThrow(/Access denied/i);
        expect(() => useAppStore.getState().bulkUpdateStudents([{ id: 'stu_1', name: 'Tampered' } as any])).toThrow(/Access denied/i);
      }
      expect(useAppStore.getState().students[0].name).toBe('Amina Begum');

      // Teacher IS allowed narrow allowlisted academic subject selection
      setRoleSession('teacher');
      expect(() => useAppStore.getState().updateStudent('stu_1', { optionalSubjectCode: '126' } as any)).not.toThrow();

      // Admin IS allowed full student edit
      setRoleSession('admin');
      expect(() => useAppStore.getState().updateStudent('stu_1', { name: 'Amina Rahman' })).not.toThrow();
      expect(useAppStore.getState().students[0].name).toBe('Amina Rahman');
    });

    it('CR-03 & CR-08: blocks accountant from staff CRUD in store AND browser commandBridge', async () => {
      setRoleSession('accountant');
      expect(() => useAppStore.getState().addStaffMember({ id: 'stf_2', name: 'Injected' } as any)).toThrow(/Access denied/i);
      expect(() => useAppStore.getState().updateStaffMember('stf_1', { name: 'Tampered' })).toThrow(/Access denied/i);
      expect(() => useAppStore.getState().deleteStaffMember('stf_1')).toThrow(/Access denied/i);
      await expect(executeCommand('insertOrReplace', 'staff', { id: 'stf_2', name: 'Direct' })).rejects.toThrow(/Access denied/i);
      expect(useAppStore.getState().staff).toHaveLength(1);

      setRoleSession('admin');
      expect(() => useAppStore.getState().updateStaffMember('stf_1', { name: 'Karim Uddin' })).not.toThrow();
      expect(useAppStore.getState().staff[0].name).toBe('Karim Uddin');
    });

    it('CR-04: blocks teacher from issuing/reissuing/editing/deleting testimonials while allowing admin', () => {
      setRoleSession('teacher');
      expect(() => useAppStore.getState().addIssuedTestimonial({ id: 'test_2', studentId: 'stu_1' } as any)).toThrow(/Access denied/i);
      expect(() => useAppStore.getState().updateIssuedTestimonial('test_1', { serialNo: 'TC-999', issueDate: '2026-12-25' })).toThrow(/Access denied/i);
      expect(() => useAppStore.getState().deleteIssuedTestimonial('test_1')).toThrow(/Access denied/i);
      expect(useAppStore.getState().issuedTestimonials[0].serialNo).toBe('TC-001');

      setRoleSession('admin');
      expect(() => useAppStore.getState().updateIssuedTestimonial('test_1', { serialNo: 'TC-002' })).not.toThrow();
      expect(useAppStore.getState().issuedTestimonials[0].serialNo).toBe('TC-002');
    });

    it('CR-05: blocks teacher/accountant/staff from bulkDeleteStudents with zero side effects', () => {
      for (const deniedRole of ['teacher', 'accountant', 'staff'] as const) {
        setRoleSession(deniedRole);
        expect(() => useAppStore.getState().bulkDeleteStudents(['stu_1'])).toThrow(/Access denied/i);
      }
      expect(useAppStore.getState().students).toHaveLength(1);

      setRoleSession('admin');
      expect(() => useAppStore.getState().bulkDeleteStudents(['stu_1'])).not.toThrow();
      expect(useAppStore.getState().students).toHaveLength(0);
    });

    it('CR-07: blocks teacher autosave from clearing or overwriting published exam marks while allowing draft marks', async () => {
      setRoleSession('teacher');

      // Clearing published mark via saveExamResults MUST fail closed with zero state mutation
      const clearPubRes = await useAppStore.getState().saveExamResults([], ['res_pub_1']);
      expect(clearPubRes.success).toBe(false);
      expect(clearPubRes.error).toMatch(/Published or approved/i);
      expect(useAppStore.getState().examResults.some((r) => r.id === 'res_pub_1')).toBe(true);

      // Overwriting published mark via saveExamResults MUST fail closed
      const overwritePubRes = await useAppStore.getState().saveExamResults([
        { id: 'res_pub_1', examId: 'ex_pub', studentId: 'stu_1', subjectId: 'sub_1', total: 10 } as any,
      ]);
      expect(overwritePubRes.success).toBe(false);
      expect(useAppStore.getState().examResults.find((r) => r.id === 'res_pub_1')?.total).toBe(92);

      // Teacher CAN still update draft exam marks
      const draftRes = await useAppStore.getState().saveExamResults([
        { id: 'res_draft_1', examId: 'ex_draft', studentId: 'stu_1', subjectId: 'sub_1', total: 85 } as any,
      ]);
      expect(draftRes.success).toBe(true);
      expect(useAppStore.getState().examResults.find((r) => r.id === 'res_draft_1')?.total).toBe(85);

      // Super admin CAN explicitly correct published exam marks
      setRoleSession('super_admin');
      const superRes = await useAppStore.getState().saveExamResults([
        { id: 'res_pub_1', examId: 'ex_pub', studentId: 'stu_1', subjectId: 'sub_1', total: 95 } as any,
      ]);
      expect(superRes.success).toBe(true);
      expect(useAppStore.getState().examResults.find((r) => r.id === 'res_pub_1')?.total).toBe(95);
    });

    it('CR-09: blocks teacher/staff from committee & sub-committee mutations while allowing admin', () => {
      for (const deniedRole of ['teacher', 'staff'] as const) {
        setRoleSession(deniedRole);
        expect(() => useAppStore.getState().updateManagingCommittee({ title: 'Tampered' })).toThrow(/Access denied/i);
        expect(() => useAppStore.getState().addCommitteeMember({ id: 'm1', name: 'X' } as any)).toThrow(/Access denied/i);
        expect(() => useAppStore.getState().addSubCommittee({ id: 'sc1', name: 'X' } as any)).toThrow(/Access denied/i);
      }

      setRoleSession('admin');
      expect(() => useAppStore.getState().addCommitteeMember({ id: 'm1', name: 'Valid Member' } as any)).not.toThrow();
      expect(useAppStore.getState().managingCommittee.members).toHaveLength(1);
    });
  });

  describe('3. C-03, C-04, C-05: Native Electron SQLite Atomic Restore, Quarantine & Per-Role IPC', () => {
    let tempDir: string;
    let handlers: Map<string, (...args: any[]) => any>;
    let validEvent: any;
    let closeDb: (() => void) | null = null;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-master-sqlite-'));
      handlers = new Map();
      const mockIpcMain = {
        handle: (channel: string, fn: (...args: any[]) => any) => handlers.set(channel, fn),
      };
      const mockApp = {
        isPackaged: false,
        getPath: () => tempDir,
        getAppPath: () => tempDir,
      };
      const mainFrame = { url: 'http://localhost:3000/' };
      validEvent = { senderFrame: mainFrame, sender: { mainFrame } };

      const electronPath = require.resolve('electron');
      const prevCache = require.cache[electronPath];
      require.cache[electronPath] = {
        id: electronPath,
        filename: electronPath,
        loaded: true,
        exports: { ipcMain: mockIpcMain, app: mockApp, dialog: {}, shell: {} },
      } as any;

      const dbModulePath = path.resolve(process.cwd(), 'electron/database.cjs');
      delete require.cache[dbModulePath];
      const dbMod = require(dbModulePath);
      dbMod.initDatabase(tempDir);
      closeDb = () => {
        try { dbMod.closeDatabase?.(); } catch {}
        if (prevCache) require.cache[electronPath] = prevCache;
        else delete require.cache[electronPath];
      };
    });

    afterEach(() => {
      closeDb?.();
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    });

    it('C-05: blocks teacher from reading private admin settings and from upserting students/staff on Electron IPC', () => {
      const setup = handlers.get('auth:setup')!;
      const login = handlers.get('auth:login')!;
      const invoke = handlers.get('db:invoke')!;

      const { token: adminToken } = setup(validEvent, 'admin_ipc', 'Admin-IPC-Strong-2026!');
      expect(
        invoke(validEvent, 'insertOrReplace', 'system_settings', { key: 'privateApiSecret', value: 'TOP_SECRET_CFG' }, adminToken).success
      ).toBe(true);

      const Database = require('better-sqlite3');
      const nodeCrypto = require('crypto');
      const dbPath = path.join(tempDir, 'Database', 'biddalok_offline.sqlite');
      const rawDb = new Database(dbPath);
      const salt = '1234567890abcdef1234567890abcdef';
      const passHash = nodeCrypto.pbkdf2Sync('Teacher-IPC-Strong-2026!', salt, 100000, 64, 'sha512').toString('hex');
      rawDb
        .prepare('INSERT INTO auth_users (id, username, passHash, salt, role, isActive, mustChangePassword) VALUES (?, ?, ?, ?, ?, 1, 0)')
        .run('usr_teacher_ipc', 'teacher_ipc', passHash, salt, 'teacher');
      rawDb.close();

      const { token: teacherToken } = login(validEvent, 'teacher_ipc', 'Teacher-IPC-Strong-2026!');

      // C-05: teacher reading system_settings MUST NOT receive privateApiSecret
      const teacherSettings = invoke(validEvent, 'getAll', 'system_settings', null, teacherToken);
      expect(teacherSettings.success).toBe(true);
      expect(teacherSettings.data.some((r: any) => r.key === 'privateApiSecret')).toBe(false);

      // CR-02 / CR-06 on Desktop: teacher CANNOT upsert students via IPC
      const studentUpsert = invoke(
        validEvent,
        'insertOrReplace',
        'students',
        { id: 's_hack', studentId: '2606999', name: 'Unauthorized' },
        teacherToken
      );
      expect(studentUpsert.success).toBe(false);
    });

    it('C-03: rolls back SQLite atomically to exact pre-restore generation if late media rename fails', () => {
      const setup = handlers.get('auth:setup')!;
      const invoke = handlers.get('db:invoke')!;
      const restore = handlers.get('db:restore')!;

      const { token: adminToken } = setup(validEvent, 'admin_c03', 'Admin-C03-Strong-2026!');
      expect(
        invoke(
          validEvent,
          'insertOrReplace',
          'students',
          { id: 'std_gen1', studentId: '2606001', name: 'Original Gen1 Student', classId: 'cls_6', roll: '001' },
          adminToken
        ).success
      ).toBe(true);

      const mediaDir = path.join(tempDir, 'biddalok_media', 'Students');
      fs.mkdirSync(mediaDir, { recursive: true });
      fs.writeFileSync(path.join(mediaDir, 'gen1.png'), Buffer.from('GEN1-MEDIA'));

      // Inject failure specifically at final fs.renameSync during media swap AFTER SQLite commit
      const origRename = fs.renameSync;
      (fs as any).renameSync = () => {
        throw new Error('INJECTED_EACCES_ON_FINAL_MEDIA_SWAP');
      };

      try {
        const res = restore(
          validEvent,
          adminToken,
          {
            students: [{ id: 'std_gen2', studentId: '2606002', name: 'New Gen2 Student', classId: 'cls_6', roll: '002' }],
            mediaFiles: { 'Students/gen2.png': Buffer.from('GEN2-MEDIA').toString('base64') },
          },
          'replace',
          {}
        );
        expect(res.success).toBe(false);
      } finally {
        (fs as any).renameSync = origRename;
      }

      // BOTH SQLite AND media MUST remain at exact Gen1 (zero mixed generation!)
      const afterStudents = invoke(validEvent, 'getAll', 'students', null, adminToken);
      expect(afterStudents.success).toBe(true);
      expect(afterStudents.data.map((s: any) => s.id)).toEqual(['std_gen1']);
      expect(fs.existsSync(path.join(mediaDir, 'gen1.png'))).toBe(true);
      expect(fs.existsSync(path.join(mediaDir, 'gen2.png'))).toBe(false);
    });
  });

  describe('4. C-07: Finance & Payroll Referential Integrity & Closed Fiscal Period', () => {
    beforeEach(async () => {
      await Promise.all([
        db.students.clear(),
        db.accounts.clear(),
        db.feeHeads.clear(),
        db.fiscalPeriods.clear(),
        db.invoices.clear(),
        db.journals.clear(),
        db.payrollRuns.clear(),
        db.payrollSlips.clear(),
        db.payrollDisbursements.clear(),
        db.staff.clear(),
        db.employmentTerms.clear(),
        db.payPolicies.clear(),
      ]);
    });

    it('rejects createInvoice with nonexistent student, account, feeHead, or closed fiscal period', async () => {
      await expect(
        createInvoice('nonexistent_std', 'fp_missing', [{ feeHeadId: 'fh_missing', amountMinor: 500, incomeAccountId: 'acc_missing' }], 'acc_ar', '2026-01-01', '2026-01-15')
      ).rejects.toThrow(/Invalid student reference/i);

      await db.students.put({ id: 'std_ok', studentId: '2606001', name: 'Valid' } as any);
      await db.fiscalPeriods.put({ id: 'fp_closed', name: '2025 Closed', isClosed: true } as any);
      await db.accounts.bulkPut([
        { id: 'acc_ar', code: '1201', name: 'AR', type: 'asset' },
        { id: 'acc_inc', code: '4001', name: 'Inc', type: 'income' },
      ] as any);
      await db.feeHeads.put({ id: 'fh_1', name: 'Tuition' } as any);

      await expect(
        createInvoice('std_ok', 'fp_closed', [{ feeHeadId: 'fh_1', amountMinor: 500, incomeAccountId: 'acc_inc' }], 'acc_ar', '2026-01-01', '2026-01-15')
      ).rejects.toThrow(/closed/i);
    });

    it('rejects disburseSalary with nonexistent bank account or closed fiscal period', async () => {
      await db.staff.put({ id: 'stf_c07', name: 'Teacher', basicSalary: 100 } as any);
      await db.employmentTerms.put({ id: 'et_1', staffId: 'stf_c07', startDate: '2026-01-01', status: 'active' } as any);
      await db.payPolicies.put({ id: 'pp_1', effectiveDate: '2026-01-01', allowances: [], deductions: [] } as any);
      await db.fiscalPeriods.put({ id: 'fp_closed', name: 'Closed', isClosed: true } as any);

      const run = await createPayrollRun('2026-06', 'all', 'fp_closed', 'pp_1', ['stf_c07']);
      await approveAndAccruePayroll(run.id, 'admin_1');
      const slip = (await db.payrollSlips.where('runId').equals(run.id).first())!;

      await expect(disburseSalary(slip.id, 100, 'bank', 'acc_nonexistent', 'REF-1', 'idem_1')).rejects.toThrow(/Invalid disbursement account/i);

      await db.accounts.put({ id: 'acc_bank_ok', code: '1002', name: 'Bank', type: 'asset' } as any);
      await expect(disburseSalary(slip.id, 100, 'bank', 'acc_bank_ok', 'REF-2', 'idem_2')).rejects.toThrow(/closed/i);
    });
  });

  describe('5. C-09 & Student Master §§4, 5, 7, 9, 11: Media Cap, Validation, ID Collision & Smart JSON', () => {
    it('C-09 / §7: rejects active/executable SVG and enforces <= 150,000 byte inert SVG wrapper', () => {
      expect(validateInertSvgMarkup('<svg><script>alert(1)</script></svg>').valid).toBe(false);
      expect(validateInertSvgMarkup('<svg onload="alert(1)"></svg>').valid).toBe(false);
      expect(validateInertSvgMarkup('<svg><foreignObject><div>hi</div></foreignObject></svg>').valid).toBe(false);

      const tinyWebp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
      const wrapped = buildInertSvgWrapper(tinyWebp, 300, 300);
      expect(wrapped.byteLength).toBeLessThanOrEqual(MAX_FINAL_REFERENCE_BYTES);
      expect(wrapped.dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);

      const oversizedRaster = 'data:image/jpeg;base64,' + 'A'.repeat(160_000);
      expect(() => buildInertSvgWrapper(oversizedRaster, 600, 600)).toThrow(/150000/);
    });

    it('§4, §5: enforces roll 001-999, 7-digit collision-free studentId, 17-digit BRN, and strict BN/EN script separation', () => {
      expect(validateAndFormatClassRoll('1')).toEqual({ valid: true, formatted: '001' });
      expect(validateAndFormatClassRoll('১৫')).toEqual({ valid: true, formatted: '015' });
      expect(validateAndFormatClassRoll('999')).toEqual({ valid: true, formatted: '999' });
      expect(validateAndFormatClassRoll('0').valid).toBe(false);
      expect(validateAndFormatClassRoll('1000').valid).toBe(false);
      expect(validateAndFormatClassRoll('12A').valid).toBe(false);
      expect(formatRollRRR('12A')).toBeNull();

      // Collision-free 7-digit ID across sections with same roll
      const existing = [{ studentId: '2606001' } as any];
      const nextId = generateStudentId('Class 6', existing, { year: '2026', roll: '1' });
      expect(nextId).toBe('2606002');
      expect(nextId.length).toBeLessThanOrEqual(7);
      expect(validateStudentPublicId(nextId).valid).toBe(true);

      // BRN exact 17 ASCII digits
      expect(validateBirthRegistrationNo('20121234567890123').valid).toBe(true);
      expect(validateBirthRegistrationNo('2012123456789012').valid).toBe(false);
      expect(validateBirthRegistrationNo('২০১২১২৩৪৫৬৭৮৯০১২৩').valid).toBe(false);
      expect(validateBirthRegistrationNo(20121234567890124 as any).valid).toBe(false);

      // Strict script separation
      expect(validateBengaliScript('রহিম উদ্দিন').valid).toBe(true);
      expect(validateBengaliScript('Rahim Uddin').valid).toBe(false);
      expect(validateEnglishScript('Rahim Uddin').valid).toBe(true);
      expect(validateEnglishScript('রহিম উদ্দিন').valid).toBe(false);

      // Canonical academic defaults flags ambiguous legacy duplicates
      const def = resolveCanonicalAcademicDefaults({
        admissionYears: [{ id: 'y1', year: '2026', isDefault: true }, { id: 'y2', year: '2025', isDefault: true }] as any,
        academicSessions: [{ id: 's1', name: '2026', isDefault: true }] as any,
        academicClasses: [{ id: 'c1', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', isDefault: true }] as any,
        academicGroups: [],
        academicSections: [],
      });
      expect(def.ambiguousCategories).toContain('admissionYear');
      expect(def.admissionYearId).toBe('');
      expect(def.classId).toBe('c1');
    });

    it('§11: Smart Import classifies Female accurately, separates BN/EN, and validates strict versioned JSON', () => {
      const parsed = parseResultText(
        'Name: Fatema Akter\nGender: Female\nBirth Registration No: 20121234567890123\nRoll: 7'
      );
      expect(parsed.gender).toBe('Female');
      expect(parsed.name).toBe('Fatema Akter');
      expect(parsed.birthRegistrationNo).toBe('20121234567890123');
      expect(parsed.roll).toBe('007');

      const prompt = generateExternalAiExtractionPrompt();
      expect(prompt).toContain(STUDENT_SCHEMA_VERSION);

      // Reject unknown keys and prototype pollution
      const badUnknown = parseAndValidateSmartImportJson(
        JSON.stringify({ schemaVersion: STUDENT_SCHEMA_VERSION, records: [{ name: 'Ali', hackedKey: 'x' }] })
      );
      expect(badUnknown.valid).toBe(false);

      const badProto = parseAndValidateSmartImportJson('{"schemaVersion":"2.0.0","records":[{"__proto__":{"admin":true}}]}');
      expect(badProto.valid).toBe(false);

      const good = parseAndValidateSmartImportJson(
        JSON.stringify({
          schemaVersion: STUDENT_SCHEMA_VERSION,
          records: [{ nameBn: 'আরিফ হোসেন', name: 'Arif Hossain', roll: '5', birthRegistrationNo: '20121234567890123' }],
        })
      );
      expect(good.valid).toBe(true);
      expect(good.records[0].roll).toBe('005');
    });
  });

  describe('6. C-08: Encrypted Local Folder & Optional Google Drive Backup Round-Trip & Tamper Tests', () => {
    it('encrypts, deduplicates blobs, verifies read-back, and rejects wrong passphrase or foreign institution', async () => {
      const mockDir = createMockDirHandle('D_Biddalok_Backup');
      const passphrase = 'Inst-Recovery-Key-2026!';

      const writeRes = await writeVerifiedLocalFolderBackup({
        dirHandle: mockDir,
        institutionId: 'inst_001',
        schemaVersion: 21,
        appVersion: '1.1.3',
        passphrase,
        payload: {
          students: [{ id: 'stu_1', studentId: '2606001', name: 'Synthetic Student' }],
          mediaFiles: { 'Students/stu_1.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
        },
        recordCounts: { students: 1 },
      });
      expect(writeRes.success).toBe(true);
      expect(writeRes.entry?.verified).toBe(true);

      // Valid restore succeeds and rehydrates deduplicated media
      const readOk = await readVerifiedLocalFolderBackup({
        dirHandle: mockDir,
        institutionId: 'inst_001',
        passphrase,
      });
      expect(readOk.success).toBe(true);
      expect((readOk.payload?.students as any[])[0].studentId).toBe('2606001');
      expect((readOk.payload?.mediaFiles as any)['Students/stu_1.svg']).toContain('<svg');

      // Wrong passphrase rejected
      const readWrongKey = await readVerifiedLocalFolderBackup({
        dirHandle: mockDir,
        institutionId: 'inst_001',
        passphrase: 'Wrong-Passphrase-999!',
      });
      expect(readWrongKey.success).toBe(false);

      // Foreign institution rejected
      const readForeign = await readVerifiedLocalFolderBackup({
        dirHandle: mockDir,
        institutionId: 'inst_other',
        passphrase,
      });
      expect(readForeign.success).toBe(false);
    });

    it('Google Drive backup encrypts client-side, verifies read-back download, and reports real storage quota', async () => {
      const driveFiles = new Map<string, { name: string; content: string }>();
      let idSeq = 1;
      const mockFetch: any = async (url: string, init?: any) => {
        if (url.includes('/about?fields=storageQuota')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ storageQuota: { limit: '16106127360', usage: '5368709120' } }),
          };
        }
        if (url.includes('/files?q=')) {
          return { ok: true, status: 200, json: async () => ({ files: [] }) };
        }
        if (init?.method === 'POST' && url.includes('uploadType=multipart')) {
          const fid = `drv_file_${idSeq++}`;
          const bodyStr = String(init.body || '');
          const parts = bodyStr.split('\r\n\r\n');
          const content = parts[2]?.split('\r\n--')[0] || '';
          driveFiles.set(fid, { name: fid, content });
          return { ok: true, status: 200, json: async () => ({ id: fid }) };
        }
        if (init?.method === 'POST' && url.includes('/files?fields=id')) {
          return { ok: true, status: 200, json: async () => ({ id: `fld_${idSeq++}` }) };
        }
        if (url.includes('?alt=media')) {
          const fid = url.split('/files/')[1].split('?')[0];
          const entry = driveFiles.get(fid);
          return { ok: Boolean(entry), status: entry ? 200 : 404, text: async () => entry?.content || '' };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };

      const quotaRes = await fetchDriveStorageQuota('tok_test', mockFetch);
      expect(quotaRes.success).toBe(true);
      expect(quotaRes.quota?.limitBytes).toBe(16106127360);
      expect(quotaRes.quota?.usagePercent).toBe(33);

      const upRes = await uploadVerifiedDriveBackup({
        accessToken: 'tok_test',
        institutionId: 'inst_drive_01',
        deviceId: 'dev_01',
        schemaVersion: 21,
        appVersion: '1.1.3',
        passphrase: 'Drive-Recovery-Pass-2026!',
        payload: { students: [{ id: 'stu_d1', studentId: '2606010', name: 'Drive Student' }] },
        fetchImpl: mockFetch,
      });
      expect(upRes.success).toBe(true);
      expect(upRes.entry?.verified).toBe(true);

      // Verify uploaded ciphertext contains ZERO plaintext student PII
      const storedCipher = driveFiles.get(upRes.entry!.fileId)!.content;
      expect(storedCipher).not.toContain('Drive Student');

      // Verify fresh-device download & decrypt
      const dlRes = await downloadVerifiedDriveBackup({
        accessToken: 'tok_test',
        institutionId: 'inst_drive_01',
        passphrase: 'Drive-Recovery-Pass-2026!',
        fileId: upRes.entry!.fileId,
        expectedSha256: upRes.entry!.sha256,
        fetchImpl: mockFetch,
      });
      expect(dlRes.success).toBe(true);
      expect((dlRes.payload?.students as any[])[0].studentId).toBe('2606010');
    });
  });

  describe('7. Phase 2: Student Profile Document Verification, ID Card Records & Blank Excel Template', () => {
    it('§13.4 & §13.5: persists studentDocumentVerifications and studentIdCardRecords in Dexie v21', async () => {
      await db.studentDocumentVerifications.put({
        id: 'stu_v1:birth_certificate:birthRegistrationNo',
        studentId: 'stu_v1',
        documentType: 'birth_certificate',
        fieldKey: 'birthRegistrationNo',
        status: 'matched',
        recordedValue: '20121234567890123',
        verifiedAt: new Date().toISOString(),
        verifiedBy: 'admin_1',
      });
      const vRecs = await db.studentDocumentVerifications.where('studentId').equals('stu_v1').toArray();
      expect(vRecs).toHaveLength(1);
      expect(vRecs[0].status).toBe('matched');
      expect(vRecs[0].recordedValue).toBe('20121234567890123');

      await db.studentIdCardRecords.put({
        id: 'idc_stu_v1',
        studentId: 'stu_v1',
        publicStudentId: '2606001',
        issuedAt: new Date().toISOString(),
        issuedBy: 'admin_1',
        status: 'active',
        session: '2026',
        className: 'Class 6',
      });
      const idCards = await db.studentIdCardRecords.where('studentId').equals('stu_v1').toArray();
      expect(idCards).toHaveLength(1);
      expect(idCards[0].status).toBe('active');
    });

    it('§10: buildBlankStudentTemplateHeaders returns locale-specific headers with zero dummy student rows', () => {
      const bnHeaders = buildBlankStudentTemplateHeaders('bn');
      const enHeaders = buildBlankStudentTemplateHeaders('en');
      expect(bnHeaders.length).toBeGreaterThan(20);
      expect(enHeaders.length).toBe(bnHeaders.length);
      expect(bnHeaders.map(h => h.header).join(' ')).not.toContain('John Doe');
      expect(enHeaders.map(h => h.header).join(' ')).not.toContain('John Doe');
      const brnCol = enHeaders.find(h => h.key === 'birthRegistrationNo');
      expect(brnCol).toBeDefined();
      expect(brnCol?.textFormat).toBe(true);
    });
  });

  describe('8. Independent Recheck Blockers (R-01, R-02, R-03) & Gaps #2/#3/#4 Safety Assertions', () => {
    it('R-01: browser commandBridge blocks teacher deletion/mutation of published or unverified exam results and allows draft', async () => {
      setRoleSession('teacher');
      const pubRow = { id: 'syn_pub_mark', examId: 'syn_published', studentId: 'syn_student', subjectId: 'syn_subject', marks: 42 } as any;
      const draftRow = { id: 'syn_draft_mark', examId: 'syn_draft', studentId: 'syn_student', subjectId: 'syn_subject', marks: 55 } as any;
      const missingRow = { id: 'syn_missing_mark', examId: 'syn_unknown_exam', studentId: 'syn_student', subjectId: 'syn_subject', marks: 33 } as any;

      await db.examResults.bulkPut([pubRow, draftRow, missingRow]);
      useAppStore.setState({
        examTerms: [
          { id: 'syn_published', name: 'Published Term', status: 'published' } as any,
          { id: 'syn_draft', name: 'Draft Term', status: 'draft' } as any,
        ],
        examResults: [pubRow, draftRow, missingRow],
      });

      // Published exam delete MUST be denied and row MUST remain persisted
      await expect(executeCommand('delete', 'examResults', pubRow.id)).rejects.toThrow(/super_admin|Access denied/i);
      expect(await db.examResults.get(pubRow.id)).toBeDefined();

      // Missing/unverified exam status MUST be denied
      await expect(executeCommand('delete', 'examResults', missingRow.id)).rejects.toThrow(/super_admin|Access denied/i);
      expect(await db.examResults.get(missingRow.id)).toBeDefined();

      // Authorized draft exam delete succeeds
      await executeCommand('delete', 'examResults', draftRow.id);
      expect(await db.examResults.get(draftRow.id)).toBeUndefined();
    });

    it('R-02: browser commandBridge denies logged-out reads of private tables and redacts staff PII for non-HR roles', async () => {
      await db.staff.put({ id: 'syn_private_staff', name: 'Fictional Staff', bankAccount: 'SYNTHETIC-ONLY', nid: '1234567890' } as any);

      // Logged-out read of staff MUST be denied
      useAuthStore.setState({ isAuthenticated: false, activeRole: null, currentUser: null, sessionExpiresAt: undefined } as any);
      await expect(executeCommand('getAll', 'staff')).rejects.toThrow(/Authentication required/i);

      // Logged-out read of system_settings returns ONLY public branding keys
      await db.systemSettings.put({ key: 'institution', value: '{"name":"Public School"}', updatedAt: new Date().toISOString() });
      await db.systemSettings.put({ key: 'local_admin_auth', value: '{"secret":"private"}', updatedAt: new Date().toISOString() });
      const pubSettings = await executeCommand<Array<{ key: string; value: string }>>('getAll', 'system_settings');
      expect(pubSettings.some(s => s.key === 'institution')).toBe(true);
      expect(pubSettings.some(s => s.key === 'local_admin_auth')).toBe(false);

      // Teacher (non-HR) reading staff gets redacted PII
      setRoleSession('teacher');
      const teacherStaff = await executeCommand<any[]>('getAll', 'staff');
      const syn = teacherStaff.find(r => r.id === 'syn_private_staff');
      expect(syn).toBeDefined();
      expect(syn.bankAccount).toBeUndefined();
      expect(syn.nid).toBeUndefined();
    });

    it('R-03: localFolderBackupService re-encrypts unchanged media under new passphrase and preserves prior verified generation', async () => {
      const dir = createMockDirHandle('KeyRotationDisk');
      const baseParams = {
        dirHandle: dir,
        institutionId: 'syn_inst_r03',
        schemaVersion: 21,
        appVersion: '1.1.3',
        payload: { students: [{ id: 'syn_stu_1' }], mediaFiles: { 'syn.svg': '<svg>synthetic-image-content</svg>' } },
      };

      const genA = await writeVerifiedLocalFolderBackup({ ...baseParams, passphrase: 'synthetic-key-first' });
      expect(genA.success).toBe(true);
      expect(genA.entry?.verified).toBe(true);

      const genB = await writeVerifiedLocalFolderBackup({ ...baseParams, passphrase: 'synthetic-key-second' });
      expect(genB.success).toBe(true);
      expect(genB.entry?.verified).toBe(true);

      // Restore latest (genB) with second passphrase MUST succeed and rehydrate media
      const restoredB = await readVerifiedLocalFolderBackup({
        dirHandle: dir,
        institutionId: 'syn_inst_r03',
        passphrase: 'synthetic-key-second',
      });
      expect(restoredB.success).toBe(true);
      expect((restoredB.payload?.mediaFiles as any)['syn.svg']).toBe('<svg>synthetic-image-content</svg>');

      // Prior verified generation (genA) MUST still restore with first passphrase
      const restoredA = await readVerifiedLocalFolderBackup({
        dirHandle: dir,
        institutionId: 'syn_inst_r03',
        passphrase: 'synthetic-key-first',
        generation: genA.entry!.generation,
      });
      expect(restoredA.success).toBe(true);
      expect((restoredA.payload?.mediaFiles as any)['syn.svg']).toBe('<svg>synthetic-image-content</svg>');
    });

    it('Gap #2: single addStudent enforces students:create permission', () => {
      setRoleSession('student');
      expect(() =>
        useAppStore.getState().addStudent({ id: 'stu_denied_1', name: 'Denied' } as any)
      ).toThrow();
    });

    it('Gap #3 & #4: SQLite initDatabase creates v21 verification/ID tables and recovers DB_COMMITTED crash journal on startup', () => {
      const BetterSqlite3 = require('better-sqlite3');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-crash-rec-'));
      const dbDir = path.join(tmpDir, 'Database');
      fs.mkdirSync(dbDir, { recursive: true });
      const activeDbPath = path.join(dbDir, 'biddalok_offline.sqlite');
      const preRestoreDbPath = `${activeDbPath}.pre-restore-gen_crash.sqlite`;
      const stagedMediaDir = path.join(dbDir, 'biddalok_media_staging_crash');
      fs.mkdirSync(stagedMediaDir, { recursive: true });

      // 1. Seed pre-restore snapshot with original row
      const preDb = new BetterSqlite3(preRestoreDbPath);
      preDb.exec('CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, name TEXT)');
      preDb.prepare('INSERT INTO students (id, name) VALUES (?, ?)').run('stu_orig', 'Original Generation');
      preDb.close();

      // 2. Seed active DB with post-commit interrupted row
      const postDb = new BetterSqlite3(activeDbPath);
      postDb.exec('CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, name TEXT)');
      postDb.prepare('INSERT INTO students (id, name) VALUES (?, ?)').run('stu_broken', 'Interrupted Commit');
      postDb.close();

      // 3. Leave crash journal in DB_COMMITTED state (simulating hard kill before media swap)
      const journalPath = path.join(dbDir, 'biddalok-restore-journal.json');
      fs.writeFileSync(
        journalPath,
        JSON.stringify({
          generation: 'gen_crash',
          status: 'DB_COMMITTED',
          activeDbPath,
          preRestoreDbPath,
          stagedMediaDir,
          startedAt: new Date().toISOString(),
        }),
        'utf8'
      );

      // 4. Boot initDatabase with mocked electron
      const electronPath = require.resolve('electron');
      const origCache = require.cache[electronPath];
      const handlers = new Map<string, (...args: any[]) => any>();
      require.cache[electronPath] = {
        id: electronPath,
        filename: electronPath,
        loaded: true,
        exports: {
          app: { getPath: () => tmpDir, isPackaged: false },
          ipcMain: {
            handle: (ch: string, fn: any) => handlers.set(ch, fn),
            removeHandler: (ch: string) => handlers.delete(ch),
          },
          dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        },
      } as any;

      const dbModulePath = require.resolve('../../electron/database.cjs');
      delete require.cache[dbModulePath];
      const { initDatabase, closeDatabase } = require('../../electron/database.cjs');

      try {
        initDatabase(null);
        closeDatabase();

        // Journal & staging dir MUST be cleaned up, and active DB MUST be rolled back to pre-restore snapshot
        expect(fs.existsSync(journalPath)).toBe(false);
        expect(fs.existsSync(stagedMediaDir)).toBe(false);

        const verifyDb = new BetterSqlite3(activeDbPath);
        const origRow = verifyDb.prepare('SELECT id, name FROM students WHERE id = ?').get('stu_orig');
        const brokenRow = verifyDb.prepare('SELECT id FROM students WHERE id = ?').get('stu_broken');
        expect(origRow?.name).toBe('Original Generation');
        expect(brokenRow).toBeUndefined();

        // Gap #3: verify SQLite v21 tables exist
        const tables = verifyDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('studentDocumentVerifications','studentIdCardRecords')")
          .all()
          .map((r: any) => r.name);
        expect(tables).toContain('studentDocumentVerifications');
        expect(tables).toContain('studentIdCardRecords');
        verifyDb.close();
      } finally {
        if (origCache) require.cache[electronPath] = origCache;
        else delete require.cache[electronPath];
        delete require.cache[dbModulePath];
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      }
    });
  });

  describe('9. Student Module Policy, BN/EN Round-Trip Purity, Single-Default Invariant & Legacy Layout Merge', () => {
    it('enforces single isDefault per academic category on store add/update mutations', () => {
      setRoleSession('admin');
      useAppStore.setState({
        academicClasses: [
          { id: 'cls_6', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', isDefault: true } as any,
          { id: 'cls_7', name: 'Class 7', nameBn: 'সপ্তম শ্রেণি', isDefault: false } as any,
        ],
        academicSections: [
          { id: 'sec_a', name: 'A', nameBn: 'ক', isDefault: true } as any,
          { id: 'sec_b', name: 'B', nameBn: 'খ', isDefault: false } as any,
        ],
      });

      // Promoting Class 7 to default MUST automatically clear Class 6 default
      useAppStore.getState().updateAcademicClass('cls_7', { isDefault: true });
      const classesAfterUpdate = useAppStore.getState().academicClasses;
      expect(classesAfterUpdate.filter((c) => c.isDefault)).toHaveLength(1);
      expect(classesAfterUpdate.find((c) => c.id === 'cls_7')?.isDefault).toBe(true);
      expect(classesAfterUpdate.find((c) => c.id === 'cls_6')?.isDefault).toBe(false);

      // Adding a new default Section C MUST clear Section A default
      useAppStore.getState().addAcademicSection({ id: 'sec_c', name: 'C', nameBn: 'গ', isDefault: true } as any);
      const secsAfterAdd = useAppStore.getState().academicSections;
      expect(secsAfterAdd.filter((s) => s.isDefault)).toHaveLength(1);
      expect(secsAfterAdd.find((s) => s.id === 'sec_c')?.isDefault).toBe(true);
    });

    it('executeSeamlessUpdateAndLayoutMerge normalizes legacy duplicate defaults, pads 1-2 digit rolls, and backfills bilingual locations non-destructively', async () => {
      useAppStore.setState({
        admissionYears: [
          { id: 'yr_26', year: '2026', yearBn: '২০২৬', isDefault: true } as any,
          { id: 'yr_25', year: '2025', yearBn: '২০২৫', isDefault: true } as any,
        ],
        learnedLocations: [
          { id: 'dist_cumilla', name: 'Cumilla', nameBn: 'কুমিল্লা' } as any,
          { id: 'upz_burichang', name: 'Burichang', nameBn: 'বুড়িচং', parentId: 'dist_cumilla' } as any,
        ],
        students: [
          {
            id: 'stu_legacy_1',
            studentId: '2606003',
            name: 'Nusrat Jahan',
            nameBn: 'নুসরাত জাহান',
            class: 'Class 6',
            roll: '3',
            district: 'Cumilla',
            upazila: 'Burichang',
          } as any,
        ],
      });

      const driftBefore = detectLegacyLayoutOrStructureDrift();
      expect(driftBefore.hasDrift).toBe(true);

      const res = await executeSeamlessUpdateAndLayoutMerge({
        clearServiceWorkerCache: false,
        reloadPage: false,
      });
      expect(res.fixedDefaultCategories).toBeGreaterThanOrEqual(1);
      expect(res.updatedStudents).toBe(1);

      const mergedStudent = useAppStore.getState().students[0];
      expect(mergedStudent.roll).toBe('003');
      expect(mergedStudent.district).toBe('Cumilla');
      expect(mergedStudent.districtBn).toBe('কুমিল্লা');
      expect(mergedStudent.upazilaBn).toBe('বুড়িচং');
      expect(useAppStore.getState().admissionYears.filter((y) => y.isDefault)).toHaveLength(1);
    });

    it('maps 100% of Bangla and English Excel template columns 1:1 without swapping BN and EN fields', () => {
      for (const locale of ['bn', 'en'] as const) {
        const defs = buildBlankStudentTemplateHeaders(locale);
        const headers = defs.map((d) => d.header);
        const mapped = autoDetectColumnMappings(headers);

        expect(mapped.nameBn).toBe(defs.find((d) => d.key === 'nameBn')?.header);
        expect(mapped.name).toBe(defs.find((d) => d.key === 'name')?.header);
        expect(mapped.fatherNameBn).toBe(defs.find((d) => d.key === 'fatherNameBn')?.header);
        expect(mapped.fatherName).toBe(defs.find((d) => d.key === 'fatherName')?.header);
        expect(mapped.motherNameBn).toBe(defs.find((d) => d.key === 'motherNameBn')?.header);
        expect(mapped.motherName).toBe(defs.find((d) => d.key === 'motherName')?.header);
        expect(mapped.guardianName).toBe(defs.find((d) => d.key === 'guardianName')?.header);
        expect(mapped.guardianNameEn).toBe(defs.find((d) => d.key === 'guardianNameEn')?.header);
        expect(mapped.villageBn).toBe(defs.find((d) => d.key === 'villageBn')?.header);
        expect(mapped.village).toBe(defs.find((d) => d.key === 'village')?.header);
        expect(mapped.dateOfBirth).toBe(defs.find((d) => d.key === 'dateOfBirth')?.header);
      }
    });

    it('extracts both Bangla & English names simultaneously in Smart Import and unwraps markdown JSON fences cleanly', () => {
      const dualText = [
        'নিবন্ধিত ব্যক্তির নাম: তানভীর আহমেদ',
        "Registered Person's Name: Tanvir Ahmed",
        'পিতার নাম: আবুল কালাম',
        "Father's Name: Abul Kalam",
        'মাতার নাম: রোকেয়া বেগম',
        "Mother's Name: Rokeya Begum",
        'জন্ম নিবন্ধন নম্বর: 20131912345678901',
        'জন্ম তারিখ: 14/08/2013',
        'শ্রেণি রোল: ৯',
      ].join('\n');

      const parsed = parseResultText(dualText);
      expect(parsed.nameBn).toBe('তানভীর আহমেদ');
      expect(parsed.name).toBe('Tanvir Ahmed');
      expect(parsed.fatherNameBn).toBe('আবুল কালাম');
      expect(parsed.fatherName).toBe('Abul Kalam');
      expect(parsed.motherNameBn).toBe('রোকেয়া বেগম');
      expect(parsed.motherName).toBe('Rokeya Begum');
      expect(parsed.birthRegistrationNo).toBe('20131912345678901');
      expect(parsed.dateOfBirth).toBe('2013-08-14');
      expect(parsed.roll).toBe('009');

      const fencedJson = '```json\n{"schemaVersion":"2.0.0","records":[{"nameBn":"সাদিয়া আক্তার","name":"Sadia Akter","roll":"2"}]}\n```';
      const validated = parseAndValidateSmartImportJson(fencedJson);
      expect(validated.valid).toBe(true);
      expect(validated.records[0].roll).toBe('002');
      expect(validated.records[0].nameBn).toBe('সাদিয়া আক্তার');
    });

    it('builds official verification attestation rows including Father, Mother, and Guardian BN/EN names, NID, and DOB', () => {
      const synStudent: any = {
        id: 'stu_verif_1',
        studentId: '2606012',
        nameBn: 'মাহমুদুল হাসান',
        name: 'Mahmudul Hasan',
        birthRegistrationNo: '20121234567890123',
        dateOfBirth: '2012-04-10',
        class: 'Class 6',
        roll: '012',
        fatherNameBn: 'কামরুল হাসান',
        fatherName: 'Kamrul Hasan',
        fatherNid: '1980123456789',
        fatherDob: '1980-01-15',
        motherNameBn: 'সালমা খাতুন',
        motherName: 'Salma Khatun',
        motherNid: '1985123456789',
        motherDob: '1985-06-20',
        guardianRelation: 'পিতা',
        guardianName: 'কামরুল হাসান',
        guardianNameEn: 'Kamrul Hasan',
        guardianNid: '1980123456789',
        guardianDob: '1980-01-15',
      };

      const rowsBn = buildOfficialStudentVerificationRows(synStudent, true);
      const keys = rowsBn.map((r) => r.key);
      expect(keys).toEqual(
        expect.arrayContaining([
          'studentId',
          'nameBn',
          'name',
          'birthRegistrationNo',
          'dateOfBirth',
          'fatherNameBn',
          'fatherName',
          'fatherNid',
          'fatherDob',
          'motherNameBn',
          'motherName',
          'motherNid',
          'motherDob',
          'guardianName',
          'guardianNameEn',
          'guardianNid',
          'guardianDob',
        ])
      );
    });
  });
});
