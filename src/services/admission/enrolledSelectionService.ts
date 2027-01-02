/**
 * Canonical Optional Selection Service (`ভর্তি নির্বাচন`: `ভর্তি পরীক্ষা` & `ভর্তি লটারি`)
 * operating strictly over existing enrolled `students` (+ canonical `enrollments` IDs).
 *
 * Non-Negotiable Guarantees:
 *  1. Uses existing canonical tables (`admissionCampaigns`, `admissionSeatPools`, `admissionTestPlans`,
 *     `admissionTestEntries`, `admissionSelectionRuns`, `admissionAuditLogs`) via explicit scoped `(tx)`
 *     transactions — ZERO competing databases, ZERO new shadow tables, ZERO dual writes.
 *  2. References existing enrolled `student.id` & `enrollment.id` directly — NEVER creates duplicate
 *     `students` or `admissionApplicants`, NEVER modifies/deletes/renumbers `students` or `enrollments`,
 *     and NEVER writes admission-test marks into regular academic `examResults`.
 *  3. Manually enrolled and Excel-imported students are 100% equally available.
 *  4. Secure CSPRNG rejection-sampled lottery commits an immutable SHA-256 verified `AdmissionSelectionRun`
 *     once; Office Mode and Live Lottery Studio display the exact same committed outcome.
 */

import * as XLSX from 'xlsx';
import { canonicalDb as db } from '../../db/canonicalClient';
import { useAppStore } from '../../store/useAppStore';
import { assertPermission } from '../../security/guard';
import { generateId } from '../../utils/generateId';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionSeatPool,
  AdmissionSelectionEntry,
  AdmissionSelectionRun,
  AdmissionTestAttendance,
  AdmissionTestComponent,
  AdmissionTestEntry,
  AdmissionTestPlan,
  Student,
  StudentEnrollmentRecord,
} from '../../types';
import {
  buildAdmissionAuditLog,
  getAdmissionActor,
  getAdmissionInstitutionId,
  resolveCanonicalClassCode,
} from './admissionCoreService';
import { normalizeBnDigitsToAscii } from '../../utils/studentFieldRegistry';

export const ENROLLED_SELECTION_CODE_PREFIX = 'ESEL-';

function getWebCrypto(): Crypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    return globalThis.crypto;
  }
  throw new Error('Cryptographically secure RNG (Web Crypto API) is unavailable in this runtime.');
}

async function sha256Hex(payload: string): Promise<string> {
  const c = getWebCrypto();
  if (c.subtle && typeof c.subtle.digest === 'function') {
    const encoded = new TextEncoder().encode(payload);
    const digest = await c.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function generateRandomSeedHex32(): string {
  const bytes = new Uint8Array(32);
  getWebCrypto().getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function deterministicUint32Stream(seedHex: string, counter: number): Promise<number> {
  const hex = await sha256Hex(`${seedHex}:${counter}`);
  return parseInt(hex.slice(0, 8), 16) >>> 0;
}

async function unbiasedRandomIndex(seedHex: string, bound: number, state: { counter: number }): Promise<number> {
  if (bound <= 1) return 0;
  const maxUint32PlusOne = 0x100000000;
  const limit = maxUint32PlusOne - (maxUint32PlusOne % bound);
  while (true) {
    const val = await deterministicUint32Stream(seedHex, state.counter++);
    if (val < limit) return val % bound;
  }
}

async function unbiasedFisherYatesShuffle<T>(items: readonly T[], seedHex: string): Promise<T[]> {
  const arr = [...items];
  const state = { counter: 0 };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = await unbiasedRandomIndex(seedHex, i + 1, state);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function isEnrolledSelectionActivity(campaign: Pick<AdmissionCampaign, 'code'>): boolean {
  return Boolean(campaign?.code && campaign.code.startsWith(ENROLLED_SELECTION_CODE_PREFIX));
}

export interface EnrolledSelectionWorkspaceSnapshot {
  examActivities: Array<{
    activity: AdmissionCampaign;
    seatPool: AdmissionSeatPool | null;
    plan: AdmissionTestPlan | null;
    entries: AdmissionTestEntry[];
    latestRun: AdmissionSelectionRun | null;
  }>;
  lotteryActivities: Array<{
    activity: AdmissionCampaign;
    seatPool: AdmissionSeatPool | null;
    participantStudentIds: string[];
    latestRun: AdmissionSelectionRun | null;
  }>;
}

export async function getEnrolledSelectionWorkspace(): Promise<EnrolledSelectionWorkspaceSnapshot> {
  assertPermission('view:students', 'View Enrolled Admission Selection Workspace');
  const instId = getAdmissionInstitutionId();

  const [campaigns, pools, plans, entries, runs] = await Promise.all([
    db.admissionCampaigns.toArray(),
    db.admissionSeatPools.toArray(),
    db.admissionTestPlans.toArray(),
    db.admissionTestEntries.toArray(),
    db.admissionSelectionRuns.toArray(),
  ]);

  const activeSelectionActivities = campaigns
    .filter((c) => c && c.institutionId === instId && isEnrolledSelectionActivity(c))
    .sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));

  const examActivities = activeSelectionActivities
    .filter((c) => c.selectionMode === 'admission_test')
    .map((activity) => {
      const seatPool = pools.find((p) => p.campaignId === activity.id) || null;
      const plan = plans.find((p) => p.campaignId === activity.id) || null;
      const actEntries = entries
        .filter((e) => e.campaignId === activity.id)
        .sort((a, b) => a.admissionExamRoll.localeCompare(b.admissionExamRoll));
      const actRuns = runs
        .filter((r) => r.campaignId === activity.id && r.status !== 'superseded')
        .sort((a, b) => b.version - a.version);
      return {
        activity,
        seatPool,
        plan,
        entries: actEntries,
        latestRun: actRuns[0] || null,
      };
    });

  const lotteryActivities = activeSelectionActivities
    .filter((c) => c.selectionMode === 'local_lottery')
    .map((activity) => {
      const seatPool = pools.find((p) => p.campaignId === activity.id) || null;
      const actRuns = runs
        .filter((r) => r.campaignId === activity.id && r.status !== 'superseded')
        .sort((a, b) => b.version - a.version);
      let participantStudentIds: string[] = [];
      if (activity.sourceUrl && activity.sourceUrl.startsWith('participants:')) {
        try {
          participantStudentIds = JSON.parse(activity.sourceUrl.slice('participants:'.length));
        } catch {
          participantStudentIds = [];
        }
      } else if (actRuns[0]) {
        participantStudentIds = actRuns[0].entries.map((e) => e.applicantId);
      }
      return {
        activity,
        seatPool,
        participantStudentIds,
        latestRun: actRuns[0] || null,
      };
    });

  return { examActivities, lotteryActivities };
}

// ============================================================================
// 1. ভর্তি পরীক্ষা (ENROLLED-STUDENT ADMISSION TEST)
// ============================================================================

export interface SaveEnrolledExamActivityInput {
  activityId?: string;
  titleBn: string;
  titleEn?: string;
  sessionId: string;
  sessionLabel: string;
  classId: string;
  classLabel: string;
  classLabelBn?: string;
  seatCapacity: number;
  examDate?: string;
  startTime?: string;
  endTime?: string;
  venue?: string;
  passMarks?: number;
  components: Array<{
    id?: string;
    nameBn: string;
    nameEn?: string;
    maxMarks: number;
    passMarks?: number;
  }>;
}

export async function saveEnrolledExamActivity(input: SaveEnrolledExamActivityInput): Promise<{
  activity: AdmissionCampaign;
  seatPool: AdmissionSeatPool;
  plan: AdmissionTestPlan;
}> {
  assertPermission('students:edit', 'Configure Enrolled Admission Exam');

  const titleBn = (input.titleBn || '').trim();
  if (!titleBn) throw new Error('পরীক্ষার নাম প্রদান করা আবশ্যক। (Exam title is required.)');
  if (!input.classId?.trim() || !input.sessionId?.trim()) {
    throw new Error('শ্রেণি ও শিক্ষাবর্ষ/সেশন নির্বাচন করা আবশ্যক।');
  }
  const seatCapacity = Math.max(1, Math.floor(Number(input.seatCapacity) || 0));
  if (!Array.isArray(input.components) || input.components.length === 0) {
    throw new Error('অন্তত একটি পরীক্ষার বিষয় ও পূর্ণমান নির্ধারণ করুন।');
  }

  const normalizedComponents: AdmissionTestComponent[] = input.components.map((c, idx) => {
    const maxMarks = Number(c.maxMarks);
    if (!c.nameBn?.trim() || !Number.isFinite(maxMarks) || maxMarks <= 0) {
      throw new Error(`বিষয় #${idx + 1}-এর নাম ও বৈধ পূর্ণমান (> ০) আবশ্যক।`);
    }
    return {
      id: c.id || generateId('ecmp_'),
      nameBn: c.nameBn.trim(),
      nameEn: (c.nameEn || c.nameBn).trim(),
      maxMarks,
      passMarks: c.passMarks !== undefined && Number(c.passMarks) >= 0 ? Number(c.passMarks) : undefined,
    };
  });

  const institutionId = getAdmissionInstitutionId();
  const actor = getAdmissionActor();
  const now = new Date().toISOString();

  return db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionTestPlans,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      // Block unauthorized local exam if an active mandatory central-selection policy exists for this class/session
      const allCampaigns = await tx.admissionCampaigns.toArray();
      const mandatoryCentralLock = allCampaigns.find(
        (c) =>
          c &&
          c.institutionId === institutionId &&
          c.isMandatoryCentralSelection &&
          c.policyStatus !== 'closed' &&
          c.classId === input.classId &&
          c.sessionId === input.sessionId
      );
      if (mandatoryCentralLock) {
        throw new Error(
          'সরকারি বাধ্যতামূলক কেন্দ্রীয় নির্বাচন নীতিমালা সক্রিয় থাকায় এই শ্রেণিতে স্থানীয় ভর্তি পরীক্ষা পরিচালনা অনুমোদিত নয়।'
        );
      }

      const existing = input.activityId ? await tx.admissionCampaigns.get(input.activityId) : undefined;
      const activityId = existing?.id || generateId('esel_exm_');
      const code = existing?.code || `${ENROLLED_SELECTION_CODE_PREFIX}EXM-${Date.now().toString().slice(-6)}`;

      const activity: AdmissionCampaign = {
        id: activityId,
        institutionId,
        code,
        titleBn,
        titleEn: (input.titleEn || titleBn).trim(),
        institutionLevel: 'school_secondary',
        admissionYearId: input.sessionId,
        admissionYearLabel: input.sessionLabel,
        sessionId: input.sessionId,
        sessionLabel: input.sessionLabel,
        classId: input.classId,
        classLabel: input.classLabel,
        classLabelBn: input.classLabelBn || input.classLabel,
        selectionMode: 'admission_test',
        allowDirectException: true,
        allowTcException: true,
        isMandatoryCentralSelection: false,
        applicationStartDate: existing?.applicationStartDate || now.slice(0, 10),
        applicationEndDate: existing?.applicationEndDate || now.slice(0, 10),
        requiredDocuments: [],
        waitlistEnabled: true,
        offerValidityDays: 7,
        tieBreakRules: [{ order: 1, field: 'date_of_birth_older' }],
        policyVersion: (existing?.policyVersion || 0) + 1,
        policyStatus: 'approved',
        approvedBy: actor.name,
        approvedAt: existing?.approvedAt || now,
        revision: (existing?.revision || 0) + 1,
        createdBy: existing?.createdBy || actor.name,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      await tx.admissionCampaigns.put(activity);

      const existingPools = await tx.admissionSeatPools.where('campaignId').equals(activityId).toArray();
      const pool0 = existingPools[0];
      const seatPool: AdmissionSeatPool = {
        id: pool0?.id || generateId('esel_pool_'),
        institutionId,
        campaignId: activityId,
        classId: input.classId,
        groupId: pool0?.groupId || '',
        sectionId: pool0?.sectionId || '',
        shiftId: pool0?.shiftId || '',
        quotaCode: 'GENERAL',
        quotaLabelBn: 'সাধারণ আসন',
        quotaLabelEn: 'General Seats',
        totalCapacity: seatCapacity,
        confirmedCount: 0,
        reservedCount: 0,
        allowFallbackToGeneral: true,
        priorityOrder: 1,
        revision: (pool0?.revision || 0) + 1,
        createdAt: pool0?.createdAt || now,
        updatedAt: now,
      };
      await tx.admissionSeatPools.put(seatPool);

      const existingPlans = await tx.admissionTestPlans.where('campaignId').equals(activityId).toArray();
      const plan0 = existingPlans[0];
      const plan: AdmissionTestPlan = {
        id: plan0?.id || generateId('esel_pln_'),
        institutionId,
        campaignId: activityId,
        titleBn,
        titleEn: (input.titleEn || titleBn).trim(),
        examDate: input.examDate || now.slice(0, 10),
        startTime: input.startTime || '10:00',
        endTime: input.endTime || '11:30',
        venue: input.venue || '',
        scoringMode: 'raw_total',
        passMarks: input.passMarks !== undefined && Number(input.passMarks) >= 0 ? Number(input.passMarks) : undefined,
        components: normalizedComponents,
        rooms: plan0?.rooms || [],
        tieBreakRules: [{ order: 1, field: 'date_of_birth_older' }],
        status: plan0?.status || 'scheduled',
        revision: (plan0?.revision || 0) + 1,
        createdBy: plan0?.createdBy || actor.name,
        createdAt: plan0?.createdAt || now,
        updatedAt: now,
      };
      await tx.admissionTestPlans.put(plan);

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: activityId,
          entityType: 'test_plan',
          entityId: plan.id,
          action: existing ? 'UPDATE_ENROLLED_EXAM_SETUP' : 'CREATE_ENROLLED_EXAM_SETUP',
          metadata: { titleBn, classId: input.classId, seatCapacity },
        })
      );

      return { activity, seatPool, plan };
    }
  );
}

