/**
 * Canonical Workflow Orchestration Service for Biddalok Universal Admission Studio.
 *
 * CORE PRINCIPLE:
 * Remove unnecessary user clicks WITHOUT weakening a single database invariant,
 * RBAC check, audit entry, duplicate check, TC verification check, or OCC seat guard.
 *
 * Every mutation strictly delegates to the existing canonical services:
 * - `admissionCoreService` (verification, state machine, audit)
 * - `admissionEnrollmentService` (`issueAdmissionOffer`, `promoteNextWaitlistedCandidate`, `finalizeAdmission`)
 *
 * NEVER creates shadow writes, NEVER bypasses `finalizeAdmission`, and NEVER calls
 * `directEnrollApplicantThroughCanonicalBoundary` for already-existing applications.
 */

import { canonicalDb as db } from '../../db/canonicalClient';
import { assertPermission } from '../../security/guard';
import {
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionMutationResult,
  BulkAdmissionItemResult,
  BulkAdmissionResult,
} from '../../types';
import {
  transitionApplicationStatus,
  verifyAdmissionDocument,
} from './admissionCoreService';
import {
  AuthorizedAdmissionFinanceInput,
  finalizeAdmission,
  FinalizeAdmissionOutput,
  FinalPlacementInput,
  issueAdmissionOffer,
  promoteNextWaitlistedCandidate,
} from './admissionEnrollmentService';

// ============================================================================
// 1. SINGLE-ACTION & BULK AUTHORIZED VERIFICATION
// ============================================================================

export interface VerifyApplicationOptions {
  /** Only explicitly checked document check IDs are marked verified — never auto-verifies unchecked docs */
  verifyDocumentCheckIds?: string[];
  reason?: string;
}

/**
 * Transitions an application cleanly to `eligible` through the authoritative state machine
 * (`submitted` / `needs_correction` -> `under_review` -> `eligible`), preserving every
 * intermediate audit log, RBAC check, duplicate guard, TC guard, and age check.
 */
export async function verifyApplicationInOneStep(
  applicationId: string,
  options?: VerifyApplicationOptions
): Promise<AdmissionMutationResult<AdmissionApplication>> {
  assertPermission('admission:verify', 'Verify Admission Application');

  const app = await db.admissionApplications.get(applicationId);
  if (!app) {
    throw new Error(`Application not found: ${applicationId}`);
  }

  // Explicitly verify only the document checks authorized by the officer
  if (options?.verifyDocumentCheckIds && options.verifyDocumentCheckIds.length > 0) {
    for (const checkId of options.verifyDocumentCheckIds) {
      await verifyAdmissionDocument(checkId, 'verified', options.reason);
    }
  }

  // Reload after optional document check updates (TC sync may increment app.revision)
  let current = (await db.admissionApplications.get(applicationId))!;

  if (current.status === 'eligible') {
    return {
      success: true,
      data: current,
      entityId: current.id,
      revision: current.revision,
      replayed: true,
    };
  }

  if (['selected', 'waitlisted', 'offered', 'accepted', 'admitted'].includes(current.status)) {
    return {
      success: true,
      data: current,
      entityId: current.id,
      revision: current.revision,
      replayed: true,
    };
  }

  if (current.status === 'draft') {
    throw new Error('খসড়া (Draft) আবেদন সরাসরি যাচাই করা যাবে না; আগে আবেদন জমা দিন।');
  }

  if (['withdrawn', 'cancelled'].includes(current.status)) {
    throw new Error(`বাতিল বা প্রত্যাহারকৃত আবেদন (${current.applicationNo}) যাচাই করা যাবে না।`);
  }

  // Enforce TC verification before marking TC transfer applicants eligible
  if (current.assignedRoute === 'tc_transfer' && current.tcVerificationStatus !== 'verified') {
    throw new Error(
      `টিসি (TC) যাচাই সম্পন্ন না হওয়া পর্যন্ত আবেদন ${current.applicationNo} যোগ্য ঘোষণা করা যাবে না।`
    );
  }

  // Step 1: Move to under_review if submitted / needs_correction / ineligible
  if (['submitted', 'needs_correction', 'ineligible'].includes(current.status)) {
    const revRes = await transitionApplicationStatus({
      applicationId: current.id,
      toStatus: 'under_review',
      expectedRevision: current.revision,
      reason: options?.reason || 'Authorized verification review started',
    });
    current = revRes.data;
  }

  // Step 2: Move under_review -> eligible (enforces duplicate check, TC check, age policy)
  return transitionApplicationStatus({
    applicationId: current.id,
    toStatus: 'eligible',
    expectedRevision: current.revision,
    reason: options?.reason || 'Verified eligible by authorized admission officer',
  });
}

