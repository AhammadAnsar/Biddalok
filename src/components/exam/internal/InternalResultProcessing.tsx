import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  FileText,
  FileDown,
  RefreshCw,
  Users,
  Trophy,
  LayoutGrid,
  GraduationCap,
  BarChart2,
  X,
  AlertCircle
} from 'lucide-react';
import { useAppStore } from '../../../store/useAppStore';
import { isActiveStudent } from '../../../utils/studentStatus';
import {
  Student,
  SubjectItem,
  CurriculumSubjectMapping,
  ExamResultEntry,
  ExamTerm
} from '../../../types';
import { MarkEntryGrid } from '../MarkEntryGrid';
import { TabulationSheetView } from '../TabulationSheetView';
import { MeritListView } from '../MeritListView';
import { StudentMarksheetCard } from '../StudentMarksheetCard';
import { BlankMarksEntrySheet } from '../reports/BlankMarksEntrySheet';
import { ExamLetterhead } from '../reports/ExamLetterhead';
import {
  isClassMatch,
  isSectionMatch,
  isGroupMatch,
  isSessionMatch,
  findClass,
  isReligionSubject,
  doesStudentMatchReligionSubject
} from '../../../utils/academicRelations';
import { calculateStudentExamSummary } from '../../../utils/examCalculations';
import { sortSubjectsByDisplayOrder } from '../../../utils/examReportUtils';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { downloadExamReportPDF } from '../../../utils/pdfGenerator';

interface InternalResultProcessingProps {
  selectedSession: string;
  selectedExamId: string;
  initialClass?: string;
  initialGroup?: string;
  initialSection?: string;
}

type ResultActionModal =
  | 'none'
  | 'blank_form'
  | 'merit'
  | 'tabulation'
  | 'marksheet'
  | 'analytics';

