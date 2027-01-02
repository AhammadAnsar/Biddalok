/**
 * Canonical Admission Test & Merit Engine Service (Phase 4).
 *
 * Strictly isolated from regular institutional `examTerms` and `examResults`!
 * Admission test scores NEVER contaminate academic GPA, transcripts, or regular marksheets.
 */

import { canonicalDb as db } from '../../db/canonicalClient';
import { assertPermission } from '../../security/guard';
import { nextAtomicSequence } from '../withdrawalService';
import { generateId } from '../../utils/generateId';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionMutationResult,
  AdmissionSeatPool,
  AdmissionSelectionEntry,
  AdmissionSelectionRun,
  AdmissionTestAttendance,
  AdmissionTestComponent,
  AdmissionTestEntry,
  AdmissionTestPlan,
  AdmissionTestRoomSlot,
  AdmissionTestScoreStatus,
  AdmissionTieBreakRule,
} from '../../types';
import {
  buildAdmissionAuditLog,
  computeFreeSeats,
  getAdmissionActor,
  getAdmissionInstitutionId,
  isApplicationEligibleForSelection,
} from './admissionCoreService';

async function sha256Hex(payload: string): Promise<string> {
  const bytes = new TextEncoder().encode(payload);
  const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ============================================================================
// 1. TEST PLAN, COMPONENTS, ROOMS & CANDIDATE ROLL/SEAT ASSIGNMENT
// ============================================================================

export interface SaveAdmissionTestPlanInput {
  testPlanId?: string;
  campaignId: string;
  titleBn: string;
  titleEn?: string;
  examDate: string;
  startTime: string;
  endTime: string;
  venue?: string;
  scoringMode: 'raw_total' | 'weighted_normalized';
  passMarks?: number;
  passPercentage?: number;
  components: AdmissionTestComponent[];
  rooms: AdmissionTestRoomSlot[];
  tieBreakRules?: AdmissionTieBreakRule[];
}

export async function saveAdmissionTestPlan(
  input: SaveAdmissionTestPlanInput
): Promise<AdmissionMutationResult<AdmissionTestPlan>> {
  assertPermission('admission:exam_manage', 'Save Admission Test Plan');

  if (!input.campaignId?.trim()) throw new Error('Campaign ID is required.');
  if (!input.titleBn?.trim()) throw new Error('ভর্তি পরীক্ষার শিরোনাম আবশ্যক।');
  if (!input.examDate?.trim()) throw new Error('ভর্তি পরীক্ষার তারিখ আবশ্যক।');
  if (!Array.isArray(input.components) || input.components.length === 0) {
    throw new Error('অন্তত একটি পরীক্ষার বিষয়/কম্পোনেন্ট নির্ধারণ করতে হবে।');
  }

  for (const c of input.components) {
    if (!c.nameBn?.trim()) throw new Error('প্রতিটি বিষয়ের নাম আবশ্যক।');
    if (typeof c.maxMarks !== 'number' || c.maxMarks <= 0) {
      throw new Error(`Invalid maxMarks for component ${c.nameBn}: must be > 0.`);
    }
    if (c.passMarks !== undefined && (c.passMarks < 0 || c.passMarks > c.maxMarks)) {
      throw new Error(`Invalid passMarks for component ${c.nameBn}.`);
    }
    if (input.scoringMode === 'weighted_normalized') {
      if (typeof c.weight !== 'number' || c.weight <= 0) {
        throw new Error(`Weighted normalized mode requires positive weight for component "${c.nameBn}".`);
      }
    }
  }

  const actor = getAdmissionActor();
  const saved = await db.transaction(
    'rw',
    [db.admissionCampaigns, db.admissionTestPlans, db.admissionAuditLogs],
    async (tx) => {
      const campaign = await tx.admissionCampaigns.get(input.campaignId);
      if (!campaign) throw new Error(`Campaign not found: ${input.campaignId}`);
      if (campaign.selectionMode !== 'admission_test') {
        throw new Error('এই ভর্তি কার্যক্রমের নির্বাচন পদ্ধতি "ভর্তি পরীক্ষা" নয়।');
      }

      const existing = input.testPlanId ? await tx.admissionTestPlans.get(input.testPlanId) : undefined;
      if (existing && (existing.status === 'scores_approved' || existing.status === 'published')) {
        throw new Error('অনুমোদিত বা প্রকাশিত ভর্তি পরীক্ষার পরিকল্পনা পরিবর্তন করা যাবে না।');
      }

      const now = new Date().toISOString();
      const planId = existing?.id || generateId('admtpl_');
      const normalizedComponents: AdmissionTestComponent[] = input.components.map((c) => ({
        id: c.id || generateId('admtc_'),
        nameBn: c.nameBn.trim(),
        nameEn: (c.nameEn || c.nameBn).trim(),
        maxMarks: c.maxMarks,
        passMarks: c.passMarks,
        weight: input.scoringMode === 'weighted_normalized' ? c.weight : undefined,
      }));

      const plan: AdmissionTestPlan = {
        id: planId,
        institutionId: campaign.institutionId,
        campaignId: campaign.id,
        titleBn: input.titleBn.trim(),
        titleEn: (input.titleEn || input.titleBn).trim(),
        examDate: input.examDate,
        startTime: input.startTime || '10:00',
        endTime: input.endTime || '11:30',
        venue: input.venue?.trim() || undefined,
        scoringMode: input.scoringMode,
        passMarks: input.passMarks,
        passPercentage: input.passPercentage,
        components: normalizedComponents,
        rooms: (input.rooms || []).map((r) => ({
          roomId: r.roomId,
          roomName: r.roomName,
          capacity: Math.max(1, Number(r.capacity || 30)),
          rollStart: r.rollStart,
          rollEnd: r.rollEnd,
        })),
        tieBreakRules:
          input.tieBreakRules && input.tieBreakRules.length > 0
            ? input.tieBreakRules
            : campaign.tieBreakRules || [],
        status: existing?.status || 'scheduled',
        revision: (existing?.revision || 0) + 1,
        createdBy: existing?.createdBy || actor.name,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };

      await tx.admissionTestPlans.put(plan);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: campaign.institutionId,
          campaignId: campaign.id,
          entityType: 'test_plan',
          entityId: planId,
          action: existing ? 'UPDATE_TEST_PLAN' : 'CREATE_TEST_PLAN',
          toStatus: plan.status,
          metadata: { scoringMode: plan.scoringMode, componentsCount: normalizedComponents.length },
        })
      );

      return plan;
    }
  );

  return {
    success: true,
    data: saved,
    entityId: saved.id,
    revision: saved.revision,
  };
}

