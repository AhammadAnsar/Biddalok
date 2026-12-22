import {
  AcademicClass,
  CurriculumSubjectMapping,
  ExamResult,
  ExamTerm,
  SubjectItem
} from '../types';
import { isClassMatch } from './academicRelations';

export type AssessmentComponentKey = 'cq' | 'mcq' | 'practical' | 'continuous' | 'cw' | 'ct';

export interface ActiveAssessmentSchema {
  isContinuous: boolean;
  fullMarks: number;
  passMarks: number;
  components: Partial<Record<AssessmentComponentKey, number>>;
  signature: string;
}

export interface ExamReconciliationImpact {
  examId: string;
  examName: string;
  examNameBn: string;
  isPublished: boolean;
  affectedStudentCount: number;
  affectedResultIds: string[];
  obsoleteComponentsWithData: AssessmentComponentKey[];
  overflowCount: number;
}

export interface AssessmentReconciliationReport {
  hasChanges: boolean;
  hasConflict: boolean;
  oldSchema: ActiveAssessmentSchema;
  newSchema: ActiveAssessmentSchema;
  removedComponents: AssessmentComponentKey[];
  addedComponents: AssessmentComponentKey[];
  changedMaxComponents: AssessmentComponentKey[];
  affectedExams: ExamReconciliationImpact[];
  totalAffectedResults: number;
  hasPublishedExamImpact: boolean;
}

export type ReconciliationStrategy =
  | 'map_and_merge'
  | 'clear_obsolete'
  | 'reset_for_reentry'
  | 'keep_untouched';

export type ComponentMigrationMap = Partial<Record<AssessmentComponentKey, AssessmentComponentKey | 'discard'>>;

function isContinuousLike(sub: Partial<SubjectItem | CurriculumSubjectMapping> | undefined): boolean {
  if (!sub) return false;
  const s = sub as Record<string, unknown>;
  return (
    s.passLogic === 'continuous_non_gpa' ||
    s.subjectType === 'continuous_assessment' ||
    s.isContinuousAssessmentOnly === true
  );
}

/**
 * Computes the canonical active Assessment Structure & deterministic schema signature
 * for a subject mapping. Used to detect schema drift and version marks safely.
 */
export function getActiveAssessmentSchema(
  sub: Partial<SubjectItem | CurriculumSubjectMapping> | undefined
): ActiveAssessmentSchema {
  const isContinuous = isContinuousLike(sub);
  const fullMarks = Number(sub?.fullMarks) || (isContinuous ? 50 : 100);
  const passMarks = sub?.passMarks !== undefined ? Number(sub.passMarks) : Math.ceil(fullMarks * 0.33);
  const components: Partial<Record<AssessmentComponentKey, number>> = {};

  if (isContinuous) {
    const m = sub as Partial<CurriculumSubjectMapping> | undefined;
    if ((sub?.mcqMarks ?? 0) > 0) components.mcq = Number(sub!.mcqMarks);
    const cw = m?.classWorkMarks !== undefined ? Number(m.classWorkMarks) : 20;
    const prac =
      (sub?.practicalMarks ?? 0) > 0
        ? Number(sub!.practicalMarks)
        : m?.assignmentProjectMarks !== undefined
        ? Number(m.assignmentProjectMarks)
        : 10;
    const ct = m?.classTestMarks !== undefined ? Number(m.classTestMarks) : 20;
    if (cw > 0) components.cw = cw;
    if (prac > 0) components.practical = prac;
    if (ct > 0) components.ct = ct;
  } else {
    if ((sub?.cqMarks ?? 0) > 0) components.cq = Number(sub!.cqMarks);
    if ((sub?.mcqMarks ?? 0) > 0) components.mcq = Number(sub!.mcqMarks);
    if ((sub?.practicalMarks ?? 0) > 0) components.practical = Number(sub!.practicalMarks);
    const cont = Number((sub as any)?.continuousMarks || (sub as any)?.caMarks || 0);
    if (cont > 0) components.continuous = cont;
    if (Object.keys(components).length === 0) {
      components.cq = fullMarks;
    }
  }

  const orderedKeys: AssessmentComponentKey[] = ['cq', 'mcq', 'practical', 'continuous', 'cw', 'ct'];
  const parts = orderedKeys
    .filter((k) => (components[k] ?? 0) > 0)
    .map((k) => `${k}:${components[k]}`);
  const signature = `${isContinuous ? 'ca' : 'std'}|fm:${fullMarks}|${parts.join(',')}`;

  return { isContinuous, fullMarks, passMarks, components, signature };
}

