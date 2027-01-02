import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  CalendarClock,
  Cpu,
  UserCheck,
  Users,
} from 'lucide-react';
import { ModulePageHeader } from '../../components/common/ModulePageHeader';
import { canonicalDb as db } from '../../db/canonicalClient';
import { useAppStore } from '../../store/useAppStore';
import { useAuthStore } from '../../store/useAuthStore';
import { hasRolePermission } from '../../security/permissions';
import type {
  AttendanceCorrectionLog,
  AttendanceDeviceRecord,
  AttendanceDeviceUserMap,
  AttendanceRawEvent,
  AttendanceShiftRule,
  AttendanceStudioSettings,
  StudentAttendance,
} from '../../types';
import type { Holiday, LeaveRequest, StaffAttendanceRecord } from '../../types/staffHr';
import {
  deriveDailyAttendanceForEvents,
  getAttendanceCorrectionLogs,
  getAttendanceDevices,
  getAttendanceShifts,
  getAttendanceStudioSettings,
  getDeviceUserMappings,
  getHolidays,
  getLeaveRequests,
  isDesktopBiometricSupported,
  queryRawAttendanceEvents,
  syncAttendanceDeviceLogs,
} from '../../services/attendance/attendanceStudioService';
import {
  DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
  getLocalDateString,
} from '../../services/attendance/attendanceRulesEngine';
import StudentAttendanceWorkspace from '../students/StudentAttendanceWorkspace';
import { TodayAttendanceTab } from './components/TodayAttendanceTab';
import { StaffAttendanceTab } from './components/StaffAttendanceTab';
import { LeaveAndCorrectionsTab } from './components/LeaveAndCorrectionsTab';
import { DevicesTab } from './components/DevicesTab';
import { QrAttendanceScannerPanel } from './components/QrAttendanceScannerPanel';
import { FaceEnrollmentStudioPanel } from '../../components/attendance/FaceEnrollmentStudioPanel';
import { AttendanceReportsTab } from './components/AttendanceReportsTab';
import { toast } from '../../utils/toast';

type StudioTab = 'today' | 'students' | 'staff' | 'leave_corrections' | 'devices' | 'reports';

