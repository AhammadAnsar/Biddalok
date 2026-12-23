import { describe, it, expect, beforeEach } from 'vitest';
import {
  evaluateSubjectMarks,
  calculateStudentExamSummary,
  resolveCqMcqPassMode,
  isCombinedPaperSubjectConfig
} from '../utils/examCalculations';
import { resolveClassCurriculumSubjects } from '../utils/examReportUtils';
import {
  ensureNctb2025CurriculumSeed,
  computeCanonicalCurriculumMappingKey,
  defaultCurriculumId
} from '../data/defaultCurriculumData';
import { buildAutomaticCurriculumActivation } from '../services/curriculumActivationService';
import { getInstitutionProfile } from '../constants/institutionProfiles';
import {
  getCurriculumMappingTombstones,
  recordCurriculumMappingTombstones,
  clearCurriculumMappingTombstones
} from '../db/database';
import { useAppStore } from '../store/useAppStore';
import { CurriculumSubjectMapping, ExamResult, GradingRule } from '../types';

const RULES: GradingRule[] = [
  { id: 'g1', grade: 'A+', gpa: 5.0, minMarks: 80, maxMarks: 100, remarks: 'Outstanding' },
  { id: 'g2', grade: 'A', gpa: 4.0, minMarks: 70, maxMarks: 79, remarks: 'Excellent' },
  { id: 'g3', grade: 'A-', gpa: 3.5, minMarks: 60, maxMarks: 69, remarks: 'Very Good' },
  { id: 'g4', grade: 'B', gpa: 3.0, minMarks: 50, maxMarks: 59, remarks: 'Good' },
  { id: 'g5', grade: 'C', gpa: 2.0, minMarks: 40, maxMarks: 49, remarks: 'Satisfactory' },
  { id: 'g6', grade: 'D', gpa: 1.0, minMarks: 33, maxMarks: 39, remarks: 'Pass' },
  { id: 'g7', grade: 'F', gpa: 0.0, minMarks: 0, maxMarks: 32, remarks: 'Fail' }
];

