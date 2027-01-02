/**
 * Canonical Auditable Lottery Engine, Official/Central Selection Importer & Shared Selection Approval Service (Phase 5).
 *
 * Non-Negotiable Guarantees:
 * 1. ONE canonical lottery engine serving both Office Mode and Live Draw Studio.
 * 2. Cryptographically secure entropy (`crypto.getRandomValues`) + unbiased rejection-sampled Fisher–Yates shuffle.
 * 3. Deterministic independent replay verifier (`verifyLotteryRunDeterminism`) proving integrity from `(seed, inputHash)`.
 * 4. Animation ONLY reveals the committed result — mode switching, refresh, pause, or retry NEVER redraws.
 * 5. Local lottery is HARD-BLOCKED whenever government/centralized selection is mandatory (`isMandatoryCentralSelection`).
 * 6. Official import stages uncertain/ambiguous rows in quarantine and never locally reranks official selections.
 */

import { canonicalDb as db } from '../../db/canonicalClient';
import { assertPermission } from '../../security/guard';
import { nextAtomicSequence } from '../withdrawalService';
import { generateId } from '../../utils/generateId';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionImportQuarantineRow,
  AdmissionMutationResult,
  AdmissionSelectionEntry,
  AdmissionSelectionRun,
} from '../../types';
import {
  buildAdmissionAuditLog,
  computeFreeSeats,
  getAdmissionActor,
  getAdmissionInstitutionId,
  isApplicationEligibleForSelection,
} from './admissionCoreService';

export const LOTTERY_ALGORITHM_VERSION = 'FISHER_YATES_CSPRNG_REJECTION_V1';

