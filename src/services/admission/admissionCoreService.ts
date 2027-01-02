/**
 * Canonical Core Service for Biddalok Universal Admission Studio (Phase 1 & 2):
 * - Admission Cycles, Versioned Policies & Seat Pools
 * - Applicant Identity, Application Intake, Draft/Submit/Correction & Duplicate Detection
 * - Document Verification Evidence & Strict Application Lifecycle State Machine
 *
 * Strictly routes all persistence through `canonicalDb` with explicit scoped `(tx)` handles.
 * Never creates Student master or Finance records upon application submission.
 */

import { canonicalDb as db, CanonicalDbClient } from '../../db/canonicalClient';
import { useAppStore } from '../../store/useAppStore';
import { useAuthStore } from '../../store/useAuthStore';
import { assertPermission } from '../../security/guard';
import { recordAuditEvent } from '../../security/auditLog';
import { nextAtomicSequence } from '../withdrawalService';
import { generateId } from '../../utils/generateId';
import { normalizeBnDigitsToAscii } from '../../utils/studentFieldRegistry';
import {
  extractNumericClassCodeForAdmission,
  sortAcademicClasses,
} from '../../utils/academicOrdering';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionApplicationIssue,
  AdmissionApplicationStatus,
  AdmissionAuditLog,
  AdmissionCampaign,
  AdmissionDocumentCheck,
  AdmissionDocumentCheckStatus,
  AdmissionDocumentType,
  AdmissionInstitutionLevel,
  AdmissionMutationResult,
  AdmissionPolicyStatus,
  AdmissionSeatPool,
  AdmissionSelectionMode,
  AdmissionTieBreakRule,
  AdmissionVisibleMethod,
  ApplicantImportBatchResult,
  ApplicantImportRowInput,
  ApplicantImportRowResult,
  ErroneousImportAuditItem,
  ErroneousImportReconciliationReport,
  HardDeleteAdmissionBatchResult,
  HardDeleteAdmissionItemResult,
  Student,
} from '../../types';

export function getAdmissionActor(): { userId?: string; name: string; role?: string } {
  const auth = useAuthStore.getState();
  const user = auth.currentUser;
  return {
    userId: user?.id,
    name: user?.name || user?.username || 'System User',
    role: auth.activeRole || user?.role,
  };
}

export function getAdmissionInstitutionId(): string {
  const inst = useAppStore.getState().institution;
  return inst?.id || inst?.eiin || 'inst_default';
}

export function buildAdmissionAuditLog(params: {
  institutionId: string;
  campaignId?: string;
  applicationId?: string;
  entityType: AdmissionAuditLog['entityType'];
  entityId: string;
  action: string;
  fromStatus?: string;
  toStatus?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
}): AdmissionAuditLog {
  const actor = getAdmissionActor();
  return {
    id: generateId('admaud_'),
    institutionId: params.institutionId,
    campaignId: params.campaignId,
    applicationId: params.applicationId,
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    fromStatus: params.fromStatus,
    toStatus: params.toStatus,
    actorUserId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    reason: params.reason,
    metadataJson: params.metadata ? JSON.stringify(params.metadata) : undefined,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Strict, testable application lifecycle state machine transitions.
 */
export const ALLOWED_ADMISSION_TRANSITIONS: Record<
  AdmissionApplicationStatus,
  readonly AdmissionApplicationStatus[]
> = {
  draft: ['submitted', 'withdrawn'],
  submitted: ['under_review', 'withdrawn'],
  under_review: ['eligible', 'needs_correction', 'ineligible', 'withdrawn'],
  needs_correction: ['submitted', 'under_review', 'withdrawn'],
  eligible: ['selected', 'waitlisted', 'not_selected', 'offered', 'withdrawn'],
  ineligible: ['under_review', 'withdrawn'],
  withdrawn: [],
  selected: ['offered', 'withdrawn'],
  waitlisted: ['offered', 'selected', 'withdrawn'],
  not_selected: ['waitlisted'],
  offered: ['accepted', 'admitted', 'eligible', 'waitlisted', 'cancelled'],
  accepted: ['admitted', 'cancelled'],
  admitted: ['cancelled'],
  cancelled: [],
};

export const DOCUMENT_TYPE_LABELS: Record<AdmissionDocumentType, { bn: string; en: string }> = {
  birth_certificate: { bn: 'অনলাইন জন্ম নিবন্ধন সনদ', en: 'Online Birth Registration Certificate' },
  tc: { bn: 'ছাড়পত্র (টিসি)', en: 'Transfer Certificate (TC)' },
  previous_marksheet: { bn: 'পূর্ববর্তী শ্রেণির নম্বরপত্র / সনদ', en: 'Previous Marksheet / Certificate' },
  photo: { bn: 'শিক্ষার্থীর পাসপোর্ট ছবি', en: 'Student Passport Photograph' },
  father_nid: { bn: 'পিতার জাতীয় পরিচয়পত্র (NID)', en: "Father's National ID (NID)" },
  mother_nid: { bn: 'মাতার জাতীয় পরিচয়পত্র (NID)', en: "Mother's National ID (NID)" },
  quota_certificate: { bn: 'কোটা প্রমাণক সনদ', en: 'Quota Supporting Certificate' },
  other: { bn: 'অন্যান্য সংযুক্তি', en: 'Other Supporting Document' },
};

const HAS_LATIN = /[A-Za-z]/;
const HAS_BANGLA = /[\u0980-\u09FF]/;

export function validateBilingualApplicantFields(input: Partial<AdmissionApplicant>): string[] {
  const errors: string[] = [];
  const nameEn = (input.name || '').trim();
  const nameBn = (input.nameBn || '').trim();
  if (!nameEn && !nameBn) {
    errors.push('শিক্ষার্থীর নাম (বাংলা বা ইংরেজি) অবশ্যই প্রদান করতে হবে। (Student name is required.)');
  }
  if (nameEn && HAS_BANGLA.test(nameEn)) {
    errors.push('ইংরেজি নামের ঘরে বাংলা অক্ষর অনুমোদিত নয়। (Bangla script is not allowed in English name field.)');
  }
  if (nameBn && HAS_LATIN.test(nameBn)) {
    errors.push('বাংলা নামের ঘরে ইংরেজি অক্ষর অনুমোদিত নয়। (English letters are not allowed in Bangla name field.)');
  }
  if (input.fatherName && HAS_BANGLA.test(input.fatherName)) {
    errors.push('পিতার ইংরেজি নামের ঘরে বাংলা অক্ষর অনুমোদিত নয়।');
  }
  if (input.fatherNameBn && HAS_LATIN.test(input.fatherNameBn)) {
    errors.push('পিতার বাংলা নামের ঘরে ইংরেজি অক্ষর অনুমোদিত নয়।');
  }
  if (input.motherName && HAS_BANGLA.test(input.motherName)) {
    errors.push('মাতার ইংরেজি নামের ঘরে বাংলা অক্ষর অনুমোদিত নয়।');
  }
  if (input.motherNameBn && HAS_LATIN.test(input.motherNameBn)) {
    errors.push('মাতার বাংলা নামের ঘরে ইংরেজি অক্ষর অনুমোদিত নয়।');
  }

  const rawBrn = (input.birthRegistrationNo || '').trim();
  if (rawBrn) {
    if (!/^[0-9]{17}$/.test(rawBrn)) {
      errors.push(
        'অনলাইন জন্ম নিবন্ধন নম্বর অবশ্যই সঠিক ১৭ ডিজিটের ইংরেজি সংখ্যা হতে হবে। (Birth Registration No must be exactly 17 ASCII digits.)'
      );
    }
  }
  return errors;
}

// ============================================================================
// 1. ADMISSION CAMPAIGNS, VERSIONED POLICIES & SEAT POOLS
// ============================================================================

export interface CreateAdmissionCampaignInput {
  code?: string;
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
  selectionMode?: AdmissionSelectionMode;
  allowDirectException?: boolean;
  allowTcException?: boolean;
  isMandatoryCentralSelection?: boolean;
  authorityName?: string;
  circularRef?: string;
  sourceUrl?: string;
  applicationStartDate?: string;
  applicationEndDate?: string;
  admissionDeadline?: string;
  minAgeYears?: number;
  maxAgeYears?: number;
  requiredDocuments?: AdmissionDocumentType[];
  applicationFeeMinor?: number;
  admissionFeeMinor?: number;
  feeHeadId?: string;
  approvalAuthorityRole?: string;
  waitlistEnabled?: boolean;
  offerValidityDays?: number;
  tieBreakRules?: AdmissionTieBreakRule[];
  seatPools: Array<{
    quotaCode: string;
    quotaLabelBn: string;
    quotaLabelEn: string;
    totalCapacity: number;
    groupId?: string;
    sectionId?: string;
    shiftId?: string;
    allowFallbackToGeneral?: boolean;
    priorityOrder?: number;
  }>;
  autoApprovePolicy?: boolean;
}

export async function createAdmissionCampaign(
  input: CreateAdmissionCampaignInput
): Promise<AdmissionMutationResult<{ campaign: AdmissionCampaign; seatPools: AdmissionSeatPool[] }>> {
  assertPermission('admission:manage_campaign', 'Create Admission Campaign');

  if (!input.titleBn?.trim()) {
    throw new Error('ভর্তি কার্যক্রমের বাংলা শিরোনাম আবশ্যক। (Campaign Bangla title is required.)');
  }
  if (!input.classId?.trim() || !input.sessionId?.trim() || !input.admissionYearId?.trim()) {
    throw new Error('ভর্তি সাল, শিক্ষাবর্ষ এবং শ্রেণি আইডি নির্বাচন করা আবশ্যক।');
  }
  if (!Array.isArray(input.seatPools) || input.seatPools.length === 0) {
    throw new Error('অন্তত একটি আসন পুল (Seat Pool) নির্ধারণ করতে হবে।');
  }

  for (const sp of input.seatPools) {
    if (!Number.isInteger(sp.totalCapacity) || sp.totalCapacity < 0) {
      throw new Error(`Invalid seat capacity for quota ${sp.quotaCode}: must be a non-negative integer.`);
    }
  }

  // Enforce government mandatory central selection safety at the authoritative service boundary
  const isMandatoryCentral = Boolean(input.isMandatoryCentralSelection);
  const resolvedSelectionMode: AdmissionSelectionMode =
    input.selectionMode ?? (isMandatoryCentral ? 'official_import' : 'pending');

  if (isMandatoryCentral) {
    if (resolvedSelectionMode !== 'official_import') {
      throw new Error(
        'সরকারি/কেন্দ্রীয় নির্বাচন বাধ্যতামূলক হলে স্থানীয় লটারি, ভর্তি পরীক্ষা বা সরাসরি ভর্তি অনুমোদিত নয়। কেবল সরকারি ফলাফল আমদানি চালু করা যাবে। (Local selection methods including local lottery are forbidden when central government selection is mandatory.)'
      );
    }
    if (input.allowDirectException) {
      throw new Error(
        'সরকারি/কেন্দ্রীয় নির্বাচন বাধ্যতামূলক হলে সরাসরি ভর্তি ব্যতিক্রম অনুমোদিত নয়।'
      );
    }
  }

  const institutionId = getAdmissionInstitutionId();
  const actor = getAdmissionActor();
  const year = (input.admissionYearLabel || new Date().getFullYear().toString()).replace(/[^0-9]/g, '') || new Date().getFullYear().toString();
  const seq = await nextAtomicSequence(`adm_campaign_${institutionId}_${year}`, 'ADM', year);
  const code = (input.code || `ADM-${year}-${String(seq).padStart(3, '0')}`).trim().toUpperCase();
  const now = new Date().toISOString();

  const campaignId = generateId('admcmp_');
  const policyStatus: AdmissionPolicyStatus = input.autoApprovePolicy ? 'approved' : 'draft';

  const campaign: AdmissionCampaign = {
    id: campaignId,
    institutionId,
    code,
    titleBn: input.titleBn.trim(),
    titleEn: (input.titleEn || input.titleBn).trim(),
    institutionLevel: input.institutionLevel,
    admissionYearId: input.admissionYearId,
    admissionYearLabel: input.admissionYearLabel,
    sessionId: input.sessionId,
    sessionLabel: input.sessionLabel,
    classId: input.classId,
    classLabel: input.classLabel,
    classLabelBn: input.classLabelBn,
    groupId: input.groupId || '',
    groupLabel: input.groupLabel || '',
    sectionId: input.sectionId || '',
    sectionLabel: input.sectionLabel || '',
    shiftId: input.shiftId || '',
    shiftLabel: input.shiftLabel || '',
    selectionMode: resolvedSelectionMode,
    allowDirectException: isMandatoryCentral ? false : Boolean(input.allowDirectException),
    allowTcException: isMandatoryCentral ? Boolean(input.allowTcException) : Boolean(input.allowTcException),
    isMandatoryCentralSelection: isMandatoryCentral,
    policyVersion: 1,
    policyStatus,
    authorityName: input.authorityName?.trim() || undefined,
    circularRef: input.circularRef?.trim() || undefined,
    sourceUrl: input.sourceUrl?.trim() || undefined,
    applicationStartDate: input.applicationStartDate || now.slice(0, 10),
    applicationEndDate: input.applicationEndDate || now.slice(0, 10),
    admissionDeadline: input.admissionDeadline || undefined,
    minAgeYears: input.minAgeYears,
    maxAgeYears: input.maxAgeYears,
    requiredDocuments:
      input.requiredDocuments && input.requiredDocuments.length > 0
        ? Array.from(new Set(input.requiredDocuments))
        : ['birth_certificate', 'photo'],
    applicationFeeMinor: input.applicationFeeMinor ?? 0,
    admissionFeeMinor: input.admissionFeeMinor ?? 0,
    feeHeadId: input.feeHeadId || undefined,
    approvalAuthorityRole: input.approvalAuthorityRole || 'admin',
    waitlistEnabled: input.waitlistEnabled !== false,
    offerValidityDays: Math.max(1, Number(input.offerValidityDays || 7)),
    tieBreakRules: input.tieBreakRules || [],
    approvedBy: policyStatus === 'approved' ? actor.name : undefined,
    approvedAt: policyStatus === 'approved' ? now : undefined,
    revision: 1,
    createdBy: actor.name,
    createdAt: now,
    updatedAt: now,
  };

  const seatPools: AdmissionSeatPool[] = input.seatPools.map((sp, idx) => ({
    id: generateId('admsp_'),
    institutionId,
    campaignId,
    classId: input.classId,
    groupId: sp.groupId ?? input.groupId ?? '',
    sectionId: sp.sectionId ?? input.sectionId ?? '',
    shiftId: sp.shiftId ?? input.shiftId ?? '',
    quotaCode: sp.quotaCode.trim().toUpperCase(),
    quotaLabelBn: sp.quotaLabelBn.trim(),
    quotaLabelEn: (sp.quotaLabelEn || sp.quotaLabelBn).trim(),
    totalCapacity: sp.totalCapacity,
    confirmedCount: 0,
    reservedCount: 0,
    allowFallbackToGeneral: Boolean(sp.allowFallbackToGeneral),
    priorityOrder: sp.priorityOrder ?? idx + 1,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  }));

  await db.transaction(
    'rw',
    [db.admissionCampaigns, db.admissionSeatPools, db.admissionAuditLogs],
    async (tx) => {
      const dupCode = await tx.admissionCampaigns.where('code').equals(code).first();
      if (dupCode) {
        throw new Error(`ভর্তি কার্যক্রম কোড "${code}" ইতিমধ্যে ব্যবহৃত হয়েছে।`);
      }
      await tx.admissionCampaigns.add(campaign);
      await tx.admissionSeatPools.bulkAdd(seatPools);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId,
          entityType: 'campaign',
          entityId: campaignId,
          action: 'CREATE_CAMPAIGN',
          toStatus: policyStatus,
          metadata: {
            code,
            selectionMode: campaign.selectionMode,
            totalCapacity: seatPools.reduce((sum, p) => sum + p.totalCapacity, 0),
          },
        })
      );
    }
  );

  recordAuditEvent({
    eventType: 'ADMISSION_CAMPAIGN_CREATED',
    action: 'CREATE_CAMPAIGN',
    status: 'SUCCESS',
    details: { campaignId, code, selectionMode: campaign.selectionMode },
  });

  return {
    success: true,
    data: { campaign, seatPools },
    entityId: campaignId,
    revision: campaign.revision,
  };
}