function getResultComponentValue(r: ExamResult, key: AssessmentComponentKey): number | undefined {
  switch (key) {
    case 'cq':
      return r.cqMarksObtained ?? r.cq;
    case 'mcq':
      return r.mcqMarksObtained ?? r.mcq;
    case 'practical':
      return r.practicalMarksObtained ?? r.practical;
    case 'continuous':
      return r.continuousMarksObtained ?? r.continuous;
    case 'cw':
      return r.cwMarksObtained ?? r.cw;
    case 'ct':
      return r.ctMarksObtained ?? r.ct;
  }
}

function setResultComponentValue(r: ExamResult, key: AssessmentComponentKey, val: number | undefined): ExamResult {
  const next = { ...r };
  switch (key) {
    case 'cq':
      next.cqMarksObtained = val;
      next.cq = val;
      break;
    case 'mcq':
      next.mcqMarksObtained = val;
      next.mcq = val;
      break;
    case 'practical':
      next.practicalMarksObtained = val;
      next.practical = val;
      break;
    case 'continuous':
      next.continuousMarksObtained = val;
      next.continuous = val;
      break;
    case 'cw':
      next.cwMarksObtained = val;
      next.cw = val;
      break;
    case 'ct':
      next.ctMarksObtained = val;
      next.ct = val;
      break;
  }
  return next;
}

function matchesMappingResult(
  r: ExamResult,
  mapping: Partial<CurriculumSubjectMapping>,
  academicClasses: AcademicClass[]
): boolean {
  const code = String(mapping.subjectCode || mapping.code || '').trim();
  const matchesSubject =
    r.subjectId === mapping.id ||
    Boolean(
      code &&
        (r.subjectId === code ||
          r.subjectCode === code ||
          String(r.subjectId || '').endsWith(`_${code}`))
    );
  if (!matchesSubject) return false;

  if (mapping.classId || mapping.className) {
    if (r.classId || r.className) {
      return isClassMatch(
        { class: r.className, classId: r.classId },
        mapping.classId || mapping.className || '',
        academicClasses
      );
    }
  }
  return true;
}

/**
 * Analyzes impact when a user changes a subject's Assessment Configuration in Curriculum Manager.
 * Detects affected exams, published exams, obsolete components carrying existing marks, and overflows.
 */
export function detectAssessmentReconciliationConflicts(params: {
  oldMapping: CurriculumSubjectMapping;
  newMapping: CurriculumSubjectMapping;
  examResults: ExamResult[];
  examTerms: ExamTerm[];
  academicClasses: AcademicClass[];
}): AssessmentReconciliationReport {
  const { oldMapping, newMapping, examResults = [], examTerms = [], academicClasses = [] } = params;

  const oldSchema = getActiveAssessmentSchema(oldMapping);
  const newSchema = getActiveAssessmentSchema(newMapping);
  const hasChanges = oldSchema.signature !== newSchema.signature;

  const allKeys: AssessmentComponentKey[] = ['cq', 'mcq', 'practical', 'continuous', 'cw', 'ct'];
  const removedComponents = allKeys.filter(
    (k) => (oldSchema.components[k] ?? 0) > 0 && !(newSchema.components[k] ?? 0)
  );
  const addedComponents = allKeys.filter(
    (k) => !(oldSchema.components[k] ?? 0) && (newSchema.components[k] ?? 0) > 0
  );
  const changedMaxComponents = allKeys.filter(
    (k) =>
      (oldSchema.components[k] ?? 0) > 0 &&
      (newSchema.components[k] ?? 0) > 0 &&
      oldSchema.components[k] !== newSchema.components[k]
  );

  const matchingResults = examResults.filter((r) => matchesMappingResult(r, oldMapping, academicClasses));
  const resultsByExam = new Map<string, ExamResult[]>();
  matchingResults.forEach((r) => {
    const eid = r.examId || 'unknown';
    if (!resultsByExam.has(eid)) resultsByExam.set(eid, []);
    resultsByExam.get(eid)!.push(r);
  });

  const affectedExams: ExamReconciliationImpact[] = [];
  let totalAffectedResults = 0;

  resultsByExam.forEach((rows, examId) => {
    const term = examTerms.find((t) => t.id === examId);
    const isPublished = term?.status === 'published' || term?.publicationStatus === 'published';

    const obsoleteSet = new Set<AssessmentComponentKey>();
    let overflowCount = 0;

    rows.forEach((r) => {
      if (r.isAbsent || r.isWithheld) return;
      allKeys.forEach((k) => {
        const val = getResultComponentValue(r, k);
        if (val !== undefined && val !== null && Number(val) > 0) {
          const newMax = newSchema.components[k] ?? 0;
          if (newMax === 0) {
            obsoleteSet.add(k);
          } else if (Number(val) > newMax) {
            overflowCount += 1;
          }
        }
      });
    });

    if (hasChanges || obsoleteSet.size > 0 || overflowCount > 0) {
      totalAffectedResults += rows.length;
      affectedExams.push({
        examId,
        examName: term?.name || examId,
        examNameBn: term?.nameBn || term?.name || examId,
        isPublished,
        affectedStudentCount: new Set(rows.map((r) => r.studentId)).size,
        affectedResultIds: rows.map((r) => r.id),
        obsoleteComponentsWithData: Array.from(obsoleteSet),
        overflowCount
      });
    }
  });

  const hasPublishedExamImpact = affectedExams.some((e) => e.isPublished);
  const hasConflict = hasChanges && totalAffectedResults > 0;

  return {
    hasChanges,
    hasConflict,
    oldSchema,
    newSchema,
    removedComponents,
    addedComponents,
    changedMaxComponents,
    affectedExams,
    totalAffectedResults,
    hasPublishedExamImpact
  };
}

