import {
  AcademicClass,
  AcademicWingId,
  CurriculumDefinition,
  CurriculumSubjectMapping,
  Institution,
  InstitutionSubtype,
  InstitutionType,
  MasterSubject,
  StaffDesignationItem,
  StaffMember,
  StaffSubjectItem,
  User,
} from '../types';
import { LocationItem } from '../constants/bdLocations';
import {
  ALL_INSTITUTION_PROFILES,
  INSTITUTION_PROFILE_SCHEMA_VERSION,
  INSTITUTION_TYPE_CATALOG,
  buildClassesForInstitutionProfile,
  getInstitutionProfile,
  getSubtypesForInstitutionType,
  validateInstitutionIdentifiers,
} from '../constants/institutionProfiles';
import {
  GLOBAL_DESIGNATION_MASTER,
  GLOBAL_DESIGNATION_SUBJECT_MAPPINGS,
  POLICY_REGULATIONS,
} from '../data/educationPolicyMaster';
import { ALL_CURRICULUM_DEFINITIONS, COMPLETE_MASTER_SUBJECT_DIRECTORY } from '../data/curriculumCatalogMaster';
import { defaultCurriculumMappings } from '../data/defaultCurriculumData';
import { defaultStaffSubjects } from '../data/defaultStaffMaster';
import { buildIdempotentProfileActivation, resolveEffectiveLevels } from './masterActivationService';
import { buildAutomaticCurriculumActivation } from './curriculumActivationService';
import { DatabaseProvider } from '../db/DatabaseProvider';
import {
  db as dexieDb,
  syncClassesToDexie,
  syncCurriculumMappingsToDexie,
  syncCurriculumsToDexie,
  syncEducationPolicyMasterToDexie,
  syncInstitutionActivationsToDexie,
  syncMasterSubjectsToDexie,
  syncStaffMemberToDexie,
} from '../db/database';
import { isDesktopApp } from '../store/sqliteBridge';
import { useAppStore } from '../store/useAppStore';
import {
  OnboardingProgressRecord,
  OnboardingStatus,
  persistUsersDurably,
  readIdbAuthVault,
  resolveCanonicalLocalAdminAuth,
  saveHashedLocalAdminAuth,
  useAuthStore,
  writeIdbAuthVault,
} from '../store/useAuthStore';
import { MIN_PASSWORD_LENGTH, validatePassword } from '../security/passwordPolicy';
import { verifyPassword } from '../utils/security';
import { recordAuditEvent } from '../security/auditLog';

export const ONBOARDING_DRAFT_SETTING_KEY = 'onboardingDraft';
export const CANONICAL_HEADMASTER_STAFF_ID = 'staff_head_primary';

export interface OnboardingSetupDraft {
  institutionType: InstitutionType;
  institutionSubtype: InstitutionSubtype;
  academicWings: AcademicWingId[];
  name: string;
  nameBn: string;
  eiin: string;
  mpoCode: string;
  schoolCode: string;
  emisCode: string;
  collegeCode: string;
  madrasahCode: string;
  board: string;
  established: string;
  logoUrl: string;
  headmasterName: string;
  headmasterNameBn: string;
  headmasterPdsId: string;
  headmasterDesignationId: string;
  headmasterTitle: string;
  headmasterTitleBn: string;
  headmasterSignature: string;
  district: string;
  districtId: string;
  upazila: string;
  upazilaId: string;
  union: string;
  unionId: string;
  postOffice: string;
  postOfficeId: string;
  houseNo: string;
  para: string;
  customLocations: LocationItem[];
  mobile: string;
  email: string;
  website: string;
  examCenter: string;
  examCenterBn: string;
  adminUsername?: string;
  isUsernameCustomized?: boolean;
  updatedAt: string;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export interface OnboardingBootstrapBundle {
  institution: Institution;
  academicClasses: AcademicClass[];
  curriculums: CurriculumDefinition[];
  masterSubjects: MasterSubject[];
  curriculumMappings: CurriculumSubjectMapping[];
  subjects: ReturnType<typeof buildAutomaticCurriculumActivation>['subjects'];
  staffDesignations: StaffDesignationItem[];
  staffSubjects: StaffSubjectItem[];
  designationActivations: ReturnType<typeof buildIdempotentProfileActivation>['designationActivations'];
  subjectActivations: ReturnType<typeof buildIdempotentProfileActivation>['subjectActivations'];
  headmasterStaff: StaffMember | null;
  learnedLocations: LocationItem[] | null;
}

export interface CompleteOnboardingResult {
  success: true;
  adminUserId: string;
  adminUsername: string;
  headmasterStaffId: string | null;
  institution: Institution;
}

export class OnboardingStateError extends Error {
  public readonly code:
    | 'INVALID_TRANSITION'
    | 'ONBOARDING_ALREADY_COMPLETED'
    | 'VALIDATION_FAILED'
    | 'PERSISTENCE_FAILED'
    | 'READBACK_FAILED';

