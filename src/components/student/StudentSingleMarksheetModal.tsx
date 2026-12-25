import React from 'react';
import { X, Printer, CheckCircle2, XCircle, TrendingUp } from 'lucide-react';
import {
  AcademicClass,
  AcademicGroup,
  AcademicSection,
  AcademicSession,
  ExamResult,
  ExamTerm,
  GradingRule,
  Institution,
  MasterLookupItem,
  Student,
} from '../../types';
import { calculateStudentExamSummary } from '../../utils/examCalculations';
import { findClass, findGroup, findSection, findSession } from '../../utils/academicRelations';
import { toBengaliNumber } from '../../utils/bengaliUtils';

interface StudentSingleMarksheetModalProps {
  isOpen: boolean;
  onClose: () => void;
  student: Student;
  institution: Institution;
  selectedExam: ExamTerm;
  allStudentExamIds: string[];
  examTerms: ExamTerm[];
  mappedSubjects: any[];
  examResults: ExamResult[];
  gradingRules: GradingRule[];
  academicClasses: AcademicClass[];
  academicGroups: AcademicGroup[];
  academicSections: AcademicSection[];
  academicSessions: AcademicSession[];
  masterReligions: MasterLookupItem[];
  isBn: boolean;
}

/**
 * Clean, single-student official Marksheet & Progress Report modal for Student Profile.
 * Deliberately omits the multi-student Result Statement Studio (`StudentMarksheetCard` studio toolbar).
 */