export interface UnreconciledExamSubjectConflict {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  subjectNameBn: string;
  affectedStudentCount: number;
  obsoleteComponents: AssessmentComponentKey[];
  overflowCount: number;
  affectedResultIds: string[];
}

/**
 * Audits an exam + class cohort for any existing marks that conflict with the current
 * Assessment Configuration (e.g. legacy MCQ marks inside a CW/Prac/CT Continuous Assessment subject,
 * or marks exceeding new component max marks). Used to gate final result publication!
 */
export function detectExamUnreconciledConflicts(params: {
  examId: string;
  subjects: (SubjectItem | CurriculumSubjectMapping)[];
  examResults: ExamResult[];
}): UnreconciledExamSubjectConflict[] {
  const { examId, subjects = [], examResults = [] } = params;
  const termResults = examResults.filter((r) => r.examId === examId);
  const allKeys: AssessmentComponentKey[] = ['cq', 'mcq', 'practical', 'continuous', 'cw', 'ct'];
  const conflicts: UnreconciledExamSubjectConflict[] = [];

  subjects.forEach((sub) => {
    const schema = getActiveAssessmentSchema(sub);
    const code = String((sub as SubjectItem).code || (sub as CurriculumSubjectMapping).subjectCode || '').trim();
    const subResults = termResults.filter(
      (r) =>
        r.subjectId === sub.id ||
        Boolean(
          code &&
            (r.subjectId === code ||
              r.subjectCode === code ||
              String(r.subjectId || '').endsWith(`_${code}`))
        )
    );

    const obsoleteSet = new Set<AssessmentComponentKey>();
    const affectedIds: string[] = [];
    const affectedStudents = new Set<string>();
    let overflowCount = 0;

    subResults.forEach((r) => {
      if (r.isAbsent || r.isWithheld) return;
      let rowConflict = false;
      allKeys.forEach((k) => {
        const val = getResultComponentValue(r, k);
        if (val !== undefined && val !== null && Number(val) > 0) {
          const maxAllowed = schema.components[k] ?? 0;
          if (maxAllowed === 0) {
            // Legacy continuous total is allowed ONLY if no cw/ct split exists and subject is continuous
            if (k === 'continuous' && schema.isContinuous && r.cwMarksObtained === undefined && r.ctMarksObtained === undefined) {
              return;
            }
            obsoleteSet.add(k);
            rowConflict = true;
          } else if (Number(val) > maxAllowed) {
            overflowCount += 1;
            rowConflict = true;
          }
        }
      });

      if (rowConflict) {
        affectedIds.push(r.id);
        affectedStudents.add(r.studentId);
      }
    });

    if (affectedIds.length > 0) {
      conflicts.push({
        subjectId: sub.id,
        subjectCode: code,
        subjectName: sub.name,
        subjectNameBn: sub.nameBn || sub.name,
        affectedStudentCount: affectedStudents.size,
        obsoleteComponents: Array.from(obsoleteSet),
        overflowCount,
        affectedResultIds: affectedIds
      });
    }
  });

  return conflicts;
}

