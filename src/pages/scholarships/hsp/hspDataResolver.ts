import {
  AcademicClass,
  AcademicGroup,
  AcademicSection,
  AcademicSession,
  ClassTeacherAssignment,
  ExamResult,
  Institution,
  ManagingCommitteeInfo,
  StaffMember,
  Student,
  SubCommittee,
} from '../../../types';
import { StudentEnrollmentRecord } from '../../../types/cca';
import { Guardian, StudentGuardian } from '../../../store/useGuardianStore';
import { LocationItem } from '../../../constants/bdLocations';
import { CURRENT_HSP_TEMPLATE_VERSION } from './hspFormDefinition';
import {
  HspAddressBlock,
  HspCommitteeReview,
  HspFamilyAnswers,
  HspGuardianSelectionType,
  HspInstitutionInfoBlock,
  HspOtherGuardianRelation,
  HspPersonBlock,
  HspSourceConflict,
  HspStipendApplication,
  HspStudentInfoBlock,
} from './hspTypes';
import {
  createEmptyPaymentDetails,
  normalizeDigitsPreserveLeadingZeros,
} from './hspValidation';

export interface HspResolutionContext {
  institution: Institution;
  student: Student;
  enrollments?: StudentEnrollmentRecord[];
  guardians?: Guardian[];
  studentGuardians?: StudentGuardian[];
  examResults?: ExamResult[];
  academicClasses?: AcademicClass[];
  academicSections?: AcademicSection[];
  academicGroups?: AcademicGroup[];
  academicSessions?: AcademicSession[];
  learnedLocations?: LocationItem[];
  staff?: StaffMember[];
  classTeacherAssignments?: ClassTeacherAssignment[];
  managingCommittee?: ManagingCommitteeInfo;
  subCommittees?: SubCommittee[];
  priorApplications?: HspStipendApplication[];
  explicitAdmissionSession?: string;
  deviceId: string;
  currentUserId?: string;
}

export interface HspResolvedFieldProvenance {
  fieldPath: string;
  labelBn: string;
  sourceLabelBn: string;
  valuePreview: string;
}

export interface HspResolutionResult {
  draft: HspStipendApplication;
  conflicts: HspSourceConflict[];
  provenance: HspResolvedFieldProvenance[];
  reusedPriorApplicationId?: string;
}

function findLocationLabel(
  locations: LocationItem[] | undefined,
  id?: string,
  fallbackText?: string
): string {
  if (id && locations && locations.length > 0) {
    const match = locations.find((l) => l.id === id);
    if (match) return match.nameBn || match.name;
  }
  return (fallbackText || '').trim();
}

function mapGuardianRelationStringToSelection(rel?: string): {
  selection: HspGuardianSelectionType | '';
  otherRelation: HspOtherGuardianRelation | '';
} {
  if (!rel) return { selection: '', otherRelation: '' };
  const r = rel.trim().toLowerCase();
  if (r === 'father' || r === 'পিতা' || r === 'বাবা') {
    return { selection: 'father', otherRelation: '' };
  }
  if (r === 'mother' || r === 'মাতা' || r === 'মা') {
    return { selection: 'mother', otherRelation: '' };
  }
  if (r === 'brother' || r === 'ভাই' || r === 'আপন ভাই') {
    return { selection: 'other', otherRelation: 'brother' };
  }
  if (r === 'sister' || r === 'বোন' || r === 'আপন বোন') {
    return { selection: 'other', otherRelation: 'sister' };
  }
  if (r === 'grandfather' || r === 'দাদা') {
    return { selection: 'other', otherRelation: 'paternal_grandfather' };
  }
  if (r === 'grandmother' || r === 'দাদী' || r === 'দাদি') {
    return { selection: 'other', otherRelation: 'paternal_grandmother' };
  }
  if (r === 'নানা') {
    return { selection: 'other', otherRelation: 'maternal_grandfather' };
  }
  if (r === 'নানী' || r === 'নানি') {
    return { selection: 'other', otherRelation: 'maternal_grandmother' };
  }
  return { selection: '', otherRelation: '' };
}