/**
 * Bulk authorized verification returning truthful per-applicant results.
 * Never swallows exceptions or fabricates document verification.
 */
export async function bulkVerifyApplications(
  applicationIds: string[],
  reason?: string
): Promise<BulkAdmissionResult> {
  assertPermission('admission:verify', 'Bulk Verify Admission Applications');

  const succeeded: BulkAdmissionItemResult[] = [];
  const skipped: BulkAdmissionItemResult[] = [];
  const failed: BulkAdmissionItemResult[] = [];

  for (const appId of applicationIds) {
    const app = await db.admissionApplications.get(appId);
    if (!app) {
      failed.push({
        applicationId: appId,
        applicationNo: appId,
        applicantName: '-',
        status: 'failed',
        reason: 'Application not found.',
      });
      continue;
    }

    const ap = await db.admissionApplicants.get(app.applicantId);
    const applicantName = ap?.nameBn || ap?.name || app.applicationNo;

    if (['eligible', 'selected', 'waitlisted', 'offered', 'accepted', 'admitted'].includes(app.status)) {
      skipped.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantName,
        status: 'skipped',
        reason: 'ইতিমধ্যে যাচাইকৃত / প্রক্রিয়াধীন',
      });
      continue;
    }

    try {
      await verifyApplicationInOneStep(app.id, { reason });
      succeeded.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantName,
        status: 'verified',
      });
    } catch (err: unknown) {
      failed.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantName,
        status: 'failed',
        reason: err instanceof Error ? err.message : 'Verification failed.',
      });
    }
  }

  return { succeeded, skipped, failed };
}

// ============================================================================
// 2. ONE-ACTION AUTHORIZED ADMISSION CONFIRMATION (SINGLE & BULK)
// ============================================================================

export interface ConfirmApplicationAdmissionInput {
  applicationId: string;
  /** Optional placement overrides; omitted fields are inherited cleanly from application + campaign */
  placementOverride?: Partial<FinalPlacementInput>;
  /** Optional authorized fee payment or waiver (never fabricated) */
  finance?: AuthorizedAdmissionFinanceInput;
  /** Optional explicit idempotency key; defaults to deterministic key per application */
  idempotencyKey?: string;
  reason?: string;
}

function resolveInheritedPlacement(
  application: AdmissionApplication,
  campaign: AdmissionCampaign,
  override?: Partial<FinalPlacementInput>
): FinalPlacementInput {
  return {
    classId: override?.classId || application.classId || campaign.classId,
    sectionId: override?.sectionId !== undefined ? override.sectionId : application.sectionId || campaign.sectionId || undefined,
    groupId: override?.groupId !== undefined ? override.groupId : application.groupId || campaign.groupId || undefined,
    sessionId: override?.sessionId || application.sessionId || campaign.sessionId,
    admissionYearLabel: override?.admissionYearLabel || campaign.admissionYearLabel,
    roll: override?.roll,
    customStudentId: override?.customStudentId,
  };
}

/**
 * Single authoritative orchestration for confirming an EXISTING application's admission
 * across Direct Admission, TC Transfer, Lottery, Admission Test, and Official Import.
 *
 * - Reuses `finalizeAdmission` (NEVER recreates an existing application via `directEnrollApplicantThroughCanonicalBoundary`).
 * - Automatically inherits verified campaign/application academic placement.
 * - Orchestrates permitted internal transitions (`submitted -> under_review -> eligible`, or
 *   `selected -> offer -> finalize`) with full RBAC, OCC seat checks, and audit logs.
 */
