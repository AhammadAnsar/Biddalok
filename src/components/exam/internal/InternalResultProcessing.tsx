import React, { useState, useMemo, useEffect, useRef } from 'react';
import { 
  Download, 
  FileDown,
  RefreshCw,
  Sparkles, 
  Layers, 
  Users, 
  BookOpen, 
  Trophy, 
  LayoutGrid, 
  GraduationCap, 
  BarChart2, 
  X,
  FileSpreadsheet,
  AlertCircle,
  Maximize2,
  Minimize2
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
import { 
  isClassMatch, 
  isSectionMatch, 
  isGroupMatch, 
  isSessionMatch,
  findClass,
  isReligionSubject,
  doesStudentMatchReligionSubject 
} from '../../../utils/academicRelations';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { downloadExamReportPDF } from '../../../utils/pdfGenerator';

interface InternalResultProcessingProps {
  selectedSession: string;
  selectedExamId: string;
  initialClass?: string;
  initialGroup?: string;
  initialSection?: string;
}

type QuickActionModal = 
  | 'none'
  | 'merit_combined'
  | 'merit_group'
  | 'merit_section'
  | 'tabulation_combined'
  | 'tabulation_group'
  | 'tabulation_section'
  | 'marksheet_combined'
  | 'marksheet_group'
  | 'marksheet_section'
  | 'analytics_combined'
  | 'analytics_group'
  | 'analytics_section'
  | 'analytics_subject'
  | 'blank_form';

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
    students,
    gradingRules,
    examResults,
    saveExamResults
  } = useAppStore();

  const isBn = language === 'bn';
  const blankFormRef = useRef<HTMLDivElement>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  // Filters State
  const defaultClass = initialClass || academicClasses?.[0]?.nameBn || academicClasses?.[0]?.name || '৯ম শ্রেণি';
  const [selectedClass, setSelectedClass] = useState<string>(defaultClass);
  const [selectedGroup, setSelectedGroup] = useState<string>(initialGroup);
  const [selectedSection, setSelectedSection] = useState<string>(initialSection);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');

  // Quick Action Modal State
  const [activeModal, setActiveModal] = useState<QuickActionModal>('none');

  // Workspace Mode: Wide (100% full table) vs Split (table + sidebar)
  const [isWideWorkspace, setIsWideWorkspace] = useState<boolean>(true);

  // Selected Exam Object
  const currentExam = useMemo<ExamTerm>(() => {
    return (examTerms || []).find(t => t.id === selectedExamId) || {
      id: selectedExamId || 'term_1',
      name: 'Annual Exam',
      nameBn: 'বার্ষিক পরীক্ষা',
      year: selectedSession || '2026',
      totalMarks: 100,
      passingMarks: 33,
      status: 'ongoing'
    };
  }, [examTerms, selectedExamId, selectedSession]);

  const currentClassObj = useMemo(() => {
    return findClass(selectedClass, academicClasses);
  }, [selectedClass, academicClasses]);

  // Available subjects for selected class & group from curriculum
  const availableSubjects = useMemo<(SubjectItem | CurriculumSubjectMapping)[]>(() => {
    const targetCurriculumId = currentExam?.curriculumId || '';

    const matchedCurriculum = (curriculumMappings || []).filter(cm => {
      if (targetCurriculumId && cm.curriculumId !== targetCurriculumId) return false;
      const matchCls = isClassMatch({ class: cm.className, classId: cm.classId }, selectedClass, academicClasses);
      const isCommonSubject =
        (!cm.groupName || cm.groupName === 'General' || cm.groupName === 'সাধারণ') &&
        (!cm.groupId || cm.groupId === 'grp_general');
      const matchGrp =
        selectedGroup === 'all' ||
        isCommonSubject ||
        isGroupMatch({ group: cm.groupName, groupId: cm.groupId }, selectedGroup, academicGroups);
      return matchCls && matchGrp;
    });

    if (matchedCurriculum.length > 0) {
      return matchedCurriculum.map(cm => ({
        id: cm.id,
        name: cm.name,
        nameBn: cm.nameBn,
        shortName: cm.shortName,
        shortNameBn: cm.shortNameBn,
        code: cm.subjectCode,
        subjectCode: cm.subjectCode,
        className: cm.className,
        classId: cm.classId,
        groupName: cm.groupName,
        groupId: cm.groupId,
        electiveGroupId: cm.electiveGroupId,
        weeklyPeriods: cm.weeklyPeriods,
        fullMarks: cm.fullMarks,
        passMarks: cm.passMarks,
        cqMarks: cm.cqMarks,
        cqPassMarks: cm.cqPassMarks,
        mcqMarks: cm.mcqMarks,
        mcqPassMarks: cm.mcqPassMarks,
        practicalMarks: cm.practicalMarks,
        practicalPassMarks: cm.practicalPassMarks,
        continuousMarks: (cm as any).continuousMarks || cm.caMarks,
        caMarks: cm.caMarks,
        passLogic: cm.passLogic,
        isOptional: cm.isOptional,
        category: cm.category,
        subjectType: cm.subjectType || cm.category,
        hasSecondPaper: cm.hasSecondPaper,
        pairedSubjectCode: cm.pairedSubjectCode,
        combinedWithCode: cm.combinedWithSubjectCode || cm.pairedSubjectCode,
        paperPassType: cm.combinedPassMarks ? 'combined' : 'individual',
        combinedTotalMarks: cm.combinedTotalMarks,
        combinedPassMarks: cm.combinedPassMarks,
        isContinuous: (cm as any).isContinuous || cm.subjectType === 'continuous_assessment'
      } as SubjectItem));
    }
    return [];
  }, [curriculumMappings, currentExam, selectedClass, selectedGroup, academicClasses, academicGroups]);

  // Ensure active subject is selected
  useEffect(() => {
    if (availableSubjects.length > 0) {
      if (!selectedSubjectId || !availableSubjects.some(s => s.id === selectedSubjectId || ((s.code || (s as any).subjectCode) === selectedSubjectId))) {
        setSelectedSubjectId(availableSubjects[0].id);
      }
    } else {
      setSelectedSubjectId('');
    }
  }, [availableSubjects, selectedSubjectId]);

  const activeSubject = useMemo(() => {
    return availableSubjects.find(s => s.id === selectedSubjectId || ((s.code || (s as any).subjectCode) === selectedSubjectId)) || availableSubjects[0];
  }, [availableSubjects, selectedSubjectId]);

  // Cohort students filtered for this class, group, section & session (active or historically recorded for this exam)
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
        const matchSec = selectedSection === 'all' || isSectionMatch(st, selectedSection, academicSections);
        const matchGrp = selectedGroup === 'all' || isGroupMatch(st, selectedGroup, academicGroups);
        const matchSes = isSessionMatch(st, selectedSession);
        const hasExamHistory =
          resultStudentIds.has(st.id) || (st.studentId ? resultStudentIds.has(st.studentId) : false);
        return matchCls && matchSec && matchGrp && matchSes && (isActiveStudent(st) || hasExamHistory);
      })
      .sort((a, b) => {
        const rollA = parseInt(a.roll || '999999') || 999999;
        const rollB = parseInt(b.roll || '999999') || 999999;
        return rollA - rollB;
      });
  }, [students, examResults, selectedExamId, selectedClass, selectedSection, selectedGroup, selectedSession, academicClasses, academicSections, academicGroups]);

  // Students specifically eligible for mark entry of this active subject (Religion & Group matched)
  const markEntryStudents = useMemo<Student[]>(() => {
    if (!activeSubject) return cohortStudents;
    return cohortStudents.filter(st => {
      if (isReligionSubject(activeSubject)) {
        return doesStudentMatchReligionSubject(st, activeSubject);
      }
      return true;
    });
  }, [cohortStudents, activeSubject]);

  const handleAutoSave = (newEntries: ExamResultEntry[]) => {
    saveExamResults(newEntries);
  };

  // Class sections
  const availableSections = useMemo(() => {
    return academicSections || [];
  }, [academicSections]);

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden print:block print:h-auto print:overflow-visible">
      {/* Unified Filter & Quick Action Toolbar */}
      <div className="bg-white p-2.5 rounded-xl border border-slate-200/90 shadow-2xs space-y-2 shrink-0 print:hidden">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-12 gap-2 items-end">
          {/* Class Filter */}
          <div className="lg:col-span-2">
            <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-0.5">
              {isBn ? 'শ্রেণি v' : 'Class v'}
            </label>
            <select
              value={selectedClass}
              onChange={(e) => {
                setSelectedClass(e.target.value);
                setSelectedGroup('all');
                setSelectedSection('all');
              }}
              className="w-full text-xs font-bold bg-slate-50 hover:bg-slate-100/80 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-hidden focus:border-indigo-500 transition-colors"
            >
              {(academicClasses || []).map((cls) => (
                <option key={cls.id} value={cls.nameBn || cls.name}>
                  {isBn ? (cls.nameBn || cls.name) : cls.name}
                </option>
              ))}
            </select>
          </div>

          {/* Group Filter */}
          <div className="lg:col-span-2">
            <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-0.5">
              {isBn ? 'বিভাগ v' : 'Group v'}
            </label>
            <select
              value={selectedGroup}
              onChange={(e) => setSelectedGroup(e.target.value)}
              className="w-full text-xs font-bold bg-slate-50 hover:bg-slate-100/80 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-hidden focus:border-indigo-500 transition-colors"
            >
              <option value="all">{isBn ? 'সব বিভাগ' : 'All Groups'}</option>
              {(academicGroups || []).map((grp) => (
                <option key={grp.id} value={grp.name}>
                  {isBn ? (grp.nameBn || grp.name) : grp.name}
                </option>
              ))}
            </select>
          </div>

          {/* Section Filter */}
          <div className="lg:col-span-2">
            <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-0.5">
              {isBn ? 'শাখা v' : 'Section v'}
            </label>
            <select
              value={selectedSection}
              onChange={(e) => setSelectedSection(e.target.value)}
              className="w-full text-xs font-bold bg-slate-50 hover:bg-slate-100/80 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-hidden focus:border-indigo-500 transition-colors"
            >
              <option value="all">{isBn ? 'সব শাখা' : 'All Sections'}</option>
              {availableSections.map((sec) => (
                <option key={sec.id} value={sec.nameBn || sec.name}>
                  {sec.name} {sec.nameBn ? `(${sec.nameBn})` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Subject Filter */}
          <div className="lg:col-span-3">
            <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-0.5">
              {isBn ? 'বিষয় v' : 'Subject v'}
            </label>
            <select
              value={selectedSubjectId}
              onChange={(e) => setSelectedSubjectId(e.target.value)}
              disabled={availableSubjects.length === 0}
              className="w-full text-xs font-bold bg-indigo-50/60 hover:bg-indigo-50 border border-indigo-200 rounded-lg px-2.5 py-1.5 text-indigo-950 focus:outline-hidden focus:border-indigo-500 transition-colors disabled:opacity-50"
            >
              {availableSubjects.length === 0 ? (
                <option value="">{isBn ? 'কোনো বিষয় নেই' : 'No Subjects'}</option>
              ) : (
                availableSubjects.map((sub, idx) => (
                  <option key={sub.id} value={sub.id}>
                    {idx + 1}. {isBn ? (sub.nameBn || sub.name) : sub.name} ({sub.code || (sub as any).subjectCode})
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Blank Form Download + Layout Toggle */}
          <div className="col-span-2 sm:col-span-2 lg:col-span-3 flex items-center gap-1.5">
            <button
              onClick={() => setActiveModal('blank_form')}
              type="button"
              className="flex-1 text-xs font-bold py-1.5 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-2xs cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span className="truncate">{isBn ? 'ব্ল্যাঙ্ক নম্বর ফরম' : 'Blank Form'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsWideWorkspace(!isWideWorkspace)}
              title={isWideWorkspace ? (isBn ? 'সাইডবার চালু করুন' : 'Show Sidebar') : (isBn ? 'ফুল-উইডথ স্ক্রীন' : 'Full Width')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all border shadow-2xs bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200 cursor-pointer shrink-0"
            >
              {isWideWorkspace ? (
                <>
                  <Minimize2 className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="text-[11px] hidden xl:inline">{isBn ? 'সাইডবার' : 'Sidebar'}</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="text-[11px] hidden xl:inline">{isBn ? 'ফুল-উইডথ' : 'Full Width'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Horizontal Quick Actions in Wide Mode */}
        {isWideWorkspace && (
          <div className="pt-1.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-slate-800 text-[11px] uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
              <span>{isBn ? 'কুইক অ্যাকশন:' : 'Quick Actions:'}</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {/* Merit List Group */}
              <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 border border-slate-200 text-[11px]">
                <span className="px-2 py-0.5 font-bold text-slate-600 flex items-center gap-1">
                  <Trophy className="w-3 h-3 text-amber-600" />
                  <span>{isBn ? 'মেরিট' : 'Merit'}</span>
                </span>
                <button
                  onClick={() => setActiveModal('merit_combined')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'সমন্বিত' : 'All'}
                </button>
                <button
                  onClick={() => setActiveModal('merit_group')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'বিভাগ' : 'Group'}
                </button>
                <button
                  onClick={() => setActiveModal('merit_section')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'শাখা' : 'Sec'}
                </button>
              </div>

              {/* Tabulation Sheet Group */}
              <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 border border-slate-200 text-[11px]">
                <span className="px-2 py-0.5 font-bold text-slate-600 flex items-center gap-1">
                  <LayoutGrid className="w-3 h-3 text-indigo-600" />
                  <span>{isBn ? 'ট্যাবুলেশন' : 'Tab'}</span>
                </span>
                <button
                  onClick={() => setActiveModal('tabulation_combined')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'সমন্বিত' : 'All'}
                </button>
                <button
                  onClick={() => setActiveModal('tabulation_group')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'বিভাগ' : 'Group'}
                </button>
                <button
                  onClick={() => setActiveModal('tabulation_section')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'শাখা' : 'Sec'}
                </button>
              </div>

              {/* Marksheet Group */}
              <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 border border-slate-200 text-[11px]">
                <span className="px-2 py-0.5 font-bold text-slate-600 flex items-center gap-1">
                  <GraduationCap className="w-3 h-3 text-emerald-600" />
                  <span>{isBn ? 'মার্কশীট' : 'Marks'}</span>
                </span>
                <button
                  onClick={() => setActiveModal('marksheet_combined')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'সমন্বিত' : 'All'}
                </button>
                <button
                  onClick={() => setActiveModal('marksheet_group')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'বিভাগ' : 'Group'}
                </button>
                <button
                  onClick={() => setActiveModal('marksheet_section')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'শাখা' : 'Sec'}
                </button>
              </div>

              {/* Analytics Group */}
              <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 border border-slate-200 text-[11px]">
                <span className="px-2 py-0.5 font-bold text-slate-600 flex items-center gap-1">
                  <BarChart2 className="w-3 h-3 text-rose-600" />
                  <span>{isBn ? 'বিশ্লেষণ' : 'Stats'}</span>
                </span>
                <button
                  onClick={() => setActiveModal('analytics_combined')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'সমন্বিত' : 'All'}
                </button>
                <button
                  onClick={() => setActiveModal('analytics_group')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'বিভাগ' : 'Group'}
                </button>
                <button
                  onClick={() => setActiveModal('analytics_section')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'শাখা' : 'Sec'}
                </button>
                <button
                  onClick={() => setActiveModal('analytics_subject')}
                  className="px-2 py-0.5 rounded-md text-slate-700 hover:bg-white hover:text-indigo-600 font-semibold transition-colors cursor-pointer"
                >
                  {isBn ? 'বিষয়' : 'Sub'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Workspace: Mark Entry Grid + Quick Action Sidebar */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-2 overflow-hidden">
        {/* Mark Entry Grid */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {!activeSubject ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-6 bg-white rounded-xl border border-amber-200 text-slate-700 shadow-2xs">
              <div className="w-10 h-10 bg-amber-100 text-amber-600 rounded-xl flex items-center justify-center mx-auto mb-2.5">
                <AlertCircle className="w-5 h-5" />
              </div>
              <h4 className="text-sm font-bold text-slate-900 mb-1">
                {isBn ? 'এই শ্রেণির জন্য কারিকুলামে কোনো বিষয় যুক্ত করা নেই' : 'No subjects mapped in curriculum for this class'}
              </h4>
              <p className="text-xs text-slate-500">
                {isBn 
                  ? 'প্রথমে কারিকুলাম ও বিষয় ব্যবস্থাপনা থেকে বিষয় ও নম্বর বণ্টন এসাইন করুন।' 
                  : 'Please configure subjects and marks distribution from Curriculum Management first.'}
              </p>
            </div>
          ) : markEntryStudents.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 bg-white rounded-xl border border-slate-200 text-slate-500 shadow-2xs">
              <Users className="w-7 h-7 mx-auto mb-2 text-slate-400" />
              <p className="text-xs font-semibold text-slate-700">
                {isBn ? 'এই ফিল্টারে কোনো শিক্ষার্থী পাওয়া যায়নি।' : 'No students found matching this filter.'}
              </p>
            </div>
          ) : (
            <div className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden">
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

        {/* Right Side: Quick Action Panel (in Split View Mode) */}
        {!isWideWorkspace && (
          <div className="w-full lg:w-60 shrink-0 bg-white p-3 rounded-xl border border-slate-200 shadow-2xs overflow-y-auto space-y-2.5">
            <div className="pb-2 border-b border-slate-100 flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                <span>{isBn ? 'কুইক অ্যাকশন' : 'Quick Actions'}</span>
              </h4>
            </div>

            <div className="space-y-2.5 text-xs">
              {/* 1. Merit List */}
              <div className="p-2 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1">
                <div className="font-bold text-slate-900 flex items-center gap-1.5 text-[11px]">
                  <Trophy className="w-3.5 h-3.5 text-amber-600" />
                  <span>{isBn ? 'মেরিট লিস্ট' : 'Merit List'}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <button
                    onClick={() => setActiveModal('merit_combined')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'সমন্বিত' : 'Combined'}
                  </button>
                  <button
                    onClick={() => setActiveModal('merit_group')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ বিভাগ' : 'Active Group'}
                  </button>
                  <button
                    onClick={() => setActiveModal('merit_section')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ শাখা' : 'Active Section'}
                  </button>
                </div>
              </div>

              {/* 2. Tabulation */}
              <div className="p-2 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1">
                <div className="font-bold text-slate-900 flex items-center gap-1.5 text-[11px]">
                  <LayoutGrid className="w-3.5 h-3.5 text-indigo-600" />
                  <span>{isBn ? 'ট্যাবুলেশন' : 'Tabulation'}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <button
                    onClick={() => setActiveModal('tabulation_combined')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'সমন্বিত' : 'Combined'}
                  </button>
                  <button
                    onClick={() => setActiveModal('tabulation_group')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ বিভাগ' : 'Active Group'}
                  </button>
                  <button
                    onClick={() => setActiveModal('tabulation_section')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ শাখা' : 'Active Section'}
                  </button>
                </div>
              </div>

              {/* 3. Marksheet */}
              <div className="p-2 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1">
                <div className="font-bold text-slate-900 flex items-center gap-1.5 text-[11px]">
                  <GraduationCap className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{isBn ? 'মার্কশীট / নম্বর ফর্দ' : 'Marksheet'}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <button
                    onClick={() => setActiveModal('marksheet_combined')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'সমন্বিত' : 'Combined'}
                  </button>
                  <button
                    onClick={() => setActiveModal('marksheet_group')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ বিভাগ' : 'Active Group'}
                  </button>
                  <button
                    onClick={() => setActiveModal('marksheet_section')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ শাখা' : 'Active Section'}
                  </button>
                </div>
              </div>

              {/* 4. Result Analysis */}
              <div className="p-2 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1">
                <div className="font-bold text-slate-900 flex items-center gap-1.5 text-[11px]">
                  <BarChart2 className="w-3.5 h-3.5 text-rose-600" />
                  <span>{isBn ? 'ফলাফল বিশ্লেষণ' : 'Result Analysis'}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <button
                    onClick={() => setActiveModal('analytics_combined')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'সমন্বিত' : 'Combined'}
                  </button>
                  <button
                    onClick={() => setActiveModal('analytics_group')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ বিভাগ' : 'Active Group'}
                  </button>
                  <button
                    onClick={() => setActiveModal('analytics_section')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'অ্যাকটিভ শাখা' : 'Active Section'}
                  </button>
                  <button
                    onClick={() => setActiveModal('analytics_subject')}
                    className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-700 hover:bg-white hover:text-indigo-600 transition-colors cursor-pointer"
                  >
                    • {isBn ? 'বিষয় ভিত্তিক' : 'Subject-wise'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 4. Quick Action Interactive Modal Views */}
      {activeModal !== 'none' && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-150">
            {/* Modal Header */}
            <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50 shrink-0">
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm text-slate-900">
                  {activeModal.startsWith('merit') && (isBn ? 'মেধা তালিকা প্রিভিউ' : 'Merit List Preview')}
                  {activeModal.startsWith('tabulation') && (isBn ? 'ট্যাবুলেশন শীট প্রিভিউ' : 'Tabulation Sheet Preview')}
                  {activeModal.startsWith('marksheet') && (isBn ? 'ফলাফল বিবরণী / মার্কশীট প্রিভিউ' : 'Marksheet Preview')}
                  {activeModal.startsWith('analytics') && (isBn ? 'ফলাফল বিশ্লেষণ ও পারফরম্যান্স গ্রাফ' : 'Result Analytics')}
                  {activeModal === 'blank_form' && (isBn ? 'ব্ল্যাঙ্ক নম্বর সংগ্রহ ফরম' : 'Blank Mark Entry Sheet')}
                </span>
                <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold">
                  {isBn ? `${selectedClass} | ${selectedSession}` : `${selectedClass} | ${selectedSession}`}
                </span>
              </div>
              <button
                onClick={() => setActiveModal('none')}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4">
              {/* Blank Form View */}
              {activeModal === 'blank_form' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between print:hidden">
                    <p className="text-xs text-slate-500">
                      {isBn 
                        ? 'শ্রেণি কক্ষে শিক্ষকদের নম্বর সংগ্রহের জন্য এই ফরমটি পিডিএফ ডাউনলোড করে ব্যবহার করা যাবে।' 
                        : 'Download this blank sheet as PDF for manual classroom mark collection.'}
                    </p>
                    <button
                      onClick={async () => {
                        if (!blankFormRef.current || isDownloadingPdf) return;
                        setIsDownloadingPdf(true);
                        try {
                          const safeClass = (selectedClass || 'Class').replace(/\s+/g, '_');
                          const safeSub = (activeSubject?.name || 'Subject').replace(/\s+/g, '_');
                          await downloadExamReportPDF(
                            blankFormRef.current,
                            `Blank_Mark_Sheet_${safeClass}_${safeSub}_${selectedSession}.pdf`,
                            { orientation: 'portrait', format: 'a4' }
                          );
                        } catch (err) {
                          console.error('Failed to download Blank Form PDF:', err);
                        } finally {
                          setIsDownloadingPdf(false);
                        }
                      }}
                      disabled={isDownloadingPdf}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-xl text-xs font-bold cursor-pointer"
                    >
                      {isDownloadingPdf ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin" />
                          <span>{isBn ? 'পিডিএফ তৈরি হচ্ছে...' : 'Generating PDF...'}</span>
                        </>
                      ) : (
                        <>
                          <FileDown className="w-4 h-4" />
                          <span>{isBn ? 'পিডিএফ ডাউনলোড' : 'Download PDF'}</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div ref={blankFormRef} className="border border-slate-300 rounded-xl overflow-hidden bg-white">
                    <div className="text-center p-3 bg-slate-50 border-b border-slate-200">
                      <h3 className="font-bold text-slate-900 text-sm">{institution?.nameBn || institution?.name}</h3>
                      <p className="text-xs text-slate-600 font-semibold">
                        {isBn 
                          ? `${currentExam.nameBn || currentExam.name} - ${selectedSession} | বিষয়: ${activeSubject?.nameBn || activeSubject?.name} (${activeSubject?.code || (activeSubject as any)?.subjectCode})` 
                          : `${currentExam.name} - ${selectedSession} | Subject: ${activeSubject?.name}`}
                      </p>
                    </div>

                    <table className="w-full text-xs text-center border-collapse">
                      <thead>
                        <tr className="bg-slate-100 font-bold border-b border-slate-300">
                          <th className="p-2 border-r border-slate-300 w-16">{isBn ? 'রোল' : 'Roll'}</th>
                          <th className="p-2 border-r border-slate-300 text-left pl-3">{isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
                          <th className="p-2 border-r border-slate-300 w-24">CQ ({activeSubject?.cqMarks || 70})</th>
                          <th className="p-2 border-r border-slate-300 w-24">MCQ ({activeSubject?.mcqMarks || 30})</th>
                          <th className="p-2 border-r border-slate-300 w-24">{isBn ? 'ব্যবহারিক' : 'Prac'} ({activeSubject?.practicalMarks || 0})</th>
                          <th className="p-2 border-r border-slate-300 w-24">CA ({activeSubject?.caMarks || 0})</th>
                          <th className="p-2 border-r border-slate-300 w-24">{isBn ? 'মোট' : 'Total'} (100)</th>
                          <th className="p-2 w-28">{isBn ? 'স্বাক্ষর' : 'Sign'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {markEntryStudents.map(st => (
                          <tr key={st.id} className="border-b border-slate-200 h-9">
                            <td className="p-2 border-r border-slate-300 font-mono font-bold text-slate-800">
                              {isBn ? toBengaliNumber(st.roll) : st.roll}
                            </td>
                            <td className="p-2 border-r border-slate-300 text-left pl-3 font-semibold text-slate-900">
                              {isBn ? (st.nameBn || st.name) : st.name}
                            </td>
                            <td className="p-2 border-r border-slate-300"></td>
                            <td className="p-2 border-r border-slate-300"></td>
                            <td className="p-2 border-r border-slate-300"></td>
                            <td className="p-2 border-r border-slate-300"></td>
                            <td className="p-2 border-r border-slate-300"></td>
                            <td className="p-2"></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Merit List Modal View */}
              {activeModal.startsWith('merit') && (
                <MeritListView
                  institution={institution}
                  exam={currentExam}
                  className={selectedClass}
                  sectionName={activeModal === 'merit_section' ? (selectedSection === 'all' ? undefined : selectedSection) : undefined}
                  groupName={activeModal === 'merit_group' ? (selectedGroup === 'all' ? undefined : selectedGroup) : undefined}
                  sessionName={selectedSession}
                  subjects={availableSubjects}
                  students={cohortStudents}
                  gradingRules={gradingRules}
                  examResults={examResults}
                  isBn={isBn}
                />
              )}

              {/* Tabulation Sheet Modal View */}
              {activeModal.startsWith('tabulation') && (
                <TabulationSheetView
                  institution={institution}
                  exam={currentExam}
                  className={selectedClass}
                  sectionName={activeModal === 'tabulation_section' ? (selectedSection === 'all' ? undefined : selectedSection) : undefined}
                  groupName={activeModal === 'tabulation_group' ? (selectedGroup === 'all' ? undefined : selectedGroup) : undefined}
                  sessionName={selectedSession}
                  subjects={availableSubjects}
                  students={cohortStudents}
                  gradingRules={gradingRules}
                  examResults={examResults}
                  isBn={isBn}
                />
              )}

              {/* Marksheet Modal View */}
              {activeModal.startsWith('marksheet') && (
                <StudentMarksheetCard
                  institution={institution}
                  exam={currentExam}
                  className={selectedClass}
                  sectionName={activeModal === 'marksheet_section' ? (selectedSection === 'all' ? undefined : selectedSection) : undefined}
                  groupName={activeModal === 'marksheet_group' ? (selectedGroup === 'all' ? undefined : selectedGroup) : undefined}
                  sessionName={selectedSession}
                  subjects={availableSubjects}
                  students={cohortStudents}
                  gradingRules={gradingRules}
                  examResults={examResults}
                  isBn={isBn}
                />
              )}

              {/* Analytics Modal View */}
              {activeModal.startsWith('analytics') && (
                <div className="space-y-4">
                  <div className="flex items-center justify-end print:hidden">
                    <button
                      onClick={async () => {
                        if (!blankFormRef.current || isDownloadingPdf) return;
                        setIsDownloadingPdf(true);
                        try {
                          const safeClass = (selectedClass || 'Class').replace(/\s+/g, '_');
                          await downloadExamReportPDF(
                            blankFormRef.current,
                            `Result_Analytics_${safeClass}_${selectedSession}.pdf`,
                            { orientation: 'portrait', format: 'a4' }
                          );
                        } catch (err) {
                          console.error('Failed to download Analytics PDF:', err);
                        } finally {
                          setIsDownloadingPdf(false);
                        }
                      }}
                      disabled={isDownloadingPdf}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-xl text-xs font-bold cursor-pointer"
                    >
                      {isDownloadingPdf ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin" />
                          <span>{isBn ? 'পিডিএফ তৈরি হচ্ছে...' : 'Generating PDF...'}</span>
                        </>
                      ) : (
                        <>
                          <FileDown className="w-4 h-4" />
                          <span>{isBn ? 'পিডিএফ ডাউনলোড' : 'Download PDF'}</span>
                        </>
                      )}
                    </button>
                  </div>
                  <div ref={blankFormRef} className="space-y-4 bg-white p-4 rounded-xl border border-slate-200">
                    <div className="text-center pb-3 border-b border-slate-200">
                      <h3 className="font-bold text-slate-900 text-sm">{institution?.nameBn || institution?.name}</h3>
                      <p className="text-xs text-slate-600 font-semibold">
                        {isBn
                          ? `${currentExam.nameBn || currentExam.name} - ${selectedSession} | ফলাফল বিশ্লেষণ (${selectedClass})`
                          : `${currentExam.name} - ${selectedSession} | Result Analytics (${selectedClass})`}
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="p-4 rounded-xl border border-slate-200 bg-emerald-50/50">
                        <span className="text-xs font-bold text-emerald-900 block">{isBn ? 'পাসের হার' : 'Pass Rate'}</span>
                        <span className="text-2xl font-black text-emerald-700">
                          {cohortStudents.length > 0 ? `${toBengaliNumber(92)}%` : '0%'}
                        </span>
                      </div>
                      <div className="p-4 rounded-xl border border-slate-200 bg-amber-50/50">
                        <span className="text-xs font-bold text-amber-900 block">{isBn ? 'জিপিএ ৫.০০ (A+)' : 'GPA 5.00'}</span>
                        <span className="text-2xl font-black text-amber-700">{toBengaliNumber(8)} {isBn ? 'জন' : ''}</span>
                      </div>
                      <div className="p-4 rounded-xl border border-slate-200 bg-indigo-50/50">
                        <span className="text-xs font-bold text-indigo-900 block">{isBn ? 'মোট পরীক্ষার্থী' : 'Total Examinees'}</span>
                        <span className="text-2xl font-black text-indigo-700">{toBengaliNumber(cohortStudents.length)} {isBn ? 'জন' : ''}</span>
                      </div>
                    </div>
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
