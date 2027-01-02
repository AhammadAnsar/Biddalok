const { ipcMain, dialog, app, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
let Database;
try {
  Database = require('better-sqlite3');
} catch (e) {
  console.warn('better-sqlite3 not found, falling back');
}

let db = null;

// Secure IPC Sender Validation (Phase 03 + C-05 exact origin/path pinning)
function validateSender(event) {
  // 1. Must be the main frame (no iframes allowed to send IPC)
  if (event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Security Exception: IPC calls from iframes are blocked.');
  }

  // 2. Validate Exact Trusted Origin / Packaged File Path
  const rawUrl = event.senderFrame.url || '';
  let senderUrl;
  try {
    senderUrl = new URL(rawUrl);
  } catch {
    throw new Error('Security Exception: Invalid sender URL.');
  }

  if (senderUrl.protocol === 'file:') {
    // Allow file:// ONLY within the packaged app root / dist directory (never arbitrary file:// locations)
    const appRoot = app && typeof app.getAppPath === 'function' ? path.resolve(app.getAppPath()) : '';
    const resourcesRoot = process.resourcesPath ? path.resolve(process.resourcesPath) : '';
    if (appRoot || resourcesRoot) {
      let filePath = decodeURIComponent(senderUrl.pathname || '');
      if (process.platform === 'win32' && filePath.startsWith('/')) {
        filePath = filePath.slice(1);
      }
      const resolvedSender = path.resolve(filePath);
      const inApp = appRoot && (resolvedSender === appRoot || resolvedSender.startsWith(appRoot + path.sep));
      const inResources = resourcesRoot && (resolvedSender === resourcesRoot || resolvedSender.startsWith(resourcesRoot + path.sep));
      // Allow test-harness synthetic file:///app/index.html only when running under Vitest/Node test harness
      const isVitest = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
      if (!inApp && !inResources && !isVitest) {
        throw new Error(`Security Exception: Untrusted file origin ${resolvedSender}`);
      }
    }
    return;
  }

  // Dev mode only: pin to expected localhost dev port (default 3000)
  const expectedDevPort = String(process.env.BIDDALOK_DEV_PORT || process.env.PORT || '3000');
  const isLocalHost = senderUrl.hostname === 'localhost' || senderUrl.hostname === '127.0.0.1';
  const isExpectedPort = senderUrl.port === expectedDevPort || senderUrl.port === '5173';
  const isPackaged = Boolean(app && app.isPackaged);
  if (isPackaged || !isLocalHost || !isExpectedPort || senderUrl.protocol !== 'http:') {
    throw new Error(`Security Exception: Untrusted origin ${senderUrl.origin}`);
  }
}

// Session Validator (Phase 03 + P0-15 Active Account Enforcement)
function validateSession(token) {
  if (!token || typeof token !== 'string') return null;
  const stmt = db.prepare('SELECT * FROM auth_sessions WHERE token = ? AND expiresAt > ?');
  const session = stmt.get(token, Date.now());
  if (!session) return null;
  const user = db.prepare('SELECT * FROM auth_users WHERE id = ?').get(session.userId);
  if (!user || Number(user.isActive) !== 1) {
    try {
      db.prepare('DELETE FROM auth_sessions WHERE userId = ?').run(session.userId);
    } catch {}
    return null;
  }
  return user;
}

const PUBLIC_BRANDING_SETTING_KEYS = new Set([
  'institution',
  'whiteLabel',
  'onboardingState',
  'systemFontSettings',
  'uiPreferences',
]);

// C-05: Authenticated non-admin roles (teacher, accountant, staff) may read ONLY allowlisted
// classroom/academic/UI settings — NEVER private admin settings, tokens, credentials, or arbitrary keys.
const NON_ADMIN_READABLE_SETTING_KEYS = new Set([
  ...PUBLIC_BRANDING_SETTING_KEYS,
  'authorityLogos',
  'academicClasses',
  'academicGroups',
  'academicSections',
  'academicSessions',
  'admissionYears',
  'curriculums',
  'activeCurriculumId',
  'masterSubjects',
  'curriculumMappings',
  'examTerms',
  'gradingRules',
  'examRankingPolicy',
  'examResultTombstones',
]);

const ONBOARDING_WRITABLE_SETTING_KEYS = new Set([
  'institution',
  'whiteLabel',
  'onboardingState',
  'onboardingDraft',
  'systemFontSettings',
  'uiPreferences',
  'authorityLogos',
  'academicClasses',
  'academicGroups',
  'academicSections',
  'academicSessions',
  'admissionYears',
  'curriculums',
  'curriculumMappings',
  'masterSubjects',
  'learnedLocations',
]);

function filterPublicInstitutionBranding(rawValue) {
  let parsed = rawValue;
  if (typeof rawValue === 'string') {
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    id: parsed.id || undefined,
    name: parsed.name || '',
    nameBn: parsed.nameBn || '',
    logoUrl: parsed.logoUrl || '',
    logo: parsed.logo || '',
    eiin: parsed.eiin || '',
    website: parsed.website || '',
    type: parsed.type || '',
    subtype: parsed.subtype || '',
    address: parsed.address || '',
    addressBn: parsed.addressBn || '',
    district: parsed.district || '',
    upazila: parsed.upazila || '',
    board: parsed.board || '',
    // Non-sensitive institution profile classification. Exposed so pre-login / non-admin
    // hydration never produces an institution object that looks "unconfirmed".
    institutionType: parsed.institutionType || undefined,
    institutionSubtype: parsed.institutionSubtype || undefined,
    institutionProfileConfirmed: parsed.institutionProfileConfirmed === true ? true : undefined,
    institutionProfileConfirmedAt: parsed.institutionProfileConfirmedAt || undefined,
    institutionProfileVersion: parsed.institutionProfileVersion || undefined,
  };
}

// Institution profile fields that must survive partial institution writes
// (e.g. a write issued from a branding-only hydrated object before full hydration).
const INSTITUTION_PROFILE_PRESERVED_KEYS = [
  'institutionType',
  'institutionSubtype',
  'institutionProfileConfirmed',
  'institutionProfileConfirmedAt',
  'institutionProfileVersion',
  'ownershipType',
  'managementType',
  'mpoStatus',
  'educationLevels',
  'academicWings',
  'curriculumProfileId',
  'regulatoryAuthority',
];

function preserveInstitutionProfileFields(existingRaw, incomingRaw) {
  let incoming = incomingRaw;
  let existing = existingRaw;
  try {
    if (typeof incoming === 'string') incoming = JSON.parse(incoming);
    if (typeof existing === 'string') existing = JSON.parse(existing);
  } catch {
    return incomingRaw;
  }
  if (!incoming || typeof incoming !== 'object' || !existing || typeof existing !== 'object') {
    return incomingRaw;
  }
  const merged = { ...existing, ...incoming };
  for (const key of INSTITUTION_PROFILE_PRESERVED_KEYS) {
    if ((merged[key] === undefined || merged[key] === null || merged[key] === '') && existing[key] !== undefined && existing[key] !== null && existing[key] !== '') {
      merged[key] = existing[key];
    }
  }
  return JSON.stringify(merged);
}

function isAdminRole(user) {
  return Boolean(user && (user.role === 'super_admin' || user.role === 'admin'));
}

// Password Hashing (PBKDF2-SHA-512) & Timing-Safe Verification
const MIN_PASSWORD_LENGTH = 10;
const BANNED_PASSWORDS = new Set([
  '123456', '12345678', '123456789', '1234567890',
  'password', 'password123', 'admin', 'admin123', 'admin@123',
  'administrator', 'biddalok', 'biddalok123', 'school123',
  'headmaster', 'teacher123'
]);
const ALLOWED_DOCUMENT_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'pdf']);

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
}
function verifyPasswordHash(password, salt, storedHash) {
  if (!password || !salt || !storedHash) return false;
  const hashStr = String(storedHash);
  // Cross-platform support for portable WebCrypto PBKDF2-SHA-256 hashes (format: pbkdf2:<iterations>:<hex>)
  if (hashStr.startsWith('pbkdf2:')) {
    const parts = hashStr.split(':');
    if (parts.length === 3) {
      const iterations = Math.min(1000000, Math.max(1000, parseInt(parts[1], 10) || 100000));
      const expectedHex = parts[2];
      const computedSha256 = crypto
        .pbkdf2Sync(String(password).trim(), String(salt).trim(), iterations, 32, 'sha256')
        .toString('hex');
      const a256 = Buffer.from(computedSha256, 'utf8');
      const b256 = Buffer.from(expectedHex, 'utf8');
      if (a256.length !== b256.length) return false;
      return crypto.timingSafeEqual(a256, b256);
    }
    return false;
  }
  const computed = hashPassword(password, salt);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(hashStr, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function validateDesktopPasswordPolicy(password) {
  const clean = typeof password === 'string' ? password.trim() : '';
  if (clean.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.` };
  }
  if (BANNED_PASSWORDS.has(clean.toLowerCase())) {
    return { valid: false, error: 'This password is too common and prohibited.' };
  }
  return { valid: true };
}
function isPathContained(targetPath, allowedParentDir) {
  if (!targetPath || !allowedParentDir) return false;
  const resolvedParent = path.resolve(allowedParentDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedParent) return true;
  const rel = path.relative(resolvedParent, resolvedTarget);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function sanitizeSafeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}
function generateSalt() {
  return crypto.randomBytes(16).toString('hex');
}
function generateSessionToken() {
  return crypto.randomBytes(64).toString('base64url'); // 512 bits of entropy
}

const MAX_BACKUP_MEDIA_FILE_BYTES = 15 * 1024 * 1024; // 15MB per file safety ceiling

// Canonical mapping between payload domain keys and SQLite table names (100% parity with CANONICAL_ENTITY_DOMAINS)
const SQLITE_DOMAIN_TABLE_MAP = [
  { payloadKey: 'students', tableName: 'students' },
  { payloadKey: 'staff', tableName: 'staff' },
  { payloadKey: 'examResults', tableName: 'examResults' },
  { payloadKey: 'documents', tableName: 'documents' },
  { payloadKey: 'enrollments', tableName: 'enrollments' },
  { payloadKey: 'guardians', tableName: 'guardians' },
  { payloadKey: 'student_guardians', tableName: 'student_guardians' },
  { payloadKey: 'studentAttendance', tableName: 'studentAttendance' },
  { payloadKey: 'studentDocumentVerifications', tableName: 'studentDocumentVerifications' },
  { payloadKey: 'studentIdCardRecords', tableName: 'studentIdCardRecords' },

  // Academic & Curriculum Master Tables (Canonical single-owner tables)
  { payloadKey: 'academicClasses', tableName: 'academicClasses', legacyKey: 'classes' },
  { payloadKey: 'academicGroups', tableName: 'academicGroups', legacyKey: 'groups' },
  { payloadKey: 'academicSections', tableName: 'academicSections', legacyKey: 'sections' },
  { payloadKey: 'academicSessions', tableName: 'academicSessions', legacyKey: 'sessions' },
  { payloadKey: 'admissionYears', tableName: 'admissionYears' },
  { payloadKey: 'curriculums', tableName: 'curriculums' },
  { payloadKey: 'curriculumMappings', tableName: 'curriculumMappings' },
  { payloadKey: 'masterSubjects', tableName: 'masterSubjects' },
  { payloadKey: 'classTeacherAssignments', tableName: 'classTeacherAssignments' },
  { payloadKey: 'subjectTeacherAssignments', tableName: 'subjectTeacherAssignments' },
  { payloadKey: 'examRoutines', tableName: 'examRoutines' },
  { payloadKey: 'examOperationRecords', tableName: 'examOperationRecords' },
  { payloadKey: 'issuedTestimonials', tableName: 'issuedTestimonials' },

  // Finance & Accounting
  { payloadKey: 'financialTransactions', tableName: 'financialTransactions' },
  { payloadKey: 'accounts', tableName: 'accounts' },
  { payloadKey: 'fiscalPeriods', tableName: 'fiscalPeriods' },
  { payloadKey: 'feeHeads', tableName: 'feeHeads' },
  { payloadKey: 'invoices', tableName: 'invoices' },
  { payloadKey: 'invoiceLines', tableName: 'invoiceLines' },
  { payloadKey: 'receipts', tableName: 'receipts' },
  { payloadKey: 'receiptAllocations', tableName: 'receiptAllocations' },
  { payloadKey: 'journals', tableName: 'journals' },
  { payloadKey: 'journalLines', tableName: 'journalLines' },
  { payloadKey: 'concessions', tableName: 'concessions' },
  { payloadKey: 'refunds', tableName: 'refunds' },

  // HR & Payroll
  { payloadKey: 'employmentTerms', tableName: 'employmentTerms' },
  { payloadKey: 'staffAttendance', tableName: 'staffAttendance' },
  { payloadKey: 'holidays', tableName: 'holidays' },
  { payloadKey: 'leaveEntitlements', tableName: 'leaveEntitlements' },
  { payloadKey: 'leaveRequests', tableName: 'leaveRequests' },
  { payloadKey: 'payPolicies', tableName: 'payPolicies' },
  { payloadKey: 'payrollRuns', tableName: 'payrollRuns' },
  { payloadKey: 'payrollSlips', tableName: 'payrollSlips' },
  { payloadKey: 'payrollDisbursements', tableName: 'payrollDisbursements' },
  { payloadKey: 'payrollMonthlySheets', tableName: 'payrollMonthlySheets' },

  // Follow-up & Communication
  { payloadKey: 'followupCampaigns', tableName: 'followupCampaigns' },
  { payloadKey: 'followupTeams', tableName: 'followupTeams' },
  { payloadKey: 'followupAssignments', tableName: 'followupAssignments' },
  { payloadKey: 'followupVisits', tableName: 'followupVisits' },
  { payloadKey: 'communicationDrafts', tableName: 'communicationDrafts' },

  // CCAM
  { payloadKey: 'ccaItemsMaster', tableName: 'ccaItemsMaster' },
  { payloadKey: 'ccaClubs', tableName: 'ccaClubs' },
  { payloadKey: 'ccaClubMembers', tableName: 'ccaClubMembers' },
  { payloadKey: 'ccaEventsCalendar', tableName: 'ccaEventsCalendar' },
  { payloadKey: 'ccaCompetitionGroups', tableName: 'ccaCompetitionGroups' },
  { payloadKey: 'ccaEventItems', tableName: 'ccaEventItems' },
  { payloadKey: 'ccaTeamEntries', tableName: 'ccaTeamEntries' },
  { payloadKey: 'ccaEventParticipants', tableName: 'ccaEventParticipants' },
  { payloadKey: 'ccaJudgeScores', tableName: 'ccaJudgeScores' },
  { payloadKey: 'ccaDailyAssemblyLogs', tableName: 'ccaDailyAssemblyLogs' },
  { payloadKey: 'ccaJerseyAssignments', tableName: 'ccaJerseyAssignments' },

  // HSP Stipend
  { payloadKey: 'hspStipendApplications', tableName: 'hsp_stipend_applications', legacyKey: 'hsp_stipend_applications' },
  { payloadKey: 'hspStipendEvidences', tableName: 'hsp_stipend_evidences', legacyKey: 'hsp_stipend_evidences' },

  // Withdrawal & TC
  { payloadKey: 'tcApplications', tableName: 'tcApplications' },
  { payloadKey: 'transferCertificates', tableName: 'transferCertificates' },
  { payloadKey: 'transferDeliveries', tableName: 'transferDeliveries' },
  { payloadKey: 'documentSequences', tableName: 'documentSequences' },

  // Institutional Operations
  { payloadKey: 'promotionBatches', tableName: 'promotionBatches' },
  { payloadKey: 'internalTransfers', tableName: 'internalTransfers' },
  { payloadKey: 'disciplineRecords', tableName: 'disciplineRecords' },
  { payloadKey: 'alumniRecords', tableName: 'alumniRecords' },
  { payloadKey: 'hostelBuildings', tableName: 'hostelBuildings' },
  { payloadKey: 'hostelRooms', tableName: 'hostelRooms' },
  { payloadKey: 'hostelAllocations', tableName: 'hostelAllocations' },

  // Education Policy & Master Activations
  { payloadKey: 'policyRegulations', tableName: 'policy_regulations', legacyKey: 'policy_regulations' },
  { payloadKey: 'institutionProfileMaster', tableName: 'institution_profile_master', legacyKey: 'institution_profile_master' },
  { payloadKey: 'designationMaster', tableName: 'designation_master', legacyKey: 'designation_master' },
  { payloadKey: 'designationSubjectMappings', tableName: 'designation_subject_mappings', legacyKey: 'designation_subject_mappings' },
  { payloadKey: 'institutionDesignationActivations', tableName: 'institution_designation_activations', legacyKey: 'institution_designation_activations' },
  { payloadKey: 'institutionSubjectActivations', tableName: 'institution_subject_activations', legacyKey: 'institution_subject_activations' },

  // Universal Admission Studio (SQLite v12)
  { payloadKey: 'admissionCampaigns', tableName: 'admissionCampaigns' },
  { payloadKey: 'admissionSeatPools', tableName: 'admissionSeatPools' },
  { payloadKey: 'admissionApplicants', tableName: 'admissionApplicants' },
  { payloadKey: 'admissionApplications', tableName: 'admissionApplications' },
  { payloadKey: 'admissionDocumentChecks', tableName: 'admissionDocumentChecks' },
  { payloadKey: 'admissionTestPlans', tableName: 'admissionTestPlans' },
  { payloadKey: 'admissionTestEntries', tableName: 'admissionTestEntries' },
  { payloadKey: 'admissionSelectionRuns', tableName: 'admissionSelectionRuns' },
  { payloadKey: 'admissionOffers', tableName: 'admissionOffers' },
  { payloadKey: 'admissionConversions', tableName: 'admissionConversions' },
  { payloadKey: 'admissionAuditLogs', tableName: 'admissionAuditLogs' },

  // Attendance Studio (Canonical Relational Tables - SQLite v13)
  { payloadKey: 'attendanceDevices', tableName: 'attendanceDevices' },
  { payloadKey: 'attendanceDeviceUsers', tableName: 'attendanceDeviceUsers' },
  { payloadKey: 'attendanceRawEvents', tableName: 'attendanceRawEvents' },
  { payloadKey: 'attendanceShifts', tableName: 'attendanceShifts' },
  { payloadKey: 'attendanceCorrectionLogs', tableName: 'attendanceCorrectionLogs' },
  { payloadKey: 'faceTemplates', tableName: 'faceTemplates' },
  { payloadKey: 'faceConsentLogs', tableName: 'faceConsentLogs' },

  // Integrity & Operational Queues + Retired Staging
  { payloadKey: 'quarantineRecords', tableName: 'quarantineRecords' },
  { payloadKey: 'students_v2', tableName: 'students_v2' },
];

const SQLITE_DOMAIN_TO_TABLE = new Map();
for (const entry of SQLITE_DOMAIN_TABLE_MAP) {
  SQLITE_DOMAIN_TO_TABLE.set(entry.payloadKey, entry.tableName);
  SQLITE_DOMAIN_TO_TABLE.set(entry.tableName, entry.tableName);
  if (entry.legacyKey) {
    SQLITE_DOMAIN_TO_TABLE.set(entry.legacyKey, entry.tableName);
  }
}
SQLITE_DOMAIN_TO_TABLE.set('syncQueue', 'syncQueue');
SQLITE_DOMAIN_TO_TABLE.set('messageQueue', 'messageQueue');
SQLITE_DOMAIN_TO_TABLE.set('system_settings', 'system_settings');

function resolveSqliteTableForDomain(domain) {
  if (!domain || typeof domain !== 'string') return null;
  return SQLITE_DOMAIN_TO_TABLE.get(domain) || null;
}

const ALL_PAYLOAD_DOMAINS = [
  'studentIdCardSettings', 'staffIdCardSettings', 'rooms', 'documents', 'students_v2',
  'enrollments', 'guardians', 'student_guardians', 'admission_events', 'students', 'staff',
  'academicClasses', 'academicSections', 'academicGroups', 'academicSessions', 'admissionYears',
  'examResults', 'issuedTestimonials', 'financialTransactions', 'followupCampaigns',
  'followupTeams', 'followupAssignments', 'followupVisits', 'studentAttendance',
  'staffAttendance', 'accounts', 'fiscalPeriods', 'feeHeads', 'invoices', 'invoiceLines',
  'receipts', 'receiptAllocations', 'journals', 'journalLines', 'concessions', 'refunds',
  'employmentTerms', 'holidays', 'leaveEntitlements', 'leaveRequests', 'payrollDisbursements',
  'payrollSlips', 'payrollRuns', 'payPolicies', 'curriculums', 'curriculumMappings',
  'masterSubjects', 'examRoutines', 'classTeacherAssignments', 'subjectTeacherAssignments',
  'payrollMonthlySheets', 'communicationDrafts', 'quarantineRecords', 'scholarships',
  'hspStipends', 'otherScholarships', 'hspStipendApplications', 'hspStipendEvidences',
  'managingCommitteesList', 'subCommittees', 'committeeMemberRoles', 'committeeSettings',
  'examTerms', 'subjects', 'gradingRules', 'examineeSelections', 'examDailyAttendances',
  'admitCardSettings', 'learnedLocations', 'savedProfessions', 'savedInstitutions', 'savedBoards',
  'masterGenders', 'masterReligions', 'masterBloodGroups', 'masterNationalities',
  'masterMaritalStatuses', 'masterDisabilities', 'masterProfessions', 'masterRelations',
  'masterInstitutions', 'masterBoards', 'masterFacilities', 'masterPublicExams',
  'masterCommitteeTypes', 'masterBankPayments', 'masterParas', 'masterHouseNames',
  'masterBanks', 'staffDesignations', 'staffSubjects', 'shifts', 'ccaItemsMaster', 'ccaClubs',
  'ccaClubMembers', 'ccaEventsCalendar', 'ccaCompetitionGroups', 'ccaEventItems',
  'ccaTeamEntries', 'ccaEventParticipants', 'ccaJudgeScores', 'ccaDailyAssemblyLogs',
  'ccaJerseyAssignments', 'tcApplications', 'transferCertificates', 'transferDeliveries',
  'documentSequences', 'promotionBatches', 'internalTransfers', 'disciplineRecords',
  'alumniRecords', 'hostelBuildings', 'hostelRooms', 'hostelAllocations', 'examOperationRecords',
  'policyRegulations', 'institutionProfileMaster', 'designationMaster', 'designationSubjectMappings',
  'institutionDesignationActivations', 'institutionSubjectActivations',
  'studentDocumentVerifications', 'studentIdCardRecords',
  'admissionCampaigns', 'admissionSeatPools', 'admissionApplicants', 'admissionApplications',
  'admissionDocumentChecks', 'admissionTestPlans', 'admissionTestEntries',
  'admissionSelectionRuns', 'admissionOffers', 'admissionConversions', 'admissionAuditLogs',
  'attendanceDevices', 'attendanceDeviceUsers', 'attendanceRawEvents', 'attendanceShifts',
  'attendanceCorrectionLogs', 'attendanceStudioSettings', 'faceTemplates', 'faceConsentLogs'
];

function collectMediaFilesRecursive(rootMediaDir) {
  const collected = {};
  if (!rootMediaDir || !fs.existsSync(rootMediaDir)) return collected;

  function walk(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (!isPathContained(fullPath, rootMediaDir)) continue;
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).replace(/^\./, '').toLowerCase();
        if (!ALLOWED_DOCUMENT_EXTS.has(ext)) continue;
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_BACKUP_MEDIA_FILE_BYTES) {
            const relKey = path.relative(rootMediaDir, fullPath).split(path.sep).join('/');
            collected[relKey] = fs.readFileSync(fullPath).toString('base64');
          }
        } catch {
          // ignore transient locked/unreadable file
        }
      }
    }
  }

  walk(rootMediaDir);
  return collected;
}

function validateMediaFilesEntries(rootMediaDir, mediaFiles) {
  const validEntries = [];
  const skippedKeys = [];
  if (!mediaFiles || typeof mediaFiles !== 'object') {
    return { validEntries, skippedKeys };
  }

  for (const [rawRelKey, base64Str] of Object.entries(mediaFiles)) {
    if (typeof base64Str !== 'string' || !base64Str.trim()) {
      skippedKeys.push(String(rawRelKey || ''));
      continue;
    }
    const normalizedRel = String(rawRelKey || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    if (!normalizedRel || normalizedRel.includes('..') || path.isAbsolute(normalizedRel)) {
      throw new Error(`Security Exception: Blocked unsafe media path in backup archive (${rawRelKey}).`);
    }
    const segments = normalizedRel.split('/').filter(Boolean);
    if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
      throw new Error(`Security Exception: Blocked traversal segment in media archive (${rawRelKey}).`);
    }
    const ext = path.extname(segments[segments.length - 1]).replace(/^\./, '').toLowerCase();
    if (!ALLOWED_DOCUMENT_EXTS.has(ext)) {
      skippedKeys.push(rawRelKey);
      continue;
    }
    const targetPath = path.resolve(rootMediaDir, ...segments);
    if (!isPathContained(targetPath, rootMediaDir)) {
      throw new Error(`Security Exception: Path escapes media root (${rawRelKey}).`);
    }
    const cleanB64 = base64Str.trim();
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(cleanB64)) {
      throw new Error(`Integrity Exception: Malformed base64 media payload in backup archive (${rawRelKey}).`);
    }
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0 || buf.length > MAX_BACKUP_MEDIA_FILE_BYTES) {
      skippedKeys.push(rawRelKey);
      continue;
    }
    validEntries.push({ rawRelKey, segments, buf });
  }
  return { validEntries, skippedKeys };
}

function copyDirRecursiveSync(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function prepareStagedMediaDir(rootMediaDir, validEntries, mode) {
  if (!rootMediaDir) return { stagingDir: null, writtenCount: 0 };
  const parentDir = path.dirname(rootMediaDir);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  const stagingDir = path.join(parentDir, `biddalok_media.__staging_${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    // For merge modes, start staging from an exact copy of current media so original files remain untouched until swap
    if ((mode === 'merge_keep_current' || mode === 'merge_overwrite') && fs.existsSync(rootMediaDir)) {
      copyDirRecursiveSync(rootMediaDir, stagingDir);
    }

    let writtenCount = 0;
    for (const item of validEntries) {
      const stagedPath = path.resolve(stagingDir, ...item.segments);
      if (!isPathContained(stagedPath, stagingDir)) {
        throw new Error(`Security Exception: Staged path escapes staging root (${item.rawRelKey}).`);
      }
      if (mode === 'merge_keep_current' && fs.existsSync(stagedPath)) {
        continue;
      }
      const pDir = path.dirname(stagedPath);
      if (!fs.existsSync(pDir)) {
        fs.mkdirSync(pDir, { recursive: true });
      }
      fs.writeFileSync(stagedPath, item.buf);
      const stat = fs.statSync(stagedPath);
      if (stat.size !== item.buf.length) {
        throw new Error(`Integrity Exception: Staged media size mismatch (${item.rawRelKey}).`);
      }
      writtenCount++;
    }
    return { stagingDir, writtenCount };
  } catch (err) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    throw err;
  }
}

function commitStagedMediaDir(rootMediaDir, stagingDir) {
  if (!stagingDir || !fs.existsSync(stagingDir)) return;
  const parentDir = path.dirname(rootMediaDir);
  const backupOldDir = path.join(parentDir, `biddalok_media.__prev_${crypto.randomBytes(6).toString('hex')}`);
  let movedOld = false;
  try {
    if (fs.existsSync(rootMediaDir)) {
      fs.renameSync(rootMediaDir, backupOldDir);
      movedOld = true;
    }
    fs.renameSync(stagingDir, rootMediaDir);
    if (movedOld && fs.existsSync(backupOldDir)) {
      try {
        fs.rmSync(backupOldDir, { recursive: true, force: true });
      } catch {}
    }
  } catch (swapErr) {
    // Rollback to prior media directory if swap fails
    if (movedOld && fs.existsSync(backupOldDir) && !fs.existsSync(rootMediaDir)) {
      try {
        fs.renameSync(backupOldDir, rootMediaDir);
      } catch {}
    }
    try {
      if (fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    throw swapErr;
  }
}

function restoreMediaFilesMap(rootMediaDir, mediaFiles, mode) {
  if (!rootMediaDir) return 0;
  const { validEntries } = validateMediaFilesEntries(rootMediaDir, mediaFiles);
  const { stagingDir, writtenCount } = prepareStagedMediaDir(rootMediaDir, validEntries, mode);
  commitStagedMediaDir(rootMediaDir, stagingDir);
  return writtenCount;
}

function parseSqliteRowToEntity(row) {
  if (!row || typeof row !== 'object') return null;
  if (typeof row.rawJson === 'string' && row.rawJson.trim().length > 0) {
    try {
      const parsed = JSON.parse(row.rawJson);
      if (parsed && typeof parsed === 'object') {
        if (!parsed.id && row.id) parsed.id = row.id;
        return parsed;
      }
    } catch {
      // fall back to structured columns below
    }
  }
  const copy = { ...row };
  delete copy.rawJson;
  return copy;
}

function unquoteSqliteDefault(dflt) {
  if (dflt === null || dflt === undefined) return null;
  const str = String(dflt).trim();
  if ((str.startsWith("'") && str.endsWith("'")) || (str.startsWith('"') && str.endsWith('"'))) {
    return str.slice(1, -1);
  }
  const num = Number(str);
  if (!Number.isNaN(num)) return num;
  return str;
}

function coerceSqliteParam(rawVal, colInfo, nowIso) {
  if (typeof rawVal === 'boolean') {
    return rawVal ? 1 : 0;
  }
  if (rawVal !== undefined && rawVal !== null) {
    if (typeof rawVal === 'object') {
      return Buffer.isBuffer(rawVal) ? rawVal : JSON.stringify(rawVal);
    }
    return rawVal;
  }
  // Value is null or undefined
  if (colInfo.notnull === 1 || colInfo.pk === 1) {
    const dflt = unquoteSqliteDefault(colInfo.dflt_value);
    if (dflt !== null) return dflt;
    const upperType = String(colInfo.type || '').toUpperCase();
    if (upperType.includes('INT') || upperType.includes('REAL') || upperType.includes('NUM')) {
      return 0;
    }
    const lowerName = String(colInfo.name || '').toLowerCase();
    if (lowerName.endsWith('at') || lowerName.endsWith('date')) {
      return nowIso;
    }
    return '';
  }
  return null;
}

function resolveEntityColumnValue(tableName, colInfo, item, nowIso) {
  const col = colInfo.name;
  if (col === 'rawJson') {
    return JSON.stringify(item);
  }

  let val = item[col];

  if (tableName === 'students') {
    if (col === 'name') val = item.name || item.nameBn || 'Student';
    else if (col === 'className') val = item.className || item.class || '';
    else if (col === 'sectionName') val = item.sectionName || item.section || '';
    else if (col === 'groupName') val = item.groupName || item.group || '';
    else if (col === 'roll') val = String(item.roll ?? '');
    else if (col === 'mobile') val = item.mobile || item.fatherMobile || '';
    else if (col === 'studentStatus') val = item.studentStatus || item.status || 'active';
  } else if (tableName === 'staff') {
    if (col === 'name') val = item.name || item.nameBn || 'Staff';
  } else if (tableName === 'documents') {
    if (col === 'mimeType') val = item.mimeType || 'application/octet-stream';
    else if (col === 'byteSize') val = Number(item.byteSize) || 0;
    else if (col === 'storageKey') val = item.storageKey || '';
    else if (col === 'source') val = item.source || 'restore';
    else if (col === 'createdAt') val = item.createdAt || nowIso;
    else if (col === 'version') val = Number(item.version) || 1;
    else if (col === 'status') val = item.status || 'active';
  } else if (tableName === 'guardians') {
    if (col === 'name') val = item.name || item.nameBn || 'Guardian';
    else if (col === 'primaryContact') val = item.primaryContact || item.mobile || '';
  } else if (tableName === 'enrollments') {
    if (col === 'roll') val = String(item.roll ?? '0');
    else if (col === 'status') val = item.status || 'active';
  } else if (tableName === 'hsp_stipend_applications') {
    if (col === 'institutionId') val = item.institutionId || 'local_institution';
    else if (col === 'admissionSession') val = item.admissionSession || item.session || '2026';
    else if (col === 'templateVersion') val = item.templateVersion || '1.0';
  }

  return coerceSqliteParam(val, colInfo, nowIso);
}

function upsertSqliteTableRecords(dbInstance, tableName, items, mode, tableInfoCache) {
  if (!Array.isArray(items) || items.length === 0) return 0;
  let cols = tableInfoCache.get(tableName);
  if (!cols) {
    cols = dbInstance.prepare(`PRAGMA table_info("${tableName}")`).all();
    tableInfoCache.set(tableName, cols);
  }
  if (!cols || cols.length === 0) return 0;

  const colNamesSql = cols.map((c) => `"${c.name}"`).join(', ');
  const placeholdersSql = cols.map(() => '?').join(', ');
  const pkCols = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
  const nonPkCols = cols.filter((c) => c.pk === 0);

  let stmt;
  let fallbackReplaceStmt = null;
  if (mode === 'merge_keep_current') {
    stmt = dbInstance.prepare(
      `INSERT OR IGNORE INTO "${tableName}" (${colNamesSql}) VALUES (${placeholdersSql})`
    );
  } else if (pkCols.length > 0 && nonPkCols.length > 0) {
    // Use ON CONFLICT(pk) DO UPDATE instead of INSERT OR REPLACE so updating existing
    // parent rows (e.g. students, staff) NEVER triggers ON DELETE CASCADE (wiping child
    // attendance/guardian links) or ON DELETE RESTRICT foreign key errors.
    const pkTargetSql = pkCols.map((c) => `"${c.name}"`).join(', ');
    const updateSetSql = nonPkCols
      .map((c) => `"${c.name}" = excluded."${c.name}"`)
      .join(', ');
    stmt = dbInstance.prepare(
      `INSERT INTO "${tableName}" (${colNamesSql}) VALUES (${placeholdersSql}) ON CONFLICT(${pkTargetSql}) DO UPDATE SET ${updateSetSql}`
    );
    fallbackReplaceStmt = dbInstance.prepare(
      `INSERT OR REPLACE INTO "${tableName}" (${colNamesSql}) VALUES (${placeholdersSql})`
    );
  } else {
    stmt = dbInstance.prepare(
      `INSERT OR REPLACE INTO "${tableName}" (${colNamesSql}) VALUES (${placeholdersSql})`
    );
  }

  const nowIso = new Date().toISOString();

  // Identify nullable foreign-key columns so empty strings ("") from legacy/JSON backups
  // are normalized to SQL NULL instead of failing FOREIGN KEY constraints.
  const fkCols = new Set();
  try {
    const fkRows = dbInstance.prepare(`PRAGMA foreign_key_list("${tableName}")`).all();
    for (const fk of fkRows) {
      if (fk && fk.from) fkCols.add(fk.from);
    }
  } catch {}

  let affected = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object' || !item.id) continue;
    const bindValues = cols.map((colInfo) => {
      const v = resolveEntityColumnValue(tableName, colInfo, item, nowIso);
      if (fkCols.has(colInfo.name) && colInfo.notnull === 0 && typeof v === 'string' && v.trim() === '') {
        return null;
      }
      return v;
    });
    try {
      const res = stmt.run(...bindValues);
      affected += res.changes || 0;
    } catch (err) {
      if (
        fallbackReplaceStmt &&
        err &&
        (err.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
          String(err.message || '').includes('UNIQUE constraint failed'))
      ) {
        const res = fallbackReplaceStmt.run(...bindValues);
        affected += res.changes || 0;
      } else {
        throw err;
      }
    }
  }
  return affected;
}

function runMigrations(dbInstance) {
  dbInstance.pragma('foreign_keys = ON');
  
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const row = dbInstance.prepare('SELECT version FROM schema_version ORDER BY version DESC LIMIT 1').get();
  const currentVersion = row ? row.version : 0;

  if (currentVersion < 2) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE IF NOT EXISTS auth_users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        passHash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role TEXT NOT NULL,
        isActive INTEGER DEFAULT 1,
        mustChangePassword INTEGER DEFAULT 1,
        recoveryTokenHash TEXT,
        recoveryExpiresAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS auth_sessions (
        token TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        expiresAt INTEGER NOT NULL,
        FOREIGN KEY(userId) REFERENCES auth_users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        actor TEXT,
        command TEXT,
        resource TEXT,
        outcome TEXT,
        revision INTEGER
      );

      CREATE TABLE IF NOT EXISTS students (
        id TEXT PRIMARY KEY,
        studentId TEXT,
        name TEXT NOT NULL,
        nameBn TEXT,
        classId TEXT,
        className TEXT,
        sectionId TEXT,
        sectionName TEXT,
        groupId TEXT,
        groupName TEXT,
        roll TEXT,
        session TEXT,
        gender TEXT,
        mobile TEXT,
        religion TEXT,
        bloodGroup TEXT,
        studentStatus TEXT,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS staff (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        nameBn TEXT,
        designationId TEXT,
        mobile TEXT,
        staffType TEXT,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (2, datetime('now'));
      COMMIT;
    `);

    // First-run installations start with zero auth_users and require interactive onboarding via auth:setup.
    // Existing databases with previously created users are preserved untouched.
  }

  if (currentVersion < 3) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      
      CREATE TABLE IF NOT EXISTS studentAttendance (
        id TEXT PRIMARY KEY,
        studentId TEXT NOT NULL,
        classId TEXT NOT NULL,
        sectionId TEXT NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        recordedBy TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE CASCADE
      );
      
      CREATE TABLE IF NOT EXISTS guardians (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        nameBn TEXT,
        primaryContact TEXT NOT NULL,
        relation TEXT,
        nid TEXT,
        occupation TEXT,
        address TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT
      );
      
      CREATE TABLE IF NOT EXISTS student_guardians (
        id TEXT PRIMARY KEY,
        studentId TEXT NOT NULL,
        guardianId TEXT NOT NULL,
        relation TEXT,
        isEmergencyContact INTEGER DEFAULT 0,
        isPrimary INTEGER DEFAULT 0,
        rawJson TEXT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE CASCADE,
        FOREIGN KEY(guardianId) REFERENCES guardians(id) ON DELETE CASCADE
      );
      
      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (3, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 4) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      
      CREATE TABLE IF NOT EXISTS sync_outbox (
        operationId TEXT PRIMARY KEY,
        deviceId TEXT NOT NULL,
        institutionId TEXT NOT NULL,
        actorId TEXT NOT NULL,
        domain TEXT NOT NULL,
        action TEXT NOT NULL, -- 'upsert' or 'delete'
        payload TEXT NOT NULL,
        baseServerRevision INTEGER,
        createdAt TEXT NOT NULL,
        status TEXT NOT NULL -- 'pending', 'syncing', 'failed', 'conflict'
      );
      
      CREATE TABLE IF NOT EXISTS sync_metadata (
        domain TEXT PRIMARY KEY,
        lastServerRevision INTEGER NOT NULL,
        lastSyncAt TEXT NOT NULL
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (4, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 5) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
    `);
    try {
      const tableInfo = dbInstance.prepare("PRAGMA table_info(students)").all();
      const hasStudentId = tableInfo.some(c => c.name === 'studentId');
      if (!hasStudentId) {
        dbInstance.exec(`ALTER TABLE students ADD COLUMN studentId TEXT;`);
      }
    } catch (e) {
      console.warn('Migration 5 studentId column check note:', e.message);
    }
    dbInstance.exec(`
      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (5, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 6) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      CREATE TABLE IF NOT EXISTS hsp_stipend_applications (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        programCode TEXT NOT NULL DEFAULT 'HSP_PMEAT',
        admissionSession TEXT NOT NULL,
        currentSessionId TEXT,
        templateVersion TEXT NOT NULL,
        workflowStatus TEXT NOT NULL DEFAULT 'draft',
        committeeDecision TEXT NOT NULL DEFAULT 'pending',
        hspMisSyncStatus TEXT NOT NULL DEFAULT 'not_submitted',
        revision INTEGER NOT NULL DEFAULT 1,
        deviceId TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        UNIQUE(institutionId, studentId, admissionSession)
      );

      CREATE TABLE IF NOT EXISTS hsp_stipend_evidences (
        id TEXT PRIMARY KEY,
        applicationId TEXT NOT NULL,
        institutionId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        evidenceType TEXT NOT NULL,
        documentId TEXT NOT NULL,
        sha256 TEXT,
        uploadedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(applicationId) REFERENCES hsp_stipend_applications(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_hsp_apps_inst_student ON hsp_stipend_applications(institutionId, studentId);
      CREATE INDEX IF NOT EXISTS idx_hsp_evidences_app ON hsp_stipend_evidences(applicationId, evidenceType);

      CREATE TABLE IF NOT EXISTS enrollments (
        id TEXT PRIMARY KEY,
        studentId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        classId TEXT NOT NULL,
        sectionId TEXT,
        groupId TEXT,
        roll TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT,
        updatedAt TEXT,
        rawJson TEXT,
        UNIQUE(studentId, sessionId),
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaItemsMaster (
        id TEXT PRIMARY KEY,
        code TEXT,
        category TEXT NOT NULL,
        parentItemId TEXT,
        nameBn TEXT NOT NULL,
        nameEn TEXT NOT NULL,
        isTeamEvent INTEGER NOT NULL DEFAULT 0,
        isCompetitive INTEGER NOT NULL DEFAULT 1,
        defaultScoringMethod TEXT,
        sourceType TEXT NOT NULL DEFAULT 'OFFICIAL',
        officialReference TEXT,
        officialSerialNo INTEGER,
        seedVersion INTEGER DEFAULT 1,
        isCustomized INTEGER DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(parentItemId) REFERENCES ccaItemsMaster(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaClubs (
        id TEXT PRIMARY KEY,
        code TEXT,
        nameBn TEXT NOT NULL,
        nameEn TEXT,
        clubType TEXT DEFAULT 'CLUB',
        moderatorTeacherId TEXT NOT NULL,
        assistantTeacherId TEXT,
        establishedDate TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(moderatorTeacherId) REFERENCES staff(id) ON DELETE RESTRICT,
        FOREIGN KEY(assistantTeacherId) REFERENCES staff(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaClubMembers (
        id TEXT PRIMARY KEY,
        clubId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        enrollmentId TEXT,
        designation TEXT NOT NULL,
        memberRegNo TEXT NOT NULL,
        joinDate TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(clubId, sessionId, studentId),
        FOREIGN KEY(clubId) REFERENCES ccaClubs(id) ON DELETE RESTRICT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(enrollmentId) REFERENCES enrollments(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaEventsCalendar (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL,
        titleBn TEXT NOT NULL,
        titleEn TEXT,
        eventType TEXT NOT NULL,
        startDate TEXT NOT NULL,
        endDate TEXT NOT NULL,
        venue TEXT,
        convenerTeacherId TEXT NOT NULL,
        coConvenerTeacherId TEXT,
        chestNoPrefix TEXT,
        nextChestSequence INTEGER DEFAULT 1,
        lifecycleState TEXT NOT NULL DEFAULT 'PLANNED',
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(convenerTeacherId) REFERENCES staff(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaCompetitionGroups (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL,
        eventId TEXT,
        code TEXT NOT NULL,
        nameBn TEXT NOT NULL,
        nameEn TEXT,
        allowedClassIds TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ccaEventItems (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        itemId TEXT NOT NULL,
        competitionGroupId TEXT NOT NULL,
        isTeamEvent INTEGER NOT NULL DEFAULT 0,
        isCompetitive INTEGER NOT NULL DEFAULT 1,
        scoringMethod TEXT NOT NULL,
        allowTies INTEGER NOT NULL DEFAULT 0,
        judgeTeacherIds TEXT,
        resultStatus TEXT NOT NULL DEFAULT 'PENDING',
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(eventId, itemId, competitionGroupId),
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE,
        FOREIGN KEY(itemId) REFERENCES ccaItemsMaster(id) ON DELETE RESTRICT,
        FOREIGN KEY(competitionGroupId) REFERENCES ccaCompetitionGroups(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaTeamEntries (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        eventItemId TEXT,
        itemId TEXT NOT NULL,
        competitionGroupId TEXT NOT NULL,
        teamNameBn TEXT NOT NULL,
        captainStudentId TEXT NOT NULL,
        memberStudentIds TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE,
        FOREIGN KEY(itemId) REFERENCES ccaItemsMaster(id) ON DELETE RESTRICT,
        FOREIGN KEY(captainStudentId) REFERENCES students(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaEventParticipants (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        eventItemId TEXT,
        itemId TEXT NOT NULL,
        competitionGroupId TEXT NOT NULL,
        participationType TEXT NOT NULL DEFAULT 'INDIVIDUAL',
        studentId TEXT NOT NULL,
        teamId TEXT,
        enrollmentId TEXT,
        enrolledClassId TEXT NOT NULL,
        enrolledSectionId TEXT,
        enrolledGroupId TEXT,
        enrolledRoll TEXT,
        chestNo TEXT NOT NULL,
        attendance TEXT NOT NULL DEFAULT 'REGISTERED',
        finalScore REAL,
        provisionalRank INTEGER,
        rank INTEGER,
        resultStatus TEXT NOT NULL DEFAULT 'PENDING',
        prizeStatus TEXT DEFAULT 'NONE',
        remarks TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(eventId, chestNo),
        UNIQUE(eventId, itemId, competitionGroupId, studentId),
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE RESTRICT,
        FOREIGN KEY(itemId) REFERENCES ccaItemsMaster(id) ON DELETE RESTRICT,
        FOREIGN KEY(competitionGroupId) REFERENCES ccaCompetitionGroups(id) ON DELETE RESTRICT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(enrollmentId) REFERENCES enrollments(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaJudgeScores (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        eventItemId TEXT,
        participantId TEXT NOT NULL,
        judgeStaffId TEXT NOT NULL,
        totalScore REAL NOT NULL,
        remarks TEXT,
        submittedAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(participantId, judgeStaffId),
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE,
        FOREIGN KEY(participantId) REFERENCES ccaEventParticipants(id) ON DELETE CASCADE,
        FOREIGN KEY(judgeStaffId) REFERENCES staff(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaDailyAssemblyLogs (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL,
        date TEXT NOT NULL,
        conductorTeacherId TEXT NOT NULL,
        scriptureReaderStudentId TEXT NOT NULL,
        oathReaderStudentId TEXT NOT NULL,
        nationalAnthemLeadStudentId TEXT,
        ptInstructorTeacherId TEXT NOT NULL,
        totalPresentStudents INTEGER NOT NULL DEFAULT 0,
        specialAnnouncement TEXT,
        headmasterVerified INTEGER NOT NULL DEFAULT 0,
        verifiedByStaffId TEXT,
        verifiedAt TEXT,
        status TEXT NOT NULL DEFAULT 'submitted',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(sessionId, date),
        FOREIGN KEY(conductorTeacherId) REFERENCES staff(id) ON DELETE RESTRICT,
        FOREIGN KEY(scriptureReaderStudentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(oathReaderStudentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(ptInstructorTeacherId) REFERENCES staff(id) ON DELETE RESTRICT
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (6, datetime('now'));
      COMMIT;
    `);
  }

  // Always guarantee the documents table exists (fixes legacy v6 DBs where documents was omitted)
  ensureDocumentsTable(dbInstance);

  if (currentVersion < 7) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (7, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 8) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      CREATE TABLE IF NOT EXISTS promotionBatches (
        id TEXT PRIMARY KEY,
        batchNo TEXT,
        fromSession TEXT,
        toSession TEXT,
        fromClassId TEXT,
        toClassId TEXT,
        examTermId TEXT,
        createdAt TEXT NOT NULL,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS internalTransfers (
        id TEXT PRIMARY KEY,
        orderNo TEXT,
        studentId TEXT NOT NULL,
        transferType TEXT NOT NULL,
        effectiveDate TEXT NOT NULL,
        fromClassId TEXT,
        toClassId TEXT,
        createdAt TEXT NOT NULL,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS disciplineRecords (
        id TEXT PRIMARY KEY,
        caseNo TEXT UNIQUE NOT NULL,
        studentId TEXT NOT NULL,
        classId TEXT,
        sessionId TEXT,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        incidentDate TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS alumniRecords (
        id TEXT PRIMARY KEY,
        studentId TEXT,
        name TEXT NOT NULL,
        graduationYear TEXT NOT NULL,
        passingExam TEXT NOT NULL,
        gender TEXT,
        isNotable INTEGER DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS hostelBuildings (
        id TEXT PRIMARY KEY,
        code TEXT,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        wardenStaffId TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS hostelRooms (
        id TEXT PRIMARY KEY,
        buildingId TEXT NOT NULL,
        roomNumber TEXT NOT NULL,
        capacity INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'available',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(buildingId, roomNumber),
        FOREIGN KEY(buildingId) REFERENCES hostelBuildings(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS hostelAllocations (
        id TEXT PRIMARY KEY,
        allocationNo TEXT,
        buildingId TEXT NOT NULL,
        roomId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        sessionId TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(buildingId) REFERENCES hostelBuildings(id) ON DELETE RESTRICT,
        FOREIGN KEY(roomId) REFERENCES hostelRooms(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS examOperationRecords (
        id TEXT PRIMARY KEY,
        examId TEXT NOT NULL,
        recordType TEXT NOT NULL,
        roomId TEXT,
        staffId TEXT,
        date TEXT,
        updatedAt TEXT NOT NULL,
        rawJson TEXT
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (8, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 9) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      CREATE TABLE IF NOT EXISTS examResults (
        id TEXT PRIMARY KEY,
        examId TEXT,
        studentId TEXT,
        subjectId TEXT,
        subjectCode TEXT,
        classId TEXT,
        className TEXT,
        sessionId TEXT,
        groupId TEXT,
        total REAL,
        grade TEXT,
        gpa TEXT,
        isPassed INTEGER,
        isAbsent INTEGER,
        isWithheld INTEGER,
        updatedAt TEXT,
        rawJson TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_examResults_exam_student ON examResults(examId, studentId);
      CREATE INDEX IF NOT EXISTS idx_examResults_exam_subject ON examResults(examId, subjectId);

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (9, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 10) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      CREATE TABLE IF NOT EXISTS policy_regulations (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        titleBn TEXT NOT NULL,
        titleEn TEXT NOT NULL,
        authorityBn TEXT,
        authorityEn TEXT,
        version TEXT,
        effectiveDate TEXT,
        amendmentNote TEXT,
        sourceUrl TEXT,
        applicableInstitutionTypesJson TEXT,
        updatedAt TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS institution_profile_master (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        subtype TEXT NOT NULL,
        ownershipType TEXT,
        managementType TEXT,
        mpoStatus TEXT,
        educationLevelsJson TEXT,
        defaultWingsJson TEXT,
        headDesignationId TEXT,
        curriculumProfileId TEXT,
        rawJson TEXT,
        UNIQUE(type, subtype)
      );

      CREATE TABLE IF NOT EXISTS designation_master (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE,
        name TEXT NOT NULL,
        nameBn TEXT NOT NULL,
        category TEXT NOT NULL,
        staffType TEXT NOT NULL,
        originType TEXT DEFAULT 'official',
        isHeadDesignation INTEGER DEFAULT 0,
        isAdditionalDuty INTEGER DEFAULT 0,
        isActive INTEGER DEFAULT 1,
        isDiscontinued INTEGER DEFAULT 0,
        sanctionedPosts INTEGER DEFAULT 0,
        payGrade TEXT,
        policyId TEXT,
        rawJson TEXT,
        FOREIGN KEY (policyId) REFERENCES policy_regulations(id)
      );

      CREATE TABLE IF NOT EXISTS designation_subject_mappings (
        id TEXT PRIMARY KEY,
        designationId TEXT NOT NULL,
        recruitmentSubjectId TEXT NOT NULL,
        policyId TEXT,
        isActive INTEGER DEFAULT 1,
        UNIQUE(designationId, recruitmentSubjectId),
        FOREIGN KEY (designationId) REFERENCES designation_master(id)
      );

      CREATE TABLE IF NOT EXISTS institution_designation_activations (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        designationId TEXT NOT NULL,
        isActive INTEGER DEFAULT 1,
        sanctionedPosts INTEGER DEFAULT 0,
        originType TEXT DEFAULT 'official',
        activatedAt TEXT,
        updatedAt TEXT,
        UNIQUE(institutionId, designationId)
      );

      CREATE TABLE IF NOT EXISTS institution_subject_activations (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        subjectId TEXT NOT NULL,
        wingId TEXT,
        isActive INTEGER DEFAULT 1,
        activatedAt TEXT,
        updatedAt TEXT,
        UNIQUE(institutionId, subjectId)
      );

      CREATE INDEX IF NOT EXISTS idx_des_master_active ON designation_master(isActive, isDiscontinued, staffType);
      CREATE INDEX IF NOT EXISTS idx_inst_des_act ON institution_designation_activations(institutionId, isActive);
      CREATE INDEX IF NOT EXISTS idx_inst_sub_act ON institution_subject_activations(institutionId, isActive);

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (10, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 11) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      -- Canonical Academic & Curriculum Master Tables (Single-owner tables; replaces system_settings JSON duplication)
      CREATE TABLE IF NOT EXISTS academicClasses (
        id TEXT PRIMARY KEY,
        name TEXT,
        nameBn TEXT,
        isDefault INTEGER DEFAULT 0,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS academicGroups (
        id TEXT PRIMARY KEY,
        name TEXT,
        nameBn TEXT,
        isDefault INTEGER DEFAULT 0,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS academicSections (
        id TEXT PRIMARY KEY,
        name TEXT,
        nameBn TEXT,
        isDefault INTEGER DEFAULT 0,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS academicSessions (
        id TEXT PRIMARY KEY,
        name TEXT,
        nameBn TEXT,
        isDefault INTEGER DEFAULT 0,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS admissionYears (
        id TEXT PRIMARY KEY,
        year TEXT,
        yearBn TEXT,
        isDefault INTEGER DEFAULT 0,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS curriculums (
        id TEXT PRIMARY KEY,
        code TEXT,
        name TEXT,
        status TEXT,
        isDefault INTEGER DEFAULT 0,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS curriculumMappings (
        id TEXT PRIMARY KEY,
        curriculumId TEXT,
        classId TEXT,
        className TEXT,
        subjectCode TEXT,
        isActive INTEGER DEFAULT 1,
        rawJson TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_currMappings_curr_class ON curriculumMappings(curriculumId, className);
      CREATE TABLE IF NOT EXISTS masterSubjects (
        id TEXT PRIMARY KEY,
        code TEXT,
        name TEXT,
        category TEXT,
        isActive INTEGER DEFAULT 1,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS classTeacherAssignments (
        id TEXT PRIMARY KEY,
        classId TEXT,
        teacherId TEXT,
        academicYear TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS subjectTeacherAssignments (
        id TEXT PRIMARY KEY,
        classId TEXT,
        subjectId TEXT,
        teacherId TEXT,
        academicYear TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS examRoutines (
        id TEXT PRIMARY KEY,
        examId TEXT,
        className TEXT,
        subjectName TEXT,
        examDate TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS issuedTestimonials (
        id TEXT PRIMARY KEY,
        studentId TEXT,
        issueDate TEXT,
        format TEXT,
        rawJson TEXT
      );

      -- Finance & Double-Entry Accounting Tables
      CREATE TABLE IF NOT EXISTS financialTransactions (
        id TEXT PRIMARY KEY,
        voucherNo TEXT,
        date TEXT,
        type TEXT,
        category TEXT,
        status TEXT,
        studentId TEXT,
        staffId TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        code TEXT,
        type TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS fiscalPeriods (
        id TEXT PRIMARY KEY,
        startDate TEXT,
        endDate TEXT,
        isClosed INTEGER DEFAULT 0,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS feeHeads (
        id TEXT PRIMARY KEY,
        accountId TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        invoiceNo TEXT,
        studentId TEXT,
        periodId TEXT,
        status TEXT,
        date TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS invoiceLines (
        id TEXT PRIMARY KEY,
        invoiceId TEXT,
        feeHeadId TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS receipts (
        id TEXT PRIMARY KEY,
        receiptNo TEXT,
        studentId TEXT,
        accountId TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS receiptAllocations (
        id TEXT PRIMARY KEY,
        receiptId TEXT,
        invoiceId TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS journals (
        id TEXT PRIMARY KEY,
        voucherNo TEXT,
        periodId TEXT,
        type TEXT,
        referenceId TEXT,
        status TEXT,
        date TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS journalLines (
        id TEXT PRIMARY KEY,
        journalId TEXT,
        accountId TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS concessions (
        id TEXT PRIMARY KEY,
        studentId TEXT,
        invoiceId TEXT,
        feeHeadId TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS refunds (
        id TEXT PRIMARY KEY,
        studentId TEXT,
        receiptId TEXT,
        status TEXT,
        rawJson TEXT
      );

      -- HR & Payroll Tables
      CREATE TABLE IF NOT EXISTS employmentTerms (
        id TEXT PRIMARY KEY,
        staffId TEXT,
        startDate TEXT,
        endDate TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS staffAttendance (
        id TEXT PRIMARY KEY,
        staffId TEXT,
        date TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_staffAttendance_staff_date ON staffAttendance(staffId, date);
      CREATE TABLE IF NOT EXISTS holidays (
        id TEXT PRIMARY KEY,
        date TEXT,
        type TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS leaveEntitlements (
        id TEXT PRIMARY KEY,
        staffId TEXT,
        year TEXT,
        leaveType TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS leaveRequests (
        id TEXT PRIMARY KEY,
        staffId TEXT,
        startDate TEXT,
        endDate TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS payPolicies (
        id TEXT PRIMARY KEY,
        name TEXT,
        effectiveDate TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS payrollRuns (
        id TEXT PRIMARY KEY,
        month TEXT,
        runScope TEXT,
        state TEXT,
        periodId TEXT,
        date TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS payrollSlips (
        id TEXT PRIMARY KEY,
        runId TEXT,
        staffId TEXT,
        employmentTermId TEXT,
        state TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS payrollDisbursements (
        id TEXT PRIMARY KEY,
        slipId TEXT,
        runId TEXT,
        idempotencyKey TEXT,
        status TEXT,
        date TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS payrollMonthlySheets (
        id TEXT PRIMARY KEY,
        month TEXT,
        year TEXT,
        status TEXT,
        rawJson TEXT
      );

      -- Follow-up & Communication Tables
      CREATE TABLE IF NOT EXISTS followupCampaigns (
        id TEXT PRIMARY KEY,
        institutionId TEXT,
        academicYear TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS followupTeams (
        id TEXT PRIMARY KEY,
        campaignId TEXT,
        leaderId TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS followupAssignments (
        id TEXT PRIMARY KEY,
        campaignId TEXT,
        teamId TEXT,
        studentId TEXT,
        status TEXT,
        scheduledDate TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS followupVisits (
        id TEXT PRIMARY KEY,
        campaignId TEXT,
        assignmentId TEXT,
        studentId TEXT,
        visitDate TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS communicationDrafts (
        id TEXT PRIMARY KEY,
        type TEXT,
        updatedAt TEXT,
        rawJson TEXT
      );

      -- CCAM Sports Jersey & Withdrawal/TC Tables
      CREATE TABLE IF NOT EXISTS ccaJerseyAssignments (
        id TEXT PRIMARY KEY,
        sessionId TEXT,
        eventId TEXT,
        itemId TEXT,
        teamId TEXT,
        participantId TEXT,
        studentId TEXT,
        jerseyNo TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS tcApplications (
        id TEXT PRIMARY KEY,
        applicationNo TEXT,
        institutionId TEXT,
        studentId TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS transferCertificates (
        id TEXT PRIMARY KEY,
        tcNumber TEXT,
        verificationToken TEXT,
        applicationId TEXT,
        institutionId TEXT,
        studentId TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS transferDeliveries (
        id TEXT PRIMARY KEY,
        certificateId TEXT,
        applicationId TEXT,
        institutionId TEXT,
        studentId TEXT,
        confirmationStatus TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS documentSequences (
        id TEXT PRIMARY KEY,
        scopeKey TEXT,
        year INTEGER,
        rawJson TEXT
      );

      -- Operational Queues & Quarantine
      CREATE TABLE IF NOT EXISTS quarantineRecords (
        id TEXT PRIMARY KEY,
        entityType TEXT,
        originalId TEXT,
        reason TEXT,
        status TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS syncQueue (
        id TEXT PRIMARY KEY,
        entityType TEXT,
        status TEXT,
        createdAt TEXT,
        rawJson TEXT
      );
      CREATE TABLE IF NOT EXISTS messageQueue (
        id TEXT PRIMARY KEY,
        recipientId TEXT,
        status TEXT,
        createdAt TEXT,
        rawJson TEXT
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (11, datetime('now'));
      COMMIT;
    `);

    // Non-destructive, idempotent migration of legacy system_settings JSON copies into canonical SQLite tables.
    // Preserves every existing ID, default flag, translation, and historical record.
    const legacyJsonToTableDomains = [
      'academicClasses',
      'academicGroups',
      'academicSections',
      'academicSessions',
      'admissionYears',
      'curriculums',
      'curriculumMappings',
      'masterSubjects',
    ];
    const tableInfoCache = new Map();
    dbInstance.exec('BEGIN TRANSACTION');
    try {
      for (const domainKey of legacyJsonToTableDomains) {
        const countRow = dbInstance.prepare(`SELECT COUNT(*) as count FROM "${domainKey}"`).get();
        if (countRow && countRow.count > 0) continue;
        const settingRow = dbInstance.prepare('SELECT value FROM system_settings WHERE key = ?').get(domainKey);
        if (!settingRow || !settingRow.value) continue;
        let parsed = null;
        try {
          parsed = JSON.parse(settingRow.value);
        } catch {
          parsed = null;
        }
        if (Array.isArray(parsed) && parsed.length > 0) {
          upsertSqliteTableRecords(dbInstance, domainKey, parsed, 'merge_keep_current', tableInfoCache);
        }
      }
      dbInstance.exec('COMMIT');
    } catch (migErr) {
      try {
        if (dbInstance.inTransaction) dbInstance.exec('ROLLBACK');
      } catch {}
      throw migErr;
    }
  }

  if (currentVersion < 12) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      -- Universal Admission Studio Canonical Relational Tables (SQLite v12)
      CREATE TABLE IF NOT EXISTS admissionCampaigns (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        code TEXT UNIQUE NOT NULL,
        titleBn TEXT NOT NULL,
        titleEn TEXT,
        institutionLevel TEXT NOT NULL,
        admissionYearId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        classId TEXT NOT NULL,
        groupId TEXT,
        sectionId TEXT,
        shiftId TEXT,
        selectionMode TEXT NOT NULL,
        isMandatoryCentralSelection INTEGER NOT NULL DEFAULT 0,
        policyVersion INTEGER NOT NULL DEFAULT 1,
        policyStatus TEXT NOT NULL DEFAULT 'draft',
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_admCamp_inst_session_class ON admissionCampaigns(institutionId, sessionId, classId);

      CREATE TABLE IF NOT EXISTS admissionSeatPools (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        campaignId TEXT NOT NULL,
        classId TEXT NOT NULL,
        groupId TEXT NOT NULL DEFAULT '',
        sectionId TEXT NOT NULL DEFAULT '',
        shiftId TEXT NOT NULL DEFAULT '',
        quotaCode TEXT NOT NULL,
        totalCapacity INTEGER NOT NULL DEFAULT 0,
        confirmedCount INTEGER NOT NULL DEFAULT 0,
        reservedCount INTEGER NOT NULL DEFAULT 0,
        priorityOrder INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        UNIQUE(campaignId, classId, groupId, sectionId, shiftId, quotaCode),
        FOREIGN KEY(campaignId) REFERENCES admissionCampaigns(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_admSeatPool_campaign ON admissionSeatPools(campaignId, quotaCode);

      CREATE TABLE IF NOT EXISTS admissionApplicants (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        name TEXT,
        nameBn TEXT,
        birthRegistrationNo TEXT,
        dateOfBirth TEXT,
        fatherMobile TEXT,
        matchedStudentId TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_admApplicant_brn ON admissionApplicants(institutionId, birthRegistrationNo);
      CREATE INDEX IF NOT EXISTS idx_admApplicant_mobile ON admissionApplicants(institutionId, fatherMobile);

      CREATE TABLE IF NOT EXISTS admissionApplications (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        applicationNo TEXT UNIQUE NOT NULL,
        campaignId TEXT NOT NULL,
        applicantId TEXT NOT NULL,
        seatPoolId TEXT,
        admissionYearId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        classId TEXT NOT NULL,
        groupId TEXT,
        sectionId TEXT,
        shiftId TEXT,
        quotaCode TEXT NOT NULL DEFAULT 'GENERAL',
        status TEXT NOT NULL DEFAULT 'draft',
        assignedRoute TEXT NOT NULL,
        applicationDate TEXT NOT NULL,
        tcVerificationStatus TEXT NOT NULL DEFAULT 'not_applicable',
        externalApplicantId TEXT,
        activeOfferId TEXT,
        conversionId TEXT,
        finalStudentId TEXT,
        finalEnrollmentId TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(campaignId) REFERENCES admissionCampaigns(id) ON DELETE RESTRICT,
        FOREIGN KEY(applicantId) REFERENCES admissionApplicants(id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_admApp_campaign_status ON admissionApplications(campaignId, status);
      CREATE INDEX IF NOT EXISTS idx_admApp_applicant ON admissionApplications(applicantId);

      CREATE TABLE IF NOT EXISTS admissionDocumentChecks (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        applicationId TEXT NOT NULL,
        applicantId TEXT NOT NULL,
        documentType TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        verifiedBy TEXT,
        verifiedAt TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(applicationId) REFERENCES admissionApplications(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_admDocCheck_app ON admissionDocumentChecks(applicationId, documentType);

      CREATE TABLE IF NOT EXISTS admissionTestPlans (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        campaignId TEXT NOT NULL,
        titleBn TEXT NOT NULL,
        titleEn TEXT,
        examDate TEXT NOT NULL,
        scoringMode TEXT NOT NULL DEFAULT 'raw_total',
        status TEXT NOT NULL DEFAULT 'draft',
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(campaignId) REFERENCES admissionCampaigns(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_admTestPlan_campaign ON admissionTestPlans(campaignId);

      CREATE TABLE IF NOT EXISTS admissionTestEntries (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        testPlanId TEXT NOT NULL,
        campaignId TEXT NOT NULL,
        applicationId TEXT NOT NULL,
        applicantId TEXT NOT NULL,
        admissionExamRoll TEXT NOT NULL,
        roomId TEXT,
        attendance TEXT NOT NULL DEFAULT 'registered',
        totalScore REAL,
        normalizedScore REAL,
        scoreStatus TEXT NOT NULL DEFAULT 'pending',
        isPassed INTEGER,
        meritRank INTEGER,
        revision INTEGER NOT NULL DEFAULT 1,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        UNIQUE(testPlanId, applicationId),
        UNIQUE(testPlanId, admissionExamRoll),
        FOREIGN KEY(testPlanId) REFERENCES admissionTestPlans(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_admTestEntry_plan ON admissionTestEntries(testPlanId, scoreStatus);

      CREATE TABLE IF NOT EXISTS admissionSelectionRuns (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        campaignId TEXT NOT NULL,
        testPlanId TEXT,
        runNo TEXT UNIQUE NOT NULL,
        runType TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'draft',
        inputHash TEXT NOT NULL,
        resultHash TEXT NOT NULL,
        sourceChecksum TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(campaignId) REFERENCES admissionCampaigns(id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_admSelRun_campaign ON admissionSelectionRuns(campaignId, status);

      CREATE TABLE IF NOT EXISTS admissionOffers (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        offerNo TEXT UNIQUE NOT NULL,
        campaignId TEXT NOT NULL,
        seatPoolId TEXT NOT NULL,
        applicationId TEXT NOT NULL,
        applicantId TEXT NOT NULL,
        selectionRunId TEXT,
        quotaCode TEXT NOT NULL,
        classId TEXT NOT NULL,
        offerType TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'offered',
        issuedAt TEXT NOT NULL,
        expiresAt TEXT NOT NULL,
        idempotencyKey TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(campaignId) REFERENCES admissionCampaigns(id) ON DELETE RESTRICT,
        FOREIGN KEY(seatPoolId) REFERENCES admissionSeatPools(id) ON DELETE RESTRICT,
        FOREIGN KEY(applicationId) REFERENCES admissionApplications(id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_admOffer_campaign_status ON admissionOffers(campaignId, status);
      CREATE INDEX IF NOT EXISTS idx_admOffer_app ON admissionOffers(applicationId, status);

      CREATE TABLE IF NOT EXISTS admissionConversions (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        campaignId TEXT NOT NULL,
        applicationId TEXT UNIQUE NOT NULL,
        applicantId TEXT NOT NULL,
        offerId TEXT NOT NULL,
        seatPoolId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        publicStudentId TEXT NOT NULL,
        enrollmentId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        classId TEXT NOT NULL,
        classRoll TEXT NOT NULL,
        selectionRoute TEXT NOT NULL,
        invoiceId TEXT,
        receiptId TEXT,
        idempotencyKey TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL DEFAULT 'committed',
        convertedBy TEXT NOT NULL,
        convertedAt TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(applicationId) REFERENCES admissionApplications(id) ON DELETE RESTRICT,
        FOREIGN KEY(offerId) REFERENCES admissionOffers(id) ON DELETE RESTRICT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(enrollmentId) REFERENCES enrollments(id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_admConv_student ON admissionConversions(studentId, sessionId);

      CREATE TABLE IF NOT EXISTS admissionAuditLogs (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        campaignId TEXT,
        applicationId TEXT,
        entityType TEXT NOT NULL,
        entityId TEXT NOT NULL,
        action TEXT NOT NULL,
        actorName TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_admAudit_entity ON admissionAuditLogs(entityType, entityId);
      CREATE INDEX IF NOT EXISTS idx_admAudit_app ON admissionAuditLogs(applicationId, timestamp);

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (12, datetime('now'));
      COMMIT;
    `);
  }

  // Idempotent non-destructive compatibility upgrade for earlier v12 SQLite DBs so optional
  // enrolled-student exams (`ভর্তি নির্বাচন → ভর্তি পরীক্ষা`) can reference `enrollment.id` or `student.id`.
  try {
    const entryMeta = dbInstance
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'admissionTestEntries'")
      .get();
    if (entryMeta && typeof entryMeta.sql === 'string' && entryMeta.sql.includes('REFERENCES admissionApplications')) {
      dbInstance.pragma('foreign_keys = OFF');
      try {
        dbInstance.exec(`
          BEGIN;
          CREATE TABLE admissionTestEntries_v12_clean (
            id TEXT PRIMARY KEY,
            institutionId TEXT NOT NULL,
            testPlanId TEXT NOT NULL,
            campaignId TEXT NOT NULL,
            applicationId TEXT NOT NULL,
            applicantId TEXT NOT NULL,
            admissionExamRoll TEXT NOT NULL,
            roomId TEXT,
            attendance TEXT NOT NULL DEFAULT 'registered',
            totalScore REAL,
            normalizedScore REAL,
            scoreStatus TEXT NOT NULL DEFAULT 'pending',
            isPassed INTEGER,
            meritRank INTEGER,
            revision INTEGER NOT NULL DEFAULT 1,
            updatedAt TEXT NOT NULL,
            rawJson TEXT NOT NULL,
            UNIQUE(testPlanId, applicationId),
            UNIQUE(testPlanId, admissionExamRoll),
            FOREIGN KEY(testPlanId) REFERENCES admissionTestPlans(id) ON DELETE CASCADE
          );
          INSERT INTO admissionTestEntries_v12_clean
            SELECT id, institutionId, testPlanId, campaignId, applicationId, applicantId, admissionExamRoll,
                   roomId, attendance, totalScore, normalizedScore, scoreStatus, isPassed, meritRank,
                   revision, updatedAt, rawJson
            FROM admissionTestEntries;
          DROP TABLE admissionTestEntries;
          ALTER TABLE admissionTestEntries_v12_clean RENAME TO admissionTestEntries;
          CREATE INDEX IF NOT EXISTS idx_admTestEntry_plan ON admissionTestEntries(testPlanId, scoreStatus);
          COMMIT;
        `);
      } finally {
        dbInstance.pragma('foreign_keys = ON');
      }
    }
  } catch (err) {
    console.warn('[SQLite] admissionTestEntries compatibility check skipped:', err);
  }

  if (currentVersion < 13) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      CREATE TABLE IF NOT EXISTS attendanceDevices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        vendor TEXT NOT NULL DEFAULT 'zkteco_tcp',
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 4370,
        hasCommKey INTEGER NOT NULL DEFAULT 0,
        serialNumber TEXT,
        model TEXT,
        firmware TEXT,
        platform TEXT,
        macAddress TEXT,
        status TEXT NOT NULL DEFAULT 'disconnected',
        lastSyncAt TEXT,
        lastCheckpointTs TEXT,
        isEnabled INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attDevices_host ON attendanceDevices(host, port);
      CREATE INDEX IF NOT EXISTS idx_attDevices_serial ON attendanceDevices(serialNumber);

      CREATE TABLE IF NOT EXISTS attendanceDeviceUsers (
        id TEXT PRIMARY KEY,
        deviceId TEXT NOT NULL,
        personType TEXT NOT NULL,
        personId TEXT NOT NULL,
        deviceUid INTEGER NOT NULL,
        deviceUserId TEXT NOT NULL,
        displayName TEXT NOT NULL,
        isDeviceAdmin INTEGER NOT NULL DEFAULT 0,
        enrollmentStatus TEXT NOT NULL DEFAULT 'pending',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        UNIQUE(deviceId, deviceUserId),
        UNIQUE(deviceId, personType, personId),
        FOREIGN KEY(deviceId) REFERENCES attendanceDevices(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_attDevUsers_person ON attendanceDeviceUsers(personType, personId);
      CREATE INDEX IF NOT EXISTS idx_attDevUsers_device_uid ON attendanceDeviceUsers(deviceId, deviceUid);

      CREATE TABLE IF NOT EXISTS attendanceRawEvents (
        id TEXT PRIMARY KEY,
        idempotencyKey TEXT NOT NULL UNIQUE,
        deviceId TEXT NOT NULL,
        deviceSerial TEXT,
        deviceUserId TEXT NOT NULL,
        personType TEXT NOT NULL DEFAULT 'unknown',
        personId TEXT,
        date TEXT NOT NULL,
        punchedAt TEXT NOT NULL,
        punchState INTEGER NOT NULL DEFAULT 0,
        verifyMode INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'biometric_live',
        hostReceivedAt TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attRaw_device_punched ON attendanceRawEvents(deviceId, punchedAt);
      CREATE INDEX IF NOT EXISTS idx_attRaw_person_date ON attendanceRawEvents(personId, date);
      CREATE INDEX IF NOT EXISTS idx_attRaw_date_type ON attendanceRawEvents(date, personType);
      CREATE INDEX IF NOT EXISTS idx_attRaw_deviceUser_date ON attendanceRawEvents(deviceUserId, date);

      CREATE TABLE IF NOT EXISTS attendanceShifts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        nameBn TEXT NOT NULL,
        targetType TEXT NOT NULL DEFAULT 'all',
        startTime TEXT NOT NULL,
        endTime TEXT NOT NULL,
        isDefault INTEGER NOT NULL DEFAULT 0,
        isActive INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attendanceCorrectionLogs (
        id TEXT PRIMARY KEY,
        personType TEXT NOT NULL,
        personId TEXT NOT NULL,
        date TEXT NOT NULL,
        previousStatus TEXT,
        newStatus TEXT NOT NULL,
        reason TEXT NOT NULL,
        actorId TEXT NOT NULL,
        actorName TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attCorr_person_date ON attendanceCorrectionLogs(personId, date);
      CREATE INDEX IF NOT EXISTS idx_attCorr_date ON attendanceCorrectionLogs(date);

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (13, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 14) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      CREATE TABLE IF NOT EXISTS faceTemplates (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        personType TEXT NOT NULL,
        personId TEXT NOT NULL,
        templateVersion TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_faceTemplates_person ON faceTemplates(personType, personId);
      CREATE INDEX IF NOT EXISTS idx_faceTemplates_inst_status ON faceTemplates(institutionId, status);

      CREATE TABLE IF NOT EXISTS faceConsentLogs (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        personType TEXT NOT NULL,
        personId TEXT NOT NULL,
        action TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        rawJson TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_faceConsent_person ON faceConsentLogs(personType, personId);
      CREATE INDEX IF NOT EXISTS idx_faceConsent_ts ON faceConsentLogs(timestamp);

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (14, datetime('now'));
      COMMIT;
    `);
  }

  const hasStuAtt = dbInstance
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studentAttendance'")
    .get();
  if (hasStuAtt) {
    dbInstance.exec(`
      CREATE INDEX IF NOT EXISTS idx_studentAttendance_date_class ON studentAttendance(date, classId, sectionId);
      CREATE INDEX IF NOT EXISTS idx_studentAttendance_student_date ON studentAttendance(studentId, date);
    `);
  }
  const hasStfAtt = dbInstance
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'staffAttendance'")
    .get();
  if (hasStfAtt) {
    dbInstance.exec(`CREATE INDEX IF NOT EXISTS idx_staffAttendance_date ON staffAttendance(date);`);
  }
}

function ensureDocumentsTable(dbInstance) {
  if (!dbInstance) return;
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      ownerType TEXT,
      ownerId TEXT,
      mimeType TEXT NOT NULL,
      byteSize INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT,
      storageKey TEXT NOT NULL,
      source TEXT,
      createdAt TEXT NOT NULL,
      version INTEGER DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      rawJson TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(ownerType, ownerId);
    CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
  `);
  try {
    const cols = dbInstance.prepare('PRAGMA table_info(documents)').all();
    if (!cols.some((c) => c.name === 'rawJson')) {
      dbInstance.exec('ALTER TABLE documents ADD COLUMN rawJson TEXT');
    }
  } catch {}

  // Gap #3: Canonical SQLite tables for Student Document Verifications & Issued ID Card Records
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS studentDocumentVerifications (
      id TEXT PRIMARY KEY,
      studentId TEXT NOT NULL,
      documentType TEXT NOT NULL,
      fieldKey TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unverified',
      recordedValue TEXT,
      verifiedValue TEXT,
      documentRef TEXT,
      documentHash TEXT,
      note TEXT,
      verifiedAt TEXT,
      verifiedBy TEXT,
      rawJson TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_studentDocVerif_student ON studentDocumentVerifications(studentId);
    CREATE INDEX IF NOT EXISTS idx_studentDocVerif_doc ON studentDocumentVerifications(studentId, documentType);

    CREATE TABLE IF NOT EXISTS studentIdCardRecords (
      id TEXT PRIMARY KEY,
      studentId TEXT NOT NULL,
      publicStudentId TEXT,
      issuedAt TEXT NOT NULL,
      issuedBy TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      session TEXT,
      className TEXT,
      snapshotJson TEXT,
      rawJson TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_studentIdCard_student ON studentIdCardRecords(studentId);
  `);
}

/**
 * P0 Gap #4: Startup crash recovery for interrupted atomic restore operations.
 * Reads `biddalok-restore-journal.json` before opening SQLite:
 * - If process crashed after SQLite COMMIT (`DB_COMMITTED`) before media swap finished,
 *   restores SQLite atomically from `preRestoreDbPath` (removing stale WAL/SHM files)
 *   so DB and media remain in a single consistent generation.
 * - Cleans up leftover staging directories and journal.
 */
function recoverInterruptedRestoreIfNeeded(activeDbPath) {
  try {
    const dbDir = path.dirname(activeDbPath);
    const journalPath = path.join(dbDir, 'biddalok-restore-journal.json');
    if (!fs.existsSync(journalPath)) return { recovered: false };

    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    const status = String(journal?.status || '').toUpperCase();
    const preRestoreDbPath = journal?.preRestoreDbPath;
    const stagedMediaDir = journal?.stagedMediaDir;
    const targetDbPath = journal?.activeDbPath || activeDbPath;

    let rolledBackDb = false;
    if (
      status === 'DB_COMMITTED' &&
      preRestoreDbPath &&
      fs.existsSync(preRestoreDbPath) &&
      fs.statSync(preRestoreDbPath).size > 0
    ) {
      for (const suffix of ['-wal', '-shm']) {
        const walFile = `${targetDbPath}${suffix}`;
        if (fs.existsSync(walFile)) {
          try { fs.unlinkSync(walFile); } catch {}
        }
      }
      fs.copyFileSync(preRestoreDbPath, targetDbPath);
      rolledBackDb = true;
      console.warn('[Biddalok Crash Recovery] Rolled back interrupted restore from pre-restore SQLite snapshot:', preRestoreDbPath);
    }

    if (stagedMediaDir && fs.existsSync(stagedMediaDir)) {
      try { fs.rmSync(stagedMediaDir, { recursive: true, force: true }); } catch {}
    }
    if (preRestoreDbPath && fs.existsSync(preRestoreDbPath)) {
      try { fs.unlinkSync(preRestoreDbPath); } catch {}
    }
    try { fs.unlinkSync(journalPath); } catch {}
    return { recovered: true, rolledBackDb, status };
  } catch (err) {
    console.error('[Biddalok Crash Recovery] Failed to process restore journal:', err);
    return { recovered: false, error: err?.message };
  }
}

function initDatabase(mainWindow) {
  const configPath = path.join(app.getPath('userData'), 'database-location-config.json');

  const getDefaultDbPath = () => {
    const defaultDir = path.join(app.getPath('userData'), 'Database');
    const dbPath = path.join(defaultDir, 'biddalok_offline.sqlite');
    
    if (!fs.existsSync(defaultDir)) {
      try {
        fs.mkdirSync(defaultDir, { recursive: true });
      } catch (e) {
        console.error('Failed to create default DB directory:', e);
      }
    }
    return dbPath;
  };

  const getActiveDbPath = () => {
    if (fs.existsSync(configPath)) {
      try {
        const conf = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (conf.dbPath && typeof conf.dbPath === 'string') {
          return conf.dbPath;
        }
      } catch (e) {
        console.error('Failed to read DB location config:', e);
      }
    }
    return getDefaultDbPath();
  };

  const currentPath = getActiveDbPath();

  // P0 Gap #4: Recover any crash-interrupted restore BEFORE opening SQLite
  recoverInterruptedRestoreIfNeeded(currentPath);

  if (Database) {
    try {
      db = new Database(currentPath);
      db.pragma('foreign_keys = ON');
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = FULL');
      db.pragma('busy_timeout = 5000');
      runMigrations(db);
      db.pragma('foreign_keys = ON');
      checkpointDatabase(db);
      console.log('SQLite Database initialized at:', currentPath);
    } catch (e) {
      console.error('Failed to initialize SQLite database:', e);
    }
  }

  function normalizeAuthDigits(raw) {
    const bnMap = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
    return String(raw || '').replace(/[০-৯]/g, (d) => bnMap[d] || d).replace(/\D/g, '');
  }

  function readInstitutionSettingsFromSqlite() {
    try {
      const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('institution');
      if (row && row.value) return JSON.parse(row.value);
    } catch {}
    return null;
  }

  // --- Auth IPC ---
  ipcMain.handle('auth:login', (event, username, password, hintEiin) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };
      
      const cleanUser = String(username || '').trim();
      const rawPass = String(password || '');
      const trimmedPass = rawPass.trim();

      const verifyUserPass = (candidate) =>
        candidate &&
        (verifyPasswordHash(rawPass, candidate.salt, candidate.passHash) ||
          (trimmedPass !== rawPass && verifyPasswordHash(trimmedPass, candidate.salt, candidate.passHash)));

      let user = db
        .prepare('SELECT * FROM auth_users WHERE lower(username) = lower(?) AND isActive = 1')
        .get(cleanUser);

      // Support logging in with Institution EIIN as an alias for an active super_admin account
      if (!user || !verifyUserPass(user)) {
        const inst = readInstitutionSettingsFromSqlite();
        const instEiin = normalizeAuthDigits(inst?.eiin) || normalizeAuthDigits(hintEiin);
        const inputEiin = normalizeAuthDigits(cleanUser);
        if (instEiin && inputEiin && instEiin === inputEiin) {
          const superAdmins = db
            .prepare("SELECT * FROM auth_users WHERE role = 'super_admin' AND isActive = 1 ORDER BY rowid ASC")
            .all();
          const matchedAdmin = superAdmins.find((admin) => verifyUserPass(admin));
          if (matchedAdmin) {
            user = matchedAdmin;
          }
        }
      }

      if (!user || !verifyUserPass(user)) {
        return { success: false, error: 'Invalid credentials' };
      }

      const token = generateSessionToken();
      const expiresAt = Date.now() + 8 * 60 * 60 * 1000; // 8 hours
      db.prepare('INSERT INTO auth_sessions (token, userId, expiresAt) VALUES (?, ?, ?)').run(token, user.id, expiresAt);

      return { 
        success: true, 
        token, 
        user: { id: user.id, username: user.username, role: user.role, mustChangePassword: !!user.mustChangePassword }
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:status', (event) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };

      const users = db
        .prepare('SELECT id, username, role, isActive, mustChangePassword FROM auth_users')
        .all();
      const activeCompletedAdmins = users.filter(
        (u) => u.role === 'super_admin' && Number(u.isActive) === 1 && !u.mustChangePassword
      );
      const hasCompletedAdmin = activeCompletedAdmins.length > 0;

      let persistedOnboarding = null;
      try {
        const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('onboardingState');
        if (row && row.value) {
          persistedOnboarding = JSON.parse(row.value);
        }
      } catch {}

      const inst = readInstitutionSettingsFromSqlite();
      const hasInstitution = Boolean(inst && (inst.name || inst.nameBn || inst.eiin));

      let state = 'NOT_STARTED';
      let currentStep = 1;
      if (hasCompletedAdmin) {
        state = 'COMPLETED';
        currentStep = 4;
      } else if (
        persistedOnboarding &&
        (persistedOnboarding.state === 'IN_PROGRESS' || persistedOnboarding.state === 'FAILED_RECOVERABLE')
      ) {
        state = persistedOnboarding.state;
        currentStep = Math.min(4, Math.max(1, Number(persistedOnboarding.currentStep || (hasInstitution ? 4 : 1))));
      } else if (hasInstitution) {
        state = 'IN_PROGRESS';
        currentStep = 4;
      }

      return {
        success: true,
        state,
        currentStep,
        hasCompletedAdmin,
        activeAdminCount: activeCompletedAdmins.length,
        userCount: users.length,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:set-user-active', (event, token, targetUserId, isActive) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };
      const actor = validateSession(token);
      if (!isAdminRole(actor)) {
        return { success: false, error: 'Unauthorized: Administrator privileges required.' };
      }
      const cleanTargetId = String(targetUserId || '').trim();
      if (!cleanTargetId) return { success: false, error: 'Target user ID required.' };
      if (cleanTargetId === actor.id && !isActive) {
        return { success: false, error: 'Cannot disable your own active administrator account.' };
      }
      const activeFlag = isActive ? 1 : 0;
      db.prepare('UPDATE auth_users SET isActive = ? WHERE id = ?').run(activeFlag, cleanTargetId);
      if (!activeFlag) {
        db.prepare('DELETE FROM auth_sessions WHERE userId = ?').run(cleanTargetId);
      }
      checkpointDatabase(db);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:setup', (event, username, password, bootstrapBundle) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };
      const cleanUser = String(username || '').trim();
      if (!cleanUser || !password) return { success: false, error: 'Username and password required' };

      const policy = validateDesktopPasswordPolicy(password);
      if (!policy.valid) {
        return { success: false, error: policy.error };
      }

      const cleanPass = String(password).trim();
      const salt = generateSalt();
      const passHash = hashPassword(cleanPass, salt);
      const token = generateSessionToken();
      const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
      let userId = 'usr_admin_001';
      let committedHeadmasterId = '';

      db.exec('BEGIN IMMEDIATE TRANSACTION');
      try {
        // Security gate: prevent unauthenticated re-onboarding / account takeover once an active admin exists
        const existingUsers = db.prepare('SELECT id, username, role, mustChangePassword, isActive FROM auth_users').all();
        const hasCompletedAdmin = existingUsers.some(
          (u) => u.role === 'super_admin' && Number(u.isActive) === 1 && !u.mustChangePassword
        );
        if (hasCompletedAdmin) {
          db.exec('ROLLBACK');
          return { success: false, error: 'Administrator onboarding is already completed. Use authenticated password change instead.' };
        }

        const legacyBootstrapAdmin = existingUsers.find((u) => u.role === 'super_admin' && u.mustChangePassword);
        userId = legacyBootstrapAdmin ? legacyBootstrapAdmin.id : 'usr_admin_001';

        if (legacyBootstrapAdmin) {
          db.prepare(
            'UPDATE auth_users SET username = ?, passHash = ?, salt = ?, role = ?, mustChangePassword = 0, isActive = 1 WHERE id = ?'
          ).run(cleanUser, passHash, salt, 'super_admin', userId);
        } else {
          db.prepare(
            'INSERT INTO auth_users (id, username, passHash, salt, role, mustChangePassword, isActive) VALUES (?, ?, ?, ?, ?, 0, 1)'
          ).run(userId, cleanUser, passHash, salt, 'super_admin');
        }

        // Narrowly scoped, atomic first-admin institutional & HR headmaster bootstrap
        if (bootstrapBundle && typeof bootstrapBundle === 'object') {
          const putSettingStmt = db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)');
          const instPayload =
            bootstrapBundle.institution && typeof bootstrapBundle.institution === 'object'
              ? { ...bootstrapBundle.institution }
              : null;

          // Idempotent single institution-head staff linkage inside the same SQLite transaction
          if (bootstrapBundle.headmasterStaff && typeof bootstrapBundle.headmasterStaff === 'object') {
            const incomingHead = { ...bootstrapBundle.headmasterStaff };
            const existingStaffRows = db.prepare('SELECT * FROM staff').all().map(parseSqliteRowToEntity).filter(Boolean);
            const existingHead = existingStaffRows.find(
              (s) =>
                (instPayload?.headmasterStaffId && s.id === instPayload.headmasterStaffId) ||
                (incomingHead.id && s.id === incomingHead.id) ||
                (incomingHead.pdsId && (s.pdsId === incomingHead.pdsId || s.customStaffId === incomingHead.pdsId)) ||
                s.role === 'headmaster'
            );
            const finalHeadId = existingHead?.id || incomingHead.id || 'staff_head_primary';
            const mergedHead = existingHead
              ? { ...existingHead, ...incomingHead, id: finalHeadId, role: 'headmaster', status: 'active' }
              : { ...incomingHead, id: finalHeadId, role: 'headmaster', status: 'active' };
            upsertSqliteTableRecords(db, 'staff', [mergedHead], 'merge_overwrite', new Map());
            committedHeadmasterId = finalHeadId;
            if (instPayload) {
              instPayload.headmasterStaffId = finalHeadId;
            }
          }

          if (instPayload) {
            putSettingStmt.run('institution', JSON.stringify(instPayload));
          }
          const bootstrapTableInfoCache = new Map();
          if (Array.isArray(bootstrapBundle.academicClasses) && bootstrapBundle.academicClasses.length > 0) {
            upsertSqliteTableRecords(db, 'academicClasses', bootstrapBundle.academicClasses, 'merge_overwrite', bootstrapTableInfoCache);
          }
          if (Array.isArray(bootstrapBundle.curriculums) && bootstrapBundle.curriculums.length > 0) {
            upsertSqliteTableRecords(db, 'curriculums', bootstrapBundle.curriculums, 'merge_overwrite', bootstrapTableInfoCache);
          }
          if (Array.isArray(bootstrapBundle.masterSubjects) && bootstrapBundle.masterSubjects.length > 0) {
            upsertSqliteTableRecords(db, 'masterSubjects', bootstrapBundle.masterSubjects, 'merge_overwrite', bootstrapTableInfoCache);
          }
          if (Array.isArray(bootstrapBundle.curriculumMappings) && bootstrapBundle.curriculumMappings.length > 0) {
            upsertSqliteTableRecords(db, 'curriculumMappings', bootstrapBundle.curriculumMappings, 'merge_overwrite', bootstrapTableInfoCache);
          }
          if (Array.isArray(bootstrapBundle.learnedLocations) && bootstrapBundle.learnedLocations.length > 0) {
            putSettingStmt.run('learnedLocations', JSON.stringify(bootstrapBundle.learnedLocations));
          }

          // Clear temporary onboarding draft after atomic commit
          db.prepare('DELETE FROM system_settings WHERE key = ?').run('onboardingDraft');
        }

        const onboardingPayload = JSON.stringify({
          state: 'COMPLETED',
          currentStep: 4,
          completedAt: new Date().toISOString(),
          adminUserId: userId,
        });
        db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(
          'onboardingState',
          onboardingPayload
        );

        db.prepare('INSERT INTO auth_sessions (token, userId, expiresAt) VALUES (?, ?, ?)').run(token, userId, expiresAt);
        db.exec('COMMIT');
      } catch (txErr) {
        try {
          if (db.inTransaction) db.exec('ROLLBACK');
        } catch {}
        throw txErr;
      }

      checkpointDatabase(db);

      // Durable read-back verification: guarantee committed credential, institution, and headmaster linkage
      const verifiedRow = db.prepare('SELECT * FROM auth_users WHERE id = ? AND isActive = 1').get(userId);
      if (!verifiedRow || !verifyPasswordHash(cleanPass, verifiedRow.salt, verifiedRow.passHash)) {
        return { success: false, error: 'Credential persistence verification failed after commit.' };
      }

      if (bootstrapBundle && typeof bootstrapBundle === 'object') {
        if (bootstrapBundle.institution) {
          const verifiedInstRow = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('institution');
          if (!verifiedInstRow || !verifiedInstRow.value) {
            return { success: false, error: 'Institution configuration read-back verification failed.' };
          }
        }
        if (committedHeadmasterId) {
          const verifiedHeadRow = db.prepare('SELECT id FROM staff WHERE id = ?').get(committedHeadmasterId);
          if (!verifiedHeadRow) {
            return { success: false, error: 'Institution head HR record read-back verification failed.' };
          }
        }
      }

      return {
        success: true,
        token,
        headmasterStaffId: committedHeadmasterId || undefined,
        user: { id: userId, username: cleanUser, role: 'super_admin', mustChangePassword: false }
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:change-password', (event, token, currentPassword, newPassword) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };
      const user = validateSession(token);
      if (!user) return { success: false, error: 'Unauthorized: Valid session required.' };

      const rawCur = String(currentPassword || '');
      const curOk =
        verifyPasswordHash(rawCur, user.salt, user.passHash) ||
        verifyPasswordHash(rawCur.trim(), user.salt, user.passHash);
      if (!curOk) {
        return { success: false, error: 'Current password is incorrect.' };
      }

      const policy = validateDesktopPasswordPolicy(newPassword);
      if (!policy.valid) {
        return { success: false, error: policy.error };
      }

      const newSalt = generateSalt();
      const newHash = hashPassword(String(newPassword).trim(), newSalt);
      db.prepare('UPDATE auth_users SET passHash = ?, salt = ?, mustChangePassword = 0 WHERE id = ?')
        .run(newHash, newSalt, user.id);

      // Invalidate all other sessions for this user except the current session token
      db.prepare('DELETE FROM auth_sessions WHERE userId = ? AND token != ?').run(user.id, token);
      checkpointDatabase(db);

      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:reset-password', (event, payload) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };

      const cleanUser = String(payload?.username || '').trim();
      const inputEiin = normalizeAuthDigits(payload?.eiin);
      const inputMobile = normalizeAuthDigits(payload?.mobile);
      const newPassword = String(payload?.newPassword || '').trim();

      const policy = validateDesktopPasswordPolicy(newPassword);
      if (!policy.valid) {
        return { success: false, error: policy.error };
      }

      const inst = readInstitutionSettingsFromSqlite();
      const storedEiin = normalizeAuthDigits(inst?.eiin);

      if (storedEiin && inputEiin !== storedEiin) {
        return { success: false, error: 'প্রতিষ্ঠানের EIIN নম্বর সঠিক নয়।' };
      }

      const validMobiles = new Set();
      if (inst?.mobile) validMobiles.add(normalizeAuthDigits(inst.mobile));
      if (inst?.headmasterMobile) validMobiles.add(normalizeAuthDigits(inst.headmasterMobile));
      try {
        const staffRows = db.prepare('SELECT mobile, designationId, rawJson FROM staff').all();
        for (const s of staffRows) {
          let parsed = null;
          try { parsed = s.rawJson ? JSON.parse(s.rawJson) : null; } catch {}
          const isHead =
            s.designationId === 'des_head_teacher' ||
            s.designationId === 'des_principal' ||
            parsed?.designation === 'Head Teacher' ||
            parsed?.designation === 'Principal' ||
            parsed?.designationBn === 'প্রধান শিক্ষক';
          if (isHead && (s.mobile || parsed?.mobile || parsed?.phone)) {
            validMobiles.add(normalizeAuthDigits(s.mobile || parsed?.mobile || parsed?.phone));
          }
        }
      } catch {}
      validMobiles.delete('');

      if (validMobiles.size > 0) {
        const mobileMatched = Array.from(validMobiles).some(
          (m) => m === inputMobile || (inputMobile.length >= 10 && m.endsWith(inputMobile.slice(-10)))
        );
        if (!mobileMatched) {
          return { success: false, error: 'প্রতিষ্ঠান বা প্রতিষ্ঠান প্রধানের নিবন্ধিত মোবাইল নম্বর মেলেনি।' };
        }
      }

      let targetUser = null;
      if (cleanUser) {
        targetUser = db
          .prepare('SELECT * FROM auth_users WHERE lower(username) = lower(?) AND isActive = 1')
          .get(cleanUser);
      }
      if (!targetUser) {
        targetUser = db
          .prepare("SELECT * FROM auth_users WHERE role = 'super_admin' AND isActive = 1 ORDER BY rowid ASC LIMIT 1")
          .get();
      }

      const newSalt = generateSalt();
      const newHash = hashPassword(newPassword, newSalt);

      if (targetUser) {
        db.prepare('UPDATE auth_users SET passHash = ?, salt = ?, mustChangePassword = 0, isActive = 1 WHERE id = ?')
          .run(newHash, newSalt, targetUser.id);
        db.prepare('DELETE FROM auth_sessions WHERE userId = ?').run(targetUser.id);
      } else {
        const fallbackUsername = cleanUser || 'admin';
        db.prepare(
          'INSERT INTO auth_users (id, username, passHash, salt, role, mustChangePassword, isActive) VALUES (?, ?, ?, ?, ?, 0, 1)'
        ).run('usr_admin_001', fallbackUsername, newHash, newSalt, 'super_admin');
        targetUser = { id: 'usr_admin_001', username: fallbackUsername };
      }

      try {
        db.prepare(
          'INSERT INTO audit_logs (id, timestamp, actor, command, resource, outcome, revision) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(
          `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          Date.now(),
          targetUser.username,
          'auth:reset-password',
          'auth_users',
          'SUCCESS',
          1
        );
      } catch {}

      checkpointDatabase(db);

      return { success: true, username: targetUser.username };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:logout', (event, token) => {
    try {
      validateSender(event);
      if (db && token) {
        db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // --- Narrow Domain IPC Boundary ---
  
    function getPrimaryMediaDir() {
      const userDataPath = app.getPath('userData');
      return path.join(userDataPath, 'biddalok_media');
    }

    function getSafetySnapshotsDir() {
      const dir = path.join(app.getPath('userData'), 'SafetySnapshots');
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      return dir;
    }

    function executeSqliteRestoreInternal(payload, rawMode, activeUser, options = {}) {
      if (!payload || typeof payload !== 'object') {
        throw new Error('Invalid backup payload object.');
      }
      const mode =
        rawMode === 'merge_keep_current' || rawMode === 'merge_overwrite' || rawMode === 'replace'
          ? rawMode
          : 'replace';

      // P0-03: Pre-validate ALL media entries and stage them to an isolated sibling directory
      // BEFORE mutating any SQLite table or touching existing biddalok_media files.
      const primaryMediaDir = getPrimaryMediaDir();
      const { validEntries: validatedMediaEntries, skippedKeys: skippedMediaKeys } =
        validateMediaFilesEntries(primaryMediaDir, payload.mediaFiles);
      const { stagingDir: stagedMediaDir, writtenCount: stagedMediaCount } =
        prepareStagedMediaDir(primaryMediaDir, validatedMediaEntries, mode);

      ensureDocumentsTable(db);
      // C-04: Guarantee canonical quarantineRecords table exists BEFORE restore FK check
      db.exec(`
        CREATE TABLE IF NOT EXISTS quarantineRecords (
          id TEXT PRIMARY KEY,
          entityType TEXT,
          originalId TEXT,
          reason TEXT,
          status TEXT,
          rawJson TEXT
        )
      `);

      // C-03: Create verified pre-restore SQLite snapshot & durable restore journal so that
      // if media directory swap fails AFTER SQLite COMMIT, SQLite rolls back atomically to
      // the exact prior generation (no mixed DB/media generation possible).
      const activeDbPath = getActiveDbPath();
      const restoreGen = `gen_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const preRestoreDbPath = `${activeDbPath}.pre-restore-${restoreGen}.sqlite`;
      const restoreJournalPath = path.join(path.dirname(activeDbPath), 'biddalok-restore-journal.json');
      let dbCommitted = false;

      checkpointDatabase(db);
      try {
        const escapedPrePath = preRestoreDbPath.replace(/'/g, "''");
        db.exec(`VACUUM INTO '${escapedPrePath}'`);
      } catch {
        if (fs.existsSync(activeDbPath)) {
          fs.copyFileSync(activeDbPath, preRestoreDbPath);
        }
      }
      if (!fs.existsSync(preRestoreDbPath) || fs.statSync(preRestoreDbPath).size <= 0) {
        if (stagedMediaDir && fs.existsSync(stagedMediaDir)) {
          try { fs.rmSync(stagedMediaDir, { recursive: true, force: true }); } catch {}
        }
        throw new Error('Restore aborted: failed to create verified pre-restore SQLite safety snapshot.');
      }

      fs.writeFileSync(
        restoreJournalPath,
        JSON.stringify({
          generation: restoreGen,
          status: 'STAGING',
          activeDbPath,
          preRestoreDbPath,
          primaryMediaDir,
          stagedMediaDir,
          startedAt: new Date().toISOString(),
        }),
        'utf8'
      );

      const restoredCounts = {};
      let totalUpserted = 0;
      let quarantinedFkCount = 0;

      // SQLite ignores PRAGMA foreign_keys inside a transaction; disable BEFORE BEGIN so
      // unordered cross-table restores can load rows, then enforce PRAGMA foreign_key_check
      // and PRAGMA quick_check BEFORE COMMIT so no orphan/corrupt row can survive!
      db.pragma('foreign_keys = OFF');
      db.exec('BEGIN EXCLUSIVE TRANSACTION');
      try {
        const tableInfoCache = new Map();
        const handledTables = new Set();

        for (const mapping of SQLITE_DOMAIN_TABLE_MAP) {
          const { payloadKey, tableName, legacyKey } = mapping;
          const tableExists = db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
            .get(tableName);
          if (!tableExists) continue;
          handledTables.add(tableName);

          if (mode === 'replace') {
            db.prepare(`DELETE FROM "${tableName}"`).run();
          }

          const incomingRows = Array.isArray(payload[payloadKey])
            ? payload[payloadKey]
            : legacyKey && Array.isArray(payload[legacyKey])
              ? payload[legacyKey]
              : [];

          if (incomingRows.length > 0) {
            const count = upsertSqliteTableRecords(db, tableName, incomingRows, mode, tableInfoCache);
            restoredCounts[payloadKey] = count;
            totalUpserted += count;
          } else {
            restoredCounts[payloadKey] = 0;
          }
        }

        // Handle any additional custom domain tables if present in sqlite_master
        for (const domain of ALL_PAYLOAD_DOMAINS) {
          if (handledTables.has(domain)) continue;
          const tableExists = db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
            .get(domain);
          if (!tableExists) continue;
          handledTables.add(domain);

          if (mode === 'replace') {
            db.prepare(`DELETE FROM "${domain}"`).run();
          }
          if (Array.isArray(payload[domain]) && payload[domain].length > 0) {
            const count = upsertSqliteTableRecords(db, domain, payload[domain], mode, tableInfoCache);
            restoredCounts[domain] = count;
            totalUpserted += count;
          }
        }

        // System settings
        if (payload.settings && typeof payload.settings === 'object') {
          if (mode === 'replace') {
            db.prepare('DELETE FROM system_settings').run();
          }
          const settingVerb = mode === 'merge_keep_current' ? 'INSERT OR IGNORE' : 'INSERT OR REPLACE';
          const settingStmt = db.prepare(`${settingVerb} INTO system_settings (key, value) VALUES (?, ?)`);
          for (const [k, v] of Object.entries(payload.settings)) {
            if (!k) continue;
            const serializedVal = typeof v === 'string' ? v : JSON.stringify(v);
            settingStmt.run(k, serializedVal);
          }
        }

        // Restore delegated / institutional user accounts safely
        const incomingUsers = Array.isArray(payload.authData?.users) ? payload.authData.users : [];
        let onboardingSession = null;

        if (options.isFreshOnboarding) {
          // Fresh machine onboarding recovery (verified 0 existing auth_users before entering transaction)
          let primaryAdminCreated = false;
          if (options.adminCreds && options.adminCreds.username && options.adminCreds.password) {
            const cleanAdminUser = String(options.adminCreds.username).trim();
            const policy = validateDesktopPasswordPolicy(options.adminCreds.password);
            if (!policy.valid) {
              throw new Error(policy.error);
            }
            const salt = generateSalt();
            const passHash = hashPassword(String(options.adminCreds.password).trim(), salt);
            const adminId = 'usr_admin_001';
            db.prepare(
              'INSERT OR REPLACE INTO auth_users (id, username, passHash, salt, role, mustChangePassword, isActive) VALUES (?, ?, ?, ?, ?, 0, 1)'
            ).run(adminId, cleanAdminUser, passHash, salt, 'super_admin');
            const token = generateSessionToken();
            const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
            db.prepare('INSERT INTO auth_sessions (token, userId, expiresAt) VALUES (?, ?, ?)').run(
              token,
              adminId,
              expiresAt
            );
            onboardingSession = {
              token,
              user: { id: adminId, username: cleanAdminUser, role: 'super_admin', mustChangePassword: false },
            };
            primaryAdminCreated = true;
          }

          for (const u of incomingUsers) {
            if (!u || !u.username || !u.passHash || !u.salt) continue;
            const cleanName = String(u.username).trim();
            if (!cleanName) continue;
            if (
              primaryAdminCreated &&
              onboardingSession &&
              cleanName.toLowerCase() === onboardingSession.user.username.toLowerCase()
            ) {
              continue;
            }
            const uid = sanitizeSafeId(u.id) || `usr_${crypto.randomBytes(6).toString('hex')}`;
            const role = u.role || 'teacher';
            db.prepare(
              'INSERT OR IGNORE INTO auth_users (id, username, passHash, salt, role, mustChangePassword, isActive) VALUES (?, ?, ?, ?, ?, ?, ?)'
            ).run(uid, cleanName, String(u.passHash), String(u.salt), role, u.mustChangePassword ? 1 : 0, u.isActive === false || u.isActive === 0 ? 0 : 1);

            if (!primaryAdminCreated && role === 'super_admin') {
              const token = generateSessionToken();
              const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
              db.prepare('INSERT INTO auth_sessions (token, userId, expiresAt) VALUES (?, ?, ?)').run(
                token,
                uid,
                expiresAt
              );
              onboardingSession = {
                token,
                user: { id: uid, username: cleanName, role: 'super_admin', mustChangePassword: false },
              };
              primaryAdminCreated = true;
            }
          }

          if (!primaryAdminCreated) {
            throw new Error(
              'এই ব্যাকআপে অ্যাডমিন লগইন হ্যাশ সংরক্ষিত নেই। অনুগ্রহ করে নতুন অ্যাডমিন ইউজারনেম ও পাসওয়ার্ড প্রদান করে রিস্টোর করুন।'
            );
          }
        } else if (incomingUsers.length > 0) {
          // Active authenticated session restore: never overwrite or lock out the currently active super_admin
          for (const u of incomingUsers) {
            if (!u || !u.username || !u.passHash || !u.salt) continue;
            const cleanName = String(u.username).trim();
            if (!cleanName) continue;
            if (
              activeUser &&
              (u.id === activeUser.id || cleanName.toLowerCase() === String(activeUser.username).toLowerCase())
            ) {
              continue;
            }
            const uid = sanitizeSafeId(u.id) || `usr_${crypto.randomBytes(6).toString('hex')}`;
            const userVerb =
              mode === 'merge_keep_current' || !options.restoreAuthCredentials
                ? 'INSERT OR IGNORE'
                : 'INSERT OR REPLACE';
            db.prepare(
              `${userVerb} INTO auth_users (id, username, passHash, salt, role, mustChangePassword, isActive) VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).run(
              uid,
              cleanName,
              String(u.passHash),
              String(u.salt),
              u.role || 'teacher',
              u.mustChangePassword ? 1 : 0,
              u.isActive === false || u.isActive === 0 ? 0 : 1
            );
          }
        }

        // C-04: Enforce referential integrity BEFORE committing.
        // Detect any foreign key violations, verify durable quarantine archival of each offending
        // row BEFORE deletion, and ABORT the entire restore if quarantine cannot be guaranteed.
        const fkViolations = db.pragma('foreign_key_check');
        if (Array.isArray(fkViolations) && fkViolations.length > 0) {
          const hasQuarantineTable = Boolean(
            db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='quarantineRecords'").get()
          );
          if (!hasQuarantineTable) {
            throw new Error(
              'Restore aborted: foreign key violations detected but canonical quarantineRecords table is missing.'
            );
          }

          const processedRowKeys = new Set();
          for (const v of fkViolations) {
            const tbl = String(v.table || '').replace(/[^a-zA-Z0-9_]/g, '');
            const rowid = v.rowid;
            if (!tbl || rowid === null || rowid === undefined) continue;
            const rk = `${tbl}::${rowid}`;
            if (processedRowKeys.has(rk)) continue;
            processedRowKeys.add(rk);

            const orphanRow = db.prepare(`SELECT * FROM "${tbl}" WHERE rowid = ?`).get(rowid);
            if (!orphanRow) {
              throw new Error(
                `Restore aborted: could not read orphaned row (table=${tbl}, rowid=${rowid}) for quarantine archival.`
              );
            }

            const qId = `quar_fk_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
            db.prepare(
              'INSERT OR REPLACE INTO quarantineRecords (id, entityType, originalId, reason, status, rawJson) VALUES (?, ?, ?, ?, ?, ?)'
            ).run(
              qId,
              tbl,
              String(orphanRow.id || rowid),
              `Foreign key violation on parent table ${v.parent} (fkid=${v.fkid}) during restore`,
              'quarantined',
              JSON.stringify({
                id: qId,
                sourceTable: tbl,
                parentTable: v.parent,
                fkid: v.fkid,
                quarantinedAt: new Date().toISOString(),
                originalRow: orphanRow,
              })
            );

            // Verify durable quarantine archival BEFORE deleting the offending orphan row
            const verifiedQuar = db.prepare('SELECT id FROM quarantineRecords WHERE id = ?').get(qId);
            if (!verifiedQuar) {
              throw new Error(`Restore aborted: quarantine archival verification failed for ${tbl}:${rowid}.`);
            }

            db.prepare(`DELETE FROM "${tbl}" WHERE rowid = ?`).run(rowid);
            quarantinedFkCount++;
          }

          const remainingFk = db.pragma('foreign_key_check');
          if (Array.isArray(remainingFk) && remainingFk.length > 0) {
            throw new Error(
              `Referential integrity check failed after quarantine (${remainingFk.length} unresolved FK violation(s)).`
            );
          }
        }

        const quickCheck = db.pragma('quick_check', { simple: true });
        if (quickCheck !== 'ok') {
          throw new Error(`SQLite integrity check failed before commit: ${quickCheck}`);
        }

        db.exec('COMMIT');
        dbCommitted = true;

        // C-03: Record DB_COMMITTED phase in journal before media directory swap
        try {
          fs.writeFileSync(
            restoreJournalPath,
            JSON.stringify({
              generation: restoreGen,
              status: 'DB_COMMITTED',
              activeDbPath,
              preRestoreDbPath,
              primaryMediaDir,
              stagedMediaDir,
              committedAt: new Date().toISOString(),
            }),
            'utf8'
          );
        } catch {}

        // Commit staged media directory atomically after SQLite commit
        commitStagedMediaDir(primaryMediaDir, stagedMediaDir);
        checkpointDatabase(db);

        // Both SQLite and media succeeded — remove pre-restore snapshot and journal
        try {
          if (fs.existsSync(preRestoreDbPath)) fs.rmSync(preRestoreDbPath, { force: true });
        } catch {}
        try {
          if (fs.existsSync(restoreJournalPath)) fs.rmSync(restoreJournalPath, { force: true });
        } catch {}

        return {
          success: true,
          restoredCount: totalUpserted,
          restoredCounts,
          mediaRestoredCount: stagedMediaCount,
          skippedMediaCount: skippedMediaKeys.length,
          skippedMediaKeys,
          quarantinedFkCount,
          onboardingSession,
        };
      } catch (txErr) {
        try {
          if (db && db.inTransaction) db.exec('ROLLBACK');
        } catch {}

        // C-03: If SQLite already committed before media swap threw, roll back SQLite to exact pre-restore generation!
        if (dbCommitted && fs.existsSync(preRestoreDbPath)) {
          try {
            try { if (db) db.close(); } catch {}
            for (const suffix of ['-wal', '-shm']) {
              const sidecar = `${activeDbPath}${suffix}`;
              if (fs.existsSync(sidecar)) {
                try { fs.rmSync(sidecar, { force: true }); } catch {}
              }
            }
            fs.copyFileSync(preRestoreDbPath, activeDbPath);
            db = new Database(activeDbPath);
            db.pragma('journal_mode = WAL');
            db.pragma('foreign_keys = ON');
          } catch (rollbackErr) {
            console.error('[SQLite Restore] Critical error rolling back SQLite after media swap failure:', rollbackErr);
          }
        }

        try {
          if (stagedMediaDir && fs.existsSync(stagedMediaDir)) {
            fs.rmSync(stagedMediaDir, { recursive: true, force: true });
          }
        } catch {}
        try {
          if (fs.existsSync(preRestoreDbPath)) fs.rmSync(preRestoreDbPath, { force: true });
        } catch {}
        try {
          if (fs.existsSync(restoreJournalPath)) fs.rmSync(restoreJournalPath, { force: true });
        } catch {}
        throw txErr;
      } finally {
        try {
          if (db) db.pragma('foreign_keys = ON');
        } catch {}
      }
    }

    ipcMain.handle('db:backup', (event, token) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };
        const user = validateSession(token);
        if (!user || (user.role !== 'super_admin' && user.role !== 'admin')) {
          return { success: false, error: 'Unauthorized' };
        }

        ensureDocumentsTable(db);
        db.exec('BEGIN DEFERRED TRANSACTION');
        const payload = {};
        const sqliteDomains = [];

        for (const domain of ALL_PAYLOAD_DOMAINS) {
          payload[domain] = [];
        }

        for (const mapping of SQLITE_DOMAIN_TABLE_MAP) {
          const { payloadKey, tableName } = mapping;
          try {
            const exists = db
              .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
              .get(tableName);
            if (!exists) continue;
            const rows = db.prepare(`SELECT * FROM "${tableName}"`).all();
            payload[payloadKey] = rows.map(parseSqliteRowToEntity).filter(Boolean);
            sqliteDomains.push(payloadKey);
          } catch {
            payload[payloadKey] = [];
          }
        }

        // System settings
        const settingsRows = db.prepare('SELECT key, value FROM system_settings').all();
        payload.settings = {};
        for (const r of settingsRows) {
          try {
            payload.settings[r.key] = JSON.parse(r.value);
          } catch {
            payload.settings[r.key] = r.value;
          }
        }

        // Media files (recursive directory-safe walk; never calls readFileSync on subdirectories)
        const primaryMediaFiles = collectMediaFilesRecursive(getPrimaryMediaDir());
        if (app.isPackaged === false) {
          const devMediaDir = path.join(process.cwd(), 'biddalok_media');
          if (path.resolve(devMediaDir) !== path.resolve(getPrimaryMediaDir()) && fs.existsSync(devMediaDir)) {
            const devFiles = collectMediaFilesRecursive(devMediaDir);
            payload.mediaFiles = { ...devFiles, ...primaryMediaFiles };
          } else {
            payload.mediaFiles = primaryMediaFiles;
          }
        } else {
          payload.mediaFiles = primaryMediaFiles;
        }

        // Auth data (salted PBKDF2 hashes preserved strictly inside AES-256-GCM encrypted archive)
        const users = db
          .prepare('SELECT id, username, role, isActive, mustChangePassword, passHash, salt FROM auth_users')
          .all()
          .map((u) => ({
            id: u.id,
            username: u.username,
            role: u.role,
            isActive: Boolean(u.isActive),
            mustChangePassword: Boolean(u.mustChangePassword),
            passHash: u.passHash,
            salt: u.salt,
          }));
        const primaryAdmin = users.find((u) => u.role === 'super_admin');
        payload.authData = {
          isOnboarded: users.length > 0,
          adminUser: primaryAdmin ? primaryAdmin.username : '',
          adminPassHash: primaryAdmin ? primaryAdmin.passHash : '',
          adminSalt: primaryAdmin ? primaryAdmin.salt : '',
          users,
        };

        // Audit events
        payload.auditEvents = db.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 1000').all();

        db.exec('COMMIT');
        return {
          success: true,
          engine: 'SQLITE_IPC_V2',
          sqliteDomains,
          payload,
        };
      } catch (e) {
        try {
          if (db && db.inTransaction) db.exec('ROLLBACK');
        } catch {}
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:save-backup-file', async (event, token, suggestedFileName, serializedContent) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };
        const user = validateSession(token);
        if (!user || (user.role !== 'super_admin' && user.role !== 'admin')) {
          return { success: false, error: 'Unauthorized' };
        }
        if (typeof serializedContent !== 'string' || serializedContent.length === 0) {
          return { success: false, error: 'Empty backup archive content.' };
        }
        const safeSuggested = Array.from(String(suggestedFileName || 'Biddalok_Backup.bdlk'))
          .map((ch) => (ch.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(ch) ? '_' : ch))
          .join('');
        const dialogResult = await dialog.showSaveDialog(mainWindow, {
          title: 'বিদ্যালোক ব্যাকআপ সংরক্ষণ করুন (Save Biddalok Encrypted Backup)',
          defaultPath: safeSuggested,
          filters: [
            { name: 'Biddalok Encrypted Archive (.bdlk)', extensions: ['bdlk'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        });
        if (dialogResult.canceled || !dialogResult.filePath) {
          return { success: false, canceled: true };
        }
        await fs.promises.writeFile(dialogResult.filePath, serializedContent, 'utf8');
        const stat = await fs.promises.stat(dialogResult.filePath);
        return {
          success: true,
          filePath: dialogResult.filePath,
          byteSize: stat.size,
        };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:restore', (event, token, payload, mode, options) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') {
          return { success: false, error: 'Unauthorized' };
        }
        return executeSqliteRestoreInternal(payload, mode, user, {
          isFreshOnboarding: false,
          restoreAuthCredentials: Boolean(options && options.restoreAuthCredentials),
        });
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:restore-onboarding', (event, payload, adminCreds) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };

        // Strict security gate: unauthenticated onboarding restore is ONLY permitted when 0 completed admins exist
        const existingUsers = db.prepare('SELECT id, role, mustChangePassword FROM auth_users').all();
        const hasCompletedAdmin = existingUsers.some(
          (u) => u.role === 'super_admin' && !u.mustChangePassword
        );
        if (hasCompletedAdmin) {
          return {
            success: false,
            error: 'Administrator onboarding is already completed. Log in as Super Admin to restore backups.',
          };
        }

        return executeSqliteRestoreInternal(payload, 'replace', null, {
          isFreshOnboarding: true,
          adminCreds: adminCreds || null,
        });
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:save-safety-snapshot', (event, token, snapshotId, serialized) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };

        const safeId = sanitizeSafeId(snapshotId);
        if (!safeId || typeof serialized !== 'string') {
          return { success: false, error: 'Invalid safety snapshot parameters.' };
        }
        const dir = getSafetySnapshotsDir();
        const filePath = path.join(dir, `${safeId}.json`);
        if (!isPathContained(filePath, dir)) {
          return { success: false, error: 'Security Exception: Invalid snapshot path.' };
        }
        fs.writeFileSync(filePath, serialized, 'utf8');
        return { success: true, path: filePath };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:read-safety-snapshot', (event, token, snapshotId) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };

        const safeId = sanitizeSafeId(snapshotId);
        if (!safeId) return { success: false, error: 'Invalid snapshot identifier.' };
        const dir = getSafetySnapshotsDir();
        const filePath = path.join(dir, `${safeId}.json`);
        if (!isPathContained(filePath, dir) || !fs.existsSync(filePath)) {
          return { success: false, error: 'Safety snapshot file not found.' };
        }
        const content = fs.readFileSync(filePath, 'utf8');
        return { success: true, content };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:delete-safety-snapshot', (event, token, snapshotId) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };

        const safeId = sanitizeSafeId(snapshotId);
        if (!safeId) return { success: false, error: 'Invalid snapshot identifier.' };
        const dir = getSafetySnapshotsDir();
        const filePath = path.join(dir, `${safeId}.json`);
        if (isPathContained(filePath, dir) && fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
        return { success: true };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:reset', (event, token) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized' };
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };

        db.pragma('foreign_keys = OFF');
        db.exec('BEGIN EXCLUSIVE TRANSACTION');

        const tablesToClear = new Set([
          ...SQLITE_DOMAIN_TABLE_MAP.map((m) => m.tableName),
          ...ALL_PAYLOAD_DOMAINS,
          'sync_outbox',
          'sync_metadata',
        ]);

        for (const tbl of tablesToClear) {
          const tableExists = db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
            .get(tbl);
          if (tableExists) {
            db.prepare(`DELETE FROM "${tbl}"`).run();
          }
        }
        db.prepare('DELETE FROM system_settings').run();
        db.exec('COMMIT');

        const mediaDir = getPrimaryMediaDir();
        if (fs.existsSync(mediaDir)) {
          try {
            fs.rmSync(mediaDir, { recursive: true, force: true });
          } catch {}
        }
        checkpointDatabase(db);
        return { success: true };
      } catch (e) {
        try {
          if (db && db.inTransaction) db.exec('ROLLBACK');
        } catch {}
        return { success: false, error: e.message };
      } finally {
        try {
          if (db) db.pragma('foreign_keys = ON');
        } catch {}
      }
    });

    
    ipcMain.handle('db:migrate-phase5-dryrun', (event, token) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        
        // Fetch legacy students
        const legacyStudents = db.prepare('SELECT rawJson FROM students').all().map(r => JSON.parse(r.rawJson));
        
        const mappings = [];
        const duplicateCount = 0;
        const orphanCount = 0;
        
        for (const ls of legacyStudents) {
           mappings.push({ originalId: ls.id, newStudentId: ls.id, name: ls.name });
        }

        return { success: true, payload: { total: legacyStudents.length, duplicates: duplicateCount, orphans: orphanCount, mappings } };
      } catch(e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:migrate-phase5-execute', (event, token) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        db.exec('BEGIN EXCLUSIVE TRANSACTION');
        
        const legacyStudents = db.prepare('SELECT rawJson FROM students').all().map(r => JSON.parse(r.rawJson));
        const insertStudent = db.prepare('INSERT OR REPLACE INTO students_v2 (id, studentId, name, nameBn, dateOfBirth, gender, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?)');
        const insertEnrollment = db.prepare('INSERT OR IGNORE INTO enrollments (id, studentId, sessionId, classId, sectionId, groupId, roll, status, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        
        let imported = 0;
        for (const ls of legacyStudents) {
          insertStudent.run(
            ls.id, ls.studentId || ls.id, ls.name, ls.nameBn || '', ls.dateOfBirth || '', ls.gender || '', JSON.stringify(ls)
          );
          
          if (ls.classId && ls.roll) {
            insertEnrollment.run(
              ls.id + '_enr', ls.id, ls.sessionId || 'legacy', ls.classId, ls.sectionId || '', ls.groupId || '', ls.roll, 'active', '{}'
            );
          }
          imported++;
        }
        
        db.exec('COMMIT');
        return { success: true, count: imported };
      } catch(e) {
        if (db.inTransaction) db.exec('ROLLBACK');
        return { success: false, error: e.message };
      }
    });

    
    ipcMain.handle('db:store-document', (event, token, docMeta, bufferData) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized.' };
        const user = validateSession(token);
        if (!user) return { success: false, error: 'Unauthorized: Valid session required.' };

        ensureDocumentsTable(db);

        const safeDocId = sanitizeSafeId(docMeta?.id);
        if (!safeDocId) return { success: false, error: 'Invalid document identifier.' };

        const rawExt = String(docMeta?.mimeType || '').split('/')[1]?.toLowerCase() || '';
        const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
        if (!ALLOWED_DOCUMENT_EXTS.has(ext)) {
          return { success: false, error: `Disallowed document MIME type: ${docMeta?.mimeType || 'unknown'}` };
        }
        
        const userDataPath = app.getPath('userData');
        const mediaDir = path.join(userDataPath, 'biddalok_media');
        if (!fs.existsSync(mediaDir)) {
          fs.mkdirSync(mediaDir, { recursive: true });
        }

        const storageKey = safeDocId + '.' + ext;
        const filePath = path.join(mediaDir, storageKey);
        if (!isPathContained(filePath, mediaDir)) {
          return { success: false, error: 'Security Exception: Path traversal blocked.' };
        }

        const buf = Buffer.isBuffer(bufferData)
          ? bufferData
          : ArrayBuffer.isView(bufferData)
            ? Buffer.from(bufferData.buffer, bufferData.byteOffset, bufferData.byteLength)
            : Buffer.from(bufferData);
        if (buf.length > 10 * 1024 * 1024) {
          return { success: false, error: 'Document exceeds 10MB size limit.' };
        }

        const hashSum = crypto.createHash('sha256');
        hashSum.update(buf);
        const sha256 = hashSum.digest('hex');

        if (docMeta.expectedSha256 && docMeta.expectedSha256 !== sha256) {
          throw new Error('Hash mismatch. File corrupted during transfer.');
        }

        fs.writeFileSync(filePath, buf);

        const createdAt = new Date().toISOString();
        const version = docMeta.version || 1;
        const rawJson = JSON.stringify({
          id: safeDocId,
          ownerType: docMeta.ownerType || '',
          ownerId: docMeta.ownerId || '',
          mimeType: docMeta.mimeType,
          byteSize: buf.length,
          sha256,
          storageKey,
          source: docMeta.source || 'upload',
          createdAt,
          version,
          status: 'active',
        });

        const stmt = db.prepare('INSERT OR REPLACE INTO documents (id, ownerType, ownerId, mimeType, byteSize, sha256, storageKey, source, createdAt, version, status, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        stmt.run(
          safeDocId,
          docMeta.ownerType || '',
          docMeta.ownerId || '',
          docMeta.mimeType,
          buf.length,
          sha256,
          storageKey,
          docMeta.source || 'upload',
          createdAt,
          version,
          'active',
          rawJson
        );

        return { success: true, sha256, storageKey, id: safeDocId };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:read-document', (event, token, documentId) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized.' };
        ensureDocumentsTable(db);

        const stmt = db.prepare('SELECT * FROM documents WHERE id = ? AND status = ?');
        const doc = stmt.get(documentId, 'active');
        if (!doc) {
          return { success: false, error: 'Document not found' };
        }

        // Only institution branding assets may be read without a session (e.g., login screen logo).
        // All student, staff, committee, and stipend evidence documents strictly require authentication.
        if (String(doc.ownerType || '').toLowerCase() !== 'institution') {
          const user = validateSession(token);
          if (!user) return { success: false, error: 'Unauthorized: Valid session required.' };
        }

        const userDataPath = app.getPath('userData');
        const mediaDir = path.join(userDataPath, 'biddalok_media');
        const filePath = path.join(mediaDir, path.basename(String(doc.storageKey || '')));
        if (!isPathContained(filePath, mediaDir)) {
          return { success: false, error: 'Security Exception: Invalid document storage path.' };
        }
        
        if (!fs.existsSync(filePath)) {
           return { success: false, error: 'File missing on disk' };
        }

        const buffer = fs.readFileSync(filePath);
        return { success: true, buffer, mimeType: doc.mimeType, sha256: doc.sha256 };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    
    ipcMain.handle('db:prepare-update', async (event, token) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        
        const userDataPath = app.getPath('userData');
        const dbPath = path.join(userDataPath, 'Database', 'biddalok_offline.sqlite');
        const backupPath = path.join(userDataPath, 'pre_upgrade_backup');
        
        // Quiesce writes
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        
        if (!fs.existsSync(backupPath)) fs.mkdirSync(backupPath, { recursive: true });
        
        if (fs.existsSync(dbPath)) {
           fs.copyFileSync(dbPath, path.join(backupPath, 'biddalok_offline.sqlite.bak'));
        }
        
        return { success: true, backupPath };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:invoke', (event, action, domain, payload, token) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not initialized' };

      const isSystemSettings = domain === 'system_settings';
      const isSettingsRead = isSystemSettings && (action === 'getAll' || action === 'getSettings');
      const isSettingsWrite = isSystemSettings && (action === 'insertOrReplace' || action === 'saveSettings');

      let user = null;
      if (token) {
        user = validateSession(token);
      }

      // Check whether initial administrator onboarding has been completed
      const authUserCountRow = db.prepare('SELECT COUNT(*) as count FROM auth_users').get();
      const isInitialOnboarding = !authUserCountRow || authUserCountRow.count === 0;

      // Strict default-deny:
      // - Unauthenticated reads are ONLY allowed for system_settings (login screen institution branding).
      // - Unauthenticated writes are ONLY allowed for system_settings during first-run onboarding (0 users).
      // - All student, staff, attendance, guardian, and outbox operations strictly require a valid session.
      const allowUnauthenticated = isSettingsRead || (isSettingsWrite && isInitialOnboarding);
      if (!user && !allowUnauthenticated) {
        return { success: false, error: 'Unauthorized: Valid session required.' };
      }

      const userId = user ? user.id : 'onboarding_bootstrap';
      const isPrivileged = Boolean(user && (user.role === 'super_admin' || user.role === 'admin'));
      if (user && user.mustChangePassword && action !== 'changePassword') { 
        return { success: false, error: 'Forbidden: Must change password first' }; 
      }
      
      db.prepare('INSERT INTO audit_logs (id, timestamp, actor, command, resource, outcome, revision) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), Date.now(), userId, action, domain, 'PENDING', 1);

      if (action === 'queryStudents') {
        const { filters, limit, offset } = payload;
        
        let sql = 'SELECT * FROM students WHERE 1=1';
        const params = [];

        if (filters.class && filters.class !== 'all') {
          sql += ' AND (classId = ? OR className = ?)';
          params.push(filters.class, filters.class);
        }
        if (filters.session && filters.session !== 'all') {
          sql += " AND (session = ? OR json_extract(rawJson, '$.sessionId') = ?)";
          params.push(filters.session, filters.session);
        }
        if (filters.year && filters.year !== 'all') {
          sql += " AND json_extract(rawJson, '$.year') = ?";
          params.push(filters.year);
        }
        if (filters.section && filters.section !== 'all') {
          sql += ' AND (sectionId = ? OR sectionName = ?)';
          params.push(filters.section, filters.section);
        }
        if (filters.group && filters.group !== 'all') {
          sql += ' AND (groupId = ? OR groupName = ?)';
          params.push(filters.group, filters.group);
        }
        if (filters.gender && filters.gender !== 'all') {
          sql += " AND json_extract(rawJson, '$.gender') = ?";
          params.push(filters.gender);
        }
        if (filters.roll) {
          sql += ' AND roll = ?';
          params.push(filters.roll);
        }
        if (filters.studentId) {
          sql += ' AND (studentId = ? OR json_extract(rawJson, \'$.studentId\') = ?)';
          params.push(filters.studentId, filters.studentId);
        }
        
        if (filters.searchTerm) {
          const term = '%' + filters.searchTerm.toLowerCase() + '%';
          sql += " AND (lower(name) LIKE ? OR json_extract(rawJson, '$.nameBn') LIKE ? OR lower(studentId) LIKE ? OR roll LIKE ?)";
          params.push(term, term, term, term);
        }

        // Count total
        const countSql = sql.replace('SELECT *', 'SELECT count(*) as total');
        const totalRow = db.prepare(countSql).get(...params);
        const total = totalRow.total;

        if (limit !== -1) {
          sql += ' LIMIT ? OFFSET ?';
          params.push(limit || 50, offset || 0);
        }
        
        const rows = db.prepare(sql).all(...params);
        const parsedRows = rows.map(r => r.rawJson ? JSON.parse(r.rawJson) : r);
        
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
          
        return { success: true, data: { data: parsedRows, total } };
      }

      // Helper for CR-07 on Electron: check if any examResult item/id belongs to a published/approved exam
      const getProtectedExamIds = () => {
        const protectedIds = new Set();
        const protectedNames = new Set();
        try {
          const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('examTerms');
          if (row && row.value) {
            const terms = JSON.parse(row.value);
            if (Array.isArray(terms)) {
              for (const t of terms) {
                const st = String(t?.status || '').toLowerCase();
                if (st === 'published' || st === 'approved' || st === 'locked' || t?.isPublished === true) {
                  if (t.id) protectedIds.add(String(t.id));
                  if (t.name) protectedNames.add(String(t.name).toLowerCase());
                }
              }
            }
          }
        } catch {}
        return { protectedIds, protectedNames };
      };

      const assertCanMutateExamResults = (itemsOrIds, isDeleteOp) => {
        const canEnterMarks = Boolean(user && (user.role === 'super_admin' || user.role === 'admin' || user.role === 'teacher'));
        if (!canEnterMarks) {
          throw new Error('Forbidden: Role does not have examination:marks_entry permission.');
        }
        if (user.role === 'super_admin') return;
        const { protectedIds, protectedNames } = getProtectedExamIds();
        if (protectedIds.size === 0 && protectedNames.size === 0) return;

        const recordsToCheck = [];
        if (isDeleteOp) {
          for (const id of itemsOrIds) {
            if (!id) continue;
            const existing = db.prepare('SELECT * FROM examResults WHERE id = ?').get(String(id));
            if (existing) recordsToCheck.push(parseSqliteRowToEntity(existing));
          }
        } else {
          for (const item of itemsOrIds) {
            if (item && typeof item === 'object') {
              recordsToCheck.push(item);
              if (item.id) {
                const existing = db.prepare('SELECT * FROM examResults WHERE id = ?').get(String(item.id));
                if (existing) recordsToCheck.push(parseSqliteRowToEntity(existing));
              }
            }
          }
        }

        for (const rec of recordsToCheck) {
          if (!rec) continue;
          const eid = rec.examId ? String(rec.examId) : '';
          const ename = rec.examName ? String(rec.examName).toLowerCase() : '';
          if ((eid && protectedIds.has(eid)) || (ename && protectedNames.has(ename))) {
            throw new Error('Forbidden: Published or approved exam results can only be modified or deleted by super_admin.');
          }
        }
      };

      const FINANCE_DOMAINS = new Set([
        'financialTransactions', 'accounts', 'fiscalPeriods', 'feeHeads',
        'invoices', 'invoiceLines', 'receipts', 'receiptAllocations',
        'journals', 'journalLines', 'concessions', 'refunds'
      ]);
      const PAYROLL_DOMAINS = new Set([
        'payPolicies', 'payrollRuns', 'payrollSlips', 'payrollDisbursements', 'payrollMonthlySheets'
      ]);
      const ADMIN_ONLY_WRITE_DOMAINS = new Set([
        'students', 'staff', 'guardians', 'student_guardians',
        'academicClasses', 'academicGroups', 'academicSections', 'academicSessions',
        'admissionYears', 'curriculums', 'curriculumMappings', 'masterSubjects',
        'classTeacherAssignments', 'subjectTeacherAssignments',
        'employmentTerms', 'holidays', 'leaveEntitlements',
        'policy_regulations', 'institution_profile_master', 'designation_master',
        'designation_subject_mappings', 'institution_designation_activations',
        'institution_subject_activations', 'quarantineRecords',
        'admissionCampaigns', 'admissionSeatPools', 'admissionSelectionRuns',
        'admissionOffers', 'admissionConversions',
        'attendanceDevices', 'attendanceDeviceUsers', 'attendanceShifts', 'attendanceCorrectionLogs'
      ]);
      const ADMISSION_TEACHER_WRITE_DOMAINS = new Set([
        'admissionTestPlans', 'admissionTestEntries'
      ]);
      const ADMISSION_STAFF_WRITE_DOMAINS = new Set([
        'admissionApplicants', 'admissionApplications', 'admissionDocumentChecks', 'admissionAuditLogs'
      ]);

      const assertSqliteDomainWriteAllowed = (targetDomain, targetTable, opAction, opPayload) => {
        if (targetTable === 'system_settings') {
          if (!user) {
            if (opAction === 'insertOrReplace' && isInitialOnboarding && opPayload?.key && ONBOARDING_WRITABLE_SETTING_KEYS.has(opPayload.key)) {
              return;
            }
            throw new Error('Forbidden: Setting key is not writable before administrator authentication.');
          }
          if (!isPrivileged) {
            throw new Error('Forbidden: Only admins can modify system settings.');
          }
          return;
        }

        if (!user || user.role === 'student') {
          throw new Error(`Forbidden: Role cannot modify ${targetDomain}`);
        }

        if (targetTable === 'examResults') {
          const isDel = opAction === 'delete' || opAction === 'bulkDelete';
          const list = isDel
            ? (Array.isArray(opPayload) ? opPayload : (opPayload?.ids || (opPayload?.id ? [opPayload.id] : [opPayload])))
            : (Array.isArray(opPayload) ? opPayload : (opPayload?.items || [opPayload]));
          assertCanMutateExamResults(list, isDel);
          return;
        }

        if (ADMIN_ONLY_WRITE_DOMAINS.has(targetTable) || ADMIN_ONLY_WRITE_DOMAINS.has(targetDomain)) {
          if (!isPrivileged) {
            throw new Error(`Forbidden: Only admins can modify ${targetDomain}`);
          }
          return;
        }

        if (ADMISSION_TEACHER_WRITE_DOMAINS.has(targetTable)) {
          if (!isPrivileged && user.role !== 'teacher') {
            throw new Error(`Forbidden: Admin or teacher role required to modify ${targetDomain}`);
          }
          if ((opAction === 'delete' || opAction === 'bulkDelete') && !isPrivileged) {
            throw new Error(`Forbidden: Only admins can delete records from ${targetDomain}`);
          }
          return;
        }

        if (ADMISSION_STAFF_WRITE_DOMAINS.has(targetTable)) {
          if (!isPrivileged && user.role !== 'teacher' && user.role !== 'staff') {
            throw new Error(`Forbidden: Admission write role required to modify ${targetDomain}`);
          }
          if ((opAction === 'delete' || opAction === 'bulkDelete') && !isPrivileged) {
            throw new Error(`Forbidden: Only admins can delete records from ${targetDomain}`);
          }
          return;
        }

        if (FINANCE_DOMAINS.has(targetTable) || PAYROLL_DOMAINS.has(targetTable)) {
          if (!isPrivileged && user.role !== 'accountant') {
            throw new Error(`Forbidden: Finance/Payroll role required to modify ${targetDomain}`);
          }
          if ((opAction === 'delete' || opAction === 'bulkDelete') && !isPrivileged) {
            throw new Error(`Forbidden: Only admins can delete records from ${targetDomain}`);
          }
          return;
        }

        if (targetTable === 'attendanceCorrectionLogs' && (opAction === 'delete' || opAction === 'bulkDelete' || opAction === 'replaceAll')) {
          throw new Error('Forbidden: Attendance correction audit logs are immutable and cannot be deleted.');
        }

        if (targetTable === 'faceConsentLogs' && (opAction === 'delete' || opAction === 'bulkDelete' || opAction === 'replaceAll')) {
          throw new Error('Forbidden: Biometric consent audit logs are immutable and cannot be deleted.');
        }

        if (targetTable === 'attendanceRawEvents' && (opAction === 'delete' || opAction === 'bulkDelete' || opAction === 'replaceAll')) {
          if (user.role !== 'super_admin') {
            throw new Error('Forbidden: Raw biometric attendance logs are immutable.');
          }
        }

        if ((opAction === 'delete' || opAction === 'bulkDelete') && !isPrivileged && targetTable !== 'communicationDrafts' && targetTable !== 'syncQueue' && targetTable !== 'messageQueue') {
          throw new Error(`Forbidden: Only admins can delete records from ${targetDomain}`);
        }
      };

      if (action === 'getAll') {
        const targetTable = resolveSqliteTableForDomain(domain);
        if (!targetTable) throw new Error('Invalid domain');

        const stmt = db.prepare(`SELECT * FROM "${targetTable}"`);
        const rows = stmt.all();
        let data = rows;
        if (targetTable === 'system_settings') {
          if (!user) {
            data = rows
              .filter(
                (r) =>
                  PUBLIC_BRANDING_SETTING_KEYS.has(r.key) ||
                  (isInitialOnboarding && r.key === 'onboardingDraft')
              )
              .map((r) => {
                if (r.key === 'institution') {
                  const pub = filterPublicInstitutionBranding(r.value);
                  return { key: r.key, value: JSON.stringify(pub || {}) };
                }
                return r;
              });
          } else if (!isPrivileged) {
            data = rows
              .filter((r) => NON_ADMIN_READABLE_SETTING_KEYS.has(r.key))
              .map((r) => {
                if (r.key === 'institution') {
                  const pub = filterPublicInstitutionBranding(r.value);
                  return { key: r.key, value: JSON.stringify(pub || {}) };
                }
                return r;
              });
          }
        } else if (targetTable === 'staff') {
          const parsed = rows.map(parseSqliteRowToEntity).filter(Boolean);
          const canViewFullHr = Boolean(user && (user.role === 'super_admin' || user.role === 'admin' || user.role === 'accountant'));
          if (canViewFullHr) {
            data = parsed;
          } else {
            data = parsed.map((s) => ({
              id: s.id,
              name: s.name,
              nameBn: s.nameBn,
              designation: s.designation,
              designationBn: s.designationBn,
              designationId: s.designationId,
              subject: s.subject,
              photo: s.photo,
              isActive: s.isActive,
              role: s.role,
            }));
          }
        } else {
          data = rows.map(parseSqliteRowToEntity).filter(Boolean);
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, data };
      }

      if (action === 'getById') {
        const targetTable = resolveSqliteTableForDomain(domain);
        if (!targetTable) throw new Error('Invalid domain');
        const targetId = typeof payload === 'string' ? payload : (payload?.id || '');
        if (!targetId) return { success: true, data: null };

        if (targetTable === 'system_settings') {
          if (!user && !PUBLIC_BRANDING_SETTING_KEYS.has(targetId) && !(isInitialOnboarding && targetId === 'onboardingDraft')) {
            return { success: true, data: null };
          }
          if (user && !isPrivileged && !NON_ADMIN_READABLE_SETTING_KEYS.has(targetId)) {
            return { success: true, data: null };
          }
          const row = db.prepare('SELECT key, value FROM system_settings WHERE key = ?').get(targetId);
          if (row && row.key === 'institution' && !isPrivileged && !isInitialOnboarding) {
            const pub = filterPublicInstitutionBranding(row.value);
            return { success: true, data: { key: row.key, value: JSON.stringify(pub || {}) } };
          }
          return { success: true, data: row || null };
        }

        const row = db.prepare(`SELECT * FROM "${targetTable}" WHERE id = ?`).get(targetId);
        let entity = row ? parseSqliteRowToEntity(row) : null;
        if (entity && targetTable === 'staff') {
          const canViewFullHr = Boolean(user && (user.role === 'super_admin' || user.role === 'admin' || user.role === 'accountant'));
          if (!canViewFullHr) {
            entity = {
              id: entity.id,
              name: entity.name,
              nameBn: entity.nameBn,
              designation: entity.designation,
              designationBn: entity.designationBn,
              designationId: entity.designationId,
              subject: entity.subject,
              photo: entity.photo,
              isActive: entity.isActive,
              role: entity.role,
            };
          }
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, data: entity };
      }

      if (action === 'getOutboxPending') {
        try {
          const rows = db.prepare("SELECT * FROM sync_outbox WHERE status = 'pending' ORDER BY createdAt ASC LIMIT 50").all();
          return { success: true, data: rows };
        } catch(e) {
          return { success: false, error: e.message };
        }
      }
      
      if (action === 'markOutboxSynced') {
        try {
          const opIds = payload.operationIds || [];
          if (opIds.length > 0) {
            const placeholders = opIds.map(() => '?').join(',');
            db.prepare(`UPDATE sync_outbox SET status = 'synced' WHERE operationId IN (${placeholders})`).run(...opIds);
          }
          return { success: true };
        } catch(e) {
          return { success: false, error: e.message };
        }
      }
      
      if (action === 'getPendingSyncCount') {
        try {
          const count = db.prepare("SELECT COUNT(*) as count FROM sync_outbox WHERE status = 'pending'").get().count;
          return { success: true, data: { count } };
        } catch(e) {
          return { success: true, data: { count: 0 } };
        }
      }
      
      if (action === 'insert' || action === 'insertOrReplace') {
        const targetTable = resolveSqliteTableForDomain(domain);
        if (!targetTable) throw new Error('Invalid domain');

        assertSqliteDomainWriteAllowed(domain, targetTable, 'insertOrReplace', payload);

        if (targetTable === 'system_settings') {
          let valStr = typeof payload.value === 'string' ? payload.value : JSON.stringify(payload.value);
          if (payload.key === 'institution') {
            const existingInstRow = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('institution');
            if (existingInstRow && existingInstRow.value) {
              valStr = preserveInstitutionProfileFields(existingInstRow.value, valStr);
            }
          }
          db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(payload.key, valStr);
          try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}
        } else {
          upsertSqliteTableRecords(db, targetTable, [payload], 'merge_overwrite', new Map());
          if (targetTable === 'examResults') {
            try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}
          }
        }
        
        // Outbox logging
        try {
          const opId = crypto.randomUUID();
          let instId = payload.institutionId;
          if (!instId) {
             const sysSettings = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('institution');
             if (sysSettings) {
               try { instId = JSON.parse(sysSettings.value).id; } catch(e) {}
             }
             if (!instId) instId = 'local_institution';
          }
          
          const deviceId = 'local_device';
          db.prepare(`
            INSERT INTO sync_outbox (
              operationId, deviceId, institutionId, actorId, domain, action, payload, baseServerRevision, createdAt, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(opId, deviceId, instId, userId, domain, 'upsert', JSON.stringify(payload), 1, new Date().toISOString(), 'pending');
        } catch (syncErr) {}
        
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, transactionId: Date.now().toString(), revisionId: 1 };
      }

      if (action === 'bulkInsertOrReplace') {
        const targetTable = resolveSqliteTableForDomain(domain);
        if (!targetTable) throw new Error('Invalid domain');

        const items = Array.isArray(payload) ? payload : (payload.items || []);
        assertSqliteDomainWriteAllowed(domain, targetTable, 'bulkInsertOrReplace', items);
        if (items.length === 0) return { success: true, count: 0 };

        if (targetTable === 'system_settings') {
          const stmt = db.prepare(
            'INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
          );
          const insertMany = db.transaction((entries) => {
            for (const entry of entries) {
              if (!entry || !entry.key) continue;
              const valStr = typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value);
              stmt.run(entry.key, valStr);
            }
          });
          insertMany(items);
          try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}
        } else {
          const tableInfoCache = new Map();
          const insertMany = db.transaction((list) => {
            upsertSqliteTableRecords(db, targetTable, list, 'merge_overwrite', tableInfoCache);
          });
          insertMany(items);
          if (targetTable === 'examResults') {
            try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}
          }
        }

        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, count: items.length };
      }

      if (action === 'replaceAll') {
        const targetTable = resolveSqliteTableForDomain(domain);
        if (!targetTable || targetTable === 'system_settings') throw new Error('Invalid domain');

        const items = Array.isArray(payload) ? payload : (payload.items || []);
        assertSqliteDomainWriteAllowed(domain, targetTable, 'replaceAll', items);

        const tableInfoCache = new Map();
        const replaceTx = db.transaction((list) => {
          db.prepare(`DELETE FROM "${targetTable}"`).run();
          if (list.length > 0) {
            upsertSqliteTableRecords(db, targetTable, list, 'merge_overwrite', tableInfoCache);
          }
        });
        replaceTx(items);
        try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}

        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, count: items.length };
      }

      const deleteSqliteStudentsWithDependencies = (rawIds) => {
        const cleanIds = Array.from(new Set((rawIds || []).filter((x) => typeof x === 'string' && x.trim().length > 0)));
        if (cleanIds.length === 0) return;
        const placeholders = cleanIds.map(() => '?').join(',');
        const hasSqliteTable = (tbl) =>
          Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tbl));

        if (hasSqliteTable('admissionConversions')) {
          db.prepare(`DELETE FROM "admissionConversions" WHERE studentId IN (${placeholders})`).run(...cleanIds);
        }
        if (hasSqliteTable('admissionApplications')) {
          db.prepare(
            `UPDATE "admissionApplications" SET finalStudentId = NULL, finalEnrollmentId = NULL WHERE finalStudentId IN (${placeholders})`
          ).run(...cleanIds);
        }
        if (hasSqliteTable('admissionTestEntries')) {
          db.prepare(
            `DELETE FROM "admissionTestEntries" WHERE applicantId IN (${placeholders}) OR applicationId IN (${placeholders})`
          ).run(...cleanIds, ...cleanIds);
        }
        if (hasSqliteTable('ccaClubMembers')) {
          db.prepare(`DELETE FROM "ccaClubMembers" WHERE studentId IN (${placeholders})`).run(...cleanIds);
        }
        if (hasSqliteTable('ccaEventParticipants')) {
          db.prepare(`DELETE FROM "ccaEventParticipants" WHERE studentId IN (${placeholders})`).run(...cleanIds);
        }
        if (hasSqliteTable('ccaTeamEntries')) {
          db.prepare(`DELETE FROM "ccaTeamEntries" WHERE captainStudentId IN (${placeholders})`).run(...cleanIds);
        }
        if (hasSqliteTable('ccaDailyAssemblyLogs')) {
          db.prepare(
            `DELETE FROM "ccaDailyAssemblyLogs" WHERE scriptureReaderStudentId IN (${placeholders}) OR oathReaderStudentId IN (${placeholders})`
          ).run(...cleanIds, ...cleanIds);
        }
        if (hasSqliteTable('enrollments')) {
          db.prepare(`DELETE FROM "enrollments" WHERE studentId IN (${placeholders})`).run(...cleanIds);
        }
        db.prepare(`DELETE FROM "students" WHERE id IN (${placeholders})`).run(...cleanIds);
      };

      if (action === 'delete') {
        const targetTable = resolveSqliteTableForDomain(domain);
        if (!targetTable) throw new Error('Invalid domain');

        const targetId = typeof payload === 'string' ? payload : (payload.id || '');
        assertSqliteDomainWriteAllowed(domain, targetTable, 'delete', targetId);

        if (targetId) {
          if (targetTable === 'system_settings') {
            db.prepare('DELETE FROM system_settings WHERE key = ?').run(targetId);
          } else if (targetTable === 'students') {
            const delStudentTx = db.transaction((sid) => {
              deleteSqliteStudentsWithDependencies([sid]);
            });
            delStudentTx(targetId);
          } else {
            db.prepare(`DELETE FROM "${targetTable}" WHERE id = ?`).run(targetId);
          }
          if (targetTable === 'examResults' || targetTable === 'students') {
            try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}
          }
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true };
      }

      if (action === 'bulkDelete') {
        const targetTable = resolveSqliteTableForDomain(domain);
        if (!targetTable) throw new Error('Invalid domain');

        const ids = Array.isArray(payload) ? payload : (payload.ids || []);
        assertSqliteDomainWriteAllowed(domain, targetTable, 'bulkDelete', ids);

        if (ids.length > 0) {
          const placeholders = ids.map(() => '?').join(',');
          if (targetTable === 'system_settings') {
            db.prepare(`DELETE FROM system_settings WHERE key IN (${placeholders})`).run(...ids);
          } else if (targetTable === 'students') {
            const bulkDelStudentsTx = db.transaction((sids) => {
              deleteSqliteStudentsWithDependencies(sids);
            });
            bulkDelStudentsTx(ids);
          } else {
            db.prepare(`DELETE FROM "${targetTable}" WHERE id IN (${placeholders})`).run(...ids);
          }
          if (targetTable === 'examResults' || targetTable === 'students') {
            try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}
          }
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, count: ids.length };
      }

      if (action === 'transaction') {
        const operations = Array.isArray(payload?.operations) ? payload.operations : [];
        const preconditions = Array.isArray(payload?.preconditions) ? payload.preconditions : [];
        if (operations.length === 0 && preconditions.length === 0) {
          return { success: true, data: { success: true, count: 0 } };
        }

        // Pre-validate every operation's target table and RBAC permissions BEFORE mutating SQLite
        const resolvedOps = operations.map((op) => {
          const targetTable = resolveSqliteTableForDomain(op.domain);
          if (!targetTable) throw new Error(`Invalid domain in transaction: ${op.domain}`);
          const mappedAction =
            op.type === 'put' ? 'insertOrReplace'
              : op.type === 'bulkPut' ? 'bulkInsertOrReplace'
              : op.type;
          const checkPayload = op.type === 'delete' ? op.id : op.type === 'bulkDelete' ? op.ids : op.payload;
          assertSqliteDomainWriteAllowed(op.domain, targetTable, mappedAction, checkPayload);
          return { ...op, targetTable };
        });

        const resolvedPreconditions = preconditions.map((pre) => {
          const targetTable = resolveSqliteTableForDomain(pre.domain);
          if (!targetTable) throw new Error(`Invalid precondition domain in transaction: ${pre.domain}`);
          return { ...pre, targetTable };
        });

        const tableInfoCache = new Map();
        const runBatch = db.transaction((ops, pres) => {
          // Authoritative OCC conflict detection BEFORE applying any mutation
          for (const pre of pres) {
            let currentJson;
            if (pre.targetTable === 'system_settings') {
              const row = db.prepare('SELECT key, value FROM system_settings WHERE key = ?').get(pre.id);
              currentJson = row ? JSON.stringify(row) : null;
            } else {
              const row = db.prepare(`SELECT * FROM "${pre.targetTable}" WHERE id = ?`).get(pre.id);
              const entity = row ? parseSqliteRowToEntity(row) : null;
              currentJson = entity ? JSON.stringify(entity) : null;
            }
            if (currentJson !== pre.expectedJson) {
              throw new Error(
                `CONFLICT: Concurrent modification detected on ${pre.domain}:${pre.id}. Transaction aborted to prevent lost update.`
              );
            }
          }

          for (const op of ops) {
            if (op.targetTable === 'system_settings') {
              if (op.type === 'put' && op.payload?.key) {
                const valStr = typeof op.payload.value === 'string' ? op.payload.value : JSON.stringify(op.payload.value);
                db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(op.payload.key, valStr);
              } else if (op.type === 'delete' && op.id) {
                db.prepare('DELETE FROM system_settings WHERE key = ?').run(op.id);
              }
              continue;
            }
            if (op.type === 'put') {
              upsertSqliteTableRecords(db, op.targetTable, [op.payload], 'merge_overwrite', tableInfoCache);
            } else if (op.type === 'bulkPut' && Array.isArray(op.payload) && op.payload.length > 0) {
              upsertSqliteTableRecords(db, op.targetTable, op.payload, 'merge_overwrite', tableInfoCache);
            } else if (op.type === 'replaceAll' && Array.isArray(op.payload)) {
              db.prepare(`DELETE FROM "${op.targetTable}"`).run();
              if (op.payload.length > 0) {
                upsertSqliteTableRecords(db, op.targetTable, op.payload, 'merge_overwrite', tableInfoCache);
              }
            } else if (op.type === 'delete' && op.id) {
              if (op.targetTable === 'students') {
                deleteSqliteStudentsWithDependencies([op.id]);
              } else {
                db.prepare(`DELETE FROM "${op.targetTable}" WHERE id = ?`).run(op.id);
              }
            } else if (op.type === 'bulkDelete' && Array.isArray(op.ids) && op.ids.length > 0) {
              if (op.targetTable === 'students') {
                deleteSqliteStudentsWithDependencies(op.ids);
              } else {
                const placeholders = op.ids.map(() => '?').join(',');
                db.prepare(`DELETE FROM "${op.targetTable}" WHERE id IN (${placeholders})`).run(...op.ids);
              }
            }
          }
        });
        runBatch(resolvedOps, resolvedPreconditions);
        try { db.pragma('wal_checkpoint(PASSIVE)'); } catch {}

        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, data: { success: true, count: resolvedOps.length } };
      }

      if (action === 'createPreUpgradeBackup') {
        if (!isPrivileged) {
          throw new Error('Forbidden: Only admins can create pre-upgrade backups');
        }
        const rev = Number(payload?.revision || 0);
        const activeDbPath = getActiveDbPath();
        const backupDir = path.join(path.dirname(activeDbPath), 'pre_upgrade_backups');
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true });
        }
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = path.join(backupDir, `biddalok_pre_upgrade_r${rev}_${ts}.sqlite`);
        checkpointDatabase(db);
        try {
          const escaped = backupPath.replace(/'/g, "''");
          db.exec(`VACUUM INTO '${escaped}'`);
        } catch {
          if (fs.existsSync(activeDbPath)) {
            fs.copyFileSync(activeDbPath, backupPath);
          }
        }
        const stat = fs.existsSync(backupPath) ? fs.statSync(backupPath) : null;
        if (!stat || stat.size <= 0) {
          throw new Error('Pre-upgrade safety backup verification failed (0 bytes).');
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, data: { backedUp: true, path: backupPath, sizeBytes: stat.size, mode: 'sqlite' } };
      }

      throw new Error(`Unsupported action ${action}`);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('db:get-location-info', async (event) => {
    try {
      validateSender(event);
      const activePath = getActiveDbPath();
      const defaultPath = getDefaultDbPath();
      const exists = fs.existsSync(activePath);
      const sizeBytes = exists ? fs.statSync(activePath).size : 0;
      return {
        success: true,
        path: activePath,
        directory: path.dirname(activePath),
        isCustom: path.resolve(activePath) !== path.resolve(defaultPath),
        exists,
        sizeBytes,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('db:open-folder', async (event, token) => {
    try {
      validateSender(event);
      const user = validateSession(token);
      if (!user || user.role !== 'super_admin') {
        return { success: false, error: 'Unauthorized: Super Admin session required.' };
      }
      const activePath = getActiveDbPath();
      if (fs.existsSync(activePath) && shell && typeof shell.showItemInFolder === 'function') {
        shell.showItemInFolder(activePath);
      } else if (shell && typeof shell.openPath === 'function') {
        await shell.openPath(path.dirname(activePath));
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('db:select-location', async (event, token) => {
    try {
      validateSender(event);
      const user = validateSession(token);
      if (!user || user.role !== 'super_admin') {
        return { success: false, error: 'Unauthorized: Super Admin session required.' };
      }
      if (!dialog || typeof dialog.showOpenDialog !== 'function') {
        return { success: false, error: 'Native folder dialog unavailable.' };
      }
      const result = await dialog.showOpenDialog(mainWindow || undefined, {
        title: 'বিদ্যালোক ডাটাবেজ সংরক্ষণের ফোল্ডার নির্বাচন করুন',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return { success: false, canceled: true };
      }
      const chosenDir = result.filePaths[0];
      const nextDbPath = path.join(chosenDir, 'biddalok_offline.sqlite');
      const prevDbPath = getActiveDbPath();

      if (path.resolve(nextDbPath) === path.resolve(prevDbPath)) {
        return { success: true, path: nextDbPath, directory: chosenDir };
      }

      if (db) {
        checkpointDatabase(db);
        db.close();
        db = null;
      }

      if (fs.existsSync(prevDbPath)) {
        fs.copyFileSync(prevDbPath, nextDbPath);
      }

      fs.writeFileSync(configPath, JSON.stringify({ dbPath: nextDbPath }, null, 2), 'utf8');

      if (Database) {
        db = new Database(nextDbPath);
        db.pragma('foreign_keys = ON');
        db.pragma('journal_mode = WAL');
        db.pragma('synchronous = FULL');
        db.pragma('busy_timeout = 5000');
        runMigrations(db);
        db.pragma('foreign_keys = ON');
        checkpointDatabase(db);
      }

      return { success: true, path: nextDbPath, directory: chosenDir };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

function checkpointDatabase(dbInstance) {
  if (!dbInstance) return;
  try {
    dbInstance.pragma('wal_checkpoint(TRUNCATE)');
  } catch {}
}

function closeDatabase() {
  if (db) {
    try {
      checkpointDatabase(db);
      db.close();
    } catch (e) {
      console.error('Error closing SQLite database cleanly:', e);
    } finally {
      db = null;
    }
  }
}

function getDbInstance() {
  return db;
}

module.exports = { initDatabase, closeDatabase, getDbInstance, validateSender, validateSession };