export async function updateAdmissionCampaignPolicy(
  campaignId: string,
  patch: Partial<
    Pick<
      AdmissionCampaign,
      | 'titleBn'
      | 'titleEn'
      | 'selectionMode'
      | 'allowDirectException'
      | 'allowTcException'
      | 'isMandatoryCentralSelection'
      | 'policyStatus'
      | 'authorityName'
      | 'circularRef'
      | 'sourceUrl'
      | 'applicationStartDate'
      | 'applicationEndDate'
      | 'admissionDeadline'
      | 'minAgeYears'
      | 'maxAgeYears'
      | 'requiredDocuments'
      | 'applicationFeeMinor'
      | 'admissionFeeMinor'
      | 'feeHeadId'
      | 'waitlistEnabled'
      | 'offerValidityDays'
      | 'tieBreakRules'
    >
  >,
  expectedRevision?: number,
  reason?: string
): Promise<AdmissionMutationResult<AdmissionCampaign>> {
  assertPermission('admission:manage_campaign', 'Update Admission Campaign Policy');

  const actor = getAdmissionActor();
  const updated = await db.transaction(
    'rw',
    [db.admissionCampaigns, db.admissionAuditLogs],
    async (tx) => {
      const existing = await tx.admissionCampaigns.get(campaignId);
      if (!existing) {
        throw new Error(`Admission campaign not found: ${campaignId}`);
      }
      if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
        throw new Error(
          `CONFLICT: Campaign ${campaignId} revision mismatch (expected ${expectedRevision}, found ${existing.revision}).`
        );
      }
      if (existing.policyStatus === 'closed') {
        throw new Error('বন্ধ হয়ে যাওয়া ভর্তি কার্যক্রমের নীতিমালা পরিবর্তন করা যাবে না।');
      }
      if (
        existing.policyStatus === 'frozen' &&
        patch.selectionMode &&
        patch.selectionMode !== existing.selectionMode
      ) {
        throw new Error(
          'নির্বাচন চলাকালে (Frozen Policy) নির্বাচন পদ্ধতি পরিবর্তন করা নিষিদ্ধ। (Cannot change selection mode while policy is frozen.)'
        );
      }

      const nextMandatory =
        patch.isMandatoryCentralSelection !== undefined
          ? patch.isMandatoryCentralSelection
          : existing.isMandatoryCentralSelection;
      const nextMode = patch.selectionMode || existing.selectionMode;
      if (nextMandatory && nextMode !== 'official_import') {
        throw new Error(
          'সরকারি বাধ্যতামূলক নির্বাচনে স্থানীয় নির্বাচন পদ্ধতি (লটারি, পরীক্ষা বা সরাসরি ভর্তি) চালু করা যাবে না।'
        );
      }
      if (nextMandatory && patch.allowDirectException) {
        throw new Error('সরকারি বাধ্যতামূলক নির্বাচনে সরাসরি ভর্তি ব্যতিক্রম অনুমোদিত নয়।');
      }

      const now = new Date().toISOString();
      const nextStatus = patch.policyStatus || existing.policyStatus;
      const next: AdmissionCampaign = {
        ...existing,
        ...patch,
        allowDirectException: nextMandatory ? false : (patch.allowDirectException ?? existing.allowDirectException),
        policyVersion:
          patch.selectionMode || patch.requiredDocuments || patch.tieBreakRules
            ? existing.policyVersion + 1
            : existing.policyVersion,
        policyStatus: nextStatus,
        approvedBy: nextStatus === 'approved' ? existing.approvedBy || actor.name : existing.approvedBy,
        approvedAt: nextStatus === 'approved' ? existing.approvedAt || now : existing.approvedAt,
        frozenAt: nextStatus === 'frozen' ? existing.frozenAt || now : existing.frozenAt,
        revision: existing.revision + 1,
        updatedAt: now,
      };

      await tx.admissionCampaigns.put(next);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: existing.institutionId,
          campaignId,
          entityType: 'campaign',
          entityId: campaignId,
          action: 'UPDATE_CAMPAIGN_POLICY',
          fromStatus: existing.policyStatus,
          toStatus: next.policyStatus,
          reason,
        })
      );
      return next;
    }
  );

  return {
    success: true,
    data: updated,
    entityId: updated.id,
    revision: updated.revision,
  };
}

export interface AssignCampaignMethodOptions {
  expectedRevision?: number;
  /** Required only when formally changing an already-assigned method before any freeze/offer/conversion */
  authorizedCorrectionReason?: string;
}

/**
 * Authoritatively assigns (or, if unlocked & formally justified, updates) the admission selection method
 * for a campaign and propagates it consistently to undecided/non-terminal applications inside ONE scoped transaction.
 *
 * Strictly prevents changing the method once selection is frozen, a selection run is committed,
 * offers are issued, or admissions are finalized.
 */
export async function assignCampaignSelectionMethod(
  campaignId: string,
  method: AdmissionVisibleMethod,
  options?: AssignCampaignMethodOptions
): Promise<AdmissionMutationResult<{ campaign: AdmissionCampaign; updatedApplicationCount: number }>> {
  assertPermission('admission:manage_campaign', 'Assign Admission Selection Method');

  const actor = getAdmissionActor();

  const result = await db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionApplications,
      db.admissionSelectionRuns,
      db.admissionOffers,
      db.admissionConversions,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const existing = await tx.admissionCampaigns.get(campaignId);
      if (!existing) {
        throw new Error(`Admission campaign not found: ${campaignId}`);
      }
      if (options?.expectedRevision !== undefined && existing.revision !== options.expectedRevision) {
        throw new Error(
          `CONFLICT: Campaign ${existing.code} revision mismatch (expected ${options.expectedRevision}, found ${existing.revision}).`
        );
      }
      if (existing.policyStatus === 'closed') {
        throw new Error('বন্ধ ভর্তি কার্যক্রমের পদ্ধতি পরিবর্তন করা যাবে না।');
      }

      // Enforce mandatory centralized selection at the authoritative service boundary
      if (existing.isMandatoryCentralSelection && method !== 'official_import') {
        throw new Error(
          'সরকারি/কেন্দ্রীয় নির্বাচন বাধ্যতামূলক থাকায় স্থানীয় ভর্তি পদ্ধতি (সরাসরি, লটারি বা ভর্তি পরীক্ষা) নির্বাচন নিষিদ্ধ।'
        );
      }

      // Idempotent no-op if already set to the exact same method
      if (existing.selectionMode === method) {
        return { campaign: existing, updatedApplicationCount: 0, replayed: true };
      }

      // Enforce freeze/offer/conversion lock guards
      const [runs, offers, conversions, apps] = await Promise.all([
        tx.admissionSelectionRuns.where('campaignId').equals(campaignId).toArray(),
        tx.admissionOffers.where('campaignId').equals(campaignId).toArray(),
        tx.admissionConversions.where('campaignId').equals(campaignId).toArray(),
        tx.admissionApplications.where('campaignId').equals(campaignId).toArray(),
      ]);

      const activeConversions = conversions.filter((c) => c.status === 'committed');
      if (activeConversions.length > 0) {
        throw new Error(
          'METHOD_LOCKED: ইতিমধ্যে চূড়ান্ত ভর্তি সম্পন্ন হয়ে যাওয়ায় ভর্তির পদ্ধতি পরিবর্তন করা যাবে না।'
        );
      }

      const activeOffers = offers.filter((o) => ['offered', 'accepted', 'admitted'].includes(o.status));
      if (activeOffers.length > 0) {
        throw new Error(
          'METHOD_LOCKED: সক্রিয় আসন সংরক্ষণ/অফার থাকা অবস্থায় ভর্তির পদ্ধতি পরিবর্তন করা যাবে না।'
        );
      }

      const activeRuns = runs.filter((r) => ['draft', 'approved', 'published'].includes(r.status));
      if (existing.policyStatus === 'frozen' || activeRuns.length > 0) {
        throw new Error(
          'METHOD_LOCKED: নির্বাচন ফলাফল বা লটারি/মেধাতালিকা তৈরি হয়ে যাওয়ায় ভর্তির পদ্ধতি পরিবর্তন করা যাবে না।'
        );
      }

      // If changing from an already-selected non-pending method, require an explicit auditable correction reason
      const isCorrectionChange = existing.selectionMode !== 'pending';
      if (isCorrectionChange && !options?.authorizedCorrectionReason?.trim()) {
        throw new Error(
          'পূর্বনির্ধারিত ভর্তির পদ্ধতি পরিবর্তন করতে অনুমোদিত কারণ উল্লেখ করা আবশ্যক।'
        );
      }

      const now = new Date().toISOString();
      const nextCampaign: AdmissionCampaign = {
        ...existing,
        selectionMode: method,
        policyVersion: existing.policyVersion + 1,
        policyStatus: existing.policyStatus === 'draft' ? 'approved' : existing.policyStatus,
        approvedBy: existing.approvedBy || actor.name,
        approvedAt: existing.approvedAt || now,
        revision: existing.revision + 1,
        updatedAt: now,
      };

      await tx.admissionCampaigns.put(nextCampaign);

      // Propagate method consistently to all undecided / policy-bound non-terminal applications
      let updatedApplicationCount = 0;
      for (const app of apps) {
        if (['admitted', 'withdrawn', 'cancelled'].includes(app.status)) continue;
        // Preserve explicit TC transfer exceptions unless campaign is mandatory central without TC exception
        if (
          app.assignedRoute === 'tc_transfer' &&
          (existing.allowTcException || !existing.isMandatoryCentralSelection)
        ) {
          continue;
        }
        if (app.assignedRoute === 'pending' || app.assignedRoute === existing.selectionMode) {
          await tx.admissionApplications.put({
            ...app,
            assignedRoute: method,
            revision: app.revision + 1,
            updatedAt: now,
          });
          updatedApplicationCount++;
        }
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: existing.institutionId,
          campaignId,
          entityType: 'campaign',
          entityId: campaignId,
          action: isCorrectionChange ? 'CHANGE_SELECTION_METHOD_CORRECTION' : 'ASSIGN_SELECTION_METHOD',
          fromStatus: existing.selectionMode,
          toStatus: method,
          reason: options?.authorizedCorrectionReason?.trim() || `Assigned selection method: ${method}`,
          metadata: {
            previousMode: existing.selectionMode,
            nextMode: method,
            updatedApplicationCount,
            policyVersion: nextCampaign.policyVersion,
          },
        })
      );

      return { campaign: nextCampaign, updatedApplicationCount, replayed: false };
    }
  );

  return {
    success: true,
    data: {
      campaign: result.campaign,
      updatedApplicationCount: result.updatedApplicationCount,
    },
    entityId: result.campaign.id,
    revision: result.campaign.revision,
    replayed: result.replayed,
  };
}

