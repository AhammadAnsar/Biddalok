import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';
import { db as dexieDb } from '../db/database';
import { useAuthStore } from '../store/useAuthStore';
import {
  computeApplicableWorkingDays,
  createDefaultShiftRule,
  DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
  deriveDailyAttendanceFromEvents,
  getLocalDateString,
} from '../services/attendance/attendanceRulesEngine';
import Database from 'better-sqlite3';
import {
  applyAuditedAttendanceCorrection,
  buildMonthlyRegisterReport,
  getAttendanceCorrectionLogs,
  getAttendanceStudioSettings,
  ingestRawEventsAndDeriveDaily,
  reconcileUnmappedTerminalUser,
  removeUserFromDeviceOnly,
  saveAttendanceDevice,
  saveAttendanceStudioSettings,
  saveDeviceUserMapping,
} from '../services/attendance/attendanceStudioService';
import {
  enqueueAttendanceSmsIfEligible,
  getAttendanceSmsOutbox,
  processAttendanceSmsOutbox,
} from '../services/attendance/attendanceSmsService';
import type { AttendanceRawEvent, StaffMember, Student } from '../types';
import { formatLiveAttendanceNotification } from '../components/attendance/AttendanceLiveNotificationFeed';

const requireCjs = createRequire(import.meta.url);

function setRole(role: 'super_admin' | 'admin' | 'teacher' | 'student' | null) {
  if (!role) {
    useAuthStore.setState({ isAuthenticated: false, activeRole: null, currentUser: null, sessionExpiresAt: null });
    return;
  }
  useAuthStore.setState({
    isAuthenticated: true,
    isOnboarded: true,
    activeRole: role,
    currentUser: {
      id: `usr_${role}`,
      username: role,
      name: `Test ${role}`,
      role,
      isActive: true,
      passHash: '',
      salt: '',
      mustChangePassword: false,
    },
    sessionExpiresAt: Date.now() + 3600_000,
  });
}