export const InternalResultProcessing: React.FC<InternalResultProcessingProps> = ({
  selectedSession,
  selectedExamId,
  initialClass,
  initialGroup = 'all',
  initialSection = 'all'
}) => {
  const {
    language,
    institution,
    examTerms,
    academicClasses,
    academicSections,
    academicGroups,
    curriculumMappings,
    masterSubjects,
    masterReligions,
    students,
    gradingRules,
    examResults,
    saveExamResults
  } = useAppStore();

  const isBn = language === 'bn';
  const analyticsRef = useRef<HTMLDivElement>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const defaultClass =
    initialClass || academicClasses?.[0]?.nameBn || academicClasses?.[0]?.name || '৬ষ্ঠ শ্রেণি';
  const [selectedClass, setSelectedClass] = useState<string>(defaultClass);
  const [selectedGroup, setSelectedGroup] = useState<string>(initialGroup);
  const [selectedSection, setSelectedSection] = useState<string>(initialSection);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [activeModal, setActiveModal] = useState<ResultActionModal>('none');

  const currentExam = useMemo<ExamTerm>(() => {
    return (
      (examTerms || []).find(t => t.id === selectedExamId) || {
        id: selectedExamId || 'term_1',
        name: 'Annual Exam',
        nameBn: 'বার্ষিক পরীক্ষা',
        year: selectedSession || '2026',
        status: 'ongoing'
      }
    );
  }, [examTerms, selectedExamId, selectedSession]);

  const currentClassObj = useMemo(() => {
    return findClass(selectedClass, academicClasses);
  }, [selectedClass, academicClasses]);

  // Available subjects mapped from curriculum & ordered by Subject Master / Mapping display order
  const availableSubjects = useMemo<(SubjectItem | CurriculumSubjectMapping)[]>(() => {
    const targetCurriculumId = currentExam?.curriculumId || '';

    const matchedCurriculum = (curriculumMappings || []).filter(cm => {
      if (targetCurriculumId && cm.curriculumId !== targetCurriculumId) return false;
      const matchCls = isClassMatch(
        { class: cm.className, classId: cm.classId },
        selectedClass,
        academicClasses
      );
      const isCommonSubject =
        (!cm.groupName || cm.groupName === 'General' || cm.groupName === 'সাধারণ' || cm.groupName === 'Common') &&
        (!cm.groupId || cm.groupId === 'grp_general');
      const matchGrp =
        selectedGroup === 'all' ||
        isCommonSubject ||
        isGroupMatch({ group: cm.groupName, groupId: cm.groupId }, selectedGroup, academicGroups);
      return matchCls && matchGrp;
    });

    const mapped = matchedCurriculum.map(cm => ({
      ...cm,
      code: cm.subjectCode,
      continuousMarks: cm.continuousMarks || cm.caMarks,
      paperPassType: cm.paperPassType || (cm.combinedPassMarks ? 'combined' : 'separate')
    })) as (SubjectItem | CurriculumSubjectMapping)[];

    return sortSubjectsByDisplayOrder(mapped, masterSubjects || []);
  }, [
    curriculumMappings,
    masterSubjects,
    currentExam,
    selectedClass,
    selectedGroup,
    academicClasses,
    academicGroups
  ]);

  useEffect(() => {
    if (availableSubjects.length > 0) {
      if (
        !selectedSubjectId ||
        !availableSubjects.some(
          s =>
            s.id === selectedSubjectId ||
            ((s as SubjectItem).code || (s as CurriculumSubjectMapping).subjectCode) ===
              selectedSubjectId
        )
      ) {
        setSelectedSubjectId(availableSubjects[0].id);
      }
    } else {
      setSelectedSubjectId('');
    }
  }, [availableSubjects, selectedSubjectId]);

  const activeSubject = useMemo(() => {
    return (
      availableSubjects.find(
        s =>
          s.id === selectedSubjectId ||
          ((s as SubjectItem).code || (s as CurriculumSubjectMapping).subjectCode) ===
            selectedSubjectId
      ) || availableSubjects[0]
    );
  }, [availableSubjects, selectedSubjectId]);

  // Cohort students matching filters
  const cohortStudents = useMemo<Student[]>(() => {
    const resultStudentIds = new Set<string>();
    (examResults || []).forEach(r => {
      if (r.examId === selectedExamId) {
        if (r.studentId) resultStudentIds.add(r.studentId);
        if (r.studentDbId) resultStudentIds.add(r.studentDbId);
      }
    });

    return (students || [])
      .filter(st => {
        const matchCls = isClassMatch(st, selectedClass, academicClasses);
        const matchSec =
          selectedSection === 'all' || isSectionMatch(st, selectedSection, academicSections);
        const matchGrp =
          selectedGroup === 'all' || isGroupMatch(st, selectedGroup, academicGroups);
        const matchSes = isSessionMatch(st, selectedSession);
        const hasExamHistory =
          resultStudentIds.has(st.id) ||
          (st.studentId ? resultStudentIds.has(st.studentId) : false);
        return matchCls && matchSec && matchGrp && matchSes && (isActiveStudent(st) || hasExamHistory);
      })
      .sort((a, b) => {
        const rollA = parseInt(a.roll || '999999', 10) || 999999;
        const rollB = parseInt(b.roll || '999999', 10) || 999999;
        return rollA - rollB;
      });
  }, [
    students,
    examResults,
    selectedExamId,
    selectedClass,
    selectedSection,
    selectedGroup,
    selectedSession,
    academicClasses,
    academicSections,
    academicGroups
  ]);

  const markEntryStudents = useMemo<Student[]>(() => {
    if (!activeSubject) return cohortStudents;
    return cohortStudents.filter(st => {
      if (isReligionSubject(activeSubject)) {
        return doesStudentMatchReligionSubject(st, activeSubject);
      }
      return true;
    });
  }, [cohortStudents, activeSubject]);

  // Real database-driven analytics for the active cohort (zero dummy data)
  const cohortAnalytics = useMemo(() => {
    if (activeModal !== 'analytics') return null;

    const summaries = cohortStudents.map(st =>
      calculateStudentExamSummary(
        st.id,
        availableSubjects,
        examResults,
        selectedExamId,
        gradingRules,
        st,
        masterReligions,
        academicGroups
      )
    );

    const evaluated = summaries.filter(s => s.subjectReports.some(r => r.hasMarks));
    const passed = evaluated.filter(s => s.isPassed).length;
    const failed = evaluated.length - passed;
    const passRate = evaluated.length > 0 ? Number(((passed / evaluated.length) * 100).toFixed(1)) : 0;
    const gpa5 = evaluated.filter(s => s.isPassed && s.gpa === 5.0).length;

    const subjectStats = availableSubjects.map(sub => {
      const subCode = (sub as SubjectItem).code || (sub as CurriculumSubjectMapping).subjectCode;
      let appeared = 0;
      let subPassed = 0;
      let highest = 0;
      let sumTotal = 0;

      summaries.forEach(sum => {
        const rep = sum.subjectReports.find(
          r =>
            r.subject.id === sub.id ||
            (subCode &&
              ((r.subject as SubjectItem).code ||
                (r.subject as CurriculumSubjectMapping).subjectCode) === subCode)
        );
        if (rep && rep.hasMarks) {
          appeared += 1;
          if (rep.evaluation.isPassed) subPassed += 1;
          if (rep.evaluation.total > highest) highest = rep.evaluation.total;
          sumTotal += rep.evaluation.total;
        }
      });

      return {
        id: sub.id,
        code: subCode,
        name: isBn ? sub.nameBn || sub.name : sub.name,
        appeared,
        passed: subPassed,
        failed: appeared - subPassed,
        passRate: appeared > 0 ? Number(((subPassed / appeared) * 100).toFixed(1)) : 0,
        highest,
        average: appeared > 0 ? Number((sumTotal / appeared).toFixed(1)) : 0
      };
    });

    return {
      totalStudents: cohortStudents.length,
      evaluatedCount: evaluated.length,
      passed,
      failed,
      passRate,
      gpa5,
      subjectStats
    };
  }, [
    activeModal,
    cohortStudents,
    availableSubjects,
    examResults,
    selectedExamId,
    gradingRules,
    masterReligions,
    academicGroups,
    isBn
  ]);

  const handleAutoSave = (newEntries: ExamResultEntry[]) => {
    saveExamResults(newEntries);
  };

  const selectedGroupLabel = useMemo(() => {
    if (selectedGroup === 'all') return undefined;
    const g = (academicGroups || []).find(
      item => item.name === selectedGroup || item.nameBn === selectedGroup || item.id === selectedGroup
    );
    return isBn ? g?.nameBn || selectedGroup : g?.name || selectedGroup;
  }, [selectedGroup, academicGroups, isBn]);

  const selectedSectionLabel = selectedSection === 'all' ? undefined : selectedSection;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden print:block print:h-auto print:overflow-visible">
      {/* Workflow Toolbar: Selection Filters + Report Output Actions */}
      <div className="bg-white p-2.5 rounded-xl border border-slate-200 space-y-2 shrink-0 print:hidden">
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-12 gap-2 items-end">
          {/* Class */}
          <div className="lg:col-span-2">
            <label className="text-[11px] font-semibold text-slate-600 block mb-0.5">
              {isBn ? 'শ্রেণি' : 'Class'}
            </label>
            <select
              value={selectedClass}
              onChange={(e) => {
                setSelectedClass(e.target.value);
                setSelectedGroup('all');
                setSelectedSection('all');
              }}
              className="w-full text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none focus:border-indigo-500"
            >
              {(academicClasses || []).map((cls) => (
                <option key={cls.id} value={cls.nameBn || cls.name}>
                  {isBn ? cls.nameBn || cls.name : cls.name}
                </option>
              ))}
            </select>
          </div>

          {/* Group */}
          <div className="lg:col-span-2">
            <label className="text-[11px] font-semibold text-slate-600 block mb-0.5">
              {isBn ? 'বিভাগ' : 'Group'}
            </label>
            <select
              value={selectedGroup}
              onChange={(e) => setSelectedGroup(e.target.value)}
              className="w-full text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none focus:border-indigo-500"
            >
              <option value="all">{isBn ? 'সকল বিভাগ' : 'All Groups'}</option>
              {(academicGroups || []).map((grp) => (
                <option key={grp.id} value={grp.name}>
                  {isBn ? grp.nameBn || grp.name : grp.name}
                </option>
              ))}
            </select>
          </div>

          {/* Section */}
          <div className="lg:col-span-2">
            <label className="text-[11px] font-semibold text-slate-600 block mb-0.5">
              {isBn ? 'শাখা' : 'Section'}
            </label>
            <select
              value={selectedSection}
              onChange={(e) => setSelectedSection(e.target.value)}
              className="w-full text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none focus:border-indigo-500"
            >
              <option value="all">{isBn ? 'সকল শাখা' : 'All Sections'}</option>
              {(academicSections || []).map((sec) => (
                <option key={sec.id} value={sec.nameBn || sec.name}>
                  {isBn ? sec.nameBn || sec.name : sec.name}
                </option>
              ))}
            </select>
          </div>

          {/* Subject */}
          <div className="col-span-2 sm:col-span-4 lg:col-span-6">
            <label className="text-[11px] font-semibold text-slate-600 block mb-0.5">
              {isBn ? 'বিষয়' : 'Subject'}
            </label>
            <select
              value={selectedSubjectId}
              onChange={(e) => setSelectedSubjectId(e.target.value)}
              disabled={availableSubjects.length === 0}
              className="w-full text-xs font-semibold bg-indigo-50/50 border border-indigo-200 rounded-lg px-2.5 py-1.5 text-indigo-950 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
            >
              {availableSubjects.length === 0 ? (
                <option value="">{isBn ? 'কোনো বিষয় নির্ধারিত নেই' : 'No Subjects Mapped'}</option>
              ) : (
                availableSubjects.map((sub, idx) => {
                  const code =
                    (sub as SubjectItem).code || (sub as CurriculumSubjectMapping).subjectCode;
                  return (
                    <option key={sub.id} value={sub.id}>
                      {isBn ? toBengaliNumber(idx + 1) : idx + 1}.{' '}
                      {isBn ? sub.nameBn || sub.name : sub.name} ({code})
                    </option>
                  );
                })
              )}
            </select>
          </div>
        </div>

        {/* Clean Single-Row Result Workflow Action Buttons */}
        <div className="pt-1.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-600 font-medium">
            {isBn
              ? `শিক্ষার্থী: ${toBengaliNumber(markEntryStudents.length)} জন`
              : `Students: ${markEntryStudents.length}`}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveModal('blank_form')}
              disabled={availableSubjects.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              <FileText className="w-3.5 h-3.5 text-slate-600" />
              <span>{isBn ? 'ব্লাঙ্ক নম্বর ফর্দ' : 'Blank Sheet'}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveModal('merit')}
              disabled={cohortStudents.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Trophy className="w-3.5 h-3.5 text-amber-600" />
              <span>{isBn ? 'মেধাতালিকা' : 'Merit List'}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveModal('tabulation')}
              disabled={cohortStudents.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              <LayoutGrid className="w-3.5 h-3.5 text-indigo-600" />
              <span>{isBn ? 'ট্যাবুলেশন শীট' : 'Tabulation'}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveModal('marksheet')}
              disabled={cohortStudents.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              <GraduationCap className="w-3.5 h-3.5 text-emerald-600" />
              <span>{isBn ? 'ফলাফল বিবরণী' : 'Marksheet'}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveModal('analytics')}
              disabled={cohortStudents.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              <BarChart2 className="w-3.5 h-3.5 text-rose-600" />
              <span>{isBn ? 'বিশ্লেষণ' : 'Analytics'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Data-Focused Marks Entry Workspace */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!activeSubject ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-6 bg-white rounded-xl border border-amber-200 text-slate-700">
            <AlertCircle className="w-6 h-6 text-amber-600 mb-2" />
            <h4 className="text-sm font-bold text-slate-900">
              {isBn
                ? 'এই শ্রেণির জন্য কারিকুলামে কোনো বিষয় যুক্ত নেই'
                : 'No subjects mapped for this class'}
            </h4>
          </div>
        ) : markEntryStudents.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-10 bg-white rounded-xl border border-slate-200 text-slate-500">
            <Users className="w-6 h-6 mb-2 text-slate-400" />
            <p className="text-xs font-semibold text-slate-700">
              {isBn ? 'নির্বাচিত ফিল্টারে কোনো শিক্ষার্থী নেই' : 'No students found for this filter'}
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 flex flex-col overflow-hidden">
            <MarkEntryGrid
              key={`${selectedExamId}_${activeSubject.id}_${selectedClass}_${selectedSection}_${selectedGroup}`}
              examId={selectedExamId}
              className={selectedClass}
              classId={currentClassObj?.id}
              sessionId={selectedSession}
              groupId={selectedGroup === 'all' ? undefined : selectedGroup}
              subject={activeSubject}
              students={markEntryStudents}
              gradingRules={gradingRules}
              existingResults={examResults}
              onAutoSave={handleAutoSave}
              isBn={isBn}
            />
          </div>
        )}
      </div>

      {/* Focused Report Workspace Modal */}
      {activeModal !== 'none' && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-[2px] flex items-center justify-center p-2.5 sm:p-5 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 w-full max-w-[96vw] h-[94vh] flex flex-col shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/60 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-bold text-sm text-slate-900 dark:text-slate-100 truncate">
                  {activeModal === 'blank_form' && (isBn ? 'ব্লাঙ্ক নম্বর ফর্দ' : 'Blank Marks Entry Sheet')}
                  {activeModal === 'merit' && (isBn ? 'মেধাতালিকা' : 'Merit List')}
                  {activeModal === 'tabulation' && (isBn ? 'ট্যাবুলেশন শীট' : 'Tabulation Sheet')}
                  {activeModal === 'marksheet' && (isBn ? 'ফলাফল বিবরণী স্টুডিও' : 'Marksheet Studio')}
                  {activeModal === 'analytics' && (isBn ? 'ফলাফল বিশ্লেষণ' : 'Result Analytics')}
                </span>
                <span className="text-xs px-2 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold shrink-0">
                  {selectedClass}
                  {selectedGroupLabel ? ` • ${selectedGroupLabel}` : ''}
                  {selectedSectionLabel ? ` • ${selectedSectionLabel}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal('none')}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 bg-slate-50/50 dark:bg-slate-950/40">
              {activeModal === 'blank_form' && (
                <BlankMarksEntrySheet
                  institution={institution}
                  exam={currentExam}
                  className={selectedClass}
                  groupName={selectedGroupLabel}
                  sectionName={selectedSectionLabel}
                  sessionName={selectedSession}
                  activeSubject={activeSubject}
                  allSubjects={availableSubjects}
                  students={cohortStudents}
                  isBn={isBn}
                />
              )}

              {activeModal === 'merit' && (
                <MeritListView
                  institution={institution}
                  exam={currentExam}
                  className={selectedClass}
                  sectionName={selectedSectionLabel}
                  groupName={selectedGroupLabel}
                  sessionName={selectedSession}
                  subjects={availableSubjects}
                  students={cohortStudents}
                  gradingRules={gradingRules}
                  examResults={examResults}
                  isBn={isBn}
                />
              )}

              {activeModal === 'tabulation' && (
                <TabulationSheetView
                  institution={institution}
                  exam={currentExam}
                  className={selectedClass}
                  sectionName={selectedSectionLabel}
                  groupName={selectedGroupLabel}
                  sessionName={selectedSession}
                  subjects={availableSubjects}
                  students={cohortStudents}
                  gradingRules={gradingRules}
                  examResults={examResults}
                  isBn={isBn}
                />
              )}

              {activeModal === 'marksheet' && (
                <StudentMarksheetCard
                  institution={institution}
                  exam={currentExam}
                  className={selectedClass}
                  sectionName={selectedSectionLabel}
                  groupName={selectedGroupLabel}
                  sessionName={selectedSession}
                  subjects={availableSubjects}
                  students={cohortStudents}
                  gradingRules={gradingRules}
                  examResults={examResults}
                  isBn={isBn}
                />
              )}

              {activeModal === 'analytics' && cohortAnalytics && (
                <div className="space-y-4">
                  <div className="flex justify-end print:hidden">
                    <button
                      type="button"
                      onClick={async () => {
                        if (!analyticsRef.current || isDownloadingPdf) return;
                        setIsDownloadingPdf(true);
                        try {
                          const safeClass = (selectedClass || 'Class').replace(/\s+/g, '_');
                          await downloadExamReportPDF(
                            analyticsRef.current,
                            `Result_Analytics_${safeClass}_${selectedSession}.pdf`,
                            { orientation: 'portrait', format: 'a4' }
                          );
                        } finally {
                          setIsDownloadingPdf(false);
                        }
                      }}
                      disabled={isDownloadingPdf}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold cursor-pointer"
                    >
                      {isDownloadingPdf ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FileDown className="w-3.5 h-3.5" />
                      )}
                      <span>{isBn ? 'পিডিএফ ডাউনলোড' : 'Download PDF'}</span>
                    </button>
                  </div>

                  <div
                    ref={analyticsRef}
                    className="bg-white p-6 rounded-xl border border-slate-200 max-w-4xl mx-auto space-y-5"
                  >
                    <ExamLetterhead
                      institution={institution}
                      reportTitle={isBn ? 'ফলাফল বিশ্লেষণ' : 'Result Analytics'}
                      examLine={`${isBn ? 'পরীক্ষা:' : 'Examination:'} ${
                        isBn ? currentExam.nameBn || currentExam.name : currentExam.name
                      } — ${isBn ? toBengaliNumber(selectedSession) : selectedSession}`}
                      classLine={[
                        `${isBn ? 'শ্রেণি:' : 'Class:'} ${selectedClass}`,
                        selectedGroupLabel ? `${isBn ? 'বিভাগ:' : 'Group:'} ${selectedGroupLabel}` : '',
                        selectedSectionLabel ? `${isBn ? 'শাখা:' : 'Section:'} ${selectedSectionLabel}` : ''
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                      isBn={isBn}
                      variant="left-logo"
                    />

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
                      <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                        <div className="text-[11px] font-semibold text-slate-500">
                          {isBn ? 'মোট শিক্ষার্থী' : 'Total'}
                        </div>
                        <div className="text-lg font-bold text-slate-900 mt-0.5">
                          {isBn ? toBengaliNumber(cohortAnalytics.totalStudents) : cohortAnalytics.totalStudents}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 bg-emerald-50/60">
                        <div className="text-[11px] font-semibold text-emerald-800">
                          {isBn ? 'উত্তীর্ণ' : 'Passed'}
                        </div>
                        <div className="text-lg font-bold text-emerald-700 mt-0.5">
                          {isBn ? toBengaliNumber(cohortAnalytics.passed) : cohortAnalytics.passed}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 bg-rose-50/60">
                        <div className="text-[11px] font-semibold text-rose-800">
                          {isBn ? 'অনুত্তীর্ণ' : 'Failed'}
                        </div>
                        <div className="text-lg font-bold text-rose-700 mt-0.5">
                          {isBn ? toBengaliNumber(cohortAnalytics.failed) : cohortAnalytics.failed}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 bg-indigo-50/60">
                        <div className="text-[11px] font-semibold text-indigo-800">
                          {isBn ? 'পাশের হার' : 'Pass Rate'}
                        </div>
                        <div className="text-lg font-bold text-indigo-700 mt-0.5">
                          {isBn ? `${toBengaliNumber(cohortAnalytics.passRate)}%` : `${cohortAnalytics.passRate}%`}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 bg-amber-50/60">
                        <div className="text-[11px] font-semibold text-amber-800">
                          {isBn ? 'জিপিএ ৫.০০' : 'GPA 5.00'}
                        </div>
                        <div className="text-lg font-bold text-amber-700 mt-0.5">
                          {isBn ? toBengaliNumber(cohortAnalytics.gpa5) : cohortAnalytics.gpa5}
                        </div>
                      </div>
                    </div>

                    <table className="w-full border-collapse border border-slate-800 text-xs text-center">
                      <thead>
                        <tr className="bg-slate-100 font-bold text-slate-900">
                          <th className="border border-slate-800 px-2 py-2 w-16">
                            {isBn ? 'কোড' : 'Code'}
                          </th>
                          <th className="border border-slate-800 px-2.5 py-2 text-left">
                            {isBn ? 'বিষয়' : 'Subject'}
                          </th>
                          <th className="border border-slate-800 px-2 py-2">
                            {isBn ? 'অংশগ্রহণ' : 'Appeared'}
                          </th>
                          <th className="border border-slate-800 px-2 py-2">
                            {isBn ? 'উত্তীর্ণ' : 'Passed'}
                          </th>
                          <th className="border border-slate-800 px-2 py-2">
                            {isBn ? 'অনুত্তীর্ণ' : 'Failed'}
                          </th>
                          <th className="border border-slate-800 px-2 py-2">
                            {isBn ? 'পাশের হার' : 'Pass %'}
                          </th>
                          <th className="border border-slate-800 px-2 py-2">
                            {isBn ? 'গড় নম্বর' : 'Avg'}
                          </th>
                          <th className="border border-slate-800 px-2 py-2">
                            {isBn ? 'সর্বোচ্চ' : 'Highest'}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {cohortAnalytics.subjectStats.map(sub => (
                          <tr key={sub.id} className="border-b border-slate-300">
                            <td className="border border-slate-800 px-2 py-1.5 font-mono">
                              {sub.code || '—'}
                            </td>
                            <td className="border border-slate-800 px-2.5 py-1.5 text-left font-semibold">
                              {sub.name}
                            </td>
                            <td className="border border-slate-800 px-2 py-1.5">
                              {isBn ? toBengaliNumber(sub.appeared) : sub.appeared}
                            </td>
                            <td className="border border-slate-800 px-2 py-1.5 text-emerald-700 font-semibold">
                              {isBn ? toBengaliNumber(sub.passed) : sub.passed}
                            </td>
                            <td className="border border-slate-800 px-2 py-1.5 text-rose-700">
                              {isBn ? toBengaliNumber(sub.failed) : sub.failed}
                            </td>
                            <td className="border border-slate-800 px-2 py-1.5 font-semibold">
                              {isBn ? `${toBengaliNumber(sub.passRate)}%` : `${sub.passRate}%`}
                            </td>
                            <td className="border border-slate-800 px-2 py-1.5">
                              {isBn ? toBengaliNumber(sub.average) : sub.average}
                            </td>
                            <td className="border border-slate-800 px-2 py-1.5 font-bold">
                              {isBn ? toBengaliNumber(sub.highest) : sub.highest}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default InternalResultProcessing;
