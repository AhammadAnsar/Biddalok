import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  UserPlus,
  FileSpreadsheet,
  Search,
  Printer,
  CheckCircle2,
  XCircle,
  RotateCcw,
  ShieldCheck,
  MonitorPlay,
  Plus,
  Clock,
  Users,
  Sparkles,
  FileText,
  Download,
  AlertTriangle,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Shuffle,
  Award,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../store/useAppStore';
import { useAuthStore } from '../store/useAuthStore';
import { hasRolePermission } from '../security/permissions';
import { DatabaseProvider } from '../db/DatabaseProvider';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionConversion,
  AdmissionDocumentCheck,
  AdmissionOffer,
  AdmissionSeatPool,
  AdmissionSelectionRun,
  AdmissionTestEntry,
  AdmissionTestPlan,
  AdmissionVisibleMethod,
  Student,
} from '../types';
import {
  auditErroneousAdmissionImports,
  computeFreeSeats,
  getAdmissionWorkspaceSnapshot,
  inspectApplicationIssues,
  resolveDuplicateApplicantReview,
  saveAdmissionApplication,
  transitionApplicationStatus,
  verifyAdmissionDocument,
} from '../services/admission/admissionCoreService';
import {
  expireOverdueOffers,
  getAdmissionOffersAndConversions,
  releaseOrCancelOffer,
} from '../services/admission/admissionEnrollmentService';
import {
  bulkVerifyApplications,
  promoteNextWaitlistedAndOptionallyConfirm,
  verifyApplicationInOneStep,
} from '../services/admission/admissionOrchestrationService';
import { getAdmissionTestWorkspace } from '../services/admission/admissionTestService';
import {
  approveSelectionRun,
  executeAuditableLotteryDraw,
  getSelectionRunsForCampaign,
  publishSelectionRun,
  verifyLotteryRunDeterminism,
} from '../services/admission/admissionSelectionService';
import { StudentEnrollmentModal } from '../components/StudentEnrollmentModal';
import { AddStudentHubModal } from '../components/AddStudentHubModal';
import { SmartImportModal } from '../components/SmartImportModal';
import { CampaignPolicyModal } from '../components/admission/CampaignPolicyModal';
import { AdmissionMethodPickerModal } from '../components/admission/AdmissionMethodPickerModal';
import { AdmissionTestWorkspace } from '../components/admission/AdmissionTestWorkspace';
import { OfficialSelectionImportPanel } from '../components/admission/OfficialSelectionImportPanel';
import { LotteryLiveDrawStudio } from '../components/admission/LotteryLiveDrawStudio';
import { FinalizeAdmissionModal } from '../components/admission/FinalizeAdmissionModal';
import { BulkConfirmAdmissionModal } from '../components/admission/BulkConfirmAdmissionModal';
import { ApplicantImportModal } from '../components/admission/ApplicantImportModal';
import {
  exportAdmissionApplicationsExcel,
  exportAdmissionConfirmationPdf,
  exportApplicantRegisterPdf,
  exportApplicationReceiptPdf,
  exportFinalAdmissionSummaryPdf,
  exportSelectionResultPdf,
} from '../utils/admissionPdfExporter';
import { generateStudentId } from '../utils/generateId';
import { toBengaliNumber } from '../utils/bengaliUtils';
import { notifyStudentAdded, toast } from '../utils/toast';
import type { ErroneousImportReconciliationReport } from '../types';

type EntryMode = 'process' | 'direct';
type StudioTab = 'applications' | 'method' | 'results';
type ResultsFilter = 'selected' | 'waitlisted' | 'admitted' | 'issues';
type AppListFilter = 'all' | 'ready' | 'issues' | 'admitted';

const METHOD_LABELS: Record<string, { bn: string; en: string }> = {
  pending: { bn: 'পদ্ধতি নির্ধারিত নয়', en: 'Method Not Set' },
  direct: { bn: 'সরাসরি ভর্তি', en: 'Direct Admission' },
  tc_transfer: { bn: 'সরাসরি ভর্তি (টিসি)', en: 'Direct Admission (TC)' },
  admission_test: { bn: 'ভর্তি পরীক্ষা', en: 'Admission Test' },
  local_lottery: { bn: 'লটারি', en: 'Lottery' },
  official_import: { bn: 'কেন্দ্রীয় ফলাফল', en: 'Central Result' },
};

