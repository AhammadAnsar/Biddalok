import type { Permission } from '../security/permissions';

export interface CanonicalDomainSpec {
  /** Canonical domain key used across DatabaseProvider and commandBridge */
  readonly domain: string;
  /** Exact Dexie BiddalokDB table name (Browser/PWA runtime) */
  readonly dexieTable: string;
  /** Exact SQLite table name (Windows/Electron Desktop runtime) */
  readonly sqliteTable: string;
  /** Authoritative owning module/service */
  readonly owner: string;
  /** Primary key column/field name */
  readonly primaryKey: 'id' | 'key';
  /** Required permission for read operations (null = authenticated user) */
  readonly readPermission: Permission | null;
  /** Required permission for create/update mutations (null = authenticated admin/privileged) */
  readonly writePermission: Permission | null;
  /** Required permission for delete mutations (null = authenticated admin/privileged) */
  readonly deletePermission: Permission | null;
  /** Whether included in canonical .bdlk backup/restore archives */
  readonly backupIncluded: boolean;
  /** Legacy alias key accepted on backup restore if present */
  readonly legacyBackupKey?: string;
}

/**
 * Single Source of Truth for all canonical relational entity domains.
 * Every domain here has:
 * - ONE canonical owner
 * - ONE authoritative SQLite table on Desktop (Electron)
 * - ONE authoritative Dexie table on Browser/PWA
 * - Parity across CRUD, transactions, RBAC, and .bdlk backup/restore
 */