/**
 * Assigns distinct Admission Exam Roll numbers and room/seat numbers to verified `eligible` applicants.
 * Never alters `applicationNo`, `Student.studentId`, or `enrollment.roll`.
 */
export async function assignAdmissionExamCandidates(
  testPlanId: string,
  options?: { rollPrefix?: string }
): Promise<AdmissionMutationResult<{ entries: AdmissionTestEntry[]; assignedCount: number }>> {
  assertPermission('admission:exam_manage', 'Assign Admission Exam Candidates & Seats');

  const result = await db.transaction(
    'rw',
    [db.admissionTestPlans, db.admissionCampaigns, db.admissionApplications, db.admissionTestEntries, db.admissionAuditLogs],
    async (tx) => {
      const plan = await tx.admissionTestPlans.get(testPlanId);
      if (!plan) throw new Error(`Admission test plan not found: ${testPlanId}`);
      if (plan.status === 'scores_approved' || plan.status === 'published') {
        throw new Error('নম্বর অনুমোদিত হওয়ার পর নতুন পরীক্ষার্থী যুক্ত করা যাবে না।');
      }

      const [apps, existingEntries] = await Promise.all([
        tx.admissionApplications.where('campaignId').equals(plan.campaignId).toArray(),
        tx.admissionTestEntries.where('testPlanId').equals(plan.id).toArray(),
      ]);

      const eligibleApps = apps
        .filter((a) => isApplicationEligibleForSelection(a, 'admission_test'))
        .sort((a, b) => a.applicationNo.localeCompare(b.applicationNo));

      const existingByAppId = new Map<string, AdmissionTestEntry>(
        existingEntries.map((e) => [e.applicationId, e])
      );

      const newApps = eligibleApps.filter((a) => !existingByAppId.has(a.id));
      const totalNeeded = existingEntries.length + newApps.length;

      // Validate room capacity if rooms are configured
      if (plan.rooms.length > 0) {
        const totalRoomCap = plan.rooms.reduce((sum, r) => sum + r.capacity, 0);
        if (totalNeeded > totalRoomCap) {
          throw new Error(
            `কক্ষের মোট আসন সংখ্যা (${totalRoomCap}) পরীক্ষার্থীর সংখ্যা (${totalNeeded})-এর চেয়ে কম। আরও কক্ষ যুক্ত করুন।`
          );
        }
      }

      const prefix = (options?.rollPrefix || `EX${new Date().getFullYear().toString().slice(-2)}`).trim();
      const now = new Date().toISOString();
      const emptyScores: Record<string, number | null> = {};
      for (const comp of plan.components) {
        emptyScores[comp.id] = null;
      }

      // Atomically align clean submitted/under_review candidates (manual or Excel-imported) to eligible/admission_test
      const promotedApps: AdmissionApplication[] = [];
      for (const app of eligibleApps) {
        if (app.status !== 'eligible' || app.assignedRoute !== 'admission_test') {
          promotedApps.push({
            ...app,
            status: 'eligible',
            assignedRoute: 'admission_test',
            revision: app.revision + 1,
            updatedAt: now,
          });
        }
      }
      if (promotedApps.length > 0) {
        await tx.admissionApplications.bulkPut(promotedApps);
      }

      // Compute room occupancy for existing entries
      const roomUsed = new Map<string, number>();
      for (const e of existingEntries) {
        if (e.roomId) roomUsed.set(e.roomId, (roomUsed.get(e.roomId) || 0) + 1);
      }

      const pickNextRoomSeat = (): { roomId?: string; roomName?: string; seatNumber?: string } => {
        for (const r of plan.rooms) {
          const used = roomUsed.get(r.roomId) || 0;
          if (used < r.capacity) {
            const seatIdx = used + 1;
            roomUsed.set(r.roomId, seatIdx);
            return { roomId: r.roomId, roomName: r.roomName, seatNumber: `S-${String(seatIdx).padStart(2, '0')}` };
          }
        }
        return {};
      };

      const createdEntries: AdmissionTestEntry[] = [];
      let nextSeq = existingEntries.length + 1;
      const usedRolls = new Set(existingEntries.map((e) => e.admissionExamRoll));

      for (const app of newApps) {
        let roll = `${prefix}-${String(nextSeq).padStart(4, '0')}`;
        while (usedRolls.has(roll)) {
          nextSeq++;
          roll = `${prefix}-${String(nextSeq).padStart(4, '0')}`;
        }
        usedRolls.add(roll);
        nextSeq++;

        const seat = pickNextRoomSeat();
        const entry: AdmissionTestEntry = {
          id: generateId('admte_'),
          institutionId: plan.institutionId,
          testPlanId: plan.id,
          campaignId: plan.campaignId,
          applicationId: app.id,
          applicantId: app.applicantId,
          admissionExamRoll: roll,
          roomId: seat.roomId,
          roomName: seat.roomName,
          seatNumber: seat.seatNumber,
          attendance: 'registered',
          componentScores: { ...emptyScores },
          totalScore: null,
          normalizedScore: null,
          scoreStatus: 'pending',
          isPassed: null,
          revision: 1,
          updatedAt: now,
        };
        createdEntries.push(entry);
      }

      if (createdEntries.length > 0) {
        await tx.admissionTestEntries.bulkAdd(createdEntries);
      }

      const allEntries = [...existingEntries, ...createdEntries];

      // Update room roll ranges on plan
      if (plan.rooms.length > 0) {
        const updatedRooms = plan.rooms.map((r) => {
          const roomRolls = allEntries
            .filter((e) => e.roomId === r.roomId)
            .map((e) => e.admissionExamRoll)
            .sort();
          return {
            ...r,
            rollStart: roomRolls[0],
            rollEnd: roomRolls[roomRolls.length - 1],
          };
        });
        await tx.admissionTestPlans.put({
          ...plan,
          rooms: updatedRooms,
          status: plan.status === 'draft' ? 'scheduled' : plan.status,
          revision: plan.revision + 1,
          updatedAt: now,
        });
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: plan.institutionId,
          campaignId: plan.campaignId,
          entityType: 'test_plan',
          entityId: plan.id,
          action: 'ASSIGN_EXAM_CANDIDATES',
          metadata: { newlyAssigned: createdEntries.length, totalCandidates: allEntries.length },
        })
      );

      return { entries: allEntries, assignedCount: createdEntries.length, revision: plan.revision + 1 };
    }
  );

  return {
    success: true,
    data: { entries: result.entries, assignedCount: result.assignedCount },
    entityId: testPlanId,
    revision: result.revision,
  };
}

