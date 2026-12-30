import React, { useMemo } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Cpu,
  RefreshCw,
  UserCheck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  AttendanceDeviceRecord,
  AttendanceRawEvent,
  StaffMember,
  Student,
  StudentAttendance,
} from '../../../types';
import type { StaffAttendanceRecord } from '../../../types/staffHr';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { isActiveStudent } from '../../../utils/studentStatus';

interface TodayAttendanceTabProps {
  isBn: boolean;
  todayDate: string;
  students: Student[];
  staff: StaffMember[];
  studentAttendanceToday: StudentAttendance[];
  staffAttendanceToday: StaffAttendanceRecord[];
  devices: AttendanceDeviceRecord[];
  recentEvents: AttendanceRawEvent[];
  totalEventsToday: number;
  isDesktop: boolean;
  syncingDeviceId: string | null;
  onSyncDevice: (deviceId: string) => void;
  onNavigateTab: (tab: 'students' | 'staff' | 'devices' | 'leave_corrections' | 'reports') => void;
}

export const TodayAttendanceTab: React.FC<TodayAttendanceTabProps> = ({
  isBn,
  todayDate,
  students,
  staff,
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

  const studentStats = useMemo(() => {
    let present = 0;
    let late = 0;
    let absent = 0;
    let leave = 0;
    for (const r of studentAttendanceToday) {
      if (r.status === 'present') present++;
      else if (r.status === 'late') { present++; late++; }
      else if (r.status === 'absent') absent++;
      else if (r.status === 'leave') leave++;
    }
    const unmarked = Math.max(0, activeStudents.length - (present + absent + leave));
    return { total: activeStudents.length, present, late, absent, leave, unmarked };
  }, [activeStudents.length, studentAttendanceToday]);

  const staffStats = useMemo(() => {
    let present = 0;
    let late = 0;
    let absent = 0;
    let leave = 0;
    for (const r of staffAttendanceToday) {
      if (r.status === 'present' || r.status === 'half_day') present++;
      else if (r.status === 'late') { present++; late++; }
      else if (r.status === 'absent') absent++;
      else if (r.status === 'leave') leave++;
    }
    const unmarked = Math.max(0, staff.length - (present + absent + leave));
    return { total: staff.length, present, late, absent, leave, unmarked };
  }, [staff.length, staffAttendanceToday]);

  const personNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of students) map.set(`student|${s.id}`, isBn ? s.nameBn || s.name : s.name || s.nameBn);
    for (const st of staff) map.set(`staff|${st.id}`, isBn ? st.nameBn || st.name : st.name || st.nameBn);
    return map;
  }, [students, staff, isBn]);

  const unknownCount = useMemo(
    () => recentEvents.filter((e) => e.personType === 'unknown').length,
    [recentEvents]
  );

  return (
    <div className="space-y-5">
      {/* Compact Operational Summary Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{isBn ? 'শিক্ষার্থী উপস্থিতি' : 'Student Attendance'}</span>
            <Users className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{fmt(studentStats.present)}</span>
            <span className="text-sm text-slate-500">/ {fmt(studentStats.total)}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
            <span>{isBn ? `বিলম্ব: ${fmt(studentStats.late)}` : `Late: ${studentStats.late}`}</span>
            <span>{isBn ? `অনুপস্থিত: ${fmt(studentStats.absent)}` : `Absent: ${studentStats.absent}`}</span>
            <span>{isBn ? `অচিহ্নিত: ${fmt(studentStats.unmarked)}` : `Unmarked: ${studentStats.unmarked}`}</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('students')}
            className="mt-3 text-xs font-semibold text-indigo-700 hover:text-indigo-900"
          >
            {isBn ? 'শিক্ষার্থী রেজিস্টার খুলুন →' : 'Open Student Register →'}
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{isBn ? 'শিক্ষক ও কর্মচারী উপস্থিতি' : 'Teachers & Staff'}</span>
            <UserCheck className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{fmt(staffStats.present)}</span>
            <span className="text-sm text-slate-500">/ {fmt(staffStats.total)}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
            <span>{isBn ? `বিলম্ব: ${fmt(staffStats.late)}` : `Late: ${staffStats.late}`}</span>
            <span>{isBn ? `ছুটি: ${fmt(staffStats.leave)}` : `Leave: ${staffStats.leave}`}</span>
            <span>{isBn ? `অচিহ্নিত: ${fmt(staffStats.unmarked)}` : `Unmarked: ${staffStats.unmarked}`}</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('staff')}
            className="mt-3 text-xs font-semibold text-indigo-700 hover:text-indigo-900"
          >
            {isBn ? 'স্টাফ হাজিরা খুলুন →' : 'Open Staff Register →'}
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{isBn ? 'বায়োমেট্রিক ডিভাইস' : 'Biometric Terminals'}</span>
            <Cpu className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">
              {fmt(devices.filter((d) => d.status === 'connected').length)}
            </span>
            <span className="text-sm text-slate-500">
              / {fmt(devices.length)} {isBn ? 'সংযুক্ত' : 'connected'}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-600">
            {!isDesktop
              ? isBn
                ? 'ওয়েব মোড — ম্যানুয়াল হাজিরা সক্রিয়'
                : 'Web/PWA mode — manual attendance active'
              : devices.length === 0
              ? isBn
                ? 'কোনো ডিভাইস যুক্ত করা হয়নি'
                : 'No terminal configured yet'
              : isBn
              ? 'রিয়েল-টাইম পুশ ও ক্যাচ-আপ প্রস্তুত'
              : 'Live push & catch-up ready'}
          </p>
          <button
            type="button"
            onClick={() => onNavigateTab('devices')}
            className="mt-3 text-xs font-semibold text-indigo-700 hover:text-indigo-900"
          >
            {isBn ? 'ডিভাইস ব্যবস্থাপনা →' : 'Manage Devices →'}
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{isBn ? 'আজকের বায়োমেট্রিক পাঞ্চ' : "Today's Biometric Punches"}</span>
            <Activity className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900">{fmt(totalEventsToday)}</span>
            <span className="text-xs text-slate-500">{fmt(todayDate)}</span>
          </div>
          <div className="mt-2 text-xs text-slate-600">
            {unknownCount > 0 ? (
              <span className="text-amber-700 font-medium inline-flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {isBn ? `${fmt(unknownCount)}টি অশনাক্ত ইউজার আইডি` : `${unknownCount} unmapped user IDs`}
              </span>
            ) : (
              <span className="text-emerald-700 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {isBn ? 'সব রেকর্ড যাচাইকৃত' : 'All mapped cleanly'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('reports')}
            className="mt-3 text-xs font-semibold text-indigo-700 hover:text-indigo-900"
          >
            {isBn ? 'রিপোর্ট ও প্রিন্ট →' : 'Reports & Export →'}
          </button>
        </div>
      </div>

      {/* Connected Devices Health Strip */}
      {devices.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              {isBn ? 'টার্মিনাল স্ট্যাটাস' : 'Terminal Status'}
            </h3>
            <span className="text-xs text-slate-500">
              {isBn ? 'অটোমেটিক রিকানেক্ট ও নিরাপদ লগ সিঙ্ক' : 'Auto-reconnect & read-only catch-up'}
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {devices.map((dev) => (
              <div key={dev.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {dev.status === 'connected' ? (
                    <Wifi className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <WifiOff className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                  <div>
                    <div className="text-sm font-medium text-slate-900">
                      {dev.name}{' '}
                      <span className="text-xs font-normal text-slate-500">
                        ({dev.host}:{dev.port})
                      </span>
                    </div>
                    <div className="text-xs text-slate-500">
                      {dev.model || 'ZKTeco'} {dev.firmware ? `• ${dev.firmware}` : ''}
                      {dev.lastSyncAt
                        ? ` • ${isBn ? 'সর্বশেষ সিঙ্ক' : 'Last sync'}: ${new Date(dev.lastSyncAt).toLocaleTimeString()}`
                        : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 text-xs font-medium rounded-full ${
                      dev.status === 'connected'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : dev.status === 'error'
                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                        : 'bg-slate-100 text-slate-600 border border-slate-200'
                    }`}
                  >
                    {dev.status}
                  </span>
                  {isDesktop && (
                    <button
                      type="button"
                      disabled={syncingDeviceId === dev.id}
                      onClick={() => onSyncDevice(dev.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingDeviceId === dev.id ? 'animate-spin' : ''}`} />
                      {isBn ? 'সিঙ্ক' : 'Sync'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Punch Stream Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {isBn ? 'আজকের সাম্প্রতিক পাঞ্চ লগ' : "Today's Live Punch Stream"}
            </h3>
            <p className="text-xs text-slate-500">
              {isBn
                ? 'বায়োমেট্রিক ডিভাইস থেকে প্রাপ্ত কাঁচা ইভেন্ট (অপরিবর্তনীয় রেকর্ড)'
                : 'Immutable raw events captured from biometric terminals'}
            </p>
          </div>
          <span className="text-xs text-slate-500 flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" />
            {fmt(recentEvents.length)} {isBn ? 'টি ইভেন্ট' : 'events'}
          </span>
        </div>

        {recentEvents.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            {isBn
              ? 'আজ এখনো কোনো বায়োমেট্রিক পাঞ্চ পাওয়া যায়নি। ডিভাইস সংযুক্ত থাকলে পাঞ্চ হওয়ার সাথে সাথে এখানে দেখা যাবে।'
              : 'No biometric punches recorded today yet. Live punches will appear here automatically once a terminal is connected.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'সময়' : 'Time'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'ডিভাইস আইডি' : 'Device ID'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'ব্যক্তি' : 'Person'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'ধরণ' : 'Type'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'অবস্থা' : 'Punch'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'উৎস' : 'Source'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentEvents.slice(0, 30).map((ev) => {
                  const mappedName =
                    ev.personId && ev.personType !== 'unknown'
                      ? personNameMap.get(`${ev.personType}|${ev.personId}`)
                      : null;
                  return (
                    <tr key={ev.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                        {ev.punchedAt.slice(11, 19) || ev.punchedAt}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{ev.deviceUserId}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">
                        {mappedName || (
                          <span className="text-amber-700 text-xs">
                            {isBn ? 'অশনাক্ত (ম্যাপিং প্রয়োজন)' : 'Unmapped user'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 capitalize">{ev.personType}</td>
                      <td className="px-4 py-2.5 text-xs">
                        <span
                          className={`px-2 py-0.5 rounded-full font-medium ${
                            ev.punchState === 1
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {ev.punchState === 1 ? 'OUT' : 'IN'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">
                        {ev.source === 'biometric_live'
                          ? isBn ? 'লাইভ' : 'Live'
                          : isBn ? 'সিঙ্ক' : 'Catch-up'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