/**
 * Pure deterministic evaluator of unresolved exceptions on an application.
 * Never mutates records or auto-verifies documents; exposes actionable inline indicators.
 */
export function inspectApplicationIssues(
  application: AdmissionApplication,
  documentChecks: AdmissionDocumentCheck[] = []
): AdmissionApplicationIssue[] {
  const issues: AdmissionApplicationIssue[] = [];

  if (application.status === 'admitted' || application.status === 'withdrawn' || application.status === 'cancelled') {
    return issues;
  }

  if (application.duplicateReviewStatus === 'flagged') {
    issues.push({
      code: 'duplicate',
      severity: 'error',
      labelBn: 'ডুপ্লিকেট যাচাই বাকি',
      labelEn: 'Duplicate review required',
    });
  }

  if (application.assignedRoute === 'tc_transfer' && application.tcVerificationStatus === 'rejected') {
    issues.push({
      code: 'tc_rejected',
      severity: 'error',
      labelBn: 'টিসি বাতিল / অমিল',
      labelEn: 'TC rejected / mismatch',
    });
  } else if (application.assignedRoute === 'tc_transfer' && application.tcVerificationStatus !== 'verified') {
    issues.push({
      code: 'tc_pending',
      severity: 'warning',
      labelBn: 'টিসি যাচাই বাকি',
      labelEn: 'TC verification pending',
    });
  }

  if (application.status === 'needs_correction') {
    issues.push({
      code: 'needs_correction',
      severity: 'warning',
      labelBn: 'সংশোধন প্রয়োজন',
      labelEn: 'Needs correction',
    });
  }

  if (application.status === 'ineligible') {
    issues.push({
      code: 'ineligible',
      severity: 'error',
      labelBn: 'অযোগ্য চিহ্নিত',
      labelEn: 'Marked ineligible',
    });
  }

  const badDocs = documentChecks.filter((d) => d.status === 'rejected' || d.status === 'mismatch');
  if (badDocs.length > 0) {
    issues.push({
      code: 'missing_docs',
      severity: 'warning',
      labelBn: `${badDocs.length}টি কাগজপত্রে অমিল/বাতিল`,
      labelEn: `${badDocs.length} document mismatch/rejected`,
    });
  }

  return issues;
}

/**
 * Single authoritative selection-eligibility predicate shared across:
 * - Applicant List ready/eligible counts
 * - Admission Examination candidate roster & roll assignment
 * - Auditable Lottery eligible pool & draw
 *
 * Strictly source-agnostic: manual entry, Excel import, and Smart Fill obey
 * the exact same rules. Blocks only drafts, terminal/already-selected rows,
 * flagged unresolved duplicates, explicitly ineligible/needs_correction rows,
 * and unverified TC transfer exceptions.
 */
export function isApplicationEligibleForSelection(
  application: Pick<
    AdmissionApplication,
    'status' | 'assignedRoute' | 'duplicateReviewStatus' | 'tcVerificationStatus'
  >,
  expectedRoute?: AdmissionSelectionMode
): boolean {
  if (!['submitted', 'under_review', 'eligible'].includes(application.status)) {
    return false;
  }
  if (application.duplicateReviewStatus === 'flagged') {
    return false;
  }
  if (application.assignedRoute === 'tc_transfer' && application.tcVerificationStatus !== 'verified') {
    return false;
  }
  if (expectedRoute && expectedRoute !== 'pending') {
    if (application.assignedRoute !== expectedRoute && application.assignedRoute !== 'pending') {
      return false;
    }
  }
  return true;
}

export async function updateSeatPoolCapacity(
  seatPoolId: string,
  newTotalCapacity: number,
  expectedRevision?: number,
  reason?: string
): Promise<AdmissionMutationResult<AdmissionSeatPool>> {
  assertPermission('admission:manage_campaign', 'Update Admission Seat Pool Capacity');

  if (!Number.isInteger(newTotalCapacity) || newTotalCapacity < 0) {
    throw new Error('আসন সংখ্যা অবশ্যই অঋণাত্মক পূর্ণসংখ্যা হতে হবে।');
  }

  const updated = await db.transaction(
    'rw',
    [db.admissionSeatPools, db.admissionAuditLogs],
    async (tx) => {
      const pool = await tx.admissionSeatPools.get(seatPoolId);
      if (!pool) throw new Error(`Seat pool not found: ${seatPoolId}`);
      if (expectedRevision !== undefined && pool.revision !== expectedRevision) {
        throw new Error(
          `CONFLICT: Seat pool revision mismatch (expected ${expectedRevision}, found ${pool.revision}).`
        );
      }
      const committedOrReserved = pool.confirmedCount + pool.reservedCount;
      if (newTotalCapacity < committedOrReserved) {
        throw new Error(
          `আসন সংখ্যা ${committedOrReserved}-এর কম করা যাবে না কারণ ${pool.confirmedCount} জন চূড়ান্ত ভর্তি এবং ${pool.reservedCount}টি সক্রিয় অফার সংরক্ষিত আছে।`
        );
      }
      const next: AdmissionSeatPool = {
        ...pool,
        totalCapacity: newTotalCapacity,
        revision: pool.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      await tx.admissionSeatPools.put(next);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: pool.institutionId,
          campaignId: pool.campaignId,
          entityType: 'seat_pool',
          entityId: seatPoolId,
          action: 'UPDATE_SEAT_CAPACITY',
          reason,
          metadata: {
            previousCapacity: pool.totalCapacity,
            newTotalCapacity,
            confirmedCount: pool.confirmedCount,
            reservedCount: pool.reservedCount,
          },
        })
      );
      return next;
    }
  );

  return {
    success: true,
    data: updated,
    entityId: updated.id,
    revision: updated.revision,
  };
}

export function computeFreeSeats(pool: Pick<AdmissionSeatPool, 'totalCapacity' | 'confirmedCount' | 'reservedCount'>): number {
  return Math.max(0, pool.totalCapacity - pool.confirmedCount - pool.reservedCount);
}

// ============================================================================
// 2. DUPLICATE DETECTION & APPLICATION INTAKE (NO STUDENT CREATED YET)
// ============================================================================

export interface DuplicateMatchResult {
  matchedApplicantIds: string[];
  matchedStudentIds: string[];
  reasons: string[];
}

export async function detectDuplicateApplicantInTx(
  tx: CanonicalDbClient,
  institutionId: string,
  candidate: Partial<AdmissionApplicant>,
  excludeApplicantId?: string
): Promise<DuplicateMatchResult> {
  const matchedApplicantIds = new Set<string>();
  const matchedStudentIds = new Set<string>();
  const reasons: string[] = [];

  const brn = (candidate.birthRegistrationNo || '').trim();
  const normName = (candidate.name || candidate.nameBn || '').trim().toLowerCase();
  const dob = (candidate.dateOfBirth || '').trim();
  const mobile = normalizeBnDigitsToAscii(candidate.fatherMobile || candidate.guardianMobile || '').replace(/\D/g, '');

  const [existingApplicants, existingStudents] = await Promise.all([
    tx.admissionApplicants.toArray(),
    tx.students.toArray(),
  ]);

  for (const app of existingApplicants) {
    if (!app || app.id === excludeApplicantId || app.institutionId !== institutionId) continue;
    if (brn && app.birthRegistrationNo && app.birthRegistrationNo.trim() === brn) {
      matchedApplicantIds.add(app.id);
      reasons.push(`Duplicate BRN (${brn}) matches applicant ${app.nameBn || app.name}`);
      continue;
    }
    const otherName = (app.name || app.nameBn || '').trim().toLowerCase();
    const otherMobile = normalizeBnDigitsToAscii(app.fatherMobile || app.guardianMobile || '').replace(/\D/g, '');
    if (normName && dob && otherName === normName && app.dateOfBirth === dob && mobile && otherMobile === mobile) {
      matchedApplicantIds.add(app.id);
      reasons.push(`Potential duplicate applicant (same name, DOB & guardian mobile): ${app.nameBn || app.name}`);
    }
  }

  for (const st of existingStudents as Student[]) {
    if (!st) continue;
    if (brn && st.birthRegistrationNo && st.birthRegistrationNo.trim() === brn) {
      matchedStudentIds.add(st.id);
      reasons.push(`Matches existing student BRN (${brn}): ${st.nameBn || st.name} (ID: ${st.studentId})`);
      continue;
    }
    const stName = (st.name || st.nameBn || '').trim().toLowerCase();
    const stMobile = normalizeBnDigitsToAscii(st.fatherMobile || st.guardianMobile || '').replace(/\D/g, '');
    if (normName && dob && stName === normName && st.dateOfBirth === dob && mobile && stMobile === mobile) {
      matchedStudentIds.add(st.id);
      reasons.push(`Potential match with existing student: ${st.nameBn || st.name} (ID: ${st.studentId})`);
    }
  }

  return {
    matchedApplicantIds: Array.from(matchedApplicantIds),
    matchedStudentIds: Array.from(matchedStudentIds),
    reasons,
  };
}

export function resolveCanonicalClassCode(classId?: string, classLabel?: string, classLabelBn?: string): string {
  const appClasses = sortAcademicClasses(useAppStore.getState().academicClasses || []);
  const cls = appClasses.find(
    (c) =>
      c.id === classId ||
      (c.code && classId && c.code.toUpperCase() === classId.toUpperCase()) ||
      c.name === classLabel ||
      (classLabelBn && c.nameBn === classLabelBn)
  );

  // 1. Authoritative immutable AcademicClass.code (e.g. C06 -> '06', P01/C00 -> '00')
  const fromCanonicalCode = extractNumericClassCodeForAdmission(cls);
  if (fromCanonicalCode !== null) {
    return fromCanonicalCode;
  }

  const probe = `${cls?.name || ''} ${classLabel || ''} ${cls?.nameBn || ''} ${classLabelBn || ''} ${classId || ''}`.toLowerCase();

  // Check explicit numeric grade (1..12) in English or Bengali
  const asciiProbe = normalizeBnDigitsToAscii(probe);
  const numMatch = asciiProbe.match(/\b(1[0-2]|0?[1-9])\b/);
  if (numMatch) {
    return numMatch[1].padStart(2, '0');
  }

  // Bengali ordinal class words
  const bnMap: Array<[RegExp, string]> = [
    [/প্রথম|one|first|ebtedayi.*1/, '01'],
    [/দ্বিতীয়|দ্বিতীয়|two|second/, '02'],
    [/তৃতীয়|তৃতীয়|three|third/, '03'],
    [/চতুর্থ|four|fourth/, '04'],
    [/পঞ্চম|five|fifth/, '05'],
    [/ষষ্ঠ|six|sixth/, '06'],
    [/সপ্তম|seven|seventh/, '07'],
    [/অষ্টম|eight|eighth/, '08'],
    [/নবম|nine|ninth/, '09'],
    [/দশম|ten|tenth|dakhil/, '10'],
    [/একাদশ|eleven|eleventh|alim.*1|hsc.*1/, '11'],
    [/দ্বাদশ|twelve|twelfth|alim.*2|hsc.*2/, '12'],
    [/প্লে|play|নার্সারি|nursery|কেজি|kg|প্রাক|pre/, '00'],
  ];
  for (const [rx, code] of bnMap) {
    if (rx.test(probe)) return code;
  }

  // Fallback to canonical list position (bounded 01..99)
  if (cls) {
    const idx = appClasses.findIndex((c) => c.id === cls.id);
    if (idx >= 0 && idx < 99) {
      return String(idx + 1).padStart(2, '0');
    }
  }
  return '00';
}

