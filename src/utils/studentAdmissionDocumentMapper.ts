/**
 * Direct Enrolled-Student -> Code-Native Official Admission Document Mapper & Exporters.
 *
 * Powers direct 1-click & bulk PDF downloads + integrated Form Design Studio (`ফরম ডিজাইন সেটিংস`)
 * straight from:
 *  - `শিক্ষার্থী → নতুন ভর্তি` (`AdmissionEnrollment.tsx`)
 *  - `শিক্ষার্থী প্রোফাইল ও তালিকা` (`Students.tsx` & `StudentProfileModal.tsx`)
 *  - `শিক্ষার্থী → ভর্তি নির্বাচন` (`AdmissionSelectionPage.tsx`)
 *
 * Strictly uses actual saved `Student`, `Enrollment`, optional `HspStipendApplication`, and
 * optional `ভর্তি পরীক্ষা` / `ভর্তি লটারি` selection records — never fabricates missing fields
 * and never creates duplicate applicant/campaign records.
 */

import React from 'react';
import {
  AcademicClass,
  AcademicGroup,
  AcademicSection,
  AcademicSession,
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionConversion,
  AdmissionFormDesignSettings,
  AdmissionSelectionEntry,
  AdmissionSelectionRun,
  AdmissionTestEntry,
  AdmissionTestPlan,
  HspStipendApplication,
  Institution,
  StaffMember,
  Student,
} from '../types';
import { canonicalDb as db } from '../db/canonicalClient';
import { findClass, findGroup, findSection, findSession } from './academicRelations';
import { normalizeStudentSiblings } from './enrollmentHelpers';
import { exportReactElementToPdf } from './institutionalPrintPdf';
import {
  AdmissionDetachableSheetDocument,
  AdmissionFormDocument,
  AdmissionOfficialDocumentProps,
} from '../components/admission/AdmissionOfficialDocuments';
import { loadSavedAdmissionFormDesign } from '../components/admission/AdmissionDocumentStudioModal';

export interface StudentSelectionSnapshot {
  testPlan?: AdmissionTestPlan | null;
  testEntry?: AdmissionTestEntry | null;
  selectionEntry?: AdmissionSelectionEntry | null;
  selectionMode?: 'admission_test' | 'local_lottery' | 'direct';
  hspApplication?: HspStipendApplication | null;
}

/**
 * Resolves any optional `ভর্তি পরীক্ষা`, `ভর্তি লটারি`, or `HSP` stipend record linked to a student ID
 * from canonical storage (read-only; never mutates database state).
 */
export async function lookupStudentSelectionContext(
  studentId: string
): Promise<StudentSelectionSnapshot> {
  try {
    const [testEntries, testPlans, selectionRuns, hspApps] = await Promise.all([
      db.admissionTestEntries.toArray().catch(() => [] as AdmissionTestEntry[]),
      db.admissionTestPlans.toArray().catch(() => [] as AdmissionTestPlan[]),
      db.admissionSelectionRuns.toArray().catch(() => [] as AdmissionSelectionRun[]),
      db.hspStipendApplications.toArray().catch(() => [] as HspStipendApplication[]),
    ]);

    const matchedTestEntry =
      testEntries.find(
        (e) => e && (e.applicantId === studentId || e.applicationId === studentId)
      ) || null;
    const matchedTestPlan = matchedTestEntry
      ? testPlans.find((p) => p && p.id === matchedTestEntry.testPlanId) || null
      : null;

    let matchedSelectionEntry: AdmissionSelectionEntry | null = null;
    let selectionMode: 'admission_test' | 'local_lottery' | 'direct' = matchedTestEntry
      ? 'admission_test'
      : 'direct';

    const sortedRuns = [...selectionRuns].sort((a, b) =>
      (b.createdAt || '') > (a.createdAt || '') ? 1 : -1
    );
    for (const run of sortedRuns) {
      if (!run || !Array.isArray(run.entries)) continue;
      const found = run.entries.find(
        (ent) => ent.applicantId === studentId || ent.applicationId === studentId
      );
      if (found) {
        matchedSelectionEntry = found;
        selectionMode = run.runType === 'local_lottery' ? 'local_lottery' : 'admission_test';
        break;
      }
    }

    const matchedHsp =
      hspApps.find((h) => h && h.studentId === studentId) || null;

    return {
      testPlan: matchedTestPlan,
      testEntry: matchedTestEntry,
      selectionEntry: matchedSelectionEntry,
      selectionMode,
      hspApplication: matchedHsp,
    };
  } catch {
    return {};
  }
}