export async function computeCanonicalSha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateCryptoSeedHex(byteLength = 32): string {
  const buf = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Deterministic SHA-256 counter-mode CSPRNG uint32 stream derived from `(seedHex, inputHash)`.
 * Powered by genuine cryptographic entropy (`crypto.getRandomValues`) at draw time,
 * yet 100% independently replayable by auditors to verify zero manipulation.
 */
async function createCounterModeUint32Generator(seedHex: string, inputHash: string): Promise<() => Promise<number>> {
  let blockCounter = 0;
  let bufferWords: number[] = [];
  let wordIndex = 0;

  return async () => {
    if (wordIndex >= bufferWords.length) {
      const msg = `${LOTTERY_ALGORITHM_VERSION}|${seedHex}|${inputHash}|${blockCounter++}`;
      const bytes = new TextEncoder().encode(msg);
      const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      const view = new DataView(hashBuf);
      bufferWords = [];
      for (let i = 0; i < 8; i++) {
        bufferWords.push(view.getUint32(i * 4, false));
      }
      wordIndex = 0;
    }
    return bufferWords[wordIndex++];
  };
}

/**
 * Unbiased uniform integer in [0, range) using rejection sampling (zero modulo bias).
 */
async function nextUnbiasedInt(nextUint32: () => Promise<number>, range: number): Promise<number> {
  if (range <= 1) return 0;
  const maxUint32Plus1 = 0x100000000; // 2^32
  const limit = Math.floor(maxUint32Plus1 / range) * range;
  while (true) {
    const candidate = await nextUint32();
    if (candidate < limit) {
      return candidate % range;
    }
  }
}

/**
 * Unbiased Fisher–Yates shuffle using rejection-sampled cryptographic randomness.
 */
export async function deterministicUnbiasedFisherYates<T>(
  items: readonly T[],
  seedHex: string,
  inputHash: string
): Promise<T[]> {
  const arr = [...items];
  const nextUint32 = await createCounterModeUint32Generator(seedHex, inputHash);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = await nextUnbiasedInt(nextUint32, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildPrivacyMinimizedDisplayName(applicant: AdmissionApplicant | undefined): string {
  if (!applicant) return 'Applicant';
  // Privacy minimization for public/projector views: ONLY applicant name (never NID, DOB, mobile, or address!)
  return (applicant.nameBn || applicant.name || 'Applicant').trim();
}

// ============================================================================
// 1. AUDITABLE LOCAL LOTTERY ENGINE (OFFICE MODE + LIVE DRAW STUDIO)
// ============================================================================

export interface ExecuteLotteryDrawOptions {
  /** Required ONLY when formally superseding an existing draw run with committee authorization */
  supersedeRunId?: string;
  reason?: string;
}

export async function executeAuditableLotteryDraw(
  campaignId: string,
  options?: ExecuteLotteryDrawOptions
): Promise<AdmissionMutationResult<AdmissionSelectionRun>> {
  assertPermission('admission:run_lottery', 'Execute Auditable Local Lottery Draw');

  const actor = getAdmissionActor();
  const institutionId = getAdmissionInstitutionId();

  const [campaign, pools, applications, applicants, existingRuns] = await Promise.all([
    db.admissionCampaigns.get(campaignId),
    db.admissionSeatPools.where('campaignId').equals(campaignId).toArray(),
    db.admissionApplications.where('campaignId').equals(campaignId).toArray(),
    db.admissionApplicants.toArray(),
    db.admissionSelectionRuns.where('campaignId').equals(campaignId).toArray(),
  ]);

  if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);
  if (campaign.isMandatoryCentralSelection) {
    throw new Error(
      'সরকারি/কেন্দ্রীয় নির্বাচন বাধ্যতামূলক থাকায় স্থানীয় লটারি ড্র কঠোরভাবে নিষিদ্ধ। অনুগ্রহ করে সরকারি ফলাফল আমদানি করুন।'
    );
  }
  if (campaign.selectionMode !== 'local_lottery') {
    throw new Error(`এই কার্যক্রমের নির্বাচন পদ্ধতি "${campaign.selectionMode}" — স্থানীয় লটারি অনুমোদিত নয়।`);
  }
  if (pools.length === 0) {
    throw new Error('লটারি চালানোর আগে আসন পুল (Seat Pool) নির্ধারণ করুন।');
  }

  // Prevent unauthorized silent redraws!
  const activeExisting = existingRuns.find(
    (r) => r.runType === 'local_lottery' && (r.status === 'draft' || r.status === 'approved' || r.status === 'published')
  );
  if (activeExisting) {
    if (!options?.supersedeRunId || options.supersedeRunId !== activeExisting.id || !options.reason?.trim()) {
      throw new Error(
        `এই কার্যক্রমে ইতিমধ্যে একটি লটারি ফলাফল (${activeExisting.runNo}, অবস্থা: ${activeExisting.status}) সংরক্ষিত আছে। পুনরায় ড্র নিষিদ্ধ; ব্যতিক্রমী সংশোধনের জন্য অনুমোদিত কারণ ও পূর্বের রান বাতিল (Supersede) আবশ্যক।`
      );
    }
  }

  // Freeze verified/clean eligible pool (manual and Excel-imported uniformly) sorted deterministically by applicationId
  const eligibleApps = applications
    .filter((a) => isApplicationEligibleForSelection(a, 'local_lottery'))
    .sort((a, b) => a.id.localeCompare(b.id));

  if (eligibleApps.length === 0) {
    throw new Error('লটারির জন্য কোনো যোগ্য আবেদনকারী পাওয়া যায়নি।');
  }

  const orderedPools = [...pools].sort((a, b) => a.priorityOrder - b.priorityOrder);
  const generalPool = orderedPools.find((p) => p.quotaCode === 'GENERAL') || orderedPools[0];
  const frozenSeatPoolsSnapshot = orderedPools.map((p) => ({
    seatPoolId: p.id,
    quotaCode: p.quotaCode,
    totalCapacity: p.totalCapacity,
    confirmedCount: p.confirmedCount,
    reservedCount: p.reservedCount,
    availableAtFreeze: computeFreeSeats(p),
  }));

  const frozenEligibleIds = eligibleApps.map((a) => a.id);
  const inputHash = await computeCanonicalSha256Hex(
    JSON.stringify({
      campaignId: campaign.id,
      policyVersion: campaign.policyVersion,
      frozenEligibleIds,
      frozenSeatPoolsSnapshot,
    })
  );

  // Generate fresh cryptographic entropy seed & execute unbiased rejection-sampled Fisher–Yates
  const rngSeedCommitment = generateCryptoSeedHex(32);
  const shuffledIds = await deterministicUnbiasedFisherYates(frozenEligibleIds, rngSeedCommitment, inputHash);

  const appById = new Map<string, AdmissionApplication>(eligibleApps.map((a) => [a.id, a]));
  const applicantById = new Map<string, AdmissionApplicant>(applicants.map((ap) => [ap.id, ap]));

  // Allocate drawn candidates across seat pools once (no re-roll!)
  const remainingByPool = new Map<string, number>(
    frozenSeatPoolsSnapshot.map((s) => [s.seatPoolId, s.availableAtFreeze])
  );

  const entries: AdmissionSelectionEntry[] = [];
  let drawOrder = 1;
  let waitlistPosition = 1;

  for (const appId of shuffledIds) {
    const app = appById.get(appId)!;
    const ap = applicantById.get(app.applicantId);
    const primaryPool =
      orderedPools.find((p) => p.id === app.seatPoolId || p.quotaCode === app.quotaCode) || generalPool;

    let assignedPool = primaryPool;
    let avail = remainingByPool.get(primaryPool.id) || 0;
    if (avail === 0 && primaryPool.id !== generalPool.id && primaryPool.allowFallbackToGeneral) {
      assignedPool = generalPool;
      avail = remainingByPool.get(generalPool.id) || 0;
    }

    if (avail > 0) {
      remainingByPool.set(assignedPool.id, avail - 1);
      entries.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantId: app.applicantId,
        publicDisplayName: buildPrivacyMinimizedDisplayName(ap),
        quotaCode: assignedPool.quotaCode,
        seatPoolId: assignedPool.id,
        outcome: 'selected',
        rank: drawOrder,
        drawOrder,
      });
    } else {
      entries.push({
        applicationId: app.id,
        applicationNo: app.applicationNo,
        applicantId: app.applicantId,
        publicDisplayName: buildPrivacyMinimizedDisplayName(ap),
        quotaCode: primaryPool.quotaCode,
        seatPoolId: primaryPool.id,
        outcome: campaign.waitlistEnabled ? 'waitlisted' : 'not_selected',
        rank: drawOrder,
        waitlistPosition: campaign.waitlistEnabled ? waitlistPosition++ : undefined,
        drawOrder,
      });
    }
    drawOrder++;
  }

  const resultHash = await computeCanonicalSha256Hex(
    JSON.stringify(
      entries.map((e) => ({
        applicationId: e.applicationId,
        drawOrder: e.drawOrder,
        outcome: e.outcome,
        seatPoolId: e.seatPoolId,
      }))
    )
  );

  const year = new Date().getFullYear().toString();
  const seq = await nextAtomicSequence(`adm_lottery_${institutionId}_${year}`, 'LOT', year);
  const runNo = `LOT-${year.slice(-2)}-${String(seq).padStart(4, '0')}`;
  const nextVersion = existingRuns.reduce((max, r) => Math.max(max, r.version), 0) + 1;
  const now = new Date().toISOString();

  const run: AdmissionSelectionRun = {
    id: generateId('admrun_'),
    institutionId,
    campaignId: campaign.id,
    runNo,
    runType: 'local_lottery',
    version: nextVersion,
    status: 'draft',
    frozenEligibleIds,
    frozenSeatPoolsSnapshot,
    inputHash,
    resultHash,
    algorithmVersion: LOTTERY_ALGORITHM_VERSION,
    rngSeedCommitment,
    entries,
    createdBy: actor.name,
    createdAt: now,
    revision: 1,
  };

  await db.transaction(
    'rw',
    [db.admissionCampaigns, db.admissionApplications, db.admissionSelectionRuns, db.admissionAuditLogs],
    async (tx) => {
      // Align any clean submitted/under_review candidates (manual or imported) into eligible/local_lottery atomically
      const promotedApps: AdmissionApplication[] = [];
      for (const app of eligibleApps) {
        if (app.status !== 'eligible' || app.assignedRoute !== 'local_lottery') {
          promotedApps.push({
            ...app,
            status: 'eligible',
            assignedRoute: 'local_lottery',
            revision: app.revision + 1,
            updatedAt: now,
          });
        }
      }
      if (promotedApps.length > 0) {
        await tx.admissionApplications.bulkPut(promotedApps);
      }

      // Freeze campaign policy on lottery draw
      const freshCampaign = await tx.admissionCampaigns.get(campaign.id);
      if (freshCampaign && freshCampaign.policyStatus !== 'frozen' && freshCampaign.policyStatus !== 'closed') {
        await tx.admissionCampaigns.put({
          ...freshCampaign,
          policyStatus: 'frozen',
          frozenAt: now,
          revision: freshCampaign.revision + 1,
          updatedAt: now,
        });
      }

      // If formally superseding an earlier run, preserve it intact as 'superseded'
      if (activeExisting && options?.supersedeRunId === activeExisting.id) {
        const prevRun = await tx.admissionSelectionRuns.get(activeExisting.id);
        if (prevRun) {
          await tx.admissionSelectionRuns.put({
            ...prevRun,
            status: 'superseded',
            supersededByRunId: run.id,
            cancellationReason: options.reason?.trim(),
            revision: prevRun.revision + 1,
          });
        }
      }

      await tx.admissionSelectionRuns.add(run);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: campaign.id,
          entityType: 'selection_run',
          entityId: run.id,
          action: 'EXECUTE_AUDITABLE_LOTTERY',
          toStatus: 'draft',
          reason: options?.reason,
          metadata: {
            runNo,
            algorithmVersion: LOTTERY_ALGORITHM_VERSION,
            inputHash,
            resultHash,
            eligibleCount: frozenEligibleIds.length,
            selectedCount: entries.filter((e) => e.outcome === 'selected').length,
          },
        })
      );
    }
  );

  return {
    success: true,
    data: run,
    entityId: run.id,
    revision: run.revision,
  };
}