function mapParentsStatusToQ2(
  status?: string
): 'both_alive' | 'only_mother' | 'only_father' | 'neither_alive' | null {
  if (!status) return null;
  const s = status.trim().toLowerCase();
  if (s.includes('both') || s.includes('উভয়') || s.includes('দুই জনই')) return 'both_alive';
  if (s.includes('neither') || s.includes('orphan') || s.includes('কেউ জীবিত নেই') || s.includes('উভয় মৃত')) return 'neither_alive';
  if (s.includes('father deceased') || s.includes('only mother') || s.includes('পিতা মৃত') || s.includes('শুধু মা')) return 'only_mother';
  if (s.includes('mother deceased') || s.includes('only father') || s.includes('মাতা মৃত') || s.includes('শুধু বাবা')) return 'only_father';
  return null;
}

function mapOccupationToQ12(
  occ?: string
): 'job' | 'agriculture' | 'business' | 'other' | 'unemployed' | null {
  if (!occ) return null;
  const s = occ.trim().toLowerCase();
  if (s.includes('কৃষি') || s.includes('farmer') || s.includes('agri')) return 'agriculture';
  if (s.includes('চাকুরি') || s.includes('চাকরি') || s.includes('service') || s.includes('job') || s.includes('teacher')) return 'job';
  if (s.includes('ব্যবসা') || s.includes('business') || s.includes('shop')) return 'business';
  if (s.includes('কর্মহীন') || s.includes('বেকার') || s.includes('unemployed')) return 'unemployed';
  return null;
}

function pushConflictIfDifferent(
  conflicts: HspSourceConflict[],
  fieldPath: string,
  fieldLabelBn: string,
  sourceALabelBn: string,
  sourceAValue: string,
  sourceBLabelBn: string,
  sourceBValue: string,
  compareAsDigits = false
) {
  const a = (sourceAValue || '').trim();
  const b = (sourceBValue || '').trim();
  if (!a || !b) return;
  const normA = compareAsDigits ? normalizeDigitsPreserveLeadingZeros(a) : a.toLowerCase();
  const normB = compareAsDigits ? normalizeDigitsPreserveLeadingZeros(b) : b.toLowerCase();
  if (normA !== normB) {
    conflicts.push({
      id: `conflict_${fieldPath}`,
      fieldPath,
      fieldLabelBn,
      sourceALabelBn,
      sourceAValue: a,
      sourceBLabelBn,
      sourceBValue: b,
    });
  }
}

export function resolveInstitutionId(institution: Institution): string {
  return (
    institution.id?.trim() ||
    (institution.eiin ? `inst_${normalizeDigitsPreserveLeadingZeros(institution.eiin)}` : 'inst_default')
  );
}

/**
 * Resolves all relational records for a student into a clean HSP Stipend Application draft
 * without ever matching people by name or conflating admission session with current session.
 */
