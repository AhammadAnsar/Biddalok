import React, { useMemo } from 'react';
import {
  Activity,
  ChevronRight,
  Clock,
  RefreshCw,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  AcademicClass,
  AttendanceDeviceRecord,
  AttendanceRawEvent,
  StaffMember,
  Student,
  StudentAttendance,
} from '../../../types';
import type { StaffAttendanceRecord } from '../../../types/staffHr';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { isActiveStudent } from '../../../utils/studentStatus';
import { formatDeviceStatusBadge } from './DevicesTab';

interface TodayAttendanceTabProps {
  isBn: boolean;
  todayDate: string;
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  studentAttendanceToday: StudentAttendance[];
  staffAttendanceToday: StaffAttendanceRecord[];
  devices: AttendanceDeviceRecord[];
  recentEvents: AttendanceRawEvent[];
  totalEventsToday: number;
  isDesktop: boolean;
  syncingDeviceId: string | null;
  onSyncDevice: (deviceId: string) => void;
  onNavigateTab: (tab: 'students' | 'staff' | 'devices' | 'leave_corrections' | 'reports', context?: { classId?: string }) => void;
}

export const TodayAttendanceTab: React.FC<TodayAttendanceTabProps> = ({
  isBn,
  todayDate,
  students,
  staff,
  classes,
  studentAttendanceToday,
  staffAttendanceToday,
  devices,
  recentEvents,
  totalEventsToday,
  isDesktop,
  syncingDeviceId,
  onSyncDevice,
  onNavigateTab,
}) => {
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  const activeStudents = useMemo(() => students.filter(isActiveStudent), [students]);

  const studentAttMap = useMemo(
    () => new Map(studentAttendanceToday.map((r) => [r.studentId, r])),
    [studentAttendanceToday]
  );

  const staffAttMap = useMemo(
    () => new Map(staffAttendanceToday.map((r) => [r.staffId, r])),
    [staffAttendanceToday]
  );

  // 1. Class-wise Student Summary (ordered canonically)
  const classSummaries = useMemo(() => {
    const orderedClasses = [...classes].sort((a, b) => {
      const ca = Number((a as any).code || (a as any).serial || 999);
      const cb = Number((b as any).code || (b as any).serial || 999);
      if (ca !== cb) return ca - cb;
      return (a.name || '').localeCompare(b.name || '');
    });
    const orderMap = new Map(orderedClasses.map((c, idx) => [c.id, idx]));
    const byClass = new Map<
      string,
      { classId: string; name: string; total: number; present: number; late: number; absent: number; leave: number; unmarked: number }
    >();

    for (const stu of activeStudents) {
      const cid = stu.classId || 'unassigned';
      let bucket = byClass.get(cid);
      if (!bucket) {
        const cls = classes.find((c) => c.id === cid);
        bucket = {
          classId: cid,
          name: cls ? (isBn ? cls.nameBn || cls.name : cls.name) : isBn ? 'শ্রেণি অনির্ধারিত' : 'Unassigned',
          total: 0,
          present: 0,
          late: 0,
          absent: 0,
          leave: 0,
          unmarked: 0,
        };
        byClass.set(cid, bucket);
      }
      bucket.total++;
      const rec = studentAttMap.get(stu.id);
      if (!rec) bucket.unmarked++;
      else if (rec.status === 'present') bucket.present++;
      else if (rec.status === 'late') { bucket.present++; bucket.late++; }
      else if (rec.status === 'absent') bucket.absent++;
      else if (rec.status === 'leave') bucket.leave++;
      else bucket.unmarked++;
    }

    return Array.from(byClass.values()).sort(
      (a, b) => (orderMap.get(a.classId) ?? 999) - (orderMap.get(b.classId) ?? 999) || a.name.localeCompare(b.name)
    );
  }, [activeStudents, classes, studentAttMap, isBn]);

  const studentTotals = useMemo(
    () =>
      classSummaries.reduce(
        (acc, r) => ({
          total: acc.total + r.total,
          present: acc.present + r.present,
          late: acc.late + r.late,
          absent: acc.absent + r.absent,
          leave: acc.leave + r.leave,
          unmarked: acc.unmarked + r.unmarked,
        }),
        { total: 0, present: 0, late: 0, absent: 0, leave: 0, unmarked: 0 }
      ),
    [classSummaries]
  );

  // 2. Teacher & Staff Category-wise Summary
  const staffCategorySummaries = useMemo(() => {
    const byCat = new Map<
      string,
      { category: string; total: number; present: number; late: number; absent: number; leave: number; unmarked: number }
    >();

    for (const st of staff) {
      const rawCat =
        (st as any).category ||
        (st as any).employmentCategory ||
        (isBn ? st.designationBn || st.designation : st.designation || st.designationBn) ||
        (isBn ? 'অন্যান্য স্টাফ' : 'Other Staff');
      let bucket = byCat.get(rawCat);
      if (!bucket) {
        bucket = { category: rawCat, total: 0, present: 0, late: 0, absent: 0, leave: 0, unmarked: 0 };
        byCat.set(rawCat, bucket);
      }
      bucket.total++;
      const rec = staffAttMap.get(st.id);
      if (!rec) bucket.unmarked++;
      else if (rec.status === 'present' || rec.status === 'half_day') bucket.present++;
      else if (rec.status === 'late') { bucket.present++; bucket.late++; }
      else if (rec.status === 'absent') bucket.absent++;
      else if (rec.status === 'leave') bucket.leave++;
      else bucket.unmarked++;
    }

    return Array.from(byCat.values()).sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));
  }, [staff, staffAttMap, isBn]);

  const staffTotals = useMemo(
    () =>
      staffCategorySummaries.reduce(
        (acc, r) => ({
          total: acc.total + r.total,
          present: acc.present + r.present,
          late: acc.late + r.late,
          absent: acc.absent + r.absent,
          leave: acc.leave + r.leave,
          unmarked: acc.unmarked + r.unmarked,
        }),
        { total: 0, present: 0, late: 0, absent: 0, leave: 0, unmarked: 0 }
      ),
    [staffCategorySummaries]
  );

  const personNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of students) map.set(`student|${s.id}`, isBn ? s.nameBn || s.name : s.name || s.nameBn);
    for (const st of staff) map.set(`staff|${st.id}`, isBn ? st.nameBn || st.name : st.name || st.nameBn);
    return map;
  }, [students, staff, isBn]);

  return (
    <div className="space-y-5">
      {/* 1. Primary Operational Summary: Class-wise Students + Category-wise Teachers & Staff */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Class-wise Student Attendance */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {isBn ? 'শ্রেণিভিত্তিক শিক্ষার্থী হাজিরা (আজ)' : "Today's Class-wise Student Attendance"}
              </h3>
              <p className="text-xs text-slate-500">
                {fmt(todayDate)} • {isBn ? 'বিস্তারিত দেখতে শ্রেণিতে ক্লিক করুন' : 'Click any class to drill down'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('students')}
              className="text-xs font-semibold text-indigo-700 hover:text-indigo-900"
            >
              {isBn ? 'সব শিক্ষার্থী →' : 'All Students →'}
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-3.5 py-2">{isBn ? 'শ্রেণি' : 'Class'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'মোট' : 'Total'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'উপ.' : 'P'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'বিলম্ব' : 'L'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'অনু.' : 'A'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'ছুটি' : 'LV'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'অচি.' : 'Unm.'}</th>
                  <th className="w-6" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {classSummaries.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      {isBn ? 'কোনো সক্রিয় শিক্ষার্থী পাওয়া যায়নি।' : 'No active students found.'}
                    </td>
                  </tr>
                ) : (
                  classSummaries.map((c) => (
                    <tr
                      key={c.classId}
                      onClick={() => onNavigateTab('students', { classId: c.classId })}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="px-3.5 py-2 font-medium text-slate-900">{c.name}</td>
                      <td className="px-2 py-2 text-center text-slate-700">{fmt(c.total)}</td>
                      <td className="px-2 py-2 text-center text-emerald-700 font-semibold">{fmt(c.present)}</td>
                      <td className="px-2 py-2 text-center text-amber-700">{fmt(c.late)}</td>
                      <td className="px-2 py-2 text-center text-rose-700">{fmt(c.absent)}</td>
                      <td className="px-2 py-2 text-center text-sky-700">{fmt(c.leave)}</td>
                      <td className="px-2 py-2 text-center text-slate-500">{fmt(c.unmarked)}</td>
                      <td className="pr-2 py-2 text-slate-400">
                        <ChevronRight className="w-3.5 h-3.5" />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {classSummaries.length > 0 && (
                <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900">
                  <tr>
                    <td className="px-3.5 py-2">{isBn ? 'মোট' : 'Total'}</td>
                    <td className="px-2 py-2 text-center">{fmt(studentTotals.total)}</td>
                    <td className="px-2 py-2 text-center text-emerald-700">{fmt(studentTotals.present)}</td>
                    <td className="px-2 py-2 text-center text-amber-700">{fmt(studentTotals.late)}</td>
                    <td className="px-2 py-2 text-center text-rose-700">{fmt(studentTotals.absent)}</td>
                    <td className="px-2 py-2 text-center text-sky-700">{fmt(studentTotals.leave)}</td>
                    <td className="px-2 py-2 text-center text-slate-600">{fmt(studentTotals.unmarked)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>

        {/* Category-wise Teacher & Staff Attendance */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {isBn ? 'শিক্ষক ও কর্মচারী হাজিরা (আজ)' : "Today's Teacher & Staff Attendance"}
              </h3>
              <p className="text-xs text-slate-500">
                {fmt(todayDate)} • {isBn ? 'ক্যাটাগরি / পদবিভিত্তিক সারসংক্ষেপ' : 'Category / designation summary'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('staff')}
              className="text-xs font-semibold text-indigo-700 hover:text-indigo-900"
            >
              {isBn ? 'স্টাফ রেজিস্টার →' : 'Staff Register →'}
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-3.5 py-2">{isBn ? 'পদবি / ক্যাটাগরি' : 'Category / Role'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'মোট' : 'Total'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'উপ.' : 'P'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'বিলম্ব' : 'L'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'অনু.' : 'A'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'ছুটি' : 'LV'}</th>
                  <th className="px-2 py-2 text-center">{isBn ? 'অচি.' : 'Unm.'}</th>
                  <th className="w-6" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staffCategorySummaries.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      {isBn ? 'কোনো শিক্ষক বা কর্মচারী পাওয়া যায়নি।' : 'No teachers or staff found.'}
                    </td>
                  </tr>
                ) : (
                  staffCategorySummaries.map((cat) => (
                    <tr
                      key={cat.category}
                      onClick={() => onNavigateTab('staff')}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="px-3.5 py-2 font-medium text-slate-900">{cat.category}</td>
                      <td className="px-2 py-2 text-center text-slate-700">{fmt(cat.total)}</td>
                      <td className="px-2 py-2 text-center text-emerald-700 font-semibold">{fmt(cat.present)}</td>
                      <td className="px-2 py-2 text-center text-amber-700">{fmt(cat.late)}</td>
                      <td className="px-2 py-2 text-center text-rose-700">{fmt(cat.absent)}</td>
                      <td className="px-2 py-2 text-center text-sky-700">{fmt(cat.leave)}</td>
                      <td className="px-2 py-2 text-center text-slate-500">{fmt(cat.unmarked)}</td>
                      <td className="pr-2 py-2 text-slate-400">
                        <ChevronRight className="w-3.5 h-3.5" />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {staffCategorySummaries.length > 0 && (
                <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900">
                  <tr>
                    <td className="px-3.5 py-2">{isBn ? 'মোট' : 'Total'}</td>
                    <td className="px-2 py-2 text-center">{fmt(staffTotals.total)}</td>
                    <td className="px-2 py-2 text-center text-emerald-700">{fmt(staffTotals.present)}</td>
                    <td className="px-2 py-2 text-center text-amber-700">{fmt(staffTotals.late)}</td>
                    <td className="px-2 py-2 text-center text-rose-700">{fmt(staffTotals.absent)}</td>
                    <td className="px-2 py-2 text-center text-sky-700">{fmt(staffTotals.leave)}</td>
                    <td className="px-2 py-2 text-center text-slate-600">{fmt(staffTotals.unmarked)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      </div>

      {/* 2. Recent Live Attendance Activity + Compact Device Health */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Recent Live Attendance Feed (2 cols) */}
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-slate-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                {isBn ? 'সাম্প্রতিক লাইভ হাজিরা কার্যক্রম' : 'Recent Live Attendance Activity'}
              </h3>
            </div>
            <span className="text-xs text-slate-500">
              {isBn ? `আজ মোট ${fmt(totalEventsToday)}টি পাঞ্চ` : `${totalEventsToday} punches today`}
            </span>
          </div>
          {recentEvents.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              {isBn
                ? 'আজ এখনো কোনো বায়োমেট্রিক পাঞ্চ রেকর্ড হয়নি।'
                : 'No biometric punches recorded yet today.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3.5 py-2">{isBn ? 'সময়' : 'Time'}</th>
                    <th className="px-3.5 py-2">{isBn ? 'নাম' : 'Person'}</th>
                    <th className="px-3.5 py-2">{isBn ? 'ধরন' : 'Type'}</th>
                    <th className="px-3.5 py-2">{isBn ? 'টার্মিনাল আইডি' : 'Terminal ID'}</th>
                    <th className="px-3.5 py-2">{isBn ? 'স্ট্যাটাস' : 'Punch'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recentEvents.slice(0, 15).map((ev) => {
                    const personName =
                      ev.personId && ev.personType !== 'unknown'
                        ? personNameMap.get(`${ev.personType}|${ev.personId}`) || ev.personId
                        : isBn
                        ? 'অশনাক্ত ইউজার'
                        : 'Unmapped User';
                    const timeStr = ev.punchedAt.slice(11, 19) || ev.punchedAt;
                    const stateLabel =
                      ev.punchState === 1 || ev.punchState === 5
                        ? isBn ? 'প্রস্থান (OUT)' : 'Check-Out'
                        : isBn ? 'প্রবেশ (IN)' : 'Check-In';
                    return (
                      <tr key={ev.id} className="hover:bg-slate-50/70">
                        <td className="px-3.5 py-2 font-mono text-slate-700 inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-slate-400" />
                          {fmt(timeStr)}
                        </td>
                        <td className="px-3.5 py-2 font-medium text-slate-900">{personName}</td>
                        <td className="px-3.5 py-2 text-slate-600">
                          {ev.personType === 'student'
                            ? isBn ? 'শিক্ষার্থী' : 'Student'
                            : ev.personType === 'staff'
                            ? isBn ? 'স্টাফ' : 'Staff'
                            : isBn ? 'অশনাক্ত' : 'Unmapped'}
                        </td>
                        <td className="px-3.5 py-2 font-mono text-slate-600">{ev.deviceUserId}</td>
                        <td className="px-3.5 py-2">
                          <span
                            className={`px-2 py-0.5 text-[11px] font-medium rounded-full ${
                              ev.punchState === 1 || ev.punchState === 5
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {stateLabel}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Compact Device Health Strip (1 col) */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {isBn ? 'ডিভাইস হেলথ' : 'Device Health'}
              </h3>
              <button
                type="button"
                onClick={() => onNavigateTab('devices')}
                className="text-xs font-semibold text-indigo-700 hover:text-indigo-900"
              >
                {isBn ? 'ব্যবস্থাপনা →' : 'Manage →'}
              </button>
            </div>
            {devices.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                {!isDesktop
                  ? isBn ? 'ওয়েব/PWA মোডে ম্যানুয়াল হাজিরা সক্রিয়।' : 'Manual attendance active in Web/PWA mode.'
                  : isBn ? 'কোনো বায়োমেট্রিক টার্মিনাল যুক্ত করা হয়নি।' : 'No biometric terminal configured yet.'}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {devices.map((dev) => {
                  const badge = formatDeviceStatusBadge(dev.status, isBn);
                  return (
                    <div key={dev.id} className="py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {dev.status === 'connected' || dev.status === 'syncing' ? (
                            <Wifi className="w-4 h-4 text-emerald-600 shrink-0" />
                          ) : (
                            <WifiOff className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          <span className="text-xs font-semibold text-slate-900 truncate">{dev.name}</span>
                        </div>
                        <span className={`px-2 py-0.5 text-[11px] font-medium rounded-full shrink-0 ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span className="font-mono">{dev.host}:{dev.port}</span>
                        {isDesktop && (
                          <button
                            type="button"
                            disabled={syncingDeviceId === dev.id}
                            onClick={() => onSyncDevice(dev.id)}
                            className="inline-flex items-center gap-1 text-indigo-700 hover:text-indigo-900 font-medium disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${syncingDeviceId === dev.id ? 'animate-spin' : ''}`} />
                            {isBn ? 'সিঙ্ক' : 'Sync'}
                          </button>
                        )}
                      </div>
                      {(dev.lastErrorBn || dev.lastError) && (
                        <p className="text-[11px] text-rose-700 line-clamp-2">
                          {isBn ? dev.lastErrorBn || dev.lastError : dev.lastError || dev.lastErrorBn}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="pt-3 mt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => onNavigateTab('reports')}
              className="font-semibold text-slate-700 hover:text-slate-900"
            >
              {isBn ? 'মাসিক রিপোর্ট ও প্রিন্ট →' : 'Reports & Print →'}
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('leave_corrections')}
              className="text-slate-500 hover:text-slate-800"
            >
              {isBn ? 'ছুটি ও সংশোধন' : 'Leave & Corrections'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
