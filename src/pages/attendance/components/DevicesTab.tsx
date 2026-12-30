import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Fingerprint,
  Link2,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  AcademicClass,
  AttendanceDeviceRecord,
  AttendanceDeviceUserMap,
  AttendancePersonType,
  AttendanceRawEvent,
  DeviceConnectionTestResult,
  DeviceEnrollResult,
  StaffMember,
  Student,
} from '../../../types';
import {
  connectAttendanceDevice,
  deleteAttendanceDevice,
  disconnectAttendanceDevice,
  enrollDeviceUserFinger,
  fetchDeviceUsersFromTerminal,
  reconcileUnmappedTerminalUser,
  removeUserFromDeviceOnly,
  saveAttendanceDevice,
  syncAttendanceDeviceClock,
  syncAttendanceDeviceLogs,
  testAttendanceDevice,
  uploadPeopleToDevice,
} from '../../../services/attendance/attendanceStudioService';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { isActiveStudent } from '../../../utils/studentStatus';
import { toast } from '../../../utils/toast';

function allocateStableTerminalId(
  rawPrimaryId: string | undefined,
  canonicalId: string,
  personType: AttendancePersonType,
  usedIds: Set<string>
): string {
  const digits = (rawPrimaryId || '').replace(/\D/g, '');
  // Only accept canonical numeric IDs >= 4 digits (never bare 1-3 digit class roll)
  if (digits.length >= 4 && digits.length <= 9 && !usedIds.has(digits)) {
    usedIds.add(digits);
    return digits;
  }
  // Deterministic FNV-1a 32-bit hash scoped to stable numeric range (students: 5xxxxxxx, staff: 8xxxxxxx)
  let h = 2166136261;
  for (let i = 0; i < canonicalId.length; i++) {
    h ^= canonicalId.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const prefix = personType === 'staff' ? 80000000 : 50000000;
  let candidate = String(prefix + (h % 9999999));
  let bump = 1;
  while (usedIds.has(candidate)) {
    candidate = String(prefix + ((h + bump) % 9999999));
    bump++;
  }
  usedIds.add(candidate);
  return candidate;
}

interface DevicesTabProps {
  isBn: boolean;
  isDesktop: boolean;
  canManageDevices: boolean;
  devices: AttendanceDeviceRecord[];
  mappings: AttendanceDeviceUserMap[];
  students: Student[];
  staff: StaffMember[];
  classes: AcademicClass[];
  recentEvents: AttendanceRawEvent[];
  institutionName: string;
  onRefresh: () => Promise<void>;
}

const PAGE_SIZE = 25;

export const DevicesTab: React.FC<DevicesTabProps> = ({
  isBn,
  isDesktop,
  canManageDevices,
  devices,
  mappings,
  students,
  staff,
  classes,
  recentEvents,
  institutionName,
  onRefresh,
}) => {
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  // Guided Device Setup State (zero hardcoded production defaults)
  const [showAddForm, setShowAddForm] = useState(devices.length === 0);
  const [formName, setFormName] = useState('');
  const [formHost, setFormHost] = useState('');
  const [formPort, setFormPort] = useState('4370');
  const [formCommKey, setFormCommKey] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<DeviceConnectionTestResult | null>(null);
  const [savingDevice, setSavingDevice] = useState(false);

  // Selected Device & Mapping State
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(devices[0]?.id || '');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [personTab, setPersonTab] = useState<AttendancePersonType>('student');
  const [classFilter, setClassFilter] = useState<string>('all');
  const [personSearch, setPersonSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selectedPersonIds, setSelectedPersonIds] = useState<string[]>([]);
  const [enrollGuidance, setEnrollGuidance] = useState<{
    userId: string;
    name: string;
    result: DeviceEnrollResult;
  } | null>(null);

  // Unmapped User Reconciliation State
  const [reconcileTargetId, setReconcileTargetId] = useState<Record<string, string>>({});

  const activeDevice = useMemo(
    () => devices.find((d) => d.id === selectedDeviceId) || devices[0] || null,
    [devices, selectedDeviceId]
  );

  const activeMappings = useMemo(
    () => (activeDevice ? mappings.filter((m) => m.deviceId === activeDevice.id) : []),
    [mappings, activeDevice]
  );

  const mappedKeySet = useMemo(
    () => new Set(activeMappings.map((m) => `${m.personType}|${m.personId}`)),
    [activeMappings]
  );

  const unmappedDeviceUserIds = useMemo(() => {
    if (!activeDevice) return [];
    const mappedIds = new Set(activeMappings.map((m) => m.deviceUserId));
    const counts = new Map<string, number>();
    for (const ev of recentEvents) {
      if (ev.deviceId === activeDevice.id && ev.personType === 'unknown' && !mappedIds.has(ev.deviceUserId)) {
        counts.set(ev.deviceUserId, (counts.get(ev.deviceUserId) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([deviceUserId, count]) => ({ deviceUserId, count }));
  }, [activeDevice, activeMappings, recentEvents]);

  const candidatePeople = useMemo(() => {
    const q = personSearch.trim().toLowerCase();
    const usedIds = new Set(activeMappings.map((m) => m.deviceUserId));

    if (personTab === 'student') {
      return students
        .filter(isActiveStudent)
        .filter((s) => !mappedKeySet.has(`student|${s.id}`))
        .filter((s) => classFilter === 'all' || s.classId === classFilter)
        .filter((s) => {
          if (!q) return true;
          return (
            (s.name || '').toLowerCase().includes(q) ||
            (s.nameBn || '').toLowerCase().includes(q) ||
            (s.studentId || '').toLowerCase().includes(q) ||
            (s.roll || '').toLowerCase().includes(q)
          );
        })
        .map((s) => ({
          personType: 'student' as const,
          personId: s.id,
          suggestedDeviceUserId: allocateStableTerminalId(s.studentId, s.id, 'student', usedIds),
          displayName: s.name || s.nameBn || s.studentId || 'Student',
          labelBn: s.nameBn || s.name,
          code: s.studentId || s.roll || '',
        }));
    }
    return staff
      .filter((st) => !mappedKeySet.has(`staff|${st.id}`))
      .filter((st) => {
        if (!q) return true;
        return (
          (st.name || '').toLowerCase().includes(q) ||
          (st.nameBn || '').toLowerCase().includes(q) ||
          (st.customStaffId || '').toLowerCase().includes(q)
        );
      })
      .map((st) => ({
        personType: 'staff' as const,
        personId: st.id,
        suggestedDeviceUserId: allocateStableTerminalId(st.customStaffId || st.pdsId, st.id, 'staff', usedIds),
        displayName: st.name || st.nameBn || 'Staff',
        labelBn: st.nameBn || st.name,
        code: st.customStaffId || st.pdsId || '',
      }));
  }, [personTab, classFilter, personSearch, students, staff, mappedKeySet, activeMappings]);

  const totalPages = Math.max(1, Math.ceil(candidatePeople.length / PAGE_SIZE));
  const pagedCandidates = useMemo(
    () => candidatePeople.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
    [candidatePeople, page]
  );

  const handleTestConnection = async () => {
    if (!formHost.trim()) {
      toast.error(isBn ? 'ডিভাইসের IP ঠিকানা লিখুন।' : 'Enter the device IP address.');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testAttendanceDevice({
        vendor: 'zkteco_tcp',
        host: formHost.trim(),
        port: Number(formPort) || 4370,
        commKey: formCommKey,
      });
      setTestResult(res);
      if (res.ok) {
        toast.success(
          isBn
            ? `${res.model || 'ডিভাইস'} সংযোগ সফল (${fmt(res.connectMs || 0)} ms)`
            : `Connected to ${res.model || 'terminal'} (${res.connectMs || 0} ms)`
        );
      } else {
        toast.error(res.error || (isBn ? 'সংযোগ ব্যর্থ হয়েছে' : 'Connection failed'));
      }
    } catch (err: any) {
      toast.error(err?.message || 'Test failed');
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndConnect = async () => {
    if (!formName.trim() || !formHost.trim()) {
      toast.error(isBn ? 'ডিভাইসের নাম ও IP ঠিকানা আবশ্যক।' : 'Device name and IP are required.');
      return;
    }
    setSavingDevice(true);
    try {
      const saved = await saveAttendanceDevice({
        name: formName.trim(),
        vendor: 'zkteco_tcp',
        host: formHost.trim(),
        port: Number(formPort) || 4370,
        commKey: formCommKey,
        serialNumber: testResult?.serialNumber,
        model: testResult?.model,
        firmware: testResult?.firmware,
        platform: testResult?.platform,
        macAddress: testResult?.macAddress,
        userPacketSize: testResult?.userPacketSize,
        deviceTimeIso: testResult?.deviceTimeIso,
        clockOffsetSec: testResult?.clockOffsetSec,
        totalUsersOnDevice: testResult?.totalUsersOnDevice,
        totalFingersOnDevice: testResult?.totalFingersOnDevice,
        totalLogsOnDevice: testResult?.totalLogsOnDevice,
      });
      setSelectedDeviceId(saved.id);
      let connectedOk = false;
      if (isDesktop) {
        try {
          await connectAttendanceDevice(saved.id);
          connectedOk = true;
        } catch (e: any) {
          toast.error(
            e?.message ||
              (isBn
                ? 'ডিভাইস সংরক্ষিত হয়েছে, তবে লাইভ সংযোগ ব্যর্থ হয়েছে।'
                : 'Device saved, but live connection failed.')
          );
        }
      }
      setFormName('');
      setFormHost('');
      setFormCommKey('');
      setTestResult(null);
      setShowAddForm(false);
      await onRefresh();
      if (connectedOk) {
        toast.success(isBn ? 'ডিভাইস সংরক্ষিত ও সংযুক্ত হয়েছে।' : 'Device saved and connected.');
      } else if (!isDesktop) {
        toast.success(isBn ? 'ডিভাইস কনফিগারেশন সংরক্ষিত হয়েছে।' : 'Device configuration saved.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Save failed');
    } finally {
      setSavingDevice(false);
    }
  };

  const handleReconcileUnmapped = async (deviceUserId: string) => {
    if (!activeDevice) return;
    const rawTarget = reconcileTargetId[deviceUserId];
    if (!rawTarget) {
      toast.error(isBn ? 'সঠিক শিক্ষার্থী বা স্টাফ নির্বাচন করুন।' : 'Select a canonical person first.');
      return;
    }
    const [pType, pId] = rawTarget.split('|') as [AttendancePersonType, string];
    const person =
      pType === 'student'
        ? students.find((s) => s.id === pId)
        : staff.find((s) => s.id === pId);
    if (!person) return;
    setBusyAction(`rec_${deviceUserId}`);
    try {
      const res = await reconcileUnmappedTerminalUser({
        deviceId: activeDevice.id,
        deviceUserId,
        deviceUid: Number(deviceUserId) || 1,
        personType: pType,
        personId: pId,
        displayName: person.name || person.nameBn || deviceUserId,
        students,
        staff,
        institutionName,
      });
      await onRefresh();
      toast.success(
        isBn
          ? `ম্যাপিং সম্পন্ন: ${fmt(res.updatedRawCount)}টি পাঞ্চ পুনঃপ্রক্রিয়াকরণ হয়েছে।`
          : `Reconciled: ${res.updatedRawCount} punches linked (${res.derivedDays} day(s)).`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Reconciliation failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleConnect = async (dev: AttendanceDeviceRecord) => {
    setBusyAction(`conn_${dev.id}`);
    try {
      if (dev.status === 'connected') {
        await disconnectAttendanceDevice(dev.id);
        toast.success(isBn ? 'ডিভাইস বিচ্ছিন্ন করা হয়েছে।' : 'Device disconnected.');
      } else {
        await connectAttendanceDevice(dev.id);
        toast.success(isBn ? 'লাইভ হাজিরা সংযোগ চালু হয়েছে।' : 'Live attendance capture active.');
      }
      await onRefresh();
    } catch (err: any) {
      toast.error(err?.message || 'Connection action failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncLogs = async (dev: AttendanceDeviceRecord) => {
    setBusyAction(`sync_${dev.id}`);
    try {
      const res = await syncAttendanceDeviceLogs(dev.id, { students, staff, institutionName });
      await onRefresh();
      toast.success(
        isBn
          ? `সিঙ্ক সম্পন্ন: ${fmt(res.newEventsCount)}টি নতুন পাঞ্চ (${fmt(res.duplicateEventsCount)}টি ডুপ্লিকেট বাদ)`
          : `Sync complete: ${res.newEventsCount} new punches (${res.duplicateEventsCount} duplicates skipped)`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Sync failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncClock = async (dev: AttendanceDeviceRecord) => {
    if (
      !window.confirm(
        isBn
          ? `আপনি কি নিশ্চিতভাবে "${dev.name}" ডিভাইসের ঘড়ি এই কম্পিউটারের সময়ের সাথে সমন্বয় করতে চান?`
          : `Synchronize "${dev.name}" terminal clock with this computer's current time?`
      )
    ) {
      return;
    }
    setBusyAction(`clock_${dev.id}`);
    try {
      const res = await syncAttendanceDeviceClock(dev.id);
      await onRefresh();
      toast.success(isBn ? `ঘড়ি সমন্বয় হয়েছে: ${res.deviceTimeIso}` : `Clock synced: ${res.deviceTimeIso}`);
    } catch (err: any) {
      toast.error(err?.message || 'Clock sync failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadSelected = async () => {
    if (!activeDevice || selectedPersonIds.length === 0) return;
    const batch = candidatePeople
      .filter((p) => selectedPersonIds.includes(p.personId))
      .map((p) => ({
        personType: p.personType,
        personId: p.personId,
        deviceUserId: p.suggestedDeviceUserId,
        displayName: p.displayName,
      }));
    if (batch.length === 0) return;

    setBusyAction('upload_users');
    try {
      const res = await uploadPeopleToDevice(activeDevice.id, batch);
      setSelectedPersonIds([]);
      await onRefresh();
      if (res.errors.length > 0) {
        toast.error(
          isBn
            ? `${fmt(res.uploaded.length)} জন আপলোড হয়েছে, ${fmt(res.errors.length)} জন ব্যর্থ।`
            : `Uploaded ${res.uploaded.length}, failed ${res.errors.length}.`
        );
      } else {
        toast.success(
          isBn
            ? `${fmt(res.uploaded.length)} জন সফলভাবে ডিভাইসে আপলোড ও ম্যাপ হয়েছে।`
            : `Uploaded & mapped ${res.uploaded.length} people to terminal.`
        );
      }
    } catch (err: any) {
      toast.error(err?.message || 'User upload failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleEnrollFinger = async (mapping: AttendanceDeviceUserMap) => {
    setBusyAction(`enroll_${mapping.id}`);
    setEnrollGuidance(null);
    try {
      const res = await enrollDeviceUserFinger(mapping, 0);
      setEnrollGuidance({ userId: mapping.deviceUserId, name: mapping.displayName, result: res });
      await onRefresh();
      if (res.enrolled) {
        toast.success(isBn ? res.messageBn : res.message);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Enrollment request failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyTerminalCount = async (dev: AttendanceDeviceRecord) => {
    setBusyAction(`verify_${dev.id}`);
    try {
      const res = await fetchDeviceUsersFromTerminal(dev.id);
      await onRefresh();
      toast.success(
        isBn
          ? `টার্মিনালে ${fmt(res.sizes.users)} জন ব্যবহারকারী ও ${fmt(res.sizes.fingers)}টি ফিঙ্গারপ্রিন্ট রয়েছে।`
          : `Terminal has ${res.sizes.users} users and ${res.sizes.fingers} fingerprints.`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Terminal read failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveMapping = async (mapping: AttendanceDeviceUserMap) => {
    if (mapping.isDeviceAdmin) {
      toast.error(isBn ? 'সুরক্ষিত ডিভাইস অ্যাডমিন মুছা যাবে না।' : 'Protected device admin cannot be deleted.');
      return;
    }
    const ok = window.confirm(
      isBn
        ? `শুধুমাত্র বায়োমেট্রিক ডিভাইস থেকে "${mapping.displayName}" (ID: ${mapping.deviceUserId}) মুছে ফেলতে চান? বিদ্যালোকের শিক্ষার্থী/স্টাফ প্রোফাইল ও পূর্বের হাজিরা সম্পূর্ণ নিরাপদ থাকবে।`
        : `Remove "${mapping.displayName}" (ID: ${mapping.deviceUserId}) from the biometric terminal ONLY? Their Biddalok profile and historical attendance will remain intact.`
    );
    if (!ok) return;
    setBusyAction(`del_${mapping.id}`);
    try {
      await removeUserFromDeviceOnly(mapping);
      await onRefresh();
      toast.success(isBn ? 'ডিভাইস থেকে ব্যবহারকারী অপসারণ করা হয়েছে।' : 'Removed user from terminal.');
    } catch (err: any) {
      toast.error(err?.message || 'Delete failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteDevice = async (dev: AttendanceDeviceRecord) => {
    const ok = window.confirm(
      isBn
        ? `"${dev.name}" ডিভাইসটি তালিকা থেকে মুছে ফেলতে চান? পূর্বের হাজিরা রেকর্ড মুছবে না।`
        : `Remove "${dev.name}" from configured devices? Historical attendance records will be preserved.`
    );
    if (!ok) return;
    try {
      await deleteAttendanceDevice(dev.id);
      await onRefresh();
      toast.success(isBn ? 'ডিভাইস তালিকা থেকে সরানো হয়েছে।' : 'Device removed.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete device');
    }
  };

  return (
    <div className="space-y-5">
      {!isDesktop && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              {isBn ? 'ওয়েব/PWA মোড চালু আছে' : 'Running in Web/PWA Mode'}
            </p>
            <p className="text-xs text-amber-800 mt-0.5">
              {isBn
                ? 'সরাসরি TCP পোর্ট ৪৩৭০ বায়োমেট্রিক টার্মিনাল সংযোগ কেবল বিদ্যালোক Windows Desktop অ্যাপে কাজ করে। ওয়েব মোডে ম্যানুয়াল হাজিরা, ছুটি ও রিপোর্ট সম্পূর্ণ সক্রিয় আছে।'
                : 'Direct TCP port 4370 biometric terminal connections require the Biddalok Windows Desktop app. Manual attendance, leaves, and reports work normally in Web/PWA.'}
            </p>
          </div>
        </div>
      )}

      {/* Header & Add Terminal Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            {isBn ? 'বায়োমেট্রিক ডিভাইস ও ইউজার ম্যাপিং' : 'Biometric Terminals & User Mapping'}
          </h3>
          <p className="text-xs text-slate-500">
            {isBn
              ? 'ZKTeco TCP প্রোটোকল (ভেরিফাইড: K50-A) • কোনো বায়োমেট্রিক টেমপ্লেট সফটওয়্যারে কপি করা হয় না'
              : 'ZKTeco TCP Protocol (Verified: K50-A) • Biometric templates are never copied into Biddalok'}
          </p>
        </div>
        {canManageDevices && (
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="w-4 h-4" />
            {isBn ? 'নতুন ডিভাইস যুক্ত করুন' : 'Add Device'}
          </button>
        )}
      </div>

      {/* Guided Connection Flow */}
      {showAddForm && canManageDevices && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h4 className="text-sm font-semibold text-slate-900">
              {isBn ? 'ধাপে ধাপে ডিভাইস সংযোগ (Test → Save & Connect)' : 'Guided Device Setup (Test → Save & Connect)'}
            </h4>
            <span className="text-xs text-slate-500">ZKTeco TCP Adapter</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {isBn ? 'ডিভাইসের নাম' : 'Device Name'}
              </label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder={isBn ? 'যেমন: প্রধান গেট টার্মিনাল' : 'e.g. Main Gate Terminal'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {isBn ? 'IP ঠিকানা' : 'IP Address'}
              </label>
              <input
                type="text"
                value={formHost}
                onChange={(e) => setFormHost(e.target.value)}
                placeholder="192.168.0.201"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {isBn ? 'পোর্ট' : 'Port'}
              </label>
              <input
                type="number"
                value={formPort}
                onChange={(e) => setFormPort(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {isBn ? 'কমিউনিকেশন কী (Comm Key)' : 'Comm Key (Optional)'}
              </label>
              <input
                type="password"
                value={formCommKey}
                onChange={(e) => setFormCommKey(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
          </div>

          {testResult && (
            <div
              className={`rounded-lg p-3 text-xs border ${
                testResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              {testResult.ok ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-semibold inline-flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    {testResult.model} ({testResult.firmware})
                  </span>
                  <span>Serial: {testResult.serialNumber || '—'}</span>
                  <span>Users: {fmt(testResult.totalUsersOnDevice ?? 0)}</span>
                  <span>Logs: {fmt(testResult.totalLogsOnDevice ?? 0)}</span>
                  <span>Clock offset: {testResult.clockOffsetSec ?? 0}s</span>
                </div>
              ) : (
                <p>{testResult.error}</p>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={testing || !isDesktop}
              onClick={handleTestConnection}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 disabled:opacity-50"
            >
              <Wifi className="w-3.5 h-3.5" />
              {testing ? (isBn ? 'পরীক্ষা চলছে...' : 'Testing...') : isBn ? '১. সংযোগ পরীক্ষা করুন' : '1. Test Connection'}
            </button>
            <button
              type="button"
              disabled={savingDevice}
              onClick={handleSaveAndConnect}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Link2 className="w-3.5 h-3.5" />
              {savingDevice ? (isBn ? 'সংরক্ষণ হচ্ছে...' : 'Saving...') : isBn ? '২. সংরক্ষণ ও সংযুক্ত করুন' : '2. Save & Connect'}
            </button>
          </div>
        </div>
      )}

      {/* Configured Devices List */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {devices.map((dev) => {
          const isSelected = activeDevice?.id === dev.id;
          const clockDriftWarn = Math.abs(dev.clockOffsetSec || 0) > 60;
          return (
            <div
              key={dev.id}
              onClick={() => setSelectedDeviceId(dev.id)}
              className={`bg-white rounded-xl p-4 border cursor-pointer transition-colors ${
                isSelected ? 'border-indigo-500 ring-1 ring-indigo-500/20' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Cpu className="w-5 h-5 text-slate-600" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{dev.name}</div>
                    <div className="text-xs text-slate-500 font-mono">
                      {dev.host}:{dev.port} • {dev.model || 'ZKTeco'} {dev.serialNumber ? `• ${dev.serialNumber}` : ''}
                    </div>
                  </div>
                </div>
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
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 text-xs bg-slate-50 rounded-lg p-2.5">
                <div>
                  <span className="text-slate-500 block">{isBn ? 'ফার্মওয়্যার' : 'Firmware'}</span>
                  <span className="font-medium text-slate-800">{dev.firmware || '—'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{isBn ? 'ইউজার / ফিঙ্গার' : 'Users / Fingers'}</span>
                  <span className="font-medium text-slate-800">
                    {fmt(dev.totalUsersOnDevice ?? 0)} / {fmt(dev.totalFingersOnDevice ?? 0)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">{isBn ? 'মোট লগ / ঘড়ি' : 'Logs / Clock'}</span>
                  <span className={`font-medium ${clockDriftWarn ? 'text-amber-700' : 'text-slate-800'}`}>
                    {fmt(dev.totalLogsOnDevice ?? 0)} ({dev.clockOffsetSec ?? 0}s)
                  </span>
                </div>
              </div>

              {(dev.lastError || dev.lastErrorBn) && (
                <p className="mt-2 text-xs text-rose-700 bg-rose-50 border border-rose-100 rounded px-2.5 py-1.5">
                  {isBn ? dev.lastErrorBn || dev.lastError : dev.lastError || dev.lastErrorBn}
                </p>
              )}

              {canManageDevices && (
                <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  {isDesktop && (
                    <>
                      <button
                        type="button"
                        disabled={busyAction === `conn_${dev.id}`}
                        onClick={() => handleToggleConnect(dev)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                      >
                        {dev.status === 'connected' ? <WifiOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5" />}
                        {dev.status === 'connected' ? (isBn ? 'বিচ্ছিন্ন' : 'Disconnect') : isBn ? 'সংযুক্ত করুন' : 'Connect'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === `sync_${dev.id}`}
                        onClick={() => handleSyncLogs(dev)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busyAction === `sync_${dev.id}` ? 'animate-spin' : ''}`} />
                        {isBn ? 'লগ সিঙ্ক' : 'Sync Logs'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === `clock_${dev.id}`}
                        onClick={() => handleSyncClock(dev)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        {isBn ? 'ঘড়ি সিঙ্ক' : 'Sync Clock'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === `verify_${dev.id}`}
                        onClick={() => handleVerifyTerminalCount(dev)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                      >
                        {isBn ? 'যাচাই' : 'Verify'}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDeleteDevice(dev)}
                    className="ml-auto inline-flex items-center gap-1 px-2 py-1.5 text-xs text-rose-600 hover:bg-rose-50 rounded-lg"
                    title={isBn ? 'ডিভাইস সরান' : 'Remove device'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Unmapped Terminal User Reconciliation Panel */}
      {activeDevice && canManageDevices && unmappedDeviceUserIds.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
          <div className="text-sm font-semibold text-amber-950">
            {isBn
              ? `অশনাক্ত টার্মিনাল ইউজার সমন্বয় (${fmt(unmappedDeviceUserIds.length)}টি আইডি)`
              : `Unmapped Terminal User Reconciliation (${unmappedDeviceUserIds.length} IDs)`}
          </div>
          <p className="text-xs text-amber-900">
            {isBn
              ? 'নিচের টার্মিনাল আইডিগুলো বিদ্যমান শিক্ষার্থী বা স্টাফের সাথে যুক্ত করুন। পূর্বের পাঞ্চগুলো নিরাপদে পুনঃপ্রক্রিয়াকরণ হবে (কোনো ঐতিহাসিক SMS পাঠানো হবে না)।'
              : 'Link these terminal IDs to existing student or staff profiles. Historical punches will be reprocessed safely without sending historical SMS.'}
          </p>
          <div className="space-y-2">
            {unmappedDeviceUserIds.map((u) => (
              <div key={u.deviceUserId} className="bg-white border border-amber-200 rounded-lg p-2.5 flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-slate-900 min-w-[100px]">
                  ID: {u.deviceUserId} ({fmt(u.count)})
                </span>
                <select
                  value={reconcileTargetId[u.deviceUserId] || ''}
                  onChange={(e) =>
                    setReconcileTargetId((prev) => ({ ...prev, [u.deviceUserId]: e.target.value }))
                  }
                  className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                >
                  <option value="">{isBn ? 'বিদ্যমান ব্যক্তি নির্বাচন করুন...' : 'Select existing person...'}</option>
                  <optgroup label={isBn ? 'শিক্ষার্থী' : 'Students'}>
                    {students.filter(isActiveStudent).map((s) => (
                      <option key={s.id} value={`student|${s.id}`}>
                        {isBn ? s.nameBn || s.name : s.name} ({s.studentId || s.roll})
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={isBn ? 'শিক্ষক ও কর্মচারী' : 'Teachers & Staff'}>
                    {staff.map((st) => (
                      <option key={st.id} value={`staff|${st.id}`}>
                        {isBn ? st.nameBn || st.name : st.name} ({st.customStaffId || st.pdsId || 'Staff'})
                      </option>
                    ))}
                  </optgroup>
                </select>
                <button
                  type="button"
                  disabled={busyAction === `rec_${u.deviceUserId}`}
                  onClick={() => handleReconcileUnmapped(u.deviceUserId)}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {isBn ? 'যুক্ত ও সিঙ্ক' : 'Link & Reprocess'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Guided On-Device Enrollment Notice when Remote Enroll is Unsupported */}
      {enrollGuidance && (
        <div
          className={`rounded-xl p-4 border text-sm ${
            enrollGuidance.result.supported && enrollGuidance.result.enrolled
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-950'
          }`}
        >
          <div className="font-semibold flex items-center gap-2">
            <Fingerprint className="w-4 h-4" />
            {enrollGuidance.name} (ID: {enrollGuidance.userId}) —{' '}
            {isBn ? enrollGuidance.result.messageBn : enrollGuidance.result.message}
          </div>
          {enrollGuidance.result.guidedOnDevice && (
            <p className="mt-1.5 text-xs">
              {isBn
                ? `ডিভাইস মেনু নির্দেশনা: Menu → User Mgt. → All Users → ${enrollGuidance.userId} → Edit → Fingerprint। ফিঙ্গারপ্রিন্ট যুক্ত হওয়ার পর উপরের "যাচাই" বাটনে ক্লিক করে স্ট্যাটাস নিশ্চিত করুন।`
                : `On-device menu steps: Menu → User Mgt. → All Users → ${enrollGuidance.userId} → Edit → Fingerprint. After enrolling on the terminal, click "Verify" above to confirm terminal status.`}
            </p>
          )}
        </div>
      )}

      {/* Person -> Device Upload & Mapping Workspace */}
      {activeDevice && canManageDevices && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Left: Select Existing Students/Staff to Upload (Full Roster with Pagination) */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">
                  {isBn ? 'টার্মিনালে ইউজার আপলোড করুন' : 'Upload People to Terminal'}
                </h4>
                <p className="text-xs text-slate-500">
                  {activeDevice.name} • {fmt(candidatePeople.length)} {isBn ? 'জন বাকি' : 'unmapped'}
                </p>
              </div>
              <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
                <button
                  type="button"
                  onClick={() => { setPersonTab('student'); setPage(0); setSelectedPersonIds([]); }}
                  className={`px-2.5 py-1 rounded-md font-medium ${personTab === 'student' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
                >
                  {isBn ? 'শিক্ষার্থী' : 'Students'}
                </button>
                <button
                  type="button"
                  onClick={() => { setPersonTab('staff'); setPage(0); setSelectedPersonIds([]); }}
                  className={`px-2.5 py-1 rounded-md font-medium ${personTab === 'staff' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
                >
                  {isBn ? 'শিক্ষক/স্টাফ' : 'Staff'}
                </button>
              </div>
            </div>

            <div className="p-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              {personTab === 'student' && (
                <select
                  value={classFilter}
                  onChange={(e) => { setClassFilter(e.target.value); setPage(0); }}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">{isBn ? 'সকল শ্রেণি' : 'All Classes'}</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>{isBn ? c.nameBn || c.name : c.name}</option>
                  ))}
                </select>
              )}
              <div className="relative flex-1 min-w-[140px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={personSearch}
                  onChange={(e) => { setPersonSearch(e.target.value); setPage(0); }}
                  placeholder={isBn ? 'নাম বা আইডি খুঁজুন...' : 'Search name or ID...'}
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  const allFilteredIds = candidatePeople.map((p) => p.personId);
                  setSelectedPersonIds(
                    selectedPersonIds.length === allFilteredIds.length ? [] : allFilteredIds
                  );
                }}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
              >
                {selectedPersonIds.length === candidatePeople.length && candidatePeople.length > 0
                  ? (isBn ? 'সব বাতিল' : 'Clear')
                  : (isBn ? 'সব নির্বাচন' : 'Select All')}
              </button>
              <button
                type="button"
                disabled={!isDesktop || selectedPersonIds.length === 0 || busyAction === 'upload_users'}
                onClick={handleUploadSelected}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {isBn ? `আপলোড (${fmt(selectedPersonIds.length)})` : `Upload (${selectedPersonIds.length})`}
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {pagedCandidates.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {isBn ? 'আপলোড করার মতো নতুন ব্যক্তি নেই।' : 'No unmapped people matching filter.'}
                </div>
              ) : (
                pagedCandidates.map((p) => {
                  const checked = selectedPersonIds.includes(p.personId);
                  return (
                    <label key={p.personId} className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer">
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedPersonIds((prev) =>
                              e.target.checked ? [...prev, p.personId] : prev.filter((id) => id !== p.personId)
                            );
                          }}
                          className="rounded border-slate-300"
                        />
                        <div>
                          <div className="text-xs font-medium text-slate-900">{isBn ? p.labelBn : p.displayName}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {isBn ? 'টার্মিনাল আইডি:' : 'Terminal ID:'} {p.suggestedDeviceUserId}
                          </div>
                        </div>
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono">{p.code}</span>
                    </label>
                  );
                })
              )}
            </div>

            {totalPages > 1 && (
              <div className="px-4 py-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                <span>
                  {isBn ? `পৃষ্ঠা ${fmt(page + 1)} / ${fmt(totalPages)}` : `Page ${page + 1} of ${totalPages}`}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={page === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    className="px-2.5 py-1 rounded border border-slate-200 disabled:opacity-40"
                  >
                    {isBn ? 'পূর্ববর্তী' : 'Prev'}
                  </button>
                  <button
                    type="button"
                    disabled={page + 1 >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                    className="px-2.5 py-1 rounded border border-slate-200 disabled:opacity-40"
                  >
                    {isBn ? 'পরবর্তী' : 'Next'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right: Mapped Device Users & Enrollment Actions */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">
                  {isBn ? 'ম্যাপকৃত টার্মিনাল ইউজার' : 'Mapped Terminal Users'}
                </h4>
                <p className="text-xs text-slate-500">
                  {fmt(activeMappings.length)} {isBn ? 'জন সংযুক্ত' : 'mapped'}
                </p>
              </div>
              <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5 text-slate-400" />
                {isBn ? 'অ্যাডমিন সুরক্ষিত' : 'Admins protected'}
              </span>
            </div>

            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
              {activeMappings.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {isBn ? 'এখনো কোনো শিক্ষার্থী বা স্টাফ এই ডিভাইসে ম্যাপ করা হয়নি।' : 'No students or staff mapped to this device yet.'}
                </div>
              ) : (
                activeMappings.map((m) => (
                  <div key={m.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-medium text-slate-900">
                        {m.displayName}{' '}
                        <span className="font-mono text-[11px] text-slate-500">#{m.deviceUserId}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {m.personType} • UID {m.deviceUid} •{' '}
                        <span className={m.enrollmentStatus === 'enrolled' ? 'text-emerald-700 font-medium' : 'text-amber-700'}>
                          {m.enrollmentStatus}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {isDesktop && (
                        <button
                          type="button"
                          disabled={busyAction === `enroll_${m.id}`}
                          onClick={() => handleEnrollFinger(m)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                        >
                          <Fingerprint className="w-3.5 h-3.5" />
                          {isBn ? 'ফিঙ্গার' : 'Enroll'}
                        </button>
                      )}
                      {!m.isDeviceAdmin && (
                        <button
                          type="button"
                          disabled={busyAction === `del_${m.id}`}
                          onClick={() => handleRemoveMapping(m)}
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-md"
                          title={isBn ? 'শুধুমাত্র ডিভাইস থেকে মুছুন' : 'Remove from terminal only'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
