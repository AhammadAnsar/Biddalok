import React, { useState } from 'react';
import { BookOpen, Building2, GraduationCap, Printer } from 'lucide-react';
import type {
  AcademicClass,
  AcademicSection,
  AcademicSession,
  AttendanceStudioSettings,
  Institution,
  StaffMember,
  Student,
} from '../../../types';
import {
  buildMonthlyRegisterReport,
  getHolidays,
} from '../../../services/attendance/attendanceStudioService';
import {
  printStaffAttendanceBook,
  printStudentAnnualAttendanceBook,
  printStudentHajiraKhata,
  type BookFillMode,
  type BookPaperSize,
  type StaffRegisterCategory,
} from '../../../services/attendance/attendanceBookPrintService';
import { canonicalDb as db } from '../../../db/canonicalClient';
import type { StaffAttendanceRecord } from '../../../types/staffHr';
import { toast } from '../../../utils/toast';

interface AttendanceBookStudioPanelProps {
  isBn: boolean;
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  sections: AcademicSection[];
  sessions: AcademicSession[];
  settings: AttendanceStudioSettings;
}

export const AttendanceBookStudioPanel: React.FC<AttendanceBookStudioPanelProps> = ({
  isBn,
  institution,
  students,
  staff,
  classes,
  sections,
  sessions,
  settings,
}) => {
  const [bookType, setBookType] = useState<'student_khata' | 'staff_book'>('student_khata');
  const [studentBookScope, setStudentBookScope] = useState<'monthly' | 'annual'>('monthly');
  const [studentBookYear, setStudentBookYear] = useState(() => new Date().getFullYear());
  const [yearMonth, setYearMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [staffBookYear, setStaffBookYear] = useState(() => new Date().getFullYear());
  const [staffMonthScope, setStaffMonthScope] = useState<'single' | 'full_year'>('single');
  const [staffSingleMonth, setStaffSingleMonth] = useState(() => new Date().getMonth() + 1);
  const [staffCategory, setStaffCategory] = useState<StaffRegisterCategory>('all');
  const [classId, setClassId] = useState<string>(classes[0]?.id || 'all');
  const [sectionId, setSectionId] = useState<string>('all');
  const [academicSessionId, setAcademicSessionId] = useState<string>('all');
  const [fillMode, setFillMode] = useState<BookFillMode>('filled');
  const [blankRows, setBlankRows] = useState<number>(35);
  const [studentPaper, setStudentPaper] = useState<BookPaperSize>('A4');
  const [staffPaper, setStaffPaper] = useState<'A3' | 'A4'>('A3');
  const [includeCover, setIncludeCover] = useState(true);
  const [includeHolidayPage, setIncludeHolidayPage] = useState(true);
  const [busy, setBusy] = useState(false);

  const handlePrintStudentKhata = async () => {
    setBusy(true);
    try {
      const holidays = await getHolidays();
      const classObj = classes.find((c) => c.id === classId) || null;
      const sectionObj = sections.find((s) => s.id === sectionId) || null;

      if (studentBookScope === 'annual') {
        const monthlyRowsByMonth: Record<number, Awaited<ReturnType<typeof buildMonthlyRegisterReport>>['rows']> = {};
        if (fillMode !== 'fully_blank') {
          for (let m = 1; m <= 12; m += 1) {
            const ym = `${studentBookYear}-${String(m).padStart(2, '0')}`;
            const res = await buildMonthlyRegisterReport({
              personType: 'student',
              yearMonth: ym,
              students,
              staff,
              classId,
              sectionId,
              academicSessionId,
            });
            monthlyRowsByMonth[m] = res.rows;
          }
        }

        printStudentAnnualAttendanceBook({
          institution,
          isBn,
          year: studentBookYear,
          classObj,
          sectionObj,
          monthlyRowsByMonth,
          holidays,
          weeklyHolidays: settings.weeklyHolidays,
          fillMode,
          blankRowCount: blankRows,
          paperSize: studentPaper,
          includeCover,
          includeHolidayPage,
        });
        return;
      }

      let rows: Awaited<ReturnType<typeof buildMonthlyRegisterReport>>['rows'] = [];
      if (fillMode !== 'fully_blank') {
        const res = await buildMonthlyRegisterReport({
          personType: 'student',
          yearMonth,
          students,
          staff,
          classId,
          sectionId,
          academicSessionId,
        });
        rows = res.rows;
      }

      printStudentHajiraKhata({
        institution,
        isBn,
        yearMonth,
        classObj,
        sectionObj,
        rows,
        holidays,
        weeklyHolidays: settings.weeklyHolidays,
        fillMode,
        blankRowCount: blankRows,
        paperSize: studentPaper,
      });
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'হাজিরা বহি প্রিন্ট করা যায়নি' : 'Failed to print Attendance Book'));
    } finally {
      setBusy(false);
    }
  };

  const handlePrintStaffBook = async () => {
    setBusy(true);
    try {
      const holidays = await getHolidays();
      const months =
        staffMonthScope === 'full_year'
          ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
          : [staffSingleMonth];

      const activeStaff = staff.filter((s) => !s.status || s.status === 'active' || s.status === 'on_leave');
      const recordsByStaffDate = new Map<string, string>();

      if (fillMode === 'filled') {
        const startDate = `${staffBookYear}-${String(months[0]).padStart(2, '0')}-01`;
        const lastMonth = months[months.length - 1];
        const lastDay = new Date(staffBookYear, lastMonth, 0).getDate();
        const endDate = `${staffBookYear}-${String(lastMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        const raw = (await db.staffAttendance
          .where('date')
          .between(startDate, endDate, true, true)
          .toArray()) as StaffAttendanceRecord[];

        for (const r of raw) {
          if (!r.staffId || !r.date) continue;
          const code =
            r.status === 'present'
              ? 'P'
              : r.status === 'late'
              ? 'L'
              : r.status === 'absent'
              ? 'A'
              : r.status === 'leave'
              ? 'LV'
              : r.status === 'half_day'
              ? 'HD'
              : '';
          recordsByStaffDate.set(`${r.staffId}|${r.date}`, code);
        }
      }

      printStaffAttendanceBook({
        institution,
        isBn,
        year: staffBookYear,
        months,
        staffList: activeStaff,
        staffCategory,
        holidays,
        weeklyHolidays: settings.weeklyHolidays,
        fillMode,
        recordsByStaffDate,
        paperSize: staffPaper,
        includeCover,
        includeHolidayPage,
      });
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'শিক্ষক হাজিরা বহি প্রিন্ট করা যায়নি' : 'Failed to print Staff Attendance Book'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-indigo-600" />
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {isBn ? 'প্রিন্ট-রেডি হাজিরা বহি স্টুডিও' : 'Print-Ready Attendance Book Studio'}
            </h3>
            <p className="text-xs text-slate-500">
              {isBn
                ? 'শিক্ষার্থী দৈনিক হাজিরা খাতা (পূর্ণ/ফাঁকা) এবং শিক্ষক-কর্মচারী A3 ফেসিং-পেজ হাজিরা বহি।'
                : 'Daily Student Attendance Khata (filled/blank) and A3 facing-page Teacher & Staff Attendance Book.'}
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 text-xs">
          <button
            type="button"
            onClick={() => setBookType('student_khata')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold cursor-pointer ${
              bookType === 'student_khata' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5" />
            <span>{isBn ? 'শিক্ষার্থী হাজিরা বহি' : 'Student Hajira Khata'}</span>
          </button>
          <button
            type="button"
            onClick={() => setBookType('staff_book')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold cursor-pointer ${
              bookType === 'staff_book' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>{isBn ? 'শিক্ষক ও কর্মচারী বহি (A3)' : 'Teacher & Staff Book (A3)'}</span>
          </button>
        </div>
      </div>

      {bookType === 'student_khata' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'বইয়ের ধরন' : 'Book Scope'}</label>
              <select
                value={studentBookScope}
                onChange={(e) => setStudentBookScope(e.target.value as 'monthly' | 'annual')}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="monthly">{isBn ? 'মাসিক হাজিরা খাতা' : 'Monthly Register'}</option>
                <option value="annual">{isBn ? 'সম্পূর্ণ বার্ষিক বহি (১২ মাস)' : 'Complete Annual Book (12 Months)'}</option>
              </select>
            </div>
            <div>
              {studentBookScope === 'monthly' ? (
                <>
                  <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'মাস ও সাল' : 'Month & Year'}</label>
                  <input
                    type="month"
                    value={yearMonth}
                    onChange={(e) => setYearMonth(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </>
              ) : (
                <>
                  <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শিক্ষাবর্ষ / সাল' : 'Academic Year'}</label>
                  <input
                    type="number"
                    min={2020}
                    max={2040}
                    value={studentBookYear}
                    onChange={(e) => setStudentBookYear(Number(e.target.value) || new Date().getFullYear())}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </>
              )}
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শ্রেণি' : 'Class'}</label>
              <select
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="all">{isBn ? 'সকল শ্রেণি' : 'All Classes'}</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>{isBn ? c.nameBn || c.name : c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শাখা' : 'Section'}</label>
              <select
                value={sectionId}
                onChange={(e) => setSectionId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="all">{isBn ? 'সকল শাখা' : 'All Sections'}</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>{isBn ? s.nameBn || s.name : s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শিক্ষাবর্ষ / সেশন' : 'Session'}</label>
              <select
                value={academicSessionId}
                onChange={(e) => setAcademicSessionId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="all">{isBn ? 'সকল সেশন' : 'All Sessions'}</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>{isBn ? s.nameBn || s.name : s.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'প্রিন্ট মোড' : 'Fill Mode'}</label>
              <select
                value={fillMode}
                onChange={(e) => setFillMode(e.target.value as BookFillMode)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="filled">{isBn ? 'পূরণকৃত (উপস্থিতিসহ)' : 'Filled (With Attendance Marks)'}</option>
                <option value="blank_roster">{isBn ? 'শিক্ষার্থী তালিকাসহ খালি খাতা' : 'Blank Grid (With Student Names)'}</option>
                <option value="fully_blank">{isBn ? 'সম্পূর্ণ খালি হাজিরা খাতা' : 'Fully Blank Hajira Khata'}</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'কাগজের মাপ (Landscape)' : 'Paper Size (Landscape)'}</label>
              <select
                value={studentPaper}
                onChange={(e) => setStudentPaper(e.target.value as BookPaperSize)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="A4">A4 Landscape</option>
                <option value="A3">A3 Landscape</option>
                <option value="Legal">Legal Landscape</option>
                <option value="Letter">Letter Landscape</option>
              </select>
            </div>
            {fillMode === 'fully_blank' && (
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'খালি সারির সংখ্যা' : 'Blank Rows'}</label>
                <input
                  type="number"
                  min={10}
                  max={100}
                  value={blankRows}
                  onChange={(e) => setBlankRows(Number(e.target.value) || 35)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={handlePrintStudentKhata}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-4 h-4" />
              <span>{isBn ? 'শিক্ষার্থী হাজিরা বহি প্রিন্ট / PDF' : 'Print Student Hajira Khata'}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'সাল' : 'Year'}</label>
              <input
                type="number"
                min={2020}
                max={2040}
                value={staffBookYear}
                onChange={(e) => setStaffBookYear(Number(e.target.value) || new Date().getFullYear())}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'মাসের পরিসর' : 'Month Scope'}</label>
              <select
                value={staffMonthScope}
                onChange={(e) => setStaffMonthScope(e.target.value as 'single' | 'full_year')}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="single">{isBn ? 'একক মাস' : 'Single Month'}</option>
                <option value="full_year">{isBn ? 'সম্পূর্ণ বছর (১২ মাস)' : 'Full Year (12 Months)'}</option>
              </select>
            </div>
            {staffMonthScope === 'single' && (
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'মাস' : 'Month'}</label>
                <select
                  value={staffSingleMonth}
                  onChange={(e) => setStaffSingleMonth(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                >
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                    <option key={m} value={m}>
                      {new Date(2025, m - 1, 1).toLocaleDateString(isBn ? 'bn-BD' : 'en-US', { month: 'long' })}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'কাগজের মাপ (Portrait)' : 'Paper Size (Portrait)'}</label>
              <select
                value={staffPaper}
                onChange={(e) => setStaffPaper(e.target.value as 'A3' | 'A4')}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              >
                <option value="A3">A3 Portrait (297×420mm — 12/Page Facing)</option>
                <option value="A4">A4 Portrait (Compact)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
            <select
              aria-label={isBn ? 'রেজিস্টারের ধরন' : 'Register Type'}
              value={staffCategory}
              onChange={(e) => setStaffCategory(e.target.value as StaffRegisterCategory)}
              className="px-3 py-2 border border-slate-300 rounded-lg font-semibold"
            >
              <option value="all">{isBn ? 'যৌথ রেজিস্টার (শিক্ষক ও কর্মচারী)' : 'Joint Register (Teachers & Staff)'}</option>
              <option value="teachers">{isBn ? 'শুধু শিক্ষক হাজিরা বহি' : 'Teachers Only Register'}</option>
              <option value="staff">{isBn ? 'শুধু কর্মচারী হাজিরা বহি' : 'Non-Teaching Staff Only Register'}</option>
            </select>
            <select
              value={fillMode}
              onChange={(e) => setFillMode(e.target.value as BookFillMode)}
              className="px-3 py-2 border border-slate-300 rounded-lg"
            >
              <option value="blank_roster">{isBn ? 'স্বাক্ষরের খালি ঘর (নামসহ)' : 'Blank Signature Cells (With Staff Names)'}</option>
              <option value="filled">{isBn ? 'পূরণকৃত (উপস্থিতি কোডসহ)' : 'Filled (With Attendance Marks)'}</option>
              <option value="fully_blank">{isBn ? 'সম্পূর্ণ খালি বহি (২৪ কলাম)' : 'Fully Blank Book (24 Columns)'}</option>
            </select>
            <label className="inline-flex items-center gap-1.5 font-medium">
              <input type="checkbox" checked={includeCover} onChange={(e) => setIncludeCover(e.target.checked)} />
              <span>{isBn ? 'প্রচ্ছদ পাতা যুক্ত করুন' : 'Include Cover Page'}</span>
            </label>
            <label className="inline-flex items-center gap-1.5 font-medium">
              <input type="checkbox" checked={includeHolidayPage} onChange={(e) => setIncludeHolidayPage(e.target.checked)} />
              <span>{isBn ? 'বার্ষিক ছুটির তালিকা পাতা' : 'Include Holiday Schedule Page'}</span>
            </label>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={handlePrintStaffBook}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-4 h-4" />
              <span>{isBn ? 'শিক্ষক ও কর্মচারী হাজিরা বহি প্রিন্ট / PDF' : 'Print Teacher & Staff Book'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
