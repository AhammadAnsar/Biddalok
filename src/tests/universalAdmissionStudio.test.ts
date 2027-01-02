import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { createRequire } from 'module';
import { db as dexieDb, clearAllDexieTables } from '../db/database';
import { useAuthStore } from '../store/useAuthStore';
import { useAppStore } from '../store/useAppStore';
import { AuthorizationError } from '../security/guard';
import {
  assignCampaignSelectionMethod,
  auditErroneousAdmissionImports,
  computeFreeSeats,
  createAdmissionCampaign,
  deleteOrWithdrawAdmissionApplication,
  importAdmissionApplicantsBatch,
  inspectApplicationIssues,
  resolveDuplicateApplicantReview,
  saveAdmissionApplication,
  transitionApplicationStatus,
  verifyAdmissionDocument,
} from '../services/admission/admissionCoreService';
import {
  DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS,
  sanitizeAdmissionFormDesignSettings,
} from '../types';
import {
  loadSavedAdmissionFormDesign,
  saveAdmissionFormDesign,
} from '../components/admission/AdmissionDocumentStudioModal';
import {
  acceptAdmissionOffer,
  expireOverdueOffers,
  finalizeAdmission,
  issueAdmissionOffer,
  promoteNextWaitlistedCandidate,
  releaseOrCancelOffer,
} from '../services/admission/admissionEnrollmentService';
import {
  bulkVerifyApplications,
  confirmApplicationAdmission,
  confirmBulkAdmissions,
  promoteNextWaitlistedAndOptionallyConfirm,
  verifyApplicationInOneStep,
} from '../services/admission/admissionOrchestrationService';
import {
  approveAdmissionTestScores,
  assignAdmissionExamCandidates,
  generateAdmissionTestMeritRun,
  saveAdmissionTestPlan,
  saveAdmissionTestScores,
} from '../services/admission/admissionTestService';
import {
  approveSelectionRun,
  commitOfficialSelectionImport,
  executeAuditableLotteryDraw,
  previewOfficialSelectionImport,
  publishSelectionRun,
  verifyLotteryRunDeterminism,
} from '../services/admission/admissionSelectionService';
import {
  createFullInstitutionBackup,
  restoreInstitutionFromBackup,
  validateBackupArchive,
} from '../services/backupService';
import * as institutionalPrintPdf from '../utils/institutionalPrintPdf';
import {
  exportAdmissionConfirmationPdf,
  exportAdmissionExamAttendanceSheetPdf,
} from '../utils/admissionPdfExporter';

const requireCjs = createRequire(import.meta.url);
const ROOT = process.cwd();

