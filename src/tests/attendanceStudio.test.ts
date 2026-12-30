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

      const today = getLocalDateString();
      const batch = [
        { deviceId: dev.id, deviceUserId: '2606001', punchedAt: `${today}T09:04:00`, punchState: 0 },
        { deviceId: dev.id, deviceUserId: '2606001', punchedAt: `${today}T15:55:00`, punchState: 1 },
        { deviceId: dev.id, deviceUserId: '999999', punchedAt: `${today}T09:10:00`, punchState: 0 }, // unknown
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

      const daily = await dexieDb.studentAttendance.where('date').equals(today).toArray();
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
        yearMonth: today.slice(0, 7),
        students: [sampleStudent],
        staff: [sampleStaff],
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
});