export async function confirmApplicationAdmission(
  input: ConfirmApplicationAdmissionInput
): Promise<AdmissionMutationResult<FinalizeAdmissionOutput>> {
  assertPermission('admission:finalize', 'Confirm Student Admission');
  assertPermission('students:create', 'Create Student via Admission Confirmation');

  const initialApp = await db.admissionApplications.get(input.applicationId);
  if (!initialApp) {
    throw new Error(`Application not found: ${input.applicationId}`);
  }

  const campaign = await db.admissionCampaigns.get(initialApp.campaignId);
  if (!campaign) {
    throw new Error(`Campaign not found: ${initialApp.campaignId}`);
  }

  if (campaign.selectionMode === 'pending' && initialApp.assignedRoute === 'pending') {
    throw new Error(
      'চূড়ান্ত ভর্তি নিশ্চিত করার আগে প্রথমে "ভর্তির পদ্ধতি নির্ধারণ করুন"।'
    );
  }

  // Enforce mandatory central selection guard before any orchestration step
  if (campaign.isMandatoryCentralSelection) {
    if (initialApp.assignedRoute === 'direct') {
      throw new Error('সরকারি বাধ্যতামূলক নির্বাচন কার্যক্রমে সরাসরি ভর্তি অনুমোদিত নয়।');
    }
    if (initialApp.assignedRoute === 'tc_transfer' && !campaign.allowTcException) {
      throw new Error('সরকারি বাধ্যতামূলক নির্বাচনে অনুমোদনবিহীন টিসি ভর্তি নিষিদ্ধ।');
    }
  }

  // Block unresolved exceptions explicitly — never silently bypass verification rules
  if (initialApp.duplicateReviewStatus === 'flagged') {
    throw new Error(
      `ডুপ্লিকেট আবেদনকারী যাচাই বাকি রয়েছে (${initialApp.applicationNo})। আগে ডুপ্লিকেট পর্যালোচনা নিষ্পত্তি করুন।`
    );
  }
  if (initialApp.assignedRoute === 'tc_transfer' && initialApp.tcVerificationStatus !== 'verified') {
    throw new Error(
      `টিসি (TC) যাচাই সম্পন্ন না হওয়া পর্যন্ত আবেদন ${initialApp.applicationNo} চূড়ান্ত ভর্তি করা যাবে না।`
    );
  }
  if (['needs_correction', 'ineligible', 'withdrawn', 'cancelled', 'draft'].includes(initialApp.status)) {
    throw new Error(
      `আবেদন ${initialApp.applicationNo} বর্তমান অবস্থায় ("${initialApp.status}") সরাসরি ভর্তি করা যাবে না।`
    );
  }

  let app = initialApp;

  // Idempotent return if already admitted
  if (app.status === 'admitted') {
    const placement = resolveInheritedPlacement(app, campaign, input.placementOverride);
    return finalizeAdmission({
      applicationId: app.id,
      offerId: app.activeOfferId,
      placement,
      finance: input.finance,
      idempotencyKey: input.idempotencyKey || `confirm_${app.id}`,
      reason: input.reason,
    });
  }

  // Path A: Direct Admission or Authorized TC Transfer — orchestrate verification -> finalizeAdmission directly
  const isDirectOrTc = app.assignedRoute === 'direct' || app.assignedRoute === 'tc_transfer';
  if (isDirectOrTc && ['submitted', 'under_review'].includes(app.status)) {
    const verified = await verifyApplicationInOneStep(app.id, {
      reason: input.reason || 'Authorized verification during direct admission confirmation',
    });
    app = verified.data;
  }

  // Path B: Selected candidate (Lottery / Admission Test / Official Import) without an active offer yet
  // Issues an audited, OCC-validated offer reservation and immediately consumes it in finalizeAdmission.
  let offerId = app.activeOfferId;
  if (app.status === 'selected' && !offerId) {
    const runs = await db.admissionSelectionRuns.where('campaignId').equals(campaign.id).toArray();
    const activeRun = runs
      .filter((r) => r.status === 'approved' || r.status === 'published')
      .sort((a, b) => b.version - a.version)[0];

    const offerRes = await issueAdmissionOffer({
      applicationId: app.id,
      seatPoolId: app.seatPoolId,
      selectionRunId: activeRun?.id,
      idempotencyKey: `confirm_ofr_${app.id}_${activeRun?.id || 'direct'}`,
      reason: input.reason || 'Authorized admission confirmation seat reservation',
    });
    offerId = offerRes.data.offer.id;
    app = offerRes.data.application;
  }

  const placement = resolveInheritedPlacement(app, campaign, input.placementOverride);
  const stableKey = (input.idempotencyKey || `confirm_${app.id}_${offerId || 'direct'}`).trim();

  return finalizeAdmission({
    applicationId: app.id,
    offerId,
    placement,
    finance: input.finance,
    idempotencyKey: stableKey,
    reason: input.reason || 'Confirmed through Admission Studio canonical workflow',
  });
}

