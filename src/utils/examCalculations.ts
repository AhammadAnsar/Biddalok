import { GradingRule, SubjectItem, CurriculumSubjectMapping, ExamResult, Student, MasterLookupItem, AcademicGroup } from '../types';
import { filterSubjectsForStudent, isReligionSubject } from './academicRelations';

export interface SubjectScoreBreakdown {
  cq: number | string | null;
  mcq: number | string | null;
  practical?: number | string | null;
  continuous?: number | string | null;
  cw?: number | string | null;
  ct?: number | string | null;
}

export interface SubjectEvaluationResult {
  total: number;
  grade: string;
  gpa: number;
  isPassed: boolean;
  cqPassed: boolean;
  mcqPassed: boolean;
  practicalPassed: boolean;
  percentage: number;
}

export interface StudentSubjectReport {
  subject: SubjectItem | CurriculumSubjectMapping;
  scores: SubjectScoreBreakdown;
  evaluation: SubjectEvaluationResult;
  hasMarks: boolean;
}

export type MeritRankingBasis = 'total_marks' | 'gpa';

export interface StudentExamSummary {
  studentId: string;
  totalObtained: number;
  totalMaxMarks: number;
  percentage: number;
  gpa: number;
  grade: string;
  isPassed: boolean;
  isAbsent?: boolean;
  isCompletelyAbsent?: boolean;
  isWithheld?: boolean;
  failedSubjectCount: number;
  failedWrittenSubjectCount?: number;
  absentSubjectCount?: number;
  effectiveSubjectCount?: number;
  hasAnyMarks?: boolean;
  subjectReports: StudentSubjectReport[];
  rank?: number;
}

/**
 * Standard Bangladesh Secondary Grading Scale rules
 */
export const defaultFallbackGradingRules: GradingRule[] = [
  { id: '1', grade: 'A+', gpa: 5.0, minMarks: 80, maxMarks: 100, remarks: 'Outstanding', remarksBn: 'অসাধারণ' },
  { id: '2', grade: 'A', gpa: 4.0, minMarks: 70, maxMarks: 79, remarks: 'Excellent', remarksBn: 'চমৎকার' },
  { id: '3', grade: 'A-', gpa: 3.5, minMarks: 60, maxMarks: 69, remarks: 'Very Good', remarksBn: 'খুব ভালো' },
  { id: '4', grade: 'B', gpa: 3.0, minMarks: 50, maxMarks: 59, remarks: 'Good', remarksBn: 'ভালো' },
  { id: '5', grade: 'C', gpa: 2.0, minMarks: 40, maxMarks: 49, remarks: 'Satisfactory', remarksBn: 'সন্তোষজনক' },
  { id: '6', grade: 'D', gpa: 1.0, minMarks: 33, maxMarks: 39, remarks: 'Pass', remarksBn: 'উত্তীর্ণ' },
  { id: '7', grade: 'F', gpa: 0.0, minMarks: 0, maxMarks: 32, remarks: 'Fail', remarksBn: 'অনুত্তীর্ণ' }
];

function isContinuousSubjectConfig(subject: Partial<SubjectItem | CurriculumSubjectMapping> | undefined): boolean {
  if (!subject) return false;
  const s = subject as any;
  return (
    s.passLogic === 'continuous_non_gpa' ||
    s.subjectType === 'continuous_assessment' ||
    s.isContinuousAssessmentOnly === true
  );
}

export function isCombinedPaperSubjectConfig(subject: Partial<SubjectItem | CurriculumSubjectMapping> | undefined): boolean {
  if (!subject) return false;
  const s = subject as any;
  if (s.paperPassType === 'separate') return false;
  return s.paperPassType === 'combined' || s.passLogic === 'gross_combined';
}

/**
 * Evaluates performance for a single subject based on component scores and curriculum pass rules
 */