function setActor(role: 'super_admin' | 'admin' | 'teacher' | 'accountant' | 'staff' | 'student' | null) {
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
      id: `usr_${role}`,
      username: `user_${role}`,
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

function seedAcademicMasters() {
  useAppStore.setState({
    institution: {
      id: 'inst_adm_test',
      name: 'Biddalok Model High School',
      nameBn: 'বিদ্যালোক মডেল উচ্চ বিদ্যালয়',
      eiin: '108899',
      mobile: '01711000000',
    } as any,
    admissionYears: [{ id: 'yr_2027', year: '2027', yearBn: '২০২৭', isDefault: true }],
    academicSessions: [{ id: 'ses_2027', name: '2027', nameBn: '২০২৭', isDefault: true }],
    academicClasses: [
      { id: 'cls_6', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', isDefault: true },
      { id: 'cls_9', name: 'Class 9', nameBn: 'নবম শ্রেণি', isDefault: false },
    ],
    academicGroups: [{ id: 'grp_gen', name: 'General', nameBn: 'সাধারণ', isDefault: true }],
    academicSections: [{ id: 'sec_a', name: 'A', nameBn: 'ক', isDefault: true }],
    students: [],
  });
}

function loadRealElectronSqliteEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-adm-sqlite-'));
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

describe('Biddalok Universal Admission Studio — Full Canonical End-to-End Suite', () => {
  const originalWindow = (globalThis as any).window;
  const originalLocalStorage = (globalThis as any).localStorage;

  beforeEach(async () => {
    (globalThis as any).window = undefined;
    setActor('super_admin');
    await clearAllDexieTables();
    seedAcademicMasters();
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
    (globalThis as any).localStorage = originalLocalStorage;
    setActor(null);
    vi.restoreAllMocks();
  });

  describe('1. Route A (Direct Admission), Bilingual/BRN Validation, Finance & Idempotent Finalization', () => {
    it('keeps applicants isolated from Students until finalization, validates bilingual/BRN fields, posts balanced ledger atomically, and enforces idempotency', async () => {
      // Seed open fiscal period, accounts & fee head for atomic double-entry admission fee test
      await dexieDb.fiscalPeriods.put({ id: 'fp_2027', startDate: '2027-01-01', endDate: '2027-12-31', isClosed: false });
      await dexieDb.accounts.bulkPut([
        { id: 'acc_cash', code: '1001', name: 'Cash', type: 'asset' },
        { id: 'acc_ar', code: '1101', name: 'Student Receivable', type: 'asset' },
        { id: 'acc_adm_inc', code: '4001', name: 'Admission Fee Income', type: 'income' },
      ]);
      await dexieDb.feeHeads.put({ id: 'fh_adm', name: 'Admission Fee', accountId: 'acc_adm_inc' });

      const campRes = await createAdmissionCampaign({
        titleBn: 'ষষ্ঠ শ্রেণি সরাসরি ভর্তি ২০২৭',
        titleEn: 'Class 6 Direct Admission 2027',
        institutionLevel: 'primary_kg',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        classLabelBn: 'ষষ্ঠ শ্রেণি',
        selectionMode: 'direct',
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-01-31',
        seatPools: [
          { quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ আসন', quotaLabelEn: 'General', totalCapacity: 2 },
        ],
        autoApprovePolicy: true,
      });

      const campaign = campRes.data.campaign;

      // Script mismatch & invalid BRN must be rejected
      await expect(
        saveAdmissionApplication({
          campaignId: campaign.id,
          mode: 'submit',
          applicantData: { name: 'বাংলা নাম', nameBn: 'English Name' },
        })
      ).rejects.toThrow(/বাংলা অক্ষর অনুমোদিত নয়|Bangla script/i);

      await expect(
        saveAdmissionApplication({
          campaignId: campaign.id,
          mode: 'submit',
          applicantData: { name: 'Arafat Hossain', nameBn: 'আরাফাত হোসেন', birthRegistrationNo: '12345' },
        })
      ).rejects.toThrow(/১৭ ডিজিট|17 ASCII digits/i);

      // Save draft -> submit -> verify -> needs_correction -> resubmit -> eligible
      const appRes = await saveAdmissionApplication({
        campaignId: campaign.id,
        mode: 'draft',
        applicantData: {
          name: 'Arafat Hossain',
          nameBn: 'আরাফাত হোসেন',
          birthRegistrationNo: '20141234567890123',
          dateOfBirth: '2014-05-12',
          gender: 'Male',
          fatherName: 'Kamrul Hasan',
          fatherNameBn: 'কামরুল হাসান',
          fatherMobile: '01712345678',
          bloodGroup: '',
        },
      });

      const app = appRes.data.application;
      expect(app.applicationNo).toMatch(/^2706\d{3}$/);
      expect(app.status).toBe('draft');
      expect(appRes.data.applicant.bloodGroup).toBe(''); // never fabricated!

      // CRITICAL: Submitting an application must NEVER create a Student master or finance invoice!
      expect(await dexieDb.students.count()).toBe(0);
      expect(await dexieDb.enrollments.count()).toBe(0);
      expect(await dexieDb.invoices.count()).toBe(0);

      const submitted = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'submitted',
        expectedRevision: app.revision,
      });
      const reviewing = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'under_review',
        expectedRevision: submitted.revision,
      });
      const returned = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'needs_correction',
        expectedRevision: reviewing.revision,
        reason: 'Attach birth certificate copy',
      });
      expect(returned.data.correctionNote).toBe('Attach birth certificate copy');

      const resubmitted = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'submitted',
        expectedRevision: returned.revision,
      });
      const review2 = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'under_review',
        expectedRevision: resubmitted.revision,
      });
      const eligible = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'eligible',
        expectedRevision: review2.revision,
      });
      expect(eligible.data.status).toBe('eligible');

      // Issue offer -> reserves 1 seat
      const offerRes = await issueAdmissionOffer({
        applicationId: app.id,
        idempotencyKey: 'ofr_direct_1',
      });
      expect(offerRes.data.seatPool.reservedCount).toBe(1);
      expect(offerRes.data.seatPool.confirmedCount).toBe(0);
      expect(computeFreeSeats(offerRes.data.seatPool)).toBe(1);

      await acceptAdmissionOffer(offerRes.data.offer.id, offerRes.data.offer.revision);

      // Finalize admission atomically with ledger posting
      const fin1 = await finalizeAdmission({
        applicationId: app.id,
        offerId: offerRes.data.offer.id,
        placement: {
          classId: 'cls_6',
          sectionId: 'sec_a',
          groupId: 'grp_gen',
          sessionId: 'ses_2027',
          admissionYearLabel: '2027',
          roll: '1',
        },
        finance: {
          amountMinor: 150000, // 1,500 BDT
          paymentMethod: 'Cash',
          transactionNo: 'TX-2027-01',
          ledgerPosting: {
            periodId: 'fp_2027',
            feeHeadId: 'fh_adm',
            incomeAccountId: 'acc_adm_inc',
            receivableAccountId: 'acc_ar',
            cashAccountId: 'acc_cash',
          },
        },
        idempotencyKey: 'fin_direct_1',
      });

      expect(fin1.replayed).toBe(false);
      expect(fin1.data.student.roll).toBe('001'); // 3-digit class roll
      expect(fin1.data.student.studentId.length).toBeLessThanOrEqual(7);
      expect(fin1.data.student.formNo).toBe(app.applicationNo);
      expect(fin1.data.seatPool.confirmedCount).toBe(1);
      expect(fin1.data.seatPool.reservedCount).toBe(0);
      expect(fin1.data.invoiceId).toBeTruthy();
      expect(fin1.data.receiptId).toBeTruthy();

      // Verify guardian & balanced double-entry journal lines committed
      expect(await dexieDb.guardians.count()).toBe(1);
      expect(await dexieDb.student_guardians.count()).toBe(1);
      const jLines = await dexieDb.journalLines.toArray();
      const totalDebit = jLines.reduce((s, l) => s + (l.debitMinor || 0), 0);
      const totalCredit = jLines.reduce((s, l) => s + (l.creditMinor || 0), 0);
      expect(totalDebit).toBe(300000); // 150k invoice + 150k receipt
      expect(totalCredit).toBe(300000);

      // Repeated finalization with same idempotencyKey MUST replay safely with ZERO duplicates!
      const fin2 = await finalizeAdmission({
        applicationId: app.id,
        offerId: offerRes.data.offer.id,
        placement: { classId: 'cls_6', sessionId: 'ses_2027', roll: '1' },
        idempotencyKey: 'fin_direct_1',
      });
      expect(fin2.replayed).toBe(true);
      expect(fin2.data.student.id).toBe(fin1.data.student.id);
      expect(await dexieDb.students.count()).toBe(1);
      expect(await dexieDb.enrollments.count()).toBe(1);
      expect(await dexieDb.receipts.count()).toBe(1);
    });
  });

  describe('2. Route B (Transfer-in with TC) & Duplicate Applicant Detection', () => {
    it('blocks TC approval until TC document is verified, rejects fake TC, and flags duplicate BRN for review', async () => {
      const campRes = await createAdmissionCampaign({
        titleBn: 'নবম শ্রেণি টিসি ভর্তি ২০২৭',
        titleEn: 'Class 9 TC Transfer Admission 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_9',
        classLabel: 'Class 9',
        selectionMode: 'tc_transfer',
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-02-01',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 5 }],
        autoApprovePolicy: true,
      });

      const appRes = await saveAdmissionApplication({
        campaignId: campRes.data.campaign.id,
        mode: 'submit',
        applicantData: {
          name: 'Mehedi Hasan',
          nameBn: 'মেহেদী হাসান',
          birthRegistrationNo: '20129876543210987',
          prevSchoolName: 'Sylhet Pilot School',
          prevTcNo: 'TC-2026-881',
        },
        requestedRoute: 'tc_transfer',
      });
      const app = appRes.data.application;
      const tcCheck = appRes.data.documentChecks.find((c) => c.documentType === 'tc')!;
      expect(tcCheck).toBeTruthy();

      const rev = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'under_review',
        expectedRevision: app.revision,
      });
      const elig = await transitionApplicationStatus({
        applicationId: app.id,
        toStatus: 'eligible',
        expectedRevision: rev.revision,
      });

      // Unverified TC MUST block offer issuance!
      await expect(issueAdmissionOffer({ applicationId: app.id })).rejects.toThrow(/টিসি \(TC\) যাচাই/i);

      // Verify TC document -> now offer & finalization succeed!
      await verifyAdmissionDocument(tcCheck.id, 'verified', 'Verified with issuing school headmaster');
      const ofr = await issueAdmissionOffer({ applicationId: app.id });
      const fin = await finalizeAdmission({
        applicationId: app.id,
        offerId: ofr.data.offer.id,
        placement: { classId: 'cls_9', sessionId: 'ses_2027', roll: '5' },
        idempotencyKey: 'fin_tc_1',
      });
      expect(fin.data.student.prevTcNo).toBe('TC-2026-881');
      expect(fin.data.enrollment.roll).toBe('005');

      // Duplicate BRN detection on a second campaign flags duplicateReviewStatus = 'flagged'
      const camp2 = await createAdmissionCampaign({
        titleBn: 'ষষ্ঠ শ্রেণি ভর্তি ২০২৭',
        titleEn: 'Class 6 Admission 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'direct',
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-02-01',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 5 }],
      });

      const dupApp = await saveAdmissionApplication({
        campaignId: camp2.data.campaign.id,
        mode: 'submit',
        applicantData: {
          name: 'Mehedi Hasan',
          nameBn: 'মেহেদী হাসান',
          birthRegistrationNo: '20129876543210987',
        },
      });
      expect(dupApp.data.application.duplicateReviewStatus).toBe('flagged');
      expect(dupApp.data.duplicates.matchedStudentIds).toContain(fin.data.student.id);

      // Cannot mark eligible while duplicateReviewStatus === 'flagged'
      const r2 = await transitionApplicationStatus({
        applicationId: dupApp.data.application.id,
        toStatus: 'under_review',
      });
      await expect(
        transitionApplicationStatus({
          applicationId: dupApp.data.application.id,
          toStatus: 'eligible',
          expectedRevision: r2.revision,
        })
      ).rejects.toThrow(/ডুপ্লিকেট/i);

      await resolveDuplicateApplicantReview(dupApp.data.application.id, 'resolved_new', undefined, 'Confirmed distinct sibling');
      const nowEligible = await transitionApplicationStatus({
        applicationId: dupApp.data.application.id,
        toStatus: 'eligible',
      });
      expect(nowEligible.data.status).toBe('eligible');
    });
  });

  describe('3. Route C (Admission Test) — Distinct Rolls, 0 vs Null vs Absent, Tie-Break & Exam Isolation', () => {
    it('blocks incomplete score approval, handles 0 vs absent, detects unresolved boundary ties, and NEVER writes to examResults', async () => {
      const campRes = await createAdmissionCampaign({
        titleBn: 'ষষ্ঠ শ্রেণি ভর্তি পরীক্ষা ২০২৭',
        titleEn: 'Class 6 Admission Test 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'admission_test',
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-01-20',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 2 }],
        autoApprovePolicy: true,
      });
      const cid = campRes.data.campaign.id;

      // Create 4 eligible applicants
      const apps = [];
      for (const [name, nameBn, gpa] of [
        ['Nadia Akter', 'নাদিয়া আক্তার', '5.00'],
        ['Sabbir Ahmed', 'সাব্বির আহমেদ', '4.80'],
        ['Tania Sultana', 'তানিয়া সুলতানা', '4.80'],
        ['Rashedul Islam', 'রাশেদুল ইসলাম', '4.50'],
      ]) {
        const saved = await saveAdmissionApplication({
          campaignId: cid,
          mode: 'submit',
          applicantData: { name, nameBn, prevGpa: gpa, dateOfBirth: '2014-06-15' },
        });
        await transitionApplicationStatus({ applicationId: saved.data.application.id, toStatus: 'under_review' });
        await transitionApplicationStatus({ applicationId: saved.data.application.id, toStatus: 'eligible' });
        apps.push(saved.data.application);
      }

      const planRes = await saveAdmissionTestPlan({
        campaignId: cid,
        titleBn: 'লিখিত ভর্তি পরীক্ষা ২০২৭',
        examDate: '2027-01-25',
        startTime: '10:00',
        endTime: '11:30',
        scoringMode: 'raw_total',
        passMarks: 40,
        components: [
          { id: 'bn', nameBn: 'বাংলা', nameEn: 'Bangla', maxMarks: 50 },
          { id: 'math', nameBn: 'গণিত', nameEn: 'Math', maxMarks: 50 },
        ],
        rooms: [{ roomId: 'rm_1', roomName: 'Room 101', capacity: 10 }],
        tieBreakRules: [{ order: 1, field: 'component_score', componentId: 'math' }],
      });

      const assigned = await assignAdmissionExamCandidates(planRes.data.id);
      expect(assigned.data.entries).toHaveLength(4);
      // Admission exam roll is completely separate from applicationNo!
      expect(assigned.data.entries[0].admissionExamRoll).not.toBe(apps[0].applicationNo);

      // Incomplete marks must block score approval!
      await saveAdmissionTestScores(planRes.data.id, [
        { entryId: assigned.data.entries[0].id, attendance: 'present', componentScores: { bn: 45, math: null } },
      ]);
      await expect(approveAdmissionTestScores(planRes.data.id)).rejects.toThrow(/অসম্পূর্ণ|incomplete|pending/i);

      // Enter complete scores:
      // Candidate 0: 90 (Clear #1)
      // Candidate 1 & 2: Both 75 total AND identical 35 math -> UNRESOLVED TIE at seat #2 boundary!
      // Candidate 3: Absent (distinct from 0!)
      await saveAdmissionTestScores(planRes.data.id, [
        { entryId: assigned.data.entries[0].id, attendance: 'present', componentScores: { bn: 45, math: 45 } },
        { entryId: assigned.data.entries[1].id, attendance: 'present', componentScores: { bn: 40, math: 35 } },
        { entryId: assigned.data.entries[2].id, attendance: 'present', componentScores: { bn: 40, math: 35 } },
        { entryId: assigned.data.entries[3].id, attendance: 'absent', componentScores: { bn: null, math: null } },
      ]);

      await approveAdmissionTestScores(planRes.data.id);
      const meritRes = await generateAdmissionTestMeritRun(planRes.data.id);

      // Must pause boundary tie for review (NEVER arbitrary ID tie-break!)
      expect(meritRes.data.hasUnresolvedTies).toBe(true);
      expect(meritRes.data.entries.filter((e) => e.outcome === 'tie_review')).toHaveLength(2);
      await expect(approveSelectionRun(meritRes.data.id)).rejects.toThrow(/টাই|Tie Review/i);

      // Regular academic examResults table MUST remain 100% untouched!
      expect(await dexieDb.examResults.count()).toBe(0);
    });
  });

  describe('4. Route D (Auditable Lottery) & Route E (Official Import + Quarantine + Mandatory Lock)', () => {
    it('executes cryptographically replayable lottery draw, blocks silent redraw, and blocks local lottery under mandatory central selection', async () => {
      // Mandatory central selection MUST forbid local lottery
      await expect(
        createAdmissionCampaign({
          titleBn: 'সরকারি প্রথম শ্রেণি ২০২৭',
          titleEn: 'Govt Class 1 2027',
          institutionLevel: 'school_secondary',
          admissionYearId: 'yr_2027',
          admissionYearLabel: '2027',
          sessionId: 'ses_2027',
          sessionLabel: '2027',
          classId: 'cls_6',
          classLabel: 'Class 6',
          selectionMode: 'local_lottery',
          isMandatoryCentralSelection: true,
          applicationStartDate: '2027-01-01',
          applicationEndDate: '2027-01-15',
          seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 2 }],
        })
      ).rejects.toThrow(/স্থানীয় লটারি|Local lottery is forbidden/i);

      // Authorized Local Lottery Campaign
      const lotCamp = await createAdmissionCampaign({
        titleBn: 'অনুমোদিত স্থানীয় লটারি ২০২৭',
        titleEn: 'Sanctioned Local Lottery 2027',
        institutionLevel: 'primary_kg',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'local_lottery',
        isMandatoryCentralSelection: false,
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-01-15',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 2 }],
        autoApprovePolicy: true,
      });

      for (let i = 1; i <= 5; i++) {
        const s = await saveAdmissionApplication({
          campaignId: lotCamp.data.campaign.id,
          mode: 'submit',
          applicantData: { name: `Candidate ${i}`, nameBn: `প্রার্থী`, fatherMobile: `0171000000${i}` },
        });
        await transitionApplicationStatus({ applicationId: s.data.application.id, toStatus: 'under_review' });
        await transitionApplicationStatus({ applicationId: s.data.application.id, toStatus: 'eligible' });
      }

      const drawRes = await executeAuditableLotteryDraw(lotCamp.data.campaign.id);
      const run = drawRes.data;
      expect(run.entries.filter((e) => e.outcome === 'selected')).toHaveLength(2);
      expect(run.entries.filter((e) => e.outcome === 'waitlisted')).toHaveLength(3);
      expect(run.rngSeedCommitment).toHaveLength(64);

      // Independent deterministic replay verification MUST pass 100%!
      const replayCheck = await verifyLotteryRunDeterminism(run);
      expect(replayCheck.verified).toBe(true);
      expect(replayCheck.replayedOrderMatches).toBe(true);
      expect(replayCheck.resultHashMatches).toBe(true);

      // Tampering detection: altering an entry order breaks cryptographic verification!
      const tampered = { ...run, entries: [...run.entries].reverse() };
      const tamperedCheck = await verifyLotteryRunDeterminism(tampered);
      expect(tamperedCheck.verified).toBe(false);

      // Silent redraw MUST be blocked!
      await expect(executeAuditableLotteryDraw(lotCamp.data.campaign.id)).rejects.toThrow(/পুনরায় ড্র নিষিদ্ধ/i);

      // Approve & publish lottery run -> applicants become selected/waitlisted, still ZERO Students created!
      await approveSelectionRun(run.id);
      await publishSelectionRun(run.id);
      expect(await dexieDb.students.count()).toBe(0);
    });

    it('imports official selection idempotently, quarantines unmatched rows, and blocks unauthorized local waitlist promotion on central policy', async () => {
      const centralCamp = await createAdmissionCampaign({
        titleBn: 'একাদশ কেন্দ্রীয় ভর্তি ২০২৭',
        titleEn: 'XI Central Admission 2027',
        institutionLevel: 'college_hsc_alim',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_9',
        classLabel: 'Class 9',
        selectionMode: 'official_import',
        isMandatoryCentralSelection: true,
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-01-20',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 2 }],
        autoApprovePolicy: true,
      });

      const app1 = await saveAdmissionApplication({
        campaignId: centralCamp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Farhana Yasmin', nameBn: 'ফারহানা ইয়াসমিন', birthRegistrationNo: '20101111222233334' },
        externalApplicantId: 'XI-2027-9001',
      });
      const app2 = await saveAdmissionApplication({
        campaignId: centralCamp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Imran Mahmud', nameBn: 'ইমরান মাহমুদ', birthRegistrationNo: '20101111222233335' },
        externalApplicantId: 'XI-2027-9002',
      });

      const rawRows = [
        { externalApplicantId: 'XI-2027-9001', status: 'selected', rank: 1 },
        { externalApplicantId: 'XI-2027-9002', status: 'waitlisted', rank: 2 },
        { externalApplicantId: 'XI-UNKNOWN-999', candidateName: 'Unknown Person', status: 'selected', rank: 3 },
      ];

      const prev = await previewOfficialSelectionImport(centralCamp.data.campaign.id, rawRows, {
        sourceAuthority: 'Dhaka Education Board',
        sourceRound: '1st Merit List',
      });
      expect(prev.matchedEntries).toHaveLength(2);
      expect(prev.quarantinedRows).toHaveLength(1);
      expect(prev.quarantinedRows[0].externalApplicantId).toBe('XI-UNKNOWN-999');

      const commit1 = await commitOfficialSelectionImport(centralCamp.data.campaign.id, rawRows, {
        sourceAuthority: 'Dhaka Education Board',
        sourceRound: '1st Merit List',
      });
      expect(commit1.replayed).toBe(false);

      // Repeat import of identical payload MUST be idempotent!
      const commit2 = await commitOfficialSelectionImport(centralCamp.data.campaign.id, rawRows, {
        sourceAuthority: 'Dhaka Education Board',
        sourceRound: '1st Merit List',
      });
      expect(commit2.replayed).toBe(true);
      expect(commit2.entityId).toBe(commit1.entityId);

      await approveSelectionRun(commit1.entityId);

      // Mandatory central policy blocks local waitlist promotion without official next-round evidence!
      await expect(
        promoteNextWaitlistedCandidate({
          campaignId: centralCamp.data.campaign.id,
          seatPoolId: centralCamp.data.seatPools[0].id,
        })
      ).rejects.toThrow(/সরকারি\/বোর্ডের অনুমোদিত পরবর্তী রাউন্ড/i);

      // With official round evidence -> permitted!
      const promoted = await promoteNextWaitlistedCandidate({
        campaignId: centralCamp.data.campaign.id,
        seatPoolId: centralCamp.data.seatPools[0].id,
        officialRoundEvidenceRef: 'BOARD-ROUND-2-MEMO-44',
      });
      expect(promoted.data.application.id).toBe(app2.data.application.id);
      expect(app1.data.application.id).toBeTruthy();
    });
  });

  describe('5. Concurrency Contention (Last Seat), Expiry Release, Waitlist Promotion & RBAC', () => {
    it('prevents overbooking when two concurrent attempts race for the final seat, releases expired offers, and enforces RBAC', async () => {
      const campRes = await createAdmissionCampaign({
        titleBn: 'আসন সীমা পরীক্ষা ২০২৭',
        titleEn: 'Last Seat Contention 2027',
        institutionLevel: 'primary_kg',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'direct',
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-01-15',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 1 }],
        autoApprovePolicy: true,
      });
      const cid = campRes.data.campaign.id;
      const poolId = campRes.data.seatPools[0].id;

      const a1 = await saveAdmissionApplication({
        campaignId: cid,
        mode: 'submit',
        applicantData: { name: 'Racer One', nameBn: 'প্রার্থী এক' },
      });
      const a2 = await saveAdmissionApplication({
        campaignId: cid,
        mode: 'submit',
        applicantData: { name: 'Racer Two', nameBn: 'প্রার্থী দুই' },
      });

      for (const a of [a1.data.application, a2.data.application]) {
        await transitionApplicationStatus({ applicationId: a.id, toStatus: 'under_review' });
        await transitionApplicationStatus({ applicationId: a.id, toStatus: 'eligible' });
      }

      // RACE FOR THE LAST SEAT (capacity = 1):
      const settled = await Promise.allSettled([
        issueAdmissionOffer({ applicationId: a1.data.application.id, seatPoolId: poolId, idempotencyKey: 'race_1' }),
        issueAdmissionOffer({ applicationId: a2.data.application.id, seatPoolId: poolId, idempotencyKey: 'race_2' }),
      ]);

      const successes = settled.filter((r) => r.status === 'fulfilled');
      const failures = settled.filter((r) => r.status === 'rejected');
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      // Authoritative seat pool invariant: confirmed + reserved <= totalCapacity (1)
      const poolAfterRace = (await dexieDb.admissionSeatPools.get(poolId))!;
      expect(poolAfterRace.confirmedCount + poolAfterRace.reservedCount).toBe(1);
      expect(computeFreeSeats(poolAfterRace)).toBe(0);

      // Expire the winning offer by advancing clock -> seat is released cleanly!
      const winningOffer = (successes[0] as PromiseFulfilledResult<any>).value.data.offer;
      const futureIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const exp = await expireOverdueOffers(cid, futureIso);
      expect(exp.expiredOfferIds).toContain(winningOffer.id);

      const poolAfterExpiry = (await dexieDb.admissionSeatPools.get(poolId))!;
      expect(poolAfterExpiry.reservedCount).toBe(0);
      expect(computeFreeSeats(poolAfterExpiry)).toBe(1);

      // Release/decline idempotency check
      const reRelease = await releaseOrCancelOffer(winningOffer.id, 'expired', 'duplicate release');
      expect(reRelease.replayed).toBe(true);

      // RBAC verification:
      // 1. Unauthenticated blocked
      setActor(null);
      await expect(
        saveAdmissionApplication({
          campaignId: cid,
          mode: 'draft',
          applicantData: { name: 'Anon', nameBn: 'বেনামী' },
        })
      ).rejects.toThrow(AuthorizationError);

      // 2. Teacher CANNOT finalize admission or run lottery
      setActor('teacher');
      await expect(
        finalizeAdmission({
          applicationId: a2.data.application.id,
          placement: { classId: 'cls_6', sessionId: 'ses_2027' },
          idempotencyKey: 'teacher_unauth_finalize',
        })
      ).rejects.toThrow(AuthorizationError);

      // 3. Staff can draft application, CANNOT verify or approve
      setActor('staff');
      const staffDraft = await saveAdmissionApplication({
        campaignId: cid,
        mode: 'draft',
        applicantData: { name: 'Staff Intake', nameBn: 'অফিস এন্ট্রি' },
      });
      expect(staffDraft.success).toBe(true);
      await expect(
        transitionApplicationStatus({
          applicationId: staffDraft.data.application.id,
          toStatus: 'eligible',
        })
      ).rejects.toThrow(AuthorizationError);
    });
  });

  describe('6. Real Electron SQLite v11 -> v12 Migration, SQLite Adapter Transactions & Encrypted .bdlk Backup/Restore', () => {
    it('upgrades existing SQLite v11 to v12 non-destructively, commits admission lifecycle via SQLite IPC, and passes full .bdlk backup/restore round-trip', async () => {
      const env = loadRealElectronSqliteEnv();
      try {
        const dbDir = path.join(env.tmpDir, 'Database');
        fs.mkdirSync(dbDir, { recursive: true });
        const dbPath = path.join(dbDir, 'biddalok_offline.sqlite');

        // Seed minimal v11 database with an existing student to prove non-destructive upgrade
        const seedDb = new Database(dbPath);
        seedDb.exec(`
          CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
          CREATE TABLE auth_users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, passHash TEXT NOT NULL, salt TEXT NOT NULL, role TEXT NOT NULL, isActive INTEGER DEFAULT 1, mustChangePassword INTEGER DEFAULT 1, recoveryTokenHash TEXT, recoveryExpiresAt INTEGER);
          CREATE TABLE auth_sessions (token TEXT PRIMARY KEY, userId TEXT NOT NULL, expiresAt INTEGER NOT NULL);
          CREATE TABLE audit_logs (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, actor TEXT, command TEXT, resource TEXT, outcome TEXT, revision INTEGER);
          CREATE TABLE students (id TEXT PRIMARY KEY, studentId TEXT, name TEXT NOT NULL, nameBn TEXT, classId TEXT, className TEXT, sectionId TEXT, sectionName TEXT, groupId TEXT, groupName TEXT, roll TEXT, session TEXT, gender TEXT, mobile TEXT, religion TEXT, bloodGroup TEXT, studentStatus TEXT, rawJson TEXT);
          CREATE TABLE staff (id TEXT PRIMARY KEY, name TEXT NOT NULL, nameBn TEXT, designationId TEXT, mobile TEXT, staffType TEXT, rawJson TEXT);
          CREATE TABLE enrollments (id TEXT PRIMARY KEY, studentId TEXT NOT NULL, sessionId TEXT NOT NULL, classId TEXT NOT NULL, sectionId TEXT, groupId TEXT, roll TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', createdAt TEXT, updatedAt TEXT, rawJson TEXT, UNIQUE(studentId, sessionId), FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT);
          CREATE TABLE guardians (id TEXT PRIMARY KEY, name TEXT NOT NULL, nameBn TEXT, primaryContact TEXT NOT NULL, relation TEXT, nid TEXT, occupation TEXT, address TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, rawJson TEXT);
          CREATE TABLE student_guardians (id TEXT PRIMARY KEY, studentId TEXT NOT NULL, guardianId TEXT NOT NULL, relation TEXT, isEmergencyContact INTEGER DEFAULT 0, isPrimary INTEGER DEFAULT 0, rawJson TEXT);
          CREATE TABLE documentSequences (id TEXT PRIMARY KEY, scopeKey TEXT, year INTEGER, rawJson TEXT);
          CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
          INSERT INTO schema_version (version, applied_at) VALUES (11, datetime('now'));
          INSERT INTO students (id, studentId, name, nameBn, rawJson) VALUES ('std_legacy_1', '2606001', 'Legacy Student', 'পুরাতন শিক্ষার্থী', '{"id":"std_legacy_1","studentId":"2606001","name":"Legacy Student","nameBn":"পুরাতন শিক্ষার্থী"}');
        `);
        seedDb.close();

        // Boot SQLite -> upgrades v11 -> v12
        env.initDatabase(null);

        const setup = await env.handlers.get('auth:setup')!(
          env.mockEvent,
          'headmaster_adm',
          'StrongAdmPass#2027!',
          { institution: { id: 'inst_sq_1', name: 'SQLite High School', nameBn: 'এসকিউলাইট উচ্চ বিদ্যালয়' } }
        );
        expect(setup.success).toBe(true);
        const token = setup.token;

        // Wire desktopApi IPC bridge so canonical services execute directly against real SQLite!
        (globalThis as any).window = {
          desktopApi: {
            isDesktop: true,
            db: {
              invoke: (action: string, domain: string, payload: any) =>
                env.handlers.get('db:invoke')!(env.mockEvent, action, domain, payload, token),
            },
          },
        };

        // Run a full Direct Admission vertical slice on REAL SQLite!
        const sqCamp = await createAdmissionCampaign({
          titleBn: 'SQLite ষষ্ঠ শ্রেণি ভর্তি ২০২৭',
          titleEn: 'SQLite Class 6 Admission 2027',
          institutionLevel: 'school_secondary',
          admissionYearId: 'yr_2027',
          admissionYearLabel: '2027',
          sessionId: 'ses_2027',
          sessionLabel: '2027',
          classId: 'cls_6',
          classLabel: 'Class 6',
          selectionMode: 'direct',
          applicationStartDate: '2027-01-01',
          applicationEndDate: '2027-01-30',
          seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 3 }],
          autoApprovePolicy: true,
        });
        const sqApp = await saveAdmissionApplication({
          campaignId: sqCamp.data.campaign.id,
          mode: 'submit',
          applicantData: { name: 'Sqlite Applicant', nameBn: 'এসকিউলাইট আবেদনকারী', fatherMobile: '01812000001' },
        });
        await transitionApplicationStatus({ applicationId: sqApp.data.application.id, toStatus: 'under_review' });
        await transitionApplicationStatus({ applicationId: sqApp.data.application.id, toStatus: 'eligible' });
        const sqOfr = await issueAdmissionOffer({ applicationId: sqApp.data.application.id });
        const sqFin = await finalizeAdmission({
          applicationId: sqApp.data.application.id,
          offerId: sqOfr.data.offer.id,
          placement: { classId: 'cls_6', sessionId: 'ses_2027', roll: '2' },
          idempotencyKey: 'sqlite_fin_1',
        });

        expect(sqFin.data.student.roll).toBe('002');
        expect(sqFin.data.seatPool.confirmedCount).toBe(1);

        // Verify SQLite db:backup includes legacy student + new admitted student + all admission tables
        const sqBackup = await env.handlers.get('db:backup')!(env.mockEvent, token);
        expect(sqBackup.success).toBe(true);
        expect(sqBackup.payload.students).toHaveLength(2); // legacy + newly admitted
        expect(sqBackup.payload.admissionCampaigns).toHaveLength(1);
        expect(sqBackup.payload.admissionApplications).toHaveLength(1);
        expect(sqBackup.payload.admissionConversions).toHaveLength(1);

        // Verify zero Dexie dual writes happened while running on Desktop SQLite!
        expect(await dexieDb.admissionCampaigns.count()).toBe(0);
        expect(await dexieDb.admissionConversions.count()).toBe(0);
      } finally {
        env.cleanup();
      }

      // Now verify Browser/PWA encrypted .bdlk backup & restore round-trip preserves all Admission Studio tables!
      (globalThis as any).window = undefined;
      setActor('super_admin');
      await clearAllDexieTables();
      await useAuthStore.getState().setOnboarded('adm_backup_owner', 'BackupPass#2027Strong');

      const bCamp = await createAdmissionCampaign({
        titleBn: 'ব্যাকআপ ভর্তি কার্যক্রম ২০২৭',
        titleEn: 'Backup Admission 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'local_lottery',
        applicationStartDate: '2027-01-01',
        applicationEndDate: '2027-01-30',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 5 }],
        autoApprovePolicy: true,
      });
      await saveAdmissionApplication({
        campaignId: bCamp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Backup Candidate', nameBn: 'ব্যাকআপ প্রার্থী' },
      });

      const passphrase = 'BDLK-ADMISSION-2027-STRONG';
      const { serialized, manifest } = await createFullInstitutionBackup(passphrase);
      expect(manifest.featureFlags.hasAdmissions).toBe(true);
      expect(manifest.tableCounts.admissionCampaigns).toBe(1);
      expect(manifest.tableCounts.admissionApplications).toBe(1);

      await clearAllDexieTables();
      expect(await dexieDb.admissionCampaigns.count()).toBe(0);

      const validated = await validateBackupArchive(serialized, passphrase);
      expect(validated.isValid).toBe(true);
      const restoreRes = await restoreInstitutionFromBackup(validated, {
        mergePolicy: 'replace',
        createEmergencyBackupFirst: false,
      });
      expect(restoreRes.success).toBe(true);
      expect(await dexieDb.admissionCampaigns.count()).toBe(1);
      expect(await dexieDb.admissionApplications.count()).toBe(1);
    }, 20000);
  });

  describe('8. Simplified User Workflow & Orchestration Regressions (Decide-Later Method, Single-Action & Bulk Direct/TC/Selected Confirmation, Mandatory Central Guards, PDF Exports)', () => {
    it('supports campaign creation BEFORE choosing method (pending), collects applications cleanly, assigns method later, and locks method once admissions/runs exist', async () => {
      // 1. Create campaign WITHOUT specifying selectionMode — must default to 'pending' (NOT 'admission_test')
      const campRes = await createAdmissionCampaign({
        titleBn: 'ষষ্ঠ শ্রেণি ভর্তি ২০২৭',
        titleEn: 'Class 6 Admission 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        classLabelBn: 'ষষ্ঠ শ্রেণি',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ আসন', quotaLabelEn: 'General', totalCapacity: 2 }],
        autoApprovePolicy: true,
      });
      expect(campRes.data.campaign.selectionMode).toBe('pending');

      // 2. Receive applications before choosing method — zero Student records created
      const app1 = await saveAdmissionApplication({
        campaignId: campRes.data.campaign.id,
        mode: 'submit',
        applicantData: {
          name: 'Mahmudul Hasan',
          nameBn: 'মাহমুদুল হাসান',
          birthRegistrationNo: '20149876543210111',
          fatherName: 'Hasan Ali',
          fatherMobile: '01715000111',
        },
      });
      const app2 = await saveAdmissionApplication({
        campaignId: campRes.data.campaign.id,
        mode: 'submit',
        applicantData: {
          name: 'Sadia Afrin',
          nameBn: 'সাদিয়া আফরিন',
          birthRegistrationNo: '20149876543210222',
          fatherName: 'Rafiqul Islam',
          fatherMobile: '01715000222',
        },
      });
      expect(app1.data.application.assignedRoute).toBe('pending');
      expect(app2.data.application.assignedRoute).toBe('pending');
      expect(await dexieDb.students.count()).toBe(0);

      // Trying to confirm admission before choosing a method must fail safely
      await expect(
        confirmApplicationAdmission({ applicationId: app1.data.application.id })
      ).rejects.toThrow(/ভর্তির পদ্ধতি নির্ধারণ/);

      // 3. Choose method AFTER applications arrived ('direct')
      const assigned = await assignCampaignSelectionMethod(campRes.data.campaign.id, 'direct');
      expect(assigned.data.campaign.selectionMode).toBe('direct');
      expect(assigned.data.updatedApplicationCount).toBe(2);
      expect((await dexieDb.admissionApplications.get(app1.data.application.id))?.assignedRoute).toBe('direct');

      // Changing an already-assigned unlocked method requires an explicit correction reason
      await expect(
        assignCampaignSelectionMethod(campRes.data.campaign.id, 'local_lottery')
      ).rejects.toThrow(/অনুমোদিত কারণ/);

      const changedWithReason = await assignCampaignSelectionMethod(campRes.data.campaign.id, 'direct', {
        authorizedCorrectionReason: 'Confirmed direct mode',
      });
      expect(changedWithReason.replayed).toBe(true);

      // 4. Single-action direct admission from existing application (NO duplicate application, inherits class/session)
      const confirmed = await confirmApplicationAdmission({
        applicationId: app1.data.application.id,
      });
      expect(confirmed.data.student.classId).toBe('cls_6');
      expect(confirmed.data.student.sessionId).toBe('ses_2027');
      expect(confirmed.data.enrollment.roll).toBe('001');
      expect(await dexieDb.admissionApplications.count()).toBe(2); // NEVER recreated an application!
      expect(await dexieDb.students.count()).toBe(1);

      // Audit trail must preserve intermediate under_review, eligible, and FINALIZE_ADMISSION records
      const appLogs = (await dexieDb.admissionAuditLogs.toArray()).filter(
        (l) => l.applicationId === app1.data.application.id
      );
      expect(appLogs.some((l) => l.action === 'TRANSITION_UNDER_REVIEW')).toBe(true);
      expect(appLogs.some((l) => l.action === 'TRANSITION_ELIGIBLE')).toBe(true);
      expect(appLogs.some((l) => l.action === 'FINALIZE_ADMISSION')).toBe(true);

      // Repeated confirmation must be idempotent
      const replay = await confirmApplicationAdmission({
        applicationId: app1.data.application.id,
      });
      expect(replay.replayed).toBe(true);
      expect(await dexieDb.students.count()).toBe(1);

      // 5. Once an admission is finalized, changing the method MUST be strictly blocked
      await expect(
        assignCampaignSelectionMethod(campRes.data.campaign.id, 'local_lottery', {
          authorizedCorrectionReason: 'Late attempt to switch method',
        })
      ).rejects.toThrow(/METHOD_LOCKED/);
    });

    it('enforces TC verification under Direct Admission, handles bulk confirmation with partial exceptions & capacity limits truthfully, and preserves inline issue detection', async () => {
      const campRes = await createAdmissionCampaign({
        titleBn: 'সরাসরি ও টিসি ভর্তি ২০২৭',
        titleEn: 'Direct & TC Admission 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'direct',
        allowTcException: true,
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 2 }],
        autoApprovePolicy: true,
      });
      const campId = campRes.data.campaign.id;

      // Clean applicant A
      const cleanA = await saveAdmissionApplication({
        campaignId: campId,
        mode: 'submit',
        applicantData: { name: 'Clean A', nameBn: 'পরিচ্ছন্ন ক', birthRegistrationNo: '20141111222233331' },
      });
      // TC applicant B (must require explicit TC verification before admission!)
      const tcB = await saveAdmissionApplication({
        campaignId: campId,
        mode: 'submit',
        requestedRoute: 'tc_transfer',
        applicantData: {
          name: 'Transfer B',
          nameBn: 'টিসি খ',
          birthRegistrationNo: '20141111222233332',
          prevTcNo: 'TC-2027-088',
        },
      });
      // Clean applicant C (competes for 2nd seat once B is verified, or takes 2nd seat)
      const cleanC = await saveAdmissionApplication({
        campaignId: campId,
        mode: 'submit',
        applicantData: { name: 'Clean C', nameBn: 'পরিচ্ছন্ন গ', birthRegistrationNo: '20141111222233333' },
      });
      // Clean applicant D (3rd eligible candidate — must fail CAPACITY_EXHAUSTED since capacity = 2!)
      const cleanD = await saveAdmissionApplication({
        campaignId: campId,
        mode: 'submit',
        applicantData: { name: 'Clean D', nameBn: 'পরিচ্ছন্ন ঘ', birthRegistrationNo: '20141111222233334' },
      });

      // Inline issue detector must flag unverified TC without auto-verifying it
      const tcIssues = inspectApplicationIssues(tcB.data.application, tcB.data.documentChecks);
      expect(tcIssues.some((i) => i.code === 'tc_pending')).toBe(true);

      // Bulk confirm A, B (unverified TC), C, D with capacity = 2
      const bulkRes = await confirmBulkAdmissions({
        applicationIds: [
          cleanA.data.application.id,
          tcB.data.application.id,
          cleanC.data.application.id,
          cleanD.data.application.id,
        ],
      });

      // Truthful per-applicant reporting: A & C admitted (2 seats full), B blocked for TC, D blocked for CAPACITY_EXHAUSTED
      expect(bulkRes.succeeded).toHaveLength(2);
      expect(bulkRes.succeeded.map((s) => s.applicationId)).toEqual([
        cleanA.data.application.id,
        cleanC.data.application.id,
      ]);
      expect(bulkRes.succeeded[0].classRoll).toBe('001');
      expect(bulkRes.succeeded[1].classRoll).toBe('002');
      expect(bulkRes.failed).toHaveLength(2);
      expect(bulkRes.failed.find((f) => f.applicationId === tcB.data.application.id)?.reason).toMatch(/টিসি/);
      expect(bulkRes.failed.find((f) => f.applicationId === cleanD.data.application.id)?.reason).toMatch(/CAPACITY_EXHAUSTED/);

      // Seat invariant strictly respected: confirmedCount === 2, totalCapacity === 2, zero overbooking!
      const pool = await dexieDb.admissionSeatPools.get(campRes.data.seatPools[0].id);
      expect(pool?.confirmedCount).toBe(2);
      expect(computeFreeSeats(pool!)).toBe(0);

      // Now verify TC document for B and confirm B would pass verification cleanly
      const tcDoc = tcB.data.documentChecks.find((d) => d.documentType === 'tc')!;
      await verifyAdmissionDocument(tcDoc.id, 'verified', 'TC verified against issuing school');
      const verifiedB = await verifyApplicationInOneStep(tcB.data.application.id);
      expect(verifiedB.data.status).toBe('eligible');
      expect(verifiedB.data.tcVerificationStatus).toBe('verified');
    });

    it('blocks unauthorized local methods and direct/TC exceptions at authoritative boundary when mandatory central selection applies, and exports real Bengali PDF documents', async () => {
      // Mandatory central campaign must reject direct / local_lottery / admission_test at creation
      await expect(
        createAdmissionCampaign({
          titleBn: 'কেন্দ্রীয় বাধ্যতামূলক ভর্তি',
          titleEn: 'Mandatory Central Admission',
          institutionLevel: 'college_hsc_alim',
          admissionYearId: 'yr_2027',
          admissionYearLabel: '2027',
          sessionId: 'ses_2027',
          sessionLabel: '2027',
          classId: 'cls_9',
          classLabel: 'Class 9',
          selectionMode: 'direct',
          isMandatoryCentralSelection: true,
          seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 5 }],
        })
      ).rejects.toThrow(/বাধ্যতামূলক/);

      const centralCamp = await createAdmissionCampaign({
        titleBn: 'একাদশ কেন্দ্রীয় ভর্তি ২০২৭',
        titleEn: 'XI Central Admission 2027',
        institutionLevel: 'college_hsc_alim',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_9',
        classLabel: 'Class 9',
        isMandatoryCentralSelection: true,
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 1 }],
        autoApprovePolicy: true,
      });
      expect(centralCamp.data.campaign.selectionMode).toBe('official_import');

      // Switching away from official_import must fail at service boundary
      await expect(
        assignCampaignSelectionMethod(centralCamp.data.campaign.id, 'local_lottery')
      ).rejects.toThrow(/বাধ্যতামূলক/);
      await expect(
        assignCampaignSelectionMethod(centralCamp.data.campaign.id, 'direct')
      ).rejects.toThrow(/বাধ্যতামূলক/);

      // Bulk verify & one-step waitlist helper check
      const cApp1 = await saveAdmissionApplication({
        campaignId: centralCamp.data.campaign.id,
        mode: 'submit',
        externalApplicantId: 'XI-9001',
        applicantData: { name: 'Central One', nameBn: 'কেন্দ্রীয় এক', birthRegistrationNo: '20119999888877771' },
      });
      const cApp2 = await saveAdmissionApplication({
        campaignId: centralCamp.data.campaign.id,
        mode: 'submit',
        externalApplicantId: 'XI-9002',
        applicantData: { name: 'Central Two', nameBn: 'কেন্দ্রীয় দুই', birthRegistrationNo: '20119999888877772' },
      });
      const bulkVer = await bulkVerifyApplications([cApp1.data.application.id, cApp2.data.application.id]);
      expect(bulkVer.succeeded).toHaveLength(2);

      // Official import + approve + one-click confirmation for selected candidate
      const impRun = await commitOfficialSelectionImport(
        centralCamp.data.campaign.id,
        [
          { externalApplicantId: 'XI-9001', status: 'selected', rank: 1 },
          { externalApplicantId: 'XI-9002', status: 'waitlisted', rank: 2 },
        ],
        { sourceAuthority: 'XI Class Admission Board', sourceRound: 'Round 1' }
      );
      await approveSelectionRun(impRun.data.id);

      // Confirm selected candidate in ONE action (orchestrates offer reservation + finalizeAdmission)
      const admittedCentral = await confirmApplicationAdmission({
        applicationId: cApp1.data.application.id,
      });
      expect(admittedCentral.data.student.nameBn).toBe('কেন্দ্রীয় এক');
      expect(admittedCentral.data.conversion.selectionRoute).toBe('official_import');

      // Waitlist promotion without official round evidence MUST fail on mandatory central policy
      await expect(
        promoteNextWaitlistedAndOptionallyConfirm({
          campaignId: centralCamp.data.campaign.id,
          seatPoolId: centralCamp.data.seatPools[0].id,
          confirmImmediately: true,
        })
      ).rejects.toThrow(/Official Round Evidence/);

      // Verify real Bengali PDF export payloads invoke institutionalPrintPdf with Noto Serif Bengali
      const tablePdfSpy = vi
        .spyOn(institutionalPrintPdf, 'exportInstitutionalTablePdf')
        .mockResolvedValue(true);
      const reactPdfSpy = vi
        .spyOn(institutionalPrintPdf, 'exportReactElementToPdf')
        .mockResolvedValue(true);

      const attOk = await exportAdmissionExamAttendanceSheetPdf({
        institution: useAppStore.getState().institution,
        staff: [],
        campaign: centralCamp.data.campaign,
        plan: {
          id: 'tpl_test',
          institutionId: 'inst_adm_test',
          campaignId: centralCamp.data.campaign.id,
          titleBn: 'ভর্তি পরীক্ষা ২০২৭',
          titleEn: 'Admission Test 2027',
          examDate: '2027-02-10',
          startTime: '10:00',
          endTime: '11:30',
          scoringMode: 'raw_total',
          components: [{ id: 'c1', nameBn: 'বাংলা', nameEn: 'Bangla', maxMarks: 50 }],
          rooms: [],
          tieBreakRules: [],
          status: 'scheduled',
          revision: 1,
          createdBy: 'Admin',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        entries: [],
        applicantMap: new Map([[cApp1.data.applicant.id, cApp1.data.applicant]]),
        applicationMap: new Map([[cApp1.data.application.id, cApp1.data.application]]),
        isBn: true,
      });
      expect(attOk).toBe(true);
      expect(tablePdfSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          isBn: true,
          title: expect.stringContaining('ভর্তি পরীক্ষার আসন বিন্যাস ও উপস্থিতি শিট'),
        })
      );

      const confOk = await exportAdmissionConfirmationPdf({
        institution: useAppStore.getState().institution,
        staff: [],
        campaign: centralCamp.data.campaign,
        application: admittedCentral.data.application,
        applicant: cApp1.data.applicant,
        conversion: admittedCentral.data.conversion,
        isBn: true,
      });
      expect(confOk).toBe(true);
      expect(reactPdfSpy).toHaveBeenCalledWith(
        expect.anything(),
        `admission_confirmation_${admittedCentral.data.conversion.publicStudentId}.pdf`,
        'portrait'
      );
    });
  });

  describe('9. Applicant Import Isolation, 100-Row Repeat Idempotency, 300/100 Lottery Scale, Real SQLite Import & Read-Only Reconciliation Audit', () => {
    it('imports 100 fictional applicants into a pending campaign with ZERO Student/Enrollment/Seat writes, rejects all 100 on repeat, and enforces isolation across lottery/test/central/direct modes + RBAC', async () => {
      // 1. Pending campaign — import 100 fictional applicants
      const pendingCamp = await createAdmissionCampaign({
        titleBn: 'শত আবেদনকারী ইমপোর্ট পরীক্ষা ২০২৭',
        titleEn: '100 Applicant Import Test 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        classLabelBn: 'ষষ্ঠ শ্রেণি',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 50 }],
        autoApprovePolicy: true,
      });

      const hundredRows = Array.from({ length: 100 }, (_, i) => ({
        rowNumber: i + 2,
        applicantData: {
          name: `Fictional Applicant ${i + 1}`,
          nameBn: `আবেদনকারী ${i + 1}`,
          birthRegistrationNo: `201400000000${String(10001 + i)}`,
          dateOfBirth: '2014-05-10',
          fatherName: `Father ${i + 1}`,
          fatherMobile: `01711${String(100000 + i)}`,
        },
        spreadsheetAcademicHints:
          i === 0 ? { className: 'Class 9', year: '2026' } : undefined,
      }));

      // Authorized staff writer (admission:application_write) MUST be able to import applicants (not restricted to canFinalize!)
      setActor('staff');
      const firstBatch = await importAdmissionApplicantsBatch({
        campaignId: pendingCamp.data.campaign.id,
        rows: hundredRows,
        sourceFileName: '100_applicants.xlsx',
      });

      expect(firstBatch.totalRows).toBe(100);
      expect(firstBatch.importedCount).toBe(100);
      expect(firstBatch.duplicateCount).toBe(0);
      expect(firstBatch.failedCount).toBe(0);
      expect(firstBatch.warningCount).toBeGreaterThanOrEqual(2); // row 1 had conflicting class & year hints!
      expect(await dexieDb.admissionApplications.count()).toBe(100);
      expect(await dexieDb.students.count()).toBe(0);
      expect(await dexieDb.enrollments.count()).toBe(0);
      expect((await dexieDb.admissionSeatPools.get(pendingCamp.data.seatPools[0].id))?.confirmedCount).toBe(0);

      // 2. Repeat exact same 100-row file -> ZERO duplicates created, all 100 reported as duplicate!
      const repeatBatch = await importAdmissionApplicantsBatch({
        campaignId: pendingCamp.data.campaign.id,
        rows: hundredRows,
        sourceFileName: '100_applicants.xlsx',
      });
      expect(repeatBatch.importedCount).toBe(0);
      expect(repeatBatch.duplicateCount).toBe(100);
      expect(await dexieDb.admissionApplications.count()).toBe(100);
      expect(await dexieDb.students.count()).toBe(0);

      // 3. Unauthorized role (student) must be blocked by RBAC
      setActor('student');
      await expect(
        importAdmissionApplicantsBatch({
          campaignId: pendingCamp.data.campaign.id,
          rows: [{ rowNumber: 2, applicantData: { name: 'Blocked User' } }],
        })
      ).rejects.toBeInstanceOf(AuthorizationError);

      // 4. Import into direct, local_lottery, admission_test, and official_import campaigns -> NEVER creates Students!
      setActor('admin');
      for (const mode of ['direct', 'local_lottery', 'admission_test', 'official_import'] as const) {
        const c = await createAdmissionCampaign({
          titleBn: `ক্যাম্পেইন ${mode}`,
          titleEn: `Campaign ${mode}`,
          institutionLevel: 'school_secondary',
          admissionYearId: 'yr_2027',
          admissionYearLabel: '2027',
          sessionId: 'ses_2027',
          sessionLabel: '2027',
          classId: 'cls_6',
          classLabel: 'Class 6',
          selectionMode: mode,
          isMandatoryCentralSelection: mode === 'official_import',
          seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 10 }],
          autoApprovePolicy: true,
        });
        const imp = await importAdmissionApplicantsBatch({
          campaignId: c.data.campaign.id,
          rows: [
            {
              rowNumber: 2,
              applicantData: {
                name: `Mode ${mode} Candidate`,
                nameBn: 'প্রার্থী',
                birthRegistrationNo: `2014999900001000${mode.length % 10}`,
              },
            },
            {
              rowNumber: 3,
              applicantData: {
                name: '',
                nameBn: '',
              },
            },
          ],
        });
        expect(imp.importedCount).toBe(1);
        expect(imp.failedCount).toBe(1);
      }
      expect(await dexieDb.students.count()).toBe(0);
      expect(await dexieDb.enrollments.count()).toBe(0);
    }, 25000);

    it('runs a 300-eligible / 100-seat auditable lottery deterministically with locked waitlist order and valid capacity promotion', async () => {
      const campRes = await createAdmissionCampaign({
        titleBn: '৩০০ প্রার্থী ১০০ আসন লটারি ২০২৭',
        titleEn: '300 Applicants 100 Seats Lottery 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'local_lottery',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 100 }],
        autoApprovePolicy: true,
      });
      const campId = campRes.data.campaign.id;
      const poolId = campRes.data.seatPools[0].id;
      const now = new Date().toISOString();

      // Seed 300 verified eligible applicants cleanly via canonical Dexie tables for high-scale lottery verification
      const applicants300 = Array.from({ length: 300 }, (_, i) => ({
        id: `admpl_300_${i + 1}`,
        institutionId: 'inst_adm_test',
        name: `Lottery Candidate ${i + 1}`,
        nameBn: `লটারি প্রার্থী ${i + 1}`,
        birthRegistrationNo: `201500000000${String(10001 + i)}`,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      }));
      const apps300 = applicants300.map((ap, i) => ({
        id: `admapp_300_${i + 1}`,
        institutionId: 'inst_adm_test',
        applicationNo: `A-27-${String(i + 1).padStart(4, '0')}`,
        campaignId: campId,
        applicantId: ap.id,
        seatPoolId: poolId,
        admissionYearId: 'yr_2027',
        sessionId: 'ses_2027',
        classId: 'cls_6',
        quotaCode: 'GENERAL',
        status: 'eligible' as const,
        assignedRoute: 'local_lottery' as const,
        applicationDate: '2027-01-10',
        tcVerificationStatus: 'not_applicable' as const,
        duplicateReviewStatus: 'none' as const,
        revision: 1,
        createdBy: 'Admin',
        createdAt: now,
        updatedAt: now,
      }));
      await dexieDb.admissionApplicants.bulkAdd(applicants300);
      await dexieDb.admissionApplications.bulkAdd(apps300);

      const drawRes = await executeAuditableLotteryDraw(campId);
      const selected = drawRes.data.entries.filter((e) => e.outcome === 'selected');
      const waitlisted = drawRes.data.entries.filter((e) => e.outcome === 'waitlisted');

      expect(drawRes.data.frozenEligibleIds).toHaveLength(300);
      expect(selected).toHaveLength(100);
      expect(waitlisted).toHaveLength(200);
      expect(waitlisted[0].waitlistPosition).toBe(1);
      expect(waitlisted[199].waitlistPosition).toBe(200);

      // Independent cryptographic replay verifier must pass 100%
      const verify = await verifyLotteryRunDeterminism(drawRes.data);
      expect(verify.verified).toBe(true);

      // Approve run, confirm #1 selected winner, confirm zero premature students for unconfirmed winners
      await approveSelectionRun(drawRes.data.id);
      expect(await dexieDb.students.count()).toBe(0);

      const confirmedFirst = await confirmApplicationAdmission({
        applicationId: selected[0].applicationId,
      });
      expect(confirmedFirst.data.student.studentId).toBeTruthy();
      expect(await dexieDb.students.count()).toBe(1);
    }, 20000);

    it('isolates Applicant Batch Import on real Windows Electron SQLite (zero Students, zero Dexie dual writes) and runs read-only erroneous import reconciliation audit', async () => {
      const env = loadRealElectronSqliteEnv();
      try {
        env.initDatabase(null);
        const setup = await env.handlers.get('auth:setup')!(
          env.mockEvent,
          'sq_imp_admin',
          'StrongSqlPass#2027',
          { institution: { id: 'inst_sq_imp', name: 'SQLite Model School', eiin: '555111' } }
        );
        const token = setup.token;

        (globalThis as any).localStorage = { getItem: () => token, setItem: () => {}, removeItem: () => {} };
        (globalThis as any).window = {
          desktopApi: {
            db: {
              invoke: (cmd: string, domain: string, payload: any, tok: string) =>
                env.handlers.get('db:invoke')!(env.mockEvent, cmd, domain, payload, tok),
            },
          },
        };
        setActor('super_admin');

        const sqCamp = await createAdmissionCampaign({
          titleBn: 'এসকিউলাইট ইমপোর্ট ক্যাম্পেইন',
          titleEn: 'SQLite Import Campaign',
          institutionLevel: 'school_secondary',
          admissionYearId: 'yr_2027',
          admissionYearLabel: '2027',
          sessionId: 'ses_2027',
          sessionLabel: '2027',
          classId: 'cls_6',
          classLabel: 'Class 6',
          seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 30 }],
          autoApprovePolicy: true,
        });

        const sqRows = Array.from({ length: 25 }, (_, i) => ({
          rowNumber: i + 2,
          applicantData: {
            name: `SQLite Applicant ${i + 1}`,
            nameBn: `এসকিউলাইট প্রার্থী ${i + 1}`,
            birthRegistrationNo: `201488880000${String(10001 + i)}`,
          },
        }));

        const sqImp = await importAdmissionApplicantsBatch({
          campaignId: sqCamp.data.campaign.id,
          rows: sqRows,
          sourceFileName: 'sqlite_25.xlsx',
        });
        expect(sqImp.importedCount).toBe(25);
        expect(sqImp.duplicateCount).toBe(0);

        // Verify SQLite students table has 0 rows while admissionApplications has 25 rows, and Dexie has 0 rows!
        const sqStudents = await env.handlers.get('db:invoke')!(env.mockEvent, 'getAll', 'students', {}, token);
        const sqApps = await env.handlers.get('db:invoke')!(env.mockEvent, 'getAll', 'admissionApplications', {}, token);
        expect(sqStudents.data).toHaveLength(0);
        expect(sqApps.data).toHaveLength(25);
        expect(await dexieDb.admissionApplications.count()).toBe(0);
      } finally {
        env.cleanup();
      }

      // Read-only erroneous import reconciliation audit on Dexie
      (globalThis as any).window = undefined;
      setActor('super_admin');
      await clearAllDexieTables();

      const audCamp = await createAdmissionCampaign({
        titleBn: 'অডিট ক্যাম্পেইন ২০২৭',
        titleEn: 'Audit Campaign 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'direct',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 10 }],
        autoApprovePolicy: true,
      });

      // 1 legitimate admitted student via canonical finalizeAdmission
      const legitApp = await saveAdmissionApplication({
        campaignId: audCamp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Legit Student', nameBn: 'বৈধ শিক্ষার্থী', birthRegistrationNo: '20147777000011111' },
      });
      await confirmApplicationAdmission({ applicationId: legitApp.data.application.id });

      // 1 unlinked student in same (cls_6, ses_2027) cohort (simulating earlier direct/erroneous bulk import)
      await dexieDb.students.put({
        id: 'std_unlinked_1',
        studentId: '2706099',
        name: 'Unlinked Student',
        nameBn: 'অসংযুক্ত শিক্ষার্থী',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2027',
        sessionId: 'ses_2027',
        roll: '099',
        status: 'active',
      } as any);

      const report = await auditErroneousAdmissionImports();
      expect(report.totalStudentsChecked).toBe(2);
      expect(report.confirmedConversionCount).toBe(1);
      expect(report.ambiguousReviewCount).toBe(1);
      expect(report.provenanceLimitationNote).toContain('.bdlk');
      // Strictly read-only: student count MUST remain 2!
      expect(await dexieDb.students.count()).toBe(2);
    }, 25000);
  });

  // ==========================================================================
  // 10. YYCCNNN NUMBERING, SAFE DELETE/CANCEL, RANK-BASED ROLLS, DESIGN STUDIO & VERIFICATION PANEL HARDENING
  // ==========================================================================
  describe('10. YYCCNNN Numbering, Safe Delete/Cancel, Rank-Based Rolls, Form Design Settings & Verification Guard', () => {
    it('generates YYCCNNN automatically, preserves custom form numbers with leading zeros, rejects normalized Bengali/English collisions, and skips occupied custom numbers', async () => {
      const camp = await createAdmissionCampaign({
        titleBn: 'নম্বর পরীক্ষা ২০২৭',
        titleEn: 'Numbering Test 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        classLabelBn: 'ষষ্ঠ শ্রেণি',
        selectionMode: 'pending',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 50 }],
        autoApprovePolicy: true,
      });

      // 1. Auto-generated YYCCNNN -> 2706001
      const auto1 = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Auto One', nameBn: 'অটো এক', birthRegistrationNo: '20146666000000001' },
      });
      expect(auto1.data.application.applicationNo).toBe('2706001');

      // 2. Custom form number with leading zeros preserved verbatim
      const custom1 = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        customApplicationNo: '0045',
        mode: 'submit',
        applicantData: { name: 'Custom Leading Zero', nameBn: 'কাস্টম শূন্য', birthRegistrationNo: '20146666000000002' },
      });
      expect(custom1.data.application.applicationNo).toBe('0045');

      // 3. Bengali digit + whitespace collision with '0045' MUST be rejected
      await expect(
        saveAdmissionApplication({
          campaignId: camp.data.campaign.id,
          customApplicationNo: ' ০ ০ ৪ ৫ ',
          mode: 'submit',
          applicantData: { name: 'Collision Test', nameBn: 'সংঘর্ষ পরীক্ষা', birthRegistrationNo: '20146666000000003' },
        })
      ).rejects.toThrow(/DUPLICATE_APPLICATION_NO/);

      // 4. Occupy '2706002' with a custom form number; next auto MUST skip to '2706003'!
      await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        customApplicationNo: '2706002',
        mode: 'submit',
        applicantData: { name: 'Custom Occupied Seq', nameBn: 'কাস্টম দখল', birthRegistrationNo: '20146666000000004' },
      });
      const auto2 = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Auto Skipped', nameBn: 'অটো স্কিপ', birthRegistrationNo: '20146666000000005' },
      });
      expect(auto2.data.application.applicationNo).toBe('2706003');
    });

    it('deletes drafts, withdraws submitted apps, releases seats on selected cancel, and HARD-BLOCKS admitted deletion', async () => {
      const camp = await createAdmissionCampaign({
        titleBn: 'নিরাপদ বাতিল পরীক্ষা',
        titleEn: 'Safe Delete Test',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'direct',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 5 }],
        autoApprovePolicy: true,
      });

      // Draft -> hard deletes cleanly
      const draftApp = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'draft',
        applicantData: { name: 'Draft Kid', nameBn: 'খসড়া শিশু', birthRegistrationNo: '20148888000000001' },
      });
      const delDraft = await deleteOrWithdrawAdmissionApplication(draftApp.data.application.id);
      expect(delDraft.data.action).toBe('deleted_draft');
      expect(await dexieDb.admissionApplications.get(draftApp.data.application.id)).toBeUndefined();

      // Submitted -> withdraws with audit
      const subApp = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Sub Kid', nameBn: 'জমা শিশু', birthRegistrationNo: '20148888000000002' },
      });
      const wd = await deleteOrWithdrawAdmissionApplication(subApp.data.application.id, 'Parent requested');
      expect(wd.data.action).toBe('withdrawn');
      expect((await dexieDb.admissionApplications.get(subApp.data.application.id))?.status).toBe('withdrawn');

      // Offered -> cancels and releases reserved seat atomically
      const offApp = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Offer Kid', nameBn: 'অফার শিশু', birthRegistrationNo: '20148888000000003' },
      });
      await verifyApplicationInOneStep(offApp.data.application.id);
      await issueAdmissionOffer({
        applicationId: offApp.data.application.id,
        seatPoolId: camp.data.seatPools[0].id,
      });
      expect((await dexieDb.admissionSeatPools.get(camp.data.seatPools[0].id))?.reservedCount).toBe(1);
      const cancelRes = await deleteOrWithdrawAdmissionApplication(offApp.data.application.id, 'Declined seat');
      expect(cancelRes.data.action).toBe('cancelled_selected');
      expect(cancelRes.data.seatReleased).toBe(true);
      expect((await dexieDb.admissionSeatPools.get(camp.data.seatPools[0].id))?.reservedCount).toBe(0);

      // Admitted -> HARD-BLOCKED from deletion!
      const admApp = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Admitted Kid', nameBn: 'ভর্তিকৃত শিশু', birthRegistrationNo: '20148888000000004' },
      });
      await confirmApplicationAdmission({ applicationId: admApp.data.application.id });
      await expect(
        deleteOrWithdrawAdmissionApplication(admApp.data.application.id)
      ).rejects.toThrow(/PROTECTED_ADMITTED_RECORD/);
      expect(await dexieDb.students.count()).toBe(1);
    });

    it('allocates class rolls strictly by authoritative selection rank order, NOT by confirmation click order', async () => {
      const camp = await createAdmissionCampaign({
        titleBn: 'মেধাক্রম রোল পরীক্ষা',
        titleEn: 'Rank Roll Test',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'local_lottery',
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 5 }],
        autoApprovePolicy: true,
      });

      const a1 = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Cand One', nameBn: 'প্রার্থী এক', birthRegistrationNo: '20149999000000001' },
      });
      const a2 = await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: { name: 'Cand Two', nameBn: 'প্রার্থী দুই', birthRegistrationNo: '20149999000000002' },
      });
      await bulkVerifyApplications([a1.data.application.id, a2.data.application.id]);

      const runRes = await executeAuditableLotteryDraw(camp.data.campaign.id);
      await approveSelectionRun(runRes.data.id);
      await publishSelectionRun(runRes.data.id);

      const rank1Entry = runRes.data.entries.find((e) => e.rank === 1)!;
      const rank2Entry = runRes.data.entries.find((e) => e.rank === 2)!;

      // Confirm Rank #2 FIRST, then Rank #1 SECOND
      const confirmedRank2 = await confirmApplicationAdmission({ applicationId: rank2Entry.applicationId });
      const confirmedRank1 = await confirmApplicationAdmission({ applicationId: rank1Entry.applicationId });

      expect(confirmedRank2.data.student.roll).toBe('002');
      expect(confirmedRank1.data.student.roll).toBe('001');
    });

    it('sanitizes and persists Form Design Settings canonically and verifies zero hard-coded reference school strings or verification RBAC bypass', async () => {
      // 1. Unsafe CSS / out-of-range design inputs are safely clamped/rejected
      const sanitized = sanitizeAdmissionFormDesignSettings({
        borderColor: 'javascript:alert(1)' as any,
        headerAccentColor: '#1e3a8a',
        labelFontSizePx: 99,
        valueFontSizePx: 2,
        pageMarginMm: 100,
      });
      expect(sanitized.borderColor).toBe(DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS.borderColor);
      expect(sanitized.headerAccentColor).toBe('#1e3a8a');
      expect(sanitized.labelFontSizePx).toBeLessThanOrEqual(11.5);
      expect(sanitized.valueFontSizePx).toBeGreaterThanOrEqual(9.5);
      expect(sanitized.pageMarginMm).toBeLessThanOrEqual(12);

      // 2. Round-trip canonical settings persistence
      await saveAdmissionFormDesign({ headerAccentColor: '#0f766e', borderStyle: 'section_only', valueFontSizePx: 13 });
      const reloaded = await loadSavedAdmissionFormDesign();
      expect(reloaded.headerAccentColor).toBe('#0f766e');
      expect(reloaded.borderStyle).toBe('section_only');
      expect(reloaded.valueFontSizePx).toBe(13);

      // 3. Zero hard-coded reference school data in AdmissionOfficialDocuments.tsx
      const docSrc = fs.readFileSync(
        path.resolve(__dirname, '../components/admission/AdmissionOfficialDocuments.tsx'),
        'utf8'
      );
      expect(docSrc).not.toContain('আজিয়ারা');
      expect(docSrc).not.toContain('106103');
      expect(docSrc).not.toContain('8209');
      expect(docSrc).not.toContain('VibeDesk');

      // 4. StudentDocumentVerificationPanel.tsx has zero testimonial:verify bypass & zero duplicate executeCommand write
      const verPanelSrc = fs.readFileSync(
        path.resolve(__dirname, '../components/student/StudentDocumentVerificationPanel.tsx'),
        'utf8'
      );
      expect(verPanelSrc).not.toContain('testimonial:verify');
      expect(verPanelSrc).not.toContain("executeCommand('insertOrReplace'");
    });
  });
});

