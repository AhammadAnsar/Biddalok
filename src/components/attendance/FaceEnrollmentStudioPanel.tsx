import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardList,
  Lock,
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

export const FaceEnrollmentStudioPanel: React.FC = () => {
  const institution = useAppStore((s) => s.institution);
  const students = useAppStore((s) => s.students);
  const staff = useAppStore((s) => s.staff);
  const classes = useAppStore((s) => s.academicClasses) || [];
  const sections = useAppStore((s) => s.academicSections) || [];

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
  const [showAuditLogs, setShowAuditLogs] = useState(false);

  const [activeTarget, setActiveTarget] = useState<FaceEnrollmentTarget | null>(null);
  const [bulkQueue, setBulkQueue] = useState<FaceEnrollmentTarget[]>([]);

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
      setBanner({ type: 'err', text: err?.message || 'Failed to load Face Enrollment Studio data.' });
    } finally {
      setLoading(false);
    }
  }, [institutionId]);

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
        text: 'ফেস রিকগনিশন নীতিমালা সংরক্ষিত হয়েছে। / Face recognition settings saved.',
      });
    } catch (err: any) {
      setBanner({
        type: 'err',
        text: err?.message || 'অনুমতি নেই বা সেটিংস সংরক্ষণে ত্রুটি হয়েছে। / Unable to save settings.',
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
          const status = tpl?.status === 'active' ? 'enrolled' : tpl?.status === 'revoked' ? 'revoked' : 'unenrolled';
          return {
            personType: 'staff' as const,
            personId: s.id,
            displayName: s.nameBn || s.name,
            subtitle: [s.designationBn || s.designation, s.customStaffId].filter(Boolean).join(' • '),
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
        const status = tpl?.status === 'active' ? 'enrolled' : tpl?.status === 'revoked' ? 'revoked' : 'unenrolled';
        return {
          personType: 'student' as const,
          personId: s.id,
          displayName: s.nameBn || s.name,
          subtitle: [
            cls ? cls.nameBn || cls.name : s.class,
            sec ? sec.nameBn || sec.name : s.section,
            s.roll ? `রোল ${s.roll}` : '',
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
  }, [classes, classFilter, personTab, searchQuery, sections, staff, statusFilter, students, templateMap]);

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
        text: 'বর্তমান তালিকায় এনরোলমেন্ট বাকি থাকা কোনো সদস্য নেই। / No unenrolled persons in the current filtered list.',
      });
      return;
    }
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
    }
  };

  const handleModalClose = () => {
    setActiveTarget(null);
    setBulkQueue([]);
  };

  return (
    <div className="space-y-4">
      {/* Governance & Policy Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <UserCheck className="h-5 w-5 text-emerald-600" />
              <h3 className="text-base font-bold text-slate-900">
                অন-ডিভাইস ফেস রিকগনিশন ও এনরোলমেন্ট স্টুডিও / On-Device Face Enrollment Studio
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              সম্পূর্ণ অফলাইন ও ডিভাইস-ভিত্তিক (YuNet + SFace ONNX, zero cloud API)। ডিফল্টভাবে বন্ধ থাকে; শুধুমাত্র প্রতিষ্ঠানের অ্যাডমিন সুস্পষ্ট সম্মতিসহ চালু করতে পারবেন।
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 font-semibold text-emerald-800">
              শিক্ষক/কর্মচারী: {activeStaffCount}
            </span>
            <span className="rounded-full bg-sky-50 border border-sky-200 px-2.5 py-1 font-semibold text-sky-800">
              শিক্ষার্থী: {activeStudentCount}
            </span>
          </div>
        </div>

        {!platformProtected && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              এই ব্রাউজার কনটেক্সটে WebCrypto এনক্রিপশন উপলব্ধ নয়; সুরক্ষিত HTTPS বা Biddalok ডেস্কটপ অ্যাপ ছাড়া অফলাইন ফেস মোড নিষ্ক্রিয় থাকবে।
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

        {/* Feature Gates */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.enabled}
              disabled={savingSettings}
              onChange={(e) => handleUpdateSettings({ enabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
            />
            <div className="text-xs">
              <div className="font-semibold text-slate-900">ফেস হাজিরা সক্রিয় করুন</div>
              <div className="text-slate-500">Enable On-Device Face Mode (OFF by default)</div>
            </div>
          </label>

          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.staffPilotEnabled}
              disabled={savingSettings || !settings.enabled}
              onChange={(e) => handleUpdateSettings({ staffPilotEnabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
            />
            <div className="text-xs">
              <div className="font-semibold text-slate-900">শিক্ষক/কর্মচারী পাইলট</div>
              <div className="text-slate-500">Supervised Staff Pilot (QR + Face 1:1)</div>
            </div>
          </label>

          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.studentOptInEnabled}
              disabled={savingSettings || !settings.enabled}
              onChange={(e) => handleUpdateSettings({ studentOptInEnabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
            />
            <div className="text-xs">
              <div className="font-semibold text-slate-900">শিক্ষার্থী অপ্ট-ইন (অভিভাবকের সম্মতি)</div>
              <div className="text-slate-500">Student Opt-In (Guardian consent mandatory)</div>
            </div>
          </label>

          <label className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/60 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.faceOnly1NEnabled}
              disabled={savingSettings || !settings.enabled}
              onChange={(e) => handleUpdateSettings({ faceOnly1NEnabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-600"
            />
            <div className="text-xs">
              <div className="font-semibold text-amber-900">শুধু ফেস (1:N) — পরীক্ষামূলক</div>
              <div className="text-amber-700">Enable only after local pilot validation</div>
            </div>
          </label>
        </div>

        {/* Calibrated Thresholds */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="rounded-xl border border-slate-200 px-3 py-2 text-xs">
            <div className="flex items-center justify-between font-medium text-slate-700 mb-1">
              <span className="inline-flex items-center gap-1">
                <Settings2 className="h-3.5 w-3.5 text-slate-500" /> ম্যাচ থ্রেশহোল্ড (Match)
              </span>
              <span className="font-mono font-bold text-slate-900">{settings.matchThreshold.toFixed(2)}</span>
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

          <div className="rounded-xl border border-slate-200 px-3 py-2 text-xs">
            <div className="flex items-center justify-between font-medium text-slate-700 mb-1">
              <span>অস্পষ্টতা মার্জিন (Margin)</span>
              <span className="font-mono font-bold text-slate-900">{settings.marginThreshold.toFixed(2)}</span>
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

          <div className="rounded-xl border border-slate-200 px-3 py-2 text-xs">
            <div className="flex items-center justify-between font-medium text-slate-700 mb-1">
              <span>ন্যূনতম লাইভনেস (PAD)</span>
              <span className="font-mono font-bold text-slate-900">{settings.minLivenessScore.toFixed(2)}</span>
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

      {/* Enrollment Roster Workspace */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setPersonTab('staff')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                personTab === 'staff' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              শিক্ষক ও কর্মচারী ({staff.length})
            </button>
            <button
              type="button"
              onClick={() => setPersonTab('student')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                personTab === 'student' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              শিক্ষার্থী ({students.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={startSequentialBulkEnrollment}
              disabled={!platformProtected}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              ধারাবাহিক বাল্ক এনরোলমেন্ট / Sequential Bulk
            </button>
            <button
              type="button"
              onClick={() => setShowAuditLogs((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              সম্মতি অডিট লগ ({auditLogs.length})
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="নাম, রোল বা আইডি খুঁজুন... / Search..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs text-slate-800"
            />
          </div>

          {personTab === 'student' ? (
            <select
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
            >
              <option value="all">সকল শ্রেণি / All Classes</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameBn || c.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 text-emerald-600" />
              AES-256-GCM এনক্রিপ্টেড টেমপ্লেট (কোনো ছবি সংরক্ষিত নয়)
            </div>
          )}

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
          >
            <option value="all">সকল অবস্থা / All Status</option>
            <option value="enrolled">এনরোল্ড / Enrolled</option>
            <option value="unenrolled">এনরোল বাকি / Not Enrolled</option>
            <option value="revoked">বাতিল / Revoked</option>
          </select>
        </div>

        {/* Roster Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">নাম ও পরিচয় / Person</th>
                <th className="px-3.5 py-2.5 font-semibold">অবস্থা / Status</th>
                <th className="px-3.5 py-2.5 font-semibold">সম্মতি / Consent</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">অ্যাকশন / Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                    তথ্য লোড হচ্ছে... / Loading...
                  </td>
                </tr>
              ) : filteredRoster.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                    কোনো সদস্য পাওয়া যায়নি। / No matching records found.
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
                          <ShieldCheck className="h-3 w-3" /> সক্রিয় ({row.tpl?.embeddingCount || 0} স্যাম্পল)
                        </span>
                      ) : row.status === 'revoked' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          বাতিল (Revoked)
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                          এনরোল করা হয়নি
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-600">
                      {row.tpl?.consentGivenBy ? (
                        <div>
                          <div className="font-medium text-slate-800">{row.tpl.consentGivenBy}</div>
                          <div className="text-[10px] text-slate-500">{row.tpl.consentType}</div>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setBulkQueue([]);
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
                        {row.status === 'enrolled' ? 'পরিচালনা / Re-enroll' : 'এনরোল করুন'}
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
              সম্মতি ও বায়োমেট্রিক অডিট লগ (অপরিবর্তনীয়) / Immutable Consent & Biometric Audit Log
            </h4>
            <span className="text-[11px] text-slate-500">সর্বশেষ {auditLogs.length}টি রেকর্ড</span>
          </div>
          <div className="overflow-x-auto max-h-64 rounded-lg border border-slate-200">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="px-3 py-2">সময়</th>
                  <th className="px-3 py-2">অ্যাকশন</th>
                  <th className="px-3 py-2">ব্যক্তি আইডি</th>
                  <th className="px-3 py-2">অপারেটর</th>
                  <th className="px-3 py-2">বিবরণ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                      এখনো কোনো অডিট লগ নেই।
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-3 py-1.5 whitespace-nowrap text-slate-600">
                        {new Date(log.timestamp).toLocaleString()}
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

      {/* Shared Enrollment Modal */}
      <FaceEnrollmentModal
        open={Boolean(activeTarget)}
        institutionId={institutionId}
        target={activeTarget}
        existingTemplate={
          activeTarget ? templateMap.get(`${activeTarget.personType}:${activeTarget.personId}`) || null : null
        }
        onClose={handleModalClose}
        onCompleted={handleModalCompleted}
      />
    </div>
  );
};
