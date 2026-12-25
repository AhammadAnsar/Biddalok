import fs from 'fs';
import os from 'os';
import path from 'path';
import Module from 'module';
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  resolveStudentValidationSubjectCodes,
  validateStudentSubjectSelection,
} from '../services/curriculumActivationService';
import { inferAlumniExamFromClass } from '../services/institutionalOperationsService';
import { EXCLUDED_OPERATIONAL_DEXIE_TABLES } from '../services/backupService';
import { createInvoice, postReceipt } from '../services/financeService';
import { createPayrollRun, approveAndAccruePayroll, disburseSalary } from '../services/payrollService';
import { db } from '../db/database';
import { useAuthStore } from '../store/useAuthStore';
import { useAppStore } from '../store/useAppStore';
import { CurriculumSubjectMapping } from '../types';

describe('Release Readiness Remediation Regression Suite', () => {
  describe('1. Electron SQLite IPC RBAC (P0-15), Atomic Staged Media Restore (P0-03), FK Check (P0-04) & Auth Status', () => {
    let tempDir: string;
    let handlers: Map<string, (...args: any[]) => any>;
    let originalLoad: any;
    let closeDbFn: (() => void) | null = null;

    const mainFrame = { url: 'file:///app/dist/index.html' };
    const validEvent = { senderFrame: mainFrame, sender: { mainFrame } };

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-remediation-'));
      handlers = new Map();

      const electronStub = {
        ipcMain: {
          handle: (channel: string, fn: (...args: any[]) => any) => {
            handlers.set(channel, fn);
          },
        },
        dialog: {},
        shell: {},
        app: {
          getPath: () => tempDir,
          isPackaged: true,
        },
      };

      const dbModulePath = path.resolve(process.cwd(), 'electron/database.cjs');
      delete require.cache[dbModulePath];
      originalLoad = (Module as any)._load;
      (Module as any)._load = function (request: string, parent: any, isMain: boolean) {
        if (request === 'electron') return electronStub;
        return originalLoad.apply(this, [request, parent, isMain]);
      };

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { initDatabase, closeDatabase } = require(dbModulePath);
      closeDbFn = closeDatabase;
      initDatabase({});
    });

    afterEach(() => {
      try {
        closeDbFn?.();
      } catch {}
      if (originalLoad) {
        (Module as any)._load = originalLoad;
      }
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    });

    it('tracks NOT_STARTED -> IN_PROGRESS -> COMPLETED onboarding state and restricts unauthenticated settings reads (P0-15)', () => {
      const status = handlers.get('auth:status')!;
      const setup = handlers.get('auth:setup')!;
      const invoke = handlers.get('db:invoke')!;
      const login = handlers.get('auth:login')!;

      // Fresh DB is NOT_STARTED
      const st0 = status(validEvent);
      expect(st0.success).toBe(true);
      expect(st0.state).toBe('NOT_STARTED');
      expect(st0.hasCompletedAdmin).toBe(false);

      // Partial onboarding saves institution name only -> MUST be IN_PROGRESS, NOT COMPLETED
      const instSave = invoke(
        validEvent,
        'insertOrReplace',
        'system_settings',
        { key: 'institution', value: { name: 'Synthetic High School', eiin: '123456', mobile: '01700000000' } },
        null
      );
      expect(instSave.success).toBe(true);

      const st1 = status(validEvent);
      expect(st1.state).toBe('IN_PROGRESS');
      expect(st1.hasCompletedAdmin).toBe(false);

      // Complete admin onboarding atomically
      const setupRes = setup(validEvent, 'headmaster_syn', 'Synthetic-Secure-Pass-2026');
      expect(setupRes.success).toBe(true);
      const adminToken = setupRes.token;

      const st2 = status(validEvent);
      expect(st2.state).toBe('COMPLETED');
      expect(st2.hasCompletedAdmin).toBe(true);

      // Save private setting as admin
      expect(
        invoke(
          validEvent,
          'insertOrReplace',
          'system_settings',
          { key: 'hspStipendSettings', value: { secretBankCode: 'PRIVATE-999' } },
          adminToken
        ).success
      ).toBe(true);

      // Unauthenticated system_settings read MUST NOT leak private settings
      const unauthSettings = invoke(validEvent, 'getAll', 'system_settings', null, null);
      expect(unauthSettings.success).toBe(true);
      const keys = (unauthSettings.data || []).map((r: any) => r.key);
      expect(keys).not.toContain('hspStipendSettings');
      expect(keys).toContain('institution');

      // Login still works with committed password
      expect(login(validEvent, 'headmaster_syn', 'Synthetic-Secure-Pass-2026').success).toBe(true);
      expect(login(validEvent, 'headmaster_syn', 'Wrong-Pass-2026').success).toBe(false);
    });

    it('blocks teacher bulk staff writes and revokes sessions immediately when account is disabled (P0-15)', () => {
      const setup = handlers.get('auth:setup')!;
      const invoke = handlers.get('db:invoke')!;
      const setUserActive = handlers.get('auth:set-user-active')!;
      const login = handlers.get('auth:login')!;

      const { token: adminToken } = setup(validEvent, 'admin_syn', 'Admin-Secure-Pass-2026');

      // Insert a synthetic teacher user directly into SQLite
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Database = require('better-sqlite3');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const crypto = require('crypto');
      const dbPath = path.join(tempDir, 'Database', 'biddalok_offline.sqlite');
      const rawDb = new Database(dbPath);
      const salt = 'abcdef0123456789abcdef0123456789';
      const passHash = crypto.pbkdf2Sync('Teacher-Secure-Pass-2026', salt, 100000, 64, 'sha512').toString('hex');
      rawDb
        .prepare('INSERT INTO auth_users (id, username, passHash, salt, role, isActive, mustChangePassword) VALUES (?, ?, ?, ?, ?, 1, 0)')
        .run('usr_teacher_1', 'teacher_syn', passHash, salt, 'teacher');
      rawDb.close();

      const teacherLogin = login(validEvent, 'teacher_syn', 'Teacher-Secure-Pass-2026');
      expect(teacherLogin.success).toBe(true);
      const teacherToken = teacherLogin.token;

      // Teacher MUST be blocked from bulkInsertOrReplace on staff
      const bulkStaffAttempt = invoke(
        validEvent,
        'bulkInsertOrReplace',
        'staff',
        { items: [{ id: 'stf_hack', name: 'Unauthorized Staff' }] },
        teacherToken
      );
      expect(bulkStaffAttempt.success).toBe(false);

      // Teacher MUST be blocked from deleting students
      const delStudentAttempt = invoke(validEvent, 'delete', 'students', { id: 'std_1' }, teacherToken);
      expect(delStudentAttempt.success).toBe(false);

      // Disable teacher account -> existing token MUST immediately stop working!
      const disableRes = setUserActive(validEvent, adminToken, 'usr_teacher_1', false);
      expect(disableRes.success).toBe(true);

      const postDisableRead = invoke(validEvent, 'getAll', 'staff', null, teacherToken);
      expect(postDisableRead.success).toBe(false);
    });

    it('preserves existing DB rows and media files when restore fails on malformed media (P0-03) and quarantines FK orphans (P0-04)', () => {
      const setup = handlers.get('auth:setup')!;
      const invoke = handlers.get('db:invoke')!;
      const restore = handlers.get('db:restore')!;

      const { token: adminToken } = setup(validEvent, 'admin_syn', 'Admin-Secure-Pass-2026');

      // Seed existing student and media file
      expect(
        invoke(
          validEvent,
          'insertOrReplace',
          'students',
          { id: 'std_existing', studentId: 'S-OLD', name: 'Original Student', classId: 'cls_9', roll: '01' },
          adminToken
        ).success
      ).toBe(true);

      const mediaDir = path.join(tempDir, 'biddalok_media', 'Students');
      fs.mkdirSync(mediaDir, { recursive: true });
      const existingMediaPath = path.join(mediaDir, 'original.png');
      fs.writeFileSync(existingMediaPath, Buffer.from('ORIGINAL-PNG-BYTES'));

      // Attempt restore with malicious traversal media entry -> MUST fail atomically without touching DB or media!
      const badRestore = restore(
        validEvent,
        adminToken,
        {
          students: [{ id: 'std_new', studentId: 'S-NEW', name: 'New Student', classId: 'cls_9', roll: '02' }],
          mediaFiles: { '../escape.png': Buffer.from('EVIL').toString('base64') },
        },
        'replace',
        {}
      );
      expect(badRestore.success).toBe(false);

      // Original student and original media file MUST remain intact
      const studentsAfterFail = invoke(validEvent, 'getAll', 'students', null, adminToken);
      expect(studentsAfterFail.success).toBe(true);
      expect(studentsAfterFail.data.map((s: any) => s.id)).toEqual(['std_existing']);
      expect(fs.existsSync(existingMediaPath)).toBe(true);
      expect(fs.readFileSync(existingMediaPath, 'utf8')).toBe('ORIGINAL-PNG-BYTES');

      // P0-04: Restore with orphaned student_guardians FK reference -> orphan is quarantined, DB integrity intact
      const fkRestore = restore(
        validEvent,
        adminToken,
        {
          students: [{ id: 'std_valid', studentId: 'S-VAL', name: 'Valid Student', classId: 'cls_9', roll: '01' }],
          guardians: [{ id: 'grd_valid', name: 'Valid Guardian', phone: '01711111111' }],
          student_guardians: [
            { id: 'sg_orphan', studentId: 'std_nonexistent', guardianId: 'grd_valid', relationship: 'father' },
          ],
          mediaFiles: { 'Students/new.png': Buffer.from('NEW-PNG-BYTES').toString('base64') },
        },
        'replace',
        {}
      );
      expect(fkRestore.success).toBe(true);
      expect(fkRestore.quarantinedFkCount).toBeGreaterThanOrEqual(1);
      expect(fs.existsSync(path.join(mediaDir, 'new.png'))).toBe(true);
    });
  });

  describe('2. Curriculum & Religion Subject Selection Bug Fix', () => {
    const class9ScienceMappings: CurriculumSubjectMapping[] = [
      { id: 'm_101', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Common', subjectCode: '101', name: 'Bangla 1st', nameBn: 'বাংলা ১ম', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_107', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Common', subjectCode: '107', name: 'English 1st', nameBn: 'ইংরেজি ১ম', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_111', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Common', subjectCode: '111', name: 'Islam', nameBn: 'ইসলাম শিক্ষা', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_112', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Common', subjectCode: '112', name: 'Hindu', nameBn: 'হিন্দু ধর্ম', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_113', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Common', subjectCode: '113', name: 'Buddhist', nameBn: 'বৌদ্ধ ধর্ম', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_114', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Common', subjectCode: '114', name: 'Christian', nameBn: 'খ্রিস্টধর্ম', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_136', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Science', subjectCode: '136', name: 'Physics', nameBn: 'পদার্থবিজ্ঞান', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_138', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Science', subjectCode: '138', name: 'Biology', nameBn: 'জীববিজ্ঞান', fullMarks: 100, passMarks: 33, isActive: true } as any,
      { id: 'm_126', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Science', subjectCode: '126', name: 'Higher Math', nameBn: 'উচ্চতর গণিত', fullMarks: 100, passMarks: 33, isOptional: true, isActive: true } as any,
      { id: 'm_999', curriculumId: 'curr_nctb_2012', classId: 'cls_9', className: 'Class 9', groupName: 'Common', subjectCode: '999', name: 'Inactive Legacy Subject', nameBn: 'নিষ্ক্রিয়', fullMarks: 100, passMarks: 33, isActive: false } as any,
    ];

    it('allows valid elective & 4th subject selection for ALL 4 religion variants without false religion conflict', () => {
      const religions = [
        { label: 'Islam', expectedCode: '111' },
        { label: 'Hinduism', expectedCode: '112' },
        { label: 'Buddhism', expectedCode: '113' },
        { label: 'Christianity', expectedCode: '114' },
      ];

      for (const rel of religions) {
        const resolved = resolveStudentValidationSubjectCodes({
          student: { religion: rel.label, group: 'Science' },
          classMappings: class9ScienceMappings,
          nextSelection: {
            electiveSubjectCodes: ['138'],
            fourthSubjectCode: '126',
          },
        });

        expect(resolved.resolvedReligionCode).toBe(rel.expectedCode);
        expect(resolved.selectedCompulsoryCodes).toContain(rel.expectedCode);
        expect(resolved.selectedCompulsoryCodes).not.toContain('999'); // inactive excluded

        const check = validateStudentSubjectSelection({
          curriculumId: 'curr_nctb_2012',
          className: 'Class 9',
          groupName: 'Science',
          selectedCompulsoryCodes: resolved.selectedCompulsoryCodes,
          selectedCaCodes: resolved.selectedCaCodes,
          fourthSubjectCode: resolved.fourthSubjectCode,
        });

        expect(check.valid).toBe(true);
        expect(check.errors).toHaveLength(0);
      }
    });

    it('still rejects genuine multi-religion conflicts and duplicate 4th subject selections', () => {
      const multiRel = validateStudentSubjectSelection({
        curriculumId: 'curr_nctb_2012',
        className: 'Class 9',
        groupName: 'Science',
        selectedCompulsoryCodes: ['101', '107', '111', '112'],
      });
      expect(multiRel.valid).toBe(false);
      expect(multiRel.errors[0]).toContain('Only one religion subject variant');

      const dupFourth = validateStudentSubjectSelection({
        curriculumId: 'curr_nctb_2012',
        className: 'Class 9',
        groupName: 'Science',
        selectedCompulsoryCodes: ['101', '111', '138'],
        fourthSubjectCode: '138',
      });
      expect(dupFourth.valid).toBe(false);
    });
  });

  describe('3. Web Onboarding Interruption, Resume & Restart Password Persistence', () => {
    beforeEach(async () => {
      const { del } = await import('idb-keyval');
      await del('biddalok_auth_vault_v1').catch(() => {});
      if (typeof localStorage !== 'undefined') localStorage.clear();
      useAuthStore.setState({
        isOnboarded: false,
        onboardingStatus: 'NOT_STARTED',
        onboardingStep: 1,
        isAuthenticated: false,
        currentUser: null,
        activeRole: null,
        users: [],
      });
    });

    it('resumes IN_PROGRESS onboarding instead of asking for a password when institution was saved without admin credentials', async () => {
      useAppStore.setState((s) => ({
        institution: { ...s.institution, name: 'Partial Setup School', eiin: '654321' },
      }));
      await useAuthStore.getState().setOnboardingProgress('IN_PROGRESS', 3);

      // Simulate restart where resolveAuthoritativeOnboardingStatus runs
      const rec = await useAuthStore.getState().resolveAuthoritativeOnboardingStatus();
      expect(rec.state).toBe('IN_PROGRESS');
      expect(rec.currentStep).toBe(3);
      expect(useAuthStore.getState().isOnboarded).toBe(false);
    });

    it('persists admin password durably and verifies login even after localStorage is cleared or corrupted', async () => {
      await useAuthStore.getState().setOnboarded('synthetic_admin', 'My-Strong-School-Pass-2026');
      expect(useAuthStore.getState().isOnboarded).toBe(true);
      expect(useAuthStore.getState().onboardingStatus).toBe('COMPLETED');

      // Simulate close/reopen where localStorage is wiped AND corrupted with a stale hash
      useAuthStore.getState().resetAuth();
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          'localAdminAuth',
          JSON.stringify({ username: 'synthetic_admin', salt: 'stale', passHash: 'pbkdf2:100000:deadbeef' })
        );
      }

      const ok = await useAuthStore.getState().login('synthetic_admin', 'My-Strong-School-Pass-2026');
      expect(ok).toBe(true);

      const bad = await useAuthStore.getState().login('synthetic_admin', 'Wrong-Pass-2026');
      expect(bad).toBe(false);
    });
  });

  describe('4. Finance (P1-06) & Payroll (P1-07) Accounting Invariants on Real Dexie', () => {
    beforeEach(async () => {
      await Promise.all([
        db.invoices.clear(),
        db.invoiceLines.clear(),
        db.receipts.clear(),
        db.receiptAllocations.clear(),
        db.journals.clear(),
        db.journalLines.clear(),
        db.payPolicies.clear(),
        db.employmentTerms.clear(),
        db.payrollRuns.clear(),
        db.payrollSlips.clear(),
        db.payrollDisbursements.clear(),
        db.staff.clear(),
        db.students.clear(),
        db.accounts.clear(),
        db.feeHeads.clear(),
        db.fiscalPeriods.clear(),
      ]);
      await db.students.put({ id: 'std_1', studentId: '2609001', name: 'Synthetic Student 1', class: 'Class 9', roll: '001' } as any);
      await db.feeHeads.put({ id: 'fh_1', name: 'Tuition Fee', defaultAmountMinor: 1000 } as any);
      await db.accounts.bulkPut([
        { id: 'acc_inc', code: '4001', name: 'Income', type: 'income' },
        { id: 'acc_ar', code: '1201', name: 'Receivable', type: 'asset' },
        { id: 'acc_cash', code: '1001', name: 'Cash', type: 'asset' },
        { id: 'acc_bank', code: '1002', name: 'Bank', type: 'asset' },
        { id: 'acc_adv', code: '2101', name: 'Advance', type: 'liability' },
      ] as any);
      await db.fiscalPeriods.bulkPut([
        { id: 'fp_2026', name: 'FY 2026', startDate: '2026-01-01', endDate: '2026-12-31', isClosed: false },
        { id: 'fp_2026_05', name: 'May 2026', startDate: '2026-05-01', endDate: '2026-05-31', isClosed: false },
      ] as any);
    });

    it('rejects negative/zero invoices, nonexistent invoice allocations, and over-allocations (P1-06)', async () => {
      await expect(
        createInvoice('std_1', 'fp_2026', [{ feeHeadId: 'fh_1', amountMinor: -100, incomeAccountId: 'acc_inc' }], 'acc_ar', '2026-01-01', '2026-01-15')
      ).rejects.toThrow(/positive safe integer/i);

      await expect(
        postReceipt('std_1', 'fp_2026', 500, 'cash', 'acc_cash', [{ invoiceId: 'inv_nonexistent', amountMinor: 500, receivableAccountId: 'acc_ar' }], 'acc_adv', '2026-01-02')
      ).rejects.toThrow(/does not exist/i);

      const inv = await createInvoice(
        'std_1',
        'fp_2026',
        [{ feeHeadId: 'fh_1', amountMinor: 1000, incomeAccountId: 'acc_inc' }],
        'acc_ar',
        '2026-01-01',
        '2026-01-15'
      );

      // Wrong student allocation rejected
      await expect(
        postReceipt('std_other', 'fp_2026', 500, 'cash', 'acc_cash', [{ invoiceId: inv.id, amountMinor: 500, receivableAccountId: 'acc_ar' }], 'acc_adv', '2026-01-02')
      ).rejects.toThrow(/does not belong to student/i);

      // Over-allocation rejected
      await expect(
        postReceipt('std_1', 'fp_2026', 1500, 'cash', 'acc_cash', [{ invoiceId: inv.id, amountMinor: 1500, receivableAccountId: 'acc_ar' }], 'acc_adv', '2026-01-02')
      ).rejects.toThrow(/Over-allocation rejected/i);

      // Valid exact allocation succeeds
      const rec = await postReceipt(
        'std_1',
        'fp_2026',
        1000,
        'cash',
        'acc_cash',
        [{ invoiceId: inv.id, amountMinor: 1000, receivableAccountId: 'acc_ar' }],
        'acc_adv',
        '2026-01-02'
      );
      expect(rec.status).toBe('posted');
    });

    it('rejects payroll overpayment, enforces idempotency intent, and uses source run fiscal period (P1-07)', async () => {
      await db.staff.put({ id: 'stf_1', name: 'Synthetic Teacher', basicSalary: 10 } as any); // 1000 minor units
      await db.employmentTerms.put({
        id: 'term_1',
        staffId: 'stf_1',
        startDate: '2026-01-01',
        status: 'active',
      } as any);
      await db.payPolicies.put({
        id: 'pol_1',
        name: 'Standard',
        allowances: [],
        deductions: [],
      } as any);

      const run = await createPayrollRun('2026-03', 'all', 'fp_2026_q1', 'pol_1', ['stf_1']);
      await approveAndAccruePayroll(run.id, 'admin_1');
      const slips = await db.payrollSlips.where('runId').equals(run.id).toArray();
      expect(slips).toHaveLength(1);
      const slip = slips[0];
      expect(slip.netSalaryMinor).toBe(1000);

      // Overpayment (2000 > 1000) MUST be rejected
      await expect(
        disburseSalary(slip.id, 2000, 'bank', 'acc_bank', 'REF-OVER', 'idem_over')
      ).rejects.toThrow(/Overpayment rejected/i);

      // Negative disbursement MUST be rejected
      await expect(
        disburseSalary(slip.id, -50, 'bank', 'acc_bank', 'REF-NEG', 'idem_neg')
      ).rejects.toThrow(/positive safe integer/i);

      // Valid disbursement posts to run.periodId ('fp_2026_q1'), NEVER 'fp_current'
      const disb = await disburseSalary(slip.id, 600, 'bank', 'acc_bank', 'REF-1', 'idem_1');
      const journal = await db.journals.get(disb.journalId!);
      expect(journal?.periodId).toBe('fp_2026_q1');

      // Reusing same idempotencyKey with different amount MUST be rejected
      await expect(
        disburseSalary(slip.id, 400, 'bank', 'acc_bank', 'REF-2', 'idem_1')
      ).rejects.toThrow(/Idempotency key conflict/i);

      // Exact retry with same idempotencyKey returns existing disbursement safely
      const retry = await disburseSalary(slip.id, 600, 'bank', 'acc_bank', 'REF-1', 'idem_1');
      expect(retry.id).toBe(disb.id);
    });
  });

  describe('5. Alumni Board Mapping (P1-10), Backup Coverage (P1-08), Testimonial Production Guard (P0-05) & QR Policy (P0-01)', () => {
    it('maps generic class labels correctly for Madrasa vs General School (P1-10)', () => {
      expect(inferAlumniExamFromClass('দশম', { institutionType: 'madrasa' })).toBe('Dakhil');
      expect(inferAlumniExamFromClass('দ্বাদশ', { institutionType: 'madrasa' })).toBe('Alim');
      expect(inferAlumniExamFromClass('অষ্টম', { institutionType: 'madrasa' })).toBe('JDC');

      expect(inferAlumniExamFromClass('দশম', { institutionType: 'school' })).toBe('SSC');
      expect(inferAlumniExamFromClass('দ্বাদশ', { institutionType: 'college' })).toBe('HSC');
    });

    it('declares explicit operational table exclusions for backup coverage (P1-08)', () => {
      expect(EXCLUDED_OPERATIONAL_DEXIE_TABLES).toContain('schemaMigrations');
      expect(EXCLUDED_OPERATIONAL_DEXIE_TABLES).toContain('syncQueue');
      expect(EXCLUDED_OPERATIONAL_DEXIE_TABLES).toContain('messageQueue');
    });

    it('ensures TestimonialWorkspace contains zero demo fixture injection references (P0-05)', () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/testimonial/TestimonialWorkspace.tsx'),
        'utf8'
      );
      expect(src).not.toContain('DEMO_TESTIMONIAL_EXAM');
      expect(src).not.toContain('DEMO_EXAM_RESULTS');
      expect(src).not.toContain('handleLoadDemoFixtures');
    });

    it('ensures ProgressReportVerificationPage never marks unsigned offline QR preview as Verified Official Result (P0-01)', () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/pages/ProgressReportVerificationPage.tsx'),
        'utf8'
      );
      expect(src).toContain('isOfficiallyVerified = Boolean(liveVerification)');
      expect(src).toContain('Unverified Offline QR Preview');
      expect(src).toContain('calculateClassMeritList(summaries, rollsMap, examRankingPolicy)');
    });
  });
});