export default function AttendanceStudioPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') as StudioTab) || 'today';
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  const [deviceSubMode, setDeviceSubMode] = useState<'biometric' | 'qr' | 'face'>('biometric');

  const language = useAppStore((s) => s.language);
  const institution = useAppStore((s) => s.institution);
  const students = useAppStore((s) => s.students) || [];
  const staff = useAppStore((s) => s.staff) || [];
  const academicClasses = useAppStore((s) => s.academicClasses) || [];
  const academicSections = useAppStore((s) => s.academicSections) || [];
  const academicSessions = useAppStore((s) => s.academicSessions) || [];
  const currentUser = useAuthStore((s) => s.currentUser);
  const activeRole = useAuthStore((s) => s.activeRole);

  const isBn = language === 'bn';
  const isDesktop = isDesktopBiometricSupported();
  const todayDate = getLocalDateString();
  const [staffDate, setStaffDate] = useState(todayDate);

  const canManage = hasRolePermission(activeRole, 'attendance:manage', currentUser?.allowedModules);
  const canCorrect = hasRolePermission(activeRole, 'attendance:correct', currentUser?.allowedModules);
  const canManageDevices = hasRolePermission(activeRole, 'attendance:devices', currentUser?.allowedModules);

  const [studentAttendanceToday, setStudentAttendanceToday] = useState<StudentAttendance[]>([]);
  const [staffAttendanceSelected, setStaffAttendanceSelected] = useState<StaffAttendanceRecord[]>([]);
  const [staffAttendanceToday, setStaffAttendanceToday] = useState<StaffAttendanceRecord[]>([]);
  const [devices, setDevices] = useState<AttendanceDeviceRecord[]>([]);
  const [mappings, setMappings] = useState<AttendanceDeviceUserMap[]>([]);
  const [recentEvents, setRecentEvents] = useState<AttendanceRawEvent[]>([]);
  const [totalEventsToday, setTotalEventsToday] = useState<number>(0);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [shifts, setShifts] = useState<AttendanceShiftRule[]>([]);
  const [settings, setSettings] = useState<AttendanceStudioSettings>(DEFAULT_ATTENDANCE_STUDIO_SETTINGS);
  const [correctionLogs, setCorrectionLogs] = useState<AttendanceCorrectionLog[]>([]);
  const [syncingDeviceId, setSyncingDeviceId] = useState<string | null>(null);

  const institutionName = isBn
    ? institution?.nameBn || institution?.name || 'Biddalok'
    : institution?.name || institution?.nameBn || 'Biddalok';

  const loadAll = useCallback(async () => {
    try {
      const [
        stuToday,
        stfToday,
        stfSel,
        devs,
        maps,
        evRes,
        hols,
        lvs,
        shfs,
        sets,
        corrs,
      ] = await Promise.all([
        db.studentAttendance.where('date').equals(todayDate).toArray(),
        db.staffAttendance.where('date').equals(todayDate).toArray(),
        db.staffAttendance.where('date').equals(staffDate).toArray(),
        getAttendanceDevices(),
        getDeviceUserMappings(),
        queryRawAttendanceEvents({ dateFrom: todayDate, dateTo: todayDate, limit: 100 }),
        getHolidays(),
        getLeaveRequests(),
        getAttendanceShifts(),
        getAttendanceStudioSettings(),
        getAttendanceCorrectionLogs(100),
      ]);
      setStudentAttendanceToday(stuToday);
      setStaffAttendanceToday(stfToday);
      setStaffAttendanceSelected(stfSel);
      setDevices(devs);
      setMappings(maps);
      setRecentEvents(evRes.rows || []);
      setTotalEventsToday(typeof evRes.total === 'number' ? evRes.total : (evRes.rows || []).length);
      setHolidays(hols);
      setLeaveRequests(lvs);
      setShifts(shfs);
      setSettings(sets);
      setCorrectionLogs(corrs);
    } catch (err) {
      console.error('[AttendanceStudio] Load error:', err);
    }
  }, [todayDate, staffDate]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Subscribe to live Electron biometric push events (update ONLY affected rows; never full workspace reload on live punch!)
  useEffect(() => {
    const api = typeof window !== 'undefined' ? (window as any).desktopApi?.attendance : null;
    if (!api) return;

    const offLive = api.onLiveEvent(
      async (payload: {
        events?: AttendanceRawEvent[];
        notifications?: Array<{ personType: 'student' | 'staff'; personId: string; date: string; dailyRecord?: any }>;
        isCatchUp?: boolean;
        derivedInMain?: boolean;
      }) => {
        if (!Array.isArray(payload?.events) || payload.events.length === 0) return;
        try {
          if (!payload.derivedInMain) {
            await deriveDailyAttendanceForEvents(payload.events, {
              students,
              staff,
              institutionName,
              isHistoricalSync: Boolean(payload.isCatchUp),
            });
            await loadAll();
            return;
          }

          // Batch catch-up -> refresh once
          if (payload.isCatchUp) {
            await loadAll();
            return;
          }

          // Incremental live update: prepend today's events & patch ONLY affected daily attendance rows
          const todayEvs = payload.events.filter((e) => e.date === todayDate);
          if (todayEvs.length > 0) {
            setRecentEvents((prev) => {
              const seen = new Set(prev.map((x) => x.id));
              const fresh = todayEvs.filter((x) => !seen.has(x.id));
              return [...fresh, ...prev].slice(0, 100);
            });
            setTotalEventsToday((prev) => prev + todayEvs.length);
          }

          const notifs = Array.isArray(payload.notifications) ? payload.notifications : [];
          for (const n of notifs) {
            if (!n.dailyRecord) continue;
            if (n.personType === 'student' && n.date === todayDate) {
              setStudentAttendanceToday((prev) => {
                const idx = prev.findIndex((r) => r.studentId === n.personId && r.date === n.date);
                if (idx >= 0) {
                  const copy = [...prev];
                  copy[idx] = n.dailyRecord;
                  return copy;
                }
                return [...prev, n.dailyRecord];
              });
            } else if (n.personType === 'staff') {
              if (n.date === todayDate) {
                setStaffAttendanceToday((prev) => {
                  const idx = prev.findIndex((r) => r.staffId === n.personId && r.date === n.date);
                  if (idx >= 0) {
                    const copy = [...prev];
                    copy[idx] = n.dailyRecord;
                    return copy;
                  }
                  return [...prev, n.dailyRecord];
                });
              }
              if (n.date === staffDate) {
                setStaffAttendanceSelected((prev) => {
                  const idx = prev.findIndex((r) => r.staffId === n.personId && r.date === n.date);
                  if (idx >= 0) {
                    const copy = [...prev];
                    copy[idx] = n.dailyRecord;
                    return copy;
                  }
                  return [...prev, n.dailyRecord];
                });
              }
            }
          }
        } catch (err) {
          console.error('[AttendanceStudio] Incremental live update error:', err);
        }
      }
    );

    const offStatus = api.onDeviceStatus((updatedDev: AttendanceDeviceRecord | undefined) => {
      if (updatedDev && updatedDev.id) {
        setDevices((prev) => {
          const idx = prev.findIndex((d) => d.id === updatedDev.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = updatedDev;
            return copy;
          }
          return [...prev, updatedDev];
        });
      } else {
        loadAll();
      }
    });

    return () => {
      offLive?.();
      offStatus?.();
    };
  }, [students, staff, institutionName, todayDate, staffDate, loadAll]);

  const handleTabSelect = (tab: StudioTab) => {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  const handleSyncDevice = async (deviceId: string) => {
    setSyncingDeviceId(deviceId);
    try {
      const res = await syncAttendanceDeviceLogs(deviceId, { students, staff, institutionName });
      await loadAll();
      toast.success(
        isBn
          ? `সিঙ্ক সম্পন্ন: ${res.newEventsCount}টি নতুন পাঞ্চ`
          : `Sync complete: ${res.newEventsCount} new punches`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Sync failed');
    } finally {
      setSyncingDeviceId(null);
    }
  };

  const tabs: Array<{ id: StudioTab; bn: string; en: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'today', bn: 'আজকের হাজিরা', en: "Today's Attendance", icon: Activity },
    { id: 'students', bn: 'শিক্ষার্থী', en: 'Students', icon: Users },
    { id: 'staff', bn: 'শিক্ষক ও কর্মচারী', en: 'Teachers & Staff', icon: UserCheck },
    { id: 'leave_corrections', bn: 'ছুটি ও সংশোধন', en: 'Leave & Corrections', icon: CalendarClock },
    { id: 'devices', bn: 'ডিভাইস', en: 'Devices', icon: Cpu },
    { id: 'reports', bn: 'রিপোর্ট', en: 'Reports', icon: BarChart3 },
  ];

  return (
    <div className="space-y-5">
      <ModulePageHeader
        title={isBn ? 'হাজিরা স্টুডিও (ম্যানুয়াল ও বায়োমেট্রিক)' : 'Attendance Studio'}
        subtitle={
          isBn
            ? 'শিক্ষার্থী ও শিক্ষক-কর্মচারীর দৈনিক হাজিরা, বায়োমেট্রিক ডিভাইস, ছুটি, সংশোধন ও প্রাতিষ্ঠানিক রিপোর্ট'
            : 'Unified manual and biometric attendance for students and staff, device management, leaves, and official reports'
        }
        icon={<UserCheck className="w-5 h-5" />}
      />

      {/* Clean Desktop-First 6-Tab Navigation */}
      <div className="bg-white border border-slate-200 rounded-xl p-1.5 flex flex-wrap gap-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTabSelect(t.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{isBn ? t.bn : t.en}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === 'today' && (
        <TodayAttendanceTab
          isBn={isBn}
          todayDate={todayDate}
          students={students}
          staff={staff}
          classes={academicClasses}
          studentAttendanceToday={studentAttendanceToday}
          staffAttendanceToday={staffAttendanceToday}
          devices={devices}
          recentEvents={recentEvents}
          totalEventsToday={totalEventsToday}
          isDesktop={isDesktop}
          syncingDeviceId={syncingDeviceId}
          onSyncDevice={handleSyncDevice}
          onNavigateTab={handleTabSelect}
        />
      )}

      {activeTab === 'students' && <StudentAttendanceWorkspace />}

      {activeTab === 'staff' && (
        <StaffAttendanceTab
          isBn={isBn}
          institution={institution}
          staff={staff}
          selectedDate={staffDate}
          onDateChange={setStaffDate}
          records={staffAttendanceSelected}
          actorName={currentUser?.name || currentUser?.username || 'Admin'}
          canManage={canManage}
          onRefresh={loadAll}
        />
      )}

      {activeTab === 'leave_corrections' && (
        <LeaveAndCorrectionsTab
          isBn={isBn}
          canManage={canManage}
          canCorrect={canCorrect}
          canManageDevices={canManageDevices}
          students={students}
          staff={staff}
          leaveRequests={leaveRequests}
          holidays={holidays}
          shifts={shifts}
          settings={settings}
          correctionLogs={correctionLogs}
          onRefresh={loadAll}
        />
      )}

      {activeTab === 'devices' && (
        <div className="space-y-4">
          <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs">
            <button
              type="button"
              onClick={() => setDeviceSubMode('biometric')}
              className={`px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition-colors ${
                deviceSubMode === 'biometric'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              {isBn ? 'বায়োমেট্রিক ডিভাইস (ZKTeco)' : 'Biometric Devices (ZKTeco)'}
            </button>
            <button
              type="button"
              onClick={() => setDeviceSubMode('qr')}
              className={`px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition-colors ${
                deviceSubMode === 'qr'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              {isBn ? 'QR ও ফেস স্ক্যানার (USB / ওয়েবক্যাম / মোবাইল)' : 'QR & Face Scanner (USB / Webcam / Mobile)'}
            </button>
            <button
              type="button"
              onClick={() => setDeviceSubMode('face')}
              className={`px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition-colors ${
                deviceSubMode === 'face'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              {isBn ? 'ফেস এনরোলমেন্ট স্টুডিও' : 'Face Enrollment Studio'}
            </button>
          </div>

          {deviceSubMode === 'biometric' ? (
            <DevicesTab
              isBn={isBn}
              isDesktop={isDesktop}
              canManageDevices={canManageDevices}
              devices={devices}
              mappings={mappings}
              students={students}
              staff={staff}
              classes={academicClasses}
              recentEvents={recentEvents}
              institutionName={institutionName}
              onRefresh={loadAll}
            />
          ) : deviceSubMode === 'qr' ? (
            <QrAttendanceScannerPanel
              isBn={isBn}
              institution={institution}
              students={students}
              staff={staff}
              canManage={canManage}
              onAttendanceRecorded={loadAll}
            />
          ) : (
            <FaceEnrollmentStudioPanel />
          )}
        </div>
      )}

      {activeTab === 'reports' && (
        <AttendanceReportsTab
          isBn={isBn}
          institution={institution}
          students={students}
          staff={staff}
          classes={academicClasses}
          sections={academicSections}
          sessions={academicSessions}
          settings={settings}
          canManageDevices={canManageDevices}
          onRefreshSettings={loadAll}
        />
      )}
    </div>
  );
}