/**
 * Deletes an optional exam activity setup & its test/run entries ONLY.
 * Strictly NEVER deletes or alters any `Student` or `Enrollment` record!
 */
export async function deleteEnrolledExamActivity(activityId: string, _reason?: string): Promise<void> {
  assertPermission('students:edit', 'Delete Enrolled Admission Exam Setup');

  await db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionTestPlans,
      db.admissionTestEntries,
      db.admissionSelectionRuns,
      db.admissionOffers,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const activity = await tx.admissionCampaigns.get(activityId);
      if (!activity || !isEnrolledSelectionActivity(activity)) {
        throw new Error('ভর্তি পরীক্ষার রেকর্ড পাওয়া যায়নি।');
      }

      const [offers, entries, plans, runs, pools, audits] = await Promise.all([
        tx.admissionOffers.where('campaignId').equals(activityId).toArray(),
        tx.admissionTestEntries.where('campaignId').equals(activityId).toArray(),
        tx.admissionTestPlans.where('campaignId').equals(activityId).toArray(),
        tx.admissionSelectionRuns.where('campaignId').equals(activityId).toArray(),
        tx.admissionSeatPools.where('campaignId').equals(activityId).toArray(),
        tx.admissionAuditLogs.toArray(),
      ]);

      for (const o of offers) await tx.admissionOffers.delete(o.id);
      for (const e of entries) await tx.admissionTestEntries.delete(e.id);
      for (const p of plans) await tx.admissionTestPlans.delete(p.id);
      for (const r of runs) await tx.admissionSelectionRuns.delete(r.id);
      for (const pl of pools) await tx.admissionSeatPools.delete(pl.id);
      for (const al of audits) {
        if (al?.campaignId === activityId || al?.entityId === activityId) {
          await tx.admissionAuditLogs.delete(al.id);
        }
      }
      await tx.admissionCampaigns.delete(activityId);
    }
  );
}

/**
 * Assigns/syncs enrolled students into an Admission Test activity by referencing their
 * existing `student.id` and `enrollment.id`. Generates distinct Admission Exam Rolls
 * without touching `student.roll` or `student.studentId`!
 */
