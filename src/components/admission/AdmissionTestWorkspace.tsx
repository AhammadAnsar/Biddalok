import React, { useMemo, useState } from 'react';
import {
  Plus,
  Trash2,
  Users,
  Printer,
  CheckCircle2,
  Award,
  Save,
  Lock,
  FileSpreadsheet,
  ArrowRight,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionSelectionRun,
  AdmissionTestAttendance,
  AdmissionTestComponent,
  AdmissionTestEntry,
  AdmissionTestPlan,
  Institution,
  Room,
  StaffMember,
} from '../../types';
import {
  approveAdmissionTestScores,
  assignAdmissionExamCandidates,
  generateAdmissionTestMeritRun,
  saveAdmissionTestPlan,
  saveAdmissionTestScores,
} from '../../services/admission/admissionTestService';
import {
  exportAdmissionAdmitCardsPdf,
  exportAdmissionExamAttendanceSheetPdf,
} from '../../utils/admissionPdfExporter';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';

interface AdmissionTestWorkspaceProps {
  campaign: AdmissionCampaign;
  plans: AdmissionTestPlan[];
  entries: AdmissionTestEntry[];
  selectionRuns: AdmissionSelectionRun[];
  eligibleCount: number;
  applicantMap: Map<string, AdmissionApplicant>;
  applicationMap: Map<string, AdmissionApplication>;
  rooms: Room[];
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  canManageExam: boolean;
  canEnterMarks: boolean;
  canApproveResults: boolean;
  isBn: boolean;
  onRefresh: () => Promise<void>;
  onOpenResults?: () => void;
}