  constructor(
    code: OnboardingStateError['code'],
    message: string
  ) {
    super(message);
    this.name = 'OnboardingStateError';
    this.code = code;
  }
}

const VALID_TRANSITIONS: Record<OnboardingStatus, ReadonlyArray<OnboardingStatus>> = {
  NOT_STARTED: ['IN_PROGRESS', 'COMMITTING', 'COMPLETED'],
  IN_PROGRESS: ['IN_PROGRESS', 'COMMITTING', 'FAILED_RECOVERABLE', 'COMPLETED'],
  COMMITTING: ['COMPLETED', 'FAILED_RECOVERABLE'],
  FAILED_RECOVERABLE: ['IN_PROGRESS', 'COMMITTING', 'FAILED_RECOVERABLE'],
  COMPLETED: [],
};

export function isValidOnboardingTransition(
  from: OnboardingStatus,
  to: OnboardingStatus
): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertValidOnboardingTransition(
  from: OnboardingStatus,
  to: OnboardingStatus
): void {
  if (from === 'COMPLETED') {
    throw new OnboardingStateError(
      'ONBOARDING_ALREADY_COMPLETED',
      'Administrator onboarding is already completed. Use authenticated password change instead.'
    );
  }
  if (!isValidOnboardingTransition(from, to)) {
    throw new OnboardingStateError(
      'INVALID_TRANSITION',
      `Invalid onboarding state transition: ${from} -> ${to}.`
    );
  }
}

export function computeBilingualAddress(
  draft: Pick<
    OnboardingSetupDraft,
    'houseNo' | 'para' | 'postOffice' | 'union' | 'upazila' | 'district'
  >,
  locations: LocationItem[]
): { addressBn: string; addressEn: string } {
  const partsBn: string[] = [];
  if (draft.houseNo?.trim()) partsBn.push(`হোল্ডিং: ${draft.houseNo.trim()}`);
  if (draft.para?.trim()) partsBn.push(draft.para.trim());
  if (draft.postOffice?.trim()) partsBn.push(`ডাকঘর: ${draft.postOffice.trim()}`);
  if (draft.union?.trim()) partsBn.push(`ইউনিয়ন: ${draft.union.trim()}`);
  if (draft.upazila?.trim()) partsBn.push(`উপজেলা: ${draft.upazila.trim()}`);
  if (draft.district?.trim()) partsBn.push(`জেলা: ${draft.district.trim()}`);

  const getEn = (nameOrBn: string, typePrefix?: string) => {
    if (!nameOrBn) return '';
    const loc = (locations || []).find(
      (l) =>
        (l.name === nameOrBn || l.nameBn === nameOrBn || l.id === nameOrBn) &&
        (!typePrefix || l.id.startsWith(typePrefix))
    );
    return loc ? loc.name : nameOrBn;
  };

  const distEn = getEn(draft.district, 'dist_');
  const upzEn = getEn(draft.upazila, 'upz_');
  const uniEn = getEn(draft.union, 'uni_');
  const poEn = getEn(draft.postOffice, 'po_');

  const partsEn: string[] = [];
  if (draft.houseNo?.trim()) partsEn.push(`Holding: ${draft.houseNo.trim()}`);
  if (draft.para?.trim()) partsEn.push(draft.para.trim());
  if (poEn.trim()) partsEn.push(`Post: ${poEn.trim()}`);
  if (uniEn.trim()) partsEn.push(`Union: ${uniEn.trim()}`);
  if (upzEn.trim()) partsEn.push(`Upazila: ${upzEn.trim()}`);
  if (distEn.trim()) partsEn.push(`District: ${distEn.trim()}`);

  return {
    addressBn: partsBn.join(', '),
    addressEn: partsEn.join(', '),
  };
}

export function validateStep1Draft(
  draft: Pick<OnboardingSetupDraft, 'institutionType' | 'institutionSubtype'>,
  isBn: boolean
): ValidationResult {
  const validType = INSTITUTION_TYPE_CATALOG.some((t) => t.type === draft.institutionType);
  if (!validType) {
    return {
      valid: false,
      error: isBn
        ? 'অনুগ্রহ করে একটি বৈধ প্রতিষ্ঠানের ধরন নির্বাচন করুন।'
        : 'Please select a valid institution type.',
    };
  }
  const subtypes = getSubtypesForInstitutionType(draft.institutionType);
  const validSubtype = subtypes.some((s) => s.subtype === draft.institutionSubtype);
  if (!validSubtype) {
    return {
      valid: false,
      error: isBn
        ? 'অনুগ্রহ করে একটি বৈধ উপধরন নির্বাচন করুন।'
        : 'Please select a valid institution subtype.',
    };
  }
  return { valid: true };
}

export function validateStep2Draft(
  draft: Pick<
    OnboardingSetupDraft,
    | 'institutionType'
    | 'institutionSubtype'
    | 'name'
    | 'nameBn'
    | 'eiin'
    | 'mpoCode'
    | 'schoolCode'
    | 'emisCode'
    | 'collegeCode'
    | 'madrasahCode'
  >,
  isBn: boolean
): ValidationResult {
  const step1 = validateStep1Draft(draft, isBn);
  if (!step1.valid) return step1;

  if (!draft.name?.trim() && !draft.nameBn?.trim()) {
    return {
      valid: false,
      error: isBn
        ? 'প্রতিষ্ঠানের নাম (বাংলা বা ইংরেজি) প্রদান করা আবশ্যক।'
        : 'Institution name (Bangla or English) is required.',
    };
  }

  const profile = getInstitutionProfile(draft.institutionType, draft.institutionSubtype);
  const idCheck = validateInstitutionIdentifiers(
    {
      eiin: (draft.eiin || '').trim(),
      mpoCode: (draft.mpoCode || '').trim(),
      schoolCode: (draft.schoolCode || '').trim(),
      emisCode: (draft.emisCode || '').trim(),
      collegeCode: (draft.collegeCode || '').trim(),
      madrasahCode: (draft.madrasahCode || '').trim(),
    },
    profile,
    isBn
  );
  if (!idCheck.valid) {
    return { valid: false, error: idCheck.errors[0] };
  }
  return { valid: true };
}

export function validateStep3Draft(
  draft: Pick<
    OnboardingSetupDraft,
    'email' | 'mobile' | 'headmasterName' | 'headmasterNameBn'
  >,
  isBn: boolean
): ValidationResult {
  const cleanEmail = (draft.email || '').trim();
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return {
      valid: false,
      error: isBn
        ? 'অনুগ্রহ করে একটি বৈধ ইমেইল ঠিকানা লিখুন।'
        : 'Please enter a valid email address.',
    };
  }
  const cleanMobile = (draft.mobile || '').trim();
  if (cleanMobile && cleanMobile.replace(/[^0-9]/g, '').length < 6) {
    return {
      valid: false,
      error: isBn
        ? 'অনুগ্রহ করে একটি বৈধ মোবাইল নম্বর লিখুন।'
        : 'Please enter a valid mobile number.',
    };
  }
  // Headmaster name is genuinely optional: blank, Bengali-only, English-only, or both are all valid.
  return { valid: true };
}