/**
 * Normalizes an application number strictly for uniqueness collision checks:
 * converts Bengali digits to ASCII, strips whitespace, and uppercases.
 * Never mutates the stored custom display string.
 */
export function normalizeApplicationNumberKey(raw: string): string {
  return normalizeBnDigitsToAscii(String(raw || ''))
    .replace(/\s+/g, '')
    .trim()
    .toUpperCase();
}

export interface SaveAdmissionApplicationInput {
  applicationId?: string;
  applicantId?: string;
  campaignId: string;
  /** Optional user-provided custom form/application number (preserves meaningful characters & leading zeros) */
  customApplicationNo?: string;
  /** Audit provenance only — never creates separate validation or lifecycle rules */
  intakeSource?: 'manual' | 'excel_import' | 'smart_fill';
  quotaCode?: string;
  groupId?: string;
  sectionId?: string;
  shiftId?: string;
  mode: 'draft' | 'submit';
  applicantData: Partial<AdmissionApplicant>;
  applicationFeePaid?: boolean;
  applicationFeeAmountMinor?: number;
  applicationFeeReceiptNo?: string;
  applicationPaymentMethod?: string;
  externalApplicantId?: string;
  externalAuthority?: string;
  /** Optional explicit exception route requested (e.g. TC) — ONLY validated by office policy */
  requestedRoute?: AdmissionSelectionMode;
}

/**
 * Creates or updates an AdmissionApplicant + AdmissionApplication + DocumentChecks atomically.
 * Strictly NEVER creates a Student master or financial ledger entry on application submission!
 */
export async function saveAdmissionApplication(
  input: SaveAdmissionApplicationInput
): Promise<
  AdmissionMutationResult<{
    applicant: AdmissionApplicant;
    application: AdmissionApplication;
    documentChecks: AdmissionDocumentCheck[];
    duplicates: DuplicateMatchResult;
  }>
> {
  assertPermission('admission:application_write', 'Save Admission Application');

  const validationErrors = validateBilingualApplicantFields(input.applicantData);
  if (validationErrors.length > 0) {
    throw new Error(validationErrors[0]);
  }

  const institutionId = getAdmissionInstitutionId();
  const actor = getAdmissionActor();

  const requestedCustomNo = (input.customApplicationNo || input.applicantData.formNo || '').trim();

  // Pre-allocate canonical YYCCNNN applicationNo when creating a brand-new application without a custom form number
  let preAllocatedAppNo: string | undefined;
  if (!input.applicationId) {
    const campaignPreview = await db.admissionCampaigns.get(input.campaignId);
    if (!campaignPreview) {
      throw new Error(`Admission campaign not found: ${input.campaignId}`);
    }
    if (requestedCustomNo) {
      preAllocatedAppNo = requestedCustomNo;
    } else {
      const yrDigits =
        normalizeBnDigitsToAscii(campaignPreview.admissionYearLabel || '')
          .replace(/[^0-9]/g, '') || new Date().getFullYear().toString();
      const yy = yrDigits.slice(-2).padStart(2, '0');
      const cc = resolveCanonicalClassCode(
        campaignPreview.classId,
        campaignPreview.classLabel,
        campaignPreview.classLabelBn
      );

      // Snapshot occupied application numbers in this institution/year/class so auto-numbering skips occupied custom numbers
      const existingAppsInInst = (await db.admissionApplications.toArray()).filter(
        (a) =>
          a &&
          a.institutionId === institutionId &&
          a.admissionYearId === campaignPreview.admissionYearId &&
          a.classId === campaignPreview.classId
      );
      const occupiedKeys = new Set(
        existingAppsInInst.map((a) => normalizeApplicationNumberKey(a.applicationNo))
      );

      let allocated: string | undefined;
      for (let attempt = 0; attempt < 999; attempt++) {
        const seq = await nextAtomicSequence(
          `adm_app_${institutionId}_${yy}_${cc}`,
          'APP',
          `${yy}${cc}`
        );
        if (seq > 999) {
          throw new Error(
            `APPLICATION_SEQUENCE_EXHAUSTED: ${yy}${cc} শ্রেণির জন্য ৩-ডিজিটের আবেদন নম্বর সীমা (৯৯৯) পূর্ণ হয়েছে।`
          );
        }
        const candidate = `${yy}${cc}${String(seq).padStart(3, '0')}`;
        if (!occupiedKeys.has(normalizeApplicationNumberKey(candidate))) {
          allocated = candidate;
          break;
        }
      }
      if (!allocated) {
        throw new Error(
          `APPLICATION_SEQUENCE_EXHAUSTED: ${yy}${cc} শ্রেণির জন্য কোনো খালি আবেদন নম্বর পাওয়া যায়নি।`
        );
      }
      preAllocatedAppNo = allocated;
    }
  }

  const result = await db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionApplicants,
      db.admissionApplications,
      db.admissionDocumentChecks,
      db.students,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const campaign = await tx.admissionCampaigns.get(input.campaignId);
      if (!campaign) {
        throw new Error(`Admission campaign not found: ${input.campaignId}`);
      }
      if (campaign.policyStatus === 'closed') {
        throw new Error('এই ভর্তি কার্যক্রম বন্ধ রয়েছে; নতুন আবেদন গ্রহণ করা যাবে না।');
      }

      const pools = await tx.admissionSeatPools.where('campaignId').equals(campaign.id).toArray();
      const targetQuota = (input.quotaCode || 'GENERAL').trim().toUpperCase();
      const matchedPool =
        pools.find((p) => p.quotaCode === targetQuota) ||
        pools.find((p) => p.quotaCode === 'GENERAL') ||
        pools[0];

      const existingApp = input.applicationId
        ? await tx.admissionApplications.get(input.applicationId)
        : undefined;
      if (existingApp && ['admitted', 'withdrawn', 'cancelled'].includes(existingApp.status)) {
        throw new Error(`Cannot edit application in terminal status "${existingApp.status}".`);
      }

      const existingApplicant = existingApp
        ? await tx.admissionApplicants.get(existingApp.applicantId)
        : input.applicantId
          ? await tx.admissionApplicants.get(input.applicantId)
          : undefined;

      const now = new Date().toISOString();
      const applicantId = existingApplicant?.id || generateId('admpl_');

      // Sanitize blood group: never fabricate a default blood group
      const cleanBloodGroup = (input.applicantData.bloodGroup || '').trim();
      const cleanBrn = (input.applicantData.birthRegistrationNo || '').trim();

      const duplicates = await detectDuplicateApplicantInTx(
        tx,
        institutionId,
        { ...input.applicantData, birthRegistrationNo: cleanBrn },
        applicantId
      );

      const hasDuplicateFlags =
        duplicates.matchedApplicantIds.length > 0 || duplicates.matchedStudentIds.length > 0;

      const applicant: AdmissionApplicant = {
        ...(existingApplicant || {}),
        ...input.applicantData,
        id: applicantId,
        institutionId,
        name: (input.applicantData.name ?? existingApplicant?.name ?? '').trim(),
        nameBn: (input.applicantData.nameBn ?? existingApplicant?.nameBn ?? '').trim(),
        birthRegistrationNo: cleanBrn || undefined,
        bloodGroup: cleanBloodGroup,
        duplicateCandidateIds: hasDuplicateFlags
          ? [...duplicates.matchedApplicantIds, ...duplicates.matchedStudentIds]
          : existingApplicant?.duplicateCandidateIds,
        revision: (existingApplicant?.revision || 0) + 1,
        createdAt: existingApplicant?.createdAt || now,
        updatedAt: now,
      };

      // Policy route determination: applicant CANNOT bypass mandatory campaign selection policy.
      // Only default to campaign.selectionMode unless TC exception is explicitly allowed by policy & TC info exists.
      let assignedRoute: AdmissionSelectionMode = campaign.selectionMode;
      if (
        input.requestedRoute === 'tc_transfer' &&
        (campaign.selectionMode === 'tc_transfer' || campaign.allowTcException)
      ) {
        assignedRoute = 'tc_transfer';
      } else if (
        input.requestedRoute === 'direct' &&
        !campaign.isMandatoryCentralSelection &&
        (campaign.selectionMode === 'direct' || campaign.allowDirectException)
      ) {
        assignedRoute = 'direct';
      }

      const nextStatus: AdmissionApplicationStatus =
        input.mode === 'submit'
          ? existingApp?.status === 'needs_correction'
            ? 'submitted'
            : 'submitted'
          : existingApp?.status && existingApp.status !== 'draft'
            ? existingApp.status
            : 'draft';

      const allAppsInTx = await tx.admissionApplications.toArray();
      const sameCampaignApps = allAppsInTx.filter((a) => a && a.campaignId === campaign.id);

      // Prevent duplicate active application by the same applicant in the same campaign
      if (!existingApp) {
        const alreadyApplied = sameCampaignApps.find(
          (a) =>
            !['withdrawn', 'cancelled'].includes(a.status) &&
            (a.applicantId === applicantId ||
              (cleanBrn &&
                duplicates.matchedApplicantIds.includes(a.applicantId)))
        );
        if (alreadyApplied) {
          throw new Error(
            `এই আবেদনকারীর নামে এই ভর্তি কার্যক্রমে ইতিমধ্যে একটি সক্রিয় আবেদন (${alreadyApplied.applicationNo}) রয়েছে।`
          );
        }
      }

      const applicationId = existingApp?.id || generateId('admapp_');
      const applicationNo = existingApp
        ? (requestedCustomNo || existingApp.applicationNo)
        : preAllocatedAppNo!;

      // Authoritative uniqueness check on normalized applicationNo (Bengali/English digits & whitespace normalized)
      const normAppKey = normalizeApplicationNumberKey(applicationNo);
      const appNoCollision = allAppsInTx.find(
        (a) =>
          a &&
          a.id !== applicationId &&
          a.institutionId === institutionId &&
          a.admissionYearId === campaign.admissionYearId &&
          a.classId === campaign.classId &&
          normalizeApplicationNumberKey(a.applicationNo) === normAppKey
      );
      if (appNoCollision) {
        throw new Error(
          `DUPLICATE_APPLICATION_NO: আবেদন/ফরম নম্বর "${applicationNo}" ইতিমধ্যে ব্যবহৃত হয়েছে (${appNoCollision.applicationNo})।`
        );
      }

      const hasTcDetails = Boolean(applicant.prevTcNo || applicant.documentTc || assignedRoute === 'tc_transfer');
      const application: AdmissionApplication = {
        ...(existingApp || {}),
        id: applicationId,
        institutionId,
        applicationNo,
        campaignId: campaign.id,
        applicantId,
        seatPoolId: matchedPool?.id,
        admissionYearId: campaign.admissionYearId,
        sessionId: campaign.sessionId,
        classId: campaign.classId,
        groupId: input.groupId ?? existingApp?.groupId ?? campaign.groupId ?? '',
        sectionId: input.sectionId ?? existingApp?.sectionId ?? campaign.sectionId ?? '',
        shiftId: input.shiftId ?? existingApp?.shiftId ?? campaign.shiftId ?? '',
        quotaCode: matchedPool?.quotaCode || targetQuota,
        status: nextStatus,
        assignedRoute,
        applicationDate: existingApp?.applicationDate || now.slice(0, 10),
        tcVerificationStatus: hasTcDetails
          ? existingApp?.tcVerificationStatus && existingApp.tcVerificationStatus !== 'not_applicable'
            ? existingApp.tcVerificationStatus
            : 'pending'
          : 'not_applicable',
        duplicateReviewStatus:
          existingApp?.duplicateReviewStatus && existingApp.duplicateReviewStatus !== 'none'
            ? existingApp.duplicateReviewStatus
            : hasDuplicateFlags
              ? 'flagged'
              : 'none',
        duplicateConflictIds: hasDuplicateFlags
          ? [...duplicates.matchedApplicantIds, ...duplicates.matchedStudentIds]
          : existingApp?.duplicateConflictIds,
        applicationFeePaid: input.applicationFeePaid ?? existingApp?.applicationFeePaid ?? false,
        applicationFeeAmountMinor:
          input.applicationFeeAmountMinor ?? existingApp?.applicationFeeAmountMinor ?? campaign.applicationFeeMinor ?? 0,
        applicationFeeReceiptNo: input.applicationFeeReceiptNo ?? existingApp?.applicationFeeReceiptNo,
        applicationPaymentMethod: input.applicationPaymentMethod ?? existingApp?.applicationPaymentMethod,
        externalApplicantId: input.externalApplicantId?.trim() || existingApp?.externalApplicantId,
        externalAuthority: input.externalAuthority?.trim() || existingApp?.externalAuthority,
        revision: (existingApp?.revision || 0) + 1,
        createdBy: existingApp?.createdBy || actor.name,
        createdAt: existingApp?.createdAt || now,
        updatedAt: now,
      };

      await tx.admissionApplicants.put(applicant);
      await tx.admissionApplications.put(application);

      // Ensure required document check rows exist for verification workflow
      const existingChecks = await tx.admissionDocumentChecks
        .where('applicationId')
        .equals(applicationId)
        .toArray();
      const checkByType = new Map<AdmissionDocumentType, AdmissionDocumentCheck>(
        existingChecks.map((c) => [c.documentType, c])
      );

      const requiredDocs = new Set<AdmissionDocumentType>(campaign.requiredDocuments || ['birth_certificate', 'photo']);
      if (assignedRoute === 'tc_transfer') requiredDocs.add('tc');
      if (application.quotaCode !== 'GENERAL') requiredDocs.add('quota_certificate');

      const docRefMap: Partial<Record<AdmissionDocumentType, string | undefined>> = {
        birth_certificate: applicant.documentBirthCertificate,
        tc: applicant.documentTc,
        photo: applicant.photo || applicant.photoUrl,
        father_nid: applicant.documentFatherNid,
        mother_nid: applicant.documentMotherNid,
        previous_marksheet: applicant.documentRegistrationCard,
      };

      const savedChecks: AdmissionDocumentCheck[] = [];
      for (const docType of requiredDocs) {
        const prevCheck = checkByType.get(docType);
        const ref = docRefMap[docType];
        if (prevCheck) {
          if (ref && prevCheck.documentRef !== ref) {
            const updatedCheck: AdmissionDocumentCheck = {
              ...prevCheck,
              documentRef: ref,
              revision: prevCheck.revision + 1,
              updatedAt: now,
            };
            await tx.admissionDocumentChecks.put(updatedCheck);
            savedChecks.push(updatedCheck);
          } else {
            savedChecks.push(prevCheck);
          }
        } else {
          const labels = DOCUMENT_TYPE_LABELS[docType] || { bn: docType, en: docType };
          const check: AdmissionDocumentCheck = {
            id: generateId('admdoc_'),
            institutionId,
            applicationId,
            applicantId,
            documentType: docType,
            labelBn: labels.bn,
            labelEn: labels.en,
            documentRef: ref,
            status: 'pending',
            revision: 1,
            updatedAt: now,
          };
          await tx.admissionDocumentChecks.add(check);
          savedChecks.push(check);
        }
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: campaign.id,
          applicationId,
          entityType: 'application',
          entityId: applicationId,
          action: existingApp ? 'UPDATE_APPLICATION' : 'CREATE_APPLICATION',
          fromStatus: existingApp?.status,
          toStatus: application.status,
          metadata: {
            applicationNo,
            assignedRoute,
            duplicateFlagged: hasDuplicateFlags,
          },
        })
      );

      return { applicant, application, documentChecks: savedChecks, duplicates };
    }
  );

  return {
    success: true,
    data: result,
    entityId: result.application.id,
    revision: result.application.revision,
  };
}

