/**
 * Canonical Electron Main-Process Attendance Derivation & Atomic Ingestion Engine
 *
 * Mirrors src/services/attendance/attendanceRulesEngine.ts 1:1 so live biometric punches,
 * catch-up sync batches, unmapped-user reconciliation, and scheduled closing/reconciliation
 * all execute atomically in SQLite — completely independent of mounted React UI pages.
 */
'use strict';

const crypto = require('crypto');

const DEFAULT_SETTINGS = {
  weeklyHolidays: [5, 6],
  autoMarkAbsentAfterClosing: false,
  stipendMinAttendancePct: null,
  smsEnabled: false,
  smsTriggerOnIn: true,
  smsTriggerOnOut: true,
  smsTriggerOnAbsent: false,
  smsProviderType: 'disabled',
  smsTemplateInBn: '{name} আজ {time}-এ প্রতিষ্ঠানে প্রবেশ করেছে। - {institution}',
  smsTemplateOutBn: '{name} আজ {time}-এ প্রতিষ্ঠান ত্যাগ করেছে। - {institution}',
  smsTemplateAbsentBn: '{name} আজ ({date}) প্রতিষ্ঠানে অনুপস্থিত রয়েছে। - {institution}',
  smsMaxRetries: 3,
};

const DEFAULT_SHIFT = {
  id: 'shift_default_morning',
  name: 'General Shift',
  nameBn: 'সাধারণ শিফট',
  targetType: 'all',
  startTime: '09:00',
  endTime: '16:00',
  graceMinutes: 15,
  earlyLeaveMinutes: 15,
  duplicatePunchWindowMinutes: 5,
  minOutGapMinutes: 30,
  closingTime: '11:30',
  allowFirstLastDerivation: true,
  isDefault: true,
  isActive: true,
};