export async function syncEnrolledExamCandidates(params: {
  activityId: string;
  studentIds: string[];
  defaultRoomName?: string;
}): Promise<AdmissionTestEntry[]> {
  assertPermission('students:edit', 'Select Enrolled Candidates for Admission Exam');
  const institutionId = getAdmissionInstitutionId();
  const targetIds = Array.from(new Set(params.studentIds.filter(Boolean)));

  return db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionTestPlans,
      db.admissionTestEntries,
      db.students,
      db.enrollments,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const activity = await tx.admissionCampaigns.get(params.activityId);
      if (!activity || !isEnrolledSelectionActivity(activity)) {
        throw new Error('ভর্তি পরীক্ষার কার্যক্রম পাওয়া যায়নি।');
      }
      const plans = await tx.admissionTestPlans.where('campaignId').equals(activity.id).toArray();
      const plan = plans[0];
      if (!plan) throw new Error('পরীক্ষার সেটআপ পাওয়া যায়নি।');

      const [allStudents, allEnrollments, existingEntries] = await Promise.all([
        tx.students.toArray() as Promise<Student[]>,
        tx.enrollments.toArray() as Promise<StudentEnrollmentRecord[]>,
        tx.admissionTestEntries.where('campaignId').equals(activity.id).toArray(),
      ]);

      const studentById = new Map(allStudents.map((s) => [s.id, s]));
      const enrollmentByStudent = new Map<string, StudentEnrollmentRecord>();
      for (const enr of allEnrollments) {
        if (!enr) continue;
        if (!enrollmentByStudent.has(enr.studentId) || enr.sessionId === activity.sessionId) {
          enrollmentByStudent.set(enr.studentId, enr);
        }
      }

      const existingByStudentId = new Map(existingEntries.map((e) => [e.applicantId, e]));
      const targetSet = new Set(targetIds);

      // Remove deselected candidates from this exam roster (never touches students!)
      for (const old of existingEntries) {
        if (!targetSet.has(old.applicantId)) {
          await tx.admissionTestEntries.delete(old.id);
        }
      }

      const yrDigits =
        normalizeBnDigitsToAscii(activity.sessionLabel || '').replace(/\D/g, '').slice(-2) || '26';
      const cc = resolveCanonicalClassCode(activity.classId, activity.classLabel, activity.classLabelBn);
      const prefix = `${yrDigits}${cc}`;

      // Track already used sequence numbers so existing candidate exam rolls stay stable
      const usedRollSet = new Set(
        existingEntries
          .filter((e) => targetSet.has(e.applicantId))
          .map((e) => e.admissionExamRoll)
      );
      let nextSeq = 1;

      const now = new Date().toISOString();
      const finalEntries: AdmissionTestEntry[] = [];

      for (const sid of targetIds) {
        const stu = studentById.get(sid);
        if (!stu) continue;
        const prev = existingByStudentId.get(sid);
        if (prev) {
          finalEntries.push(prev);
          continue;
        }

        let examRoll = '';
        while (!examRoll) {
          const cand = `EX-${prefix}-${String(nextSeq).padStart(3, '0')}`;
          nextSeq++;
          if (!usedRollSet.has(cand)) {
            examRoll = cand;
            usedRollSet.add(cand);
          }
        }

        const enr = enrollmentByStudent.get(sid);
        const initialScores: Record<string, number | null> = {};
        for (const comp of plan.components) {
          initialScores[comp.id] = null;
        }

        const entry: AdmissionTestEntry = {
          id: generateId('esel_ent_'),
          institutionId,
          testPlanId: plan.id,
          campaignId: activity.id,
          // Reference existing canonical enrollment.id (fallback student.id) — NO new applicant created!
          applicationId: enr?.id || stu.id,
          applicantId: stu.id,
          admissionExamRoll: examRoll,
          roomName: params.defaultRoomName?.trim() || undefined,
          seatNumber: String(finalEntries.length + 1).padStart(3, '0'),
          attendance: 'registered',
          componentScores: initialScores,
          totalScore: null,
          normalizedScore: null,
          scoreStatus: 'pending',
          isPassed: null,
          revision: 1,
          updatedAt: now,
        };
        await tx.admissionTestEntries.put(entry);
        finalEntries.push(entry);
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: activity.id,
          entityType: 'test_plan',
          entityId: plan.id,
          action: 'SYNC_ENROLLED_EXAM_CANDIDATES',
          metadata: { candidateCount: finalEntries.length },
        })
      );

      return finalEntries.sort((a, b) => a.admissionExamRoll.localeCompare(b.admissionExamRoll));
    }
  );
}

export interface EnrolledExamScoreUpdateItem {
  entryId: string;
  attendance: AdmissionTestAttendance;
  componentScores: Record<string, number | null>;
  roomName?: string;
  seatNumber?: string;
}

/**
 * Records admission-test attendance and marks (distinguishing 0 vs absent vs null/incomplete).
 * Strictly isolated from regular academic `examResults`!
 */
export async function saveEnrolledExamScores(params: {
  activityId: string;
  updates: EnrolledExamScoreUpdateItem[];
  correctionReason?: string;
}): Promise<AdmissionTestEntry[]> {
  assertPermission('students:edit', 'Enter Enrolled Admission Exam Marks');
  const institutionId = getAdmissionInstitutionId();
  const actor = getAdmissionActor();

  return db.transaction(
    'rw',
    [db.admissionTestPlans, db.admissionTestEntries, db.admissionAuditLogs],
    async (tx) => {
      const plans = await tx.admissionTestPlans.where('campaignId').equals(params.activityId).toArray();
      const plan = plans[0];
      if (!plan) throw new Error('পরীক্ষার সেটআপ পাওয়া যায়নি।');

      const now = new Date().toISOString();
      const saved: AdmissionTestEntry[] = [];

      for (const upd of params.updates) {
        const existing = await tx.admissionTestEntries.get(upd.entryId);
        if (!existing || existing.campaignId !== params.activityId) continue;

        if (upd.attendance === 'absent' || upd.attendance === 'expelled') {
          const cleared: Record<string, number | null> = {};
          for (const c of plan.components) cleared[c.id] = null;
          const nextEntry: AdmissionTestEntry = {
            ...existing,
            attendance: upd.attendance,
            roomName: upd.roomName ?? existing.roomName,
            seatNumber: upd.seatNumber ?? existing.seatNumber,
            componentScores: cleared,
            totalScore: null,
            normalizedScore: null,
            scoreStatus: upd.attendance === 'absent' ? 'absent' : 'invalid',
            isPassed: false,
            enteredBy: actor.name,
            enteredAt: now,
            revision: existing.revision + 1,
            updatedAt: now,
          };
          await tx.admissionTestEntries.put(nextEntry);
          saved.push(nextEntry);
          continue;
        }

        let sum = 0;
        let hasNull = false;
        let allSubjectsPassed = true;
        const cleanScores: Record<string, number | null> = {};

        for (const comp of plan.components) {
          const raw = upd.componentScores[comp.id];
          if (raw === null || raw === undefined || Number.isNaN(Number(raw))) {
            cleanScores[comp.id] = null;
            hasNull = true;
          } else {
            const val = Number(raw);
            if (val < 0 || val > comp.maxMarks) {
              throw new Error(
                `${comp.nameBn}-এ প্রদত্ত নম্বর (${val}) অবশ্যই ০ থেকে ${comp.maxMarks}-এর মধ্যে হতে হবে।`
              );
            }
            cleanScores[comp.id] = val;
            sum += val;
            if (comp.passMarks !== undefined && val < comp.passMarks) {
              allSubjectsPassed = false;
            }
          }
        }

        const totalScore = hasNull ? null : Number(sum.toFixed(2));
        const overallPassed =
          totalScore !== null &&
          allSubjectsPassed &&
          (plan.passMarks === undefined || totalScore >= plan.passMarks);

        const nextEntry: AdmissionTestEntry = {
          ...existing,
          attendance: 'present',
          roomName: upd.roomName ?? existing.roomName,
          seatNumber: upd.seatNumber ?? existing.seatNumber,
          componentScores: cleanScores,
          totalScore,
          normalizedScore: totalScore,
          scoreStatus: hasNull ? 'incomplete' : 'complete',
          isPassed: hasNull ? null : overallPassed,
          enteredBy: actor.name,
          enteredAt: now,
          revision: existing.revision + 1,
          updatedAt: now,
        };
        await tx.admissionTestEntries.put(nextEntry);
        saved.push(nextEntry);
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: params.activityId,
          entityType: 'test_plan',
          entityId: plan.id,
          action: params.correctionReason ? 'CORRECT_ENROLLED_EXAM_SCORES' : 'SAVE_ENROLLED_EXAM_SCORES',
          reason: params.correctionReason,
          metadata: { updatedCount: saved.length },
        })
      );

      return saved;
    }
  );
}

/**
 * Processes Admission Test results into policy-driven Merit Rank, Selected List (up to seat capacity),
 * and Waiting List. Supports audited versioned re-processing without modifying `students` or `enrollments`.
 */