export const AdmissionTestWorkspace: React.FC<AdmissionTestWorkspaceProps> = ({
  campaign,
  plans,
  entries,
  selectionRuns,
  eligibleCount,
  applicantMap,
  applicationMap,
  rooms,
  institution,
  staff,
  canManageExam,
  canEnterMarks,
  canApproveResults,
  isBn,
  onRefresh,
  onOpenResults,
}) => {
  const activePlan = plans[0] || null;
  const planEntries = useMemo(
    () =>
      activePlan
        ? entries
            .filter((e) => e.testPlanId === activePlan.id)
            .sort((a, b) => a.admissionExamRoll.localeCompare(b.admissionExamRoll))
        : [],
    [activePlan, entries]
  );

  const activeMeritRun = useMemo(
    () =>
      selectionRuns.find(
        (r) => r.runType === 'admission_test' && r.status !== 'cancelled' && r.status !== 'superseded'
      ) || null,
    [selectionRuns]
  );

  // Plan setup state (used when no plan exists yet)
  const [titleBn, setTitleBn] = useState(`${campaign.titleBn} — ভর্তি পরীক্ষা`);
  const [examDate, setExamDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('11:30');
  const [scoringMode, setScoringMode] = useState<'raw_total' | 'weighted_normalized'>('raw_total');
  const [passPercentage, setPassPercentage] = useState<number>(33);
  const [showAdvancedRules, setShowAdvancedRules] = useState(false);
  const [components, setComponents] = useState<AdmissionTestComponent[]>([
    { id: 'cmp_bn', nameBn: 'বাংলা', nameEn: 'Bangla', maxMarks: 30 },
    { id: 'cmp_en', nameBn: 'ইংরেজি', nameEn: 'English', maxMarks: 30 },
    { id: 'cmp_math', nameBn: 'গণিত', nameEn: 'Mathematics', maxMarks: 40 },
  ]);

  // Local draft edits for marks & attendance
  const [draftScores, setDraftScores] = useState<
    Record<string, { attendance: AdmissionTestAttendance; scores: Record<string, string> }>
  >({});
  const [busy, setBusy] = useState(false);

  const isLocked = activePlan?.status === 'scores_approved' || activePlan?.status === 'published';

  // Compute current step index (0..3): পরীক্ষা সেটআপ -> পরীক্ষা ও নম্বর -> ফলাফল তৈরি -> ভর্তি নিশ্চিত
  const currentStep = !activePlan
    ? 0
    : !isLocked
      ? 1
      : !activeMeritRun
        ? 2
        : 3;

  const steps = [
    { bn: '১. পরীক্ষা সেটআপ', en: '1. Exam Setup' },
    { bn: '২. পরীক্ষা ও নম্বর', en: '2. Exam & Marks' },
    { bn: '৩. ফলাফল তৈরি', en: '3. Merit Result' },
    { bn: '৪. ভর্তি নিশ্চিত', en: '4. Confirm Admission' },
  ];

  const getRowDraft = (entry: AdmissionTestEntry) => {
    if (draftScores[entry.id]) return draftScores[entry.id];
    const scores: Record<string, string> = {};
    for (const c of activePlan?.components || []) {
      const val = entry.componentScores[c.id];
      scores[c.id] = val === null || val === undefined ? '' : String(val);
    }
    return { attendance: entry.attendance, scores };
  };

  const updateRowDraft = (
    entry: AdmissionTestEntry,
    patch: Partial<{ attendance: AdmissionTestAttendance; scores: Record<string, string> }>
  ) => {
    const current = getRowDraft(entry);
    setDraftScores((prev) => ({
      ...prev,
      [entry.id]: {
        attendance: patch.attendance ?? current.attendance,
        scores: patch.scores ?? current.scores,
      },
    }));
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      // Only attach rooms when existing institutional rooms cover candidate count safely
      const candidateRoomSlots = rooms.slice(0, 12).map((r) => ({
        roomId: r.id,
        roomName: r.nameBn || r.name,
        capacity: r.capacity || 30,
      }));
      const totalRoomCap = candidateRoomSlots.reduce((s, r) => s + r.capacity, 0);
      const safeRooms = totalRoomCap >= eligibleCount ? candidateRoomSlots : [];

      const planRes = await saveAdmissionTestPlan({
        campaignId: campaign.id,
        titleBn,
        titleEn: `${campaign.titleEn} — Admission Test`,
        examDate,
        startTime,
        endTime,
        scoringMode,
        passPercentage,
        components: components.map((c) => ({
          ...c,
          weight: scoringMode === 'weighted_normalized' ? c.weight || c.maxMarks : undefined,
        })),
        rooms: safeRooms,
        tieBreakRules: [
          { order: 1, field: 'component_score', componentId: components[components.length - 1]?.id },
          { order: 2, field: 'prev_gpa' },
          { order: 3, field: 'date_of_birth_older' },
        ],
      });

      // Automatically prepare eligible candidate roster & exam rolls immediately after saving setup
      let autoAssignedMsg = '';
      try {
        const assigned = await assignAdmissionExamCandidates(planRes.data.id);
        if (assigned.data.entries.length > 0) {
          autoAssignedMsg = isBn
            ? ` এবং ${toBengaliNumber(assigned.data.entries.length)} জন পরীক্ষার্থীর রোল স্বয়ংক্রিয়ভাবে তৈরি হয়েছে।`
            : ` and ${assigned.data.entries.length} candidate exam rolls were auto-prepared.`;
        }
      } catch {
        // If no eligible applicants yet, user can sync them cleanly once verified
      }

      toast.success(
        isBn
          ? `ভর্তি পরীক্ষার সেটআপ সংরক্ষিত হয়েছে${autoAssignedMsg}`
          : `Admission test setup saved${autoAssignedMsg}`
      );
      await onRefresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save test plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleAssignCandidates = async () => {
    if (!activePlan) return;
    setBusy(true);
    try {
      const res = await assignAdmissionExamCandidates(activePlan.id);
      toast.success(
        isBn
          ? `${toBengaliNumber(res.data.assignedCount)} জন নতুন পরীক্ষার্থীর রোল বরাদ্দ হয়েছে (মোট ${toBengaliNumber(res.data.entries.length)} জন)।`
          : `Assigned ${res.data.assignedCount} new candidate(s) (total ${res.data.entries.length}).`
      );
      await onRefresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to assign candidates.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveScores = async () => {
    if (!activePlan || planEntries.length === 0) return;
    setBusy(true);
    try {
      const updates = planEntries.map((entry) => {
        const draft = getRowDraft(entry);
        const parsed: Record<string, number | null> = {};
        for (const comp of activePlan.components) {
          const raw = (draft.scores[comp.id] ?? '').trim();
          parsed[comp.id] = raw === '' ? null : Number(raw);
        }
        return {
          entryId: entry.id,
          attendance:
            draft.attendance === 'registered' && Object.values(parsed).some((v) => v !== null)
              ? 'present'
              : draft.attendance,
          componentScores: parsed,
        };
      });
      await saveAdmissionTestScores(activePlan.id, updates);
      setDraftScores({});
      toast.success(isBn ? 'ভর্তি পরীক্ষার নম্বর সংরক্ষিত হয়েছে।' : 'Admission test marks saved.');
      await onRefresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save marks.');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveScores = async () => {
    if (!activePlan) return;
    setBusy(true);
    try {
      await approveAdmissionTestScores(activePlan.id, 'Committee score verification completed');
      toast.success(isBn ? 'নম্বর অনুমোদন ও লক সম্পন্ন হয়েছে। এখন মেধাতালিকা তৈরি করুন।' : 'Scores approved and locked. Ready to generate merit list.');
      await onRefresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Score approval failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateMerit = async () => {
    if (!activePlan) return;
    setBusy(true);
    try {
      const res = await generateAdmissionTestMeritRun(activePlan.id);
      if (res.data.hasUnresolvedTies) {
        toast.error(
          isBn
            ? `মেধাতালিকা (${res.data.runNo}) তৈরি হয়েছে, তবে আসন সীমান্তে টাই পর্যালোচনা বাকি আছে।`
            : `Merit run ${res.data.runNo} created with unresolved boundary ties requiring review.`
        );
      } else {
        toast.success(
          isBn
            ? `মেধা ও অপেক্ষমাণ তালিকা (${res.data.runNo}) তৈরি হয়েছে। ফলাফল অনুমোদন করে ভর্তি নিশ্চিত করুন।`
            : `Merit & waiting list (${res.data.runNo}) generated.`
        );
      }
      await onRefresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to generate merit list.');
    } finally {
      setBusy(false);
    }
  };

  const unassignedEligibleCount = Math.max(0, eligibleCount - planEntries.length);

  return (
    <div className="space-y-4">
      {/* Compact 4-Step Exam Progression Strip */}
      <ol className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        {steps.map((s, idx) => {
          const done = idx < currentStep;
          const active = idx === currentStep;
          return (
            <li
              key={s.en}
              className={`px-3 py-2 rounded-lg border font-semibold flex items-center justify-between ${
                active
                  ? 'bg-slate-900 text-white border-slate-900'
                  : done
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-white dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-800'
              }`}
            >
              <span>{isBn ? s.bn : s.en}</span>
              {done && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
            </li>
          );
        })}
      </ol>

      {!activePlan ? (
        <form
          onSubmit={handleCreatePlan}
          className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4"
        >
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'ভর্তি পরীক্ষার সেটআপ' : 'Admission Test Setup'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {isBn
                ? 'বিষয়, পূর্ণমান ও তারিখ ঠিক করে সংরক্ষণ করলেই যোগ্য আবেদনকারীদের পরীক্ষার রোল স্বয়ংক্রিয়ভাবে তৈরি হবে। এই নম্বর নিয়মিত একাডেমিক ফলাফলে যুক্ত হবে না।'
                : 'Configure subjects, marks, and exam date. Candidate exam rolls are automatically prepared upon saving; marks stay isolated from regular academic exams.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">
                {isBn ? 'পরীক্ষার শিরোনাম' : 'Exam Title'}
              </label>
              <input
                type="text"
                value={titleBn}
                onChange={(e) => setTitleBn(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                {isBn ? 'তারিখ' : 'Exam Date'}
              </label>
              <input
                type="date"
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                {isBn ? 'পাস নম্বর (%)' : 'Pass (%)'}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={passPercentage}
                onChange={(e) => setPassPercentage(Number(e.target.value || 0))}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white dark:bg-slate-800 font-semibold"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                {isBn ? 'পরীক্ষার বিষয় ও পূর্ণমান' : 'Subjects & Full Marks'}
              </span>
              <button
                type="button"
                onClick={() =>
                  setComponents((prev) => [
                    ...prev,
                    { id: `cmp_${Date.now()}`, nameBn: 'সাধারণ জ্ঞান', nameEn: 'General Knowledge', maxMarks: 20 },
                  ])
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isBn ? 'বিষয় যোগ করুন' : 'Add Subject'}</span>
              </button>
            </div>
            <div className="space-y-2">
              {components.map((comp, idx) => (
                <div key={comp.id} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    value={comp.nameBn}
                    onChange={(e) =>
                      setComponents((prev) =>
                        prev.map((c, i) => (i === idx ? { ...c, nameBn: e.target.value, nameEn: e.target.value } : c))
                      )
                    }
                    className="col-span-7 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white dark:bg-slate-800"
                  />
                  <input
                    type="number"
                    min={1}
                    value={comp.maxMarks}
                    onChange={(e) =>
                      setComponents((prev) =>
                        prev.map((c, i) => (i === idx ? { ...c, maxMarks: Math.max(1, Number(e.target.value || 1)) } : c))
                      )
                    }
                    className="col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs text-center font-semibold bg-white dark:bg-slate-800"
                  />
                  <div className="col-span-1 text-[11px] text-slate-500 text-center">
                    {isBn ? 'নম্বর' : 'Max'}
                  </div>
                  <div className="col-span-1 text-right">
                    {components.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setComponents((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Collapsed time & scoring mode defaults */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdvancedRules((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              {showAdvancedRules ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{isBn ? 'সময়সূচি ও স্কোরিং নিয়ম (ঐচ্ছিক)' : 'Time & Scoring Mode (Optional)'}</span>
            </button>
            {showAdvancedRules && (
              <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শুরুর সময়' : 'Start Time'}</label>
                  <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শেষ সময়' : 'End Time'}</label>
                  <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'নম্বর হিসাব পদ্ধতি' : 'Scoring Mode'}</label>
                  <select
                    value={scoringMode}
                    onChange={(e) => setScoringMode(e.target.value as 'raw_total' | 'weighted_normalized')}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
                  >
                    <option value="raw_total">{isBn ? 'মোট নম্বর যোগফল' : 'Total Sum'}</option>
                    <option value="weighted_normalized">{isBn ? 'ওয়েটেড নরমালাইজড' : 'Weighted Normalized'}</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {canManageExam && (
            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {isBn ? 'পরীক্ষা সেটআপ সংরক্ষণ ও রোল তৈরি করুন' : 'Save Setup & Prepare Exam Rolls'}
              </button>
            </div>
          )}
        </form>
      ) : (
        <>
          {/* Compact Exam Action Bar */}
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {isBn ? activePlan.titleBn : activePlan.titleEn}
                </h3>
                {isLocked && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                    <Lock className="w-3 h-3" />
                    {isBn ? 'নম্বর লকড' : 'Scores Locked'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {isBn ? toBengaliNumber(activePlan.examDate) : activePlan.examDate} ({activePlan.startTime}–{activePlan.endTime}) &middot;{' '}
                {activePlan.components.map((c) => `${isBn ? c.nameBn : c.nameEn} (${isBn ? toBengaliNumber(c.maxMarks) : c.maxMarks})`).join(', ')}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canManageExam && !isLocked && (unassignedEligibleCount > 0 || planEntries.length === 0) && (
                <button
                  type="button"
                  onClick={handleAssignCandidates}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>
                    {unassignedEligibleCount > 0
                      ? isBn
                        ? `নতুন পরীক্ষার্থী যুক্ত করুন (${toBengaliNumber(unassignedEligibleCount)})`
                        : `Sync Candidates (${unassignedEligibleCount})`
                      : isBn
                        ? 'যোগ্য পরীক্ষার্থী যুক্ত করুন'
                        : 'Prepare Candidates'}
                  </span>
                </button>
              )}

              {planEntries.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      exportAdmissionAdmitCardsPdf({
                        institution,
                        staff,
                        campaign,
                        plan: activePlan,
                        entries: planEntries,
                        applicantMap,
                        applicationMap,
                        isBn,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>{isBn ? 'প্রবেশপত্র PDF' : 'Admit Cards'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportAdmissionExamAttendanceSheetPdf({
                        institution,
                        staff,
                        campaign,
                        plan: activePlan,
                        entries: planEntries,
                        applicantMap,
                        applicationMap,
                        isBn,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>{isBn ? 'আসন ও উপস্থিতি শিট' : 'Seating & Attendance'}</span>
                  </button>
                </>
              )}

              {canEnterMarks && !isLocked && planEntries.length > 0 && (
                <button
                  type="button"
                  onClick={handleSaveScores}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isBn ? 'নম্বর সংরক্ষণ' : 'Save Marks'}</span>
                </button>
              )}

              {canApproveResults && !isLocked && planEntries.length > 0 && (
                <button
                  type="button"
                  onClick={handleApproveScores}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>{isBn ? 'নম্বর অনুমোদন ও লক' : 'Approve & Lock'}</span>
                </button>
              )}

              {canApproveResults && isLocked && !activeMeritRun && (
                <button
                  type="button"
                  onClick={handleGenerateMerit}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Award className="w-3.5 h-3.5" />
                  <span>{isBn ? 'মেধা ও অপেক্ষমাণ তালিকা তৈরি করুন' : 'Generate Merit & Waitlist'}</span>
                </button>
              )}

              {activeMeritRun && onOpenResults && (
                <button
                  type="button"
                  onClick={onOpenResults}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                >
                  <span>{isBn ? 'ফলাফল ও ভর্তি তালিকায় যান' : 'Go to Results & Admission'}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Candidate Attendance & Marks Table */}
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold">
                <tr>
                  <th className="px-3.5 py-2.5">{isBn ? 'পরীক্ষার রোল' : 'Exam Roll'}</th>
                  <th className="px-3.5 py-2.5">{isBn ? 'পরীক্ষার্থী ও আবেদন নং' : 'Candidate & App No'}</th>
                  <th className="px-3.5 py-2.5">{isBn ? 'কক্ষ / আসন' : 'Room / Seat'}</th>
                  <th className="px-3.5 py-2.5">{isBn ? 'উপস্থিতি' : 'Attendance'}</th>
                  {activePlan.components.map((comp) => (
                    <th key={comp.id} className="px-3 py-2.5 text-center">
                      {isBn ? comp.nameBn : comp.nameEn} ({isBn ? toBengaliNumber(comp.maxMarks) : comp.maxMarks})
                    </th>
                  ))}
                  <th className="px-3.5 py-2.5 text-center">{isBn ? 'মোট / ফলাফল' : 'Total / Status'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {planEntries.length === 0 ? (
                  <tr>
                    <td colSpan={5 + activePlan.components.length} className="px-4 py-8 text-center text-slate-500">
                      {isBn
                        ? 'কোনো যোগ্য পরীক্ষার্থী এখনও যুক্ত হয়নি। আবেদন তালিকায় আবেদনকারীদের যাচাই সম্পন্ন করে উপরের বাটনে ক্লিক করুন।'
                        : 'No eligible candidates prepared yet. Verify applicants in the Applications list, then click Prepare Candidates.'}
                    </td>
                  </tr>
                ) : (
                  planEntries.map((entry) => {
                    const ap = applicantMap.get(entry.applicantId);
                    const app = applicationMap.get(entry.applicationId);
                    const draft = getRowDraft(entry);
                    return (
                      <tr key={entry.id} className="hover:bg-slate-50/60">
                        <td className="px-3.5 py-2 font-mono font-bold text-slate-900 dark:text-slate-100">
                          {entry.admissionExamRoll}
                        </td>
                        <td className="px-3.5 py-2">
                          <div className="font-semibold text-slate-800 dark:text-slate-200">
                            {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">{app?.applicationNo}</div>
                        </td>
                        <td className="px-3.5 py-2 text-slate-600">
                          {entry.roomName ? `${entry.roomName} (${entry.seatNumber || '-'})` : '-'}
                        </td>
                        <td className="px-3.5 py-2">
                          <select
                            disabled={isLocked || !canEnterMarks}
                            value={draft.attendance}
                            onChange={(e) =>
                              updateRowDraft(entry, { attendance: e.target.value as AdmissionTestAttendance })
                            }
                            className="px-2 py-1 rounded border border-slate-300 bg-white dark:bg-slate-800 text-xs disabled:bg-slate-100"
                          >
                            <option value="registered">{isBn ? 'নিবন্ধিত' : 'Registered'}</option>
                            <option value="present">{isBn ? 'উপস্থিত' : 'Present'}</option>
                            <option value="absent">{isBn ? 'অনুপস্থিত' : 'Absent'}</option>
                            <option value="expelled">{isBn ? 'বহিষ্কৃত' : 'Expelled'}</option>
                          </select>
                        </td>
                        {activePlan.components.map((comp) => (
                          <td key={comp.id} className="px-2 py-2 text-center">
                            <input
                              type="number"
                              min={0}
                              max={comp.maxMarks}
                              step="0.5"
                              disabled={isLocked || !canEnterMarks || draft.attendance === 'absent' || draft.attendance === 'expelled'}
                              value={draft.attendance === 'absent' ? '' : draft.scores[comp.id] ?? ''}
                              placeholder={draft.attendance === 'absent' ? 'ABS' : '-'}
                              onChange={(e) =>
                                updateRowDraft(entry, {
                                  attendance: draft.attendance === 'registered' ? 'present' : draft.attendance,
                                  scores: { ...draft.scores, [comp.id]: e.target.value },
                                })
                              }
                              className="w-16 px-2 py-1 rounded border border-slate-300 text-center font-mono text-xs disabled:bg-slate-100 bg-white dark:bg-slate-800"
                            />
                          </td>
                        ))}
                        <td className="px-3.5 py-2 text-center">
                          <div className="font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                            {entry.scoreStatus === 'absent'
                              ? isBn
                                ? 'অনুপস্থিত'
                                : 'Absent'
                              : entry.totalScore !== null
                                ? isBn
                                  ? toBengaliNumber(
                                      activePlan.scoringMode === 'weighted_normalized'
                                        ? entry.normalizedScore ?? entry.totalScore
                                        : entry.totalScore
                                    )
                                  : activePlan.scoringMode === 'weighted_normalized'
                                    ? entry.normalizedScore ?? entry.totalScore
                                    : entry.totalScore
                                : '-'}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {entry.scoreStatus === 'complete'
                              ? entry.isPassed
                                ? isBn
                                  ? 'উত্তীর্ণ'
                                  : 'Passed'
                                : isBn
                                  ? 'অনুত্তীর্ণ'
                                  : 'Failed'
                              : entry.scoreStatus === 'incomplete'
                                ? isBn
                                  ? 'অসম্পূর্ণ'
                                  : 'Incomplete'
                                : entry.scoreStatus}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