// ============================================================================
// 3. VERIFICATION, DOCUMENT CHECKS, TC VERIFICATION & STATE TRANSITION GUARD
// ============================================================================

export async function verifyAdmissionDocument(
  checkId: string,
  status: AdmissionDocumentCheckStatus,
  note?: string
): Promise<AdmissionMutationResult<AdmissionDocumentCheck>> {
  assertPermission('admission:verify', 'Verify Admission Document');

  const actor = getAdmissionActor();
  const updated = await db.transaction(
    'rw',
    [db.admissionDocumentChecks, db.admissionApplications, db.admissionAuditLogs],
    async (tx) => {
      const existing = await tx.admissionDocumentChecks.get(checkId);
      if (!existing) throw new Error(`Document check not found: ${checkId}`);

      const now = new Date().toISOString();
      const next: AdmissionDocumentCheck = {
        ...existing,
        status,
        note: note?.trim() || existing.note,
        verifiedBy: actor.name,
        verifiedAt: now,
        revision: existing.revision + 1,
        updatedAt: now,
      };
      await tx.admissionDocumentChecks.put(next);

      // Sync TC verification status onto parent application when verifying 'tc' document
      const app = await tx.admissionApplications.get(existing.applicationId);
      if (app && existing.documentType === 'tc') {
        const nextTcStatus =
          status === 'verified'
            ? 'verified'
            : status === 'rejected' || status === 'mismatch'
              ? 'rejected'
              : 'pending';
        await tx.admissionApplications.put({
          ...app,
          tcVerificationStatus: nextTcStatus,
          tcVerificationNote: note?.trim() || app.tcVerificationNote,
          revision: app.revision + 1,
          updatedAt: now,
        });
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: existing.institutionId,
          campaignId: app?.campaignId,
          applicationId: existing.applicationId,
          entityType: 'document_check',
          entityId: checkId,
          action: 'VERIFY_DOCUMENT',
          fromStatus: existing.status,
          toStatus: status,
          reason: note,
          metadata: { documentType: existing.documentType },
        })
      );

      return next;
    }
  );

  return {
    success: true,
    data: updated,
    entityId: updated.id,
    revision: updated.revision,
  };
}

export async function resolveDuplicateApplicantReview(
  applicationId: string,
  decision: 'resolved_new' | 'resolved_existing',
  matchedStudentId?: string,
  reason?: string
): Promise<AdmissionMutationResult<AdmissionApplication>> {
  assertPermission('admission:verify', 'Resolve Duplicate Applicant Review');

  if (decision === 'resolved_existing' && !matchedStudentId?.trim()) {
    throw new Error('বিদ্যমান শিক্ষার্থীর সাথে মিল নিশ্চিত করতে Student ID আবশ্যক।');
  }

  const updated = await db.transaction(
    'rw',
    [db.admissionApplications, db.admissionApplicants, db.students, db.admissionAuditLogs],
    async (tx) => {
      const app = await tx.admissionApplications.get(applicationId);
      if (!app) throw new Error(`Application not found: ${applicationId}`);

      const applicant = await tx.admissionApplicants.get(app.applicantId);
      if (!applicant) throw new Error(`Applicant not found: ${app.applicantId}`);

      if (decision === 'resolved_existing' && matchedStudentId) {
        const student = await tx.students.get(matchedStudentId);
        if (!student) {
          throw new Error(`Verified student record not found: ${matchedStudentId}`);
        }
        await tx.admissionApplicants.put({
          ...applicant,
          matchedStudentId: student.id,
          revision: applicant.revision + 1,
          updatedAt: new Date().toISOString(),
        });
      }

      const nextApp: AdmissionApplication = {
        ...app,
        duplicateReviewStatus: decision,
        revision: app.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      await tx.admissionApplications.put(nextApp);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: app.institutionId,
          campaignId: app.campaignId,
          applicationId: app.id,
          entityType: 'application',
          entityId: app.id,
          action: 'RESOLVE_DUPLICATE_REVIEW',
          reason,
          metadata: { decision, matchedStudentId },
        })
      );
      return nextApp;
    }
  );

  return {
    success: true,
    data: updated,
    entityId: updated.id,
    revision: updated.revision,
  };
}

export interface TransitionApplicationInput {
  applicationId: string;
  toStatus: AdmissionApplicationStatus;
  expectedRevision?: number;
  reason?: string;
  /** Authorized office routing override (validated against campaign policy) */
  assignedRoute?: AdmissionSelectionMode;
  tcVerificationStatus?: 'not_applicable' | 'pending' | 'verified' | 'rejected';
  tcVerificationNote?: string;
}

/**
 * Authoritative State Machine Guard for Admission Applications.
 * Enforces RBAC, expectedRevision OCC, allowed transitions, duplicate resolution, and policy routing.
 */
export async function transitionApplicationStatus(
  input: TransitionApplicationInput
): Promise<AdmissionMutationResult<AdmissionApplication>> {
  const needsVerifyPerm = [
    'under_review',
    'eligible',
    'needs_correction',
    'ineligible',
  ].includes(input.toStatus);
  const needsApprovalPerm = ['selected', 'waitlisted', 'not_selected', 'cancelled'].includes(
    input.toStatus
  );

  if (needsApprovalPerm) {
    assertPermission('admission:approve_results', `Transition application to ${input.toStatus}`);
  } else if (needsVerifyPerm) {
    assertPermission('admission:verify', `Transition application to ${input.toStatus}`);
  } else {
    assertPermission('admission:application_write', `Transition application to ${input.toStatus}`);
  }

  const actor = getAdmissionActor();

  const updated = await db.transaction(
    'rw',
    [db.admissionCampaigns, db.admissionApplications, db.admissionApplicants, db.admissionAuditLogs],
    async (tx) => {
      const app = await tx.admissionApplications.get(input.applicationId);
      if (!app) {
        throw new Error(`Application not found: ${input.applicationId}`);
      }
      if (input.expectedRevision !== undefined && app.revision !== input.expectedRevision) {
        throw new Error(
          `CONFLICT: Application ${app.applicationNo} was modified concurrently (expected rev ${input.expectedRevision}, found ${app.revision}).`
        );
      }

      const allowedTargets = ALLOWED_ADMISSION_TRANSITIONS[app.status] || [];
      if (!allowedTargets.includes(input.toStatus)) {
        throw new Error(
          `অবৈধ অবস্থা পরিবর্তন: "${app.status}" থেকে "${input.toStatus}"-এ যাওয়া অনুমোদিত নয়। (Invalid state transition)`
        );
      }

      const campaign = await tx.admissionCampaigns.get(app.campaignId);
      if (!campaign) {
        throw new Error(`Campaign not found: ${app.campaignId}`);
      }

      // Validate authorized selection routing against campaign policy
      let nextRoute = app.assignedRoute;
      if (input.assignedRoute && input.assignedRoute !== app.assignedRoute) {
        if (campaign.isMandatoryCentralSelection) {
          if (
            input.assignedRoute === 'local_lottery' ||
            input.assignedRoute === 'direct' ||
            input.assignedRoute === 'admission_test'
          ) {
            throw new Error('সরকারি বাধ্যতামূলক নির্বাচনে স্থানীয় ভর্তি পদ্ধতি অনুমোদিত নয়।');
          }
          if (input.assignedRoute === 'tc_transfer' && !campaign.allowTcException) {
            throw new Error('সরকারি বাধ্যতামূলক নির্বাচনে অনুমোদনবিহীন টিসি ব্যতিক্রম নিষিদ্ধ।');
          }
        }
        if (
          input.assignedRoute === 'direct' &&
          campaign.selectionMode !== 'direct' &&
          !campaign.allowDirectException
        ) {
          throw new Error('এই ভর্তি কার্যক্রমের নীতিমালায় সরাসরি ভর্তি অনুমোদিত নয়।');
        }
        if (
          input.assignedRoute === 'tc_transfer' &&
          campaign.selectionMode !== 'tc_transfer' &&
          !campaign.allowTcException
        ) {
          throw new Error('এই ভর্তি কার্যক্রমের নীতিমালায় টিসি ভর্তি ব্যতিক্রম অনুমোদিত নয়।');
        }
        nextRoute = input.assignedRoute;
      }

      const nextTcStatus = input.tcVerificationStatus || app.tcVerificationStatus;

      // Guardrails before marking ELIGIBLE
      if (input.toStatus === 'eligible') {
        if (app.duplicateReviewStatus === 'flagged') {
          throw new Error(
            'সম্ভাব্য ডুপ্লিকেট আবেদনকারী চিহ্নিত রয়েছে; যোগ্য ঘোষণার আগে ডুপ্লিকেট পর্যালোচনা সম্পন্ন করুন।'
          );
        }
        if (nextRoute === 'tc_transfer' && nextTcStatus === 'rejected') {
          throw new Error('ভুয়া বা বাতিলকৃত টিসি (TC)-সহ আবেদনকারীকে যোগ্য ঘোষণা করা যাবে না।');
        }
        if (campaign.minAgeYears || campaign.maxAgeYears) {
          const applicant = await tx.admissionApplicants.get(app.applicantId);
          if (applicant?.dateOfBirth) {
            const dobDate = new Date(applicant.dateOfBirth);
            if (!Number.isNaN(dobDate.getTime())) {
              const refYear = parseInt(campaign.admissionYearLabel.replace(/[^0-9]/g, ''), 10) || new Date().getFullYear();
              const ageYears = (new Date(`${refYear}-01-01`).getTime() - dobDate.getTime()) / (365.25 * 24 * 3600 * 1000);
              if (campaign.minAgeYears && ageYears < campaign.minAgeYears) {
                throw new Error(
                  `বয়সসীমা পূরণ হয়নি: ন্যূনতম ${campaign.minAgeYears} বছর প্রয়োজন (বর্তমান বয়স: ${ageYears.toFixed(1)} বছর)।`
                );
              }
              if (campaign.maxAgeYears && ageYears > campaign.maxAgeYears) {
                throw new Error(
                  `বয়সসীমা অতিক্রম করেছে: সর্বোচ্চ ${campaign.maxAgeYears} বছর অনুমোদিত (বর্তমান বয়স: ${ageYears.toFixed(1)} বছর)।`
                );
              }
            }
          }
        }
      }

      if (input.toStatus === 'needs_correction' && !input.reason?.trim()) {
        throw new Error('সংশোধনের জন্য ফেরত পাঠাতে কারণ উল্লেখ করা আবশ্যক।');
      }
      if (input.toStatus === 'ineligible' && !input.reason?.trim()) {
        throw new Error('অযোগ্য ঘোষণার কারণ উল্লেখ করা আবশ্যক।');
      }

      const now = new Date().toISOString();
      const next: AdmissionApplication = {
        ...app,
        status: input.toStatus,
        assignedRoute: nextRoute,
        tcVerificationStatus: nextTcStatus,
        tcVerificationNote: input.tcVerificationNote ?? app.tcVerificationNote,
        verifiedBy: input.toStatus === 'eligible' || input.toStatus === 'ineligible' ? actor.name : app.verifiedBy,
        verifiedAt: input.toStatus === 'eligible' || input.toStatus === 'ineligible' ? now : app.verifiedAt,
        correctionNote: input.toStatus === 'needs_correction' ? input.reason?.trim() : app.correctionNote,
        ineligibleReason: input.toStatus === 'ineligible' ? input.reason?.trim() : app.ineligibleReason,
        revision: app.revision + 1,
        updatedAt: now,
      };

      await tx.admissionApplications.put(next);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: app.institutionId,
          campaignId: app.campaignId,
          applicationId: app.id,
          entityType: 'application',
          entityId: app.id,
          action: `TRANSITION_${input.toStatus.toUpperCase()}`,
          fromStatus: app.status,
          toStatus: input.toStatus,
          reason: input.reason,
          metadata: { assignedRoute: nextRoute, tcVerificationStatus: nextTcStatus },
        })
      );

      return next;
    }
  );

  return {
    success: true,
    data: updated,
    entityId: updated.id,
    revision: updated.revision,
  };
}