/**
 * Independent Deterministic Verifier:
 * Replays an auditable lottery run purely from `(frozenEligibleIds, rngSeedCommitment, inputHash)`
 * and cryptographically verifies whether the recorded draw order and resultHash are untampered.
 */
export async function verifyLotteryRunDeterminism(run: AdmissionSelectionRun): Promise<{
  verified: boolean;
  replayedOrderMatches: boolean;
  resultHashMatches: boolean;
  reason?: string;
}> {
  if (run.runType !== 'local_lottery' || !run.rngSeedCommitment) {
    return {
      verified: false,
      replayedOrderMatches: false,
      resultHashMatches: false,
      reason: 'Missing lottery algorithm seed commitment.',
    };
  }

  const replayedIds = await deterministicUnbiasedFisherYates(
    run.frozenEligibleIds,
    run.rngSeedCommitment,
    run.inputHash
  );
  const recordedIds = run.entries
    .slice()
    .sort((a, b) => (a.drawOrder || a.rank) - (b.drawOrder || b.rank))
    .map((e) => e.applicationId);

  const replayedOrderMatches =
    replayedIds.length === recordedIds.length &&
    replayedIds.every((id, idx) => id === recordedIds[idx]);

  const recomputedResultHash = await computeCanonicalSha256Hex(
    JSON.stringify(
      run.entries.map((e) => ({
        applicationId: e.applicationId,
        drawOrder: e.drawOrder,
        outcome: e.outcome,
        seatPoolId: e.seatPoolId,
      }))
    )
  );
  const resultHashMatches = recomputedResultHash === run.resultHash;

  return {
    verified: replayedOrderMatches && resultHashMatches,
    replayedOrderMatches,
    resultHashMatches,
    reason:
      replayedOrderMatches && resultHashMatches
        ? undefined
        : 'Lottery draw replay mismatch — possible tampering detected.',
  };
}

