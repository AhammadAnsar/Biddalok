import React, { useState } from 'react';
import { Calendar, Check, FileEdit, Plus, Save, Trash2, X } from 'lucide-react';
import type {
  AttendanceCorrectionLog,
  AttendancePersonType,
  AttendanceShiftRule,
  AttendanceStudioSettings,
  StaffMember,
  Student,
} from '../../../types';
import type { Holiday, LeaveRequest, LeaveType } from '../../../types/staffHr';
import {
  applyAuditedAttendanceCorrection,
  createLeaveRequest,
  decideLeaveRequest,
  deleteHoliday,
  saveAttendanceShift,
  saveAttendanceStudioSettings,
  saveHoliday,
} from '../../../services/attendance/attendanceStudioService';
import { applyHolidayPackForYear } from '../../../services/attendance/holidayCalendarPackService';
import { getLocalDateString } from '../../../services/attendance/attendanceRulesEngine';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { toast } from '../../../utils/toast';

interface LeaveAndCorrectionsTabProps {
  isBn: boolean;
  canManage: boolean;
  canCorrect: boolean;
  canManageDevices: boolean;
  students: Student[];
  staff: StaffMember[];
  leaveRequests: LeaveRequest[];
  holidays: Holiday[];
  shifts: AttendanceShiftRule[];
  settings: AttendanceStudioSettings;
  correctionLogs: AttendanceCorrectionLog[];
  onRefresh: () => Promise<void>;
}

const WEEKDAYS = [
  { day: 0, bn: 'রবি', en: 'Sun' },
  { day: 1, bn: 'সোম', en: 'Mon' },
  { day: 2, bn: 'মঙ্গল', en: 'Tue' },
  { day: 3, bn: 'বুধ', en: 'Wed' },
  { day: 4, bn: 'বৃহঃ', en: 'Thu' },
  { day: 5, bn: 'শুক্র', en: 'Fri' },
  { day: 6, bn: 'শনি', en: 'Sat' },
];