export async function getAdmissionWorkspaceSnapshot(campaignId?: string): Promise<{
  campaigns: AdmissionCampaign[];
  seatPools: AdmissionSeatPool[];
  applicants: AdmissionApplicant[];
  applications: AdmissionApplication[];
  documentChecks: AdmissionDocumentCheck[];
  auditLogs: AdmissionAuditLog[];
}> {
  assertPermission('admission:view', 'Read Admission Workspace');

  const [campaigns, seatPools, applicants, applications, documentChecks, auditLogs] = await Promise.all([
    db.admissionCampaigns.toArray(),
    db.admissionSeatPools.toArray(),
    db.admissionApplicants.toArray(),
    db.admissionApplications.toArray(),
    db.admissionDocumentChecks.toArray(),
    db.admissionAuditLogs.toArray(),
  ]);

  if (!campaignId) {
    return { campaigns, seatPools, applicants, applications, documentChecks, auditLogs };
  }

  const filteredApps = applications.filter((a) => a.campaignId === campaignId);
  const appIds = new Set(filteredApps.map((a) => a.id));
  const applicantIds = new Set(filteredApps.map((a) => a.applicantId));

  return {
    campaigns,
    seatPools: seatPools.filter((p) => p.campaignId === campaignId),
    applicants: applicants.filter((ap) => applicantIds.has(ap.id)),
    applications: filteredApps,
    documentChecks: documentChecks.filter((d) => appIds.has(d.applicationId)),
    auditLogs: auditLogs
      .filter((l) => l.campaignId === campaignId || (l.applicationId && appIds.has(l.applicationId)))
      .sort((a, b) => (b.timestamp > a.timestamp ? 1 : -1)),
  };
}

// ============================================================================
// 4. CANONICAL APPLICANT BATCH IMPORT (STRICTLY ISOLATED FROM STUDENT MASTER)
// ============================================================================