// ============================================================================
// 2. OFFICIAL / CENTRAL SELECTION IMPORT (VERIFIED MATCH + QUARANTINE + IDEMPOTENT)
// ============================================================================

export interface OfficialImportRawRow {
  externalApplicantId?: string;
  applicationNo?: string;
  birthRegistrationNo?: string;
  candidateName?: string;
  status: 'selected' | 'waitlisted' | 'not_selected' | string;
  rank?: number;
  quotaCode?: string;
  rawRow?: Record<string, unknown>;
}

export interface OfficialImportPreviewResult {
  matchedEntries: AdmissionSelectionEntry[];
  quarantinedRows: AdmissionImportQuarantineRow[];
  sourceChecksum: string;
  duplicateRunId?: string;
}

export async function previewOfficialSelectionImport(
  campaignId: string,
  rows: OfficialImportRawRow[],
  metadata: {
    sourceAuthority: string;
    sourceRound: string;
    sourceFileName?: string;
  }
): Promise<OfficialImportPreviewResult> {
  assertPermission('admission:import_official', 'Preview Official Selection Import');

  const [pools, applications, applicants, existingRuns] = await Promise.all([
    db.admissionSeatPools.where('campaignId').equals(campaignId).toArray(),
    db.admissionApplications.where('campaignId').equals(campaignId).toArray(),
    db.admissionApplicants.toArray(),
    db.admissionSelectionRuns.where('campaignId').equals(campaignId).toArray(),
  ]);

  const sourceChecksum = await computeCanonicalSha256Hex(
    JSON.stringify({
      campaignId,
      sourceAuthority: metadata.sourceAuthority.trim(),
      sourceRound: metadata.sourceRound.trim(),
      rows,
    })
  );

  const duplicateRun = existingRuns.find(
    (r) => r.runType === 'official_import' && r.sourceChecksum === sourceChecksum && r.status !== 'cancelled'
  );

  const applicantMap = new Map<string, AdmissionApplicant>(applicants.map((ap) => [ap.id, ap]));
  const generalPool = pools.find((p) => p.quotaCode === 'GENERAL') || pools[0];
  const seenAppIds = new Set<string>();

  const matchedEntries: AdmissionSelectionEntry[] = [];
  const quarantinedRows: AdmissionImportQuarantineRow[] = [];

  let autoRank = 1;
  let autoWaitlist = 1;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNo = i + 1;
    const extId = (row.externalApplicantId || '').trim();
    const appNo = (row.applicationNo || '').trim();
    const brn = (row.birthRegistrationNo || '').trim();

    // Strict verified matching — NEVER guess by fuzzy display name!
    const matches = applications.filter((app) => {
      if (['withdrawn', 'cancelled', 'ineligible'].includes(app.status)) return false;
      const ap = applicantMap.get(app.applicantId);
      if (extId && app.externalApplicantId && app.externalApplicantId.trim() === extId) return true;
      if (appNo && app.applicationNo.trim().toLowerCase() === appNo.toLowerCase()) return true;
      if (brn && ap?.birthRegistrationNo && ap.birthRegistrationNo.trim() === brn) return true;
      return false;
    });

    if (matches.length === 0) {
      quarantinedRows.push({
        rowNumber: rowNo,
        externalApplicantId: extId || undefined,
        applicationNo: appNo || undefined,
        candidateName: row.candidateName,
        rawStatus: String(row.status || ''),
        reason: 'কোনো নিবন্ধিত আবেদনের সাথে নির্ভুল আইডি/জন্ম নিবন্ধন মিল পাওয়া যায়নি (Unmatched official row).',
        rawRow: row.rawRow || (row as unknown as Record<string, unknown>),
      });
      continue;
    }

    if (matches.length > 1) {
      quarantinedRows.push({
        rowNumber: rowNo,
        externalApplicantId: extId || undefined,
        applicationNo: appNo || undefined,
        candidateName: row.candidateName,
        rawStatus: String(row.status || ''),
        reason: `একাধিক আবেদনের সাথে অস্পষ্ট মিল (${matches.map((m) => m.applicationNo).join(', ')}) — অফিস যাচাই প্রয়োজন (Ambiguous match).`,
        rawRow: row.rawRow || (row as unknown as Record<string, unknown>),
      });
      continue;
    }

    const matchedApp = matches[0];
    if (seenAppIds.has(matchedApp.id)) {
      quarantinedRows.push({
        rowNumber: rowNo,
        externalApplicantId: extId || undefined,
        applicationNo: matchedApp.applicationNo,
        candidateName: row.candidateName,
        rawStatus: String(row.status || ''),
        reason: `ডুপ্লিকেট সারি: ${matchedApp.applicationNo} ইতিমধ্যে এই ফাইলে রয়েছে।`,
        rawRow: row.rawRow || (row as unknown as Record<string, unknown>),
      });
      continue;
    }
    seenAppIds.add(matchedApp.id);

    const normStatus = String(row.status || '').toLowerCase().trim();
    const outcome: AdmissionSelectionEntry['outcome'] =
      normStatus === 'selected' || normStatus === 'merit' || normStatus === 'নির্বাচিত'
        ? 'selected'
        : normStatus === 'waitlisted' || normStatus === 'waiting' || normStatus === 'অপেক্ষমাণ'
          ? 'waitlisted'
          : 'not_selected';

    const targetPool =
      pools.find((p) => p.quotaCode === (row.quotaCode || matchedApp.quotaCode).toUpperCase()) ||
      generalPool;

    const ap = applicantMap.get(matchedApp.applicantId);
    const officialRank = Number.isInteger(row.rank) && (row.rank as number) > 0 ? (row.rank as number) : autoRank;
    autoRank++;

    matchedEntries.push({
      applicationId: matchedApp.id,
      applicationNo: matchedApp.applicationNo,
      applicantId: matchedApp.applicantId,
      publicDisplayName: buildPrivacyMinimizedDisplayName(ap),
      quotaCode: targetPool?.quotaCode || matchedApp.quotaCode,
      seatPoolId: targetPool?.id || matchedApp.seatPoolId || '',
      outcome,
      rank: officialRank,
      waitlistPosition: outcome === 'waitlisted' ? autoWaitlist++ : undefined,
      externalApplicantId: extId || matchedApp.externalApplicantId,
      externalStatus: String(row.status || ''),
    });
  }

  return {
    matchedEntries,
    quarantinedRows,
    sourceChecksum,
    duplicateRunId: duplicateRun?.id,
  };
}