// ============================================================================
// 2. ATTENDANCE, SCORE VALIDATION & APPROVAL SNAPSHOT
// ============================================================================

export function evaluateAdmissionTestScore(
  plan: AdmissionTestPlan,
  attendance: AdmissionTestAttendance,
  componentScores: Record<string, number | null | undefined>
): {
  sanitizedScores: Record<string, number | null>;
  totalScore: number | null;
  normalizedScore: number | null;
  scoreStatus: AdmissionTestScoreStatus;
  isPassed: boolean | null;
  validationError?: string;
} {
  const sanitizedScores: Record<string, number | null> = {};

  if (attendance === 'absent' || attendance === 'expelled') {
    for (const comp of plan.components) {
      sanitizedScores[comp.id] = null;
    }
    return {
      sanitizedScores,
      totalScore: null,
      normalizedScore: null,
      scoreStatus: 'absent',
      isPassed: false,
    };
  }

  let hasNull = false;
  let hasInvalid = false;
  let invalidMsg = '';
  let rawSum = 0;
  let weightedSum = 0;
  let totalMax = 0;
  let totalWeight = 0;
  let allComponentsPassed = true;

  for (const comp of plan.components) {
    totalMax += comp.maxMarks;
    if (plan.scoringMode === 'weighted_normalized') {
      totalWeight += comp.weight || 0;
    }

    const rawVal = componentScores[comp.id];
    if (rawVal === null || rawVal === undefined || (rawVal as unknown as string) === '') {
      sanitizedScores[comp.id] = null;
      hasNull = true;
      continue;
    }

    const numVal = Number(rawVal);
    if (!Number.isFinite(numVal) || numVal < 0 || numVal > comp.maxMarks) {
      sanitizedScores[comp.id] = numVal;
      hasInvalid = true;
      invalidMsg = `${comp.nameBn}: প্রাপ্ত নম্বর অবশ্যই ০ থেকে ${comp.maxMarks}-এর মধ্যে হতে হবে।`;
      continue;
    }

    // 0 is a valid earned zero, distinct from null (not entered)
    sanitizedScores[comp.id] = numVal;
    rawSum += numVal;
    if (plan.scoringMode === 'weighted_normalized' && comp.weight) {
      weightedSum += (numVal / comp.maxMarks) * comp.weight;
    }
    if (comp.passMarks !== undefined && numVal < comp.passMarks) {
      allComponentsPassed = false;
    }
  }

  if (hasInvalid) {
    return {
      sanitizedScores,
      totalScore: null,
      normalizedScore: null,
      scoreStatus: 'invalid',
      isPassed: null,
      validationError: invalidMsg,
    };
  }

  if (hasNull) {
    return {
      sanitizedScores,
      totalScore: null,
      normalizedScore: null,
      scoreStatus: 'incomplete',
      isPassed: null,
    };
  }

  const totalScore = Math.round(rawSum * 10000) / 10000;
  const normalizedScore =
    plan.scoringMode === 'weighted_normalized'
      ? Math.round(weightedSum * 10000) / 10000
      : null;

  const effectiveScore = plan.scoringMode === 'weighted_normalized' ? normalizedScore! : totalScore;
  const effectiveMax = plan.scoringMode === 'weighted_normalized' ? totalWeight : totalMax;

  let passed = allComponentsPassed;
  if (passed && plan.passMarks !== undefined && effectiveScore < plan.passMarks) {
    passed = false;
  }
  if (passed && plan.passPercentage !== undefined && effectiveMax > 0) {
    const pct = (effectiveScore / effectiveMax) * 100;
    if (pct < plan.passPercentage) passed = false;
  }

  return {
    sanitizedScores,
    totalScore,
    normalizedScore,
    scoreStatus: 'complete',
    isPassed: passed,
  };
}

