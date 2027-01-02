/**
 * Canonical Electron Main-Process Attendance Derivation & Atomic Ingestion Engine
 *
 * Uses the exact same shared rules contract as Browser/PWA
 * (src/services/attendance/sharedAttendanceRules.cjs) so live biometric punches,
 * catch-up sync batches, unmapped-user reconciliation, and missing-daily reconciliation
 * all execute atomically in SQLite — completely independent of mounted React UI pages.
 */
'use strict';

const crypto = require('crypto');
const {
  DEFAULT_ATTENDANCE_STUDIO_SETTINGS,
  DEFAULT_SHIFT_RULE_BASE,
  buildRawEventIdempotencyKey,
  getLocalDateString,
  isHolidayDate: sharedIsHolidayDate,
  isPersonActiveOnDate,
  deriveDailyAttendanceFromEvents,
  deriveDailySourceFromEvents,
} = require('../src/services/attendance/sharedAttendanceRules.cjs');

const DEFAULT_SETTINGS = DEFAULT_ATTENDANCE_STUDIO_SETTINGS;
const DEFAULT_SHIFT = DEFAULT_SHIFT_RULE_BASE;

function isHolidayDate(dateStr, holidays, weeklyHolidays, personType) {
  return sharedIsHolidayDate(dateStr, holidays, weeklyHolidays, personType).isHoliday;
}

function loadSettings(db) {
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'attendanceStudioSettings'").get();
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        weeklyHolidays: Array.isArray(parsed.weeklyHolidays) ? parsed.weeklyHolidays : DEFAULT_SETTINGS.weeklyHolidays,
      };
    }
  } catch {}
  return { ...DEFAULT_SETTINGS };
}

function loadInstitutionName(db) {
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'institution'").get();
    if (row && row.value) {
      const inst = JSON.parse(row.value);
      return inst.nameBn || inst.name || 'Biddalok';
    }
  } catch {}
  return 'Biddalok';
}

function loadShifts(db) {
  try {
    const rows = db.prepare('SELECT rawJson FROM attendanceShifts').all();
    const list = rows.map((r) => JSON.parse(r.rawJson));
    return list.length > 0 ? list : [DEFAULT_SHIFT];
  } catch {
    return [DEFAULT_SHIFT];
  }
}

function loadEnrollmentsByStudent(db) {
  const byStudent = new Map();
  try {
    const rows = db.prepare('SELECT rawJson FROM enrollments').all();
    for (const r of rows) {
      const enr = JSON.parse(r.rawJson);
      if (!enr || !enr.studentId) continue;
      const list = byStudent.get(enr.studentId) || [];
      list.push(enr);
      byStudent.set(enr.studentId, list);
    }
  } catch {
    // enrollments table may not exist in isolated minimal test DBs
  }
  return byStudent;
}

function resolveHistoricalEnrollment(enrollmentsByStudent, studentId, eventDate) {
  const list = enrollmentsByStudent.get(studentId);
  if (!list || list.length === 0) return null;
  const yearStr = String(eventDate || '').slice(0, 4);
  // Prefer enrollment whose date range or academic year matches eventDate
  const exact = list.find((e) => {
    const start = (e.enrolledDate || e.admissionDate || '').slice(0, 10);
    const end = (e.withdrawnDate || e.endDate || '').slice(0, 10);
    if (start && eventDate < start) return false;
    if (end && eventDate > end) return false;
    if (yearStr && e.academicYear && String(e.academicYear).includes(yearStr)) return true;
    return Boolean(start || end);
  });
  return exact || list.find((e) => e.status === 'active') || list[0];
}

function resolveShift(shifts, personType, settings) {
  const preferredId = personType === 'student' ? settings.defaultStudentShiftId : settings.defaultStaffShiftId;
  if (preferredId) {
    const exact = shifts.find((s) => s.id === preferredId && s.isActive);
    if (exact) return exact;
  }
  return (
    shifts.find((s) => s.targetType === personType && s.isDefault && s.isActive) ||
    shifts.find((s) => s.targetType === personType && s.isActive) ||
    shifts.find((s) => s.targetType === 'all' && s.isDefault && s.isActive) ||
    shifts.find((s) => s.isActive) ||
    DEFAULT_SHIFT
  );
}