/**
 * Commits a verified Official/Central Selection Import into an immutable SelectionRun.
 * Idempotent on `sourceChecksum` — never reranks official order!
 */
export async function commitOfficialSelectionImport(
  campaignId: string,
  rows: OfficialImportRawRow[],
  metadata: {
    sourceAuthority: string;
    sourceRound: string;
    sourceFileName?: string;
  }
): Promise<AdmissionMutationResult<AdmissionSelectionRun>> {
  assertPermission('admission:import_official', 'Commit Official Selection Import');

  if (!metadata.sourceAuthority?.trim() || !metadata.sourceRound?.trim()) {
    throw new Error('সরকারি/বোর্ড কর্তৃপক্ষের নাম এবং রাউন্ড উল্লেখ করা আবশ্যক।');
  }

  const preview = await previewOfficialSelectionImport(campaignId, rows, metadata);

  // Idempotent repeat import check
  if (preview.duplicateRunId) {
    const existing = await db.admissionSelectionRuns.get(preview.duplicateRunId);
    if (existing) {
      return {
        success: true,
        data: existing,
        entityId: existing.id,
        revision: existing.revision,
        replayed: true,
      };
    }
  }

  const [campaign, pools, existingRuns] = await Promise.all([
    db.admissionCampaigns.get(campaignId),
    db.admissionSeatPools.where('campaignId').equals(campaignId).toArray(),
    db.admissionSelectionRuns.where('campaignId').equals(campaignId).toArray(),
  ]);
  if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

  const actor = getAdmissionActor();
  const institutionId = getAdmissionInstitutionId();
  const year = new Date().getFullYear().toString();
  const seq = await nextAtomicSequence(`adm_imp_${institutionId}_${year}`, 'IMP', year);
  const runNo = `OFF-${year.slice(-2)}-${String(seq).padStart(4, '0')}`;
  const nextVersion = existingRuns.reduce((max, r) => Math.max(max, r.version), 0) + 1;
  const now = new Date().toISOString();

  const frozenSeatPoolsSnapshot = pools.map((p) => ({
    seatPoolId: p.id,
    quotaCode: p.quotaCode,
    totalCapacity: p.totalCapacity,
    confirmedCount: p.confirmedCount,
    reservedCount: p.reservedCount,
    availableAtFreeze: computeFreeSeats(p),
  }));

  const resultHash = await computeCanonicalSha256Hex(JSON.stringify(preview.matchedEntries));

  const run: AdmissionSelectionRun = {
    id: generateId('admrun_'),
    institutionId,
    campaignId: campaign.id,
    runNo,
    runType: 'official_import',
    version: nextVersion,
    status: 'draft',
    frozenEligibleIds: preview.matchedEntries.map((e) => e.applicationId),
    frozenSeatPoolsSnapshot,
    inputHash: preview.sourceChecksum,
    resultHash,
    sourceAuthority: metadata.sourceAuthority.trim(),
    sourceRound: metadata.sourceRound.trim(),
    sourceFileName: metadata.sourceFileName?.trim(),
    sourceChecksum: preview.sourceChecksum,
    quarantinedRows: preview.quarantinedRows,
    entries: preview.matchedEntries,
    createdBy: actor.name,
    createdAt: now,
    revision: 1,
  };

  await db.transaction('rw', [db.admissionSelectionRuns, db.admissionAuditLogs], async (tx) => {
    await tx.admissionSelectionRuns.add(run);
    await tx.admissionAuditLogs.add(
      buildAdmissionAuditLog({
        institutionId,
        campaignId: campaign.id,
        entityType: 'selection_run',
        entityId: run.id,
        action: 'IMPORT_OFFICIAL_SELECTION',
        toStatus: 'draft',
        metadata: {
          runNo,
          sourceAuthority: run.sourceAuthority,
          sourceRound: run.sourceRound,
          matchedCount: preview.matchedEntries.length,
          quarantinedCount: preview.quarantinedRows.length,
          sourceChecksum: preview.sourceChecksum,
        },
      })
    );
  });

  return {
    success: true,
    data: run,
    entityId: run.id,
    revision: run.revision,
    replayed: false,
  };
}

