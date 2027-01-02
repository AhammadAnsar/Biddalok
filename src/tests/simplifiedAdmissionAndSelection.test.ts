import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { db as dexieDb, clearAllDexieTables } from '../db/database';
import { useAuthStore } from '../store/useAuthStore';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS,
  Student,
} from '../types';
import {
  admitLegacyUnadmittedApplications,
  applyEnrolledSelectionAdmissionDecision,
  deleteEnrolledExamActivity,
  deleteEnrolledLotteryActivity,
  deleteLegacyUnadmittedApplications,
  executeEnrolledLotteryDraw,
  getEnrolledSelectionWorkspace,
  getLegacyUnadmittedApplicants,
  processEnrolledExamMeritList,
  saveEnrolledExamActivity,
  saveEnrolledExamScores,
  saveEnrolledLotteryActivity,
  syncEnrolledExamCandidates,
} from '../services/admission/enrolledSelectionService';
import {
  createAdmissionCampaign,
  saveAdmissionApplication,
} from '../services/admission/admissionCoreService';
import {
  buildAdmissionDocumentPropsFromStudent,
  lookupStudentSelectionContext,
} from '../utils/studentAdmissionDocumentMapper';
import {
  AdmissionDetachableSheetDocument,
  AdmissionFormDocument,
} from '../components/admission/AdmissionOfficialDocuments';
import {
  loadSavedAdmissionFormDesign,
  saveAdmissionFormDesign,
} from '../components/admission/AdmissionDocumentStudioModal';
import { exportSelectionResultPdf } from '../utils/admissionPdfExporter';
import * as institutionalPrintPdf from '../utils/institutionalPrintPdf';

const requireCjs = createRequire(import.meta.url);
const ROOT = process.cwd();

