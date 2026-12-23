import {
  AcademicClass,
  CurriculumSubjectMapping,
  ExamResult,
  ExamTerm,
  MasterSubject,
  SubjectItem
} from '../types';
import { isClassMatch } from './academicRelations';
import { resolveLocalizedSubjectName } from './localizationResolver';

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
  | 'lossless_only'
  | 'map_and_merge'
  | 'clear_obsolete'
  | 'reset_for_reentry'
  | 'keep_untouched';

export type ComponentMigrationMap = Partial<Record<AssessmentComponentKey, AssessmentComponentKey | 'discard'>>;

export interface AssessmentSchemaValidationResult {
  valid: boolean;
  errors: string[];
  schema: ActiveAssessmentSchema;
}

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
 * for a subject mapping. Includes all result-affecting rules (components, fullMarks,
 * passMarks, passLogic, cqMcqPassType, paperPassType, component pass marks, pairing, optional).
 */
export function getActiveAssessmentSchema(
  sub: Partial<SubjectItem | CurriculumSubjectMapping> | undefined
): ActiveAssessmentSchema {
  const isContinuous = isContinuousLike(sub);
  const fullMarks = Number(sub?.fullMarks) > 0 ? Number(sub!.fullMarks) : isContinuous ? 50 : 100;
  const passMarks = sub?.passMarks !== undefined && sub?.passMarks !== null ? Number(sub.passMarks) : Math.ceil(fullMarks * 0.33);
  const components: Partial<Record<AssessmentComponentKey, number>> = {};

  if (isContinuous) {
    const m = sub as Partial<CurriculumSubjectMapping> | undefined;
    if ((sub?.mcqMarks ?? 0) > 0) components.mcq = Number(sub!.mcqMarks);

    const hasExplicitCaSplit =
      m?.classWorkMarks !== undefined ||
      m?.assignmentProjectMarks !== undefined ||
      m?.classTestMarks !== undefined ||
      (sub?.practicalMarks ?? 0) > 0;

    if (hasExplicitCaSplit) {
      const cw = Number(m?.classWorkMarks ?? 0);
      const prac =
        (sub?.practicalMarks ?? 0) > 0
          ? Number(sub!.practicalMarks)
          : Number(m?.assignmentProjectMarks ?? 0);
      const ct = Number(m?.classTestMarks ?? 0);
      if (cw > 0) components.cw = cw;
      if (prac > 0) components.practical = prac;
      if (ct > 0) components.ct = ct;
    } else {
      // Proportional fallback only when NO CA component breakdown was configured
      const cw = Math.round(fullMarks * 0.4);
      const prac = Math.round(fullMarks * 0.2);
      const ct = Math.max(0, fullMarks - cw - prac);
      if (cw > 0) components.cw = cw;
      if (prac > 0) components.practical = prac;
      if (ct > 0) components.ct = ct;
    }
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

  const s = (sub || {}) as Record<string, unknown>;
  const ruleTokens = [
    `pm:${passMarks}`,
    s.passLogic ? `pl:${String(s.passLogic)}` : '',
    s.cqMcqPassType ? `cm:${String(s.cqMcqPassType)}` : '',
    s.paperPassType ? `pp:${String(s.paperPassType)}` : '',
    s.cqPassMarks !== undefined ? `cqp:${Number(s.cqPassMarks)}` : '',
    s.mcqPassMarks !== undefined ? `mcqp:${Number(s.mcqPassMarks)}` : '',
    s.practicalPassMarks !== undefined ? `prp:${Number(s.practicalPassMarks)}` : '',
    s.combinedWithSubjectCode || s.combinedWithCode
      ? `pair:${String(s.combinedWithSubjectCode || s.combinedWithCode)}`
      : '',
    s.isOptional ? 'opt:1' : ''
  ].filter(Boolean);

  const signature = `${isContinuous ? 'ca' : 'std'}|fm:${fullMarks}|${parts.join(',')}|${ruleTokens.join('|')}`;

  return { isContinuous, fullMarks, passMarks, components, signature };
}

/**
 * Validates any configured assessment structure: component totals, pass marks, and required bounds.
 */
export function validateAssessmentSchema(
  sub: Partial<SubjectItem | CurriculumSubjectMapping> | undefined
): AssessmentSchemaValidationResult {
  const schema = getActiveAssessmentSchema(sub);
  const errors: string[] = [];

  if (!Number.isFinite(schema.fullMarks) || schema.fullMarks <= 0) {
    errors.push('Full marks must be a positive number.');
  }
  if (!Number.isFinite(schema.passMarks) || schema.passMarks < 0 || schema.passMarks > schema.fullMarks) {
    errors.push(`Pass marks (${schema.passMarks}) must be between 0 and full marks (${schema.fullMarks}).`);
  }

  const compEntries = Object.entries(schema.components).filter(([, v]) => (v ?? 0) > 0) as [
    AssessmentComponentKey,
    number
  ][];
  if (compEntries.length === 0) {
    errors.push('At least one active assessment component with max marks > 0 is required.');
  }
  const compSum = compEntries.reduce((acc, [, v]) => acc + Number(v || 0), 0);
  if (compSum > 0 && compSum !== schema.fullMarks) {
    errors.push(
      `Sum of active assessment components (${compSum}) does not match configured full marks (${schema.fullMarks}).`
    );
  }

  const s = (sub || {}) as Record<string, unknown>;
  if (s.cqPassMarks !== undefined && schema.components.cq !== undefined && Number(s.cqPassMarks) > schema.components.cq) {
    errors.push(`CQ pass marks (${s.cqPassMarks}) exceed CQ max marks (${schema.components.cq}).`);
  }
  if (s.mcqPassMarks !== undefined && schema.components.mcq !== undefined && Number(s.mcqPassMarks) > schema.components.mcq) {
    errors.push(`MCQ pass marks (${s.mcqPassMarks}) exceed MCQ max marks (${schema.components.mcq}).`);
  }
  if (
    s.practicalPassMarks !== undefined &&
    schema.components.practical !== undefined &&
    Number(s.practicalPassMarks) > schema.components.practical
  ) {
    errors.push(
      `Practical pass marks (${s.practicalPassMarks}) exceed Practical max marks (${schema.components.practical}).`
    );
  }

  return { valid: errors.length === 0, errors, schema };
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

/**
 * Strictly scoped academic result matcher.
 * - Exact canonical `subjectId === mapping.id` match is primary (still verified against class scope when present).
 * - Legacy code/suffix fallback is ONLY permitted when class scope or cohort studentIds strictly match,
 *   permanently preventing cross-class conflicts (e.g., Class 6 Agri 134 vs Class 9 Agri 134).
 */
export function matchesScopedExamResult(params: {
  result: ExamResult;
  subject: Partial<CurriculumSubjectMapping | SubjectItem>;
  classId?: string;
  className?: string;
  academicClasses?: AcademicClass[];
  studentIds?: ReadonlySet<string>;
}): boolean {
  const { result: r, subject, classId, className, academicClasses = [], studentIds } = params;

  if (studentIds && studentIds.size > 0 && !studentIds.has(r.studentId)) {
    return false;
  }

  const targetClassRef =
    classId ||
    (subject as CurriculumSubjectMapping).classId ||
    className ||
    (subject as CurriculumSubjectMapping).className ||
    '';

  const resultClassRef = r.classId || r.className || '';
  if (targetClassRef && resultClassRef) {
    const classMatches = isClassMatch(
      { class: r.className, classId: r.classId },
      targetClassRef,
      academicClasses
    );
    if (!classMatches) return false;
  }

  // 1. Primary canonical subject mapping ID match
  if (subject.id && r.subjectId === subject.id) {
    return true;
  }

  // 2. Legacy code/suffix fallback: NEVER match across different classes!
  const code = String((subject as SubjectItem).code || (subject as CurriculumSubjectMapping).subjectCode || '').trim();
  if (!code) return false;

  const isLegacyCodeMatch =
    r.subjectId === code ||
    r.subjectCode === code ||
    String(r.subjectId || '').endsWith(`_${code}`);

  if (!isLegacyCodeMatch) return false;

  // If result has a DIFFERENT canonical mapping ID (e.g., `curr_..._cls9_134` vs `curr_..._cls6_134`)
  // and neither classId/className nor studentIds proved they belong to the same class, reject!
  if (
    subject.id &&
    r.subjectId &&
    r.subjectId !== code &&
    r.subjectId !== subject.id &&
    !resultClassRef &&
    (!studentIds || studentIds.size === 0)
  ) {
    return false;
  }

  return true;
}

function matchesMappingResult(
  r: ExamResult,
  mapping: Partial<CurriculumSubjectMapping>,
  academicClasses: AcademicClass[]
): boolean {
  return matchesScopedExamResult({
    result: r,
    subject: mapping,
    classId: mapping.classId,
    className: mapping.className,
    academicClasses
  });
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

export interface ComponentOverflowDetail {
  component: AssessmentComponentKey;
  maxAllowed: number;
  maxFound: number;
  affectedCount: number;
}

export interface UnreconciledExamSubjectConflict {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  subjectNameBn: string;
  affectedStudentCount: number;
  obsoleteComponents: AssessmentComponentKey[];
  overflowCount: number;
  overflowDetails: ComponentOverflowDetail[];
  affectedResultIds: string[];
  subject: SubjectItem | CurriculumSubjectMapping;
  activeSchema: ActiveAssessmentSchema;
}

const COMPONENT_SHORT_LABEL: Record<AssessmentComponentKey, { bn: string; en: string }> = {
  cq: { bn: 'CQ', en: 'CQ' },
  mcq: { bn: 'MCQ', en: 'MCQ' },
  practical: { bn: 'ব্যবহারিক (Prac)', en: 'Prac' },
  continuous: { bn: 'ধারাবাহিক (CA)', en: 'Continuous' },
  cw: { bn: 'শ্রেণির কাজ (CW)', en: 'CW' },
  ct: { bn: 'শ্রেণি অভীক্ষা (CT)', en: 'CT' }
};

/**
 * Produces a concise, human-readable diagnosis of the exact conflict(s) for a subject.
 */
export function formatConflictSummary(
  conflict: UnreconciledExamSubjectConflict,
  isBn: boolean
): string {
  const parts: string[] = [];
  if (conflict.obsoleteComponents.length > 0) {
    const labels = conflict.obsoleteComponents
      .map((k) => (isBn ? COMPONENT_SHORT_LABEL[k].bn : COMPONENT_SHORT_LABEL[k].en))
      .join(', ');
    parts.push(isBn ? `অকার্যকর কম্পোনেন্ট: ${labels}` : `Obsolete components: ${labels}`);
  }
  if (conflict.overflowDetails.length > 0) {
    const details = conflict.overflowDetails
      .map((d) => {
        const lbl = isBn ? COMPONENT_SHORT_LABEL[d.component].bn : COMPONENT_SHORT_LABEL[d.component].en;
        return isBn
          ? `${lbl} পূর্ণমান ${d.maxAllowed} অতিক্রম (পাওয়া গেছে ${d.maxFound})`
          : `${lbl} exceeds max ${d.maxAllowed} (found ${d.maxFound})`;
      })
      .join('; ');
    parts.push(details);
  }
  return parts.join(' • ');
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
  masterSubjects?: MasterSubject[];
  classId?: string;
  className?: string;
  academicClasses?: AcademicClass[];
  studentIds?: string[] | ReadonlySet<string>;
}): UnreconciledExamSubjectConflict[] {
  const {
    examId,
    subjects = [],
    examResults = [],
    masterSubjects = [],
    classId,
    className,
    academicClasses = [],
    studentIds
  } = params;
  const studentIdSet: ReadonlySet<string> | undefined =
    studentIds instanceof Set
      ? studentIds
      : Array.isArray(studentIds) && studentIds.length > 0
      ? new Set(studentIds)
      : undefined;

  const termResults = examResults.filter((r) => r.examId === examId);
  const allKeys: AssessmentComponentKey[] = ['cq', 'mcq', 'practical', 'continuous', 'cw', 'ct'];
  const conflicts: UnreconciledExamSubjectConflict[] = [];

  subjects.forEach((sub) => {
    const schema = getActiveAssessmentSchema(sub);
    const code = String((sub as SubjectItem).code || (sub as CurriculumSubjectMapping).subjectCode || '').trim();
    const subResults = termResults.filter((r) =>
      matchesScopedExamResult({
        result: r,
        subject: sub,
        classId: classId || (sub as CurriculumSubjectMapping).classId,
        className: className || (sub as CurriculumSubjectMapping).className,
        academicClasses,
        studentIds: studentIdSet
      })
    );

    const obsoleteSet = new Set<AssessmentComponentKey>();
    const overflowMap = new Map<AssessmentComponentKey, ComponentOverflowDetail>();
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
            // On Continuous Assessment subjects, `continuous` is the derived total of CW+Prac+CT — never an obsolete conflict!
            if (k === 'continuous' && schema.isContinuous) {
              return;
            }
            obsoleteSet.add(k);
            rowConflict = true;
          } else if (Number(val) > maxAllowed) {
            overflowCount += 1;
            rowConflict = true;
            const prev = overflowMap.get(k);
            if (prev) {
              prev.affectedCount += 1;
              if (Number(val) > prev.maxFound) prev.maxFound = Number(val);
            } else {
              overflowMap.set(k, {
                component: k,
                maxAllowed,
                maxFound: Number(val),
                affectedCount: 1
              });
            }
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
        subjectName: resolveLocalizedSubjectName(sub, masterSubjects, false),
        subjectNameBn: resolveLocalizedSubjectName(sub, masterSubjects, true),
        affectedStudentCount: affectedStudents.size,
        obsoleteComponents: Array.from(obsoleteSet),
        overflowCount,
        overflowDetails: Array.from(overflowMap.values()),
        affectedResultIds: affectedIds,
        subject: sub,
        activeSchema: schema
      });
    }
  });

  return conflicts;
}