function getLocalDateString(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseTimeToMinutes(hhmm) {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const trimmed = hhmm.trim();
  const m24 = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (m24) {
    const h = Number(m24[1]);
    const m = Number(m24[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 60 + m;
  }
  const m12 = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m12) {
    let h = Number(m12[1]);
    const m = Number(m12[2]);
    const mer = m12[3].toUpperCase();
    if (mer === 'PM' && h < 12) h += 12;
    if (mer === 'AM' && h === 12) h = 0;
    return h * 60 + m;
  }
  return null;
}

function extractHHmmFromIso(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.match(/T(\d{2}:\d{2})/);
  if (m) return m[1];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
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

function isHolidayDate(dateStr, holidays, weeklyHolidays) {
  const explicit = holidays.find((h) => h.date === dateStr);
  if (explicit) return !explicit.isWorkingDay;
  const parts = dateStr.split('-').map(Number);
  if (parts.length === 3) {
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    if (weeklyHolidays.includes(dt.getDay())) return true;
  }
  return false;
}

function deriveFromEvents({ date, events, shift, isHoliday, hasApprovedLeave, now, autoMarkAbsentAfterClosing }) {
  const sorted = [...events]
    .filter((e) => e.date === date)
    .sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));

  if (sorted.length === 0) {
    if (hasApprovedLeave) {
      return {
        status: 'leave', inTime: '', outTime: '', isLate: false, lateMinutes: 0,
        isEarlyLeave: false, earlyLeaveMinutes: 0, missingIn: false, missingOut: false,
        leaveConflict: false, workedMinutes: null, rawEventCount: 0,
      };
    }
    if (isHoliday) {
      return {
        status: 'holiday', inTime: '', outTime: '', isLate: false, lateMinutes: 0,
        isEarlyLeave: false, earlyLeaveMinutes: 0, missingIn: false, missingOut: false,
        leaveConflict: false, workedMinutes: null, rawEventCount: 0,
      };
    }
    const todayStr = getLocalDateString(now);
    const closingMins = parseTimeToMinutes(shift.closingTime) ?? 11 * 60 + 30;
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const isPastClosing = date < todayStr || (date === todayStr && nowMins >= closingMins);
    return {
      status: autoMarkAbsentAfterClosing && isPastClosing ? 'absent' : 'unmarked',
      inTime: '', outTime: '', isLate: false, lateMinutes: 0,
      isEarlyLeave: false, earlyLeaveMinutes: 0, missingIn: false, missingOut: false,
      leaveConflict: false, workedMinutes: null, rawEventCount: 0,
    };
  }

  const dupWindowMs = Math.max(0, Number(shift.duplicatePunchWindowMinutes) || 0) * 60_000;
  const minOutGapMs = Math.max(Number(shift.duplicatePunchWindowMinutes) || 0, Number(shift.minOutGapMinutes) || 30) * 60_000;

  const deduped = [];
  for (const ev of sorted) {
    if (deduped.length === 0) {
      deduped.push(ev);
      continue;
    }
    const prev = deduped[deduped.length - 1];
    const diffMs = new Date(ev.punchedAt).getTime() - new Date(prev.punchedAt).getTime();
    if (ev.punchState === prev.punchState && diffMs >= 0 && diffMs < dupWindowMs) {
      continue;
    }
    deduped.push(ev);
  }

  const explicitIns = deduped.filter((e) => e.punchState === 0 || e.punchState === 3 || e.punchState === 4);
  const explicitOuts = deduped.filter((e) => e.punchState === 1 || e.punchState === 5);

  const inEvent = explicitIns[0] || null;
  let outEvent = null;
  let isExplicitOut = false;

  if (explicitOuts.length > 0) {
    const validOuts = inEvent
      ? explicitOuts.filter((e) => e.id !== inEvent.id && e.punchedAt >= inEvent.punchedAt)
      : explicitOuts;
    outEvent = validOuts[validOuts.length - 1] || null;
    isExplicitOut = Boolean(outEvent);
  } else if (inEvent && shift.allowFirstLastDerivation && deduped.length >= 2) {
    const inMs = new Date(inEvent.punchedAt).getTime();
    const lastEvent = deduped[deduped.length - 1];
    const gapMs = new Date(lastEvent.punchedAt).getTime() - inMs;
    if (lastEvent.id !== inEvent.id && gapMs >= minOutGapMs) {
      outEvent = lastEvent;
    }
  }

  const inTime = inEvent ? extractHHmmFromIso(inEvent.punchedAt) : '';
  const outTime = outEvent ? extractHHmmFromIso(outEvent.punchedAt) : '';
  const missingIn = !inTime && Boolean(outTime);
  const missingOut = Boolean(inTime) && !outTime;

  const startMins = parseTimeToMinutes(shift.startTime) ?? 9 * 60;
  const endMins = parseTimeToMinutes(shift.endTime) ?? 16 * 60;
  const inMins = parseTimeToMinutes(inTime);
  const outMins = parseTimeToMinutes(outTime);

  const isLate = inMins !== null && inMins > startMins + (Number(shift.graceMinutes) || 0);
  const lateMinutes = isLate && inMins !== null ? inMins - startMins : 0;
  const isEarlyLeave = outMins !== null && outMins < endMins - (Number(shift.earlyLeaveMinutes) || 0);
  const earlyLeaveMinutes = isEarlyLeave && outMins !== null ? endMins - outMins : 0;
  const workedMinutes = inMins !== null && outMins !== null && outMins >= inMins ? outMins - inMins : null;
  const fullShiftMins = Math.max(60, endMins - startMins);
  const isHalfDay = workedMinutes !== null && workedMinutes > 0 && workedMinutes < Math.floor(fullShiftMins * 0.5);

  return {
    status: isHalfDay ? 'half_day' : isLate ? 'late' : 'present',
    inTime,
    outTime,
    isExplicitOut,
    isLate,
    lateMinutes,
    isEarlyLeave,
    earlyLeaveMinutes,
    missingIn,
    missingOut,
    leaveConflict: Boolean(hasApprovedLeave),
    workedMinutes,
    rawEventCount: sorted.length,
  };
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
  const existing = db.prepare('SELECT id FROM messageQueue WHERE rawJson LIKE ? LIMIT 1').get(`%"idempotencyKey":"${idempotencyKey}"%`);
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
 * Atomically persists raw biometric events, derives daily student/staff attendance,
 * and enqueues durable guardian SMS intent (only for live same-day events when enabled).
 */
function persistAndDeriveBatchSqlite(db, device, rawLogs, source, options = {}) {
  const isHistoricalSync = options.isHistoricalSync ?? source !== 'biometric_live';
  const now = options.now || new Date();
  const nowIso = now.toISOString();

  if (!Array.isArray(rawLogs) || rawLogs.length === 0) {
    return { newEvents: [], duplicateCount: 0, unknownUserCount: 0, derivedCount: 0, maxPunchedAt: null };
  }

  const settings = loadSettings(db);
  const shifts = loadShifts(db);
  const institutionName = loadInstitutionName(db);
  const holidays = db.prepare('SELECT rawJson FROM holidays').all().map((r) => JSON.parse(r.rawJson));
  const leaves = db.prepare("SELECT rawJson FROM leaveRequests WHERE status = 'approved'").all().map((r) => JSON.parse(r.rawJson));

  const mapRows = db
    .prepare('SELECT deviceUserId, personType, personId FROM attendanceDeviceUsers WHERE deviceId = ?')
    .all(device.id);
  const userMap = new Map();
  for (const m of mapRows) {
    userMap.set(String(m.deviceUserId), { personType: m.personType, personId: m.personId });
  }

  const insertRawStmt = db.prepare(`
    INSERT OR IGNORE INTO attendanceRawEvents (
      id, idempotencyKey, deviceId, deviceSerial, deviceUserId, personType, personId,
      date, punchedAt, punchState, verifyMode, source, hostReceivedAt, createdAt, rawJson
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectDayEventsStmt = db.prepare(
    'SELECT rawJson FROM attendanceRawEvents WHERE personId = ? AND date = ? ORDER BY punchedAt ASC'
  );
  const selectStudentStmt = db.prepare('SELECT rawJson FROM students WHERE id = ?');
  const selectStuAttStmt = db.prepare('SELECT id, rawJson FROM studentAttendance WHERE studentId = ? AND date = ? LIMIT 1');
  const upsertStuAttStmt = db.prepare(`
    INSERT OR REPLACE INTO studentAttendance (
      id, studentId, classId, sectionId, date, status, note, createdAt, updatedAt, recordedBy, rawJson
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectStfAttStmt = db.prepare('SELECT id, rawJson FROM staffAttendance WHERE staffId = ? AND date = ? LIMIT 1');
  const upsertStfAttStmt = db.prepare(`
    INSERT OR REPLACE INTO staffAttendance (id, staffId, date, status, rawJson)
    VALUES (?, ?, ?, ?, ?)
  `);

  const newEvents = [];
  let duplicateCount = 0;
  let unknownUserCount = 0;
  let derivedCount = 0;
  let maxPunchedAt = null;

  const BATCH_SIZE = 500;
  const runSlice = db.transaction((slice) => {
    const affected = new Map();

    for (const log of slice) {
      const deviceUserId = String(log.userId || '').trim();
      const punchedAt = String(log.punchedAt || '').trim();
      if (!deviceUserId || !punchedAt || punchedAt.length < 10) continue;

      const date = punchedAt.slice(0, 10);
      const punchState = Number(log.punchState) || 0;
      const verifyMode = Number(log.verifyMode) || 0;
      const idempotencyKey = `${device.id}|${deviceUserId}|${punchedAt}|${punchState}`;
      const mapped = userMap.get(deviceUserId);
      const personType = mapped ? mapped.personType : 'unknown';
      const personId = mapped ? mapped.personId : null;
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
        createdAt: nowIso,
      };

      const info = insertRawStmt.run(
        record.id, record.idempotencyKey, record.deviceId, record.deviceSerial || null,
        record.deviceUserId, record.personType, record.personId || null,
        record.date, record.punchedAt, record.punchState, record.verifyMode,
        record.source, record.hostReceivedAt, record.createdAt, JSON.stringify(record)
      );

      if (info.changes > 0) {
        newEvents.push(record);
        if (personType === 'unknown') {
          unknownUserCount++;
        } else if (personId) {
          affected.set(`${personType}|${personId}|${date}`, { personType, personId, date });
        }
      } else {
        duplicateCount++;
      }

      if (!maxPunchedAt || punchedAt > maxPunchedAt) {
        maxPunchedAt = punchedAt;
      }
    }

    // Derive daily attendance atomically inside the SAME SQLite transaction
    for (const grp of affected.values()) {
      const dayEvents = selectDayEventsStmt.all(grp.personId, grp.date).map((r) => JSON.parse(r.rawJson));
      const shift = resolveShift(shifts, grp.personType, settings);
      const hol = isHolidayDate(grp.date, holidays, settings.weeklyHolidays);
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

      if (derived.status === 'unmarked' || derived.status === 'holiday') continue;

      if (grp.personType === 'student') {
        const stuRow = selectStudentStmt.get(grp.personId);
        if (!stuRow) continue;
        const stu = JSON.parse(stuRow.rawJson);
        const existingRow = selectStuAttStmt.get(grp.personId, grp.date);
        const existing = existingRow ? JSON.parse(existingRow.rawJson) : null;

        // NEVER overwrite an authorized manual correction during biometric sync
        if (existing && existing.source === 'manual' && existing.correctionReason) {
          continue;
        }

        const studentStatus =
          derived.status === 'late' ? 'late'
          : derived.status === 'leave' ? 'leave'
          : derived.status === 'absent' ? 'absent'
          : 'present';

        const nextRec = {
          id: existing ? existing.id : `satt_${grp.personId}_${grp.date}`,
          studentId: grp.personId,
          classId: stu.classId || '',
          sectionId: stu.sectionId || 'all',
          date: grp.date,
          status: studentStatus,
          inTime: derived.inTime || existing?.inTime || '',
          outTime: derived.outTime || existing?.outTime || '',
          source: 'biometric',
          isLate: derived.isLate,
          lateMinutes: derived.lateMinutes,
          isEarlyLeave: derived.isEarlyLeave,
          earlyLeaveMinutes: derived.earlyLeaveMinutes,
          shiftId: shift.id,
          rawEventCount: derived.rawEventCount,
          note: existing?.note || (derived.missingIn ? 'OUT-only punch (missing IN)' : undefined),
          recordedBy: 'Biometric Terminal',
          createdAt: existing?.createdAt || nowIso,
          updatedAt: nowIso,
        };

        upsertStuAttStmt.run(
          nextRec.id, nextRec.studentId, nextRec.classId, nextRec.sectionId, nextRec.date,
          nextRec.status, nextRec.note || null, nextRec.createdAt, nextRec.updatedAt,
          nextRec.recordedBy, JSON.stringify(nextRec)
        );
        derivedCount++;

        // Durable SMS outbox intent (ONLY live same-day, NEVER historical, NEVER inferred premature OUT)
        const guardianPhone = stu.guardianMobile || stu.fatherMobile || stu.motherMobile || '';
        if (derived.inTime && (!existing || !existing.inTime)) {
          enqueueSmsInTx(db, settings, {
            category: 'attendance_in',
            personType: 'student',
            personId: stu.id,
            personName: stu.nameBn || stu.name,
            contactNumber: guardianPhone,
            attendanceDate: grp.date,
            timeLabel: derived.inTime,
            institutionName,
            isHistoricalSync,
          }, now);
        }
        if (derived.outTime && derived.isExplicitOut && (!existing || !existing.outTime)) {
          enqueueSmsInTx(db, settings, {
            category: 'attendance_out',
            personType: 'student',
            personId: stu.id,
            personName: stu.nameBn || stu.name,
            contactNumber: guardianPhone,
            attendanceDate: grp.date,
            timeLabel: derived.outTime,
            institutionName,
            isHistoricalSync,
          }, now);
        }
      } else {
        const existingRow = selectStfAttStmt.get(grp.personId, grp.date);
        const existing = existingRow ? JSON.parse(existingRow.rawJson) : null;
        if (existing && existing.source === 'manual' && existing.correctionReason) {
          continue;
        }
        const staffStatus =
          derived.status === 'half_day' ? 'half_day'
          : derived.status === 'late' ? 'late'
          : derived.status === 'leave' ? 'leave'
          : derived.status === 'absent' ? 'absent'
          : 'present';

        const nextRec = {
          id: existing ? existing.id : `${grp.personId}_${grp.date}`,
          staffId: grp.personId,
          date: grp.date,
          status: staffStatus,
          inTime: derived.inTime || existing?.inTime || '',
          outTime: derived.outTime || existing?.outTime || '',
          source: 'biometric',
          updatedBy: 'Biometric Terminal',
          correctionReason: derived.leaveConflict ? 'Leave/punch conflict: attended on approved leave' : (existing?.correctionReason || ''),
          isLate: derived.isLate,
          lateMinutes: derived.lateMinutes,
          isEarlyLeave: derived.isEarlyLeave,
          earlyLeaveMinutes: derived.earlyLeaveMinutes,
          shiftId: shift.id,
          rawEventCount: derived.rawEventCount,
          updatedAt: nowIso,
        };

        upsertStfAttStmt.run(nextRec.id, nextRec.staffId, nextRec.date, nextRec.status, JSON.stringify(nextRec));
        derivedCount++;
      }
    }
  });

  for (let i = 0; i < rawLogs.length; i += BATCH_SIZE) {
    runSlice(rawLogs.slice(i, i + BATCH_SIZE));
  }

  return { newEvents, duplicateCount, unknownUserCount, derivedCount, maxPunchedAt };
}

/**
 * Reconciles previously unmapped raw events for (deviceId, deviceUserId) once mapped
 * to a canonical student or staff member — strictly with isHistoricalSync = true (ZERO historical SMS).
 */
function reconcileUnmappedEventsForUser(db, { deviceId, deviceUserId, personType, personId }) {
  const rows = db
    .prepare("SELECT id, date, rawJson FROM attendanceRawEvents WHERE deviceId = ? AND deviceUserId = ? AND (personType = 'unknown' OR personId IS NULL)")
    .all(deviceId, String(deviceUserId));
  if (rows.length === 0) return { updatedRawCount: 0, derivedDays: 0 };

  const settings = loadSettings(db);
  const shifts = loadShifts(db);
  const holidays = db.prepare('SELECT rawJson FROM holidays').all().map((r) => JSON.parse(r.rawJson));
  const leaves = db.prepare("SELECT rawJson FROM leaveRequests WHERE status = 'approved'").all().map((r) => JSON.parse(r.rawJson));
  const now = new Date();
  const nowIso = now.toISOString();

  const updateRaw = db.prepare('UPDATE attendanceRawEvents SET personType = ?, personId = ?, rawJson = ? WHERE id = ?');
  const selectDayEvents = db.prepare('SELECT rawJson FROM attendanceRawEvents WHERE personId = ? AND date = ? ORDER BY punchedAt ASC');
  const selectStu = db.prepare('SELECT rawJson FROM students WHERE id = ?');
  const selectStuAtt = db.prepare('SELECT id, rawJson FROM studentAttendance WHERE studentId = ? AND date = ? LIMIT 1');
  const upsertStuAtt = db.prepare(`
    INSERT OR REPLACE INTO studentAttendance (
      id, studentId, classId, sectionId, date, status, note, createdAt, updatedAt, recordedBy, rawJson
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectStfAtt = db.prepare('SELECT id, rawJson FROM staffAttendance WHERE staffId = ? AND date = ? LIMIT 1');
  const upsertStfAtt = db.prepare('INSERT OR REPLACE INTO staffAttendance (id, staffId, date, status, rawJson) VALUES (?, ?, ?, ?, ?)');

  const dates = new Set();
  const runTx = db.transaction(() => {
    for (const r of rows) {
      const obj = JSON.parse(r.rawJson);
      obj.personType = personType;
      obj.personId = personId;
      updateRaw.run(personType, personId, JSON.stringify(obj), r.id);
      dates.add(r.date);
    }

    for (const date of dates) {
      const dayEvents = selectDayEvents.all(personId, date).map((x) => JSON.parse(x.rawJson));
      const shift = resolveShift(shifts, personType, settings);
      const hol = isHolidayDate(date, holidays, settings.weeklyHolidays);
      const approvedLeave = leaves.some((l) => l.staffId === personId && l.startDate <= date && l.endDate >= date);
      const derived = deriveFromEvents({
        date, events: dayEvents, shift, isHoliday: hol, hasApprovedLeave: approvedLeave, now,
        autoMarkAbsentAfterClosing: settings.autoMarkAbsentAfterClosing,
      });
      if (derived.status === 'unmarked' || derived.status === 'holiday') continue;

      if (personType === 'student') {
        const stuRow = selectStu.get(personId);
        if (!stuRow) continue;
        const stu = JSON.parse(stuRow.rawJson);
        const existingRow = selectStuAtt.get(personId, date);
        const existing = existingRow ? JSON.parse(existingRow.rawJson) : null;
        if (existing && existing.source === 'manual' && existing.correctionReason) continue;
        const nextRec = {
          id: existing ? existing.id : `satt_${personId}_${date}`,
          studentId: personId,
          classId: stu.classId || '',
          sectionId: stu.sectionId || 'all',
          date,
          status: derived.status === 'late' ? 'late' : derived.status === 'leave' ? 'leave' : derived.status === 'absent' ? 'absent' : 'present',
          inTime: derived.inTime || existing?.inTime || '',
          outTime: derived.outTime || existing?.outTime || '',
          source: 'biometric',
          isLate: derived.isLate,
          lateMinutes: derived.lateMinutes,
          isEarlyLeave: derived.isEarlyLeave,
          earlyLeaveMinutes: derived.earlyLeaveMinutes,
          shiftId: shift.id,
          rawEventCount: derived.rawEventCount,
          recordedBy: 'Biometric Reconciliation',
          createdAt: existing?.createdAt || nowIso,
          updatedAt: nowIso,
        };
        upsertStuAtt.run(nextRec.id, nextRec.studentId, nextRec.classId, nextRec.sectionId, nextRec.date, nextRec.status, nextRec.note || null, nextRec.createdAt, nextRec.updatedAt, nextRec.recordedBy, JSON.stringify(nextRec));
      } else {
        const existingRow = selectStfAtt.get(personId, date);
        const existing = existingRow ? JSON.parse(existingRow.rawJson) : null;
        if (existing && existing.source === 'manual' && existing.correctionReason) continue;
        const nextRec = {
          id: existing ? existing.id : `${personId}_${date}`,
          staffId: personId,
          date,
          status: derived.status === 'half_day' ? 'half_day' : derived.status === 'late' ? 'late' : derived.status === 'leave' ? 'leave' : derived.status === 'absent' ? 'absent' : 'present',
          inTime: derived.inTime || existing?.inTime || '',
          outTime: derived.outTime || existing?.outTime || '',
          source: 'biometric',
          updatedBy: 'Biometric Reconciliation',
          correctionReason: existing?.correctionReason || '',
          isLate: derived.isLate,
          lateMinutes: derived.lateMinutes,
          isEarlyLeave: derived.isEarlyLeave,
          earlyLeaveMinutes: derived.earlyLeaveMinutes,
          shiftId: shift.id,
          rawEventCount: derived.rawEventCount,
          updatedAt: nowIso,
        };
        upsertStfAtt.run(nextRec.id, nextRec.staffId, nextRec.date, nextRec.status, JSON.stringify(nextRec));
      }
    }
  });

  runTx();
  return { updatedRawCount: rows.length, derivedDays: dates.size };
}

module.exports = {
  persistAndDeriveBatchSqlite,
  reconcileUnmappedEventsForUser,
  deriveFromEvents,
  getLocalDateString,
};
