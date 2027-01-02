/**
 * Canonical TypeScript Models for Biddalok Universal Admission Studio.
 *
 * Enforces strict separation between:
 * - Application No (`applicationNo`)
 * - Admission Test Roll (`admissionExamRoll`)
 * - Canonical Student Internal/Public Identity (`Student.id`, `Student.studentId`)
 * - Session Enrollment Class Roll (`StudentEnrollmentRecord.roll`)
 */

export type AdmissionInstitutionLevel =
  | 'primary_kg'
  | 'school_secondary'
  | 'madrasa_ibtedayi_dakhil'
  | 'college_hsc_alim'
  | 'technical_higher';

export type AdmissionSelectionMode =
  | 'pending'
  | 'direct'
  | 'tc_transfer'
  | 'admission_test'
  | 'local_lottery'
  | 'official_import';

/** The four visible admission methods exposed to office users (TC transfer is supported under Direct Admission) */
export type AdmissionVisibleMethod =
  | 'direct'
  | 'local_lottery'
  | 'admission_test'
  | 'official_import';

export interface AdmissionApplicationIssue {
  code: 'duplicate' | 'tc_pending' | 'tc_rejected' | 'needs_correction' | 'ineligible' | 'missing_docs' | 'method_pending';
  severity: 'error' | 'warning';
  labelBn: string;
  labelEn: string;
}

export interface BulkAdmissionItemResult {
  applicationId: string;
  applicationNo: string;
  applicantName: string;
  status: 'admitted' | 'verified' | 'skipped' | 'failed';
  studentId?: string;
  classRoll?: string;
  reason?: string;
}

export interface BulkAdmissionResult {
  succeeded: BulkAdmissionItemResult[];
  skipped: BulkAdmissionItemResult[];
  failed: BulkAdmissionItemResult[];
}

/**
 * Distinctly typed Applicant Import row payload (NEVER carries Student ID or Class Roll).
 * Academic year, class, session, group, and section are bound strictly to the active campaign;
 * spreadsheet academic columns are inspected ONLY to surface mismatch warnings.
 */
export interface ApplicantImportRowInput {
  rowNumber: number;
  applicantData: Partial<AdmissionApplicant>;
  /** Optional custom form/application number from Excel (preserves leading zeros; falls back to YYCCNNN) */
  customApplicationNo?: string;
  quotaCode?: string;
  externalApplicantId?: string;
  requestedRoute?: AdmissionSelectionMode;
  spreadsheetAcademicHints?: {
    year?: string;
    session?: string;
    className?: string;
    group?: string;
    section?: string;
  };
}

export interface HardDeleteAdmissionItemResult {
  applicationId: string;
  applicationNo: string;
  applicantName: string;
  status: 'deleted' | 'protected' | 'failed';
  reason?: string;
  seatReleased?: boolean;
}

export interface HardDeleteAdmissionBatchResult {
  campaignId: string;
  requestedCount: number;
  deletedCount: number;
  protectedCount: number;
  failedCount: number;
  deletedApplicationIds: string[];
  deletedApplicantIds: string[];
  verifiedAbsentCount: number;
  items: HardDeleteAdmissionItemResult[];
}

export interface ApplicantImportRowResult {
  rowNumber: number;
  status: 'imported' | 'duplicate' | 'invalid';
  applicationId?: string;
  applicationNo?: string;
  applicantName: string;
  warnings: string[];
  reason?: string;
}

export interface ApplicantImportBatchResult {
  campaignId: string;
  totalRows: number;
  importedCount: number;
  duplicateCount: number;
  failedCount: number;
  warningCount: number;
  results: ApplicantImportRowResult[];
}

export interface ErroneousImportAuditItem {
  studentId: string;
  publicStudentId: string;
  studentName: string;
  classId: string;
  sessionId: string;
  roll: string;
  matchedCampaignId: string;
  matchedCampaignCode: string;
  classification: 'confirmed_admission_conversion' | 'ambiguous_review_required';
  hasLinkedExamResults: boolean;
  hasLinkedInvoices: boolean;
  hasLinkedAttendance: boolean;
  note: string;
}

export interface ErroneousImportReconciliationReport {
  auditedAt: string;
  totalStudentsChecked: number;
  confirmedConversionCount: number;
  ambiguousReviewCount: number;
  provenanceLimitationNote: string;
  items: ErroneousImportAuditItem[];
}

export type AdmissionPolicyStatus = 'draft' | 'approved' | 'frozen' | 'closed';

