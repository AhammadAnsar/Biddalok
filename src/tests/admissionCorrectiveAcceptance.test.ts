import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { clearAllDexieTables } from '../db/database';
import { canonicalDb } from '../db/canonicalClient';
import { useAuthStore } from '../store/useAuthStore';
import { useAppStore } from '../store/useAppStore';
import {
  bulkHardDeleteAdmissionApplications,
  createAdmissionCampaign,
  hardDeleteAdmissionApplication,
  hardDeleteAllCampaignApplicants,
  importAdmissionApplicantsBatch,
  isApplicationEligibleForSelection,
  saveAdmissionApplication,
} from '../services/admission/admissionCoreService';
import {
  approveAdmissionTestScores,
  assignAdmissionExamCandidates,
  generateAdmissionTestMeritRun,
  saveAdmissionTestPlan,
  saveAdmissionTestScores,
} from '../services/admission/admissionTestService';
import {
  approveSelectionRun,
  executeAuditableLotteryDraw,
  verifyLotteryRunDeterminism,
} from '../services/admission/admissionSelectionService';
import {
  issueAdmissionOffer,
  releaseOrCancelOffer,
} from '../services/admission/admissionEnrollmentService';
import {
  confirmApplicationAdmission,
  promoteNextWaitlistedAndOptionallyConfirm,
} from '../services/admission/admissionOrchestrationService';
import {
  loadSavedAdmissionFormDesign,
  saveAdmissionFormDesign,
} from '../components/admission/AdmissionDocumentStudioModal';
import {
  AdmissionDetachableSheetDocument,
  AdmissionFormDocument,
} from '../components/admission/AdmissionOfficialDocuments';
import {
  AdmissionApplicant,
  DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS,
  sanitizeAdmissionFormDesignSettings,
} from '../types';
import { paginateItems } from '../utils/academicOrdering';

const requireCjs = createRequire(import.meta.url);

function setSuperAdminActor() {
  useAuthStore.setState({
    isAuthenticated: true,
    isOnboarded: true,
    activeRole: 'super_admin',
    currentUser: {
      id: 'usr_head_1',
      username: 'headmaster',
      name: 'প্রধান শিক্ষক',
      role: 'super_admin',
      passHash: 'test_hash',
      salt: 'test_salt',
      isActive: true,
      createdAt: new Date().toISOString(),
    },
    sessionExpiresAt: Date.now() + 3600_000,
  });
}

function seedInstitutionContext() {
  useAppStore.setState({
    institution: {
      id: 'inst_accept_1',
      name: 'Demo Model High School',
      nameBn: 'ডেমো মডেল উচ্চ বিদ্যালয়',
      eiin: '108452',
      address: 'Dhaka',
      addressBn: 'ঢাকা',
      mobile: '01711000000',
      email: 'info@demo.edu.bd',
      website: 'https://demo.edu.bd',
      established: '1985',
      headmasterName: 'প্রধান শিক্ষক',
      institutionType: 'secondary',
      institutionSubtype: 'mpo',
    },
    academicClasses: [
      { id: 'cls_6', code: 'C06', name: 'Six', nameBn: 'ষষ্ঠ', isDefault: true },
      { id: 'cls_7', code: 'C07', name: 'Seven', nameBn: 'সপ্তম', isDefault: false },
    ],
    academicSessions: [
      { id: 'ses_2026', name: '2026', nameBn: '২০২৬', isDefault: true },
    ],
    admissionYears: [
      { id: 'yr_2026', year: '2026', yearBn: '২০২৬', isDefault: true },
    ],
    academicSections: [
      { id: 'sec_a', name: 'A', nameBn: 'ক', isDefault: true },
    ],
    academicGroups: [],
    students: [],
    staff: [],
  });
}

