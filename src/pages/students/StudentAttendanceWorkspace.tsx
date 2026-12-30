import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Save,
  Users,
  XCircle,
} from 'lucide-react';
import { ModulePageHeader } from '../../components/common/ModulePageHeader';
import { KpiStrip } from '../../components/ui/KpiStrip';
import { useAppStore } from '../../store/useAppStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useStudentAttendanceStore } from '../../store/useStudentAttendanceStore';
import { StudentAttendance } from '../../types';
import { isClassMatch, isSectionMatch } from '../../utils/academicRelations';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { generateId } from '../../utils/generateId';
import { exportInstitutionalTablePdf } from '../../utils/institutionalPrintPdf';
import { exportSecureSpreadsheet } from '../../utils/secureSpreadsheet';
import { isActiveStudent } from '../../utils/studentStatus';
import { getLocalDateString } from '../../services/attendance/attendanceRulesEngine';
import { resolveCanonicalAcademicDefaults } from '../../utils/academicDefaultsResolver';
import { toast } from '../../utils/toast';

export default function StudentAttendanceWorkspace() {
  const language = useAppStore((state) => state.language);
  const institution = useAppStore((state) => state.institution);
  const staff = useAppStore((state) => state.staff);
  const academicClasses = useAppStore((state) => state.academicClasses) || [];
  const academicSections = useAppStore((state) => state.academicSections) || [];
  const students = useAppStore((state) => state.students) || [];
  const currentUser = useAuthStore((state) => state.currentUser);

  const isBn = language === 'bn';
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  const { loadAttendance, saveAttendance, attendanceRecords, loading } =
    useStudentAttendanceStore();

  const [selectedClass, setSelectedClass] = useState<string>('');
  const [selectedSection, setSelectedSection] = useState<string>('all');
  const [selectedDate, setSelectedDate] = useState<string>(() => getLocalDateString());

  const [localRecords, setLocalRecords] = useState<Record<string, StudentAttendance>>({});
  const [unsavedChanges, setUnsavedChanges] = useState(false);

  // Auto-select canonical default class on initial mount
  useEffect(() => {
    if (!selectedClass && academicClasses.length > 0) {
      const defaults = resolveCanonicalAcademicDefaults({
        admissionYears: [],
        academicSessions: [],
        academicClasses,
        academicGroups: [],
        academicSections,
      });
      setSelectedClass(defaults.classId || academicClasses[0].id);
    }
  }, [academicClasses, academicSections, selectedClass]);

  // Include global sections (where s.classId is undefined) as well as class-specific sections
  const availableSections = useMemo(
    () =>
      academicSections.filter(
        (s) => !(s as { classId?: string }).classId || (s as { classId?: string }).classId === selectedClass
      ),
    [academicSections, selectedClass]
  );

  const targetStudents = useMemo(() => {
    if (!selectedClass) return [];
    return students
      .filter(
        (s) =>
          isActiveStudent(s) &&
          isClassMatch(s, selectedClass, academicClasses) &&
          (selectedSection === 'all' || isSectionMatch(s, selectedSection, academicSections))
      )
      .sort((a, b) => (parseInt(a.roll, 10) || 999999) - (parseInt(b.roll, 10) || 999999));
  }, [students, selectedClass, selectedSection, academicClasses, academicSections]);

  useEffect(() => {
    if (selectedClass && selectedDate) {
      loadAttendance(selectedClass, selectedSection, selectedDate).catch(() => {});
    }
  }, [selectedClass, selectedSection, selectedDate, loadAttendance]);

  useEffect(() => {
    const map: Record<string, StudentAttendance> = {};
    attendanceRecords.forEach((r) => {
      map[r.studentId] = r;
    });
    setLocalRecords(map);
    setUnsavedChanges(false);
  }, [attendanceRecords]);

  const actorName = currentUser?.name || currentUser?.username || 'Teacher';

  const handleStatusChange = (
    studentId: string,
    studentSectionId: string | undefined,
    status: StudentAttendance['status']
  ) => {
    const now = new Date().toISOString();
    setLocalRecords((prev) => {
      const existing = prev[studentId];
      return {
        ...prev,
        [studentId]: {
          ...existing,
          id: existing?.id || generateId('att_'),
          studentId,
          classId: selectedClass,
          sectionId:
            selectedSection !== 'all'
              ? selectedSection
              : studentSectionId || 'all',
          date: selectedDate,
          status,
          source: existing?.source === 'biometric' ? 'biometric' : 'manual',
          note: existing?.note,
          createdAt: existing?.createdAt || now,
          updatedAt: now,
          recordedBy: actorName,
        },
      };
    });
    setUnsavedChanges(true);
  };

  const handleNoteChange = (studentId: string, note: string) => {
    const existing = localRecords[studentId];
    // CRITICAL: Notes alone must NEVER imply presence or fabricate a status
    if (!existing) {
      toast.error(
        isBn
          ? 'মন্তব্য লেখার আগে শিক্ষার্থীর হাজিরা অবস্থা নির্বাচন করুন।'
          : 'Select an attendance status before adding a note.'
      );
      return;
    }
    const now = new Date().toISOString();
    setLocalRecords((prev) => ({
      ...prev,
      [studentId]: {
        ...existing,
        note,
        updatedAt: now,
      },
    }));
    setUnsavedChanges(true);
  };

  const markAll = (status: StudentAttendance['status']) => {
    const now = new Date().toISOString();
    const map: Record<string, StudentAttendance> = { ...localRecords };
    let skippedBiometric = 0;
    targetStudents.forEach((student) => {
      const existing = map[student.id];
      // Prevent stale bulk edits from silently overwriting verified biometric records
      if (existing?.source === 'biometric') {
        skippedBiometric++;
        return;
      }
      map[student.id] = {
        ...existing,
        id: existing?.id || generateId('att_'),
        studentId: student.id,
        classId: selectedClass,
        sectionId:
          selectedSection !== 'all'
            ? selectedSection
            : student.sectionId || 'all',
        date: selectedDate,
        status,
        source: 'bulk',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        recordedBy: actorName,
        note: existing?.note,
      };
    });
    setLocalRecords(map);
    setUnsavedChanges(true);
    if (skippedBiometric > 0) {
      toast.success(
        isBn
          ? `${fmt(skippedBiometric)}টি বায়োমেট্রিক রেকর্ড অপরিবর্তিত রাখা হয়েছে।`
          : `Preserved ${skippedBiometric} existing biometric record(s).`
      );
    }
  };

  const handleSave = async () => {
    const relevant = targetStudents
      .map((s) => localRecords[s.id])
      .filter(Boolean);
    if (relevant.length === 0) {
      toast.error(isBn ? 'প্রথমে হাজিরা চিহ্নিত করুন।' : 'Mark attendance first.');
      return;
    }
    try {
      await saveAttendance(relevant);
      setUnsavedChanges(false);
      toast.success(
        isBn ? 'হাজিরা সফলভাবে সংরক্ষণ করা হয়েছে!' : 'Attendance saved successfully!'
      );
    } catch (err: any) {
      toast.error(
        err?.message ||
          (isBn ? 'হাজিরা সংরক্ষণ ব্যর্থ হয়েছে। পুনরায় চেষ্টা করুন।' : 'Failed to save attendance.')
      );
    }
  };

  const stats = useMemo(() => {
    let present = 0;
    let absent = 0;
    let lateLeave = 0;
    targetStudents.forEach((s) => {
      const st = localRecords[s.id]?.status;
      if (st === 'present') present += 1;
      else if (st === 'absent') absent += 1;
      else if (st === 'late' || st === 'leave') lateLeave += 1;
    });
    return { present, absent, lateLeave, unmarked: targetStudents.length - present - absent - lateLeave };
  }, [targetStudents, localRecords]);

  const selectedClassObj = academicClasses.find((c) => c.id === selectedClass);
  const selectedSecObj = academicSections.find((s) => s.id === selectedSection);

  const statusLabel = (st?: StudentAttendance['status']) => {
    if (st === 'present') return isBn ? 'উপস্থিত' : 'Present';
    if (st === 'absent') return isBn ? 'অনুপস্থিত' : 'Absent';
    if (st === 'late') return isBn ? 'বিলম্বে' : 'Late';
    if (st === 'leave') return isBn ? 'ছুটি' : 'Leave';
    return isBn ? 'অচিহ্নিত' : 'Unmarked';
  };

  const handleExportPdf = async () => {
    const clsTitle = selectedClassObj
      ? isBn
        ? selectedClassObj.nameBn || selectedClassObj.name
        : selectedClassObj.name
      : '';
    const secTitle = selectedSecObj
      ? isBn
        ? selectedSecObj.nameBn || selectedSecObj.name
        : selectedSecObj.name
      : isBn
      ? 'সকল শাখা'
      : 'All Sections';

    await exportInstitutionalTablePdf({
      institution,
      staff,
      isBn,
      title: isBn ? `দৈনিক শিক্ষার্থী হাজিরা শিট — ${clsTitle}` : `Daily Attendance Sheet — ${clsTitle}`,
      subtitle: `${isBn ? 'শাখা' : 'Section'}: ${secTitle} • ${
        isBn ? 'তারিখ' : 'Date'
      }: ${fmt(selectedDate)} • ${isBn ? 'উপস্থিত' : 'Present'}: ${fmt(stats.present)} / ${fmt(
        targetStudents.length
      )}`,
      columns: [
        { header: isBn ? 'রোল' : 'Roll', align: 'center', width: '65px' },
        { header: isBn ? 'আইডি' : 'Student ID', width: '95px' },
        { header: isBn ? 'শিক্ষার্থীর নাম' : 'Student Name' },
        { header: isBn ? 'শাখা' : 'Section', align: 'center', width: '85px' },
        { header: isBn ? 'হাজিরা' : 'Attendance', align: 'center', width: '95px' },
        { header: isBn ? 'মন্তব্য' : 'Remarks', width: '135px' },
      ],
      rows: targetStudents.map((st) => [
        fmt(st.roll || '-'),
        st.studentId,
        isBn ? st.nameBn || st.name : st.name,
        st.section || '-',
        statusLabel(localRecords[st.id]?.status),
        localRecords[st.id]?.note || '',
      ]),
      filename: `Student_Attendance_${selectedDate}.pdf`,
      leftSignLabel: isBn ? 'শ্রেণি শিক্ষকের স্বাক্ষর' : 'Class Teacher',
    });
  };

  const handleExportExcel = () => {
    const header = ['Date', 'Class', 'Section', 'Roll', 'Student ID', 'Student Name', 'Status', 'Note'];
    const rows = targetStudents.map((st) => [
      selectedDate,
      selectedClassObj?.name || st.class,
      st.section || '',
      st.roll || '',
      st.studentId,
      st.nameBn || st.name,
      localRecords[st.id]?.status || 'unmarked',
      localRecords[st.id]?.note || '',
    ]);
    exportSecureSpreadsheet([header, ...rows], 'Attendance', `Attendance_${selectedDate}.xlsx`);
  };

  return (
    <div className="space-y-4">
      <ModulePageHeader
        title={isBn ? 'শিক্ষার্থী দৈনিক হাজিরা' : 'Student Daily Attendance'}
        subtitle={
          isBn
            ? 'শ্রেণি ও শাখাভিত্তিক দৈনিক উপস্থিতি নিবন্ধন ও হাজিরা শিট এক্সপোর্ট'
            : 'Class & section daily attendance register with instant summary and PDF/Excel export'
        }
        icon={<Calendar className="w-4 h-4" />}
        breadcrumbs={[
          { label: isBn ? 'শিক্ষার্থী' : 'Students', to: '/students' },
          { label: isBn ? 'দৈনিক হাজিরা' : 'Attendance' },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={targetStudents.length === 0}
              onClick={handleExportPdf}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              disabled={targetStudents.length === 0}
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-800 text-xs font-semibold hover:bg-emerald-100 disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={!unsavedChanges || loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isBn ? 'হাজিরা সংরক্ষণ করুন' : 'Save Attendance'}</span>
            </button>
          </div>
        }
      />

      <KpiStrip
        items={[
          {
            id: 'total',
            label: isBn ? 'মোট শিক্ষার্থী' : 'Total Cohort',
            value: fmt(targetStudents.length),
            icon: Users,
            accentClass: 'bg-slate-100 text-slate-700',
          },
          {
            id: 'present',
            label: isBn ? 'উপস্থিত' : 'Present',
            value: fmt(stats.present),
            icon: CheckCircle2,
            accentClass: 'bg-emerald-50 text-emerald-700',
          },
          {
            id: 'absent',
            label: isBn ? 'অনুপস্থিত' : 'Absent',
            value: fmt(stats.absent),
            icon: XCircle,
            accentClass: 'bg-rose-50 text-rose-700',
          },
          {
            id: 'late_leave',
            label: isBn ? 'বিলম্ব / ছুটি / অচিহ্নিত' : 'Late / Leave / Unmarked',
            value: `${fmt(stats.lateLeave)} / ${fmt(stats.unmarked)}`,
            icon: Clock,
            accentClass: 'bg-amber-50 text-amber-700',
          },
        ]}
      />

      {/* Filter Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              {isBn ? 'শ্রেণি *' : 'Class *'}
            </label>
            <select
              value={selectedClass}
              onChange={(e) => {
                setSelectedClass(e.target.value);
                setSelectedSection('all');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">{isBn ? '-- শ্রেণি নির্বাচন করুন --' : '-- Select Class --'}</option>
              {academicClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  {isBn ? c.nameBn || c.name : c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              {isBn ? 'শাখা' : 'Section'}
            </label>
            <select
              value={selectedSection}
              onChange={(e) => setSelectedSection(e.target.value)}
              disabled={!selectedClass}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 disabled:bg-slate-50 outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">{isBn ? 'সকল শাখা' : 'All Sections'}</option>
              {availableSections.map((s) => (
                <option key={s.id} value={s.id}>
                  {isBn ? s.nameBn || s.name : s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              {isBn ? 'তারিখ' : 'Date'}
            </label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>
      </div>

      {!selectedClass ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500">
          {isBn
            ? 'হাজিরা খাতা লোড করতে উপরের তালিকা থেকে শ্রেণি নির্বাচন করুন।'
            : 'Select a class above to load the attendance register.'}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-slate-50">
            <h2 className="text-xs font-bold text-slate-800">
              {isBn
                ? `${fmt(targetStudents.length)} জন সক্রিয় শিক্ষার্থী`
                : `${targetStudents.length} Active Students`}
            </h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => markAll('present')}
                className="text-xs font-semibold px-3 py-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-100 cursor-pointer"
              >
                {isBn ? 'সবাইকে উপস্থিত দিন' : 'Mark All Present'}
              </button>
              <button
                type="button"
                onClick={() => markAll('absent')}
                className="text-xs font-semibold px-3 py-1.5 bg-rose-50 text-rose-700 border border-rose-200 rounded-lg hover:bg-rose-100 cursor-pointer"
              >
                {isBn ? 'সবাইকে অনুপস্থিত দিন' : 'Mark All Absent'}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-slate-600 font-semibold">
                <tr>
                  <th className="px-4 py-2.5 text-left w-20">{isBn ? 'রোল' : 'Roll'}</th>
                  <th className="px-4 py-2.5 text-left">{isBn ? 'শিক্ষার্থীর নাম ও আইডি' : 'Student'}</th>
                  <th className="px-4 py-2.5 text-center">{isBn ? 'হাজিরা অবস্থা' : 'Status'}</th>
                  <th className="px-4 py-2.5 text-left">{isBn ? 'মন্তব্য' : 'Note'}</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100">
                {targetStudents.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-10 text-center text-xs text-slate-500">
                      {isBn
                        ? 'নির্বাচিত শ্রেণি ও শাখায় কোনো সক্রিয় শিক্ষার্থী পাওয়া যায়নি।'
                        : 'No active students found in this class/section.'}
                    </td>
                  </tr>
                ) : (
                  targetStudents.map((student) => {
                    const record = localRecords[student.id];
                    return (
                      <tr key={student.id} className="hover:bg-slate-50/80">
                        <td className="px-4 py-2.5 whitespace-nowrap font-mono font-bold text-slate-700">
                          {fmt(student.roll || '-')}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <div className="font-semibold text-slate-900">
                            {isBn ? student.nameBn || student.name : student.name}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {student.studentId}
                            {student.section ? ` • ${student.section}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-center">
                          <div className="inline-flex rounded-lg overflow-hidden border border-slate-200">
                            <button
                              type="button"
                              onClick={() =>
                                handleStatusChange(student.id, student.sectionId, 'present')
                              }
                              className={`px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                                record?.status === 'present'
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {isBn ? 'উপস্থিত' : 'Present'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleStatusChange(student.id, student.sectionId, 'absent')
                              }
                              className={`px-2.5 py-1 text-xs font-semibold border-l border-slate-200 transition-colors cursor-pointer ${
                                record?.status === 'absent'
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {isBn ? 'অনুপস্থিত' : 'Absent'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleStatusChange(student.id, student.sectionId, 'late')
                              }
                              className={`px-2.5 py-1 text-xs font-semibold border-l border-slate-200 transition-colors cursor-pointer ${
                                record?.status === 'late'
                                  ? 'bg-amber-500 text-white'
                                  : 'bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {isBn ? 'বিলম্বে' : 'Late'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleStatusChange(student.id, student.sectionId, 'leave')
                              }
                              className={`px-2.5 py-1 text-xs font-semibold border-l border-slate-200 transition-colors cursor-pointer ${
                                record?.status === 'leave'
                                  ? 'bg-sky-600 text-white'
                                  : 'bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {isBn ? 'ছুটি' : 'Leave'}
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <input
                            type="text"
                            value={record?.note || ''}
                            onChange={(e) => handleNoteChange(student.id, e.target.value)}
                            placeholder={isBn ? 'মন্তব্য...' : 'Note...'}
                            className="w-full min-w-[120px] text-xs border-slate-200 rounded-lg px-2.5 py-1 border outline-none focus:border-indigo-500"
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