export type AdmissionApplicationStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'needs_correction'
  | 'eligible'
  | 'ineligible'
  | 'withdrawn'
  | 'selected'
  | 'waitlisted'
  | 'not_selected'
  | 'offered'
  | 'accepted'
  | 'admitted'
  | 'cancelled';

/** User-facing four-stage pipeline mapped cleanly from internal lifecycle states */
export type AdmissionUserStage = 'application' | 'verification' | 'selection' | 'final_admission';

export type AdmissionDocumentType =
  | 'birth_certificate'
  | 'tc'
  | 'previous_marksheet'
  | 'photo'
  | 'father_nid'
  | 'mother_nid'
  | 'quota_certificate'
  | 'other';

export type AdmissionDocumentCheckStatus =
  | 'pending'
  | 'verified'
  | 'mismatch'
  | 'rejected'
  | 'missing';

export type AdmissionTieBreakField =
  | 'component_score'
  | 'prev_gpa'
  | 'date_of_birth_older'
  | 'date_of_birth_younger'
  | 'manual_policy_review';

export interface AdmissionTieBreakRule {
  order: number;
  field: AdmissionTieBreakField;
  /** Required when field === 'component_score' */
  componentId?: string;
  labelBn?: string;
  labelEn?: string;
}

export interface AdmissionCampaign {
  id: string;
  institutionId: string;
  code: string;
  titleBn: string;
  titleEn: string;
  institutionLevel: AdmissionInstitutionLevel;
  admissionYearId: string;
  admissionYearLabel: string;
  sessionId: string;
  sessionLabel: string;
  classId: string;
  classLabel: string;
  classLabelBn?: string;
  groupId?: string;
  groupLabel?: string;
  sectionId?: string;
  sectionLabel?: string;
  shiftId?: string;
  shiftLabel?: string;

  /** Versioned Policy Configuration (never hardcoded for a single year/regulation) */
  selectionMode: AdmissionSelectionMode;
  allowDirectException?: boolean;
  allowTcException?: boolean;
  /** When true (e.g., mandatory GSA / XI Central Selection), local lottery draw is strictly forbidden */
  isMandatoryCentralSelection: boolean;
  policyVersion: number;
  policyStatus: AdmissionPolicyStatus;
  authorityName?: string;
  circularRef?: string;
  sourceUrl?: string;

  applicationStartDate: string;
  applicationEndDate: string;
  admissionDeadline?: string;
  minAgeYears?: number;
  maxAgeYears?: number;
  requiredDocuments: AdmissionDocumentType[];

  applicationFeeMinor?: number;
  admissionFeeMinor?: number;
  feeHeadId?: string;
  approvalAuthorityRole?: string;
  waitlistEnabled: boolean;
  offerValidityDays: number;
  tieBreakRules?: AdmissionTieBreakRule[];