// ============================================================================
// 3. SHARED SELECTION RUN APPROVAL, PUBLICATION & CANCELLATION
// ============================================================================

/**
 * Approves a SelectionRun (Merit, Lottery, or Official Import) and atomically updates
 * participating applications to `selected` / `waitlisted` / `not_selected`.
 * NOTE: Selection approval does NOT enroll students or create Student masters!
 */
export async function approveSelectionRun(
  runId: string,
  reason?: string
): Promise<AdmissionMutationResult<AdmissionSelectionRun>> {
  assertPermission('admission:approve_results', 'Approve Admission Selection Run');

  const actor = getAdmissionActor();

  const approved = await db.transaction(
    'rw',
    [db.admissionSelectionRuns, db.admissionApplications, db.admissionAuditLogs],
    async (tx) => {
      const run = await tx.admissionSelectionRuns.get(runId);
      if (!run) throw new Error(`Selection run not found: ${runId}`);
      if (run.status === 'approved' || run.status === 'published') return run;
      if (run.status === 'cancelled' || run.status === 'superseded') {
        throw new Error(`বাতিল বা প্রতিস্থাপিত নির্বাচন রান (${run.runNo}) অনুমোদন করা যাবে না।`);
      }
      if (run.hasUnresolvedTies || run.entries.some((e) => e.outcome === 'tie_review')) {
        throw new Error(
          'আসন সীমান্তে অমীমাংসিত টাই (Tie Review) থাকায় ফলাফল অনুমোদন করা যাবে না। আগে নীতিমালা অনুযায়ী টাই সমাধান করুন।'
        );
      }

      const now = new Date().toISOString();
      for (const entry of run.entries) {
        const app = await tx.admissionApplications.get(entry.applicationId);
        if (!app) continue;
        // Never downgrade already offered/accepted/admitted applications
        if (['offered', 'accepted', 'admitted', 'withdrawn', 'cancelled'].includes(app.status)) {
          continue;
        }
        const nextStatus =
          entry.outcome === 'selected'
            ? 'selected'
            : entry.outcome === 'waitlisted'
              ? 'waitlisted'
              : 'not_selected';
        await tx.admissionApplications.put({
          ...app,
          seatPoolId: entry.seatPoolId || app.seatPoolId,
          status: nextStatus,
          revision: app.revision + 1,
          updatedAt: now,
        });
      }

      const nextRun: AdmissionSelectionRun = {
        ...run,
        status: 'approved',
        approvedBy: actor.name,
        approvedAt: now,
        revision: run.revision + 1,
      };
      await tx.admissionSelectionRuns.put(nextRun);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: run.institutionId,
          campaignId: run.campaignId,
          entityType: 'selection_run',
          entityId: run.id,
          action: 'APPROVE_SELECTION_RUN',
          fromStatus: run.status,
          toStatus: 'approved',
          reason,
        })
      );
      return nextRun;
    }
  );

  return {
    success: true,
    data: approved,
    entityId: approved.id,
    revision: approved.revision,
  };
}

