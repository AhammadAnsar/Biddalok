/**
 * শিক্ষার্থী → ভর্তি নির্বাচন (Admission Test & Admission Lottery Management Workspace)
 *
 * Provides two streamlined selection workflows over existing enrolled students:
 *  1. ভর্তি পরীক্ষা (Admission Test Management, Stats, Roster, Marks, Merit/Waiting List & Final Admission)
 *  2. ভর্তি লটারি (Admission Lottery Management, Stats, CSPRNG Draw, Office Mode + 4-Avatar Live Studio & Final Admission)
 *
 * Core Guarantees:
 *  - Professional management sub-window with activity list, statistics, edit, and full cascade delete.
 *  - Left-aligned bulk selection controls (`ফিল্টারকৃত সবাই নির্বাচন` · `নির্বাচন মুছুন`).
 *  - Single & Bulk final admission confirmation assigning Class Rolls (`001`, `002`...) strictly by
 *    Exam Merit or Lottery Rank while preserving original `formNo` in canonical `students`.
 *  - Deleting an exam/lottery activity wipes 100% of that activity's records while leaving final
 *    admitted students in the main `students` database completely untouched.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ClipboardCheck,
  Shuffle,
  Plus,
  Trash2,
  Printer,
  MonitorPlay,
  CheckCircle2,
  Search,
  Edit3,
  ShieldCheck,
  Users,
  Save,
  X,
  UserCheck,
  UserX,
  UserPlus,
  ArrowLeft,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { DatabaseProvider } from '../../db/DatabaseProvider';
import { checkPermission } from '../../security/guard';
import {
  AdmissionSelectionRun,
  AdmissionTestAttendance,
  AdmissionTestEntry,
  Student,
} from '../../types';
import {
  applyEnrolledSelectionAdmissionDecision,
  deleteEnrolledExamActivity,
  deleteEnrolledLotteryActivity,
  EnrolledSelectionWorkspaceSnapshot,
  executeEnrolledLotteryDraw,
  getEnrolledSelectionWorkspace,
  parseSelectionEntryAdmissionState,
  processEnrolledExamMeritList,
  saveEnrolledExamActivity,
  saveEnrolledExamScores,
  saveEnrolledLotteryActivity,
  syncEnrolledExamCandidates,
} from '../../services/admission/enrolledSelectionService';
import { LotteryLiveDrawStudio } from '../../components/admission/LotteryLiveDrawStudio';
import { AdmissionDetachableSheetDocument } from '../../components/admission/AdmissionOfficialDocuments';
import { loadSavedAdmissionFormDesign } from '../../components/admission/AdmissionDocumentStudioModal';
import { buildAdmissionDocumentPropsFromStudent } from '../../utils/studentAdmissionDocumentMapper';
import {
  exportInstitutionalTablePdf,
  exportReactElementToPdf,
} from '../../utils/institutionalPrintPdf';
import { exportSelectionResultPdf } from '../../utils/admissionPdfExporter';
import { isClassMatch, isSessionMatch, findClass, findSession } from '../../utils/academicRelations';
import { sortAcademicClasses, sortAcademicSessionsDesc } from '../../utils/academicOrdering';
import { isActiveStudent } from '../../utils/studentStatus';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';

type SelectionOptionTab = 'exam' | 'lottery';

interface SubjectDraft {
  id?: string;
  nameBn: string;
  maxMarks: string;
  passMarks: string;
}

const AdmissionSelectionPage: React.FC = () => {
  const {
    students,
    institution,
    staff,
    language,
    academicClasses,
    academicSections,
    academicGroups,
    academicSessions,
  } = useAppStore();

  const isBn = language === 'bn';
  const canEdit = checkPermission('students:edit');

  const sortedClasses = useMemo(() => sortAcademicClasses(academicClasses || []), [academicClasses]);
  const sortedSessions = useMemo(
    () => sortAcademicSessionsDesc(academicSessions || []),
    [academicSessions]
  );

  const defaultClass = useMemo(
    () => sortedClasses.find((c) => c.isDefault) || sortedClasses[0],
    [sortedClasses]
  );
  const defaultSession = useMemo(
    () => sortedSessions.find((s) => s.isDefault) || sortedSessions[0],
    [sortedSessions]
  );

  const [activeOption, setActiveOption] = useState<SelectionOptionTab>('exam');
  const [workspace, setWorkspace] = useState<EnrolledSelectionWorkspaceSnapshot>({
    examActivities: [],
    lotteryActivities: [],
  });
  const [busy, setBusy] = useState(false);

  // Active selected activity IDs & focused sub-workspace state
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [selectedLotteryId, setSelectedLotteryId] = useState<string>('');
  const [examActivityOpen, setExamActivityOpen] = useState<boolean>(false);
  const [examStepTab, setExamStepTab] = useState<'roster' | 'marks' | 'results'>('roster');
  const [lotteryActivityOpen, setLotteryActivityOpen] = useState<boolean>(false);
  const [lotteryStepTab, setLotteryStepTab] = useState<'participants' | 'results'>('participants');

  // Exam setup modal state
  const [showExamSetupForm, setShowExamSetupForm] = useState(false);
  const [editingExamId, setEditingExamId] = useState<string | undefined>(undefined);
  const [examTitleBn, setExamTitleBn] = useState('');
  const [examSessionId, setExamSessionId] = useState('');
  const [examClassId, setExamClassId] = useState('');
  const [examSeats, setExamSeats] = useState('50');
  const [examDate, setExamDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [examTime, setExamTime] = useState('10:00');
  const [examPassMarks, setExamPassMarks] = useState('');
  const [examSubjects, setExamSubjects] = useState<SubjectDraft[]>([
    { nameBn: 'বাংলা', maxMarks: '30', passMarks: '' },
    { nameBn: 'ইংরেজি', maxMarks: '30', passMarks: '' },
    { nameBn: 'গণিত', maxMarks: '40', passMarks: '' },
  ]);

  // Exam candidate selection, marks & final admission selection state
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateSectionFilter, setCandidateSectionFilter] = useState('');
  const [checkedExamStudentIds, setCheckedExamStudentIds] = useState<string[]>([]);
  const [scoreDrafts, setScoreDrafts] = useState<
    Record<string, { attendance: AdmissionTestAttendance; scores: Record<string, string>; roomName: string }>
  >({});
  const [checkedExamDecisionIds, setCheckedExamDecisionIds] = useState<string[]>([]);
  const [examResultFilter, setExamResultFilter] = useState<'all' | 'selected' | 'waitlisted' | 'admitted'>('all');

  // Lottery setup, participant selection & final admission selection state
  const [showLotterySetupModal, setShowLotterySetupModal] = useState(false);
  const [editingLotteryId, setEditingLotteryId] = useState<string | undefined>(undefined);
  const [lotteryTitleBn, setLotteryTitleBn] = useState('');
  const [lotterySessionId, setLotterySessionId] = useState('');
  const [lotteryClassId, setLotteryClassId] = useState('');
  const [lotterySeats, setLotterySeats] = useState('50');
  const [lotterySearch, setLotterySearch] = useState('');
  const [checkedLotteryStudentIds, setCheckedLotteryStudentIds] = useState<string[]>([]);
  const [checkedLotteryDecisionIds, setCheckedLotteryDecisionIds] = useState<string[]>([]);
  const [lotteryResultFilter, setLotteryResultFilter] = useState<'all' | 'selected' | 'waitlisted' | 'admitted'>('all');
  const [liveStudioRun, setLiveStudioRun] = useState<{
    run: AdmissionSelectionRun;
    activityIndex: number;
  } | null>(null);

  const loadData = useCallback(async () => {
    try {
      const snap = await getEnrolledSelectionWorkspace();
      setWorkspace(snap);
      if (snap.examActivities.length > 0) {
        setSelectedExamId((prev) =>
          prev && snap.examActivities.some((x) => x.activity.id === prev)
            ? prev
            : snap.examActivities[0].activity.id
        );
      } else {
        setSelectedExamId('');
      }
      if (snap.lotteryActivities.length > 0) {
        setSelectedLotteryId((prev) =>
          prev && snap.lotteryActivities.some((x) => x.activity.id === prev)
            ? prev
            : snap.lotteryActivities[0].activity.id
        );
      } else {
        setSelectedLotteryId('');
      }
    } catch (err) {
      console.error('[AdmissionSelection] Failed to load workspace:', err);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    return DatabaseProvider.subscribe((domains) => {
      if (domains.some((d) => d.startsWith('admission') || d === 'students')) {
        loadData();
      }
    });
  }, [loadData]);

  const activeStudents = useMemo(
    () => (students || []).filter((s) => isActiveStudent(s)),
    [students]
  );
  const studentMap = useMemo(
    () => new Map<string, Student>(activeStudents.map((s) => [s.id, s])),
    [activeStudents]
  );

  // Current Exam Bundle
  const currentExam = useMemo(
    () => workspace.examActivities.find((x) => x.activity.id === selectedExamId) || null,
    [workspace.examActivities, selectedExamId]
  );

  useEffect(() => {
    if (!currentExam) {
      setCheckedExamStudentIds([]);
      setScoreDrafts({});
      setCheckedExamDecisionIds([]);
      return;
    }
    setCheckedExamStudentIds(currentExam.entries.map((e) => e.applicantId));
    setCheckedExamDecisionIds(
      (currentExam.latestRun?.entries || [])
        .filter(
          (e) =>
            e.outcome === 'selected' &&
            parseSelectionEntryAdmissionState(e).decision === 'pending'
        )
        .map((e) => e.applicantId)
    );
    const nextDrafts: Record<
      string,
      { attendance: AdmissionTestAttendance; scores: Record<string, string>; roomName: string }
    > = {};
    for (const ent of currentExam.entries) {
      const scMap: Record<string, string> = {};
      for (const comp of currentExam.plan?.components || []) {
        const val = ent.componentScores?.[comp.id];
        scMap[comp.id] = val === null || val === undefined ? '' : String(val);
      }
      nextDrafts[ent.id] = {
        attendance: ent.attendance === 'registered' ? 'present' : ent.attendance,
        scores: scMap,
        roomName: ent.roomName || '',
      };
    }
    setScoreDrafts(nextDrafts);
  }, [currentExam]);

  // Current Lottery Bundle
  const currentLottery = useMemo(
    () => workspace.lotteryActivities.find((x) => x.activity.id === selectedLotteryId) || null,
    [workspace.lotteryActivities, selectedLotteryId]
  );

  useEffect(() => {
    if (!currentLottery) {
      setCheckedLotteryStudentIds([]);
      setCheckedLotteryDecisionIds([]);
      return;
    }
    setCheckedLotteryStudentIds(currentLottery.participantStudentIds);
    setCheckedLotteryDecisionIds(
      (currentLottery.latestRun?.entries || [])
        .filter(
          (e) =>
            e.outcome === 'selected' &&
            parseSelectionEntryAdmissionState(e).decision === 'pending'
        )
        .map((e) => e.applicantId)
    );
  }, [currentLottery]);

  // Exam summary stats across all exam activities
  const examStats = useMemo(() => {
    let totalCandidates = 0;
    let totalSeats = 0;
    let totalSelected = 0;
    let totalWaiting = 0;
    let totalAdmitted = 0;
    for (const ex of workspace.examActivities) {
      totalCandidates += ex.entries.length;
      totalSeats += ex.seatPool?.totalCapacity || 0;
      for (const ent of ex.latestRun?.entries || []) {
        if (ent.outcome === 'selected') totalSelected++;
        if (ent.outcome === 'waitlisted') totalWaiting++;
        if (parseSelectionEntryAdmissionState(ent).decision === 'admitted') totalAdmitted++;
      }
    }
    return {
      count: workspace.examActivities.length,
      totalCandidates,
      totalSeats,
      totalSelected,
      totalWaiting,
      totalAdmitted,
    };
  }, [workspace.examActivities]);

  // Lottery summary stats across all lottery activities
  const lotteryStats = useMemo(() => {
    let totalParticipants = 0;
    let totalSeats = 0;
    let totalSelected = 0;
    let totalWaiting = 0;
    let totalAdmitted = 0;
    for (const lt of workspace.lotteryActivities) {
      totalParticipants += lt.participantStudentIds.length;
      totalSeats += lt.seatPool?.totalCapacity || 0;
      for (const ent of lt.latestRun?.entries || []) {
        if (ent.outcome === 'selected') totalSelected++;
        if (ent.outcome === 'waitlisted') totalWaiting++;
        if (parseSelectionEntryAdmissionState(ent).decision === 'admitted') totalAdmitted++;
      }
    }
    return {
      count: workspace.lotteryActivities.length,
      totalParticipants,
      totalSeats,
      totalSelected,
      totalWaiting,
      totalAdmitted,
    };
  }, [workspace.lotteryActivities]);

  // Filtered enrolled students for active Exam candidate picker
  const filteredExamPoolStudents = useMemo(() => {
    if (!currentExam) return [];
    const q = candidateSearch.trim().toLowerCase();
    return activeStudents.filter((s) => {
      const clsOk =
        isClassMatch(s, currentExam.activity.classId, academicClasses || []) ||
        s.class === currentExam.activity.classLabel;
      const sesOk =
        isSessionMatch(s, currentExam.activity.sessionId, academicSessions || []) ||
        s.session === currentExam.activity.sessionLabel ||
        s.year === currentExam.activity.sessionLabel;
      if (!clsOk || !sesOk) return false;
      if (candidateSectionFilter && s.sectionId !== candidateSectionFilter && s.section !== candidateSectionFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (s.name || '').toLowerCase().includes(q) ||
        (s.nameBn || '').toLowerCase().includes(q) ||
        (s.studentId || '').toLowerCase().includes(q) ||
        (s.formNo || '').toLowerCase().includes(q) ||
        (s.roll || '').toLowerCase().includes(q)
      );
    });
  }, [activeStudents, currentExam, candidateSearch, candidateSectionFilter, academicClasses, academicSessions]);

  // Filtered enrolled students for active Lottery participant picker
  const filteredLotteryPoolStudents = useMemo(() => {
    if (!currentLottery) return [];
    const q = lotterySearch.trim().toLowerCase();
    return activeStudents.filter((s) => {
      const clsOk =
        isClassMatch(s, currentLottery.activity.classId, academicClasses || []) ||
        s.class === currentLottery.activity.classLabel;
      const sesOk =
        isSessionMatch(s, currentLottery.activity.sessionId, academicSessions || []) ||
        s.session === currentLottery.activity.sessionLabel ||
        s.year === currentLottery.activity.sessionLabel;
      if (!clsOk || !sesOk) return false;
      if (!q) return true;
      return (
        (s.name || '').toLowerCase().includes(q) ||
        (s.nameBn || '').toLowerCase().includes(q) ||
        (s.studentId || '').toLowerCase().includes(q) ||
        (s.formNo || '').toLowerCase().includes(q) ||
        (s.roll || '').toLowerCase().includes(q)
      );
    });
  }, [activeStudents, currentLottery, lotterySearch, academicClasses, academicSessions]);

  // ============================================================================
  // SHARED FINAL ADMISSION & MERIT-ROLL CONFIRMATION HANDLER
  // ============================================================================
  const handleApplyFinalAdmissionDecision = async (
    activityId: string,
    studentIds: string[],
    decision: 'admitted' | 'not_admitted'
  ) => {
    if (studentIds.length === 0) {
      toast.error(isBn ? 'অন্তত একজন শিক্ষার্থী নির্বাচন করুন।' : 'Select at least one candidate.');
      return;
    }
    setBusy(true);
    try {
      const { updatedStudents } = await applyEnrolledSelectionAdmissionDecision({
        activityId,
        studentIds,
        decision,
      });

      if (updatedStudents.length > 0) {
        const updatedMap = new Map(updatedStudents.map((s) => [s.id, s]));
        useAppStore.setState((state) => ({
          students: (state.students || []).map((s) => updatedMap.get(s.id) || s),
        }));
      }

      toast.success(
        decision === 'admitted'
          ? isBn
            ? `${toBengaliNumber(studentIds.length)} জন শিক্ষার্থীর চূড়ান্ত ভর্তি ও মেধাক্রম অনুযায়ী শ্রেণি রোল নির্ধারিত হয়েছে!`
            : `Confirmed admission and assigned merit class rolls for ${studentIds.length} student(s)!`
          : isBn
            ? `${toBengaliNumber(studentIds.length)} জন প্রার্থীকে "ভর্তি হয়নি" হিসেবে চিহ্নিত করা হয়েছে।`
            : `Marked ${studentIds.length} candidate(s) as not admitted.`
      );
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Decision update failed.');
    } finally {
      setBusy(false);
    }
  };

  // ============================================================================
  // EXAM HANDLERS
  // ============================================================================
  const openNewExamModal = () => {
    setEditingExamId(undefined);
    const cls = defaultClass;
    const ses = defaultSession;
    setExamClassId(cls?.id || '');
    setExamSessionId(ses?.id || '');
    setExamTitleBn(
      `${cls?.nameBn || cls?.name || 'ষষ্ঠ শ্রেণি'} ভর্তি পরীক্ষা ${ses?.nameBn || ses?.name || ''}`.trim()
    );
    setExamSeats('50');
    setExamPassMarks('');
    setExamSubjects([
      { nameBn: 'বাংলা', maxMarks: '30', passMarks: '' },
      { nameBn: 'ইংরেজি', maxMarks: '30', passMarks: '' },
      { nameBn: 'গণিত', maxMarks: '40', passMarks: '' },
    ]);
    setShowExamSetupForm(true);
  };

  const openEditExamByItem = (examItem: EnrolledSelectionWorkspaceSnapshot['examActivities'][number]) => {
    if (!examItem.plan) return;
    setEditingExamId(examItem.activity.id);
    setExamTitleBn(examItem.activity.titleBn);
    setExamClassId(examItem.activity.classId);
    setExamSessionId(examItem.activity.sessionId);
    setExamSeats(String(examItem.seatPool?.totalCapacity || 50));
    setExamDate(examItem.plan.examDate || new Date().toISOString().slice(0, 10));
    setExamTime(examItem.plan.startTime || '10:00');
    setExamPassMarks(examItem.plan.passMarks !== undefined ? String(examItem.plan.passMarks) : '');
    setExamSubjects(
      examItem.plan.components.map((c) => ({
        id: c.id,
        nameBn: c.nameBn,
        maxMarks: String(c.maxMarks),
        passMarks: c.passMarks !== undefined ? String(c.passMarks) : '',
      }))
    );
    setShowExamSetupForm(true);
  };

  const handleSaveExamSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cls = findClass(examClassId, academicClasses || []);
    const ses = findSession(examSessionId, academicSessions || []);
    if (!cls || !ses) {
      toast.error(isBn ? 'শ্রেণি ও শিক্ষাবর্ষ নির্বাচন করুন।' : 'Select class and session.');
      return;
    }
    setBusy(true);
    try {
      const saved = await saveEnrolledExamActivity({
        activityId: editingExamId,
        titleBn: examTitleBn,
        sessionId: ses.id,
        sessionLabel: ses.name,
        classId: cls.id,
        classLabel: cls.name,
        classLabelBn: cls.nameBn || cls.name,
        seatCapacity: Number(examSeats) || 50,
        examDate,
        startTime: examTime,
        passMarks: examPassMarks.trim() !== '' ? Number(examPassMarks) : undefined,
        components: examSubjects
          .filter((s) => s.nameBn.trim() !== '')
          .map((s) => ({
            id: s.id,
            nameBn: s.nameBn.trim(),
            maxMarks: Number(s.maxMarks) || 0,
            passMarks: s.passMarks.trim() !== '' ? Number(s.passMarks) : undefined,
          })),
      });

      // Automatically pre-populate eligible class/session enrolled students on brand-new exam creation
      if (!editingExamId) {
        const matchingIds = activeStudents
          .filter(
            (s) =>
              (isClassMatch(s, cls.id, academicClasses || []) || s.class === cls.name) &&
              (isSessionMatch(s, ses.id, academicSessions || []) ||
                s.session === ses.name ||
                s.year === ses.name)
          )
          .map((s) => s.id);
        if (matchingIds.length > 0) {
          await syncEnrolledExamCandidates({
            activityId: saved.activity.id,
            studentIds: matchingIds,
          });
        }
      }

      toast.success(isBn ? 'ভর্তি পরীক্ষার সেটআপ সংরক্ষিত হয়েছে।' : 'Admission test setup saved.');
      setShowExamSetupForm(false);
      setSelectedExamId(saved.activity.id);
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save exam setup.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteExamById = async (activityId: string, titleBn: string) => {
    const ok = window.confirm(
      isBn
        ? `"${titleBn}" ভর্তি পরীক্ষার সকল সেটআপ, রোল, নম্বর ও ফলাফল স্থায়ীভাবে মুছে ফেলতে চান? (চূড়ান্ত ভর্তিকৃত মূল শিক্ষার্থীদের কোনো ডাটা মুছবে না)`
        : `Delete admission test "${titleBn}" and all its exam records? (Admitted students in main database remain untouched)`
    );
    if (!ok) return;
    setBusy(true);
    try {
      await deleteEnrolledExamActivity(activityId);
      toast.success(
        isBn
          ? 'ভর্তি পরীক্ষার কার্যক্রম ও সংশ্লিষ্ট সকল রেকর্ড মুছে ফেলা হয়েছে।'
          : 'Admission test activity deleted cleanly.'
      );
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSyncCandidates = async (nextIds: string[]) => {
    if (!currentExam) return;
    setBusy(true);
    try {
      await syncEnrolledExamCandidates({
        activityId: currentExam.activity.id,
        studentIds: nextIds,
      });
      toast.success(
        isBn
          ? `${toBengaliNumber(nextIds.length)} জন পরীক্ষার্থী তালিকাভুক্ত ও রোল প্রস্তুত হয়েছে।`
          : `${nextIds.length} candidates synced with exam rolls.`
      );
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync candidates.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveScoresAndProcess = async (processMerit: boolean) => {
    if (!currentExam || !currentExam.plan) return;
    let correctionReason: string | undefined;
    if (processMerit && currentExam.latestRun) {
      const r = window.prompt(
        isBn
          ? 'পূর্বের মেধাতালিকা সংশোধনের অনুমোদিত কারণ লিখুন:'
          : 'Enter authorized reason for updating published merit list:'
      );
      if (!r?.trim()) return;
      correctionReason = r.trim();
    }

    setBusy(true);
    try {
      const updates = currentExam.entries.map((ent) => {
        const draft = scoreDrafts[ent.id];
        const compScores: Record<string, number | null> = {};
        for (const comp of currentExam.plan!.components) {
          const raw = draft?.scores?.[comp.id]?.trim() ?? '';
          compScores[comp.id] = raw === '' ? null : Number(raw);
        }
        return {
          entryId: ent.id,
          attendance: draft?.attendance || 'present',
          componentScores: compScores,
          roomName: draft?.roomName || ent.roomName,
        };
      });

      await saveEnrolledExamScores({
        activityId: currentExam.activity.id,
        updates,
        correctionReason,
      });

      if (processMerit) {
        await processEnrolledExamMeritList({
          activityId: currentExam.activity.id,
          correctionReason,
        });
        toast.success(
          isBn
            ? 'নম্বর সংরক্ষণ এবং মেধাক্রম, প্রাথমিক নির্বাচিত ও অপেক্ষমাণ তালিকা প্রস্তুত হয়েছে।'
            : 'Scores saved and merit, selected & waiting lists generated.'
        );
      } else {
        toast.success(isBn ? 'পরীক্ষার নম্বর সংরক্ষিত হয়েছে।' : 'Exam scores saved.');
      }
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Score processing failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadExamAdmitCardsPdf = async (entriesToPrint: AdmissionTestEntry[]) => {
    if (!currentExam || !currentExam.plan || entriesToPrint.length === 0) return;
    const design = await loadSavedAdmissionFormDesign();
    const pages = entriesToPrint
      .map((ent) => {
        const stu = studentMap.get(ent.applicantId);
        if (!stu) return null;
        const props = buildAdmissionDocumentPropsFromStudent({
          student: stu,
          institution,
          staff,
          academicClasses,
          academicSections,
          academicGroups,
          academicSessions,
          selectionContext: {
            testPlan: currentExam.plan,
            testEntry: ent,
            selectionMode: 'admission_test',
          },
          design,
          isBn,
        });
        return <AdmissionDetachableSheetDocument key={ent.id} {...props} />;
      })
      .filter(Boolean);

    if (pages.length === 0) return;
    await exportReactElementToPdf(
      <div>{pages}</div>,
      `exam_admit_cards_${currentExam.activity.code}.pdf`,
      'portrait'
    );
  };

  const handleDownloadExamCandidateListPdf = async () => {
    if (!currentExam || !currentExam.plan) return;
    const rows = currentExam.entries.map((ent, idx) => {
      const stu = studentMap.get(ent.applicantId);
      return [
        isBn ? toBengaliNumber(idx + 1) : idx + 1,
        ent.admissionExamRoll,
        stu?.formNo || stu?.studentId || '-',
        isBn ? stu?.nameBn || stu?.name || '-' : stu?.name || stu?.nameBn || '-',
        isBn ? stu?.fatherNameBn || stu?.fatherName || '-' : stu?.fatherName || stu?.fatherNameBn || '-',
        ent.roomName || '-',
        '',
      ];
    });
    await exportInstitutionalTablePdf({
      institution,
      staff,
      isBn,
      orientation: 'portrait',
      title: isBn
        ? `ভর্তি পরীক্ষার্থী ও উপস্থিতি তালিকা — ${currentExam.activity.titleBn}`
        : `Admission Test Candidate & Attendance List — ${currentExam.activity.titleEn}`,
      subtitle: `${currentExam.activity.classLabelBn || currentExam.activity.classLabel} | ${currentExam.activity.sessionLabel}`,
      columns: [
        { header: isBn ? 'ক্রম' : 'SL', width: '42px', align: 'center' },
        { header: isBn ? 'পরীক্ষার রোল' : 'Exam Roll', width: '102px' },
        { header: isBn ? 'ফরম / আইডি' : 'Form / ID', width: '92px' },
        { header: isBn ? 'শিক্ষার্থীর নাম' : 'Student Name' },
        { header: isBn ? 'পিতার নাম' : "Father's Name" },
        { header: isBn ? 'কক্ষ' : 'Room', width: '72px', align: 'center' },
        { header: isBn ? 'স্বাক্ষর' : 'Signature', width: '100px' },
      ],
      rows,
      filename: `exam_candidates_${currentExam.activity.code}.pdf`,
    });
  };

  // ============================================================================
  // LOTTERY HANDLERS
  // ============================================================================
  const openNewLotteryModal = () => {
    setEditingLotteryId(undefined);
    const cls = defaultClass;
    const ses = defaultSession;
    setLotteryClassId(cls?.id || '');
    setLotterySessionId(ses?.id || '');
    setLotteryTitleBn(
      `${cls?.nameBn || cls?.name || 'ষষ্ঠ শ্রেণি'} ভর্তি লটারী ${ses?.nameBn || ses?.name || ''}`.trim()
    );
    setLotterySeats('50');
    setShowLotterySetupModal(true);
  };

  const openEditLotteryModal = (
    lotItem: EnrolledSelectionWorkspaceSnapshot['lotteryActivities'][number]
  ) => {
    setEditingLotteryId(lotItem.activity.id);
    setLotteryTitleBn(lotItem.activity.titleBn);
    setLotteryClassId(lotItem.activity.classId);
    setLotterySessionId(lotItem.activity.sessionId);
    setLotterySeats(String(lotItem.seatPool?.totalCapacity || 50));
    setShowLotterySetupModal(true);
  };

  const handleSaveLotteryModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const cls = findClass(lotteryClassId, academicClasses || []);
    const ses = findSession(lotterySessionId, academicSessions || []);
    if (!cls || !ses) {
      toast.error(isBn ? 'শ্রেণি ও শিক্ষাবর্ষ নির্বাচন করুন।' : 'Select class and session.');
      return;
    }

    const existingItem = editingLotteryId
      ? workspace.lotteryActivities.find((x) => x.activity.id === editingLotteryId)
      : undefined;

    // On brand-new lottery creation, pre-select matching enrolled students of that class/session
    const initialParticipants = existingItem
      ? existingItem.participantStudentIds
      : activeStudents
          .filter(
            (s) =>
              (isClassMatch(s, cls.id, academicClasses || []) || s.class === cls.name) &&
              (isSessionMatch(s, ses.id, academicSessions || []) ||
                s.session === ses.name ||
                s.year === ses.name)
          )
          .map((s) => s.id);

    setBusy(true);
    try {
      const saved = await saveEnrolledLotteryActivity({
        activityId: editingLotteryId,
        titleBn: lotteryTitleBn,
        sessionId: ses.id,
        sessionLabel: ses.name,
        classId: cls.id,
        classLabel: cls.name,
        classLabelBn: cls.nameBn || cls.name,
        seatCapacity: Number(lotterySeats) || 50,
        participantStudentIds: initialParticipants,
      });
      toast.success(isBn ? 'ভর্তি লটারির সেটআপ সংরক্ষিত হয়েছে।' : 'Lottery setup saved.');
      setShowLotterySetupModal(false);
      setSelectedLotteryId(saved.activity.id);
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save lottery setup.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunActiveLottery = async (mode: 'save_only' | 'office_draw' | 'live_draw') => {
    if (!currentLottery) return;
    if (mode !== 'save_only' && checkedLotteryStudentIds.length === 0) {
      toast.error(isBn ? 'লটারির জন্য অন্তত একজন শিক্ষার্থী নির্বাচন করুন।' : 'Select at least one participant.');
      return;
    }
    setBusy(true);
    try {
      const saved = await saveEnrolledLotteryActivity({
        activityId: currentLottery.activity.id,
        titleBn: currentLottery.activity.titleBn,
        sessionId: currentLottery.activity.sessionId,
        sessionLabel: currentLottery.activity.sessionLabel,
        classId: currentLottery.activity.classId,
        classLabel: currentLottery.activity.classLabel,
        classLabelBn: currentLottery.activity.classLabelBn,
        seatCapacity: currentLottery.seatPool?.totalCapacity || 50,
        participantStudentIds: checkedLotteryStudentIds,
      });

      if (mode !== 'save_only') {
        const run = await executeEnrolledLotteryDraw(saved.activity.id);
        await loadData();
        if (mode === 'live_draw') {
          setLiveStudioRun({ run, activityIndex: 0 });
        } else {
          toast.success(
            isBn
              ? 'লটারি সফলভাবে সম্পন্ন ও সংরক্ষিত হয়েছে।'
              : 'Lottery draw completed and locked.'
          );
        }
      } else {
        await loadData();
        toast.success(isBn ? 'লটারির অংশগ্রহণকারী তালিকা সংরক্ষিত হয়েছে।' : 'Participant list saved.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Lottery operation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteLotteryById = async (activityId: string, titleBn: string) => {
    const ok = window.confirm(
      isBn
        ? `"${titleBn}" ভর্তি লটারির সকল সেটআপ ও ফলাফল স্থায়ীভাবে মুছে ফেলতে চান? (চূড়ান্ত ভর্তিকৃত মূল শিক্ষার্থীদের কোনো ডাটা মুছবে না)`
        : `Delete lottery "${titleBn}" and all its lottery records? (Admitted students in main database remain untouched)`
    );
    if (!ok) return;
    setBusy(true);
    try {
      await deleteEnrolledLotteryActivity(activityId);
      toast.success(
        isBn
          ? 'ভর্তি লটারি কার্যক্রম ও সংশ্লিষ্ট সকল রেকর্ড মুছে ফেলা হয়েছে।'
          : 'Lottery activity deleted cleanly.'
      );
      await loadData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusy(false);
    }
  };

  // Filtered exam result rows
  const filteredExamResultEntries = useMemo(() => {
    const list = currentExam?.latestRun?.entries || [];
    return list.filter((e) => {
      if (examResultFilter === 'selected') return e.outcome === 'selected';
      if (examResultFilter === 'waitlisted') return e.outcome === 'waitlisted';
      if (examResultFilter === 'admitted') return parseSelectionEntryAdmissionState(e).decision === 'admitted';
      return true;
    });
  }, [currentExam, examResultFilter]);

  // Filtered lottery result rows
  const filteredLotteryResultEntries = useMemo(() => {
    const list = currentLottery?.latestRun?.entries || [];
    return list.filter((e) => {
      if (lotteryResultFilter === 'selected') return e.outcome === 'selected';
      if (lotteryResultFilter === 'waitlisted') return e.outcome === 'waitlisted';
      if (lotteryResultFilter === 'admitted') return parseSelectionEntryAdmissionState(e).decision === 'admitted';
      return true;
    });
  }, [currentLottery, lotteryResultFilter]);

  return (
    <div className="space-y-5">
      {/* Cohesive Module Header & Smart Sub-Module Navigation */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'ভর্তি নির্বাচন ও ফলাফল ব্যবস্থাপনা' : 'Admission Selection & Results'}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              {isBn
                ? 'ভর্তি পরীক্ষা বা ভর্তি লটারি পরিচালনা, মেধাক্রম অনুযায়ী শ্রেণি রোল নির্ধারণ, চূড়ান্ত ভর্তি নিশ্চিতকরণ ও অফিসিয়াল ফলাফল PDF।'
                : 'Manage admission tests & lotteries, assign merit-based class rolls, confirm final admissions, and print letterhead result PDFs.'}
            </p>
          </div>

          {canEdit && (
            <div>
              {activeOption === 'exam' ? (
                <button
                  type="button"
                  onClick={openNewExamModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer shadow-xs"
                >
                  <Plus className="w-4 h-4" />
                  <span>{isBn ? 'নতুন ভর্তি পরীক্ষা তৈরি করুন' : 'New Admission Test'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openNewLotteryModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer shadow-xs"
                >
                  <Plus className="w-4 h-4" />
                  <span>{isBn ? 'নতুন ভর্তি লটারি তৈরি করুন' : 'New Admission Lottery'}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Smart Unified Navigation Strip + Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <Link
              to="/students/admission"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 font-bold transition-colors"
            >
              <UserPlus className="w-3.5 h-3.5 text-indigo-600" />
              <span>{isBn ? 'নতুন ভর্তি' : 'New Admission'}</span>
            </Link>
            <span className="px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white font-bold">
              {isBn ? 'ভর্তি নির্বাচন' : 'Admission Selection'}
            </span>
            <Link
              to="/students/list"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 font-bold transition-colors"
            >
              <Users className="w-3.5 h-3.5 text-slate-600" />
              <span>{isBn ? 'শিক্ষার্থী তালিকা' : 'Student List'}</span>
            </Link>
          </div>

          {/* Two Clean Selection Method Pills */}
          <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 p-1">
            <button
              type="button"
              onClick={() => {
                setActiveOption('exam');
                setLotteryActivityOpen(false);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-bold transition-colors cursor-pointer ${
                activeOption === 'exam'
                  ? 'bg-slate-900 text-white dark:bg-indigo-600'
                  : 'text-slate-700 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              <ClipboardCheck className="w-3.5 h-3.5" />
              <span>
                {isBn
                  ? `ভর্তি পরীক্ষা (${toBengaliNumber(workspace.examActivities.length)})`
                  : `Admission Test (${workspace.examActivities.length})`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveOption('lottery');
                setExamActivityOpen(false);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-bold transition-colors cursor-pointer ${
                activeOption === 'lottery'
                  ? 'bg-slate-900 text-white dark:bg-indigo-600'
                  : 'text-slate-700 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>
                {isBn
                  ? `ভর্তি লটারি (${toBengaliNumber(workspace.lotteryActivities.length)})`
                  : `Admission Lottery (${workspace.lotteryActivities.length})`}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* =====================================================================
          OPTION 1: ভর্তি পরীক্ষা ব্যবস্থাপনা ও ওয়ার্কস্পেস
         ===================================================================== */}
      {activeOption === 'exam' && (
        <div className="space-y-4 text-xs">
          {/* SUB-WINDOW: ভর্তি পরীক্ষা ব্যবস্থাপনা ও পরিসংখ্যান (Shown when no activity is opened) */}
          {(!examActivityOpen || !currentExam || !currentExam.plan) && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="font-bold text-sm text-slate-900 dark:text-slate-100">
                {isBn ? 'ভর্তি পরীক্ষা ব্যবস্থাপনা ও পরিসংখ্যান' : 'Admission Test Management & Statistics'}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                <span>
                  {isBn ? 'মোট পরীক্ষা:' : 'Tests:'}{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {isBn ? toBengaliNumber(examStats.count) : examStats.count}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'পরীক্ষার্থী:' : 'Candidates:'}{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {isBn ? toBengaliNumber(examStats.totalCandidates) : examStats.totalCandidates}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'নির্বাচিত:' : 'Selected:'}{' '}
                  <strong className="text-emerald-700">
                    {isBn ? toBengaliNumber(examStats.totalSelected) : examStats.totalSelected}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'অপেক্ষমাণ:' : 'Waiting:'}{' '}
                  <strong className="text-amber-700">
                    {isBn ? toBengaliNumber(examStats.totalWaiting) : examStats.totalWaiting}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'চূড়ান্ত ভর্তিকৃত:' : 'Final Admitted:'}{' '}
                  <strong className="text-indigo-700">
                    {isBn ? toBengaliNumber(examStats.totalAdmitted) : examStats.totalAdmitted}
                  </strong>
                </span>
              </div>
            </div>

            {workspace.examActivities.length === 0 ? (
              <div className="p-8 text-center text-slate-500">
                {isBn
                  ? 'এখনও কোনো ভর্তি পরীক্ষা তৈরি করা হয়নি। উপরের "নতুন ভর্তি পরীক্ষা তৈরি করুন" বাটনে ক্লিক করে শুরু করুন।'
                  : 'No admission test created yet. Click "New Admission Test" above to begin.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                      <th className="px-4 py-2.5 font-semibold">{isBn ? 'পরীক্ষার নাম' : 'Exam Name'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'শ্রেণি ও শিক্ষাবর্ষ' : 'Class & Session'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'তারিখ ও আসন' : 'Date & Seats'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'পরীক্ষার্থী ও ফলাফল' : 'Candidates & Results'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'চূড়ান্ত ভর্তি' : 'Admitted'}</th>
                      <th className="px-4 py-2.5 font-semibold text-right">{isBn ? 'কার্যক্রম' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {workspace.examActivities.map((item) => {
                      const isActiveRow = item.activity.id === selectedExamId;
                      const selCnt = (item.latestRun?.entries || []).filter((e) => e.outcome === 'selected').length;
                      const waitCnt = (item.latestRun?.entries || []).filter((e) => e.outcome === 'waitlisted').length;
                      const admCnt = (item.latestRun?.entries || []).filter(
                        (e) => parseSelectionEntryAdmissionState(e).decision === 'admitted'
                      ).length;
                      return (
                        <tr
                          key={item.activity.id}
                          className={
                            isActiveRow
                              ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="px-4 py-2.5 font-bold text-slate-900 dark:text-slate-100">
                            {item.activity.titleBn}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="font-semibold">
                              {isBn ? item.activity.classLabelBn || item.activity.classLabel : item.activity.classLabel}
                            </span>{' '}
                            &middot; {isBn ? toBengaliNumber(item.activity.sessionLabel) : item.activity.sessionLabel}
                          </td>
                          <td className="px-3 py-2.5">
                            {item.plan?.examDate ? (isBn ? toBengaliNumber(item.plan.examDate) : item.plan.examDate) : '—'}{' '}
                            &middot;{' '}
                            {isBn
                              ? `আসন ${toBengaliNumber(item.seatPool?.totalCapacity || 0)}`
                              : `Seats ${item.seatPool?.totalCapacity || 0}`}
                          </td>
                          <td className="px-3 py-2.5">
                            {isBn
                              ? `পরীক্ষার্থী: ${toBengaliNumber(item.entries.length)} · নির্বাচিত: ${toBengaliNumber(selCnt)} · অপেক্ষমাণ: ${toBengaliNumber(waitCnt)}`
                              : `Cand: ${item.entries.length} · Sel: ${selCnt} · Wait: ${waitCnt}`}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                              {isBn ? `${toBengaliNumber(admCnt)} জন` : admCnt}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedExamId(item.activity.id);
                                  setExamActivityOpen(true);
                                  setExamStepTab(
                                    item.latestRun ? 'results' : item.entries.length > 0 ? 'marks' : 'roster'
                                  );
                                }}
                                className="px-3 py-1 rounded-lg font-semibold cursor-pointer bg-indigo-600 hover:bg-indigo-700 text-white"
                              >
                                {isBn ? 'ব্যবস্থাপনা' : 'Manage'}
                              </button>
                              {canEdit && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openEditExamByItem(item)}
                                    className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 cursor-pointer"
                                    title={isBn ? 'সম্পাদনা' : 'Edit'}
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleDeleteExamById(item.activity.id, item.activity.titleBn)}
                                    className="p-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 cursor-pointer"
                                    title={isBn ? 'মুছুন' : 'Delete'}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          )}

          {/* FOCUSED ACTIVE EXAM SUB-WORKSPACE (Breadcrumb + Compact Stats + 3 Step Tabs) */}
          {examActivityOpen && currentExam && currentExam.plan && (
            <>
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setExamActivityOpen(false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>{isBn ? 'সকল ভর্তি পরীক্ষা' : 'All Tests'}</span>
                    </button>
                    <div>
                      <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {currentExam.activity.titleBn}
                      </h2>
                      <p className="text-[11px] text-slate-500">
                        {isBn ? currentExam.activity.classLabelBn || currentExam.activity.classLabel : currentExam.activity.classLabel}
                        {' · '}
                        {isBn ? toBengaliNumber(currentExam.activity.sessionLabel) : currentExam.activity.sessionLabel}
                        {' · '}
                        {isBn
                          ? `আসন ${toBengaliNumber(currentExam.seatPool?.totalCapacity || 0)} · পরীক্ষার্থী ${toBengaliNumber(currentExam.entries.length)}`
                          : `Seats ${currentExam.seatPool?.totalCapacity || 0} · Candidates ${currentExam.entries.length}`}
                      </p>
                    </div>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => openEditExamByItem(currentExam)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{isBn ? 'পরীক্ষা সেটিংস' : 'Edit Exam'}</span>
                    </button>
                  )}
                </div>

                {/* Focused Step Tabs */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {[
                    {
                      id: 'roster' as const,
                      label: isBn
                        ? `১. আবেদনকারী ও রোল (${toBengaliNumber(currentExam.entries.length)})`
                        : `1. Roster & Rolls (${currentExam.entries.length})`,
                    },
                    {
                      id: 'marks' as const,
                      label: isBn ? '২. প্রবেশপত্র ও নম্বর এন্ট্রি' : '2. Admit Cards & Marks',
                    },
                    {
                      id: 'results' as const,
                      label: isBn
                        ? `৩. ফলাফল ও চূড়ান্ত ভর্তি (${toBengaliNumber(currentExam.latestRun?.entries?.length || 0)})`
                        : `3. Results & Admission (${currentExam.latestRun?.entries?.length || 0})`,
                    },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setExamStepTab(tab.id)}
                      className={`px-3.5 py-2 rounded-xl font-bold transition-colors cursor-pointer ${
                        examStepTab === tab.id
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* TAB 1: Candidate Roster Selection — Left-Aligned Selection Controls */}
              {examStepTab === 'roster' && (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {isBn
                        ? `আবেদনকারী / পরীক্ষার্থী তালিকা — ${currentExam.activity.titleBn}`
                        : `Applicant / Candidate Roster — ${currentExam.activity.titleEn}`}
                    </h2>
                    <p className="text-slate-500 mt-0.5">
                      {isBn
                        ? `উপলব্ধ শিক্ষার্থী: ${toBengaliNumber(filteredExamPoolStudents.length)} জন · নির্বাচিত পরীক্ষার্থী: ${toBengaliNumber(checkedExamStudentIds.length)} জন · আসন: ${toBengaliNumber(currentExam.seatPool?.totalCapacity || 0)}`
                        : `Available: ${filteredExamPoolStudents.length} · Selected: ${checkedExamStudentIds.length} · Seats: ${currentExam.seatPool?.totalCapacity || 0}`}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={busy || !canEdit}
                    onClick={() => handleSyncCandidates(checkedExamStudentIds)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{isBn ? 'পরীক্ষার্থী ও রোল সংরক্ষণ করুন' : 'Save Roster & Rolls'}</span>
                  </button>
                </div>

                {/* LEFT: ফিল্টারকৃত সবাই নির্বাচন > নির্বাচন মুছুন | RIGHT: Search & Section Filter */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || !canEdit}
                      onClick={() =>
                        setCheckedExamStudentIds(
                          Array.from(
                            new Set([
                              ...checkedExamStudentIds,
                              ...filteredExamPoolStudents.map((s) => s.id),
                            ])
                          )
                        )
                      }
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 font-semibold cursor-pointer"
                    >
                      {isBn ? 'ফিল্টারকৃত সবাই নির্বাচন' : 'Select All Filtered'}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canEdit}
                      onClick={() => setCheckedExamStudentIds([])}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold cursor-pointer"
                    >
                      {isBn ? 'নির্বাচন মুছুন' : 'Clear Selection'}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 flex-1 sm:max-w-md justify-end">
                    <div className="relative flex-1 min-w-[180px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={candidateSearch}
                        onChange={(e) => setCandidateSearch(e.target.value)}
                        placeholder={isBn ? 'নাম, ফরম নং বা আইডি খুঁজুন...' : 'Search name, form or ID...'}
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      />
                    </div>
                    {(academicSections || []).length > 0 && (
                      <select
                        value={candidateSectionFilter}
                        onChange={(e) => setCandidateSectionFilter(e.target.value)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      >
                        <option value="">{isBn ? 'সকল শাখা' : 'All Sections'}</option>
                        {(academicSections || []).map((sec) => (
                          <option key={sec.id} value={sec.id}>
                            {isBn ? sec.nameBn || sec.name : sec.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                <div className="max-h-52 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredExamPoolStudents.length === 0 ? (
                    <div className="p-6 text-center text-slate-500">
                      {isBn
                        ? 'এই শ্রেণি ও শিক্ষাবর্ষে কোনো শিক্ষার্থী পাওয়া যায়নি। প্রথমে "নতুন ভর্তি" থেকে যুক্ত বা ইমপোর্ট করুন।'
                        : 'No students found in this class/session.'}
                    </div>
                  ) : (
                    filteredExamPoolStudents.map((stu) => {
                      const checked = checkedExamStudentIds.includes(stu.id);
                      return (
                        <label
                          key={stu.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setCheckedExamStudentIds((prev) =>
                                  checked ? prev.filter((x) => x !== stu.id) : [...prev, stu.id]
                                )
                              }
                              className="rounded text-indigo-600"
                            />
                            <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                              {stu.formNo || stu.studentId}
                            </span>
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {isBn ? stu.nameBn || stu.name : stu.name || stu.nameBn}
                            </span>
                          </div>
                          <span className="text-slate-500">
                            {isBn
                              ? `পিতা: ${stu.fatherNameBn || stu.fatherName || '-'} · রোল: ${toBengaliNumber(stu.roll || '-')}`
                              : `Father: ${stu.fatherName || '-'} · Roll: ${stu.roll || '-'}`}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
              )}

              {/* TAB 2: Marks Entry & Admit Cards */}
              {examStepTab === 'marks' && (
                currentExam.entries.length === 0 ? (
                  <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-8 text-center space-y-3">
                    <p className="text-slate-600 dark:text-slate-300 font-medium">
                      {isBn
                        ? 'নম্বর এন্ট্রি বা প্রবেশপত্র তৈরির আগে আবেদনকারী ও রোল ট্যাব থেকে পরীক্ষার্থী সংরক্ষণ করুন।'
                        : 'Save candidates from the Roster & Rolls tab before entering marks or printing admit cards.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setExamStepTab('roster')}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer"
                    >
                      {isBn ? 'আবেদনকারী ও রোল ট্যাবে যান' : 'Go to Roster & Rolls'}
                    </button>
                  </div>
                ) : (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {isBn ? 'প্রবেশপত্র, নম্বর এন্ট্রি ও মেধাতালিকা প্রক্রিয়াকরণ' : 'Admit Cards, Marks Entry & Merit Processing'}
                      </h2>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleDownloadExamCandidateListPdf}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 font-semibold cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{isBn ? 'পরীক্ষার্থী তালিকা PDF' : 'Candidate List PDF'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadExamAdmitCardsPdf(currentExam.entries)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-900 hover:bg-indigo-100 font-semibold cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{isBn ? 'সকল প্রবেশপত্র PDF' : 'All Admit Cards PDF'}</span>
                      </button>
                      {canEdit && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSaveScoresAndProcess(false)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 font-semibold cursor-pointer"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>{isBn ? 'খসড়া নম্বর সংরক্ষণ' : 'Save Draft'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSaveScoresAndProcess(true)}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{isBn ? 'মেধাতালিকা তৈরি করুন' : 'Process Merit List'}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700">
                          <th className="px-3 py-2 font-semibold">{isBn ? 'পরীক্ষার রোল' : 'Exam Roll'}</th>
                          <th className="px-3 py-2 font-semibold">{isBn ? 'শিক্ষার্থী ও পিতা' : 'Student & Father'}</th>
                          <th className="px-3 py-2 font-semibold">{isBn ? 'উপস্থিতি' : 'Attendance'}</th>
                          {currentExam.plan.components.map((comp) => (
                            <th key={comp.id} className="px-3 py-2 font-semibold">
                              {comp.nameBn} ({isBn ? toBengaliNumber(comp.maxMarks) : comp.maxMarks})
                            </th>
                          ))}
                          <th className="px-3 py-2 font-semibold text-right">{isBn ? 'মোট' : 'Total'}</th>
                          <th className="px-3 py-2 font-semibold text-right">{isBn ? 'প্রবেশপত্র' : 'Admit'}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {currentExam.entries.map((ent) => {
                          const stu = studentMap.get(ent.applicantId);
                          const draft = scoreDrafts[ent.id] || {
                            attendance: 'present' as AdmissionTestAttendance,
                            scores: {},
                            roomName: '',
                          };
                          const isAbsent = draft.attendance === 'absent';
                          const liveTotal = isAbsent
                            ? null
                            : currentExam.plan!.components.reduce((acc, c) => {
                                const v = Number(draft.scores[c.id]);
                                return Number.isFinite(v) && draft.scores[c.id] !== '' ? acc + v : acc;
                              }, 0);

                          return (
                            <tr key={ent.id}>
                              <td className="px-3 py-2 font-mono font-bold">{ent.admissionExamRoll}</td>
                              <td className="px-3 py-2">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {isBn ? stu?.nameBn || stu?.name : stu?.name || stu?.nameBn}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {isBn
                                    ? `পিতা: ${stu?.fatherNameBn || stu?.fatherName || '-'} · ফরম/আইডি: ${stu?.formNo || stu?.studentId || '-'}`
                                    : `Father: ${stu?.fatherName || '-'} · ID: ${stu?.studentId || '-'}`}
                                </div>
                              </td>
                              <td className="px-3 py-2">
                                <select
                                  value={draft.attendance}
                                  disabled={!canEdit}
                                  onChange={(e) =>
                                    setScoreDrafts((prev) => ({
                                      ...prev,
                                      [ent.id]: {
                                        ...draft,
                                        attendance: e.target.value as AdmissionTestAttendance,
                                      },
                                    }))
                                  }
                                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                                >
                                  <option value="present">{isBn ? 'উপস্থিত' : 'Present'}</option>
                                  <option value="absent">{isBn ? 'অনুপস্থিত' : 'Absent'}</option>
                                </select>
                              </td>
                              {currentExam.plan!.components.map((comp) => (
                                <td key={comp.id} className="px-3 py-2">
                                  <input
                                    type="number"
                                    min={0}
                                    max={comp.maxMarks}
                                    step="0.5"
                                    disabled={!canEdit || isAbsent}
                                    value={isAbsent ? '' : draft.scores[comp.id] ?? ''}
                                    onChange={(e) =>
                                      setScoreDrafts((prev) => ({
                                        ...prev,
                                        [ent.id]: {
                                          ...draft,
                                          scores: { ...draft.scores, [comp.id]: e.target.value },
                                        },
                                      }))
                                    }
                                    className="w-20 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono disabled:opacity-40"
                                  />
                                </td>
                              ))}
                              <td className="px-3 py-2 text-right font-mono font-bold">
                                {isAbsent
                                  ? isBn
                                    ? 'অনু.'
                                    : 'ABS'
                                  : liveTotal !== null
                                    ? isBn
                                      ? toBengaliNumber(liveTotal)
                                      : liveTotal
                                    : '-'}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleDownloadExamAdmitCardsPdf([ent])}
                                  className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold cursor-pointer"
                                >
                                  PDF
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
                )
              )}

              {/* TAB 3: Merit Result, Single/Bulk Final Admission Confirmation & Institutional Pad PDF */}
              {examStepTab === 'results' && (
                !currentExam.latestRun ? (
                  <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-8 text-center space-y-3">
                    <p className="text-slate-600 dark:text-slate-300 font-medium">
                      {isBn
                        ? 'এখনও মেধাতালিকা তৈরি হয়নি। নম্বর এন্ট্রি ট্যাব থেকে "মেধাতালিকা তৈরি করুন" বাটনে ক্লিক করুন।'
                        : 'Merit list has not been processed yet. Process the merit list from the Admit Cards & Marks tab.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setExamStepTab('marks')}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer"
                    >
                      {isBn ? 'নম্বর এন্ট্রি ট্যাবে যান' : 'Go to Marks Entry'}
                    </button>
                  </div>
                ) : (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {isBn
                          ? `ভর্তি পরীক্ষা ফলাফল ${toBengaliNumber(currentExam.activity.sessionLabel)} — মেধাক্রম ও চূড়ান্ত ভর্তি নিশ্চিতকরণ`
                          : `Admission Test Result ${currentExam.activity.sessionLabel} — Merit & Final Admission`}
                      </h2>
                      <p className="text-slate-500 mt-0.5">
                        {isBn
                          ? 'ভর্তি নিশ্চিত করলে মেধাক্রম অনুযায়ী স্বয়ংক্রিয়ভাবে শ্রেণি রোল (০০১, ০০২...) মূল শিক্ষার্থী ডাটাবেজে সংরক্ষিত হবে।'
                          : 'Confirming admission assigns class rolls (001, 002...) strictly by merit position in the main student database.'}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        exportSelectionResultPdf({
                          institution,
                          staff,
                          campaign: currentExam.activity,
                          run: currentExam.latestRun!,
                          studentMap,
                          testEntries: currentExam.entries,
                          isBn,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>{isBn ? 'অফিসিয়াল প্যাডে ফলাফল PDF ডাউনলোড' : 'Official Letterhead Result PDF'}</span>
                    </button>
                  </div>

                  {/* LEFT: Bulk Selection Controls | RIGHT: Filter & Bulk Confirm/Not-Admitted Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setCheckedExamDecisionIds(
                            filteredExamResultEntries
                              .filter((e) => e.outcome === 'selected' || e.outcome === 'waitlisted')
                              .map((e) => e.applicantId)
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 font-semibold cursor-pointer"
                      >
                        {isBn ? 'ফিল্টারকৃত সবাই নির্বাচন' : 'Select All Filtered'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCheckedExamDecisionIds([])}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold cursor-pointer"
                      >
                        {isBn ? 'নির্বাচন মুছুন' : 'Clear Selection'}
                      </button>

                      <div className="inline-flex items-center rounded-lg border border-slate-200 p-0.5 bg-slate-50">
                        {(
                          [
                            { id: 'all' as const, bn: 'সকল' },
                            { id: 'selected' as const, bn: 'প্রাথমিক নির্বাচিত' },
                            { id: 'waitlisted' as const, bn: 'অপেক্ষমাণ' },
                            { id: 'admitted' as const, bn: 'চূড়ান্ত ভর্তিকৃত' },
                          ]
                        ).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setExamResultFilter(f.id)}
                            className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                              examResultFilter === f.id ? 'bg-slate-900 text-white' : 'text-slate-600'
                            }`}
                          >
                            {f.bn}
                          </button>
                        ))}
                      </div>
                    </div>

                    {canEdit && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || checkedExamDecisionIds.length === 0}
                          onClick={() =>
                            handleApplyFinalAdmissionDecision(
                              currentExam.activity.id,
                              checkedExamDecisionIds,
                              'admitted'
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          <span>
                            {isBn
                              ? `বাল্ক ভর্তি নিশ্চিত করুন (${toBengaliNumber(checkedExamDecisionIds.length)})`
                              : `Bulk Confirm Admission (${checkedExamDecisionIds.length})`}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy || checkedExamDecisionIds.length === 0}
                          onClick={() =>
                            handleApplyFinalAdmissionDecision(
                              currentExam.activity.id,
                              checkedExamDecisionIds,
                              'not_admitted'
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 font-semibold cursor-pointer disabled:opacity-50"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          <span>{isBn ? 'ভর্তি হয়নি চিহ্নিত করুন' : 'Mark Not Admitted'}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700">
                          <th className="px-3 py-2 w-8" />
                          <th className="px-3 py-2 font-semibold">{isBn ? 'মেরিট পজিশন' : 'Merit'}</th>
                          <th className="px-3 py-2 font-semibold">{isBn ? 'শিক্ষার্থী ও পিতার নাম' : 'Student & Father'}</th>
                          <th className="px-3 py-2 font-semibold">{isBn ? 'ফরম / পরীক্ষার রোল' : 'Form / Exam Roll'}</th>
                          <th className="px-3 py-2 font-semibold">{isBn ? 'প্রাপ্ত নম্বর' : 'Score'}</th>
                          <th className="px-3 py-2 font-semibold">{isBn ? 'ফলাফল তালিকা' : 'Selection'}</th>
                          <th className="px-3 py-2 font-semibold">{isBn ? 'শ্রেণি রোল ও ভর্তি' : 'Class Roll & Status'}</th>
                          {canEdit && (
                            <th className="px-3 py-2 font-semibold text-right">{isBn ? 'সিদ্ধান্ত' : 'Decision'}</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {filteredExamResultEntries.map((ent) => {
                          const stu = studentMap.get(ent.applicantId);
                          const te = currentExam.entries.find((x) => x.applicantId === ent.applicantId);
                          const admState = parseSelectionEntryAdmissionState(ent);
                          const isEligible = ent.outcome === 'selected' || ent.outcome === 'waitlisted';
                          const checked = checkedExamDecisionIds.includes(ent.applicantId);

                          return (
                            <tr key={ent.applicantId} className="hover:bg-slate-50/70">
                              <td className="px-3 py-2">
                                {isEligible && (
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setCheckedExamDecisionIds((prev) =>
                                        checked
                                          ? prev.filter((x) => x !== ent.applicantId)
                                          : [...prev, ent.applicantId]
                                      )
                                    }
                                    className="rounded text-indigo-600"
                                  />
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono font-bold">
                                #{isBn ? toBengaliNumber(ent.rank) : ent.rank}
                              </td>
                              <td className="px-3 py-2">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {isBn ? stu?.nameBn || stu?.name || ent.publicDisplayName : stu?.name || ent.publicDisplayName}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {isBn ? `পিতা: ${stu?.fatherNameBn || stu?.fatherName || '-'}` : `Father: ${stu?.fatherName || '-'}`}
                                </div>
                              </td>
                              <td className="px-3 py-2 font-mono">
                                {stu?.formNo ? `${stu.formNo} / ` : ''}
                                {te?.admissionExamRoll || ent.applicationNo}
                              </td>
                              <td className="px-3 py-2 font-mono font-bold">
                                {ent.score !== undefined && ent.score !== null
                                  ? isBn
                                    ? toBengaliNumber(ent.score)
                                    : ent.score
                                  : '-'}
                              </td>
                              <td className="px-3 py-2">
                                {ent.outcome === 'selected' ? (
                                  <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                                    {isBn ? 'প্রাথমিক নির্বাচিত' : 'Primary Selected'}
                                  </span>
                                ) : ent.outcome === 'waitlisted' ? (
                                  <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                                    {isBn
                                      ? `অপেক্ষমাণ #${toBengaliNumber(ent.waitlistPosition || 1)}`
                                      : `Waiting #${ent.waitlistPosition || 1}`}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">
                                    {ent.externalStatus || (isBn ? 'অনির্বাচিত' : 'Not Selected')}
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                {admState.decision === 'admitted' ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 font-bold">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                    {isBn
                                      ? `ভর্তি সম্পন্ন · রোল ${toBengaliNumber(admState.assignedRoll || stu?.roll || '')}`
                                      : `Admitted · Roll ${admState.assignedRoll || stu?.roll || ''}`}
                                  </span>
                                ) : admState.decision === 'not_admitted' ? (
                                  <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-semibold">
                                    {isBn ? 'ভর্তি হয়নি' : 'Not Admitted'}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">{isBn ? 'অনিষ্পন্ন' : 'Pending'}</span>
                                )}
                              </td>
                              {canEdit && (
                                <td className="px-3 py-2 text-right whitespace-nowrap">
                                  {isEligible && (
                                    <div className="inline-flex items-center gap-1">
                                      {admState.decision !== 'admitted' && (
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            handleApplyFinalAdmissionDecision(
                                              currentExam.activity.id,
                                              [ent.applicantId],
                                              'admitted'
                                            )
                                          }
                                          className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                        >
                                          {isBn ? 'ভর্তি নিশ্চিত' : 'Admit'}
                                        </button>
                                      )}
                                      {admState.decision !== 'not_admitted' && (
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            handleApplyFinalAdmissionDecision(
                                              currentExam.activity.id,
                                              [ent.applicantId],
                                              'not_admitted'
                                            )
                                          }
                                          className="px-2 py-1 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-700 font-semibold cursor-pointer"
                                        >
                                          {isBn ? 'ভর্তি হয়নি' : 'Not Admitted'}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
                )
              )}
            </>
          )}
        </div>
      )}

      {/* =====================================================================
          OPTION 2: ভর্তি লটারি ব্যবস্থাপনা ও ওয়ার্কস্পেস
         ===================================================================== */}
      {activeOption === 'lottery' && (
        <div className="space-y-4 text-xs">
          {/* SUB-WINDOW: ভর্তি লটারি ব্যবস্থাপনা ও পরিসংখ্যান (Shown when no lottery is opened) */}
          {(!lotteryActivityOpen || !currentLottery) && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="font-bold text-sm text-slate-900 dark:text-slate-100">
                {isBn ? 'ভর্তি লটারি ব্যবস্থাপনা ও পরিসংখ্যান' : 'Admission Lottery Management & Statistics'}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                <span>
                  {isBn ? 'মোট লটারি:' : 'Lotteries:'}{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {isBn ? toBengaliNumber(lotteryStats.count) : lotteryStats.count}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'অংশগ্রহণকারী:' : 'Participants:'}{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {isBn ? toBengaliNumber(lotteryStats.totalParticipants) : lotteryStats.totalParticipants}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'নির্বাচিত:' : 'Selected:'}{' '}
                  <strong className="text-emerald-700">
                    {isBn ? toBengaliNumber(lotteryStats.totalSelected) : lotteryStats.totalSelected}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'অপেক্ষমাণ:' : 'Waiting:'}{' '}
                  <strong className="text-amber-700">
                    {isBn ? toBengaliNumber(lotteryStats.totalWaiting) : lotteryStats.totalWaiting}
                  </strong>
                </span>
                <span>&middot;</span>
                <span>
                  {isBn ? 'চূড়ান্ত ভর্তিকৃত:' : 'Final Admitted:'}{' '}
                  <strong className="text-indigo-700">
                    {isBn ? toBengaliNumber(lotteryStats.totalAdmitted) : lotteryStats.totalAdmitted}
                  </strong>
                </span>
              </div>
            </div>

            {workspace.lotteryActivities.length === 0 ? (
              <div className="p-8 text-center text-slate-500">
                {isBn
                  ? 'এখনও কোনো ভর্তি লটারি তৈরি করা হয়নি। উপরের "নতুন ভর্তি লটারি তৈরি করুন" বাটনে ক্লিক করে শুরু করুন।'
                  : 'No admission lottery created yet. Click "New Admission Lottery" above to begin.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                      <th className="px-4 py-2.5 font-semibold">{isBn ? 'লটারির নাম' : 'Lottery Name'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'শ্রেণি ও শিক্ষাবর্ষ' : 'Class & Session'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'আসনসংখ্যা' : 'Seats'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'অংশগ্রহণকারী ও অবস্থা' : 'Participants & Status'}</th>
                      <th className="px-3 py-2.5 font-semibold">{isBn ? 'চূড়ান্ত ভর্তি' : 'Admitted'}</th>
                      <th className="px-4 py-2.5 font-semibold text-right">{isBn ? 'কার্যক্রম' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {workspace.lotteryActivities.map((item) => {
                      const isActiveRow = item.activity.id === selectedLotteryId;
                      const selCnt = (item.latestRun?.entries || []).filter((e) => e.outcome === 'selected').length;
                      const waitCnt = (item.latestRun?.entries || []).filter((e) => e.outcome === 'waitlisted').length;
                      const admCnt = (item.latestRun?.entries || []).filter(
                        (e) => parseSelectionEntryAdmissionState(e).decision === 'admitted'
                      ).length;

                      return (
                        <tr
                          key={item.activity.id}
                          className={
                            isActiveRow
                              ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="px-4 py-2.5 font-bold text-slate-900 dark:text-slate-100">
                            {item.activity.titleBn}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="font-semibold">
                              {isBn ? item.activity.classLabelBn || item.activity.classLabel : item.activity.classLabel}
                            </span>{' '}
                            &middot; {isBn ? toBengaliNumber(item.activity.sessionLabel) : item.activity.sessionLabel}
                          </td>
                          <td className="px-3 py-2.5">
                            {isBn
                              ? toBengaliNumber(item.seatPool?.totalCapacity || 0)
                              : item.seatPool?.totalCapacity || 0}
                          </td>
                          <td className="px-3 py-2.5">
                            {item.latestRun
                              ? isBn
                                ? `ড্র সম্পন্ন · নির্বাচিত: ${toBengaliNumber(selCnt)} · অপেক্ষমাণ: ${toBengaliNumber(waitCnt)}`
                                : `Drawn · Sel: ${selCnt} · Wait: ${waitCnt}`
                              : isBn
                                ? `প্রস্তুত হচ্ছে · অংশগ্রহণকারী: ${toBengaliNumber(item.participantStudentIds.length)}`
                                : `Draft · Participants: ${item.participantStudentIds.length}`}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                              {isBn ? `${toBengaliNumber(admCnt)} জন` : admCnt}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedLotteryId(item.activity.id);
                                  setLotteryActivityOpen(true);
                                  setLotteryStepTab(item.latestRun ? 'results' : 'participants');
                                }}
                                className="px-3 py-1 rounded-lg font-semibold cursor-pointer bg-indigo-600 hover:bg-indigo-700 text-white"
                              >
                                {isBn ? 'ব্যবস্থাপনা' : 'Manage'}
                              </button>
                              {canEdit && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openEditLotteryModal(item)}
                                    className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 cursor-pointer"
                                    title={isBn ? 'সম্পাদনা' : 'Edit'}
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleDeleteLotteryById(item.activity.id, item.activity.titleBn)}
                                    className="p-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 cursor-pointer"
                                    title={isBn ? 'মুছুন' : 'Delete'}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          )}

          {/* FOCUSED ACTIVE LOTTERY SUB-WORKSPACE */}
          {lotteryActivityOpen && currentLottery && (
            <>
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setLotteryActivityOpen(false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>{isBn ? 'সকল ভর্তি লটারি' : 'All Lotteries'}</span>
                    </button>
                    <div>
                      <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {currentLottery.activity.titleBn}
                      </h2>
                      <p className="text-[11px] text-slate-500">
                        {isBn ? currentLottery.activity.classLabelBn || currentLottery.activity.classLabel : currentLottery.activity.classLabel}
                        {' · '}
                        {isBn ? toBengaliNumber(currentLottery.activity.sessionLabel) : currentLottery.activity.sessionLabel}
                        {' · '}
                        {isBn
                          ? `আসন ${toBengaliNumber(currentLottery.seatPool?.totalCapacity || 0)} · অংশগ্রহণকারী ${toBengaliNumber(currentLottery.participantStudentIds.length)}`
                          : `Seats ${currentLottery.seatPool?.totalCapacity || 0} · Participants ${currentLottery.participantStudentIds.length}`}
                      </p>
                    </div>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => openEditLotteryModal(currentLottery)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{isBn ? 'লটারি সেটিংস' : 'Edit Lottery'}</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {[
                    {
                      id: 'participants' as const,
                      label: isBn
                        ? `১. অংশগ্রহণকারী ও লটারি (${toBengaliNumber(currentLottery.participantStudentIds.length)})`
                        : `1. Participants & Draw (${currentLottery.participantStudentIds.length})`,
                    },
                    {
                      id: 'results' as const,
                      label: isBn
                        ? `২. ফলাফল ও চূড়ান্ত ভর্তি (${toBengaliNumber(currentLottery.latestRun?.entries?.length || 0)})`
                        : `2. Results & Admission (${currentLottery.latestRun?.entries?.length || 0})`,
                    },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setLotteryStepTab(tab.id)}
                      className={`px-3.5 py-2 rounded-xl font-bold transition-colors cursor-pointer ${
                        lotteryStepTab === tab.id
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

          {/* ACTIVE LOTTERY PARTICIPANT PICKER (Before Draw) */}
          {lotteryStepTab === 'participants' && (
            currentLottery.latestRun ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-8 text-center space-y-3">
                <p className="text-slate-700 dark:text-slate-200 font-semibold">
                  {isBn
                    ? 'এই লটারির ড্র ইতিমধ্যে সম্পন্ন হয়েছে। ফলাফল ও চূড়ান্ত ভর্তি ট্যাব থেকে ফলাফল দেখুন।'
                    : 'This lottery draw is already completed. View results in the Results & Admission tab.'}
                </p>
                <button
                  type="button"
                  onClick={() => setLotteryStepTab('results')}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer"
                >
                  {isBn ? 'ফলাফল ও চূড়ান্ত ভর্তি দেখুন' : 'View Results & Admission'}
                </button>
              </div>
            ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {isBn
                      ? `লটারির অংশগ্রহণকারী নির্বাচন — ${currentLottery.activity.titleBn}`
                      : `Lottery Participants — ${currentLottery.activity.titleEn}`}
                  </h2>
                  <p className="text-slate-500 mt-0.5">
                    {isBn
                      ? `উপলব্ধ শিক্ষার্থী: ${toBengaliNumber(filteredLotteryPoolStudents.length)} জন · নির্বাচিত অংশগ্রহণকারী: ${toBengaliNumber(checkedLotteryStudentIds.length)} জন · আসন: ${toBengaliNumber(currentLottery.seatPool?.totalCapacity || 0)}`
                      : `Available: ${filteredLotteryPoolStudents.length} · Selected: ${checkedLotteryStudentIds.length} · Seats: ${currentLottery.seatPool?.totalCapacity || 0}`}
                  </p>
                </div>

                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRunActiveLottery('save_only')}
                      className="px-3.5 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 font-semibold cursor-pointer"
                    >
                      {isBn ? 'তালিকা সংরক্ষণ' : 'Save List'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRunActiveLottery('office_draw')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <Shuffle className="w-3.5 h-3.5" />
                      <span>{isBn ? 'অফিস মোডে লটারি সম্পন্ন করুন' : 'Run Lottery (Office Mode)'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRunActiveLottery('live_draw')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <MonitorPlay className="w-4 h-4" />
                      <span>{isBn ? 'লটারি করে লাইভ স্টুডিও দেখান' : 'Run & Open Live Lottery Studio'}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* LEFT: ফিল্টারকৃত সবাই নির্বাচন > নির্বাচন মুছুন | RIGHT: Search */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || !canEdit}
                    onClick={() =>
                      setCheckedLotteryStudentIds(
                        Array.from(
                          new Set([
                            ...checkedLotteryStudentIds,
                            ...filteredLotteryPoolStudents.map((s) => s.id),
                          ])
                        )
                      )
                    }
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 font-semibold cursor-pointer"
                  >
                    {isBn ? 'ফিল্টারকৃত সবাই নির্বাচন' : 'Select All Filtered'}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !canEdit}
                    onClick={() => setCheckedLotteryStudentIds([])}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold cursor-pointer"
                  >
                    {isBn ? 'নির্বাচন মুছুন' : 'Clear Selection'}
                  </button>
                </div>

                <div className="relative flex-1 sm:max-w-sm">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={lotterySearch}
                    onChange={(e) => setLotterySearch(e.target.value)}
                    placeholder={isBn ? 'নাম, ফরম নং বা আইডি খুঁজুন...' : 'Search student...'}
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
                {filteredLotteryPoolStudents.length === 0 ? (
                  <div className="p-6 text-center text-slate-500">
                    {isBn
                      ? 'এই শ্রেণি ও শিক্ষাবর্ষে কোনো শিক্ষার্থী নেই।'
                      : 'No enrolled students found in this class/session.'}
                  </div>
                ) : (
                  filteredLotteryPoolStudents.map((stu) => {
                    const checked = checkedLotteryStudentIds.includes(stu.id);
                    return (
                      <label
                        key={stu.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setCheckedLotteryStudentIds((prev) =>
                                checked ? prev.filter((x) => x !== stu.id) : [...prev, stu.id]
                              )
                            }
                            className="rounded text-indigo-600"
                          />
                          <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                            {stu.formNo || stu.studentId}
                          </span>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {isBn ? stu.nameBn || stu.name : stu.name || stu.nameBn}
                          </span>
                        </div>
                        <span className="text-slate-500">
                          {isBn
                            ? `পিতা: ${stu.fatherNameBn || stu.fatherName || '-'} · রোল: ${toBengaliNumber(stu.roll || '-')}`
                            : `Father: ${stu.fatherName || '-'} · Roll: ${stu.roll || '-'}`}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
            )
          )}

          {/* COMMITTED LOTTERY RESULTS, MERIT ROLL ASSIGNMENT & OFFICIAL PAD PDF */}
          {lotteryStepTab === 'results' && (
            !currentLottery.latestRun ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-8 text-center space-y-3">
                <p className="text-slate-600 dark:text-slate-300 font-medium">
                  {isBn
                    ? 'এখনও লটারি ড্র সম্পন্ন হয়নি। অংশগ্রহণকারী ও লটারি ট্যাব থেকে অফিস মোড বা লাইভ অডিটোরিয়াম ড্র পরিচালনা করুন।'
                    : 'Lottery draw has not been executed yet. Run Office Mode or Live Auditorium Draw from the Participants & Draw tab.'}
                </p>
                <button
                  type="button"
                  onClick={() => setLotteryStepTab('participants')}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer"
                >
                  {isBn ? 'অংশগ্রহণকারী ও লটারি ট্যাবে যান' : 'Go to Participants & Draw'}
                </button>
              </div>
            ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {isBn
                      ? `ভর্তি লটারী ফলাফল - ${toBengaliNumber(currentLottery.activity.sessionLabel)} (${currentLottery.activity.titleBn})`
                      : `Lottery Results — ${currentLottery.activity.titleEn}`}
                  </h2>
                  <p className="text-slate-500 mt-0.5 inline-flex items-center gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>
                      {isBn
                        ? `লটারি ক্রম অনুযায়ী শ্রেণি রোল নির্ধারণ ও চূড়ান্ত ভর্তি নিশ্চিত করুন · SHA-256: ${currentLottery.latestRun.resultHash.slice(0, 12)}`
                        : `Confirm admissions to assign lottery-order class rolls · SHA-256: ${currentLottery.latestRun.resultHash.slice(0, 12)}`}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setLiveStudioRun({
                        run: currentLottery.latestRun!,
                        activityIndex: 0,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer"
                  >
                    <MonitorPlay className="w-4 h-4" />
                    <span>{isBn ? 'লাইভ লটারি স্টুডিও (৪ এভাটার)' : 'Open Live Lottery Studio'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportSelectionResultPdf({
                        institution,
                        staff,
                        campaign: currentLottery.activity,
                        run: currentLottery.latestRun!,
                        studentMap,
                        isBn,
                        includeAuditProof: true,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>{isBn ? 'অফিসিয়াল প্যাডে ফলাফল PDF ডাউনলোড' : 'Official Letterhead Result PDF'}</span>
                  </button>
                </div>
              </div>

              {/* LEFT: ফিল্টারকৃত সবাই নির্বাচন > নির্বাচন মুছুন | RIGHT: Bulk Final Admission Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setCheckedLotteryDecisionIds(
                        filteredLotteryResultEntries
                          .filter((e) => e.outcome === 'selected' || e.outcome === 'waitlisted')
                          .map((e) => e.applicantId)
                      )
                    }
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 font-semibold cursor-pointer"
                  >
                    {isBn ? 'ফিল্টারকৃত সবাই নির্বাচন' : 'Select All Filtered'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCheckedLotteryDecisionIds([])}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold cursor-pointer"
                  >
                    {isBn ? 'নির্বাচন মুছুন' : 'Clear Selection'}
                  </button>

                  <div className="inline-flex items-center rounded-lg border border-slate-200 p-0.5 bg-slate-50">
                    {(
                      [
                        { id: 'all' as const, bn: 'সকল' },
                        { id: 'selected' as const, bn: 'প্রাথমিক নির্বাচিত' },
                        { id: 'waitlisted' as const, bn: 'অপেক্ষমাণ' },
                        { id: 'admitted' as const, bn: 'চূড়ান্ত ভর্তিকৃত' },
                      ]
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setLotteryResultFilter(f.id)}
                        className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                          lotteryResultFilter === f.id ? 'bg-slate-900 text-white' : 'text-slate-600'
                        }`}
                      >
                        {f.bn}
                      </button>
                    ))}
                  </div>
                </div>

                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || checkedLotteryDecisionIds.length === 0}
                      onClick={() =>
                        handleApplyFinalAdmissionDecision(
                          currentLottery.activity.id,
                          checkedLotteryDecisionIds,
                          'admitted'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>
                        {isBn
                          ? `বাল্ক ভর্তি নিশ্চিত করুন (${toBengaliNumber(checkedLotteryDecisionIds.length)})`
                          : `Bulk Confirm Admission (${checkedLotteryDecisionIds.length})`}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={busy || checkedLotteryDecisionIds.length === 0}
                      onClick={() =>
                        handleApplyFinalAdmissionDecision(
                          currentLottery.activity.id,
                          checkedLotteryDecisionIds,
                          'not_admitted'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <UserX className="w-3.5 h-3.5" />
                      <span>{isBn ? 'ভর্তি হয়নি চিহ্নিত করুন' : 'Mark Not Admitted'}</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700">
                      <th className="px-3 py-2 w-8" />
                      <th className="px-3 py-2 font-semibold">{isBn ? 'মেরিট / লটারি ক্রম' : 'Order'}</th>
                      <th className="px-3 py-2 font-semibold">{isBn ? 'শিক্ষার্থী ও পিতার নাম' : 'Student & Father'}</th>
                      <th className="px-3 py-2 font-semibold">{isBn ? 'ফরম / আইডি নং' : 'Form / ID'}</th>
                      <th className="px-3 py-2 font-semibold">{isBn ? 'ফলাফল তালিকা' : 'Selection'}</th>
                      <th className="px-3 py-2 font-semibold">{isBn ? 'শ্রেণি রোল ও ভর্তি' : 'Class Roll & Status'}</th>
                      {canEdit && (
                        <th className="px-3 py-2 font-semibold text-right">{isBn ? 'সিদ্ধান্ত' : 'Decision'}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredLotteryResultEntries.map((ent) => {
                      const stu = studentMap.get(ent.applicantId);
                      const admState = parseSelectionEntryAdmissionState(ent);
                      const checked = checkedLotteryDecisionIds.includes(ent.applicantId);

                      return (
                        <tr key={ent.applicantId} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setCheckedLotteryDecisionIds((prev) =>
                                  checked
                                    ? prev.filter((x) => x !== ent.applicantId)
                                    : [...prev, ent.applicantId]
                                )
                              }
                              className="rounded text-indigo-600"
                            />
                          </td>
                          <td className="px-3 py-2 font-mono font-bold">
                            #{isBn ? toBengaliNumber(ent.rank) : ent.rank}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {isBn ? stu?.nameBn || stu?.name || ent.publicDisplayName : stu?.name || ent.publicDisplayName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {isBn ? `পিতা: ${stu?.fatherNameBn || stu?.fatherName || '-'}` : `Father: ${stu?.fatherName || '-'}`}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono">{stu?.formNo || ent.applicationNo}</td>
                          <td className="px-3 py-2">
                            {ent.outcome === 'selected' ? (
                              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                                {isBn ? 'প্রাথমিক নির্বাচিত' : 'Primary Selected'}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                                {isBn
                                  ? `অপেক্ষমাণ #${toBengaliNumber(ent.waitlistPosition || 1)}`
                                  : `Waiting #${ent.waitlistPosition || 1}`}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {admState.decision === 'admitted' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 font-bold">
                                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                {isBn
                                  ? `ভর্তি সম্পন্ন · রোল ${toBengaliNumber(admState.assignedRoll || stu?.roll || '')}`
                                  : `Admitted · Roll ${admState.assignedRoll || stu?.roll || ''}`}
                              </span>
                            ) : admState.decision === 'not_admitted' ? (
                              <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-semibold">
                                {isBn ? 'ভর্তি হয়নি' : 'Not Admitted'}
                              </span>
                            ) : (
                              <span className="text-slate-400">{isBn ? 'অনিষ্পন্ন' : 'Pending'}</span>
                            )}
                          </td>
                          {canEdit && (
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {admState.decision !== 'admitted' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      handleApplyFinalAdmissionDecision(
                                        currentLottery.activity.id,
                                        [ent.applicantId],
                                        'admitted'
                                      )
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                                  >
                                    {isBn ? 'ভর্তি নিশ্চিত' : 'Admit'}
                                  </button>
                                )}
                                {admState.decision !== 'not_admitted' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      handleApplyFinalAdmissionDecision(
                                        currentLottery.activity.id,
                                        [ent.applicantId],
                                        'not_admitted'
                                      )
                                    }
                                    className="px-2 py-1 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-700 font-semibold cursor-pointer"
                                  >
                                    {isBn ? 'ভর্তি হয়নি' : 'Not Admitted'}
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            )
          )}
            </>
          )}
        </div>
      )}

      {/* =====================================================================
          EXAM SETUP MODAL
         ===================================================================== */}
      {showExamSetupForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveExamSetup}
            role="dialog"
            aria-modal="true"
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden text-xs"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {editingExamId
                  ? isBn
                    ? 'ভর্তি পরীক্ষা সম্পাদনা'
                    : 'Edit Admission Test'
                  : isBn
                    ? 'নতুন ভর্তি পরীক্ষা নির্ধারণ'
                    : 'Configure Admission Test'}
              </h2>
              <button
                type="button"
                onClick={() => setShowExamSetupForm(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              <div>
                <label className="block font-semibold mb-1">{isBn ? 'পরীক্ষার নাম *' : 'Exam Name *'}</label>
                <input
                  type="text"
                  required
                  value={examTitleBn}
                  onChange={(e) => setExamTitleBn(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'শিক্ষাবর্ষ / সেশন *' : 'Session *'}</label>
                  <select
                    value={examSessionId}
                    onChange={(e) => setExamSessionId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    {sortedSessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {isBn ? s.nameBn || s.name : s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'শ্রেণি *' : 'Class *'}</label>
                  <select
                    value={examClassId}
                    onChange={(e) => setExamClassId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    {sortedClasses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {isBn ? c.nameBn || c.name : c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'আসনসংখ্যা *' : 'Seats *'}</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={examSeats}
                    onChange={(e) => setExamSeats(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'পরীক্ষার তারিখ' : 'Exam Date'}</label>
                  <input
                    type="date"
                    value={examDate}
                    onChange={(e) => setExamDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'শুরুর সময়' : 'Start Time'}</label>
                  <input
                    type="time"
                    value={examTime}
                    onChange={(e) => setExamTime(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'সর্বমোট পাশ নম্বর (ঐচ্ছিক)' : 'Total Pass Marks'}</label>
                  <input
                    type="number"
                    min={0}
                    value={examPassMarks}
                    onChange={(e) => setExamPassMarks(e.target.value)}
                    placeholder={isBn ? 'যেমন: ৪০' : 'e.g. 40'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {isBn ? 'প্রযোজ্য বিষয় ও পূর্ণমান' : 'Subjects & Full Marks'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setExamSubjects((prev) => [...prev, { nameBn: '', maxMarks: '25', passMarks: '' }])
                    }
                    className="text-indigo-600 font-semibold hover:underline cursor-pointer"
                  >
                    + {isBn ? 'বিষয় যুক্ত করুন' : 'Add Subject'}
                  </button>
                </div>

                {examSubjects.map((sub, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      placeholder={isBn ? 'বিষয়ের নাম' : 'Subject'}
                      value={sub.nameBn}
                      onChange={(e) =>
                        setExamSubjects((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, nameBn: e.target.value } : item))
                        )
                      }
                      className="col-span-6 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                    <input
                      type="number"
                      min={1}
                      placeholder={isBn ? 'পূর্ণমান' : 'Full Marks'}
                      value={sub.maxMarks}
                      onChange={(e) =>
                        setExamSubjects((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, maxMarks: e.target.value } : item))
                        )
                      }
                      className="col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                    <input
                      type="number"
                      min={0}
                      placeholder={isBn ? 'পাশ' : 'Pass'}
                      value={sub.passMarks}
                      onChange={(e) =>
                        setExamSubjects((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, passMarks: e.target.value } : item))
                        )
                      }
                      className="col-span-2 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                    <button
                      type="button"
                      disabled={examSubjects.length <= 1}
                      onClick={() => setExamSubjects((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 p-1.5 text-rose-600 hover:bg-rose-50 rounded cursor-pointer disabled:opacity-30"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowExamSetupForm(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 font-semibold cursor-pointer"
              >
                {isBn ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {isBn ? 'সংরক্ষণ করুন' : 'Save Setup'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =====================================================================
          LOTTERY SETUP / EDIT MODAL
         ===================================================================== */}
      {showLotterySetupModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveLotteryModal}
            role="dialog"
            aria-modal="true"
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-lg flex flex-col overflow-hidden text-xs"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {editingLotteryId
                  ? isBn
                    ? 'ভর্তি লটারি সম্পাদনা'
                    : 'Edit Admission Lottery'
                  : isBn
                    ? 'নতুন ভর্তি লটারি নির্ধারণ'
                    : 'Configure Admission Lottery'}
              </h2>
              <button
                type="button"
                onClick={() => setShowLotterySetupModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block font-semibold mb-1">{isBn ? 'লটারির নাম *' : 'Lottery Name *'}</label>
                <input
                  type="text"
                  required
                  value={lotteryTitleBn}
                  onChange={(e) => setLotteryTitleBn(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'শিক্ষাবর্ষ / সেশন *' : 'Session *'}</label>
                  <select
                    value={lotterySessionId}
                    onChange={(e) => setLotterySessionId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    {sortedSessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {isBn ? s.nameBn || s.name : s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'শ্রেণি *' : 'Class *'}</label>
                  <select
                    value={lotteryClassId}
                    onChange={(e) => setLotteryClassId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    {sortedClasses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {isBn ? c.nameBn || c.name : c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">{isBn ? 'আসনসংখ্যা *' : 'Seats *'}</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={lotterySeats}
                    onChange={(e) => setLotterySeats(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowLotterySetupModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 font-semibold cursor-pointer"
              >
                {isBn ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {isBn ? 'সংরক্ষণ করুন' : 'Save Setup'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Fullscreen Auditorium Live Lottery Studio with 4 Realistic Avatars */}
      {liveStudioRun && currentLottery && (
        <LotteryLiveDrawStudio
          isOpen={Boolean(liveStudioRun)}
          onClose={() => setLiveStudioRun(null)}
          onOpenResults={() => setLiveStudioRun(null)}
          institution={institution}
          campaign={currentLottery.activity}
          run={liveStudioRun.run}
          isBn={isBn}
        />
      )}
    </div>
  );
};

export default AdmissionSelectionPage;