/**
 * Bulk authorized admission confirmation with truthful per-applicant reporting.
 * Runs sequentially through `confirmApplicationAdmission` -> `finalizeAdmission` so
 * OCC seat capacity and sequential class roll allocation stay 100% conflict-safe and never overbook.
 */
export async function confirmBulkAdmissions(params: {
  applicationIds: string[];
  finance?: AuthorizedAdmissionFinanceInput;
  reason?: string;
}): Promise<BulkAdmissionResult> {
  assertPermission('admission:finalize', 'Bulk Confirm Student Admissions');
  assertPermission('students:create', 'Bulk Create Students via Admission Confirmation');

  const succeeded: BulkAdmissionItemResult[] = [];
  const skipped: BulkAdmissionItemResult[] = [];
  const failed: BulkAdmissionItemResult[] = [];

  for (const appId of params.applicationIds) {
    const app = await db.admissionApplications.get(appId);
    if (!app) {
      failed.push({
        applicationId: appId,
        applicationNo: appId,
        applicantName: '-',
        status: 'failed',
        reason: 'Application not found.',
      });
      continue;
    }

    const ap = await db.admissionApplicants.get(app.applicantId);
    const applicantName = ap?.nameBn || ap?.name || app.applicationNo;

    if (app.status === 'admitted') {
      skipped.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantName,
        status: 'skipped',
        reason: 'ইতিমধ্যে চূড়ান্ত ভর্তিকৃত',
      });
      continue;
    }

    try {
      const res = await confirmApplicationAdmission({
        applicationId: app.id,
        finance: params.finance,
        reason: params.reason || 'Bulk admission confirmation',
      });
      succeeded.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantName,
        status: 'admitted',
        studentId: res.data.student.studentId,
        classRoll: res.data.enrollment.roll,
      });
    } catch (err: unknown) {
      failed.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantName,
        status: 'failed',
        reason: err instanceof Error ? err.message : 'Admission confirmation failed.',
      });
    }
  }

  return { succeeded, skipped, failed };
}

/**
 * Promotes the next waitlisted candidate in strict locked order and optionally confirms admission
 * immediately if `confirmImmediately` is true. Enforces `officialRoundEvidenceRef` on mandatory central cycles.
 */
export async function promoteNextWaitlistedAndOptionallyConfirm(params: {
  campaignId: string;
  seatPoolId: string;
  officialRoundEvidenceRef?: string;
  confirmImmediately?: boolean;
  finance?: AuthorizedAdmissionFinanceInput;
  reason?: string;
}): Promise<
  | { mode: 'offered'; offerNo: string; applicationId: string; applicationNo: string }
  | { mode: 'admitted'; output: FinalizeAdmissionOutput }
> {
  const promoted = await promoteNextWaitlistedCandidate({
    campaignId: params.campaignId,
    seatPoolId: params.seatPoolId,
    officialRoundEvidenceRef: params.officialRoundEvidenceRef,
    reason: params.reason,
  });

  if (!params.confirmImmediately) {
    return {
      mode: 'offered',
      offerNo: promoted.data.offer.offerNo,
      applicationId: promoted.data.application.id,
      applicationNo: promoted.data.application.applicationNo,
    };
  }

  const finalized = await confirmApplicationAdmission({
    applicationId: promoted.data.application.id,
    finance: params.finance,
    idempotencyKey: `waitlist_confirm_${promoted.data.offer.id}`,
    reason: params.reason || 'Waitlist promotion confirmed to final admission',
  });

  return {
    mode: 'admitted',
    output: finalized.data,
  };
}
