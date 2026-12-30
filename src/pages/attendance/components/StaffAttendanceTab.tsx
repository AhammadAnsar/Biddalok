import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, Search } from 'lucide-react';
import type { Institution, StaffMember } from '../../../types';
import type { AttendanceStatus, StaffAttendanceRecord } from '../../../types/staffHr';
import { bulkMarkAttendance, markAttendance } from '../../../services/hrService';
import {
  exportAttendanceExcel,
  exportAttendanceSummaryPdf,
} from '../../../services/attendance/attendancePdfExporter';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { toast } from '../../../utils/toast';

interface StaffAttendanceTabProps {
  isBn: boolean;
  institution?: Institution | null;
  staff: StaffMember[];
  selectedDate: string;
  onDateChange: (date: string) => void;
  records: StaffAttendanceRecord[];
  actorName: string;
  canManage: boolean;
  onRefresh: () => Promise<void>;
}

export const StaffAttendanceTab: React.FC<StaffAttendanceTabProps> = ({
  isBn,
  institution,
  staff,
  selectedDate,
  onDateChange,
  records,
  actorName,
  canManage,
  onRefresh,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'teaching' | 'non_teaching'>('all');
  const [savingId, setSavingId] = useState<string | null>(null);
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  const recordMap = useMemo(() => {
    const m = new Map<string, StaffAttendanceRecord>();
    for (const r of records) m.set(r.staffId, r);
    return m;
  }, [records]);

  const filteredStaff = useMemo(() => {
    const q = search.trim().toLowerCase();
    return staff.filter((s) => {
      if (typeFilter !== 'all' && s.staffType !== typeFilter) return false;
      if (!q) return true;
      return (
        (s.name || '').toLowerCase().includes(q) ||
        (s.nameBn || '').toLowerCase().includes(q) ||
        (s.customStaffId || '').toLowerCase().includes(q) ||
        (s.designation || '').toLowerCase().includes(q) ||
        (s.designationBn || '').toLowerCase().includes(q)
      );
    });
  }, [staff, typeFilter, search]);

  const handleMark = async (staffId: string, status: AttendanceStatus) => {
    setSavingId(staffId);
    try {
      const existing = recordMap.get(staffId);
      await markAttendance(
        staffId,
        selectedDate,
        status,
        existing?.inTime || (status === 'present' || status === 'late' ? new Date().toTimeString().slice(0, 5) : ''),
        existing?.outTime || '',
        'manual',
        actorName,
        existing?.correctionReason || ''
      );
      await onRefresh();
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'হাজিরা সংরক্ষণ ব্যর্থ হয়েছে' : 'Failed to save attendance'));
    } finally {
      setSavingId(null);
    }
  };

  const handleMarkUnmarkedPresent = async () => {
    const unmarked = filteredStaff.filter((s) => !recordMap.has(s.id));
    if (unmarked.length === 0) {
      toast.error(isBn ? 'কোনো অচিহ্নিত স্টাফ নেই।' : 'No unmarked staff remaining.');
      return;
    }
    const nowHHmm = new Date().toTimeString().slice(0, 5);
    try {
      await bulkMarkAttendance(
        unmarked.map((s) => ({ staffId: s.id, status: 'present', inTime: nowHHmm })),
        selectedDate,
        actorName
      );
      await onRefresh();
      toast.success(isBn ? `${fmt(unmarked.length)} জন উপস্থিত চিহ্নিত হয়েছে` : `Marked ${unmarked.length} staff present`);
    } catch (err: any) {
      toast.error(err?.message || 'Bulk mark failed');
    }
  };

  const handleExportPdf = async () => {
    await exportAttendanceSummaryPdf({
      institution,
      staff,
      isBn,
      title: isBn ? 'শিক্ষক ও কর্মচারী দৈনিক হাজিরা রেজিস্টার' : 'Teachers & Staff Daily Attendance Register',
      subtitle: isBn ? `তারিখ: ${fmt(selectedDate)}` : `Date: ${selectedDate}`,
      columns: [
        { header: isBn ? 'আইডি' : 'ID', width: '70px', align: 'center' },
        { header: isBn ? 'নাম' : 'Name', width: '160px', align: 'left' },
        { header: isBn ? 'পদবি' : 'Designation', width: '120px', align: 'left' },
        { header: isBn ? 'প্রবেশ' : 'IN', width: '65px', align: 'center' },
        { header: isBn ? 'প্রস্থান' : 'OUT', width: '65px', align: 'center' },
        { header: isBn ? 'অবস্থা' : 'Status', width: '80px', align: 'center' },
        { header: isBn ? 'উৎস' : 'Source', width: '70px', align: 'center' },
      ],
      rows: filteredStaff.map((s) => {
        const rec = recordMap.get(s.id);
        return [
          s.customStaffId || '—',
          isBn ? s.nameBn || s.name : s.name || s.nameBn,
          isBn ? s.designationBn || s.designation : s.designation || s.designationBn,
          rec?.inTime || '—',
          rec?.outTime || '—',
          rec?.status || (isBn ? 'অচিহ্নিত' : 'Unmarked'),
          rec?.source || '—',
        ];
      }),
      filename: `staff-attendance-${selectedDate}.pdf`,
    });
  };

  const handleExportExcel = async () => {
    await exportAttendanceExcel({
      filename: `staff-attendance-${selectedDate}.xlsx`,
      sheetName: 'StaffAttendance',
      rows: filteredStaff.map((s) => {
        const rec = recordMap.get(s.id);
        return {
          ID: s.customStaffId || '',
          Name: isBn ? s.nameBn || s.name : s.name || s.nameBn,
          Designation: isBn ? s.designationBn || s.designation : s.designation || s.designationBn,
          Date: selectedDate,
          Status: rec?.status || 'unmarked',
          InTime: rec?.inTime || '',
          OutTime: rec?.outTime || '',
          Source: rec?.source || '',
        };
      }),
    });
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => onDateChange(e.target.value)}
            className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-800"
          />
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-800"
          >
            <option value="all">{isBn ? 'সকল স্টাফ' : 'All Staff'}</option>
            <option value="teaching">{isBn ? 'শিক্ষক' : 'Teaching'}</option>
            <option value="non_teaching">{isBn ? 'কর্মচারী' : 'Non-Teaching'}</option>
          </select>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isBn ? 'নাম বা আইডি খুঁজুন...' : 'Search name or ID...'}
              className="pl-8 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-800 w-52"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <button
              type="button"
              onClick={handleMarkUnmarkedPresent}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {isBn ? 'অচিহ্নিত সবাই উপস্থিত' : 'Mark Unmarked Present'}
            </button>
          )}
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
          >
            <Download className="w-3.5 h-3.5" />
            PDF
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Excel
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="px-4 py-2.5 font-semibold">{isBn ? 'আইডি' : 'ID'}</th>
                <th className="px-4 py-2.5 font-semibold">{isBn ? 'নাম ও পদবি' : 'Name & Designation'}</th>
                <th className="px-4 py-2.5 font-semibold">{isBn ? 'প্রবেশ (IN)' : 'IN'}</th>
                <th className="px-4 py-2.5 font-semibold">{isBn ? 'প্রস্থান (OUT)' : 'OUT'}</th>
                <th className="px-4 py-2.5 font-semibold">{isBn ? 'উৎস' : 'Source'}</th>
                <th className="px-4 py-2.5 font-semibold text-right">{isBn ? 'হাজিরা অবস্থা' : 'Status'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStaff.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    {isBn ? 'কোনো শিক্ষক বা কর্মচারী পাওয়া যায়নি।' : 'No teachers or staff found.'}
                  </td>
                </tr>
              ) : (
                filteredStaff.map((s) => {
                  const rec = recordMap.get(s.id);
                  const status = rec?.status || 'unmarked';
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">
                        {s.customStaffId || s.pdsId || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">
                          {isBn ? s.nameBn || s.name : s.name || s.nameBn}
                        </div>
                        <div className="text-xs text-slate-500">
                          {isBn ? s.designationBn || s.designation : s.designation || s.designationBn}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                        {rec?.inTime || '—'}
                        {rec?.isLate && (
                          <span className="ml-1.5 text-[11px] text-amber-700 font-sans">
                            ({isBn ? 'বিলম্ব' : 'Late'})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                        {rec?.outTime || '—'}
                        {rec?.isEarlyLeave && (
                          <span className="ml-1.5 text-[11px] text-amber-700 font-sans">
                            ({isBn ? 'আগে প্রস্থান' : 'Early'})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">
                        {rec?.source === 'biometric'
                          ? isBn ? 'বায়োমেট্রিক' : 'Biometric'
                          : rec?.source
                          ? isBn ? 'ম্যানুয়াল' : 'Manual'
                          : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          {(['present', 'late', 'leave', 'absent'] as AttendanceStatus[]).map((st) => {
                            const active = status === st;
                            const label =
                              st === 'present'
                                ? isBn ? 'উপস্থিত' : 'P'
                                : st === 'late'
                                ? isBn ? 'বিলম্ব' : 'L'
                                : st === 'leave'
                                ? isBn ? 'ছুটি' : 'LV'
                                : isBn ? 'অনু.' : 'A';
                            const cls = active
                              ? st === 'present'
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : st === 'late'
                                ? 'bg-amber-600 text-white border-amber-600'
                                : st === 'leave'
                                ? 'bg-sky-600 text-white border-sky-600'
                                : 'bg-rose-600 text-white border-rose-600'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50';
                            return (
                              <button
                                key={st}
                                type="button"
                                disabled={!canManage || savingId === s.id}
                                onClick={() => handleMark(s.id, st)}
                                className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors disabled:opacity-50 ${cls}`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