function normalizeCompareToken(val?: string): string {
  return normalizeBnDigitsToAscii(String(val || ''))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function buildApplicantIdentityFingerprints(ap: Partial<AdmissionApplicant>): string[] {
  const keys: string[] = [];
  const brn = normalizeBnDigitsToAscii(ap.birthRegistrationNo || '').replace(/\D/g, '');
  if (brn.length === 17) {
    keys.push(`brn:${brn}`);
  }
  const nameKey = normalizeCompareToken(ap.name || ap.nameBn);
  const dob = (ap.dateOfBirth || '').trim();
  const phone = normalizeBnDigitsToAscii(ap.fatherMobile || ap.guardianMobile || ap.motherMobile || '').replace(/\D/g, '');
  const fatherKey = normalizeCompareToken(ap.fatherName || ap.fatherNameBn);

  if (nameKey && dob && phone) {
    keys.push(`ndp:${nameKey}|${dob}|${phone}`);
  }
  if (nameKey && fatherKey && phone) {
    keys.push(`nfp:${nameKey}|${fatherKey}|${phone}`);
  }
  if (nameKey && dob && fatherKey) {
    keys.push(`ndf:${nameKey}|${dob}|${fatherKey}`);
  }
  return keys;
}

function detectCampaignAcademicHintWarnings(
  campaign: AdmissionCampaign,
  hints?: ApplicantImportRowInput['spreadsheetAcademicHints']
): string[] {
  if (!hints) return [];
  const warnings: string[] = [];
  const norm = (v?: string) => normalizeCompareToken(v);

  if (hints.year && norm(hints.year) !== norm(campaign.admissionYearLabel)) {
    warnings.push(
      `ফাইলের সাল "${hints.year}" কার্যক্রমের সাল "${campaign.admissionYearLabel}"-এর সাথে অমিল — কার্যক্রমের সাল ব্যবহৃত হয়েছে।`
    );
  }
  if (hints.session && norm(hints.session) !== norm(campaign.sessionLabel)) {
    warnings.push(
      `ফাইলের সেশন "${hints.session}" কার্যক্রমের সেশন "${campaign.sessionLabel}"-এর সাথে অমিল — কার্যক্রমের সেশন ব্যবহৃত হয়েছে।`
    );
  }
  if (
    hints.className &&
    norm(hints.className) !== norm(campaign.classLabel) &&
    norm(hints.className) !== norm(campaign.classLabelBn)
  ) {
    warnings.push(
      `ফাইলের শ্রেণি "${hints.className}" কার্যক্রমের শ্রেণি "${campaign.classLabelBn || campaign.classLabel}"-এর সাথে অমিল — কার্যক্রমের শ্রেণি ব্যবহৃত হয়েছে।`
    );
  }
  if (hints.group && campaign.groupLabel && norm(hints.group) !== norm(campaign.groupLabel)) {
    warnings.push(
      `ফাইলের বিভাগ "${hints.group}" কার্যক্রমের বিভাগ "${campaign.groupLabel}"-এর সাথে অমিল — কার্যক্রমের বিভাগ ব্যবহৃত হয়েছে।`
    );
  }
  if (hints.section && campaign.sectionLabel && norm(hints.section) !== norm(campaign.sectionLabel)) {
    warnings.push(
      `ফাইলের শাখা "${hints.section}" কার্যক্রমের শাখা "${campaign.sectionLabel}"-এর সাথে অমিল — কার্যক্রমের শাখা ব্যবহৃত হয়েছে।`
    );
  }
  return warnings;
}

/**
 * Canonical Applicant Batch Import Service.
 *
 * NON-NEGOTIABLE ISOLATION GUARANTEE:
 * - Saves ONLY `admissionApplicants`, `admissionApplications`, `admissionDocumentChecks`, and `admissionAuditLogs`.
 * - NEVER creates `students`, `enrollments`, `invoices`, `receipts`, or confirmed/reserved seats.
 * - NEVER allocates Student IDs or Class Rolls.
 * - Authorized for `admission:application_write` (staff/admin/super_admin), NOT restricted to finalizers.
 * - Safe on repeat import: rejects already-present applicants in the same campaign without creating duplicates.
 */
export async function importAdmissionApplicantsBatch(params: {
  campaignId: string;
  rows: ApplicantImportRowInput[];
  sourceFileName?: string;
}): Promise<ApplicantImportBatchResult> {
  assertPermission('admission:application_write', 'Import Admission Applicants');

  if (!params.campaignId?.trim()) {
    throw new Error('আবেদনকারী ইমপোর্ট করতে প্রথমে একটি ভর্তি কার্যক্রম নির্বাচন করুন।');
  }
  if (!Array.isArray(params.rows) || params.rows.length === 0) {
    throw new Error('ইমপোর্ট করার জন্য ফাইলে কোনো সারি পাওয়া যায়নি।');
  }

  const campaign = await db.admissionCampaigns.get(params.campaignId);
  if (!campaign) {
    throw new Error(`Admission campaign not found: ${params.campaignId}`);
  }
  if (campaign.policyStatus === 'closed') {
    throw new Error('বন্ধ হয়ে যাওয়া ভর্তি কার্যক্রমে আবেদনকারী ইমপোর্ট করা যাবে না।');
  }

  // Load existing active applications in this campaign once for deterministic duplicate rejection
  const [existingCampaignApps, allExistingApplicants] = await Promise.all([
    db.admissionApplications.where('campaignId').equals(campaign.id).toArray(),
    db.admissionApplicants.toArray(),
  ]);
  const applicantById = new Map<string, AdmissionApplicant>(
    allExistingApplicants.map((ap) => [ap.id, ap])
  );
  const activeFingerprints = new Map<string, string>(); // fingerprint -> existing applicationNo
  for (const app of existingCampaignApps) {
    if (['withdrawn', 'cancelled'].includes(app.status)) continue;
    const ap = applicantById.get(app.applicantId);
    if (!ap) continue;
    for (const fp of buildApplicantIdentityFingerprints(ap)) {
      activeFingerprints.set(fp, app.applicationNo);
    }
  }

  const results: ApplicantImportRowResult[] = [];
  let importedCount = 0;
  let duplicateCount = 0;
  let failedCount = 0;
  let warningCount = 0;

  for (const row of params.rows) {
    const cleanData: Partial<AdmissionApplicant> = {
      ...row.applicantData,
      name: (row.applicantData.name || '').trim(),
      nameBn: (row.applicantData.nameBn || '').trim(),
      birthRegistrationNo: row.applicantData.birthRegistrationNo
        ? normalizeBnDigitsToAscii(row.applicantData.birthRegistrationNo).replace(/\D/g, '')
        : undefined,
      bloodGroup: (row.applicantData.bloodGroup || '').trim(),
    };

    const applicantName = cleanData.nameBn || cleanData.name || `Row #${row.rowNumber}`;
    const warnings = detectCampaignAcademicHintWarnings(campaign, row.spreadsheetAcademicHints);
    if (warnings.length > 0) warningCount += warnings.length;

    // 1. Validate bilingual & BRN fields before touching persistence
    const validationErrors = validateBilingualApplicantFields(cleanData);
    if (validationErrors.length > 0) {
      failedCount++;
      results.push({
        rowNumber: row.rowNumber,
        status: 'invalid',
        applicantName,
        warnings,
        reason: validationErrors[0],
      });
      continue;
    }

    // 2. Deterministic duplicate check within this campaign (prevents duplicates on repeat file upload)
    const rowFingerprints = buildApplicantIdentityFingerprints(cleanData);
    const matchedExistingAppNo = rowFingerprints
      .map((fp) => activeFingerprints.get(fp))
      .find((appNo): appNo is string => Boolean(appNo));

    if (matchedExistingAppNo) {
      duplicateCount++;
      results.push({
        rowNumber: row.rowNumber,
        status: 'duplicate',
        applicantName,
        warnings,
        reason: `ডুপ্লিকেট আবেদনকারী: এই কার্যক্রমে ইতিমধ্যে আবেদন (${matchedExistingAppNo}) রয়েছে।`,
      });
      continue;
    }

    // 3. Persist strictly via canonical saveAdmissionApplication() — NEVER touches Student/Enrollment/Finance
    try {
      const saved = await saveAdmissionApplication({
        campaignId: campaign.id,
        customApplicationNo: row.customApplicationNo,
        intakeSource: 'excel_import',
        quotaCode: row.quotaCode,
        mode: 'submit',
        applicantData: cleanData,
        externalApplicantId: row.externalApplicantId,
        requestedRoute:
          row.requestedRoute === 'tc_transfer' && campaign.allowTcException
            ? 'tc_transfer'
            : undefined,
      });

      for (const fp of rowFingerprints) {
        activeFingerprints.set(fp, saved.data.application.applicationNo);
      }
      if (saved.data.duplicates.reasons.length > 0) {
        warnings.push(
          'বিদ্যমান শিক্ষার্থী বা অন্য কার্যক্রমের সাথে সম্ভাব্য মিল পাওয়া গেছে — পর্যালোচনা প্রয়োজন।'
        );
        warningCount++;
      }

      importedCount++;
      results.push({
        rowNumber: row.rowNumber,
        status: 'imported',
        applicationId: saved.data.application.id,
        applicationNo: saved.data.application.applicationNo,
        applicantName,
        warnings,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to import applicant row.';
      const isDupErr = /ইতিমধ্যে একটি সক্রিয় আবেদন|duplicate/i.test(msg);
      if (isDupErr) {
        duplicateCount++;
        results.push({
          rowNumber: row.rowNumber,
          status: 'duplicate',
          applicantName,
          warnings,
          reason: msg,
        });
      } else {
        failedCount++;
        results.push({
          rowNumber: row.rowNumber,
          status: 'invalid',
          applicantName,
          warnings,
          reason: msg,
        });
      }
    }
  }

  // Record a single batch-level audit summary entry
  await db.transaction('rw', [db.admissionAuditLogs], async (tx) => {
    await tx.admissionAuditLogs.add(
      buildAdmissionAuditLog({
        institutionId: campaign.institutionId,
        campaignId: campaign.id,
        entityType: 'campaign',
        entityId: campaign.id,
        action: 'IMPORT_APPLICANTS_BATCH',
        metadata: {
          sourceFileName: params.sourceFileName || 'spreadsheet',
          totalRows: params.rows.length,
          importedCount,
          duplicateCount,
          failedCount,
          warningCount,
        },
      })
    );
  });

  return {
    campaignId: campaign.id,
    totalRows: params.rows.length,
    importedCount,
    duplicateCount,
    failedCount,
    warningCount,
    results,
  };
}

// ============================================================================
// 5. READ-ONLY AUDIT & RECONCILIATION FOR EARLIER ERRONEOUS IMPORTS (SECTION 8)
// ============================================================================

/**
 * Strictly READ-ONLY reconciliation audit identifying Students inside an admission campaign's
 * `(classId, sessionId)` cohort that have NO linked `admissionConversions` record.
 *
 * NEVER deletes students, NEVER invents applicant records, NEVER mutates marks/attendance/fees.
 * Clearly discloses provenance limitations when legacy records cannot be automatically
 * distinguished from legitimate manual Direct Enrollment.
 */
export async function auditErroneousAdmissionImports(): Promise<ErroneousImportReconciliationReport> {
  assertPermission('admission:view', 'Audit Erroneous Admission Imports');

  const [students, campaigns, conversions, examResults, invoices, attendance] = await Promise.all([
    db.students.toArray(),
    db.admissionCampaigns.toArray(),
    db.admissionConversions.toArray(),
    db.examResults.toArray(),
    db.invoices.toArray(),
    db.studentAttendance.toArray(),
  ]);

  const conversionByStudentId = new Map(
    conversions.filter((c) => c.status === 'committed').map((c) => [c.studentId, c])
  );
  const examStudentIds = new Set((examResults as Array<{ studentId?: string }>).map((r) => r.studentId).filter(Boolean));
  const invoiceStudentIds = new Set((invoices as Array<{ studentId?: string }>).map((i) => i.studentId).filter(Boolean));
  const attendanceStudentIds = new Set((attendance as Array<{ studentId?: string }>).map((a) => a.studentId).filter(Boolean));

  const items: ErroneousImportAuditItem[] = [];
  let confirmedConversionCount = 0;
  let ambiguousReviewCount = 0;

  for (const st of students as Student[]) {
    const matchedCampaign = campaigns.find(
      (c) =>
        (c.classId === st.classId || c.classLabel === st.class) &&
        (c.sessionId === st.sessionId || c.sessionLabel === st.session)
    );
    if (!matchedCampaign) continue;

    const conv = conversionByStudentId.get(st.id);
    const hasLinkedExamResults = examStudentIds.has(st.id);
    const hasLinkedInvoices = invoiceStudentIds.has(st.id);
    const hasLinkedAttendance = attendanceStudentIds.has(st.id);

    if (conv) {
      confirmedConversionCount++;
      items.push({
        studentId: st.id,
        publicStudentId: st.studentId,
        studentName: st.nameBn || st.name,
        classId: st.classId || st.class,
        sessionId: st.sessionId || st.session,
        roll: st.roll,
        matchedCampaignId: matchedCampaign.id,
        matchedCampaignCode: matchedCampaign.code,
        classification: 'confirmed_admission_conversion',
        hasLinkedExamResults,
        hasLinkedInvoices,
        hasLinkedAttendance,
        note: 'অনুমোদিত ভর্তি প্রক্রিয়ার মাধ্যমে চূড়ান্ত ভর্তিকৃত।',
      });
    } else {
      ambiguousReviewCount++;
      items.push({
        studentId: st.id,
        publicStudentId: st.studentId,
        studentName: st.nameBn || st.name,
        classId: st.classId || st.class,
        sessionId: st.sessionId || st.session,
        roll: st.roll,
        matchedCampaignId: matchedCampaign.id,
        matchedCampaignCode: matchedCampaign.code,
        classification: 'ambiguous_review_required',
        hasLinkedExamResults,
        hasLinkedInvoices,
        hasLinkedAttendance,
        note:
          hasLinkedExamResults || hasLinkedInvoices || hasLinkedAttendance
            ? 'ভর্তি কনভার্সন লিংক নেই, তবে একাডেমিক/আর্থিক/উপস্থিতি রেকর্ড যুক্ত আছে — স্বয়ংক্রিয় পরিবর্তন নিষিদ্ধ; অ্যাডমিন পর্যালোচনা প্রয়োজন।'
            : 'ভর্তি কনভার্সন লিংক নেই — এটি বৈধ সরাসরি ভর্তি অথবা পূর্বের ভুল বাল্ক ইমপোর্ট হতে পারে। ব্যাকআপ নিয়ে অ্যাডমিন পর্যালোচনা করুন।',
      });
    }
  }

  return {
    auditedAt: new Date().toISOString(),
    totalStudentsChecked: students.length,
    confirmedConversionCount,
    ambiguousReviewCount,
    provenanceLimitationNote:
      'পূর্বের বাল্ক ইমপোর্ট থেকে সরাসরি তৈরি হওয়া শিক্ষার্থী ও বৈধ সরাসরি ভর্তিকৃত শিক্ষার্থীদের মধ্যে স্বয়ংক্রিয় পার্থক্য নির্ণয়ের জন্য পর্যাপ্ত উৎস-তথ্য না থাকায় কোনো রেকর্ড স্বয়ংক্রিয়ভাবে মুছে ফেলা হয়নি। যেকোনো সংশোধনের আগে একটি যাচাইকৃত .bdlk ব্যাকআপ সংরক্ষণ ও অ্যাডমিনিস্ট্রেটর পর্যালোচনা বাধ্যতামূলক।',
    items,
  };
}

// ============================================================================
// 8. DEPENDENCY-SAFE APPLICATION DELETE / WITHDRAW / SELECTED CANCELLATION
// ============================================================================

export interface DeleteOrWithdrawResult {
  applicationId: string;
  action: 'deleted_draft' | 'withdrawn' | 'cancelled_selected';
  seatReleased: boolean;
}

/**
 * Safely deletes uncommitted draft applications, withdraws submitted/reviewed applications,
 * or cancels selected/offered candidates (atomically releasing any active seat reservation).
 *
 * HARD-BLOCKS deletion or cancellation of any already-admitted student, committed conversion,
 * or linked enrollment/financial record.
 */
export async function deleteOrWithdrawAdmissionApplication(
  applicationId: string,
  reason?: string
): Promise<AdmissionMutationResult<DeleteOrWithdrawResult>> {
  assertPermission('admission:application_write', 'Delete or Withdraw Admission Application');

  const outcome = await db.transaction(
    'rw',
    [
      db.admissionApplications,
      db.admissionDocumentChecks,
      db.admissionOffers,
      db.admissionSeatPools,
      db.admissionConversions,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const app = await tx.admissionApplications.get(applicationId);
      if (!app) {
        throw new Error(`আবেদন রেকর্ড পাওয়া যায়নি: ${applicationId}`);
      }

      // Hard-block protection for already admitted students / committed conversions
      const existingConversions = await tx.admissionConversions
        .where('applicationId')
        .equals(app.id)
        .toArray();
      const hasCommittedConversion = existingConversions.some((c) => c.status === 'committed');
      if (app.status === 'admitted' || hasCommittedConversion) {
        throw new Error(
          'PROTECTED_ADMITTED_RECORD: ইতিমধ্যে চূড়ান্ত ভর্তিকৃত শিক্ষার্থীর আবেদন মুছে ফেলা বা বাতিল করা যাবে না। শিক্ষার্থী তালিকা বা ছাড়পত্র (TC) প্রক্রিয়া ব্যবহার করুন।'
        );
      }

      if (app.status === 'withdrawn' || app.status === 'cancelled') {
        return {
          applicationId: app.id,
          action: app.status === 'cancelled' ? ('cancelled_selected' as const) : ('withdrawn' as const),
          seatReleased: false,
          revision: app.revision,
        };
      }

      const now = new Date().toISOString();
      const offers = await tx.admissionOffers.where('applicationId').equals(app.id).toArray();
      const activeOffers = offers.filter((o) => o.status === 'offered' || o.status === 'accepted');

      // Case 1: Draft application with zero offers -> safe hard-delete of draft + document checks
      if (app.status === 'draft' && offers.length === 0) {
        const checks = await tx.admissionDocumentChecks
          .where('applicationId')
          .equals(app.id)
          .toArray();
        for (const chk of checks) {
          await tx.admissionDocumentChecks.delete(chk.id);
        }
        await tx.admissionApplications.delete(app.id);
        await tx.admissionAuditLogs.add(
          buildAdmissionAuditLog({
            institutionId: app.institutionId,
            campaignId: app.campaignId,
            applicationId: app.id,
            entityType: 'application',
            entityId: app.id,
            action: 'DELETE_DRAFT_APPLICATION',
            fromStatus: 'draft',
            toStatus: 'deleted',
            reason: reason?.trim() || 'Draft application deleted',
            metadata: { applicationNo: app.applicationNo },
          })
        );
        return {
          applicationId: app.id,
          action: 'deleted_draft' as const,
          seatReleased: false,
          revision: app.revision + 1,
        };
      }

      // Case 2: Selected / Offered / Accepted candidate -> requires approval permission & releases reserved seat atomically
      const isSelectedStage = ['selected', 'offered', 'accepted'].includes(app.status);
      if (isSelectedStage) {
        assertPermission('admission:approve_results', 'Cancel Selected Admission Candidate');
      }

      let seatReleased = false;
      for (const ofr of activeOffers) {
        const pool = await tx.admissionSeatPools.get(ofr.seatPoolId);
        if (pool && pool.reservedCount > 0) {
          await tx.admissionSeatPools.put({
            ...pool,
            reservedCount: Math.max(0, pool.reservedCount - 1),
            revision: pool.revision + 1,
            updatedAt: now,
          });
          seatReleased = true;
        }
        await tx.admissionOffers.put({
          ...ofr,
          status: 'cancelled',
          releasedAt: now,
          releaseReason: reason?.trim() || 'Selected candidate cancelled by authorized operator',
          revision: ofr.revision + 1,
          updatedAt: now,
        });
      }

      const nextStatus: AdmissionApplicationStatus = isSelectedStage ? 'cancelled' : 'withdrawn';
      const updatedApp: AdmissionApplication = {
        ...app,
        status: nextStatus,
        activeOfferId: undefined,
        correctionNote: reason?.trim() || app.correctionNote,
        revision: app.revision + 1,
        updatedAt: now,
      };
      await tx.admissionApplications.put(updatedApp);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: app.institutionId,
          campaignId: app.campaignId,
          applicationId: app.id,
          entityType: 'application',
          entityId: app.id,
          action: isSelectedStage ? 'CANCEL_SELECTED_CANDIDATE' : 'WITHDRAW_APPLICATION',
          fromStatus: app.status,
          toStatus: nextStatus,
          reason: reason?.trim() || (isSelectedStage ? 'Selected candidate cancelled' : 'Application withdrawn'),
          metadata: { applicationNo: app.applicationNo, seatReleased },
        })
      );

      return {
        applicationId: app.id,
        action: isSelectedStage ? ('cancelled_selected' as const) : ('withdrawn' as const),
        seatReleased,
        revision: updatedApp.revision,
      };
    }
  );

  return {
    success: true,
    data: {
      applicationId: outcome.applicationId,
      action: outcome.action,
      seatReleased: outcome.seatReleased,
    },
    entityId: outcome.applicationId,
    revision: outcome.revision,
  };
}

// ============================================================================
// 7. AUTHORIZED HARD DELETION & BULK DELETION OF UNADMITTED APPLICANTS
// ============================================================================

/**
 * Authoritative transactional hard deletion for unadmitted admission applicants.
 *
 * - Permanently removes target applications (and orphaned applicant records with zero
 *   remaining applications in any campaign) from authoritative storage.
 * - Cleans up applicant-owned document checks, exam test entries (rolls/marks/attendance),
 *   active offers/seat reservations, and unapproved draft selection run entries.
 * - HARD-PROTECTS already admitted students (`status === 'admitted'` or committed conversion)
 *   and candidates locked inside approved/published official selection runs.
 * - Scoped strictly to `params.campaignId` and current institution; NEVER touches other
 *   campaigns, other institutions, `students`, `enrollments`, or `invoices`.
 * - Verifies post-delete database read-back and returns a truthful per-item report.
 */
