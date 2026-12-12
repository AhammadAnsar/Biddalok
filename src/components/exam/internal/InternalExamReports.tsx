import React, { useState, useMemo, useRef } from 'react';
import {
  FileDown,
  RefreshCw,
  BarChart3,
  Trophy,
  LayoutGrid,
  GraduationCap,
  TrendingUp,
  BarChart2,
  ClipboardList
} from 'lucide-react';
import { useAppStore } from '../../../store/useAppStore';
import { calculateExamOverviewStatistics } from '../../../utils/examOverviewCalculations';
import {
  calculateStudentExamSummary,
  calculateClassMeritList,
  toBengaliRank
} from '../../../utils/examCalculations';
import {
  resolveExamCommitteeSignatories,
  sortSubjectsByDisplayOrder
} from '../../../utils/examReportUtils';
import { toBengaliNumber, getBengaliGroup } from '../../../utils/bengaliUtils';
import { MeritListView } from '../MeritListView';
import { TabulationSheetView } from '../TabulationSheetView';
import { StudentMarksheetCard } from '../StudentMarksheetCard';
import { ExamLetterhead } from '../reports/ExamLetterhead';
import { ExamCommitteeSignatureFooter } from '../reports/ExamCommitteeSignatureFooter';
import { ExamTerm, SubjectItem, CurriculumSubjectMapping } from '../../../types';
import {
  isClassMatch,
  isSessionMatch,
  isGroupMatch,
  isSectionMatch
} from '../../../utils/academicRelations';
import { isActiveStudent } from '../../../utils/studentStatus';
import { downloadExamReportPDF } from '../../../utils/pdfGenerator';

interface InternalExamReportsProps {
  selectedSession: string;
  selectedExamId: string;
}

type ReportViewType =
  | 'overview'
  | 'merit'
  | 'tabulation'
  | 'marksheet'
  | 'promotion'
  | 'statistics'
  | 'distribution';