/**
 * Pure transactional reconciliation transformer.
 * Never mutates published exam records unless explicitly included in `allowedResultIds`.
 */
export function applyAssessmentReconciliationPlan(params: {
  examResults: ExamResult[];
  newMapping: CurriculumSubjectMapping;
  targetResultIds: string[];
  strategy: ReconciliationStrategy;
  componentMap?: ComponentMigrationMap;
  reconciledBy: string;
}): {
  updatedResults: ExamResult[];
  deletedResultIds: string[];
  clampedCount: number;
  reconciledCount: number;
} {
  const { examResults, newMapping, targetResultIds, strategy, componentMap = {}, reconciledBy } = params;
  const targetSet = new Set(targetResultIds);
  const newSchema = getActiveAssessmentSchema(newMapping);
  const allKeys: AssessmentComponentKey[] = ['cq', 'mcq', 'practical', 'continuous', 'cw', 'ct'];
  const nowIso = new Date().toISOString();

  if (strategy === 'keep_untouched' || targetSet.size === 0) {
    return { updatedResults: examResults, deletedResultIds: [], clampedCount: 0, reconciledCount: 0 };
  }

  if (strategy === 'reset_for_reentry') {
    const deletedResultIds: string[] = [];
    const remaining = examResults.filter((r) => {
      if (targetSet.has(r.id)) {
        deletedResultIds.push(r.id);
        return false;
      }
      return true;
    });
    return {
      updatedResults: remaining,
      deletedResultIds,
      clampedCount: 0,
      reconciledCount: deletedResultIds.length
    };
  }

  let clampedCount = 0;
  let reconciledCount = 0;

  const updatedResults = examResults.map((r) => {
    if (!targetSet.has(r.id)) return r;
    reconciledCount += 1;

    let next: ExamResult = {
      ...r,
      assessmentConfigVersion: newMapping.assessmentConfigVersion || 2,
      assessmentSchemaSignature: newSchema.signature,
      reconciledAt: nowIso,
      reconciledBy
    };

    if (r.isAbsent || r.isWithheld) return next;

    if (strategy === 'map_and_merge') {
      // First apply component remappings (e.g., old mcq -> cw)
      for (const [oldKey, destKey] of Object.entries(componentMap) as [
        AssessmentComponentKey,
        AssessmentComponentKey | 'discard'
      ][]) {
        const oldVal = getResultComponentValue(r, oldKey);
        if (oldVal !== undefined && oldVal !== null && Number(oldVal) > 0) {
          if (destKey && destKey !== 'discard' && (newSchema.components[destKey] ?? 0) > 0) {
            const existingDest = Number(getResultComponentValue(next, destKey) ?? 0);
            const merged = existingDest + Number(oldVal);
            const maxDest = newSchema.components[destKey]!;
            const finalVal = merged > maxDest ? maxDest : merged;
            if (merged > maxDest) clampedCount += 1;
            next = setResultComponentValue(next, destKey, finalVal);
          }
          // Clear obsolete source component if it is no longer active
          if (!(newSchema.components[oldKey] ?? 0)) {
            next = setResultComponentValue(next, oldKey, undefined);
          }
        }
      }
    }

    // Clear all obsolete components and clamp any active components exceeding new max
    let recomputedTotal = 0;
    allKeys.forEach((k) => {
      const maxAllowed = newSchema.components[k] ?? 0;
      const val = getResultComponentValue(next, k);
      if (maxAllowed === 0) {
        if (val !== undefined) {
          next = setResultComponentValue(next, k, undefined);
        }
      } else if (val !== undefined && val !== null) {
        const numVal = Number(val);
        if (numVal > maxAllowed) {
          clampedCount += 1;
          next = setResultComponentValue(next, k, maxAllowed);
          recomputedTotal += maxAllowed;
        } else {
          recomputedTotal += numVal;
        }
      }
    });

    if (newSchema.isContinuous) {
      next.continuous = recomputedTotal;
      next.continuousMarksObtained = recomputedTotal;
    }
    next.total = recomputedTotal;
    next.totalMarks = recomputedTotal;
    next.totalMarksObtained = recomputedTotal;
    return next;
  });

  return {
    updatedResults,
    deletedResultIds: [],
    clampedCount,
    reconciledCount
  };
}
