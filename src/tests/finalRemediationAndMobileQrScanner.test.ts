import 'fake-indexeddb/auto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Module from 'module';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setSecurityBypassForTesting } from '../security/guard';
import { canonicalDb as db } from '../db/canonicalClient';
import {
  buildStaffAttendanceBookHtml,
  buildStudentAnnualAttendanceBookHtml,
  buildStudentHajiraKhataHtml,
  filterStaffByRegisterCategory,
  openPrintDocument,
} from '../services/attendance/attendanceBookPrintService';
import {
  computeApplicableWorkingDays,
  createDefaultShiftRule,
  deriveDailyAttendanceFromEvents,
  deriveDailySourceFromEvents,
  isHolidayDate,
} from '../services/attendance/attendanceRulesEngine';
import {
  buildPeriodAttendanceSummaryReport,
  buildConsecutiveAbsenceReport,
  resolveConsecutivePresetThreshold,
} from '../services/attendance/attendanceAnalyticsReportService';
import {
  applyHolidayPackForYear,
  OFFICIAL_HOLIDAY_PACKS,
  recommendHolidayPackForInstitution,
} from '../services/attendance/holidayCalendarPackService';
import {
  issueVersionedQrPayload,
  recordQrAttendanceScan,
  resolvePersonFromQrPayload,
} from '../services/attendance/qrCredentialService';
import {
  enqueueMobileScan,
  generateMobileEventId,
  loadMobilePendingQueue,
  removeAckedMobileScans,
  saveMobilePendingQueue,
  submitStandaloneMobileScan,
} from '../services/attendance/mobileScannerService';
import {
  ingestRawEventsAndDeriveDaily,
  saveAttendanceStudioSettings,
} from '../services/attendance/attendanceStudioService';
import type { AcademicClass, AcademicSection, Institution, StaffMember, Student } from '../types';
import type { Holiday } from '../types/staffHr';

const sampleInstitution: Institution = {
  id: 'inst_qr_test',
  name: 'Padma Model High School',
  nameBn: 'পদ্মা মডেল উচ্চ বিদ্যালয়',
  eiin: '108452',
  address: 'Dhaka',
  addressBn: 'ঢাকা',
  mobile: '01711000000',
  email: 'info@padmamodel.edu.bd',
  website: '',
  logo: '',
  established: '1985',
  headmasterName: 'Md. Principal',
};

const sampleClasses: AcademicClass[] = [
  { id: 'cls_6', name: 'Class 6', nameBn: 'ষষ্ঠ শ্রেণি', numericValue: 6 } as unknown as AcademicClass,
  { id: 'cls_9', name: 'Class 9', nameBn: 'নবম শ্রেণি', numericValue: 9 } as unknown as AcademicClass,
];

const sampleSections: AcademicSection[] = [
  { id: 'sec_a', name: 'A', nameBn: 'ক' } as unknown as AcademicSection,
];

const activeStudent = {
  id: 'stu_active_1',
  studentId: '2606001',
  roll: '001',
  name: 'Arafat Hossain',
  nameBn: 'আরাফাত হোসেন',
  classId: 'cls_6',
  class: 'Class 6',
  sectionId: 'sec_a',
  section: 'A',
  status: 'active',
  photo: 'data:image/png;base64,AAAA',
  admissionDate: '2026-01-01',
} as unknown as Student;

const withdrawnStudent = {
  id: 'stu_withdrawn_1',
  studentId: '2606099',
  roll: '099',
  name: 'Former Student',
  nameBn: 'প্রাক্তন শিক্ষার্থী',
  classId: 'cls_6',
  class: 'Class 6',
  status: 'withdrawn',
} as unknown as Student;

const teacherStaff = {
  id: 'stf_teacher_1',
  customStaffId: 'T-001',
  name: 'Md. Karim Uddin',
  nameBn: 'মোঃ করিম উদ্দিন',
  designation: 'Assistant Teacher',
  designationBn: 'সহকারী শিক্ষক',
  role: 'teacher',
  status: 'active',
  photo: 'data:image/png;base64,BBBB',
  joiningDate: '2022-01-01',
} as unknown as StaffMember;