export function evaluateSubjectMarks(
  scores: SubjectScoreBreakdown,
  subject: Partial<SubjectItem | CurriculumSubjectMapping> | undefined,
  gradingRules: GradingRule[] = defaultFallbackGradingRules
): SubjectEvaluationResult {
  const isComponentMissing = (val: any) => val === 'A' || val === 'W' || val === null || val === '' || val === undefined;
  const getNum = (val: any) => (isComponentMissing(val) ? 0 : Number(val));

  const subAny = subject as any;
  const isContinuousType = isContinuousSubjectConfig(subject);
  const cq = getNum(scores.cq);
  const mcq = getNum(scores.mcq);
  const practical = getNum(scores.practical);
  const continuous = getNum(scores.continuous);
  const cw = getNum(scores.cw);
  const ct = getNum(scores.ct);

  const hasDetailedCaSplit = !isComponentMissing(scores.cw) || !isComponentMissing(scores.ct);
  const total = hasDetailedCaSplit
    ? cq + mcq + practical + cw + ct
    : cq + mcq + practical + continuous;

  const fullMarks = Number(subject?.fullMarks) || 100;
  const percentage = fullMarks > 0 ? (total / fullMarks) * 100 : 0;
  const roundedPercentage = Math.round(percentage);

  let cqPassed = true;
  let mcqPassed = true;
  let practicalPassed = true;
  let cwPassed = true;
  let ctPassed = true;
  let isMissingRequired = false;

  const isSeparatePass =
    subject?.passLogic === 'individual_separator' ||
    subject?.passLogic === 'component_33' ||
    subject?.cqMcqPassType === 'separate';

  if (isContinuousType) {
    if (
      isComponentMissing(scores.continuous) &&
      isComponentMissing(scores.cq) &&
      isComponentMissing(scores.cw) &&
      isComponentMissing(scores.ct) &&
      isComponentMissing(scores.mcq) &&
      isComponentMissing(scores.practical)
    ) {
      isMissingRequired = true;
    }
    if (hasDetailedCaSplit) {
      if ((subAny?.classWorkPassMarks ?? 0) > 0 && Math.round(cw) < Number(subAny.classWorkPassMarks)) {
        cwPassed = false;
      }
      if ((subAny?.practicalPassMarks ?? 0) > 0 && Math.round(practical) < Number(subAny.practicalPassMarks)) {
        practicalPassed = false;
      }
      if ((subAny?.classTestPassMarks ?? 0) > 0 && Math.round(ct) < Number(subAny.classTestPassMarks)) {
        ctPassed = false;
      }
    }
    if ((subAny?.mcqMarks ?? 0) > 0 && (subAny?.mcqPassMarks ?? 0) > 0 && Math.round(mcq) < Number(subAny.mcqPassMarks)) {
      mcqPassed = false;
    }
  } else {
    if (subAny?.cqMarks > 0) {
      if (isComponentMissing(scores.cq)) {
        isMissingRequired = true;
        cqPassed = false;
      } else if (isSeparatePass && subAny.cqPassMarks !== undefined && subAny.cqPassMarks > 0 && Math.round(cq) < subAny.cqPassMarks) {
        cqPassed = false;
      }
    }
    if (subAny?.mcqMarks > 0) {
      if (isComponentMissing(scores.mcq)) {
        isMissingRequired = true;
        mcqPassed = false;
      } else if (isSeparatePass && subAny.mcqPassMarks !== undefined && subAny.mcqPassMarks > 0 && Math.round(mcq) < subAny.mcqPassMarks) {
        mcqPassed = false;
      }
    }
    if (subAny?.practicalMarks > 0) {
      if (isComponentMissing(scores.practical)) {
        isMissingRequired = true;
        practicalPassed = false;
      } else if (isSeparatePass && subAny.practicalPassMarks !== undefined && subAny.practicalPassMarks > 0 && Math.round(practical) < subAny.practicalPassMarks) {
        practicalPassed = false;
      }
    }
  }

  const minPassMarks = subject?.passMarks !== undefined ? subject.passMarks : Math.ceil(fullMarks * 0.33);
  const aggregatePassed = Math.round(total) >= minPassMarks;

  const isPassed =
    cqPassed &&
    mcqPassed &&
    practicalPassed &&
    cwPassed &&
    ctPassed &&
    aggregatePassed &&
    !isMissingRequired;

  if (isMissingRequired) {
    return {
      total,
      grade: 'Incomplete',
      gpa: 0.0,
      isPassed: false,
      cqPassed,
      mcqPassed,
      practicalPassed,
      percentage
    };
  }

  if (!isPassed) {
    return {
      total,
      grade: 'F',
      gpa: 0.0,
      isPassed: false,
      cqPassed,
      mcqPassed,
      practicalPassed,
      percentage
    };
  }

  let grade = 'A+';
  let gpa = 5.0;

  const matchedRule = gradingRules.find(r => roundedPercentage >= r.minMarks && roundedPercentage <= r.maxMarks);
  if (matchedRule) {
    grade = matchedRule.grade;
    gpa = matchedRule.gpa;
  } else {
    grade = 'Pass';
    gpa = 1.0;
  }

  return {
    total,
    grade,
    gpa,
    isPassed: true,
    cqPassed,
    mcqPassed,
    practicalPassed,
    percentage
  };
}