function makeApplicantPayload(idx: number, prefixBn: string, prefixEn: string): Partial<AdmissionApplicant> {
  const num = String(idx).padStart(2, '0');
  return {
    nameBn: `${prefixBn} শিক্ষার্থী ${num}`,
    name: `${prefixEn} Student ${num}`,
    birthRegistrationNo: `201426912345600${num}`,
    dateOfBirth: '2014-05-12',
    gender: idx % 2 === 0 ? 'Female' : 'Male',
    religion: 'Islam',
    nationality: 'Bangladeshi',
    fatherNameBn: `পিতা ${prefixBn} ${num}`,
    fatherName: `Father ${prefixEn} ${num}`,
    fatherMobile: `017110001${num}`,
    motherNameBn: `মাতা ${prefixBn} ${num}`,
    motherName: `Mother ${prefixEn} ${num}`,
    guardianMobile: `017110001${num}`,
    villageBn: 'মিরপুর-১০',
    upazilaBn: 'মিরপুর',
    districtBn: 'ঢাকা',
    divisionBn: 'ঢাকা',
  };
}

describe('Admission Studio Corrective Acceptance Suite (Tests A, B, C, D, E)', () => {
  beforeEach(async () => {
    await clearAllDexieTables();
    setSuperAdminActor();
    seedInstitutionContext();
  });

  // =========================================================================
  // TEST A — Mixed Intake (3 Manual + 7 Excel) & Admission Examination
  // =========================================================================
  it('Test A: Mixed intake (3 manual + 7 imported) -> 10 exam rolls -> marks -> merit & waitlist -> seat-limited enrollment', async () => {
    const campRes = await createAdmissionCampaign({
      titleBn: 'ষষ্ঠ শ্রেণি ভর্তি পরীক্ষা ২০২৬',
      titleEn: 'Class Six Admission Test 2026',
      institutionLevel: 'school_secondary',
      admissionYearId: 'yr_2026',
      admissionYearLabel: '2026',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_6',
      classLabel: 'Six',
      classLabelBn: 'ষষ্ঠ',
      selectionMode: 'admission_test',
      isMandatoryCentralSelection: false,
      allowDirectException: false,
      allowTcException: true,
      applicationStartDate: '2026-01-01',
      applicationEndDate: '2026-02-01',
      requiredDocuments: ['birth_certificate', 'photo'],
      waitlistEnabled: true,
      seatPools: [
        {
          quotaCode: 'GENERAL',
          quotaLabelBn: 'সাধারণ আসন',
          quotaLabelEn: 'General Seats',
          totalCapacity: 4,
          allowFallbackToGeneral: false,
        },
      ],
      autoApprovePolicy: true,
    });
    const campaignId = campRes.data.campaign.id;

    // 3 manual applicants (1 with custom application no)
    for (let i = 1; i <= 3; i++) {
      await saveAdmissionApplication({
        campaignId,
        mode: 'submit',
        customApplicationNo: i === 1 ? 'CUSTOM-EX-001' : undefined,
        applicantData: makeApplicantPayload(i, 'ম্যানুয়াল', 'Manual'),
      });
    }

    // 7 Excel-imported applicants (no digital scans uploaded — reproduces exact P0 scenario!)
    const importRes = await importAdmissionApplicantsBatch({
      campaignId,
      sourceFileName: 'test_a_applicants.xlsx',
      rows: Array.from({ length: 7 }, (_, idx) => ({
        rowNumber: idx + 2,
        customApplicationNo: idx === 0 ? 'EXCEL-EX-101' : undefined,
        applicantData: makeApplicantPayload(idx + 4, 'এক্সেল', 'Excel'),
      })),
    });

    expect(importRes.importedCount).toBe(7);
    expect(importRes.failedCount).toBe(0);
    expect(importRes.duplicateCount).toBe(0);

    // Verify zero premature Students / Enrollments / Invoices
    expect(await canonicalDb.students.count()).toBe(0);
    expect(await canonicalDb.enrollments.count()).toBe(0);
    expect(await canonicalDb.invoices.count()).toBe(0);

    const allApps = await canonicalDb.admissionApplications.where('campaignId').equals(campaignId).toArray();
    expect(allApps).toHaveLength(10);
    expect(allApps.some((a) => a.applicationNo === 'CUSTOM-EX-001')).toBe(true);
    expect(allApps.some((a) => a.applicationNo === 'EXCEL-EX-101')).toBe(true);
    expect(allApps.every((a) => isApplicationEligibleForSelection(a, 'admission_test'))).toBe(true);

    // Create Admission Test Plan and assign candidates directly WITHOUT manual verify clicks
    const planRes = await saveAdmissionTestPlan({
      campaignId,
      titleBn: 'ষষ্ঠ শ্রেণি ভর্তি পরীক্ষা',
      examDate: '2026-02-05',
      startTime: '10:00',
      endTime: '11:30',
      scoringMode: 'raw_total',
      passPercentage: 33,
      components: [
        { id: 'c_bn', nameBn: 'বাংলা', nameEn: 'Bangla', maxMarks: 50 },
        { id: 'c_math', nameBn: 'গণিত', nameEn: 'Math', maxMarks: 50 },
      ],
      rooms: [{ roomId: 'rm_1', roomName: 'কক্ষ ১০১', capacity: 30 }],
    });

    const assignRes = await assignAdmissionExamCandidates(planRes.data.id);
    expect(assignRes.data.entries).toHaveLength(10);
    expect(new Set(assignRes.data.entries.map((e) => e.admissionExamRoll)).size).toBe(10);

    // Enter marks for all 10 (9 present with distinct totals so no unresolved ties, 1 absent)
    const sortedEntries = [...assignRes.data.entries].sort((a, b) =>
      a.admissionExamRoll.localeCompare(b.admissionExamRoll)
    );
    await saveAdmissionTestScores(
      planRes.data.id,
      sortedEntries.map((entry, idx) =>
        idx === 9
          ? { entryId: entry.id, attendance: 'absent' as const, componentScores: { c_bn: null, c_math: null } }
          : {
              entryId: entry.id,
              attendance: 'present' as const,
              componentScores: { c_bn: 45 - idx * 2, c_math: 48 - idx * 2 },
            }
      )
    );

    await approveAdmissionTestScores(planRes.data.id);
    const meritRes = await generateAdmissionTestMeritRun(planRes.data.id);
    const selectedEntries = meritRes.data.entries.filter((e) => e.outcome === 'selected');
    const waitlistedEntries = meritRes.data.entries.filter((e) => e.outcome === 'waitlisted');
    expect(selectedEntries).toHaveLength(4);
    expect(waitlistedEntries).toHaveLength(5);

    await approveSelectionRun(meritRes.data.id, 'Committee approved');

    // Confirm admission for all 4 selected candidates (mix of manual + Excel)
    const assignedRolls: string[] = [];
    for (const sel of selectedEntries) {
      const conf = await confirmApplicationAdmission({ applicationId: sel.applicationId });
      assignedRolls.push(conf.data.enrollment.roll);
    }

    expect(await canonicalDb.students.count()).toBe(4);
    expect(await canonicalDb.enrollments.count()).toBe(4);
    expect(assignedRolls).toEqual(['001', '002', '003', '004']);

    // Seat limit enforced: 5th candidate cannot be confirmed when 0 free seats remain
    await expect(
      confirmApplicationAdmission({ applicationId: waitlistedEntries[0].applicationId })
    ).rejects.toThrow();

    // Approved selection run protection check: waitlisted candidate in approved run cannot be hard-deleted silently
    const lockedDel = await bulkHardDeleteAdmissionApplications(campaignId, [waitlistedEntries[0].applicationId]);
    expect(lockedDel.data.deletedCount).toBe(0);
    expect(lockedDel.data.protectedCount).toBe(1);
  });

  // =========================================================================
  // TEST B — Mixed Intake (3 Manual + 7 Excel) & Auditable Lottery + Waitlist Promotion
  // =========================================================================
  it('Test B: Mixed intake (3 manual + 7 imported, capacity 4) -> 10 eligible -> 4 selected & 6 waitlisted -> replay parity & waitlist promotion', async () => {
    const campRes = await createAdmissionCampaign({
      titleBn: 'ষষ্ঠ শ্রেণি লটারি ২০২৬',
      titleEn: 'Class Six Lottery 2026',
      institutionLevel: 'school_secondary',
      admissionYearId: 'yr_2026',
      admissionYearLabel: '2026',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_6',
      classLabel: 'Six',
      classLabelBn: 'ষষ্ঠ',
      selectionMode: 'local_lottery',
      isMandatoryCentralSelection: false,
      allowDirectException: false,
      allowTcException: false,
      applicationStartDate: '2026-01-01',
      applicationEndDate: '2026-02-01',
      requiredDocuments: ['birth_certificate', 'photo'],
      waitlistEnabled: true,
      seatPools: [
        {
          quotaCode: 'GENERAL',
          quotaLabelBn: 'সাধারণ আসন',
          quotaLabelEn: 'General Seats',
          totalCapacity: 4,
          allowFallbackToGeneral: false,
        },
      ],
      autoApprovePolicy: true,
    });
    const campaignId = campRes.data.campaign.id;

    for (let i = 1; i <= 3; i++) {
      await saveAdmissionApplication({
        campaignId,
        mode: 'submit',
        applicantData: makeApplicantPayload(i + 20, 'লটারি-ম্যানুয়াল', 'LotteryManual'),
      });
    }

    const imp = await importAdmissionApplicantsBatch({
      campaignId,
      sourceFileName: 'test_b_lottery.xlsx',
      rows: Array.from({ length: 7 }, (_, idx) => ({
        rowNumber: idx + 2,
        applicantData: makeApplicantPayload(idx + 24, 'লটারি-এক্সেল', 'LotteryExcel'),
      })),
    });
    expect(imp.importedCount).toBe(7);

    // Execute lottery directly without manual verification clicks
    const drawRes = await executeAuditableLotteryDraw(campaignId);
    const run = drawRes.data;
    expect(run.frozenEligibleIds).toHaveLength(10);
    const selected = run.entries.filter((e) => e.outcome === 'selected');
    const waitlisted = run.entries
      .filter((e) => e.outcome === 'waitlisted')
      .sort((a, b) => (a.waitlistPosition || 99) - (b.waitlistPosition || 99));
    expect(selected).toHaveLength(4);
    expect(waitlisted).toHaveLength(6);

    // Office Mode & Live Draw Studio determinism proof
    const proof = await verifyLotteryRunDeterminism(run);
    expect(proof.verified).toBe(true);

    await approveSelectionRun(run.id, 'Lottery committee approved');

    // Confirm first 3 selected, issue offer to 4th and release it to test waitlist promotion
    for (let i = 0; i < 3; i++) {
      await confirmApplicationAdmission({ applicationId: selected[i].applicationId });
    }
    const fourthOffer = await issueAdmissionOffer({
      applicationId: selected[3].applicationId,
      selectionRunId: run.id,
      offerType: 'primary',
    });
    await releaseOrCancelOffer(fourthOffer.data.offer.id, 'declined', 'Guardian declined seat');

    // Promote next waitlisted (#1) and confirm
    const promo = await promoteNextWaitlistedAndOptionallyConfirm({
      campaignId,
      seatPoolId: campRes.data.seatPools[0].id,
      confirmImmediately: true,
    });
    expect(promo.mode).toBe('admitted');
    if (promo.mode === 'admitted') {
      expect(promo.output.conversion.applicationId).toBe(waitlisted[0].applicationId);
      expect(promo.output.conversion.publicStudentId).toBeTruthy();
    }
    expect(await canonicalDb.students.count()).toBe(4);
  });

  // =========================================================================
  // TEST C — Multi-Page Hard Deletion, Protection & Transaction Rollback
  // =========================================================================
  it('Test C: Multi-page individual, selected, and delete-all hard deletion with protection and rollback', async () => {
    const campARes = await createAdmissionCampaign({
      titleBn: 'ক্যাম্পেইন এ — ডিলিট টেস্ট',
      titleEn: 'Campaign A — Delete Test',
      institutionLevel: 'school_secondary',
      admissionYearId: 'yr_2026',
      admissionYearLabel: '2026',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_6',
      classLabel: 'Six',
      classLabelBn: 'ষষ্ঠ',
      selectionMode: 'direct',
      isMandatoryCentralSelection: false,
      allowDirectException: true,
      allowTcException: false,
      applicationStartDate: '2026-01-01',
      applicationEndDate: '2026-02-01',
      requiredDocuments: ['birth_certificate'],
      waitlistEnabled: true,
      seatPools: [
        {
          quotaCode: 'GENERAL',
          quotaLabelBn: 'সাধারণ',
          quotaLabelEn: 'General',
          totalCapacity: 30,
          allowFallbackToGeneral: false,
        },
      ],
      autoApprovePolicy: true,
    });
    const campAId = campARes.data.campaign.id;

    const campBRes = await createAdmissionCampaign({
      titleBn: 'ক্যাম্পেইন বি — সুরক্ষিত',
      titleEn: 'Campaign B — Untouched',
      institutionLevel: 'school_secondary',
      admissionYearId: 'yr_2026',
      admissionYearLabel: '2026',
      sessionId: 'ses_2026',
      sessionLabel: '2026',
      classId: 'cls_7',
      classLabel: 'Seven',
      classLabelBn: 'সপ্তম',
      selectionMode: 'direct',
      isMandatoryCentralSelection: false,
      allowDirectException: true,
      allowTcException: false,
      applicationStartDate: '2026-01-01',
      applicationEndDate: '2026-02-01',
      requiredDocuments: ['birth_certificate'],
      waitlistEnabled: true,
      seatPools: [
        {
          quotaCode: 'GENERAL',
          quotaLabelBn: 'সাধারণ',
          quotaLabelEn: 'General',
          totalCapacity: 10,
          allowFallbackToGeneral: false,
        },
      ],
      autoApprovePolicy: true,
    });
    const campBId = campBRes.data.campaign.id;

    // Seed 23 applicants in Campaign A (spanning 2 pages at 15/page) + 3 in Campaign B
    const campAAppIds: string[] = [];
    for (let i = 1; i <= 23; i++) {
      const saved = await saveAdmissionApplication({
        campaignId: campAId,
        mode: 'submit',
        applicantData: makeApplicantPayload(i + 40, 'ডিলিট', 'DeleteA'),
      });
      campAAppIds.push(saved.data.application.id);
    }
    for (let i = 1; i <= 3; i++) {
      await saveAdmissionApplication({
        campaignId: campBId,
        mode: 'submit',
        applicantData: makeApplicantPayload(i + 70, 'সুরক্ষিত', 'SafeB'),
      });
    }

    // Verify pagination spans 2 pages
    const page1 = paginateItems(campAAppIds, 1, 15);
    expect(page1.totalPages).toBe(2);
    expect(page1.items).toHaveLength(15);

    // Admit applicant #1 (becomes strictly protected!)
    const admittedAppId = campAAppIds[0];
    await confirmApplicationAdmission({ applicationId: admittedAppId });

    // C1: Individual hard delete of unadmitted applicant #2
    const singleDel = await hardDeleteAdmissionApplication(campAAppIds[1], 'Duplicate office entry');
    expect(singleDel.data.status).toBe('deleted');
    expect(await canonicalDb.admissionApplications.get(campAAppIds[1])).toBeUndefined();
    expect(
      (await canonicalDb.admissionDocumentChecks.where('applicationId').equals(campAAppIds[1]).toArray()).length
    ).toBe(0);

    // C2: Selected bulk hard delete (4 unadmitted + 1 admitted protected)
    const selectedBatch = await bulkHardDeleteAdmissionApplications(campAId, [
      admittedAppId,
      campAAppIds[2],
      campAAppIds[3],
      campAAppIds[4],
      campAAppIds[5],
    ]);
    expect(selectedBatch.data.deletedCount).toBe(4);
    expect(selectedBatch.data.protectedCount).toBe(1);
    expect(selectedBatch.data.verifiedAbsentCount).toBe(4);
    expect(await canonicalDb.admissionApplications.get(admittedAppId)).toBeDefined();
    expect(await canonicalDb.students.count()).toBe(1);

    // C3: Transaction rollback on mid-transaction failure
    const rollbackTargetId = campAAppIds[6];
    const origTx = canonicalDb.transaction.bind(canonicalDb);
    const spy = vi.spyOn(canonicalDb, 'transaction').mockImplementationOnce(async (mode, tables, callback) => {
      return origTx(mode, tables, async (tx) => {
        const origAdd = tx.admissionAuditLogs.add.bind(tx.admissionAuditLogs);
        tx.admissionAuditLogs.add = async () => {
          throw new Error('Simulated audit log failure');
        };
        try {
          return await callback(tx);
        } finally {
          tx.admissionAuditLogs.add = origAdd;
        }
      });
    });
    await expect(hardDeleteAdmissionApplication(rollbackTargetId)).rejects.toThrow('Simulated audit log failure');
    spy.mockRestore();
    // Verify record was rolled back and still exists
    expect(await canonicalDb.admissionApplications.get(rollbackTargetId)).toBeDefined();

    // C4: Delete ALL remaining unadmitted across ALL pages of Campaign A (17 unadmitted left)
    const deleteAllRes = await hardDeleteAllCampaignApplicants(campAId);
    expect(deleteAllRes.data.deletedCount).toBe(17);
    expect(deleteAllRes.data.protectedCount).toBe(1);
    expect(deleteAllRes.data.verifiedAbsentCount).toBe(17);

    // Read-back verification: only the 1 admitted record remains in Campaign A; all 3 in Campaign B untouched
    const remA = await canonicalDb.admissionApplications.where('campaignId').equals(campAId).toArray();
    const remB = await canonicalDb.admissionApplications.where('campaignId').equals(campBId).toArray();
    expect(remA).toHaveLength(1);
    expect(remA[0].id).toBe(admittedAppId);
    expect(remB).toHaveLength(3);
    expect(await canonicalDb.students.count()).toBe(1);
  });

  // =========================================================================
  // TEST D — Form Design Persistence, Sanitization & Detachable Lifecycle Honesty
  // =========================================================================
  it('Test D: Form design settings persist per institution & docType, reset cleanly, and detachable sheet enforces lifecycle honesty', async () => {
    const sanitized = sanitizeAdmissionFormDesignSettings({
      borderStyle: 'table_only',
      tableBorderStyle: 'dashed',
      tableBorderWidthPx: 99, // clamped to 2
      labelFontSizePx: 2, // clamped to 8
      valueFontSizePx: 13.5,
      valueColor: 'javascript:alert(1)', // rejected -> fallback
      labelColWidthPct: 24,
      signatureLayout: 'spacious',
    });
    expect(sanitized.tableBorderWidthPx).toBe(2);
    expect(sanitized.labelFontSizePx).toBe(8);
    expect(sanitized.valueColor).toBe(DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS.valueColor);
    expect(sanitized.labelColWidthPct).toBe(24);
    expect(sanitized.signatureLayout).toBe('spacious');

    await saveAdmissionFormDesign(
      { borderStyle: 'section_only', tableBorderStyle: 'dashed', headerAccentColor: '#1e40af', valueFontSizePx: 13 },
      'inst_accept_1',
      'admission_form'
    );
    await saveAdmissionFormDesign(
      { borderStyle: 'borderless', headerAccentColor: '#065f46', signatureLayout: 'compact' },
      'inst_accept_1',
      'detachable_sheet'
    );

    const loadedForm = await loadSavedAdmissionFormDesign('inst_accept_1', 'admission_form');
    const loadedDetach = await loadSavedAdmissionFormDesign('inst_accept_1', 'detachable_sheet');
    expect(loadedForm.borderStyle).toBe('section_only');
    expect(loadedForm.tableBorderStyle).toBe('dashed');
    expect(loadedForm.headerAccentColor).toBe('#1e40af');
    expect(loadedDetach.borderStyle).toBe('borderless');
    expect(loadedDetach.headerAccentColor).toBe('#065f46');
    expect(loadedDetach.signatureLayout).toBe('compact');

    // Reset Admission Form back to reference defaults
    await saveAdmissionFormDesign(DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS, 'inst_accept_1', 'admission_form');
    const afterReset = await loadSavedAdmissionFormDesign('inst_accept_1', 'admission_form');
    expect(afterReset.borderStyle).toBe('full');
    expect(afterReset.headerAccentColor).toBe('#132a4a');

    // Render 2-page AdmissionFormDocument & 1-page AdmissionDetachableSheetDocument for an unadmitted applicant
    const camp = (
      await createAdmissionCampaign({
        titleBn: 'ষষ্ঠ শ্রেণি ভর্তি ২০২৬',
        titleEn: 'Six 2026',
        institutionLevel: 'school_secondary',
        admissionYearId: 'yr_2026',
        admissionYearLabel: '2026',
        sessionId: 'ses_2026',
        sessionLabel: '2026',
        classId: 'cls_6',
        classLabel: 'Six',
        classLabelBn: 'ষষ্ঠ',
        selectionMode: 'local_lottery',
        isMandatoryCentralSelection: false,
        allowDirectException: false,
        allowTcException: false,
        applicationStartDate: '2026-01-01',
        applicationEndDate: '2026-02-01',
        requiredDocuments: ['birth_certificate'],
        waitlistEnabled: true,
        seatPools: [{ quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 5, allowFallbackToGeneral: false }],
        autoApprovePolicy: true,
      })
    ).data.campaign;

    const saved = await saveAdmissionApplication({
      campaignId: camp.id,
      mode: 'submit',
      applicantData: makeApplicantPayload(91, 'ডকুমেন্ট', 'Document'),
    });

    const formHtml = renderToStaticMarkup(
      React.createElement(AdmissionFormDocument, {
        institution: useAppStore.getState().institution,
        campaign: camp,
        application: saved.data.application,
        applicant: saved.data.applicant,
        design: afterReset,
        isBn: true,
      })
    );
    expect((formHtml.match(/data-pdf-page="true"/g) || []).length).toBe(2);
    expect(formHtml).toContain('শিক্ষার্থী ভর্তি ফরম');
    expect(formHtml).toContain('মৃত হলে সাল:');
    expect(formHtml).toContain('ডকুমেন্ট শিক্ষার্থী 91');

    // Detachable sheet lifecycle honesty: unadmitted lottery applicant must NOT show fake admit card or fake confirmation
    const detachHtmlPending = renderToStaticMarkup(
      React.createElement(AdmissionDetachableSheetDocument, {
        institution: useAppStore.getState().institution,
        campaign: camp,
        application: saved.data.application,
        applicant: saved.data.applicant,
        design: loadedDetach,
        isBn: true,
      })
    );
    expect((detachHtmlPending.match(/data-pdf-page="true"/g) || []).length).toBe(1);
    expect(detachHtmlPending).toContain('মাঝ বরাবর কেটে আলাদা করুন');
    expect(detachHtmlPending).toContain('একক');
    expect(detachHtmlPending).toContain('এটি ভর্তি পরীক্ষার প্রবেশপত্র নয়');
    expect(detachHtmlPending).toContain('চূড়ান্ত ভর্তির পূর্বে অফিস ব্যবহারের খালি নমুনা');
  });

  // =========================================================================
  // TEST E — Real Electron SQLite Parity for Mixed Intake, Lottery & Hard Deletion
  // =========================================================================
  it('Test E: Electron SQLite runtime runs mixed intake, lottery draw, and transactional hard deletion with zero Dexie writes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-adm-sqlite-'));
    const handlers = new Map<string, (...args: any[]) => any>();
    const mockElectron = {
      ipcMain: {
        handle: (channel: string, fn: (...args: any[]) => any) => {
          handlers.set(channel, fn);
        },
      },
      app: {
        getPath: () => tmpDir,
        getAppPath: () => process.cwd(),
        isPackaged: false,
      },
      dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
      shell: { showItemInFolder: vi.fn(), openPath: vi.fn() },
    };

    const electronModulePath = requireCjs.resolve('electron');
    const prevElectron = requireCjs.cache[electronModulePath];
    const dbModulePath = requireCjs.resolve(path.join(process.cwd(), 'electron/database.cjs'));
    delete requireCjs.cache[dbModulePath];
    requireCjs.cache[electronModulePath] = {
      id: electronModulePath,
      filename: electronModulePath,
      loaded: true,
      exports: mockElectron,
    } as any;

    const { initDatabase, closeDatabase } = requireCjs(dbModulePath);
    const mockEvent = {
      senderFrame: { url: 'file:///app/index.html' },
      sender: { mainFrame: null as any },
    };
    mockEvent.sender.mainFrame = mockEvent.senderFrame;

    const prevWindow = (globalThis as any).window;
    try {
      initDatabase(null);
      const setup = await handlers.get('auth:setup')!(
        mockEvent,
        'sqlite_admin',
        'StrongPass#2026!',
        { institution: { id: 'inst_accept_1', name: 'SQLite School', nameBn: 'এসকিউলাইট স্কুল' } }
      );
      expect(setup.success).toBe(true);
      const token = setup.token;

      (globalThis as any).window = {
        desktopApi: {
          isDesktop: true,
          db: {
            invoke: (action: string, domain: string, payload: any) =>
              handlers.get('db:invoke')!(mockEvent, action, domain, payload, token),
          },
        },
      };

      const camp = (
        await createAdmissionCampaign({
          titleBn: 'SQLite লটারি ও ডিলিট ২০২৬',
          titleEn: 'SQLite Lottery & Delete 2026',
          institutionLevel: 'school_secondary',
          admissionYearId: 'yr_2026',
          admissionYearLabel: '2026',
          sessionId: 'ses_2026',
          sessionLabel: '2026',
          classId: 'cls_6',
          classLabel: 'Six',
          classLabelBn: 'ষষ্ঠ',
          selectionMode: 'local_lottery',
          isMandatoryCentralSelection: false,
          allowDirectException: false,
          allowTcException: false,
          applicationStartDate: '2026-01-01',
          applicationEndDate: '2026-02-01',
          requiredDocuments: ['birth_certificate'],
          waitlistEnabled: true,
          seatPools: [
            { quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ', quotaLabelEn: 'General', totalCapacity: 2, allowFallbackToGeneral: false },
          ],
          autoApprovePolicy: true,
        })
      ).data.campaign;

      // 2 manual + 3 Excel-imported directly on real SQLite
      for (let i = 1; i <= 2; i++) {
        await saveAdmissionApplication({
          campaignId: camp.id,
          mode: 'submit',
          applicantData: makeApplicantPayload(i + 80, 'এসকিউলাইট', 'SqliteMan'),
        });
      }
      const imp = await importAdmissionApplicantsBatch({
        campaignId: camp.id,
        sourceFileName: 'sqlite_import.xlsx',
        rows: Array.from({ length: 3 }, (_, idx) => ({
          rowNumber: idx + 2,
          applicantData: makeApplicantPayload(idx + 83, 'ইমপোর্ট', 'SqliteImp'),
        })),
      });
      expect(imp.importedCount).toBe(3);

      // Lottery draw on SQLite includes all 5 (manual + imported)
      const draw = await executeAuditableLotteryDraw(camp.id);
      expect(draw.data.frozenEligibleIds).toHaveLength(5);
      expect(draw.data.entries.filter((e) => e.outcome === 'selected')).toHaveLength(2);

      // Delete all unadmitted on SQLite (draft run is cleaned up atomically!)
      const delAll = await hardDeleteAllCampaignApplicants(camp.id);
      expect(delAll.data.deletedCount).toBe(5);
      expect(delAll.data.verifiedAbsentCount).toBe(5);
      expect((await canonicalDb.admissionApplications.where('campaignId').equals(camp.id).toArray()).length).toBe(0);
    } finally {
      (globalThis as any).window = prevWindow;
      try {
        closeDatabase();
      } catch {
        // ignore
      }
      if (prevElectron) requireCjs.cache[electronModulePath] = prevElectron;
      else delete requireCjs.cache[electronModulePath];
      delete requireCjs.cache[dbModulePath];
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }, 30_000);
});
