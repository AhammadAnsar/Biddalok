import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardList,
  Play,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type {
  AttendancePersonType,
  FaceConsentAuditLog,
  FaceRecognitionSettings,
  FaceTemplateRecord,
} from '../../types';
import {
  listFaceConsentLogs,
  listFaceTemplates,
  loadFaceRecognitionSettings,
  saveFaceRecognitionSettings,
} from '../../services/attendance/faceEnrollmentService';
import { DEFAULT_FACE_RECOGNITION_SETTINGS } from '../../services/attendance/faceMatcher';
import { FaceEnrollmentModal, type FaceEnrollmentTarget } from './FaceEnrollmentModal';
import { canProtectFaceTemplatesOnPlatform } from '../../services/attendance/faceTemplateCrypto';
import { toBengaliNumber } from '../../utils/bengaliUtils';

export const FaceEnrollmentStudioPanel: React.FC = () => {
  const language = useAppStore((s) => s.language);
  const institution = useAppStore((s) => s.institution);
  const students = useAppStore((s) => s.students);
  const staff = useAppStore((s) => s.staff);
  const classes = useAppStore((s) => s.academicClasses) || [];
  const sections = useAppStore((s) => s.academicSections) || [];

  const isBn = language === 'bn';
  const fmtNum = useCallback((n: number | string) => (isBn ? toBengaliNumber(n) : String(n)), [isBn]);
  const institutionId = institution?.id || institution?.eiin || 'default_institution';

  const [settings, setSettings] = useState<FaceRecognitionSettings>(DEFAULT_FACE_RECOGNITION_SETTINGS);
  const [templates, setTemplates] = useState<FaceTemplateRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<FaceConsentAuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [personTab, setPersonTab] = useState<AttendancePersonType>('staff');
  const [searchQuery, setSearchQuery] = useState('');
  const [classFilter, setClassFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enrolled' | 'unenrolled' | 'revoked'>('all');
  const [showPolicySettings, setShowPolicySettings] = useState(false);
  const [showAuditLogs, setShowAuditLogs] = useState(false);

  const [activeTarget, setActiveTarget] = useState<FaceEnrollmentTarget | null>(null);
  const [bulkQueue, setBulkQueue] = useState<FaceEnrollmentTarget[]>([]);
  const [bulkTotal, setBulkTotal] = useState(0);
  const [preferredMobileScannerId, setPreferredMobileScannerId] = useState<string>('');

  const platformProtected = canProtectFaceTemplatesOnPlatform();

  const reloadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, tpls, logs] = await Promise.all([
        loadFaceRecognitionSettings(),
        listFaceTemplates(institutionId),
        listFaceConsentLogs(institutionId),
      ]);
      setSettings(cfg);
      setTemplates(tpls);
      setAuditLogs(logs.slice(0, 60));
    } catch (err: any) {
      setBanner({
        type: 'err',
        text: err?.message || (isBn ? 'ফেস এনরোলমেন্ট তথ্য লোড করা যায়নি।' : 'Failed to load face enrollment data.'),
      });
    } finally {
      setLoading(false);
    }
  }, [institutionId, isBn]);

  useEffect(() => {
    void reloadAll();
  }, [reloadAll]);

  const templateMap = useMemo(() => {
    const map = new Map<string, FaceTemplateRecord>();
    for (const t of templates) {
      map.set(`${t.personType}:${t.personId}`, t);
    }
    return map;
  }, [templates]);

  const activeStaffCount = useMemo(
    () => templates.filter((t) => t.personType === 'staff' && t.status === 'active').length,
    [templates]
  );
  const activeStudentCount = useMemo(
    () => templates.filter((t) => t.personType === 'student' && t.status === 'active').length,
    [templates]
  );

  const handleUpdateSettings = async (patch: Partial<FaceRecognitionSettings>) => {
    setSavingSettings(true);
    setBanner(null);
    try {
      const updated = await saveFaceRecognitionSettings(patch);
      setSettings(updated);
      setBanner({
        type: 'ok',
        text: isBn ? 'ফেস রিকগনিশন নীতিমালা সংরক্ষিত হয়েছে।' : 'Face recognition policy saved.',
      });
    } catch (err: any) {
      setBanner({
        type: 'err',
        text: err?.message || (isBn ? 'সেটিংস সংরক্ষণে ত্রুটি হয়েছে।' : 'Unable to save settings.'),
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const filteredRoster = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (personTab === 'staff') {
      return staff
        .filter((s) => (s.status || 'active') === 'active' || s.status === 'on_leave')
        .map((s) => {
          const tpl = templateMap.get(`staff:${s.id}`) || null;
          const status =
            tpl?.status === 'active' ? 'enrolled' : tpl?.status === 'revoked' ? 'revoked' : 'unenrolled';
          return {
            personType: 'staff' as const,
            personId: s.id,
            displayName: isBn ? s.nameBn || s.name : s.name || s.nameBn || s.id,
            subtitle: [isBn ? s.designationBn || s.designation : s.designation || s.designationBn, s.customStaffId]
              .filter(Boolean)
              .join(' • '),
            defaultGuardianName: undefined,
            tpl,
            status,
          };
        })
        .filter((row) => {
          if (statusFilter !== 'all' && row.status !== statusFilter) return false;
          if (!q) return true;
          return (
            row.displayName.toLowerCase().includes(q) ||
            row.subtitle.toLowerCase().includes(q) ||
            row.personId.toLowerCase().includes(q)
          );
        });
    }

    return students
      .filter((s) => (s.status || 'active') === 'active')
      .filter((s) => classFilter === 'all' || s.classId === classFilter || s.class === classFilter)
      .map((s) => {
        const cls = classes.find((c) => c.id === s.classId || c.name === s.class);
        const sec = sections.find((secItem) => secItem.id === s.sectionId || secItem.name === s.section);
        const tpl = templateMap.get(`student:${s.id}`) || null;
        const status =
          tpl?.status === 'active' ? 'enrolled' : tpl?.status === 'revoked' ? 'revoked' : 'unenrolled';
        return {
          personType: 'student' as const,
          personId: s.id,
          displayName: isBn ? s.nameBn || s.name : s.name || s.nameBn || s.id,
          subtitle: [
            cls ? (isBn ? cls.nameBn || cls.name : cls.name || cls.nameBn) : s.class,
            sec ? (isBn ? sec.nameBn || sec.name : sec.name || sec.nameBn) : s.section,
            s.roll ? (isBn ? `রোল ${toBengaliNumber(s.roll)}` : `Roll ${s.roll}`) : '',
          ]
            .filter(Boolean)
            .join(' • '),
          defaultGuardianName: s.guardianName || s.fatherName || s.motherName || '',
          tpl,
          status,
        };
      })
      .filter((row) => {
        if (statusFilter !== 'all' && row.status !== statusFilter) return false;
        if (!q) return true;
        return (
          row.displayName.toLowerCase().includes(q) ||
          row.subtitle.toLowerCase().includes(q) ||
          row.personId.toLowerCase().includes(q)
        );
      });
  }, [classes, classFilter, isBn, personTab, searchQuery, sections, staff, statusFilter, students, templateMap]);

  const startSequentialBulkEnrollment = () => {
    const unenrolled = filteredRoster
      .filter((r) => r.status !== 'enrolled')
      .map((r) => ({
        personType: r.personType,
        personId: r.personId,
        displayName: r.displayName,
        subtitle: r.subtitle,
        defaultGuardianName: r.defaultGuardianName,
      }));
    if (unenrolled.length === 0) {
      setBanner({
        type: 'ok',
        text: isBn
          ? 'বর্তমান তালিকায় এনরোলমেন্ট বাকি থাকা কোনো সদস্য নেই।'
          : 'Everyone in the current filtered list is already enrolled.',
      });
      return;
    }
    setBulkTotal(unenrolled.length);
    setActiveTarget(unenrolled[0]);
    setBulkQueue(unenrolled.slice(1));
  };

  const handleModalCompleted = async () => {
    await reloadAll();
    if (bulkQueue.length > 0) {
      const [next, ...rest] = bulkQueue;
      setActiveTarget(next);
      setBulkQueue(rest);
    } else {
      setActiveTarget(null);
      setBulkTotal(0);
    }
  };

  const handleModalClose = () => {
    setActiveTarget(null);
    setBulkQueue([]);
    setBulkTotal(0);
  };

  const bulkProgress =
    bulkTotal > 1 ? { current: bulkTotal - bulkQueue.length, total: bulkTotal } : null;

  return (
    <div className="space-y-4">
      {/* Compact Header Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
              <UserCheck className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {isBn ? 'ফেস এনরোলমেন্ট' : 'Face Enrollment'}
              </h3>
              <p className="text-xs text-slate-500">
                {isBn
                  ? `শিক্ষক/কর্মচারী: ${fmtNum(activeStaffCount)} • শিক্ষার্থী: ${fmtNum(activeStudentCount)} • অবস্থা: ${settings.enabled ? 'চালু' : 'বন্ধ'}`
                  : `Staff: ${activeStaffCount} • Students: ${activeStudentCount} • Status: ${settings.enabled ? 'Enabled' : 'Disabled'}`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={startSequentialBulkEnrollment}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Play className="h-3.5 w-3.5" />
              {isBn ? 'ধারাবাহিক এনরোলমেন্ট' : 'Sequential Enrollment'}
            </button>
            <button
              type="button"
              onClick={() => setShowPolicySettings((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                showPolicySettings
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              {isBn ? 'নীতিমালা' : 'Policy'}
            </button>
            <button
              type="button"
              onClick={() => setShowAuditLogs((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                showAuditLogs
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <ClipboardList className="h-3.5 w-3.5" />
              {isBn ? `অডিট লগ (${fmtNum(auditLogs.length)})` : `Audit Log (${auditLogs.length})`}
            </button>
          </div>
        </div>

        {!platformProtected && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              {isBn
                ? 'এই ব্রাউজারে এনক্রিপশন উপলব্ধ নয়। ওয়েবক্যাম এনরোলমেন্টের জন্য HTTPS বা ডেস্কটপ অ্যাপ ব্যবহার করুন।'
                : 'WebCrypto encryption is unavailable in this browser context. Use HTTPS or the desktop app.'}
            </span>
          </div>
        )}

        {banner && (
          <div
            className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
              banner.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {banner.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {/* Collapsible Policy & Threshold Settings */}
        {showPolicySettings && (
          <div className="border-t border-slate-200 pt-3 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  disabled={savingSettings}
                  onChange={(e) => handleUpdateSettings({ enabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
                />
                <div>
                  <div className="font-semibold text-slate-900">
                    {isBn ? 'ফেস হাজিরা চালু করুন' : 'Enable Face Attendance'}
                  </div>
                  <div className="text-slate-500">
                    {isBn ? 'ডিফল্টভাবে বন্ধ থাকে' : 'Disabled by default'}
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={settings.staffPilotEnabled}
                  disabled={savingSettings || !settings.enabled}
                  onChange={(e) => handleUpdateSettings({ staffPilotEnabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
                />
                <div>
                  <div className="font-semibold text-slate-900">
                    {isBn ? 'শিক্ষক ও কর্মচারী মোড' : 'Staff Pilot Mode'}
                  </div>
                  <div className="text-slate-500">
                    {isBn ? 'QR ও ফেস যাচাই (১:১)' : 'QR + Face verification (1:1)'}
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={settings.studentOptInEnabled}
                  disabled={savingSettings || !settings.enabled}
                  onChange={(e) => handleUpdateSettings({ studentOptInEnabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
                />
                <div>
                  <div className="font-semibold text-slate-900">
                    {isBn ? 'শিক্ষার্থী অপ্ট-ইন' : 'Student Opt-In'}
                  </div>
                  <div className="text-slate-500">
                    {isBn ? 'অভিভাবকের সম্মতি বাধ্যতামূলক' : 'Guardian consent required'}
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/60 p-3 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={settings.faceOnly1NEnabled}
                  disabled={savingSettings || !settings.enabled}
                  onChange={(e) => handleUpdateSettings({ faceOnly1NEnabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-600"
                />
                <div>
                  <div className="font-semibold text-amber-900">
                    {isBn ? 'শুধু ফেস শনাক্তকরণ (১:N)' : 'Face-Only Mode (1:N)'}
                  </div>
                  <div className="text-amber-700">
                    {isBn ? 'পাইলট যাচাইয়ের পর চালু করুন' : 'Enable only after pilot validation'}
                  </div>
                </div>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl border border-slate-200 px-3 py-2">
                <div className="flex items-center justify-between font-medium text-slate-700 mb-1">
                  <span>{isBn ? 'ম্যাচ থ্রেশহোল্ড' : 'Match Threshold'}</span>
                  <span className="font-mono font-bold text-slate-900">{fmtNum(settings.matchThreshold.toFixed(2))}</span>
                </div>
                <input
                  type="range"
                  min="0.32"
                  max="0.70"
                  step="0.02"
                  value={settings.matchThreshold}
                  disabled={savingSettings}
                  onChange={(e) => handleUpdateSettings({ matchThreshold: Number(e.target.value) })}
                  className="w-full accent-emerald-600"
                />
              </div>

              <div className="rounded-xl border border-slate-200 px-3 py-2">
                <div className="flex items-center justify-between font-medium text-slate-700 mb-1">
                  <span>{isBn ? 'অস্পষ্টতা মার্জিন' : 'Ambiguity Margin'}</span>
                  <span className="font-mono font-bold text-slate-900">{fmtNum(settings.marginThreshold.toFixed(2))}</span>
                </div>
                <input
                  type="range"
                  min="0.03"
                  max="0.18"
                  step="0.01"
                  value={settings.marginThreshold}
                  disabled={savingSettings}
                  onChange={(e) => handleUpdateSettings({ marginThreshold: Number(e.target.value) })}
                  className="w-full accent-emerald-600"
                />
              </div>

              <div className="rounded-xl border border-slate-200 px-3 py-2">
                <div className="flex items-center justify-between font-medium text-slate-700 mb-1">
                  <span>{isBn ? 'ন্যূনতম লাইভনেস' : 'Minimum Liveness'}</span>
                  <span className="font-mono font-bold text-slate-900">{fmtNum(settings.minLivenessScore.toFixed(2))}</span>
                </div>
                <input
                  type="range"
                  min="0.40"
                  max="0.85"
                  step="0.05"
                  value={settings.minLivenessScore}
                  disabled={savingSettings}
                  onChange={(e) => handleUpdateSettings({ minLivenessScore: Number(e.target.value) })}
                  className="w-full accent-emerald-600"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Roster Table */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setPersonTab('staff')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                personTab === 'staff' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              {isBn ? `শিক্ষক ও কর্মচারী (${fmtNum(staff.length)})` : `Staff (${staff.length})`}
            </button>
            <button
              type="button"
              onClick={() => setPersonTab('student')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                personTab === 'student' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              {isBn ? `শিক্ষার্থী (${fmtNum(students.length)})` : `Students (${students.length})`}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isBn ? 'নাম, রোল বা আইডি খুঁজুন...' : 'Search name, roll, or ID...'}
                className="w-52 rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs text-slate-800"
              />
            </div>

            {personTab === 'student' && (
              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="all">{isBn ? 'সকল শ্রেণি' : 'All Classes'}</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {isBn ? c.nameBn || c.name : c.name || c.nameBn}
                  </option>
                ))}
              </select>
            )}

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="all">{isBn ? 'সকল অবস্থা' : 'All Status'}</option>
              <option value="enrolled">{isBn ? 'এনরোল্ড' : 'Enrolled'}</option>
              <option value="unenrolled">{isBn ? 'এনরোল বাকি' : 'Not Enrolled'}</option>
              <option value="revoked">{isBn ? 'বাতিল' : 'Revoked'}</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'নাম ও পরিচয়' : 'Person'}</th>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'অবস্থা' : 'Status'}</th>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'সম্মতি' : 'Consent'}</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">{isBn ? 'অ্যাকশন' : 'Action'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                    {isBn ? 'তথ্য লোড হচ্ছে...' : 'Loading records...'}
                  </td>
                </tr>
              ) : filteredRoster.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                    {isBn ? 'কোনো সদস্য পাওয়া যায়নি।' : 'No matching records found.'}
                  </td>
                </tr>
              ) : (
                filteredRoster.slice(0, 120).map((row) => (
                  <tr key={`${row.personType}:${row.personId}`} className="hover:bg-slate-50/80">
                    <td className="px-3.5 py-2.5">
                      <div className="font-semibold text-slate-900">{row.displayName}</div>
                      <div className="text-[11px] text-slate-500">{row.subtitle || row.personId}</div>
                    </td>
                    <td className="px-3.5 py-2.5">
                      {row.status === 'enrolled' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                          <ShieldCheck className="h-3 w-3" />
                          {isBn
                            ? `সক্রিয় (${fmtNum(row.tpl?.embeddingCount || 0)})`
                            : `Active (${row.tpl?.embeddingCount || 0})`}
                        </span>
                      ) : row.status === 'revoked' ? (
                        <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          {isBn ? 'বাতিল' : 'Revoked'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                          {isBn ? 'এনরোল বাকি' : 'Not Enrolled'}
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-600">
                      {row.tpl?.consentGivenBy ? (
                        <span className="font-medium text-slate-800">{row.tpl.consentGivenBy}</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setBulkQueue([]);
                          setBulkTotal(0);
                          setActiveTarget({
                            personType: row.personType,
                            personId: row.personId,
                            displayName: row.displayName,
                            subtitle: row.subtitle,
                            defaultGuardianName: row.defaultGuardianName,
                          });
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                      >
                        <Camera className="h-3.5 w-3.5" />
                        {row.status === 'enrolled'
                          ? isBn
                            ? 'পরিচালনা'
                            : 'Manage'
                          : isBn
                            ? 'এনরোল করুন'
                            : 'Enroll'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Immutable Consent Audit Log */}
      {showAuditLogs && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-slate-900">
              {isBn ? 'সম্মতি ও বায়োমেট্রিক অডিট লগ' : 'Consent & Biometric Audit Log'}
            </h4>
            <span className="text-[11px] text-slate-500">
              {isBn ? `সর্বশেষ ${fmtNum(auditLogs.length)}টি রেকর্ড` : `Latest ${auditLogs.length} entries`}
            </span>
          </div>
          <div className="overflow-x-auto max-h-64 rounded-lg border border-slate-200">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="px-3 py-2">{isBn ? 'সময়' : 'Time'}</th>
                  <th className="px-3 py-2">{isBn ? 'অ্যাকশন' : 'Action'}</th>
                  <th className="px-3 py-2">{isBn ? 'পরিচয়' : 'Person'}</th>
                  <th className="px-3 py-2">{isBn ? 'অপারেটর' : 'Operator'}</th>
                  <th className="px-3 py-2">{isBn ? 'বিবরণ' : 'Details'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                      {isBn ? 'এখনো কোনো অডিট লগ নেই।' : 'No audit log entries yet.'}
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-3 py-1.5 whitespace-nowrap text-slate-600">
                        {new Date(log.timestamp).toLocaleString(isBn ? 'bn-BD' : 'en-US')}
                      </td>
                      <td className="px-3 py-1.5 font-semibold text-slate-800">{log.action}</td>
                      <td className="px-3 py-1.5 font-mono text-slate-700">
                        {log.personType}:{log.personId}
                      </td>
                      <td className="px-3 py-1.5 text-slate-700">{log.actorName}</td>
                      <td className="px-3 py-1.5 text-slate-600">{log.details || log.consentRef || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Shared Enrollment Modal (Local Webcam + Trusted Connected Mobile) */}
      <FaceEnrollmentModal
        open={Boolean(activeTarget)}
        institutionId={institutionId}
        target={activeTarget}
        existingTemplate={
          activeTarget ? templateMap.get(`${activeTarget.personType}:${activeTarget.personId}`) || null : null
        }
        bulkProgress={bulkProgress}
        preferredMobileScannerId={preferredMobileScannerId}
        onPreferredMobileScannerChange={setPreferredMobileScannerId}
        onClose={handleModalClose}
        onCompleted={handleModalCompleted}
      />
    </div>
  );
};