/**
 * Calculates student's complete academic exam summary:
 * - Student-specific subject filtering (group, religion, 4th optional subject, continuous electives)
 * - Combined Multi-Paper Subject logic: when 2 papers (e.g., Bangla 1st + 2nd, English 1st + 2nd)
 *   are configured with combined pass (`paperPassType === 'combined'`), they count as 1 logical subject
 *   for GPA division (`effectiveSubjectCount`), combined grade point, and failed/absent subject count.
 * - 4th optional subject bonus points (> 2.00 GPA)
 * - Continuous assessment (`CW + Prac + CT`) exclusion from total marks & GPA
 */
export function calculateStudentExamSummary(
  studentId: string,
  subjectsForClass: (SubjectItem | CurriculumSubjectMapping)[],
  examResults: ExamResult[],
  examId: string,
  gradingRules: GradingRule[] = defaultFallbackGradingRules,
  student?: Student | null,
  masterReligions?: MasterLookupItem[],
  academicGroups?: AcademicGroup[]
): StudentExamSummary {
  const rules = gradingRules.length > 0 ? gradingRules : defaultFallbackGradingRules;

  const studentExamResults = examResults.filter(
    r => r.examId === examId && r.studentId === studentId
  );

  const findResultRecord = (sub: SubjectItem | CurriculumSubjectMapping) => {
    const subCode = String((sub as any).code || (sub as any).subjectCode || '').trim();
    return studentExamResults.find(
      r =>
        r.subjectId === sub.id ||
        (subCode &&
          (r.subjectId === subCode ||
            (r as any).subjectCode === subCode ||
            String(r.subjectId || '').endsWith(`_${subCode}`)))
    );
  };

  // Filter subjects for this student (by group, religion 111-114, 4th optional subject, continuous electives, and deduplication)
  const rawEffectiveSubjects =
    student || subjectsForClass.filter(s => isReligionSubject(s)).length > 1
      ? filterSubjectsForStudent(
          subjectsForClass,
          student,
          studentExamResults,
          masterReligions,
          academicGroups
        )
      : subjectsForClass;

  const seenSubjectKeys = new Set<string>();
  const effectiveSubjects = rawEffectiveSubjects.filter(s => {
    const key = String((s as any).code || (s as any).subjectCode || s.id || '').trim().toLowerCase();
    if (!key) return true;
    if (seenSubjectKeys.has(key)) return false;
    seenSubjectKeys.add(key);
    return true;
  });

  // Build individual paper/subject reports
  let reports: StudentSubjectReport[] = effectiveSubjects.map(sub => {
    const existing = findResultRecord(sub);

    const hasMarks = existing !== undefined;
    const isAbsentOrWithheld = Boolean(existing?.isAbsent || existing?.isWithheld);
    const scores: SubjectScoreBreakdown = {
      cq: existing?.cqMarksObtained ?? existing?.cq ?? 0,
      mcq: existing?.mcqMarksObtained ?? existing?.mcq ?? 0,
      practical: existing?.practicalMarksObtained ?? existing?.practical ?? 0,
      continuous: existing?.continuousMarksObtained ?? existing?.continuous ?? 0,
      cw: existing?.cwMarksObtained ?? existing?.cw ?? null,
      ct: existing?.ctMarksObtained ?? existing?.ct ?? null
    };

    const evaluation = !hasMarks
      ? {
          total: 0,
          grade: '-',
          gpa: 0,
          isPassed: false,
          cqPassed: false,
          mcqPassed: false,
          practicalPassed: false,
          percentage: 0
        }
      : isAbsentOrWithheld
      ? {
          total: 0,
          grade: existing?.isAbsent ? 'F' : 'WH',
          gpa: 0,
          isPassed: false,
          cqPassed: false,
          mcqPassed: false,
          practicalPassed: false,
          percentage: 0
        }
      : evaluateSubjectMarks(scores, sub, rules);

    return {
      subject: sub,
      scores,
      evaluation,
      hasMarks
    };
  });

  // Update per-paper pass/fail status for Gross Combined 2-Paper Subjects (Bangla 1st + 2nd, English 1st + 2nd)
  reports = reports.map(rep => {
    const sub = rep.subject;
    const pairedCode = String(
      (sub as any).combinedWithSubjectCode || (sub as any).combinedWithCode || (sub as any).pairedSubjectCode || ''
    ).trim();
    const isCombined = isCombinedPaperSubjectConfig(sub);

    if (isCombined && pairedCode && rep.hasMarks) {
      const pairedReport = reports.find(r => {
        const rCode = String((r.subject as any).code || (r.subject as any).subjectCode || '').trim();
        return rCode === pairedCode;
      });
      if (pairedReport && pairedReport.hasMarks) {
        const resSelf = findResultRecord(sub);
        const resPair = findResultRecord(pairedReport.subject);
        if (resSelf?.isAbsent || resSelf?.isWithheld || resPair?.isAbsent || resPair?.isWithheld) {
          if (rep.evaluation.isPassed) {
            return {
              ...rep,
              evaluation: {
                ...rep.evaluation,
                isPassed: false,
                grade: 'F',
                gpa: 0.0
              }
            };
          }
          return rep;
        }

        const combinedTotal = rep.evaluation.total + pairedReport.evaluation.total;
        const combinedPass =
          Number((sub as any).combinedPassMarks || (pairedReport.subject as any).combinedPassMarks) ||
          ((sub.passMarks || 33) + (pairedReport.subject.passMarks || 33));
        const combinedCq = Number(rep.scores.cq || 0) + Number(pairedReport.scores.cq || 0);
        const combinedMcq = Number(rep.scores.mcq || 0) + Number(pairedReport.scores.mcq || 0);
        const minCombinedCq = Number((sub as any).combinedCqPass || (pairedReport.subject as any).combinedCqPass || 0);
        const isSeparateComp =
          (sub as any).cqMcqPassType === 'separate' || (sub as any).passLogic === 'individual_separator';
        const minCombinedMcq = isSeparateComp
          ? (((sub as any).mcqPassMarks || 0) + ((pairedReport.subject as any).mcqPassMarks || 0))
          : Number((sub as any).combinedMcqPass || (pairedReport.subject as any).combinedMcqPass || 0);

        const cqOk = minCombinedCq > 0 ? Math.round(combinedCq) >= minCombinedCq : true;
        const mcqOk = minCombinedMcq > 0 ? Math.round(combinedMcq) >= minCombinedMcq : true;

        if (Math.round(combinedTotal) >= combinedPass && cqOk && mcqOk) {
          if (!rep.evaluation.isPassed && rep.evaluation.grade !== 'Incomplete' && rep.evaluation.grade !== 'WH') {
            return {
              ...rep,
              evaluation: {
                ...rep.evaluation,
                isPassed: true,
                cqPassed: true,
                mcqPassed: true,
                grade: rep.evaluation.grade === 'F' ? 'D' : rep.evaluation.grade,
                gpa: rep.evaluation.gpa === 0 ? 1.0 : rep.evaluation.gpa
              }
            };
          }
        } else if (rep.evaluation.isPassed && (!cqOk || !mcqOk || Math.round(combinedTotal) < combinedPass)) {
          return {
            ...rep,
            evaluation: {
              ...rep.evaluation,
              isPassed: false,
              grade: 'F',
              gpa: 0.0
            }
          };
        }
      }
    }
    return rep;
  });

  const isOptionalSubject = (sub: SubjectItem | CurriculumSubjectMapping) => {
    return Boolean(sub.isOptional) || (sub as any).subjectType === 'optional_4th';
  };

  const regularReports = reports.filter(
    r => !isOptionalSubject(r.subject) && !isContinuousSubjectConfig(r.subject)
  );
  const optionalReport = reports.find(r => isOptionalSubject(r.subject));

  // Build logical GPA-bearing compulsory units:
  // Any combined 2-paper pair (e.g., 101+102, 107+108 when paperPassType === 'combined') collapses into 1 logical subject!
  interface LogicalRegularUnit {
    gpa: number;
    isPassed: boolean;
    isAbsent: boolean;
    isWithheld: boolean;
    isMissing: boolean;
    hasAttendedPaper: boolean;
  }

  const logicalRegularUnits: LogicalRegularUnit[] = [];
  const pairedIndices = new Set<number>();

  for (let i = 0; i < regularReports.length; i++) {
    if (pairedIndices.has(i)) continue;
    const rep = regularReports[i];
    const sub = rep.subject;
    const selfCode = String((sub as any).code || (sub as any).subjectCode || '').trim();
    const pairedCode = String(
      (sub as any).combinedWithSubjectCode || (sub as any).combinedWithCode || (sub as any).pairedSubjectCode || ''
    ).trim();

    let partnerIndex = -1;
    if (pairedCode) {
      partnerIndex = regularReports.findIndex((cand, idx) => {
        if (idx <= i || pairedIndices.has(idx)) return false;
        const candCode = String((cand.subject as any).code || (cand.subject as any).subjectCode || '').trim();
        if (candCode !== pairedCode) return false;
        return isCombinedPaperSubjectConfig(sub) || isCombinedPaperSubjectConfig(cand.subject);
      });
    } else if (selfCode && isCombinedPaperSubjectConfig(sub)) {
      partnerIndex = regularReports.findIndex((cand, idx) => {
        if (idx <= i || pairedIndices.has(idx)) return false;
        const candPaired = String(
          (cand.subject as any).combinedWithSubjectCode ||
            (cand.subject as any).combinedWithCode ||
            (cand.subject as any).pairedSubjectCode ||
            ''
        ).trim();
        return candPaired === selfCode && isCombinedPaperSubjectConfig(cand.subject);
      });
    }

    if (partnerIndex !== -1) {
      pairedIndices.add(i);
      pairedIndices.add(partnerIndex);
      const partnerRep = regularReports[partnerIndex];
      const resA = findResultRecord(sub);
      const resB = findResultRecord(partnerRep.subject);

      const isWithheld = Boolean(resA?.isWithheld || resB?.isWithheld);
      const isAbsent = !isWithheld && Boolean(resA?.isAbsent || resB?.isAbsent);
      const isMissing = !rep.hasMarks || !partnerRep.hasMarks;
      const hasAttendedPaper =
        (rep.hasMarks && !resA?.isAbsent && !resA?.isWithheld) ||
        (partnerRep.hasMarks && !resB?.isAbsent && !resB?.isWithheld);

      const combinedTotal = (rep.hasMarks ? rep.evaluation.total : 0) + (partnerRep.hasMarks ? partnerRep.evaluation.total : 0);
      const combinedFullMarks =
        Number((sub as any).combinedTotalMarks || (partnerRep.subject as any).combinedTotalMarks) ||
        ((Number(sub.fullMarks) || 100) + (Number(partnerRep.subject.fullMarks) || 100));
      const combinedPass =
        Number((sub as any).combinedPassMarks || (partnerRep.subject as any).combinedPassMarks) ||
        ((sub.passMarks || 33) + (partnerRep.subject.passMarks || 33));

      const combinedCq = Number(rep.scores.cq || 0) + Number(partnerRep.scores.cq || 0);
      const combinedMcq = Number(rep.scores.mcq || 0) + Number(partnerRep.scores.mcq || 0);
      const minCombinedCq = Number((sub as any).combinedCqPass || (partnerRep.subject as any).combinedCqPass || 0);
      const isSeparateComp =
        (sub as any).cqMcqPassType === 'separate' ||
        (partnerRep.subject as any).cqMcqPassType === 'separate' ||
        (sub as any).passLogic === 'individual_separator' ||
        (partnerRep.subject as any).passLogic === 'individual_separator';
      const minCombinedMcq = isSeparateComp
        ? (((sub as any).mcqPassMarks || 0) + ((partnerRep.subject as any).mcqPassMarks || 0))
        : Number((sub as any).combinedMcqPass || (partnerRep.subject as any).combinedMcqPass || 0);

      const cqOk = minCombinedCq > 0 ? Math.round(combinedCq) >= minCombinedCq : true;
      const mcqOk = minCombinedMcq > 0 ? Math.round(combinedMcq) >= minCombinedMcq : true;
      const unitPassed =
        !isWithheld &&
        !isAbsent &&
        !isMissing &&
        Math.round(combinedTotal) >= combinedPass &&
        cqOk &&
        mcqOk;

      let unitGpa = 0.0;
      if (unitPassed) {
        const roundedPct = combinedFullMarks > 0 ? Math.round((combinedTotal / combinedFullMarks) * 100) : 0;
        const matchedRule = rules.find(r => roundedPct >= r.minMarks && roundedPct <= r.maxMarks);
        unitGpa = matchedRule ? matchedRule.gpa : 1.0;
      }

      logicalRegularUnits.push({
        gpa: unitGpa,
        isPassed: unitPassed,
        isAbsent,
        isWithheld,
        isMissing,
        hasAttendedPaper
      });
    } else {
      const res = findResultRecord(sub);
      const isWithheld = Boolean(res?.isWithheld);
      const isAbsent = !isWithheld && Boolean(res?.isAbsent);
      const isMissing = !rep.hasMarks;
      const hasAttendedPaper = rep.hasMarks && !isAbsent && !isWithheld;
      const unitPassed = !isWithheld && !isAbsent && !isMissing && rep.evaluation.isPassed;

      logicalRegularUnits.push({
        gpa: unitPassed ? rep.evaluation.gpa : 0.0,
        isPassed: unitPassed,
        isAbsent,
        isWithheld,
        isMissing,
        hasAttendedPaper
      });
    }
  }

  const hasAnyMarks = reports.some(r => r.hasMarks);
  const hasAnyAttendedPaper = reports.some(r => {
    if (!r.hasMarks) return false;
    const res = findResultRecord(r.subject);
    return !res?.isAbsent;
  });
  const isCompletelyAbsent = !hasAnyMarks || !hasAnyAttendedPaper;

  const hasAbsentRegular = logicalRegularUnits.some(u => u.isAbsent);
  const hasWithheldRegular = logicalRegularUnits.some(u => u.isWithheld);

  const absentSubjectCount = logicalRegularUnits.filter(u => u.isAbsent).length;
  const failedWrittenSubjectCount = logicalRegularUnits.filter(
    u => !u.isAbsent && !u.isWithheld && !u.isPassed
  ).length;
  const withheldSubjectCount = logicalRegularUnits.filter(u => u.isWithheld).length;
  const failedSubjectCount = failedWrittenSubjectCount + absentSubjectCount + withheldSubjectCount;

  const isOverallPassed =
    hasAnyMarks &&
    !isCompletelyAbsent &&
    failedSubjectCount === 0 &&
    !hasAbsentRegular &&
    !hasWithheldRegular &&
    logicalRegularUnits.length > 0;

  // 4th Subject Bonus (GPA > 2.0 contributes up to 3.0 points bonus)
  const fourthBonus =
    optionalReport && optionalReport.hasMarks && optionalReport.evaluation.isPassed
      ? Math.max(0, optionalReport.evaluation.gpa - 2.0)
      : 0;

  const regularPointsSum = logicalRegularUnits.reduce((sum, u) => sum + u.gpa, 0);
  const effectiveSubjectCount = logicalRegularUnits.length;
  const baseCount = effectiveSubjectCount > 0 ? effectiveSubjectCount : 1;

  let gpa = 0.0;
  if (isOverallPassed) {
    const rawGpa = (regularPointsSum + fourthBonus) / baseCount;
    gpa = Math.min(5.0, Number(rawGpa.toFixed(2)));
  }

  // Continuous assessment marks are shown on report card,
  // but NOT included in total marks / GPA / grade determination.
  const gpaBearingReports = reports.filter(r => !isContinuousSubjectConfig(r.subject));
  const summaryTargetReports = gpaBearingReports.length > 0 ? gpaBearingReports : reports;

  const totalObtained = summaryTargetReports.reduce(
    (sum, r) => sum + (r.hasMarks ? r.evaluation.total : 0),
    0
  );
  const totalMaxMarks = summaryTargetReports.reduce(
    (sum, r) => sum + (r.subject.fullMarks || 100),
    0
  );
  const percentage = totalMaxMarks > 0 ? (totalObtained / totalMaxMarks) * 100 : 0;

  let overallGrade = '-';
  if (hasAnyMarks) {
    if (!isOverallPassed) {
      overallGrade = 'F';
    } else {
      const matched = rules.find(r => gpa >= r.gpa);
      overallGrade = matched ? matched.grade : gpa >= 1.0 ? 'D' : 'F';
    }
  }

  return {
    studentId,
    totalObtained,
    totalMaxMarks,
    percentage: Number(percentage.toFixed(2)),
    gpa,
    grade: overallGrade,
    isPassed: isOverallPassed,
    isAbsent: hasAbsentRegular,
    isCompletelyAbsent,
    isWithheld: hasWithheldRegular,
    failedSubjectCount,
    failedWrittenSubjectCount,
    absentSubjectCount,
    effectiveSubjectCount,
    hasAnyMarks,
    subjectReports: reports
  };
}