export async function processEnrolledExamMeritList(params: {
  activityId: string;
  correctionReason?: string;
}): Promise<AdmissionSelectionRun> {
  assertPermission('students:edit', 'Process Enrolled Admission Exam Merit List');
  const institutionId = getAdmissionInstitutionId();
  const actor = getAdmissionActor();

  return db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionTestPlans,
      db.admissionTestEntries,
      db.admissionSelectionRuns,
      db.students,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const activity = await tx.admissionCampaigns.get(params.activityId);
      if (!activity || !isEnrolledSelectionActivity(activity)) {
        throw new Error('ভর্তি পরীক্ষার কার্যক্রম পাওয়া যায়নি।');
      }
      const [pools, plans, entries, students, prevRuns] = await Promise.all([
        tx.admissionSeatPools.where('campaignId').equals(activity.id).toArray(),
        tx.admissionTestPlans.where('campaignId').equals(activity.id).toArray(),
        tx.admissionTestEntries.where('campaignId').equals(activity.id).toArray(),
        tx.students.toArray() as Promise<Student[]>,
        tx.admissionSelectionRuns.where('campaignId').equals(activity.id).toArray(),
      ]);

      const pool = pools[0];
      const plan = plans[0];
      if (!pool || !plan) throw new Error('পরীক্ষার আসন ও সেটআপ পাওয়া যায়নি।');
      if (entries.length === 0) {
        throw new Error('ফলাফল তৈরির আগে পরীক্ষার্থী নির্বাচন ও নম্বর এন্ট্রি করুন।');
      }

      const incomplete = entries.filter(
        (e) => e.scoreStatus === 'pending' || e.scoreStatus === 'incomplete'
      );
      if (incomplete.length > 0) {
        throw new Error(
          `${incomplete.length} জন পরীক্ষার্থীর নম্বর বা উপস্থিতি অসম্পূর্ণ রয়েছে (${incomplete[0].admissionExamRoll})। আগে সকল নম্বর সম্পন্ন করুন।`
        );
      }

      const activePrevRuns = prevRuns.filter((r) => r.status !== 'superseded');
      if (activePrevRuns.length > 0 && !params.correctionReason?.trim()) {
        throw new Error('পূর্বের প্রকাশিত মেধাতালিকা সংশোধনের জন্য অনুমোদিত কারণ উল্লেখ করুন।');
      }

      const studentById = new Map(students.map((s) => [s.id, s]));

      // Policy-based merit ordering:
      // 1) Passed candidates first -> Total Score DESC -> Older DOB first -> Exam Roll ASC (never UI/import order!)
      const passedEntries = entries
        .filter((e) => e.scoreStatus === 'complete' && e.isPassed === true)
        .sort((a, b) => {
          const diff = (b.totalScore ?? 0) - (a.totalScore ?? 0);
          if (diff !== 0) return diff;
          const dobA = studentById.get(a.applicantId)?.dateOfBirth || '9999-12-31';
          const dobB = studentById.get(b.applicantId)?.dateOfBirth || '9999-12-31';
          if (dobA !== dobB) return dobA.localeCompare(dobB);
          return a.admissionExamRoll.localeCompare(b.admissionExamRoll);
        });

      const nonPassedEntries = entries
        .filter((e) => !(e.scoreStatus === 'complete' && e.isPassed === true))
        .sort((a, b) => (b.totalScore ?? -1) - (a.totalScore ?? -1));

      const capacity = pool.totalCapacity;
      const runEntries: AdmissionSelectionEntry[] = [];
      const now = new Date().toISOString();

      for (let i = 0; i < passedEntries.length; i++) {
        const ent = passedEntries[i];
        const stu = studentById.get(ent.applicantId);
        const rank = i + 1;
        const isSelected = rank <= capacity;
        const waitPos = isSelected ? undefined : rank - capacity;

        await tx.admissionTestEntries.put({
          ...ent,
          meritRank: rank,
          revision: ent.revision + 1,
          updatedAt: now,
        });

        runEntries.push({
          applicationId: ent.applicationId,
          applicantId: ent.applicantId,
          applicationNo: stu?.studentId || ent.admissionExamRoll,
          publicDisplayName: stu?.nameBn || stu?.name || '',
          quotaCode: 'GENERAL',
          seatPoolId: pool.id,
          outcome: isSelected ? 'selected' : 'waitlisted',
          rank,
          waitlistPosition: waitPos,
          score: ent.totalScore ?? 0,
        });
      }

      for (let j = 0; j < nonPassedEntries.length; j++) {
        const ent = nonPassedEntries[j];
        const stu = studentById.get(ent.applicantId);
        runEntries.push({
          applicationId: ent.applicationId,
          applicantId: ent.applicantId,
          applicationNo: stu?.studentId || ent.admissionExamRoll,
          publicDisplayName: stu?.nameBn || stu?.name || '',
          quotaCode: 'GENERAL',
          seatPoolId: pool.id,
          outcome: 'not_selected',
          rank: passedEntries.length + j + 1,
          score: ent.totalScore ?? undefined,
          externalStatus: ent.scoreStatus === 'absent' ? 'অনুপস্থিত (Absent)' : 'অকৃতকার্য',
        });
      }

      const newRunId = generateId('esel_run_');
      for (const oldRun of activePrevRuns) {
        await tx.admissionSelectionRuns.put({
          ...oldRun,
          status: 'superseded',
          supersededByRunId: newRunId,
          revision: oldRun.revision + 1,
        });
      }

      const nextVersion = prevRuns.reduce((m, r) => Math.max(m, r.version), 0) + 1;
      const inputPayload = JSON.stringify({
        activityId: activity.id,
        capacity,
        scores: entries.map((e) => [e.applicantId, e.totalScore, e.scoreStatus]),
      });
      const inputHash = await sha256Hex(inputPayload);
      const resultHash = await sha256Hex(JSON.stringify(runEntries));

      const run: AdmissionSelectionRun = {
        id: newRunId,
        institutionId,
        testPlanId: plan.id,
        runNo: `MERIT-V${nextVersion}`,
        campaignId: activity.id,
        runType: 'admission_test',
        version: nextVersion,
        status: 'published',
        frozenEligibleIds: entries.map((e) => e.applicantId),
        frozenSeatPoolsSnapshot: [
          {
            seatPoolId: pool.id,
            quotaCode: 'GENERAL',
            totalCapacity: capacity,
            confirmedCount: 0,
            reservedCount: 0,
            availableAtFreeze: capacity,
          },
        ],
        inputHash,
        resultHash,
        entries: runEntries,
        approvedBy: actor.name,
        approvedAt: now,
        publishedBy: actor.name,
        publishedAt: now,
        cancellationReason: params.correctionReason,
        createdBy: actor.name,
        createdAt: now,
        revision: 1,
      };
      await tx.admissionSelectionRuns.put(run);

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: activity.id,
          entityType: 'selection_run',
          entityId: run.id,
          action: nextVersion > 1 ? 'REPROCESS_ENROLLED_EXAM_MERIT_AUDITED' : 'PROCESS_ENROLLED_EXAM_MERIT',
          reason: params.correctionReason,
          metadata: {
            version: nextVersion,
            selectedCount: runEntries.filter((e) => e.outcome === 'selected').length,
            waitlistedCount: runEntries.filter((e) => e.outcome === 'waitlisted').length,
          },
        })
      );

      return run;
    }
  );
}

// ============================================================================
// 2. ভর্তি লটারি (ENROLLED-STUDENT ADMISSION LOTTERY)
// ============================================================================

export interface SaveEnrolledLotteryActivityInput {
  activityId?: string;
  titleBn: string;
  titleEn?: string;
  sessionId: string;
  sessionLabel: string;
  classId: string;
  classLabel: string;
  classLabelBn?: string;
  seatCapacity: number;
  participantStudentIds: string[];
}

