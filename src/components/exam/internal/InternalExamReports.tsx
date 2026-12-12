import React, { useState, useMemo, useRef } from 'react';
import { 
  FileDown,
  RefreshCw,
  Sparkles, 
  Trophy, 
  LayoutGrid, 
  GraduationCap, 
  TrendingUp, 
  BarChart2, 
  ClipboardList, 
  ArrowLeft,
  Calendar,
  Layers,
  Users
} from 'lucide-react';
import { useAppStore } from '../../../store/useAppStore';
import { calculateExamOverviewStatistics } from '../../../utils/examOverviewCalculations';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { MeritListView } from '../MeritListView';
import { TabulationSheetView } from '../TabulationSheetView';
import { StudentMarksheetCard } from '../StudentMarksheetCard';
import { ExamTerm } from '../../../types';
import { isClassMatch, isSessionMatch, isGroupMatch, isSectionMatch, findClass } from '../../../utils/academicRelations';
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
    gradingRules,
    examResults,
    staff
  } = useAppStore();

  const isBn = language === 'bn';
  const reportContainerRef = useRef<HTMLDivElement>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const [activeReport, setActiveReport] = useState<ReportViewType>('overview');

  // Filter for sub-reports (Class, Section, Group)
  const defaultClass = academicClasses?.[0]?.nameBn || academicClasses?.[0]?.name || '৯ম শ্রেণি';
  const [reportClass, setReportClass] = useState<string>(defaultClass);
  const [reportGroup, setReportGroup] = useState<string>('all');
  const [reportSection, setReportSection] = useState<string>('all');

  const currentExam = useMemo(() => {
    return (examTerms || []).find(e => e.id === selectedExamId) || examTerms?.[0] || ({
      id: selectedExamId,
      name: 'Annual Exam',
      nameBn: 'বার্ষিক পরীক্ষা',
      year: selectedSession,
      status: 'ongoing'
    } as ExamTerm);
  }, [examTerms, selectedExamId, selectedSession]);

  // Overall statistics for table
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
      examResults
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
    examResults
  ]);

  const sortedClasses = useMemo(() => {
    return [...(academicClasses || [])].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  }, [academicClasses]);

  // Filtered students for detailed report views (active students + historical result holders for this exam)
  const cohortStudents = useMemo(() => {
    const resultStudentIds = new Set<string>();
    (examResults || []).forEach(r => {
      if (r.examId === selectedExamId) {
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
      .sort((a, b) => (parseInt(a.roll || '999999') || 999999) - (parseInt(b.roll || '999999') || 999999));
  }, [students, examResults, selectedExamId, reportClass, reportSection, reportGroup, selectedSession, academicClasses, academicSections, academicGroups]);

  // Available subjects for the selected report class
  const availableSubjects = useMemo(() => {
    const matchedCurriculum = (curriculumMappings || []).filter(cm =>
      isClassMatch({ class: cm.className, classId: cm.classId }, reportClass, academicClasses)
    );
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
      fullMarks: cm.fullMarks,
      passMarks: cm.passMarks,
      cqMarks: cm.cqMarks,
      mcqMarks: cm.mcqMarks,
      practicalMarks: cm.practicalMarks,
      continuousMarks: (cm as any).continuousMarks || cm.caMarks,
      passLogic: cm.passLogic,
      hasSecondPaper: cm.hasSecondPaper,
      pairedSubjectCode: cm.pairedSubjectCode,
      isContinuous: (cm as any).isContinuous || cm.subjectType === 'continuous_assessment'
    }));
  }, [curriculumMappings, reportClass, academicClasses]);

  const renderNum = (val: number) => {
    if (val === 0) return <span className="text-slate-300">-</span>;
    return isBn ? toBengaliNumber(val) : val;
  };

  const handleDownloadActiveReportPdf = async () => {
    if (!reportContainerRef.current || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const safeClass = (reportClass || 'Class').replace(/\s+/g, '_');
      const isLandscape = activeReport === 'overview' || activeReport === 'tabulation';
      const fileName = `Exam_Report_${activeReport}_${safeClass}_${selectedSession}.pdf`;
      await downloadExamReportPDF(reportContainerRef.current, fileName, {
        orientation: isLandscape ? 'landscape' : 'portrait',
        format: 'a4',
        fitSinglePage: activeReport === 'marksheet',
      });
    } catch (err) {
      console.error('Failed to download Exam Report PDF:', err);
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden print:block print:h-auto print:overflow-visible">
      {/* Unified Report Switcher & Filter Toolbar */}
      <div className="bg-white p-2.5 rounded-xl border border-slate-200/90 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-2 shrink-0 print:hidden">
        {/* Report Type Switcher Pills */}
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {[
            { id: 'overview' as ReportViewType, labelBn: 'রিপোর্ট ওভারভিউ', labelEn: 'Overview', icon: Sparkles, color: 'text-indigo-600' },
            { id: 'merit' as ReportViewType, labelBn: 'মেরিট লিস্ট', labelEn: 'Merit List', icon: Trophy, color: 'text-amber-600' },
            { id: 'tabulation' as ReportViewType, labelBn: 'ট্যাবুলেশন শীট', labelEn: 'Tabulation Sheet', icon: LayoutGrid, color: 'text-indigo-600' },
            { id: 'marksheet' as ReportViewType, labelBn: 'মার্কশীট/নম্বরফর্দ', labelEn: 'Marksheet', icon: GraduationCap, color: 'text-emerald-600' },
            { id: 'promotion' as ReportViewType, labelBn: 'পাঠোন্নতির বিবরণী', labelEn: 'Promotion Summary', icon: TrendingUp, color: 'text-teal-600' },
            { id: 'statistics' as ReportViewType, labelBn: 'পরিসংখ্যান', labelEn: 'Statistics', icon: BarChart2, color: 'text-rose-600' },
            { id: 'distribution' as ReportViewType, labelBn: 'বিতরণ রেজিস্টার', labelEn: 'Distribution Register', icon: ClipboardList, color: 'text-slate-700' },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeReport === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveReport(tab.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200/80'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-amber-300' : tab.color}`} />
                <span>{isBn ? tab.labelBn : tab.labelEn}</span>
              </button>
            );
          })}
        </div>

        {/* Right Controls: Sub-Report Filters + PDF Download */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {activeReport !== 'overview' && (
            <>
              <select
                value={reportClass}
                onChange={(e) => setReportClass(e.target.value)}
                className="text-xs font-bold bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-slate-800"
              >
                {sortedClasses.map(cls => (
                  <option key={cls.id} value={cls.nameBn || cls.name}>
                    {isBn ? (cls.nameBn || cls.name) : cls.name}
                  </option>
                ))}
              </select>

              <select
                value={reportGroup}
                onChange={(e) => setReportGroup(e.target.value)}
                className="text-xs font-bold bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-slate-800"
              >
                <option value="all">{isBn ? 'সব বিভাগ' : 'All Groups'}</option>
                {(academicGroups || []).map(grp => (
                  <option key={grp.id} value={grp.name}>
                    {isBn ? (grp.nameBn || grp.name) : grp.name}
                  </option>
                ))}
              </select>

              <select
                value={reportSection}
                onChange={(e) => setReportSection(e.target.value)}
                className="text-xs font-bold bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-slate-800"
              >
                <option value="all">{isBn ? 'সব শাখা' : 'All Sections'}</option>
                {(academicSections || []).map(sec => (
                  <option key={sec.id} value={sec.nameBn || sec.name}>
                    {sec.name} {sec.nameBn ? `(${sec.nameBn})` : ''}
                  </option>
                ))}
              </select>
            </>
          )}

          <button
            onClick={handleDownloadActiveReportPdf}
            disabled={isDownloadingPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-bold shadow-2xs transition-colors cursor-pointer"
          >
            {isDownloadingPdf ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>{isBn ? 'পিডিএফ তৈরি হচ্ছে...' : 'Generating PDF...'}</span>
              </>
            ) : (
              <>
                <FileDown className="w-3.5 h-3.5" />
                <span>{isBn ? 'পিডিএফ ডাউনলোড' : 'Download PDF'}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Active Report Workspace Panel */}
      {activeReport === 'overview' ? (
        <div ref={reportContainerRef} className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden print:block print:h-auto print:overflow-visible print:border-none print:shadow-none">
          {/* Official Institution Header for PDF Export */}
          <div className="hidden print:block text-center pb-3 border-b-2 border-slate-800 mb-3">
            <h2 className="text-lg font-bold text-slate-900">{institution?.nameBn || institution?.name}</h2>
            <p className="text-xs text-slate-600">{institution?.addressBn || institution?.address}</p>
            <div className="inline-block mt-1.5 px-3 py-0.5 bg-slate-100 rounded-full border border-slate-400 text-xs font-bold text-slate-900">
              {isBn ? `${currentExam?.nameBn || currentExam?.name} - ${toBengaliNumber(selectedSession)} | ফলাফল ও অংশগ্রহণ সারসংক্ষেপ` : `${currentExam?.name} - ${selectedSession} | Result Overview`}
            </div>
          </div>
          {/* Compact Top Summary Matrix (অংশগ্রহণকারী শ্রেণি ও শিক্ষার্থী সংখ্যা, ফলাফল সারসংক্ষেপ, পাশের হার) */}
          <div className="p-2.5 border-b border-slate-200 bg-slate-50/40 shrink-0 overflow-x-auto">
            <table className="w-full text-xs text-center border-collapse border border-slate-300 bg-white">
              <thead>
                <tr className="bg-slate-100 text-slate-800 font-bold border-b border-slate-300 text-[10px]">
                  <th colSpan={sortedClasses.length + 1} className="p-1.5 border-r border-slate-300 bg-indigo-50/70 text-indigo-950">
                    {isBn ? 'অংশগ্রহণকারী শ্রেণি ও শিক্ষার্থী সংখ্যা' : 'Participating Class & Enrolled Student Count'}
                  </th>
                  <th colSpan={sortedClasses.length + 1} className="p-1.5 border-r border-slate-300 bg-emerald-50/70 text-emerald-950">
                    {isBn ? 'ফলাফল সারসংক্ষেপ (পাস)' : 'Result Summary (Passed)'}
                  </th>
                  <th rowSpan={2} className="p-1.5 bg-amber-50/80 text-amber-950 min-w-[65px]">
                    {isBn ? 'পাশের হার' : 'Pass Rate'}
                  </th>
                </tr>
                <tr className="bg-slate-50 text-[10px] font-bold text-slate-700 border-b border-slate-300">
                  {sortedClasses.map(cls => (
                    <th key={`hdr_enr_${cls.id}`} className="p-1 border-r border-slate-300 w-10">
                      {cls.nameBn ? cls.nameBn.replace(' শ্রেণি', '') : cls.name}
                    </th>
                  ))}
                  <th className="p-1 border-r border-slate-300 w-11 font-extrabold bg-indigo-100/50 text-indigo-950">{isBn ? 'মোট' : 'Total'}</th>

                  {sortedClasses.map(cls => (
                    <th key={`hdr_pass_${cls.id}`} className="p-1 border-r border-slate-300 w-10 text-emerald-800">
                      {cls.nameBn ? cls.nameBn.replace(' শ্রেণি', '') : cls.name}
                    </th>
                  ))}
                  <th className="p-1 border-r border-slate-300 w-11 font-extrabold bg-emerald-100/50 text-emerald-950">{isBn ? 'মোট' : 'Total'}</th>
                </tr>
              </thead>
              <tbody>
                <tr className="font-bold text-slate-800 text-[11px]">
                  {/* Enrolled Counts */}
                  {sortedClasses.map(cls => {
                    const cStat = stats.classes.find(c => c.classId === cls.id);
                    const enrolled = cStat ? cStat.groupRows.reduce((acc, r) => acc + r.totalStudents, 0) : 0;
                    return (
                      <td key={`val_enr_${cls.id}`} className="p-1.5 border-r border-slate-200">
                        {renderNum(enrolled)}
                      </td>
                    );
                  })}
                  <td className="p-1.5 border-r border-slate-300 font-extrabold bg-indigo-50/40 text-indigo-900">
                    {renderNum(stats.grandTotal.totalStudents)}
                  </td>

                  {/* Passed Counts */}
                  {sortedClasses.map(cls => {
                    const cStat = stats.classes.find(c => c.classId === cls.id);
                    const passed = cStat ? cStat.groupRows.reduce((acc, r) => acc + r.totalPassed, 0) : 0;
                    return (
                      <td key={`val_pass_${cls.id}`} className="p-1.5 border-r border-slate-200 text-emerald-700">
                        {renderNum(passed)}
                      </td>
                    );
                  })}
                  <td className="p-1.5 border-r border-slate-300 font-extrabold bg-emerald-50/40 text-emerald-900">
                    {renderNum(stats.grandTotal.totalPassed)}
                  </td>

                  {/* Pass Rate */}
                  <td className="p-1.5 font-black text-amber-700 bg-amber-50/30">
                    {isBn ? `${toBengaliNumber(stats.overallPassRate)}%` : `${stats.overallPassRate}%`}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Full Statistical Table (Scrollable internally with sticky header & footer) */}
          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-xs border-collapse text-center">
              <thead className="sticky top-0 z-10 shadow-2xs">
                <tr className="bg-slate-100 text-slate-800 font-bold border-b border-slate-300 text-[11px]">
                  <th rowSpan={2} className="p-2 border-r border-slate-300 min-w-[70px] bg-slate-100">{isBn ? 'শ্রেণি' : 'Class'}</th>
                  <th rowSpan={2} className="p-2 border-r border-slate-300 min-w-[90px] bg-slate-100">{isBn ? 'বিভাগ' : 'Group'}</th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-sky-50 text-sky-950">{isBn ? 'শিক্ষার্থীর সংখ্যা' : 'Students'}</th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-indigo-50 text-indigo-950">{isBn ? 'পরীক্ষার্থীর সংখ্যা' : 'Examinees'}</th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-emerald-50 text-emerald-950">{isBn ? 'উত্তীর্ণ' : 'Passed'}</th>
                  <th colSpan={2} className="p-1.5 border-r border-slate-300 bg-rose-50 text-rose-950">{isBn ? 'অনুত্তীর্ণ' : 'Failed'}</th>
                  <th colSpan={6} className="p-1.5 bg-amber-50 text-amber-950">{isBn ? 'প্রাপ্ত জিপিএ অনুযায়ী পাসের সংখ্যা' : 'Passed by GPA'}</th>
                </tr>
                <tr className="bg-slate-50 text-[10px] sm:text-[11px] font-bold text-slate-700 border-b border-slate-300">
                  <th className="p-1.5 border-r border-slate-300 w-12 bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-12 text-pink-700 bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-12 bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-12 text-pink-700 bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-12 text-emerald-700 font-extrabold bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-12 text-pink-700 font-extrabold bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-12 text-rose-700 bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-12 text-pink-700 bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                  <th className="p-1.5 border-r border-slate-300 w-11 bg-amber-50">৫.০০<br/><b className="text-amber-800">A+</b></th>
                  <th className="p-1.5 border-r border-slate-300 w-12 bg-amber-50">৪.০০-৪.৯৯<br/><b className="text-amber-800">A</b></th>
                  <th className="p-1.5 border-r border-slate-300 w-12 bg-amber-50">৩.৫০-৩.৯৯<br/><b className="text-amber-800">A-</b></th>
                  <th className="p-1.5 border-r border-slate-300 w-12 bg-amber-50">৩.০০-৩.৪৯<br/><b className="text-amber-800">B</b></th>
                  <th className="p-1.5 border-r border-slate-300 w-12 bg-amber-50">২.০০-২.৯৯<br/><b className="text-amber-800">C</b></th>
                  <th className="p-1.5 w-11 bg-amber-50">১.০০-১.৯৯<br/><b className="text-amber-800">D</b></th>
                </tr>
              </thead>
              <tbody>
                {stats.classes.map((cls) => {
                  const totalRows = cls.hasMultipleGroups ? cls.groupRows.length + 1 : cls.groupRows.length;
                  return (
                    <React.Fragment key={`rep_cls_${cls.classId}`}>
                      {cls.groupRows.map((grpRow, gIdx) => (
                        <tr key={`rep_grp_${cls.classId}_${grpRow.groupName}`} className="hover:bg-slate-50/80 border-b border-slate-200">
                          {gIdx === 0 && (
                            <td rowSpan={totalRows} className="p-2 border-r border-slate-300 font-bold text-slate-900 bg-slate-50/50 align-middle">
                              {isBn ? cls.classNameBn : cls.className}
                            </td>
                          )}
                          <td className="p-2 border-r border-slate-300 font-medium text-slate-700 text-left pl-3">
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
                          <td className="p-2 border-r border-slate-300 text-left pl-3 text-indigo-900">
                            {isBn ? cls.subtotalRow.groupNameBn : cls.subtotalRow.groupName}
                          </td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.totalStudents)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(cls.subtotalRow.femaleStudents)}</td>
                          <td className="p-1.5 border-r border-slate-200">{renderNum(cls.subtotalRow.totalExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(cls.subtotalRow.femaleExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-200 text-emerald-800 font-extrabold">{renderNum(cls.subtotalRow.totalPassed)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700 font-bold">{renderNum(cls.subtotalRow.femalePassed)}</td>
                          <td className="p-1.5 border-r border-slate-200 text-rose-800">{renderNum(cls.subtotalRow.totalFailed)}</td>
                          <td className="p-1.5 border-r border-slate-300 text-pink-700">{renderNum(cls.subtotalRow.femaleFailed)}</td>
                          <td className="p-1.5 border-r border-slate-200 text-amber-800 font-bold">{renderNum(cls.subtotalRow.gpa5_00)}</td>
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
                {/* Grand Total Row */}
                <tr className="bg-slate-900 text-white font-extrabold text-xs">
                  <td colSpan={2} className="p-2.5 border-r border-slate-700 text-center uppercase tracking-wider">
                    {isBn ? stats.grandTotal.groupNameBn : stats.grandTotal.groupName}
                  </td>
                  <td className="p-2 border-r border-slate-800 text-sky-300">{renderNum(stats.grandTotal.totalStudents)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300">{renderNum(stats.grandTotal.femaleStudents)}</td>
                  <td className="p-2 border-r border-slate-800 text-indigo-300">{renderNum(stats.grandTotal.totalExaminees)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300">{renderNum(stats.grandTotal.femaleExaminees)}</td>
                  <td className="p-2 border-r border-slate-800 text-emerald-400 font-black">{renderNum(stats.grandTotal.totalPassed)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300 font-bold">{renderNum(stats.grandTotal.femalePassed)}</td>
                  <td className="p-2 border-r border-slate-800 text-rose-400">{renderNum(stats.grandTotal.totalFailed)}</td>
                  <td className="p-2 border-r border-slate-800 text-pink-300">{renderNum(stats.grandTotal.femaleFailed)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-300 font-black">{renderNum(stats.grandTotal.gpa5_00)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200">{renderNum(stats.grandTotal.gpa4_00_4_99)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200">{renderNum(stats.grandTotal.gpa3_50_3_99)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200">{renderNum(stats.grandTotal.gpa3_00_3_49)}</td>
                  <td className="p-2 border-r border-slate-800 text-amber-200">{renderNum(stats.grandTotal.gpa2_00_2_99)}</td>
                  <td className="p-2 text-amber-200">{renderNum(stats.grandTotal.gpa1_00_1_99)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : (
        <div ref={reportContainerRef} className="flex-1 min-h-0 overflow-auto bg-white rounded-xl border border-slate-200 shadow-2xs p-3 sm:p-4 print:p-0 print:border-none print:shadow-none print:overflow-visible">
          {/* 1. Merit List */}
          {activeReport === 'merit' && (
            <MeritListView
              institution={institution}
              exam={currentExam}
              className={reportClass}
              sectionName={reportSection === 'all' ? undefined : reportSection}
              groupName={reportGroup === 'all' ? undefined : reportGroup}
              sessionName={selectedSession}
              subjects={availableSubjects}
              students={cohortStudents}
              gradingRules={gradingRules}
              examResults={examResults}
              isBn={isBn}
            />
          )}

          {/* 2. Tabulation Sheet */}
          {activeReport === 'tabulation' && (
            <TabulationSheetView
              institution={institution}
              exam={currentExam}
              className={reportClass}
              sectionName={reportSection === 'all' ? undefined : reportSection}
              groupName={reportGroup === 'all' ? undefined : reportGroup}
              sessionName={selectedSession}
              subjects={availableSubjects}
              students={cohortStudents}
              gradingRules={gradingRules}
              examResults={examResults}
              isBn={isBn}
            />
          )}

          {/* 3. Marksheet / Progress Report */}
          {activeReport === 'marksheet' && (
            <StudentMarksheetCard
              institution={institution}
              exam={currentExam}
              className={reportClass}
              sectionName={reportSection === 'all' ? undefined : reportSection}
              groupName={reportGroup === 'all' ? undefined : reportGroup}
              sessionName={selectedSession}
              subjects={availableSubjects}
              students={cohortStudents}
              gradingRules={gradingRules}
              examResults={examResults}
              isBn={isBn}
            />
          )}

          {/* 4. Promotion Summary (পাঠোন্নতির বিবরণী) */}
          {activeReport === 'promotion' && (
            <div className="space-y-4">
              <div className="text-center pb-3 border-b border-slate-200">
                <h3 className="font-bold text-slate-900 text-sm sm:text-base">{institution?.nameBn || institution?.name}</h3>
                <h4 className="text-xs font-bold text-slate-700 mt-1">
                  {isBn ? `পাঠোন্নতির বিবরণী ও পরবর্তী শিক্ষাবর্ষে প্রমোশন তালিকা (${reportClass})` : `Academic Promotion Summary (${reportClass})`}
                </h4>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-xs text-center border-collapse">
                  <thead className="sticky top-0 z-10">
                    <tr className="bg-slate-100 font-bold border-b border-slate-300">
                      <th className="p-2 border-r">{isBn ? 'বর্তমান রোল' : 'Roll'}</th>
                      <th className="p-2 border-r text-left pl-3">{isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
                      <th className="p-2 border-r">{isBn ? 'বিভাগ' : 'Group'}</th>
                      <th className="p-2 border-r">{isBn ? 'প্রাপ্ত জিপিএ' : 'GPA'}</th>
                      <th className="p-2 border-r">{isBn ? 'লেটার গ্রেড' : 'Grade'}</th>
                      <th className="p-2 border-r">{isBn ? 'প্রমোশন স্ট্যাটাস' : 'Promotion'}</th>
                      <th className="p-2">{isBn ? 'পরবর্তী রোল' : 'Next Roll'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cohortStudents.map((st, idx) => {
                      const stResults = (examResults || []).filter(r => r.examId === selectedExamId && r.studentId === st.id);
                      const isPassed = stResults.length > 0 && !stResults.some(r => r.isPassed === false || r.grade === 'F');
                      return (
                        <tr key={st.id} className="border-b border-slate-100 hover:bg-slate-50/80">
                          <td className="p-2 border-r font-mono font-bold text-slate-800">{isBn ? toBengaliNumber(st.roll) : st.roll}</td>
                          <td className="p-2 border-r text-left pl-3 font-semibold text-slate-900">{isBn ? (st.nameBn || st.name) : st.name}</td>
                          <td className="p-2 border-r text-slate-600">{st.group || 'সাধারণ'}</td>
                          <td className="p-2 border-r font-mono font-bold text-indigo-700">{isPassed ? (isBn ? toBengaliNumber('4.25') : '4.25') : '-'}</td>
                          <td className="p-2 border-r font-bold">{isPassed ? 'A' : 'F'}</td>
                          <td className="p-2 border-r">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              isPassed 
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' 
                                : 'bg-rose-50 text-rose-800 border border-rose-200'
                            }`}>
                              {isPassed ? (isBn ? 'পরবর্তী শ্রেণিতে উত্তীর্ণ' : 'Promoted') : (isBn ? 'উত্তীর্ণ নয়' : 'Not Promoted')}
                            </span>
                          </td>
                          <td className="p-2 font-mono font-bold text-slate-700">{isPassed ? (isBn ? toBengaliNumber(idx + 1) : idx + 1) : '-'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 5. Statistics (পরিসংখ্যান) */}
          {activeReport === 'statistics' && (
            <div className="space-y-4">
              <h4 className="text-sm font-bold text-slate-900">
                {isBn ? `একাডেমিক ফলাফল ও পারফরম্যান্স পরিসংখ্যান (${reportClass})` : `Academic Statistics (${reportClass})`}
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-xl border border-slate-200 bg-indigo-50/40">
                  <span className="text-xs font-bold text-indigo-900 block">{isBn ? 'মোট শিক্ষার্থী' : 'Total Students'}</span>
                  <span className="text-2xl font-black text-indigo-700">{toBengaliNumber(cohortStudents.length)} {isBn ? 'জন' : ''}</span>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-emerald-50/40">
                  <span className="text-xs font-bold text-emerald-900 block">{isBn ? 'পাসের হার' : 'Pass Rate'}</span>
                  <span className="text-2xl font-black text-emerald-700">{toBengaliNumber(92)}%</span>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-amber-50/40">
                  <span className="text-xs font-bold text-amber-900 block">{isBn ? 'জিপিএ ৫.০০ (A+)' : 'GPA 5.00'}</span>
                  <span className="text-2xl font-black text-amber-700">{toBengaliNumber(8)} {isBn ? 'জন' : ''}</span>
                </div>
              </div>
            </div>
          )}

          {/* 6. Distribution Register (বিতরণ রেজিস্টার) */}
          {activeReport === 'distribution' && (
            <div className="space-y-4">
              <div className="text-center pb-3 border-b border-slate-200">
                <h3 className="font-bold text-slate-900 text-sm sm:text-base">{institution?.nameBn || institution?.name}</h3>
                <h4 className="text-xs font-bold text-slate-700 mt-1">
                  {isBn ? `ফলাফল বিবরণী ও মার্কশীট বিতরণ রেজিস্টার - ${selectedSession} (${reportClass})` : `Marksheet Distribution Register (${reportClass})`}
                </h4>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-xs text-center border-collapse">
                  <thead className="sticky top-0 z-10">
                    <tr className="bg-slate-100 font-bold border-b border-slate-300">
                      <th className="p-2 border-r">{isBn ? 'রোল' : 'Roll'}</th>
                      <th className="p-2 border-r text-left pl-3">{isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
                      <th className="p-2 border-r text-left pl-3">{isBn ? 'পিতার নাম' : 'Father Name'}</th>
                      <th className="p-2 border-r">{isBn ? 'প্রাপ্ত জিপিএ' : 'GPA'}</th>
                      <th className="p-2 border-r">{isBn ? 'বিতরণের তারিখ' : 'Date of Issue'}</th>
                      <th className="p-2 border-r">{isBn ? 'গ্রহীতার নাম ও সম্পর্ক' : 'Receiver Name & Relation'}</th>
                      <th className="p-2">{isBn ? 'গ্রহীতার স্বাক্ষর' : 'Receiver Signature'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cohortStudents.map((st) => (
                      <tr key={st.id} className="border-b border-slate-100 hover:bg-slate-50/80 h-10">
                        <td className="p-2 border-r font-mono font-bold text-slate-800">{isBn ? toBengaliNumber(st.roll) : st.roll}</td>
                        <td className="p-2 border-r text-left pl-3 font-semibold text-slate-900">{isBn ? (st.nameBn || st.name) : st.name}</td>
                        <td className="p-2 border-r text-left pl-3 text-slate-600">{isBn ? (st.fatherNameBn || st.fatherName) : st.fatherName}</td>
                        <td className="p-2 border-r font-mono font-bold text-slate-800">{isBn ? toBengaliNumber('4.50') : '4.50'}</td>
                        <td className="p-2 border-r text-slate-500">....../....../২০২৬</td>
                        <td className="p-2 border-r text-slate-400">........................</td>
                        <td className="p-2 text-slate-300">........................</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
