import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { ALL_INSTITUTION_PROFILES } from '../constants/institutionProfiles';
import { buildAutomaticCurriculumActivation } from '../services/curriculumActivationService';
import {
  getActiveAssessmentSchema,
  validateAssessmentSchema,
  detectExamUnreconciledConflicts,
  applyAssessmentReconciliationPlan,
  matchesScopedExamResult
} from '../utils/assessmentReconciliation';
import { parseImportedMarkCell } from '../components/exam/MarkEntryGrid';
import { calculateClassMeritList } from '../utils/examCalculations';
import { useAppStore } from '../store/useAppStore';
import { db } from '../db/database';
import { AcademicClass, CurriculumSubjectMapping, ExamResult } from '../types';

describe('Universal Curriculum, Single Assessment Engine & Database Integrity Suite', () => {
  describe('1. Parameterized verification across ALL supported institution profiles', () => {
    it.each(ALL_INSTITUTION_PROFILES.map((p) => [p.id, p]))(
      'activates curriculum and computes deterministic, rule-complete assessment schemas for profile %s',
      (_id, profile) => {
        const academicClasses: AcademicClass[] = profile.defaultClasses.map((c, idx) => ({
          id: c.id || `cls_${idx + 1}`,
          name: c.name,
          nameBn: c.nameBn,
          isDefault: true
        }));

        const activation = buildAutomaticCurriculumActivation({
          profile,
          academicClasses,
          academicGroups: [],
          existingMappings: [],
          existingCurriculums: [],
          existingMasterSubjects: []
        });

        expect(activation.activeCurriculumIds.length).toBeGreaterThan(0);

        for (const mapping of activation.curriculumMappings) {
          const schema = getActiveAssessmentSchema(mapping);
          expect(schema.fullMarks).toBeGreaterThan(0);
          expect(schema.signature).toContain(`fm:${schema.fullMarks}`);
          expect(schema.signature).toContain(`pm:${schema.passMarks}`);
          expect(Object.keys(schema.components).length).toBeGreaterThan(0);

          // Changing a result-affecting rule (passMarks or cqMcqPassType) MUST change the schema signature
          const alteredPass = getActiveAssessmentSchema({
            ...mapping,
            passMarks: schema.passMarks + 1
          });
          expect(alteredPass.signature).not.toBe(schema.signature);
        }
      }
    );

    it('validates configured assessment structures and rejects component total or pass-mark mismatches', () => {
      const validSub: Partial<CurriculumSubjectMapping> = {
        fullMarks: 50,
        passMarks: 17,
        passLogic: 'continuous_non_gpa',
        subjectType: 'continuous_assessment',
        classWorkMarks: 20,
        practicalMarks: 10,
        classTestMarks: 20
      };
      expect(validateAssessmentSchema(validSub).valid).toBe(true);

      // Custom institutional CA split (15 + 10 + 15 = 40) must NOT be overridden by hardcoded 20/10/20
      const customCa = getActiveAssessmentSchema({
        fullMarks: 40,
        passMarks: 13,
        passLogic: 'continuous_non_gpa',
        subjectType: 'continuous_assessment',
        classWorkMarks: 15,
        practicalMarks: 10,
        classTestMarks: 15
      });
      expect(customCa.components).toEqual({ cw: 15, practical: 10, ct: 15 });
      expect(validateAssessmentSchema({
        fullMarks: 40,
        passMarks: 13,
        passLogic: 'continuous_non_gpa',
        subjectType: 'continuous_assessment',
        classWorkMarks: 15,
        practicalMarks: 10,
        classTestMarks: 15
      }).valid).toBe(true);

      // Component sum mismatch rejected
      const badSum = validateAssessmentSchema({
        fullMarks: 100,
        passMarks: 33,
        cqMarks: 50,
        mcqMarks: 25
      });
      expect(badSum.valid).toBe(false);
    });
  });

  describe('2. Cross-class isolation for shared subject codes (e.g., Agriculture 134, ICT 154) & valid 2/10 marks', () => {
    const academicClasses: AcademicClass[] = [
      { id: 'cls_6', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', isDefault: true },
      { id: 'cls_9', name: 'Class 9', nameBn: 'নবম শ্রেণি', isDefault: true }
    ];

    const cls6Agri: CurriculumSubjectMapping = {
      id: 'map_cls6_134',
      curriculumId: 'curr_nctb_2012',
      classId: 'cls_6',
      className: 'Class 6',
      groupName: 'Common',
      subjectCode: '134',
      name: 'Agriculture Studies',
      nameBn: 'কৃষিশিক্ষা',
      fullMarks: 50,
      passMarks: 17,
      passLogic: 'continuous_non_gpa',
      subjectType: 'continuous_assessment',
      classWorkMarks: 20,
      practicalMarks: 10,
      classTestMarks: 20,
      isActive: true
    } as any;

    const cls9Agri: CurriculumSubjectMapping = {
      id: 'map_cls9_134',
      curriculumId: 'curr_nctb_2012',
      classId: 'cls_9',
      className: 'Class 9',
      groupName: 'Science',
      subjectCode: '134',
      name: 'Agriculture Studies',
      nameBn: 'কৃষিশিক্ষা',
      fullMarks: 100,
      passMarks: 33,
      cqMarks: 50,
      mcqMarks: 25,
      practicalMarks: 25,
      isActive: true
    } as any;

    it('never flags Class 9 Agriculture (134) CQ/MCQ/Prac marks as conflicts in Class 6 Agriculture (134), and accepts valid 2/10 practical marks', () => {
      const results: ExamResult[] = [
        // Class 6 student with valid 2/10 practical mark
        {
          id: 'res_ex1_st6_map_cls6_134',
          examId: 'ex1',
          studentId: 'st6',
          subjectId: 'map_cls6_134',
          subjectCode: '134',
          classId: 'cls_6',
          className: 'Class 6',
          cw: 15,
          cwMarksObtained: 15,
          practical: 2,
          practicalMarksObtained: 2,
          ct: 14,
          ctMarksObtained: 14,
          continuous: 31,
          continuousMarksObtained: 31,
          total: 31
        } as any,
        // Class 9 student with valid 100-mark CQ/MCQ/Prac marks in the SAME examId
        {
          id: 'res_ex1_st9_map_cls9_134',
          examId: 'ex1',
          studentId: 'st9',
          subjectId: 'map_cls9_134',
          subjectCode: '134',
          classId: 'cls_9',
          className: 'Class 9',
          cq: 42,
          cqMarksObtained: 42,
          mcq: 20,
          mcqMarksObtained: 20,
          practical: 22,
          practicalMarksObtained: 22,
          total: 84
        } as any
      ];

      expect(
        matchesScopedExamResult({
          result: results[1],
          subject: cls6Agri,
          classId: 'cls_6',
          className: 'Class 6',
          academicClasses
        })
      ).toBe(false);

      const cls6Conflicts = detectExamUnreconciledConflicts({
        examId: 'ex1',
        subjects: [cls6Agri],
        examResults: results,
        classId: 'cls_6',
        className: 'Class 6',
        academicClasses,
        studentIds: ['st6']
      });
      expect(cls6Conflicts).toHaveLength(0);

      const cls9Conflicts = detectExamUnreconciledConflicts({
        examId: 'ex1',
        subjects: [cls9Agri],
        examResults: results,
        classId: 'cls_9',
        className: 'Class 9',
        academicClasses,
        studentIds: ['st9']
      });
      expect(cls9Conflicts).toHaveLength(0);
    });
  });

  describe('3. Safe lossless reconciliation, opt-in clamping, dirty-only return & idempotency', () => {
    it('preserves ambiguous/overflow marks under lossless_only and allowClamping=false, and returns only dirty rows', () => {
      const mapping: CurriculumSubjectMapping = {
        id: 'map_cls6_154',
        curriculumId: 'curr_nctb_2012',
        classId: 'cls_6',
        className: 'Class 6',
        subjectCode: '154',
        name: 'ICT',
        nameBn: 'আইসিটি',
        fullMarks: 50,
        passMarks: 17,
        cqMarks: 25,
        mcqMarks: 15,
        practicalMarks: 10,
        isActive: true
      } as any;

      const results: ExamResult[] = [
        {
          id: 'r_overflow',
          examId: 'ex1',
          studentId: 's1',
          subjectId: 'map_cls6_154',
          classId: 'cls_6',
          cq: 20,
          cqMarksObtained: 20,
          mcq: 12,
          mcqMarksObtained: 12,
          practical: 15, // exceeds 10
          practicalMarksObtained: 15
        } as any,
        {
          id: 'r_unrelated',
          examId: 'ex1',
          studentId: 's1',
          subjectId: 'map_cls6_101',
          classId: 'cls_6',
          cq: 65,
          cqMarksObtained: 65
        } as any
      ];

      // lossless_only MUST skip the overflow row without clamping or losing marks
      const lossless = applyAssessmentReconciliationPlan({
        examResults: results,
        newMapping: mapping,
        targetResultIds: ['r_overflow'],
        strategy: 'lossless_only',
        reconciledBy: 'admin'
      });
      expect(lossless.skippedAmbiguousCount).toBe(1);
      expect(lossless.dirtyResults).toHaveLength(0);
      expect(lossless.updatedResults[0].practicalMarksObtained).toBe(15);

      // clear_obsolete with allowClamping=false MUST NOT silently clamp practical=15 -> 10
      const noClamp = applyAssessmentReconciliationPlan({
        examResults: results,
        newMapping: mapping,
        targetResultIds: ['r_overflow'],
        strategy: 'clear_obsolete',
        allowClamping: false,
        reconciledBy: 'admin'
      });
      expect(noClamp.clampedCount).toBe(0);
      expect(noClamp.dirtyResults).toHaveLength(1);
      expect(noClamp.dirtyResults[0].id).toBe('r_overflow');
      expect(noClamp.dirtyResults[0].practicalMarksObtained).toBe(15);
      // Unrelated subject row is NOT in dirtyResults and untouched
      expect(noClamp.dirtyResults.some((r) => r.id === 'r_unrelated')).toBe(false);
    });
  });

  describe('4. Strict paste & Excel import validation (zero silent coercion or clamping)', () => {
    it('accepts valid 0, 2/10, blank, A, W, Bengali digits and rejects negatives, overflows, and non-numeric text', () => {
      expect(parseImportedMarkCell('', 10)).toEqual({ valid: true, value: null });
      expect(parseImportedMarkCell('0', 10)).toEqual({ valid: true, value: 0 });
      expect(parseImportedMarkCell('2', 10)).toEqual({ valid: true, value: 2 });
      expect(parseImportedMarkCell('১০', 10)).toEqual({ valid: true, value: 10 });
      expect(parseImportedMarkCell('A', 10)).toEqual({ valid: true, value: 'A' });
      expect(parseImportedMarkCell('W', 10)).toEqual({ valid: true, value: 'W' });

      expect(parseImportedMarkCell('-1', 10).valid).toBe(false);
      expect(parseImportedMarkCell('11', 10).valid).toBe(false);
      expect(parseImportedMarkCell('abc', 10).valid).toBe(false);
    });
  });

  describe('5. Durable saveExamResults, legacy ID deduplication, tombstones & merit ranking', () => {
    beforeEach(async () => {
      await db.examResults.clear();
      useAppStore.setState({ examResults: [] });
    });

    it('deduplicates legacy IDs atomically, persists durably to Dexie, and prevents resurrection after clear', async () => {
      // Seed legacy ID row
      const legacyRow: ExamResult = {
        id: 'legacy_999',
        examId: 'ex1',
        studentId: 's1',
        subjectId: 'map_cls6_134',
        subjectCode: '134',
        classId: 'cls_6',
        cw: 10,
        cwMarksObtained: 10,
        total: 10
      } as any;
      useAppStore.setState({ examResults: [legacyRow] });
      await db.examResults.put(legacyRow as any);

      // Save canonical ID row for same (ex1, s1, map_cls6_134)
      const canonicalRow: ExamResult = {
        id: 'res_ex1_s1_map_cls6_134',
        examId: 'ex1',
        studentId: 's1',
        subjectId: 'map_cls6_134',
        subjectCode: '134',
        classId: 'cls_6',
        cw: 18,
        cwMarksObtained: 18,
        practical: 2,
        practicalMarksObtained: 2,
        ct: 15,
        ctMarksObtained: 15,
        total: 35
      } as any;

      const { useAuthStore } = await import('../store/useAuthStore');
      useAuthStore.setState({
        isAuthenticated: true,
        activeRole: 'super_admin',
        currentUser: { id: 'usr_admin_001', username: 'admin', name: 'Super Admin', role: 'super_admin', isActive: true } as any,
      });
      const saveRes = await useAppStore.getState().saveExamResults([canonicalRow], []);
      expect(saveRes.success).toBe(true);
      expect(saveRes.persistedCount).toBe(1);
      expect(saveRes.deletedCount).toBe(1); // legacy_999 deleted & tombstoned!

      // Exactly 1 record in store AND in Dexie
      expect(useAppStore.getState().examResults).toHaveLength(1);
      expect(useAppStore.getState().examResults[0].id).toBe('res_ex1_s1_map_cls6_134');
      const dexieRows = await db.examResults.toArray();
      expect(dexieRows).toHaveLength(1);
      expect(dexieRows[0].id).toBe('res_ex1_s1_map_cls6_134');

      // Clear the mark -> deleted from both store and Dexie
      const clearRes = await useAppStore.getState().saveExamResults([], ['res_ex1_s1_map_cls6_134']);
      expect(clearRes.success).toBe(true);
      expect(useAppStore.getState().examResults).toHaveLength(0);
      expect(await db.examResults.count()).toBe(0);
    });

    it('enforces all-pass-first then ascending failedSubjectCount then descending totalObtained in total_marks merit ranking', () => {
      const summaries: any[] = [
        { studentId: 'fail_1_high', isPassed: false, failedSubjectCount: 1, totalObtained: 520, gpa: 0, hasAnyMarks: true, subjectReports: [] },
        { studentId: 'pass_low', isPassed: true, failedSubjectCount: 0, totalObtained: 510, gpa: 4.0, hasAnyMarks: true, subjectReports: [] },
        { studentId: 'fail_2_higher', isPassed: false, failedSubjectCount: 2, totalObtained: 530, gpa: 0, hasAnyMarks: true, subjectReports: [] }
      ];
      const ranked = calculateClassMeritList(summaries, { fail_1_high: 1, pass_low: 2, fail_2_higher: 3 }, 'total_marks');
      expect(ranked.map((r) => r.studentId)).toEqual(['pass_low', 'fail_1_high', 'fail_2_higher']);
    });
  });
});