export function validateStep4Credentials(
  username: string,
  password: string,
  isBn: boolean
): ValidationResult {
  const cleanUser = (username || '').trim();
  const cleanPass = (password || '').trim();
  if (!cleanUser || !cleanPass) {
    return {
      valid: false,
      error: isBn
        ? 'অ্যাডমিন ইউজারনেম এবং পাসওয়ার্ড উভয়ই আবশ্যক।'
        : 'Username and password are required.',
    };
  }
  const policyCheck = validatePassword(cleanPass);
  if (!policyCheck.valid) {
    if (cleanPass.length < MIN_PASSWORD_LENGTH) {
      return {
        valid: false,
        error: isBn
          ? `নিরাপত্তার স্বার্থে পাসওয়ার্ড কমপক্ষে ${MIN_PASSWORD_LENGTH} অক্ষরের হতে হবে (যেমন: সহজে মনে রাখা যায় এমন শক্তিশালী পাসফ্রেজ)।`
          : `For system security, password must be at least ${MIN_PASSWORD_LENGTH} characters long (passphrase recommended).`,
      };
    }
    return {
      valid: false,
      error: isBn
        ? policyCheck.reason ===
          'This password is too common and predictable. Please choose a stronger passphrase.'
          ? 'এই পাসওয়ার্ডটি অত্যন্ত সাধারণ ও অনিরাপদ। অনুগ্রহ করে একটি শক্তিশালী পাসফ্রেজ ব্যবহার করুন।'
          : policyCheck.reason || 'পাসওয়ার্ডটি নিরাপত্তা নীতি পূরণ করেনি।'
        : policyCheck.reason || 'Password does not meet security requirements.',
    };
  }
  return { valid: true };
}

/**
 * Pure, deterministic, idempotent institution-head StaffMember builder.
 * Returns null when both English and Bengali names are blank (genuinely optional).
 * Reuses an existing headmaster ID if present, otherwise assigns CANONICAL_HEADMASTER_STAFF_ID
 * so retries NEVER create duplicate staff records.
 */
export function buildHeadmasterStaffRecord(
  draft: OnboardingSetupDraft,
  existingStaff: StaffMember[] = [],
  existingHeadmasterStaffId?: string
): StaffMember | null {
  const hmName = (draft.headmasterName || '').trim() || (draft.headmasterNameBn || '').trim();
  const hmNameBn = (draft.headmasterNameBn || '').trim() || (draft.headmasterName || '').trim();
  if (!hmName && !hmNameBn) return null;

  const profile = getInstitutionProfile(draft.institutionType, draft.institutionSubtype);
  const pds = (draft.headmasterPdsId || '').trim();
  const cleanEiin = (draft.eiin || '').trim();
  const customStaffId = pds || (cleanEiin ? `${cleanEiin}001` : 'STAFF-001');

  const existing = (existingStaff || []).find(
    (s) =>
      (existingHeadmasterStaffId && s.id === existingHeadmasterStaffId) ||
      s.id === CANONICAL_HEADMASTER_STAFF_ID ||
      (pds && (s.pdsId === pds || s.customStaffId === pds)) ||
      s.role === 'headmaster'
  );

  const finalTitle = (draft.headmasterTitle || '').trim() || profile.headDesignation.nameEn;
  const finalTitleBn = (draft.headmasterTitleBn || '').trim() || profile.headDesignation.nameBn;
  const finalDesigId = draft.headmasterDesignationId || profile.headDesignation.id || 'des_head_teacher';

  if (existing) {
    return {
      ...existing,
      name: hmName,
      nameBn: hmNameBn,
      pdsId: pds || existing.pdsId,
      customStaffId: pds || existing.customStaffId || customStaffId,
      designation: finalTitle,
      designationBn: finalTitleBn,
      designationId: finalDesigId,
      role: 'headmaster',
      staffType: 'teaching',
      signaturePhoto: draft.headmasterSignature || existing.signaturePhoto,
      status: 'active',
      mobile: (draft.mobile || '').trim() || existing.mobile,
      email: (draft.email || '').trim() || existing.email,
      district: (draft.district || '').trim() || existing.district,
      upazila: (draft.upazila || '').trim() || existing.upazila,
      union: (draft.union || '').trim() || existing.union,
      postOffice: (draft.postOffice || '').trim() || existing.postOffice,
      houseNo: (draft.houseNo || '').trim() || existing.houseNo,
      para: (draft.para || '').trim() || existing.para,
    };
  }

  return {
    id: CANONICAL_HEADMASTER_STAFF_ID,
    customStaffId,
    pdsId: pds || undefined,
    staffType: 'teaching',
    name: hmName,
    nameBn: hmNameBn,
    role: 'headmaster',
    designation: finalTitle,
    designationBn: finalTitleBn,
    designationId: finalDesigId,
    department: 'Administration',
    signaturePhoto: draft.headmasterSignature || undefined,
    mobile: (draft.mobile || '').trim() || undefined,
    email: (draft.email || '').trim() || undefined,
    status: 'active',
    joiningDate: new Date().toISOString().split('T')[0],
    district: (draft.district || '').trim() || undefined,
    upazila: (draft.upazila || '').trim() || undefined,
    union: (draft.union || '').trim() || undefined,
    postOffice: (draft.postOffice || '').trim() || undefined,
    houseNo: (draft.houseNo || '').trim() || undefined,
    para: (draft.para || '').trim() || undefined,
  };
}