export const LeaveAndCorrectionsTab: React.FC<LeaveAndCorrectionsTabProps> = ({
  isBn,
  canManage,
  canCorrect,
  canManageDevices,
  students,
  staff,
  leaveRequests,
  holidays,
  shifts,
  settings,
  correctionLogs,
  onRefresh,
}) => {
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));
  const [section, setSection] = useState<'leaves' | 'corrections' | 'holidays' | 'rules'>('leaves');

  // Leave Request Form
  const [lvStaffId, setLvStaffId] = useState(staff[0]?.id || '');
  const [lvType, setLvType] = useState<LeaveType>('casual');
  const [lvStart, setLvStart] = useState(getLocalDateString());
  const [lvEnd, setLvEnd] = useState(getLocalDateString());
  const [lvReason, setLvReason] = useState('');

  // Audited Correction Form
  const [corrType, setCorrType] = useState<AttendancePersonType>('student');
  const [corrPersonId, setCorrPersonId] = useState('');
  const [corrDate, setCorrDate] = useState(getLocalDateString());
  const [corrStatus, setCorrStatus] = useState<'present' | 'absent' | 'late' | 'leave' | 'half_day'>('present');
  const [corrIn, setCorrIn] = useState('');
  const [corrOut, setCorrOut] = useState('');
  const [corrReason, setCorrReason] = useState('');

  // Holiday Form
  const [holDate, setHolDate] = useState(getLocalDateString());
  const [holName, setHolName] = useState('');
  const [holType, setHolType] = useState<'public' | 'institution'>('institution');
  const [holScope, setHolScope] = useState<'all' | 'students' | 'staff'>('all');
  const [holIsWorkingDay, setHolIsWorkingDay] = useState(false);
  const [packYear, setPackYear] = useState(() => Number(getLocalDateString().slice(0, 4)) || new Date().getFullYear());

  // Rules & Shift State
  const activeShift = shifts[0];
  const [shiftStart, setShiftStart] = useState(activeShift?.startTime || '09:00');
  const [shiftEnd, setShiftEnd] = useState(activeShift?.endTime || '16:00');
  const [shiftGrace, setShiftGrace] = useState(String(activeShift?.graceMinutes ?? 15));
  const [shiftEarly, setShiftEarly] = useState(String(activeShift?.earlyLeaveMinutes ?? 15));
  const [shiftMinOutGap, setShiftMinOutGap] = useState(String(activeShift?.minOutGapMinutes ?? 30));
  const [shiftClosing, setShiftClosing] = useState(activeShift?.closingTime || '11:30');
  const [weeklyOff, setWeeklyOff] = useState<number[]>(settings.weeklyHolidays);
  const [stipendPct, setStipendPct] = useState<string>(
    settings.stipendMinAttendancePct !== null ? String(settings.stipendMinAttendancePct) : ''
  );

  const handleAddLeave = async () => {
    try {
      await createLeaveRequest({
        staffId: lvStaffId,
        startDate: lvStart,
        endDate: lvEnd,
        type: lvType,
        reason: lvReason || 'Leave application',
      });
      setLvReason('');
      await onRefresh();
      toast.success(isBn ? 'ছুটির আবেদন যুক্ত হয়েছে।' : 'Leave request submitted.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to submit leave request');
    }
  };

  const handleDecideLeave = async (id: string, status: 'approved' | 'rejected') => {
    try {
      await decideLeaveRequest(id, status);
      await onRefresh();
      toast.success(isBn ? 'ছুটির অবস্থা হালনাগাদ হয়েছে।' : `Leave ${status}.`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update leave');
    }
  };

  const handleApplyCorrection = async () => {
    if (!corrPersonId) {
      toast.error(isBn ? 'ব্যক্তি নির্বাচন করুন।' : 'Select a person.');
      return;
    }
    const person =
      corrType === 'student'
        ? students.find((s) => s.id === corrPersonId)
        : staff.find((s) => s.id === corrPersonId);
    try {
      await applyAuditedAttendanceCorrection({
        personType: corrType,
        personId: corrPersonId,
        personName: person ? person.nameBn || person.name : corrPersonId,
        classId: corrType === 'student' ? (person as Student | undefined)?.classId : undefined,
        sectionId: corrType === 'student' ? (person as Student | undefined)?.sectionId : undefined,
        date: corrDate,
        newStatus: corrStatus,
        newInTime: corrIn || undefined,
        newOutTime: corrOut || undefined,
        reason: corrReason,
      });
      setCorrReason('');
      await onRefresh();
      toast.success(isBn ? 'সংশোধন অডিট লগসহ সংরক্ষিত হয়েছে।' : 'Correction saved with audit trail.');
    } catch (err: any) {
      toast.error(err?.message || 'Correction failed');
    }
  };

  const handleAddHoliday = async () => {
    if (!holName.trim()) {
      toast.error(isBn ? 'ছুটির নাম লিখুন।' : 'Enter holiday name.');
      return;
    }
    try {
      await saveHoliday({
        date: holDate,
        name: holName.trim(),
        nameBn: holName.trim(),
        type: holType,
        isWorkingDay: holIsWorkingDay,
        appliesTo: holScope,
      });
      setHolName('');
      setHolIsWorkingDay(false);
      await onRefresh();
      toast.success(
        holIsWorkingDay
          ? isBn
            ? 'বিশেষ কার্যদিবস যুক্ত হয়েছে।'
            : 'Special working day saved.'
          : isBn
          ? 'ছুটির দিন যুক্ত হয়েছে।'
          : 'Holiday saved.'
      );
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save holiday');
    }
  };

  const handleApplyHolidayPack = async () => {
    try {
      const res = await applyHolidayPackForYear('bd_national_fixed', packYear);
      await onRefresh();
      toast.success(
        isBn
          ? `${toBengaliNumber(packYear)} সালের জাতীয় ছুটি যুক্ত হয়েছে (নতুন: ${toBengaliNumber(res.added)}, পূর্বের: ${toBengaliNumber(res.skipped)})`
          : `Loaded ${packYear} national holidays (added: ${res.added}, preserved existing: ${res.skipped})`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load holiday pack');
    }
  };

  const handleSaveRules = async () => {
    try {
      if (activeShift) {
        await saveAttendanceShift({
          ...activeShift,
          startTime: shiftStart,
          endTime: shiftEnd,
          graceMinutes: Math.max(0, Number(shiftGrace) || 0),
          earlyLeaveMinutes: Math.max(0, Number(shiftEarly) || 0),
          minOutGapMinutes: Math.max(5, Number(shiftMinOutGap) || 30),
          closingTime: shiftClosing,
        });
      }
      const parsedStipend = stipendPct.trim() === '' ? null : Math.min(100, Math.max(0, Number(stipendPct)));
      await saveAttendanceStudioSettings({
        weeklyHolidays: weeklyOff,
        stipendMinAttendancePct: Number.isFinite(parsedStipend as number) ? parsedStipend : null,
      });
      await onRefresh();
      toast.success(isBn ? 'শিফট ও হাজিরা নীতিমালা সংরক্ষিত হয়েছে।' : 'Shift & attendance rules saved.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save rules');
    }
  };

  const staffNameMap = new Map(staff.map((s) => [s.id, isBn ? s.nameBn || s.name : s.name || s.nameBn]));

  return (
    <div className="space-y-4">
      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'leaves', bn: 'ছুটির আবেদন', en: 'Leave Requests' },
          { id: 'corrections', bn: 'অডিটেড সংশোধন', en: 'Audited Corrections' },
          { id: 'holidays', bn: 'ছুটির ক্যালেন্ডার', en: 'Holiday Calendar' },
          { id: 'rules', bn: 'শিফট ও নীতিমালা', en: 'Shifts & Rules' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setSection(item.id as any)}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
              section === item.id
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {isBn ? item.bn : item.en}
          </button>
        ))}
      </div>

      {section === 'leaves' && (
        <div className="space-y-4">
          {canManage && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'শিক্ষক/স্টাফ' : 'Staff'}</label>
                <select value={lvStaffId} onChange={(e) => setLvStaffId(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>{isBn ? s.nameBn || s.name : s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'ধরণ' : 'Type'}</label>
                <select value={lvType} onChange={(e) => setLvType(e.target.value as LeaveType)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                  <option value="casual">{isBn ? 'নৈমিত্তিক' : 'Casual'}</option>
                  <option value="sick">{isBn ? 'চিকিৎসা' : 'Sick'}</option>
                  <option value="earned">{isBn ? 'অর্জিত' : 'Earned'}</option>
                  <option value="maternity">{isBn ? 'মাতৃত্বকালীন' : 'Maternity'}</option>
                  <option value="unpaid">{isBn ? 'বিনা বেতন' : 'Unpaid'}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'শুরু' : 'From'}</label>
                <input type="date" value={lvStart} onChange={(e) => setLvStart(e.target.value)} className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'শেষ' : 'To'}</label>
                <input type="date" value={lvEnd} onChange={(e) => setLvEnd(e.target.value)} className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg" />
              </div>
              <button
                type="button"
                onClick={handleAddLeave}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700"
              >
                <Plus className="w-3.5 h-3.5" />
                {isBn ? 'আবেদন যুক্ত' : 'Submit'}
              </button>
              <div className="md:col-span-6">
                <input
                  type="text"
                  value={lvReason}
                  onChange={(e) => setLvReason(e.target.value)}
                  placeholder={isBn ? 'ছুটির কারণ...' : 'Reason for leave...'}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'স্টাফ' : 'Staff'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'তারিখ' : 'Dates'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'ধরণ ও কারণ' : 'Type & Reason'}</th>
                  <th className="px-4 py-2.5 font-semibold">{isBn ? 'অবস্থা' : 'Status'}</th>
                  <th className="px-4 py-2.5 font-semibold text-right">{isBn ? 'পদক্ষেপ' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {leaveRequests.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500 text-xs">
                      {isBn ? 'কোনো ছুটির আবেদন নেই।' : 'No leave requests found.'}
                    </td>
                  </tr>
                ) : (
                  leaveRequests.map((lv) => (
                    <tr key={lv.id}>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{staffNameMap.get(lv.staffId) || lv.staffId}</td>
                      <td className="px-4 py-2.5 text-xs font-mono text-slate-700">{lv.startDate} → {lv.endDate}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">
                        <span className="font-semibold capitalize">{lv.type}</span> — {lv.reason}
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        <span className={`px-2 py-0.5 rounded-full font-medium ${
                          lv.status === 'approved' ? 'bg-emerald-50 text-emerald-700' :
                          lv.status === 'rejected' ? 'bg-rose-50 text-rose-700' :
                          'bg-amber-50 text-amber-700'
                        }`}>{lv.status}</span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {lv.status === 'pending' && canManage && (
                          <div className="inline-flex gap-1.5">
                            <button type="button" onClick={() => handleDecideLeave(lv.id, 'approved')} className="p-1 rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100" title="Approve">
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button type="button" onClick={() => handleDecideLeave(lv.id, 'rejected')} className="p-1 rounded bg-rose-50 text-rose-700 hover:bg-rose-100" title="Reject">
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'corrections' && (
        <div className="space-y-4">
          {canCorrect && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <FileEdit className="w-4 h-4 text-slate-500" />
                {isBn ? 'অডিটেড হাজিরা সংশোধন (কারণ আবশ্যক)' : 'Audited Attendance Correction (Reason Mandatory)'}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
                <select value={corrType} onChange={(e) => { setCorrType(e.target.value as AttendancePersonType); setCorrPersonId(''); }} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                  <option value="student">{isBn ? 'শিক্ষার্থী' : 'Student'}</option>
                  <option value="staff">{isBn ? 'শিক্ষক/স্টাফ' : 'Staff'}</option>
                </select>
                <select value={corrPersonId} onChange={(e) => setCorrPersonId(e.target.value)} className="md:col-span-2 px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                  <option value="">{isBn ? 'ব্যক্তি নির্বাচন করুন...' : 'Select person...'}</option>
                  {(corrType === 'student' ? students : staff).map((p: any) => (
                    <option key={p.id} value={p.id}>
                      {isBn ? p.nameBn || p.name : p.name} ({p.studentId || p.customStaffId || p.roll || p.id.slice(-4)})
                    </option>
                  ))}
                </select>
                <input type="date" value={corrDate} onChange={(e) => setCorrDate(e.target.value)} className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg" />
                <select value={corrStatus} onChange={(e) => setCorrStatus(e.target.value as any)} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                  <option value="present">{isBn ? 'উপস্থিত' : 'Present'}</option>
                  <option value="late">{isBn ? 'বিলম্ব' : 'Late'}</option>
                  <option value="leave">{isBn ? 'ছুটি' : 'Leave'}</option>
                  <option value="absent">{isBn ? 'অনুপস্থিত' : 'Absent'}</option>
                </select>
                <button type="button" onClick={handleApplyCorrection} className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800">
                  {isBn ? 'সংশোধন সংরক্ষণ' : 'Save Correction'}
                </button>
                <input type="time" value={corrIn} onChange={(e) => setCorrIn(e.target.value)} className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg" title="IN Time" />
                <input type="time" value={corrOut} onChange={(e) => setCorrOut(e.target.value)} className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg" title="OUT Time" />
                <input
                  type="text"
                  value={corrReason}
                  onChange={(e) => setCorrReason(e.target.value)}
                  placeholder={isBn ? 'সংশোধনের সুনির্দিষ্ট কারণ লিখুন (আবশ্যক)...' : 'Mandatory audit reason for correction...'}
                  className="md:col-span-4 px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 text-xs font-semibold text-slate-700">
              {isBn ? 'অপরিবর্তনীয় সংশোধন অডিট ইতিহাস' : 'Immutable Correction Audit Trail'} ({fmt(correctionLogs.length)})
            </div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2 font-semibold">{isBn ? 'সময়' : 'Timestamp'}</th>
                  <th className="px-4 py-2 font-semibold">{isBn ? 'ব্যক্তি ও তারিখ' : 'Person & Date'}</th>
                  <th className="px-4 py-2 font-semibold">{isBn ? 'পরিবর্তন' : 'Change'}</th>
                  <th className="px-4 py-2 font-semibold">{isBn ? 'কারণ' : 'Reason'}</th>
                  <th className="px-4 py-2 font-semibold">{isBn ? 'সম্পাদনকারী' : 'Actor'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {correctionLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      {isBn ? 'কোনো ম্যানুয়াল সংশোধন রেকর্ড নেই।' : 'No manual corrections recorded yet.'}
                    </td>
                  </tr>
                ) : (
                  correctionLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-2 font-mono text-slate-500">{log.createdAt.slice(0, 16).replace('T', ' ')}</td>
                      <td className="px-4 py-2 font-medium text-slate-900">{log.personName || log.personId} ({log.date})</td>
                      <td className="px-4 py-2 font-mono">{log.previousStatus || 'unmarked'} → {log.newStatus}</td>
                      <td className="px-4 py-2 text-slate-700">{log.reason}</td>
                      <td className="px-4 py-2 text-slate-600">{log.actorName}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'holidays' && (
        <div className="space-y-4">
          {canManageDevices && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">
                    {isBn ? 'বাংলাদেশ জাতীয় ছুটি প্যাক (নন-ডিস্ট্রাকটিভ)' : 'Bangladesh Official National Holiday Pack'}
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    {isBn
                      ? 'নির্বাচিত বছরের নির্ধারিত জাতীয় ছুটিগুলো যোগ করে; পূর্বের কাস্টম ছুটি অক্ষুণ্ণ থাকে।'
                      : 'Imports fixed national holidays for the selected year without overwriting custom entries.'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={2020}
                    max={2040}
                    value={packYear}
                    onChange={(e) => setPackYear(Number(e.target.value) || new Date().getFullYear())}
                    className="w-20 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={handleApplyHolidayPack}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{isBn ? 'জাতীয় ছুটি লোড করুন' : 'Load National Pack'}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'তারিখ' : 'Date'}</label>
                  <input type="date" value={holDate} onChange={(e) => setHolDate(e.target.value)} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
                </div>
                <div className="flex-1 min-w-[200px]">
                  <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'ছুটি / বিশেষ দিনের নাম' : 'Holiday / Day Name'}</label>
                  <input type="text" value={holName} onChange={(e) => setHolName(e.target.value)} placeholder={isBn ? 'যেমন: স্বাধীনতা দিবস' : 'e.g. Independence Day'} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'ধরণ' : 'Type'}</label>
                  <select value={holType} onChange={(e) => setHolType(e.target.value as any)} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                    <option value="public">{isBn ? 'সরকারি ছুটি' : 'Public Holiday'}</option>
                    <option value="institution">{isBn ? 'প্রতিষ্ঠানের ছুটি' : 'Institution Holiday'}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'প্রযোজ্য' : 'Applies To'}</label>
                  <select value={holScope} onChange={(e) => setHolScope(e.target.value as any)} className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg">
                    <option value="all">{isBn ? 'সকলের জন্য' : 'All (Students & Staff)'}</option>
                    <option value="students">{isBn ? 'শুধু শিক্ষার্থী' : 'Students Only'}</option>
                    <option value="staff">{isBn ? 'শুধু শিক্ষক/স্টাফ' : 'Staff/Office Only'}</option>
                  </select>
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 pb-2">
                  <input
                    type="checkbox"
                    checked={holIsWorkingDay}
                    onChange={(e) => setHolIsWorkingDay(e.target.checked)}
                  />
                  <span>{isBn ? 'বিশেষ কার্যদিবস' : 'Special Working Day'}</span>
                </label>
                <button type="button" onClick={handleAddHoliday} className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer">
                  <Calendar className="w-3.5 h-3.5" />
                  {isBn ? 'যুক্ত করুন' : 'Add Entry'}
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {holidays.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">{isBn ? 'কোনো ছুটি যুক্ত করা হয়নি।' : 'No holidays added yet.'}</div>
            ) : (
              holidays.map((h) => (
                <div key={h.id} className="px-4 py-2.5 flex items-center justify-between text-sm gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-slate-600">{h.date}</span>
                    <span className="font-medium text-slate-900">{isBn ? h.nameBn || h.name : h.name}</span>
                    {h.isWorkingDay ? (
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        {isBn ? 'বিশেষ কার্যদিবস' : 'Special Working Day'}
                      </span>
                    ) : null}
                    {h.appliesTo && h.appliesTo !== 'all' ? (
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        {h.appliesTo === 'students'
                          ? isBn
                            ? 'শুধু শিক্ষার্থী'
                            : 'Students Only'
                          : isBn
                          ? 'শুধু স্টাফ'
                          : 'Staff Only'}
                      </span>
                    ) : null}
                  </div>
                  {canManageDevices && (
                    <button
                      type="button"
                      onClick={async () => { await deleteHoliday(h.id); await onRefresh(); }}
                      className="p-1.5 text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {section === 'rules' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'শিফট শুরুর সময়' : 'Shift Start Time'}</label>
              <input type="time" value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'শিফট শেষের সময়' : 'Shift End Time'}</label>
              <input type="time" value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'অনুপস্থিত ঘোষণার শেষ সময় (Closing)' : 'Closing Rule Time'}</label>
              <input type="time" value={shiftClosing} onChange={(e) => setShiftClosing(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'বিলম্ব গ্রেস (মিনিট)' : 'Late Grace (minutes)'}</label>
              <input type="number" value={shiftGrace} onChange={(e) => setShiftGrace(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'ন্যূনতম OUT ব্যবধান (মিনিট)' : 'Min Gap for OUT (minutes)'}</label>
              <input type="number" value={shiftMinOutGap} onChange={(e) => setShiftMinOutGap(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{isBn ? 'উপবৃত্তি ন্যূনতম হাজিরা % (ঐচ্ছিক)' : 'Stipend Min Attendance % (Optional)'}</label>
              <input type="number" min={0} max={100} value={stipendPct} onChange={(e) => setStipendPct(e.target.value)} placeholder={isBn ? 'নির্ধারিত নয়' : 'Not configured'} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-2">
              {isBn ? 'সাপ্তাহিক ছুটি (কনফিগারযোগ্য)' : 'Weekly Holidays (Configurable)'}
            </label>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((w) => {
                const active = weeklyOff.includes(w.day);
                return (
                  <button
                    key={w.day}
                    type="button"
                    onClick={() =>
                      setWeeklyOff((prev) =>
                        prev.includes(w.day) ? prev.filter((d) => d !== w.day) : [...prev, w.day]
                      )
                    }
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border ${
                      active ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    {isBn ? w.bn : w.en}
                  </button>
                );
              })}
            </div>
          </div>

          {canManageDevices && (
            <button
              type="button"
              onClick={handleSaveRules}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800"
            >
              <Save className="w-3.5 h-3.5" />
              {isBn ? 'নীতিমালা সংরক্ষণ করুন' : 'Save Rules'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