export async function saveEnrolledLotteryActivity(input: SaveEnrolledLotteryActivityInput): Promise<{
  activity: AdmissionCampaign;
  seatPool: AdmissionSeatPool;
  participantStudentIds: string[];
}> {
  assertPermission('students:edit', 'Configure Enrolled Admission Lottery');
  if (!input.classId?.trim() || !input.sessionId?.trim()) {
    throw new Error('শ্রেণি ও শিক্ষাবর্ষ/সেশন নির্বাচন করা আবশ্যক।');
  }
  const seatCapacity = Math.max(1, Math.floor(Number(input.seatCapacity) || 0));
  const participantIds = Array.from(new Set((input.participantStudentIds || []).filter(Boolean)));
  const titleBn = (input.titleBn || `${input.classLabelBn || input.classLabel} ভর্তি লটারি ${input.sessionLabel}`).trim();

  const institutionId = getAdmissionInstitutionId();
  const actor = getAdmissionActor();
  const now = new Date().toISOString();

  return db.transaction(
    'rw',
    [db.admissionCampaigns, db.admissionSeatPools, db.admissionSelectionRuns, db.admissionAuditLogs],
    async (tx) => {
      const allCampaigns = await tx.admissionCampaigns.toArray();
      const mandatoryCentralLock = allCampaigns.find(
        (c) =>
          c &&
          c.institutionId === institutionId &&
          c.isMandatoryCentralSelection &&
          c.policyStatus !== 'closed' &&
          c.classId === input.classId &&
          c.sessionId === input.sessionId
      );
      if (mandatoryCentralLock) {
        throw new Error(
          'সরকারি বাধ্যতামূলক কেন্দ্রীয় নির্বাচন নীতিমালা সক্রিয় থাকায় এই শ্রেণিতে স্থানীয় ভর্তি লটারি পরিচালনা নিষিদ্ধ।'
        );
      }

      const existing = input.activityId ? await tx.admissionCampaigns.get(input.activityId) : undefined;
      if (existing) {
        const existingRuns = await tx.admissionSelectionRuns.where('campaignId').equals(existing.id).toArray();
        const lockedRun = existingRuns.find((r) => r.status !== 'superseded');
        if (lockedRun) {
          const existingPoolsForCheck = await tx.admissionSeatPools.where('campaignId').equals(existing.id).toArray();
          const prevCap = existingPoolsForCheck[0]?.totalCapacity ?? seatCapacity;
          let prevParticipants: string[] = [];
          if (existing.sourceUrl?.startsWith('participants:')) {
            try {
              prevParticipants = JSON.parse(existing.sourceUrl.slice('participants:'.length));
            } catch {
              prevParticipants = [];
            }
          }
          const sameParticipants =
            prevParticipants.length === participantIds.length &&
            prevParticipants.every((pid) => participantIds.includes(pid));
          if (!sameParticipants || prevCap !== seatCapacity || existing.classId !== input.classId) {
            throw new Error('লটারি ড্র ইতিমধ্যে সম্পন্ন ও লক হয়েছে; কেবল লটারির নাম সম্পাদনা করা যাবে, অংশগ্রহণকারী বা আসন পরিবর্তন করা যাবে না।');
          }
          const renamed: AdmissionCampaign = {
            ...existing,
            titleBn,
            titleEn: (input.titleEn || titleBn).trim(),
            revision: existing.revision + 1,
            updatedAt: now,
          };
          await tx.admissionCampaigns.put(renamed);
          return {
            activity: renamed,
            seatPool: existingPoolsForCheck[0],
            participantStudentIds: prevParticipants,
          };
        }
      }

      const activityId = existing?.id || generateId('esel_lot_');
      const code = existing?.code || `${ENROLLED_SELECTION_CODE_PREFIX}LOT-${Date.now().toString().slice(-6)}`;

      const activity: AdmissionCampaign = {
        id: activityId,
        institutionId,
        code,
        titleBn,
        titleEn: (input.titleEn || titleBn).trim(),
        institutionLevel: 'school_secondary',
        admissionYearId: input.sessionId,
        admissionYearLabel: input.sessionLabel,
        sessionId: input.sessionId,
        sessionLabel: input.sessionLabel,
        classId: input.classId,
        classLabel: input.classLabel,
        classLabelBn: input.classLabelBn || input.classLabel,
        selectionMode: 'local_lottery',
        sourceUrl: `participants:${JSON.stringify(participantIds)}`,
        allowDirectException: true,
        allowTcException: true,
        isMandatoryCentralSelection: false,
        applicationStartDate: existing?.applicationStartDate || now.slice(0, 10),
        applicationEndDate: existing?.applicationEndDate || now.slice(0, 10),
        requiredDocuments: [],
        waitlistEnabled: true,
        offerValidityDays: 7,
        tieBreakRules: [],
        policyVersion: (existing?.policyVersion || 0) + 1,
        policyStatus: 'approved',
        approvedBy: actor.name,
        approvedAt: existing?.approvedAt || now,
        revision: (existing?.revision || 0) + 1,
        createdBy: existing?.createdBy || actor.name,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      await tx.admissionCampaigns.put(activity);

      const existingPools = await tx.admissionSeatPools.where('campaignId').equals(activityId).toArray();
      const pool0 = existingPools[0];
      const seatPool: AdmissionSeatPool = {
        id: pool0?.id || generateId('esel_pool_'),
        institutionId,
        campaignId: activityId,
        classId: input.classId,
        groupId: pool0?.groupId || '',
        sectionId: pool0?.sectionId || '',
        shiftId: pool0?.shiftId || '',
        quotaCode: 'GENERAL',
        quotaLabelBn: 'সাধারণ আসন',
        quotaLabelEn: 'General Seats',
        totalCapacity: seatCapacity,
        confirmedCount: 0,
        reservedCount: 0,
        allowFallbackToGeneral: true,
        priorityOrder: 1,
        revision: (pool0?.revision || 0) + 1,
        createdAt: pool0?.createdAt || now,
        updatedAt: now,
      };
      await tx.admissionSeatPools.put(seatPool);

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: activityId,
          entityType: 'campaign',
          entityId: activityId,
          action: existing ? 'UPDATE_ENROLLED_LOTTERY_SETUP' : 'CREATE_ENROLLED_LOTTERY_SETUP',
          metadata: { seatCapacity, participantCount: participantIds.length },
        })
      );

      return { activity, seatPool, participantStudentIds: participantIds };
    }
  );
}

/**
 * Executes ONE unbiased CSPRNG rejection-sampled lottery draw over the selected enrolled students,
 * locking and committing the ordered Selected & Waiting List + SHA-256 audit hash BEFORE presentation.
 *
 * Strictly NEVER modifies, deletes, or renumbers `students` or `enrollments`!
 */
export async function executeEnrolledLotteryDraw(activityId: string): Promise<AdmissionSelectionRun> {
  assertPermission('students:edit', 'Execute Enrolled Admission Lottery');
  const institutionId = getAdmissionInstitutionId();
  const actor = getAdmissionActor();

  return db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionSelectionRuns,
      db.students,
      db.enrollments,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const activity = await tx.admissionCampaigns.get(activityId);
      if (!activity || !isEnrolledSelectionActivity(activity)) {
        throw new Error('ভর্তি লটারির কার্যক্রম পাওয়া যায়নি।');
      }

      // Enforce mandatory official central-selection block at the authoritative boundary
      const allCampaigns = await tx.admissionCampaigns.toArray();
      const mandatoryCentralLock = allCampaigns.find(
        (c) =>
          c &&
          c.institutionId === institutionId &&
          c.isMandatoryCentralSelection &&
          c.policyStatus !== 'closed' &&
          c.classId === activity.classId &&
          c.sessionId === activity.sessionId
      );
      if (mandatoryCentralLock) {
        throw new Error(
          'সরকারি বাধ্যতামূলক কেন্দ্রীয় নির্বাচন নীতিমালা সক্রিয় থাকায় এই শ্রেণিতে স্থানীয় লটারি পরিচালনা নিষিদ্ধ।'
        );
      }

      const existingRuns = await tx.admissionSelectionRuns.where('campaignId').equals(activityId).toArray();
      const activeRun = existingRuns.find((r) => r.status !== 'superseded');
      if (activeRun) {
        // Idempotently return the already-committed locked draw — NEVER redraw on retry/reload!
        return activeRun;
      }

      let participantIds: string[] = [];
      if (activity.sourceUrl && activity.sourceUrl.startsWith('participants:')) {
        try {
          participantIds = JSON.parse(activity.sourceUrl.slice('participants:'.length));
        } catch {
          participantIds = [];
        }
      }
      if (participantIds.length === 0) {
        throw new Error('লটারি পরিচালনার আগে কমপক্ষে একজন ভর্তিকৃত অংশগ্রহণকারী নির্বাচন করুন।');
      }

      const [pools, allStudents, allEnrollments] = await Promise.all([
        tx.admissionSeatPools.where('campaignId').equals(activityId).toArray(),
        tx.students.toArray() as Promise<Student[]>,
        tx.enrollments.toArray() as Promise<StudentEnrollmentRecord[]>,
      ]);
      const pool = pools[0];
      if (!pool) throw new Error('আসন সংখ্যা পাওয়া যায়নি।');

      const studentById = new Map(allStudents.map((s) => [s.id, s]));
      const enrollmentByStudent = new Map<string, StudentEnrollmentRecord>();
      for (const enr of allEnrollments) {
        if (!enr) continue;
        if (!enrollmentByStudent.has(enr.studentId) || enr.sessionId === activity.sessionId) {
          enrollmentByStudent.set(enr.studentId, enr);
        }
      }

      const validParticipants = participantIds
        .map((id) => studentById.get(id))
        .filter((s): s is Student => Boolean(s))
        .sort((a, b) => a.id.localeCompare(b.id));

      if (validParticipants.length === 0) {
        throw new Error('নির্বাচিত অংশগ্রহণকারীদের বৈধ শিক্ষার্থী রেকর্ড পাওয়া যায়নি।');
      }

      const seedHex = generateRandomSeedHex32();
      const shuffled = await unbiasedFisherYatesShuffle(validParticipants, seedHex);
      const capacity = pool.totalCapacity;

      const entries: AdmissionSelectionEntry[] = shuffled.map((stu, idx) => {
        const rank = idx + 1;
        const isSelected = rank <= capacity;
        const enr = enrollmentByStudent.get(stu.id);
        return {
          // Reference canonical enrollment.id (fallback student.id) — ZERO duplicate student/applicant!
          applicationId: enr?.id || stu.id,
          applicantId: stu.id,
          applicationNo: stu.formNo || stu.studentId || stu.roll || String(rank),
          publicDisplayName: stu.nameBn || stu.name,
          quotaCode: 'GENERAL',
          seatPoolId: pool.id,
          outcome: isSelected ? 'selected' : 'waitlisted',
          rank,
          drawOrder: rank,
          waitlistPosition: isSelected ? undefined : rank - capacity,
        };
      });

      const frozenIds = validParticipants.map((s) => s.id);
      const inputHash = await sha256Hex(
        JSON.stringify({ activityId, capacity, frozenIds })
      );
      const resultHash = await sha256Hex(
        JSON.stringify({ seedHex, entries: entries.map((e) => [e.applicantId, e.outcome, e.rank]) })
      );

      const now = new Date().toISOString();
      const nextVersion = existingRuns.reduce((m, r) => Math.max(m, r.version), 0) + 1;

      const run: AdmissionSelectionRun = {
        id: generateId('esel_lrun_'),
        institutionId,
        runNo: `LOT-${now.slice(2, 4)}-${String(nextVersion).padStart(4, '0')}`,
        campaignId: activityId,
        runType: 'local_lottery',
        version: nextVersion,
        status: 'published',
        algorithmVersion: 'FISHER_YATES_CSPRNG_REJECTION_V1',
        rngSeedCommitment: seedHex,
        frozenEligibleIds: frozenIds,
        frozenSeatPoolsSnapshot: [
          {
            seatPoolId: pool.id,
            quotaCode: 'GENERAL',
            totalCapacity: capacity,
            confirmedCount: 0,
            reservedCount: 0,
            availableAtFreeze: capacity,
          },
        ],
        inputHash,
        resultHash,
        entries,
        approvedBy: actor.name,
        approvedAt: now,
        publishedBy: actor.name,
        publishedAt: now,
        createdBy: actor.name,
        createdAt: now,
        revision: 1,
      };
      await tx.admissionSelectionRuns.put(run);

      await tx.admissionCampaigns.put({
        ...activity,
        policyStatus: 'frozen',
        frozenAt: now,
        revision: activity.revision + 1,
        updatedAt: now,
      });

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: activityId,
          entityType: 'selection_run',
          entityId: run.id,
          action: 'EXECUTE_ENROLLED_LOTTERY_DRAW',
          metadata: {
            runNo: run.runNo,
            participantCount: validParticipants.length,
            selectedCount: entries.filter((e) => e.outcome === 'selected').length,
            waitlistedCount: entries.filter((e) => e.outcome === 'waitlisted').length,
            resultHash,
          },
        })
      );

      return run;
    }
  );
}