/**
 * Pure builder for the complete institutional, academic master, and linked HR headmaster bundle.
 * Performs ZERO store or DB mutations.
 */
export function buildOnboardingBootstrapBundle(
  draft: OnboardingSetupDraft,
  currentAppState = useAppStore.getState()
): OnboardingBootstrapBundle {
  const profile = getInstitutionProfile(draft.institutionType, draft.institutionSubtype);
  const activeWings =
    Array.isArray(draft.academicWings) && draft.academicWings.length > 0
      ? draft.academicWings
      : profile.defaultWings || [];
  const effectiveLevels = resolveEffectiveLevels(profile, activeWings);

  // Merge any custom locations added during onboarding Step 3 without mutating store prematurely
  let mergedLocations: LocationItem[] | null = null;
  const baseLocations = currentAppState.learnedLocations || [];
  if (Array.isArray(draft.customLocations) && draft.customLocations.length > 0) {
    const map = new Map<string, LocationItem>();
    for (const loc of baseLocations) {
      if (loc?.id) map.set(loc.id, loc);
    }
    for (const custom of draft.customLocations) {
      if (custom?.id) map.set(custom.id, custom);
    }
    mergedLocations = Array.from(map.values());
  }

  const effectiveLocations = mergedLocations || baseLocations;
  const { addressBn, addressEn } = computeBilingualAddress(draft, effectiveLocations);

  const headmasterStaff = buildHeadmasterStaffRecord(
    draft,
    currentAppState.staff || [],
    currentAppState.institution?.headmasterStaffId
  );

  const curInst = currentAppState.institution;
  const nowIso = new Date().toISOString();

  const institution: Institution = {
    ...curInst,
    institutionType: profile.type,
    institutionSubtype: profile.subtype,
    ownershipType: profile.ownershipType,
    managementType: profile.managementType,
    mpoStatus: profile.mpoStatus,
    educationLevels: effectiveLevels,
    academicWings: activeWings,
    curriculumProfileId: profile.curriculumProfileId,
    regulatoryAuthority: profile.regulatoryAuthorityEn,
    board: draft.board || profile.defaultBoard,
    institutionProfileVersion: INSTITUTION_PROFILE_SCHEMA_VERSION,
    institutionProfileConfirmed: true,
    institutionProfileConfirmedAt: nowIso,
    name: draft.name.trim() || draft.nameBn.trim(),
    nameBn: draft.nameBn.trim() || draft.name.trim(),
    eiin: profile.identifiers.eiin.applicable ? draft.eiin.trim() : '',
    mpoCode: profile.identifiers.mpoCode.applicable ? draft.mpoCode.trim() : '',
    schoolCode: profile.identifiers.schoolCode.applicable ? draft.schoolCode.trim() : '',
    emisCode: profile.identifiers.emisCode.applicable ? draft.emisCode.trim() : '',
    collegeCode: profile.identifiers.collegeCode.applicable ? draft.collegeCode.trim() : '',
    madrasahCode: profile.identifiers.madrasahCode.applicable ? draft.madrasahCode.trim() : '',
    established: draft.established.trim(),
    establishedYear: draft.established.trim().slice(0, 4),
    logoUrl: draft.logoUrl || curInst?.logoUrl || '',
    headmasterName: draft.headmasterName.trim() || draft.headmasterNameBn.trim(),
    headmasterNameBn: draft.headmasterNameBn.trim() || draft.headmasterName.trim(),
    headmasterTitle: draft.headmasterTitle.trim() || profile.headDesignation.nameEn,
    headmasterTitleBn: draft.headmasterTitleBn.trim() || profile.headDesignation.nameBn,
    headmasterPdsId: draft.headmasterPdsId.trim(),
    headmasterStaffId: headmasterStaff?.id || curInst?.headmasterStaffId || '',
    headmasterDesignationId: draft.headmasterDesignationId || profile.headDesignation.id,
    headmasterSignature: draft.headmasterSignature || curInst?.headmasterSignature || '',
    district: draft.district.trim(),
    upazila: draft.upazila.trim(),
    union: draft.union.trim(),
    postOffice: draft.postOffice.trim(),
    houseNo: draft.houseNo.trim(),
    para: draft.para.trim(),
    defaultDistrict: draft.district.trim(),
    defaultUpazila: draft.upazila.trim(),
    defaultUnion: draft.union.trim(),
    defaultPostOffice: draft.postOffice.trim(),
    address: addressEn,
    addressBn,
    mobile: draft.mobile.trim(),
    email: draft.email.trim(),
    website: draft.website.trim(),
    examCenter: draft.examCenter.trim(),
    examCenterBn: draft.examCenterBn.trim(),
  };

  const hasExistingStudents = (currentAppState.students || []).length > 0;
  const academicClasses = hasExistingStudents
    ? currentAppState.academicClasses || []
    : buildClassesForInstitutionProfile(profile, activeWings);

  const institutionId = institution.id || institution.eiin || 'inst_local';
  const activated = buildIdempotentProfileActivation({
    institutionId,
    profile,
    wings: activeWings,
    existingDesignations: currentAppState.staffDesignations || [],
    existingStaff: currentAppState.staff || [],
    existingMasterSubjects:
      currentAppState.masterSubjects || COMPLETE_MASTER_SUBJECT_DIRECTORY,
    existingRecruitmentSubjects: currentAppState.staffSubjects || defaultStaffSubjects,
  });

  const curriculumActivated = buildAutomaticCurriculumActivation({
    profile,
    wings: activeWings,
    approvedSpecializedGroups: institution.approvedSpecializedGroups,
    academicClasses,
    academicGroups: currentAppState.academicGroups || [],
    existingCurriculums: currentAppState.curriculums || ALL_CURRICULUM_DEFINITIONS,
    existingMasterSubjects: activated.masterSubjects,
    existingMappings: currentAppState.curriculumMappings || defaultCurriculumMappings,
  });

  return {
    institution,
    academicClasses,
    curriculums: curriculumActivated.curriculums,
    masterSubjects: curriculumActivated.masterSubjects,
    curriculumMappings: curriculumActivated.curriculumMappings,
    subjects: curriculumActivated.subjects,
    staffDesignations: activated.staffDesignations,
    staffSubjects: activated.staffSubjects,
    designationActivations: activated.designationActivations,
    subjectActivations: activated.subjectActivations,
    headmasterStaff,
    learnedLocations: mergedLocations,
  };
}