export function resolveHspApplicationFromSources(
  ctx: HspResolutionContext
): HspResolutionResult {
  const {
    institution,
    student,
    enrollments = [],
    guardians = [],
    studentGuardians = [],
    examResults = [],
    academicClasses = [],
    academicSections = [],
    academicGroups = [],
    academicSessions = [],
    learnedLocations = [],
    staff = [],
    classTeacherAssignments = [],
    managingCommittee,
    subCommittees = [],
    priorApplications = [],
    explicitAdmissionSession,
    deviceId,
    currentUserId,
  } = ctx;

  const conflicts: HspSourceConflict[] = [];
  const provenance: HspResolvedFieldProvenance[] = [];
  const institutionId = resolveInstitutionId(institution);

  // 1. Resolve Active Enrollment vs Admission Year/Session separately!
  const studentEnrollments = enrollments.filter((e) => e.studentId === student.id);
  const activeEnrollment =
    studentEnrollments.find((e) => e.status === 'active') ||
    studentEnrollments[studentEnrollments.length - 1];

  const resolvedClassId = activeEnrollment?.classId || student.classId || '';
  const classObj = academicClasses.find((c) => c.id === resolvedClassId);
  const resolvedClassNameBn = classObj?.nameBn || classObj?.name || student.class || '';

  const resolvedSectionId = activeEnrollment?.sectionId || student.sectionId || '';
  const sectionObj = academicSections.find((s) => s.id === resolvedSectionId);
  const resolvedSectionNameBn = sectionObj?.nameBn || sectionObj?.name || student.section || '';

  const resolvedGroupId = activeEnrollment?.groupId || student.groupId || '';
  const groupObj = academicGroups.find((g) => g.id === resolvedGroupId);
  const resolvedGroupNameBn = groupObj?.nameBn || groupObj?.name || student.group || '';

  const resolvedCurrentSessionId = activeEnrollment?.sessionId || student.sessionId || '';
  const sessionObj = academicSessions.find((s) => s.id === resolvedCurrentSessionId);
  const currentSessionName = sessionObj?.nameBn || sessionObj?.name || student.session || '';

  // CRITICAL: Admission session is read from admissionYear / year — NOT blindly from current session!
  const admissionSession =
    (explicitAdmissionSession || '').trim() ||
    (student.admissionYear || '').trim() ||
    (student.year || '').trim() ||
    '';

  if (admissionSession) {
    provenance.push({
      fieldPath: 'studentInfo.admissionSession',
      labelBn: 'ভর্তির শিক্ষাবর্ষ/সেশন',
      sourceLabelBn: student.admissionYear ? 'শিক্ষার্থী ভর্তি সন (admissionYear)' : 'শিক্ষার্থী ভর্তি বছর (year)',
      valuePreview: admissionSession,
    });
  }

  // 2. Resolve Board Registration Number separately from Exam Results & Student Profile
  const studentExamWithReg = examResults.find(
    (r) => r.studentId === student.id && r.registrationNo && r.registrationNo.trim().length > 0
  );
  const examBoardReg = normalizeDigitsPreserveLeadingZeros(studentExamWithReg?.registrationNo || '');
  const studentBoardReg = normalizeDigitsPreserveLeadingZeros(
    student.registrationNo || student.prevRegistrationNo || ''
  );

  if (examBoardReg && studentBoardReg) {
    pushConflictIfDifferent(
      conflicts,
      'studentInfo.boardRegistrationNo',
      'বোর্ড রেজিস্ট্রেশন নম্বর',
      'পরীক্ষা/বোর্ড ফলাফল রেকর্ড',
      examBoardReg,
      'শিক্ষার্থী প্রোফাইল',
      studentBoardReg,
      true
    );
  }
  const boardRegistrationNo = examBoardReg || studentBoardReg;
  if (boardRegistrationNo) {
    provenance.push({
      fieldPath: 'studentInfo.boardRegistrationNo',
      labelBn: 'বোর্ড রেজিস্ট্রেশন নম্বর',
      sourceLabelBn: examBoardReg ? 'পরীক্ষা/বোর্ড রেকর্ড' : 'শিক্ষার্থী প্রোফাইল',
      valuePreview: boardRegistrationNo,
    });
  }

  // 3. Student Personal Info
  const rollPreserved = (activeEnrollment?.roll || student.roll || '').trim();
  const birthRegPreserved = normalizeDigitsPreserveLeadingZeros(student.birthRegistrationNo);

  const studentInfo: HspStudentInfoBlock = {
    nameBn: (student.nameBn || '').trim(),
    nameEn: (student.name || '').trim(),
    birthRegistrationNo: birthRegPreserved,
    dateOfBirth: (student.dateOfBirth || '').trim(),
    gender:
      student.gender === 'Female'
        ? 'Female'
        : student.gender === 'Other'
        ? 'Other'
        : student.gender === 'Male'
        ? 'Male'
        : '',
    birthPlace: ((student as any).birthPlace || student.districtBn || student.district || '').trim(),
    nationalityProfileValue: (student.nationality || '').trim(),
    nationalityPrintedBn: 'বাংলাদেশী',
    nationalityMismatchConfirmed: false,
    religion: (student.religion || '').trim(),
    occupationProfileValue: 'শিক্ষার্থী',
    occupationPrintedBn: 'শিক্ষার্থী',
    photoRef: student.photo || student.photoUrl || undefined,
    boardRegistrationNo,
    admissionSession,
    currentSessionId: resolvedCurrentSessionId || undefined,
    currentSessionName,
    currentClassId: resolvedClassId || undefined,
    currentClassNameBn: resolvedClassNameBn,
    currentGroupId: resolvedGroupId || undefined,
    currentGroupNameBn: resolvedGroupNameBn,
    currentSectionId: resolvedSectionId || undefined,
    currentSectionNameBn: resolvedSectionNameBn,
    currentRoll: rollPreserved,
    enrollmentId: activeEnrollment?.id,
  };

  provenance.push({
    fieldPath: 'studentInfo',
    labelBn: 'শিক্ষার্থীর ব্যক্তিগত ও শ্রেণি তথ্য',
    sourceLabelBn: activeEnrollment ? 'শিক্ষার্থী প্রোফাইল ও সক্রিয় ভর্তি রেকর্ড' : 'শিক্ষার্থী প্রোফাইল',
    valuePreview: `${studentInfo.nameBn || studentInfo.nameEn} (${resolvedClassNameBn}, রোল: ${rollPreserved || '—'})`,
  });

  // 4. Separate Person Records via student_guardians -> guardians (strictly by studentId & guardianId!)
  const linkedGuardianRows = studentGuardians.filter((sg) => sg.studentId === student.id);
  const findLinkedGuardianByRelation = (matchFn: (rel: string) => boolean): Guardian | undefined => {
    const link = linkedGuardianRows.find((sg) => matchFn((sg.relation || '').trim().toLowerCase()));
    if (!link) return undefined;
    return guardians.find((g) => g.id === link.guardianId);
  };

  const linkedFather = findLinkedGuardianByRelation(
    (r) => r === 'father' || r === 'পিতা' || r === 'বাবা'
  );
  const linkedMother = findLinkedGuardianByRelation(
    (r) => r === 'mother' || r === 'মাতা' || r === 'মা'
  );
  const linkedOther = findLinkedGuardianByRelation(
    (r) => r !== 'father' && r !== 'পিতা' && r !== 'বাবা' && r !== 'mother' && r !== 'মাতা' && r !== 'মা'
  );

  // Father person block + conflict detection
  if (linkedFather) {
    pushConflictIfDifferent(
      conflicts,
      'father.nid',
      'পিতার এনআইডি',
      'অভিভাবক রেকর্ড (guardians)',
      linkedFather.nid || '',
      'শিক্ষার্থী প্রোফাইল',
      student.fatherNid || '',
      true
    );
    pushConflictIfDifferent(
      conflicts,
      'father.mobile',
      'পিতার মোবাইল',
      'অভিভাবক রেকর্ড (guardians)',
      linkedFather.primaryContact || '',
      'শিক্ষার্থী প্রোফাইল',
      student.fatherMobile || '',
      true
    );
  }

  const father: HspPersonBlock = {
    personId: linkedFather?.id,
    nameBn: (linkedFather?.nameBn || student.fatherNameBn || '').trim(),
    nameEn: (linkedFather?.name || student.fatherName || '').trim(),
    nid: normalizeDigitsPreserveLeadingZeros(linkedFather?.nid || student.fatherNid),
    dob: (student.fatherDob || '').trim(),
    mobile: normalizeDigitsPreserveLeadingZeros(linkedFather?.primaryContact || student.fatherMobile),
    occupation: (linkedFather?.occupation || student.fatherProfession || '').trim(),
  };

  // Mother person block + conflict detection
  if (linkedMother) {
    pushConflictIfDifferent(
      conflicts,
      'mother.nid',
      'মাতার এনআইডি',
      'অভিভাবক রেকর্ড (guardians)',
      linkedMother.nid || '',
      'শিক্ষার্থী প্রোফাইল',
      student.motherNid || '',
      true
    );
    pushConflictIfDifferent(
      conflicts,
      'mother.mobile',
      'মাতার মোবাইল',
      'অভিভাবক রেকর্ড (guardians)',
      linkedMother.primaryContact || '',
      'শিক্ষার্থী প্রোফাইল',
      student.motherMobile || '',
      true
    );
  }

  const mother: HspPersonBlock = {
    personId: linkedMother?.id,
    nameBn: (linkedMother?.nameBn || student.motherNameBn || '').trim(),
    nameEn: (linkedMother?.name || student.motherName || '').trim(),
    nid: normalizeDigitsPreserveLeadingZeros(linkedMother?.nid || student.motherNid),
    dob: (student.motherDob || '').trim(),
    mobile: normalizeDigitsPreserveLeadingZeros(linkedMother?.primaryContact || student.motherMobile),
    occupation: (linkedMother?.occupation || student.motherProfession || '').trim(),
  };

  // Guardian selection resolution
  const mappedRel = mapGuardianRelationStringToSelection(student.guardianRelation);
  const parentsAliveFromProfile = mapParentsStatusToQ2(student.parentsStatus);
  let guardianSelection: HspGuardianSelectionType | '' = mappedRel.selection;
  let otherGuardianRelation: HspOtherGuardianRelation | '' = mappedRel.otherRelation;

  // Guard: never pre-select 'other' if parents are not confirmed deceased
  if (guardianSelection === 'other' && parentsAliveFromProfile !== 'neither_alive') {
    guardianSelection = '';
    otherGuardianRelation = '';
  }

  let selectedGuardian: HspPersonBlock = {
    nameBn: '',
    nameEn: '',
    nid: '',
    dob: '',
    mobile: '',
    occupation: '',
  };

  if (guardianSelection === 'father') {
    selectedGuardian = { ...father };
  } else if (guardianSelection === 'mother') {
    selectedGuardian = { ...mother };
  } else if (guardianSelection === 'other') {
    selectedGuardian = {
      personId: linkedOther?.id,
      nameBn: (linkedOther?.nameBn || student.guardianName || '').trim(),
      nameEn: (linkedOther?.name || student.guardianNameEn || '').trim(),
      nid: normalizeDigitsPreserveLeadingZeros(linkedOther?.nid || student.guardianNid),
      dob: (student.guardianDob || '').trim(),
      mobile: normalizeDigitsPreserveLeadingZeros(linkedOther?.primaryContact || student.guardianMobile),
      occupation: (linkedOther?.occupation || student.guardianProfession || '').trim(),
    };
  }

  // 5. Addresses (Permanent & Present from location master + student)
  const permanentAddress: HspAddressBlock = {
    divisionId: student.divisionId,
    divisionBn: findLocationLabel(learnedLocations, student.divisionId, student.divisionBn || student.division),
    districtId: student.districtId,
    districtBn: findLocationLabel(learnedLocations, student.districtId, student.districtBn || student.district),
    upazilaId: student.upazilaId,
    upazilaBn: findLocationLabel(learnedLocations, student.upazilaId, student.upazilaBn || student.upazila),
    unionId: student.unionId,
    unionOrPourashavaBn: findLocationLabel(
      learnedLocations,
      student.unionId,
      student.pourashavaBn || student.pourashava || student.unionBn || student.union
    ),
    wardNo: (student.wardNo || '').trim(),
    villageOrHouseBn: [student.villageBn || student.village, student.houseNo]
      .filter(Boolean)
      .join(', ')
      .trim(),
  };

  const presentAddressSameAsPermanent = student.isAddressSame === true;
  const presentAddress: HspAddressBlock = presentAddressSameAsPermanent
    ? { ...permanentAddress }
    : {
        divisionId: student.presentDivisionId,
        divisionBn: findLocationLabel(learnedLocations, student.presentDivisionId, student.presentDivision),
        districtId: student.presentDistrictId,
        districtBn: findLocationLabel(learnedLocations, student.presentDistrictId, student.presentDistrict),
        upazilaId: student.presentUpazilaId,
        upazilaBn: findLocationLabel(learnedLocations, student.presentUpazilaId, student.presentUpazila),
        unionId: student.presentUnionId,
        unionOrPourashavaBn: findLocationLabel(learnedLocations, student.presentUnionId, student.presentUnion),
        wardNo: '',
        villageOrHouseBn: [student.presentVillage, student.presentHouseNo]
          .filter(Boolean)
          .join(', ')
          .trim(),
      };

  // 6. Institution Info
  const institutionInfo: HspInstitutionInfoBlock = {
    institutionId,
    nameBn: (institution.nameBn || institution.name || '').trim(),
    eiin: normalizeDigitsPreserveLeadingZeros(institution.eiin),
    divisionBn: (institution.divisionBn || institution.division || institution.defaultDivision || '').trim(),
    districtBn: (institution.districtBn || institution.district || institution.defaultDistrict || '').trim(),
    upazilaBn: (institution.upazilaBn || institution.upazila || institution.defaultUpazila || '').trim(),
  };

  // 7. Prior Same-Period Application & Verified Family Answers (Empty vs 'no' strictly preserved!)
  const priorForStudent = priorApplications
    .filter((a) => a.studentId === student.id && a.institutionId === institutionId)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0];

  const familyAnswers: HspFamilyAnswers = priorForStudent
    ? { ...priorForStudent.familyAnswers }
    : {};

  if (!familyAnswers.q2_parentsAlive && parentsAliveFromProfile) {
    familyAnswers.q2_parentsAlive = parentsAliveFromProfile;
  }
  if (!familyAnswers.q12_guardianOccupation) {
    const inferredOcc = mapOccupationToQ12(
      selectedGuardian.occupation || father.occupation || mother.occupation
    );
    if (inferredOcc) familyAnswers.q12_guardianOccupation = inferredOcc;
  }

  // 8. Committee Members Resolution (Decision strictly starts as 'pending'!)
  const headTeacherStaff = staff.find(
    (s) =>
      s.id === institution.headmasterStaffId ||
      s.designationId === 'des_head_teacher' ||
      s.designation === 'Head Teacher' ||
      s.designation === 'প্রধান শিক্ষক' ||
      s.designationBn === 'প্রধান শিক্ষক'
  );

  // Class teacher matching student's classId (+ sectionId if present)
  const classTeacherAssignment =
    classTeacherAssignments.find(
      (a) =>
        a.classId === resolvedClassId &&
        (!resolvedSectionId || !a.sectionId || a.sectionId === resolvedSectionId)
    ) || classTeacherAssignments.find((a) => a.classId === resolvedClassId);

  const classTeacherStaff = classTeacherAssignment
    ? staff.find((s) => s.id === classTeacherAssignment.teacherId)
    : undefined;

  // Guardian / Teacher representative from Stipend SubCommittee or Managing Committee
  const stipendSubCommittee = subCommittees.find(
    (sc) =>
      sc.status === 'active' &&
      ((sc.nameBn || '').includes('উপবৃত্তি') || (sc.name || '').toLowerCase().includes('stipend'))
  );
  const subCommRep = stipendSubCommittee?.members?.find((m) => m.role === 'member');
  const mcRep = managingCommittee?.members?.find(
    (m) =>
      (m.roleBn || '').includes('অভিভাবক') ||
      (m.roleBn || '').includes('শিক্ষক') ||
      (m.role || '').toLowerCase().includes('guardian') ||
      (m.role || '').toLowerCase().includes('teacher')
  );

  const committeeReview: HspCommitteeReview = {
    decision: 'pending',
    presidentStaffId: headTeacherStaff?.id,
    presidentNameBn:
      headTeacherStaff?.nameBn ||
      institution.headmasterNameBn ||
      institution.headmasterName ||
      '',
    memberSourceType: subCommRep
      ? 'sub_committee'
      : mcRep
      ? 'managing_committee'
      : 'manual',
    memberRefId: subCommRep?.id || mcRep?.id,
    memberNameBn: subCommRep?.nameBn || mcRep?.nameBn || mcRep?.name || '',
    memberSecretaryStaffId: classTeacherStaff?.id || classTeacherAssignment?.teacherId,
    memberSecretaryNameBn:
      classTeacherStaff?.nameBn ||
      classTeacherAssignment?.teacherNameBn ||
      classTeacherAssignment?.teacherName ||
      '',
    decisionHistory: [],
  };

  // CRITICAL: Payment NEVER auto-copies student/guardian contact mobile into payment account!
  const payment = createEmptyPaymentDetails();

  const now = new Date().toISOString();
  const cleanSessionKey = normalizeDigitsPreserveLeadingZeros(admissionSession || 'pending');

  const draft: HspStipendApplication = {
    id: `hsp_app_${institutionId}_${student.id}_${cleanSessionKey || Date.now()}`,
    institutionId,
    studentId: student.id,
    programCode: 'HSP_PMEAT',
    admissionSession,
    currentSessionId: resolvedCurrentSessionId || undefined,
    templateVersion: CURRENT_HSP_TEMPLATE_VERSION,
    studentInfo,
    father,
    mother,
    guardianSelection,
    otherGuardianRelation,
    selectedGuardian,
    payment,
    permanentAddress,
    presentAddressSameAsPermanent,
    presentAddress,
    institutionInfo,
    familyAnswers,
    unresolvedConflicts: conflicts,
    workflowStatus: 'draft',
    committeeReview,
    hspMisSyncStatus: 'not_submitted',
    revision: 0,
    deviceId,
    createdAt: now,
    updatedAt: now,
    createdByUserId: currentUserId,
    updatedByUserId: currentUserId,
  };

  return {
    draft,
    conflicts,
    provenance,
    reusedPriorApplicationId: priorForStudent?.id,
  };
}