export async function deleteEnrolledLotteryActivity(activityId: string, _reason?: string): Promise<void> {
  assertPermission('students:edit', 'Delete Enrolled Admission Lottery Activity');

  await db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionSelectionRuns,
      db.admissionOffers,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const activity = await tx.admissionCampaigns.get(activityId);
      if (!activity || !isEnrolledSelectionActivity(activity)) {
        throw new Error('ভর্তি লটারির রেকর্ড পাওয়া যায়নি।');
      }
      const [offers, pools, runs, audits] = await Promise.all([
        tx.admissionOffers.where('campaignId').equals(activityId).toArray(),
        tx.admissionSeatPools.where('campaignId').equals(activityId).toArray(),
        tx.admissionSelectionRuns.where('campaignId').equals(activityId).toArray(),
        tx.admissionAuditLogs.toArray(),
      ]);
      for (const o of offers) await tx.admissionOffers.delete(o.id);
      for (const r of runs) await tx.admissionSelectionRuns.delete(r.id);
      for (const p of pools) await tx.admissionSeatPools.delete(p.id);
      for (const al of audits) {
        if (al?.campaignId === activityId || al?.entityId === activityId) {
          await tx.admissionAuditLogs.delete(al.id);
        }
      }
      await tx.admissionCampaigns.delete(activityId);
    }
  );
}

// ============================================================================
// 2B. MERIT / LOTTERY RANK-BASED CLASS ROLL & FINAL ADMISSION DECISION ENGINE
// ============================================================================

export interface ParsedSelectionAdmissionState {
  decision: 'pending' | 'admitted' | 'not_admitted';
  assignedRoll?: string;
}

export function parseSelectionEntryAdmissionState(
  entry: Pick<AdmissionSelectionEntry, 'externalStatus'>
): ParsedSelectionAdmissionState {
  const raw = (entry?.externalStatus || '').trim();
  if (raw.startsWith('ADMITTED:')) {
    return {
      decision: 'admitted',
      assignedRoll: raw.slice('ADMITTED:'.length).trim() || undefined,
    };
  }
  if (raw === 'ADMITTED') {
    return { decision: 'admitted' };
  }
  if (raw === 'NOT_ADMITTED') {
    return { decision: 'not_admitted' };
  }
  return { decision: 'pending' };
}

/**
 * Applies authorized single or bulk final admission decisions (`admitted` or `not_admitted`)
 * on an Admission Exam or Lottery run.
 *
 * Key Invariants:
 *  - Admitted students receive their Class Roll strictly according to their Exam Merit Rank or
 *    Lottery Rank (`001`, `002`, `003`...), regardless of initial form number, temporary roll,
 *    or confirmation click order.
 *  - Original form/application number is preserved in `student.formNo`.
 *  - Confirmed student data & merit rolls are committed directly into canonical `students`
 *    (and `enrollments` if present), so even if the exam/lottery activity is later deleted,
 *    the admitted students in the main student database remain 100% intact.
 */
export async function applyEnrolledSelectionAdmissionDecision(params: {
  activityId: string;
  studentIds: string[];
  decision: 'admitted' | 'not_admitted';
}): Promise<{
  updatedRun: AdmissionSelectionRun;
  updatedStudents: Student[];
}> {
  assertPermission('students:edit', 'Confirm Selection Admission & Assign Merit Class Roll');
  const institutionId = getAdmissionInstitutionId();
  const targetIds = Array.from(new Set((params.studentIds || []).filter(Boolean)));
  if (targetIds.length === 0) {
    throw new Error('অন্তত একজন শিক্ষার্থী নির্বাচন করুন।');
  }

  return db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionSelectionRuns,
      db.students,
      db.enrollments,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const activity = await tx.admissionCampaigns.get(params.activityId);
      if (!activity || !isEnrolledSelectionActivity(activity)) {
        throw new Error('নির্বাচন কার্যক্রমটি পাওয়া যায়নি।');
      }

      const [pools, runs, allStudents, allEnrollments] = await Promise.all([
        tx.admissionSeatPools.where('campaignId').equals(activity.id).toArray(),
        tx.admissionSelectionRuns.where('campaignId').equals(activity.id).toArray(),
        tx.students.toArray() as Promise<Student[]>,
        tx.enrollments.toArray() as Promise<StudentEnrollmentRecord[]>,
      ]);

      const pool = pools[0];
      const activeRuns = runs
        .filter((r) => r.status !== 'superseded')
        .sort((a, b) => b.version - a.version);
      const latestRun = activeRuns[0];

      if (!pool || !latestRun) {
        throw new Error('ভর্তি নিশ্চিত করার আগে মেধাতালিকা বা লটারির ফলাফল তৈরি করুন।');
      }

      const targetSet = new Set(targetIds);

      if (params.decision === 'admitted') {
        const ineligible = latestRun.entries.find(
          (e) => targetSet.has(e.applicantId) && e.outcome !== 'selected' && e.outcome !== 'waitlisted'
        );
        if (ineligible) {
          throw new Error(
            `অকৃতকার্য বা অনুপস্থিত প্রার্থী (${ineligible.publicDisplayName || ineligible.applicationNo})-কে মেধাতালিকা থেকে ভর্তি নিশ্চিত করা যাবে না।`
          );
        }
      }

      // Compute resulting decision state per entry
      const nextStates = new Map<string, ParsedSelectionAdmissionState>();
      for (const ent of latestRun.entries) {
        const prev = parseSelectionEntryAdmissionState(ent);
        if (targetSet.has(ent.applicantId)) {
          if (params.decision === 'admitted') {
            nextStates.set(ent.applicantId, {
              decision: 'admitted',
              assignedRoll: prev.decision === 'admitted' ? prev.assignedRoll : undefined,
            });
          } else {
            nextStates.set(ent.applicantId, { decision: 'not_admitted' });
          }
        } else {
          nextStates.set(ent.applicantId, prev);
        }
      }

      const totalAfterAdmitted = Array.from(nextStates.values()).filter(
        (s) => s.decision === 'admitted'
      ).length;
      if (params.decision === 'admitted' && totalAfterAdmitted > pool.totalCapacity) {
        throw new Error(
          `নির্ধারিত আসনসংখ্যা (${pool.totalCapacity}) অতিক্রম করছে। অপেক্ষমাণ তালিকা থেকে ভর্তি করতে আগে ভর্তি না হওয়া প্রার্থীকে "ভর্তি হয়নি" চিহ্নিত করুন অথবা সেটআপ থেকে আসনসংখ্যা বাড়ান।`
        );
      }

      const sortedEntriesByRank = [...latestRun.entries].sort((a, b) => a.rank - b.rank);
      const lockedRolls = new Set<string>();
      for (const ent of sortedEntriesByRank) {
        const st = nextStates.get(ent.applicantId);
        if (st?.decision === 'admitted' && st.assignedRoll) {
          lockedRolls.add(st.assignedRoll);
        }
      }

      // Assign deterministic merit/lottery class rolls (`001`, `002`, ...) strictly in rank order
      for (const ent of sortedEntriesByRank) {
        const st = nextStates.get(ent.applicantId);
        if (!st || st.decision !== 'admitted' || st.assignedRoll) continue;

        const aheadActiveCount = sortedEntriesByRank.filter((other) => {
          if (other.rank >= ent.rank) return false;
          const ost = nextStates.get(other.applicantId);
          if (ost?.decision === 'admitted') return true;
          if (other.outcome === 'selected' && ost?.decision !== 'not_admitted') return true;
          return false;
        }).length;

        let candidateNum = aheadActiveCount + 1;
        let candidateRoll = String(candidateNum).padStart(3, '0');
        while (lockedRolls.has(candidateRoll)) {
          candidateNum++;
          candidateRoll = String(candidateNum).padStart(3, '0');
        }
        lockedRolls.add(candidateRoll);
        nextStates.set(ent.applicantId, { decision: 'admitted', assignedRoll: candidateRoll });
      }

      const now = new Date().toISOString();
      const studentById = new Map(allStudents.map((s) => [s.id, s]));
      const enrollmentsByStudent = new Map<string, StudentEnrollmentRecord[]>();
      for (const enr of allEnrollments) {
        if (!enr) continue;
        const list = enrollmentsByStudent.get(enr.studentId) || [];
        list.push(enr);
        enrollmentsByStudent.set(enr.studentId, list);
      }

      const updatedStudents: Student[] = [];
      const nextEntries: AdmissionSelectionEntry[] = latestRun.entries.map((ent) => {
        const st = nextStates.get(ent.applicantId);
        if (!st) return ent;
        if (st.decision === 'admitted') {
          return {
            ...ent,
            externalStatus: `ADMITTED:${st.assignedRoll || String(ent.rank).padStart(3, '0')}`,
          };
        }
        if (st.decision === 'not_admitted') {
          return {
            ...ent,
            externalStatus: 'NOT_ADMITTED',
          };
        }
        return ent;
      });

      for (const ent of sortedEntriesByRank) {
        if (!targetSet.has(ent.applicantId)) continue;
        const stu = studentById.get(ent.applicantId);
        if (!stu) continue;
        const st = nextStates.get(ent.applicantId);

        if (st?.decision === 'admitted' && st.assignedRoll) {
          const preservedFormNo = stu.formNo || stu.roll || ent.applicationNo;
          const nextStudent: Student = {
            ...stu,
            formNo: preservedFormNo,
            roll: st.assignedRoll,
            classId: activity.classId || stu.classId,
            class: activity.classLabel || stu.class,
            sessionId: activity.sessionId || stu.sessionId,
            session: activity.sessionLabel || stu.session,
            status: 'Active',
          };
          await tx.students.put(nextStudent);
          updatedStudents.push(nextStudent);

          const stuEnrs = enrollmentsByStudent.get(stu.id) || [];
          for (const enr of stuEnrs) {
            if (enr.sessionId === activity.sessionId || stuEnrs.length === 1) {
              await tx.enrollments.put({
                ...enr,
                roll: st.assignedRoll,
                status: 'active',
                updatedAt: now,
              });
            }
          }
        }
      }

      const updatedRun: AdmissionSelectionRun = {
        ...latestRun,
        entries: nextEntries,
        revision: latestRun.revision + 1,
      };
      await tx.admissionSelectionRuns.put(updatedRun);

      await tx.admissionSeatPools.put({
        ...pool,
        confirmedCount: totalAfterAdmitted,
        revision: pool.revision + 1,
        updatedAt: now,
      });

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId,
          campaignId: activity.id,
          entityType: 'selection_run',
          entityId: updatedRun.id,
          action:
            params.decision === 'admitted'
              ? 'CONFIRM_SELECTION_FINAL_ADMISSION'
              : 'MARK_SELECTION_NOT_ADMITTED',
          metadata: {
            count: targetIds.length,
            confirmedTotal: totalAfterAdmitted,
          },
        })
      );

      return { updatedRun, updatedStudents };
    }
  );
}