/**
 * Loads the persisted onboarding setup draft from authoritative storage so refresh/restart
 * restores all entered Step 1-3 fields cleanly without losing progress.
 */
export async function loadOnboardingDraft(): Promise<Partial<OnboardingSetupDraft> | null> {
  try {
    const fromDb = await DatabaseProvider.getSettings(ONBOARDING_DRAFT_SETTING_KEY);
    if (fromDb && typeof fromDb === 'object') {
      return fromDb as Partial<OnboardingSetupDraft>;
    }
  } catch {
    // fall through to vault fallback
  }

  if (!isDesktopApp()) {
    try {
      const vault = await readIdbAuthVault();
      if (vault?.onboardingDraft && typeof vault.onboardingDraft === 'object') {
        return vault.onboardingDraft as Partial<OnboardingSetupDraft>;
      }
    } catch {
      // non-fatal
    }
  }

  return null;
}

/**
 * Durably saves the scoped setup draft and advances onboarding progress.
 * NEVER calls authenticated HR or ordinary business mutations.
 * Throws if onboarding is already completed or durable persistence fails.
 */
export async function saveOnboardingDraftAndStep(
  draft: OnboardingSetupDraft,
  targetStep: number
): Promise<void> {
  const authState = useAuthStore.getState();
  if (authState.isOnboarded || authState.onboardingStatus === 'COMPLETED') {
    throw new OnboardingStateError(
      'ONBOARDING_ALREADY_COMPLETED',
      'Administrator onboarding is already completed.'
    );
  }
  assertValidOnboardingTransition(authState.onboardingStatus, 'IN_PROGRESS');

  const safeStep = Math.min(4, Math.max(1, Math.floor(targetStep || 1)));
  const stampedDraft: OnboardingSetupDraft = {
    ...draft,
    updatedAt: new Date().toISOString(),
  };

  try {
    await DatabaseProvider.saveSettings(ONBOARDING_DRAFT_SETTING_KEY, stampedDraft);
    if (!isDesktopApp()) {
      await writeIdbAuthVault({
        onboardingDraft: stampedDraft as unknown as Record<string, unknown>,
      });
    }
    await authState.setOnboardingProgress('IN_PROGRESS', safeStep, { strict: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new OnboardingStateError(
      'PERSISTENCE_FAILED',
      `Failed to persist onboarding progress: ${msg}`
    );
  }
}

export async function clearOnboardingDraft(): Promise<void> {
  try {
    await DatabaseProvider.delete('system_settings', ONBOARDING_DRAFT_SETTING_KEY);
  } catch {
    // non-fatal cleanup
  }
  if (!isDesktopApp()) {
    await writeIdbAuthVault({ onboardingDraft: null }).catch(() => {});
  }
}

async function hasAuthoritativeCompletedAdmin(): Promise<boolean> {
  if (isDesktopApp() && (window as any).desktopApi?.auth?.status) {
    const status = await (window as any).desktopApi.auth.status();
    if (status?.success && status.hasCompletedAdmin) return true;
  }

  const canonical = await resolveCanonicalLocalAdminAuth();
  if (canonical.record && canonical.record.username && canonical.record.passHash) {
    return true;
  }

  const users = useAuthStore.getState().users || [];
  return users.some((u) => u.role === 'super_admin' && u.isActive && u.passHash && u.salt);
}

/**
 * Canonical, secure, narrowly scoped first-admin bootstrap.
 * - Re-validates all 4 steps.
 * - Rejects replay if onboarding is already completed.
 * - Desktop SQLite: commits admin credentials, session, institution, academic master data,
 *   and single idempotent headmaster HR record inside ONE atomic BEGIN IMMEDIATE TRANSACTION
 *   with durable readback verification.
 * - Browser/PWA: establishes transient in-memory super_admin session (while isOnboarded=false)
 *   so HR headmaster write executes through real RBAC-enforced commandBridge (hr:manage_staff),
 *   verifies durable readback of credentials, institution, academic master, and HR headmaster,
 *   and only then marks onboarding COMPLETED. On any failure, rolls back transient auth session
 *   and preserves FAILED_RECOVERABLE + draft for clean idempotent retry.
 */
export async function completeOnboardingBootstrap(
  draft: OnboardingSetupDraft,
  credentials: { username: string; password: string },
  options: { isBn?: boolean } = {}
): Promise<CompleteOnboardingResult> {
  const isBn = Boolean(options.isBn);

  // 1. Canonical full validation across all 4 steps
  const v2 = validateStep2Draft(draft, isBn);
  if (!v2.valid) {
    throw new OnboardingStateError('VALIDATION_FAILED', v2.error || 'Invalid institution details.');
  }
  const v3 = validateStep3Draft(draft, isBn);
  if (!v3.valid) {
    throw new OnboardingStateError('VALIDATION_FAILED', v3.error || 'Invalid address or contact details.');
  }
  const v4 = validateStep4Credentials(credentials.username, credentials.password, isBn);
  if (!v4.valid) {
    throw new OnboardingStateError('VALIDATION_FAILED', v4.error || 'Invalid administrator credentials.');
  }

  // 2. Replay protection: completed setup can NEVER be replayed
  const authState = useAuthStore.getState();
  if (authState.isOnboarded || authState.onboardingStatus === 'COMPLETED' || (await hasAuthoritativeCompletedAdmin())) {
    throw new OnboardingStateError(
      'ONBOARDING_ALREADY_COMPLETED',
      isBn
        ? 'অ্যাডমিনিস্ট্রেটর সেটআপ ইতিমধ্যে সম্পন্ন হয়েছে। পাসওয়ার্ড পরিবর্তনের জন্য লগইন করুন।'
        : 'Administrator onboarding is already completed. Use authenticated password change instead.'
    );
  }

  assertValidOnboardingTransition(authState.onboardingStatus, 'COMMITTING');

  const cleanUser = credentials.username.trim();
  const cleanPass = credentials.password.trim();

  // 3. Build pure bundle without premature store mutations
  const appState = useAppStore.getState();
  const bundle = buildOnboardingBootstrapBundle(draft, appState);
  if (!bundle.academicClasses.length || !bundle.curriculumMappings.length) {
    throw new OnboardingStateError(
      'VALIDATION_FAILED',
      isBn
        ? 'পাঠ্যক্রম ও শ্রেণি-বিষয় তালিকা প্রস্তুত করা যায়নি।'
        : 'Curriculum and class-subject initialization did not complete.'
    );
  }

  // Mark transient COMMITTING state (isOnboarded remains false)
  useAuthStore.setState({ onboardingStatus: 'COMMITTING', onboardingStep: 4, isOnboarded: false });

  // 4A. DESKTOP (ELECTRON SQLITE): Single atomic SQLite transaction via auth:setup
  if (isDesktopApp() && (window as any).desktopApi?.auth?.setup) {
    try {
      const result = await (window as any).desktopApi.auth.setup(cleanUser, cleanPass, {
        institution: bundle.institution,
        academicClasses: bundle.academicClasses,
        curriculums: bundle.curriculums,
        masterSubjects: bundle.masterSubjects,
        curriculumMappings: bundle.curriculumMappings,
        learnedLocations: bundle.learnedLocations,
        headmasterStaff: bundle.headmasterStaff,
      });

      if (!result?.success) {
        throw new Error(result?.error || 'Desktop administrator onboarding failed.');
      }

      const finalHeadId = result.headmasterStaffId || bundle.headmasterStaff?.id || null;
      const finalInstitution: Institution = finalHeadId
        ? { ...bundle.institution, headmasterStaffId: finalHeadId }
        : bundle.institution;
      const finalHeadRecord =
        bundle.headmasterStaff && finalHeadId
          ? { ...bundle.headmasterStaff, id: finalHeadId }
          : null;

      // Mirror into Zustand and local Dexie cache only after SQLite atomic commit + readback succeeded
      const nextStaff = finalHeadRecord
        ? [
            finalHeadRecord,
            ...(useAppStore.getState().staff || []).filter((s) => s.id !== finalHeadRecord.id),
          ]
        : useAppStore.getState().staff || [];

      useAppStore.setState({
        institution: finalInstitution,
        academicClasses: bundle.academicClasses,
        curriculums: bundle.curriculums,
        masterSubjects: bundle.masterSubjects,
        curriculumMappings: bundle.curriculumMappings,
        subjects: bundle.subjects,
        staffDesignations: bundle.staffDesignations,
        staffSubjects: bundle.staffSubjects,
        ...(bundle.learnedLocations ? { learnedLocations: bundle.learnedLocations } : {}),
        staff: nextStaff,
      });

      // Best-effort local Dexie cache mirror (SQLite is authoritative on desktop)
      await Promise.all([
        syncClassesToDexie(bundle.academicClasses).catch(() => {}),
        syncCurriculumsToDexie(bundle.curriculums).catch(() => {}),
        syncMasterSubjectsToDexie(bundle.masterSubjects).catch(() => {}),
        syncCurriculumMappingsToDexie(bundle.curriculumMappings).catch(() => {}),
        ...(finalHeadRecord ? [syncStaffMemberToDexie(finalHeadRecord).catch(() => {})] : []),
      ]);

      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('isOnboarded', 'true');
          localStorage.setItem('sessionToken', result.token);
          localStorage.setItem('biddalok_last_login_username', cleanUser);
        } catch {}
      }

      useAuthStore.setState({
        isOnboarded: true,
        onboardingStatus: 'COMPLETED',
        onboardingStep: 4,
        isAuthenticated: true,
        sessionToken: result.token,
        currentUser: result.user,
        activeRole: result.user.role,
      });

      recordAuditEvent({
        eventType: 'AUTH_LOGIN_SUCCESS',
        userId: result.user?.id || 'usr_admin_001',
        username: cleanUser,
        role: 'super_admin',
        action: 'ONBOARDING_BOOTSTRAP_DESKTOP',
        status: 'SUCCESS',
        details: {
          institutionType: finalInstitution.institutionType,
          hasHeadmasterRecord: Boolean(finalHeadId),
        },
      });

      return {
        success: true,
        adminUserId: result.user?.id || 'usr_admin_001',
        adminUsername: cleanUser,
        headmasterStaffId: finalHeadId,
        institution: finalInstitution,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await useAuthStore
        .getState()
        .setOnboardingProgress('FAILED_RECOVERABLE', 4, { lastError: msg })
        .catch(() => {
          useAuthStore.setState({ onboardingStatus: 'FAILED_RECOVERABLE', isOnboarded: false });
        });
      if (err instanceof OnboardingStateError) throw err;
      throw new OnboardingStateError('PERSISTENCE_FAILED', msg);
    }
  }

  // 4B. BROWSER / PWA (DEXIE + IDB AUTH VAULT): Recoverable, idempotent staged commit with real RBAC + readback
  const prevAuthSnapshot = {
    isAuthenticated: useAuthStore.getState().isAuthenticated,
    currentUser: useAuthStore.getState().currentUser,
    activeRole: useAuthStore.getState().activeRole,
    sessionToken: useAuthStore.getState().sessionToken,
    users: useAuthStore.getState().users,
  };

  try {
    // Stage 1: Persist institutional & academic master data durably (isOnboarded is still false)
    await Promise.all([
      syncClassesToDexie(bundle.academicClasses, { throwOnError: true }),
      syncCurriculumsToDexie(bundle.curriculums, { throwOnError: true }),
      syncMasterSubjectsToDexie(bundle.masterSubjects, { throwOnError: true }),
      syncCurriculumMappingsToDexie(bundle.curriculumMappings, { throwOnError: true }),
      DatabaseProvider.saveSettings('academicClasses', bundle.academicClasses),
      DatabaseProvider.saveSettings('institution', bundle.institution),
      ...(bundle.learnedLocations
        ? [DatabaseProvider.saveSettings('learnedLocations', bundle.learnedLocations)]
        : []),
    ]);

    // Non-critical policy master mirror
    const institutionId = bundle.institution.id || bundle.institution.eiin || 'inst_local';
    await Promise.all([
      syncEducationPolicyMasterToDexie({
        policies: POLICY_REGULATIONS,
        profiles: [...ALL_INSTITUTION_PROFILES],
        designations: GLOBAL_DESIGNATION_MASTER,
        mappings: GLOBAL_DESIGNATION_SUBJECT_MAPPINGS,
      }).catch(() => {}),
      syncInstitutionActivationsToDexie({
        institutionId,
        designationActivations: bundle.designationActivations,
        subjectActivations: bundle.subjectActivations,
      }).catch(() => {}),
    ]);

    // Stage 2: Establish transient in-memory authenticated super_admin session ONLY for
    // authorized bootstrap HR execution — isOnboarded remains FALSE so Dashboard cannot open
    // and if Stage 3 fails, this transient session is rolled back immediately.
    const transientAdminUser: User = {
      id: 'usr_admin_001',
      username: cleanUser,
      name: 'Super Admin',
      role: 'super_admin',
      passHash: '',
      salt: '',
      isActive: true,
      mustChangePassword: false,
    };
    useAuthStore.setState({
      isAuthenticated: true,
      currentUser: transientAdminUser,
      activeRole: 'super_admin',
      isOnboarded: false,
      onboardingStatus: 'COMMITTING',
    });

    // Stage 3: Idempotent, RBAC-enforced HR institution-head commit + readback verification
    let committedHeadRecord: StaffMember | null = null;
    if (bundle.headmasterStaff) {
      let existingDbStaff: StaffMember[] = [];
      if (typeof indexedDB !== 'undefined') {
        try {
          existingDbStaff = await dexieDb.staff.toArray();
        } catch {
          existingDbStaff = [];
        }
      }
      const idempotentHead = buildHeadmasterStaffRecord(
        draft,
        existingDbStaff.length > 0 ? existingDbStaff : appState.staff || [],
        bundle.institution.headmasterStaffId
      );
      if (idempotentHead) {
        // Executes through real commandBridge RBAC (assertPermission('hr:manage_staff'))
        await DatabaseProvider.insertOrReplace('staff', idempotentHead);
        await syncStaffMemberToDexie(idempotentHead, { throwOnError: true });

        // Durable read-back verification of linked headmaster record
        if (typeof indexedDB !== 'undefined') {
          const verifiedHead = await dexieDb.staff.get(idempotentHead.id);
          if (!verifiedHead || verifiedHead.id !== idempotentHead.id) {
            throw new OnboardingStateError(
              'READBACK_FAILED',
              'Institution head HR record read-back verification failed.'
            );
          }
        }
        committedHeadRecord = idempotentHead;
      }
    }

    const finalInstitution: Institution = committedHeadRecord
      ? { ...bundle.institution, headmasterStaffId: committedHeadRecord.id }
      : { ...bundle.institution, headmasterStaffId: '' };

    await DatabaseProvider.saveSettings('institution', finalInstitution);

    // Stage 4: Commit PBKDF2-SHA-256 admin credentials, users, and COMPLETED onboarding state
    const completedProgress: OnboardingProgressRecord = {
      state: 'COMPLETED',
      currentStep: 4,
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      adminUserId: 'usr_admin_001',
    };

    const { salt, passHash, record } = await saveHashedLocalAdminAuth(cleanUser, cleanPass, {
      onboardingProgress: completedProgress,
      onboardingDraft: null,
    });

    const passwordVerified = await verifyPassword(
      cleanPass,
      record.salt || salt,
      record.passHash || passHash
    );
    if (!passwordVerified) {
      throw new OnboardingStateError(
        'READBACK_FAILED',
        'Credential verification failed after saving administrator password.'
      );
    }

    const finalAdminUser: User = {
      id: 'usr_admin_001',
      username: cleanUser,
      name: 'Super Admin',
      role: 'super_admin',
      passHash,
      salt,
      isActive: true,
      mustChangePassword: false,
    };

    const nextUsers = prevAuthSnapshot.users.some(
      (u) => u.username.toLowerCase() === cleanUser.toLowerCase()
    )
      ? prevAuthSnapshot.users.map((u) =>
          u.username.toLowerCase() === cleanUser.toLowerCase() ? finalAdminUser : u
        )
      : [...prevAuthSnapshot.users, finalAdminUser];

    await persistUsersDurably(nextUsers);
    await DatabaseProvider.saveSettings('onboardingState', completedProgress);
    await clearOnboardingDraft();

    // Verify durable read-back of institution & academic mappings
    const readbackInst = await DatabaseProvider.getSettings('institution');
    if (!readbackInst || (!readbackInst.name && !readbackInst.nameBn)) {
      throw new OnboardingStateError(
        'READBACK_FAILED',
        'Institution configuration read-back verification failed.'
      );
    }
    if (committedHeadRecord && readbackInst.headmasterStaffId !== committedHeadRecord.id) {
      throw new OnboardingStateError(
        'READBACK_FAILED',
        'Institution head linkage read-back verification failed.'
      );
    }

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('isOnboarded', 'true');
      } catch {}
    }

    // Commit live Zustand caches ONLY AFTER all durable writes & readbacks pass
    const currentStaff = useAppStore.getState().staff || [];
    const nextStaff = committedHeadRecord
      ? [
          committedHeadRecord,
          ...currentStaff.filter((s) => s.id !== committedHeadRecord!.id),
        ]
      : currentStaff;

    useAppStore.setState({
      institution: finalInstitution,
      academicClasses: bundle.academicClasses,
      curriculums: bundle.curriculums,
      masterSubjects: bundle.masterSubjects,
      curriculumMappings: bundle.curriculumMappings,
      subjects: bundle.subjects,
      staffDesignations: bundle.staffDesignations,
      staffSubjects: bundle.staffSubjects,
      ...(bundle.learnedLocations ? { learnedLocations: bundle.learnedLocations } : {}),
      staff: nextStaff,
    });

    useAuthStore.setState({
      isOnboarded: true,
      onboardingStatus: 'COMPLETED',
      onboardingStep: 4,
      isAuthenticated: true,
      currentUser: finalAdminUser,
      activeRole: 'super_admin',
      users: nextUsers,
    });

    recordAuditEvent({
      eventType: 'AUTH_LOGIN_SUCCESS',
      userId: finalAdminUser.id,
      username: cleanUser,
      role: 'super_admin',
      action: 'ONBOARDING_BOOTSTRAP_WEB',
      status: 'SUCCESS',
      details: {
        institutionType: finalInstitution.institutionType,
        hasHeadmasterRecord: Boolean(committedHeadRecord),
      },
    });

    return {
      success: true,
      adminUserId: finalAdminUser.id,
      adminUsername: cleanUser,
      headmasterStaffId: committedHeadRecord?.id || null,
      institution: finalInstitution,
    };
  } catch (err) {
    // Roll back transient in-memory auth session immediately; never leave unauthenticated user signed in
    const msg = err instanceof Error ? err.message : String(err);
    useAuthStore.setState({
      isAuthenticated: prevAuthSnapshot.isAuthenticated,
      currentUser: prevAuthSnapshot.currentUser,
      activeRole: prevAuthSnapshot.activeRole,
      sessionToken: prevAuthSnapshot.sessionToken,
      users: prevAuthSnapshot.users,
      isOnboarded: false,
      onboardingStatus: 'FAILED_RECOVERABLE',
      onboardingStep: 4,
    });
    await useAuthStore
      .getState()
      .setOnboardingProgress('FAILED_RECOVERABLE', 4, { lastError: msg })
      .catch(() => {});

    if (err instanceof OnboardingStateError) throw err;
    throw new OnboardingStateError('PERSISTENCE_FAILED', msg);
  }
}