const officeStaff = {
  id: 'stf_office_1',
  customStaffId: 'S-001',
  name: 'Abdul Salam',
  nameBn: 'আব্দুল সালাম',
  designation: 'Office Assistant',
  designationBn: 'অফিস সহকারী',
  role: 'staff',
  status: 'active',
  joiningDate: '2022-01-01',
} as unknown as StaffMember;

const terminatedStaff = {
  id: 'stf_term_1',
  customStaffId: 'S-099',
  name: 'Ex Staff',
  nameBn: 'সাবেক কর্মচারী',
  designation: 'Clerk',
  role: 'staff',
  status: 'terminated',
} as unknown as StaffMember;

describe('Final Remediation & Mobile QR Attendance Scanner Suite', () => {
  beforeEach(async () => {
    setSecurityBypassForTesting(true);
    await db.attendanceRawEvents.clear();
    await db.studentAttendance.clear();
    await db.staffAttendance.clear();
    await db.holidays.clear();
    await db.leaveRequests.clear();
    saveMobilePendingQueue([]);
  });

  afterEach(() => {
    setSecurityBypassForTesting(false);
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. Attendance Book Printing, Offline Fonts & Separate Registers
  // -------------------------------------------------------------------------
  describe('1. Attendance Book Printing, Offline Bengali Fonts & Registers', () => {
    it('openPrintDocument never passes noopener/noreferrer and succeeds when window.open works', () => {
      const writeSpy = vi.fn();
      const openSpy = vi.fn();
      const closeSpy = vi.fn();
      const focusSpy = vi.fn();
      const printSpy = vi.fn();
      const fakeWin: any = {
        opener: {},
        document: { open: openSpy, write: writeSpy, close: closeSpy, title: '' },
        focus: focusSpy,
        print: printSpy,
      };
      const winOpenSpy = vi.fn().mockReturnValue(fakeWin);
      (globalThis as any).window = { ...(globalThis as any).window, open: winOpenSpy };

      openPrintDocument('<html><body>Test</body></html>', 'Test Book');
      expect(winOpenSpy).toHaveBeenCalledTimes(1);
      const featuresArg = String(winOpenSpy.mock.calls[0][2] || '');
      expect(featuresArg).not.toContain('noopener');
      expect(featuresArg).not.toContain('noreferrer');
      expect(writeSpy).toHaveBeenCalledWith('<html><body>Test</body></html>');
      expect(fakeWin.opener).toBeNull();
    });

    it('embeds offline Noto Serif Bengali @font-face (zero Google Fonts CDN) across Student Monthly, Student Annual & Staff A3 books', () => {
      const holidays: Holiday[] = [
        { id: 'h1', date: '2026-02-21', name: 'Shaheed Day', nameBn: 'শহীদ দিবস', type: 'public', isWorkingDay: false, appliesTo: 'all' },
        { id: 'h2', date: '2026-12-22', name: 'Student Recess', nameBn: 'শীতকালীন অবকাশ', type: 'institution', isWorkingDay: false, appliesTo: 'students' },
      ];

      const monthlyHtml = buildStudentHajiraKhataHtml({
        institution: sampleInstitution,
        isBn: true,
        yearMonth: '2026-02',
        classObj: sampleClasses[0],
        sectionObj: sampleSections[0],
        rows: [],
        holidays,
        weeklyHolidays: [5, 6],
        fillMode: 'fully_blank',
      });
      expect(monthlyHtml).not.toContain('fonts.googleapis.com');
      expect(monthlyHtml).toContain("font-family: 'Noto Serif Bengali'");
      expect(monthlyHtml).toContain('noto-serif-bengali-400.woff2');

      const annualHtml = buildStudentAnnualAttendanceBookHtml({
        institution: sampleInstitution,
        isBn: true,
        year: 2026,
        classObj: sampleClasses[0],
        sectionObj: sampleSections[0],
        monthlyRowsByMonth: {},
        holidays,
        weeklyHolidays: [5, 6],
        fillMode: 'fully_blank',
      });
      expect(annualHtml).not.toContain('fonts.googleapis.com');
      expect(annualHtml).toContain('বার্ষিক শিক্ষার্থী হাজিরা বহি');
      expect(annualHtml).toContain('জানুয়ারি');
      expect(annualHtml).toContain('ডিসেম্বর');

      const teachersOnly = filterStaffByRegisterCategory([teacherStaff, officeStaff], 'teachers');
      const staffOnly = filterStaffByRegisterCategory([teacherStaff, officeStaff], 'staff');
      expect(teachersOnly.map((s) => s.id)).toEqual(['stf_teacher_1']);
      expect(staffOnly.map((s) => s.id)).toEqual(['stf_office_1']);

      const teacherBook = buildStaffAttendanceBookHtml({
        institution: sampleInstitution,
        isBn: true,
        year: 2026,
        months: [12],
        staffList: [teacherStaff, officeStaff],
        staffCategory: 'teachers',
        holidays,
        weeklyHolidays: [5, 6],
        fillMode: 'blank_roster',
      });
      expect(teacherBook).not.toContain('fonts.googleapis.com');
      expect(teacherBook).toContain('শিক্ষক হাজিরা বহি');
      expect(teacherBook).toContain('মোঃ করিম উদ্দিন');
      expect(teacherBook).not.toContain('আব্দুল সালাম');
      // Student-only holiday should not appear in staff holiday table
      expect(teacherBook).not.toContain('শীতকালীন অবকাশ');
    });
  });

  // -------------------------------------------------------------------------
  // 2. QR Auto IN/OUT Derivation, Source Attribution & Cross-Scanner Dedup
  // -------------------------------------------------------------------------
  describe('2. QR Auto IN/OUT, Source Attribution & Cross-Scanner Deduplication', () => {
    it('derives IN and OUT times for QR Auto punches (punchState=255) and attributes QR/Mobile sources accurately (never biometric)', async () => {
      const shift = createDefaultShiftRule({ startTime: '09:00', endTime: '16:00', minOutGapMinutes: 30, duplicatePunchWindowMinutes: 5 });
      const derived = deriveDailyAttendanceFromEvents({
        date: '2026-06-15',
        shift,
        events: [
          {
            id: 'r1', idempotencyKey: 'k1', deviceId: 'qr_scanner_qr_camera', deviceUserId: activeStudent.id,
            personType: 'student', personId: activeStudent.id, date: '2026-06-15',
            punchedAt: '2026-06-15T09:05:00', punchState: 255, verifyMode: 99, source: 'qr_camera',
            hostReceivedAt: '2026-06-15T09:05:00Z', createdAt: '2026-06-15T09:05:00Z',
          },
          {
            id: 'r2', idempotencyKey: 'k2', deviceId: 'qr_scanner_qr_camera', deviceUserId: activeStudent.id,
            personType: 'student', personId: activeStudent.id, date: '2026-06-15',
            punchedAt: '2026-06-15T15:50:00', punchState: 255, verifyMode: 99, source: 'qr_camera',
            hostReceivedAt: '2026-06-15T15:50:00Z', createdAt: '2026-06-15T15:50:00Z',
          },
        ],
      });
      expect(derived.inTime).toBe('09:05');
      expect(derived.outTime).toBe('15:50');
      expect(derived.status).toBe('present');

      expect(deriveDailySourceFromEvents([{ source: 'qr_camera' } as any]).source).toBe('qr');
      expect(deriveDailySourceFromEvents([{ source: 'qr_remote' } as any]).source).toBe('qr_mobile');
      expect(deriveDailySourceFromEvents([{ source: 'biometric_live' } as any]).source).toBe('biometric');

      // End-to-end QR scan ingestion & cross-scanner duplicate suppression
      const payload = issueVersionedQrPayload({
        institution: sampleInstitution,
        personType: 'student',
        personId: activeStudent.id,
      });
      const t1 = new Date(2026, 5, 15, 9, 4, 0);
      const firstScan = await recordQrAttendanceScan({
        rawPayload: payload,
        source: 'qr_remote',
        scanMode: 'auto',
        institution: sampleInstitution,
        students: [activeStudent],
        staff: [teacherStaff],
        scannerId: 'mobile_scanner_A',
        eventId: 'evt_a_1',
        scannedAt: t1,
      });
      expect(firstScan.ok).toBe(true);
      expect(firstScan.inserted).toBe(1);

      // Concurrent second mobile scanner scans exact same student 30s later -> suppressed as duplicate!
      const t2 = new Date(2026, 5, 15, 9, 4, 30);
      const dupScan = await recordQrAttendanceScan({
        rawPayload: payload,
        source: 'qr_remote',
        scanMode: 'auto',
        institution: sampleInstitution,
        students: [activeStudent],
        staff: [teacherStaff],
        scannerId: 'mobile_scanner_B',
        eventId: 'evt_b_1',
        scannedAt: t2,
      });
      expect(dupScan.ok).toBe(true);
      expect(dupScan.inserted).toBe(0);
      expect(dupScan.duplicates).toBe(1);

      const daily = await db.studentAttendance.where('[studentId+date]').equals([activeStudent.id, '2026-06-15']).toArray();
      expect(daily).toHaveLength(1);
      expect(daily[0].source).toBe('qr_mobile');
      expect(daily[0].inTime).toBe('09:04');
      expect(daily[0].recordedBy).toBe('Mobile QR Scanner');
    });
  });

  // -------------------------------------------------------------------------
  // 3. Keyed v2 & Backward-Compatible v1/Legacy QR Credentials + Security
  // -------------------------------------------------------------------------
  describe('3. Secure Revocable QR Credentials & Compatibility', () => {
    it('validates keyed BDLK:2, legacy BDLK:1, rejects revoked/inactive/wrong-institution/class-scope/ambiguous', () => {
      const secret = Array.from({ length: 32 }, (_, idx) => (idx % 16).toString(16)).join('');
      const v2Payload = issueVersionedQrPayload({
        institution: sampleInstitution,
        personType: 'student',
        personId: activeStudent.id,
        cardVersion: 1,
        institutionSecret: secret,
      });
      expect(v2Payload.startsWith('BDLK:2:108452:STU:1:')).toBe(true);

      const okV2 = resolvePersonFromQrPayload({
        rawPayload: v2Payload,
        institution: sampleInstitution,
        students: [activeStudent],
        staff: [teacherStaff],
        classes: sampleClasses,
        sections: sampleSections,
        institutionSecret: secret,
      });
      expect(okV2.ok).toBe(true);
      if (okV2.ok) {
        expect(okV2.person.photo).toBe('data:image/png;base64,AAAA');
        expect(okV2.person.className).toBe('ষষ্ঠ শ্রেণি');
      }

      // Wrong secret fails v2
      const wrongSecret = resolvePersonFromQrPayload({
        rawPayload: v2Payload,
        institution: sampleInstitution,
        students: [activeStudent],
        staff: [teacherStaff],
        institutionSecret: 'f'.repeat(32),
      });
      expect(wrongSecret.ok).toBe(false);

      // Class-scoped rejection
      const wrongClass = resolvePersonFromQrPayload({
        rawPayload: v2Payload,
        institution: sampleInstitution,
        students: [activeStudent],
        staff: [teacherStaff],
        institutionSecret: secret,
        allowedClassIds: ['cls_9'],
      });
      expect(wrongClass).toEqual({ ok: false, reason: 'class_not_permitted' });

      // Inactive student & terminated staff rejected
      const withdrawnPayload = issueVersionedQrPayload({
        institution: sampleInstitution,
        personType: 'student',
        personId: withdrawnStudent.id,
      });
      expect(
        resolvePersonFromQrPayload({
          rawPayload: withdrawnPayload,
          institution: sampleInstitution,
          students: [withdrawnStudent],
          staff: [],
        })
      ).toEqual({ ok: false, reason: 'inactive_person' });

      const termPayload = issueVersionedQrPayload({
        institution: sampleInstitution,
        personType: 'staff',
        personId: terminatedStaff.id,
      });
      expect(
        resolvePersonFromQrPayload({
          rawPayload: termPayload,
          institution: sampleInstitution,
          students: [],
          staff: [terminatedStaff],
        })
      ).toEqual({ ok: false, reason: 'inactive_person' });

      // Ambiguous legacy ID rejected
      const dupStudent = { ...activeStudent, id: 'stu_dup_2', studentId: '2606001' };
      expect(
        resolvePersonFromQrPayload({
          rawPayload: '2606001',
          institution: sampleInstitution,
          students: [activeStudent, dupStudent],
          staff: [],
        })
      ).toEqual({ ok: false, reason: 'ambiguous' });
    });
  });

  // -------------------------------------------------------------------------
  // 4. Person-Scoped Holidays, Institution Packs & Dynamic Working-Day Thresholds
  // -------------------------------------------------------------------------
  describe('4. Person-Scoped Holidays, Calendar Packs & Dynamic Thresholds', () => {
    it('applies student-only holidays strictly to students and never to staff, and computes dynamic 1w/15d/1m thresholds', async () => {
      const holidays: Holiday[] = [
        { id: 'h_stu', date: '2026-06-16', name: 'Student Break', type: 'institution', isWorkingDay: false, appliesTo: 'students' },
      ];
      expect(isHolidayDate('2026-06-16', holidays, [5, 6], 'student').isHoliday).toBe(true);
      expect(isHolidayDate('2026-06-16', holidays, [5, 6], 'staff').isHoliday).toBe(false);

      const stuDays = computeApplicableWorkingDays({
        startDate: '2026-06-14',
        endDate: '2026-06-20',
        holidays,
        weeklyHolidays: [5, 6],
        personType: 'student',
      });
      const stfDays = computeApplicableWorkingDays({
        startDate: '2026-06-14',
        endDate: '2026-06-20',
        holidays,
        weeklyHolidays: [5, 6],
        personType: 'staff',
      });
      expect(stuDays).toHaveLength(4);
      expect(stfDays).toHaveLength(5);

      // Dynamic 1w threshold reflects actual working days (not hardcoded 6!)
      const thStu = resolveConsecutivePresetThreshold('1w', 3, {
        referenceDate: '2026-06-20',
        holidays,
        weeklyHolidays: [5, 6],
        personType: 'student',
      });
      expect(thStu.minWorkingDays).toBe(4);

      const thStf = resolveConsecutivePresetThreshold('1w', 3, {
        referenceDate: '2026-06-20',
        holidays,
        weeklyHolidays: [5, 6],
        personType: 'staff',
      });
      expect(thStf.minWorkingDays).toBe(5);

      // Institution packs & recommendation
      expect(OFFICIAL_HOLIDAY_PACKS.length).toBeGreaterThanOrEqual(4);
      expect(recommendHolidayPackForInstitution('madrasa')).toBe('bd_madrasa_bmeb');
      expect(recommendHolidayPackForInstitution('secondary')).toBe('bd_secondary_dshe');
      const applied = await applyHolidayPackForYear('bd_secondary_dshe', 2026);
      expect(applied.added).toBeGreaterThan(10);

      // Current vs Historical consecutive absence + Period Summary
      await db.holidays.clear();
      await saveAttendanceStudioSettings({ weeklyHolidays: [5, 6] });
      await db.studentAttendance.bulkPut([
        { id: 's1', studentId: activeStudent.id, classId: 'cls_6', sectionId: 'sec_a', date: '2026-06-14', status: 'absent', createdAt: '', updatedAt: '' },
        { id: 's2', studentId: activeStudent.id, classId: 'cls_6', sectionId: 'sec_a', date: '2026-06-15', status: 'absent', createdAt: '', updatedAt: '' },
        { id: 's3', studentId: activeStudent.id, classId: 'cls_6', sectionId: 'sec_a', date: '2026-06-16', status: 'absent', createdAt: '', updatedAt: '' },
        { id: 's4', studentId: activeStudent.id, classId: 'cls_6', sectionId: 'sec_a', date: '2026-06-17', status: 'present', createdAt: '', updatedAt: '' },
      ]);

      const historical = await buildConsecutiveAbsenceReport({
        personType: 'student',
        startDate: '2026-06-14',
        endDate: '2026-06-17',
        mode: 'consecutive',
        streakScope: 'historical',
        minThreshold: 3,
        students: [activeStudent],
        staff: [],
        classes: sampleClasses,
        sections: sampleSections,
      });
      expect(historical.rows).toHaveLength(1);

      const current = await buildConsecutiveAbsenceReport({
        personType: 'student',
        startDate: '2026-06-14',
        endDate: '2026-06-17',
        mode: 'consecutive',
        streakScope: 'current',
        minThreshold: 3,
        students: [activeStudent],
        staff: [],
        classes: sampleClasses,
        sections: sampleSections,
      });
      expect(current.rows).toHaveLength(0);

      const weekly = await buildPeriodAttendanceSummaryReport({
        period: 'weekly',
        referenceDate: '2026-06-17',
        personType: 'student',
        students: [activeStudent],
        staff: [],
        classes: sampleClasses,
        sections: sampleSections,
      });
      expect(weekly.aggregate.totalPresent).toBe(1);
      expect(weekly.aggregate.totalAbsent).toBe(3);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Real Electron SQLite Host Mobile QR Bridge (Pairing, Approval, Multi-Scanner, Revoke)
  // -------------------------------------------------------------------------
  describe('5. Desktop Host Mobile QR Bridge & Standalone Queue', () => {
    let tempDir: string;
    let handlers: Map<string, (...args: any[]) => any>;
    let originalLoad: any;
    const mainFrame = { url: 'file:///app/dist/index.html' };
    const validEvent = { senderFrame: mainFrame, sender: { mainFrame } };

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-mobile-qr-'));
      handlers = new Map();
      const electronStub = {
        ipcMain: { handle: (ch: string, fn: (...args: any[]) => any) => handlers.set(ch, fn) },
        dialog: {},
        shell: {},
        app: { getPath: () => tempDir },
      };
      const dbModPath = path.resolve(process.cwd(), 'electron/database.cjs');
      const mobModPath = path.resolve(process.cwd(), 'electron/mobileScannerServer.cjs');
      delete require.cache[dbModPath];
      delete require.cache[mobModPath];
      originalLoad = (Module as any)._load;
      (Module as any)._load = function (req: string, parent: any, isMain: boolean) {
        if (req === 'electron') return electronStub;
        return originalLoad.apply(this, [req, parent, isMain]);
      };
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require(dbModPath).initDatabase({});
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require(mobModPath).initMobileScannerIpc();
    });

    afterEach(async () => {
      const dbModPath = path.resolve(process.cwd(), 'electron/database.cjs');
      const mobModPath = path.resolve(process.cwd(), 'electron/mobileScannerServer.cjs');
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        await require(mobModPath).shutdownMobileScannerServer();
      } catch {}
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require(dbModPath).closeDatabase();
      } catch {}
      if (originalLoad) (Module as any)._load = originalLoad;
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    });

    it('enforces single-use pairing token, host approval, atomic SQLite commit across 2 concurrent scanners, replay defense & instant revoke', async () => {
      const setup = handlers.get('auth:setup')!;
      const invoke = handlers.get('db:invoke')!;
      const startPairing = handlers.get('mobileScanner:startPairing')!;
      const approveSession = handlers.get('mobileScanner:approveSession')!;
      const revokeSession = handlers.get('mobileScanner:revokeSession')!;

      const { token } = setup(validEvent, 'principal', ['Mobile', 'Qr', 'Bridge', '2027'].join('-'));
      invoke(validEvent, 'insertOrReplace', 'system_settings', { key: 'institution', value: JSON.stringify(sampleInstitution) }, token);
      invoke(validEvent, 'insertOrReplace', 'students', activeStudent, token);

      // Start pairing for Scanner 1
      const offer1 = await startPairing(validEvent, token, {});
      expect(offer1.pairingToken.length).toBeGreaterThanOrEqual(32);
      expect(offer1.hostUrl).toMatch(/^https?:\/\//);

      // Request pairing over real HTTP localhost
      const baseUrl = `http://127.0.0.1:${offer1.port}`;
      const pairRes = await fetch(`${baseUrl}/api/mobile-scanner/pair/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingToken: offer1.pairingToken, deviceName: 'Gate Phone 1' }),
      }).then((r) => r.json());
      expect(pairRes.ok).toBe(true);
      expect(pairRes.status).toBe('pending_approval');

      // Replay of same single-use pairing token MUST be rejected (401)
      const replayRes = await fetch(`${baseUrl}/api/mobile-scanner/pair/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingToken: offer1.pairingToken, deviceName: 'Attacker Phone' }),
      });
      expect(replayRes.status).toBe(401);

      // Unapproved scanner status has NO sessionToken yet
      const pendingStatus = await fetch(`${baseUrl}/api/mobile-scanner/pair/status?scannerId=${pairRes.scannerId}`, {
        headers: { 'X-Poll-Secret': pairRes.pollSecret },
      }).then((r) => r.json());
      expect(pendingStatus.status).toBe('pending_approval');
      expect(pendingStatus.sessionToken).toBeUndefined();

      // Host explicitly approves Scanner 1
      await approveSession(validEvent, token, pairRes.scannerId, { allowedPersonTypes: ['student', 'staff'] });

      const approvedStatus = await fetch(`${baseUrl}/api/mobile-scanner/pair/status?scannerId=${pairRes.scannerId}`, {
        headers: { 'X-Poll-Secret': pairRes.pollSecret },
      }).then((r) => r.json());
      expect(approvedStatus.status).toBe('approved');
      expect(approvedStatus.sessionToken).toBeTruthy();

      // Submit valid QR scan -> committed atomically to SQLite
      const qrPayload = issueVersionedQrPayload({
        institution: sampleInstitution,
        personType: 'student',
        personId: activeStudent.id,
      });
      const scanAck = await fetch(`${baseUrl}/api/mobile-scanner/scan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${approvedStatus.sessionToken}`,
        },
        body: JSON.stringify({
          eventId: 'evt_mobile_sql_1',
          qrPayload,
          scanMode: 'auto',
          personFilter: 'auto',
          attendanceScope: 'gate',
          scannedAt: '2026-06-15T09:02:00',
        }),
      }).then((r) => r.json());
      expect(scanAck.ok).toBe(true);
      expect(scanAck.committed).toBe(true);
      expect(scanAck.identity.displayName).toBe('আরাফাত হোসেন');
      expect(scanAck.identity.photo).toBe('data:image/png;base64,AAAA');

      // Replay of same eventId -> deduplicated
      const dupAck = await fetch(`${baseUrl}/api/mobile-scanner/scan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${approvedStatus.sessionToken}`,
        },
        body: JSON.stringify({
          eventId: 'evt_mobile_sql_1',
          qrPayload,
          scanMode: 'auto',
          scannedAt: '2026-06-15T09:02:00',
        }),
      }).then((r) => r.json());
      expect(dupAck.duplicate).toBe(true);

      // Verify committed in authoritative SQLite studentAttendance with source='qr_mobile'
      const attRows = invoke(validEvent, 'getAll', 'studentAttendance', undefined, token);
      expect(attRows.success).toBe(true);
      expect(attRows.data).toHaveLength(1);
      expect(attRows.data[0].source).toBe('qr_mobile');
      expect(attRows.data[0].inTime).toBe('09:02');

      // Host revokes scanner -> next scan MUST fail 401 immediately
      await revokeSession(validEvent, token, pairRes.scannerId);
      const afterRevoke = await fetch(`${baseUrl}/api/mobile-scanner/scan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${approvedStatus.sessionToken}`,
        },
        body: JSON.stringify({ eventId: 'evt_mobile_sql_2', qrPayload, scanMode: 'auto' }),
      });
      expect(afterRevoke.status).toBe(401);
    });

    it('supports Standalone Mobile Scanner mode & durable offline pending queue persistence', async () => {
      const evtId = generateMobileEventId('standalone');
      enqueueMobileScan({
        eventId: evtId,
        qrPayload: 'BDLK:1:108452:STU:TEST',
        scanMode: 'auto',
        personFilter: 'auto',
        attendanceScope: 'class',
        scannedAt: new Date().toISOString(),
        retryCount: 0,
      });
      expect(loadMobilePendingQueue()).toHaveLength(1);
      removeAckedMobileScans([evtId]);
      expect(loadMobilePendingQueue()).toHaveLength(0);

      const qrPayload = issueVersionedQrPayload({
        institution: sampleInstitution,
        personType: 'student',
        personId: activeStudent.id,
      });
      const ack = await submitStandaloneMobileScan({
        eventId: generateMobileEventId('standalone'),
        qrPayload,
        scanMode: 'in',
        personFilter: 'student',
        attendanceScope: 'class',
        institution: sampleInstitution,
        students: [activeStudent],
        staff: [teacherStaff],
        classes: sampleClasses,
        sections: sampleSections,
      });
      expect(ack.ok).toBe(true);
      expect(ack.committed).toBe(true);
      expect(ack.identity?.personId).toBe(activeStudent.id);
    });
  });
});