export interface SaveAdmissionTestScoreUpdate {
  entryId: string;
  attendance: AdmissionTestAttendance;
  componentScores: Record<string, number | null>;
  remarks?: string;
}

export async function saveAdmissionTestScores(
  testPlanId: string,
  updates: SaveAdmissionTestScoreUpdate[]
): Promise<AdmissionMutationResult<AdmissionTestEntry[]>> {
  assertPermission('admission:marks_entry', 'Save Admission Test Marks');

  if (!Array.isArray(updates) || updates.length === 0) {
    throw new Error('No score updates supplied.');
  }

  const actor = getAdmissionActor();

  const savedEntries = await db.transaction(
    'rw',
    [db.admissionTestPlans, db.admissionTestEntries, db.admissionAuditLogs],
    async (tx) => {
      const plan = await tx.admissionTestPlans.get(testPlanId);
      if (!plan) throw new Error(`Test plan not found: ${testPlanId}`);
      if (plan.status === 'scores_approved' || plan.status === 'published') {
        throw new Error(
          'অনুমোদিত বা প্রকাশিত ভর্তি পরীক্ষার নম্বর সরাসরি পরিবর্তন করা যাবে না। (Scores are locked after approval.)'
        );
      }

      const now = new Date().toISOString();
      const updatedList: AdmissionTestEntry[] = [];

      for (const upd of updates) {
        const entry = await tx.admissionTestEntries.get(upd.entryId);
        if (!entry || entry.testPlanId !== testPlanId) {
          throw new Error(`Test entry ${upd.entryId} does not belong to test plan ${testPlanId}.`);
        }

        const evaluated = evaluateAdmissionTestScore(plan, upd.attendance, upd.componentScores);
        if (evaluated.validationError) {
          throw new Error(`${entry.admissionExamRoll}: ${evaluated.validationError}`);
        }

        const nextEntry: AdmissionTestEntry = {
          ...entry,
          attendance: upd.attendance,
          componentScores: evaluated.sanitizedScores,
          totalScore: evaluated.totalScore,
          normalizedScore: evaluated.normalizedScore,
          scoreStatus: evaluated.scoreStatus,
          isPassed: evaluated.isPassed,
          remarks: upd.remarks !== undefined ? upd.remarks : entry.remarks,
          enteredBy: actor.name,
          enteredAt: now,
          revision: entry.revision + 1,
          updatedAt: now,
        };
        await tx.admissionTestEntries.put(nextEntry);
        updatedList.push(nextEntry);
      }

      if (plan.status === 'scheduled' || plan.status === 'draft') {
        await tx.admissionTestPlans.put({
          ...plan,
          status: 'scoring',
          revision: plan.revision + 1,
          updatedAt: now,
        });
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: plan.institutionId,
          campaignId: plan.campaignId,
          entityType: 'test_plan',
          entityId: plan.id,
          action: 'SAVE_TEST_SCORES',
          metadata: { updatedCount: updatedList.length },
        })
      );

      return updatedList;
    }
  );

  return {
    success: true,
    data: savedEntries,
    entityId: testPlanId,
    revision: savedEntries.length,
  };
}