describe('Curriculum Deletion Tombstones, Class-wise CA Deactivation & Pass-Logic Consistency', () => {
  beforeEach(async () => {
    await clearCurriculumMappingTombstones([
      'csm_sec2025_c7_154',
      'curr_nctb_2012::class 7::general::154'
    ]);
  });

  it('1. Deleted curriculum subject NEVER resurrects across ensureNctb2025CurriculumSeed or buildAutomaticCurriculumActivation on restart', async () => {
    const initial = ensureNctb2025CurriculumSeed(undefined, undefined);
    const isClass7 = (m: { classId?: string; className?: string }) =>
      m.classId === 'cls_seven' || m.classId === 'cls_7' || /Class 7|Seven|সপ্তম/i.test(m.className || '');
    const targetCa = initial.curriculumMappings.find(
      m => m.curriculumId === defaultCurriculumId && isClass7(m) && m.subjectCode === '154'
    );
    expect(targetCa).toBeDefined();

    const deletedId = targetCa!.id;
    const deletedKey = computeCanonicalCurriculumMappingKey(targetCa!);

    // Simulate deleting the subject and persisting tombstones
    await recordCurriculumMappingTombstones([deletedId, deletedKey]);
    const remainingMappings = initial.curriculumMappings.filter(m => m.id !== deletedId);
    const tombstones = await getCurriculumMappingTombstones();

    // Simulate app restart: 1) ensureNctb2025CurriculumSeed
    const afterSeed = ensureNctb2025CurriculumSeed(remainingMappings, initial.masterSubjects, tombstones);
    expect(afterSeed.curriculumMappings.some(m => m.id === deletedId)).toBe(false);
    expect(
      afterSeed.curriculumMappings.some(
        m => m.curriculumId === defaultCurriculumId && isClass7(m) && m.subjectCode === '154'
      )
    ).toBe(false);

    // Simulate app restart: 2) buildAutomaticCurriculumActivation
    const profile = getInstitutionProfile('secondary', 'mpo');
    const afterActivate = buildAutomaticCurriculumActivation({
      profile,
      academicClasses: useAppStore.getState().academicClasses,
      academicGroups: useAppStore.getState().academicGroups,
      existingCurriculums: useAppStore.getState().curriculums,
      existingMasterSubjects: afterSeed.masterSubjects,
      existingMappings: afterSeed.curriculumMappings,
      deletedTombstones: tombstones
    });

    expect(afterActivate.curriculumMappings.some(m => m.id === deletedId)).toBe(false);
    expect(
      afterActivate.subjects.some(s => isClass7(s) && s.code === '154')
    ).toBe(false);
  });

  it('2. setClassActiveContinuousSubjects keeps only chosen CA subject(s) active and hides inactive ones from Tabulation/Marksheet/Progress Report', () => {
    const seeded = ensureNctb2025CurriculumSeed(undefined, undefined);
    useAppStore.setState({ curriculumMappings: seeded.curriculumMappings });
    const isClass7 = (m: { classId?: string; className?: string }) =>
      m.classId === 'cls_seven' || m.classId === 'cls_7' || /Class 7|Seven|সপ্তম/i.test(m.className || '');

    const class7Ca = seeded.curriculumMappings.filter(
      m =>
        m.curriculumId === defaultCurriculumId &&
        isClass7(m) &&
        (m.subjectType === 'continuous_assessment' || m.passLogic === 'continuous_non_gpa')
    );
    expect(class7Ca.length).toBeGreaterThanOrEqual(2);

    const chosenCa = class7Ca[0];
    useAppStore.getState().setClassActiveContinuousSubjects(defaultCurriculumId, 'Seven', [chosenCa.id]);

    const updatedMappings = useAppStore.getState().curriculumMappings;
    const resolvedForReports = resolveClassCurriculumSubjects({
      curriculumMappings: updatedMappings,
      curriculums: useAppStore.getState().curriculums,
      targetClass: 'Seven',
      academicClasses: useAppStore.getState().academicClasses,
      academicGroups: useAppStore.getState().academicGroups
    });

    const resolvedCa = resolvedForReports.filter(
      m => m.subjectType === 'continuous_assessment' || m.passLogic === 'continuous_non_gpa'
    );
    expect(resolvedCa).toHaveLength(1);
    expect(resolvedCa[0].id).toBe(chosenCa.id);

    // Also verify inactive CA mappings are preserved in curriculumMappings (for easy reactivation) with isActive === false
    const deactivatedCa = updatedMappings.filter(
      m =>
        m.curriculumId === defaultCurriculumId &&
        isClass7(m) &&
        (m.subjectType === 'continuous_assessment' || m.passLogic === 'continuous_non_gpa') &&
        m.id !== chosenCa.id
    );
    expect(deactivatedCa.every(m => m.isActive === false)).toBe(true);
  });

  it('3. Class 7 Bangla 1st Paper CQ+MCQ=33 matches 100% between Mark Entry and Marksheet under Combined Pass (no stale CQ-only fail)', () => {
    const bangla1: CurriculumSubjectMapping = {
      id: 'csm_c7_101',
      curriculumId: defaultCurriculumId,
      className: 'Class 7',
      subjectCode: '101',
      name: 'Bangla 1st Paper',
      nameBn: 'বাংলা ১ম পত্র',
      fullMarks: 100,
      passMarks: 33,
      cqMarks: 70,
      cqPassMarks: 23,
      mcqMarks: 30,
      mcqPassMarks: 10,
      subjectType: 'compulsory',
      cqMcqPassType: 'combined',
      paperPassType: 'separate',
      // Even if legacy passLogic had stale 'individual_separator', explicit cqMcqPassType='combined' must win!
      passLogic: 'individual_separator'
    };

    expect(resolveCqMcqPassMode(bangla1)).toBe('combined');
    expect(isCombinedPaperSubjectConfig(bangla1)).toBe(false);

    // Student scores CQ=20, MCQ=13 => Total=33 (below cqPassMarks=23, but combined pass = 33 >= 33!)
    const markEntryEval = evaluateSubjectMarks({ cq: 20, mcq: 13, practical: null, continuous: null }, bangla1, RULES);
    expect(markEntryEval.isPassed).toBe(true);
    expect(markEntryEval.grade).toBe('D');
    expect(markEntryEval.gpa).toBe(1.0);

    const results: ExamResult[] = [
      {
        id: 'res_ex1_st1_101',
        examId: 'ex1',
        studentId: 'st1',
        subjectId: bangla1.id,
        cq: 20,
        mcq: 13,
        cqMarksObtained: 20,
        mcqMarksObtained: 13,
        total: 33,
        totalMarksObtained: 33
      }
    ];

    const summary = calculateStudentExamSummary('st1', [bangla1], results, 'ex1', RULES);
    expect(summary.isPassed).toBe(true);
    expect(summary.subjectReports[0].evaluation.isPassed).toBe(true);
    expect(summary.subjectReports[0].evaluation.grade).toBe('D');
  });

  it('4. Combined 1st+2nd Paper with CQ/MCQ Combined Pass does NOT fail due to stale combinedCqPass threshold', () => {
    const bangla1: CurriculumSubjectMapping = {
      id: 'csm_c7_101',
      curriculumId: defaultCurriculumId,
      className: 'Class 7',
      subjectCode: '101',
      name: 'Bangla 1st Paper',
      nameBn: 'বাংলা ১ম পত্র',
      fullMarks: 100,
      passMarks: 33,
      cqMarks: 70,
      mcqMarks: 30,
      subjectType: 'compulsory',
      cqMcqPassType: 'combined',
      paperPassType: 'combined',
      combinedWithSubjectCode: '102',
      combinedTotalMarks: 150,
      combinedPassMarks: 50,
      combinedCqPass: 40, // Stale CQ-only threshold — must NOT apply when cqMcqPassType === 'combined'
      passLogic: 'gross_combined'
    };
    const bangla2: CurriculumSubjectMapping = {
      id: 'csm_c7_102',
      curriculumId: defaultCurriculumId,
      className: 'Class 7',
      subjectCode: '102',
      name: 'Bangla 2nd Paper',
      nameBn: 'বাংলা ২য় পত্র',
      fullMarks: 50,
      passMarks: 17,
      cqMarks: 50,
      mcqMarks: 0,
      subjectType: 'compulsory',
      cqMcqPassType: 'combined',
      paperPassType: 'combined',
      combinedWithSubjectCode: '101',
      combinedTotalMarks: 150,
      combinedPassMarks: 50,
      combinedCqPass: 40,
      passLogic: 'gross_combined'
    };

    // Bangla 1st: CQ=18 + MCQ=15 = 33; Bangla 2nd: CQ=18 = 18 => Combined Total = 51 >= 50 (PASS!)
    // Combined CQ = 36 < 40, which previously caused false FAIL in Marksheet!
    const results: ExamResult[] = [
      { id: 'r1', examId: 'ex1', studentId: 'st1', subjectId: 'csm_c7_101', cqMarksObtained: 18, mcqMarksObtained: 15 },
      { id: 'r2', examId: 'ex1', studentId: 'st1', subjectId: 'csm_c7_102', cqMarksObtained: 18 }
    ];

    const summary = calculateStudentExamSummary('st1', [bangla1, bangla2], results, 'ex1', RULES);
    expect(summary.isPassed).toBe(true);
    expect(summary.subjectReports[0].evaluation.isPassed).toBe(true);
    expect(summary.subjectReports[1].evaluation.isPassed).toBe(true);
  });

  it('5. Separate CQ/MCQ Pass fails consistently in BOTH Mark Entry and Marksheet when CQ < cqPassMarks', () => {
    const bangla1Sep: CurriculumSubjectMapping = {
      id: 'csm_c7_101_sep',
      curriculumId: defaultCurriculumId,
      className: 'Class 7',
      subjectCode: '101',
      name: 'Bangla 1st Paper',
      nameBn: 'বাংলা ১ম পত্র',
      fullMarks: 100,
      passMarks: 33,
      cqMarks: 70,
      cqPassMarks: 23,
      mcqMarks: 30,
      mcqPassMarks: 10,
      subjectType: 'compulsory',
      cqMcqPassType: 'separate',
      paperPassType: 'separate',
      passLogic: 'individual_separator'
    };

    const markEntryEval = evaluateSubjectMarks({ cq: 20, mcq: 13, practical: null, continuous: null }, bangla1Sep, RULES);
    expect(markEntryEval.isPassed).toBe(false);
    expect(markEntryEval.grade).toBe('F');

    const results: ExamResult[] = [
      { id: 'r_sep', examId: 'ex1', studentId: 'st1', subjectId: bangla1Sep.id, cqMarksObtained: 20, mcqMarksObtained: 13 }
    ];
    const summary = calculateStudentExamSummary('st1', [bangla1Sep], results, 'ex1', RULES);
    expect(summary.isPassed).toBe(false);
    expect(summary.subjectReports[0].evaluation.isPassed).toBe(false);
    expect(summary.subjectReports[0].evaluation.grade).toBe('F');
  });
});