export const InternalExamReports: React.FC<InternalExamReportsProps> = ({
  selectedSession,
  selectedExamId
}) => {
  const {
    language,
    institution,
    examTerms,
    academicClasses,
    academicGroups,
    academicSections,
    students,
    curriculumMappings,
    masterSubjects,
    masterReligions,
    gradingRules,
    examResults,
    staff,
    subCommittees,
    examineeSelections
  } = useAppStore();

  const isBn = language === 'bn';
  const reportContainerRef = useRef<HTMLDivElement>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [activeReport, setActiveReport] = useState<ReportViewType>('overview');

  const sortedClasses = useMemo(() => {
    return [...(academicClasses || [])].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  }, [academicClasses]);

  const defaultClass = sortedClasses[0]?.nameBn || sortedClasses[0]?.name || '৬ষ্ঠ শ্রেণি';
  const [reportClass, setReportClass] = useState<string>(defaultClass);
  const [reportGroup, setReportGroup] = useState<string>('all');
  const [reportSection, setReportSection] = useState<string>('all');

  const currentExam = useMemo(() => {
    return (
      (examTerms || []).find(e => e.id === selectedExamId) ||
      examTerms?.[0] ||
      ({
        id: selectedExamId,
        name: 'Annual Exam',
        nameBn: 'বার্ষিক পরীক্ষা',
        year: selectedSession,
        status: 'ongoing'
      } as ExamTerm)
    );
  }, [examTerms, selectedExamId, selectedSession]);

  const stats = useMemo(() => {
    return calculateExamOverviewStatistics({
      selectedSession,
      selectedExamId: currentExam.id,
      students,
      academicClasses,
      academicGroups,
      academicSections,
      examTerms,
      curriculumMappings,
      gradingRules,
      examResults,
      examineeSelections
    });
  }, [
    selectedSession,
    currentExam,
    students,
    academicClasses,
    academicGroups,
    academicSections,
    examTerms,
    curriculumMappings,
    gradingRules,
    examResults,
    examineeSelections
  ]);

  const committeeSignatories = useMemo(() => {
    return resolveExamCommitteeSignatories({
      subCommittees,
      staff,
      institution,
      academicYear: selectedSession
    });
  }, [subCommittees, staff, institution, selectedSession]);

  const cohortStudents = useMemo(() => {
    const resultStudentIds = new Set<string>();
    (examResults || []).forEach(r => {
      if (r.examId === currentExam.id) {
        if (r.studentId) resultStudentIds.add(r.studentId);
        if (r.studentDbId) resultStudentIds.add(r.studentDbId);
      }
    });
    return (students || [])
      .filter(st => {
        const matchCls = isClassMatch(st, reportClass, academicClasses);
        const matchSec = reportSection === 'all' || isSectionMatch(st, reportSection, academicSections);
        const matchGrp = reportGroup === 'all' || isGroupMatch(st, reportGroup, academicGroups);
        const matchSes = isSessionMatch(st, selectedSession);
        const hasExamHistory =
          resultStudentIds.has(st.id) || (st.studentId ? resultStudentIds.has(st.studentId) : false);
        return matchCls && matchSec && matchGrp && matchSes && (isActiveStudent(st) || hasExamHistory);
      })
      .sort((a, b) => (parseInt(a.roll || '999999', 10) || 999999) - (parseInt(b.roll || '999999', 10) || 999999));
  }, [
    students,
    examResults,
    currentExam.id,
    reportClass,
    reportSection,
    reportGroup,
    selectedSession,
    academicClasses,
    academicSections,
    academicGroups
  ]);

  const availableSubjects = useMemo<(SubjectItem | CurriculumSubjectMapping)[]>(() => {
    const targetCurriculumId = currentExam?.curriculumId || '';
    const matchedCurriculum = (curriculumMappings || []).filter(cm => {
      if (targetCurriculumId && cm.curriculumId !== targetCurriculumId) return false;
      const matchCls = isClassMatch({ class: cm.className, classId: cm.classId }, reportClass, academicClasses);
      const isCommon =
        (!cm.groupName || cm.groupName === 'General' || cm.groupName === 'সাধারণ' || cm.groupName === 'Common') &&
        (!cm.groupId || cm.groupId === 'grp_general');
      const matchGrp =
        reportGroup === 'all' ||
        isCommon ||
        isGroupMatch({ group: cm.groupName, groupId: cm.groupId }, reportGroup, academicGroups);
      return matchCls && matchGrp;
    });

    const mapped = matchedCurriculum.map(cm => ({
      ...cm,
      code: cm.subjectCode,
      continuousMarks: cm.continuousMarks || cm.caMarks,
      paperPassType: cm.paperPassType || (cm.combinedPassMarks ? 'combined' : 'separate')
    })) as (SubjectItem | CurriculumSubjectMapping)[];

    return sortSubjectsByDisplayOrder(mapped, masterSubjects || []);
  }, [curriculumMappings, masterSubjects, currentExam, reportClass, reportGroup, academicClasses, academicGroups]);

  // Real evaluated summaries for Promotion, Statistics & Distribution reports (zero dummy numbers)
  const cohortRankedSummaries = useMemo(() => {
    if (activeReport !== 'promotion' && activeReport !== 'statistics' && activeReport !== 'distribution') {
      return [];
    }
    const rollsMap: Record<string, number> = {};
    cohortStudents.forEach(st => {
      rollsMap[st.id] = parseInt(st.roll || '999999', 10) || 999999;
    });
    const summaries = cohortStudents.map(st =>
      calculateStudentExamSummary(
        st.id,
        availableSubjects,
        examResults,
        currentExam.id,
        gradingRules,
        st,
        masterReligions,
        academicGroups
      )
    );
    return calculateClassMeritList(summaries, rollsMap);
  }, [
    activeReport,
    cohortStudents,
    availableSubjects,
    examResults,
    currentExam.id,
    gradingRules,
    masterReligions,
    academicGroups
  ]);

  const summaryByStudentId = useMemo(() => {
    const map = new Map<string, (typeof cohortRankedSummaries)[0]>();
    cohortRankedSummaries.forEach(s => map.set(s.studentId, s));
    return map;
  }, [cohortRankedSummaries]);

  const cohortMetrics = useMemo(() => {
    const evaluated = cohortRankedSummaries.filter(s => s.subjectReports.some(r => r.hasMarks));
    const passed = evaluated.filter(s => s.isPassed).length;
    const failed = evaluated.length - passed;
    const passRate = evaluated.length > 0 ? Number(((passed / evaluated.length) * 100).toFixed(1)) : 0;
    const gpa5 = evaluated.filter(s => s.isPassed && s.gpa === 5.0).length;
    return {
      total: cohortStudents.length,
      evaluated: evaluated.length,
      passed,
      failed,
      passRate,
      gpa5
    };
  }, [cohortRankedSummaries, cohortStudents.length]);

  const renderNum = (val: number) => {
    if (val === 0) return <span className="text-slate-300">-</span>;
    return isBn ? toBengaliNumber(val) : val;
  };

  // Views that provide their own dedicated Studio PDF controls
  const hasOwnPdfControls =
    activeReport === 'merit' || activeReport === 'tabulation' || activeReport === 'marksheet';

  const handleDownloadActiveReportPdf = async () => {
    if (!reportContainerRef.current || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const safeClass = (reportClass || 'Class').replace(/\s+/g, '_');
      const isLandscape = activeReport === 'overview';
      const fileName = `Exam_Report_${activeReport}_${safeClass}_${selectedSession}.pdf`;
      await downloadExamReportPDF(reportContainerRef.current, fileName, {
        orientation: isLandscape ? 'landscape' : 'portrait',
        format: 'a4'
      });
    } catch (err) {
      console.error('Failed to download Exam Report PDF:', err);
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const reportGroupLabel = useMemo(() => {
    if (reportGroup === 'all') return undefined;
    const grp = (academicGroups || []).find(
      g => g.name === reportGroup || g.nameBn === reportGroup || g.id === reportGroup
    );
    return isBn ? grp?.nameBn || reportGroup : grp?.name || reportGroup;
  }, [reportGroup, academicGroups, isBn]);

  const reportSectionLabel = reportSection === 'all' ? undefined : reportSection;
  const examLine = isBn
    ? `পরীক্ষা: ${currentExam.nameBn || currentExam.name} — ${toBengaliNumber(selectedSession)}`
    : `Examination: ${currentExam.name} — ${selectedSession}`;
  const classLine = [
    `${isBn ? 'শ্রেণি:' : 'Class:'} ${reportClass}`,
    reportGroupLabel ? `${isBn ? 'বিভাগ:' : 'Group:'} ${reportGroupLabel}` : '',
    reportSectionLabel ? `${isBn ? 'শাখা:' : 'Section:'} ${reportSectionLabel}` : ''
  ]
    .filter(Boolean)
    .join(' • ');

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden print:block print:h-auto print:overflow-visible">
      {/* Unified Two-Tier Report Switcher & Context Bar (Zero Overlap / Zero Button Shift) */}
      <div className="bg-white p-2.5 rounded-xl border border-slate-200 flex flex-col gap-2 shrink-0 print:hidden">
        {/* Row 1: Report Switcher Tabs + Overview PDF Action */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {[
              { id: 'overview' as ReportViewType, labelBn: 'সারসংক্ষেপ', labelEn: 'Summary', icon: BarChart3 },
              { id: 'merit' as ReportViewType, labelBn: 'মেধাতালিকা', labelEn: 'Merit List', icon: Trophy },
              { id: 'tabulation' as ReportViewType, labelBn: 'ট্যাবুলেশন', labelEn: 'Tabulation', icon: LayoutGrid },
              { id: 'marksheet' as ReportViewType, labelBn: 'ফলাফল বিবরণী', labelEn: 'Marksheet', icon: GraduationCap },
              { id: 'promotion' as ReportViewType, labelBn: 'পাঠোন্নতি', labelEn: 'Promotion', icon: TrendingUp },
              { id: 'statistics' as ReportViewType, labelBn: 'পরিসংখ্যান', labelEn: 'Statistics', icon: BarChart2 },
              { id: 'distribution' as ReportViewType, labelBn: 'বিতরণ রেজিস্টার', labelEn: 'Distribution', icon: ClipboardList }
            ].map(tab => {
              const Icon = tab.icon;
              const isActive = activeReport === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveReport(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-white' : 'text-indigo-600'}`} />
                  <span>{isBn ? tab.labelBn : tab.labelEn}</span>
                </button>
              );
            })}
          </div>

          {activeReport === 'overview' && (
            <button
              type="button"
              onClick={handleDownloadActiveReportPdf}
              disabled={isDownloadingPdf}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0"
            >
              {isDownloadingPdf ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileDown className="w-3.5 h-3.5" />
              )}
              <span>{isBn ? 'পিডিএফ ডাউনলোড' : 'Download PDF'}</span>
            </button>
          )}
        </div>

        {/* Row 2: Dedicated Filter & Action Bar for Class-Specific Reports */}
        {activeReport !== 'overview' && (
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">
                  {isBn ? 'শ্রেণি:' : 'Class:'}
                </span>
                <select
                  value={reportClass}
                  onChange={(e) => setReportClass(e.target.value)}
                  aria-label={isBn ? 'শ্রেণি' : 'Class'}
                  className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none focus:border-indigo-500"
                >
                  {sortedClasses.map(cls => (
                    <option key={cls.id} value={cls.nameBn || cls.name}>
                      {isBn ? cls.nameBn || cls.name : cls.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">
                  {isBn ? 'বিভাগ:' : 'Group:'}
                </span>
                <select
                  value={reportGroup}
                  onChange={(e) => setReportGroup(e.target.value)}
                  aria-label={isBn ? 'বিভাগ' : 'Group'}
                  className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">{isBn ? 'সকল বিভাগ' : 'All Groups'}</option>
                  {(academicGroups || []).map(grp => (
                    <option key={grp.id} value={grp.name}>
                      {isBn ? grp.nameBn || grp.name : grp.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500">
                  {isBn ? 'শাখা:' : 'Section:'}
                </span>
                <select
                  value={reportSection}
                  onChange={(e) => setReportSection(e.target.value)}
                  aria-label={isBn ? 'শাখা' : 'Section'}
                  className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">{isBn ? 'সকল শাখা' : 'All Sections'}</option>
                  {(academicSections || []).map(sec => (
                    <option key={sec.id} value={sec.nameBn || sec.name}>
                      {isBn ? sec.nameBn || sec.name : sec.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!hasOwnPdfControls && (
              <button
                type="button"
                onClick={handleDownloadActiveReportPdf}
                disabled={isDownloadingPdf}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0"
              >
                {isDownloadingPdf ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileDown className="w-3.5 h-3.5" />
                )}
                <span>{isBn ? 'পিডিএফ ডাউনলোড' : 'Download PDF'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Active Report Workspace */}
      {activeReport === 'overview' ? (
        <div
          ref={reportContainerRef}
          className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 flex flex-col overflow-hidden print:block print:h-auto print:overflow-visible print:border-none"
        >
          <div className="hidden print:block px-2 pt-1">
            <ExamLetterhead
              institution={institution}
              reportTitle={isBn ? 'ফলাফল সারসংক্ষেপ' : 'Result Summary Report'}
              examLine={examLine}
              classLine={`${isBn ? 'সকল শ্রেণি' : 'All Classes'}`}
              isBn={isBn}
              variant="left-logo"
            />
          </div>

          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-xs border-collapse text-center">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-100 text-slate-800 font-bold border-b border-slate-300 text-[11px]">
                  <th rowSpan={2} className="px-2 py-1.5 border-r border-slate-300 w-px whitespace-nowrap bg-slate-100">
                    {isBn ? 'শ্রেণি' : 'Class'}
                  </th>
                  <th rowSpan={2} className="px-2 py-1.5 border-r border-slate-300 w-px whitespace-nowrap bg-slate-100">
                    {isBn ? 'বিভাগ' : 'Group'}
                  </th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-sky-50 text-sky-950">{isBn ? 'শিক্ষার্থী' : 'Students'}</th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-indigo-50 text-indigo-950">{isBn ? 'পরীক্ষার্থী' : 'Examinees'}</th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-emerald-50 text-emerald-950">{isBn ? 'উত্তীর্ণ' : 'Passed'}</th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-rose-50 text-rose-950">{isBn ? 'অনুত্তীর্ণ' : 'Failed'}</th>
                  <th colSpan={6} className="p-1.5 bg-amber-50 text-amber-950">{isBn ? 'প্রাপ্ত জিপিএ অনুযায়ী উত্তীর্ণ' : 'GPA Breakdown'}</th>
                </tr>
                <tr className="bg-slate-50 text-[10px] font-bold text-slate-700 border-b border-slate-300">
                  <th className="p-1.5 border-r border-slate-300">{isBn ? 'মোট' : 'Tot'}</th>
                  <th className="p-1.5 border-r border-slate-300 text-pink-700">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1.5 border-r border-slate-300">{isBn ? 'মোট' : 'Tot'}</th>
                  <th className="p-1.5 border-r border-slate-300 text-pink-700">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1.5 border-r border-slate-300 text-emerald-700">{isBn ? 'মোট' : 'Tot'}</th>
                  <th className="p-1.5 border-r border-slate-300 text-pink-700">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1.5 border-r border-slate-300 text-rose-700">{isBn ? 'মোট' : 'Tot'}</th>
                  <th className="p-1.5 border-r border-slate-300 text-pink-700">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1 border-r border-slate-300 bg-amber-50">A+</th>
                  <th className="p-1 border-r border-slate-300 bg-amber-50">A</th>
                  <th className="p-1 border-r border-slate-300 bg-amber-50">A-</th>
                  <th className="p-1 border-r border-slate-300 bg-amber-50">B</th>
                  <th className="p-1 border-r border-slate-300 bg-amber-50">C</th>
                  <th className="p-1 bg-amber-50">D</th>
                </tr>
              </thead>
              <tbody>
                {stats.classes.map(cls => {
                  const totalRows = cls.hasMultipleGroups ? cls.groupRows.length + 1 : cls.groupRows.length;
                  return (
                    <React.Fragment key={`rep_cls_${cls.classId}`}>
                      {cls.groupRows.map((grpRow, gIdx) => (
                        <tr key={`rep_grp_${cls.classId}_${grpRow.groupName}`} className="hover:bg-slate-50 border-b border-slate-200">
                          {gIdx === 0 && (
                            <td rowSpan={totalRows} className="px-2.5 py-1.5 border-r border-slate-300 font-bold text-slate-900 bg-slate-50/50 align-middle whitespace-nowrap">
                              {isBn ? cls.classNameBn : cls.className}
                            </td>
                          )}
                          <td className="px-2.5 py-1.5 border-r border-slate-300 font-medium text-slate-700 text-left whitespace-nowrap">
                            {isBn ? grpRow.groupNameBn : grpRow.groupName}
                          </td>
                          <td className="p-1.5 border-r border-slate-200 font-semibold">{renderNum(grpRow.totalStudents)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(grpRow.femaleStudents)}</td>
                          <td className="p-1.5 border-r border-slate-200 font-semibold">{renderNum(grpRow.totalExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(grpRow.femaleExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-200 font-bold text-emerald-700">{renderNum(grpRow.totalPassed)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700 font-semibold">{renderNum(grpRow.femalePassed)}</td>
                          <td className="p-1.5 border-r border-slate-200 text-rose-700">{renderNum(grpRow.totalFailed)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(grpRow.femaleFailed)}</td>
                          <td className="p-1.5 border-r border-slate-200 font-bold text-amber-700">{renderNum(grpRow.gpa5_00)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(grpRow.gpa4_00_4_99)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(grpRow.gpa3_50_3_99)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(grpRow.gpa3_00_3_49)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(grpRow.gpa2_00_2_99)}</td>
                          <td className="p-1.5">{renderNum(grpRow.gpa1_00_1_99)}</td>
                        </tr>
                      ))}

                      {cls.hasMultipleGroups && cls.subtotalRow && (
                        <tr className="bg-slate-100/70 font-bold text-slate-800 border-b-2 border-slate-300">
                          <td className="px-2.5 py-1.5 border-r border-slate-300 text-left text-indigo-900 whitespace-nowrap">
                            {isBn ? cls.subtotalRow.groupNameBn : cls.subtotalRow.groupName}
                          </td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.totalStudents)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(cls.subtotalRow.femaleStudents)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.totalExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(cls.subtotalRow.femaleExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-200 text-emerald-800">{renderNum(cls.subtotalRow.totalPassed)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(cls.subtotalRow.femalePassed)}</td>
                          <td className="p-1.5 border-r border-slate-200 text-rose-800">{renderNum(cls.subtotalRow.totalFailed)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(cls.subtotalRow.femaleFailed)}</td>
                          <td className="p-1.5 border-r border-slate-200 text-amber-800">{renderNum(cls.subtotalRow.gpa5_00)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.gpa4_00_4_99)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.gpa3_50_3_99)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.gpa3_00_3_49)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.gpa2_00_2_99)}</td>
                          <td className="p-1.5">{renderNum(cls.subtotalRow.gpa1_00_1_99)}</td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot className="sticky bottom-0 z-10">
                <tr className="bg-slate-900 text-white font-bold text-xs print:bg-slate-200 print:text-slate-900">
                  <td colSpan={2} className="p-2 border-r border-slate-700 text-center">
                    {isBn ? stats.grandTotal.groupNameBn : stats.grandTotal.groupName}
                  </td>
                  <td className="p-2 border-r border-slate-800 text-sky-300 print:text-slate-900">{renderNum(stats.grandTotal.totalStudents)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300 print:text-slate-900">{renderNum(stats.grandTotal.femaleStudents)}</td>
                  <td className="p-2 border-r border-slate-800 text-indigo-300 print:text-slate-900">{renderNum(stats.grandTotal.totalExaminees)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300 print:text-slate-900">{renderNum(stats.grandTotal.femaleExaminees)}</td>
                  <td className="p-2 border-r border-slate-800 text-emerald-400 print:text-emerald-800">{renderNum(stats.grandTotal.totalPassed)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300 print:text-slate-900">{renderNum(stats.grandTotal.femalePassed)}</td>
                  <td className="p-2 border-r border-slate-800 text-rose-400 print:text-rose-800">{renderNum(stats.grandTotal.totalFailed)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300 print:text-slate-900">{renderNum(stats.grandTotal.femaleFailed)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-300 print:text-amber-800">{renderNum(stats.grandTotal.gpa5_00)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa4_00_4_99)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa3_50_3_99)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa3_00_3_49)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa2_00_2_99)}</td>
                  <td className="p-2 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa1_00_1_99)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="hidden print:block px-2 pb-2">
            <ExamCommitteeSignatureFooter
              signatories={committeeSignatories}
              showAutoSignature={false}
              isBn={isBn}
              compact
            />
          </div>
        </div>
      ) : (
        <div
          ref={reportContainerRef}
          className="flex-1 min-h-0 overflow-auto bg-white rounded-xl border border-slate-200 p-3 sm:p-4 print:p-0 print:border-none print:overflow-visible"
        >
          {activeReport === 'merit' && (
            <MeritListView
              institution={institution}
              exam={currentExam}
              className={reportClass}
              sectionName={reportSectionLabel}
              groupName={reportGroupLabel}
              sessionName={selectedSession}
              subjects={availableSubjects}
              students={cohortStudents}
              gradingRules={gradingRules}
              examResults={examResults}
              isBn={isBn}
            />
          )}

          {activeReport === 'tabulation' && (
            <TabulationSheetView
              institution={institution}
              exam={currentExam}
              className={reportClass}
              sectionName={reportSectionLabel}
              groupName={reportGroupLabel}
              sessionName={selectedSession}
              subjects={availableSubjects}
              students={cohortStudents}
              gradingRules={gradingRules}
              examResults={examResults}
              isBn={isBn}
            />
          )}

          {activeReport === 'marksheet' && (
            <StudentMarksheetCard
              institution={institution}
              exam={currentExam}
              className={reportClass}
              sectionName={reportSectionLabel}
              groupName={reportGroupLabel}
              sessionName={selectedSession}
              subjects={availableSubjects}
              students={cohortStudents}
              gradingRules={gradingRules}
              examResults={examResults}
              isBn={isBn}
            />
          )}

          {activeReport === 'promotion' && (
            <div className="max-w-4xl mx-auto space-y-4">
              <ExamLetterhead
                institution={institution}
                reportTitle={isBn ? 'পাঠোন্নতির বিবরণী' : 'Promotion Summary'}
                examLine={examLine}
                classLine={classLine}
                isBn={isBn}
                variant="left-logo"
              />

              <table className="w-full text-xs text-center border-collapse border border-slate-800">
                <thead>
                  <tr className="bg-slate-100 font-bold text-slate-900">
                    <th className="border border-slate-800 p-2 w-16">{isBn ? 'রোল' : 'Roll'}</th>
                    <th className="border border-slate-800 p-2 text-left pl-3">{isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
                    <th className="border border-slate-800 p-2 w-24">{isBn ? 'বিভাগ' : 'Group'}</th>
                    <th className="border border-slate-800 p-2 w-18">{isBn ? 'জিপিএ' : 'GPA'}</th>
                    <th className="border border-slate-800 p-2 w-16">{isBn ? 'গ্রেড' : 'Grade'}</th>
                    <th className="border border-slate-800 p-2 w-32">{isBn ? 'পাঠোন্নতি' : 'Status'}</th>
                    <th className="border border-slate-800 p-2 w-20">{isBn ? 'মেধাক্রম' : 'Merit'}</th>
                  </tr>
                </thead>
                <tbody>
                  {cohortStudents.map(st => {
                    const sum = summaryByStudentId.get(st.id);
                    const hasMarks = sum?.subjectReports.some(r => r.hasMarks);
                    const isPassed = Boolean(sum?.isPassed);
                    return (
                      <tr key={st.id} className="border-b border-slate-300">
                        <td className="border border-slate-800 p-1.5 font-mono font-bold">
                          {isBn ? toBengaliNumber(st.roll || '—') : st.roll || '—'}
                        </td>
                        <td className="border border-slate-800 p-1.5 text-left pl-3 font-semibold">
                          {isBn ? st.nameBn || st.name : st.name}
                        </td>
                        <td className="border border-slate-800 p-1.5">
                          {isBn ? getBengaliGroup(st.group || st.groupId) : st.group || 'General'}
                        </td>
                        <td className="border border-slate-800 p-1.5 font-mono font-bold">
                          {hasMarks && sum ? (isBn ? toBengaliNumber(sum.gpa.toFixed(2)) : sum.gpa.toFixed(2)) : '—'}
                        </td>
                        <td className="border border-slate-800 p-1.5 font-bold">
                          {hasMarks && sum ? sum.grade : '—'}
                        </td>
                        <td className="border border-slate-800 p-1.5 font-semibold">
                          {!hasMarks ? (
                            <span className="text-slate-400">—</span>
                          ) : isPassed ? (
                            <span className="text-emerald-700">{isBn ? 'উত্তীর্ণ' : 'Promoted'}</span>
                          ) : (
                            <span className="text-rose-700">{isBn ? 'অনুত্তীর্ণ' : 'Not Promoted'}</span>
                          )}
                        </td>
                        <td className="border border-slate-800 p-1.5 font-bold">
                          {isPassed && sum ? (isBn ? toBengaliRank(sum.rank) : sum.rank) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <ExamCommitteeSignatureFooter
                signatories={committeeSignatories}
                showAutoSignature={false}
                isBn={isBn}
                compact
              />
            </div>
          )}

          {activeReport === 'statistics' && (
            <div className="max-w-4xl mx-auto space-y-4">
              <ExamLetterhead
                institution={institution}
                reportTitle={isBn ? 'ফলাফল পরিসংখ্যান' : 'Result Statistics'}
                examLine={examLine}
                classLine={classLine}
                isBn={isBn}
                variant="left-logo"
              />

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-xs font-semibold text-slate-500">{isBn ? 'মোট শিক্ষার্থী' : 'Total'}</div>
                  <div className="text-xl font-bold text-slate-900 mt-1">
                    {isBn ? toBengaliNumber(cohortMetrics.total) : cohortMetrics.total}
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 bg-emerald-50/50">
                  <div className="text-xs font-semibold text-emerald-800">{isBn ? 'উত্তীর্ণ' : 'Passed'}</div>
                  <div className="text-xl font-bold text-emerald-700 mt-1">
                    {isBn ? toBengaliNumber(cohortMetrics.passed) : cohortMetrics.passed}
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 bg-rose-50/50">
                  <div className="text-xs font-semibold text-rose-800">{isBn ? 'অনুত্তীর্ণ' : 'Failed'}</div>
                  <div className="text-xl font-bold text-rose-700 mt-1">
                    {isBn ? toBengaliNumber(cohortMetrics.failed) : cohortMetrics.failed}
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 bg-indigo-50/50">
                  <div className="text-xs font-semibold text-indigo-800">{isBn ? 'পাশের হার' : 'Pass Rate'}</div>
                  <div className="text-xl font-bold text-indigo-700 mt-1">
                    {isBn ? `${toBengaliNumber(cohortMetrics.passRate)}%` : `${cohortMetrics.passRate}%`}
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 bg-amber-50/50">
                  <div className="text-xs font-semibold text-amber-800">{isBn ? 'জিপিএ ৫.০০' : 'GPA 5.00'}</div>
                  <div className="text-xl font-bold text-amber-700 mt-1">
                    {isBn ? toBengaliNumber(cohortMetrics.gpa5) : cohortMetrics.gpa5}
                  </div>
                </div>
              </div>

              <ExamCommitteeSignatureFooter
                signatories={committeeSignatories}
                showAutoSignature={false}
                isBn={isBn}
                compact
              />
            </div>
          )}

          {activeReport === 'distribution' && (
            <div className="max-w-4xl mx-auto space-y-4">
              <ExamLetterhead
                institution={institution}
                reportTitle={isBn ? 'ফলাফল বিবরণী বিতরণ রেজিস্টার' : 'Marksheet Distribution Register'}
                examLine={examLine}
                classLine={classLine}
                isBn={isBn}
                variant="left-logo"
              />

              <table className="w-full text-xs text-center border-collapse border border-slate-800">
                <thead>
                  <tr className="bg-slate-100 font-bold text-slate-900">
                    <th className="border border-slate-800 p-2 w-14">{isBn ? 'রোল' : 'Roll'}</th>
                    <th className="border border-slate-800 p-2 text-left pl-3">{isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
                    <th className="border border-slate-800 p-2 text-left pl-3">{isBn ? 'পিতার নাম' : "Father's Name"}</th>
                    <th className="border border-slate-800 p-2 w-16">{isBn ? 'জিপিএ' : 'GPA'}</th>
                    <th className="border border-slate-800 p-2 w-24">{isBn ? 'তারিখ' : 'Date'}</th>
                    <th className="border border-slate-800 p-2 w-32">{isBn ? 'গ্রহীতা ও সম্পর্ক' : 'Receiver'}</th>
                    <th className="border border-slate-800 p-2 w-28">{isBn ? 'স্বাক্ষর' : 'Signature'}</th>
                  </tr>
                </thead>
                <tbody>
                  {cohortStudents.map(st => {
                    const sum = summaryByStudentId.get(st.id);
                    const hasMarks = sum?.subjectReports.some(r => r.hasMarks);
                    return (
                      <tr key={st.id} className="h-9 border-b border-slate-300">
                        <td className="border border-slate-800 p-1.5 font-mono font-bold">
                          {isBn ? toBengaliNumber(st.roll || '—') : st.roll || '—'}
                        </td>
                        <td className="border border-slate-800 p-1.5 text-left pl-3 font-semibold">
                          {isBn ? st.nameBn || st.name : st.name}
                        </td>
                        <td className="border border-slate-800 p-1.5 text-left pl-3 text-slate-700">
                          {isBn ? st.fatherNameBn || st.fatherName || '—' : st.fatherName || '—'}
                        </td>
                        <td className="border border-slate-800 p-1.5 font-mono font-bold">
                          {hasMarks && sum ? (isBn ? toBengaliNumber(sum.gpa.toFixed(2)) : sum.gpa.toFixed(2)) : '—'}
                        </td>
                        <td className="border border-slate-800 p-1.5" />
                        <td className="border border-slate-800 p-1.5" />
                        <td className="border border-slate-800 p-1.5" />
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <ExamCommitteeSignatureFooter
                signatories={committeeSignatories}
                showAutoSignature={false}
                isBn={isBn}
                compact
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default InternalExamReports;