/**
 * Approves and locks all scores for an Admission Test Plan.
 * STRICT GATE: Rejects approval if ANY candidate has `pending`, `incomplete`, or `invalid` score status!
 */
export async function approveAdmissionTestScores(
  testPlanId: string,
  reason?: string
): Promise<AdmissionMutationResult<AdmissionTestPlan>> {
  assertPermission('admission:approve_results', 'Approve Admission Test Scores');

  const actor = getAdmissionActor();
  const entriesPreview = await db.admissionTestEntries.where('testPlanId').equals(testPlanId).toArray();
  if (entriesPreview.length === 0) {
    throw new Error('এই ভর্তি পরীক্ষায় কোনো পরীক্ষার্থী নিবন্ধিত নেই।');
  }

  const blocking = entriesPreview.filter(
    (e) => e.scoreStatus === 'pending' || e.scoreStatus === 'incomplete' || e.scoreStatus === 'invalid'
  );
  if (blocking.length > 0) {
    const sampleRolls = blocking
      .slice(0, 5)
      .map((b) => `${b.admissionExamRoll} (${b.scoreStatus})`)
      .join(', ');
    throw new Error(
      `অসম্পূর্ণ বা অবৈধ নম্বর থাকায় অনুমোদন বন্ধ করা হয়েছে (${blocking.length} জন: ${sampleRolls})। অনুপস্থিত হলে Absent চিহ্নিত করুন।`
    );
  }

  const canonicalSnapshotStr = JSON.stringify(
    entriesPreview
      .slice()
      .sort((a, b) => a.admissionExamRoll.localeCompare(b.admissionExamRoll))
      .map((e) => ({
        applicationId: e.applicationId,
        roll: e.admissionExamRoll,
        attendance: e.attendance,
        componentScores: e.componentScores,
        totalScore: e.totalScore,
        normalizedScore: e.normalizedScore,
        isPassed: e.isPassed,
      }))
  );
  const snapshotHash = await sha256Hex(canonicalSnapshotStr);

  const approvedPlan = await db.transaction(
    'rw',
    [db.admissionTestPlans, db.admissionTestEntries, db.admissionAuditLogs],
    async (tx) => {
      const plan = await tx.admissionTestPlans.get(testPlanId);
      if (!plan) throw new Error(`Test plan not found: ${testPlanId}`);
      if (plan.status === 'scores_approved' || plan.status === 'published') {
        return plan;
      }

      // Re-verify inside transaction
      const txEntries = await tx.admissionTestEntries.where('testPlanId').equals(testPlanId).toArray();
      const txBlocking = txEntries.filter(
        (e) => e.scoreStatus === 'pending' || e.scoreStatus === 'incomplete' || e.scoreStatus === 'invalid'
      );
      if (txBlocking.length > 0) {
        throw new Error(`অসম্পূর্ণ/অবৈধ নম্বর থাকায় অনুমোদন ব্যর্থ হয়েছে (${txBlocking.length} জন)।`);
      }

      const now = new Date().toISOString();
      const nextPlan: AdmissionTestPlan = {
        ...plan,
        status: 'scores_approved',
        scoresApprovedBy: actor.name,
        scoresApprovedAt: now,
        scoresSnapshotHash: snapshotHash,
        revision: plan.revision + 1,
        updatedAt: now,
      };
      await tx.admissionTestPlans.put(nextPlan);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: plan.institutionId,
          campaignId: plan.campaignId,
          entityType: 'test_plan',
          entityId: plan.id,
          action: 'APPROVE_TEST_SCORES',
          fromStatus: plan.status,
          toStatus: 'scores_approved',
          reason,
          metadata: { scoresSnapshotHash: snapshotHash, candidateCount: txEntries.length },
        })
      );
      return nextPlan;
    }
  );

  return {
    success: true,
    data: approvedPlan,
    entityId: approvedPlan.id,
    revision: approvedPlan.revision,
  };
}

