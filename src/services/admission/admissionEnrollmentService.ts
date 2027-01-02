/**
 * Canonical Shared Approval, Seat Reservation, Waitlist Promotion & Final Enrollment Service
 * for Biddalok Universal Admission Studio (Phase 3).
 *
 * SINGLE CONVERGENCE POINT across all five selection routes:
 * - Direct Admission
 * - Transfer-in with TC
 * - Admission Test (Merit)
 * - Local Lottery (Office Mode / Live Draw Studio)
 * - Official / Central Selection Import
 *
 * Non-Negotiable Guarantees:
 * 1. `confirmedCount + reservedCount <= totalCapacity` enforced atomically via OCC on `admissionSeatPools`.
 * 2. Explicit field-level allowlist mapping (`buildCanonicalStudentFromApplicant`) — never blind object spread.
 * 3. Unique `applicationId` & `idempotencyKey` on `admissionConversions`; repeated finalization is idempotent.
 * 4. Unique `(studentId, sessionId)` on `enrollments`; zero duplicate Student masters.
 * 5. Durable read-back verification BEFORE syncing Zustand UI cache or returning success.
 */

import { canonicalDb as db, CanonicalDbClient } from '../../db/canonicalClient';
import { DatabaseProvider } from '../../db/DatabaseProvider';
import { useAppStore } from '../../store/useAppStore';
import { assertPermission } from '../../security/guard';
import { recordAuditEvent } from '../../security/auditLog';
import { nextAtomicSequence } from '../withdrawalService';
import { generateId, generateStudentId, formatRollRRR } from '../../utils/generateId';
import { findClass, findGroup, findSection, findSession, linkStudentIds } from '../../utils/academicRelations';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionConversion,
  AdmissionMutationResult,
  AdmissionOffer,
  AdmissionSeatPool,
  AdmissionSelectionMode,
  Student,
  StudentEnrollmentRecord,
} from '../../types';
import {
  buildAdmissionAuditLog,
  computeFreeSeats,
  getAdmissionActor,
  getAdmissionInstitutionId,
} from './admissionCoreService';

// ============================================================================
// 1. EXPLICIT ALLOWLIST MAPPER: APPLICANT -> CANONICAL STUDENT
// ============================================================================

export interface FinalPlacementInput {
  classId: string;
  sectionId?: string;
  groupId?: string;
  sessionId: string;
  admissionYearLabel?: string;
  roll?: string;
  customStudentId?: string;
}

export interface AuthorizedAdmissionFinanceInput {
  /** Actual amount collected in minor units (paisa/cents). 0 if waived or deferred */
  amountMinor: number;
  paymentMethod?: string;
  transactionNo?: string;
  waiverReason?: string;
  /** Optional double-entry ledger posting parameters (posted atomically ONLY when all valid) */
  ledgerPosting?: {
    periodId: string;
    feeHeadId: string;
    incomeAccountId: string;
    receivableAccountId: string;
    cashAccountId: string;
    date?: string;
  };
}

/**
 * Explicit allowlist mapping from verified AdmissionApplicant + approved placement -> Canonical Student.
 * NEVER spreads AdmissionApplication or raw form state blindly into Student.
 */