export async function publishSelectionRun(
  runId: string
): Promise<AdmissionMutationResult<AdmissionSelectionRun>> {
  assertPermission('admission:publish', 'Publish Admission Selection Run');

  const actor = getAdmissionActor();

  const published = await db.transaction(
    'rw',
    [db.admissionSelectionRuns, db.admissionTestPlans, db.admissionAuditLogs],
    async (tx) => {
      const run = await tx.admissionSelectionRuns.get(runId);
      if (!run) throw new Error(`Selection run not found: ${runId}`);
      if (run.status === 'published') return run;
      if (run.status !== 'approved') {
        throw new Error('প্রকাশ করার আগে নির্বাচন ফলাফল অনুমোদন (Approve) করা আবশ্যক।');
      }

      const now = new Date().toISOString();
      const nextRun: AdmissionSelectionRun = {
        ...run,
        status: 'published',
        publishedBy: actor.name,
        publishedAt: now,
        revision: run.revision + 1,
      };
      await tx.admissionSelectionRuns.put(nextRun);

      if (run.testPlanId) {
        const plan = await tx.admissionTestPlans.get(run.testPlanId);
        if (plan) {
          await tx.admissionTestPlans.put({
            ...plan,
            status: 'published',
            revision: plan.revision + 1,
            updatedAt: now,
          });
        }
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: run.institutionId,
          campaignId: run.campaignId,
          entityType: 'selection_run',
          entityId: run.id,
          action: 'PUBLISH_SELECTION_RUN',
          fromStatus: 'approved',
          toStatus: 'published',
        })
      );
      return nextRun;
    }
  );

  return {
    success: true,
    data: published,
    entityId: published.id,
    revision: published.revision,
  };
}