export const StudentSingleMarksheetModal: React.FC<StudentSingleMarksheetModalProps> = ({
  isOpen,
  onClose,
  student,
  institution,
  selectedExam,
  allStudentExamIds,
  examTerms,
  mappedSubjects,
  examResults,
  gradingRules,
  academicClasses,
  academicGroups,
  academicSections,
  academicSessions,
  masterReligions,
  isBn,
}) => {
  if (!isOpen) return null;

  const fmt = (v: string | number | undefined | null) => {
    if (v === undefined || v === null || v === '') return '—';
    return isBn ? toBengaliNumber(String(v)) : String(v);
  };

  const clsObj = findClass(student.classId || student.class, academicClasses);
  const grpObj = findGroup(student.groupId || student.group, academicGroups);
  const secObj = findSection(student.sectionId || student.section, academicSections);
  const sessObj = findSession(student.sessionId || student.session, academicSessions);

  const classLabel = isBn ? clsObj?.nameBn || student.class || '—' : clsObj?.name || student.class || '—';
  const groupLabel = isBn ? grpObj?.nameBn || student.group || '—' : grpObj?.name || student.group || '—';
  const sectionLabel = isBn ? secObj?.nameBn || student.section || '—' : secObj?.name || student.section || '—';
  const sessionLabel = isBn
    ? sessObj?.nameBn || (student.session ? toBengaliNumber(student.session) : '—')
    : sessObj?.name || student.session || '—';

  const summary = calculateStudentExamSummary(
    student.id,
    mappedSubjects,
    examResults,
    selectedExam.id,
    gradingRules,
    student,
    masterReligions,
    academicGroups
  );

  // Build multi-exam progress comparison across all exams recorded for this student
  const progressRows = allStudentExamIds.map((exId) => {
    const term = (examTerms || []).find((t) => t.id === exId);
    const exSummary = calculateStudentExamSummary(
      student.id,
      mappedSubjects,
      examResults,
      exId,
      gradingRules,
      student,
      masterReligions,
      academicGroups
    );
    return {
      id: exId,
      title: isBn ? term?.nameBn || term?.name || exId : term?.name || exId,
      year: term?.year || student.year || '',
      totalObtained: exSummary.totalObtained,
      gpa: exSummary.gpa,
      grade: exSummary.grade,
      isPassed: exSummary.isPassed,
      enteredCount: exSummary.subjectReports.filter((r) => r.hasMarks).length,
    };
  });

  return (
    <div className="fixed inset-0 z-60 flex items-center justify-center p-2 sm:p-4 bg-slate-900/65 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[94vh] flex flex-col border border-slate-200 overflow-hidden">
        {/* Top Action Bar (hidden on print) */}
        <div className="no-print flex items-center justify-between px-4 sm:px-5 py-3 border-b border-slate-200 bg-slate-50 shrink-0">
          <div>
            <h3 className="font-bold text-slate-900 text-sm sm:text-base">
              {isBn ? 'শিক্ষার্থীর মার্কশীট ও অগ্রগতি প্রতিবেদন' : 'Student Marksheet & Progress Report'}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isBn ? (student.nameBn || student.name) : (student.name || student.nameBn)} •{' '}
              {isBn ? 'রোল:' : 'Roll:'} {fmt(student.roll)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{isBn ? 'প্রিন্ট করুন' : 'Print'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 hover:bg-slate-200 rounded-lg transition-colors text-slate-500 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Printable Official Document Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-7 space-y-6 bg-white">
          {/* Official Institution Header */}
          <div className="text-center border-b-2 border-slate-800 pb-4">
            {(institution.logoUrl || institution.logo) && (
              <img
                src={institution.logoUrl || institution.logo}
                alt="Logo"
                className="w-12 h-12 mx-auto mb-1.5 object-contain"
              />
            )}
            <h1 className="text-lg sm:text-xl font-black text-slate-900 font-serif">
              {isBn ? institution.nameBn || institution.name : institution.name || institution.nameBn}
            </h1>
            <p className="text-xs text-slate-600">
              {isBn ? institution.addressBn || institution.address : institution.address || institution.addressBn}
              {institution.eiin ? ` • EIIN: ${fmt(institution.eiin)}` : ''}
            </p>
            <div className="mt-2.5 inline-block px-4 py-1 rounded-full bg-slate-900 text-white text-xs font-bold">
              {isBn
                ? `${selectedExam.nameBn || selectedExam.name} — নম্বরপত্র (Marksheet)`
                : `${selectedExam.name} — Academic Marksheet`}
            </div>
          </div>

          {/* Student Identity Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
            <div>
              <span className="text-slate-500 block">{isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</span>
              <strong className="text-slate-900">
                {isBn ? student.nameBn || '—' : student.name || '—'}
              </strong>
            </div>
            <div>
              <span className="text-slate-500 block">{isBn ? 'আইডি ও রোল' : 'ID & Roll'}</span>
              <strong className="text-slate-900 font-mono">
                {fmt(student.studentId)} / {fmt(student.roll)}
              </strong>
            </div>
            <div>
              <span className="text-slate-500 block">{isBn ? 'শ্রেণি ও শাখা' : 'Class & Section'}</span>
              <strong className="text-slate-900">
                {classLabel} ({sectionLabel})
              </strong>
            </div>
            <div>
              <span className="text-slate-500 block">{isBn ? 'বিভাগ ও সেশন' : 'Group & Session'}</span>
              <strong className="text-slate-900">
                {groupLabel} • {sessionLabel}
              </strong>
            </div>
          </div>

          {/* Subject-Wise Marks Table */}
          <div className="border border-slate-300 rounded-xl overflow-hidden">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-100 text-slate-800 font-bold border-b border-slate-300">
                <tr>
                  <th className="py-2.5 px-3 border-r border-slate-200">{isBn ? 'কোড' : 'Code'}</th>
                  <th className="py-2.5 px-3 border-r border-slate-200">{isBn ? 'বিষয়ের নাম' : 'Subject'}</th>
                  <th className="py-2.5 px-2 text-center border-r border-slate-200">{isBn ? 'সৃজনশীল' : 'CQ'}</th>
                  <th className="py-2.5 px-2 text-center border-r border-slate-200">{isBn ? 'এমসিকিউ' : 'MCQ'}</th>
                  <th className="py-2.5 px-2 text-center border-r border-slate-200">{isBn ? 'ব্যবহারিক/CA' : 'Prac/CA'}</th>
                  <th className="py-2.5 px-2.5 text-center border-r border-slate-200">{isBn ? 'মোট' : 'Total'}</th>
                  <th className="py-2.5 px-2.5 text-center border-r border-slate-200">{isBn ? 'গ্রেড' : 'Grade'}</th>
                  <th className="py-2.5 px-2.5 text-center">{isBn ? 'জিপি' : 'GP'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {summary.subjectReports.map((sr) => {
                  const cq = sr.scores?.cq;
                  const mcq = sr.scores?.mcq;
                  const prac = sr.scores?.practical ?? sr.scores?.continuous;
                  const subTitle = isBn ? sr.subject.nameBn || sr.subject.name : sr.subject.name || sr.subject.nameBn;

                  return (
                    <tr key={sr.subject.id} className="hover:bg-slate-50/70">
                      <td className="py-2 px-3 font-mono font-semibold text-slate-700 border-r border-slate-200">
                        {fmt(sr.subject.code)}
                      </td>
                      <td className="py-2 px-3 font-medium text-slate-900 border-r border-slate-200">
                        {subTitle}
                        {sr.subject.isOptional && (
                          <span className="ml-1.5 text-[10px] font-bold text-purple-700">
                            ({isBn ? '৪র্থ বিষয়' : '4th'})
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-center font-mono border-r border-slate-200">
                        {sr.hasMarks ? fmt(cq) : '—'}
                      </td>
                      <td className="py-2 px-2 text-center font-mono border-r border-slate-200">
                        {sr.hasMarks ? fmt(mcq) : '—'}
                      </td>
                      <td className="py-2 px-2 text-center font-mono border-r border-slate-200">
                        {sr.hasMarks ? fmt(prac) : '—'}
                      </td>
                      <td className="py-2 px-2.5 text-center font-mono font-bold text-slate-900 border-r border-slate-200">
                        {sr.hasMarks ? fmt(sr.evaluation.total) : '—'}
                      </td>
                      <td
                        className={`py-2 px-2.5 text-center font-bold border-r border-slate-200 ${
                          sr.hasMarks && !sr.evaluation.isPassed ? 'text-rose-600' : 'text-indigo-700'
                        }`}
                      >
                        {sr.hasMarks ? sr.evaluation.grade : '—'}
                      </td>
                      <td className="py-2 px-2.5 text-center font-mono font-semibold">
                        {sr.hasMarks ? fmt(sr.evaluation.gpa.toFixed(2)) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-900 text-white font-bold text-xs">
                <tr>
                  <td colSpan={5} className="py-2.5 px-3 text-right">
                    {isBn ? 'সর্বমোট প্রাপ্ত নম্বর ও চূড়ান্ত ফলাফল:' : 'Grand Total & Final Result:'}
                  </td>
                  <td className="py-2.5 px-2.5 text-center font-mono">{fmt(summary.totalObtained)}</td>
                  <td className="py-2.5 px-2.5 text-center">{summary.grade}</td>
                  <td className="py-2.5 px-2.5 text-center font-mono">{fmt(summary.gpa.toFixed(2))}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Result Status Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50 text-xs">
            <div className="flex items-center gap-2">
              {summary.isPassed ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 font-bold">
                  <CheckCircle2 className="w-4 h-4" />
                  {isBn ? 'চূড়ান্ত ফলাফল: উত্তীর্ণ' : 'Final Status: Passed'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-100 text-rose-800 font-bold">
                  <XCircle className="w-4 h-4" />
                  {isBn
                    ? `অকৃতকার্য (${fmt(summary.failedSubjectCount)} টি বিষয়)`
                    : `Failed (${summary.failedSubjectCount} subject)`}
                </span>
              )}
            </div>
            <div className="font-semibold text-slate-700">
              GPA: <strong className="font-mono text-slate-900">{fmt(summary.gpa.toFixed(2))}</strong> ({summary.grade})
            </div>
          </div>

          {/* Academic Progress Report Across All Recorded Exams */}
          {progressRows.length > 0 && (
            <div className="space-y-2.5 pt-2">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-indigo-600" />
                <span>{isBn ? 'ধারাবাহিক অগ্রগতি প্রতিবেদন (Progress Report)' : ' Term-Wise Progress Report'}</span>
              </h4>
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">{isBn ? 'পরীক্ষার নাম' : 'Examination'}</th>
                      <th className="py-2 px-3 text-center">{isBn ? 'মূল্যায়িত বিষয়' : 'Subjects'}</th>
                      <th className="py-2 px-3 text-center">{isBn ? 'প্রাপ্ত মোট নম্বর' : 'Total Marks'}</th>
                      <th className="py-2 px-3 text-center">{isBn ? 'জিপিএ (গ্রেড)' : 'GPA (Grade)'}</th>
                      <th className="py-2 px-3 text-center">{isBn ? 'অবস্থা' : 'Status'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {progressRows.map((pr) => (
                      <tr
                        key={pr.id}
                        className={pr.id === selectedExam.id ? 'bg-indigo-50/50 font-semibold' : ''}
                      >
                        <td className="py-2 px-3 text-slate-800">
                          {pr.title} {pr.year ? `(${fmt(pr.year)})` : ''}
                        </td>
                        <td className="py-2 px-3 text-center font-mono">{fmt(pr.enteredCount)}</td>
                        <td className="py-2 px-3 text-center font-mono font-bold">{fmt(pr.totalObtained)}</td>
                        <td className="py-2 px-3 text-center font-mono">
                          {fmt(pr.gpa.toFixed(2))} ({pr.grade})
                        </td>
                        <td className="py-2 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              pr.isPassed
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {pr.isPassed ? (isBn ? 'উত্তীর্ণ' : 'Passed') : (isBn ? 'অকৃতকার্য' : 'Failed')}
                          </span>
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
  );
};
