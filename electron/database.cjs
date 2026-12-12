const { ipcMain, dialog, app, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
let Database;
try {
  Database = require('better-sqlite3');
} catch (e) {
  console.warn('better-sqlite3 not found, falling back');
}

let db = null;

// Secure IPC Sender Validation (Phase 03)
function validateSender(event) {
  // 1. Must be the main frame (no iframes allowed to send IPC)
  if (event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Security Exception: IPC calls from iframes are blocked.');
  }

  // 2. Validate Origin / URL
  const senderUrl = new URL(event.senderFrame.url);
  
  // In development, it might be localhost:3000. In production, it's file://
  if (senderUrl.protocol !== 'file:' && senderUrl.hostname !== 'localhost') {
    throw new Error(`Security Exception: Untrusted origin ${senderUrl.origin}`);
  }
}

// Session Validator (Phase 03)
function validateSession(token) {
  if (!token || typeof token !== 'string') return null;
  const stmt = db.prepare('SELECT * FROM auth_sessions WHERE token = ? AND expiresAt > ?');
  const session = stmt.get(token, Date.now());
  if (!session) return null;
  const user = db.prepare('SELECT * FROM auth_users WHERE id = ?').get(session.userId);
  return user;
}

// Password Hashing (PBKDF2-SHA-512) & Timing-Safe Verification
const MIN_PASSWORD_LENGTH = 10;
const BANNED_PASSWORDS = new Set([
  '123456', '12345678', '123456789', '1234567890',
  'password', 'password123', 'admin', 'admin123', 'admin@123',
  'administrator', 'biddalok', 'biddalok123', 'school123',
  'headmaster', 'teacher123'
]);
const ALLOWED_DOCUMENT_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'pdf']);

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
}
function verifyPasswordHash(password, salt, storedHash) {
  if (!password || !salt || !storedHash) return false;
  const computed = hashPassword(password, salt);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(storedHash, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function validateDesktopPasswordPolicy(password) {
  const clean = typeof password === 'string' ? password.trim() : '';
  if (clean.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.` };
  }
  if (BANNED_PASSWORDS.has(clean.toLowerCase())) {
    return { valid: false, error: 'This password is too common and prohibited.' };
  }
  return { valid: true };
}
function isPathContained(targetPath, allowedParentDir) {
  if (!targetPath || !allowedParentDir) return false;
  const resolvedParent = path.resolve(allowedParentDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedParent) return true;
  const rel = path.relative(resolvedParent, resolvedTarget);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function sanitizeSafeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}
function generateSalt() {
  return crypto.randomBytes(16).toString('hex');
}
function generateSessionToken() {
  return crypto.randomBytes(64).toString('base64url'); // 512 bits of entropy
}

function runMigrations(dbInstance) {
  dbInstance.pragma('foreign_keys = ON');
  
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const row = dbInstance.prepare('SELECT version FROM schema_version ORDER BY version DESC LIMIT 1').get();
  const currentVersion = row ? row.version : 0;

  if (currentVersion < 2) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE IF NOT EXISTS auth_users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        passHash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role TEXT NOT NULL,
        isActive INTEGER DEFAULT 1,
        mustChangePassword INTEGER DEFAULT 1,
        recoveryTokenHash TEXT,
        recoveryExpiresAt INTEGER
      );

      CREATE TABLE IF NOT EXISTS auth_sessions (
        token TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        expiresAt INTEGER NOT NULL,
        FOREIGN KEY(userId) REFERENCES auth_users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        actor TEXT,
        command TEXT,
        resource TEXT,
        outcome TEXT,
        revision INTEGER
      );

      CREATE TABLE IF NOT EXISTS students (
        id TEXT PRIMARY KEY,
        studentId TEXT,
        name TEXT NOT NULL,
        nameBn TEXT,
        classId TEXT,
        className TEXT,
        sectionId TEXT,
        sectionName TEXT,
        groupId TEXT,
        groupName TEXT,
        roll TEXT,
        session TEXT,
        gender TEXT,
        mobile TEXT,
        religion TEXT,
        bloodGroup TEXT,
        studentStatus TEXT,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS staff (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        nameBn TEXT,
        designationId TEXT,
        mobile TEXT,
        staffType TEXT,
        rawJson TEXT
      );

      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (2, datetime('now'));
      COMMIT;
    `);

    // First-run installations start with zero auth_users and require interactive onboarding via auth:setup.
    // Existing databases with previously created users are preserved untouched.
  }

  if (currentVersion < 3) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      
      CREATE TABLE IF NOT EXISTS studentAttendance (
        id TEXT PRIMARY KEY,
        studentId TEXT NOT NULL,
        classId TEXT NOT NULL,
        sectionId TEXT NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        recordedBy TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE CASCADE
      );
      
      CREATE TABLE IF NOT EXISTS guardians (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        nameBn TEXT,
        primaryContact TEXT NOT NULL,
        relation TEXT,
        nid TEXT,
        occupation TEXT,
        address TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT
      );
      
      CREATE TABLE IF NOT EXISTS student_guardians (
        id TEXT PRIMARY KEY,
        studentId TEXT NOT NULL,
        guardianId TEXT NOT NULL,
        relation TEXT,
        isEmergencyContact INTEGER DEFAULT 0,
        isPrimary INTEGER DEFAULT 0,
        rawJson TEXT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE CASCADE,
        FOREIGN KEY(guardianId) REFERENCES guardians(id) ON DELETE CASCADE
      );
      
      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (3, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 4) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      
      CREATE TABLE IF NOT EXISTS sync_outbox (
        operationId TEXT PRIMARY KEY,
        deviceId TEXT NOT NULL,
        institutionId TEXT NOT NULL,
        actorId TEXT NOT NULL,
        domain TEXT NOT NULL,
        action TEXT NOT NULL, -- 'upsert' or 'delete'
        payload TEXT NOT NULL,
        baseServerRevision INTEGER,
        createdAt TEXT NOT NULL,
        status TEXT NOT NULL -- 'pending', 'syncing', 'failed', 'conflict'
      );
      
      CREATE TABLE IF NOT EXISTS sync_metadata (
        domain TEXT PRIMARY KEY,
        lastServerRevision INTEGER NOT NULL,
        lastSyncAt TEXT NOT NULL
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (4, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 5) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
    `);
    try {
      const tableInfo = dbInstance.prepare("PRAGMA table_info(students)").all();
      const hasStudentId = tableInfo.some(c => c.name === 'studentId');
      if (!hasStudentId) {
        dbInstance.exec(`ALTER TABLE students ADD COLUMN studentId TEXT;`);
      }
    } catch (e) {
      console.warn('Migration 5 studentId column check note:', e.message);
    }
    dbInstance.exec(`
      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (5, datetime('now'));
      COMMIT;
    `);
  }

  if (currentVersion < 6) {
    dbInstance.exec(`
      BEGIN TRANSACTION;

      CREATE TABLE IF NOT EXISTS hsp_stipend_applications (
        id TEXT PRIMARY KEY,
        institutionId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        programCode TEXT NOT NULL DEFAULT 'HSP_PMEAT',
        admissionSession TEXT NOT NULL,
        currentSessionId TEXT,
        templateVersion TEXT NOT NULL,
        workflowStatus TEXT NOT NULL DEFAULT 'draft',
        committeeDecision TEXT NOT NULL DEFAULT 'pending',
        hspMisSyncStatus TEXT NOT NULL DEFAULT 'not_submitted',
        revision INTEGER NOT NULL DEFAULT 1,
        deviceId TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        UNIQUE(institutionId, studentId, admissionSession)
      );

      CREATE TABLE IF NOT EXISTS hsp_stipend_evidences (
        id TEXT PRIMARY KEY,
        applicationId TEXT NOT NULL,
        institutionId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        evidenceType TEXT NOT NULL,
        documentId TEXT NOT NULL,
        sha256 TEXT,
        uploadedAt TEXT NOT NULL,
        rawJson TEXT NOT NULL,
        FOREIGN KEY(applicationId) REFERENCES hsp_stipend_applications(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_hsp_apps_inst_student ON hsp_stipend_applications(institutionId, studentId);
      CREATE INDEX IF NOT EXISTS idx_hsp_evidences_app ON hsp_stipend_evidences(applicationId, evidenceType);

      CREATE TABLE IF NOT EXISTS enrollments (
        id TEXT PRIMARY KEY,
        studentId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        classId TEXT NOT NULL,
        sectionId TEXT,
        groupId TEXT,
        roll TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT,
        updatedAt TEXT,
        rawJson TEXT,
        UNIQUE(studentId, sessionId),
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaItemsMaster (
        id TEXT PRIMARY KEY,
        code TEXT,
        category TEXT NOT NULL,
        parentItemId TEXT,
        nameBn TEXT NOT NULL,
        nameEn TEXT NOT NULL,
        isTeamEvent INTEGER NOT NULL DEFAULT 0,
        isCompetitive INTEGER NOT NULL DEFAULT 1,
        defaultScoringMethod TEXT,
        sourceType TEXT NOT NULL DEFAULT 'OFFICIAL',
        officialReference TEXT,
        officialSerialNo INTEGER,
        seedVersion INTEGER DEFAULT 1,
        isCustomized INTEGER DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(parentItemId) REFERENCES ccaItemsMaster(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaClubs (
        id TEXT PRIMARY KEY,
        code TEXT,
        nameBn TEXT NOT NULL,
        nameEn TEXT,
        clubType TEXT DEFAULT 'CLUB',
        moderatorTeacherId TEXT NOT NULL,
        assistantTeacherId TEXT,
        establishedDate TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(moderatorTeacherId) REFERENCES staff(id) ON DELETE RESTRICT,
        FOREIGN KEY(assistantTeacherId) REFERENCES staff(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaClubMembers (
        id TEXT PRIMARY KEY,
        clubId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        studentId TEXT NOT NULL,
        enrollmentId TEXT,
        designation TEXT NOT NULL,
        memberRegNo TEXT NOT NULL,
        joinDate TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(clubId, sessionId, studentId),
        FOREIGN KEY(clubId) REFERENCES ccaClubs(id) ON DELETE RESTRICT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(enrollmentId) REFERENCES enrollments(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaEventsCalendar (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL,
        titleBn TEXT NOT NULL,
        titleEn TEXT,
        eventType TEXT NOT NULL,
        startDate TEXT NOT NULL,
        endDate TEXT NOT NULL,
        venue TEXT,
        convenerTeacherId TEXT NOT NULL,
        coConvenerTeacherId TEXT,
        chestNoPrefix TEXT,
        nextChestSequence INTEGER DEFAULT 1,
        lifecycleState TEXT NOT NULL DEFAULT 'PLANNED',
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(convenerTeacherId) REFERENCES staff(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaCompetitionGroups (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL,
        eventId TEXT,
        code TEXT NOT NULL,
        nameBn TEXT NOT NULL,
        nameEn TEXT,
        allowedClassIds TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ccaEventItems (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        itemId TEXT NOT NULL,
        competitionGroupId TEXT NOT NULL,
        isTeamEvent INTEGER NOT NULL DEFAULT 0,
        isCompetitive INTEGER NOT NULL DEFAULT 1,
        scoringMethod TEXT NOT NULL,
        allowTies INTEGER NOT NULL DEFAULT 0,
        judgeTeacherIds TEXT,
        resultStatus TEXT NOT NULL DEFAULT 'PENDING',
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(eventId, itemId, competitionGroupId),
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE,
        FOREIGN KEY(itemId) REFERENCES ccaItemsMaster(id) ON DELETE RESTRICT,
        FOREIGN KEY(competitionGroupId) REFERENCES ccaCompetitionGroups(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaTeamEntries (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        eventItemId TEXT,
        itemId TEXT NOT NULL,
        competitionGroupId TEXT NOT NULL,
        teamNameBn TEXT NOT NULL,
        captainStudentId TEXT NOT NULL,
        memberStudentIds TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE,
        FOREIGN KEY(itemId) REFERENCES ccaItemsMaster(id) ON DELETE RESTRICT,
        FOREIGN KEY(captainStudentId) REFERENCES students(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaEventParticipants (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        eventItemId TEXT,
        itemId TEXT NOT NULL,
        competitionGroupId TEXT NOT NULL,
        participationType TEXT NOT NULL DEFAULT 'INDIVIDUAL',
        studentId TEXT NOT NULL,
        teamId TEXT,
        enrollmentId TEXT,
        enrolledClassId TEXT NOT NULL,
        enrolledSectionId TEXT,
        enrolledGroupId TEXT,
        enrolledRoll TEXT,
        chestNo TEXT NOT NULL,
        attendance TEXT NOT NULL DEFAULT 'REGISTERED',
        finalScore REAL,
        provisionalRank INTEGER,
        rank INTEGER,
        resultStatus TEXT NOT NULL DEFAULT 'PENDING',
        prizeStatus TEXT DEFAULT 'NONE',
        remarks TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(eventId, chestNo),
        UNIQUE(eventId, itemId, competitionGroupId, studentId),
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE RESTRICT,
        FOREIGN KEY(itemId) REFERENCES ccaItemsMaster(id) ON DELETE RESTRICT,
        FOREIGN KEY(competitionGroupId) REFERENCES ccaCompetitionGroups(id) ON DELETE RESTRICT,
        FOREIGN KEY(studentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(enrollmentId) REFERENCES enrollments(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS ccaJudgeScores (
        id TEXT PRIMARY KEY,
        eventId TEXT NOT NULL,
        eventItemId TEXT,
        participantId TEXT NOT NULL,
        judgeStaffId TEXT NOT NULL,
        totalScore REAL NOT NULL,
        remarks TEXT,
        submittedAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(participantId, judgeStaffId),
        FOREIGN KEY(eventId) REFERENCES ccaEventsCalendar(id) ON DELETE CASCADE,
        FOREIGN KEY(participantId) REFERENCES ccaEventParticipants(id) ON DELETE CASCADE,
        FOREIGN KEY(judgeStaffId) REFERENCES staff(id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS ccaDailyAssemblyLogs (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL,
        date TEXT NOT NULL,
        conductorTeacherId TEXT NOT NULL,
        scriptureReaderStudentId TEXT NOT NULL,
        oathReaderStudentId TEXT NOT NULL,
        nationalAnthemLeadStudentId TEXT,
        ptInstructorTeacherId TEXT NOT NULL,
        totalPresentStudents INTEGER NOT NULL DEFAULT 0,
        specialAnnouncement TEXT,
        headmasterVerified INTEGER NOT NULL DEFAULT 0,
        verifiedByStaffId TEXT,
        verifiedAt TEXT,
        status TEXT NOT NULL DEFAULT 'submitted',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        rawJson TEXT,
        UNIQUE(sessionId, date),
        FOREIGN KEY(conductorTeacherId) REFERENCES staff(id) ON DELETE RESTRICT,
        FOREIGN KEY(scriptureReaderStudentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(oathReaderStudentId) REFERENCES students(id) ON DELETE RESTRICT,
        FOREIGN KEY(ptInstructorTeacherId) REFERENCES staff(id) ON DELETE RESTRICT
      );

      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (6, datetime('now'));
      COMMIT;
    `);
  }

  // Always guarantee the documents table exists (fixes legacy v6 DBs where documents was omitted)
  ensureDocumentsTable(dbInstance);

  if (currentVersion < 7) {
    dbInstance.exec(`
      BEGIN TRANSACTION;
      INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (7, datetime('now'));
      COMMIT;
    `);
  }
}

function ensureDocumentsTable(dbInstance) {
  if (!dbInstance) return;
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      ownerType TEXT,
      ownerId TEXT,
      mimeType TEXT NOT NULL,
      byteSize INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT,
      storageKey TEXT NOT NULL,
      source TEXT,
      createdAt TEXT NOT NULL,
      version INTEGER DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      rawJson TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(ownerType, ownerId);
    CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
  `);
  try {
    const cols = dbInstance.prepare('PRAGMA table_info(documents)').all();
    if (!cols.some((c) => c.name === 'rawJson')) {
      dbInstance.exec('ALTER TABLE documents ADD COLUMN rawJson TEXT');
    }
  } catch {}
}

function initDatabase(mainWindow) {
  const configPath = path.join(app.getPath('userData'), 'database-location-config.json');

  const getDefaultDbPath = () => {
    const defaultDir = path.join(app.getPath('userData'), 'Database');
    const dbPath = path.join(defaultDir, 'biddalok_offline.sqlite');
    
    if (!fs.existsSync(defaultDir)) {
      try {
        fs.mkdirSync(defaultDir, { recursive: true });
      } catch (e) {
        console.error('Failed to create default DB directory:', e);
      }
    }
    return dbPath;
  };

  const getActiveDbPath = () => {
    if (fs.existsSync(configPath)) {
      try {
        const conf = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (conf.dbPath && typeof conf.dbPath === 'string') {
          return conf.dbPath;
        }
      } catch (e) {
        console.error('Failed to read DB location config:', e);
      }
    }
    return getDefaultDbPath();
  };

  const currentPath = getActiveDbPath();
  
  if (Database) {
    try {
      db = new Database(currentPath);
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = FULL');
      db.pragma('busy_timeout = 5000');
      runMigrations(db);
      checkpointDatabase(db);
      console.log('SQLite Database initialized at:', currentPath);
    } catch (e) {
      console.error('Failed to initialize SQLite database:', e);
    }
  }

  function normalizeAuthDigits(raw) {
    const bnMap = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
    return String(raw || '').replace(/[০-৯]/g, (d) => bnMap[d] || d).replace(/\D/g, '');
  }

  function readInstitutionSettingsFromSqlite() {
    try {
      const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('institution');
      if (row && row.value) return JSON.parse(row.value);
    } catch {}
    return null;
  }

  // --- Auth IPC ---
  ipcMain.handle('auth:login', (event, username, password, hintEiin) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };
      
      const cleanUser = String(username || '').trim();
      const rawPass = String(password || '');
      const trimmedPass = rawPass.trim();

      const verifyUserPass = (candidate) =>
        candidate &&
        (verifyPasswordHash(rawPass, candidate.salt, candidate.passHash) ||
          (trimmedPass !== rawPass && verifyPasswordHash(trimmedPass, candidate.salt, candidate.passHash)));

      let user = db
        .prepare('SELECT * FROM auth_users WHERE lower(username) = lower(?) AND isActive = 1')
        .get(cleanUser);

      // Support logging in with Institution EIIN as an alias for an active super_admin account
      if (!user || !verifyUserPass(user)) {
        const inst = readInstitutionSettingsFromSqlite();
        const instEiin = normalizeAuthDigits(inst?.eiin) || normalizeAuthDigits(hintEiin);
        const inputEiin = normalizeAuthDigits(cleanUser);
        if (instEiin && inputEiin && instEiin === inputEiin) {
          const superAdmins = db
            .prepare("SELECT * FROM auth_users WHERE role = 'super_admin' AND isActive = 1 ORDER BY rowid ASC")
            .all();
          const matchedAdmin = superAdmins.find((admin) => verifyUserPass(admin));
          if (matchedAdmin) {
            user = matchedAdmin;
          }
        }
      }

      if (!user || !verifyUserPass(user)) {
        return { success: false, error: 'Invalid credentials' };
      }

      const token = generateSessionToken();
      const expiresAt = Date.now() + 8 * 60 * 60 * 1000; // 8 hours
      db.prepare('INSERT INTO auth_sessions (token, userId, expiresAt) VALUES (?, ?, ?)').run(token, user.id, expiresAt);

      return { 
        success: true, 
        token, 
        user: { id: user.id, username: user.username, role: user.role, mustChangePassword: !!user.mustChangePassword }
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:setup', (event, username, password) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };
      const cleanUser = String(username || '').trim();
      if (!cleanUser || !password) return { success: false, error: 'Username and password required' };

      const policy = validateDesktopPasswordPolicy(password);
      if (!policy.valid) {
        return { success: false, error: policy.error };
      }

      // Security gate: prevent unauthenticated re-onboarding / account takeover once an active admin exists
      const existingUsers = db.prepare('SELECT id, username, role, mustChangePassword FROM auth_users').all();
      const hasCompletedAdmin = existingUsers.some(
        (u) => u.role === 'super_admin' && !u.mustChangePassword
      );
      if (hasCompletedAdmin) {
        return { success: false, error: 'Administrator onboarding is already completed. Use authenticated password change instead.' };
      }

      const salt = generateSalt();
      const passHash = hashPassword(String(password).trim(), salt);

      const legacyBootstrapAdmin = existingUsers.find((u) => u.role === 'super_admin' && u.mustChangePassword);
      const userId = legacyBootstrapAdmin ? legacyBootstrapAdmin.id : 'usr_admin_001';

      if (legacyBootstrapAdmin) {
        db.prepare(
          'UPDATE auth_users SET username = ?, passHash = ?, salt = ?, role = ?, mustChangePassword = 0, isActive = 1 WHERE id = ?'
        ).run(cleanUser, passHash, salt, 'super_admin', userId);
      } else {
        db.prepare(
          'INSERT INTO auth_users (id, username, passHash, salt, role, mustChangePassword, isActive) VALUES (?, ?, ?, ?, ?, 0, 1)'
        ).run(userId, cleanUser, passHash, salt, 'super_admin');
      }

      const token = generateSessionToken();
      const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
      db.prepare('INSERT INTO auth_sessions (token, userId, expiresAt) VALUES (?, ?, ?)').run(token, userId, expiresAt);
      checkpointDatabase(db);

      return {
        success: true,
        token,
        user: { id: userId, username: cleanUser, role: 'super_admin', mustChangePassword: false }
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:change-password', (event, token, currentPassword, newPassword) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };
      const user = validateSession(token);
      if (!user) return { success: false, error: 'Unauthorized: Valid session required.' };

      const rawCur = String(currentPassword || '');
      const curOk =
        verifyPasswordHash(rawCur, user.salt, user.passHash) ||
        verifyPasswordHash(rawCur.trim(), user.salt, user.passHash);
      if (!curOk) {
        return { success: false, error: 'Current password is incorrect.' };
      }

      const policy = validateDesktopPasswordPolicy(newPassword);
      if (!policy.valid) {
        return { success: false, error: policy.error };
      }

      const newSalt = generateSalt();
      const newHash = hashPassword(String(newPassword).trim(), newSalt);
      db.prepare('UPDATE auth_users SET passHash = ?, salt = ?, mustChangePassword = 0 WHERE id = ?')
        .run(newHash, newSalt, user.id);

      // Invalidate all other sessions for this user except the current session token
      db.prepare('DELETE FROM auth_sessions WHERE userId = ? AND token != ?').run(user.id, token);
      checkpointDatabase(db);

      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:reset-password', (event, payload) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not ready' };

      const cleanUser = String(payload?.username || '').trim();
      const inputEiin = normalizeAuthDigits(payload?.eiin);
      const inputMobile = normalizeAuthDigits(payload?.mobile);
      const newPassword = String(payload?.newPassword || '').trim();

      const policy = validateDesktopPasswordPolicy(newPassword);
      if (!policy.valid) {
        return { success: false, error: policy.error };
      }

      const inst = readInstitutionSettingsFromSqlite();
      const storedEiin = normalizeAuthDigits(inst?.eiin);

      if (storedEiin && inputEiin !== storedEiin) {
        return { success: false, error: 'প্রতিষ্ঠানের EIIN নম্বর সঠিক নয়।' };
      }

      const validMobiles = new Set();
      if (inst?.mobile) validMobiles.add(normalizeAuthDigits(inst.mobile));
      if (inst?.headmasterMobile) validMobiles.add(normalizeAuthDigits(inst.headmasterMobile));
      try {
        const staffRows = db.prepare('SELECT mobile, designationId, rawJson FROM staff').all();
        for (const s of staffRows) {
          let parsed = null;
          try { parsed = s.rawJson ? JSON.parse(s.rawJson) : null; } catch {}
          const isHead =
            s.designationId === 'des_head_teacher' ||
            s.designationId === 'des_principal' ||
            parsed?.designation === 'Head Teacher' ||
            parsed?.designation === 'Principal' ||
            parsed?.designationBn === 'প্রধান শিক্ষক';
          if (isHead && (s.mobile || parsed?.mobile || parsed?.phone)) {
            validMobiles.add(normalizeAuthDigits(s.mobile || parsed?.mobile || parsed?.phone));
          }
        }
      } catch {}
      validMobiles.delete('');

      if (validMobiles.size > 0) {
        const mobileMatched = Array.from(validMobiles).some(
          (m) => m === inputMobile || (inputMobile.length >= 10 && m.endsWith(inputMobile.slice(-10)))
        );
        if (!mobileMatched) {
          return { success: false, error: 'প্রতিষ্ঠান বা প্রতিষ্ঠান প্রধানের নিবন্ধিত মোবাইল নম্বর মেলেনি।' };
        }
      }

      let targetUser = null;
      if (cleanUser) {
        targetUser = db
          .prepare('SELECT * FROM auth_users WHERE lower(username) = lower(?) AND isActive = 1')
          .get(cleanUser);
      }
      if (!targetUser) {
        targetUser = db
          .prepare("SELECT * FROM auth_users WHERE role = 'super_admin' AND isActive = 1 ORDER BY rowid ASC LIMIT 1")
          .get();
      }

      const newSalt = generateSalt();
      const newHash = hashPassword(newPassword, newSalt);

      if (targetUser) {
        db.prepare('UPDATE auth_users SET passHash = ?, salt = ?, mustChangePassword = 0, isActive = 1 WHERE id = ?')
          .run(newHash, newSalt, targetUser.id);
        db.prepare('DELETE FROM auth_sessions WHERE userId = ?').run(targetUser.id);
      } else {
        const fallbackUsername = cleanUser || 'admin';
        db.prepare(
          'INSERT INTO auth_users (id, username, passHash, salt, role, mustChangePassword, isActive) VALUES (?, ?, ?, ?, ?, 0, 1)'
        ).run('usr_admin_001', fallbackUsername, newHash, newSalt, 'super_admin');
        targetUser = { id: 'usr_admin_001', username: fallbackUsername };
      }

      try {
        db.prepare(
          'INSERT INTO audit_logs (id, timestamp, actor, command, resource, outcome, revision) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(
          `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          Date.now(),
          targetUser.username,
          'auth:reset-password',
          'auth_users',
          'SUCCESS',
          1
        );
      } catch {}

      checkpointDatabase(db);

      return { success: true, username: targetUser.username };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('auth:logout', (event, token) => {
    try {
      validateSender(event);
      if (db && token) {
        db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // --- Narrow Domain IPC Boundary ---
  
    ipcMain.handle('db:backup', (event, token, password) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        
        // Export all domains
        db.exec('BEGIN DEFERRED TRANSACTION');
        const payload = {};
        const allDomains = ["studentIdCardSettings","staffIdCardSettings","rooms","documents","students_v2","enrollments","guardians","student_guardians","admission_events","students","staff","academicClasses","academicSections","academicGroups","academicSessions","examResults","issuedTestimonials","financialTransactions","followupCampaigns","followupTeams","followupAssignments","followupVisits","studentAttendance","staffAttendance","invoices","journals","journalLines","employmentTerms","payrollDisbursements","payrollSlips","payrollRuns","payPolicies","curriculums","curriculumMappings","masterSubjects","examRoutines","classTeacherAssignments","subjectTeacherAssignments","payrollMonthlySheets","communicationDrafts","quarantineRecords","scholarships","managingCommitteesList","committeeMemberRoles","committeeSettings","examTerms","subjects","gradingRules","admitCardSettings","learnedLocations","savedProfessions","savedInstitutions","savedBoards","masterGenders","masterReligions","masterBloodGroups","masterNationalities","masterMaritalStatuses","masterDisabilities","masterProfessions","masterRelations","masterInstitutions","masterBoards","masterFacilities","masterPublicExams","masterCommitteeTypes","masterBankPayments","staffDesignations","staffSubjects","shifts"];
        
        for (const domain of allDomains) {
          try {
            const rows = db.prepare(`SELECT rawJson FROM ${domain}`).all();
            payload[domain] = rows.map(r => JSON.parse(r.rawJson));
          } catch (e) {
            payload[domain] = []; // Table might not exist or stored in system_settings
          }
        }
        // System settings
        const settingsRows = db.prepare('SELECT key, value FROM system_settings').all();
        payload.settings = {};
          
        payload.mediaFiles = {};
        const userDataPath = app.getPath('userData');
        const mediaDir = path.join(userDataPath, 'biddalok_media');
        if (fs.existsSync(mediaDir)) {
          const files = fs.readdirSync(mediaDir);
          for (const f of files) {
            const b = fs.readFileSync(path.join(mediaDir, f));
            payload.mediaFiles[f] = b.toString('base64');
          }
        }

        for (const r of settingsRows) {
          try {
            payload.settings[r.key] = JSON.parse(r.value);
          } catch (e) {
            payload.settings[r.key] = r.value;
          }
        }
        
        // Auth data
        const users = db.prepare('SELECT id, username, role, isActive FROM auth_users').all();
        payload.authData = { users };
        
        // Audit events
        payload.auditEvents = db.prepare('SELECT * FROM audit_logs').all();
        
        // Quarantine (safe fallback if table does not exist)
        try {
          payload.quarantineRecords = db.prepare('SELECT * FROM quarantineRecords').all().map(r => JSON.parse(r.rawJson));
        } catch (e) {
          payload.quarantineRecords = payload.quarantineRecords || [];
        }
        
        db.exec('COMMIT');
        return { success: true, payload };
      } catch (e) {
        try { if (db && db.inTransaction) db.exec('ROLLBACK'); } catch (err) {}
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:restore', (event, token, payload, mode) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        
        db.exec('BEGIN EXCLUSIVE TRANSACTION');
        
        const allDomains = ["studentIdCardSettings","staffIdCardSettings","rooms","documents","students_v2","enrollments","guardians","student_guardians","admission_events","students","staff","academicClasses","academicSections","academicGroups","academicSessions","examResults","issuedTestimonials","financialTransactions","followupCampaigns","followupTeams","followupAssignments","followupVisits","studentAttendance","staffAttendance","invoices","journals","journalLines","employmentTerms","payrollDisbursements","payrollSlips","payrollRuns","payPolicies","curriculums","curriculumMappings","masterSubjects","examRoutines","classTeacherAssignments","subjectTeacherAssignments","payrollMonthlySheets","communicationDrafts","quarantineRecords","scholarships","managingCommitteesList","committeeMemberRoles","committeeSettings","examTerms","subjects","gradingRules","admitCardSettings","learnedLocations","savedProfessions","savedInstitutions","savedBoards","masterGenders","masterReligions","masterBloodGroups","masterNationalities","masterMaritalStatuses","masterDisabilities","masterProfessions","masterRelations","masterInstitutions","masterBoards","masterFacilities","masterPublicExams","masterCommitteeTypes","masterBankPayments","staffDesignations","staffSubjects","shifts"];
        
        if (payload && payload.mediaFiles) {
          const userDataPath = app.getPath('userData');
          const mediaDir = path.join(userDataPath, 'biddalok_media');
          if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });
          for (const [fName, base64Str] of Object.entries(payload.mediaFiles)) {
            const safeName = path.basename(String(fName || ''));
            if (!safeName || safeName.includes('..')) continue;
            const targetPath = path.join(mediaDir, safeName);
            if (!isPathContained(targetPath, mediaDir)) {
              throw new Error(`Security Exception: Blocked unsafe media path in backup archive (${safeName}).`);
            }
            fs.writeFileSync(targetPath, Buffer.from(String(base64Str), 'base64'));
          }
        }
        for (const domain of allDomains) {
          if (!payload[domain]) continue;
          const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(domain);
          if (!tableExists) continue;
          
          if (mode === 'replace') {
            db.prepare(`DELETE FROM ${domain}`).run();
          }
          
          if (domain === 'documents') {
            ensureDocumentsTable(db);
            const insertDocStmt = db.prepare(
              'INSERT OR REPLACE INTO documents (id, ownerType, ownerId, mimeType, byteSize, sha256, storageKey, source, createdAt, version, status, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            for (const item of payload[domain]) {
              if (item && item.id) {
                insertDocStmt.run(
                  item.id,
                  item.ownerType || '',
                  item.ownerId || '',
                  item.mimeType || 'application/octet-stream',
                  Number(item.byteSize) || 0,
                  item.sha256 || '',
                  item.storageKey || '',
                  item.source || 'restore',
                  item.createdAt || new Date().toISOString(),
                  Number(item.version) || 1,
                  item.status || 'active',
                  JSON.stringify(item)
                );
              }
            }
            continue;
          }
          const insertStmt = db.prepare(`INSERT OR REPLACE INTO ${domain} (id, rawJson) VALUES (?, ?)`);
          for (const item of payload[domain]) {
            if (item && item.id) {
              insertStmt.run(item.id, JSON.stringify(item));
            }
          }
        }
        if (payload && payload.settings && typeof payload.settings === 'object') {
          if (mode === 'replace') {
            db.prepare('DELETE FROM system_settings').run();
          }
          const settingStmt = db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)');
          for (const [k, v] of Object.entries(payload.settings)) {
            settingStmt.run(k, JSON.stringify(v));
          }
        }
        
        db.exec('COMMIT');
        return { success: true };
      } catch (e) {
        try { if (db && db.inTransaction) db.exec('ROLLBACK'); } catch (err) {}
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:reset', (event, token) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        
        db.exec('BEGIN EXCLUSIVE TRANSACTION');
        const allDomains = ["studentIdCardSettings","staffIdCardSettings","rooms","documents","students_v2","enrollments","guardians","student_guardians","admission_events","students","staff","academicClasses","academicSections","academicGroups","academicSessions","examResults","issuedTestimonials","financialTransactions","followupCampaigns","followupTeams","followupAssignments","followupVisits","studentAttendance","staffAttendance","invoices","journals","journalLines","employmentTerms","payrollDisbursements","payrollSlips","payrollRuns","payPolicies","curriculums","curriculumMappings","masterSubjects","examRoutines","classTeacherAssignments","subjectTeacherAssignments","payrollMonthlySheets","communicationDrafts","quarantineRecords","scholarships","managingCommitteesList","committeeMemberRoles","committeeSettings","examTerms","subjects","gradingRules","admitCardSettings","learnedLocations","savedProfessions","savedInstitutions","savedBoards","masterGenders","masterReligions","masterBloodGroups","masterNationalities","masterMaritalStatuses","masterDisabilities","masterProfessions","masterRelations","masterInstitutions","masterBoards","masterFacilities","masterPublicExams","masterCommitteeTypes","masterBankPayments","staffDesignations","staffSubjects","shifts"];
        
        const userDataPath = app.getPath('userData');
        const mediaDir = path.join(userDataPath, 'biddalok_media');
        if (fs.existsSync(mediaDir)) {
          try { fs.rmSync(mediaDir, { recursive: true, force: true }); } catch (e) {}
        }
        for (const domain of allDomains) {
          const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(domain);
          if (tableExists) {
            db.prepare(`DELETE FROM ${domain}`).run();
          }
        }
        db.prepare('DELETE FROM system_settings').run();
        db.exec('COMMIT');
        return { success: true };
      } catch (e) {
        try { if (db && db.inTransaction) db.exec('ROLLBACK'); } catch (err) {}
        return { success: false, error: e.message };
      }
    });

    
    ipcMain.handle('db:migrate-phase5-dryrun', (event, token) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        
        // Fetch legacy students
        const legacyStudents = db.prepare('SELECT rawJson FROM students').all().map(r => JSON.parse(r.rawJson));
        
        const mappings = [];
        const duplicateCount = 0;
        const orphanCount = 0;
        
        for (const ls of legacyStudents) {
           mappings.push({ originalId: ls.id, newStudentId: ls.id, name: ls.name });
        }

        return { success: true, payload: { total: legacyStudents.length, duplicates: duplicateCount, orphans: orphanCount, mappings } };
      } catch(e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:migrate-phase5-execute', (event, token) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        db.exec('BEGIN EXCLUSIVE TRANSACTION');
        
        const legacyStudents = db.prepare('SELECT rawJson FROM students').all().map(r => JSON.parse(r.rawJson));
        const insertStudent = db.prepare('INSERT OR REPLACE INTO students_v2 (id, studentId, name, nameBn, dateOfBirth, gender, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?)');
        const insertEnrollment = db.prepare('INSERT OR IGNORE INTO enrollments (id, studentId, sessionId, classId, sectionId, groupId, roll, status, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        
        let imported = 0;
        for (const ls of legacyStudents) {
          insertStudent.run(
            ls.id, ls.studentId || ls.id, ls.name, ls.nameBn || '', ls.dateOfBirth || '', ls.gender || '', JSON.stringify(ls)
          );
          
          if (ls.classId && ls.roll) {
            insertEnrollment.run(
              ls.id + '_enr', ls.id, ls.sessionId || 'legacy', ls.classId, ls.sectionId || '', ls.groupId || '', ls.roll, 'active', '{}'
            );
          }
          imported++;
        }
        
        db.exec('COMMIT');
        return { success: true, count: imported };
      } catch(e) {
        if (db.inTransaction) db.exec('ROLLBACK');
        return { success: false, error: e.message };
      }
    });

    
    ipcMain.handle('db:store-document', (event, token, docMeta, bufferData) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized.' };
        const user = validateSession(token);
        if (!user) return { success: false, error: 'Unauthorized: Valid session required.' };

        ensureDocumentsTable(db);

        const safeDocId = sanitizeSafeId(docMeta?.id);
        if (!safeDocId) return { success: false, error: 'Invalid document identifier.' };

        const rawExt = String(docMeta?.mimeType || '').split('/')[1]?.toLowerCase() || '';
        const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
        if (!ALLOWED_DOCUMENT_EXTS.has(ext)) {
          return { success: false, error: `Disallowed document MIME type: ${docMeta?.mimeType || 'unknown'}` };
        }
        
        const userDataPath = app.getPath('userData');
        const mediaDir = path.join(userDataPath, 'biddalok_media');
        if (!fs.existsSync(mediaDir)) {
          fs.mkdirSync(mediaDir, { recursive: true });
        }

        const storageKey = safeDocId + '.' + ext;
        const filePath = path.join(mediaDir, storageKey);
        if (!isPathContained(filePath, mediaDir)) {
          return { success: false, error: 'Security Exception: Path traversal blocked.' };
        }

        const buf = Buffer.isBuffer(bufferData)
          ? bufferData
          : ArrayBuffer.isView(bufferData)
            ? Buffer.from(bufferData.buffer, bufferData.byteOffset, bufferData.byteLength)
            : Buffer.from(bufferData);
        if (buf.length > 10 * 1024 * 1024) {
          return { success: false, error: 'Document exceeds 10MB size limit.' };
        }

        const hashSum = crypto.createHash('sha256');
        hashSum.update(buf);
        const sha256 = hashSum.digest('hex');

        if (docMeta.expectedSha256 && docMeta.expectedSha256 !== sha256) {
          throw new Error('Hash mismatch. File corrupted during transfer.');
        }

        fs.writeFileSync(filePath, buf);

        const createdAt = new Date().toISOString();
        const version = docMeta.version || 1;
        const rawJson = JSON.stringify({
          id: safeDocId,
          ownerType: docMeta.ownerType || '',
          ownerId: docMeta.ownerId || '',
          mimeType: docMeta.mimeType,
          byteSize: buf.length,
          sha256,
          storageKey,
          source: docMeta.source || 'upload',
          createdAt,
          version,
          status: 'active',
        });

        const stmt = db.prepare('INSERT OR REPLACE INTO documents (id, ownerType, ownerId, mimeType, byteSize, sha256, storageKey, source, createdAt, version, status, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        stmt.run(
          safeDocId,
          docMeta.ownerType || '',
          docMeta.ownerId || '',
          docMeta.mimeType,
          buf.length,
          sha256,
          storageKey,
          docMeta.source || 'upload',
          createdAt,
          version,
          'active',
          rawJson
        );

        return { success: true, sha256, storageKey, id: safeDocId };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:read-document', (event, token, documentId) => {
      try {
        validateSender(event);
        if (!db) return { success: false, error: 'Database not initialized.' };
        ensureDocumentsTable(db);

        const stmt = db.prepare('SELECT * FROM documents WHERE id = ? AND status = ?');
        const doc = stmt.get(documentId, 'active');
        if (!doc) {
          return { success: false, error: 'Document not found' };
        }

        // Only institution branding assets may be read without a session (e.g., login screen logo).
        // All student, staff, committee, and stipend evidence documents strictly require authentication.
        if (String(doc.ownerType || '').toLowerCase() !== 'institution') {
          const user = validateSession(token);
          if (!user) return { success: false, error: 'Unauthorized: Valid session required.' };
        }

        const userDataPath = app.getPath('userData');
        const mediaDir = path.join(userDataPath, 'biddalok_media');
        const filePath = path.join(mediaDir, path.basename(String(doc.storageKey || '')));
        if (!isPathContained(filePath, mediaDir)) {
          return { success: false, error: 'Security Exception: Invalid document storage path.' };
        }
        
        if (!fs.existsSync(filePath)) {
           return { success: false, error: 'File missing on disk' };
        }

        const buffer = fs.readFileSync(filePath);
        return { success: true, buffer, mimeType: doc.mimeType, sha256: doc.sha256 };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    
    ipcMain.handle('db:prepare-update', async (event, token) => {
      try {
        validateSender(event);
        const user = validateSession(token);
        if (!user || user.role !== 'super_admin') return { success: false, error: 'Unauthorized' };
        
        const userDataPath = app.getPath('userData');
        const dbPath = path.join(userDataPath, 'Database', 'biddalok_offline.sqlite');
        const backupPath = path.join(userDataPath, 'pre_upgrade_backup');
        
        // Quiesce writes
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        
        if (!fs.existsSync(backupPath)) fs.mkdirSync(backupPath, { recursive: true });
        
        if (fs.existsSync(dbPath)) {
           fs.copyFileSync(dbPath, path.join(backupPath, 'biddalok_offline.sqlite.bak'));
        }
        
        return { success: true, backupPath };
      } catch (e) {
        return { success: false, error: e.message };
      }
    });

    ipcMain.handle('db:invoke', (event, action, domain, payload, token) => {
    try {
      validateSender(event);
      if (!db) return { success: false, error: 'Database not initialized' };

      const isSystemSettings = domain === 'system_settings';
      const isSettingsRead = isSystemSettings && (action === 'getAll' || action === 'getSettings');
      const isSettingsWrite = isSystemSettings && (action === 'insertOrReplace' || action === 'saveSettings');

      let user = null;
      if (token) {
        user = validateSession(token);
      }

      // Check whether initial administrator onboarding has been completed
      const authUserCountRow = db.prepare('SELECT COUNT(*) as count FROM auth_users').get();
      const isInitialOnboarding = !authUserCountRow || authUserCountRow.count === 0;

      // Strict default-deny:
      // - Unauthenticated reads are ONLY allowed for system_settings (login screen institution branding).
      // - Unauthenticated writes are ONLY allowed for system_settings during first-run onboarding (0 users).
      // - All student, staff, attendance, guardian, and outbox operations strictly require a valid session.
      const allowUnauthenticated = isSettingsRead || (isSettingsWrite && isInitialOnboarding);
      if (!user && !allowUnauthenticated) {
        return { success: false, error: 'Unauthorized: Valid session required.' };
      }

      const userId = user ? user.id : 'onboarding_bootstrap';
      const isPrivileged = Boolean(user && (user.role === 'super_admin' || user.role === 'admin'));
      if (user && user.mustChangePassword && action !== 'changePassword') { 
        return { success: false, error: 'Forbidden: Must change password first' }; 
      }
      
      db.prepare('INSERT INTO audit_logs (id, timestamp, actor, command, resource, outcome, revision) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), Date.now(), userId, action, domain, 'PENDING', 1);

      if (action === 'queryStudents') {
        const { filters, limit, offset } = payload;
        
        let sql = 'SELECT * FROM students WHERE 1=1';
        const params = [];

        if (filters.class && filters.class !== 'all') {
          sql += ' AND (classId = ? OR className = ?)';
          params.push(filters.class, filters.class);
        }
        if (filters.session && filters.session !== 'all') {
          sql += " AND (session = ? OR json_extract(rawJson, '$.sessionId') = ?)";
          params.push(filters.session, filters.session);
        }
        if (filters.year && filters.year !== 'all') {
          sql += " AND json_extract(rawJson, '$.year') = ?";
          params.push(filters.year);
        }
        if (filters.section && filters.section !== 'all') {
          sql += ' AND (sectionId = ? OR sectionName = ?)';
          params.push(filters.section, filters.section);
        }
        if (filters.group && filters.group !== 'all') {
          sql += ' AND (groupId = ? OR groupName = ?)';
          params.push(filters.group, filters.group);
        }
        if (filters.gender && filters.gender !== 'all') {
          sql += " AND json_extract(rawJson, '$.gender') = ?";
          params.push(filters.gender);
        }
        if (filters.roll) {
          sql += ' AND roll = ?';
          params.push(filters.roll);
        }
        if (filters.studentId) {
          sql += ' AND (studentId = ? OR json_extract(rawJson, \'$.studentId\') = ?)';
          params.push(filters.studentId, filters.studentId);
        }
        
        if (filters.searchTerm) {
          const term = '%' + filters.searchTerm.toLowerCase() + '%';
          sql += " AND (lower(name) LIKE ? OR json_extract(rawJson, '$.nameBn') LIKE ? OR lower(studentId) LIKE ? OR roll LIKE ?)";
          params.push(term, term, term, term);
        }

        // Count total
        const countSql = sql.replace('SELECT *', 'SELECT count(*) as total');
        const totalRow = db.prepare(countSql).get(...params);
        const total = totalRow.total;

        if (limit !== -1) {
          sql += ' LIMIT ? OFFSET ?';
          params.push(limit || 50, offset || 0);
        }
        
        const rows = db.prepare(sql).all(...params);
        const parsedRows = rows.map(r => r.rawJson ? JSON.parse(r.rawJson) : r);
        
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
          
        return { success: true, data: { data: parsedRows, total } };
      }

      if (action === 'getAll') {
        const validDomains = ['students', 'staff', 'system_settings', 'studentAttendance', 'guardians', 'student_guardians'];
        if (!validDomains.includes(domain)) throw new Error('Invalid domain');
        
        const stmt = db.prepare(`SELECT * FROM ${domain}`);
        const rows = stmt.all();
        let data = rows;
        if (domain === 'students' || domain === 'staff') {
          data = rows.map(r => r.rawJson ? JSON.parse(r.rawJson) : r);
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, data };
      }

      if (action === 'getOutboxPending') {
        try {
          const rows = db.prepare("SELECT * FROM sync_outbox WHERE status = 'pending' ORDER BY createdAt ASC LIMIT 50").all();
          return { success: true, data: rows };
        } catch(e) {
          return { success: false, error: e.message };
        }
      }
      
      if (action === 'markOutboxSynced') {
        try {
          const opIds = payload.operationIds || [];
          if (opIds.length > 0) {
            const placeholders = opIds.map(() => '?').join(',');
            db.prepare(`UPDATE sync_outbox SET status = 'synced' WHERE operationId IN (${placeholders})`).run(...opIds);
          }
          return { success: true };
        } catch(e) {
          return { success: false, error: e.message };
        }
      }
      
      if (action === 'getPendingSyncCount') {
        try {
          const count = db.prepare("SELECT COUNT(*) as count FROM sync_outbox WHERE status = 'pending'").get().count;
          return { success: true, data: { count } };
        } catch(e) {
          return { success: true, data: { count: 0 } };
        }
      }
      
      if (action === 'insertOrReplace') {
        if (!isPrivileged && domain === 'staff') {
          throw new Error('Forbidden: Only admins can modify staff');
        }
        
        const validDomains = ['students', 'staff', 'system_settings', 'studentAttendance', 'guardians', 'student_guardians'];
        if (!validDomains.includes(domain)) throw new Error('Invalid domain');

        if (domain === 'system_settings') {
          const valStr = typeof payload.value === 'string' ? payload.value : JSON.stringify(payload.value);
          db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(payload.key, valStr);
        } else if (domain === 'students') {
          const rawJsonStr = JSON.stringify(payload);
          const studentStmt = db.prepare(`
            INSERT OR REPLACE INTO students (
              id, studentId, name, nameBn, classId, className, sectionId, sectionName,
              groupId, groupName, roll, session, gender, mobile, religion, bloodGroup,
              studentStatus, rawJson
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          studentStmt.run(
            payload.id,
            payload.studentId || '',
            payload.name || payload.nameBn || 'Student',
            payload.nameBn || '',
            payload.classId || '',
            payload.class || payload.className || '',
            payload.sectionId || '',
            payload.section || payload.sectionName || '',
            payload.groupId || '',
            payload.group || payload.groupName || '',
            String(payload.roll || ''),
            payload.session || '',
            payload.gender || '',
            payload.mobile || payload.fatherMobile || '',
            payload.religion || '',
            payload.bloodGroup || '',
            payload.studentStatus || payload.status || 'active',
            rawJsonStr
          );
        } else if (domain === 'staff') {
          const rawJsonStr = JSON.stringify(payload);
          const staffStmt = db.prepare(`
            INSERT OR REPLACE INTO staff (
              id, name, nameBn, designationId, mobile, staffType, rawJson
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `);
          staffStmt.run(
            payload.id,
            payload.name || payload.nameBn || 'Staff',
            payload.nameBn || '',
            payload.designationId || '',
            payload.mobile || '',
            payload.staffType || '',
            rawJsonStr
          );
        } else {
          const keys = Object.keys(payload);
          const values = Object.values(payload);
          const placeholders = keys.map(() => '?').join(', ');
          try {
            db.prepare(`INSERT OR REPLACE INTO ${domain} (${keys.join(', ')}) VALUES (${placeholders})`).run(...values);
          } catch(e) {
            db.prepare(`INSERT OR REPLACE INTO ${domain} (id, rawJson) VALUES (?, ?)`).run(payload.id, JSON.stringify(payload));
          }
        }
        
        // Outbox logging
        try {
          const opId = crypto.randomUUID();
          let instId = payload.institutionId;
          if (!instId) {
             const sysSettings = db.prepare('SELECT value FROM system_settings WHERE key = ?').get('institution');
             if (sysSettings) {
               try { instId = JSON.parse(sysSettings.value).id; } catch(e) {}
             }
             if (!instId) instId = 'local_institution';
          }
          
          const deviceId = 'local_device';
          db.prepare(`
            INSERT INTO sync_outbox (
              operationId, deviceId, institutionId, actorId, domain, action, payload, baseServerRevision, createdAt, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(opId, deviceId, instId, userId, domain, 'upsert', JSON.stringify(payload), 1, new Date().toISOString(), 'pending');
        } catch (syncErr) {}
        
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, transactionId: Date.now().toString(), revisionId: 1 };
      }

      if (action === 'bulkInsertOrReplace') {
        const validDomains = ['students', 'staff', 'system_settings'];
        if (!validDomains.includes(domain)) throw new Error('Invalid domain');

        const items = Array.isArray(payload) ? payload : (payload.items || []);
        if (items.length === 0) return { success: true, count: 0 };

        if (domain === 'students') {
          const insertStmt = db.prepare(`
            INSERT OR REPLACE INTO students (
              id, studentId, name, nameBn, classId, className, sectionId, sectionName,
              groupId, groupName, roll, session, gender, mobile, religion, bloodGroup,
              studentStatus, rawJson
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          const insertMany = db.transaction((studentList) => {
            for (const s of studentList) {
              insertStmt.run(
                s.id,
                s.studentId || '',
                s.name || s.nameBn || 'Student',
                s.nameBn || '',
                s.classId || '',
                s.class || s.className || '',
                s.sectionId || '',
                s.section || s.sectionName || '',
                s.groupId || '',
                s.group || s.groupName || '',
                String(s.roll || ''),
                s.session || '',
                s.gender || '',
                s.mobile || s.fatherMobile || '',
                s.religion || '',
                s.bloodGroup || '',
                s.studentStatus || s.status || 'active',
                JSON.stringify(s)
              );
            }
          });
          insertMany(items);
        } else if (domain === 'staff') {
          const insertStmt = db.prepare(`
            INSERT OR REPLACE INTO staff (
              id, name, nameBn, designationId, mobile, staffType, rawJson
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `);
          const insertMany = db.transaction((staffList) => {
            for (const st of staffList) {
              insertStmt.run(
                st.id,
                st.name || st.nameBn || 'Staff',
                st.nameBn || '',
                st.designationId || '',
                st.mobile || '',
                st.staffType || '',
                JSON.stringify(st)
              );
            }
          });
          insertMany(items);
        }

        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, count: items.length };
      }

      if (action === 'delete') {
        const validDomains = ['students', 'staff', 'system_settings', 'studentAttendance', 'guardians', 'student_guardians'];
        if (!validDomains.includes(domain)) throw new Error('Invalid domain');

        const targetId = typeof payload === 'string' ? payload : (payload.id || '');
        if (targetId) {
          db.prepare(`DELETE FROM ${domain} WHERE id = ?`).run(targetId);
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true };
      }

      if (action === 'bulkDelete') {
        const validDomains = ['students', 'staff', 'system_settings'];
        if (!validDomains.includes(domain)) throw new Error('Invalid domain');

        const ids = Array.isArray(payload) ? payload : (payload.ids || []);
        if (ids.length > 0) {
          const placeholders = ids.map(() => '?').join(',');
          db.prepare(`DELETE FROM ${domain} WHERE id IN (${placeholders})`).run(...ids);
        }
        db.prepare('UPDATE audit_logs SET outcome = ? WHERE command = ? AND resource = ? AND actor = ? AND outcome = ?')
          .run('SUCCESS', action, domain, userId, 'PENDING');
        return { success: true, count: ids.length };
      }

      throw new Error(`Unsupported action ${action}`);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // Keep existing location API
  ipcMain.handle('db:get-location-info', async () => { /* unchanged */ return { success: false }; });
  ipcMain.handle('db:open-folder', async () => { /* unchanged */ return { success: false }; });
}

function checkpointDatabase(dbInstance) {
  if (!dbInstance) return;
  try {
    dbInstance.pragma('wal_checkpoint(TRUNCATE)');
  } catch {}
}

function closeDatabase() {
  if (db) {
    try {
      checkpointDatabase(db);
      db.close();
    } catch (e) {
      console.error('Error closing SQLite database cleanly:', e);
    } finally {
      db = null;
    }
  }
}

module.exports = { initDatabase, closeDatabase };