export async function hardDeleteAdmissionApplicationsBatch(params: {
  campaignId: string;
  applicationIds?: string[];
  deleteAllUnadmitted?: boolean;
  reason?: string;
}): Promise<AdmissionMutationResult<HardDeleteAdmissionBatchResult>> {
  assertPermission('admission:application_write', 'Hard Delete Admission Applicants');

  const campaign = await db.admissionCampaigns.get(params.campaignId);
  if (!campaign) {
    throw new Error(`ভর্তি কার্যক্রম পাওয়া যায়নি: ${params.campaignId}`);
  }

  const allCampaignApps = await db.admissionApplications
    .where('campaignId')
    .equals(campaign.id)
    .toArray();
  const scopedCampaignApps = allCampaignApps.filter(
    (a) => a && a.institutionId === campaign.institutionId
  );

  const requestedIds = params.deleteAllUnadmitted
    ? scopedCampaignApps.map((a) => a.id)
    : Array.from(new Set((params.applicationIds || []).filter(Boolean)));

  if (requestedIds.length === 0) {
    return {
      success: true,
      data: {
        campaignId: campaign.id,
        requestedCount: 0,
        deletedCount: 0,
        protectedCount: 0,
        failedCount: 0,
        deletedApplicationIds: [],
        deletedApplicantIds: [],
        verifiedAbsentCount: 0,
        items: [],
      },
      entityId: campaign.id,
      revision: campaign.revision,
    };
  }

  const txOutcome = await db.transaction(
    'rw',
    [
      db.admissionApplications,
      db.admissionApplicants,
      db.admissionDocumentChecks,
      db.admissionTestEntries,
      db.admissionOffers,
      db.admissionSeatPools,
      db.admissionSelectionRuns,
      db.admissionConversions,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const [
        allAppsInDb,
        allApplicantsInDb,
        campaignChecks,
        campaignTestEntries,
        campaignOffers,
        campaignPools,
        campaignRuns,
        campaignConversions,
      ] = await Promise.all([
        tx.admissionApplications.toArray(),
        tx.admissionApplicants.toArray(),
        tx.admissionDocumentChecks.toArray(),
        tx.admissionTestEntries.where('campaignId').equals(campaign.id).toArray(),
        tx.admissionOffers.where('campaignId').equals(campaign.id).toArray(),
        tx.admissionSeatPools.where('campaignId').equals(campaign.id).toArray(),
        tx.admissionSelectionRuns.where('campaignId').equals(campaign.id).toArray(),
        tx.admissionConversions.where('campaignId').equals(campaign.id).toArray(),
      ]);

      const appMap = new Map(allAppsInDb.map((a) => [a.id, a]));
      const applicantMap = new Map(allApplicantsInDb.map((ap) => [ap.id, ap]));
      const poolMap = new Map(campaignPools.map((p) => [p.id, { ...p }]));
      const dirtyPoolIds = new Set<string>();

      const committedConversionAppIds = new Set(
        campaignConversions.filter((c) => c.status === 'committed').map((c) => c.applicationId)
      );

      // Candidates locked inside approved or published selection runs cannot be silently deleted
      const lockedPublishedAppIds = new Set<string>();
      for (const run of campaignRuns) {
        if (run.status === 'approved' || run.status === 'published') {
          for (const e of run.entries) {
            lockedPublishedAppIds.add(e.applicationId);
          }
        }
      }

      const items: HardDeleteAdmissionItemResult[] = [];
      const deletedApplicationIds: string[] = [];
      const candidateApplicantIdsForOrphanCheck = new Set<string>();
      const now = new Date().toISOString();

      for (const appId of requestedIds) {
        const app = appMap.get(appId);
        if (!app || app.campaignId !== campaign.id || app.institutionId !== campaign.institutionId) {
          items.push({
            applicationId: appId,
            applicationNo: appId,
            applicantName: '-',
            status: 'failed',
            reason: 'এই কার্যক্রমে আবেদন রেকর্ডটি পাওয়া যায়নি।',
          });
          continue;
        }

        const ap = applicantMap.get(app.applicantId);
        const applicantName = ap?.nameBn || ap?.name || app.applicationNo;

        // Protection 1: Already admitted student / committed conversion
        if (app.status === 'admitted' || committedConversionAppIds.has(app.id)) {
          items.push({
            applicationId: app.id,
            applicationNo: app.applicationNo,
            applicantName,
            status: 'protected',
            reason:
              'PROTECTED_ADMITTED_RECORD: ইতিমধ্যে চূড়ান্ত ভর্তিকৃত শিক্ষার্থীর রেকর্ড মুছে ফেলা যাবে না। শিক্ষার্থী তালিকা বা ছাড়পত্র (TC) প্রক্রিয়া ব্যবহার করুন।',
          });
          continue;
        }

        // Protection 2: Locked inside an approved or published official selection result
        if (lockedPublishedAppIds.has(app.id)) {
          items.push({
            applicationId: app.id,
            applicationNo: app.applicationNo,
            applicantName,
            status: 'protected',
            reason:
              'PROTECTED_PUBLISHED_SELECTION: অনুমোদিত বা প্রকাশিত ফলাফলে যুক্ত প্রার্থীকে সরাসরি মুছে ফেলা যাবে না। অনুমোদিত ফলাফল পুনরায় খোলার (Cancel/Reopen) পর ডিলিট করুন।',
          });
          continue;
        }

        // Release any active reserved seat & remove applicant-owned offers
        let seatReleased = false;
        const appOffers = campaignOffers.filter((o) => o.applicationId === app.id);
        for (const ofr of appOffers) {
          if (ofr.status === 'offered' || ofr.status === 'accepted') {
            const pool = poolMap.get(ofr.seatPoolId);
            if (pool && pool.reservedCount > 0) {
              pool.reservedCount = Math.max(0, pool.reservedCount - 1);
              pool.revision += 1;
              pool.updatedAt = now;
              dirtyPoolIds.add(pool.id);
              seatReleased = true;
            }
          }
          await tx.admissionOffers.delete(ofr.id);
        }

        // Delete applicant-owned document checks
        const appChecks = campaignChecks.filter((c) => c.applicationId === app.id);
        for (const chk of appChecks) {
          await tx.admissionDocumentChecks.delete(chk.id);
        }

        // Delete applicant-owned admission test entries (rolls, attendance, draft marks)
        const appTestEntries = campaignTestEntries.filter((e) => e.applicationId === app.id);
        for (const entry of appTestEntries) {
          await tx.admissionTestEntries.delete(entry.id);
        }

        // Hard-delete the application record itself
        await tx.admissionApplications.delete(app.id);
        deletedApplicationIds.push(app.id);
        candidateApplicantIdsForOrphanCheck.add(app.applicantId);

        items.push({
          applicationId: app.id,
          applicationNo: app.applicationNo,
          applicantName,
          status: 'deleted',
          seatReleased,
        });
      }

      // Persist updated seat pools whose reservations were released
      for (const poolId of dirtyPoolIds) {
        const pool = poolMap.get(poolId);
        if (pool) {
          await tx.admissionSeatPools.put(pool);
        }
      }

      // Clean deleted applications out of any unapproved DRAFT selection runs & recalculate ranks/waitlists
      const deletedSet = new Set(deletedApplicationIds);
      if (deletedSet.size > 0) {
        for (const run of campaignRuns) {
          if (run.status !== 'draft') continue;
          const hadAny =
            run.entries.some((e) => deletedSet.has(e.applicationId)) ||
            run.frozenEligibleIds.some((id) => deletedSet.has(id));
          if (!hadAny) continue;

          const remainingEntries = run.entries.filter((e) => !deletedSet.has(e.applicationId));
          const remainingEligibleIds = run.frozenEligibleIds.filter((id) => !deletedSet.has(id));

          if (remainingEntries.length === 0) {
            await tx.admissionSelectionRuns.delete(run.id);
          } else {
            let nextSelectedRank = 1;
            let nextWaitPos = 1;
            const recalculated = remainingEntries.map((e, idx) => {
              if (e.outcome === 'selected') {
                return { ...e, rank: nextSelectedRank++, drawOrder: idx + 1 };
              }
              if (e.outcome === 'waitlisted') {
                return { ...e, rank: remainingEntries.length, waitlistPosition: nextWaitPos++, drawOrder: idx + 1 };
              }
              return { ...e, drawOrder: idx + 1 };
            });
            await tx.admissionSelectionRuns.put({
              ...run,
              frozenEligibleIds: remainingEligibleIds,
              entries: recalculated,
              revision: run.revision + 1,
            });
          }
        }
      }

      // Remove orphaned admissionApplicants rows ONLY when no remaining application in any campaign references them
      const remainingAppsAfterDelete = allAppsInDb.filter((a) => !deletedSet.has(a.id));
      const referencedApplicantIds = new Set(remainingAppsAfterDelete.map((a) => a.applicantId));
      const deletedApplicantIds: string[] = [];
      for (const applicantId of candidateApplicantIdsForOrphanCheck) {
        if (!referencedApplicantIds.has(applicantId)) {
          await tx.admissionApplicants.delete(applicantId);
          deletedApplicantIds.push(applicantId);
        }
      }

      // Record single concise audit trail (without retaining duplicate active applicant record)
      if (deletedApplicationIds.length > 0) {
        await tx.admissionAuditLogs.add(
          buildAdmissionAuditLog({
            institutionId: campaign.institutionId,
            campaignId: campaign.id,
            entityType: 'campaign',
            entityId: campaign.id,
            action: params.deleteAllUnadmitted
              ? 'HARD_DELETE_ALL_UNADMITTED_APPLICANTS'
              : deletedApplicationIds.length > 1
                ? 'HARD_DELETE_SELECTED_APPLICANTS'
                : 'HARD_DELETE_APPLICANT',
            reason:
              params.reason?.trim() ||
              `Hard-deleted ${deletedApplicationIds.length} unadmitted applicant(s)`,
            metadata: {
              deletedCount: deletedApplicationIds.length,
              protectedCount: items.filter((i) => i.status === 'protected').length,
              deletedApplicationNos: items
                .filter((i) => i.status === 'deleted')
                .map((i) => i.applicationNo),
            },
          })
        );
      }

      return { items, deletedApplicationIds, deletedApplicantIds };
    }
  );

  // Post-transaction read-back verification against authoritative storage
  let verifiedAbsentCount = 0;
  for (const delId of txOutcome.deletedApplicationIds) {
    const check = await db.admissionApplications.get(delId);
    if (!check) verifiedAbsentCount++;
  }

  const deletedCount = txOutcome.deletedApplicationIds.length;
  const protectedCount = txOutcome.items.filter((i) => i.status === 'protected').length;
  const failedCount = txOutcome.items.filter((i) => i.status === 'failed').length;

  return {
    success: true,
    data: {
      campaignId: campaign.id,
      requestedCount: requestedIds.length,
      deletedCount,
      protectedCount,
      failedCount,
      deletedApplicationIds: txOutcome.deletedApplicationIds,
      deletedApplicantIds: txOutcome.deletedApplicantIds,
      verifiedAbsentCount,
      items: txOutcome.items,
    },
    entityId: campaign.id,
    revision: campaign.revision,
  };
}

export async function hardDeleteAdmissionApplication(
  applicationId: string,
  reason?: string
): Promise<AdmissionMutationResult<HardDeleteAdmissionItemResult>> {
  const app = await db.admissionApplications.get(applicationId);
  if (!app) {
    throw new Error(`আবেদন রেকর্ড পাওয়া যায়নি: ${applicationId}`);
  }
  const batch = await hardDeleteAdmissionApplicationsBatch({
    campaignId: app.campaignId,
    applicationIds: [applicationId],
    reason,
  });
  const item = batch.data.items[0];
  if (!item || item.status !== 'deleted') {
    throw new Error(item?.reason || 'আবেদনটি ডিলিট করা যায়নি।');
  }
  return {
    success: true,
    data: item,
    entityId: applicationId,
    revision: batch.revision,
  };
}

export async function bulkHardDeleteAdmissionApplications(
  campaignId: string,
  applicationIds: string[],
  reason?: string
): Promise<AdmissionMutationResult<HardDeleteAdmissionBatchResult>> {
  return hardDeleteAdmissionApplicationsBatch({
    campaignId,
    applicationIds,
    deleteAllUnadmitted: false,
    reason,
  });
}

export async function hardDeleteAllCampaignApplicants(
  campaignId: string,
  reason?: string
): Promise<AdmissionMutationResult<HardDeleteAdmissionBatchResult>> {
  return hardDeleteAdmissionApplicationsBatch({
    campaignId,
    deleteAllUnadmitted: true,
    reason: reason || 'Delete all unadmitted campaign applicants',
  });
}

