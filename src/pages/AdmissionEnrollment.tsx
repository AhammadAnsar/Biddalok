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
  Award,
  Sparkles,
  FileText,
  Download,
  AlertTriangle,
  ArrowRight,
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
  AdmissionUserStage,
  Student,
} from '../types';
import {
  computeFreeSeats,
  getAdmissionWorkspaceSnapshot,
  resolveDuplicateApplicantReview,
  saveAdmissionApplication,
  transitionApplicationStatus,
  verifyAdmissionDocument,
} from '../services/admission/admissionCoreService';
import {
  acceptAdmissionOffer,
  expireOverdueOffers,
  getAdmissionOffersAndConversions,
  issueAdmissionOffer,
  promoteNextWaitlistedCandidate,
  releaseOrCancelOffer,
} from '../services/admission/admissionEnrollmentService';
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
import { AdmissionTestWorkspace } from '../components/admission/AdmissionTestWorkspace';
import { OfficialSelectionImportPanel } from '../components/admission/OfficialSelectionImportPanel';
import { LotteryLiveDrawStudio } from '../components/admission/LotteryLiveDrawStudio';
import { FinalizeAdmissionModal } from '../components/admission/FinalizeAdmissionModal';
import {
  exportAdmissionApplicationsExcel,
  exportApplicantRegisterPdf,
  exportApplicationReceiptPdf,
  exportFinalAdmissionSummaryPdf,
  exportSelectionResultPdf,
} from '../utils/admissionPdfExporter';
import { generateStudentId } from '../utils/generateId';
import { toBengaliNumber } from '../utils/bengaliUtils';
import { notifyStudentAdded, toast } from '../utils/toast';

const SELECTION_MODE_LABELS: Record<string, { bn: string; en: string }> = {
  direct: { bn: 'সরাসরি ভর্তি', en: 'Direct Admission' },
  tc_transfer: { bn: 'টিসি-সহ বদলি ভর্তি', en: 'Transfer-in (TC)' },
  admission_test: { bn: 'ভর্তি পরীক্ষা ও মেধাতালিকা', en: 'Admission Test' },
  local_lottery: { bn: 'অডিটযোগ্য স্থানীয় লটারি', en: 'Auditable Local Lottery' },
  official_import: { bn: 'সরকারি / কেন্দ্রীয় ফল আমদানি', en: 'Official Central Import' },
};