export async function cancelSelectionRun(
  runId: string,
  reason: string
): Promise<AdmissionMutationResult<AdmissionSelectionRun>> {
  assertPermission('admission:approve_results', 'Cancel Admission Selection Run');
  if (!reason?.trim()) {
    throw new Error('নির্বাচন রান বাতিলের কারণ উল্লেখ করা আবশ্যক।');
  }

  const cancelled = await db.transaction(
    'rw',
    [db.admissionSelectionRuns, db.admissionAuditLogs],
    async (tx) => {
      const run = await tx.admissionSelectionRuns.get(runId);
      if (!run) throw new Error(`Selection run not found: ${runId}`);
      if (run.status === 'cancelled') return run;
      const next: AdmissionSelectionRun = {
        ...run,
        status: 'cancelled',
        cancellationReason: reason.trim(),
        revision: run.revision + 1,
      };
      await tx.admissionSelectionRuns.put(next);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: run.institutionId,
          campaignId: run.campaignId,
          entityType: 'selection_run',
          entityId: run.id,
          action: 'CANCEL_SELECTION_RUN',
          fromStatus: run.status,
          toStatus: 'cancelled',
          reason,
        })
      );
      return next;
    }
  );

  return {
    success: true,
    data: cancelled,
    entityId: cancelled.id,
    revision: cancelled.revision,
  };
}

export async function getSelectionRunsForCampaign(campaignId: string): Promise<AdmissionSelectionRun[]> {
  assertPermission('admission:view', 'Read Admission Selection Runs');
  const runs = await db.admissionSelectionRuns.where('campaignId').equals(campaignId).toArray();
  return runs.sort((a, b) => b.version - a.version);
}