export const CANONICAL_ENTITY_DOMAINS: readonly CanonicalDomainSpec[] = [
  // Core Institutional & People
  { domain: 'students', dexieTable: 'students', sqliteTable: 'students', owner: 'useAppStore/StudentService', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'staff', dexieTable: 'staff', sqliteTable: 'staff', owner: 'useAppStore/hrService', primaryKey: 'id', readPermission: null, writePermission: 'hr:manage_staff', deletePermission: 'hr:manage_staff', backupIncluded: true },
  { domain: 'enrollments', dexieTable: 'enrollments', sqliteTable: 'enrollments', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'guardians', dexieTable: 'guardians', sqliteTable: 'guardians', owner: 'useGuardianStore', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'student_guardians', dexieTable: 'student_guardians', sqliteTable: 'student_guardians', owner: 'useGuardianStore', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'studentAttendance', dexieTable: 'studentAttendance', sqliteTable: 'studentAttendance', owner: 'useStudentAttendanceStore', primaryKey: 'id', readPermission: null, writePermission: 'view:students', deletePermission: 'students:edit', backupIncluded: true },
  { domain: 'studentDocumentVerifications', dexieTable: 'studentDocumentVerifications', sqliteTable: 'studentDocumentVerifications', owner: 'StudentDocumentVerificationPanel', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'studentIdCardRecords', dexieTable: 'studentIdCardRecords', sqliteTable: 'studentIdCardRecords', owner: 'StudentIdCard', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },

  // Canonical Academic Master Data (Single owner: relational tables on both SQLite & Dexie)
  { domain: 'academicClasses', dexieTable: 'classes', sqliteTable: 'academicClasses', owner: 'useAppStore/Academic', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'academicGroups', dexieTable: 'groups', sqliteTable: 'academicGroups', owner: 'useAppStore/Academic', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'academicSections', dexieTable: 'sections', sqliteTable: 'academicSections', owner: 'useAppStore/Academic', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'academicSessions', dexieTable: 'sessions', sqliteTable: 'academicSessions', owner: 'useAppStore/Academic', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'admissionYears', dexieTable: 'admissionYears', sqliteTable: 'admissionYears', owner: 'useAppStore/Academic', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'curriculums', dexieTable: 'curriculums', sqliteTable: 'curriculums', owner: 'useAppStore/Curriculum', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'curriculumMappings', dexieTable: 'curriculumMappings', sqliteTable: 'curriculumMappings', owner: 'useAppStore/Curriculum', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'masterSubjects', dexieTable: 'masterSubjects', sqliteTable: 'masterSubjects', owner: 'useAppStore/Curriculum', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'classTeacherAssignments', dexieTable: 'classTeacherAssignments', sqliteTable: 'classTeacherAssignments', owner: 'useAppStore/Academic', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },
  { domain: 'subjectTeacherAssignments', dexieTable: 'subjectTeacherAssignments', sqliteTable: 'subjectTeacherAssignments', owner: 'useAppStore/Academic', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'academic:manage', backupIncluded: true },

  // Examination & Testimonials
  { domain: 'examResults', dexieTable: 'examResults', sqliteTable: 'examResults', owner: 'useAppStore/Examination', primaryKey: 'id', readPermission: null, writePermission: 'examination:marks_entry', deletePermission: 'examination:marks_entry', backupIncluded: true },
  { domain: 'examRoutines', dexieTable: 'examRoutines', sqliteTable: 'examRoutines', owner: 'useAppStore/Examination', primaryKey: 'id', readPermission: null, writePermission: 'examination:seat_plan', deletePermission: 'examination:seat_plan', backupIncluded: true },
  { domain: 'examOperationRecords', dexieTable: 'examOperationRecords', sqliteTable: 'examOperationRecords', owner: 'InternalExamActivities', primaryKey: 'id', readPermission: null, writePermission: 'examination:seat_plan', deletePermission: 'examination:seat_plan', backupIncluded: true },
  { domain: 'issuedTestimonials', dexieTable: 'issuedTestimonials', sqliteTable: 'issuedTestimonials', owner: 'testimonialService', primaryKey: 'id', readPermission: null, writePermission: 'testimonial:create', deletePermission: 'testimonial:delete', backupIncluded: true },

  // Finance & Double-Entry Accounting
  { domain: 'financialTransactions', dexieTable: 'financialTransactions', sqliteTable: 'financialTransactions', owner: 'useAppStore/financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'accounts', dexieTable: 'accounts', sqliteTable: 'accounts', owner: 'financeService', primaryKey: 'id', readPermission: null, writePermission: 'finance:edit', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'fiscalPeriods', dexieTable: 'fiscalPeriods', sqliteTable: 'fiscalPeriods', owner: 'financeService', primaryKey: 'id', readPermission: null, writePermission: 'finance:edit', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'feeHeads', dexieTable: 'feeHeads', sqliteTable: 'feeHeads', owner: 'financeService', primaryKey: 'id', readPermission: null, writePermission: 'finance:edit', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'invoices', dexieTable: 'invoices', sqliteTable: 'invoices', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'invoiceLines', dexieTable: 'invoiceLines', sqliteTable: 'invoiceLines', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'receipts', dexieTable: 'receipts', sqliteTable: 'receipts', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'receiptAllocations', dexieTable: 'receiptAllocations', sqliteTable: 'receiptAllocations', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'journals', dexieTable: 'journals', sqliteTable: 'journals', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'journalLines', dexieTable: 'journalLines', sqliteTable: 'journalLines', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'concessions', dexieTable: 'concessions', sqliteTable: 'concessions', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },
  { domain: 'refunds', dexieTable: 'refunds', sqliteTable: 'refunds', owner: 'financeService', primaryKey: 'id', readPermission: 'view:finance', writePermission: 'finance:create', deletePermission: 'finance:delete', backupIncluded: true },

  // HR & Payroll
  { domain: 'employmentTerms', dexieTable: 'employmentTerms', sqliteTable: 'employmentTerms', owner: 'hrService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:manage_staff', deletePermission: 'hr:manage_staff', backupIncluded: true },
  { domain: 'staffAttendance', dexieTable: 'staffAttendance', sqliteTable: 'staffAttendance', owner: 'hrService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:attendance', deletePermission: 'hr:manage_staff', backupIncluded: true },
  { domain: 'holidays', dexieTable: 'holidays', sqliteTable: 'holidays', owner: 'hrService', primaryKey: 'id', readPermission: null, writePermission: 'hr:manage_staff', deletePermission: 'hr:manage_staff', backupIncluded: true },
  { domain: 'leaveEntitlements', dexieTable: 'leaveEntitlements', sqliteTable: 'leaveEntitlements', owner: 'hrService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:manage_staff', deletePermission: 'hr:manage_staff', backupIncluded: true },
  { domain: 'leaveRequests', dexieTable: 'leaveRequests', sqliteTable: 'leaveRequests', owner: 'hrService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:attendance', deletePermission: 'hr:manage_staff', backupIncluded: true },
  { domain: 'payPolicies', dexieTable: 'payPolicies', sqliteTable: 'payPolicies', owner: 'payrollService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:payroll', deletePermission: 'hr:payroll', backupIncluded: true },
  { domain: 'payrollRuns', dexieTable: 'payrollRuns', sqliteTable: 'payrollRuns', owner: 'payrollService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:payroll', deletePermission: 'hr:payroll', backupIncluded: true },
  { domain: 'payrollSlips', dexieTable: 'payrollSlips', sqliteTable: 'payrollSlips', owner: 'payrollService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:payroll', deletePermission: 'hr:payroll', backupIncluded: true },
  { domain: 'payrollDisbursements', dexieTable: 'payrollDisbursements', sqliteTable: 'payrollDisbursements', owner: 'payrollService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:payroll', deletePermission: 'hr:payroll', backupIncluded: true },
  { domain: 'payrollMonthlySheets', dexieTable: 'payrollMonthlySheets', sqliteTable: 'payrollMonthlySheets', owner: 'useAppStore/payrollService', primaryKey: 'id', readPermission: 'view:hr', writePermission: 'hr:payroll', deletePermission: 'hr:payroll', backupIncluded: true },

  // Follow-up & Communication
  { domain: 'followupCampaigns', dexieTable: 'followupCampaigns', sqliteTable: 'followupCampaigns', owner: 'useAppStore/Followup', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'followupTeams', dexieTable: 'followupTeams', sqliteTable: 'followupTeams', owner: 'useAppStore/Followup', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'followupAssignments', dexieTable: 'followupAssignments', sqliteTable: 'followupAssignments', owner: 'useAppStore/Followup', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'followupVisits', dexieTable: 'followupVisits', sqliteTable: 'followupVisits', owner: 'useAppStore/Followup', primaryKey: 'id', readPermission: null, writePermission: 'students:edit', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'communicationDrafts', dexieTable: 'communicationDrafts', sqliteTable: 'communicationDrafts', owner: 'Communication', primaryKey: 'id', readPermission: null, writePermission: 'communication:notice', deletePermission: 'communication:notice', backupIncluded: true },

  // Co-Curricular Activities Management (CCAM)
  { domain: 'ccaItemsMaster', dexieTable: 'ccaItemsMaster', sqliteTable: 'ccaItemsMaster', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:manage_master', deletePermission: 'cca:manage_master', backupIncluded: true },
  { domain: 'ccaClubs', dexieTable: 'ccaClubs', sqliteTable: 'ccaClubs', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:manage_clubs', deletePermission: 'cca:manage_clubs', backupIncluded: true },
  { domain: 'ccaClubMembers', dexieTable: 'ccaClubMembers', sqliteTable: 'ccaClubMembers', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:manage_clubs', deletePermission: 'cca:manage_clubs', backupIncluded: true },
  { domain: 'ccaEventsCalendar', dexieTable: 'ccaEventsCalendar', sqliteTable: 'ccaEventsCalendar', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:manage_events', deletePermission: 'cca:manage_events', backupIncluded: true },
  { domain: 'ccaCompetitionGroups', dexieTable: 'ccaCompetitionGroups', sqliteTable: 'ccaCompetitionGroups', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:manage_events', deletePermission: 'cca:manage_events', backupIncluded: true },
  { domain: 'ccaEventItems', dexieTable: 'ccaEventItems', sqliteTable: 'ccaEventItems', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:manage_events', deletePermission: 'cca:manage_events', backupIncluded: true },
  { domain: 'ccaTeamEntries', dexieTable: 'ccaTeamEntries', sqliteTable: 'ccaTeamEntries', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:register_participants', deletePermission: 'cca:register_participants', backupIncluded: true },
  { domain: 'ccaEventParticipants', dexieTable: 'ccaEventParticipants', sqliteTable: 'ccaEventParticipants', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:register_participants', deletePermission: 'cca:register_participants', backupIncluded: true },
  { domain: 'ccaJudgeScores', dexieTable: 'ccaJudgeScores', sqliteTable: 'ccaJudgeScores', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:enter_scores', deletePermission: 'cca:enter_scores', backupIncluded: true },
  { domain: 'ccaDailyAssemblyLogs', dexieTable: 'ccaDailyAssemblyLogs', sqliteTable: 'ccaDailyAssemblyLogs', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:manage_assembly', deletePermission: 'cca:manage_assembly', backupIncluded: true },
  { domain: 'ccaJerseyAssignments', dexieTable: 'ccaJerseyAssignments', sqliteTable: 'ccaJerseyAssignments', owner: 'ccaService', primaryKey: 'id', readPermission: null, writePermission: 'cca:register_participants', deletePermission: 'cca:register_participants', backupIncluded: true },

  // PMEAT HSP Stipend
  { domain: 'hspStipendApplications', dexieTable: 'hspStipendApplications', sqliteTable: 'hsp_stipend_applications', owner: 'hspStipendService', primaryKey: 'id', readPermission: null, writePermission: 'scholarships:manage', deletePermission: 'scholarships:manage', backupIncluded: true, legacyBackupKey: 'hsp_stipend_applications' },
  { domain: 'hspStipendEvidences', dexieTable: 'hspStipendEvidences', sqliteTable: 'hsp_stipend_evidences', owner: 'hspStipendService', primaryKey: 'id', readPermission: null, writePermission: 'scholarships:manage', deletePermission: 'scholarships:manage', backupIncluded: true, legacyBackupKey: 'hsp_stipend_evidences' },

  // Withdrawal & Transfer Certificates
  { domain: 'tcApplications', dexieTable: 'tcApplications', sqliteTable: 'tcApplications', owner: 'withdrawalService', primaryKey: 'id', readPermission: null, writePermission: 'withdrawal:create', deletePermission: 'withdrawal:revoke_correct', backupIncluded: true },
  { domain: 'transferCertificates', dexieTable: 'transferCertificates', sqliteTable: 'transferCertificates', owner: 'withdrawalService', primaryKey: 'id', readPermission: null, writePermission: 'withdrawal:issue', deletePermission: 'withdrawal:revoke_correct', backupIncluded: true },
  { domain: 'transferDeliveries', dexieTable: 'transferDeliveries', sqliteTable: 'transferDeliveries', owner: 'withdrawalService', primaryKey: 'id', readPermission: null, writePermission: 'withdrawal:deliver', deletePermission: 'withdrawal:revoke_correct', backupIncluded: true },
  { domain: 'documentSequences', dexieTable: 'documentSequences', sqliteTable: 'documentSequences', owner: 'withdrawalService', primaryKey: 'id', readPermission: null, writePermission: 'withdrawal:create', deletePermission: 'institution:edit_settings', backupIncluded: true },

  // Activated Institutional Operations (Promotion, Transfer, Discipline, Alumni, Hostel)
  { domain: 'promotionBatches', dexieTable: 'promotionBatches', sqliteTable: 'promotionBatches', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'students:promote', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'internalTransfers', dexieTable: 'internalTransfers', sqliteTable: 'internalTransfers', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'students:transfer', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'disciplineRecords', dexieTable: 'disciplineRecords', sqliteTable: 'disciplineRecords', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'students:discipline', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'alumniRecords', dexieTable: 'alumniRecords', sqliteTable: 'alumniRecords', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'students:alumni', deletePermission: 'students:delete', backupIncluded: true },
  { domain: 'hostelBuildings', dexieTable: 'hostelBuildings', sqliteTable: 'hostelBuildings', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'institution:hostel', deletePermission: 'institution:hostel', backupIncluded: true },
  { domain: 'hostelRooms', dexieTable: 'hostelRooms', sqliteTable: 'hostelRooms', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'institution:hostel', deletePermission: 'institution:hostel', backupIncluded: true },
  { domain: 'hostelAllocations', dexieTable: 'hostelAllocations', sqliteTable: 'hostelAllocations', owner: 'institutionalOperationsService', primaryKey: 'id', readPermission: null, writePermission: 'institution:hostel', deletePermission: 'institution:hostel', backupIncluded: true },

  // Education Policy & Master Activations
  { domain: 'policyRegulations', dexieTable: 'policyRegulations', sqliteTable: 'policy_regulations', owner: 'masterActivationService', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'institutionProfileMaster', dexieTable: 'institutionProfileMaster', sqliteTable: 'institution_profile_master', owner: 'masterActivationService', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'designationMaster', dexieTable: 'designationMaster', sqliteTable: 'designation_master', owner: 'masterActivationService', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'designationSubjectMappings', dexieTable: 'designationSubjectMappings', sqliteTable: 'designation_subject_mappings', owner: 'masterActivationService', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'institutionDesignationActivations', dexieTable: 'institutionDesignationActivations', sqliteTable: 'institution_designation_activations', owner: 'masterActivationService', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'institutionSubjectActivations', dexieTable: 'institutionSubjectActivations', sqliteTable: 'institution_subject_activations', owner: 'masterActivationService', primaryKey: 'id', readPermission: null, writePermission: 'academic:manage', deletePermission: 'institution:edit_settings', backupIncluded: true },

  // Universal Admission Studio (Single-owner canonical relational tables)
  { domain: 'admissionCampaigns', dexieTable: 'admissionCampaigns', sqliteTable: 'admissionCampaigns', owner: 'admissionService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:manage_campaign', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionSeatPools', dexieTable: 'admissionSeatPools', sqliteTable: 'admissionSeatPools', owner: 'admissionService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:manage_campaign', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionApplicants', dexieTable: 'admissionApplicants', sqliteTable: 'admissionApplicants', owner: 'admissionService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:application_write', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionApplications', dexieTable: 'admissionApplications', sqliteTable: 'admissionApplications', owner: 'admissionService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:application_write', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionDocumentChecks', dexieTable: 'admissionDocumentChecks', sqliteTable: 'admissionDocumentChecks', owner: 'admissionService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:application_write', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionTestPlans', dexieTable: 'admissionTestPlans', sqliteTable: 'admissionTestPlans', owner: 'admissionTestService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:exam_manage', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionTestEntries', dexieTable: 'admissionTestEntries', sqliteTable: 'admissionTestEntries', owner: 'admissionTestService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:marks_entry', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionSelectionRuns', dexieTable: 'admissionSelectionRuns', sqliteTable: 'admissionSelectionRuns', owner: 'admissionSelectionService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:approve_results', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionOffers', dexieTable: 'admissionOffers', sqliteTable: 'admissionOffers', owner: 'admissionEnrollmentService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:approve_results', deletePermission: 'admission:manage_campaign', backupIncluded: true },
  { domain: 'admissionConversions', dexieTable: 'admissionConversions', sqliteTable: 'admissionConversions', owner: 'admissionEnrollmentService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:finalize', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'admissionAuditLogs', dexieTable: 'admissionAuditLogs', sqliteTable: 'admissionAuditLogs', owner: 'admissionService', primaryKey: 'id', readPermission: 'admission:view', writePermission: 'admission:application_write', deletePermission: 'institution:edit_settings', backupIncluded: true },

  // Attendance Studio (Biometric Devices, Mappings, Raw Events, Shifts & Audited Corrections)
  { domain: 'attendanceDevices', dexieTable: 'attendanceDevices', sqliteTable: 'attendanceDevices', owner: 'attendanceStudioService', primaryKey: 'id', readPermission: 'view:attendance', writePermission: 'attendance:devices', deletePermission: 'attendance:devices', backupIncluded: true },
  { domain: 'attendanceDeviceUsers', dexieTable: 'attendanceDeviceUsers', sqliteTable: 'attendanceDeviceUsers', owner: 'attendanceStudioService', primaryKey: 'id', readPermission: 'view:attendance', writePermission: 'attendance:devices', deletePermission: 'attendance:devices', backupIncluded: true },
  { domain: 'attendanceRawEvents', dexieTable: 'attendanceRawEvents', sqliteTable: 'attendanceRawEvents', owner: 'attendanceStudioService', primaryKey: 'id', readPermission: 'view:attendance', writePermission: 'attendance:manage', deletePermission: 'attendance:devices', backupIncluded: true },
  { domain: 'attendanceShifts', dexieTable: 'attendanceShifts', sqliteTable: 'attendanceShifts', owner: 'attendanceStudioService', primaryKey: 'id', readPermission: 'view:attendance', writePermission: 'attendance:devices', deletePermission: 'attendance:devices', backupIncluded: true },
  { domain: 'attendanceCorrectionLogs', dexieTable: 'attendanceCorrectionLogs', sqliteTable: 'attendanceCorrectionLogs', owner: 'attendanceStudioService', primaryKey: 'id', readPermission: 'view:attendance', writePermission: 'attendance:correct', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'faceTemplates', dexieTable: 'faceTemplates', sqliteTable: 'faceTemplates', owner: 'faceEnrollmentService', primaryKey: 'id', readPermission: 'view:attendance', writePermission: 'attendance:manage', deletePermission: 'attendance:devices', backupIncluded: false },
  { domain: 'faceConsentLogs', dexieTable: 'faceConsentLogs', sqliteTable: 'faceConsentLogs', owner: 'faceEnrollmentService', primaryKey: 'id', readPermission: 'view:attendance', writePermission: 'attendance:manage', deletePermission: 'institution:edit_settings', backupIncluded: true },

  // Operational Integrity & Queues
  { domain: 'quarantineRecords', dexieTable: 'quarantineRecords', sqliteTable: 'quarantineRecords', owner: 'quarantineStore', primaryKey: 'id', readPermission: 'institution:edit_settings', writePermission: 'institution:edit_settings', deletePermission: 'institution:edit_settings', backupIncluded: true },
  { domain: 'syncQueue', dexieTable: 'syncQueue', sqliteTable: 'syncQueue', owner: 'SyncService', primaryKey: 'id', readPermission: null, writePermission: null, deletePermission: null, backupIncluded: false },
  { domain: 'messageQueue', dexieTable: 'messageQueue', sqliteTable: 'messageQueue', owner: 'messagingAdapter', primaryKey: 'id', readPermission: null, writePermission: null, deletePermission: null, backupIncluded: false },
] as const;

export const CANONICAL_DOMAIN_MAP: ReadonlyMap<string, CanonicalDomainSpec> = new Map(
  CANONICAL_ENTITY_DOMAINS.map((spec) => [spec.domain, spec])
);

/** Resolve any canonical domain or legacy Dexie table alias (e.g. 'classes' -> 'academicClasses') */
export const DEXIE_TABLE_TO_CANONICAL_DOMAIN: ReadonlyMap<string, CanonicalDomainSpec> = new Map(
  CANONICAL_ENTITY_DOMAINS.flatMap((spec) => [
    [spec.domain, spec] as const,
    [spec.dexieTable, spec] as const,
    [spec.sqliteTable, spec] as const,
  ])
);

export function resolveCanonicalDomainSpec(domainOrTable: string): CanonicalDomainSpec | undefined {
  return CANONICAL_DOMAIN_MAP.get(domainOrTable) || DEXIE_TABLE_TO_CANONICAL_DOMAIN.get(domainOrTable);
}

/**
 * Legacy-compatible flat domain registry list (preserves all historical backup/export keys).
 * NOTE: `students_v2` is a retired legacy migration staging table and is NOT a competing student master.
 */
export const DOMAIN_REGISTRY = [
  'studentIdCardSettings',
  'staffIdCardSettings',
  'rooms',
  'documents',
  'students_v2',
  'enrollments',
  'guardians',
  'student_guardians',
  'admission_events',
  'students',
  'staff',
  'academicClasses',
  'academicSections',
  'academicGroups',
  'academicSessions',
  'admissionYears',
  'examResults',
  'issuedTestimonials',
  'financialTransactions',
  'accounts',
  'fiscalPeriods',
  'feeHeads',
  'invoices',
  'invoiceLines',
  'receipts',
  'receiptAllocations',
  'journals',
  'journalLines',
  'concessions',
  'refunds',
  'followupCampaigns',
  'followupTeams',
  'followupAssignments',
  'followupVisits',
  'studentAttendance',
  'staffAttendance',
  'employmentTerms',
  'holidays',
  'leaveEntitlements',
  'leaveRequests',
  'payrollDisbursements',
  'payrollSlips',
  'payrollRuns',
  'payPolicies',
  'curriculums',
  'curriculumMappings',
  'masterSubjects',
  'examRoutines',
  'classTeacherAssignments',
  'subjectTeacherAssignments',
  'payrollMonthlySheets',
  'communicationDrafts',
  'quarantineRecords',
  'scholarships',
  'hspStipends',
  'otherScholarships',
  'hspStipendApplications',
  'hspStipendEvidences',
  'managingCommitteesList',
  'subCommittees',
  'committeeMemberRoles',
  'committeeSettings',
  'examTerms',
  'subjects',
  'gradingRules',
  'examineeSelections',
  'examDailyAttendances',
  'admitCardSettings',
  'learnedLocations',
  'savedProfessions',
  'savedInstitutions',
  'savedBoards',
  'masterGenders',
  'masterReligions',
  'masterBloodGroups',
  'masterNationalities',
  'masterMaritalStatuses',
  'masterDisabilities',
  'masterProfessions',
  'masterRelations',
  'masterInstitutions',
  'masterBoards',
  'masterFacilities',
  'masterPublicExams',
  'masterCommitteeTypes',
  'masterBankPayments',
  'masterParas',
  'masterHouseNames',
  'masterBanks',
  'staffDesignations',
  'staffSubjects',
  'shifts',
  'ccaItemsMaster',
  'ccaClubs',
  'ccaClubMembers',
  'ccaEventsCalendar',
  'ccaCompetitionGroups',
  'ccaEventItems',
  'ccaTeamEntries',
  'ccaEventParticipants',
  'ccaJudgeScores',
  'ccaDailyAssemblyLogs',
  'ccaJerseyAssignments',
  'tcApplications',
  'transferCertificates',
  'transferDeliveries',
  'documentSequences',
  'promotionBatches',
  'internalTransfers',
  'disciplineRecords',
  'alumniRecords',
  'hostelBuildings',
  'hostelRooms',
  'hostelAllocations',
  'examOperationRecords',
  'policyRegulations',
  'institutionProfileMaster',
  'designationMaster',
  'designationSubjectMappings',
  'institutionDesignationActivations',
  'institutionSubjectActivations',
  'studentDocumentVerifications',
  'studentIdCardRecords',
  'admissionCampaigns',
  'admissionSeatPools',
  'admissionApplicants',
  'admissionApplications',
  'admissionDocumentChecks',
  'admissionTestPlans',
  'admissionTestEntries',
  'admissionSelectionRuns',
  'admissionOffers',
  'admissionConversions',
  'admissionAuditLogs',
  'attendanceDevices',
  'attendanceDeviceUsers',
  'attendanceRawEvents',
  'attendanceShifts',
  'attendanceCorrectionLogs',
  'attendanceStudioSettings',
] as const;

export type DomainName = typeof DOMAIN_REGISTRY[number];

export const SYSTEM_DOMAINS = [
  'auth_users',
  'auth_sessions',
  'audit_logs',
  'system_settings',
  'schema_version',
] as const;