/**
 * Computes explicit canonical profile updates when an authorized user approves
 * syncing corrected student/parent/address fields back to the student record.
 */
export function buildStudentProfileSyncPatch(
  app: HspStipendApplication,
  student: Student
): Partial<Student> {
  const patch: Partial<Student> = {};

  if (app.studentInfo.nameBn && app.studentInfo.nameBn !== student.nameBn) {
    patch.nameBn = app.studentInfo.nameBn;
  }
  if (app.studentInfo.nameEn && app.studentInfo.nameEn !== student.name) {
    patch.name = app.studentInfo.nameEn;
  }
  if (
    app.studentInfo.birthRegistrationNo &&
    normalizeDigitsPreserveLeadingZeros(app.studentInfo.birthRegistrationNo) !==
      normalizeDigitsPreserveLeadingZeros(student.birthRegistrationNo)
  ) {
    patch.birthRegistrationNo = normalizeDigitsPreserveLeadingZeros(app.studentInfo.birthRegistrationNo);
  }
  if (app.studentInfo.dateOfBirth && app.studentInfo.dateOfBirth !== student.dateOfBirth) {
    patch.dateOfBirth = app.studentInfo.dateOfBirth;
  }
  if (app.studentInfo.gender && app.studentInfo.gender !== student.gender) {
    patch.gender = app.studentInfo.gender;
  }
  if (app.studentInfo.religion && app.studentInfo.religion !== student.religion) {
    patch.religion = app.studentInfo.religion;
  }
  if (app.studentInfo.boardRegistrationNo && app.studentInfo.boardRegistrationNo !== student.registrationNo) {
    patch.registrationNo = normalizeDigitsPreserveLeadingZeros(app.studentInfo.boardRegistrationNo);
  }

  // Father updates
  if (app.father.nameBn && app.father.nameBn !== student.fatherNameBn) patch.fatherNameBn = app.father.nameBn;
  if (app.father.nameEn && app.father.nameEn !== student.fatherName) patch.fatherName = app.father.nameEn;
  if (app.father.nid && normalizeDigitsPreserveLeadingZeros(app.father.nid) !== normalizeDigitsPreserveLeadingZeros(student.fatherNid)) {
    patch.fatherNid = normalizeDigitsPreserveLeadingZeros(app.father.nid);
  }
  if (app.father.dob && app.father.dob !== student.fatherDob) patch.fatherDob = app.father.dob;

  // Mother updates
  if (app.mother.nameBn && app.mother.nameBn !== student.motherNameBn) patch.motherNameBn = app.mother.nameBn;
  if (app.mother.nameEn && app.mother.nameEn !== student.motherName) patch.motherName = app.mother.nameEn;
  if (app.mother.nid && normalizeDigitsPreserveLeadingZeros(app.mother.nid) !== normalizeDigitsPreserveLeadingZeros(student.motherNid)) {
    patch.motherNid = normalizeDigitsPreserveLeadingZeros(app.mother.nid);
  }
  if (app.mother.dob && app.mother.dob !== student.motherDob) patch.motherDob = app.mother.dob;

  // Guardian updates
  if (app.selectedGuardian.nid) patch.guardianNid = normalizeDigitsPreserveLeadingZeros(app.selectedGuardian.nid);
  if (app.selectedGuardian.dob) patch.guardianDob = app.selectedGuardian.dob;
  if (app.selectedGuardian.nameBn) patch.guardianName = app.selectedGuardian.nameBn;
  if (app.selectedGuardian.nameEn) patch.guardianNameEn = app.selectedGuardian.nameEn;
  if (app.selectedGuardian.mobile) patch.guardianMobile = normalizeDigitsPreserveLeadingZeros(app.selectedGuardian.mobile);
  if (app.selectedGuardian.occupation) patch.guardianProfession = app.selectedGuardian.occupation;

  // Permanent address updates
  if (app.permanentAddress.divisionId) patch.divisionId = app.permanentAddress.divisionId;
  if (app.permanentAddress.divisionBn) patch.divisionBn = app.permanentAddress.divisionBn;
  if (app.permanentAddress.districtId) patch.districtId = app.permanentAddress.districtId;
  if (app.permanentAddress.districtBn) patch.districtBn = app.permanentAddress.districtBn;
  if (app.permanentAddress.upazilaId) patch.upazilaId = app.permanentAddress.upazilaId;
  if (app.permanentAddress.upazilaBn) patch.upazilaBn = app.permanentAddress.upazilaBn;
  if (app.permanentAddress.unionId) patch.unionId = app.permanentAddress.unionId;
  if (app.permanentAddress.unionOrPourashavaBn) patch.unionBn = app.permanentAddress.unionOrPourashavaBn;
  if (app.permanentAddress.wardNo) patch.wardNo = app.permanentAddress.wardNo;
  if (app.permanentAddress.villageOrHouseBn) patch.villageBn = app.permanentAddress.villageOrHouseBn;

  patch.isAddressSame = app.presentAddressSameAsPermanent;

  return patch;
}
