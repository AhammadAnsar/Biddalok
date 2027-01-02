import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  ACADEMIC_LIST_PAGE_SIZE,
  compareAcademicClasses,
  examResultMatchesAcademicContext,
  extractNumericClassCodeForAdmission,
  financialTransactionMatchesAcademicContext,
  migrateAcademicClassesWithCodes,
  paginateItems,
  resolveDashboardAcademicContext,
  sortAcademicClasses,
  sortAcademicSessionsDesc,
  sortAdmissionYearsDesc,
  studentMatchesAcademicContext,
  validateAcademicSessionInput,
  validateAdmissionYearInput,
} from '../utils/academicOrdering';
import { buildClassesForInstitutionProfile, getInstitutionProfile } from '../constants/institutionProfiles';
import { resolveCanonicalClassCode } from '../services/admission/admissionCoreService';
import { useAppStore } from '../store/useAppStore';
import { useAuthStore } from '../store/useAuthStore';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { AcademicClass, AcademicSession, AdmissionYearItem, ExamResult, FinancialTransaction, Student } from '../types';

describe('Academic Master Data Ordering, Immutable Class Codes & Dashboard Context', () => {
  beforeEach(() => {
    useAuthStore.setState({
      isAuthenticated: true,
      activeRole: 'super_admin',
      currentUser: {
        id: 'admin-test-1',
        username: 'admin',
        name: 'Test Admin',
        role: 'super_admin',
      } as any,
    });
    useAppStore.setState({
      academicClasses: [],
      retiredClassCodes: [],
      academicSessions: [],
      admissionYears: [],
      students: [],
      examResults: [],
      curriculumMappings: [],
      examRoutines: [],
      classTeacherAssignments: [],
      subjectTeacherAssignments: [],
      financialTransactions: [],
    });
  });

  // ==========================================================================
  // 1. ADMISSION YEAR (ভর্তি সাল) ORDERING & 10-RECORD PAGINATION
  // ==========================================================================
  describe('1. Admission Year (ভর্তি সাল) Descending Ordering & Pagination', () => {
    it('sorts admission years numerically descending (newest first) regardless of creation order or Bangla digits', () => {
      const unsorted: AdmissionYearItem[] = [
        { id: 'y1', year: '2023', yearBn: '২০২৩', isDefault: false },
        { id: 'y2', year: '2027', yearBn: '২০২৭', isDefault: false },
        { id: 'y3', year: '২০২৫', yearBn: '২০২৫', isDefault: false },
        { id: 'y4', year: '2024', yearBn: '২০২৪', isDefault: false },
        { id: 'y5', year: '2026', yearBn: '২০২৬', isDefault: true },
      ];

      const sorted = sortAdmissionYearsDesc(unsorted);
      expect(sorted.map((y) => y.yearBn)).toEqual(['২০২৭', '২০২৬', '২০২৫', '২০২৪', '২০২৩']);
    });

    it('sorts BEFORE paginating at 10 records per page', () => {
      // 15 years in ascending order: 2015..2029
      const years: AdmissionYearItem[] = Array.from({ length: 15 }, (_, i) => {
        const yr = String(2015 + i);
        return { id: `yr-${yr}`, year: yr, yearBn: yr, isDefault: yr === '2026' };
      });

      const sorted = sortAdmissionYearsDesc(years);
      const page1 = paginateItems(sorted, 1, ACADEMIC_LIST_PAGE_SIZE);
      const page2 = paginateItems(sorted, 2, ACADEMIC_LIST_PAGE_SIZE);

      expect(page1.items).toHaveLength(10);
      expect(page1.totalPages).toBe(2);
      expect(page1.startIndex).toBe(1);
      expect(page1.endIndex).toBe(10);
      expect(page1.items.map((y) => y.year)).toEqual([
        '2029', '2028', '2027', '2026', '2025',
        '2024', '2023', '2022', '2021', '2020',
      ]);

      expect(page2.items).toHaveLength(5);
      expect(page2.startIndex).toBe(11);
      expect(page2.endIndex).toBe(15);
      expect(page2.items.map((y) => y.year)).toEqual(['2019', '2018', '2017', '2016', '2015']);
    });

    it('validates admission year input and prevents duplicates across Bengali and English digits', () => {
      const existing: AdmissionYearItem[] = [
        { id: 'yr-2026', year: '2026', yearBn: '২০২৬', isDefault: true },
      ];
      expect(validateAdmissionYearInput({ year: '2026' }, existing).valid).toBe(false);
      expect(validateAdmissionYearInput({ year: '২০২৬' }, existing).valid).toBe(false);
      expect(validateAdmissionYearInput({ year: '26' }, existing).valid).toBe(false);
      expect(validateAdmissionYearInput({ year: '2027', yearBn: '২০২৭' }, existing).valid).toBe(true);
      // Editing self is allowed
      expect(validateAdmissionYearInput({ year: '2026', yearBn: '২০২৬' }, existing, 'yr-2026').valid).toBe(true);
    });
  });

  // ==========================================================================
  // 2. ACADEMIC SESSION (একাডেমিক সেশন) ORDERING & PAGINATION
  // ==========================================================================
  describe('2. Academic Session Descending Ordering (Single Before Range) & Pagination', () => {
    it('sorts by starting year descending, with single-year before range when start year matches', () => {
      const unsorted: AcademicSession[] = [
        { id: 's1', name: '2024-2025', nameBn: '২০২৪-২০২৫', isDefault: false },
        { id: 's2', name: '2026-2027', nameBn: '২০২৬-২০২৭', isDefault: false },
        { id: 's3', name: '2025', nameBn: '২০২৫', isDefault: false },
        { id: 's4', name: '2027-2028', nameBn: '২০২৭-২০২৮', isDefault: false },
        { id: 's5', name: '2024', nameBn: '২০২৪', isDefault: false },
        { id: 's6', name: '2026', nameBn: '২০২৬', isDefault: true },
        { id: 's7', name: '2027', nameBn: '২০২৭', isDefault: false },
        { id: 's8', name: '2025-2026', nameBn: '২০২৫-২০২৬', isDefault: false },
      ];

      const sorted = sortAcademicSessionsDesc(unsorted);
      expect(sorted.map((s) => s.name)).toEqual([
        '2027',
        '2027-2028',
        '2026',
        '2026-2027',
        '2025',
        '2025-2026',
        '2024',
        '2024-2025',
      ]);
    });

    it('paginates sorted mixed sessions at 10 records per page', () => {
      const sessions: AcademicSession[] = [];
      for (let yr = 2020; yr <= 2026; yr++) {
        sessions.push({ id: `r-${yr}`, name: `${yr}-${yr + 1}`, nameBn: `${yr}-${yr + 1}` });
        sessions.push({ id: `s-${yr}`, name: `${yr}`, nameBn: `${yr}` });
      }
      const sorted = sortAcademicSessionsDesc(sessions);
      const page1 = paginateItems(sorted, 1, 10);
      const page2 = paginateItems(sorted, 2, 10);

      expect(page1.items).toHaveLength(10);
      expect(page1.items.map((s) => s.name)).toEqual([
        '2026', '2026-2027',
        '2025', '2025-2026',
        '2024', '2024-2025',
        '2023', '2023-2024',
        '2022', '2022-2023',
      ]);
      expect(page2.items.map((s) => s.name)).toEqual([
        '2021', '2021-2022',
        '2020', '2020-2021',
      ]);
    });

    it('prevents duplicate sessions and validates format without breaking legacy IDs', () => {
      const existing: AcademicSession[] = [
        { id: 'legacy-sess-1', name: '2026', nameBn: '২০২৬', isDefault: true },
        { id: 'legacy-sess-2', name: '2026-2027', nameBn: '২০২৬-২০২৭', isDefault: false },
      ];
      expect(validateAcademicSessionInput({ name: '2026' }, existing).valid).toBe(false);
      expect(validateAcademicSessionInput({ name: '২০২৬-২০২৭' }, existing).valid).toBe(false);
      expect(validateAcademicSessionInput({ name: '2026 - 2027' }, existing).valid).toBe(false);
      expect(validateAcademicSessionInput({ name: '2027-2026' }, existing).valid).toBe(false);
      expect(validateAcademicSessionInput({ name: '2027' }, existing).valid).toBe(true);
      expect(validateAcademicSessionInput({ name: '2027-2028' }, existing).valid).toBe(true);
    });
  });

  // ==========================================================================
  // 3. ACADEMIC CLASS IMMUTABLE CXX CODES, MIGRATION & CANONICAL ORDERING
  // ==========================================================================
  describe('3. Immutable CXX Class Codes, Safe Migration & Canonical Ordering', () => {
    it('migrates legacy classes deterministically without altering internal IDs or guessing custom classes', () => {
      const legacy: AcademicClass[] = [
        { id: 'cls_ten', name: 'Ten', nameBn: 'দশম', code: '10', isDefault: false },
        { id: 'cls_six', name: 'Six', nameBn: 'ষষ্ঠ', code: '6', isDefault: true },
        { id: 'cls_one', name: 'One', nameBn: 'প্রথম', isDefault: false },
        { id: 'cls_twelve', name: 'Twelve', nameBn: 'দ্বাদশ', isDefault: false },
        { id: 'cls_custom_hifz', name: 'Hifz Special', nameBn: 'হিফজ বিশেষ', isDefault: false },
        { id: 'cls_kg', name: 'KG', nameBn: 'কেজি', isDefault: false },
        { id: 'cls_play', name: 'Play', nameBn: 'প্লে', isDefault: false },
        { id: 'cls_nursery', name: 'Nursery', nameBn: 'নার্সারি', isDefault: false },
        { id: 'cls_pre_primary', name: 'Pre-Primary', nameBn: 'প্রাক-প্রাথমিক', isDefault: false },
      ];

      const firstRun = migrateAcademicClassesWithCodes(legacy);
      expect(firstRun.changed).toBe(true);

      // Verify exact codes & educational order
      expect(firstRun.classes.map((c) => `${c.code}:${c.id}`)).toEqual([
        'P01:cls_play',
        'P02:cls_nursery',
        'P03:cls_kg',
        'C00:cls_pre_primary',
        'C01:cls_one',
        'C06:cls_six',
        'C10:cls_ten',
        'C12:cls_twelve',
        'C21:cls_custom_hifz',
      ]);

      // Idempotency: second run makes zero changes
      const secondRun = migrateAcademicClassesWithCodes(firstRun.classes);
      expect(secondRun.changed).toBe(false);
      expect(secondRun.classes.map((c) => c.code)).toEqual(firstRun.classes.map((c) => c.code));
    });

    it('handles Madrasah classes and dual-stream collisions deterministically without losing order', () => {
      const madrasahProfile = getInstitutionProfile('madrasah', 'alim');
      const madrasahClasses = buildClassesForInstitutionProfile(madrasahProfile, [
        'ebtedayee_wing',
        'dakhil_wing',
        'alim_wing',
      ]);

      // Single default invariant enforced!
      expect(madrasahClasses.filter((c) => c.isDefault)).toHaveLength(1);
      expect(madrasahClasses.map((c) => c.code)).toEqual([
        'C01', 'C02', 'C03', 'C04', 'C05',
        'C06', 'C07', 'C08', 'C09', 'C10',
        'C11', 'C12',
      ]);

      // Dual-stream institution with both General Class 6 and Dakhil 6 avoids collision
      const dualStream: AcademicClass[] = [
        { id: 'cls_6', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', isDefault: true },
        { id: 'cls_dak_6', name: 'Dakhil 6', nameBn: 'দাখিল ৬ষ্ঠ শ্রেণি', isDefault: false },
      ];
      const migratedDual = migrateAcademicClassesWithCodes(dualStream);
      expect(migratedDual.classes.map((c) => c.code)).toEqual(['C06', 'M06']);
      expect(compareAcademicClasses(migratedDual.classes[0], migratedDual.classes[1])).toBeLessThan(0);
    });

    it('preserves immutable code on rename, retires deleted codes, and blocks deleting referenced classes', () => {
      const store = useAppStore.getState();
      store.addAcademicClass({ id: 'cls_nine', name: 'Nine', nameBn: 'নবম', isDefault: false });
      store.addAcademicClass({ id: 'cls_six', name: 'Six', nameBn: 'ষষ্ঠ', isDefault: true });
      store.addAcademicClass({ id: 'cls_special', name: 'Special Batch', nameBn: 'বিশেষ ব্যাচ', isDefault: false });

      // Canonical order is strictly C06 -> C09 -> C21
      expect(useAppStore.getState().academicClasses.map((c) => c.code)).toEqual(['C06', 'C09', 'C21']);

      // Renaming class (even attempting to pass a different code) MUST NOT change its code or order
      useAppStore.getState().updateAcademicClass('cls_six', {
        name: 'Class Six (Science & General)',
        nameBn: 'ষষ্ঠ শ্রেণি (হালনাগাদ)',
        code: 'C99',
      });
      const renamed = useAppStore.getState().academicClasses.find((c) => c.id === 'cls_six');
      expect(renamed?.code).toBe('C06');
      expect(renamed?.name).toBe('Class Six (Science & General)');
      expect(useAppStore.getState().academicClasses.map((c) => c.code)).toEqual(['C06', 'C09', 'C21']);

      // Deleting unreferenced custom class retires C21; next custom class MUST receive C22 (never reuse C21)
      const deletedSpecial = useAppStore.getState().deleteAcademicClass('cls_special');
      expect(deletedSpecial).toBe(true);
      expect(useAppStore.getState().retiredClassCodes).toContain('C21');

      useAppStore.getState().addAcademicClass({
        id: 'cls_special_2',
        name: 'Another Batch',
        nameBn: 'অন্য ব্যাচ',
        isDefault: false,
      });
      expect(useAppStore.getState().academicClasses.find((c) => c.id === 'cls_special_2')?.code).toBe('C22');

      // Attach a student to cls_six -> deleting cls_six MUST be blocked
      useAppStore.setState({
        students: [
          {
            id: 'stu-1',
            studentId: '2606001',
            roll: '001',
            name: 'Rahim',
            classId: 'cls_six',
            class: 'Class Six (Science & General)',
            session: '2026',
            year: '2026',
          } as Student,
        ],
      });
      const deleteReferenced = useAppStore.getState().deleteAcademicClass('cls_six');
      expect(deleteReferenced).toBe(false);
      expect(useAppStore.getState().academicClasses.some((c) => c.id === 'cls_six')).toBe(true);

      // Safe archive deactivates without deleting historical link or releasing code
      useAppStore.getState().archiveAcademicClass('cls_six');
      const archived = useAppStore.getState().academicClasses.find((c) => c.id === 'cls_six');
      expect(archived?.status).toBe('inactive');
      expect(archived?.isDefault).toBe(false);
      expect(archived?.code).toBe('C06');
    });

    it('maps Admission Studio applicant number class code directly from immutable AcademicClass.code', () => {
      useAppStore.getState().addAcademicClass({ id: 'cls_six', name: 'Custom Renamed Label', nameBn: 'পরিবর্তিত নাম', code: 'C06', isDefault: true });
      useAppStore.getState().addAcademicClass({ id: 'cls_play', name: 'Play', nameBn: 'প্লে', code: 'P01', isDefault: false });

      // Even after renaming class to an arbitrary label, immutable code C06 still maps to '06'!
      expect(resolveCanonicalClassCode('cls_six', 'Custom Renamed Label')).toBe('06');
      expect(extractNumericClassCodeForAdmission(useAppStore.getState().academicClasses.find((c) => c.id === 'cls_play'))).toBe('00');
      expect(sortAcademicClasses(useAppStore.getState().academicClasses).map((c) => c.code)).toEqual(['P01', 'C06']);
    });
  });

  // ==========================================================================
  // 4. DASHBOARD DEFAULT YEAR/SESSION CONTEXT & LIVE REFRESH
  // ==========================================================================
  describe('4. Default Year/Session & Dashboard Context', () => {
    it('scopes students, exam results, and financial transactions to the active default year/session without mutating historical records', () => {
      const years: AdmissionYearItem[] = [
        { id: 'yr-2026', year: '2026', yearBn: '২০২৬', isDefault: true },
        { id: 'yr-2025', year: '2025', yearBn: '২০২৫', isDefault: false },
      ];
      const sessions: AcademicSession[] = [
        { id: 'sess-2026', name: '2026', nameBn: '২০২৬', isDefault: true },
        { id: 'sess-2025', name: '2025', nameBn: '২০২৫', isDefault: false },
      ];
      const students: Student[] = [
        { id: 's1', studentId: '2606001', roll: '001', name: 'A', classId: 'cls_six', class: 'Six', sessionId: 'sess-2026', session: '2026', year: '2026' } as Student,
        { id: 's2', studentId: '2606002', roll: '002', name: 'B', classId: 'cls_six', class: 'Six', sessionId: 'sess-2026', session: '2026', year: '2026' } as Student,
        { id: 's3', studentId: '2506001', roll: '001', name: 'C', classId: 'cls_six', class: 'Six', sessionId: 'sess-2025', session: '2025', year: '2025' } as Student,
      ];
      const results: ExamResult[] = [
        { id: 'r1', studentId: '2606001', sessionId: 'sess-2026', session: '2026' } as ExamResult,
        { id: 'r2', studentId: '2506001', sessionId: 'sess-2025', session: '2025' } as ExamResult,
      ];
      const txns: FinancialTransaction[] = [
        { id: 't1', voucherNo: 'V1', date: '2026-03-10', type: 'income', category: 'tuition', title: 'Fee', amount: 5000, paymentMethod: 'cash', status: 'completed', createdAt: '2026-03-10T00:00:00.000Z' },
        { id: 't2', voucherNo: 'V2', date: '2025-04-12', type: 'income', category: 'tuition', title: 'Fee', amount: 3000, paymentMethod: 'cash', status: 'completed', createdAt: '2025-04-12T00:00:00.000Z' },
      ];

      useAppStore.setState({
        admissionYears: years,
        academicSessions: sessions,
        students,
        examResults: results,
        financialTransactions: txns,
      });

      // Active context = 2026
      const ctx2026 = resolveDashboardAcademicContext({
        admissionYears: useAppStore.getState().admissionYears,
        academicSessions: useAppStore.getState().academicSessions,
        language: 'bn',
      });
      expect(ctx2026.hasValidDefaults).toBe(true);
      expect(ctx2026.admissionYear).toBe('2026');
      expect(ctx2026.sessionName).toBe('2026');
      expect(students.filter((s) => studentMatchesAcademicContext(s, ctx2026, sessions))).toHaveLength(2);
      expect(results.filter((r) => examResultMatchesAcademicContext(r, ctx2026))).toHaveLength(1);
      expect(txns.filter((t) => financialTransactionMatchesAcademicContext(t, ctx2026)).reduce((a, b) => a + b.amount, 0)).toBe(5000);

      // Switch defaults to 2025 using authoritative store actions
      useAppStore.getState().setDefaultAdmissionYear('yr-2025');
      useAppStore.getState().setDefaultSession('sess-2025');

      const ctx2025 = resolveDashboardAcademicContext({
        admissionYears: useAppStore.getState().admissionYears,
        academicSessions: useAppStore.getState().academicSessions,
        language: 'bn',
      });
      expect(ctx2025.hasValidDefaults).toBe(true);
      expect(ctx2025.admissionYear).toBe('2025');
      expect(ctx2025.sessionName).toBe('2025');
      expect(students.filter((s) => studentMatchesAcademicContext(s, ctx2025, sessions))).toHaveLength(1);
      expect(results.filter((r) => examResultMatchesAcademicContext(r, ctx2025))).toHaveLength(1);
      expect(txns.filter((t) => financialTransactionMatchesAcademicContext(t, ctx2025)).reduce((a, b) => a + b.amount, 0)).toBe(3000);

      // Historical student/result/finance records are NEVER mutated by switching Dashboard defaults
      expect(useAppStore.getState().students.find((s) => s.id === 's1')?.session).toBe('2026');
      expect(useAppStore.getState().financialTransactions.find((t) => t.id === 't1')?.date).toBe('2026-03-10');
    });

    it('reports missing/ambiguous defaults instead of silently picking an arbitrary record', () => {
      const noDefaults = resolveDashboardAcademicContext({
        admissionYears: [
          { id: 'yr-2026', year: '2026', yearBn: '২০২৬', isDefault: false },
          { id: 'yr-2025', year: '2025', yearBn: '২০২৫', isDefault: false },
        ],
        academicSessions: [
          { id: 'sess-2026', name: '2026', nameBn: '২০২৬', isDefault: false },
        ],
        language: 'bn',
      });
      expect(noDefaults.hasValidDefaults).toBe(false);
      expect(noDefaults.hasValidYearDefault).toBe(false);
      expect(noDefaults.hasValidSessionDefault).toBe(false);
      expect(noDefaults.admissionYear).toBe('');
      expect(noDefaults.sessionName).toBe('');

      // Student matching returns false when no default is configured (no silent arbitrary fallback)
      const st = { sessionId: 'sess-2026', session: '2026', year: '2026' };
      expect(studentMatchesAcademicContext(st, noDefaults)).toBe(false);
    });

    it('persists default year/session in canonical database and restores accurately across simulated restart', async () => {
      const years: AdmissionYearItem[] = [
        { id: 'yr-2027', year: '2027', yearBn: '২০২৭', isDefault: false },
        { id: 'yr-2026', year: '2026', yearBn: '২০২৬', isDefault: true },
      ];
      const sessions: AcademicSession[] = [
        { id: 'sess-2027', name: '2027', nameBn: '২০২৭', isDefault: false },
        { id: 'sess-2026', name: '2026', nameBn: '২০২৬', isDefault: true },
      ];

      await DatabaseProvider.replaceAll('admissionYears', years);
      await DatabaseProvider.replaceAll('academicSessions', sessions);
      useAppStore.setState({ admissionYears: years, academicSessions: sessions });

      // Change defaults to 2027 via store (which persists to canonical DB)
      useAppStore.getState().setDefaultAdmissionYear('yr-2027');
      useAppStore.getState().setDefaultSession('sess-2027');

      // Wait briefly for async persistence to flush
      await new Promise((r) => setTimeout(r, 50));

      // Simulate restart: clear Zustand in-memory state and re-read from canonical DatabaseProvider
      useAppStore.setState({ admissionYears: [], academicSessions: [] });
      const reloadedYears = await DatabaseProvider.getAll<AdmissionYearItem>('admissionYears');
      const reloadedSessions = await DatabaseProvider.getAll<AcademicSession>('academicSessions');

      const restoredCtx = resolveDashboardAcademicContext({
        admissionYears: reloadedYears,
        academicSessions: reloadedSessions,
        language: 'bn',
      });
      expect(restoredCtx.hasValidDefaults).toBe(true);
      expect(restoredCtx.admissionYearId).toBe('yr-2027');
      expect(restoredCtx.sessionId).toBe('sess-2027');
      expect(reloadedYears.filter((y) => y.isDefault)).toHaveLength(1);
      expect(reloadedSessions.filter((s) => s.isDefault)).toHaveLength(1);
    });
  });
});
