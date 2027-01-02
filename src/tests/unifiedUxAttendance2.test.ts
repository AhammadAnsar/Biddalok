import { describe, expect, it } from 'vitest';
import {
  evaluateAbsenceStreaks,
  rankHighestAttendanceRows,
  resolveConsecutivePresetThreshold,
} from '../services/attendance/attendanceAnalyticsReportService';
import { filterHolidaysForPersonType } from '../services/attendance/holidayCalendarPackService';
import {
  buildStaffAttendanceBookHtml,
  buildStudentHajiraKhataHtml,
} from '../services/attendance/attendanceBookPrintService';
import {
  issueVersionedQrPayload,
  parseQrPayload,
  resolvePersonFromQrPayload,
} from '../services/attendance/qrCredentialService';
import type { Institution, StaffMember, Student } from '../types';
import type { Holiday } from '../types/staffHr';

describe('Unified UX, Admission & Attendance Studio 2.0 — Core Regression Suite', () => {
  describe('W4: Consecutive Absence Streak vs Total Absences', () => {
    it('separates scattered total absences from true consecutive working-day streaks', () => {
      // 7 consecutive working days (weekends already excluded by workingDays list)
      const workingDays = [
        '2026-03-01',
        '2026-03-02',
        '2026-03-03',
        '2026-03-04',
        '2026-03-05',
        '2026-03-08', // Fri-Sat skipped -> Sun
        '2026-03-09',
      ];
      // Scattered 4 total absences, max consecutive = 2 (Mar 05 + Mar 08 across weekend!)
      const scattered = new Map<string, string>([
        ['2026-03-01', 'absent'],
        ['2026-03-02', 'present'],
        ['2026-03-03', 'absent'],
        ['2026-03-04', 'present'],
        ['2026-03-05', 'absent'],
        ['2026-03-08', 'absent'],
        ['2026-03-09', 'present'],
      ]);

      const res = evaluateAbsenceStreaks(workingDays, scattered);
      expect(res.totalAbsentDays).toBe(4);
      expect(res.maxConsecutiveAbsent).toBe(2);
      expect(res.streakStartDate).toBe('2026-03-05');
      expect(res.streakEndDate).toBe('2026-03-08');
      expect(res.hasIncompleteData).toBe(false);
    });

    it('breaks confirmed streak on unmarked days and flags hasIncompleteData', () => {
      const workingDays = ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04'];
      const map = new Map<string, string>([
        ['2026-03-01', 'absent'],
        ['2026-03-02', 'absent'],
        // 2026-03-03 unmarked
        ['2026-03-04', 'absent'],
      ]);

      const res = evaluateAbsenceStreaks(workingDays, map);
      expect(res.maxConsecutiveAbsent).toBe(2);
      expect(res.currentConsecutiveAbsent).toBe(1);
      expect(res.unmarkedDays).toBe(1);
      expect(res.hasIncompleteData).toBe(true);
    });

    it('resolves all consecutive absence presets deterministically', () => {
      expect(resolveConsecutivePresetThreshold('3d').minWorkingDays).toBe(3);
      expect(resolveConsecutivePresetThreshold('4d').minWorkingDays).toBe(4);
      expect(resolveConsecutivePresetThreshold('5d').minWorkingDays).toBe(5);
      // Dynamic working-day presets reflect actual applicable working days (default Fri/Sat off -> 5 in 7d)
      const oneWeek = resolveConsecutivePresetThreshold('1w', 3, { referenceDate: '2026-06-20', weeklyHolidays: [5, 6] });
      expect(oneWeek.minWorkingDays).toBe(5);
      const fifteenDays = resolveConsecutivePresetThreshold('15d', 3, { referenceDate: '2026-06-20', weeklyHolidays: [5, 6] });
      expect(fifteenDays.minWorkingDays).toBe(10);
      const oneMonth = resolveConsecutivePresetThreshold('1m', 3, { referenceDate: '2026-06-20', weeklyHolidays: [5, 6] });
      expect(oneMonth.minWorkingDays).toBeGreaterThanOrEqual(20);
      expect(oneMonth.minWorkingDays).toBeLessThanOrEqual(23);
      expect(resolveConsecutivePresetThreshold('custom', 9).minWorkingDays).toBe(9);
    });
  });

  describe('W4: Highest Attendance Ranker', () => {
    it('shares ranks on ties (1, 1, 3) and excludes incomplete registers when configured', () => {
      const ranked = rankHighestAttendanceRows(
        [
          {
            personId: 's1',
            personType: 'student',
            name: 'Amina',
            rollOrId: '01',
            className: 'Class 6',
            workingDays: 20,
            markedDays: 20,
            coveragePct: 100,
            presentDays: 20,
            lateDays: 0,
            halfDays: 0,
            absentDays: 0,
            leaveDays: 0,
            unmarkedDays: 0,
            attendancePct: 100,
            isIncomplete: false,
          },
          {
            personId: 's2',
            personType: 'student',
            name: 'Karim',
            rollOrId: '02',
            className: 'Class 6',
            workingDays: 20,
            markedDays: 20,
            coveragePct: 100,
            presentDays: 20,
            lateDays: 0,
            halfDays: 0,
            absentDays: 0,
            leaveDays: 0,
            unmarkedDays: 0,
            attendancePct: 100,
            isIncomplete: false,
          },
          {
            personId: 's3',
            personType: 'student',
            name: 'Rahim',
            rollOrId: '03',
            className: 'Class 6',
            workingDays: 20,
            markedDays: 20,
            coveragePct: 100,
            presentDays: 18,
            lateDays: 0,
            halfDays: 0,
            absentDays: 2,
            leaveDays: 0,
            unmarkedDays: 0,
            attendancePct: 90,
            isIncomplete: false,
          },
          {
            personId: 's4',
            personType: 'student',
            name: 'IncompleteStudent',
            rollOrId: '04',
            className: 'Class 6',
            workingDays: 20,
            markedDays: 2,
            coveragePct: 10,
            presentDays: 2,
            lateDays: 0,
            halfDays: 0,
            absentDays: 0,
            leaveDays: 0,
            unmarkedDays: 18,
            attendancePct: 10,
            isIncomplete: true,
          },
        ],
        { minCoveragePct: 80, excludeIncomplete: true }
      );

      expect(ranked.map((r) => ({ id: r.personId, rank: r.rank }))).toEqual([
        { id: 's1', rank: 1 },
        { id: 's2', rank: 1 },
        { id: 's3', rank: 3 },
      ]);
    });
  });

  describe('W4: Unified Holiday Calendar Applicability Scope', () => {
    it('filters student-only and staff-only holidays independently while keeping shared holidays', () => {
      const holidays: Holiday[] = [
        { id: 'h1', date: '2026-02-21', name: 'Shaheed Day', type: 'public', isWorkingDay: false, appliesTo: 'all' },
        { id: 'h2', date: '2026-06-10', name: 'Exam Prep Break', type: 'institution', isWorkingDay: false, appliesTo: 'students' },
        { id: 'h3', date: '2026-06-12', name: 'Staff Admin Day', type: 'institution', isWorkingDay: false, appliesTo: 'staff' },
      ];

      expect(filterHolidaysForPersonType(holidays, 'student').map((h) => h.id)).toEqual(['h1', 'h2']);
      expect(filterHolidaysForPersonType(holidays, 'staff').map((h) => h.id)).toEqual(['h1', 'h3']);
    });
  });

  describe('W5: Print-Ready Attendance Books (Student Hajira Khata & Staff A3 Facing Book)', () => {
    const inst: Institution = {
      id: 'inst_1',
      name: 'Dhaka Model High School',
      nameBn: 'ঢাকা মডেল উচ্চ বিদ্যালয়',
      address: 'Dhaka',
      addressBn: 'ঢাকা',
      eiin: '108245',
    } as Institution;

    it('renders dynamic Student Hajira Khata HTML with Noto Serif Bengali and zero hardcoded sample names', () => {
      const html = buildStudentHajiraKhataHtml({
        institution: inst,
        isBn: true,
        yearMonth: '2026-04',
        rows: [],
        holidays: [],
        weeklyHolidays: [5, 6],
        fillMode: 'fully_blank',
        blankRowCount: 15,
        paperSize: 'A4',
      });

      expect(html).toContain('ঢাকা মডেল উচ্চ বিদ্যালয়');
      expect(html).toContain('দৈনিক শিক্ষার্থী হাজিরা বহি');
      expect(html).toContain('Noto Serif Bengali');
      expect(html).not.toContain('আজিয়ারা উচ্চ বিদ্যালয়');
    });

    it('renders A3 Portrait Teacher & Staff Facing-Page Book with cover, holiday schedule, and alternating binding gutters', () => {
      const staffList = [
        { id: 'st1', name: 'Ansar Ahammad', nameBn: 'আনসার আহাম্মদ', designation: 'Assistant Teacher', designationBn: 'সহকারী শিক্ষক' },
      ] as StaffMember[];

      const html = buildStaffAttendanceBookHtml({
        institution: inst,
        isBn: true,
        year: 2026,
        months: [4],
        staffList,
        holidays: [{ id: 'h1', date: '2026-04-14', name: 'Pahela Baishakh', nameBn: 'পহেলা বৈশাখ', type: 'public', isWorkingDay: false }],
        weeklyHolidays: [5, 6],
        fillMode: 'blank_roster',
        paperSize: 'A3',
        includeCover: true,
        includeHolidayPage: true,
      });

      expect(html).toContain('size: A3 portrait');
      expect(html).toContain('শিক্ষক ও কর্মচারী হাজিরা বহি');
      expect(html).toContain('বার্ষিক ছুটির তালিকা');
      expect(html).toContain('পহেলা বৈশাখ');
      expect(html).toContain('gutter-left');
      expect(html).toContain('gutter-right');
      expect(html).toContain('আনসার আহাম্মদ');
    });
  });

  describe('W6: Versioned Non-PII QR Credentials & Legacy Compatibility', () => {
    const inst = { id: 'inst_a', eiin: '108245', name: 'Model School' } as Institution;
    const otherInst = { id: 'inst_b', eiin: '999999', name: 'Other School' } as Institution;
    const students = [
      { id: 'stu_abc_1', studentId: 'STU-2026-001', roll: '01', name: 'Nadia Islam', mobile: '01700000000' } as unknown as Student,
    ];
    const staff = [
      { id: 'stf_xyz_1', customStaffId: 'EMP-01', name: 'Ansar Ahammad', mobile: '01800000000' } as unknown as StaffMember,
    ];

    it('issues BDLK:1 opaque token without leaking PII and resolves student & staff', () => {
      const payload = issueVersionedQrPayload({
        institution: inst,
        personType: 'student',
        personId: 'stu_abc_1',
      });

      expect(payload).toMatch(/^BDLK:1:108245:STU:[A-Z0-9]+$/);
      expect(payload).not.toContain('01700000000');
      expect(payload).not.toContain('Nadia');

      const resolved = resolvePersonFromQrPayload({
        rawPayload: payload,
        institution: inst,
        students,
        staff,
      });
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.person.personId).toBe('stu_abc_1');
        expect(resolved.person.personType).toBe('student');
      }
    });

    it('rejects wrong-institution QR cards and revoked tokens', () => {
      const payload = issueVersionedQrPayload({
        institution: otherInst,
        personType: 'student',
        personId: 'stu_abc_1',
      });
      const wrongInstRes = resolvePersonFromQrPayload({
        rawPayload: payload,
        institution: inst,
        students,
        staff,
      });
      expect(wrongInstRes.ok).toBe(false);
      if (wrongInstRes.ok === false) expect(wrongInstRes.reason).toBe('wrong_institution');

      const validPayload = issueVersionedQrPayload({
        institution: inst,
        personType: 'staff',
        personId: 'stf_xyz_1',
      });
      const parsed = parseQrPayload(validPayload);
      const revokedRes = resolvePersonFromQrPayload({
        rawPayload: validPayload,
        institution: inst,
        students,
        staff,
        revokedTokens: parsed ? [parsed.tokenOrId] : [],
      });
      expect(revokedRes.ok).toBe(false);
      if (revokedRes.ok === false) expect(revokedRes.reason).toBe('revoked');
    });

    it('preserves backward compatibility with legacy verify URL QR codes', () => {
      const legacyQr = 'https://biddalok.edu.bd/verify?id=STU-2026-001&roll=01&class=Six&eiin=108245';
      const resolved = resolvePersonFromQrPayload({
        rawPayload: legacyQr,
        institution: inst,
        students,
        staff,
      });
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.person.personId).toBe('stu_abc_1');
        expect(resolved.person.format).toBe('legacy_url');
      }
    });
  });
});