export function buildCanonicalStudentFromApplicant(params: {
  applicant: AdmissionApplicant;
  application: AdmissionApplication;
  placement: FinalPlacementInput;
  existingStudent?: Student | null;
  allStudents: Student[];
  /** Authoritative selection rank (Admission Test merit, Lottery order, or Official rank) for rank-ordered roll allocation */
  authoritativeSelectionRank?: number;
  financeSummary?: {
    amountMinor?: number;
    paymentMethod?: string;
    transactionNo?: string;
  };
}): Student {
  const { applicant, application, placement, existingStudent, allStudents, authoritativeSelectionRank, financeSummary } = params;
  const appState = useAppStore.getState();
  const classes = appState.academicClasses || [];
  const sections = appState.academicSections || [];
  const groups = appState.academicGroups || [];
  const sessions = appState.academicSessions || [];
  const years = appState.admissionYears || [];

  const clsObj = findClass(placement.classId, classes);
  const secObj = placement.sectionId ? findSection(placement.sectionId, sections) : undefined;
  const grpObj = placement.groupId ? findGroup(placement.groupId, groups) : undefined;
  const sesObj = findSession(placement.sessionId, sessions);
  const yrObj = years.find((y) => y.id === application.admissionYearId);

  const className = clsObj?.name || placement.classId;
  const sectionName = secObj?.name || '';
  const groupName = grpObj?.name || '';
  const sessionName = sesObj?.name || placement.sessionId;
  const yearLabel = placement.admissionYearLabel || yrObj?.year || sessionName;

  // Format strictly 3-digit class roll (`001`–`999`), completely separate from applicationNo & admissionExamRoll.
  // When an authoritative selection rank exists (merit / lottery / official), allocate by rank rather than confirmation click order,
  // while strictly preserving all pre-existing occupied rolls.
  const normalizedRoll = placement.roll
    ? formatRollRRR(placement.roll)
    : (() => {
        const sameCohort = allStudents.filter(
          (s) =>
            (s.status || 'active') === 'active' &&
            (s.classId === placement.classId || s.class === className) &&
            (s.sessionId === placement.sessionId || s.session === sessionName) &&
            ((s.sectionId || '') === (placement.sectionId || ''))
        );
        const occupiedRolls = new Set(
          sameCohort
            .map((s) => parseInt(String(s.roll || '0').replace(/\D/g, ''), 10))
            .filter((n) => Number.isFinite(n) && n > 0)
        );
        if (authoritativeSelectionRank && authoritativeSelectionRank >= 1 && authoritativeSelectionRank <= 999) {
          let candidate = authoritativeSelectionRank;
          while (occupiedRolls.has(candidate) && candidate < 999) {
            candidate++;
          }
          if (!occupiedRolls.has(candidate)) {
            return formatRollRRR(String(candidate));
          }
        }
        let nextRoll = 1;
        while (occupiedRolls.has(nextRoll) && nextRoll < 999) {
          nextRoll++;
        }
        return formatRollRRR(String(nextRoll));
      })();

  // Canonical Student.id (internal PK) and Student.studentId (<= 7 ASCII digits)
  const internalStudentId = existingStudent?.id || generateId('std_');
  const cleanCustomSid = (placement.customStudentId || '').replace(/[^0-9]/g, '').slice(0, 7);
  const publicStudentId =
    existingStudent?.studentId ||
    cleanCustomSid ||
    generateStudentId(className, allStudents, {
      year: yearLabel,
      session: sessionName,
      roll: normalizedRoll,
      academicClasses: classes,
    }).slice(0, 7);

  const admissionPaymentMajor =
    financeSummary && typeof financeSummary.amountMinor === 'number' && financeSummary.amountMinor > 0
      ? String(Math.round(financeSummary.amountMinor / 100))
      : existingStudent?.admissionPayment || '';

  const draftStudent: Student = {
    ...(existingStudent || ({} as Student)),
    id: internalStudentId,
    studentId: publicStudentId,
    formNo: application.applicationNo,
    applicationDate: application.applicationDate,
    year: yearLabel,
    session: sessionName,
    sessionId: sesObj?.id || placement.sessionId,
    class: className,
    classId: clsObj?.id || placement.classId,
    section: sectionName,
    sectionId: secObj?.id || placement.sectionId || undefined,
    group: groupName,
    groupId: grpObj?.id || placement.groupId || undefined,
    roll: normalizedRoll,
    status: 'active',

    // Identity (explicit allowlist)
    name: applicant.name || existingStudent?.name || '',
    nameBn: applicant.nameBn || existingStudent?.nameBn || '',
    birthRegistrationNo: applicant.birthRegistrationNo || existingStudent?.birthRegistrationNo || '',
    dateOfBirth: applicant.dateOfBirth || existingStudent?.dateOfBirth || '',
    gender: (applicant.gender || existingStudent?.gender || '') as any,
    genderId: applicant.genderId || existingStudent?.genderId,
    religion: applicant.religion || existingStudent?.religion || '',
    religionId: applicant.religionId || existingStudent?.religionId,
    nationality: applicant.nationality || existingStudent?.nationality || '',
    nationalityId: applicant.nationalityId || existingStudent?.nationalityId,
    bloodGroup: applicant.bloodGroup ?? existingStudent?.bloodGroup ?? '',
    bloodGroupId: applicant.bloodGroupId || existingStudent?.bloodGroupId,
    disability: applicant.disability || existingStudent?.disability || '',
    disabilityId: applicant.disabilityId || existingStudent?.disabilityId,
    maritalStatus: applicant.maritalStatus || existingStudent?.maritalStatus || '',
    maritalStatusId: applicant.maritalStatusId || existingStudent?.maritalStatusId,

    // Permanent address (explicit allowlist)
    divisionId: applicant.divisionId || existingStudent?.divisionId,
    division: applicant.division || existingStudent?.division || '',
    divisionBn: applicant.divisionBn || existingStudent?.divisionBn || '',
    districtId: applicant.districtId || existingStudent?.districtId,
    district: applicant.district || existingStudent?.district || '',
    districtBn: applicant.districtBn || existingStudent?.districtBn || '',
    upazilaId: applicant.upazilaId || existingStudent?.upazilaId,
    upazila: applicant.upazila || existingStudent?.upazila || '',
    upazilaBn: applicant.upazilaBn || existingStudent?.upazilaBn || '',
    unionId: applicant.unionId || existingStudent?.unionId,
    union: applicant.union || existingStudent?.union || '',
    unionBn: applicant.unionBn || existingStudent?.unionBn || '',
    postOffice: applicant.postOffice || existingStudent?.postOffice || '',
    postOfficeBn: applicant.postOfficeBn || existingStudent?.postOfficeBn || '',
    postCode: applicant.postCode || existingStudent?.postCode || '',
    village: applicant.village || existingStudent?.village || '',
    villageBn: applicant.villageBn || existingStudent?.villageBn || '',
    para: applicant.para || existingStudent?.para || '',
    paraId: applicant.paraId || existingStudent?.paraId,
    houseNo: applicant.houseNo || existingStudent?.houseNo || '',
    houseNameId: applicant.houseNameId || existingStudent?.houseNameId,
    permanentAddress: applicant.permanentAddress || existingStudent?.permanentAddress,

    // Present address
    isAddressSame: applicant.isAddressSame ?? existingStudent?.isAddressSame ?? false,
    presentDivisionId: applicant.presentDivisionId || existingStudent?.presentDivisionId,
    presentDivision: applicant.presentDivision || existingStudent?.presentDivision || '',
    presentDistrictId: applicant.presentDistrictId || existingStudent?.presentDistrictId,
    presentDistrict: applicant.presentDistrict || existingStudent?.presentDistrict || '',
    presentUpazilaId: applicant.presentUpazilaId || existingStudent?.presentUpazilaId,
    presentUpazila: applicant.presentUpazila || existingStudent?.presentUpazila || '',
    presentUnionId: applicant.presentUnionId || existingStudent?.presentUnionId,
    presentUnion: applicant.presentUnion || existingStudent?.presentUnion || '',
    presentPostOffice: applicant.presentPostOffice || existingStudent?.presentPostOffice || '',
    presentVillage: applicant.presentVillage || existingStudent?.presentVillage || '',
    presentPara: applicant.presentPara || existingStudent?.presentPara || '',
    presentHouseNo: applicant.presentHouseNo || existingStudent?.presentHouseNo || '',
    presentAddress: applicant.presentAddress || existingStudent?.presentAddress,

    // Parents & Guardian
    fatherName: applicant.fatherName || existingStudent?.fatherName || '',
    fatherNameBn: applicant.fatherNameBn || existingStudent?.fatherNameBn || '',
    fatherNid: applicant.fatherNid || existingStudent?.fatherNid || '',
    fatherDob: applicant.fatherDob || existingStudent?.fatherDob || '',
    fatherMobile: applicant.fatherMobile || existingStudent?.fatherMobile || '',
    fatherProfession: applicant.fatherProfession || existingStudent?.fatherProfession || '',
    fatherProfessionId: applicant.fatherProfessionId || existingStudent?.fatherProfessionId,
    fatherIncome: applicant.fatherIncome || existingStudent?.fatherIncome || '',
    fatherNidStatus: applicant.fatherNidStatus || existingStudent?.fatherNidStatus,
    fatherNidUnavailableReason: (applicant.fatherNidUnavailableReason || existingStudent?.fatherNidUnavailableReason) as any,
    fatherBirthRegistrationNo: applicant.fatherBirthRegistrationNo || existingStudent?.fatherBirthRegistrationNo,
    fatherDeathRegistrationNo: applicant.fatherDeathRegistrationNo || existingStudent?.fatherDeathRegistrationNo,

    motherName: applicant.motherName || existingStudent?.motherName || '',
    motherNameBn: applicant.motherNameBn || existingStudent?.motherNameBn || '',
    motherNid: applicant.motherNid || existingStudent?.motherNid || '',
    motherDob: applicant.motherDob || existingStudent?.motherDob || '',
    motherMobile: applicant.motherMobile || existingStudent?.motherMobile || '',
    motherProfession: applicant.motherProfession || existingStudent?.motherProfession || '',
    motherProfessionId: applicant.motherProfessionId || existingStudent?.motherProfessionId,
    motherIncome: applicant.motherIncome || existingStudent?.motherIncome || '',
    motherNidStatus: applicant.motherNidStatus || existingStudent?.motherNidStatus,
    motherNidUnavailableReason: (applicant.motherNidUnavailableReason || existingStudent?.motherNidUnavailableReason) as any,
    motherBirthRegistrationNo: applicant.motherBirthRegistrationNo || existingStudent?.motherBirthRegistrationNo,
    motherDeathRegistrationNo: applicant.motherDeathRegistrationNo || existingStudent?.motherDeathRegistrationNo,

    parentsStatus: applicant.parentsStatus || existingStudent?.parentsStatus || '',
    guardianName: applicant.guardianName || existingStudent?.guardianName || '',
    guardianNameEn: applicant.guardianNameEn || existingStudent?.guardianNameEn || '',
    guardianRelation: applicant.guardianRelation || existingStudent?.guardianRelation || '',
    guardianRelationId: applicant.guardianRelationId || existingStudent?.guardianRelationId,
    guardianNid: applicant.guardianNid || existingStudent?.guardianNid || '',
    guardianDob: applicant.guardianDob || existingStudent?.guardianDob || '',
    guardianMobile: applicant.guardianMobile || existingStudent?.guardianMobile || '',
    guardianProfession: applicant.guardianProfession || existingStudent?.guardianProfession || '',
    guardianProfessionId: applicant.guardianProfessionId || existingStudent?.guardianProfessionId,

    // Previous education & TC
    prevSchoolId: applicant.prevSchoolId || existingStudent?.prevSchoolId,
    prevSchoolName: applicant.prevSchoolName || existingStudent?.prevSchoolName || '',
    prevClass: applicant.prevClass || existingStudent?.prevClass || '',
    prevBoardId: applicant.prevBoardId || existingStudent?.prevBoardId,
    board: applicant.prevBoard || existingStudent?.board || '',
    passingYear: applicant.prevPassingYear || existingStudent?.passingYear || '',
    gpa: applicant.prevGpa || existingStudent?.gpa || '',
    registrationNo: applicant.prevRegistrationNo || existingStudent?.registrationNo || '',
    prevTcNo: applicant.prevTcNo || existingStudent?.prevTcNo || '',

    // Safe inert media/document refs (reused, never duplicated)
    photo: applicant.photo || applicant.photoUrl || existingStudent?.photo || '',
    documentBirthCertificate: applicant.documentBirthCertificate || existingStudent?.documentBirthCertificate,
    documentFatherNid: applicant.documentFatherNid || existingStudent?.documentFatherNid,
    documentMotherNid: applicant.documentMotherNid || existingStudent?.documentMotherNid,
    documentRegistrationCard: applicant.documentRegistrationCard || existingStudent?.documentRegistrationCard,
    documentTc: applicant.documentTc || existingStudent?.documentTc,

    // Finance projection
    admissionPayment: admissionPaymentMajor,
    paymentMethod: financeSummary?.paymentMethod || existingStudent?.paymentMethod || '',
    transactionNo: financeSummary?.transactionNo || existingStudent?.transactionNo || '',
  };

  return linkStudentIds(draftStudent, {
    classes,
    sections,
    groups,
    sessions,
    genders: appState.masterGenders || [],
    religions: appState.masterReligions || [],
    bloodGroups: appState.masterBloodGroups || [],
    nationalities: appState.masterNationalities || [],
    maritalStatuses: appState.masterMaritalStatuses || [],
    disabilities: appState.masterDisabilities || [],
    professions: appState.masterProfessions || [],
    relations: appState.masterRelations || [],
    institutions: appState.masterInstitutions || [],
    boards: appState.masterBoards || [],
    facilities: appState.masterFacilities || [],
    paras: appState.masterParas || [],
    houseNames: appState.masterHouseNames || [],
    locations: appState.learnedLocations || [],
  });
}