const SIMPLE_STATUS_LABELS: Record<string, { bn: string; en: string; tone: string }> = {
  draft: { bn: 'খসড়া', en: 'Draft', tone: 'bg-slate-100 text-slate-700 border-slate-200' },
  submitted: { bn: 'জমা হয়েছে', en: 'Submitted', tone: 'bg-sky-50 text-sky-800 border-sky-200' },
  under_review: { bn: 'পর্যালোচনায়', en: 'In Review', tone: 'bg-amber-50 text-amber-800 border-amber-200' },
  needs_correction: { bn: 'সংশোধন প্রয়োজন', en: 'Needs Correction', tone: 'bg-orange-50 text-orange-800 border-orange-200' },
  eligible: { bn: 'প্রস্তুত (যোগ্য)', en: 'Ready (Eligible)', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  ineligible: { bn: 'অযোগ্য', en: 'Ineligible', tone: 'bg-rose-50 text-rose-800 border-rose-200' },
  withdrawn: { bn: 'প্রত্যাহারকৃত', en: 'Withdrawn', tone: 'bg-slate-100 text-slate-500 border-slate-200' },
  selected: { bn: 'নির্বাচিত', en: 'Selected', tone: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  waitlisted: { bn: 'অপেক্ষমাণ', en: 'Waiting', tone: 'bg-amber-50 text-amber-800 border-amber-200' },
  not_selected: { bn: 'অনির্বাচিত', en: 'Not Selected', tone: 'bg-slate-100 text-slate-600 border-slate-200' },
  offered: { bn: 'আসন সংরক্ষিত', en: 'Seat Reserved', tone: 'bg-violet-50 text-violet-800 border-violet-200' },
  accepted: { bn: 'ভর্তির জন্য প্রস্তুত', en: 'Ready to Admit', tone: 'bg-teal-50 text-teal-800 border-teal-200' },
  admitted: { bn: 'ভর্তি সম্পন্ন', en: 'Admitted', tone: 'bg-emerald-100 text-emerald-900 border-emerald-300' },
  cancelled: { bn: 'বাতিল', en: 'Cancelled', tone: 'bg-rose-50 text-rose-700 border-rose-200' },
};

const AdmissionEnrollment: React.FC = () => {
  const language = useAppStore((s) => s.language);
  const institution = useAppStore((s) => s.institution);
  const staff = useAppStore((s) => s.staff);
  const students = useAppStore((s) => s.students);
  const rooms = useAppStore((s) => s.rooms);
  const admissionYears = useAppStore((s) => s.admissionYears);
  const academicSessions = useAppStore((s) => s.academicSessions);
  const academicClasses = useAppStore((s) => s.academicClasses);
  const academicGroups = useAppStore((s) => s.academicGroups);
  const academicSections = useAppStore((s) => s.academicSections);
  const addStudent = useAppStore((s) => s.addStudent);
  const bulkAddStudents = useAppStore((s) => s.bulkAddStudents);

  const activeRole = useAuthStore((s) => s.activeRole);
  const allowedModules = useAuthStore((s) => s.currentUser?.allowedModules);
  const isBn = language === 'bn';

  // Granular RBAC (UI visibility only — authoritative enforcement is in services + commandBridge + SQLite)
  const canCreateStudents = hasRolePermission(activeRole, 'students:create', allowedModules);
  const canManageCampaign = hasRolePermission(activeRole, 'admission:manage_campaign', allowedModules);
  const canWriteApp = hasRolePermission(activeRole, 'admission:application_write', allowedModules);
  const canVerify = hasRolePermission(activeRole, 'admission:verify', allowedModules);
  const canManageExam = hasRolePermission(activeRole, 'admission:exam_manage', allowedModules);
  const canEnterMarks = hasRolePermission(activeRole, 'admission:marks_entry', allowedModules);
  const canApproveResults = hasRolePermission(activeRole, 'admission:approve_results', allowedModules);
  const canRunLottery = hasRolePermission(activeRole, 'admission:run_lottery', allowedModules);
  const canImportOfficial = hasRolePermission(activeRole, 'admission:import_official', allowedModules);
  const canPublish = hasRolePermission(activeRole, 'admission:publish', allowedModules);
  const canFinalize = hasRolePermission(activeRole, 'admission:finalize', allowedModules);
  const canExport = hasRolePermission(activeRole, 'admission:export', allowedModules);

  // Canonical DB state
  const [campaigns, setCampaigns] = useState<AdmissionCampaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>('');
  const [seatPools, setSeatPools] = useState<AdmissionSeatPool[]>([]);
  const [applicants, setApplicants] = useState<AdmissionApplicant[]>([]);
  const [applications, setApplications] = useState<AdmissionApplication[]>([]);
  const [documentChecks, setDocumentChecks] = useState<AdmissionDocumentCheck[]>([]);
  const [testPlans, setTestPlans] = useState<AdmissionTestPlan[]>([]);
  const [testEntries, setTestEntries] = useState<AdmissionTestEntry[]>([]);
  const [selectionRuns, setSelectionRuns] = useState<AdmissionSelectionRun[]>([]);
  const [offers, setOffers] = useState<AdmissionOffer[]>([]);
  const [conversions, setConversions] = useState<AdmissionConversion[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<boolean>(false);

  // Top-level two-choice entry mode + workspace tabs
  const [entryMode, setEntryMode] = useState<EntryMode>('process');
  const [activeTab, setActiveTab] = useState<StudioTab>('applications');
  const [appFilter, setAppFilter] = useState<AppListFilter>('all');
  const [resultsFilter, setResultsFilter] = useState<ResultsFilter>('selected');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [expandedAppId, setExpandedAppId] = useState<string | null>(null);
  const [selectedAppIds, setSelectedAppIds] = useState<string[]>([]);

  // Modals & confirmations
  const [showCampaignModal, setShowCampaignModal] = useState(false);
  const [showMethodModal, setShowMethodModal] = useState(false);
  const [showAppFormModal, setShowAppFormModal] = useState(false);
  const [showApplicantImportModal, setShowApplicantImportModal] = useState(false);
  const [editingApplication, setEditingApplication] = useState<AdmissionApplication | null>(null);
  const [showHubModal, setShowHubModal] = useState(false);
  const [showSmartModal, setShowSmartModal] = useState(false);
  const [smartPrefill, setSmartPrefill] = useState<Partial<Student> | null>(null);
  const [showDirectEnrollModal, setShowDirectEnrollModal] = useState(false);
  const [liveDrawRun, setLiveDrawRun] = useState<AdmissionSelectionRun | null>(null);
  const [confirmLotteryModal, setConfirmLotteryModal] = useState(false);
  const [bulkConfirmIds, setBulkConfirmIds] = useState<string[] | null>(null);
  const [auditReport, setAuditReport] = useState<ErroneousImportReconciliationReport | null>(null);
  const [finalizingTarget, setFinalizingTarget] = useState<{
    application: AdmissionApplication;
    applicant: AdmissionApplicant;
    offer?: AdmissionOffer | null;
  } | null>(null);

  const loadWorkspace = useCallback(
    async (preferredCampaignId?: string) => {
      try {
        const snap = await getAdmissionWorkspaceSnapshot();
        const sortedCampaigns = [...snap.campaigns].sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
        setCampaigns(sortedCampaigns);

        const targetId =
          preferredCampaignId ||
          (selectedCampaignId && sortedCampaigns.some((c) => c.id === selectedCampaignId)
            ? selectedCampaignId
            : sortedCampaigns[0]?.id || '');

        setSelectedCampaignId(targetId);

        if (!targetId) {
          setSeatPools([]);
          setApplicants([]);
          setApplications([]);
          setDocumentChecks([]);
          setTestPlans([]);
          setTestEntries([]);
          setSelectionRuns([]);
          setOffers([]);
          setConversions([]);
          return;
        }

        const [campSnap, testWs, runs, offerConv] = await Promise.all([
          getAdmissionWorkspaceSnapshot(targetId),
          getAdmissionTestWorkspace(targetId),
          getSelectionRunsForCampaign(targetId),
          getAdmissionOffersAndConversions(targetId),
        ]);

        setSeatPools(campSnap.seatPools.sort((a, b) => a.priorityOrder - b.priorityOrder));
        setApplicants(campSnap.applicants);
        setApplications(campSnap.applications.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)));
        setDocumentChecks(campSnap.documentChecks);
        setTestPlans(testWs.plans);
        setTestEntries(testWs.entries);
        setSelectionRuns(runs);
        setOffers(offerConv.offers.sort((a, b) => (b.issuedAt > a.issuedAt ? 1 : -1)));
        setConversions(offerConv.conversions.sort((a, b) => (b.convertedAt > a.convertedAt ? 1 : -1)));
      } catch (err: unknown) {
        console.error('[AdmissionStudio] Failed to load workspace:', err);
      } finally {
        setLoading(false);
      }
    },
    [selectedCampaignId]
  );

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    const unsub = DatabaseProvider.subscribe((domains) => {
      if (domains.some((d) => d.startsWith('admission'))) {
        loadWorkspace();
      }
    });
    return unsub;
  }, [loadWorkspace]);

  const activeCampaign = useMemo(
    () => campaigns.find((c) => c.id === selectedCampaignId) || null,
    [campaigns, selectedCampaignId]
  );

  const applicantMap = useMemo(
    () => new Map<string, AdmissionApplicant>(applicants.map((a) => [a.id, a])),
    [applicants]
  );
  const applicationMap = useMemo(
    () => new Map<string, AdmissionApplication>(applications.map((a) => [a.id, a])),
    [applications]
  );
  const offerByAppMap = useMemo(() => {
    const map = new Map<string, AdmissionOffer>();
    for (const o of offers) {
      if (!map.has(o.applicationId) || ['offered', 'accepted', 'admitted'].includes(o.status)) {
        map.set(o.applicationId, o);
      }
    }
    return map;
  }, [offers]);
  const conversionByAppMap = useMemo(
    () => new Map<string, AdmissionConversion>(conversions.map((c) => [c.applicationId, c])),
    [conversions]
  );
  const checksByAppMap = useMemo(() => {
    const map = new Map<string, AdmissionDocumentCheck[]>();
    for (const chk of documentChecks) {
      const list = map.get(chk.applicationId) || [];
      list.push(chk);
      map.set(chk.applicationId, list);
    }
    return map;
  }, [documentChecks]);

  // Inline exception lookup for every application (never auto-verifies documents!)
  const issuesByAppMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof inspectApplicationIssues>>();
    for (const app of applications) {
      map.set(app.id, inspectApplicationIssues(app, checksByAppMap.get(app.id) || []));
    }
    return map;
  }, [applications, checksByAppMap]);

  // Real-time authoritative seat capacity totals
  const capacityStats = useMemo(() => {
    const total = seatPools.reduce((s, p) => s + p.totalCapacity, 0);
    const confirmed = seatPools.reduce((s, p) => s + p.confirmedCount, 0);
    const reserved = seatPools.reduce((s, p) => s + p.reservedCount, 0);
    const free = seatPools.reduce((s, p) => s + computeFreeSeats(p), 0);
    return { total, confirmed, reserved, free };
  }, [seatPools]);

  const activeRun = useMemo(
    () => selectionRuns.find((r) => r.status !== 'cancelled' && r.status !== 'superseded') || selectionRuns[0] || null,
    [selectionRuns]
  );

  // Whether the campaign method is locked (cannot be changed once frozen, runs exist, offers exist, or admissions exist)
  const isMethodLocked = useMemo(() => {
    if (!activeCampaign) return true;
    if (activeCampaign.policyStatus === 'frozen' || activeCampaign.policyStatus === 'closed') return true;
    if (conversions.some((c) => c.status === 'committed')) return true;
    if (offers.some((o) => ['offered', 'accepted', 'admitted'].includes(o.status))) return true;
    if (selectionRuns.some((r) => ['draft', 'approved', 'published'].includes(r.status))) return true;
    return false;
  }, [activeCampaign, conversions, offers, selectionRuns]);

  const hasDedicatedMethodStudio =
    activeCampaign?.selectionMode === 'local_lottery' ||
    activeCampaign?.selectionMode === 'admission_test' ||
    activeCampaign?.selectionMode === 'official_import';

  // Ensure activeTab stays valid when switching campaigns
  useEffect(() => {
    if (activeTab === 'method' && !hasDedicatedMethodStudio) {
      setActiveTab('applications');
    }
    if (activeTab === 'results' && activeCampaign?.selectionMode === 'pending') {
      setActiveTab('applications');
    }
  }, [activeTab, hasDedicatedMethodStudio, activeCampaign?.selectionMode]);

  // Search-filtered applications
  const searchedApplications = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return applications;
    return applications.filter((app) => {
      const ap = applicantMap.get(app.applicantId);
      return (
        app.applicationNo.toLowerCase().includes(q) ||
        (ap?.name || '').toLowerCase().includes(q) ||
        (ap?.nameBn || '').toLowerCase().includes(q) ||
        (ap?.fatherMobile || '').includes(q) ||
        (ap?.birthRegistrationNo || '').includes(q)
      );
    });
  }, [applications, applicantMap, searchTerm]);

  // Application list filter counts & rows
  const appCounts = useMemo(() => {
    const issues = applications.filter((a) => (issuesByAppMap.get(a.id)?.length || 0) > 0).length;
    const admitted = applications.filter((a) => a.status === 'admitted').length;
    const ready = applications.filter(
      (a) =>
        !['admitted', 'withdrawn', 'cancelled', 'ineligible', 'needs_correction', 'draft'].includes(a.status) &&
        (issuesByAppMap.get(a.id)?.length || 0) === 0
    ).length;
    return { all: applications.length, ready, issues, admitted };
  }, [applications, issuesByAppMap]);

  const visibleApplications = useMemo(() => {
    return searchedApplications.filter((app) => {
      const issues = issuesByAppMap.get(app.id) || [];
      if (appFilter === 'admitted') return app.status === 'admitted';
      if (appFilter === 'issues') return issues.length > 0;
      if (appFilter === 'ready') {
        return (
          !['admitted', 'withdrawn', 'cancelled', 'ineligible', 'needs_correction', 'draft'].includes(app.status) &&
          issues.length === 0
        );
      }
      return true;
    });
  }, [searchedApplications, appFilter, issuesByAppMap]);

  // Shared Results Workspace cohorts (নির্বাচিত / অপেক্ষমাণ / ভর্তি সম্পন্ন / সমস্যা)
  const resultCohorts = useMemo(() => {
    const isDirectMode =
      activeCampaign?.selectionMode === 'direct' || activeCampaign?.selectionMode === 'tc_transfer';

    const selected = searchedApplications.filter((a) => {
      if (['selected', 'offered', 'accepted'].includes(a.status)) return true;
      if (
        isDirectMode &&
        ['submitted', 'under_review', 'eligible'].includes(a.status) &&
        (issuesByAppMap.get(a.id)?.length || 0) === 0
      ) {
        return true;
      }
      return false;
    });

    // Waitlisted sorted strictly by locked selection run rank order
    const waitlistRankMap = new Map<string, number>();
    if (activeRun) {
      for (const e of activeRun.entries) {
        if (e.outcome === 'waitlisted') {
          waitlistRankMap.set(e.applicationId, e.waitlistPosition ?? e.rank);
        }
      }
    }
    const waitlisted = searchedApplications
      .filter((a) => a.status === 'waitlisted')
      .sort((a, b) => (waitlistRankMap.get(a.id) ?? 99999) - (waitlistRankMap.get(b.id) ?? 99999));

    const admitted = searchedApplications.filter((a) => a.status === 'admitted');
    const issues = searchedApplications.filter((a) => (issuesByAppMap.get(a.id)?.length || 0) > 0);

    return { selected, waitlisted, admitted, issues, waitlistRankMap };
  }, [searchedApplications, activeCampaign?.selectionMode, issuesByAppMap, activeRun]);

  const eligibleForSelectionCount = useMemo(
    () => applications.filter((a) => a.status === 'eligible').length,
    [applications]
  );

  const submittedCleanCount = useMemo(
    () =>
      applications.filter(
        (a) =>
          ['submitted', 'under_review'].includes(a.status) &&
          (issuesByAppMap.get(a.id)?.length || 0) === 0
      ).length,
    [applications, issuesByAppMap]
  );

  // Handlers
  const toggleSelectApp = (id: string) => {
    setSelectedAppIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSaveApplicationFromForm = async (formStudentData: Partial<Student>) => {
    if (!activeCampaign) return;
    setBusyAction(true);
    try {
      const hasTcInfo = Boolean(formStudentData.prevTcNo || formStudentData.documentTc);
      const res = await saveAdmissionApplication({
        applicationId: editingApplication?.id,
        applicantId: editingApplication?.applicantId,
        campaignId: activeCampaign.id,
        mode: 'submit',
        applicantData: {
          name: formStudentData.name || '',
          nameBn: formStudentData.nameBn || '',
          birthRegistrationNo: formStudentData.birthRegistrationNo,
          dateOfBirth: formStudentData.dateOfBirth,
          gender: formStudentData.gender,
          genderId: formStudentData.genderId,
          religion: formStudentData.religion,
          religionId: formStudentData.religionId,
          nationality: formStudentData.nationality,
          nationalityId: formStudentData.nationalityId,
          bloodGroup: formStudentData.bloodGroup || '',
          bloodGroupId: formStudentData.bloodGroupId,
          disability: formStudentData.disability,
          disabilityId: formStudentData.disabilityId,
          fatherName: formStudentData.fatherName,
          fatherNameBn: formStudentData.fatherNameBn,
          fatherNid: formStudentData.fatherNid,
          fatherDob: formStudentData.fatherDob,
          fatherMobile: formStudentData.fatherMobile,
          fatherProfession: formStudentData.fatherProfession,
          fatherIncome: formStudentData.fatherIncome,
          motherName: formStudentData.motherName,
          motherNameBn: formStudentData.motherNameBn,
          motherNid: formStudentData.motherNid,
          motherDob: formStudentData.motherDob,
          motherMobile: formStudentData.motherMobile,
          motherProfession: formStudentData.motherProfession,
          motherIncome: formStudentData.motherIncome,
          parentsStatus: formStudentData.parentsStatus,
          guardianName: formStudentData.guardianName,
          guardianNameEn: formStudentData.guardianNameEn,
          guardianRelation: formStudentData.guardianRelation,
          guardianNid: formStudentData.guardianNid,
          guardianMobile: formStudentData.guardianMobile,
          divisionId: formStudentData.divisionId,
          division: formStudentData.division,
          divisionBn: formStudentData.divisionBn,
          districtId: formStudentData.districtId,
          district: formStudentData.district,
          districtBn: formStudentData.districtBn,
          upazilaId: formStudentData.upazilaId,
          upazila: formStudentData.upazila,
          upazilaBn: formStudentData.upazilaBn,
          unionId: formStudentData.unionId,
          union: formStudentData.union,
          unionBn: formStudentData.unionBn,
          postOffice: formStudentData.postOffice,
          postOfficeBn: formStudentData.postOfficeBn,
          village: formStudentData.village,
          villageBn: formStudentData.villageBn,
          para: formStudentData.para,
          houseNo: formStudentData.houseNo,
          isAddressSame: formStudentData.isAddressSame,
          presentDivisionId: formStudentData.presentDivisionId,
          presentDistrictId: formStudentData.presentDistrictId,
          presentUpazilaId: formStudentData.presentUpazilaId,
          presentVillage: formStudentData.presentVillage,
          presentPostOffice: formStudentData.presentPostOffice,
          prevSchoolId: formStudentData.prevSchoolId,
          prevSchoolName: formStudentData.prevSchoolName,
          prevClass: formStudentData.prevClass,
          prevBoardId: formStudentData.prevBoardId,
          prevBoard: formStudentData.board,
          prevPassingYear: formStudentData.passingYear,
          prevGpa: formStudentData.gpa,
          prevRegistrationNo: formStudentData.registrationNo,
          prevTcNo: formStudentData.prevTcNo,
          photo: formStudentData.photo,
          documentBirthCertificate: formStudentData.documentBirthCertificate,
          documentFatherNid: formStudentData.documentFatherNid,
          documentMotherNid: formStudentData.documentMotherNid,
          documentRegistrationCard: formStudentData.documentRegistrationCard,
          documentTc: formStudentData.documentTc,
        },
        requestedRoute: hasTcInfo && activeCampaign.allowTcException ? 'tc_transfer' : undefined,
      });

      toast.success(
        isBn
          ? `আবেদন ${res.data.application.applicationNo} সংরক্ষিত হয়েছে।`
          : `Application ${res.data.application.applicationNo} saved.`
      );
      if (res.data.duplicates.reasons.length > 0) {
        toast.error(
          isBn
            ? 'সম্ভাব্য ডুপ্লিকেট আবেদনকারী চিহ্নিত হয়েছে — তালিকা থেকে বিস্তারিত খুলে যাচাই করুন।'
            : 'Potential duplicate applicant flagged — open application details to resolve.'
        );
      }
      setShowAppFormModal(false);
      setEditingApplication(null);
      setSmartPrefill(null);
      await loadWorkspace(activeCampaign.id);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save admission application.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleQuickVerify = async (appId: string) => {
    setBusyAction(true);
    try {
      await verifyApplicationInOneStep(appId);
      toast.success(isBn ? 'আবেদনটি যাচাইকৃত ও যোগ্য হিসেবে অনুমোদিত হয়েছে।' : 'Application verified and marked eligible.');
      await loadWorkspace();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleBulkVerify = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBusyAction(true);
    try {
      const res = await bulkVerifyApplications(ids, 'Bulk verified from Applications list');
      if (res.failed.length === 0) {
        toast.success(
          isBn
            ? `${toBengaliNumber(res.succeeded.length)}টি আবেদন যাচাই সম্পন্ন হয়েছে।`
            : `${res.succeeded.length} application(s) verified.`
        );
      } else {
        toast.error(
          isBn
            ? `${toBengaliNumber(res.succeeded.length)}টি যাচাইকৃত, ${toBengaliNumber(res.failed.length)}টিতে সমস্যা রয়েছে।`
            : `${res.succeeded.length} verified, ${res.failed.length} require attention.`
        );
      }
      setSelectedAppIds([]);
      await loadWorkspace();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Bulk verification failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleTransitionWithReason = async (
    app: AdmissionApplication,
    toStatus: 'needs_correction' | 'ineligible'
  ) => {
    const reason = window.prompt(isBn ? 'কারণ উল্লেখ করুন:' : 'Enter reason:');
    if (!reason?.trim()) return;
    setBusyAction(true);
    try {
      let current = app;
      if (current.status === 'submitted') {
        const rev = await transitionApplicationStatus({
          applicationId: current.id,
          toStatus: 'under_review',
          expectedRevision: current.revision,
        });
        current = rev.data;
      }
      await transitionApplicationStatus({
        applicationId: current.id,
        toStatus,
        expectedRevision: current.revision,
        reason: reason.trim(),
      });
      toast.success(isBn ? 'আবেদনের অবস্থা হালনাগাদ হয়েছে।' : 'Application status updated.');
      await loadWorkspace();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Status update failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleExecuteLottery = async (openLiveAfter: boolean) => {
    if (!activeCampaign) return;
    setBusyAction(true);
    try {
      const res = await executeAuditableLotteryDraw(activeCampaign.id);
      setConfirmLotteryModal(false);
      toast.success(
        isBn
          ? `লটারি ড্র (${res.data.runNo}) নিরাপদে সম্পন্ন ও লক হয়েছে।`
          : `Lottery draw (${res.data.runNo}) committed and locked.`
      );
      await loadWorkspace();
      if (openLiveAfter) {
        setLiveDrawRun(res.data);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Lottery draw failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleVerifyLotteryProof = async (run: AdmissionSelectionRun) => {
    const check = await verifyLotteryRunDeterminism(run);
    if (check.verified) {
      toast.success(
        isBn
          ? `অডিট যাচাই সফল: ${run.runNo}-এর ড্র ক্রম ও SHA-256 হ্যাশ ১০০% নির্ভুল।`
          : `Audit PASSED: ${run.runNo} draw order and SHA-256 hash match 100%.`
      );
    } else {
      toast.error(check.reason || 'Lottery verification failed.');
    }
  };

  const handleApproveRun = async (run: AdmissionSelectionRun) => {
    setBusyAction(true);
    try {
      await approveSelectionRun(run.id, 'Approved by admission authority');
      toast.success(
        isBn
          ? `ফলাফল (${run.runNo}) অনুমোদিত হয়েছে। এখন নির্বাচিতদের ভর্তি নিশ্চিত করুন।`
          : `Result (${run.runNo}) approved. You can now confirm selected admissions.`
      );
      await loadWorkspace();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePublishRun = async (run: AdmissionSelectionRun) => {
    setBusyAction(true);
    try {
      await publishSelectionRun(run.id);
      toast.success(isBn ? `ফলাফল (${run.runNo}) প্রকাশিত হয়েছে।` : `Result (${run.runNo}) published.`);
      await loadWorkspace();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Publication failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePromoteNextWaitlist = async (poolId: string, confirmNow: boolean) => {
    if (!activeCampaign) return;
    let officialRef: string | undefined;
    if (activeCampaign.isMandatoryCentralSelection) {
      const entered = window.prompt(
        isBn
          ? 'সরকারি/বোর্ডের অনুমোদিত পরবর্তী রাউন্ডের স্মারক নম্বর দিন:'
          : 'Enter official next-round approval reference:'
      );
      if (!entered?.trim()) return;
      officialRef = entered.trim();
    }
    setBusyAction(true);
    try {
      const res = await promoteNextWaitlistedAndOptionallyConfirm({
        campaignId: activeCampaign.id,
        seatPoolId: poolId,
        officialRoundEvidenceRef: officialRef,
        confirmImmediately: confirmNow,
      });
      if (res.mode === 'admitted') {
        toast.success(
          isBn
            ? `অপেক্ষমাণ প্রার্থী ভর্তি সম্পন্ন! আইডি: ${res.output.student.studentId}, রোল: ${toBengaliNumber(res.output.enrollment.roll)}`
            : `Waitlisted candidate admitted! ID: ${res.output.student.studentId}, Roll: ${res.output.enrollment.roll}`
        );
      } else {
        toast.success(
          isBn
            ? `অপেক্ষমাণ প্রার্থী (${res.applicationNo})-এর জন্য আসন সংরক্ষিত হয়েছে।`
            : `Seat reserved for next waitlisted candidate (${res.applicationNo}).`
        );
      }
      await loadWorkspace();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Waitlist promotion failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleExpireOverdue = async () => {
    if (!activeCampaign) return;
    setBusyAction(true);
    try {
      const res = await expireOverdueOffers(activeCampaign.id);
      toast.success(
        isBn
          ? `${toBengaliNumber(res.expiredOfferIds.length)}টি মেয়াদোত্তীর্ণ আসন সংরক্ষণ মুক্ত হয়েছে।`
          : `Released ${res.expiredOfferIds.length} expired reservation(s).`
      );
      await loadWorkspace();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to release expired offers.');
    } finally {
      setBusyAction(false);
    }
  };

  const editingApplicantAsStudent = useMemo<Partial<Student> | null>(() => {
    if (smartPrefill) return smartPrefill;
    if (!editingApplication) return null;
    const ap = applicantMap.get(editingApplication.applicantId);
    if (!ap || !activeCampaign) return null;
    return {
      ...ap,
      class: activeCampaign.classLabel,
      classId: activeCampaign.classId,
      session: activeCampaign.sessionLabel,
      sessionId: activeCampaign.sessionId,
      year: activeCampaign.admissionYearLabel,
      board: ap.prevBoard,
      passingYear: ap.prevPassingYear,
      gpa: ap.prevGpa,
      registrationNo: ap.prevRegistrationNo,
    } as Partial<Student>;
  }, [editingApplication, applicantMap, activeCampaign, smartPrefill]);

  const handleMethodAssigned = async (method: AdmissionVisibleMethod) => {
    await loadWorkspace();
    if (method === 'direct') {
      setActiveTab('applications');
    } else {
      setActiveTab('method');
    }
  };

  const activeOffersCount = offers.filter((o) => o.status === 'offered' || o.status === 'accepted').length;

  const mandatoryCentralCampaigns = useMemo(
    () => campaigns.filter((c) => c.isMandatoryCentralSelection && c.policyStatus !== 'closed'),
    [campaigns]
  );

  const handleOpenImportAudit = async () => {
    setBusyAction(true);
    try {
      const report = await auditErroneousAdmissionImports();
      setAuditReport(report);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to run import reconciliation audit.');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Header + Two Clear New Admission Entry Choices (Always Visible by Permission) */}
      <header className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-5 py-4 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              {isBn ? 'নতুন ভর্তি' : 'New Admission'}
            </h1>
            {entryMode === 'process' && campaigns.length > 0 && (
              <select
                aria-label={isBn ? 'ভর্তি কার্যক্রম নির্বাচন' : 'Select Admission Campaign'}
                value={selectedCampaignId}
                onChange={(e) => {
                  setSelectedCampaignId(e.target.value);
                  setSelectedAppIds([]);
                  setExpandedAppId(null);
                  setActiveTab('applications');
                  loadWorkspace(e.target.value);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100 max-w-xs"
              >
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {isBn ? c.titleBn : c.titleEn} ({isBn ? toBengaliNumber(c.sessionLabel) : c.sessionLabel})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {entryMode === 'process' && activeCampaign && canWriteApp && (
              <button
                type="button"
                onClick={() => {
                  setEditingApplication(null);
                  setSmartPrefill(null);
                  setShowAppFormModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>{isBn ? 'নতুন আবেদন' : 'New Application'}</span>
              </button>
            )}

            {entryMode === 'process' && canManageCampaign && (
              <button
                type="button"
                onClick={() => setShowCampaignModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{isBn ? 'নতুন কার্যক্রম' : 'New Campaign'}</span>
              </button>
            )}

            {canManageCampaign && (
              <button
                type="button"
                disabled={busyAction}
                onClick={handleOpenImportAudit}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 text-slate-500" />
                <span>{isBn ? 'ইমপোর্ট অডিট' : 'Import Audit'}</span>
              </button>
            )}

            <Link
              to="/students/list"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 text-slate-700 dark:text-slate-200 text-xs font-semibold"
            >
              <Users className="w-4 h-4" />
              <span>{isBn ? 'শিক্ষার্থী তালিকা' : 'Students'}</span>
            </Link>
          </div>
        </div>

        {/* EXACTLY TWO CLEAR ENTRY CHOICES: A. সরাসরি ভর্তি  |  B. ভর্তি প্রক্রিয়া */}
        <div
          role="tablist"
          aria-label={isBn ? 'ভর্তির ধরন নির্বাচন' : 'Select Admission Entry Mode'}
          className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800"
        >
          {canCreateStudents && (
            <button
              type="button"
              role="tab"
              aria-selected={entryMode === 'direct'}
              onClick={() => setEntryMode('direct')}
              className={`px-4 py-3 rounded-xl border text-left transition-colors cursor-pointer ${
                entryMode === 'direct'
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50/70 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              <div className="text-sm font-bold">
                {isBn ? 'সরাসরি ভর্তি (Direct Admission)' : 'Direct Admission'}
              </div>
              <div className={`text-xs mt-0.5 ${entryMode === 'direct' ? 'text-slate-300' : 'text-slate-500'}`}>
                {isBn
                  ? 'ইতিমধ্যে ভর্তিকৃত শিক্ষার্থীদের সরাসরি নিবন্ধন বা এক্সেল ইমপোর্ট (রোল ও আইডিসহ)।'
                  : 'Enroll already-admitted students directly or import regular student spreadsheets.'}
              </div>
            </button>
          )}

          <button
            type="button"
            role="tab"
            aria-selected={entryMode === 'process'}
            onClick={() => setEntryMode('process')}
            className={`px-4 py-3 rounded-xl border text-left transition-colors cursor-pointer ${
              entryMode === 'process'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-slate-50/70 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="text-sm font-bold">
              {isBn ? 'ভর্তি প্রক্রিয়া (Admission Process)' : 'Admission Process'}
            </div>
            <div className={`text-xs mt-0.5 ${entryMode === 'process' ? 'text-slate-300' : 'text-slate-500'}`}>
              {isBn
                ? 'আবেদন সংগ্রহ ও ইমপোর্ট, লটারি, ভর্তি পরীক্ষা বা কেন্দ্রীয় ফলাফলের মাধ্যমে চূড়ান্ত ভর্তি।'
                : 'Collect or import applicants, run Lottery / Exam / Central Result, and confirm final admission.'}
            </div>
          </button>
        </div>
      </header>

      {/* =====================================================================
          ENTRY A: DIRECT ADMISSION (Regular Student Enrollment & Student Import)
         ===================================================================== */}
      {entryMode === 'direct' && canCreateStudents ? (
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'সরাসরি শিক্ষার্থী নিবন্ধন ও ইমপোর্ট' : 'Direct Regular Student Enrollment & Import'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-1 max-w-2xl">
              {isBn
                ? 'যেসব শিক্ষার্থী ইতিমধ্যে চূড়ান্তভাবে ভর্তি হয়েছেন, তাদের একক ফর্ম বা এক্সেল ফাইলের মাধ্যমে সরাসরি শিক্ষার্থী তালিকায় যুক্ত করুন। আবেদনকারী (যাদের এখনো ভর্তি চূড়ান্ত হয়নি) যুক্ত করতে “ভর্তি প্রক্রিয়া” ব্যবহার করুন।'
                : 'Use this for already-admitted students who need immediate Student ID and Class Roll allocation. For prospective applicants before selection, switch to Admission Process.'}
            </p>
          </div>

          {mandatoryCentralCampaigns.length > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  {isBn
                    ? 'সরকারি/কেন্দ্রীয় নির্বাচন বাধ্যতামূলক শ্রেণি সুরক্ষিত রয়েছে:'
                    : 'Mandatory Central Selection Policy Active:'}
                </div>
                <p className="mt-0.5">
                  {mandatoryCentralCampaigns
                    .map((c) => `${isBn ? c.classLabelBn || c.classLabel : c.classLabel} (${c.sessionLabel})`)
                    .join(', ')}{' '}
                  —{' '}
                  {isBn
                    ? 'এই শ্রেণিগুলোতে সরাসরি ভর্তি নিষিদ্ধ; “ভর্তি প্রক্রিয়া” থেকে কেন্দ্রীয় ফলাফল আমদানি করুন।'
                    : 'Direct admission is blocked for these classes; import official results under Admission Process.'}
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setShowDirectEnrollModal(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>{isBn ? 'নতুন শিক্ষার্থী ভর্তি (একক ফর্ম)' : 'Enroll Single Student'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowHubModal(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-800 dark:text-slate-100 text-sm font-semibold cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>{isBn ? 'শিক্ষার্থী ইমপোর্ট (Excel)' : 'Import Admitted Students (Excel)'}</span>
            </button>
          </div>
        </section>
      ) : !loading && !activeCampaign ? (
        /* ENTRY B Empty State — Start First Admission Campaign */
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-6 py-10 text-center space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            {isBn ? 'ভর্তি কার্যক্রম শুরু করুন' : 'Start Your First Admission Campaign'}
          </h2>
          <p className="text-sm text-slate-500 max-w-md mx-auto leading-relaxed">
            {isBn
              ? 'শ্রেণি ও আসন সংখ্যা নির্ধারণ করে আবেদন গ্রহণ বা আবেদনকারী ইমপোর্ট শুরু করুন। পরে সরাসরি ভর্তি, লটারি, ভর্তি পরীক্ষা বা কেন্দ্রীয় ফলাফল বেছে নিতে পারবেন।'
              : 'Pick a class and seat count to start collecting or importing applicants. Choose Direct Admission, Lottery, Admission Test, or Central Result whenever you are ready.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            {canManageCampaign && (
              <button
                type="button"
                onClick={() => setShowCampaignModal(true)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{isBn ? 'নতুন ভর্তি কার্যক্রম শুরু করুন' : 'Start Admission Campaign'}</span>
              </button>
            )}
          </div>
        </div>
      ) : activeCampaign ? (
        <>
          {/* Compact Campaign Status & Navigation Strip (No Redundant Cards) */}
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 px-4 py-3 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-sm text-slate-900 dark:text-slate-100">
                  {isBn ? activeCampaign.classLabelBn || activeCampaign.classLabel : activeCampaign.classLabel}
                </span>
                <span className="text-slate-400">&middot;</span>
                <span className="text-slate-600 dark:text-slate-300 font-medium">
                  {isBn ? toBengaliNumber(activeCampaign.sessionLabel) : activeCampaign.sessionLabel}
                </span>
                <span className="text-slate-400">&middot;</span>
                <span
                  className={`px-2 py-0.5 rounded font-semibold border ${
                    activeCampaign.selectionMode === 'pending'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                  }`}
                >
                  {isBn
                    ? METHOD_LABELS[activeCampaign.selectionMode]?.bn
                    : METHOD_LABELS[activeCampaign.selectionMode]?.en}
                </span>
                {canManageCampaign && !isMethodLocked && (
                  <button
                    type="button"
                    onClick={() => setShowMethodModal(true)}
                    className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-700 font-semibold cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>
                      {activeCampaign.selectionMode === 'pending'
                        ? isBn
                          ? 'পদ্ধতি নির্ধারণ করুন'
                          : 'Choose Method'
                        : isBn
                          ? 'পরিবর্তন'
                          : 'Change'}
                    </span>
                  </button>
                )}
              </div>

              {/* Authoritative Seat Figures (Tabular Numerals) */}
              <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
                <span>
                  <span className="text-slate-500">{isBn ? 'মোট আসন' : 'Seats'}: </span>
                  <strong className="text-slate-900 dark:text-slate-100">
                    {isBn ? toBengaliNumber(capacityStats.total) : capacityStats.total}
                  </strong>
                </span>
                <span>
                  <span className="text-slate-500">{isBn ? 'ভর্তি সম্পন্ন' : 'Admitted'}: </span>
                  <strong className="text-emerald-700 dark:text-emerald-400">
                    {isBn ? toBengaliNumber(capacityStats.confirmed) : capacityStats.confirmed}
                  </strong>
                </span>
                {capacityStats.reserved > 0 && (
                  <span>
                    <span className="text-slate-500">{isBn ? 'সংরক্ষিত' : 'Reserved'}: </span>
                    <strong className="text-violet-700">
                      {isBn ? toBengaliNumber(capacityStats.reserved) : capacityStats.reserved}
                    </strong>
                  </span>
                )}
                <span className="px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold">
                  {isBn ? `খালি: ${toBengaliNumber(capacityStats.free)}` : `Free: ${capacityStats.free}`}
                </span>
              </div>
            </div>

            {/* Clean Context Navigation Tabs + Next Primary Action */}
            <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'applications'}
                  onClick={() => setActiveTab('applications')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    activeTab === 'applications'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {isBn
                    ? `আবেদন তালিকা (${toBengaliNumber(applications.length)})`
                    : `Applications (${applications.length})`}
                </button>

                {hasDedicatedMethodStudio && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'method'}
                    onClick={() => setActiveTab('method')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      activeTab === 'method'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {activeCampaign.selectionMode === 'local_lottery'
                      ? isBn
                        ? 'লটারি স্টুডিও'
                        : 'Lottery Studio'
                      : activeCampaign.selectionMode === 'admission_test'
                        ? isBn
                          ? 'ভর্তি পরীক্ষা'
                          : 'Admission Test'
                        : isBn
                          ? 'সেন্ট্রাল ফলাফল'
                          : 'Central Result'}
                  </button>
                )}

                {activeCampaign.selectionMode !== 'pending' && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'results'}
                    onClick={() => setActiveTab('results')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      activeTab === 'results'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {isBn
                      ? `ফলাফল ও ভর্তি (${toBengaliNumber(resultCohorts.admitted.length)}/${toBengaliNumber(capacityStats.total)})`
                      : `Results & Admissions (${resultCohorts.admitted.length}/${capacityStats.total})`}
                  </button>
                )}
              </div>

              {/* Single Clear Next-Step Action */}
              <div className="flex flex-wrap items-center gap-2">
                {activeCampaign.selectionMode === 'pending' && canManageCampaign && applications.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowMethodModal(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>{isBn ? 'ভর্তির পদ্ধতি নির্ধারণ করুন' : 'Choose Admission Method'}</span>
                  </button>
                )}
                {activeCampaign.selectionMode === 'direct' &&
                  activeTab === 'applications' &&
                  canFinalize &&
                  resultCohorts.selected.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setBulkConfirmIds(resultCohorts.selected.map((a) => a.id))}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        {isBn
                          ? `প্রস্তুত আবেদন ভর্তি নিশ্চিত করুন (${toBengaliNumber(resultCohorts.selected.length)})`
                          : `Confirm Ready Admissions (${resultCohorts.selected.length})`}
                      </span>
                    </button>
                  )}
              </div>
            </div>
          </div>

          {/* =====================================================================
              TAB 1: ONE APPLICATION LIST (আবেদন তালিকা)
             ===================================================================== */}
          {activeTab === 'applications' && (
            <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              {/* Filter, Search & Export Toolbar */}
              <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1">
                  <div className="relative flex-1 min-w-[200px] max-w-xs">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder={isBn ? 'আবেদন নং, নাম বা মোবাইল খুঁজুন...' : 'Search app no, name, or mobile...'}
                      className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-xs">
                    {(
                      [
                        { id: 'all', bn: `সকল (${toBengaliNumber(appCounts.all)})`, en: `All (${appCounts.all})` },
                        { id: 'ready', bn: `প্রস্তুত (${toBengaliNumber(appCounts.ready)})`, en: `Ready (${appCounts.ready})` },
                        ...(appCounts.issues > 0
                          ? [{ id: 'issues' as const, bn: `সমস্যা (${toBengaliNumber(appCounts.issues)})`, en: `Issues (${appCounts.issues})` }]
                          : []),
                        { id: 'admitted', bn: `ভর্তি সম্পন্ন (${toBengaliNumber(appCounts.admitted)})`, en: `Admitted (${appCounts.admitted})` },
                      ] as Array<{ id: AppListFilter; bn: string; en: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setAppFilter(f.id)}
                        className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                          appFilter === f.id
                            ? 'bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-slate-100'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {isBn ? f.bn : f.en}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {canWriteApp && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowApplicantImportModal(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-800 text-xs font-semibold cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600" />
                        <span>{isBn ? 'আবেদনকারী ইমপোর্ট' : 'Import Applicants'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowSmartModal(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                        <span>{isBn ? 'স্মার্ট ফিল' : 'Smart Fill'}</span>
                      </button>
                    </>
                  )}
                  {canExport && applications.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          exportApplicantRegisterPdf({
                            institution,
                            staff,
                            campaign: activeCampaign,
                            applications: visibleApplications,
                            applicantMap,
                            isBn,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{isBn ? 'তালিকা PDF' : 'Register PDF'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          exportAdmissionApplicationsExcel({
                            campaign: activeCampaign,
                            applications: visibleApplications,
                            applicantMap,
                            offers,
                            conversions,
                            isBn,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Excel</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Contextual Bulk Action Bar (Shown ONLY when checkboxes selected) */}
              {selectedAppIds.length > 0 && (
                <div className="px-4 py-2.5 bg-indigo-50/70 dark:bg-indigo-950/40 border-b border-indigo-200 dark:border-indigo-900 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-indigo-950 dark:text-indigo-200">
                    {isBn
                      ? `${toBengaliNumber(selectedAppIds.length)}টি আবেদন নির্বাচিত`
                      : `${selectedAppIds.length} application(s) selected`}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {canVerify && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleBulkVerify(selectedAppIds)}
                        className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 font-semibold cursor-pointer"
                      >
                        {isBn ? 'যাচাই সম্পন্ন করুন' : 'Verify Selected'}
                      </button>
                    )}
                    {canFinalize &&
                      (activeCampaign.selectionMode === 'direct' || activeCampaign.selectionMode === 'tc_transfer') && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => setBulkConfirmIds(selectedAppIds)}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isBn ? 'ভর্তি নিশ্চিত করুন' : 'Confirm Admission'}</span>
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => setSelectedAppIds([])}
                      className="px-2 py-1 text-slate-600 hover:text-slate-900 font-medium cursor-pointer"
                    >
                      {isBn ? 'বাতিল' : 'Clear'}
                    </button>
                  </div>
                </div>
              )}

              {/* Single Unified Applications Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold">
                    <tr>
                      <th className="w-9 px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          aria-label={isBn ? 'সব নির্বাচন' : 'Select all'}
                          checked={
                            visibleApplications.length > 0 &&
                            visibleApplications.every((a) => selectedAppIds.includes(a.id))
                          }
                          onChange={(e) =>
                            setSelectedAppIds(e.target.checked ? visibleApplications.map((a) => a.id) : [])
                          }
                          className="rounded text-indigo-600"
                        />
                      </th>
                      <th className="px-3 py-2.5">{isBn ? 'আবেদন নং' : 'App No'}</th>
                      <th className="px-3 py-2.5">{isBn ? 'আবেদনকারীর নাম' : 'Applicant'}</th>
                      <th className="px-3 py-2.5">{isBn ? 'পিতা ও মোবাইল' : 'Father & Mobile'}</th>
                      <th className="px-3 py-2.5">{isBn ? 'অবস্থা / নোট' : 'Status / Notes'}</th>
                      <th className="px-3 py-2.5 text-right">{isBn ? 'কার্যক্রম' : 'Action'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {visibleApplications.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                          {applications.length === 0
                            ? isBn
                              ? 'এখনও কোনো আবেদন জমা পড়েনি। উপরের "নতুন আবেদন" বাটন দিয়ে প্রথম আবেদন যুক্ত করুন।'
                              : 'No applications yet. Click "New Application" above to add the first applicant.'
                            : isBn
                              ? 'এই ফিল্টারে কোনো আবেদন পাওয়া যায়নি।'
                              : 'No applications match this filter.'}
                        </td>
                      </tr>
                    ) : (
                      visibleApplications.map((app) => {
                        const ap = applicantMap.get(app.applicantId);
                        const conv = conversionByAppMap.get(app.id);
                        const ofr = offerByAppMap.get(app.id);
                        const checks = checksByAppMap.get(app.id) || [];
                        const issues = issuesByAppMap.get(app.id) || [];
                        const stInfo = SIMPLE_STATUS_LABELS[app.status] || SIMPLE_STATUS_LABELS.submitted;
                        const isExpanded = expandedAppId === app.id;
                        const canConfirmDirect =
                          canFinalize &&
                          ap &&
                          app.status !== 'admitted' &&
                          issues.length === 0 &&
                          (activeCampaign.selectionMode === 'direct' ||
                            app.assignedRoute === 'direct' ||
                            (app.assignedRoute === 'tc_transfer' && app.tcVerificationStatus === 'verified') ||
                            ['selected', 'offered', 'accepted'].includes(app.status));

                        return (
                          <React.Fragment key={app.id}>
                            <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                              <td className="px-3 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  aria-label={app.applicationNo}
                                  checked={selectedAppIds.includes(app.id)}
                                  onChange={() => toggleSelectApp(app.id)}
                                  className="rounded text-indigo-600"
                                />
                              </td>
                              <td className="px-3 py-2.5 font-mono font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                {app.applicationNo}
                                {app.assignedRoute === 'tc_transfer' && (
                                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[10px] font-sans font-semibold">
                                    TC
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}
                                </div>
                                {conv && (
                                  <div className="text-[11px] font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                                    ID: {conv.publicStudentId} · {isBn ? `রোল ${toBengaliNumber(conv.classRoll)}` : `Roll ${conv.classRoll}`}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="text-slate-700 dark:text-slate-300">
                                  {(isBn ? ap?.fatherNameBn : ap?.fatherName) || ap?.fatherName || '-'}
                                </div>
                                <div className="font-mono text-[11px] text-slate-500">
                                  {ap?.fatherMobile || ap?.guardianMobile || '-'}
                                </div>
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${stInfo.tone}`}>
                                    {isBn ? stInfo.bn : stInfo.en}
                                  </span>
                                  {issues.map((iss) => (
                                    <button
                                      key={iss.code}
                                      type="button"
                                      onClick={() => setExpandedAppId(isExpanded ? null : app.id)}
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                                        iss.severity === 'error'
                                          ? 'bg-rose-50 text-rose-800 border-rose-200'
                                          : 'bg-amber-50 text-amber-800 border-amber-200'
                                      }`}
                                    >
                                      <AlertTriangle className="w-3 h-3" />
                                      <span>{isBn ? iss.labelBn : iss.labelEn}</span>
                                    </button>
                                  ))}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {canConfirmDirect && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setFinalizingTarget({
                                          application: app,
                                          applicant: ap,
                                          offer: ofr || null,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      <span>{isBn ? 'ভর্তি নিশ্চিত করুন' : 'Confirm Admission'}</span>
                                    </button>
                                  )}

                                  {!canConfirmDirect &&
                                    canVerify &&
                                    ['submitted', 'under_review'].includes(app.status) &&
                                    issues.length === 0 && (
                                      <button
                                        type="button"
                                        disabled={busyAction}
                                        onClick={() => handleQuickVerify(app.id)}
                                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer"
                                      >
                                        {isBn ? 'যোগ্য করুন' : 'Verify Ready'}
                                      </button>
                                    )}

                                  {conv && ap && canExport && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        exportAdmissionConfirmationPdf({
                                          institution,
                                          staff,
                                          campaign: activeCampaign,
                                          application: app,
                                          applicant: ap,
                                          conversion: conv,
                                          isBn,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 font-semibold cursor-pointer"
                                    >
                                      <Printer className="w-3.5 h-3.5" />
                                      <span>{isBn ? 'ভর্তি সনদ' : 'Receipt'}</span>
                                    </button>
                                  )}

                                  {!conv && ap && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        exportApplicationReceiptPdf({
                                          institution,
                                          staff,
                                          campaign: activeCampaign,
                                          application: app,
                                          applicant: ap,
                                          isBn,
                                        })
                                      }
                                      title={isBn ? 'আবেদন রসিদ PDF' : 'Application Receipt PDF'}
                                      className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                                    >
                                      <FileText className="w-3.5 h-3.5" />
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => setExpandedAppId(isExpanded ? null : app.id)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                                  >
                                    <span>{issues.length > 0 ? (isBn ? 'সমাধান' : 'Resolve') : isBn ? 'বিস্তারিত' : 'Details'}</span>
                                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {/* Inline Detail & Verification Drawer (Replaces Separate Forced Verification Screen!) */}
                            {isExpanded && (
                              <tr className="bg-slate-50/80 dark:bg-slate-800/40">
                                <td colSpan={6} className="px-4 py-4 space-y-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="text-xs text-slate-600 dark:text-slate-300 space-x-3">
                                      {ap?.birthRegistrationNo && (
                                        <span>
                                          <strong>BRN:</strong> <span className="font-mono">{ap.birthRegistrationNo}</span>
                                        </span>
                                      )}
                                      {ap?.dateOfBirth && (
                                        <span>
                                          <strong>{isBn ? 'জন্ম তারিখ' : 'DOB'}:</strong> {ap.dateOfBirth}
                                        </span>
                                      )}
                                      {ap?.prevTcNo && (
                                        <span>
                                          <strong>{isBn ? 'টিসি নং' : 'TC No'}:</strong> {ap.prevTcNo}
                                        </span>
                                      )}
                                      <span>
                                        <strong>{isBn ? 'কোটা' : 'Quota'}:</strong> {app.quotaCode}
                                      </span>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2">
                                      {canWriteApp && ['draft', 'submitted', 'under_review', 'needs_correction'].includes(app.status) && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setEditingApplication(app);
                                            setShowAppFormModal(true);
                                          }}
                                          className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                                        >
                                          {isBn ? 'তথ্য সম্পাদনা' : 'Edit Form'}
                                        </button>
                                      )}
                                      {canVerify && ['submitted', 'under_review', 'needs_correction'].includes(app.status) && (
                                        <>
                                          <button
                                            type="button"
                                            disabled={busyAction}
                                            onClick={() => handleQuickVerify(app.id)}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                          >
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                            <span>{isBn ? 'যাচাই ও যোগ্য অনুমোদন' : 'Mark Eligible'}</span>
                                          </button>
                                          <button
                                            type="button"
                                            disabled={busyAction}
                                            onClick={() => handleTransitionWithReason(app, 'needs_correction')}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer"
                                          >
                                            <RotateCcw className="w-3.5 h-3.5" />
                                            <span>{isBn ? 'সংশোধন ফেরত' : 'Needs Correction'}</span>
                                          </button>
                                          <button
                                            type="button"
                                            disabled={busyAction}
                                            onClick={() => handleTransitionWithReason(app, 'ineligible')}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 font-semibold cursor-pointer"
                                          >
                                            <XCircle className="w-3.5 h-3.5" />
                                            <span>{isBn ? 'অযোগ্য' : 'Ineligible'}</span>
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </div>

                                  {/* Duplicate Resolution Inline Bar */}
                                  {app.duplicateReviewStatus === 'flagged' && canVerify && (
                                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                      <span className="text-amber-900 font-medium">
                                        {isBn
                                          ? 'সম্ভাব্য ডুপ্লিকেট বা বিদ্যমান শিক্ষার্থীর সাথে মিল পাওয়া গেছে। যাচাই করে নিষ্পত্তি করুন।'
                                          : 'Potential duplicate applicant flagged. Confirm before proceeding.'}
                                      </span>
                                      <button
                                        type="button"
                                        disabled={busyAction}
                                        onClick={async () => {
                                          setBusyAction(true);
                                          try {
                                            await resolveDuplicateApplicantReview(
                                              app.id,
                                              'resolved_new',
                                              undefined,
                                              'Verified distinct applicant by officer'
                                            );
                                            toast.success(isBn ? 'ডুপ্লিকেট পর্যালোচনা সম্পন্ন।' : 'Duplicate resolved.');
                                            await loadWorkspace();
                                          } catch (err: unknown) {
                                            toast.error(err instanceof Error ? err.message : 'Resolution failed.');
                                          } finally {
                                            setBusyAction(false);
                                          }
                                        }}
                                        className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold shrink-0 cursor-pointer"
                                      >
                                        {isBn ? 'ভিন্ন আবেদনকারী হিসেবে নিশ্চিত করুন' : 'Confirm Distinct Applicant'}
                                      </button>
                                    </div>
                                  )}

                                  {/* Inline Document & TC Verification Checklist */}
                                  {checks.length > 0 && (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                      {checks.map((chk) => (
                                        <div
                                          key={chk.id}
                                          className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2"
                                        >
                                          <div className="min-w-0">
                                            <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                                              {isBn ? chk.labelBn : chk.labelEn}
                                            </div>
                                            {chk.verifiedBy && (
                                              <div className="text-[10px] text-slate-500">
                                                {chk.verifiedBy}
                                              </div>
                                            )}
                                          </div>
                                          {canVerify ? (
                                            <select
                                              aria-label={chk.labelEn}
                                              value={chk.status}
                                              onChange={async (e) => {
                                                try {
                                                  await verifyAdmissionDocument(
                                                    chk.id,
                                                    e.target.value as AdmissionDocumentCheck['status']
                                                  );
                                                  await loadWorkspace();
                                                } catch (err: unknown) {
                                                  toast.error(err instanceof Error ? err.message : 'Update failed.');
                                                }
                                              }}
                                              className="px-2 py-1 rounded border border-slate-300 text-xs bg-white dark:bg-slate-800"
                                            >
                                              <option value="pending">{isBn ? 'অপেক্ষমাণ' : 'Pending'}</option>
                                              <option value="verified">{isBn ? 'যাচাইকৃত' : 'Verified'}</option>
                                              <option value="mismatch">{isBn ? 'অমিল' : 'Mismatch'}</option>
                                              <option value="rejected">{isBn ? 'বাতিল / জাল' : 'Rejected'}</option>
                                              <option value="missing">{isBn ? 'অনুপস্থিত' : 'Missing'}</option>
                                            </select>
                                          ) : (
                                            <span className="text-[11px] font-semibold text-slate-600">{chk.status}</span>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* =====================================================================
              TAB 2: DEDICATED METHOD STUDIO (Lottery / Admission Test / Central)
             ===================================================================== */}
          {activeTab === 'method' && (
            <section className="space-y-4">
              {/* Gentle helper if verified eligible pool is empty but clean submitted applications exist */}
              {submittedCleanCount > 0 &&
                (activeCampaign.selectionMode === 'local_lottery' ||
                  activeCampaign.selectionMode === 'admission_test') &&
                canVerify && (
                  <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <span className="text-amber-900 dark:text-amber-200 font-medium">
                      {isBn
                        ? `${toBengaliNumber(submittedCleanCount)}টি আবেদন এখনও যাচাইকৃত (যোগ্য) করা হয়নি। লটারি বা পরীক্ষায় অন্তর্ভুক্ত করতে প্রথমে যাচাই সম্পন্ন করুন।`
                        : `${submittedCleanCount} submitted application(s) are not verified eligible yet. Verify them first to include them.`}
                    </span>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() =>
                        handleBulkVerify(
                          applications
                            .filter(
                              (a) =>
                                ['submitted', 'under_review'].includes(a.status) &&
                                (issuesByAppMap.get(a.id)?.length || 0) === 0
                            )
                            .map((a) => a.id)
                        )
                      }
                      className="px-3.5 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold shrink-0 cursor-pointer"
                    >
                      {isBn
                        ? `সব প্রস্তুত আবেদন যোগ্য করুন (${toBengaliNumber(submittedCleanCount)})`
                        : `Verify All Ready (${submittedCleanCount})`}
                    </button>
                  </div>
                )}

              {/* LOTTERY STUDIO */}
              {activeCampaign.selectionMode === 'local_lottery' && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div>
                      <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                        {isBn ? 'লটারি স্টুডিও (অফিস ও লাইভ প্রজেক্টর মোড)' : 'Lottery Studio (Office & Live Projector Mode)'}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {isBn
                          ? 'যোগ্য আবেদনকারীদের মধ্য থেকে নিরাপদ লটারি একবারই সম্পন্ন ও লক হয়। লাইভ ড্র মোড কেবল সংরক্ষিত ফলাফল প্রদর্শন করে।'
                          : 'Cryptographically unbiased draw executes and locks once. Live Draw Studio reveals the committed outcome without redrawing.'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {canRunLottery && !activeRun && (
                        <button
                          type="button"
                          disabled={busyAction || eligibleForSelectionCount === 0}
                          onClick={() => setConfirmLotteryModal(true)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          <Shuffle className="w-4 h-4" />
                          <span>{isBn ? 'লটারি শুরু করুন' : 'Start Lottery'}</span>
                        </button>
                      )}

                      {activeRun && activeRun.runType === 'local_lottery' && (
                        <>
                          <button
                            type="button"
                            onClick={() => setLiveDrawRun(activeRun)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                          >
                            <MonitorPlay className="w-4 h-4" />
                            <span>{isBn ? 'লাইভ ড্র মোড (প্রজেক্টর)' : 'Live Draw Studio'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleVerifyLotteryProof(activeRun)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold cursor-pointer"
                          >
                            <ShieldCheck className="w-4 h-4" />
                            <span>{isBn ? 'ড্র যাচাই' : 'Verify Audit'}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Minimal Key Numbers */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                      <div className="text-slate-500">{isBn ? 'যোগ্য আবেদনকারী' : 'Eligible Applicants'}</div>
                      <div className="text-xl font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                        {isBn
                          ? toBengaliNumber(activeRun ? activeRun.frozenEligibleIds.length : eligibleForSelectionCount)
                          : activeRun
                            ? activeRun.frozenEligibleIds.length
                            : eligibleForSelectionCount}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                      <div className="text-slate-500">{isBn ? 'মোট / খালি আসন' : 'Total / Free Seats'}</div>
                      <div className="text-xl font-bold text-emerald-700 tabular-nums mt-0.5">
                        {isBn
                          ? `${toBengaliNumber(capacityStats.total)} / ${toBengaliNumber(capacityStats.free)}`
                          : `${capacityStats.total} / ${capacityStats.free}`}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                      <div className="text-slate-500">{isBn ? 'নির্বাচিত' : 'Selected'}</div>
                      <div className="text-xl font-bold text-indigo-700 tabular-nums mt-0.5">
                        {isBn
                          ? toBengaliNumber(
                              activeRun ? activeRun.entries.filter((e) => e.outcome === 'selected').length : 0
                            )
                          : activeRun
                            ? activeRun.entries.filter((e) => e.outcome === 'selected').length
                            : 0}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                      <div className="text-slate-500">{isBn ? 'অপেক্ষমাণ তালিকা' : 'Waiting List'}</div>
                      <div className="text-xl font-bold text-amber-700 tabular-nums mt-0.5">
                        {isBn
                          ? toBengaliNumber(
                              activeRun ? activeRun.entries.filter((e) => e.outcome === 'waitlisted').length : 0
                            )
                          : activeRun
                            ? activeRun.entries.filter((e) => e.outcome === 'waitlisted').length
                            : 0}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ADMISSION TEST STUDIO */}
              {activeCampaign.selectionMode === 'admission_test' && (
                <AdmissionTestWorkspace
                  campaign={activeCampaign}
                  plans={testPlans}
                  entries={testEntries}
                  selectionRuns={selectionRuns}
                  eligibleCount={eligibleForSelectionCount}
                  applicantMap={applicantMap}
                  applicationMap={applicationMap}
                  rooms={rooms || []}
                  institution={institution}
                  staff={staff}
                  canManageExam={canManageExam}
                  canEnterMarks={canEnterMarks}
                  canApproveResults={canApproveResults}
                  isBn={isBn}
                  onRefresh={loadWorkspace}
                  onOpenResults={() => setActiveTab('results')}
                />
              )}

              {/* CENTRAL RESULT IMPORT */}
              {activeCampaign.selectionMode === 'official_import' && (
                <OfficialSelectionImportPanel
                  campaign={activeCampaign}
                  canImport={canImportOfficial}
                  isBn={isBn}
                  onImported={loadWorkspace}
                />
              )}

              {/* Shared Selection Run Approval, Publication & Quick Next Action */}
              {activeRun && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="space-y-0.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Award className="w-4 h-4 text-indigo-600" />
                      <span className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100">
                        {activeRun.runNo}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 font-semibold">
                        {activeRun.status === 'draft'
                          ? isBn
                            ? 'অনুমোদনের অপেক্ষায়'
                            : 'Pending Approval'
                          : activeRun.status === 'approved'
                            ? isBn
                              ? 'অনুমোদিত'
                              : 'Approved'
                            : isBn
                              ? 'প্রকাশিত'
                              : 'Published'}
                      </span>
                      <span className="text-slate-600">
                        {isBn
                          ? `নির্বাচিত: ${toBengaliNumber(activeRun.entries.filter((e) => e.outcome === 'selected').length)} · অপেক্ষমাণ: ${toBengaliNumber(activeRun.entries.filter((e) => e.outcome === 'waitlisted').length)}`
                          : `Selected: ${activeRun.entries.filter((e) => e.outcome === 'selected').length} · Waiting: ${activeRun.entries.filter((e) => e.outcome === 'waitlisted').length}`}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canApproveResults && activeRun.status === 'draft' && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleApproveRun(activeRun)}
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        {isBn ? 'ফলাফল অনুমোদন করুন' : 'Approve Result'}
                      </button>
                    )}
                    {canPublish && activeRun.status === 'approved' && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handlePublishRun(activeRun)}
                        className="px-3.5 py-2 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 text-xs font-semibold cursor-pointer"
                      >
                        {isBn ? 'ফলাফল প্রকাশ করুন' : 'Publish Result'}
                      </button>
                    )}
                    {(activeRun.status === 'approved' || activeRun.status === 'published') &&
                      canFinalize &&
                      resultCohorts.selected.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('results');
                            setResultsFilter('selected');
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {isBn
                              ? `নির্বাচিতদের ভর্তি নিশ্চিত করুন (${toBengaliNumber(resultCohorts.selected.length)})`
                              : `Confirm Selected (${resultCohorts.selected.length})`}
                          </span>
                        </button>
                      )}
                    {canExport && (
                      <button
                        type="button"
                        onClick={() =>
                          exportSelectionResultPdf({
                            institution,
                            staff,
                            campaign: activeCampaign,
                            run: activeRun,
                            isBn,
                            includeAuditProof: true,
                          })
                        }
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{isBn ? 'ফলাফল PDF' : 'Result PDF'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* =====================================================================
              TAB 3: ONE SHARED RESULTS & ADMISSION LIST (ফলাফল ও ভর্তি তালিকা)
             ===================================================================== */}
          {activeTab === 'results' && (
            <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              {/* Shared Results Tabs + Context Exports */}
              <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {(
                    [
                      {
                        id: 'selected' as const,
                        bn: `নির্বাচিত (${toBengaliNumber(resultCohorts.selected.length)})`,
                        en: `Selected (${resultCohorts.selected.length})`,
                      },
                      {
                        id: 'waitlisted' as const,
                        bn: `অপেক্ষমাণ (${toBengaliNumber(resultCohorts.waitlisted.length)})`,
                        en: `Waiting (${resultCohorts.waitlisted.length})`,
                      },
                      {
                        id: 'admitted' as const,
                        bn: `ভর্তি সম্পন্ন (${toBengaliNumber(resultCohorts.admitted.length)})`,
                        en: `Admitted (${resultCohorts.admitted.length})`,
                      },
                      ...(resultCohorts.issues.length > 0
                        ? [
                            {
                              id: 'issues' as const,
                              bn: `সমস্যা/সংশোধন (${toBengaliNumber(resultCohorts.issues.length)})`,
                              en: `Issues (${resultCohorts.issues.length})`,
                            },
                          ]
                        : []),
                    ]
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setResultsFilter(tab.id)}
                      className={`px-3 py-1.5 rounded-lg font-semibold cursor-pointer ${
                        resultsFilter === tab.id
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {isBn ? tab.bn : tab.en}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {resultsFilter === 'selected' && canFinalize && resultCohorts.selected.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setBulkConfirmIds(resultCohorts.selected.map((a) => a.id))}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        {isBn
                          ? `নির্বাচিতদের ভর্তি নিশ্চিত করুন (${toBengaliNumber(resultCohorts.selected.length)})`
                          : `Confirm Selected (${resultCohorts.selected.length})`}
                      </span>
                    </button>
                  )}

                  {resultsFilter === 'waitlisted' &&
                    canApproveResults &&
                    activeCampaign.waitlistEnabled &&
                    capacityStats.free > 0 &&
                    resultCohorts.waitlisted.length > 0 &&
                    seatPools[0] && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handlePromoteNextWaitlist(seatPools[0].id, canFinalize)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>
                          {canFinalize
                            ? isBn
                              ? 'পরবর্তী অপেক্ষমাণ ভর্তি নিশ্চিত করুন'
                              : 'Confirm Next Waitlisted'
                            : isBn
                              ? 'পরবর্তী অপেক্ষমাণ অফার দিন'
                              : 'Offer Next Waitlisted'}
                        </span>
                      </button>
                    )}

                  {canApproveResults && activeOffersCount > 0 && (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={handleExpireOverdue}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>{isBn ? 'মেয়াদোত্তীর্ণ মুক্ত' : 'Release Expired'}</span>
                    </button>
                  )}

                  {canExport && activeRun && (
                    <button
                      type="button"
                      onClick={() =>
                        exportSelectionResultPdf({
                          institution,
                          staff,
                          campaign: activeCampaign,
                          run: activeRun,
                          isBn,
                          includeAuditProof: true,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>{isBn ? 'ফলাফল PDF' : 'Result PDF'}</span>
                    </button>
                  )}

                  {canExport && conversions.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        exportFinalAdmissionSummaryPdf({
                          institution,
                          staff,
                          campaign: activeCampaign,
                          seatPools,
                          conversions,
                          applicantMap,
                          applicationMap,
                          isBn,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>{isBn ? 'ভর্তি রেজিস্টার PDF' : 'Admitted Register PDF'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Results Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">
                        {resultsFilter === 'waitlisted' ? (isBn ? 'ক্রম' : 'Pos') : isBn ? 'আবেদন নং' : 'App No'}
                      </th>
                      <th className="px-4 py-2.5">{isBn ? 'প্রার্থীর নাম' : 'Candidate'}</th>
                      <th className="px-4 py-2.5">{isBn ? 'পিতা ও মোবাইল' : 'Father & Mobile'}</th>
                      <th className="px-4 py-2.5">
                        {resultsFilter === 'admitted'
                          ? isBn
                            ? 'শিক্ষার্থী আইডি ও রোল'
                            : 'Student ID & Roll'
                          : isBn
                            ? 'অবস্থা'
                            : 'Status'}
                      </th>
                      <th className="px-4 py-2.5 text-right">{isBn ? 'কার্যক্রম' : 'Action'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(() => {
                      const rows =
                        resultsFilter === 'selected'
                          ? resultCohorts.selected
                          : resultsFilter === 'waitlisted'
                            ? resultCohorts.waitlisted
                            : resultsFilter === 'admitted'
                              ? resultCohorts.admitted
                              : resultCohorts.issues;

                      if (rows.length === 0) {
                        return (
                          <tr>
                            <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                              {isBn ? 'এই তালিকায় এখনও কোনো প্রার্থী নেই।' : 'No candidates in this list yet.'}
                            </td>
                          </tr>
                        );
                      }

                      return rows.map((app, idx) => {
                        const ap = applicantMap.get(app.applicantId);
                        const ofr = offerByAppMap.get(app.id);
                        const conv = conversionByAppMap.get(app.id);
                        const issues = issuesByAppMap.get(app.id) || [];
                        const stInfo = SIMPLE_STATUS_LABELS[app.status] || SIMPLE_STATUS_LABELS.selected;
                        const waitPos = resultCohorts.waitlistRankMap.get(app.id) ?? idx + 1;

                        return (
                          <tr key={app.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="px-4 py-2.5 font-mono font-bold text-slate-900 dark:text-slate-100">
                              {resultsFilter === 'waitlisted' ? (
                                <span>
                                  W-{isBn ? toBengaliNumber(waitPos) : waitPos}{' '}
                                  <span className="text-slate-500 font-normal">({app.applicationNo})</span>
                                </span>
                              ) : (
                                app.applicationNo
                              )}
                            </td>
                            <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                              {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="text-slate-700 dark:text-slate-300">
                                {(isBn ? ap?.fatherNameBn : ap?.fatherName) || ap?.fatherName || '-'}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {ap?.fatherMobile || ap?.guardianMobile || '-'}
                              </div>
                            </td>
                            <td className="px-4 py-2.5">
                              {conv ? (
                                <span className="font-mono font-bold text-emerald-800 dark:text-emerald-400">
                                  ID: {conv.publicStudentId} · {isBn ? `রোল ${toBengaliNumber(conv.classRoll)}` : `Roll ${conv.classRoll}`}
                                </span>
                              ) : issues.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {issues.map((iss) => (
                                    <span
                                      key={iss.code}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-amber-50 text-amber-900 border-amber-200 text-[11px] font-semibold"
                                    >
                                      <AlertTriangle className="w-3 h-3" />
                                      {isBn ? iss.labelBn : iss.labelEn}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${stInfo.tone}`}>
                                  {isBn ? stInfo.bn : stInfo.en}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {resultsFilter === 'selected' && canFinalize && ap && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setFinalizingTarget({
                                        application: app,
                                        applicant: ap,
                                        offer: ofr || null,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>{isBn ? 'ভর্তি নিশ্চিত করুন' : 'Confirm Admission'}</span>
                                  </button>
                                )}

                                {resultsFilter === 'selected' &&
                                  ofr &&
                                  (ofr.status === 'offered' || ofr.status === 'accepted') &&
                                  canApproveResults && (
                                    <button
                                      type="button"
                                      disabled={busyAction}
                                      onClick={async () => {
                                        const reason = window.prompt(
                                          isBn ? 'অফার বাতিলের কারণ লিখুন:' : 'Reason for releasing reservation:'
                                        );
                                        if (!reason?.trim()) return;
                                        setBusyAction(true);
                                        try {
                                          await releaseOrCancelOffer(ofr.id, 'declined', reason.trim());
                                          toast.success(isBn ? 'আসন সংরক্ষণ মুক্ত করা হয়েছে।' : 'Seat reservation released.');
                                          await loadWorkspace();
                                        } catch (err: unknown) {
                                          toast.error(err instanceof Error ? err.message : 'Failed to release offer.');
                                        } finally {
                                          setBusyAction(false);
                                        }
                                      }}
                                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 font-semibold cursor-pointer"
                                    >
                                      {isBn ? 'আসন মুক্ত করুন' : 'Release Seat'}
                                    </button>
                                  )}

                                {resultsFilter === 'waitlisted' &&
                                  idx === 0 &&
                                  capacityStats.free > 0 &&
                                  canApproveResults &&
                                  activeCampaign.waitlistEnabled && (
                                    <button
                                      type="button"
                                      disabled={busyAction}
                                      onClick={() =>
                                        handlePromoteNextWaitlist(
                                          app.seatPoolId || seatPools[0]?.id || '',
                                          canFinalize
                                        )
                                      }
                                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
                                    >
                                      <span>{isBn ? 'পরবর্তী ভর্তি নিশ্চিত' : 'Confirm Next'}</span>
                                    </button>
                                  )}

                                {resultsFilter === 'admitted' && conv && ap && canExport && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      exportAdmissionConfirmationPdf({
                                        institution,
                                        staff,
                                        campaign: activeCampaign,
                                        application: app,
                                        applicant: ap,
                                        conversion: conv,
                                        isBn,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                                  >
                                    <Printer className="w-3.5 h-3.5" />
                                    <span>{isBn ? 'ভর্তি সনদ PDF' : 'Confirmation PDF'}</span>
                                  </button>
                                )}

                                {resultsFilter === 'issues' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setExpandedAppId(app.id);
                                      setActiveTab('applications');
                                      setAppFilter('issues');
                                    }}
                                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer"
                                  >
                                    {isBn ? 'সমাধান করুন' : 'Resolve'}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      ) : null}

      {/* =====================================================================
          MODALS & FULLSCREEN STUDIOS
         ===================================================================== */}
      {showCampaignModal && (
        <CampaignPolicyModal
          isOpen={showCampaignModal}
          onClose={() => setShowCampaignModal(false)}
          onCreated={async (newId) => {
            setSelectedCampaignId(newId);
            setActiveTab('applications');
            await loadWorkspace(newId);
          }}
          isBn={isBn}
          institution={institution}
          admissionYears={admissionYears || []}
          academicSessions={academicSessions || []}
          academicClasses={academicClasses || []}
          academicGroups={academicGroups || []}
          academicSections={academicSections || []}
        />
      )}

      {showMethodModal && activeCampaign && (
        <AdmissionMethodPickerModal
          isOpen={showMethodModal}
          onClose={() => setShowMethodModal(false)}
          campaign={activeCampaign}
          onAssigned={handleMethodAssigned}
          isBn={isBn}
        />
      )}

      {/* Concise Confirmation Dialog before Irreversible Lottery Draw */}
      {confirmLotteryModal && activeCampaign && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-md p-5 space-y-4 text-xs"
          >
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'লটারি ড্র নিশ্চিত করুন' : 'Confirm Auditable Lottery Draw'}
            </h2>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              {isBn
                ? `${toBengaliNumber(eligibleForSelectionCount)} জন যোগ্য আবেদনকারীর মধ্য থেকে ${toBengaliNumber(capacityStats.free)}টি খালি আসনের জন্য লটারি ড্র একবারই সম্পন্ন ও লক করা হবে। ড্র-এর পর ফলাফল পুনরায় চালানো যাবে না।`
                : `An unbiased cryptographic draw will run once and lock for ${eligibleForSelectionCount} eligible applicants across ${capacityStats.free} available seats. It cannot be silently redrawn.`}
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setConfirmLotteryModal(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
              >
                {isBn ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => handleExecuteLottery(false)}
                className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {isBn ? 'অফিস মোডে ড্র করুন' : 'Run in Office Mode'}
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => handleExecuteLottery(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                <MonitorPlay className="w-3.5 h-3.5" />
                <span>{isBn ? 'ড্র করে লাইভ দেখান' : 'Run & Open Live Studio'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reused Application Intake Form (`mode="application"` — NEVER creates premature Student!) */}
      {showAppFormModal && activeCampaign && (
        <StudentEnrollmentModal
          isOpen={showAppFormModal}
          mode="application"
          customTitle={
            editingApplication
              ? isBn
                ? `আবেদন সম্পাদনা — ${editingApplication.applicationNo}`
                : `Edit Application — ${editingApplication.applicationNo}`
              : isBn
                ? `নতুন ভর্তি আবেদন — ${activeCampaign.titleBn}`
                : `New Admission Application — ${activeCampaign.titleEn}`
          }
          onClose={() => {
            setShowAppFormModal(false);
            setEditingApplication(null);
            setSmartPrefill(null);
          }}
          student={editingApplicantAsStudent as Student | null}
          onSave={handleSaveApplicationFromForm}
        />
      )}

      {/* Compact Single Admission Confirmation Modal */}
      {finalizingTarget && activeCampaign && (
        <FinalizeAdmissionModal
          isOpen={Boolean(finalizingTarget)}
          onClose={() => setFinalizingTarget(null)}
          onFinalized={async () => {
            setFinalizingTarget(null);
            await loadWorkspace();
          }}
          campaign={activeCampaign}
          application={finalizingTarget.application}
          applicant={finalizingTarget.applicant}
          offer={finalizingTarget.offer}
          academicClasses={academicClasses || []}
          academicSections={academicSections || []}
          academicGroups={academicGroups || []}
          academicSessions={academicSessions || []}
          isBn={isBn}
        />
      )}

      {/* Bulk Confirmation Modal with Per-Applicant Truthful Reporting */}
      {bulkConfirmIds && activeCampaign && (
        <BulkConfirmAdmissionModal
          isOpen={Boolean(bulkConfirmIds)}
          onClose={() => setBulkConfirmIds(null)}
          onCompleted={async () => {
            setSelectedAppIds([]);
            await loadWorkspace();
          }}
          campaign={activeCampaign}
          applicationIds={bulkConfirmIds}
          freeSeats={capacityStats.free}
          isBn={isBn}
        />
      )}

      {/* Read-Only Fullscreen Live Draw Studio */}
      {liveDrawRun && activeCampaign && (
        <LotteryLiveDrawStudio
          isOpen={Boolean(liveDrawRun)}
          onClose={() => setLiveDrawRun(null)}
          onOpenResults={() => {
            setActiveTab('results');
            setResultsFilter('selected');
          }}
          institution={institution}
          campaign={activeCampaign}
          run={liveDrawRun}
          isBn={isBn}
        />
      )}

      {/* Isolated Campaign-Scoped Applicant Import (NEVER creates Student / Enrollment / Finance!) */}
      {showApplicantImportModal && activeCampaign && (
        <ApplicantImportModal
          isOpen={showApplicantImportModal}
          onClose={() => setShowApplicantImportModal(false)}
          campaign={activeCampaign}
          isBn={isBn}
          onImported={async () => {
            await loadWorkspace(activeCampaign.id);
          }}
        />
      )}

      {/* Smart Fill for Single Application Intake */}
      {showSmartModal && (
        <SmartImportModal
          isOpen={showSmartModal}
          onClose={() => setShowSmartModal(false)}
          onImport={(data) => {
            setSmartPrefill(data);
            setShowSmartModal(false);
            setShowAppFormModal(true);
          }}
        />
      )}

      {/* Regular Student Bulk Import (ONLY accessible from Entry A: Direct Admission for already-admitted students!) */}
      {showHubModal && (
        <AddStudentHubModal
          isOpen={showHubModal}
          onClose={() => setShowHubModal(false)}
          onExcelImportSubmit={async (importedList) => {
            // Enforce mandatory central selection policy: block direct import into classes locked by a central campaign
            if (mandatoryCentralCampaigns.length > 0) {
              const blocked = importedList.find((s) =>
                mandatoryCentralCampaigns.some(
                  (c) =>
                    (c.classId === s.classId || c.classLabel === s.class) &&
                    (c.sessionId === s.sessionId || c.sessionLabel === s.session)
                )
              );
              if (blocked) {
                toast.error(
                  isBn
                    ? `সরকারি বাধ্যতামূলক নির্বাচন প্রযোজ্য শ্রেণিতে (${blocked.class}) সরাসরি শিক্ষার্থী ইমপোর্ট নিষিদ্ধ।`
                    : `Direct student import is blocked for mandatory central-selection class (${blocked.class}).`
                );
                return;
              }
            }
            const existing = [...students];
            const toAdd: Student[] = [];
            for (const s of importedList) {
              const sid =
                s.studentId ||
                generateStudentId(s.class || '6', [...existing, ...toAdd], {
                  year: s.year,
                  session: s.session,
                  roll: s.roll,
                  academicClasses,
                });
              toAdd.push({ ...s, studentId: sid } as Student);
            }
            await bulkAddStudents(toAdd);
            setShowHubModal(false);
            toast.success(
              isBn
                ? `${toBengaliNumber(toAdd.length)} জন শিক্ষার্থী সফলভাবে ইমপোর্ট হয়েছে।`
                : `${toAdd.length} student(s) imported successfully.`
            );
          }}
        />
      )}

      {/* Regular Direct Single-Student Enrollment (Entry A: Direct Admission) */}
      {showDirectEnrollModal && (
        <StudentEnrollmentModal
          isOpen={showDirectEnrollModal}
          mode="enrollment"
          onClose={() => setShowDirectEnrollModal(false)}
          onSave={async (data) => {
            if (mandatoryCentralCampaigns.length > 0) {
              const locked = mandatoryCentralCampaigns.find(
                (c) =>
                  (c.classId === data.classId || c.classLabel === data.class) &&
                  (c.sessionId === data.sessionId || c.sessionLabel === data.session)
              );
              if (locked) {
                toast.error(
                  isBn
                    ? `সরকারি বাধ্যতামূলক নির্বাচন প্রযোজ্য শ্রেণিতে (${locked.classLabelBn || locked.classLabel}) সরাসরি ভর্তি নিষিদ্ধ।`
                    : `Direct enrollment is blocked for mandatory central-selection class (${locked.classLabel}).`
                );
                return;
              }
            }
            const sid =
              data.studentId ||
              generateStudentId(data.class || '6', students, {
                year: data.year,
                session: data.session,
                roll: data.roll,
                academicClasses,
              });
            await addStudent({ ...data, studentId: sid } as Student);
            notifyStudentAdded(data.nameBn || data.name || '');
            setShowDirectEnrollModal(false);
          }}
        />
      )}

      {/* Read-Only Erroneous Import Reconciliation Report Modal (Section 8) */}
      {auditReport && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden text-xs"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {isBn ? 'ভর্তি ও ইমপোর্ট সামঞ্জস্য অডিট (শুধুমাত্র পাঠযোগ্য)' : 'Admission Import Reconciliation Audit (Read-Only)'}
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {isBn
                    ? `পরীক্ষিত শিক্ষার্থী: ${toBengaliNumber(auditReport.totalStudentsChecked)} · নিশ্চিত ভর্তি কনভার্সন: ${toBengaliNumber(auditReport.confirmedConversionCount)} · পর্যালোচনা প্রয়োজন: ${toBengaliNumber(auditReport.ambiguousReviewCount)}`
                    : `Checked: ${auditReport.totalStudentsChecked} · Confirmed Conversions: ${auditReport.confirmedConversionCount} · Ambiguous Review: ${auditReport.ambiguousReviewCount}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAuditReport(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <XCircle className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3">
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 leading-relaxed">
                {auditReport.provenanceLimitationNote}
              </div>
              {auditReport.items.length === 0 ? (
                <div className="py-8 text-center text-slate-500">
                  {isBn ? 'ভর্তি কার্যক্রমের শ্রেণি/সেশনে কোনো অসামঞ্জস্যপূর্ণ শিক্ষার্থী পাওয়া যায়নি।' : 'No ambiguous student records found in campaign cohorts.'}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {auditReport.items.map((item) => (
                    <div key={item.studentId} className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {item.studentName}{' '}
                          <span className="font-mono text-slate-500">
                            (ID: {item.publicStudentId}, Roll: {item.roll})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5">{item.note}</div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 border ${
                          item.classification === 'confirmed_admission_conversion'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-amber-50 text-amber-900 border-amber-200'
                        }`}
                      >
                        {item.classification === 'confirmed_admission_conversion'
                          ? isBn
                            ? 'নিশ্চিত ভর্তি'
                            : 'Confirmed'
                          : isBn
                            ? 'অ্যাডমিন পর্যালোচনা'
                            : 'Review Needed'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setAuditReport(null)}
                className="px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer"
              >
                {isBn ? 'বন্ধ করুন' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdmissionEnrollment;