/**
 * Pure transactional reconciliation transformer.
 * - Never mutates published exam records unless explicitly included in `targetResultIds`.
 * - Returns `dirtyResults` containing ONLY the modified rows so persistence never writes whole arrays.
 * - Supports `lossless_only` strategy (skips rows that would require discarding or clamping marks)
 *   and `allowClamping: false` (preserves overflow marks intact for manual review instead of silently clamping).
 */
export function applyAssessmentReconciliationPlan(params: {
  examResults: ExamResult[];
  newMapping: CurriculumSubjectMapping;
  targetResultIds: string[];
  strategy: ReconciliationStrategy;
  componentMap?: ComponentMigrationMap;
  reconciledBy: string;
  allowClamping?: boolean;
}): {
  updatedResults: ExamResult[];
  dirtyResults: ExamResult[];
  deletedResultIds: string[];
  clampedCount: number;
  reconciledCount: number;
  skippedAmbiguousCount: number;
} {
  const {
    examResults,
    newMapping,
    targetResultIds,
    strategy,
    componentMap = {},
    reconciledBy,
    allowClamping = strategy !== 'lossless_only'
  } = params;
  const targetSet = new Set(targetResultIds);
  const newSchema = getActiveAssessmentSchema(newMapping);
  const allKeys: AssessmentComponentKey[] = ['cq', 'mcq', 'practical', 'continuous', 'cw', 'ct'];
  const nowIso = new Date().toISOString();

  if (strategy === 'keep_untouched' || targetSet.size === 0) {
    return {
      updatedResults: examResults,
      dirtyResults: [],
      deletedResultIds: [],
      clampedCount: 0,
      reconciledCount: 0,
      skippedAmbiguousCount: 0
    };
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
      dirtyResults: [],
      deletedResultIds,
      clampedCount: 0,
      reconciledCount: deletedResultIds.length,
      skippedAmbiguousCount: 0
    };
  }

  let clampedCount = 0;
  let reconciledCount = 0;
  let skippedAmbiguousCount = 0;
  const dirtyResults: ExamResult[] = [];

  const updatedResults = examResults.map((r) => {
    if (!targetSet.has(r.id)) return r;

    if (strategy === 'lossless_only' && !r.isAbsent && !r.isWithheld) {
      // Check if this row has any non-zero obsolete marks or overflow marks that would be lost
      const hasDestructiveImpact = allKeys.some((k) => {
        const val = getResultComponentValue(r, k);
        if (val === undefined || val === null || Number(val) <= 0) return false;
        const maxAllowed = newSchema.components[k] ?? 0;
        if (maxAllowed === 0) {
          return !(k === 'continuous' && newSchema.isContinuous);
        }
        return Number(val) > maxAllowed;
      });
      if (hasDestructiveImpact) {
        skippedAmbiguousCount += 1;
        return r;
      }
    }

    reconciledCount += 1;

    let next: ExamResult = {
      ...r,
      assessmentConfigVersion: newMapping.assessmentConfigVersion || 2,
      assessmentSchemaSignature: newSchema.signature,
      reconciledAt: nowIso,
      reconciledBy
    };

    if (r.isAbsent || r.isWithheld) {
      dirtyResults.push(next);
      return next;
    }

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
            const finalVal = merged > maxDest && allowClamping ? maxDest : merged;
            if (merged > maxDest && allowClamping) clampedCount += 1;
            next = setResultComponentValue(next, destKey, finalVal);
          }
          // Clear obsolete source component if it is no longer active
          if (!(newSchema.components[oldKey] ?? 0)) {
            next = setResultComponentValue(next, oldKey, undefined);
          }
        }
      }
    }

    // Clear obsolete components (only when strategy permits) and optionally clamp active components exceeding new max
    let recomputedTotal = 0;
    allKeys.forEach((k) => {
      const maxAllowed = newSchema.components[k] ?? 0;
      const val = getResultComponentValue(next, k);
      if (maxAllowed === 0) {
        if (val !== undefined && strategy !== 'lossless_only') {
          next = setResultComponentValue(next, k, undefined);
        }
      } else if (val !== undefined && val !== null) {
        const numVal = Number(val);
        if (numVal > maxAllowed && allowClamping) {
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
    dirtyResults.push(next);
    return next;
  });

  return {
    updatedResults,
    dirtyResults,
    deletedResultIds: [],
    clampedCount,
    reconciledCount,
    skippedAmbiguousCount
  };
}