// ============================================================================
// 2. OFFER ISSUANCE, SEAT RESERVATION, ACCEPTANCE, RELEASE & WAITLIST PROMOTION
// ============================================================================

export interface IssueOfferInput {
  applicationId: string;
  seatPoolId?: string;
  selectionRunId?: string;
  offerType?: AdmissionOffer['offerType'];
  validityDays?: number;
  idempotencyKey?: string;
  reason?: string;
}

/**
 * Atomically reserves a seat (`reservedCount += 1`) and issues an expiring AdmissionOffer.
 * Enforces `confirmedCount + reservedCount <= totalCapacity` via OCC on the shared `admissionSeatPools` row.
 */
export async function issueAdmissionOffer(
  input: IssueOfferInput
): Promise<AdmissionMutationResult<{ offer: AdmissionOffer; seatPool: AdmissionSeatPool; application: AdmissionApplication }>> {
  assertPermission('admission:approve_results', 'Issue Admission Offer');

  const actor = getAdmissionActor();
  const institutionId = getAdmissionInstitutionId();
  const idempotencyKey = (input.idempotencyKey || `offer_${input.applicationId}_${input.selectionRunId || 'manual'}`).trim();

  // Check idempotent replay before allocating a sequence number
  const existingReplay = await db.admissionOffers.where('idempotencyKey').equals(idempotencyKey).first();
  if (existingReplay && ['offered', 'accepted', 'admitted'].includes(existingReplay.status)) {
    const [pool, app] = await Promise.all([
      db.admissionSeatPools.get(existingReplay.seatPoolId),
      db.admissionApplications.get(existingReplay.applicationId),
    ]);
    if (pool && app) {
      return {
        success: true,
        data: { offer: existingReplay, seatPool: pool, application: app },
        entityId: existingReplay.id,
        revision: existingReplay.revision,
        replayed: true,
      };
    }
  }

  const year = new Date().getFullYear().toString();
  const seq = await nextAtomicSequence(`adm_offer_${institutionId}_${year}`, 'OFR', year);
  const offerNo = `OFR-${year.slice(-2)}-${String(seq).padStart(4, '0')}`;

  const committed = await db.transaction(
    'rw',
    [
      db.admissionCampaigns,
      db.admissionSeatPools,
      db.admissionApplications,
      db.admissionOffers,
      db.admissionAuditLogs,
    ],
    async (tx) => {
      // Re-check idempotency inside the transaction
      const txReplay = await tx.admissionOffers.where('idempotencyKey').equals(idempotencyKey).first();
      if (txReplay && ['offered', 'accepted', 'admitted'].includes(txReplay.status)) {
        const pool = (await tx.admissionSeatPools.get(txReplay.seatPoolId))!;
        const app = (await tx.admissionApplications.get(txReplay.applicationId))!;
        return { offer: txReplay, seatPool: pool, application: app, replayed: true };
      }

      const app = await tx.admissionApplications.get(input.applicationId);
      if (!app) throw new Error(`Application not found: ${input.applicationId}`);
      if (app.status === 'admitted') {
        throw new Error(`আবেদন ${app.applicationNo} ইতিমধ্যে চূড়ান্তভাবে ভর্তিকৃত।`);
      }
      if (['draft', 'submitted', 'under_review', 'needs_correction', 'ineligible', 'withdrawn', 'cancelled'].includes(app.status)) {
        throw new Error(`অবস্থা "${app.status}" থেকে ভর্তি অফার ইস্যু করা যাবে না। আগে যাচাই ও নির্বাচন সম্পন্ন করুন।`);
      }

      // Check existing active offer on this application
      const activeOffers = (await tx.admissionOffers.where('applicationId').equals(app.id).toArray()).filter(
        (o) => o.status === 'offered' || o.status === 'accepted'
      );
      if (activeOffers.length > 0) {
        throw new Error(`আবেদন ${app.applicationNo}-এর জন্য ইতিমধ্যে একটি সক্রিয় অফার (${activeOffers[0].offerNo}) রয়েছে।`);
      }

      const campaign = await tx.admissionCampaigns.get(app.campaignId);
      if (!campaign) throw new Error(`Campaign not found: ${app.campaignId}`);

      // Policy route guardrails
      if (app.assignedRoute === 'tc_transfer' && app.tcVerificationStatus !== 'verified') {
        throw new Error('টিসি (TC) যাচাই সম্পন্ন না হওয়া পর্যন্ত টিসি ভর্তির অফার অনুমোদন করা যাবে না।');
      }
      if (
        app.status === 'eligible' &&
        app.assignedRoute !== 'direct' &&
        app.assignedRoute !== 'tc_transfer'
      ) {
        throw new Error(
          `এই কার্যক্রমে "${app.assignedRoute}" নির্বাচন ফলাফল অনুমোদনের আগে সরাসরি অফার দেওয়া যাবে না।`
        );
      }

      const targetPoolId = input.seatPoolId || app.seatPoolId;
      let pool = targetPoolId ? await tx.admissionSeatPools.get(targetPoolId) : undefined;
      if (!pool) {
        const pools = await tx.admissionSeatPools.where('campaignId').equals(campaign.id).toArray();
        pool = pools.find((p) => p.quotaCode === app.quotaCode) || pools[0];
      }
      if (!pool) {
        throw new Error(`No seat pool configured for campaign ${campaign.code}.`);
      }

      // CRITICAL CONCURRENCY-SAFE CAPACITY INVARIANT:
      // confirmed admissions + active reservations <= authorized capacity
      const freeSeats = computeFreeSeats(pool);
      if (freeSeats < 1) {
        throw new Error(
          `CAPACITY_EXHAUSTED: আসন পূর্ণ (${pool.quotaLabelBn}: মোট ${pool.totalCapacity}, ভর্তি ${pool.confirmedCount}, সংরক্ষিত ${pool.reservedCount}, খালি ০)।`
        );
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const validityDays = Math.max(1, Number(input.validityDays ?? campaign.offerValidityDays ?? 7));
      const expiresAt = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000).toISOString();

      const updatedPool: AdmissionSeatPool = {
        ...pool,
        reservedCount: pool.reservedCount + 1,
        revision: pool.revision + 1,
        updatedAt: nowIso,
      };

      const offerId = generateId('admofr_');
      const offer: AdmissionOffer = {
        id: offerId,
        institutionId: app.institutionId,
        offerNo,
        campaignId: campaign.id,
        seatPoolId: pool.id,
        applicationId: app.id,
        applicantId: app.applicantId,
        selectionRunId: input.selectionRunId,
        quotaCode: pool.quotaCode,
        classId: pool.classId,
        groupId: app.groupId || pool.groupId || undefined,
        sectionId: app.sectionId || pool.sectionId || undefined,
        shiftId: app.shiftId || pool.shiftId || undefined,
        offerType:
          input.offerType ||
          (app.assignedRoute === 'direct'
            ? 'direct_approval'
            : app.assignedRoute === 'tc_transfer'
              ? 'tc_approval'
              : app.assignedRoute === 'official_import'
                ? 'official_import'
                : 'primary'),
        status: 'offered',
        issuedAt: nowIso,
        expiresAt,
        approvedBy: actor.name,
        idempotencyKey,
        revision: 1,
        updatedAt: nowIso,
      };

      const updatedApp: AdmissionApplication = {
        ...app,
        seatPoolId: pool.id,
        status: 'offered',
        activeOfferId: offerId,
        revision: app.revision + 1,
        updatedAt: nowIso,
      };

      await tx.admissionSeatPools.put(updatedPool);
      await tx.admissionOffers.add(offer);
      await tx.admissionApplications.put(updatedApp);
      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: app.institutionId,
          campaignId: campaign.id,
          applicationId: app.id,
          entityType: 'offer',
          entityId: offerId,
          action: 'ISSUE_OFFER',
          fromStatus: app.status,
          toStatus: 'offered',
          reason: input.reason,
          metadata: {
            offerNo,
            seatPoolId: pool.id,
            remainingFreeSeats: computeFreeSeats(updatedPool),
          },
        })
      );

      return { offer, seatPool: updatedPool, application: updatedApp, replayed: false };
    }
  );

  return {
    success: true,
    data: {
      offer: committed.offer,
      seatPool: committed.seatPool,
      application: committed.application,
    },
    entityId: committed.offer.id,
    revision: committed.offer.revision,
    replayed: committed.replayed,
  };
}