  approvedBy?: string;
  approvedAt?: string;
  frozenAt?: string;
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdmissionSeatPool {
  id: string;
  institutionId: string;
  campaignId: string;
  classId: string;
  groupId: string;
  sectionId: string;
  shiftId: string;
  quotaCode: string;
  quotaLabelBn: string;
  quotaLabelEn: string;
  totalCapacity: number;
  /** Authoritative counter updated atomically inside finalization transactions */
  confirmedCount: number;
  /** Authoritative counter updated atomically inside offer issuance / release / expiry transactions */
  reservedCount: number;
  allowFallbackToGeneral: boolean;
  priorityOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdmissionApplicant {
  id: string;
  institutionId: string;
  /** Strictly separated bilingual identity fields */
  name: string;
  nameBn: string;
  birthRegistrationNo?: string;
  dateOfBirth?: string;
  gender?: string;
  genderId?: string;
  religion?: string;
  religionId?: string;
  nationality?: string;
  nationalityId?: string;
  bloodGroup?: string;
  bloodGroupId?: string;
  disability?: string;
  disabilityId?: string;
  maritalStatus?: string;
  maritalStatusId?: string;

  /** Parent & Guardian identity */
  fatherName?: string;
  fatherNameBn?: string;
  fatherNid?: string;
  fatherDob?: string;
  fatherMobile?: string;
  fatherProfession?: string;
  fatherProfessionId?: string;
  fatherIncome?: string;
  fatherNidStatus?: 'available' | 'unavailable';
  fatherNidUnavailableReason?: string;
  fatherBirthRegistrationNo?: string;
  fatherDeathRegistrationNo?: string;

  motherName?: string;
  motherNameBn?: string;
  motherNid?: string;
  motherDob?: string;
  motherMobile?: string;
  motherProfession?: string;
  motherProfessionId?: string;
  motherIncome?: string;
  motherNidStatus?: 'available' | 'unavailable';
  motherNidUnavailableReason?: string;
  motherBirthRegistrationNo?: string;
  motherDeathRegistrationNo?: string;

  parentsStatus?: string;
  guardianName?: string;
  guardianNameEn?: string;
  guardianRelation?: string;
  guardianRelationId?: string;
  guardianNid?: string;
  guardianDob?: string;
  guardianMobile?: string;
  guardianProfession?: string;
  guardianProfessionId?: string;

  /** Location hierarchy (canonical IDs + bilingual labels) */
  divisionId?: string;
  division?: string;
  divisionBn?: string;
  districtId?: string;
  district?: string;
  districtBn?: string;
  upazilaId?: string;
  upazila?: string;
  upazilaBn?: string;
  unionId?: string;
  union?: string;
  unionBn?: string;
  postOffice?: string;
  postOfficeBn?: string;
  postCode?: string;
  village?: string;
  villageBn?: string;
  ward?: string;
  para?: string;
  paraId?: string;
  houseNo?: string;
  houseNameId?: string;
  permanentAddress?: string;

  isAddressSame?: boolean;
  presentDivisionId?: string;
  presentDivision?: string;
  presentDivisionBn?: string;
  presentDistrictId?: string;
  presentDistrict?: string;
  presentDistrictBn?: string;
  presentUpazilaId?: string;
  presentUpazila?: string;
  presentUpazilaBn?: string;
  presentUnionId?: string;
  presentUnion?: string;
  presentUnionBn?: string;
  presentPostOffice?: string;
  presentPostOfficeBn?: string;
  presentPostCode?: string;
  presentVillage?: string;
  presentVillageBn?: string;
  presentWard?: string;
  presentPara?: string;
  presentHouseNo?: string;
  presentAddress?: string;

  /** Previous education & Transfer Certificate details */
  prevSchoolId?: string;
  prevSchoolName?: string;
  prevClass?: string;
  prevBoardId?: string;
  prevBoard?: string;
  prevPassingYear?: string;
  prevGpa?: string;
  prevRegistrationNo?: string;
  prevBoardRollNo?: string;
  prevTcNo?: string;
  prevTcDate?: string;

  /** Safe inert media/document references (never duplicated blobs) */
  photo?: string;
  photoUrl?: string;
  documentBirthCertificate?: string;
  documentFatherNid?: string;
  documentMotherNid?: string;
  documentRegistrationCard?: string;
  documentTc?: string;

  /** Additive optional fields matching the official 2-page Admission Form (backward-compatible) */
  formNo?: string;
  shift?: string;
  version?: string;
  specialCategory?: string;
  subornoCardNo?: string;
  minorityStatus?: string;
  quota?: string;
  fatherEducation?: string;
  motherEducation?: string;
  fatherWorkplace?: string;
  hasSiblingsInSchool?: boolean;
  siblings?: Array<{
    id: string;
    name: string;
    className?: string;
    groupName?: string;
    sectionName?: string;
    roll?: string;
  }>;
  stipendType?: string;
  specialFacility?: string;
  paymentAccountHolderType?: string;
  paymentAccountType?: string;
  bankOrMfsName?: string;
  bankBranchName?: string;
  accountHolderName?: string;
  accountNumber?: string;
  brnBilingualVerificationStatus?: 'matched' | 'mismatched' | 'unverified';
  fatherNidVerificationStatus?: 'matched' | 'mismatched' | 'unverified';
  motherNidVerificationStatus?: 'matched' | 'mismatched' | 'unverified';

  /** Only populated after authorized identity match verification */
  matchedStudentId?: string;
  duplicateCandidateIds?: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdmissionApplication {
  id: string;
  institutionId: string;
  applicationNo: string;
  campaignId: string;
  applicantId: string;
  seatPoolId?: string;

  admissionYearId: string;
  sessionId: string;
  classId: string;
  groupId?: string;
  sectionId?: string;
  shiftId?: string;
  quotaCode: string;

  /** Lifecycle state machine */
  status: AdmissionApplicationStatus;
  /** Selection route assigned strictly by verified office action under campaign policy */
  assignedRoute: AdmissionSelectionMode;
  applicationDate: string;

  /** Verification & TC state */
  tcVerificationStatus: 'not_applicable' | 'pending' | 'verified' | 'rejected';
  tcVerificationNote?: string;
  duplicateReviewStatus: 'none' | 'flagged' | 'resolved_new' | 'resolved_existing';
  duplicateConflictIds?: string[];
  verifiedBy?: string;
  verifiedAt?: string;
  correctionNote?: string;
  ineligibleReason?: string;

  /** Optional application fee & external authority tracking */
  applicationFeePaid?: boolean;
  applicationFeeAmountMinor?: number;
  applicationFeeReceiptNo?: string;
  applicationPaymentMethod?: string;
  externalApplicantId?: string;
  externalAuthority?: string;

  /** Active pointers (populated by authoritative services only) */
  activeOfferId?: string;
  conversionId?: string;
  finalStudentId?: string;
  finalEnrollmentId?: string;

  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdmissionDocumentCheck {
  id: string;
  institutionId: string;
  applicationId: string;
  applicantId: string;
  documentType: AdmissionDocumentType;
  labelBn: string;
  labelEn: string;
  documentRef?: string;
  status: AdmissionDocumentCheckStatus;
  note?: string;
  verifiedBy?: string;
  verifiedAt?: string;
  revision: number;
  updatedAt: string;
}

export interface AdmissionTestComponent {
  id: string;
  nameBn: string;
  nameEn: string;
  maxMarks: number;
  passMarks?: number;
  /** Used ONLY when scoringMode === 'weighted_normalized' */
  weight?: number;
}

export interface AdmissionTestRoomSlot {
  roomId: string;
  roomName: string;
  capacity: number;
  rollStart?: string;
  rollEnd?: string;
}

export type AdmissionTestPlanStatus =
  | 'draft'
  | 'scheduled'
  | 'scoring'
  | 'scores_approved'
  | 'published';

export interface AdmissionTestPlan {
  id: string;
  institutionId: string;
  campaignId: string;
  titleBn: string;
  titleEn: string;
  examDate: string;
  startTime: string;
  endTime: string;
  venue?: string;
  /** Policy chooses either raw sum OR weighted normalization — never both simultaneously */
  scoringMode: 'raw_total' | 'weighted_normalized';
  passMarks?: number;
  passPercentage?: number;
  components: AdmissionTestComponent[];
  rooms: AdmissionTestRoomSlot[];
  tieBreakRules: AdmissionTieBreakRule[];
  status: AdmissionTestPlanStatus;
  scoresApprovedBy?: string;
  scoresApprovedAt?: string;
  scoresSnapshotHash?: string;
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type AdmissionTestAttendance = 'registered' | 'present' | 'absent' | 'expelled';
export type AdmissionTestScoreStatus = 'pending' | 'complete' | 'absent' | 'incomplete' | 'invalid';

export interface AdmissionTestEntry {
  id: string;
  institutionId: string;
  testPlanId: string;
  campaignId: string;
  applicationId: string;
  applicantId: string;
  /** Distinct Admission Exam Roll — never overwrites applicationNo, studentId, or enrollment.roll */
  admissionExamRoll: string;
  roomId?: string;
  roomName?: string;
  seatNumber?: string;
  attendance: AdmissionTestAttendance;
  /** 0 = earned zero; null = not yet entered */
  componentScores: Record<string, number | null>;
  totalScore: number | null;
  normalizedScore: number | null;
  scoreStatus: AdmissionTestScoreStatus;
  isPassed: boolean | null;
  meritRank?: number | null;
  tieGroupId?: string | null;
  tieResolvedBy?: string | null;
  remarks?: string;
  enteredBy?: string;
  enteredAt?: string;
  revision: number;
  updatedAt: string;
}

export type AdmissionSelectionRunStatus =
  | 'draft'
  | 'approved'
  | 'published'
  | 'superseded'
  | 'cancelled';

export interface AdmissionSelectionEntry {
  applicationId: string;
  applicationNo: string;
  applicantId: string;
  /** Privacy-minimized label for public/projector display (never NID/DOB/mobile) */
  publicDisplayName: string;
  quotaCode: string;
  seatPoolId: string;
  outcome: 'selected' | 'waitlisted' | 'not_selected' | 'tie_review';
  rank: number;
  waitlistPosition?: number;
  score?: number | null;
  drawOrder?: number;
  tieGroupId?: string | null;
  externalApplicantId?: string;
  externalStatus?: string;
}

export interface AdmissionImportQuarantineRow {
  rowNumber: number;
  externalApplicantId?: string;
  applicationNo?: string;
  candidateName?: string;
  rawStatus?: string;
  reason: string;
  rawRow: Record<string, unknown>;
}

export interface AdmissionSelectionRun {
  id: string;
  institutionId: string;
  campaignId: string;
  testPlanId?: string;
  runNo: string;
  runType: AdmissionSelectionMode;
  version: number;
  status: AdmissionSelectionRunStatus;
  frozenEligibleIds: string[];
  frozenSeatPoolsSnapshot: Array<{
    seatPoolId: string;
    quotaCode: string;
    totalCapacity: number;
    confirmedCount: number;
    reservedCount: number;
    availableAtFreeze: number;
  }>;
  inputHash: string;
  resultHash: string;
  /** Auditable Lottery Proof Metadata */
  algorithmVersion?: string;
  rngSeedCommitment?: string;
  /** Official Import Proof Metadata */
  sourceAuthority?: string;
  sourceRound?: string;
  sourceFileName?: string;
  sourceChecksum?: string;
  quarantinedRows?: AdmissionImportQuarantineRow[];
  entries: AdmissionSelectionEntry[];
  hasUnresolvedTies?: boolean;
  approvedBy?: string;
  approvedAt?: string;
  publishedBy?: string;
  publishedAt?: string;
  supersededByRunId?: string;
  cancellationReason?: string;
  createdBy: string;
  createdAt: string;
  revision: number;
}

export type AdmissionOfferStatus =
  | 'offered'
  | 'accepted'
  | 'admitted'
  | 'expired'
  | 'declined'
  | 'cancelled';

export interface AdmissionOffer {
  id: string;
  institutionId: string;
  offerNo: string;
  campaignId: string;
  seatPoolId: string;
  applicationId: string;
  applicantId: string;
  selectionRunId?: string;
  quotaCode: string;
  classId: string;
  groupId?: string;
  sectionId?: string;
  shiftId?: string;
  offerType: 'primary' | 'waitlist_promotion' | 'direct_approval' | 'tc_approval' | 'official_import';
  status: AdmissionOfferStatus;
  issuedAt: string;
  expiresAt: string;
  acceptedAt?: string;
  releasedAt?: string;
  releaseReason?: string;
  approvedBy: string;
  idempotencyKey?: string;
  revision: number;
  updatedAt: string;
}

export interface AdmissionConversion {
  id: string;
  institutionId: string;
  campaignId: string;
  applicationId: string;
  applicantId: string;
  offerId: string;
  seatPoolId: string;
  /** Canonical Student.id (internal PK) */
  studentId: string;
  /** Canonical Student.studentId (<=7 digit public student ID) */
  publicStudentId: string;
  /** Canonical StudentEnrollmentRecord.id */
  enrollmentId: string;
  sessionId: string;
  classId: string;
  sectionId?: string;
  groupId?: string;
  classRoll: string;
  selectionRoute: AdmissionSelectionMode;
  invoiceId?: string;
  receiptId?: string;
  admissionFeeAmountMinor?: number;
  paymentMethod?: string;
  transactionNo?: string;
  waiverReason?: string;
  idempotencyKey: string;
  status: 'committed' | 'cancelled';
  convertedBy: string;
  convertedAt: string;
  revision: number;
}

export interface AdmissionAuditLog {
  id: string;
  institutionId: string;
  campaignId?: string;
  applicationId?: string;
  entityType:
    | 'campaign'
    | 'seat_pool'
    | 'applicant'
    | 'application'
    | 'document_check'
    | 'test_plan'
    | 'test_entry'
    | 'selection_run'
    | 'offer'
    | 'conversion';
  entityId: string;
  action: string;
  fromStatus?: string;
  toStatus?: string;
  actorUserId?: string;
  actorName: string;
  actorRole?: string;
  reason?: string;
  metadataJson?: string;
  timestamp: string;
}

export interface AdmissionMutationResult<T> {
  success: true;
  data: T;
  entityId: string;
  revision: number;
  replayed?: boolean;
}

/**
 * Explicit allowlist field-mapping contract: Candidate/Applicant -> Canonical Student.
 * Prevents blind object spread/cast from AdmissionApplication or AdmissionApplicant into Student.
 */
export const ADMISSION_TO_STUDENT_FIELD_MAP = [
  { source: 'applicant.name', target: 'student.name', category: 'identity' },
  { source: 'applicant.nameBn', target: 'student.nameBn', category: 'identity' },
  { source: 'applicant.birthRegistrationNo', target: 'student.birthRegistrationNo', category: 'identity' },
  { source: 'applicant.dateOfBirth', target: 'student.dateOfBirth', category: 'identity' },
  { source: 'applicant.gender / genderId', target: 'student.gender / genderId', category: 'demographics' },
  { source: 'applicant.religion / religionId', target: 'student.religion / religionId', category: 'demographics' },
  { source: 'applicant.nationality / nationalityId', target: 'student.nationality / nationalityId', category: 'demographics' },
  { source: 'applicant.bloodGroup / bloodGroupId', target: 'student.bloodGroup / bloodGroupId', category: 'demographics' },
  { source: 'applicant.disability / disabilityId', target: 'student.disability / disabilityId', category: 'demographics' },
  { source: 'applicant.divisionId..houseNo', target: 'student.divisionId..houseNo', category: 'permanent_address' },
  { source: 'applicant.presentDivisionId..presentHouseNo', target: 'student.presentDivisionId..presentHouseNo', category: 'present_address' },
  { source: 'applicant.father* / mother* / guardian*', target: 'student.father* / mother* / guardian* + guardians/student_guardians', category: 'parents_guardian' },
  { source: 'applicant.prevSchoolId..prevTcDate', target: 'student.prevSchoolId..prevTcNo', category: 'previous_education' },
  { source: 'applicant.photo / document*', target: 'student.photo / document* (same safe refs)', category: 'documents' },
  { source: 'application.applicationNo / applicationDate', target: 'student.formNo / applicationDate (linked via admissionConversions.applicationId)', category: 'provenance' },
  { source: 'approvedPlacement (classId, sectionId, groupId, sessionId, roll)', target: 'student.classId..roll + enrollments(studentId, sessionId)', category: 'placement' },
  { source: 'approvedFinance (receiptId, amount, method, txNo)', target: 'student.admissionPayment / paymentMethod / transactionNo + invoices/receipts', category: 'finance' },
] as const;

export function mapApplicationStatusToUserStage(status: AdmissionApplicationStatus): AdmissionUserStage {
  switch (status) {
    case 'draft':
    case 'submitted':
      return 'application';
    case 'under_review':
    case 'needs_correction':
    case 'ineligible':
    case 'withdrawn':
      return 'verification';
    case 'eligible':
    case 'selected':
    case 'waitlisted':
    case 'not_selected':
      return 'selection';
    case 'offered':
    case 'accepted':
    case 'admitted':
    case 'cancelled':
      return 'final_admission';
  }
}

// ============================================================================
// INTEGRATED ADMISSION FORM & DOCUMENT DESIGN SETTINGS (CANONICAL)
// ============================================================================

export type AdmissionFormBorderStyle = 'full' | 'section_only' | 'table_only' | 'borderless';
export type AdmissionFormFontFamily = 'noto_serif_bengali' | 'hind_siliguri' | 'system';
export type AdmissionFormCheckboxStyle = 'square' | 'rounded' | 'filled';
export type AdmissionFormDividerStyle = 'solid' | 'dashed' | 'double';
export type AdmissionFormTableBorderStyle = 'solid' | 'dashed' | 'dotted';
export type AdmissionFormTextAlign = 'left' | 'center' | 'right';
export type AdmissionFormSignatureLayout = 'compact' | 'standard' | 'spacious';
export type AdmissionDocumentDesignType = 'admission_form' | 'detachable_sheet';

export interface AdmissionFormDesignSettings {
  /** Outer & section/table border behavior */
  borderStyle: AdmissionFormBorderStyle;
  borderWidthPx: number;
  borderColor: string;
  cornerRadiusPx: number;
  /** Section & Table / Element border controls */
  showSectionBorder: boolean;
  showTableBorder: boolean;
  tableBorderStyle: AdmissionFormTableBorderStyle;
  tableBorderWidthPx: number;
  tableBorderColor: string;
  /** Section heading bar, background, divider & spacing */
  headerAccentColor: string;
  headerTextColor: string;
  sectionBgColor: string;
  dividerStyle: AdmissionFormDividerStyle;
  sectionSpacingPx: number;
  cellPaddingPx: number;
  /** Table geometry */
  rowHeightPx: number;
  labelColWidthPct: number;
  /** Independent label typography (reference-matched compact default) */
  labelFontFamily: AdmissionFormFontFamily;
  labelFontSizePx: number;
  labelFontWeight: '400' | '600' | '700';
  labelColor: string;
  labelAlign: AdmissionFormTextAlign;
  labelLineHeight: number;
  /** Independent filled-value typography (larger & darker by default for crisp readability) */
  valueFontFamily: AdmissionFormFontFamily;
  valueFontSizePx: number;
  valueFontWeight: '500' | '600' | '700';
  valueColor: string;
  valueAlign: AdmissionFormTextAlign;
  valueLineHeight: number;
  /** Element & page layout controls */
  checkboxStyle: AdmissionFormCheckboxStyle;
  headerAlign: 'center' | 'left';
  logoSizePx: number;
  photoSize: 'standard' | 'compact';
  signatureLayout: AdmissionFormSignatureLayout;
  pageMarginMm: number;
  /** Optional section visibility (mandatory identity/undertaking sections cannot be hidden) */
  showSiblingsSection: boolean;
  showStipendSection: boolean;
  showFeeSection: boolean;
  showOfficeUseSection: boolean;
}

export const ADMISSION_FORM_DESIGN_SETTING_KEY = 'admission_form_design_v1';

export function buildAdmissionFormDesignSettingKey(
  institutionId?: string | null,
  docType: AdmissionDocumentDesignType = 'admission_form'
): string {
  const cleanInst = (institutionId || 'inst_default').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${ADMISSION_FORM_DESIGN_SETTING_KEY}:${cleanInst}:${docType}`;
}

export const DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS: AdmissionFormDesignSettings = {
  borderStyle: 'full',
  borderWidthPx: 1,
  borderColor: '#1e293b',
  cornerRadiusPx: 0,
  showSectionBorder: true,
  showTableBorder: true,
  tableBorderStyle: 'solid',
  tableBorderWidthPx: 1,
  tableBorderColor: '#1e293b',
  headerAccentColor: '#132a4a',
  headerTextColor: '#ffffff',
  sectionBgColor: '#f1f5f9',
  dividerStyle: 'solid',
  sectionSpacingPx: 5,
  cellPaddingPx: 3,
  rowHeightPx: 22,
  labelColWidthPct: 20,
  labelFontFamily: 'noto_serif_bengali',
  labelFontSizePx: 9.5,
  labelFontWeight: '600',
  labelColor: '#1e293b',
  labelAlign: 'left',
  labelLineHeight: 1.28,
  valueFontFamily: 'noto_serif_bengali',
  valueFontSizePx: 12,
  valueFontWeight: '700',
  valueColor: '#020617',
  valueAlign: 'left',
  valueLineHeight: 1.22,
  checkboxStyle: 'square',
  headerAlign: 'center',
  logoSizePx: 62,
  photoSize: 'standard',
  signatureLayout: 'standard',
  pageMarginMm: 8,
  showSiblingsSection: true,
  showStipendSection: true,
  showFeeSection: true,
  showOfficeUseSection: true,
};

const SAFE_HEX_COLOR_RX = /^#[0-9a-fA-F]{6}$/;

function safeHex(val: unknown, fallback: string): string {
  return typeof val === 'string' && SAFE_HEX_COLOR_RX.test(val.trim()) ? val.trim() : fallback;
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Validates and clamps user-provided form design settings so customization
 * can never inject unsafe CSS/HTML or destroy A4 printable layout.
 */
export function sanitizeAdmissionFormDesignSettings(
  raw?: Partial<AdmissionFormDesignSettings> | null
): AdmissionFormDesignSettings {
  const d = DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS;
  if (!raw || typeof raw !== 'object') return { ...d };

  const validBorders: AdmissionFormBorderStyle[] = ['full', 'section_only', 'table_only', 'borderless'];
  const validTableBorders: AdmissionFormTableBorderStyle[] = ['solid', 'dashed', 'dotted'];
  const validFonts: AdmissionFormFontFamily[] = ['noto_serif_bengali', 'hind_siliguri', 'system'];
  const validChecks: AdmissionFormCheckboxStyle[] = ['square', 'rounded', 'filled'];
  const validDividers: AdmissionFormDividerStyle[] = ['solid', 'dashed', 'double'];
  const validLabelWeights: Array<'400' | '600' | '700'> = ['400', '600', '700'];
  const validWeights: Array<'500' | '600' | '700'> = ['500', '600', '700'];
  const validAligns: AdmissionFormTextAlign[] = ['left', 'center', 'right'];
  const validSigLayouts: AdmissionFormSignatureLayout[] = ['compact', 'standard', 'spacious'];

  return {
    borderStyle: validBorders.includes(raw.borderStyle as AdmissionFormBorderStyle)
      ? (raw.borderStyle as AdmissionFormBorderStyle)
      : d.borderStyle,
    borderWidthPx: clampNum(raw.borderWidthPx, 1, 2.5, d.borderWidthPx),
    borderColor: safeHex(raw.borderColor, d.borderColor),
    cornerRadiusPx: clampNum(raw.cornerRadiusPx, 0, 6, d.cornerRadiusPx),
    showSectionBorder: typeof raw.showSectionBorder === 'boolean' ? raw.showSectionBorder : d.showSectionBorder,
    showTableBorder: typeof raw.showTableBorder === 'boolean' ? raw.showTableBorder : d.showTableBorder,
    tableBorderStyle: validTableBorders.includes(raw.tableBorderStyle as AdmissionFormTableBorderStyle)
      ? (raw.tableBorderStyle as AdmissionFormTableBorderStyle)
      : d.tableBorderStyle,
    tableBorderWidthPx: clampNum(raw.tableBorderWidthPx, 0.5, 2, d.tableBorderWidthPx),
    tableBorderColor: safeHex(raw.tableBorderColor, raw.borderColor ? safeHex(raw.borderColor, d.tableBorderColor) : d.tableBorderColor),
    headerAccentColor: safeHex(raw.headerAccentColor, d.headerAccentColor),
    headerTextColor: safeHex(raw.headerTextColor, d.headerTextColor),
    sectionBgColor: safeHex(raw.sectionBgColor, d.sectionBgColor),
    dividerStyle: validDividers.includes(raw.dividerStyle as AdmissionFormDividerStyle)
      ? (raw.dividerStyle as AdmissionFormDividerStyle)
      : d.dividerStyle,
    sectionSpacingPx: clampNum(raw.sectionSpacingPx, 2, 12, d.sectionSpacingPx),
    cellPaddingPx: clampNum(raw.cellPaddingPx, 2, 6, d.cellPaddingPx),
    rowHeightPx: clampNum(raw.rowHeightPx, 18, 30, d.rowHeightPx),
    labelColWidthPct: clampNum(raw.labelColWidthPct, 18, 28, d.labelColWidthPct),
    labelFontFamily: validFonts.includes(raw.labelFontFamily as AdmissionFormFontFamily)
      ? (raw.labelFontFamily as AdmissionFormFontFamily)
      : d.labelFontFamily,
    labelFontSizePx: clampNum(raw.labelFontSizePx, 8, 11.5, d.labelFontSizePx),
    labelFontWeight: validLabelWeights.includes(raw.labelFontWeight as '400' | '600' | '700')
      ? (raw.labelFontWeight as '400' | '600' | '700')
      : d.labelFontWeight,
    labelColor: safeHex(raw.labelColor, d.labelColor),
    labelAlign: validAligns.includes(raw.labelAlign as AdmissionFormTextAlign)
      ? (raw.labelAlign as AdmissionFormTextAlign)
      : d.labelAlign,
    labelLineHeight: clampNum(raw.labelLineHeight, 1.15, 1.6, d.labelLineHeight),
    valueFontFamily: validFonts.includes(raw.valueFontFamily as AdmissionFormFontFamily)
      ? (raw.valueFontFamily as AdmissionFormFontFamily)
      : d.valueFontFamily,
    valueFontSizePx: clampNum(raw.valueFontSizePx, 9.5, 14.5, d.valueFontSizePx),
    valueFontWeight: validWeights.includes(raw.valueFontWeight as '500' | '600' | '700')
      ? (raw.valueFontWeight as '500' | '600' | '700')
      : d.valueFontWeight,
    valueColor: safeHex(raw.valueColor, d.valueColor),
    valueAlign: validAligns.includes(raw.valueAlign as AdmissionFormTextAlign)
      ? (raw.valueAlign as AdmissionFormTextAlign)
      : d.valueAlign,
    valueLineHeight: clampNum(raw.valueLineHeight, 1.1, 1.5, d.valueLineHeight),
    checkboxStyle: validChecks.includes(raw.checkboxStyle as AdmissionFormCheckboxStyle)
      ? (raw.checkboxStyle as AdmissionFormCheckboxStyle)
      : d.checkboxStyle,
    headerAlign: raw.headerAlign === 'left' ? 'left' : 'center',
    logoSizePx: clampNum(raw.logoSizePx, 44, 76, d.logoSizePx),
    photoSize: raw.photoSize === 'compact' ? 'compact' : 'standard',
    signatureLayout: validSigLayouts.includes(raw.signatureLayout as AdmissionFormSignatureLayout)
      ? (raw.signatureLayout as AdmissionFormSignatureLayout)
      : d.signatureLayout,
    pageMarginMm: clampNum(raw.pageMarginMm, 6, 12, d.pageMarginMm),
    showSiblingsSection: typeof raw.showSiblingsSection === 'boolean' ? raw.showSiblingsSection : d.showSiblingsSection,
    showStipendSection: typeof raw.showStipendSection === 'boolean' ? raw.showStipendSection : d.showStipendSection,
    showFeeSection: typeof raw.showFeeSection === 'boolean' ? raw.showFeeSection : d.showFeeSection,
    showOfficeUseSection: typeof raw.showOfficeUseSection === 'boolean' ? raw.showOfficeUseSection : d.showOfficeUseSection,
  };
}