describe('Biddalok Attendance Studio — Rules, Ingestion, Security, SMS Outbox & Protocol Guard', () => {
  beforeEach(async () => {
    setRole('super_admin');
    await Promise.all([
      dexieDb.attendanceDevices.clear(),
      dexieDb.attendanceDeviceUsers.clear(),
      dexieDb.attendanceRawEvents.clear(),
      dexieDb.attendanceShifts.clear(),
      dexieDb.attendanceCorrectionLogs.clear(),
      dexieDb.studentAttendance.clear(),
      dexieDb.staffAttendance.clear(),
      dexieDb.holidays.clear(),
      dexieDb.leaveRequests.clear(),
      dexieDb.messageQueue.clear(),
      dexieDb.systemSettings.clear(),
    ]);
  });

  afterEach(() => {
    setRole(null);
  });

  describe('1. Deterministic IN/OUT & Closing Rules', () => {
    const shift = createDefaultShiftRule({
      startTime: '09:00',
      endTime: '16:00',
      graceMinutes: 15,
      earlyLeaveMinutes: 15,
      duplicatePunchWindowMinutes: 5,
      minOutGapMinutes: 30,
      closingTime: '11:30',
      allowFirstLastDerivation: true,
    });

    const mkEv = (id: string, punchedAt: string, punchState = 0): AttendanceRawEvent => ({
      id,
      idempotencyKey: `dev1|1001|${punchedAt}|${punchState}`,
      deviceId: 'dev1',
      deviceUserId: '1001',
      personType: 'student',
      personId: 'stu_1',
      date: punchedAt.slice(0, 10),
      punchedAt,
      punchState,
      verifyMode: 0,
      source: 'biometric_live',
      hostReceivedAt: punchedAt,
      createdAt: punchedAt,
    });

    it('never treats a single punch as OUT', () => {
      const res = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [mkEv('e1', '2026-12-30T09:05:00', 0)],
        shift,
      });
      expect(res.status).toBe('present');
      expect(res.inTime).toBe('09:05');
      expect(res.outTime).toBe('');
      expect(res.missingOut).toBe(true);
    });

    it('ignores rapid duplicate punches within duplicatePunchWindowMinutes and never treats them as OUT', () => {
      const res = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [
          mkEv('e1', '2026-12-30T09:05:00', 0),
          mkEv('e2', '2026-12-30T09:05:03', 0),
          mkEv('e3', '2026-12-30T09:07:00', 0),
        ],
        shift,
      });
      expect(res.inTime).toBe('09:05');
      expect(res.outTime).toBe('');
      expect(res.missingOut).toBe(true);
      expect(res.ignoredDuplicateCount).toBe(2);
    });

    it('does not treat a second default punch within minOutGapMinutes as OUT, but derives OUT once minOutGapMinutes elapsed', () => {
      const tooSoon = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [
          mkEv('e1', '2026-12-30T09:05:00', 0),
          mkEv('e2', '2026-12-30T09:20:00', 0),
        ],
        shift,
      });
      expect(tooSoon.outTime).toBe('');
      expect(tooSoon.missingOut).toBe(true);

      const validOut = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [
          mkEv('e1', '2026-12-30T09:25:00', 0),
          mkEv('e2', '2026-12-30T15:30:00', 0),
        ],
        shift,
      });
      expect(validOut.status).toBe('late');
      expect(validOut.isLate).toBe(true);
      expect(validOut.inTime).toBe('09:25');
      expect(validOut.outTime).toBe('15:30');
      expect(validOut.isEarlyLeave).toBe(true);
      expect(validOut.missingOut).toBe(false);
    });

    it('honors explicit Check-Out (punchState === 1) immediately', () => {
      const res = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [
          mkEv('e1', '2026-12-30T09:02:00', 0),
          mkEv('e2', '2026-12-30T09:15:00', 1),
        ],
        shift,
      });
      expect(res.inTime).toBe('09:02');
      expect(res.outTime).toBe('09:15');
      expect(res.missingOut).toBe(false);
    });

    it('never auto-marks unrecorded attendance absent before closingTime', () => {
      const beforeClose = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [],
        shift,
        now: new Date(2026, 11, 30, 10, 0, 0),
        autoMarkAbsentAfterClosing: true,
      });
      expect(beforeClose.status).toBe('unmarked');

      const afterClose = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [],
        shift,
        now: new Date(2026, 11, 30, 12, 0, 0),
        autoMarkAbsentAfterClosing: true,
      });
      expect(afterClose.status).toBe('absent');
    });

    it('computes applicable working days respecting enrollment date, holidays, and configurable weeklyHolidays', () => {
      const days = computeApplicableWorkingDays({
        startDate: '2026-12-01',
        endDate: '2026-12-10',
        enrolledOrJoinedDate: '2026-12-05',
        holidays: [{ id: 'h1', date: '2026-12-07', name: 'Local Holiday', type: 'institution', isWorkingDay: false }],
        weeklyHolidays: [5, 6], // Fri, Sat
      });
      // Dec 5 (Sat-off), Dec 6 (Sun-work), Dec 7 (Holiday), Dec 8 (Tue-work), Dec 9 (Wed-work), Dec 10 (Thu-work)
      expect(days).toEqual(['2026-12-06', '2026-12-08', '2026-12-09', '2026-12-10']);
    });
  });

  describe('2. Idempotent Ingestion, Mapping, Historical SMS Protection & Reports', () => {
    const sampleStudent: Student = {
      id: 'stu_101',
      studentId: '2606001',
      name: 'Mahmudul Hasan',
      nameBn: 'মাহমুদুল হাসান',
      roll: '001',
      classId: 'cls_6',
      sectionId: 'sec_a',
      guardianMobile: '01711000001',
      admissionDate: '2026-01-01',
      status: 'active',
    } as any;

    const sampleStaff: StaffMember = {
      id: 'stf_201',
      customStaffId: 'STF-201',
      staffType: 'teaching',
      name: 'Abdul Karim',
      nameBn: 'আব্দুল করিম',
      designation: 'Assistant Teacher',
      role: 'teacher',
      contact: '01711000002',
    } as any;

    it('deduplicates re-imported raw events, preserves unknown users, and derives student daily attendance', async () => {
      const dev = await saveAttendanceDevice({ name: 'Main Gate', host: '192.168.0.201', port: 4370 });
      await saveDeviceUserMapping({
        deviceId: dev.id,
        personType: 'student',
        personId: sampleStudent.id,
        deviceUid: 10,
        deviceUserId: '2606001',
        displayName: sampleStudent.name,
        isDeviceAdmin: false,
        enrollmentStatus: 'enrolled',
      });

      // Use a deterministic working day (Monday) so test never flakes on Fri/Sat weekly holidays
      const workDay = '2026-06-15';
      const batch = [
        { deviceId: dev.id, deviceUserId: '2606001', punchedAt: `${workDay}T09:04:00`, punchState: 0 },
        { deviceId: dev.id, deviceUserId: '2606001', punchedAt: `${workDay}T15:55:00`, punchState: 1 },
        { deviceId: dev.id, deviceUserId: '999999', punchedAt: `${workDay}T09:10:00`, punchState: 0 }, // unknown
      ];

      const first = await ingestRawEventsAndDeriveDaily(batch, {
        students: [sampleStudent],
        staff: [sampleStaff],
        institutionName: 'Test High School',
      });
      expect(first.inserted).toHaveLength(3);
      expect(first.duplicates).toBe(0);
      expect(first.unknownUsers).toBe(1);

      // Re-ingest exact same batch -> 100% deduplicated
      const second = await ingestRawEventsAndDeriveDaily(batch, {
        students: [sampleStudent],
        staff: [sampleStaff],
        institutionName: 'Test High School',
      });
      expect(second.inserted).toHaveLength(0);
      expect(second.duplicates).toBe(3);

      const daily = await dexieDb.studentAttendance.where('date').equals(workDay).toArray();
      expect(daily).toHaveLength(1);
      expect(daily[0].status).toBe('present');
      expect(daily[0].inTime).toBe('09:04');
      expect(daily[0].outTime).toBe('15:55');

      // SMS is OFF by default -> zero messages queued
      const outbox = await getAttendanceSmsOutbox();
      expect(outbox).toHaveLength(0);

      // Monthly register report computes percentage dynamically
      const report = await buildMonthlyRegisterReport({
        personType: 'student',
        yearMonth: workDay.slice(0, 7),
        students: [sampleStudent],
        staff: [sampleStaff],
        now: new Date(2026, 5, 15, 17, 0, 0),
      });
      expect(report.rows).toHaveLength(1);
      expect(report.rows[0].presentDays).toBe(1);
    });

    it('blocks historical SMS and deduplicates live same-day SMS when explicitly enabled in test_stub mode', async () => {
      const settings = {
        ...DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
        smsEnabled: true,
        smsProviderType: 'test_stub' as const,
      };
      const today = getLocalDateString();

      // Historical date -> strictly blocked
      const hist = await enqueueAttendanceSmsIfEligible(
        {
          category: 'attendance_in',
          personType: 'student',
          personId: 'stu_101',
          personName: 'Mahmudul',
          contactNumber: '01711000001',
          attendanceDate: '2025-01-10',
          timeLabel: '09:00',
          institutionName: 'Test School',
        },
        settings
      );
      expect(hist).toBeNull();

      // Catch-up flag on today's date -> strictly blocked
      const catchup = await enqueueAttendanceSmsIfEligible(
        {
          category: 'attendance_in',
          personType: 'student',
          personId: 'stu_101',
          personName: 'Mahmudul',
          contactNumber: '01711000001',
          attendanceDate: today,
          timeLabel: '09:00',
          institutionName: 'Test School',
          isHistoricalSync: true,
        },
        settings
      );
      expect(catchup).toBeNull();

      // Live same-day -> queued once, duplicate suppressed
      const live1 = await enqueueAttendanceSmsIfEligible(
        {
          category: 'attendance_in',
          personType: 'student',
          personId: 'stu_101',
          personName: 'Mahmudul',
          contactNumber: '01711000001',
          attendanceDate: today,
          timeLabel: '09:00',
          institutionName: 'Test School',
        },
        settings
      );
      const live2 = await enqueueAttendanceSmsIfEligible(
        {
          category: 'attendance_in',
          personType: 'student',
          personId: 'stu_101',
          personName: 'Mahmudul',
          contactNumber: '01711000001',
          attendanceDate: today,
          timeLabel: '09:00',
          institutionName: 'Test School',
        },
        settings
      );
      expect(live1).not.toBeNull();
      expect(live2).toBeNull();

      const processed = await processAttendanceSmsOutbox(settings);
      expect(processed.succeeded).toBe(1);
    });
  });

  describe('3. RBAC, Collision Guard, Device-Only Delete & Audited Corrections', () => {
    it('enforces RBAC on device settings and audited corrections, and preserves ERP/history on device-user removal', async () => {
      const dev = await saveAttendanceDevice({ name: 'Gate 1', host: '192.168.0.201', port: 4370 });
      const map1 = await saveDeviceUserMapping({
        deviceId: dev.id,
        personType: 'student',
        personId: 'stu_1',
        deviceUid: 10,
        deviceUserId: '5001',
        displayName: 'Student One',
        isDeviceAdmin: false,
        enrollmentStatus: 'uploaded',
      });

      // Collision guard
      await expect(
        saveDeviceUserMapping({
          deviceId: dev.id,
          personType: 'student',
          personId: 'stu_2',
          deviceUid: 11,
          deviceUserId: '5001',
          displayName: 'Student Two',
          isDeviceAdmin: false,
          enrollmentStatus: 'uploaded',
        })
      ).rejects.toThrow(/already assigned/);

      // Audited correction creates immutable audit log
      const log = await applyAuditedAttendanceCorrection({
        personType: 'student',
        personId: 'stu_1',
        personName: 'Student One',
        classId: 'cls_6',
        sectionId: 'sec_a',
        date: '2026-12-30',
        newStatus: 'present',
        newInTime: '09:10',
        reason: 'Verified manual sign-in sheet',
      });
      expect(log.reason).toBe('Verified manual sign-in sheet');
      const logs = await getAttendanceCorrectionLogs();
      expect(logs).toHaveLength(1);

      // Removing device mapping preserves historical studentAttendance
      await removeUserFromDeviceOnly(map1);
      const remainingAtt = await dexieDb.studentAttendance.where('date').equals('2026-12-30').toArray();
      expect(remainingAtt).toHaveLength(1);

      // Teacher role cannot manage devices or apply audited corrections
      setRole('teacher');
      await expect(saveAttendanceStudioSettings({ smsEnabled: true })).rejects.toThrow();
      await expect(
        applyAuditedAttendanceCorrection({
          personType: 'student',
          personId: 'stu_1',
          personName: 'Student One',
          date: '2026-12-30',
          newStatus: 'absent',
          reason: 'Unauthorized edit',
        })
      ).rejects.toThrow();

      const settings = await getAttendanceStudioSettings();
      expect(settings.smsEnabled).toBe(false);
    });
  });

  describe('4. Pure-Node ZKTeco Adapter Safety Guard', () => {
    it('hard-blocks destructive clear commands and biometric template extraction', async () => {
      const { ZKTecoTcpAdapter, CMD, FCT } = requireCjs(path.join(process.cwd(), 'electron/zktecoAdapter.cjs'));
      const adapter = new ZKTecoTcpAdapter({ host: '127.0.0.1', port: 4370 });

      await expect(adapter._sendCommand(CMD.CLEAR_DATA)).rejects.toThrow(/Forbidden ZKTeco opcode/);
      await expect(adapter._sendCommand(CMD.CLEAR_ATTLOG)).rejects.toThrow(/Forbidden ZKTeco opcode/);
      await expect(adapter._sendCommand(CMD.CLEAR_ADMIN)).rejects.toThrow(/Forbidden ZKTeco opcode/);
      await expect(adapter._sendCommand(CMD.GET_USER_TEMPLATE_FORBIDDEN)).rejects.toThrow(/Forbidden ZKTeco opcode/);
      await expect(adapter._readWithBuffer(CMD.USERTEMP_RRQ, FCT.FINGERTMP)).rejects.toThrow(/biometric templates/i);
    });
  });

  describe('5. P0/P1 Audit Regression Suite (OUT-only, Correction Lock, Unmapped Reconcile, SMS Expiry, Stipend Completeness & Main-Process SQLite Derivation)', () => {
    it('OUT-only punch never invents IN and marks missingIn=true', () => {
      const shift = createDefaultShiftRule();
      const ev: AttendanceRawEvent = {
        id: 'e_out_only',
        idempotencyKey: 'dev1|1001|2026-12-30T15:30:00|1',
        deviceId: 'dev1',
        deviceUserId: '1001',
        personType: 'student',
        personId: 'stu_1',
        date: '2026-12-30',
        punchedAt: '2026-12-30T15:30:00',
        punchState: 1,
        verifyMode: 0,
        source: 'biometric_live',
        hostReceivedAt: '2026-12-30T15:30:01',
        createdAt: '2026-12-30T15:30:01',
      };
      const res = deriveDailyAttendanceFromEvents({
        date: '2026-12-30',
        events: [ev],
        shift,
        hasApprovedLeave: true,
      });
      expect(res.inTime).toBe('');
      expect(res.outTime).toBe('15:30');
      expect(res.missingIn).toBe(true);
      expect(res.missingOut).toBe(false);
      expect(res.leaveConflict).toBe(true);
    });

    it('reconciles unmapped terminal punches to a canonical student with ZERO historical SMS and preserves manual corrections', async () => {
      const stu: Student = {
        id: 'stu_rec_1',
        studentId: '2606099',
        name: 'Tariqul Islam',
        nameBn: 'তারিকুল ইসলাম',
        roll: '099',
        classId: 'cls_6',
        sectionId: 'sec_a',
        guardianMobile: '01711000099',
        status: 'active',
      } as any;

      await saveAttendanceStudioSettings({ smsEnabled: true, smsProviderType: 'test_stub' });
      const dev = await saveAttendanceDevice({ name: 'Gate 2', host: '192.168.0.202', port: 4370 });

      // 1. Ingest punch before user is mapped -> stored as unknown
      const res1 = await ingestRawEventsAndDeriveDaily(
        [{ deviceId: dev.id, deviceUserId: '2606099', punchedAt: '2026-12-20T09:05:00', punchState: 0 }],
        { students: [stu], staff: [], institutionName: 'Test School' }
      );
      expect(res1.unknownUsers).toBe(1);

      // 2. Reconcile unmapped user -> links historical raw event & derives attendance with ZERO SMS
      const recRes = await reconcileUnmappedTerminalUser({
        deviceId: dev.id,
        deviceUserId: '2606099',
        deviceUid: 25,
        personType: 'student',
        personId: stu.id,
        displayName: stu.name,
        students: [stu],
        staff: [],
        institutionName: 'Test School',
      });
      expect(recRes.updatedRawCount).toBe(1);
      expect(recRes.derivedDays).toBe(1);
      expect(await getAttendanceSmsOutbox()).toHaveLength(0);

      // 3. Apply authorized manual correction -> subsequent biometric sync MUST NOT overwrite it
      await applyAuditedAttendanceCorrection({
        personType: 'student',
        personId: stu.id,
        personName: stu.name,
        classId: 'cls_6',
        sectionId: 'sec_a',
        date: '2026-12-20',
        newStatus: 'leave',
        reason: 'Approved medical leave override',
      });
      await ingestRawEventsAndDeriveDaily(
        [{ deviceId: dev.id, deviceUserId: '2606099', punchedAt: '2026-12-20T15:00:00', punchState: 1 }],
        { students: [stu], staff: [], institutionName: 'Test School', isHistoricalSync: true }
      );
      const dailyAfter = await dexieDb.studentAttendance
        .where('[studentId+date]')
        .equals([stu.id, '2026-12-20'])
        .toArray();
      expect(dailyAfter[0].status).toBe('leave');
      expect(dailyAfter[0].correctionReason).toBe('Approved medical leave override');
    });

    it('expires stale >24h SMS outbox items and marks incomplete stipend attendance as incomplete (not below_threshold)', async () => {
      const settings = {
        ...DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
        smsEnabled: true,
        smsProviderType: 'test_stub' as const,
        stipendMinAttendancePct: 80,
      };
      await saveAttendanceStudioSettings({ stipendMinAttendancePct: 80 });

      const yesterday = new Date(Date.now() - 30 * 60 * 60_000);
      await dexieDb.messageQueue.put({
        id: 'sms_stale_1',
        recipientId: 'stu_1',
        contactNumber: '01711000001',
        messageText: 'Stale alert',
        status: 'queued',
        category: 'attendance_in',
        idempotencyKey: 'att_sms|attendance_in|stu_1|2026-12-28',
        createdAt: yesterday.toISOString(),
        updatedAt: yesterday.toISOString(),
      });
      const processed = await processAttendanceSmsOutbox(settings);
      expect(processed.expired).toBe(1);
      expect(processed.succeeded).toBe(0);

      // Stipend completeness check: student with unmarked working days must be 'incomplete', NOT 'below_threshold'
      const stu: Student = {
        id: 'stu_stip_1',
        studentId: '2606010',
        name: 'Nusrat Jahan',
        nameBn: 'নুসরাত জাহান',
        roll: '010',
        classId: 'cls_6',
        sectionId: 'sec_a',
        status: 'active',
      } as any;
      const rep = await buildMonthlyRegisterReport({
        personType: 'student',
        yearMonth: getLocalDateString().slice(0, 7),
        students: [stu],
        staff: [],
      });
      if (rep.rows[0].workingDays > 0) {
        expect(rep.rows[0].isIncomplete).toBe(true);
        expect(rep.rows[0].stipendStatus).toBe('incomplete');
      }
    });

    it('derives daily attendance atomically in Electron main-process SQLite without any UI page mounted and recovers older missed punches', () => {
      const { persistAndDeriveBatchSqlite } = requireCjs(path.join(process.cwd(), 'electron/attendanceDerivation.cjs'));
      const memDb = new Database(':memory:');
      memDb.exec(`
        CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE attendanceShifts (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE holidays (id TEXT PRIMARY KEY, date TEXT, type TEXT, rawJson TEXT);
        CREATE TABLE leaveRequests (id TEXT PRIMARY KEY, staffId TEXT, startDate TEXT, endDate TEXT, status TEXT, rawJson TEXT);
        CREATE TABLE attendanceDeviceUsers (id TEXT PRIMARY KEY, deviceId TEXT, personType TEXT, personId TEXT, deviceUid INTEGER, deviceUserId TEXT, displayName TEXT, isDeviceAdmin INTEGER, enrollmentStatus TEXT, createdAt TEXT, updatedAt TEXT, rawJson TEXT);
        CREATE TABLE attendanceRawEvents (id TEXT PRIMARY KEY, idempotencyKey TEXT UNIQUE, deviceId TEXT, deviceSerial TEXT, deviceUserId TEXT, personType TEXT, personId TEXT, date TEXT, punchedAt TEXT, punchState INTEGER, verifyMode INTEGER, source TEXT, hostReceivedAt TEXT, createdAt TEXT, rawJson TEXT);
        CREATE TABLE students (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE studentAttendance (id TEXT PRIMARY KEY, studentId TEXT, classId TEXT, sectionId TEXT, date TEXT, status TEXT, note TEXT, createdAt TEXT, updatedAt TEXT, recordedBy TEXT, rawJson TEXT);
        CREATE TABLE staffAttendance (id TEXT PRIMARY KEY, staffId TEXT, date TEXT, status TEXT, rawJson TEXT);
        CREATE TABLE messageQueue (id TEXT PRIMARY KEY, recipientId TEXT, status TEXT, createdAt TEXT, rawJson TEXT);
      `);
      memDb.prepare('INSERT INTO students (id, rawJson) VALUES (?, ?)').run(
        'stu_main_1',
        JSON.stringify({ id: 'stu_main_1', name: 'Main Student', classId: 'cls_6', sectionId: 'sec_a' })
      );
      memDb.prepare(
        'INSERT INTO attendanceDeviceUsers (id, deviceId, personType, personId, deviceUid, deviceUserId, displayName, isDeviceAdmin, enrollmentStatus, createdAt, updatedAt, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('dm_1', 'dev_main', 'student', 'stu_main_1', 1, '70001', 'Main Student', 0, 'enrolled', '2026-12-30', '2026-12-30', '{}');

      const device = { id: 'dev_main', serialNumber: 'CD5R192460697', clockOffsetSec: 0 };

      // Live punch arrives first (today 09:05)
      const liveRes = persistAndDeriveBatchSqlite(
        memDb,
        device,
        [{ userId: '70001', punchedAt: '2026-12-30T09:05:00', punchState: 0, verifyMode: 0 }],
        'biometric_live',
        { isHistoricalSync: false }
      );
      expect(liveRes.newEvents).toHaveLength(1);
      expect(liveRes.derivedCount).toBe(1);

      // Older missed punch from yesterday arrives later during overlap catch-up -> MUST be recovered & derived!
      const catchupRes = persistAndDeriveBatchSqlite(
        memDb,
        device,
        [
          { userId: '70001', punchedAt: '2026-12-29T08:58:00', punchState: 0, verifyMode: 0 },
          { userId: '70001', punchedAt: '2026-12-30T09:05:00', punchState: 0, verifyMode: 0 }, // dup
        ],
        'biometric_sync',
        { isHistoricalSync: true }
      );
      expect(catchupRes.newEvents).toHaveLength(1);
      expect(catchupRes.duplicateCount).toBe(1);

      const attRows = memDb.prepare('SELECT date, status FROM studentAttendance ORDER BY date').all() as any[];
      expect(attRows).toEqual([
        { date: '2026-12-29', status: 'present' },
        { date: '2026-12-30', status: 'present' },
      ]);
      memDb.close();
    });
  });

  // =========================================================================
  // Suite 6: Reconnect Deadlock, Missing-Daily Reconciliation, Historical
  //          Scoping, Numerator/Denominator Parity & SMS Dispatcher Lifecycle
  // =========================================================================
  describe('6. Reconnect Queue Deadlock, Missing-Daily Reconciliation & Report Policy Parity', () => {
    it('recovers after failed reconnect retries & LAN drop WITHOUT queue deadlock and runs automatic catch-up on every connect', async () => {
      const { DeviceSupervisor } = requireCjs(path.join(process.cwd(), 'electron/attendanceDeviceManager.cjs'));

      let connectAttempt = 0;
      let catchupSyncCalls = 0;
      let liveCloseTrigger: ((err?: Error) => void) | null = null;
      let dbRow: any = {
        id: 'dev_sup_test',
        vendor: 'zkteco_tcp',
        host: '192.168.0.201',
        port: 4370,
        serialNumber: 'CD5R192460697',
        status: 'connected', // stale from previous crash
        isEnabled: true,
      };

      class MockTcpAdapter {
        async connect() {
          connectAttempt++;
          // Attempts 1 & 2 fail (initial offline + 1st backoff retry), Attempt 3 succeeds, Attempt 4 succeeds after LAN drop
          if (connectAttempt <= 2) {
            throw new Error('ETIMEDOUT: terminal unreachable');
          }
        }
        async getDeviceInfo() {
          return {
            serialNumber: 'CD5R192460697',
            model: 'K50-A',
            firmware: 'Ver 6.60',
            totalUsersOnDevice: 19,
            totalFingersOnDevice: 18,
            totalLogsOnDevice: 1199,
            clockOffsetSec: 0,
            deviceTimeIso: new Date().toISOString(),
          };
        }
        async startLiveCapture(_onEvent: any, onClose: any) {
          liveCloseTrigger = onClose;
        }
        async readSizes() {
          return { users: 19, fingers: 18, records: 1199 };
        }
        async disconnect() {}
      }

      const sup = new DeviceSupervisor('dev_sup_test', {
        getDeviceRow: () => ({ ...dbRow }),
        updateDeviceInDb: (_id: string, patch: any) => {
          dbRow = { ...dbRow, ...patch };
          return dbRow;
        },
        getAdapterClass: () => MockTcpAdapter,
        loadDeviceCommKey: () => '0',
        syncDeviceLogs: async () => {
          catchupSyncCalls++;
          return { ok: true, newEventsCount: 1 };
        },
        emitToRenderer: () => {},
        keepaliveIntervalMs: 60_000,
        backoffBaseMs: 25,
        backoffMaxMs: 50,
      });

      // 1. Initial startup connect fails -> schedules backoff retry
      await expect(sup.startLive({ resetRetry: true, syncCatchUp: true })).rejects.toThrow(/ETIMEDOUT/);
      expect(sup.state).toBe('reconnecting');

      // 2. Wait for retry #1 (fails) and retry #2 (succeeds + auto catch-up) — MUST NOT deadlock!
      const waitUntil = async (pred: () => boolean, timeoutMs = 1500) => {
        const deadline = Date.now() + timeoutMs;
        while (!pred()) {
          if (Date.now() > deadline) throw new Error('Timed out waiting for DeviceSupervisor recovery (possible queue deadlock!)');
          await new Promise((r) => setTimeout(r, 15));
        }
      };

      await waitUntil(() => sup.state === 'connected' && catchupSyncCalls === 1);

      // 3. Prove queue is NOT deadlocked by executing a serialized op immediately (also runs automatic post-op catch-up #2!)
      const opResult = await Promise.race([
        sup.runSerializedOp(async () => 'SERIALIZED_OK'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('QUEUE_DEADLOCK_TIMEOUT')), 500)),
      ]);
      expect(opResult).toBe('SERIALIZED_OK');
      expect(sup.state).toBe('connected');
      expect(catchupSyncCalls).toBe(2);

      // 4. Simulate LAN unplug/replug (live socket closes) -> auto reconnects + runs catch-up #3!
      expect(liveCloseTrigger).toBeTypeOf('function');
      liveCloseTrigger!(new Error('ECONNRESET: LAN unplugged'));
      expect(sup.state).toBe('reconnecting');
      await waitUntil(() => sup.state === 'connected' && catchupSyncCalls === 3);

      // 5. Manual disconnect cancels all retries cleanly
      await sup.stopManual();
      expect(sup.state).toBe('disconnected');
      expect(sup.manualDisconnect).toBe(true);
    });

    it('reconciles existing raw events missing daily records (including duplicates from earlier builds) with ZERO historical SMS and validates enrollment dates', () => {
      const {
        persistAndDeriveBatchSqlite,
        reconcileMissingDailyAttendanceSqlite,
      } = requireCjs(path.join(process.cwd(), 'electron/attendanceDerivation.cjs'));

      const memDb = new Database(':memory:');
      memDb.exec(`
        CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE attendanceShifts (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE holidays (id TEXT PRIMARY KEY, date TEXT, type TEXT, rawJson TEXT);
        CREATE TABLE leaveRequests (id TEXT PRIMARY KEY, staffId TEXT, startDate TEXT, endDate TEXT, status TEXT, rawJson TEXT);
        CREATE TABLE attendanceDeviceUsers (id TEXT PRIMARY KEY, deviceId TEXT, personType TEXT, personId TEXT, deviceUid INTEGER, deviceUserId TEXT, displayName TEXT, isDeviceAdmin INTEGER, enrollmentStatus TEXT, createdAt TEXT, updatedAt TEXT, rawJson TEXT);
        CREATE TABLE attendanceRawEvents (id TEXT PRIMARY KEY, idempotencyKey TEXT UNIQUE, deviceId TEXT, deviceSerial TEXT, deviceUserId TEXT, personType TEXT, personId TEXT, date TEXT, punchedAt TEXT, punchState INTEGER, verifyMode INTEGER, source TEXT, hostReceivedAt TEXT, createdAt TEXT, rawJson TEXT);
        CREATE TABLE students (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE enrollments (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE staff (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE studentAttendance (id TEXT PRIMARY KEY, studentId TEXT, classId TEXT, sectionId TEXT, date TEXT, status TEXT, note TEXT, createdAt TEXT, updatedAt TEXT, recordedBy TEXT, rawJson TEXT);
        CREATE TABLE staffAttendance (id TEXT PRIMARY KEY, staffId TEXT, date TEXT, status TEXT, rawJson TEXT);
        CREATE TABLE messageQueue (id TEXT PRIMARY KEY, recipientId TEXT, status TEXT, createdAt TEXT, rawJson TEXT);
      `);

      // Enable SMS to prove reconciliation NEVER queues historical SMS
      memDb.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run(
        'attendanceStudioSettings',
        JSON.stringify({ smsEnabled: true, smsProviderType: 'test_stub', smsTriggerOnIn: true, smsTriggerOnOut: true })
      );

      // Student admitted 2026-12-10, withdrawn 2026-12-20
      memDb.prepare('INSERT INTO students (id, rawJson) VALUES (?, ?)').run(
        'stu_rec_1',
        JSON.stringify({
          id: 'stu_rec_1',
          name: 'Reconcile Student',
          classId: 'cls_7',
          sectionId: 'sec_a',
          admissionDate: '2026-12-10',
          withdrawalDate: '2026-12-20',
          guardianMobile: '01711999888',
          status: 'withdrawn',
        })
      );
      memDb.prepare(
        'INSERT INTO attendanceDeviceUsers (id, deviceId, personType, personId, deviceUid, deviceUserId, displayName, isDeviceAdmin, enrollmentStatus, createdAt, updatedAt, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('dm_rec_1', 'dev_rec', 'student', 'stu_rec_1', 1, '80001', 'Reconcile Student', 0, 'enrolled', '2026-12-10', '2026-12-10', '{}');

      // Insert 3 pre-existing raw events from an earlier build WITHOUT daily records:
      // 1) 2026-12-08 (BEFORE admissionDate -> MUST NOT derive!)
      // 2) 2026-12-14 (VALID tenure -> MUST derive!)
      // 3) 2026-12-22 (AFTER withdrawalDate -> MUST NOT derive!)
      const rawFixtures = [
        { id: 'raw_old_1', key: 'dev_rec|80001|2026-12-08T08:55:00|0', date: '2026-12-08', ts: '2026-12-08T08:55:00' },
        { id: 'raw_old_2', key: 'dev_rec|80001|2026-12-14T08:55:00|0', date: '2026-12-14', ts: '2026-12-14T08:55:00' },
        { id: 'raw_old_3', key: 'dev_rec|80001|2026-12-22T08:55:00|0', date: '2026-12-22', ts: '2026-12-22T08:55:00' },
      ];
      for (const r of rawFixtures) {
        const obj = { id: r.id, idempotencyKey: r.key, deviceId: 'dev_rec', deviceUserId: '80001', personType: 'student', personId: 'stu_rec_1', date: r.date, punchedAt: r.ts, punchState: 0, verifyMode: 0, source: 'biometric_sync' };
        memDb.prepare(`
          INSERT INTO attendanceRawEvents (id, idempotencyKey, deviceId, deviceSerial, deviceUserId, personType, personId, date, punchedAt, punchState, verifyMode, source, hostReceivedAt, createdAt, rawJson)
          VALUES (?, ?, ?, NULL, ?, 'student', ?, ?, ?, 0, 0, 'biometric_sync', ?, ?, ?)
        `).run(r.id, r.key, 'dev_rec', '80001', 'stu_rec_1', r.date, r.ts, r.ts, r.ts, JSON.stringify(obj));
      }

      // First test duplicate re-sync reconciling missing daily record on 2026-12-14
      const dupSync = persistAndDeriveBatchSqlite(
        memDb,
        { id: 'dev_rec', serialNumber: 'SN1', clockOffsetSec: 0 },
        [{ userId: '80001', punchedAt: '2026-12-14T08:55:00', punchState: 0, verifyMode: 0 }],
        'biometric_sync',
        { isHistoricalSync: true }
      );
      expect(dupSync.duplicateCount).toBe(1);
      expect(dupSync.reconciledMissingCount).toBe(1);

      // Run full missing-daily reconciliation sweep -> pre-admission & post-withdrawal dates MUST stay skipped
      const sweep = reconcileMissingDailyAttendanceSqlite(memDb);
      expect(sweep.reconciledCount).toBe(0);

      const attRows = memDb.prepare('SELECT date, status FROM studentAttendance ORDER BY date').all() as any[];
      expect(attRows).toEqual([{ date: '2026-12-14', status: 'present' }]);

      // Strictly ZERO historical SMS queued
      const smsCount = (memDb.prepare('SELECT COUNT(*) AS cnt FROM messageQueue').get() as any).cnt;
      expect(smsCount).toBe(0);
      memDb.close();
    });

    it('excludes future/pre-enrollment/post-withdrawal/holiday dates from BOTH numerator and denominator and enforces half-day, consecutive-absence, and historical session scoping', async () => {
      await saveAttendanceStudioSettings({ weeklyHolidays: [5, 6], stipendMinAttendancePct: 75 });

      const stu: Student = {
        id: 'stu_scope_1',
        studentId: '2608001',
        name: 'Scoped Student',
        nameBn: 'স্কোপড শিক্ষার্থী',
        roll: '001',
        classId: 'cls_9', // promoted later, but historical enrollment was cls_8
        sectionId: 'sec_a',
        status: 'active',
      } as any;

      const historicalEnrollments = [
        {
          id: 'enr_2026_1',
          studentId: 'stu_scope_1',
          academicSessionId: 'sess_2026',
          academicYear: '2026',
          classId: 'cls_8',
          sectionId: 'sec_a',
          roll: '001',
          enrolledDate: '2026-11-02', // Monday Nov 2
          withdrawnDate: '2026-11-10', // Tuesday Nov 10
          status: 'completed',
        },
      ];

      // Applicable working days in 2026-11 for [Nov 2 .. Nov 10] with Fri(6)/Sat(7) off:
      // Nov 2 (Mon), Nov 3 (Tue), Nov 4 (Wed), Nov 5 (Thu), Nov 8 (Sun), Nov 9 (Mon), Nov 10 (Tue) = 7 working days
      await dexieDb.studentAttendance.bulkPut([
        { id: 'sa_pre', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-01', status: 'present', createdAt: '', updatedAt: '' }, // PRE-ENROLLMENT -> must be excluded from numerator!
        { id: 'sa_1', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-02', status: 'present', createdAt: '', updatedAt: '' },
        { id: 'sa_2', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-03', status: 'absent', createdAt: '', updatedAt: '' },
        // Nov 4 left UNMARKED -> must reset consecutive absence streak!
        { id: 'sa_4', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-05', status: 'absent', createdAt: '', updatedAt: '' },
        { id: 'sa_hol', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-06', status: 'present', createdAt: '', updatedAt: '' }, // FRIDAY HOLIDAY -> excluded from numerator!
        { id: 'sa_5', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-08', status: 'absent', createdAt: '', updatedAt: '' }, // Consecutive with Nov 5 across Fri/Sat holiday -> streak = 2!
        { id: 'sa_6', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-09', status: 'present', createdAt: '', updatedAt: '' },
        { id: 'sa_7', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-10', status: 'present', createdAt: '', updatedAt: '' },
        { id: 'sa_post', studentId: 'stu_scope_1', classId: 'cls_8', sectionId: 'sec_a', date: '2026-11-11', status: 'present', createdAt: '', updatedAt: '' }, // POST-WITHDRAWAL -> excluded from numerator!
      ]);

      const report = await buildMonthlyRegisterReport({
        personType: 'student',
        yearMonth: '2026-11',
        students: [stu],
        staff: [],
        classId: 'cls_8',
        academicSessionId: 'sess_2026',
        enrollments: historicalEnrollments,
        now: new Date(2026, 10, 30),
      });

      expect(report.rows).toHaveLength(1);
      const row = report.rows[0];
      expect(row.classId).toBe('cls_8'); // Historical class resolved!
      expect(row.workingDays).toBe(7);
      expect(row.presentDays).toBe(3); // Pre-enrollment, Holiday, Post-withdrawal ALL excluded from numerator!
      expect(row.absentDays).toBe(3);
      expect(row.unmarkedDays).toBe(1);
      expect(row.consecutiveAbsences).toBe(2); // Nov 5 + Nov 8 across Fri/Sat holiday (Nov 3 separated by unmarked Nov 4)
      expect(row.isIncomplete).toBe(true);
      expect(row.stipendStatus).toBe('incomplete');

      // Staff half-day (0.5) test
      const stf: StaffMember = {
        id: 'stf_hd_1',
        name: 'Half Day Teacher',
        nameBn: 'শিক্ষক',
        joiningDate: '2026-11-02',
        status: 'active',
      } as any;
      await dexieDb.staffAttendance.bulkPut([
        { id: 'stf_hd_1_2026-11-02', staffId: 'stf_hd_1', date: '2026-11-02', status: 'present' },
        { id: 'stf_hd_1_2026-11-03', staffId: 'stf_hd_1', date: '2026-11-03', status: 'half_day' },
      ]);
      const stfRep = await buildMonthlyRegisterReport({
        personType: 'staff',
        yearMonth: '2026-11',
        students: [],
        staff: [stf],
        now: new Date(2026, 10, 3), // capAtDate = Nov 3 -> exactly 2 working days (Nov 2, Nov 3)
      });
      expect(stfRep.rows[0].workingDays).toBe(2);
      expect(stfRep.rows[0].presentDays).toBe(1);
      expect(stfRep.rows[0].halfDays).toBe(1);
      expect(stfRep.rows[0].days[3]).toBe('HD');
      expect(stfRep.rows[0].effectivePresentDays).toBe(1.5);
      expect(stfRep.rows[0].percentage).toBe(75); // 1.5 / 2 = 75%
    });

    it('closes punch-loss gaps across temporary ops, failed sync/persistence, and keepalive log-count delta without clearing logs', async () => {
      const { DeviceSupervisor } = requireCjs(path.join(process.cwd(), 'electron/attendanceDeviceManager.cjs'));

      let syncAttempts = 0;
      let deviceRecordCount = 100;
      let liveEventCb: ((ev: any) => void) | null = null;
      let failNextPersist = false;
      let dbRow: any = {
        id: 'dev_gap_test',
        vendor: 'zkteco_tcp',
        host: '192.168.0.201',
        port: 4370,
        serialNumber: 'SN_GAP',
        status: 'disconnected',
        isEnabled: true,
      };

      class GapMockAdapter {
        async connect() {}
        async getDeviceInfo() {
          return {
            serialNumber: 'SN_GAP',
            model: 'K50-A',
            firmware: 'Ver 6.60',
            totalUsersOnDevice: 10,
            totalFingersOnDevice: 10,
            totalLogsOnDevice: deviceRecordCount,
            clockOffsetSec: 0,
            deviceTimeIso: new Date().toISOString(),
          };
        }
        async startLiveCapture(onEvent: any) {
          liveEventCb = onEvent;
        }
        async readSizes() {
          return { users: 10, fingers: 10, records: deviceRecordCount };
        }
        async disconnect() {}
      }

      const sup = new DeviceSupervisor('dev_gap_test', {
        getDeviceRow: () => ({ ...dbRow }),
        updateDeviceInDb: (_id: string, patch: any) => {
          dbRow = { ...dbRow, ...patch };
          return dbRow;
        },
        getAdapterClass: () => GapMockAdapter,
        loadDeviceCommKey: () => '0',
        syncDeviceLogs: async () => {
          syncAttempts++;
          // Simulate 1st sync failure (e.g. transient DB/network hiccup) -> must auto-recover on keepalive!
          if (syncAttempts === 1) throw new Error('Transient sync error');
          return { ok: true, totalOnDevice: deviceRecordCount };
        },
        persistLiveEvent: () => {
          if (failNextPersist) {
            failNextPersist = false;
            throw new Error('SQLITE_BUSY: transient write failure');
          }
          return { newEvents: [{ id: 'ev_1' }] };
        },
        emitToRenderer: () => {},
        keepaliveIntervalMs: 35,
        periodicRecoveryIntervalMs: 60_000,
        backoffBaseMs: 20,
        backoffMaxMs: 40,
      });

      const waitUntil = async (pred: () => boolean, timeoutMs = 1500) => {
        const deadline = Date.now() + timeoutMs;
        while (!pred()) {
          if (Date.now() > deadline) throw new Error('Timed out waiting for punch-loss recovery');
          await new Promise((r) => setTimeout(r, 15));
        }
      };

      // 1. Startup connect: sync attempt #1 fails -> _needsCatchupRecovery = true -> keepalive auto-recovers (attempt #2)!
      await sup.startLive({ resetRetry: true, syncCatchUp: true });
      await waitUntil(() => syncAttempts >= 2 && sup._needsCatchupRecovery === false);

      // 2. Temporary device op (e.g. clock sync / user upload) -> MUST run automatic post-op catch-up (attempt #3)!
      const beforeOp = syncAttempts;
      await sup.runSerializedOp(async () => 'TEMP_OP_OK');
      expect(syncAttempts).toBeGreaterThan(beforeOp);

      // 3. Punch occurs during sync->live handoff (deviceRecordCount increments without live push) -> keepalive detects delta & catches up!
      const beforeDelta = syncAttempts;
      deviceRecordCount = 101;
      await waitUntil(() => syncAttempts > beforeDelta);

      // 4. Live event persistence throws -> sets _needsCatchupRecovery -> keepalive automatically recovers!
      const beforePersistFail = syncAttempts;
      failNextPersist = true;
      expect(liveEventCb).toBeTypeOf('function');
      liveEventCb!({ userId: '70001', punchedAt: '2026-12-30T10:00:00', punchState: 0 });
      await waitUntil(() => syncAttempts > beforePersistFail && sup._needsCatchupRecovery === false);

      await sup.stopManual();
    });
  });

  // =========================================================================
  // Suite 7: Manual Retry Join, Reused Device ID (999901) Protection,
  //          Live Notifications Phrasing & Large-Dataset Class Report Speed
  // =========================================================================
  describe('7. Retry Join, Reused Device ID Guard, Live Notifications & Class Report Performance', () => {
    it('joins an in-flight connection attempt on manual retry instead of racing concurrent connects', async () => {
      const { DeviceSupervisor } = requireCjs(path.join(process.cwd(), 'electron/attendanceDeviceManager.cjs'));

      let connectCalls = 0;
      let dbRow: any = {
        id: 'dev_join_test',
        vendor: 'zkteco_tcp',
        host: '192.168.0.201',
        port: 4370,
        serialNumber: 'SN_JOIN',
        status: 'disconnected',
        isEnabled: true,
      };

      class SlowConnectAdapter {
        async connect() {
          connectCalls++;
          await new Promise((r) => setTimeout(r, 80));
        }
        async getDeviceInfo() {
          return {
            serialNumber: 'SN_JOIN',
            model: 'K50-A',
            firmware: 'Ver 6.60',
            totalUsersOnDevice: 19,
            totalFingersOnDevice: 18,
            totalLogsOnDevice: 1199,
            clockOffsetSec: 0,
            deviceTimeIso: new Date().toISOString(),
          };
        }
        async startLiveCapture() {}
        async readSizes() {
          return { users: 19, fingers: 18, records: 1199 };
        }
        async disconnect() {}
      }

      const sup = new DeviceSupervisor('dev_join_test', {
        getDeviceRow: () => ({ ...dbRow }),
        updateDeviceInDb: (_id: string, patch: any) => {
          dbRow = { ...dbRow, ...patch };
          return dbRow;
        },
        getAdapterClass: () => SlowConnectAdapter,
        loadDeviceCommKey: () => '0',
        syncDeviceLogs: async () => ({ ok: true, totalOnDevice: 1199 }),
        emitToRenderer: () => {},
        keepaliveIntervalMs: 60_000,
      });

      // Fire 3 concurrent manual startLive() calls -> must share the exact same in-flight connect!
      const [r1, r2, r3] = await Promise.all([
        sup.startLive({ resetRetry: true }),
        sup.startLive({ resetRetry: true }),
        sup.startLive({ resetRetry: true }),
      ]);
      expect(connectCalls).toBe(1);
      expect(r1?.id).toBe('dev_join_test');
      expect(r2?.id).toBe('dev_join_test');
      expect(r3?.id).toBe('dev_join_test');
      await sup.stopManual();
    });

    it('prevents reused device ID (999901) from misattributing historical punches recorded before effectiveFrom', () => {
      const { persistAndDeriveBatchSqlite } = requireCjs(path.join(process.cwd(), 'electron/attendanceDerivation.cjs'));
      const memDb = new Database(':memory:');
      memDb.exec(`
        CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE attendanceShifts (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE holidays (id TEXT PRIMARY KEY, date TEXT, type TEXT, rawJson TEXT);
        CREATE TABLE leaveRequests (id TEXT PRIMARY KEY, staffId TEXT, startDate TEXT, endDate TEXT, status TEXT, rawJson TEXT);
        CREATE TABLE attendanceDeviceUsers (id TEXT PRIMARY KEY, deviceId TEXT, personType TEXT, personId TEXT, deviceUid INTEGER, deviceUserId TEXT, displayName TEXT, isDeviceAdmin INTEGER, enrollmentStatus TEXT, createdAt TEXT, updatedAt TEXT, rawJson TEXT);
        CREATE TABLE attendanceRawEvents (id TEXT PRIMARY KEY, idempotencyKey TEXT UNIQUE, deviceId TEXT, deviceSerial TEXT, deviceUserId TEXT, personType TEXT, personId TEXT, date TEXT, punchedAt TEXT, punchState INTEGER, verifyMode INTEGER, source TEXT, hostReceivedAt TEXT, createdAt TEXT, rawJson TEXT);
        CREATE TABLE students (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE enrollments (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE staff (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE studentAttendance (id TEXT PRIMARY KEY, studentId TEXT, classId TEXT, sectionId TEXT, date TEXT, status TEXT, note TEXT, createdAt TEXT, updatedAt TEXT, recordedBy TEXT, rawJson TEXT);
        CREATE TABLE staffAttendance (id TEXT PRIMARY KEY, staffId TEXT, date TEXT, status TEXT, rawJson TEXT);
        CREATE TABLE messageQueue (id TEXT PRIMARY KEY, recipientId TEXT, status TEXT, createdAt TEXT, rawJson TEXT);
      `);

      memDb.prepare('INSERT INTO students (id, rawJson) VALUES (?, ?)').run(
        'stu_new_owner',
        JSON.stringify({ id: 'stu_new_owner', name: 'New Student', classId: 'cls_6', sectionId: 'sec_a', status: 'active' })
      );
      // Old test ID 999901 reassigned to stu_new_owner effective 2026-12-30T10:00:00
      memDb.prepare(
        'INSERT INTO attendanceDeviceUsers (id, deviceId, personType, personId, deviceUid, deviceUserId, displayName, isDeviceAdmin, enrollmentStatus, createdAt, updatedAt, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        'dm_reuse',
        'dev_reuse',
        'student',
        'stu_new_owner',
        20,
        '999901',
        'New Student',
        0,
        'uploaded',
        '2026-12-30T10:00:00',
        '2026-12-30T10:00:00',
        JSON.stringify({ effectiveFrom: '2026-12-30T10:00:00' })
      );

      const res = persistAndDeriveBatchSqlite(
        memDb,
        { id: 'dev_reuse', serialNumber: 'SN1', clockOffsetSec: 0 },
        [
          { userId: '999901', punchedAt: '2026-12-28T09:00:00', punchState: 0, verifyMode: 1 }, // OLD punch -> MUST NOT be attributed to stu_new_owner!
          { userId: '999901', punchedAt: '2026-12-30T10:05:00', punchState: 0, verifyMode: 1 }, // NEW punch -> MUST be attributed!
        ],
        'biometric_sync',
        { isHistoricalSync: true }
      );

      expect(res.unknownUserCount).toBe(1);
      const attDates = (memDb.prepare('SELECT date FROM studentAttendance WHERE studentId = ?').all('stu_new_owner') as any[]).map((r) => r.date);
      expect(attDates).toEqual(['2026-12-30']);
      memDb.close();
    });

    it('formats natural Bengali/English live attendance notifications and never falsely claims departure on ambiguous punches', () => {
      const staffMember: StaffMember = {
        id: 'stf_ansar',
        name: 'Ansar Ahammad',
        nameBn: 'আনসার আহাম্মদ',
        designation: 'Teacher',
        designationBn: 'শিক্ষক',
        subject: 'আইসিটি',
      } as any;
      const student: Student = {
        id: 'stu_nusrat',
        name: 'Nusrat Jahan',
        nameBn: 'নুসরাত জাহান',
        classId: 'cls_6',
        sectionId: 'sec_ka',
        roll: '01',
      } as any;
      const classes = [{ id: 'cls_6', name: 'Class 6', nameBn: '৬ষ্ঠ শ্রেণি' }] as any;
      const sections = [{ id: 'sec_ka', name: 'A', nameBn: 'ক শাখা' }] as any;

      const staffOutBn = formatLiveAttendanceNotification(
        {
          eventId: 'e1',
          idempotencyKey: 'k1',
          personType: 'staff',
          personId: 'stf_ansar',
          date: '2026-12-30',
          punchedAt: '2026-12-30T17:00:00',
          verifiedAction: 'out',
        },
        { isBn: true, students: [student], staff: [staffMember], classes, sections }
      );
      expect(staffOutBn.message).toBe('আনসার আহাম্মদ, শিক্ষক (আইসিটি), বিকাল ০৫:০০ টায় বিদ্যালয় থেকে বের হলেন।');

      const stuInBn = formatLiveAttendanceNotification(
        {
          eventId: 'e2',
          idempotencyKey: 'k2',
          personType: 'student',
          personId: 'stu_nusrat',
          date: '2026-12-30',
          punchedAt: '2026-12-30T08:58:00',
          verifiedAction: 'in',
        },
        { isBn: true, students: [student], staff: [staffMember], classes, sections }
      );
      expect(stuInBn.message).toBe('নুসরাত জাহান (৬ষ্ঠ শ্রেণি, ক শাখা, রোল ০১), সকাল ০৮:৫৮ টায় বিদ্যালয়ে প্রবেশ করলেন।');

      const ambiguousBn = formatLiveAttendanceNotification(
        {
          eventId: 'e3',
          idempotencyKey: 'k3',
          personType: 'staff',
          personId: 'stf_ansar',
          date: '2026-12-30',
          punchedAt: '2026-12-30T13:15:00',
          verifiedAction: 'punch',
        },
        { isBn: true, students: [student], staff: [staffMember], classes, sections }
      );
      expect(ambiguousBn.message).not.toContain('বের হলেন');
      expect(ambiguousBn.message).toContain('হাজিরা নিবন্ধিত হয়েছে');
    });

    it('benchmarks class-wise monthly register performance on synthetic 1,000-student / 20,000-record dataset', async () => {
      const students: Student[] = [];
      const records: any[] = [];
      for (let i = 0; i < 1000; i++) {
        const cls = `cls_${(i % 10) + 1}`;
        const id = `stu_perf_${i}`;
        students.push({
          id,
          studentId: `26${String(i).padStart(5, '0')}`,
          name: `Student ${i}`,
          nameBn: `শিক্ষার্থী ${i}`,
          roll: String((i % 100) + 1),
          classId: cls,
          sectionId: 'sec_a',
          status: 'active',
        } as any);
        // 20 attendance days per student = 20,000 daily records
        for (let d = 1; d <= 20; d++) {
          const ds = `2026-11-${String(d).padStart(2, '0')}`;
          records.push({
            id: `sa_${id}_${ds}`,
            studentId: id,
            classId: cls,
            sectionId: 'sec_a',
            date: ds,
            status: d % 10 === 0 ? 'absent' : 'present',
            createdAt: ds,
            updatedAt: ds,
          });
        }
      }
      await dexieDb.studentAttendance.bulkPut(records);

      const t0 = performance.now();
      const clsReport = await buildMonthlyRegisterReport({
        personType: 'student',
        yearMonth: '2026-11',
        students,
        staff: [],
        classId: 'cls_6',
        now: new Date(2026, 10, 30),
      });
      const elapsedMs = Math.round(performance.now() - t0);

      expect(clsReport.rows).toHaveLength(100);
      expect(elapsedMs).toBeLessThan(3000);
    }, 15_000);
  });
});