export async function acceptAdmissionOffer(
  offerId: string,
  expectedRevision?: number
): Promise<AdmissionMutationResult<AdmissionOffer>> {
  assertPermission('admission:approve_results', 'Accept Admission Offer');

  const updated = await db.transaction(
    'rw',
    [db.admissionOffers, db.admissionApplications, db.admissionAuditLogs],
    async (tx) => {
      const offer = await tx.admissionOffers.get(offerId);
      if (!offer) throw new Error(`Offer not found: ${offerId}`);
      if (expectedRevision !== undefined && offer.revision !== expectedRevision) {
        throw new Error(`CONFLICT: Offer revision mismatch.`);
      }
      if (offer.status === 'accepted') return offer;
      if (offer.status !== 'offered') {
        throw new Error(`অফারটি বর্তমান অবস্থা "${offer.status}" থেকে গ্রহণ করা যাবে না।`);
      }
      if (offer.expiresAt && new Date(offer.expiresAt).getTime() < Date.now()) {
        throw new Error('অফারটির মেয়াদ উত্তীর্ণ হয়ে গেছে; মেয়াদোত্তীর্ণ অফার গ্রহণ করা যাবে না।');
      }

      const now = new Date().toISOString();
      const nextOffer: AdmissionOffer = {
        ...offer,
        status: 'accepted',
        acceptedAt: now,
        revision: offer.revision + 1,
        updatedAt: now,
      };
      await tx.admissionOffers.put(nextOffer);

      const app = await tx.admissionApplications.get(offer.applicationId);
      if (app && app.status === 'offered') {
        await tx.admissionApplications.put({
          ...app,
          status: 'accepted',
          revision: app.revision + 1,
          updatedAt: now,
        });
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: offer.institutionId,
          campaignId: offer.campaignId,
          applicationId: offer.applicationId,
          entityType: 'offer',
          entityId: offer.id,
          action: 'ACCEPT_OFFER',
          fromStatus: 'offered',
          toStatus: 'accepted',
        })
      );

      return nextOffer;
    }
  );

  return {
    success: true,
    data: updated,
    entityId: updated.id,
    revision: updated.revision,
  };
}

export async function releaseOrCancelOffer(
  offerId: string,
  outcome: 'expired' | 'declined' | 'cancelled',
  reason: string
): Promise<AdmissionMutationResult<{ offer: AdmissionOffer; seatPool: AdmissionSeatPool }>> {
  assertPermission('admission:approve_results', `Release Offer (${outcome})`);

  const committed = await db.transaction(
    'rw',
    [db.admissionOffers, db.admissionSeatPools, db.admissionApplications, db.admissionAuditLogs],
    async (tx) => {
      const offer = await tx.admissionOffers.get(offerId);
      if (!offer) throw new Error(`Offer not found: ${offerId}`);

      const pool = await tx.admissionSeatPools.get(offer.seatPoolId);
      if (!pool) throw new Error(`Seat pool not found: ${offer.seatPoolId}`);

      // Idempotent if already released
      if (['expired', 'declined', 'cancelled'].includes(offer.status)) {
        return { offer, seatPool: pool, replayed: true };
      }
      if (offer.status === 'admitted') {
        throw new Error(
          'ইতিমধ্যে চূড়ান্ত ভর্তিকৃত অফার সরাসরি বাতিল করা যাবে না; আনুষ্ঠানিক ভর্তি বাতিল/টিসি প্রক্রিয়া অনুসরণ করুন।'
        );
      }

      const now = new Date().toISOString();
      const updatedPool: AdmissionSeatPool = {
        ...pool,
        reservedCount: Math.max(0, pool.reservedCount - 1),
        revision: pool.revision + 1,
        updatedAt: now,
      };
      const updatedOffer: AdmissionOffer = {
        ...offer,
        status: outcome,
        releasedAt: now,
        releaseReason: reason.trim() || outcome,
        revision: offer.revision + 1,
        updatedAt: now,
      };

      await tx.admissionSeatPools.put(updatedPool);
      await tx.admissionOffers.put(updatedOffer);

      const app = await tx.admissionApplications.get(offer.applicationId);
      if (app && (app.status === 'offered' || app.status === 'accepted')) {
        await tx.admissionApplications.put({
          ...app,
          status: outcome === 'cancelled' ? 'cancelled' : 'waitlisted',
          activeOfferId: undefined,
          revision: app.revision + 1,
          updatedAt: now,
        });
      }

      await tx.admissionAuditLogs.add(
        buildAdmissionAuditLog({
          institutionId: offer.institutionId,
          campaignId: offer.campaignId,
          applicationId: offer.applicationId,
          entityType: 'offer',
          entityId: offer.id,
          action: `OFFER_${outcome.toUpperCase()}`,
          fromStatus: offer.status,
          toStatus: outcome,
          reason,
          metadata: {
            releasedSeatPoolId: pool.id,
            freeSeatsAfterRelease: computeFreeSeats(updatedPool),
          },
        })
      );

      return { offer: updatedOffer, seatPool: updatedPool, replayed: false };
    }
  );

  return {
    success: true,
    data: { offer: committed.offer, seatPool: committed.seatPool },
    entityId: committed.offer.id,
    revision: committed.offer.revision,
    replayed: committed.replayed,
  };
}

export async function expireOverdueOffers(
  campaignId: string,
  nowIso: string = new Date().toISOString()
): Promise<{ expiredOfferIds: string[] }> {
  assertPermission('admission:approve_results', 'Expire Overdue Offers');
  const nowMs = new Date(nowIso).getTime();
  const offers = await db.admissionOffers.where('campaignId').equals(campaignId).toArray();
  const overdue = offers.filter(
    (o) => o.status === 'offered' && o.expiresAt && new Date(o.expiresAt).getTime() <= nowMs
  );

  const expiredOfferIds: string[] = [];
  for (const offer of overdue) {
    const res = await releaseOrCancelOffer(offer.id, 'expired', 'Offer validity deadline expired');
    if (!res.replayed) expiredOfferIds.push(offer.id);
  }
  return { expiredOfferIds };
}

export interface PromoteWaitlistInput {
  campaignId: string;
  seatPoolId: string;
  officialRoundEvidenceRef?: string;
  idempotencyKey?: string;
  reason?: string;
}

/**
 * Promotes the next eligible waitlisted candidate in authoritative selection rank order
 * when capacity is available. Blocks local waitlist promotion on mandatory central selection
 * unless official next-round evidence is supplied.
 */