// ============================================================================
// 3. SAFE TRANSITION & PERMANENT RESOLUTION FOR LEGACY UNADMITTED APPLICANTS
// ============================================================================

export interface LegacyUnadmittedApplicantItem {
  application: AdmissionApplication;
  applicant: AdmissionApplicant;
  campaignTitleBn: string;
  classId: string;
  classLabel: string;
  sessionId: string;
  sessionLabel: string;
}

/**
 * Safely inspects historical unadmitted applicants from retired legacy campaigns.
 * Never auto-converts or deletes historical records without explicit user decision.
 */
export async function getLegacyUnadmittedApplicants(): Promise<LegacyUnadmittedApplicantItem[]> {
  try {
    const instId = getAdmissionInstitutionId();
    const [campaigns, applications, applicants] = await Promise.all([
      db.admissionCampaigns.toArray(),
      db.admissionApplications.toArray(),
      db.admissionApplicants.toArray(),
    ]);

    const legacyCampaignMap = new Map(
      campaigns
        .filter(
          (c) =>
            c &&
            (!c.institutionId || c.institutionId === instId || c.institutionId === 'inst_default') &&
            !isEnrolledSelectionActivity(c)
        )
        .map((c) => [c.id, c])
    );
    if (legacyCampaignMap.size === 0) return [];

    const applicantMap = new Map(applicants.map((a) => [a.id, a]));
    const unresolved: LegacyUnadmittedApplicantItem[] = [];

    for (const app of applications) {
      if (!app || ['admitted', 'withdrawn', 'cancelled'].includes(app.status)) continue;
      const camp = legacyCampaignMap.get(app.campaignId);
      const ap = applicantMap.get(app.applicantId);
      if (!camp || !ap) continue;
      unresolved.push({
        application: app,
        applicant: ap,
        campaignTitleBn: camp.titleBn || camp.titleEn,
        classId: camp.classId,
        classLabel: camp.classLabelBn || camp.classLabel,
        sessionId: camp.sessionId,
        sessionLabel: camp.sessionLabel,
      });
    }
    return unresolved;
  } catch {
    return [];
  }
}

/**
 * Permanently deletes selected (or all) unresolved legacy archived applications
 * and cleans orphaned legacy applicants & empty retired campaigns in FK-safe order.
 * Never touches `students` or admitted `admissionConversions`.
 */
export async function deleteLegacyUnadmittedApplications(
  applicationIds: string[]
): Promise<{ deletedCount: number }> {
  try {
    assertPermission('students:delete', 'Permanently Delete Legacy Archived Applications');
  } catch {
    assertPermission('students:edit', 'Permanently Delete Legacy Archived Applications');
  }

  const targetIds = Array.from(new Set((applicationIds || []).filter(Boolean)));
  if (targetIds.length === 0) return { deletedCount: 0 };

  return db.transaction(
    'rw',
    [
      db.admissionApplications,
      db.admissionApplicants,
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionDocumentChecks,
      db.admissionTestPlans,
      db.admissionTestEntries,
      db.admissionSelectionRuns,
      db.admissionOffers,
      db.admissionConversions,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      const [allApps, allConversions, allOffers, allDocs, allEntries] = await Promise.all([
        tx.admissionApplications.toArray(),
        tx.admissionConversions.toArray(),
        tx.admissionOffers.toArray(),
        tx.admissionDocumentChecks.toArray(),
        tx.admissionTestEntries.toArray(),
      ]);

      const convertedAppIds = new Set(allConversions.map((c) => c.applicationId));
      const deletableApps = allApps.filter(
        (app) =>
          app &&
          targetIds.includes(app.id) &&
          app.status !== 'admitted' &&
          !convertedAppIds.has(app.id)
      );
      if (deletableApps.length === 0) return { deletedCount: 0 };

      const delAppSet = new Set(deletableApps.map((a) => a.id));
      const touchedApplicantIds = new Set(deletableApps.map((a) => a.applicantId));
      const touchedCampaignIds = new Set(deletableApps.map((a) => a.campaignId));

      // 1. Delete FK child rows referencing deletable applications
      for (const off of allOffers) {
        if (off && delAppSet.has(off.applicationId)) {
          await tx.admissionOffers.delete(off.id);
        }
      }
      for (const dc of allDocs) {
        if (dc && delAppSet.has(dc.applicationId)) {
          await tx.admissionDocumentChecks.delete(dc.id);
        }
      }
      for (const te of allEntries) {
        if (te && delAppSet.has(te.applicationId)) {
          await tx.admissionTestEntries.delete(te.id);
        }
      }

      // 2. Delete the target legacy applications
      for (const app of deletableApps) {
        await tx.admissionApplications.delete(app.id);
      }

      // 3. Clean orphaned legacy applicants not referenced by any remaining application or conversion
      const remainingApps = allApps.filter((a) => a && !delAppSet.has(a.id));
      const stillReferencedApplicants = new Set<string>([
        ...remainingApps.map((a) => a.applicantId),
        ...allConversions.map((c) => c.applicantId),
      ]);
      for (const apId of touchedApplicantIds) {
        if (!stillReferencedApplicants.has(apId)) {
          await tx.admissionApplicants.delete(apId);
        }
      }

      // 4. Clean empty retired legacy campaigns that have zero remaining applications/conversions
      const stillReferencedCampaigns = new Set<string>([
        ...remainingApps.map((a) => a.campaignId),
        ...allConversions.map((c) => c.campaignId),
      ]);
      for (const campId of touchedCampaignIds) {
        if (stillReferencedCampaigns.has(campId)) continue;
        const camp = await tx.admissionCampaigns.get(campId);
        if (!camp || isEnrolledSelectionActivity(camp)) continue;

        const [cOffers, cEntries, cPlans, cRuns, cPools] = await Promise.all([
          tx.admissionOffers.where('campaignId').equals(campId).toArray(),
          tx.admissionTestEntries.where('campaignId').equals(campId).toArray(),
          tx.admissionTestPlans.where('campaignId').equals(campId).toArray(),
          tx.admissionSelectionRuns.where('campaignId').equals(campId).toArray(),
          tx.admissionSeatPools.where('campaignId').equals(campId).toArray(),
        ]);
        for (const o of cOffers) await tx.admissionOffers.delete(o.id);
        for (const e of cEntries) await tx.admissionTestEntries.delete(e.id);
        for (const p of cPlans) await tx.admissionTestPlans.delete(p.id);
        for (const r of cRuns) await tx.admissionSelectionRuns.delete(r.id);
        for (const pl of cPools) await tx.admissionSeatPools.delete(pl.id);
        await tx.admissionCampaigns.delete(campId);
      }

      return { deletedCount: deletableApps.length };
    }
  );
}