export interface BuildStudentAdmissionDocOptions {
  student: Student;
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  academicClasses?: AcademicClass[];
  academicSections?: AcademicSection[];
  academicGroups?: AcademicGroup[];
  academicSessions?: AcademicSession[];
  selectionContext?: StudentSelectionSnapshot;
  design?: Partial<AdmissionFormDesignSettings> | null;
  isBn?: boolean;
}

/**
 * Pure, zero-fabrication mapper converting a canonical `Student` record into
 * `AdmissionOfficialDocumentProps` for the 2-page Admission Form & 1-page Detachable Sheet.
 */
export function buildAdmissionDocumentPropsFromStudent(
  opts: BuildStudentAdmissionDocOptions
): AdmissionOfficialDocumentProps {
  const {
    student,
    institution,
    staff,
    academicClasses = [],
    academicSections = [],
    academicGroups = [],
    academicSessions = [],
    selectionContext,
    design,
    isBn = true,
  } = opts;

  const instId = institution?.id || institution?.eiin || 'inst_default';
  const cls = findClass(student.classId || student.class, academicClasses);
  const sec = findSection(student.sectionId || student.section, academicSections);
  const grp = findGroup(student.groupId || student.group, academicGroups);
  const ses = findSession(student.sessionId || student.session, academicSessions);

  const classLabel = cls?.name || student.class || '';
  const classLabelBn = cls?.nameBn || student.class || '';
  const sectionLabel =
    sec?.nameBn || sec?.name || (student.section && student.section !== 'প্রযোজ্য নয়' ? student.section : '');
  const groupLabel =
    grp?.nameBn || grp?.name || (student.group && student.group !== 'প্রযোজ্য নয়' ? student.group : '');
  const sessionLabel = ses?.name || student.session || student.year || '';
  const yearLabel = student.year || student.admissionYear || sessionLabel;
  const formNumber = (student.formNo || student.studentId || '').trim();
  const appDate = student.applicationDate || '';

  const normalizedSiblings = normalizeStudentSiblings(student).map((sib, idx) => ({
    id: sib.id || `sib_${idx + 1}`,
    name: sib.nameBn || sib.name || '',
    className: sib.className || '',
    groupName: sib.groupName || '',
    sectionName: sib.sectionName || '',
    roll: sib.roll || '',
  }));

  const hsp = selectionContext?.hspApplication;
  const ver = student.documentVerification;

  const applicantView: AdmissionApplicant = {
    id: student.id,
    institutionId: instId,
    name: student.name || '',
    nameBn: student.nameBn || '',
    formNo: formNumber,
    birthRegistrationNo:
      student.birthRegistrationNo ||
      (student as unknown as Record<string, string | undefined>).birthRegNo ||
      (student as unknown as Record<string, string | undefined>).birthCertNo,
    dateOfBirth: student.dateOfBirth,
    gender: student.gender,
    genderId: student.genderId,
    religion: student.religion,
    religionId: student.religionId,
    nationality: student.nationality,
    nationalityId: student.nationalityId,
    bloodGroup: student.bloodGroup,
    bloodGroupId: student.bloodGroupId,
    disability: student.disability,
    disabilityId: student.disabilityId,
    maritalStatus: student.maritalStatus,
    maritalStatusId: student.maritalStatusId,

    fatherName: student.fatherName,
    fatherNameBn: student.fatherNameBn,
    fatherNid: student.fatherNid,
    fatherDob: student.fatherDob,
    fatherMobile: student.fatherMobile,
    fatherProfession: student.fatherProfession,
    fatherProfessionId: student.fatherProfessionId,
    fatherIncome: student.fatherIncome,
    fatherNidStatus: student.fatherNidStatus === 'unavailable' ? 'unavailable' : student.fatherNid ? 'available' : undefined,

    motherName: student.motherName,
    motherNameBn: student.motherNameBn,
    motherNid: student.motherNid,
    motherDob: student.motherDob,
    motherMobile: student.motherMobile,
    motherProfession: student.motherProfession,
    motherProfessionId: student.motherProfessionId,
    motherIncome: student.motherIncome,
    motherNidStatus: student.motherNidStatus === 'unavailable' ? 'unavailable' : student.motherNid ? 'available' : undefined,

    parentsStatus: student.parentsStatus,
    guardianName: student.guardianName,
    guardianNameEn: student.guardianNameEn,
    guardianRelation: student.guardianRelation,
    guardianRelationId: student.guardianRelationId,
    guardianNid: student.guardianNid,
    guardianDob: student.guardianDob,
    guardianMobile: student.guardianMobile,
    guardianProfession: student.guardianProfession,

    divisionId: student.divisionId,
    division: student.division,
    divisionBn: student.divisionBn,
    districtId: student.districtId,
    district: student.district,
    districtBn: student.districtBn,
    upazilaId: student.upazilaId,
    upazila: student.upazila,
    upazilaBn: student.upazilaBn,
    unionId: student.unionId,
    union: student.union || student.pourashava,
    unionBn: student.unionBn || student.pourashavaBn,
    postOffice: student.postOffice,
    postOfficeBn: student.postOfficeBn,
    postCode: student.postCode,
    village: student.village,
    villageBn: student.villageBn,
    ward: student.wardNo,
    para: student.para,
    houseNo: student.houseNo,
    permanentAddress: student.permanentAddress,

    isAddressSame: student.isAddressSame,
    presentDivisionId: student.presentDivisionId,
    presentDivision: student.presentDivision,
    presentDistrictId: student.presentDistrictId,
    presentDistrict: student.presentDistrict,
    presentUpazilaId: student.presentUpazilaId,
    presentUpazila: student.presentUpazila,
    presentUnionId: student.presentUnionId,
    presentUnion: student.presentUnion,
    presentPostOffice: student.presentPostOffice,
    presentVillage: student.presentVillage,
    presentPara: student.presentPara,
    presentHouseNo: student.presentHouseNo,
    presentAddress: student.presentAddress,

    prevSchoolId: student.prevSchoolId,
    prevSchoolName:
      student.prevSchoolName ||
      (student as unknown as Record<string, string | undefined>).prevSchool,
    prevClass: student.prevClass,
    prevBoardId: student.prevBoardId,
    prevBoard: student.prevBoard || student.board,
    prevPassingYear: student.prevPassingYear || student.passingYear,
    prevGpa: student.gpa,
    prevRegistrationNo: student.prevRegistrationNo || student.registrationNo,
    prevBoardRollNo: student.prevRoll || student.boardRollNo,
    prevTcNo: student.prevTcNo,

    photo: student.photo || student.photoUrl,
    documentBirthCertificate: student.documentBirthCertificate,
    documentFatherNid: student.documentFatherNid,
    documentMotherNid: student.documentMotherNid,
    documentRegistrationCard: student.documentRegistrationCard,
    documentTc: student.documentTc,

    hasSiblingsInSchool: normalizedSiblings.length > 0 ? true : student.hasSibling,
    siblings: normalizedSiblings,
    specialFacility:
      student.specialFacility ||
      (Array.isArray(student.specialFacilities) ? student.specialFacilities.join(', ') : undefined),
    stipendType: student.stipendEligible || student.isStipend || hsp ? 'HSP' : undefined,
    paymentAccountHolderType: hsp?.payment?.accountOwner || undefined,
    paymentAccountType: hsp?.payment?.serviceType || undefined,
    bankOrMfsName:
      hsp?.payment?.bankName ||
      hsp?.payment?.agentBankName ||
      hsp?.payment?.mfsProvider ||
      undefined,
    bankBranchName: hsp?.payment?.branchName || hsp?.payment?.agentBranchName || undefined,
    accountHolderName:
      hsp?.payment?.accountHolderName ||
      hsp?.payment?.agentAccountHolderName ||
      hsp?.payment?.mfsAccountHolderName ||
      undefined,
    accountNumber:
      hsp?.payment?.accountNumber ||
      hsp?.payment?.agentAccountNumber ||
      hsp?.payment?.mfsAccountNumber ||
      undefined,

    // Preserve historical verification evidence if present; otherwise unverified (never mandatory!)
    brnBilingualVerificationStatus:
      ver?.hasBirthCertBnEn === true
        ? 'matched'
        : ver?.hasBirthCertBnEn === false
          ? 'mismatched'
          : 'unverified',
    fatherNidVerificationStatus:
      ver?.fatherNidMatch === true
        ? 'matched'
        : ver?.fatherNidMatch === false
          ? 'mismatched'
          : 'unverified',
    motherNidVerificationStatus:
      ver?.motherNidMatch === true
        ? 'matched'
        : ver?.motherNidMatch === false
          ? 'mismatched'
          : 'unverified',

    matchedStudentId: student.id,
    revision: 1,
    createdAt: appDate || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const effectiveMode = selectionContext?.selectionMode || 'direct';
  const paidNum = Number(String(student.admissionPayment || '').replace(/[^0-9.]/g, ''));
  const paidMinor = Number.isFinite(paidNum) && paidNum > 0 ? Math.round(paidNum * 100) : 0;
  const isoDate = (appDate || new Date().toISOString()).slice(0, 10);

  const campaignView: AdmissionCampaign = {
    id: `direct_enr_${cls?.id || classLabel}_${ses?.id || sessionLabel}`,
    institutionId: instId,
    code: `${yearLabel}-${classLabel}`,
    titleBn: `${classLabelBn || classLabel} ভর্তি ${yearLabel}`,
    titleEn: `${classLabel || classLabelBn} Admission ${yearLabel}`,
    institutionLevel: 'school_secondary',
    admissionYearId: yearLabel,
    admissionYearLabel: yearLabel,
    sessionId: ses?.id || student.sessionId || sessionLabel,
    sessionLabel,
    classId: cls?.id || student.classId || classLabel,
    classLabel,
    classLabelBn,
    groupId: grp?.id || student.groupId,
    groupLabel,
    sectionId: sec?.id || student.sectionId,
    sectionLabel,
    selectionMode: effectiveMode,
    allowDirectException: true,
    allowTcException: true,
    isMandatoryCentralSelection: false,
    applicationStartDate: isoDate,
    applicationEndDate: isoDate,
    requiredDocuments: [],
    admissionFeeMinor: paidMinor > 0 ? paidMinor : undefined,
    waitlistEnabled: true,
    offerValidityDays: 7,
    tieBreakRules: [],
    policyVersion: 1,
    policyStatus: 'approved',
    revision: 1,
    createdBy: 'System',
    createdAt: appDate || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const applicationView: AdmissionApplication = {
    id: student.id,
    institutionId: instId,
    applicationNo: formNumber,
    campaignId: campaignView.id,
    applicantId: student.id,
    admissionYearId: campaignView.admissionYearId,
    sessionId: campaignView.sessionId,
    classId: campaignView.classId,
    groupId: campaignView.groupId,
    sectionId: campaignView.sectionId,
    quotaCode: 'GENERAL',
    status: 'admitted',
    assignedRoute: effectiveMode,
    applicationDate: appDate,
    tcVerificationStatus: student.prevTcNo ? 'verified' : 'not_applicable',
    duplicateReviewStatus: 'none',
    finalStudentId: student.id,
    revision: 1,
    createdBy: 'System',
    createdAt: appDate || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const conversionView: AdmissionConversion = {
    id: `conv_${student.id}`,
    institutionId: instId,
    campaignId: campaignView.id,
    applicationId: student.id,
    applicantId: student.id,
    offerId: `ofr_${student.id}`,
    seatPoolId: `pool_${campaignView.id}`,
    studentId: student.id,
    publicStudentId: student.studentId,
    enrollmentId: `enr_${student.id}_${campaignView.sessionId}`,
    sessionId: campaignView.sessionId,
    classId: campaignView.classId,
    groupId: campaignView.groupId,
    sectionId: campaignView.sectionId,
    classRoll: student.roll || '',
    selectionRoute: effectiveMode,
    idempotencyKey: `direct_${student.id}`,
    status: 'committed',
    convertedBy: 'System',
    convertedAt: appDate || new Date().toISOString(),
    revision: 1,
  };

  return {
    institution,
    staff,
    campaign: campaignView,
    application: applicationView,
    applicant: applicantView,
    documentChecks: [],
    testPlan: selectionContext?.testPlan || null,
    testEntry: selectionContext?.testEntry || null,
    selectionEntry: selectionContext?.selectionEntry || null,
    conversion: conversionView,
    confirmedStudentMeta: {
      className: classLabelBn || classLabel,
      sectionName: sectionLabel,
      classRoll: student.roll || '',
      publicStudentId: student.studentId,
      paidAmountMajor: student.admissionPayment || '',
      receiptNo: student.transactionNo || '',
      paymentMethod: student.paymentMethod || '',
    },
    design,
    isBn,
  };
}

/**
 * Downloads the 2-page Filled Official Admission Form PDF directly for an enrolled Student.
 */
export async function exportStudentAdmissionFormPdf(
  opts: Omit<BuildStudentAdmissionDocOptions, 'selectionContext' | 'design'>
): Promise<boolean> {
  const [design, selectionContext] = await Promise.all([
    loadSavedAdmissionFormDesign(opts.institution?.id || null, 'admission_form'),
    lookupStudentSelectionContext(opts.student.id),
  ]);
  const props = buildAdmissionDocumentPropsFromStudent({
    ...opts,
    selectionContext,
    design,
  });
  const fileKey = opts.student.formNo || opts.student.studentId || opts.student.id;
  return exportReactElementToPdf(
    React.createElement(AdmissionFormDocument, props),
    `admission_form_${fileKey}.pdf`,
    'portrait'
  );
}

/**
 * Downloads the 1-page Detachable Admit Card + Admission Confirmation PDF directly for an enrolled Student.
 */
export async function exportStudentDetachableSheetPdf(
  opts: Omit<BuildStudentAdmissionDocOptions, 'selectionContext' | 'design'>
): Promise<boolean> {
  const [design, selectionContext] = await Promise.all([
    loadSavedAdmissionFormDesign(opts.institution?.id || null, 'detachable_sheet'),
    lookupStudentSelectionContext(opts.student.id),
  ]);
  const props = buildAdmissionDocumentPropsFromStudent({
    ...opts,
    selectionContext,
    design,
  });
  const fileKey = opts.student.formNo || opts.student.studentId || opts.student.id;
  return exportReactElementToPdf(
    React.createElement(AdmissionDetachableSheetDocument, props),
    `admit_confirmation_${fileKey}.pdf`,
    'portrait'
  );
}

/**
 * Batch-downloads 2-page Filled Official Admission Forms in a single multi-page A4 PDF
 * for selected or filtered enrolled students (preserving explicit A4 page boundaries).
 */
export async function exportBulkStudentAdmissionFormsPdf(params: {
  students: Student[];
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  academicClasses?: AcademicClass[];
  academicSections?: AcademicSection[];
  academicGroups?: AcademicGroup[];
  academicSessions?: AcademicSession[];
  isBn?: boolean;
  filename?: string;
}): Promise<boolean> {
  if (!params.students.length) return false;
  const design = await loadSavedAdmissionFormDesign(params.institution?.id || null, 'admission_form');
  const docPropsList = await Promise.all(
    params.students.map(async (student) => {
      const selectionContext = await lookupStudentSelectionContext(student.id);
      return buildAdmissionDocumentPropsFromStudent({
        student,
        institution: params.institution,
        staff: params.staff,
        academicClasses: params.academicClasses,
        academicSections: params.academicSections,
        academicGroups: params.academicGroups,
        academicSessions: params.academicSessions,
        selectionContext,
        design,
        isBn: params.isBn,
      });
    })
  );

  return exportReactElementToPdf(
    React.createElement(
      'div',
      null,
      docPropsList.map((p) =>
        React.createElement(AdmissionFormDocument, { ...p, key: p.application.id })
      )
    ),
    params.filename || `bulk_admission_forms_${params.students.length}.pdf`,
    'portrait'
  );
}