function deriveFromEvents(params) {
  return deriveDailyAttendanceFromEvents(params);
}

function enqueueSmsInTx(db, settings, candidate, now) {
  if (!settings.smsEnabled || settings.smsProviderType === 'disabled') return;
  if (candidate.isHistoricalSync || candidate.attendanceDate !== getLocalDateString(now)) return;
  if (candidate.category === 'attendance_in' && !settings.smsTriggerOnIn) return;
  if (candidate.category === 'attendance_out' && !settings.smsTriggerOnOut) return;
  if (candidate.category === 'attendance_absent' && !settings.smsTriggerOnAbsent) return;

  const phone = String(candidate.contactNumber || '').replace(/[^\d+]/g, '').trim();
  if (!phone || phone.length < 10) return;

  const idempotencyKey = `att_sms|${candidate.category}|${candidate.personId}|${candidate.attendanceDate}`;
  const existing = db
    .prepare('SELECT id FROM messageQueue WHERE rawJson LIKE ? LIMIT 1')
    .get(`%"idempotencyKey":"${idempotencyKey}"%`);
  if (existing) return;

  const tpl =
    candidate.category === 'attendance_in'
      ? settings.smsTemplateInBn
      : candidate.category === 'attendance_out'
      ? settings.smsTemplateOutBn
      : settings.smsTemplateAbsentBn;

  const text = String(tpl || '')
    .replace(/\{name\}/g, candidate.personName)
    .replace(/\{time\}/g, candidate.timeLabel || '')
    .replace(/\{date\}/g, candidate.attendanceDate)
    .replace(/\{institution\}/g, candidate.institutionName);

  const id = `sms_${crypto.createHash('sha1').update(idempotencyKey).digest('hex').slice(0, 14)}`;
  const nowIso = now.toISOString();
  const record = {
    id,
    recipientId: candidate.personId,
    contactNumber: phone,
    messageText: text,
    templateId: candidate.category,
    status: 'queued',
    idempotencyKey,
    category: candidate.category,
    personType: candidate.personType,
    personId: candidate.personId,
    attendanceDate: candidate.attendanceDate,
    retryCount: 0,
    expiresAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.prepare(`
    INSERT OR IGNORE INTO messageQueue (id, recipientId, status, createdAt, rawJson)
    VALUES (?, ?, ?, ?, ?)
  `).run(record.id, record.recipientId, record.status, record.createdAt, JSON.stringify(record));
}

/**
 * Shared atomic derivation helper for a single (personType, personId, date) group inside an active SQLite transaction.
 */
function deriveAndUpsertGroupInTx({
  db,
  grp,
  stmts,
  settings,
  shifts,
  holidays,
  leaves,
  enrollmentsByStudent,
  institutionName,
  now,
  nowIso,
  allowSms,
  recordedByLabel,
}) {
  const dayEvents = stmts.selectDayEvents.all(grp.personId, grp.date).map((r) => JSON.parse(r.rawJson));
  if (dayEvents.length === 0) return false;

  const shift = resolveShift(shifts, grp.personType, settings);
  const hol = isHolidayDate(grp.date, holidays, settings.weeklyHolidays, grp.personType);
  const approvedLeave = leaves.some(
    (l) => l.staffId === grp.personId && l.startDate <= grp.date && l.endDate >= grp.date
  );

  const derived = deriveFromEvents({
    date: grp.date,
    events: dayEvents,
    shift,
    isHoliday: hol,
    hasApprovedLeave: approvedLeave,
    now,
    autoMarkAbsentAfterClosing: settings.autoMarkAbsentAfterClosing,
  });

  if (derived.status === 'unmarked' || derived.status === 'holiday') return false;

  const sourceInfo = deriveDailySourceFromEvents(dayEvents);
  const effectiveRecordedBy =
    sourceInfo.source === 'biometric'
      ? recordedByLabel
      : sourceInfo.label;

  if (grp.personType === 'student') {
    const stuRow = stmts.selectStudent.get(grp.personId);
    if (!stuRow) return false;
    const stu = JSON.parse(stuRow.rawJson);
    const histEnr = resolveHistoricalEnrollment(enrollmentsByStudent, grp.personId, grp.date);

    // Validate historical enrollment at event date
    if (!isPersonActiveOnDate('student', stu, grp.date, histEnr)) {
      return false;
    }

    const existingRow = stmts.selectStuAtt.get(grp.personId, grp.date);
    const existing = existingRow ? JSON.parse(existingRow.rawJson) : null;

    // NEVER overwrite an authorized manual correction during biometric sync or reconciliation
    if (existing && existing.source === 'manual' && existing.correctionReason) {
      return false;
    }

    const studentStatus =
      derived.status === 'half_day'
        ? 'half_day'
        : derived.status === 'late'
        ? 'late'
        : derived.status === 'leave'
        ? 'leave'
        : derived.status === 'absent'
        ? 'absent'
        : 'present';

    const nextRec = {
      id: existing ? existing.id : `satt_${grp.personId}_${grp.date}`,
      studentId: grp.personId,
      classId: histEnr?.classId || stu.classId || '',
      sectionId: histEnr?.sectionId || stu.sectionId || 'all',
      date: grp.date,
      status: studentStatus,
      inTime: derived.inTime || existing?.inTime || '',
      outTime: derived.outTime || existing?.outTime || '',
      source: sourceInfo.source,
      attendanceScope: dayEvents.find((e) => e.attendanceScope)?.attendanceScope || existing?.attendanceScope,
      isLate: derived.isLate,
      lateMinutes: derived.lateMinutes,
      isEarlyLeave: derived.isEarlyLeave,
      earlyLeaveMinutes: derived.earlyLeaveMinutes,
      shiftId: shift.id,
      rawEventCount: derived.rawEventCount,
      note: existing?.note || (derived.missingIn ? 'OUT-only punch (missing IN)' : undefined),
      recordedBy: effectiveRecordedBy,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    stmts.upsertStuAtt.run(
      nextRec.id,
      nextRec.studentId,
      nextRec.classId,
      nextRec.sectionId,
      nextRec.date,
      nextRec.status,
      nextRec.note || null,
      nextRec.createdAt,
      nextRec.updatedAt,
      nextRec.recordedBy,
      JSON.stringify(nextRec)
    );

    if (allowSms) {
      const guardianPhone = stu.guardianMobile || stu.fatherMobile || stu.motherMobile || '';
      if (derived.inTime && (!existing || !existing.inTime)) {
        enqueueSmsInTx(
          db,
          settings,
          {
            category: 'attendance_in',
            personType: 'student',
            personId: stu.id,
            personName: stu.nameBn || stu.name,
            contactNumber: guardianPhone,
            attendanceDate: grp.date,
            timeLabel: derived.inTime,
            institutionName,
            isHistoricalSync: false,
          },
          now
        );
      }
      if (derived.outTime && derived.isExplicitOut && (!existing || !existing.outTime)) {
        enqueueSmsInTx(
          db,
          settings,
          {
            category: 'attendance_out',
            personType: 'student',
            personId: stu.id,
            personName: stu.nameBn || stu.name,
            contactNumber: guardianPhone,
            attendanceDate: grp.date,
            timeLabel: derived.outTime,
            institutionName,
            isHistoricalSync: false,
          },
          now
        );
      }
    }
    return {
      derived,
      prevInTime: existing?.inTime || '',
      prevOutTime: existing?.outTime || '',
      nextRec,
    };
  }

  // Staff member
  if (stmts.selectStaff) {
    const stfRow = stmts.selectStaff.get(grp.personId);
    if (stfRow) {
      const stf = JSON.parse(stfRow.rawJson);
      if (!isPersonActiveOnDate('staff', stf, grp.date, null)) {
        return false;
      }
    }
  }

  const existingRow = stmts.selectStfAtt.get(grp.personId, grp.date);
  const existing = existingRow ? JSON.parse(existingRow.rawJson) : null;
  if (existing && existing.source === 'manual' && existing.correctionReason) {
    return false;
  }

  const staffStatus =
    derived.status === 'half_day'
      ? 'half_day'
      : derived.status === 'late'
      ? 'late'
      : derived.status === 'leave'
      ? 'leave'
      : derived.status === 'absent'
      ? 'absent'
      : 'present';

  const nextRec = {
    id: existing ? existing.id : `${grp.personId}_${grp.date}`,
    staffId: grp.personId,
    date: grp.date,
    status: staffStatus,
    inTime: derived.inTime || existing?.inTime || '',
    outTime: derived.outTime || existing?.outTime || '',
    source: sourceInfo.source,
    updatedBy: effectiveRecordedBy,
    correctionReason: derived.leaveConflict
      ? 'Leave/punch conflict: attended on approved leave'
      : existing?.correctionReason || '',
    isLate: derived.isLate,
    lateMinutes: derived.lateMinutes,
    isEarlyLeave: derived.isEarlyLeave,
    earlyLeaveMinutes: derived.earlyLeaveMinutes,
    shiftId: shift.id,
    rawEventCount: derived.rawEventCount,
    updatedAt: nowIso,
  };

  stmts.upsertStfAtt.run(nextRec.id, nextRec.staffId, nextRec.date, nextRec.status, JSON.stringify(nextRec));
  return {
    derived,
    prevInTime: existing?.inTime || '',
    prevOutTime: existing?.outTime || '',
    nextRec,
  };
}

function prepareStatements(db) {
  let selectStaff = null;
  try {
    selectStaff = db.prepare('SELECT rawJson FROM staff WHERE id = ?');
  } catch {
    // staff table may not exist in minimal isolated test DBs
  }
  return {
    insertRaw: db.prepare(`
      INSERT OR IGNORE INTO attendanceRawEvents (
        id, idempotencyKey, deviceId, deviceSerial, deviceUserId, personType, personId,
        date, punchedAt, punchState, verifyMode, source, hostReceivedAt, createdAt, rawJson
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    selectDayEvents: db.prepare(
      'SELECT rawJson FROM attendanceRawEvents WHERE personId = ? AND date = ? ORDER BY punchedAt ASC'
    ),
    selectStudent: db.prepare('SELECT rawJson FROM students WHERE id = ?'),
    selectStaff,
    selectStuAtt: db.prepare('SELECT id, rawJson FROM studentAttendance WHERE studentId = ? AND date = ? LIMIT 1'),
    upsertStuAtt: db.prepare(`
      INSERT OR REPLACE INTO studentAttendance (
        id, studentId, classId, sectionId, date, status, note, createdAt, updatedAt, recordedBy, rawJson
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    selectStfAtt: db.prepare('SELECT id, rawJson FROM staffAttendance WHERE staffId = ? AND date = ? LIMIT 1'),
    upsertStfAtt: db.prepare(`
      INSERT OR REPLACE INTO staffAttendance (id, staffId, date, status, rawJson)
      VALUES (?, ?, ?, ?, ?)
    `),
  };
}

/**
 * Atomically persists raw biometric events, derives daily student/staff attendance
 * (including reconciling duplicates from earlier builds that are missing daily records),
 * and enqueues durable guardian SMS intent ONLY for new live same-day events when enabled.
 */
function persistAndDeriveBatchSqlite(db, device, rawLogs, source, options = {}) {
  const isHistoricalSync = options.isHistoricalSync ?? source !== 'biometric_live';
  const now = options.now || new Date();
  const nowIso = now.toISOString();

  if (!Array.isArray(rawLogs) || rawLogs.length === 0) {
    return { newEvents: [], duplicateCount: 0, unknownUserCount: 0, derivedCount: 0, reconciledMissingCount: 0, maxPunchedAt: null };
  }

  const settings = loadSettings(db);
  const shifts = loadShifts(db);
  const institutionName = loadInstitutionName(db);
  const holidays = db.prepare('SELECT rawJson FROM holidays').all().map((r) => JSON.parse(r.rawJson));
  const leaves = db.prepare("SELECT rawJson FROM leaveRequests WHERE status = 'approved'").all().map((r) => JSON.parse(r.rawJson));
  const enrollmentsByStudent = loadEnrollmentsByStudent(db);

  const mapRows = db
    .prepare('SELECT deviceUserId, personType, personId, rawJson FROM attendanceDeviceUsers WHERE deviceId = ?')
    .all(device.id);
  const userMap = new Map();
  for (const m of mapRows) {
    let effectiveFrom = null;
    try {
      const parsed = m.rawJson ? JSON.parse(m.rawJson) : null;
      if (parsed && typeof parsed.effectiveFrom === 'string' && parsed.effectiveFrom.trim()) {
        effectiveFrom = parsed.effectiveFrom.trim().slice(0, 19);
      }
    } catch {}
    userMap.set(String(m.deviceUserId), {
      personType: m.personType,
      personId: m.personId,
      effectiveFrom,
    });
  }

  const stmts = prepareStatements(db);

  const newEvents = [];
  const notifications = [];
  let duplicateCount = 0;
  let unknownUserCount = 0;
  let derivedCount = 0;
  let reconciledMissingCount = 0;
  let maxPunchedAt = null;

  const BATCH_SIZE = 500;
  const runSlice = db.transaction((slice) => {
    const affected = new Map(); // key -> { personType, personId, date, allowSms, isReconcileMissing, triggerEvent }

    for (const log of slice) {
      const deviceUserId = String(log.userId || log.deviceUserId || '').trim();
      const punchedAt = String(log.punchedAt || '').trim();
      if (!deviceUserId || !punchedAt || punchedAt.length < 10) continue;

      const date = punchedAt.slice(0, 10);
      const punchState = Number(log.punchState) || 0;
      const verifyMode = Number(log.verifyMode) || 0;
      const idempotencyKey = buildRawEventIdempotencyKey(device.id, deviceUserId, punchedAt, punchState);
      const mappedRaw = userMap.get(deviceUserId);
      // Prevent reused device IDs (e.g. old test ID 999901) from misattributing punches recorded BEFORE effectiveFrom
      const isBeforeEffective =
        mappedRaw && mappedRaw.effectiveFrom && punchedAt.slice(0, 19) < mappedRaw.effectiveFrom;
      const mapped = mappedRaw && !isBeforeEffective ? mappedRaw : null;
      const personType = log.personType || (mapped ? mapped.personType : 'unknown');
      const personId = log.personId || (mapped ? mapped.personId : null);
      const hostReceivedAt = log.hostReceivedAt || nowIso;
      const id = `raw_${crypto.createHash('sha1').update(idempotencyKey).digest('hex').slice(0, 16)}`;

      const record = {
        id,
        idempotencyKey,
        deviceId: device.id,
        deviceSerial: device.serialNumber || undefined,
        deviceUserId,
        personType,
        personId: personId || undefined,
        date,
        punchedAt,
        punchState,
        verifyMode,
        source,
        hostReceivedAt,
        clockOffsetSec: device.clockOffsetSec,
        eventId: log.eventId || undefined,
        scannerId: log.scannerId || undefined,
        operatorId: log.operatorId || undefined,
        sessionId: log.sessionId || undefined,
        attendanceScope: log.attendanceScope || undefined,
        createdAt: nowIso,
      };

      const info = stmts.insertRaw.run(
        record.id,
        record.idempotencyKey,
        record.deviceId,
        record.deviceSerial || null,
        record.deviceUserId,
        record.personType,
        record.personId || null,
        record.date,
        record.punchedAt,
        record.punchState,
        record.verifyMode,
        record.source,
        record.hostReceivedAt,
        record.createdAt,
        JSON.stringify(record)
      );

      if (info.changes > 0) {
        newEvents.push(record);
        if (personType === 'unknown') {
          unknownUserCount++;
        } else if (personId) {
          const key = `${personType}|${personId}|${date}`;
          affected.set(key, {
            personType,
            personId,
            date,
            allowSms: !isHistoricalSync,
            isReconcileMissing: false,
            triggerEvent: record,
          });
        }
      } else {
        duplicateCount++;
        // Even for duplicate raw events (e.g. from earlier builds), ensure daily attendance exists — ZERO SMS!
        if (personId && (personType === 'student' || personType === 'staff')) {
          const key = `${personType}|${personId}|${date}`;
          if (!affected.has(key)) {
            const hasDaily =
              personType === 'student'
                ? Boolean(stmts.selectStuAtt.get(personId, date))
                : Boolean(stmts.selectStfAtt.get(personId, date));
            if (!hasDaily) {
              affected.set(key, {
                personType,
                personId,
                date,
                allowSms: false,
                isReconcileMissing: true,
                triggerEvent: null,
              });
            }
          }
        }
      }

      if (!maxPunchedAt || punchedAt > maxPunchedAt) {
        maxPunchedAt = punchedAt;
      }
    }

    for (const grp of affected.values()) {
      const res = deriveAndUpsertGroupInTx({
        db,
        grp,
        stmts,
        settings,
        shifts,
        holidays,
        leaves,
        enrollmentsByStudent,
        institutionName,
        now,
        nowIso,
        allowSms: grp.allowSms,
        recordedByLabel: grp.isReconcileMissing ? 'Biometric Reconciliation' : 'Biometric Terminal',
      });
      if (res) {
        derivedCount++;
        if (grp.isReconcileMissing) reconciledMissingCount++;

        // Build verified live notification metadata ONLY for newly committed live events (never historical/catch-up)
        if (!isHistoricalSync && grp.triggerEvent && res.derived) {
          const { derived, prevInTime, prevOutTime, nextRec } = res;
          let verifiedAction = 'punch';
          if (derived.outTime && !prevOutTime && (derived.isExplicitOut || grp.triggerEvent.punchState === 1 || grp.triggerEvent.punchState === 5)) {
            verifiedAction = 'out';
          } else if (derived.outTime && !prevOutTime && prevInTime) {
            // Verified first/last OUT strictly after minOutGapMinutes
            verifiedAction = 'out';
          } else if (derived.inTime && !prevInTime) {
            verifiedAction = 'in';
          }
          notifications.push({
            eventId: grp.triggerEvent.id,
            idempotencyKey: grp.triggerEvent.idempotencyKey,
            personType: grp.personType,
            personId: grp.personId,
            date: grp.date,
            punchedAt: grp.triggerEvent.punchedAt,
            verifiedAction,
            status: nextRec.status,
            inTime: nextRec.inTime || '',
            outTime: nextRec.outTime || '',
            dailyRecord: nextRec,
          });
        }
      }
    }
  });

  for (let i = 0; i < rawLogs.length; i += BATCH_SIZE) {
    runSlice(rawLogs.slice(i, i + BATCH_SIZE));
  }

  return {
    newEvents,
    notifications,
    duplicateCount,
    unknownUserCount,
    derivedCount,
    reconciledMissingCount,
    maxPunchedAt,
  };
}

/**
 * Startup & maintenance reconciliation:
 * Finds any mapped raw events in SQLite that are missing a daily record in studentAttendance / staffAttendance
 * (e.g. from earlier builds or interrupted syncs) and derives them atomically with ZERO historical SMS,
 * preserving manual corrections and validating historical enrollment/employment at event date.
 */
function reconcileMissingDailyAttendanceSqlite(db, options = {}) {
  const now = options.now || new Date();
  const nowIso = now.toISOString();

  const missingStudents = db
    .prepare(`
      SELECT DISTINCT r.personType, r.personId, r.date
      FROM attendanceRawEvents r
      LEFT JOIN studentAttendance s ON s.studentId = r.personId AND s.date = r.date
      WHERE r.personType = 'student' AND r.personId IS NOT NULL AND s.id IS NULL
    `)
    .all();

  const missingStaff = db
    .prepare(`
      SELECT DISTINCT r.personType, r.personId, r.date
      FROM attendanceRawEvents r
      LEFT JOIN staffAttendance s ON s.staffId = r.personId AND s.date = r.date
      WHERE r.personType = 'staff' AND r.personId IS NOT NULL AND s.id IS NULL
    `)
    .all();

  const allMissing = [...missingStudents, ...missingStaff];
  if (allMissing.length === 0) {
    return { scannedGroups: 0, reconciledCount: 0 };
  }

  const settings = loadSettings(db);
  const shifts = loadShifts(db);
  const institutionName = loadInstitutionName(db);
  const holidays = db.prepare('SELECT rawJson FROM holidays').all().map((r) => JSON.parse(r.rawJson));
  const leaves = db.prepare("SELECT rawJson FROM leaveRequests WHERE status = 'approved'").all().map((r) => JSON.parse(r.rawJson));
  const enrollmentsByStudent = loadEnrollmentsByStudent(db);
  const stmts = prepareStatements(db);

  let reconciledCount = 0;
  const runTx = db.transaction(() => {
    for (const grp of allMissing) {
      const ok = deriveAndUpsertGroupInTx({
        db,
        grp,
        stmts,
        settings,
        shifts,
        holidays,
        leaves,
        enrollmentsByStudent,
        institutionName,
        now,
        nowIso,
        allowSms: false, // Strictly ZERO historical SMS
        recordedByLabel: 'Biometric Reconciliation',
      });
      if (ok) reconciledCount++;
    }
  });

  runTx();
  return { scannedGroups: allMissing.length, reconciledCount };
}

/**
 * Reconciles previously unmapped raw events for (deviceId, deviceUserId) once mapped
 * to a canonical student or staff member — strictly with ZERO historical SMS.
 */
function reconcileUnmappedEventsForUser(
  db,
  { deviceId, deviceUserId, personType, personId, effectiveFrom }
) {
  const effPrefix =
    typeof effectiveFrom === 'string' && effectiveFrom.trim()
      ? effectiveFrom.trim().slice(0, 19)
      : null;
  const rows = effPrefix
    ? db
        .prepare(
          "SELECT id, date, punchedAt, rawJson FROM attendanceRawEvents WHERE deviceId = ? AND deviceUserId = ? AND (personType = 'unknown' OR personId IS NULL) AND substr(punchedAt, 1, 19) >= ?"
        )
        .all(deviceId, String(deviceUserId), effPrefix)
    : db
        .prepare(
          "SELECT id, date, punchedAt, rawJson FROM attendanceRawEvents WHERE deviceId = ? AND deviceUserId = ? AND (personType = 'unknown' OR personId IS NULL)"
        )
        .all(deviceId, String(deviceUserId));
  if (rows.length === 0) return { updatedRawCount: 0, derivedDays: 0 };

  const settings = loadSettings(db);
  const shifts = loadShifts(db);
  const institutionName = loadInstitutionName(db);
  const holidays = db.prepare('SELECT rawJson FROM holidays').all().map((r) => JSON.parse(r.rawJson));
  const leaves = db.prepare("SELECT rawJson FROM leaveRequests WHERE status = 'approved'").all().map((r) => JSON.parse(r.rawJson));
  const enrollmentsByStudent = loadEnrollmentsByStudent(db);
  const stmts = prepareStatements(db);
  const updateRaw = db.prepare('UPDATE attendanceRawEvents SET personType = ?, personId = ?, rawJson = ? WHERE id = ?');

  const now = new Date();
  const nowIso = now.toISOString();
  const dates = new Set();
  let derivedDays = 0;

  const runTx = db.transaction(() => {
    for (const r of rows) {
      const obj = JSON.parse(r.rawJson);
      obj.personType = personType;
      obj.personId = personId;
      updateRaw.run(personType, personId, JSON.stringify(obj), r.id);
      dates.add(r.date);
    }

    for (const date of dates) {
      const ok = deriveAndUpsertGroupInTx({
        db,
        grp: { personType, personId, date },
        stmts,
        settings,
        shifts,
        holidays,
        leaves,
        enrollmentsByStudent,
        institutionName,
        now,
        nowIso,
        allowSms: false, // Strictly ZERO historical SMS
        recordedByLabel: 'Biometric Reconciliation',
      });
      if (ok) derivedDays++;
    }
  });

  runTx();
  return { updatedRawCount: rows.length, derivedDays };
}

module.exports = {
  persistAndDeriveBatchSqlite,
  reconcileMissingDailyAttendanceSqlite,
  reconcileUnmappedEventsForUser,
  deriveFromEvents,
  getLocalDateString,
};