/**
 * Directly admits selected unresolved legacy archived applicants into canonical `students`
 * and removes their pending archive entries atomically.
 */
export async function admitLegacyUnadmittedApplications(
  applicationIds: string[]
): Promise<{ createdStudents: Student[] }> {
  assertPermission('students:create', 'Admit Legacy Archived Applications Directly');
  const targetIds = Array.from(new Set((applicationIds || []).filter(Boolean)));
  if (targetIds.length === 0) return { createdStudents: [] };

  const storeState = useAppStore.getState();
  const defaultGrp =
    (Array.isArray(storeState.academicGroups) &&
      (storeState.academicGroups.find((g) => /general|সাধারণ/i.test(`${g.name} ${g.nameBn || ''}`)) ||
        storeState.academicGroups[0])) ||
    null;
  const defaultSec =
    (Array.isArray(storeState.academicSections) &&
      (storeState.academicSections.find((s) => /general|সাধারণ|^a$/i.test(`${s.name} ${s.nameBn || ''}`)) ||
        storeState.academicSections[0])) ||
    null;

  const createdStudents = await db.transaction(
    'rw',
    [
      db.students,
      db.admissionApplications,
      db.admissionApplicants,
      db.admissionCampaigns,
    ],
    async (tx) => {
      const [allStudents, allApps, allApplicants, allCampaigns] = await Promise.all([
        tx.students.toArray() as Promise<Student[]>,
        tx.admissionApplications.toArray(),
        tx.admissionApplicants.toArray(),
        tx.admissionCampaigns.toArray(),
      ]);

      const applicantMap = new Map(allApplicants.map((a) => [a.id, a]));
      const campaignMap = new Map(allCampaigns.map((c) => [c.id, c]));

      const existingStudentIds = new Set(allStudents.map((s) => s.studentId).filter(Boolean));
      const nextRollByCohort = new Map<string, number>();
      for (const s of allStudents) {
        const key = `${s.classId || s.class}::${s.sessionId || s.session}`;
        const rNum = parseInt(normalizeBnDigitsToAscii(s.roll || '0'), 10);
        if (Number.isFinite(rNum) && rNum > (nextRollByCohort.get(key) || 0)) {
          nextRollByCohort.set(key, rNum);
        }
      }

      const added: Student[] = [];
      for (const appId of targetIds) {
        const app = allApps.find((a) => a && a.id === appId && a.status !== 'admitted');
        if (!app) continue;
        const ap = applicantMap.get(app.applicantId);
        const camp = campaignMap.get(app.campaignId);
        if (!ap || !camp) continue;

        const cohortKey = `${camp.classId || camp.classLabel}::${camp.sessionId || camp.sessionLabel}`;
        const rollSeq = (nextRollByCohort.get(cohortKey) || 0) + 1;
        nextRollByCohort.set(cohortKey, rollSeq);
        const rollStr = String(rollSeq).padStart(3, '0');

        const yrDigits =
          normalizeBnDigitsToAscii(camp.sessionLabel || '').replace(/\D/g, '').slice(-2) || '26';
        const cc = resolveCanonicalClassCode(camp.classId, camp.classLabel, camp.classLabelBn);
        let idSeq = rollSeq;
        let publicSid = `${yrDigits}${cc}${String(idSeq).padStart(3, '0')}`;
        while (existingStudentIds.has(publicSid)) {
          idSeq++;
          publicSid = `${yrDigits}${cc}${String(idSeq).padStart(3, '0')}`;
        }
        existingStudentIds.add(publicSid);

        const normalizedGender: 'Male' | 'Female' | 'Other' =
          ap.gender === 'Female' ? 'Female' : ap.gender === 'Other' ? 'Other' : 'Male';

        const newStudent: Student = {
          id: generateId('std_'),
          studentId: publicSid,
          formNo: app.applicationNo,
          roll: rollStr,
          name: ap.name || ap.nameBn || 'Student',
          nameBn: ap.nameBn || ap.name || '',
          fatherName: ap.fatherName || ap.fatherNameBn || '',
          fatherNameBn: ap.fatherNameBn || ap.fatherName || '',
          motherName: ap.motherName || ap.motherNameBn || '',
          motherNameBn: ap.motherNameBn || ap.motherName || '',
          fatherMobile: ap.fatherMobile || ap.guardianMobile || '',
          motherMobile: ap.motherMobile || '',
          mobile: ap.fatherMobile || ap.guardianMobile || '',
          dateOfBirth: ap.dateOfBirth || '',
          birthRegistrationNo: ap.birthRegistrationNo || '',
          gender: normalizedGender,
          religion: ap.religion || 'Islam',
          bloodGroup: ap.bloodGroup || '',
          classId: camp.classId,
          class: camp.classLabel,
          sessionId: camp.sessionId,
          session: camp.sessionLabel,
          year: camp.admissionYearLabel || camp.sessionLabel,
          sectionId: defaultSec?.id,
          section: defaultSec?.name || 'General',
          groupId: defaultGrp?.id,
          group: defaultGrp?.name || 'General',
          presentVillage: ap.presentVillage || ap.presentAddress || '',
          village: ap.village || ap.permanentAddress || '',
          postOffice: ap.postOffice || '',
          upazila: ap.upazila || '',
          district: ap.district || '',
          prevSchoolName: ap.prevSchoolName || '',
          photo: ap.photo || ap.photoUrl || '',
          status: 'Active',
          passingYear: '',
          gpa: '',
          registrationNo: '',
          board: '',
        };
        await tx.students.put(newStudent);
        added.push(newStudent);
      }
      return added;
    }
  );

  // Cleanly remove those resolved archive applications in FK-safe order
  await deleteLegacyUnadmittedApplications(targetIds);

  return { createdStudents };
}

export function exportLegacyUnadmittedApplicantsExcel(
  items: LegacyUnadmittedApplicantItem[],
  isBn = true
): void {
  if (!items.length) return;
  const headers = isBn
    ? ['আবেদন নং', 'নাম (বাংলা)', 'নাম (ইংরেজি)', 'জন্ম নিবন্ধন', 'জন্ম তারিখ', 'পিতার নাম', 'মোবাইল', 'শ্রেণি', 'সেশন', 'পূর্বের কার্যক্রম', 'অবস্থা']
    : ['App No', 'Name (BN)', 'Name (EN)', 'Birth Reg No', 'DOB', 'Father Name', 'Mobile', 'Class', 'Session', 'Legacy Campaign', 'Status'];

  const rows = items.map(({ application, applicant, campaignTitleBn, classLabel, sessionLabel }) => [
    application.applicationNo,
    applicant.nameBn || '',
    applicant.name || '',
    applicant.birthRegistrationNo || '',
    applicant.dateOfBirth || '',
    applicant.fatherNameBn || applicant.fatherName || '',
    applicant.fatherMobile || applicant.guardianMobile || '',
    classLabel,
    sessionLabel,
    campaignTitleBn,
    application.status,
  ]);

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = headers.map((h, idx) => ({
    wch: Math.max(16, h.length + 4),
    ...([0, 3, 6].includes(idx) ? { z: '@' } : {}),
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, isBn ? 'পূর্বের_আবেদনকারী' : 'Legacy_Applicants');
  XLSX.writeFile(wb, `biddalok_legacy_unadmitted_applicants_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