/**
 * Calculates merit rank across a cohort of students.
 * - Default ranking basis: 'total_marks' (total obtained marks descending).
 * - Alternative ranking basis: 'gpa' (passed/GPA first, then total obtained marks).
 * - Ranks ALL participating students (both passed and failed), excluding only completely absent / unentered students.
 */
export function calculateClassMeritList(
  summaries: StudentExamSummary[],
  studentRollsMap: Record<string, number>,
  rankingBasis: MeritRankingBasis = 'total_marks'
): (StudentExamSummary & { rank: number })[] {
  const isParticipant = (item: StudentExamSummary) => {
    const hasMarks = item.hasAnyMarks ?? item.subjectReports.some(r => r.hasMarks);
    return hasMarks && !item.isCompletelyAbsent;
  };

  const sorted = [...summaries].sort((a, b) => {
    const partA = isParticipant(a);
    const partB = isParticipant(b);
    if (partA && !partB) return -1;
    if (!partA && partB) return 1;

    if (rankingBasis === 'gpa') {
      if (a.isPassed && !b.isPassed) return -1;
      if (!a.isPassed && b.isPassed) return 1;
      if (b.gpa !== a.gpa) return b.gpa - a.gpa;
      if (b.totalObtained !== a.totalObtained) return b.totalObtained - a.totalObtained;
      if (a.failedSubjectCount !== b.failedSubjectCount) return a.failedSubjectCount - b.failedSubjectCount;
    } else {
      // Default: Total Obtained Marks descending across all participating students
      if (b.totalObtained !== a.totalObtained) return b.totalObtained - a.totalObtained;
      if (a.isPassed && !b.isPassed) return -1;
      if (!a.isPassed && b.isPassed) return 1;
      if (b.gpa !== a.gpa) return b.gpa - a.gpa;
      if (a.failedSubjectCount !== b.failedSubjectCount) return a.failedSubjectCount - b.failedSubjectCount;
    }

    const rollA = studentRollsMap[a.studentId] || 999999;
    const rollB = studentRollsMap[b.studentId] || 999999;
    return rollA - rollB;
  });

  let activeRank = 0;
  return sorted.map(item => {
    if (isParticipant(item)) {
      activeRank += 1;
      return { ...item, rank: activeRank };
    }
    return { ...item, rank: 0 };
  });
}

/**
 * Formats ordinal rank in Bengali (১ম, ২য়, ৩য়, ৪র্থ, ৫ম...)
 */
export function toBengaliRank(rank: number): string {
  const bnNums = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  const rankStr = rank.toString();
  const bnDigits = rankStr
    .split('')
    .map(d => bnNums[parseInt(d)] || d)
    .join('');

  if (rank === 1) return `${bnDigits}ম`;
  if (rank === 2) return `${bnDigits}য়`;
  if (rank === 3) return `${bnDigits}য়`;
  if (rank === 4) return `${bnDigits}র্থ`;
  if (rank >= 5 && rank <= 10) return `${bnDigits}ম`;
  return `${bnDigits}তম`;
}

/**
 * Formats ordinal rank in English (1st, 2nd, 3rd, 4th...)
 */
export function toEnglishRank(rank: number): string {
  const mod100 = rank % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rank}th`;
  switch (rank % 10) {
    case 1:
      return `${rank}st`;
    case 2:
      return `${rank}nd`;
    case 3:
      return `${rank}rd`;
    default:
      return `${rank}th`;
  }
}