export async function promoteNextWaitlistedCandidate(
  input: PromoteWaitlistInput
): Promise<AdmissionMutationResult<{ offer: AdmissionOffer; seatPool: AdmissionSeatPool; application: AdmissionApplication }>> {
  assertPermission('admission:approve_results', 'Promote Waitlisted Candidate');

  const campaign = await db.admissionCampaigns.get(input.campaignId);
  if (!campaign) throw new Error(`Campaign not found: ${input.campaignId}`);
  if (!campaign.waitlistEnabled) {
    throw new Error('এই ভর্তি কার্যক্রমের নীতিমালায় অপেক্ষমাণ তালিকা (Waitlist) চালু নেই।');
  }
  if (campaign.isMandatoryCentralSelection && !input.officialRoundEvidenceRef?.trim()) {
    throw new Error(
      'সরকারি/বোর্ডের অনুমোদিত পরবর্তী রাউন্ডের প্রমাণক (Official Round Evidence) ছাড়া কেন্দ্রীয় নির্বাচনের অপেক্ষমাণ প্রার্থী পদোন্নতি দেওয়া যাবে না।'
    );
  }

  // First release any overdue offers so capacity is strictly authoritative
  await expireOverdueOffers(campaign.id);

  const [pool, runs, applications] = await Promise.all([
    db.admissionSeatPools.get(input.seatPoolId),
    db.admissionSelectionRuns.where('campaignId').equals(campaign.id).toArray(),
    db.admissionApplications.where('campaignId').equals(campaign.id).toArray(),
  ]);
  if (!pool) throw new Error(`Seat pool not found: ${input.seatPoolId}`);
  if (computeFreeSeats(pool) < 1) {
    throw new Error('CAPACITY_EXHAUSTED: অপেক্ষমাণ তালিকা থেকে অফার দেওয়ার জন্য কোনো খালি আসন নেই।');
  }

  const appById = new Map<string, AdmissionApplication>(applications.map((a) => [a.id, a]));
  const activeRun = runs
    .filter((r) => r.status === 'published' || r.status === 'approved')
    .sort((a, b) => b.version - a.version)[0];

  if (!activeRun) {
    throw new Error('কোনো অনুমোদিত নির্বাচন তালিকা পাওয়া যায়নি।');
  }

  // Strict waitlist rank order for the target seat pool (or fallback from General)
  const waitlistEntries = activeRun.entries
    .filter((e) => e.outcome === 'waitlisted' && (e.seatPoolId === pool.id || e.quotaCode === pool.quotaCode))
    .sort((a, b) => (a.waitlistPosition ?? a.rank) - (b.waitlistPosition ?? b.rank));

  const nextCandidate = waitlistEntries.find((entry) => {
    const app = appById.get(entry.applicationId);
    return app && app.status === 'waitlisted' && !app.activeOfferId;
  });

  if (!nextCandidate) {
    throw new Error('এই আসন পুলে অফার দেওয়ার মতো আর কোনো যোগ্য অপেক্ষমাণ প্রার্থী নেই।');
  }

  return issueAdmissionOffer({
    applicationId: nextCandidate.applicationId,
    seatPoolId: pool.id,
    selectionRunId: activeRun.id,
    offerType: 'waitlist_promotion',
    idempotencyKey:
      input.idempotencyKey || `waitlist_promo_${activeRun.id}_${pool.id}_${nextCandidate.applicationId}`,
    reason:
      input.reason ||
      (input.officialRoundEvidenceRef
        ? `Official round promotion (${input.officialRoundEvidenceRef})`
        : `Waitlist #${nextCandidate.waitlistPosition ?? nextCandidate.rank} promotion`),
  });
}

// ============================================================================
// 3. ONE CANONICAL FINAL ENROLLMENT SERVICE
// ============================================================================

export interface FinalizeAdmissionInput {
  applicationId: string;
  offerId?: string;
  placement: FinalPlacementInput;
  finance?: AuthorizedAdmissionFinanceInput;
  idempotencyKey: string;
  reason?: string;
}

export interface FinalizeAdmissionOutput {
  conversion: AdmissionConversion;
  student: Student;
  enrollment: StudentEnrollmentRecord;
  offer: AdmissionOffer;
  seatPool: AdmissionSeatPool;
  application: AdmissionApplication;
  invoiceId?: string;
  receiptId?: string;
}

/**
 * THE SINGLE CANONICAL FINAL ENROLLMENT SERVICE.
 * Atomically converts an approved applicant/offer into:
 * - Canonical `students` record (explicit allowlist mapping, <=7 digit Student ID, 3-digit class roll)
 * - Canonical `enrollments` record (enforcing unique `studentId + sessionId`)
 * - Canonical `guardians` & `student_guardians` linkage (when guardian details exist)
 * - Optional balanced double-entry `invoices` / `receipts` / `journals` (ONLY for actual authorized payment)
 * - Atomic `admissionSeatPools` update (`confirmedCount += 1`, `reservedCount -= 1` if previously reserved)
 * - Canonical `admissionConversions` record (unique `applicationId` & `idempotencyKey`)
 * - Immutable `admissionAuditLogs` record
 *
 * Verifies durable read-back BEFORE updating Zustand cache or returning success!
 */