// ============================================================================
// 3. DETERMINISTIC MERIT RANKING, TIE-BREAK & QUOTA ALLOCATOR
// ============================================================================

interface RankedCandidateRecord {
  entry: AdmissionTestEntry;
  application: AdmissionApplication;
  applicant: AdmissionApplicant;
  authoritativeScore: number;
}

function compareCandidatesByPolicy(
  a: RankedCandidateRecord,
  b: RankedCandidateRecord,
  tieBreakRules: AdmissionTieBreakRule[]
): number {
  // 1. Primary: authoritative score descending
  if (b.authoritativeScore !== a.authoritativeScore) {
    return b.authoritativeScore - a.authoritativeScore;
  }

  // 2. Configured policy tie-break rules in strict order
  const orderedRules = [...(tieBreakRules || [])].sort((r1, r2) => r1.order - r2.order);
  for (const rule of orderedRules) {
    if (rule.field === 'component_score' && rule.componentId) {
      const sa = Number(a.entry.componentScores[rule.componentId] ?? 0);
      const sb = Number(b.entry.componentScores[rule.componentId] ?? 0);
      if (sb !== sa) return sb - sa;
    } else if (rule.field === 'prev_gpa') {
      const ga = parseFloat(a.applicant.prevGpa || '0') || 0;
      const gb = parseFloat(b.applicant.prevGpa || '0') || 0;
      if (gb !== ga) return gb - ga;
    } else if (rule.field === 'date_of_birth_older') {
      const da = a.applicant.dateOfBirth || '9999-12-31';
      const dbStr = b.applicant.dateOfBirth || '9999-12-31';
      if (da !== dbStr) return da.localeCompare(dbStr); // earlier DOB = older
    } else if (rule.field === 'date_of_birth_younger') {
      const da = a.applicant.dateOfBirth || '0000-01-01';
      const dbStr = b.applicant.dateOfBirth || '0000-01-01';
      if (da !== dbStr) return dbStr.localeCompare(da);
    } else if (rule.field === 'manual_policy_review') {
      return 0; // explicitly pause for policy review
    }
  }

  // Unresolved tie — NEVER arbitrarily break ties by ID!
  return 0;
}

/**
 * Generates an immutable Merit SelectionRun from approved Admission Test scores.
 * Allocates selected & waiting candidates across seat pools respecting quotas and tie-break policy.
 * If an unresolved tie spans a seat boundary, flags `hasUnresolvedTies = true` and `outcome = 'tie_review'`.
 */