function setActor(role: 'super_admin' | 'admin' | 'teacher' | 'staff' | null) {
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

function seedMasters() {
  useAppStore.setState({
    institution: {
      id: 'inst_simple_01',
      name: 'Shapla Adarsha High School',
      nameBn: 'শাপলা আদর্শ উচ্চ বিদ্যালয়',
      eiin: '125577',
      mpoCode: '4455',
      mobile: '01712000111',
      address: 'Sadar, Cumilla',
      addressBn: 'সদর, কুমিল্লা',
    } as any,
    admissionYears: [{ id: 'yr_2026', year: '2026', yearBn: '২০২৬', isDefault: true }],
    academicSessions: [{ id: 'ses_2026', name: '2026', nameBn: '২০২৬', isDefault: true }],
    academicClasses: [
      { id: 'cls_6', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', isDefault: true },
      { id: 'cls_7', name: 'Class 7', nameBn: 'সপ্তম শ্রেণি', isDefault: false },
    ],
    academicGroups: [{ id: 'grp_gen', name: 'General', nameBn: 'সাধারণ', isDefault: true }],
    academicSections: [{ id: 'sec_a', name: 'A', nameBn: 'ক', isDefault: true }],
    students: [],
  });
}

function loadRealElectronSqliteEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-simple-sel-'));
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

  return {
    tmpDir,
    handlers,
    initDatabase,
    closeDatabase,
    mockEvent,
    cleanup: () => {
      try {
        closeDatabase();
      } catch {
        // ignore
      }
      delete requireCjs.cache[dbModulePath];
      if (prevElectron) requireCjs.cache[electronModulePath] = prevElectron;
      else delete requireCjs.cache[electronModulePath];
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe('Simplified Direct Enrollment & Optional Independent Selection (নতুন ভর্তি + ভর্তি নির্বাচন)', () => {
  const originalWindow = (globalThis as any).window;

  beforeEach(async () => {
    (globalThis as any).window = undefined;
    await clearAllDexieTables();
    setActor('super_admin');
    seedMasters();
  });

  afterEach(async () => {
    (globalThis as any).window = originalWindow;
    await clearAllDexieTables();
  });

  it('1. Direct Manual Enrollment & Excel Bulk Student Import create valid Students + Enrollments with ZERO campaign or applicant staging', async () => {
    const store = useAppStore.getState();

    // A. Direct Manual Enrollment
    const manualStudent: Student = {
      id: 'std_manual_01',
      studentId: '2606001',
      formNo: '2606001',
      name: 'Nafisa Tabassum',
      nameBn: 'নাফিসা তাবাসসুম',
      class: 'Class 6',
      classId: 'cls_6',
      section: 'A',
      sectionId: 'sec_a',
      group: 'General',
      groupId: 'grp_gen',
      session: '2026',
      sessionId: 'ses_2026',
      year: '2026',
      roll: '001',
      gender: 'Female',
      dateOfBirth: '2014-03-10',
      birthRegNo: '20141916728104511',
      fatherName: 'Rafiqul Islam',
      fatherNameBn: 'রফিকুল ইসলাম',
      fatherMobile: '01715000111',
      motherName: 'Salma Begum',
      motherNameBn: 'সালমা বেগম',
      status: 'active',
    } as unknown as Student;

    await store.addStudent(manualStudent);

    // B. Excel Bulk Student Import
    const importedStudents: Student[] = [
      {
        id: 'std_excel_02',
        studentId: '2606002',
        name: 'Tanvir Ahmed',
        nameBn: 'তানভীর আহমেদ',
        class: 'Class 6',
        classId: 'cls_6',
        section: 'A',
        sectionId: 'sec_a',
        group: 'General',
        groupId: 'grp_gen',
        session: '2026',
        sessionId: 'ses_2026',
        year: '2026',
        roll: '002',
        gender: 'Male',
        dateOfBirth: '2014-01-15',
        fatherName: 'Kamal Hossain',
        fatherMobile: '01815000222',
        status: 'active',
      } as Student,
      {
        id: 'std_excel_03',
        studentId: '2606003',
        name: 'Sumaiya Akter',
        nameBn: 'সুমাইয়া আক্তার',
        class: 'Class 6',
        classId: 'cls_6',
        section: 'A',
        sectionId: 'sec_a',
        group: 'General',
        groupId: 'grp_gen',
        session: '2026',
        sessionId: 'ses_2026',
        year: '2026',
        roll: '003',
        gender: 'Female',
        dateOfBirth: '2014-06-20',
        fatherName: 'Abdul Karim',
        fatherMobile: '01915000333',
        status: 'active',
      } as Student,
    ];

    await store.bulkAddStudents(importedStudents);

    // Allow async store persistence queue to flush
    await new Promise((r) => setTimeout(r, 40));

    expect(await dexieDb.students.count()).toBe(3);
    const savedManual = await dexieDb.students.get('std_manual_01');
    expect(savedManual?.classId).toBe('cls_6');
    expect(savedManual?.sessionId).toBe('ses_2026');
    expect(savedManual?.roll).toBe('001');
    // ZERO admission campaigns or separate applicant records required!
    expect(await dexieDb.admissionCampaigns.count()).toBe(0);
    expect(await dexieDb.admissionApplicants.count()).toBe(0);
    expect(await dexieDb.admissionApplications.count()).toBe(0);
  });

  it('2. ভর্তি পরীক্ষা (Optional Enrolled Exam): selects manual & imported students equally, distinguishes 0/absent/incomplete, computes merit & waitlist, supports audited correction, and NEVER touches students/enrollments/examResults', async () => {
    const store = useAppStore.getState();
    const enrolledBatch: Student[] = [
      {
        id: 'std_e1',
        studentId: '2606011',
        name: 'Arifur Rahman',
        nameBn: 'আরিফুর রহমান',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        roll: '011',
        dateOfBirth: '2014-08-12', // younger in tie
        status: 'active',
      } as Student,
      {
        id: 'std_e2',
        studentId: '2606012',
        name: 'Maliha Chowdhury',
        nameBn: 'মালিহা চৌধুরী',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        roll: '012',
        dateOfBirth: '2014-02-05', // older in tie -> wins tie-break!
        status: 'active',
      } as Student,
      {
        id: 'std_e3',
        studentId: '2606013',
        name: 'Sajid Hasan',
        nameBn: 'সাজিদ হাসান',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        roll: '013',
        dateOfBirth: '2014-05-01',
        status: 'active',
      } as Student,
      {
        id: 'std_e4',
        studentId: '2606014',
        name: 'Rima Sultana',
        nameBn: 'রিমা সুলতানা',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        roll: '014',
        dateOfBirth: '2014-04-10',
        status: 'active',
      } as Student,
      {
        id: 'std_e5',
        studentId: '2606015',
        name: 'Fahim Faisal',
        nameBn: 'ফাহিম ফয়সাল',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        roll: '015',
        dateOfBirth: '2014-07-22',
        status: 'active',
      } as Student,
    ];
    await store.addStudent(enrolledBatch[0]);
    await store.bulkAddStudents(enrolledBatch.slice(1));
    await new Promise((r) => setTimeout(r, 40));

    // Seed canonical enrollment record for std_e1 to prove selection references enrollment.id directly
    await dexieDb.enrollments.put({
      id: 'enr_std_e1_2026',
      studentId: 'std_e1',
      sessionId: 'ses_2026',
      classId: 'cls_6',
      roll: '011',
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // 1. Setup Admission Test with 2 seats so top 2 -> selected, 3rd passed -> waitlisted
    const { activity, plan } = await saveEnrolledExamActivity({
      titleBn: 'ষষ্ঠ শ্রেণি ভর্তি মূল্যায়ন পরীক্ষা ২০২৬',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_6',
      classLabel: 'Class 6',
      classLabelBn: 'ষষ্ঠ শ্রেণি',
      seatCapacity: 2,
      passMarks: 40,
      components: [
        { id: 'cmp_bn', nameBn: 'বাংলা', maxMarks: 50, passMarks: 15 },
        { id: 'cmp_math', nameBn: 'গণিত', maxMarks: 50, passMarks: 15 },
      ],
    });

    // 2. Select all 5 enrolled students (manual + Excel-imported)
    const entries = await syncEnrolledExamCandidates({
      activityId: activity.id,
      studentIds: enrolledBatch.map((s) => s.id),
      defaultRoomName: 'কক্ষ-১০১',
    });
    expect(entries).toHaveLength(5);
    expect(entries[0].admissionExamRoll).toBe('EX-2606-001');
    expect(entries.find((e) => e.applicantId === 'std_e1')?.applicationId).toBe('enr_std_e1_2026');
    // Must NOT create duplicate students or applicants!
    expect(await dexieDb.students.count()).toBe(5);
    expect(await dexieDb.admissionApplicants.count()).toBe(0);

    // 3. Incomplete marks must block merit processing
    await expect(processEnrolledExamMeritList({ activityId: activity.id })).rejects.toThrow(/অসম্পূর্ণ/);

    // 4. Enter marks:
    // std_e1 = 82 (40+42), std_e2 = 82 (41+41, older DOB -> Rank 1!), std_e3 = 75 (Rank 3 -> Waitlist #1),
    // std_e4 = 0 + 10 = 10 (present with 0 in Bangla -> failed), std_e5 = absent
    const byStudent = new Map(entries.map((e) => [e.applicantId, e]));
    await saveEnrolledExamScores({
      activityId: activity.id,
      updates: [
        { entryId: byStudent.get('std_e1')!.id, attendance: 'present', componentScores: { cmp_bn: 40, cmp_math: 42 } },
        { entryId: byStudent.get('std_e2')!.id, attendance: 'present', componentScores: { cmp_bn: 41, cmp_math: 41 } },
        { entryId: byStudent.get('std_e3')!.id, attendance: 'present', componentScores: { cmp_bn: 35, cmp_math: 40 } },
        { entryId: byStudent.get('std_e4')!.id, attendance: 'present', componentScores: { cmp_bn: 0, cmp_math: 10 } },
        { entryId: byStudent.get('std_e5')!.id, attendance: 'absent', componentScores: {} },
      ],
    });

    // Regular academic examResults must stay strictly 0!
    expect(await dexieDb.examResults.count()).toBe(0);

    // 5. Process Merit, Selected & Waiting Lists
    const runV1 = await processEnrolledExamMeritList({ activityId: activity.id });
    expect(runV1.version).toBe(1);
    const selectedV1 = runV1.entries.filter((e) => e.outcome === 'selected');
    const waitlistedV1 = runV1.entries.filter((e) => e.outcome === 'waitlisted');
    const notSelectedV1 = runV1.entries.filter((e) => e.outcome === 'not_selected');

    expect(selectedV1.map((e) => e.applicantId)).toEqual(['std_e2', 'std_e1']);
    expect(waitlistedV1.map((e) => [e.applicantId, e.waitlistPosition])).toEqual([['std_e3', 1]]);
    expect(notSelectedV1).toHaveLength(2);

    // 6. Audited correction requires explicit reason
    await expect(processEnrolledExamMeritList({ activityId: activity.id })).rejects.toThrow(/কারণ/);

    await saveEnrolledExamScores({
      activityId: activity.id,
      correctionReason: 'গণিত খাতা পুনঃনিরীক্ষণ',
      updates: [
        { entryId: byStudent.get('std_e3')!.id, attendance: 'present', componentScores: { cmp_bn: 45, cmp_math: 48 } },
      ],
    });
    const runV2 = await processEnrolledExamMeritList({
      activityId: activity.id,
      correctionReason: 'গণিত খাতা পুনঃনিরীক্ষণের পর সংশোধিত মেধাতালিকা',
    });
    expect(runV2.version).toBe(2);
    expect(runV2.entries.filter((e) => e.outcome === 'selected').map((e) => e.applicantId)).toEqual([
      'std_e3',
      'std_e2',
    ]);

    // Original student class rolls and studentIds remain 100% untouched!
    const s3After = await dexieDb.students.get('std_e3');
    expect(s3After?.roll).toBe('013');
    expect(s3After?.studentId).toBe('2606013');
    expect(plan.components).toHaveLength(2);

    // 7. Deleting optional exam activity NEVER deletes students or enrollments!
    await deleteEnrolledExamActivity(activity.id, 'পরীক্ষা সেটআপ মুছে ফেলা হলো');
    expect(await dexieDb.students.count()).toBe(5);
    expect(await dexieDb.enrollments.count()).toBe(1);
  });

  it('3. ভর্তি লটারি (Optional Enrolled Lottery): commits CSPRNG draw once, guarantees Office Mode & Live Studio parity across reloads, enforces central-policy lock, and NEVER modifies students', async () => {
    const store = useAppStore.getState();
    const participants: Student[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `std_lot_${idx + 1}`,
      studentId: `260700${idx + 1}`,
      formNo: `260700${idx + 1}`,
      name: `Participant ${idx + 1}`,
      nameBn: `অংশগ্রহণকারী ${idx + 1}`,
      class: 'Class 7',
      classId: 'cls_7',
      session: '2026',
      sessionId: 'ses_2026',
      roll: `00${idx + 1}`,
      status: 'active',
    })) as Student[];

    await store.bulkAddStudents(participants);
    await new Promise((r) => setTimeout(r, 40));

    const { activity } = await saveEnrolledLotteryActivity({
      titleBn: 'সপ্তম শ্রেণি ভর্তি লটারি ২০২৬',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_7',
      classLabel: 'Class 7',
      classLabelBn: 'সপ্তম শ্রেণি',
      seatCapacity: 3,
      participantStudentIds: participants.map((p) => p.id),
    });

    const committedRun = await executeEnrolledLotteryDraw(activity.id);
    expect(committedRun.algorithmVersion).toBe('FISHER_YATES_CSPRNG_REJECTION_V1');
    expect(committedRun.resultHash).toMatch(/^[0-9a-f]{64}$/);

    const selected = committedRun.entries.filter((e) => e.outcome === 'selected');
    const waitlisted = committedRun.entries.filter((e) => e.outcome === 'waitlisted');
    expect(selected).toHaveLength(3);
    expect(waitlisted).toHaveLength(5);
    expect(waitlisted.map((w) => w.waitlistPosition)).toEqual([1, 2, 3, 4, 5]);

    // Reloading workspace (Office Mode vs Live Lottery Studio) or retrying draw returns the EXACT SAME locked outcome!
    const retryRun = await executeEnrolledLotteryDraw(activity.id);
    expect(retryRun.id).toBe(committedRun.id);
    expect(retryRun.resultHash).toBe(committedRun.resultHash);
    expect(retryRun.entries.map((e) => e.applicantId)).toEqual(
      committedRun.entries.map((e) => e.applicantId)
    );

    const ws = await getEnrolledSelectionWorkspace();
    expect(ws.lotteryActivities[0]?.latestRun?.resultHash).toBe(committedRun.resultHash);

    // Attempting to alter participants after draw is locked must fail
    await expect(
      saveEnrolledLotteryActivity({
        activityId: activity.id,
        titleBn: 'সপ্তম শ্রেণি ভর্তি লটারি ২০২৬',
        sessionId: 'ses_2026',
        sessionLabel: '2026',
        classId: 'cls_7',
        classLabel: 'Class 7',
        seatCapacity: 5,
        participantStudentIds: participants.slice(0, 4).map((p) => p.id),
      })
    ).rejects.toThrow(/লক/);

    // Mandatory official central-selection lock blocks unauthorized local lottery/exam
    await createAdmissionCampaign({
      titleBn: 'সরকারি কেন্দ্রীয় ভর্তি ২০২৬',
      titleEn: 'Mandatory Central Selection 2026',
      institutionLevel: 'school_secondary',
      admissionYearId: 'yr_2026',
      admissionYearLabel: '2026',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_6',
      classLabel: 'Class 6',
      selectionMode: 'official_import',
      isMandatoryCentralSelection: true,
      applicationStartDate: '2026-01-01',
      applicationEndDate: '2026-01-31',
      seatPools: [
        { quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ আসন', quotaLabelEn: 'General', totalCapacity: 50 },
      ],
      autoApprovePolicy: true,
    });

    await expect(
      saveEnrolledLotteryActivity({
        titleBn: 'অননুমোদিত স্থানীয় লটারি',
        sessionId: 'ses_2026',
        sessionLabel: '2026',
        classId: 'cls_6',
        classLabel: 'Class 6',
        seatCapacity: 10,
        participantStudentIds: [participants[0].id],
      })
    ).rejects.toThrow(/কেন্দ্রীয় নির্বাচন/);

    // Deleting lottery activity leaves all 8 enrolled students intact!
    await deleteEnrolledLotteryActivity(activity.id);
    expect(await dexieDb.students.count()).toBe(8);
  });

  it('4. Direct Admission Form Generation & Form Design Studio map enrolled Student + optional selection context accurately with zero fabrication', async () => {
    const store = useAppStore.getState();
    const stu: Student = {
      id: 'std_doc_01',
      studentId: '2606099',
      formNo: '2606099',
      name: 'Mahmudul Hasan',
      nameBn: 'মাহমুদুল হাসান',
      class: 'Class 6',
      classId: 'cls_6',
      section: 'A',
      sectionId: 'sec_a',
      group: 'General',
      groupId: 'grp_gen',
      session: '2026',
      sessionId: 'ses_2026',
      year: '2026',
      roll: '099',
      gender: 'Male',
      religion: 'Islam',
      bloodGroup: 'O+',
      dateOfBirth: '2014-09-01',
      birthRegNo: '20141916728109999',
      fatherName: 'Anwar Hossain',
      fatherNameBn: 'আনোয়ার হোসেন',
      fatherMobile: '01711998877',
      motherName: 'Nasrin Akter',
      motherNameBn: 'নাসরিন আক্তার',
      villageBn: 'রামপুর',
      upazilaBn: 'আদর্শ সদর',
      districtBn: 'কুমিল্লা',
      prevSchool: 'রামপুর সরকারি প্রাথমিক বিদ্যালয়',
      status: 'active',
    } as unknown as Student;

    await store.addStudent(stu);
    await new Promise((r) => setTimeout(r, 30));

    // Customize and save institution-scoped Form Design Settings
    const savedDesign = await saveAdmissionFormDesign(
      {
        borderStyle: 'borderless',
        valueFontSizePx: 13,
        showSiblingsSection: false,
      },
      'inst_simple_01',
      'admission_form'
    );
    expect(savedDesign.borderStyle).toBe('borderless');
    expect(savedDesign.valueFontSizePx).toBe(13);
    expect(savedDesign.showSiblingsSection).toBe(false);

    const loadedDesign = await loadSavedAdmissionFormDesign('inst_simple_01', 'admission_form');
    expect(loadedDesign.borderStyle).toBe('borderless');

    const selCtx = await lookupStudentSelectionContext(stu.id);
    const docProps = buildAdmissionDocumentPropsFromStudent({
      student: stu,
      institution: useAppStore.getState().institution,
      academicClasses: useAppStore.getState().academicClasses,
      academicSections: useAppStore.getState().academicSections,
      academicGroups: useAppStore.getState().academicGroups,
      academicSessions: useAppStore.getState().academicSessions,
      selectionContext: selCtx,
      design: loadedDesign,
      isBn: true,
    });

    const formHtml = renderToStaticMarkup(React.createElement(AdmissionFormDocument, docProps));
    const sheetHtml = renderToStaticMarkup(
      React.createElement(AdmissionDetachableSheetDocument, docProps)
    );

    // Real database-driven institution & student values rendered; zero reference school hardcoding!
    expect(docProps.applicant.birthRegistrationNo).toBe('20141916728109999');
    expect(formHtml).toContain('শাপলা আদর্শ উচ্চ বিদ্যালয়');
    expect(formHtml).toContain('মাহমুদুল হাসান');
    expect(formHtml).toContain('রামপুর সরকারি প্রাথমিক বিদ্যালয়');
    expect(formHtml).toContain('>9</span>');
    expect(formHtml).not.toContain('106103');
    expect(formHtml).not.toContain('VibeDesk');

    // Confirmed bottom half of Detachable Sheet shows actual enrolled Roll & Student ID, and top half does NOT fabricate an exam card!
    expect(sheetHtml).toContain('মাহমুদুল হাসান');
    expect(sheetHtml).toContain('০৯৯');

    // Reset to default design settings
    const resetDesign = await saveAdmissionFormDesign(
      DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS,
      'inst_simple_01',
      'admission_form'
    );
    expect(resetDesign.borderStyle).toBe('full');
  });

  it('5. Historical Legacy Unadmitted Applicants remain safely preserved without auto-conversion or deletion', async () => {
    const campRes = await createAdmissionCampaign({
      titleBn: 'পূর্বের ভর্তি ক্যাম্পেইন ২০২৫',
      titleEn: 'Legacy Campaign 2025',
      institutionLevel: 'school_secondary',
      admissionYearId: 'yr_2026',
      admissionYearLabel: '2026',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_6',
      classLabel: 'Class 6',
      selectionMode: 'pending',
      applicationStartDate: '2026-01-01',
      applicationEndDate: '2026-01-31',
      seatPools: [
        { quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ আসন', quotaLabelEn: 'General', totalCapacity: 25 },
      ],
      autoApprovePolicy: true,
    });

    await saveAdmissionApplication({
      campaignId: campRes.data.campaign.id,
      mode: 'submit',
      applicantData: {
        name: 'Legacy Applicant One',
        nameBn: 'পুরাতন আবেদনকারী ১',
        gender: 'Female',
        dateOfBirth: '2014-04-04',
        fatherName: 'Habibur Rahman',
        fatherMobile: '01799001122',
      },
    });

    // Must NOT auto-convert legacy applicant into students!
    expect(await dexieDb.students.count()).toBe(0);

    const legacyItems = await getLegacyUnadmittedApplicants();
    expect(legacyItems).toHaveLength(1);
    expect(legacyItems[0].applicant.nameBn).toBe('পুরাতন আবেদনকারী ১');
  });

  it('6. Real Windows Electron SQLite (v12) End-to-End Parity: Direct Enrollment + ভর্তি পরীক্ষা + ভর্তি লটারি with ZERO Dexie dual writes', async () => {
    const env = loadRealElectronSqliteEnv();
    try {
      env.initDatabase(null);
      const setupRes = await env.handlers.get('auth:setup')!(
        env.mockEvent,
        'headmaster_sqlite',
        'StrongPass#2026!',
        {
          institution: {
            id: 'inst_simple_01',
            name: 'Shapla Adarsha High School',
            nameBn: 'শাপলা আদর্শ উচ্চ বিদ্যালয়',
            eiin: '125577',
          },
        }
      );
      expect(setupRes.success).toBe(true);
      const token = setupRes.token;

      (globalThis as any).window = {
        desktopApi: {
          isDesktop: true,
          db: {
            invoke: (action: string, domain: string, payload: any) =>
              env.handlers.get('db:invoke')!(env.mockEvent, action, domain, payload, token),
          },
        },
      };

      // Persist 3 enrolled students directly to authoritative SQLite via canonical store
      await useAppStore.getState().bulkAddStudents([
        {
          id: 'sq_stu_1',
          studentId: '2606101',
          name: 'Rafiul Karim',
          nameBn: 'রাফিউল করিম',
          class: 'Class 6',
          classId: 'cls_6',
          session: '2026',
          sessionId: 'ses_2026',
          roll: '101',
          dateOfBirth: '2014-01-10',
          status: 'active',
        } as Student,
        {
          id: 'sq_stu_2',
          studentId: '2606102',
          name: 'Nusrat Jahan',
          nameBn: 'নুসরাত জাহান',
          class: 'Class 6',
          classId: 'cls_6',
          session: '2026',
          sessionId: 'ses_2026',
          roll: '102',
          dateOfBirth: '2014-03-15',
          status: 'active',
        } as Student,
        {
          id: 'sq_stu_3',
          studentId: '2606103',
          name: 'Mehedi Hasan',
          nameBn: 'মেহেদী হাসান',
          class: 'Class 6',
          classId: 'cls_6',
          session: '2026',
          sessionId: 'ses_2026',
          roll: '103',
          dateOfBirth: '2014-05-20',
          status: 'active',
        } as Student,
      ]);
      await new Promise((r) => setTimeout(r, 40));

      // ZERO Dexie shadow writes on Desktop!
      expect(await dexieDb.students.count()).toBe(0);

      // Run ভর্তি লটারি directly against real Windows SQLite
      const lotSetup = await saveEnrolledLotteryActivity({
        titleBn: 'SQLite ষষ্ঠ শ্রেণি লটারি ২০২৬',
        sessionId: 'ses_2026',
        sessionLabel: '2026',
        classId: 'cls_6',
        classLabel: 'Class 6',
        seatCapacity: 2,
        participantStudentIds: ['sq_stu_1', 'sq_stu_2', 'sq_stu_3'],
      });
      const sqliteLotteryRun = await executeEnrolledLotteryDraw(lotSetup.activity.id);
      expect(sqliteLotteryRun.entries.filter((e) => e.outcome === 'selected')).toHaveLength(2);
      expect(sqliteLotteryRun.entries.filter((e) => e.outcome === 'waitlisted')).toHaveLength(1);

      // Run ভর্তি পরীক্ষা directly against real Windows SQLite
      const exmSetup = await saveEnrolledExamActivity({
        titleBn: 'SQLite ষষ্ঠ শ্রেণি ভর্তি পরীক্ষা ২০২৬',
        sessionId: 'ses_2026',
        sessionLabel: '2026',
        classId: 'cls_6',
        classLabel: 'Class 6',
        seatCapacity: 2,
        passMarks: 30,
        components: [{ id: 'c_gen', nameBn: 'সাধারণ মূল্যায়ন', maxMarks: 100, passMarks: 30 }],
      });
      const sqEntries = await syncEnrolledExamCandidates({
        activityId: exmSetup.activity.id,
        studentIds: ['sq_stu_1', 'sq_stu_2', 'sq_stu_3'],
      });
      await saveEnrolledExamScores({
        activityId: exmSetup.activity.id,
        updates: [
          { entryId: sqEntries[0].id, attendance: 'present', componentScores: { c_gen: 88 } },
          { entryId: sqEntries[1].id, attendance: 'present', componentScores: { c_gen: 94 } },
          { entryId: sqEntries[2].id, attendance: 'present', componentScores: { c_gen: 72 } },
        ],
      });
      const sqMerit = await processEnrolledExamMeritList({ activityId: exmSetup.activity.id });
      expect(sqMerit.entries.filter((e) => e.outcome === 'selected')).toHaveLength(2);
      expect(sqMerit.entries.filter((e) => e.outcome === 'waitlisted')).toHaveLength(1);

      // Verify SQLite students count is still strictly 3 and Dexie count is strictly 0
      const sqliteStudents = await env.handlers.get('db:invoke')!(
        env.mockEvent,
        'getAll',
        'students',
        {},
        token
      );
      expect(sqliteStudents.success).toBe(true);
      expect(sqliteStudents.data).toHaveLength(3);
      expect(await dexieDb.students.count()).toBe(0);
      expect(await dexieDb.admissionSelectionRuns.count()).toBe(0);
    } finally {
      env.cleanup();
    }
  });

  it('7. SQLite FK Regression Fix: durably deletes single & bulk students who came through old Admission Process (enrollments + admissionConversions RESTRICT FKs)', async () => {
    const env = loadRealElectronSqliteEnv();
    try {
      env.initDatabase(null);
      const setupRes = await env.handlers.get('auth:setup')!(
        env.mockEvent,
        'principal_del_admin',
        'StrongPass#2026!',
        { institution: { id: 'inst_simple_01', name: 'Shapla High', eiin: '125577' } }
      );
      expect(setupRes.success).toBe(true);
      const token = setupRes.token;

      (globalThis as any).window = {
        desktopApi: {
          isDesktop: true,
          db: {
            invoke: (action: string, domain: string, payload: any) =>
              env.handlers.get('db:invoke')!(env.mockEvent, action, domain, payload, token),
          },
        },
      };

      const invoke = (action: string, domain: string, payload: any) =>
        env.handlers.get('db:invoke')!(env.mockEvent, action, domain, payload, token);

      const now = new Date().toISOString();
      // Seed legacy admission campaign + applicant + application + seatPool + offer + student + enrollment + admissionConversion
      await invoke('insertOrReplace', 'admissionCampaigns', {
        id: 'leg_camp_del',
        institutionId: 'inst_simple_01',
        code: 'ADM-2027-6',
        titleBn: 'ভর্তি ২০২৭',
        titleEn: 'Admission 2027',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2027',
        admissionYearLabel: '2027',
        sessionId: 'ses_2027',
        sessionLabel: '2027',
        classId: 'cls_6',
        classLabel: 'Class 6',
        selectionMode: 'direct_policy',
        allowDirectException: true,
        allowTcException: true,
        isMandatoryCentralSelection: false,
        applicationStartDate: '2026-12-01',
        applicationEndDate: '2026-12-30',
        requiredDocuments: [],
        waitlistEnabled: true,
        offerValidityDays: 7,
        tieBreakRules: [],
        policyVersion: 1,
        policyStatus: 'approved',
        revision: 1,
        createdBy: 'Admin',
        createdAt: now,
        updatedAt: now,
      });
      await invoke('insertOrReplace', 'admissionSeatPools', {
        id: 'leg_pool_del',
        institutionId: 'inst_simple_01',
        campaignId: 'leg_camp_del',
        classId: 'cls_6',
        groupId: '',
        sectionId: '',
        shiftId: '',
        quotaCode: 'GENERAL',
        quotaLabelBn: 'সাধারণ',
        quotaLabelEn: 'General',
        totalCapacity: 50,
        confirmedCount: 2,
        reservedCount: 0,
        allowFallbackToGeneral: true,
        priorityOrder: 1,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });

      for (const idx of [1, 2]) {
        await invoke('insertOrReplace', 'admissionApplicants', {
          id: `leg_ap_${idx}`,
          institutionId: 'inst_simple_01',
          name: `Converted Student ${idx}`,
          nameBn: `ভর্তিকৃত শিক্ষার্থী ${idx}`,
          gender: 'Male',
          dateOfBirth: '2015-01-01',
          fatherName: 'Father',
          motherName: 'Mother',
          guardianMobile: '01711000000',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        });
        await invoke('insertOrReplace', 'admissionApplications', {
          id: `leg_app_${idx}`,
          institutionId: 'inst_simple_01',
          campaignId: 'leg_camp_del',
          applicantId: `leg_ap_${idx}`,
          applicationNo: `270600${idx}`,
          applicationDate: '2026-12-10',
          admissionYearId: 'yr_2027',
          sessionId: 'ses_2027',
          classId: 'cls_6',
          quotaCode: 'GENERAL',
          assignedRoute: 'direct',
          status: 'admitted',
          tcVerificationStatus: 'not_applicable',
          duplicateReviewStatus: 'none',
          finalStudentId: `conv_stu_${idx}`,
          finalEnrollmentId: `conv_enr_${idx}`,
          revision: 1,
          createdBy: 'Admin',
          createdAt: now,
          updatedAt: now,
        });
        await invoke('insertOrReplace', 'admissionOffers', {
          id: `leg_off_${idx}`,
          institutionId: 'inst_simple_01',
          offerNo: `OFF-${idx}`,
          campaignId: 'leg_camp_del',
          seatPoolId: 'leg_pool_del',
          applicationId: `leg_app_${idx}`,
          applicantId: `leg_ap_${idx}`,
          quotaCode: 'GENERAL',
          selectionRoute: 'direct_policy',
          status: 'converted',
          offeredAt: now,
          expiresAt: now,
          offeredBy: 'Admin',
          revision: 1,
          updatedAt: now,
        });
        await useAppStore.getState().addStudent({
          id: `conv_stu_${idx}`,
          studentId: `270600${idx}`,
          name: `Converted Student ${idx}`,
          nameBn: `ভর্তিকৃত শিক্ষার্থী ${idx}`,
          class: 'Class 6',
          classId: 'cls_6',
          session: '2027',
          sessionId: 'ses_2027',
          roll: `00${idx}`,
          status: 'Active',
        } as Student);
        await invoke('insertOrReplace', 'enrollments', {
          id: `conv_enr_${idx}`,
          studentId: `conv_stu_${idx}`,
          sessionId: 'ses_2027',
          classId: 'cls_6',
          roll: `00${idx}`,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        await invoke('insertOrReplace', 'admissionConversions', {
          id: `leg_conv_${idx}`,
          institutionId: 'inst_simple_01',
          campaignId: 'leg_camp_del',
          applicationId: `leg_app_${idx}`,
          applicantId: `leg_ap_${idx}`,
          offerId: `leg_off_${idx}`,
          seatPoolId: 'leg_pool_del',
          studentId: `conv_stu_${idx}`,
          publicStudentId: `270600${idx}`,
          enrollmentId: `conv_enr_${idx}`,
          sessionId: 'ses_2027',
          classId: 'cls_6',
          classRoll: `00${idx}`,
          selectionRoute: 'direct_policy',
          idempotencyKey: `idem_conv_${idx}`,
          status: 'committed',
          convertedBy: 'Admin',
          convertedAt: now,
          revision: 1,
        });
      }

      // Single delete of conv_stu_1 MUST succeed durably in SQLite despite RESTRICT FKs!
      await useAppStore.getState().deleteStudent('conv_stu_1');
      // Bulk delete of conv_stu_2 MUST also succeed durably in SQLite!
      await useAppStore.getState().bulkDeleteStudents(['conv_stu_2']);

      // Simulate full application restart & inspect raw SQLite tables
      env.closeDatabase();
      env.initDatabase(null);

      const afterStudents = await invoke('getAll', 'students', {});
      const afterEnrollments = await invoke('getAll', 'enrollments', {});
      const afterConversions = await invoke('getAll', 'admissionConversions', {});

      expect(afterStudents.data).toHaveLength(0);
      expect(afterEnrollments.data).toHaveLength(0);
      expect(afterConversions.data).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });

  it('8. Legacy Archive Decision Workflow: reviews 20 unresolved archived applications, directly admits selected ones into students, and permanently deletes remaining archive cleanly', async () => {
    const camp = await createAdmissionCampaign({
      titleBn: 'পুরোনো ভর্তি কার্যক্রম ২০২৭',
      titleEn: 'Legacy Campaign 2027',
      institutionLevel: 'school_secondary',
      admissionYearId: 'yr_2026',
      admissionYearLabel: '2027',
      sessionId: 'ses_2026',
      sessionLabel: '2027',
      classId: 'cls_6',
      classLabel: 'Class 6',
      classLabelBn: 'ষষ্ঠ শ্রেণি',
      selectionMode: 'pending',
      applicationStartDate: '2026-12-01',
      applicationEndDate: '2026-12-30',
      seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 30 }],
      autoApprovePolicy: true,
    });

    for (let i = 1; i <= 20; i++) {
      await saveAdmissionApplication({
        campaignId: camp.data.campaign.id,
        mode: 'submit',
        applicantData: {
          name: `Archived Applicant ${i}`,
          nameBn: `আর্কাইভ আবেদনকারী ${i}`,
          gender: i % 2 === 0 ? 'Female' : 'Male',
          dateOfBirth: '2015-03-10',
          fatherName: `Father ${i}`,
          fatherNameBn: `পিতা ${i}`,
          motherName: `Mother ${i}`,
          guardianMobile: `017110000${String(i).padStart(2, '0')}`,
        },
        quotaCode: 'GENERAL',
      });
    }

    const initialArchive = await getLegacyUnadmittedApplicants();
    expect(initialArchive).toHaveLength(20);

    // Decision A: Directly admit 2 archived applicants into canonical students
    const toAdmitIds = initialArchive.slice(0, 2).map((x) => x.application.id);
    const admitRes = await admitLegacyUnadmittedApplications(toAdmitIds);
    expect(admitRes.createdStudents).toHaveLength(2);
    expect(await dexieDb.students.count()).toBe(2);

    const remainingArchive = await getLegacyUnadmittedApplicants();
    expect(remainingArchive).toHaveLength(18);

    // Decision B: Permanently delete all remaining 18 unresolved archived applications
    const delRes = await deleteLegacyUnadmittedApplications(
      remainingArchive.map((x) => x.application.id)
    );
    expect(delRes.deletedCount).toBe(18);

    expect(await getLegacyUnadmittedApplicants()).toHaveLength(0);
    expect(await dexieDb.admissionApplications.count()).toBe(0);
    expect(await dexieDb.admissionApplicants.count()).toBe(0);
    expect(await dexieDb.admissionCampaigns.count()).toBe(0);
    // Previously admitted students remain 100% safe!
    expect(await dexieDb.students.count()).toBe(2);
  });

  it('9. Merit Class-Roll Final Admission & Full Activity Cascade Delete: assigns class rolls strictly by merit rank, promotes waiting list when marked not_admitted, and preserves admitted students when deleting activity', async () => {
    const store = useAppStore.getState();
    await store.bulkAddStudents([
      {
        id: 'm_stu_1',
        studentId: '2706091',
        formNo: 'F-901',
        roll: '091', // arbitrary application-time roll
        name: 'Candidate One',
        nameBn: 'প্রার্থী এক',
        fatherNameBn: 'আব্দুল করিম',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        dateOfBirth: '2014-05-01',
        status: 'Active',
      } as Student,
      {
        id: 'm_stu_2',
        studentId: '2706092',
        formNo: 'F-902',
        roll: '092',
        name: 'Candidate Two',
        nameBn: 'প্রার্থী দুই',
        fatherNameBn: 'রফিকুল ইসলাম',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        dateOfBirth: '2014-04-01',
        status: 'Active',
      } as Student,
      {
        id: 'm_stu_3',
        studentId: '2706093',
        formNo: 'F-903',
        roll: '093',
        name: 'Candidate Three',
        nameBn: 'প্রার্থী তিন',
        fatherNameBn: 'মিজানুর রহমান',
        class: 'Class 6',
        classId: 'cls_6',
        session: '2026',
        sessionId: 'ses_2026',
        dateOfBirth: '2014-03-01',
        status: 'Active',
      } as Student,
    ]);
    await new Promise((r) => setTimeout(r, 30));

    const { activity } = await saveEnrolledExamActivity({
      titleBn: 'ষষ্ঠ শ্রেণি ভর্তি পরীক্ষা ২০২৭',
      sessionId: 'ses_2026',
      sessionLabel: '2027',
      classId: 'cls_6',
      classLabel: 'Class 6',
      classLabelBn: 'ষষ্ঠ শ্রেণি',
      seatCapacity: 2,
      components: [{ id: 'c_total', nameBn: 'লিখিত', maxMarks: 100, passMarks: 30 }],
    });

    const entries = await syncEnrolledExamCandidates({
      activityId: activity.id,
      studentIds: ['m_stu_1', 'm_stu_2', 'm_stu_3'],
    });
    const byStu = new Map(entries.map((e) => [e.applicantId, e]));

    // Scores: m_stu_3 = 95 (Merit #1), m_stu_2 = 86 (Merit #2), m_stu_1 = 78 (Waiting #1 / Merit #3)
    await saveEnrolledExamScores({
      activityId: activity.id,
      updates: [
        { entryId: byStu.get('m_stu_3')!.id, attendance: 'present', componentScores: { c_total: 95 } },
        { entryId: byStu.get('m_stu_2')!.id, attendance: 'present', componentScores: { c_total: 86 } },
        { entryId: byStu.get('m_stu_1')!.id, attendance: 'present', componentScores: { c_total: 78 } },
      ],
    });
    await processEnrolledExamMeritList({ activityId: activity.id });

    // Merit #2 does NOT take admission -> mark 'not_admitted'
    await applyEnrolledSelectionAdmissionDecision({
      activityId: activity.id,
      studentIds: ['m_stu_2'],
      decision: 'not_admitted',
    });

    // Bulk confirm Merit #1 (m_stu_3) and Waiting #1 (m_stu_1)
    const confirmRes = await applyEnrolledSelectionAdmissionDecision({
      activityId: activity.id,
      studentIds: ['m_stu_1', 'm_stu_3'], // intentionally passed in reverse merit order!
      decision: 'admitted',
    });
    expect(confirmRes.updatedStudents).toHaveLength(2);

    // Merit #1 (m_stu_3) MUST receive Class Roll '001' & preserve formNo 'F-903'!
    const s3 = await dexieDb.students.get('m_stu_3');
    expect(s3?.roll).toBe('001');
    expect(s3?.formNo).toBe('F-903');

    // Waiting #1 (m_stu_1) MUST receive Class Roll '002' & preserve formNo 'F-901'!
    const s1 = await dexieDb.students.get('m_stu_1');
    expect(s1?.roll).toBe('002');
    expect(s1?.formNo).toBe('F-901');

    // Deleting the Exam Activity MUST wipe 100% of that activity's records while leaving admitted students untouched!
    await deleteEnrolledExamActivity(activity.id);
    expect(await dexieDb.admissionCampaigns.count()).toBe(0);
    expect(await dexieDb.admissionSeatPools.count()).toBe(0);
    expect(await dexieDb.admissionTestPlans.count()).toBe(0);
    expect(await dexieDb.admissionTestEntries.count()).toBe(0);
    expect(await dexieDb.admissionSelectionRuns.count()).toBe(0);
    expect(await dexieDb.admissionAuditLogs.count()).toBe(0);

    // Main student database records & merit rolls remain 100% intact!
    expect((await dexieDb.students.get('m_stu_3'))?.roll).toBe('001');
    expect((await dexieDb.students.get('m_stu_1'))?.roll).toBe('002');
  });

  it('10. Official Letterhead Result PDF: renders Primary Selected List and Waiting List on strictly separate A4 pages with 3-column Admission Committee footer and zero hardcoded institution names', async () => {
    let capturedElement: React.ReactElement | null = null;
    const pdfSpy = vi
      .spyOn(institutionalPrintPdf, 'exportReactElementToPdf')
      .mockImplementation(async (el) => {
        capturedElement = el;
        return true;
      });

    try {
      const stuMap = new Map<string, Student>([
        [
          'p_stu_1',
          {
            id: 'p_stu_1',
            studentId: '2706001',
            formNo: '2706001',
            name: 'Nafisa Tabassum',
            nameBn: 'নাফিসা তাবাসসুম',
            fatherNameBn: 'মোঃ রফিকুল ইসলাম',
          } as Student,
        ],
        [
          'p_stu_2',
          {
            id: 'p_stu_2',
            studentId: '2706002',
            formNo: '2706002',
            name: 'Tanvir Ahmed',
            nameBn: 'তানভীর আহমেদ',
            fatherNameBn: 'মোঃ কামাল হোসেন',
          } as Student,
        ],
      ]);

      await exportSelectionResultPdf({
        institution: useAppStore.getState().institution,
        staff: [],
        campaign: {
          id: 'c_pdf_1',
          institutionId: 'inst_simple_01',
          code: 'ESEL-EXM-2027',
          titleBn: 'ষষ্ঠ শ্রেণি ভর্তি পরীক্ষা ২০২৭',
          titleEn: 'Class 6 Admission Test 2027',
          institutionLevel: 'school_secondary',
          admissionYearId: 'yr_2027',
          admissionYearLabel: '2027',
          sessionId: 'ses_2027',
          sessionLabel: '2027',
          classId: 'cls_6',
          classLabel: 'Class 6',
          classLabelBn: 'ষষ্ঠ শ্রেণি',
          selectionMode: 'admission_test',
          allowDirectException: true,
          allowTcException: true,
          isMandatoryCentralSelection: false,
          applicationStartDate: '2026-12-01',
          applicationEndDate: '2026-12-20',
          requiredDocuments: [],
          waitlistEnabled: true,
          offerValidityDays: 7,
          tieBreakRules: [],
          policyVersion: 1,
          policyStatus: 'approved',
          revision: 1,
          createdBy: 'Admin',
          createdAt: '2026-12-29T00:00:00.000Z',
          updatedAt: '2026-12-29T00:00:00.000Z',
        },
        run: {
          id: 'run_pdf_1',
          institutionId: 'inst_simple_01',
          runNo: 'MERIT-V1',
          campaignId: 'c_pdf_1',
          runType: 'admission_test',
          version: 1,
          status: 'published',
          frozenEligibleIds: ['p_stu_1', 'p_stu_2'],
          frozenSeatPoolsSnapshot: [
            {
              seatPoolId: 'sp_1',
              quotaCode: 'GENERAL',
              totalCapacity: 1,
              confirmedCount: 0,
              reservedCount: 0,
              availableAtFreeze: 1,
            },
          ],
          inputHash: 'abc123',
          resultHash: 'def45678901234567890',
          entries: [
            {
              applicationId: 'p_stu_1',
              applicantId: 'p_stu_1',
              applicationNo: '2706001',
              publicDisplayName: 'নাফিসা তাবাসসুম',
              quotaCode: 'GENERAL',
              seatPoolId: 'sp_1',
              outcome: 'selected',
              rank: 1,
              score: 92,
            },
            {
              applicationId: 'p_stu_2',
              applicantId: 'p_stu_2',
              applicationNo: '2706002',
              publicDisplayName: 'তানভীর আহমেদ',
              quotaCode: 'GENERAL',
              seatPoolId: 'sp_1',
              outcome: 'waitlisted',
              rank: 2,
              waitlistPosition: 1,
              score: 85,
            },
          ],
          publishedAt: '2026-12-29T00:00:00.000Z',
          createdBy: 'Admin',
          createdAt: '2026-12-29T00:00:00.000Z',
          revision: 1,
        },
        studentMap: stuMap,
        isBn: true,
      });

      expect(capturedElement).not.toBeNull();
      const html = renderToStaticMarkup(capturedElement!);

      // Must contain strictly 2 separate A4 pages (Page 1 = Selected, Page 2 = Waiting)
      const pageMatches = html.match(/data-pdf-page="true"/g) || [];
      expect(pageMatches).toHaveLength(2);
      expect(html).toContain('প্রাথমিক নির্বাচিত শিক্ষার্থী তালিকা');
      expect(html).toContain('অপেক্ষমাণ শিক্ষার্থী তালিকা');
      expect(html).toContain('শাপলা আদর্শ উচ্চ বিদ্যালয়');
      expect(html).not.toContain('আজিয়ারা উচ্চ বিদ্যালয়');
      expect(html).toContain('সূত্র/স্মারক নং:');
      expect(html).toContain('ফলাফল প্রকাশের তারিখ:');
      expect(html).toContain('মুদ্রণের তারিখ:');
      expect(html).toContain('মেরিট পজিশন');
      expect(html).toContain('পিতার নাম');
      expect(html).toContain('মোঃ রফিকুল ইসলাম');
      expect(html).toContain('মোঃ কামাল হোসেন');
      expect(html).toContain('সদস্য/শ্রেণি শিক্ষক');
      expect(html).toContain('আহ্বায়ক');
      expect(html).toContain('সদস্য সচিব/প্রধান শিক্ষক');
      expect(html).toContain('ভর্তি কমিটি');
    } finally {
      pdfSpy.mockRestore();
    }
  });
});