export async function finalizeAdmission(
  input: FinalizeAdmissionInput
): Promise<AdmissionMutationResult<FinalizeAdmissionOutput>> {
  assertPermission('admission:finalize', 'Finalize Student Admission');
  assertPermission('students:create', 'Create Canonical Student via Final Admission');

  const idempotencyKey = (input.idempotencyKey || '').trim();
  if (!idempotencyKey) {
    throw new Error('Idempotency key is required for final admission.');
  }
  if (!input.applicationId?.trim()) {
    throw new Error('Application ID is required for final admission.');
  }
  if (!input.placement?.classId?.trim() || !input.placement?.sessionId?.trim()) {
    throw new Error('চূড়ান্ত ভর্তির জন্য অনুমোদিত শ্রেণি ও শিক্ষাবর্ষ (classId, sessionId) আবশ্যক।');
  }

  // Idempotent pre-check (both by idempotencyKey and by unique applicationId)
  const existingByKey = await db.admissionConversions.where('idempotencyKey').equals(idempotencyKey).first();
  const existingByApp =
    existingByKey || (await db.admissionConversions.where('applicationId').equals(input.applicationId).first());

  if (existingByApp && existingByApp.status === 'committed') {
    const [student, enrollment, offer, seatPool, application] = await Promise.all([
      db.students.get(existingByApp.studentId),
      db.enrollments.get(existingByApp.enrollmentId),
      db.admissionOffers.get(existingByApp.offerId),
      db.admissionSeatPools.get(existingByApp.seatPoolId),
      db.admissionApplications.get(existingByApp.applicationId),
    ]);
    if (student && enrollment && offer && seatPool && application) {
      return {
        success: true,
        data: {
          conversion: existingByApp,
          student,
          enrollment,
          offer,
          seatPool,
          application,
          invoiceId: existingByApp.invoiceId,
          receiptId: existingByApp.receiptId,
        },
        entityId: existingByApp.id,
        revision: existingByApp.revision,
        replayed: true,
      };
    }
  }

  const actor = getAdmissionActor();
  const institutionId = getAdmissionInstitutionId();

  // Pre-allocate an offerNo ONLY in case direct/TC single-step finalization needs an auto-approved offer record
  let fallbackOfferNo: string | undefined;
  if (!input.offerId) {
    const year = new Date().getFullYear().toString();
    const seq = await nextAtomicSequence(`adm_offer_${institutionId}_${year}`, 'OFR', year);
    fallbackOfferNo = `OFR-${year.slice(-2)}-${String(seq).padStart(4, '0')}`;
  }

  const txTables = [
    db.admissionCampaigns,
    db.admissionSeatPools,
    db.admissionApplicants,
    db.admissionApplications,
    db.admissionOffers,
    db.admissionConversions,
    db.admissionAuditLogs,
    db.students,
    db.enrollments,
    db.guardians,
    db.student_guardians,
    db.accounts,
    db.fiscalPeriods,
    db.admissionSelectionRuns,
    db.feeHeads,
    db.invoices,
    db.invoiceLines,
    db.receipts,
    db.receiptAllocations,
    db.journals,
    db.journalLines,
  ];

  const txResult = await db.transaction('rw', txTables, async (tx) => {
    // 1. In-transaction idempotency re-check
    const replay =
      (await tx.admissionConversions.where('idempotencyKey').equals(idempotencyKey).first()) ||
      (await tx.admissionConversions.where('applicationId').equals(input.applicationId).first());
    if (replay && replay.status === 'committed') {
      const student = (await tx.students.get(replay.studentId))!;
      const enrollment = (await tx.enrollments.get(replay.enrollmentId))!;
      const offer = (await tx.admissionOffers.get(replay.offerId))!;
      const seatPool = (await tx.admissionSeatPools.get(replay.seatPoolId))!;
      const application = (await tx.admissionApplications.get(replay.applicationId))!;
      return {
        conversion: replay,
        student,
        enrollment,
        offer,
        seatPool,
        application,
        invoiceId: replay.invoiceId,
        receiptId: replay.receiptId,
        replayed: true,
      };
    }

    // 2. Load & validate authoritative records
    const application = await tx.admissionApplications.get(input.applicationId);
    if (!application) throw new Error(`Application not found: ${input.applicationId}`);
    if (application.status === 'admitted' || application.conversionId) {
      throw new Error(`আবেদন ${application.applicationNo} ইতিমধ্যে ভর্তিকৃত।`);
    }
    if (application.duplicateReviewStatus === 'flagged') {
      throw new Error('ডুপ্লিকেট আবেদনকারীর যাচাই অসম্পূর্ণ থাকায় চূড়ান্ত ভর্তি করা যাবে না।');
    }

    const [campaign, applicant] = await Promise.all([
      tx.admissionCampaigns.get(application.campaignId),
      tx.admissionApplicants.get(application.applicantId),
    ]);
    if (!campaign) throw new Error(`Campaign not found: ${application.campaignId}`);
    if (!applicant) throw new Error(`Applicant not found: ${application.applicantId}`);

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    // 3. Resolve or authorize Offer + SeatPool atomically
    let offer: AdmissionOffer | undefined = input.offerId
      ? await tx.admissionOffers.get(input.offerId)
      : application.activeOfferId
        ? await tx.admissionOffers.get(application.activeOfferId)
        : undefined;

    let seatPool: AdmissionSeatPool | undefined;
    let consumedExistingReservation = false;

    if (offer) {
      if (offer.applicationId !== application.id) {
        throw new Error('Offer does not belong to the specified application.');
      }
      if (offer.status !== 'offered' && offer.status !== 'accepted') {
        throw new Error(`অফার ${offer.offerNo} কার্যকর নয় (বর্তমান অবস্থা: ${offer.status})।`);
      }
      if (offer.status === 'offered' && offer.expiresAt && new Date(offer.expiresAt).getTime() < nowMs) {
        throw new Error(`অফার ${offer.offerNo}-এর মেয়াদ উত্তীর্ণ হয়েছে।`);
      }
      seatPool = await tx.admissionSeatPools.get(offer.seatPoolId);
      if (!seatPool) throw new Error(`Seat pool not found: ${offer.seatPoolId}`);
      consumedExistingReservation = true;
    } else {
      // Single-step finalization is ONLY permitted for verified eligible Direct or TC-verified applications
      if (campaign.isMandatoryCentralSelection) {
        if (application.assignedRoute === 'direct') {
          throw new Error('সরকারি বাধ্যতামূলক নির্বাচন কার্যক্রমে সরাসরি ভর্তি অনুমোদিত নয়।');
        }
        if (application.assignedRoute === 'tc_transfer' && !campaign.allowTcException) {
          throw new Error('সরকারি বাধ্যতামূলক নির্বাচনে অনুমোদনবিহীন টিসি ভর্তি নিষিদ্ধ।');
        }
      }
      if (
        application.status !== 'eligible' ||
        (application.assignedRoute !== 'direct' && application.assignedRoute !== 'tc_transfer')
      ) {
        throw new Error(
          'এই আবেদনের জন্য অনুমোদিত ভর্তি অফার (Offer) আবশ্যক; নির্বাচন ও অনুমোদন ছাড়া চূড়ান্ত ভর্তি নিষিদ্ধ।'
        );
      }
      if (application.assignedRoute === 'tc_transfer' && application.tcVerificationStatus !== 'verified') {
        throw new Error('টিসি (TC) যাচাই ব্যতীত টিসি ভর্তি চূড়ান্ত করা যাবে না।');
      }
      const pools = await tx.admissionSeatPools.where('campaignId').equals(campaign.id).toArray();
      seatPool =
        (application.seatPoolId ? await tx.admissionSeatPools.get(application.seatPoolId) : undefined) ||
        pools.find((p) => p.quotaCode === application.quotaCode) ||
        pools[0];
      if (!seatPool) throw new Error(`Seat pool not found for campaign ${campaign.code}.`);

      if (computeFreeSeats(seatPool) < 1) {
        throw new Error(
          `CAPACITY_EXHAUSTED: চূড়ান্ত ভর্তির জন্য কোনো খালি আসন অবশিষ্ট নেই (${seatPool.quotaLabelBn})।`
        );
      }

      const offerId = generateId('admofr_');
      offer = {
        id: offerId,
        institutionId: application.institutionId,
        offerNo: fallbackOfferNo || `OFR-${Date.now().toString().slice(-6)}`,
        campaignId: campaign.id,
        seatPoolId: seatPool.id,
        applicationId: application.id,
        applicantId: applicant.id,
        quotaCode: seatPool.quotaCode,
        classId: input.placement.classId,
        groupId: input.placement.groupId,
        sectionId: input.placement.sectionId,
        offerType: application.assignedRoute === 'tc_transfer' ? 'tc_approval' : 'direct_approval',
        status: 'admitted',
        issuedAt: nowIso,
        expiresAt: nowIso,
        acceptedAt: nowIso,
        approvedBy: actor.name,
        idempotencyKey: `direct_ofr_${idempotencyKey}`,
        revision: 1,
        updatedAt: nowIso,
      };
    }

    // Enforce seat capacity invariant on authoritative seatPool row
    const nextReserved = consumedExistingReservation
      ? Math.max(0, seatPool.reservedCount - 1)
      : seatPool.reservedCount;
    const nextConfirmed = seatPool.confirmedCount + 1;
    if (nextConfirmed + nextReserved > seatPool.totalCapacity) {
      throw new Error(
        `CAPACITY_EXHAUSTED: অনুমোদিত আসন সীমা (${seatPool.totalCapacity}) অতিক্রম করা যাবে না।`
      );
    }

    const updatedSeatPool: AdmissionSeatPool = {
      ...seatPool,
      reservedCount: nextReserved,
      confirmedCount: nextConfirmed,
      revision: seatPool.revision + 1,
      updatedAt: nowIso,
    };

    // 4. Verify Student identity (reuse existing Student ONLY when explicitly verified matchedStudentId)
    const allStudents = (await tx.students.toArray()) as Student[];
    let existingStudent: Student | null = null;
    if (applicant.matchedStudentId) {
      existingStudent = (await tx.students.get(applicant.matchedStudentId)) || null;
      if (!existingStudent) {
        throw new Error(`Matched student record (${applicant.matchedStudentId}) does not exist.`);
      }
    } else if (applicant.birthRegistrationNo) {
      // Prevent accidental duplicate Student master creation for an unreviewed matching BRN
      const brnCollision = allStudents.find(
        (s) => s.birthRegistrationNo && s.birthRegistrationNo.trim() === applicant.birthRegistrationNo!.trim()
      );
      if (brnCollision) {
        throw new Error(
          `DUPLICATE_STUDENT_MASTER: জন্ম নিবন্ধন নম্বর ${applicant.birthRegistrationNo} ইতিমধ্যে বিদ্যমান শিক্ষার্থী "${brnCollision.nameBn || brnCollision.name}" (ID: ${brnCollision.studentId})-এর সাথে যুক্ত। আগে পরিচয় মিল যাচাই করুন।`
        );
      }
    }

    // Resolve authoritative selection rank (merit / lottery / official) so class roll follows selection order, not click order
    let authoritativeSelectionRank: number | undefined;
    if (!input.placement.roll) {
      const campaignRuns = await tx.admissionSelectionRuns
        .where('campaignId')
        .equals(campaign.id)
        .toArray();
      const targetRun =
        (offer.selectionRunId
          ? campaignRuns.find((r) => r.id === offer.selectionRunId)
          : undefined) ||
        campaignRuns
          .filter((r) => r.status === 'published' || r.status === 'approved')
          .sort((a, b) => b.version - a.version)[0];
      const matchedEntry = targetRun?.entries.find((e) => e.applicationId === application.id);
      if (matchedEntry && Number.isFinite(matchedEntry.rank) && matchedEntry.rank > 0) {
        authoritativeSelectionRank = matchedEntry.rank;
      }
    }

    const canonicalStudent = buildCanonicalStudentFromApplicant({
      applicant,
      application,
      placement: input.placement,
      existingStudent,
      allStudents,
      authoritativeSelectionRank,
      financeSummary: input.finance
        ? {
            amountMinor: input.finance.amountMinor,
            paymentMethod: input.finance.paymentMethod,
            transactionNo: input.finance.transactionNo,
          }
        : undefined,
    });

    // 5. Enforce unique (studentId, sessionId) on canonical `enrollments`
    const existingEnrollments = await tx.enrollments.where('studentId').equals(canonicalStudent.id).toArray();
    const duplicateSessionEnrollment = existingEnrollments.find(
      (e) => e.sessionId === input.placement.sessionId && e.status === 'active'
    );
    if (duplicateSessionEnrollment) {
      throw new Error(
        `DUPLICATE_ENROLLMENT: শিক্ষার্থী (${canonicalStudent.studentId}) ইতিমধ্যে এই শিক্ষাবর্ষে (${input.placement.sessionId}) সক্রিয়ভাবে নিবন্ধিত।`
      );
    }

    // Prevent duplicate roll inside same (sessionId, classId, sectionId)
    const cohortRollClash = allStudents.find(
      (s) =>
        s.id !== canonicalStudent.id &&
        (s.status || 'active') === 'active' &&
        (s.classId === canonicalStudent.classId || s.class === canonicalStudent.class) &&
        (s.sessionId === canonicalStudent.sessionId || s.session === canonicalStudent.session) &&
        ((s.sectionId || '') === (canonicalStudent.sectionId || '')) &&
        formatRollRRR(s.roll || '') === canonicalStudent.roll
    );
    if (cohortRollClash) {
      throw new Error(
        `রোল নম্বর ${canonicalStudent.roll} এই শ্রেণি/শাখায় ইতিমধ্যে "${cohortRollClash.nameBn || cohortRollClash.name}"-এর জন্য ব্যবহৃত হয়েছে।`
      );
    }

    const enrollmentId = generateId('enr_');
    const enrollment: StudentEnrollmentRecord = {
      id: enrollmentId,
      studentId: canonicalStudent.id,
      sessionId: canonicalStudent.sessionId || input.placement.sessionId,
      classId: canonicalStudent.classId || input.placement.classId,
      sectionId: canonicalStudent.sectionId,
      groupId: canonicalStudent.groupId,
      roll: canonicalStudent.roll,
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // 6. Write canonical Student & Enrollment inside this transaction
    await tx.students.put(canonicalStudent);
    await tx.enrollments.add(enrollment);

    // 7. Relationally link Guardian record if primary guardian/father/mother contact exists
    const guardianContact = (
      applicant.guardianMobile ||
      applicant.fatherMobile ||
      applicant.motherMobile ||
      ''
    ).trim();
    const guardianName = (
      applicant.guardianName ||
      applicant.fatherName ||
      applicant.fatherNameBn ||
      applicant.motherName ||
      ''
    ).trim();
    if (guardianContact && guardianName) {
      const existingGuardian = await tx.guardians.where('primaryContact').equals(guardianContact).first();
      const guardianId = existingGuardian?.id || generateId('grd_');
      if (!existingGuardian) {
        await tx.guardians.add({
          id: guardianId,
          name: applicant.guardianNameEn || applicant.fatherName || guardianName,
          nameBn: applicant.guardianName || applicant.fatherNameBn || guardianName,
          primaryContact: guardianContact,
          relation: applicant.guardianRelation || (applicant.fatherName ? 'Father' : 'Guardian'),
          nid: applicant.guardianNid || applicant.fatherNid || applicant.motherNid || '',
          occupation: applicant.guardianProfession || applicant.fatherProfession || '',
          address: canonicalStudent.permanentAddress || canonicalStudent.village || '',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      const existingLinks = await tx.student_guardians.where('studentId').equals(canonicalStudent.id).toArray();
      if (!existingLinks.some((l: any) => l.guardianId === guardianId)) {
        await tx.student_guardians.add({
          id: generateId('sg_'),
          studentId: canonicalStudent.id,
          guardianId,
          relation: applicant.guardianRelation || (applicant.fatherName ? 'Father' : 'Guardian'),
          isEmergencyContact: true,
          isPrimary: true,
        });
      }
    }

    // 8. Optional Atomic Double-Entry Finance Posting (ONLY for genuine authorized payments)
    let invoiceId: string | undefined;
    let receiptId: string | undefined;
    if (input.finance && input.finance.amountMinor > 0 && input.finance.ledgerPosting) {
      const lp = input.finance.ledgerPosting;
      const [period, feeHead, incAcc, arAcc, cashAcc] = await Promise.all([
        tx.fiscalPeriods.get(lp.periodId),
        tx.feeHeads.get(lp.feeHeadId),
        tx.accounts.get(lp.incomeAccountId),
        tx.accounts.get(lp.receivableAccountId),
        tx.accounts.get(lp.cashAccountId),
      ]);
      if (!period || period.isClosed || String(period.status || '').toLowerCase() === 'closed') {
        throw new Error(`Invalid or closed fiscal period: ${lp.periodId}`);
      }
      if (!feeHead || !incAcc || !arAcc || !cashAcc) {
        throw new Error('Invalid chart-of-accounts or fee head references for admission fee ledger posting.');
      }

      const amountMinor = input.finance.amountMinor;
      const postDate = lp.date || nowIso.slice(0, 10);

      // Invoice + InvoiceLine + Invoice Journal (Dr AR, Cr Admission Fee Income)
      invoiceId = generateId('inv_');
      const invoiceNo = `INV-${invoiceId.replace(/^inv_/, '').toUpperCase()}`;
      await tx.invoices.add({
        id: invoiceId,
        invoiceNo,
        studentId: canonicalStudent.id,
        date: postDate,
        dueDate: postDate,
        periodId: lp.periodId,
        totalAmountMinor: amountMinor,
        status: 'paid',
      });
      await tx.invoiceLines.add({
        id: generateId('invl_'),
        invoiceId,
        feeHeadId: lp.feeHeadId,
        amountMinor,
      });

      const invJournalId = generateId('jrn_');
      await tx.journals.add({
        id: invJournalId,
        voucherNo: `JV-${invJournalId.replace(/^jrn_/, '').toUpperCase()}`,
        date: postDate,
        periodId: lp.periodId,
        description: `Admission Fee Invoice ${invoiceNo} (${application.applicationNo})`,
        type: 'invoice',
        referenceId: invoiceId,
        status: 'posted',
      });
      await tx.journalLines.bulkAdd([
        { id: generateId('jrnl_'), journalId: invJournalId, accountId: lp.receivableAccountId, debitMinor: amountMinor, creditMinor: 0 },
        { id: generateId('jrnl_'), journalId: invJournalId, accountId: lp.incomeAccountId, debitMinor: 0, creditMinor: amountMinor },
      ]);

      // Receipt + Allocation + Receipt Journal (Dr Cash/Bank, Cr AR)
      receiptId = generateId('rcp_');
      const receiptNo = `RCP-${receiptId.replace(/^rcp_/, '').toUpperCase()}`;
      await tx.receipts.add({
        id: receiptId,
        receiptNo,
        studentId: canonicalStudent.id,
        date: postDate,
        periodId: lp.periodId,
        amountMinor,
        paymentMethod: input.finance.paymentMethod || 'cash',
        accountId: lp.cashAccountId,
        status: 'posted',
      });
      await tx.receiptAllocations.add({
        id: generateId('rcpa_'),
        receiptId,
        invoiceId,
        amountMinor,
      });

      const rcpJournalId = generateId('jrn_');
      await tx.journals.add({
        id: rcpJournalId,
        voucherNo: `JV-${rcpJournalId.replace(/^jrn_/, '').toUpperCase()}`,
        date: postDate,
        periodId: lp.periodId,
        description: `Admission Fee Receipt ${receiptNo} (${application.applicationNo})`,
        type: 'receipt',
        referenceId: receiptId,
        status: 'posted',
      });
      await tx.journalLines.bulkAdd([
        { id: generateId('jrnl_'), journalId: rcpJournalId, accountId: lp.cashAccountId, debitMinor: amountMinor, creditMinor: 0 },
        { id: generateId('jrnl_'), journalId: rcpJournalId, accountId: lp.receivableAccountId, debitMinor: 0, creditMinor: amountMinor },
      ]);
    }

    // 9. Update SeatPool, Offer, Application & Write Immutable ConversionLink + AuditLog
    const committedOffer: AdmissionOffer = {
      ...offer,
      status: 'admitted',
      acceptedAt: offer.acceptedAt || nowIso,
      revision: consumedExistingReservation ? offer.revision + 1 : offer.revision,
      updatedAt: nowIso,
    };

    const conversionId = generateId('admcnv_');
    const conversion: AdmissionConversion = {
      id: conversionId,
      institutionId: application.institutionId,
      campaignId: campaign.id,
      applicationId: application.id,
      applicantId: applicant.id,
      offerId: committedOffer.id,
      seatPoolId: updatedSeatPool.id,
      studentId: canonicalStudent.id,
      publicStudentId: canonicalStudent.studentId,
      enrollmentId: enrollment.id,
      sessionId: enrollment.sessionId,
      classId: enrollment.classId,
      sectionId: enrollment.sectionId,
      groupId: enrollment.groupId,
      classRoll: enrollment.roll,
      selectionRoute: application.assignedRoute,
      invoiceId,
      receiptId,
      admissionFeeAmountMinor: input.finance?.amountMinor,
      paymentMethod: input.finance?.paymentMethod,
      transactionNo: input.finance?.transactionNo,
      waiverReason: input.finance?.waiverReason,
      idempotencyKey,
      status: 'committed',
      convertedBy: actor.name,
      convertedAt: nowIso,
      revision: 1,
    };

    const committedApplication: AdmissionApplication = {
      ...application,
      seatPoolId: updatedSeatPool.id,
      status: 'admitted',
      activeOfferId: committedOffer.id,
      conversionId,
      finalStudentId: canonicalStudent.id,
      finalEnrollmentId: enrollment.id,
      revision: application.revision + 1,
      updatedAt: nowIso,
    };

    await tx.admissionSeatPools.put(updatedSeatPool);
    await tx.admissionOffers.put(committedOffer);
    await tx.admissionConversions.add(conversion);
    await tx.admissionApplications.put(committedApplication);
    await tx.admissionAuditLogs.add(
      buildAdmissionAuditLog({
        institutionId: application.institutionId,
        campaignId: campaign.id,
        applicationId: application.id,
        entityType: 'conversion',
        entityId: conversionId,
        action: 'FINALIZE_ADMISSION',
        fromStatus: application.status,
        toStatus: 'admitted',
        reason: input.reason,
        metadata: {
          studentId: canonicalStudent.id,
          publicStudentId: canonicalStudent.studentId,
          enrollmentId: enrollment.id,
          classRoll: enrollment.roll,
          invoiceId,
          receiptId,
        },
      })
    );

    return {
      conversion,
      student: canonicalStudent,
      enrollment,
      offer: committedOffer,
      seatPool: updatedSeatPool,
      application: committedApplication,
      invoiceId,
      receiptId,
      replayed: false,
    };
  });

  // 10. Authoritative durable read-back verification BEFORE syncing UI cache
  const [verifiedConversion, verifiedStudent] = await Promise.all([
    DatabaseProvider.getById<AdmissionConversion>('admissionConversions', txResult.conversion.id),
    DatabaseProvider.getById<Student>('students', txResult.student.id),
  ]);
  if (!verifiedConversion || !verifiedStudent) {
    throw new Error(
      'Durable read-back verification failed after admission finalization. Please refresh and verify database integrity.'
    );
  }

  // Sync Zustand UI cache (Zustand is cache only — authoritative DB already committed & verified)
  const currentStudents = useAppStore.getState().students || [];
  const existsInCache = currentStudents.some((s) => s.id === verifiedStudent.id);
  useAppStore.setState({
    students: existsInCache
      ? currentStudents.map((s) => (s.id === verifiedStudent.id ? verifiedStudent : s))
      : [verifiedStudent, ...currentStudents],
  });

  recordAuditEvent({
    eventType: 'ADMISSION_FINALIZED',
    action: 'FINALIZE_ADMISSION',
    status: 'SUCCESS',
    details: {
      conversionId: verifiedConversion.id,
      applicationId: txResult.application.id,
      studentId: verifiedStudent.id,
      publicStudentId: verifiedStudent.studentId,
      enrollmentId: txResult.enrollment.id,
    },
  });

  return {
    success: true,
    data: {
      conversion: verifiedConversion,
      student: verifiedStudent,
      enrollment: txResult.enrollment,
      offer: txResult.offer,
      seatPool: txResult.seatPool,
      application: txResult.application,
      invoiceId: txResult.invoiceId,
      receiptId: txResult.receiptId,
    },
    entityId: verifiedConversion.id,
    revision: verifiedConversion.revision,
    replayed: txResult.replayed,
  };
}

/**
 * Helper to fetch shared offers + conversions + seat pools for a campaign.
 */
export async function getAdmissionOffersAndConversions(campaignId?: string): Promise<{
  offers: AdmissionOffer[];
  conversions: AdmissionConversion[];
}> {
  assertPermission('admission:view', 'Read Admission Offers & Conversions');
  const [offers, conversions] = await Promise.all([
    db.admissionOffers.toArray(),
    db.admissionConversions.toArray(),
  ]);
  if (!campaignId) return { offers, conversions };
  return {
    offers: offers.filter((o) => o.campaignId === campaignId),
    conversions: conversions.filter((c) => c.campaignId === campaignId),
  };
}

/**
 * Utility to verify a specific direct-mode campaign allows fast office direct admission
 * through the exact same canonical final enrollment service (zero bypass path).
 */
export async function directEnrollApplicantThroughCanonicalBoundary(params: {
  campaignId: string;
  applicantData: Partial<AdmissionApplicant>;
  placement: FinalPlacementInput;
  finance?: AuthorizedAdmissionFinanceInput;
  idempotencyKey: string;
  saveApplicationFn: typeof import('./admissionCoreService').saveAdmissionApplication;
  transitionFn: typeof import('./admissionCoreService').transitionApplicationStatus;
}): Promise<AdmissionMutationResult<FinalizeAdmissionOutput>> {
  assertPermission('admission:finalize', 'Direct Canonical Enrollment');

  const campaign = await db.admissionCampaigns.get(params.campaignId);
  if (!campaign) throw new Error(`Campaign not found: ${params.campaignId}`);
  if (campaign.isMandatoryCentralSelection) {
    throw new Error('সরকারি বাধ্যতামূলক নির্বাচন কার্যক্রমে সরাসরি ভর্তি অনুমোদিত নয়।');
  }
  if (campaign.selectionMode !== 'direct' && !campaign.allowDirectException) {
    throw new Error('এই ভর্তি কার্যক্রমে সরাসরি ভর্তি অনুমোদিত নয়।');
  }

  const saved = await params.saveApplicationFn({
    campaignId: campaign.id,
    groupId: params.placement.groupId,
    sectionId: params.placement.sectionId,
    mode: 'submit',
    applicantData: params.applicantData,
    requestedRoute: 'direct',
  });

  const underReview = await params.transitionFn({
    applicationId: saved.data.application.id,
    toStatus: 'under_review',
    expectedRevision: saved.data.application.revision,
  });

  await params.transitionFn({
    applicationId: saved.data.application.id,
    toStatus: 'eligible',
    expectedRevision: underReview.revision,
    assignedRoute: 'direct',
  });

  return finalizeAdmission({
    applicationId: saved.data.application.id,
    placement: params.placement,
    finance: params.finance,
    idempotencyKey: params.idempotencyKey,
    reason: 'Authorized direct admission via canonical enrollment boundary',
  });
}

// Re-export CanonicalDbClient type reference usage guard (keeps helper signature clean)
export type _AdmissionEnrollmentTxRef = CanonicalDbClient;