export async function generateAdmissionTestMeritRun(
  testPlanId: string
): Promise<AdmissionMutationResult<AdmissionSelectionRun>> {
  assertPermission('admission:approve_results', 'Generate Admission Test Merit Run');

  const actor = getAdmissionActor();
  const institutionId = getAdmissionInstitutionId();

  const [plan, entries] = await Promise.all([
    db.admissionTestPlans.get(testPlanId),
    db.admissionTestEntries.where('testPlanId').equals(testPlanId).toArray(),
  ]);
  if (!plan) throw new Error(`Test plan not found: ${testPlanId}`);
  if (plan.status !== 'scores_approved' && plan.status !== 'published') {
    throw new Error('মেধাতালিকা তৈরির আগে ভর্তি পরীক্ষার নম্বর অনুমোদন (Approve Scores) করতে হবে।');
  }

  const [campaign, pools, applications, applicants, existingRuns] = await Promise.all([
    db.admissionCampaigns.get(plan.campaignId),
    db.admissionSeatPools.where('campaignId').equals(plan.campaignId).toArray(),
    db.admissionApplications.where('campaignId').equals(plan.campaignId).toArray(),
    db.admissionApplicants.toArray(),
    db.admissionSelectionRuns.where('campaignId').equals(plan.campaignId).toArray(),
  ]);
  if (!campaign) throw new Error(`Campaign not found: ${plan.campaignId}`);
  if (pools.length === 0) throw new Error('কোনো আসন পুল (Seat Pool) কনফিগার করা নেই।');

  const appMap = new Map<string, AdmissionApplication>(applications.map((a) => [a.id, a]));
  const applicantMap = new Map<string, AdmissionApplicant>(applicants.map((ap) => [ap.id, ap]));

  // Only passed, present, complete candidates enter merit ranking
  const rankedRecords: RankedCandidateRecord[] = [];
  for (const e of entries) {
    if (e.scoreStatus !== 'complete' || e.isPassed !== true) continue;
    const app = appMap.get(e.applicationId);
    const ap = applicantMap.get(e.applicantId);
    if (!app || !ap) continue;
    if (!['eligible', 'selected', 'waitlisted', 'not_selected'].includes(app.status)) continue;
    const authScore = plan.scoringMode === 'weighted_normalized' ? (e.normalizedScore ?? 0) : (e.totalScore ?? 0);
    rankedRecords.push({ entry: e, application: app, applicant: ap, authoritativeScore: authScore });
  }

  // Group into exact equivalence classes (ties under policy)
  const sorted = [...rankedRecords].sort((a, b) => compareCandidatesByPolicy(a, b, plan.tieBreakRules));
  const groups: RankedCandidateRecord[][] = [];
  for (const rec of sorted) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup && compareCandidatesByPolicy(lastGroup[0], rec, plan.tieBreakRules) === 0) {
      lastGroup.push(rec);
    } else {
      groups.push([rec]);
    }
  }

  const orderedPools = [...pools].sort((a, b) => a.priorityOrder - b.priorityOrder);
  const generalPool = orderedPools.find((p) => p.quotaCode === 'GENERAL') || orderedPools[0];
  const remainingByPool = new Map<string, number>(
    orderedPools.map((p) => [p.id, computeFreeSeats(p)])
  );

  const selectionEntries: AdmissionSelectionEntry[] = [];
  let hasUnresolvedTies = false;
  let currentRank = 1;
  let waitlistCounter = 1;
  const entryRankUpdates = new Map<string, { rank: number; tieGroupId: string | null }>();

  const makePublicName = (ap: AdmissionApplicant) => ap.nameBn || ap.name || 'Applicant';

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    const tieGroupId = group.length > 1 ? `tie_${gIdx + 1}` : null;

    // Group members by their target seat pool
    const byPool = new Map<string, RankedCandidateRecord[]>();
    for (const rec of group) {
      const targetPool =
        orderedPools.find((p) => p.id === rec.application.seatPoolId || p.quotaCode === rec.application.quotaCode) ||
        generalPool;
      const arr = byPool.get(targetPool.id) || [];
      arr.push(rec);
      byPool.set(targetPool.id, arr);
    }

    for (const [poolId, recs] of byPool.entries()) {
      const pool = orderedPools.find((p) => p.id === poolId) || generalPool;
      let available = remainingByPool.get(pool.id) || 0;
      let activePool = pool;

      // Fallback to General pool ONLY if allowed by seat pool policy
      if (available === 0 && pool.id !== generalPool.id && pool.allowFallbackToGeneral) {
        activePool = generalPool;
        available = remainingByPool.get(generalPool.id) || 0;
      }

      if (recs.length <= available) {
        // Entire tie group fits cleanly inside remaining seats
        remainingByPool.set(activePool.id, available - recs.length);
        for (const rec of recs) {
          entryRankUpdates.set(rec.entry.id, { rank: currentRank, tieGroupId });
          selectionEntries.push({
            applicationId: rec.application.id,
            applicationNo: rec.application.applicationNo,
            applicantId: rec.applicant.id,
            publicDisplayName: makePublicName(rec.applicant),
            quotaCode: activePool.quotaCode,
            seatPoolId: activePool.id,
            outcome: 'selected',
            rank: currentRank,
            score: rec.authoritativeScore,
            tieGroupId,
          });
        }
      } else if (available > 0 && recs.length > available) {
        // UNRESOLVED TIE AT SEAT BOUNDARY -> Pause for explicit policy review; NEVER arbitrary ID tie-break!
        hasUnresolvedTies = true;
        for (const rec of recs) {
          entryRankUpdates.set(rec.entry.id, { rank: currentRank, tieGroupId: tieGroupId || `tie_boundary_${gIdx + 1}` });
          selectionEntries.push({
            applicationId: rec.application.id,
            applicationNo: rec.application.applicationNo,
            applicantId: rec.applicant.id,
            publicDisplayName: makePublicName(rec.applicant),
            quotaCode: activePool.quotaCode,
            seatPoolId: activePool.id,
            outcome: 'tie_review',
            rank: currentRank,
            score: rec.authoritativeScore,
            tieGroupId: tieGroupId || `tie_boundary_${gIdx + 1}`,
          });
        }
        remainingByPool.set(activePool.id, 0);
      } else {
        // Seats full -> ordered waitlist (if enabled) or not_selected
        for (const rec of recs) {
          entryRankUpdates.set(rec.entry.id, { rank: currentRank, tieGroupId });
          selectionEntries.push({
            applicationId: rec.application.id,
            applicationNo: rec.application.applicationNo,
            applicantId: rec.applicant.id,
            publicDisplayName: makePublicName(rec.applicant),
            quotaCode: pool.quotaCode,
            seatPoolId: pool.id,
            outcome: campaign.waitlistEnabled ? 'waitlisted' : 'not_selected',
            rank: currentRank,
            waitlistPosition: campaign.waitlistEnabled ? waitlistCounter++ : undefined,
            score: rec.authoritativeScore,
            tieGroupId,
          });
        }
      }
    }

    currentRank += group.length;
  }

  // Also include failed/absent entries as not_selected for complete audit visibility
  const includedIds = new Set(selectionEntries.map((e) => e.applicationId));
  for (const e of entries) {
    if (includedIds.has(e.applicationId)) continue;
    const app = appMap.get(e.applicationId);
    const ap = applicantMap.get(e.applicantId);
    if (!app || !ap) continue;
    selectionEntries.push({
      applicationId: app.id,
      applicationNo: app.applicationNo,
      applicantId: ap.id,
      publicDisplayName: makePublicName(ap),
      quotaCode: app.quotaCode,
      seatPoolId: app.seatPoolId || generalPool.id,
      outcome: 'not_selected',
      rank: currentRank++,
      score: plan.scoringMode === 'weighted_normalized' ? e.normalizedScore : e.totalScore,
    });
  }

  const frozenEligibleIds = rankedRecords.map((r) => r.application.id).sort();
  const frozenSeatPoolsSnapshot = orderedPools.map((p) => ({
    seatPoolId: p.id,
    quotaCode: p.quotaCode,
    totalCapacity: p.totalCapacity,
    confirmedCount: p.confirmedCount,
    reservedCount: p.reservedCount,
    availableAtFreeze: computeFreeSeats(p),
  }));

  const inputHash = await sha256Hex(
    JSON.stringify({
      campaignId: campaign.id,
      testPlanId: plan.id,
      scoresSnapshotHash: plan.scoresSnapshotHash,
      frozenEligibleIds,
      frozenSeatPoolsSnapshot,
      tieBreakRules: plan.tieBreakRules,
    })
  );
  const resultHash = await sha256Hex(JSON.stringify(selectionEntries));

  const year = new Date().getFullYear().toString();
  const seq = await nextAtomicSequence(`adm_run_${institutionId}_${year}`, 'RUN', year);
  const runNo = `MRT-${year.slice(-2)}-${String(seq).padStart(4, '0')}`;
  const nextVersion = existingRuns.reduce((max, r) => Math.max(max, r.version), 0) + 1;
  const now = new Date().toISOString();

  const run: AdmissionSelectionRun = {
    id: generateId('admrun_'),
    institutionId,
    campaignId: campaign.id,
    testPlanId: plan.id,
    runNo,
    runType: 'admission_test',
    version: nextVersion,
    status: 'draft',
    frozenEligibleIds,
    frozenSeatPoolsSnapshot,
    inputHash,
    resultHash,
    entries: selectionEntries,
    hasUnresolvedTies,
    createdBy: actor.name,
    createdAt: now,
    revision: 1,
  };

  await db.transaction(
    'rw',
    [db.admissionSelectionRuns, db.admissionTestEntries, db.admissionAuditLogs],
    async (tx) => {
      await tx.admissionSelectionRuns.add(run);
      // Persist computed meritRank onto test entries
      for (const [entryId, info] of entryRankUpdates.entries()) {
        const existingEntry = await tx.admissionTestEntries.get(entryId);
        if (existingEntry) {
          await tx.admissionTestEntries.put({
            ...existingEntry,
            meritRank: info.rank,
            tieGroupId: info.tieGroupId,
            revision: existingEntry.revision + 1,
            updatedAt: now,
          });
        }
      }
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: campaign.id,
          entityType: 'selection_run',
          entityId: run.id,
          action: 'GENERATE_TEST_MERIT_RUN',
          toStatus: 'draft',
          metadata: {
            runNo,
            selectedCount: selectionEntries.filter((e) => e.outcome === 'selected').length,
            waitlistedCount: selectionEntries.filter((e) => e.outcome === 'waitlisted').length,
            hasUnresolvedTies,
            inputHash,
            resultHash,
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

export async function getAdmissionTestWorkspace(campaignId: string): Promise<{
  plans: AdmissionTestPlan[];
  entries: AdmissionTestEntry[];
}> {
  assertPermission('admission:view', 'Read Admission Test Workspace');
  const [plans, entries] = await Promise.all([
    db.admissionTestPlans.where('campaignId').equals(campaignId).toArray(),
    db.admissionTestEntries.where('campaignId').equals(campaignId).toArray(),
  ]);
  return { plans, entries };
}
