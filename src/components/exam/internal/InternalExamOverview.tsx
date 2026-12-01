import React, { useMemo, useRef, useState } from 'react';
import { 
  Download,
  FileDown,
  RefreshCw,
  Sparkles, 
  CheckCircle2,
  Calendar,
  Layers,
  Award,
  Users,
  Building2,
  GraduationCap,
  TrendingUp,
  FileSpreadsheet
} from 'lucide-react';
import { useAppStore } from '../../../store/useAppStore';
import { calculateExamOverviewStatistics } from '../../../utils/examOverviewCalculations';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { downloadExamReportPDF } from '../../../utils/pdfGenerator';

interface InternalExamOverviewProps {
  selectedSession: string;
  setSelectedSession: (ses: string) => void;
  selectedExamId: string;
  setSelectedExamId: (examId: string) => void;
}

export const InternalExamOverview: React.FC<InternalExamOverviewProps> = ({
  selectedSession,
  setSelectedSession,
  selectedExamId,
  setSelectedExamId
}) => {
  const {
    language,
    institution,
    academicSessions,
    examTerms,
    academicClasses,
    academicGroups,
    academicSections,
    students,
    curriculumMappings,
    gradingRules,
    examResults,
    staff,
    examineeSelections
  } = useAppStore();

  const isBn = language === 'bn';
  const overviewRef = useRef<HTMLDivElement>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  // Filter exam terms matching session (or global)
  const sessionExams = useMemo(() => {
    const list = (examTerms || []).filter(e => !e.year || e.year === selectedSession);
    return list.length > 0 ? list : examTerms || [];
  }, [examTerms, selectedSession]);

  const currentExam = useMemo(() => {
    return sessionExams.find(e => e.id === selectedExamId) || sessionExams[0];
  }, [sessionExams, selectedExamId]);

  // Compute stats
  const stats = useMemo(() => {
    return calculateExamOverviewStatistics({
      selectedSession,
      selectedExamId: currentExam?.id || selectedExamId,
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
    selectedExamId,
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

  // Head Teacher / Principal for pad signature
  const headTeacher = useMemo(() => {
    return (staff || []).find(s => 
      s.designationId === 'des_head_teacher' || 
      (s.designation || '').toLowerCase().includes('head') ||
      (s.designationBn || '').includes('প্রধান')
    );
  }, [staff]);

  const handleDownloadOverview = async () => {
    if (!overviewRef.current || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const examTitle = (currentExam?.name || 'Exam').replace(/\s+/g, '_');
      const fileName = `Exam_Overview_${examTitle}_${selectedSession}.pdf`;
      await downloadExamReportPDF(overviewRef.current, fileName, {
        orientation: 'landscape',
        format: 'a4',
      });
    } catch (err) {
      console.error('Failed to download Exam Overview PDF:', err);
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const renderNum = (val: number) => {
    if (val === 0) return <span className="text-slate-300 print:text-slate-400">-</span>;
    return isBn ? toBengaliNumber(val) : val;
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden print:block print:h-auto print:overflow-visible">
      {/* 1. Compact Executive Metrics & Action Bar (Screen Only) */}
      <div className="shrink-0 bg-white px-3 py-2 rounded-xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-2 print:hidden">
        {/* 4 Compact Executive Metric Pills */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 flex-1 min-w-[280px]">
          <div className="bg-slate-50/80 px-2.5 py-1.5 rounded-lg border border-slate-200/80 flex items-center gap-2">
            <div className="w-7 h-7 rounded-md bg-sky-100/80 text-sky-600 flex items-center justify-center shrink-0">
              <Users className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-semibold text-slate-500 truncate">{isBn ? 'মোট শিক্ষার্থী' : 'Total Students'}</div>
              <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                {isBn ? toBengaliNumber(stats.totalEnrolled) : stats.totalEnrolled} {isBn ? 'জন' : ''}
              </div>
            </div>
          </div>

          <div className="bg-slate-50/80 px-2.5 py-1.5 rounded-lg border border-slate-200/80 flex items-center gap-2">
            <div className="w-7 h-7 rounded-md bg-indigo-100/80 text-indigo-600 flex items-center justify-center shrink-0">
              <GraduationCap className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-semibold text-slate-500 truncate">{isBn ? 'পরীক্ষার্থী' : 'Examinees'}</div>
              <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                {isBn ? toBengaliNumber(stats.totalExaminees) : stats.totalExaminees} {isBn ? 'জন' : ''}
              </div>
            </div>
          </div>

          <div className="bg-slate-50/80 px-2.5 py-1.5 rounded-lg border border-slate-200/80 flex items-center gap-2">
            <div className="w-7 h-7 rounded-md bg-emerald-100/80 text-emerald-600 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-semibold text-slate-500 truncate">{isBn ? 'উত্তীর্ণ ও পাসের হার' : 'Passed & Rate'}</div>
              <div className="text-xs sm:text-sm font-bold text-emerald-700 truncate">
                {isBn ? toBengaliNumber(stats.totalPassed) : stats.totalPassed} ({isBn ? toBengaliNumber(stats.overallPassRate) : stats.overallPassRate}%)
              </div>
            </div>
          </div>

          <div className="bg-slate-50/80 px-2.5 py-1.5 rounded-lg border border-slate-200/80 flex items-center gap-2">
            <div className="w-7 h-7 rounded-md bg-amber-100/80 text-amber-600 flex items-center justify-center shrink-0">
              <Award className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-semibold text-slate-500 truncate">{isBn ? 'জিপিএ ৫.০০ (A+)' : 'GPA 5.00'}</div>
              <div className="text-xs sm:text-sm font-bold text-amber-600 truncate">
                {isBn ? toBengaliNumber(stats.grandTotal.gpa5_00) : stats.grandTotal.gpa5_00} {isBn ? 'জন' : ''}
              </div>
            </div>
          </div>
        </div>

        {/* Action: Download Overview PDF */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleDownloadOverview}
            disabled={isDownloadingPdf}
            type="button"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-bold shadow-2xs transition-colors cursor-pointer"
          >
            {isDownloadingPdf ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>{isBn ? 'পিডিএফ তৈরি হচ্ছে...' : 'Generating PDF...'}</span>
              </>
            ) : (
              <>
                <FileDown className="w-3.5 h-3.5" />
                <span>{isBn ? 'ডাউনলোড ওভারভিউ (PDF)' : 'Download Overview (PDF)'}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 2. Master Statistical Sheet (Internal Scroll Panel on Screen, Full Letterhead on PDF) */}
      <div ref={overviewRef} className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden print:p-0 print:border-none print:shadow-none print:block print:overflow-visible">
        {/* Printable Official Institution Letterhead Pad */}
        <div className="hidden print:block text-center pb-3 border-b-2 border-slate-800 mb-3">
          <div className="flex items-center justify-center gap-3 mb-1">
            {(institution?.logoUrl || institution?.logo) && (
              <img 
                src={institution.logoUrl || institution.logo} 
                alt="Logo" 
                className="w-12 h-12 object-contain"
              />
            )}
            <div>
              <h1 className="text-lg font-bold text-slate-900 tracking-tight leading-tight">
                {institution?.nameBn || institution?.name}
              </h1>
              {institution?.name && institution?.nameBn && (
                <p className="text-[10px] font-medium text-slate-600 uppercase tracking-wider">
                  {institution.name}
                </p>
              )}
            </div>
          </div>

          <p className="text-[10px] text-slate-600 leading-tight">
            {institution?.addressBn || institution?.address || ''}
            {institution?.mobile ? ` • মোবাইল: ${institution.mobile}` : ''}
          </p>

          <div className="flex items-center justify-center gap-3 text-[10px] text-slate-800 font-bold mt-1">
            <span>ইআইআইএন (EIIN): {isBn ? toBengaliNumber(institution?.eiin || '১১০৮৯৮') : (institution?.eiin || '110898')}</span>
            <span>•</span>
            <span>শিক্ষা বোর্ড: {institution?.board || 'ঢাকা'}</span>
            <span>•</span>
            <span>শিক্ষাবর্ষ: {isBn ? toBengaliNumber(selectedSession) : selectedSession}</span>
          </div>

          <div className="inline-block mt-1.5 px-3 py-0.5 bg-slate-100 rounded-full border border-slate-400 text-[11px] font-bold text-slate-900">
            {isBn ? (currentExam?.nameBn || currentExam?.name || 'বার্ষিক পরীক্ষা') : (currentExam?.name || 'Annual Exam')} — {isBn ? 'ফলাফল ও অংশগ্রহণ পরিসংখ্যান ওভারভিউ' : 'Result & Participation Overview'}
          </div>
        </div>

        {/* Compact Screen Table Header Bar */}
        <div className="shrink-0 px-3 py-2 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2">
            <h3 className="text-xs sm:text-sm font-bold text-slate-900 tracking-tight">
              {isBn ? 'সর্বশেষ পরীক্ষা ওভারভিউ' : 'Exam Overview'}
            </h3>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
              {isBn ? (currentExam?.nameBn || currentExam?.name) : currentExam?.name}
            </span>
          </div>
          <p className="text-[11px] text-slate-500">
            {isBn 
              ? `শ্রেণি ও বিভাগভিত্তিক শিক্ষার্থী, পরীক্ষার্থী, উত্তীর্ণ ও জিপিএ পরিসংখ্যান বিবরণী [${toBengaliNumber(selectedSession)}]` 
              : `Class & Group-wise Students, Examinees, Passed and GPA Breakdown [${selectedSession}]`}
          </p>
        </div>

        {/* Internal Scrollable Master Statistical Table */}
        <div className="flex-1 min-h-0 overflow-auto print:overflow-visible print:border print:border-slate-800">
          <table className="w-full text-xs border-collapse text-center print:text-[9pt] print:leading-tight">
            <thead className="sticky top-0 z-10 shadow-2xs print:static print:shadow-none">
              {/* Row 1 Header */}
              <tr className="bg-slate-100 text-slate-900 font-bold border-b border-slate-300 print:bg-slate-200 print:border-slate-800 text-[11px] print:text-[9pt]">
                <th rowSpan={2} className="p-2 border-r border-slate-300 print:border-slate-800 min-w-[70px] bg-slate-100">
                  {isBn ? 'শ্রেণি' : 'Class'}
                </th>
                <th rowSpan={2} className="p-2 border-r border-slate-300 print:border-slate-800 min-w-[80px] bg-slate-100">
                  {isBn ? 'বিভাগ' : 'Group'}
                </th>
                <th colSpan={2} className="p-1.5 border-r border-slate-300 print:border-slate-800 bg-sky-50 text-sky-950 print:bg-slate-100">
                  {isBn ? 'শিক্ষার্থী সংখ্যা' : 'Enrolled'}
                </th>
                <th colSpan={2} className="p-1.5 border-r border-slate-300 print:border-slate-800 bg-indigo-50 text-indigo-950 print:bg-slate-100">
                  {isBn ? 'পরীক্ষার্থী সংখ্যা' : 'Examinees'}
                </th>
                <th colSpan={2} className="p-1.5 border-r border-slate-300 print:border-slate-800 bg-emerald-50 text-emerald-950 print:bg-slate-100">
                  {isBn ? 'উত্তীর্ণ' : 'Passed'}
                </th>
                <th colSpan={2} className="p-1.5 border-r border-slate-300 print:border-slate-800 bg-rose-50 text-rose-950 print:bg-slate-100">
                  {isBn ? 'অনুত্তীর্ণ' : 'Failed'}
                </th>
                <th colSpan={6} className="p-1.5 bg-amber-50 text-amber-950 print:bg-slate-100">
                  {isBn ? 'প্রাপ্ত জিপিএ অনুযায়ী পাসের সংখ্যা' : 'GPA Breakdown'}
                </th>
              </tr>

              {/* Row 2 Sub-Header */}
              <tr className="bg-slate-50 text-[10px] sm:text-[11px] font-bold text-slate-700 border-b border-slate-300 print:border-slate-800 print:text-[8pt]">
                {/* Enrolled */}
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 text-pink-700 bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                {/* Examinees */}
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 text-pink-700 bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                {/* Passed */}
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 text-emerald-700 font-extrabold bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 text-pink-700 font-extrabold bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                {/* Failed */}
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 text-rose-700 bg-slate-50">{isBn ? 'মোট' : 'Total'}</th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 text-pink-700 bg-slate-50">{isBn ? 'ছাত্রী' : 'Girl'}</th>
                {/* GPA Brackets */}
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 bg-amber-50">
                  <div className="font-mono text-[9px]">৫.০০</div>
                  <div className="text-[8px] text-amber-800 font-bold">A+</div>
                </th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 bg-amber-50">
                  <div className="font-mono text-[8px]">৪.০০-৪.৯৯</div>
                  <div className="text-[8px] text-amber-800 font-bold">A</div>
                </th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 bg-amber-50">
                  <div className="font-mono text-[8px]">৩.৫০-৩.৯৯</div>
                  <div className="text-[8px] text-amber-800 font-bold">A-</div>
                </th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 bg-amber-50">
                  <div className="font-mono text-[8px]">৩.০০-৩.৪৯</div>
                  <div className="text-[8px] text-amber-800 font-bold">B</div>
                </th>
                <th className="p-1.5 border-r border-slate-300 print:border-slate-800 w-11 bg-amber-50">
                  <div className="font-mono text-[8px]">২.০০-২.৯৯</div>
                  <div className="text-[8px] text-amber-800 font-bold">C</div>
                </th>
                <th className="p-1.5 w-11 bg-amber-50">
                  <div className="font-mono text-[8px]">১.০০-১.৯৯</div>
                  <div className="text-[8px] text-amber-800 font-bold">D</div>
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-200 print:divide-slate-700">
              {stats.classes.length === 0 ? (
                <tr>
                  <td colSpan={16} className="p-6 text-center text-slate-400">
                    {isBn ? 'কোনো শ্রেণি বা শিক্ষার্থীর ডাটা পাওয়া যায়নি' : 'No data available'}
                  </td>
                </tr>
              ) : (
                stats.classes.map((clsStat) => {
                  return (
                    <React.Fragment key={clsStat.classId}>
                      {clsStat.groupRows.map((grpRow, gIdx) => (
                        <tr 
                          key={`${clsStat.classId}_${grpRow.groupId || gIdx}`}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          {gIdx === 0 && (
                            <td 
                              rowSpan={clsStat.groupRows.length + (clsStat.subtotalRow ? 1 : 0)} 
                              className="p-1.5 border-r border-slate-300 print:border-slate-800 font-bold text-slate-900 bg-white align-middle"
                            >
                              {isBn ? clsStat.classNameBn : clsStat.className}
                            </td>
                          )}
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 font-medium text-slate-700 text-left pl-3">
                            {isBn ? grpRow.groupNameBn : grpRow.groupName}
                          </td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 font-semibold">{renderNum(grpRow.totalStudents)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-700">{renderNum(grpRow.femaleStudents)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 font-semibold">{renderNum(grpRow.totalExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-700">{renderNum(grpRow.femaleExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-emerald-700 font-bold">{renderNum(grpRow.totalPassed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-700 font-bold">{renderNum(grpRow.femalePassed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-rose-700 font-medium">{renderNum(grpRow.totalFailed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-700">{renderNum(grpRow.femaleFailed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 font-bold text-amber-700 bg-amber-50/20">{renderNum(grpRow.gpa5_00)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(grpRow.gpa4_00_4_99)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(grpRow.gpa3_50_3_99)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(grpRow.gpa3_00_3_49)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(grpRow.gpa2_00_2_99)}</td>
                          <td className="p-1.5">{renderNum(grpRow.gpa1_00_1_99)}</td>
                        </tr>
                      ))}

                      {/* Subtotal Row (উপমোট) */}
                      {clsStat.subtotalRow && (
                        <tr className="bg-slate-100/90 font-bold text-slate-900 border-b-2 border-slate-300 print:border-slate-800">
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-center font-bold text-indigo-900">
                            {isBn ? clsStat.subtotalRow.groupNameBn : clsStat.subtotalRow.groupName}
                          </td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(clsStat.subtotalRow.totalStudents)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-800">{renderNum(clsStat.subtotalRow.femaleStudents)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(clsStat.subtotalRow.totalExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-800">{renderNum(clsStat.subtotalRow.femaleExaminees)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-emerald-800 font-extrabold">{renderNum(clsStat.subtotalRow.totalPassed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-800 font-extrabold">{renderNum(clsStat.subtotalRow.femalePassed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-rose-800 font-bold">{renderNum(clsStat.subtotalRow.totalFailed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 text-pink-800">{renderNum(clsStat.subtotalRow.femaleFailed)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800 font-extrabold text-amber-800 bg-amber-100/40">{renderNum(clsStat.subtotalRow.gpa5_00)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(clsStat.subtotalRow.gpa4_00_4_99)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(clsStat.subtotalRow.gpa3_50_3_99)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(clsStat.subtotalRow.gpa3_00_3_49)}</td>
                          <td className="p-1.5 border-r border-slate-300 print:border-slate-800">{renderNum(clsStat.subtotalRow.gpa2_00_2_99)}</td>
                          <td className="p-1.5">{renderNum(clsStat.subtotalRow.gpa1_00_1_99)}</td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>

            {/* Sticky Grand Total Footer (সর্বমোট) */}
            <tfoot className="sticky bottom-0 z-10 print:static">
              <tr className="bg-slate-900 text-white font-extrabold text-xs print:bg-slate-200 print:text-slate-900 print:border-t-2 print:border-slate-900">
                <td colSpan={2} className="p-2 border-r border-slate-700 print:border-slate-800 text-center uppercase tracking-wider">
                  {isBn ? stats.grandTotal.groupNameBn : stats.grandTotal.groupName}
                </td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-sky-300 print:text-slate-900 font-bold">{renderNum(stats.grandTotal.totalStudents)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-pink-300 print:text-slate-900">{renderNum(stats.grandTotal.femaleStudents)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-indigo-300 print:text-slate-900 font-bold">{renderNum(stats.grandTotal.totalExaminees)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-pink-300 print:text-slate-900">{renderNum(stats.grandTotal.femaleExaminees)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-emerald-400 print:text-emerald-800 font-black">{renderNum(stats.grandTotal.totalPassed)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-pink-300 print:text-slate-900 font-bold">{renderNum(stats.grandTotal.femalePassed)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-rose-400 print:text-rose-800">{renderNum(stats.grandTotal.totalFailed)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-pink-300 print:text-slate-900">{renderNum(stats.grandTotal.femaleFailed)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-amber-300 print:text-amber-800 font-black">{renderNum(stats.grandTotal.gpa5_00)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa4_00_4_99)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa3_50_3_99)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa3_00_3_49)}</td>
                <td className="p-2 border-r border-slate-800 print:border-slate-800 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa2_00_2_99)}</td>
                <td className="p-2 text-amber-200 print:text-slate-900">{renderNum(stats.grandTotal.gpa1_00_1_99)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Printable Official Signature Footer */}
        <div className="hidden print:flex justify-between items-end pt-12 text-[10px] text-slate-800">
          <div className="text-center">
            <div className="w-40 border-t border-slate-500 pt-1 font-bold">
              {isBn ? 'সদস্য-সচিব / পরীক্ষা আহ্বায়ক' : 'Exam Convener'}
            </div>
            <div className="text-[9px] text-slate-500">পরীক্ষা পরিচালনা কমিটি</div>
          </div>

          <div className="text-center">
            <div className="w-36 border border-dashed border-slate-300 p-2 text-[8px] text-slate-400 mb-2">
              প্রতিষ্ঠানের সীলমোহর
            </div>
          </div>

          <div className="text-center">
            <div className="w-44 border-t border-slate-500 pt-1 font-bold">
              {headTeacher?.nameBn || headTeacher?.name || (isBn ? 'প্রধান শিক্ষক / অধ্যক্ষ' : 'Headmaster / Principal')}
            </div>
            <div className="text-[9px] text-slate-500">
              {institution?.nameBn || institution?.name}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default InternalExamOverview;