const STATUS_LABELS: Record<string, { bn: string; en: string; tone: string }> = {
  draft: { bn: 'খসড়া', en: 'Draft', tone: 'bg-slate-100 text-slate-700 border-slate-200' },
  submitted: { bn: 'জমা হয়েছে', en: 'Submitted', tone: 'bg-sky-50 text-sky-800 border-sky-200' },
  under_review: { bn: 'যাচাই চলছে', en: 'Under Review', tone: 'bg-amber-50 text-amber-800 border-amber-200' },
  needs_correction: { bn: 'সংশোধন প্রয়োজন', en: 'Needs Correction', tone: 'bg-orange-50 text-orange-800 border-orange-200' },
  eligible: { bn: 'যোগ্য', en: 'Eligible', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  ineligible: { bn: 'অযোগ্য', en: 'Ineligible', tone: 'bg-rose-50 text-rose-800 border-rose-200' },
  withdrawn: { bn: 'প্রত্যাহারকৃত', en: 'Withdrawn', tone: 'bg-slate-100 text-slate-500 border-slate-200' },
  selected: { bn: 'নির্বাচিত', en: 'Selected', tone: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  waitlisted: { bn: 'অপেক্ষমাণ', en: 'Waitlisted', tone: 'bg-amber-50 text-amber-800 border-amber-200' },
  not_selected: { bn: 'অনির্বাচিত', en: 'Not Selected', tone: 'bg-slate-100 text-slate-600 border-slate-200' },
  offered: { bn: 'অফার ইস্যুকৃত', en: 'Offered', tone: 'bg-violet-50 text-violet-800 border-violet-200' },
  accepted: { bn: 'নিশ্চয়নকৃত', en: 'Accepted', tone: 'bg-teal-50 text-teal-800 border-teal-200' },
  admitted: { bn: 'চূড়ান্ত ভর্তিকৃত', en: 'Admitted', tone: 'bg-emerald-100 text-emerald-900 border-emerald-300' },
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

  // Granular RBAC checks (UI visibility only — authoritative enforcement is in services + commandBridge + SQLite!)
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

  // Core studio data loaded from canonical DB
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

  // Navigation & filter state
  const [activeStage, setActiveStage] = useState<AdmissionUserStage>('application');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [expandedAppId, setExpandedAppId] = useState<string | null>(null);

  // Modals
  const [showCampaignModal, setShowCampaignModal] = useState(false);
  const [showAppFormModal, setShowAppFormModal] = useState(false);
  const [editingApplication, setEditingApplication] = useState<AdmissionApplication | null>(null);
  const [showHubModal, setShowHubModal] = useState(false);
  const [showSmartModal, setShowSmartModal] = useState(false);
  const [smartPrefill, setSmartPrefill] = useState<Partial<Student> | null>(null);
  const [showDirectEnrollModal, setShowDirectEnrollModal] = useState(false);
  const [liveDrawRun, setLiveDrawRun] = useState<AdmissionSelectionRun | null>(null);
  const [finalizingTarget, setFinalizingTarget] = useState<{
    application: AdmissionApplication;
    applicant: AdmissionApplicant;
    offer?: AdmissionOffer | null;
  } | null>(null);

  const loadWorkspace = useCallback(async (preferredCampaignId?: string) => {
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
    } catch (err: any) {
      console.error('[AdmissionStudio] Failed to load workspace:', err);
    } finally {
      setLoading(false);
    }
  }, [selectedCampaignId]);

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

  // Real-time authoritative capacity totals
  const capacityStats = useMemo(() => {
    const total = seatPools.reduce((s, p) => s + p.totalCapacity, 0);
    const confirmed = seatPools.reduce((s, p) => s + p.confirmedCount, 0);
    const reserved = seatPools.reduce((s, p) => s + p.reservedCount, 0);
    const free = seatPools.reduce((s, p) => s + computeFreeSeats(p), 0);
    return { total, confirmed, reserved, free };
  }, [seatPools]);

  // Stage counts
  const stageCounts = useMemo(() => {
    const verification = applications.filter((a) =>
      ['submitted', 'under_review', 'needs_correction'].includes(a.status)
    ).length;
    const selection = applications.filter((a) =>
      ['eligible', 'selected', 'waitlisted'].includes(a.status)
    ).length;
    const finalAdmission = applications.filter((a) =>
      ['selected', 'offered', 'accepted', 'admitted'].includes(a.status)
    ).length;
    return {
      application: applications.length,
      verification,
      selection,
      final_admission: finalAdmission,
    };
  }, [applications]);

  const filteredApplications = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return applications.filter((app) => {
      if (!q) return true;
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

  const handleSaveApplicationFromForm = async (formStudentData: Partial<Student>) => {
    if (!activeCampaign) return;
    setBusyAction(true);
    try {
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
        requestedRoute: formStudentData.prevTcNo || formStudentData.documentTc ? 'tc_transfer' : undefined,
      });

      toast.success(
        isBn
          ? `আবেদন ${res.data.application.applicationNo} সংরক্ষিত হয়েছে (শিক্ষার্থী তালিকা অপরিবর্তিত)।`
          : `Application ${res.data.application.applicationNo} saved (not yet enrolled as Student).`
      );
      if (res.data.duplicates.reasons.length > 0) {
        toast.error(
          isBn
            ? 'সম্ভাব্য ডুপ্লিকেট আবেদনকারী পাওয়া গেছে — যাচাই ধাপে পর্যালোচনা করুন।'
            : 'Potential duplicate applicant detected — review in Verification stage.'
        );
      }
      setShowAppFormModal(false);
      setEditingApplication(null);
      setSmartPrefill(null);
      await loadWorkspace(activeCampaign.id);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save admission application.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleTransition = async (
    app: AdmissionApplication,
    toStatus: AdmissionApplication['status'],
    promptReason?: boolean
  ) => {
    let reason: string | undefined;
    if (promptReason) {
      const entered = window.prompt(
        isBn ? 'কারণ উল্লেখ করুন:' : 'Enter reason:'
      );
      if (!entered || !entered.trim()) return;
      reason = entered.trim();
    }
    setBusyAction(true);
    try {
      await transitionApplicationStatus({
        applicationId: app.id,
        toStatus,
        expectedRevision: app.revision,
        reason,
      });
      toast.success(isBn ? 'আবেদনের অবস্থা হালনাগাদ হয়েছে।' : 'Application status updated.');
      await loadWorkspace();
    } catch (err: any) {
      toast.error(err?.message || 'Status transition failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRunLottery = async () => {
    if (!activeCampaign) return;
    setBusyAction(true);
    try {
      const res = await executeAuditableLotteryDraw(activeCampaign.id);
      toast.success(
        isBn
          ? `লটারি ড্র (${res.data.runNo}) নিরাপদে সম্পন্ন ও সংরক্ষিত হয়েছে।`
          : `Auditable lottery draw (${res.data.runNo}) committed securely.`
      );
      await loadWorkspace();
    } catch (err: any) {
      toast.error(err?.message || 'Lottery draw failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleVerifyLotteryProof = async (run: AdmissionSelectionRun) => {
    const check = await verifyLotteryRunDeterminism(run);
    if (check.verified) {
      toast.success(
        isBn
          ? `ক্রিপ্টোগ্রাফিক যাচাই সফল: ${run.runNo}-এর ড্র ক্রম ও হ্যাশ ১০০% নির্ভুল ও অপরিবর্তিত।`
          : `Cryptographic verification PASSED: ${run.runNo} draw order and SHA-256 hash match 100%.`
      );
    } else {
      toast.error(check.reason || 'Lottery verification failed!');
    }
  };

  const handleApproveRun = async (run: AdmissionSelectionRun) => {
    setBusyAction(true);
    try {
      await approveSelectionRun(run.id, 'Approved by admission authority');
      toast.success(isBn ? `ফলাফল (${run.runNo}) অনুমোদিত হয়েছে।` : `Selection run ${run.runNo} approved.`);
      await loadWorkspace();
    } catch (err: any) {
      toast.error(err?.message || 'Run approval failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePublishRun = async (run: AdmissionSelectionRun) => {
    setBusyAction(true);
    try {
      await publishSelectionRun(run.id);
      toast.success(isBn ? `ফলাফল (${run.runNo}) প্রকাশিত হয়েছে।` : `Selection run ${run.runNo} published.`);
      await loadWorkspace();
    } catch (err: any) {
      toast.error(err?.message || 'Run publication failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleIssueOffer = async (app: AdmissionApplication, selectionRunId?: string) => {
    setBusyAction(true);
    try {
      const res = await issueAdmissionOffer({
        applicationId: app.id,
        seatPoolId: app.seatPoolId,
        selectionRunId,
      });
      toast.success(
        isBn
          ? `আসন সংরক্ষণ ও অফার (${res.data.offer.offerNo}) ইস্যু হয়েছে।`
          : `Seat reserved and offer (${res.data.offer.offerNo}) issued.`
      );
      await loadWorkspace();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to issue offer.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePromoteWaitlist = async (poolId: string) => {
    if (!activeCampaign) return;
    let officialRef: string | undefined;
    if (activeCampaign.isMandatoryCentralSelection) {
      const entered = window.prompt(
        isBn
          ? 'সরকারি/বোর্ডের অনুমোদিত পরবর্তী রাউন্ডের স্মারক/রেফারেন্স নম্বর দিন:'
          : 'Enter official next-round approval reference:'
      );
      if (!entered?.trim()) return;
      officialRef = entered.trim();
    }
    setBusyAction(true);
    try {
      const res = await promoteNextWaitlistedCandidate({
        campaignId: activeCampaign.id,
        seatPoolId: poolId,
        officialRoundEvidenceRef: officialRef,
      });
      toast.success(
        isBn
          ? `অপেক্ষমাণ তালিকা থেকে অফার (${res.data.offer.offerNo}) ইস্যু হয়েছে।`
          : `Waitlist candidate promoted with offer ${res.data.offer.offerNo}.`
      );
      await loadWorkspace();
    } catch (err: any) {
      toast.error(err?.message || 'Waitlist promotion failed.');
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
          ? `${toBengaliNumber(res.expiredOfferIds.length)}টি মেয়াদোত্তীর্ণ অফারের আসন মুক্ত করা হয়েছে।`
          : `Released ${res.expiredOfferIds.length} expired offer reservation(s).`
      );
      await loadWorkspace();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to release expired offers.');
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

  const stages: Array<{ id: AdmissionUserStage; bn: string; en: string; count: number }> = [
    { id: 'application', bn: '১. আবেদন', en: '1. Application', count: stageCounts.application },
    { id: 'verification', bn: '২. যাচাই', en: '2. Verification', count: stageCounts.verification },
    { id: 'selection', bn: '৩. নির্বাচন', en: '3. Selection', count: stageCounts.selection },
    { id: 'final_admission', bn: '৪. চূড়ান্ত ভর্তি', en: '4. Final Admission', count: stageCounts.final_admission },
  ];

  const activeRun = selectionRuns.find((r) => r.status !== 'cancelled' && r.status !== 'superseded') || selectionRuns[0] || null;

  return (
    <div className="space-y-5">
      {/* Studio Header — Clean, High-Contrast, Zero Clutter */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            {isBn ? 'ভর্তি স্টুডিও (Universal Admission Studio)' : 'Universal Admission Studio'}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {isBn
              ? 'একবার আবেদন সংগ্রহ, অফিস যাচাই, অনুমোদিত নির্বাচন এবং চূড়ান্ত ভর্তি — এক সমন্বিত প্রবাহে।'
              : 'Single canonical workflow from application and verification through authorized selection to final student enrollment.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {campaigns.length > 0 && (
            <select
              aria-label={isBn ? 'ভর্তি কার্যক্রম নির্বাচন' : 'Select Admission Cycle'}
              value={selectedCampaignId}
              onChange={(e) => {
                setSelectedCampaignId(e.target.value);
                loadWorkspace(e.target.value);
              }}
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 max-w-xs"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {isBn ? c.titleBn : c.titleEn}
                </option>
              ))}
            </select>
          )}

          {canManageCampaign && (
            <button
              type="button"
              onClick={() => setShowCampaignModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{isBn ? 'নতুন কার্যক্রম' : 'New Cycle'}</span>
            </button>
          )}

          {activeCampaign && canWriteApp && (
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

          {canFinalize && (
            <button
              type="button"
              onClick={() => setShowHubModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>{isBn ? 'বাল্ক ইমপোর্ট' : 'Bulk Import'}</span>
            </button>
          )}

          <Link
            to="/students/list"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold"
          >
            <Users className="w-4 h-4" />
            <span>{isBn ? 'ভর্তিকৃত শিক্ষার্থী' : 'Students'}</span>
          </Link>
        </div>
      </div>

      {/* Empty State when no Admission Cycle exists yet */}
      {!loading && !activeCampaign ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            {isBn ? 'কোনো ভর্তি কার্যক্রম এখনও তৈরি হয়নি' : 'No Admission Cycle Configured Yet'}
          </h2>
          <p className="text-sm text-slate-500 max-w-lg mx-auto">
            {isBn
              ? 'আবেদন গ্রহণ, যাচাই, ভর্তি পরীক্ষা, অডিটযোগ্য লটারি বা সরকারি ফলাফল আমদানি শুরু করতে প্রথমে একটি ভর্তি কার্যক্রম ও আসন নীতিমালা তৈরি করুন।'
              : 'Create an admission cycle with academic target, authorized selection policy, and seat pools to start accepting applications.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {canManageCampaign && (
              <button
                type="button"
                onClick={() => setShowCampaignModal(true)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{isBn ? 'প্রথম ভর্তি কার্যক্রম তৈরি করুন' : 'Create First Admission Cycle'}</span>
              </button>
            )}
            {canFinalize && (
              <button
                type="button"
                onClick={() => setShowDirectEnrollModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>{isBn ? 'সরাসরি অফিস ভর্তি (Legacy Direct)' : 'Direct Office Enrollment'}</span>
              </button>
            )}
          </div>
        </div>
      ) : activeCampaign ? (
        <>
          {/* Active Campaign Policy & Authoritative Seat Capacity Bar */}
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">
                  {activeCampaign.code}
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {isBn ? activeCampaign.classLabelBn || activeCampaign.classLabel : activeCampaign.classLabel} &middot;{' '}
                  {isBn ? toBengaliNumber(activeCampaign.sessionLabel) : activeCampaign.sessionLabel}
                </span>
                <span className="px-2 py-0.5 rounded text-xs font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200">
                  {isBn
                    ? SELECTION_MODE_LABELS[activeCampaign.selectionMode]?.bn
                    : SELECTION_MODE_LABELS[activeCampaign.selectionMode]?.en}
                </span>
                {activeCampaign.isMandatoryCentralSelection && (
                  <span className="px-2 py-0.5 rounded text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                    {isBn ? 'সরকারি বাধ্যতামূলক নির্বাচন' : 'Mandatory Central Policy'}
                  </span>
                )}
              </div>
              {activeCampaign.circularRef && (
                <p className="text-xs text-slate-500">
                  {activeCampaign.authorityName ? `${activeCampaign.authorityName} · ` : ''}
                  {isBn ? `স্মারক: ${activeCampaign.circularRef}` : `Ref: ${activeCampaign.circularRef}`}
                </p>
              )}
            </div>

            {/* Authoritative Capacity Formula Strip */}
            <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
              <div>
                <span className="text-slate-500">{isBn ? 'মোট আসন' : 'Capacity'}: </span>
                <strong className="text-slate-900 dark:text-slate-100 text-sm">
                  {isBn ? toBengaliNumber(capacityStats.total) : capacityStats.total}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">{isBn ? 'চূড়ান্ত ভর্তি' : 'Confirmed'}: </span>
                <strong className="text-emerald-700 text-sm">
                  {isBn ? toBengaliNumber(capacityStats.confirmed) : capacityStats.confirmed}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">{isBn ? 'সংরক্ষিত অফার' : 'Reserved'}: </span>
                <strong className="text-violet-700 text-sm">
                  {isBn ? toBengaliNumber(capacityStats.reserved) : capacityStats.reserved}
                </strong>
              </div>
              <div className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold">
                {isBn ? `খালি: ${toBengaliNumber(capacityStats.free)}` : `Free: ${capacityStats.free}`}
              </div>
            </div>
          </div>

          {/* 4-Stage Pipeline Switcher */}
          <nav
            aria-label={isBn ? 'ভর্তি ধাপসমূহ' : 'Admission Stages'}
            className="grid grid-cols-2 lg:grid-cols-4 gap-2"
          >
            {stages.map((st) => {
              const isActive = activeStage === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setActiveStage(st.id)}
                  className={`px-4 py-3 rounded-xl border text-left transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                    isActive
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <span className="text-xs sm:text-sm font-bold">{isBn ? st.bn : st.en}</span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-xs font-bold tabular-nums ${
                      isActive ? 'bg-white/15 text-white' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {isBn ? toBengaliNumber(st.count) : st.count}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* STAGE 1: APPLICATION (আবেদন) */}
          {activeStage === 'application' && (
            <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder={isBn ? 'আবেদন নম্বর, নাম, মোবাইল বা BRN খুঁজুন...' : 'Search app no, name, mobile, or BRN...'}
                    className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canWriteApp && (
                    <button
                      type="button"
                      onClick={() => setShowSmartModal(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                      <span>{isBn ? 'স্মার্ট ফিল' : 'Smart Fill'}</span>
                    </button>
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
                            applications: filteredApplications,
                            applicantMap,
                            isBn,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{isBn ? 'তালিকা PDF' : 'Register PDF'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          exportAdmissionApplicationsExcel({
                            campaign: activeCampaign,
                            applications: filteredApplications,
                            applicantMap,
                            offers,
                            conversions,
                            isBn,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Excel</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold">
                    <tr>
                      <th className="px-4 py-3">{isBn ? 'আবেদন নম্বর' : 'App No'}</th>
                      <th className="px-4 py-3">{isBn ? 'আবেদনকারীর নাম' : 'Applicant Name'}</th>
                      <th className="px-4 py-3">{isBn ? 'পিতা / মোবাইল' : 'Father / Mobile'}</th>
                      <th className="px-4 py-3">{isBn ? 'কোটা ও পথ' : 'Quota & Route'}</th>
                      <th className="px-4 py-3">{isBn ? 'বর্তমান অবস্থা' : 'Status'}</th>
                      <th className="px-4 py-3 text-right">{isBn ? 'পরবর্তী কাজ' : 'Next Action'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredApplications.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                          {isBn
                            ? 'এই ভর্তি কার্যক্রমে এখনও কোনো আবেদন জমা পড়েনি। উপরের "নতুন আবেদন" বাটন ব্যবহার করুন।'
                            : 'No applications recorded in this cycle yet. Click "New Application" to begin.'}
                        </td>
                      </tr>
                    ) : (
                      filteredApplications.map((app) => {
                        const ap = applicantMap.get(app.applicantId);
                        const stInfo = STATUS_LABELS[app.status] || STATUS_LABELS.draft;
                        return (
                          <tr key={app.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-3 font-mono font-bold text-slate-900 dark:text-slate-100">
                              {app.applicationNo}
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-semibold text-slate-900 dark:text-slate-100">
                                {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}
                              </div>
                              {ap?.birthRegistrationNo && (
                                <div className="text-[11px] font-mono text-slate-500">
                                  BRN: {ap.birthRegistrationNo}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div className="text-slate-700 dark:text-slate-300">
                                {(isBn ? ap?.fatherNameBn : ap?.fatherName) || ap?.fatherName || '-'}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {ap?.fatherMobile || ap?.guardianMobile || '-'}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span className="font-semibold text-slate-700">{app.quotaCode}</span>
                              <div className="text-[11px] text-slate-500">
                                {isBn
                                  ? SELECTION_MODE_LABELS[app.assignedRoute]?.bn
                                  : SELECTION_MODE_LABELS[app.assignedRoute]?.en}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${stInfo.tone}`}>
                                {isBn ? stInfo.bn : stInfo.en}
                              </span>
                              {app.duplicateReviewStatus === 'flagged' && (
                                <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700">
                                  <AlertTriangle className="w-3 h-3" />
                                  <span>{isBn ? 'ডুপ্লিকেট পর্যালোচনা' : 'Duplicate Review'}</span>
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {ap && (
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
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                                    title={isBn ? 'রসিদ PDF' : 'Receipt PDF'}
                                  >
                                    <FileText className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {canWriteApp && ['draft', 'submitted', 'needs_correction'].includes(app.status) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingApplication(app);
                                      setShowAppFormModal(true);
                                    }}
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                                  >
                                    {isBn ? 'সম্পাদনা' : 'Edit'}
                                  </button>
                                )}
                                {canVerify && ['submitted', 'under_review', 'needs_correction'].includes(app.status) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setExpandedAppId(app.id);
                                      setActiveStage('verification');
                                    }}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                  >
                                    <span>{isBn ? 'আবেদন যাচাই' : 'Verify'}</span>
                                    <ArrowRight className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* STAGE 2: VERIFICATION (যাচাই) */}
          {activeStage === 'verification' && (
            <section className="space-y-3">
              {filteredApplications
                .filter((a) => !['draft', 'admitted', 'withdrawn', 'cancelled'].includes(a.status))
                .map((app) => {
                  const ap = applicantMap.get(app.applicantId);
                  const checks = checksByAppMap.get(app.id) || [];
                  const isOpen = expandedAppId === app.id || app.status === 'submitted' || app.status === 'under_review';
                  const stInfo = STATUS_LABELS[app.status] || STATUS_LABELS.submitted;

                  return (
                    <div
                      key={app.id}
                      className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="font-mono font-bold text-sm text-slate-900 dark:text-slate-100">
                            {app.applicationNo}
                          </span>
                          <span className="font-semibold text-sm text-slate-800 dark:text-slate-200 truncate">
                            {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}
                          </span>
                          <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${stInfo.tone}`}>
                            {isBn ? stInfo.bn : stInfo.en}
                          </span>
                          {app.assignedRoute === 'tc_transfer' && (
                            <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-semibold">
                              TC: {app.tcVerificationStatus}
                            </span>
                          )}
                        </div>

                        {canVerify && (
                          <div className="flex flex-wrap items-center gap-2">
                            {app.status === 'submitted' && (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => handleTransition(app, 'under_review')}
                                className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                              >
                                {isBn ? 'যাচাই শুরু করুন' : 'Start Review'}
                              </button>
                            )}
                            {app.status === 'under_review' && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleTransition(app, 'eligible')}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>{isBn ? 'যোগ্য অনুমোদন' : 'Mark Eligible'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleTransition(app, 'needs_correction', true)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>{isBn ? 'সংশোধন ফেরত' : 'Needs Correction'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => handleTransition(app, 'ineligible', true)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-semibold cursor-pointer"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>{isBn ? 'অযোগ্য' : 'Ineligible'}</span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Duplicate Review Warning */}
                      {app.duplicateReviewStatus === 'flagged' && canVerify && (
                        <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="text-amber-900 font-medium">
                            {isBn
                              ? 'সম্ভাব্য ডুপ্লিকেট বা বিদ্যমান শিক্ষার্থীর সাথে মিল পাওয়া গেছে। যাচাই করে নিষ্পত্তি করুন।'
                              : 'Potential duplicate applicant or existing student match flagged. Resolve before marking eligible.'}
                          </div>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={async () => {
                              setBusyAction(true);
                              try {
                                await resolveDuplicateApplicantReview(app.id, 'resolved_new', undefined, 'Verified distinct applicant');
                                toast.success(isBn ? 'ডুপ্লিকেট পর্যালোচনা সম্পন্ন হয়েছে।' : 'Duplicate review resolved.');
                                await loadWorkspace();
                              } catch (err: any) {
                                toast.error(err?.message || 'Resolution failed.');
                              } finally {
                                setBusyAction(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold shrink-0 cursor-pointer"
                          >
                            {isBn ? 'নতুন আবেদনকারী হিসেবে নিশ্চিত করুন' : 'Confirm as Distinct Applicant'}
                          </button>
                        </div>
                      )}

                      {/* Document Checklist */}
                      {isOpen && checks.length > 0 && (
                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {checks.map((chk) => (
                            <div
                              key={chk.id}
                              className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                                  {isBn ? chk.labelBn : chk.labelEn}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {chk.status} {chk.verifiedBy ? `· ${chk.verifiedBy}` : ''}
                                </div>
                              </div>
                              {canVerify && (
                                <select
                                  aria-label={chk.labelEn}
                                  value={chk.status}
                                  onChange={async (e) => {
                                    try {
                                      await verifyAdmissionDocument(chk.id, e.target.value as any);
                                      await loadWorkspace();
                                    } catch (err: any) {
                                      toast.error(err?.message || 'Update failed.');
                                    }
                                  }}
                                  className="px-2 py-1 rounded border border-slate-300 text-xs bg-white"
                                >
                                  <option value="pending">{isBn ? 'অপেক্ষমাণ' : 'Pending'}</option>
                                  <option value="verified">{isBn ? 'সঠিক (Verified)' : 'Verified'}</option>
                                  <option value="mismatch">{isBn ? 'অমিল' : 'Mismatch'}</option>
                                  <option value="rejected">{isBn ? 'বাতিল / জাল' : 'Rejected'}</option>
                                  <option value="missing">{isBn ? 'অনুপস্থিত' : 'Missing'}</option>
                                </select>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
            </section>
          )}

          {/* STAGE 3: SELECTION (নির্বাচন) — Policy-Scoped Single Route */}
          {activeStage === 'selection' && (
            <section className="space-y-4">
              {/* Route A / B: Direct or TC Transfer */}
              {(activeCampaign.selectionMode === 'direct' || activeCampaign.selectionMode === 'tc_transfer') && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {activeCampaign.selectionMode === 'tc_transfer'
                      ? isBn
                        ? 'টিসি যাচাইকৃত যোগ্য আবেদনকারী (সরাসরি অনুমোদন ও অফার)'
                        : 'TC-Verified Eligible Applicants'
                      : isBn
                        ? 'সরাসরি ভর্তি — যাচাইকৃত যোগ্য আবেদনকারী'
                        : 'Direct Admission — Verified Eligible Applicants'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isBn
                      ? 'নীতিমালা অনুযায়ী পরীক্ষা বা লটারি ছাড়াই যোগ্য আবেদনকারীদের আসন সংরক্ষণ (Offer) অথবা সরাসরি চূড়ান্ত ভর্তি অনুমোদন করুন।'
                      : 'Under approved policy, eligible candidates proceed directly to seat reservation offer or final enrollment without test or lottery.'}
                  </p>
                  <div className="divide-y divide-slate-100">
                    {applications.filter((a) => a.status === 'eligible').length === 0 ? (
                      <p className="text-xs text-slate-500 py-6 text-center">
                        {isBn ? 'অনুমোদনের জন্য কোনো যোগ্য আবেদনকারী নেই।' : 'No eligible applicants awaiting approval.'}
                      </p>
                    ) : (
                      applications
                        .filter((a) => a.status === 'eligible')
                        .map((app) => {
                          const ap = applicantMap.get(app.applicantId);
                          return (
                            <div key={app.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                              <div>
                                <span className="font-mono font-bold text-slate-900">{app.applicationNo}</span>{' '}
                                <span className="font-semibold text-slate-800">
                                  {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}
                                </span>
                                <span className="ml-2 text-slate-500">({app.quotaCode})</span>
                              </div>
                              <div className="flex items-center gap-2">
                                {canApproveResults && (
                                  <button
                                    type="button"
                                    disabled={busyAction}
                                    onClick={() => handleIssueOffer(app)}
                                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer"
                                  >
                                    {isBn ? 'আসন সংরক্ষণ ও অফার দিন' : 'Reserve Seat & Offer'}
                                  </button>
                                )}
                                {canFinalize && ap && (
                                  <button
                                    type="button"
                                    onClick={() => setFinalizingTarget({ application: app, applicant: ap, offer: null })}
                                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                  >
                                    {isBn ? 'চূড়ান্ত ভর্তি করুন' : 'Finalize Now'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })
                    )}
                  </div>
                </div>
              )}

              {/* Route C: Admission Test */}
              {activeCampaign.selectionMode === 'admission_test' && (
                <AdmissionTestWorkspace
                  campaign={activeCampaign}
                  plans={testPlans}
                  entries={testEntries}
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
                />
              )}

              {/* Route D: Auditable Local Lottery (Office Mode + Live Draw Studio) */}
              {activeCampaign.selectionMode === 'local_lottery' && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                        {isBn ? 'অডিটযোগ্য স্থানীয় লটারি ইঞ্জিন (Office Mode & Live Studio)' : 'Auditable Local Lottery Engine'}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {isBn
                          ? 'একবার ক্রিপ্টোগ্রাফিক র‍্যান্ডম ড্র সংরক্ষিত হলে তা লক থাকবে। লাইভ প্রজেক্টর স্টুডিও কেবল সংরক্ষিত ফলাফল প্রদর্শন করবে।'
                          : 'One cryptographic rejection-sampled Fisher-Yates draw is durably committed; Live Draw Studio only reveals the committed outcome.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {canRunLottery && !activeRun && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={handleRunLottery}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          <Award className="w-4 h-4" />
                          <span>{isBn ? 'অফিস মোডে লটারি ড্র চালান' : 'Run Auditable Lottery Draw'}</span>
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
                            <span>{isBn ? 'লাইভ ড্র স্টুডিও (প্রজেক্টর)' : 'Open Live Draw Studio'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleVerifyLotteryProof(activeRun)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold cursor-pointer"
                          >
                            <ShieldCheck className="w-4 h-4" />
                            <span>{isBn ? 'ড্র অডিট যাচাই' : 'Verify Cryptographic Proof'}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Route E: Official / Central Selection Import */}
              {activeCampaign.selectionMode === 'official_import' && (
                <OfficialSelectionImportPanel
                  campaign={activeCampaign}
                  canImport={canImportOfficial}
                  isBn={isBn}
                  onImported={loadWorkspace}
                />
              )}

              {/* Shared Selection Runs Approval & Publication Panel (Converges Test, Lottery & Official Import) */}
              {selectionRuns.length > 0 && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {isBn ? 'নির্বাচন ফলাফল অনুমোদন ও প্রকাশনা' : 'Selection Run Review, Approval & Publication'}
                  </h3>

                  {selectionRuns.map((run) => {
                    const selCount = run.entries.filter((e) => e.outcome === 'selected').length;
                    const waitCount = run.entries.filter((e) => e.outcome === 'waitlisted').length;
                    return (
                      <div
                        key={run.id}
                        className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-3"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-sm text-slate-900">{run.runNo}</span>
                              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-semibold border border-slate-200">
                                {run.status.toUpperCase()}
                              </span>
                              <span className="text-xs text-slate-600">
                                {isBn
                                  ? `নির্বাচিত: ${toBengaliNumber(selCount)} | অপেক্ষমাণ: ${toBengaliNumber(waitCount)}`
                                  : `Selected: ${selCount} | Waitlisted: ${waitCount}`}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 mt-1">
                              Result SHA-256: {run.resultHash.slice(0, 24)}
                              {run.algorithmVersion ? ` · ${run.algorithmVersion}` : ''}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {canApproveResults && run.status === 'draft' && (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => handleApproveRun(run)}
                                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                              >
                                {isBn ? 'ফলাফল অনুমোদন করুন' : 'Approve Result'}
                              </button>
                            )}
                            {canPublish && run.status === 'approved' && (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => handlePublishRun(run)}
                                className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
                              >
                                {isBn ? 'ফলাফল প্রকাশ করুন' : 'Publish Result'}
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
                                    run,
                                    isBn,
                                    includeAuditProof: true,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span>{isBn ? 'ফলাফল PDF' : 'Result PDF'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* STAGE 4: FINAL ADMISSION (চূড়ান্ত ভর্তি) — Single Convergence & Enrollment Workspace */}
          {activeStage === 'final_admission' && (
            <section className="space-y-4">
              {/* Seat Pool Breakdown + Expiry / Waitlist Controls */}
              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {isBn ? 'আসন পুল, সংরক্ষণ ও অপেক্ষমাণ তালিকা ব্যবস্থাপনা' : 'Seat Pools, Active Reservations & Waitlist Promotion'}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    {canApproveResults && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={handleExpireOverdue}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>{isBn ? 'মেয়াদোত্তীর্ণ অফার মুক্ত করুন' : 'Release Expired Offers'}</span>
                      </button>
                    )}
                    {canExport && (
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
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{isBn ? 'চূড়ান্ত ভর্তি রেজিস্টার PDF' : 'Final Register PDF'}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {seatPools.map((pool) => {
                    const free = computeFreeSeats(pool);
                    return (
                      <div
                        key={pool.id}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {isBn ? pool.quotaLabelBn : pool.quotaLabelEn} ({pool.quotaCode})
                          </div>
                          <div className="text-slate-500 mt-0.5 tabular-nums">
                            {isBn
                              ? `আসন ${toBengaliNumber(pool.totalCapacity)} − ভর্তি ${toBengaliNumber(pool.confirmedCount)} − অফার ${toBengaliNumber(pool.reservedCount)} = খালি ${toBengaliNumber(free)}`
                              : `${pool.totalCapacity} − ${pool.confirmedCount} − ${pool.reservedCount} = ${free} free`}
                          </div>
                        </div>
                        {canApproveResults && activeCampaign.waitlistEnabled && free > 0 && (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => handlePromoteWaitlist(pool.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold shrink-0 cursor-pointer"
                          >
                            {isBn ? 'অপেক্ষমাণ অফার' : 'Promote Waitlist'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Convergence Table: Selected -> Offered -> Accepted -> Admitted */}
              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-4 py-3">{isBn ? 'আবেদন নম্বর' : 'App No'}</th>
                      <th className="px-4 py-3">{isBn ? 'প্রার্থীর নাম' : 'Candidate'}</th>
                      <th className="px-4 py-3">{isBn ? 'অফার / মেয়াদ' : 'Offer / Expiry'}</th>
                      <th className="px-4 py-3">{isBn ? 'অবস্থা' : 'Status'}</th>
                      <th className="px-4 py-3">{isBn ? 'চূড়ান্ত আইডি ও রোল' : 'Final Student ID & Roll'}</th>
                      <th className="px-4 py-3 text-right">{isBn ? 'কার্যক্রম' : 'Action'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredApplications
                      .filter((a) => ['selected', 'offered', 'accepted', 'admitted'].includes(a.status))
                      .map((app) => {
                        const ap = applicantMap.get(app.applicantId);
                        const ofr = offerByAppMap.get(app.id);
                        const conv = conversionByAppMap.get(app.id);
                        const stInfo = STATUS_LABELS[app.status] || STATUS_LABELS.selected;

                        return (
                          <tr key={app.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-3 font-mono font-bold text-slate-900">{app.applicationNo}</td>
                            <td className="px-4 py-3 font-semibold text-slate-800">
                              {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}
                            </td>
                            <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                              {ofr ? `${ofr.offerNo} (${ofr.expiresAt.slice(0, 10)})` : '-'}
                            </td>
                            <td className="px-4 py-3">
                              <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${stInfo.tone}`}>
                                {isBn ? stInfo.bn : stInfo.en}
                              </span>
                            </td>
                            <td className="px-4 py-3 font-mono font-bold text-emerald-800">
                              {conv ? `ID: ${conv.publicStudentId} | Roll: ${conv.classRoll}` : '-'}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {app.status === 'selected' && canApproveResults && (
                                  <button
                                    type="button"
                                    disabled={busyAction}
                                    onClick={() => handleIssueOffer(app, activeRun?.id)}
                                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer"
                                  >
                                    {isBn ? 'অফার ইস্যু করুন' : 'Issue Offer'}
                                  </button>
                                )}
                                {app.status === 'offered' && ofr && canApproveResults && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busyAction}
                                      onClick={async () => {
                                        setBusyAction(true);
                                        try {
                                          await acceptAdmissionOffer(ofr.id, ofr.revision);
                                          toast.success(isBn ? 'অফার নিশ্চয়ন হয়েছে।' : 'Offer accepted.');
                                          await loadWorkspace();
                                        } catch (err: any) {
                                          toast.error(err?.message || 'Accept failed.');
                                        } finally {
                                          setBusyAction(false);
                                        }
                                      }}
                                      className="px-2.5 py-1.5 rounded-lg border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-900 font-semibold cursor-pointer"
                                    >
                                      {isBn ? 'নিশ্চয়ন' : 'Accept'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busyAction}
                                      onClick={async () => {
                                        setBusyAction(true);
                                        try {
                                          await releaseOrCancelOffer(ofr.id, 'declined', 'Declined by guardian');
                                          toast.success(isBn ? 'অফার বাতিল ও আসন মুক্ত হয়েছে।' : 'Offer released.');
                                          await loadWorkspace();
                                        } catch (err: any) {
                                          toast.error(err?.message || 'Release failed.');
                                        } finally {
                                          setBusyAction(false);
                                        }
                                      }}
                                      className="px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 font-semibold cursor-pointer"
                                    >
                                      {isBn ? 'আসন মুক্ত' : 'Release'}
                                    </button>
                                  </>
                                )}
                                {(app.status === 'offered' || app.status === 'accepted') && canFinalize && ap && (
                                  <button
                                    type="button"
                                    onClick={() => setFinalizingTarget({ application: app, applicant: ap, offer: ofr })}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>{isBn ? 'চূড়ান্ত ভর্তি' : 'Finalize'}</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      ) : null}

      {/* Reused Canonical Student Form in Application Mode (Zero Duplicate Forms!) */}
      <StudentEnrollmentModal
        isOpen={showAppFormModal}
        onClose={() => {
          setShowAppFormModal(false);
          setEditingApplication(null);
          setSmartPrefill(null);
        }}
        mode="application"
        customTitle={
          editingApplication
            ? isBn
              ? `আবেদন সম্পাদনা — ${editingApplication.applicationNo}`
              : `Edit Application — ${editingApplication.applicationNo}`
            : isBn
              ? 'ভর্তি আবেদন ফরম (প্রাথমিক আবেদন)'
              : 'Admission Application Form'
        }
        student={editingApplicantAsStudent as Student | null}
        onSave={handleSaveApplicationFromForm}
      />

      {/* Preserved Direct Office Enrollment Modal (for institutions without a cycle configured yet) */}
      <StudentEnrollmentModal
        isOpen={showDirectEnrollModal}
        onClose={() => setShowDirectEnrollModal(false)}
        student={null}
        onSave={(data) => {
          const newStudent: Student = { ...data, id: Date.now().toString() } as Student;
          addStudent(newStudent);
          notifyStudentAdded(newStudent.nameBn || newStudent.name);
          setShowDirectEnrollModal(false);
        }}
        generateId={(cls) => generateStudentId(cls, students || [])}
      />

      <AddStudentHubModal
        isOpen={showHubModal}
        onClose={() => setShowHubModal(false)}
        onExcelImportSubmit={(newStudents) => {
          bulkAddStudents(newStudents);
          toast.success(
            isBn
              ? `${toBengaliNumber(newStudents.length)} জন শিক্ষার্থীর ডাটা সফলভাবে সেভ হয়েছে!`
              : `${newStudents.length} students imported successfully!`
          );
          setShowHubModal(false);
        }}
      />

      <SmartImportModal
        isOpen={showSmartModal}
        onClose={() => setShowSmartModal(false)}
        onImportSuccess={(parsed) => {
          setSmartPrefill(parsed);
          setShowSmartModal(false);
          setShowAppFormModal(true);
        }}
      />

      <CampaignPolicyModal
        isOpen={showCampaignModal}
        onClose={() => setShowCampaignModal(false)}
        onCreated={(cid) => loadWorkspace(cid)}
        isBn={isBn}
        admissionYears={admissionYears || []}
        academicSessions={academicSessions || []}
        academicClasses={academicClasses || []}
        academicGroups={academicGroups || []}
        academicSections={academicSections || []}
      />

      {liveDrawRun && activeCampaign && (
        <LotteryLiveDrawStudio
          isOpen={Boolean(liveDrawRun)}
          onClose={() => setLiveDrawRun(null)}
          institution={institution}
          campaign={activeCampaign}
          run={liveDrawRun}
          isBn={isBn}
        />
      )}

      {finalizingTarget && activeCampaign && (
        <FinalizeAdmissionModal
          isOpen={Boolean(finalizingTarget)}
          onClose={() => setFinalizingTarget(null)}
          onFinalized={loadWorkspace}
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
    </div>
  );
};

export default AdmissionEnrollment;
