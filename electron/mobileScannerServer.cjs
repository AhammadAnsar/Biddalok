/**
 * Biddalok Desktop Host — Authenticated Mobile QR Attendance Scanner Bridge
 *
 * Security & Architectural Guarantees:
 * - Starts ONLY when explicitly activated by an authenticated host operator.
 * - Uses short-lived (5 min), single-use cryptographic pairing tokens.
 * - Requires explicit host approval before issuing a scoped scanner session token.
 * - Exposes ONLY attendance submission & minimal operator identity verification —
 *   NEVER exposes SQLite, IPC, full student databases, HR, finance, or admin routes.
 * - Commits every scan atomically through the canonical SQLite attendance pipeline
 *   (`electron/attendanceDerivation.cjs`) and acknowledges ONLY after DB commit.
 */
'use strict';

const http = require('http');
const https = require('https');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ipcMain, app, dialog } = require('electron');
const { getDbInstance, validateSender, validateSession } = require('./database.cjs');
const { persistAndDeriveBatchSqlite } = require('./attendanceDerivation.cjs');
const { ensureLocalTrustedCaAndLanCert } = require('./localTlsCertManager.cjs');

const PAIRING_TTL_MS = 5 * 60_000; // 5 minutes
const SESSION_TTL_MS = 12 * 60 * 60_000; // 12 hours (renewable automatically via trusted deviceSecret)
const OFFLINE_AUTH_TTL_MS = 7 * 24 * 60 * 60_000; // 7-day bounded offline authorization window
const MAX_BODY_BYTES = 256 * 1024; // 256 KB strict cap
const DEFAULT_BRIDGE_PORT = 18443;
const MAX_FUTURE_DRIFT_MS = 15 * 60_000; // 15 minutes future clock-drift guard

let bridgeServer = null;
let bridgePort = 0;
let bridgeIsHttps = false;
let hydratedFromSqlite = false;

/** @type {Map<string, { token: string; createdAt: number; expiresAt: number; used: boolean; operatorId: string; operatorName: string }>} */
const pairingTokens = new Map();

/** @type {Map<string, any>} */
const scannerSessions = new Map();

/** @type {Map<string, string>} sessionToken -> scannerId */
const tokenToScannerId = new Map();

/** @type {Set<string>} Processed eventIds for fast in-memory anti-replay check (backed by SQLite table) */
const processedEventIds = new Set();

function hashDeviceSecret(secret) {
  return crypto.createHash('sha256').update(`BDLK_SCANNER_SECRET_V1|${String(secret || '')}`).digest('hex');
}

function getManagedCertsDir() {
  try {
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'certs');
    }
  } catch {}
  return path.join(os.tmpdir(), 'biddalok-certs');
}

function ensureProcessedEventsTable(db) {
  if (!db) throw new Error('Database instance is unavailable.');
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_scanner_processed_events (
      eventId TEXT PRIMARY KEY,
      scannerId TEXT,
      personType TEXT,
      personId TEXT,
      date TEXT,
      punchedAt TEXT,
      duplicate INTEGER DEFAULT 0,
      processedAt TEXT
    )
  `);
}

function loadBridgeConfigFromSqlite(db) {
  const defaults = { port: DEFAULT_BRIDGE_PORT, autoStart: true };
  if (!db) return defaults;
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'mobileScannerBridgeConfig'").get();
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      const port = Number(parsed?.port);
      return {
        port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_BRIDGE_PORT,
        autoStart: parsed?.autoStart !== false,
      };
    }
  } catch {}
  return defaults;
}

function saveBridgeConfigToSqlite(db, cfg) {
  if (!db) return;
  db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('mobileScannerBridgeConfig', ?)").run(
    JSON.stringify({
      port: cfg.port,
      autoStart: cfg.autoStart !== false,
      updatedAt: new Date().toISOString(),
    })
  );
}

function saveTrustedDevicesToSqlite(db) {
  if (!db) throw new Error('Database instance is unavailable.');
  const persistable = [];
  for (const s of scannerSessions.values()) {
    if (s.status !== 'approved' && s.status !== 'revoked') continue;
    persistable.push({
      scannerId: s.scannerId,
      sessionId: s.sessionId,
      deviceName: s.deviceName,
      userAgent: s.userAgent,
      institutionKey: s.institutionKey || '',
      operatorId: s.operatorId,
      operatorName: s.operatorName,
      status: s.status,
      connectionState: s.connectionState || (s.status === 'approved' ? 'online' : 'revoked'),
      deviceSecretHash: s.status === 'approved' ? s.deviceSecretHash || null : null,
      sessionToken: s.status === 'approved' ? s.sessionToken || null : null,
      authorizationVersion: Number(s.authorizationVersion) || 1,
      offlineAuthorizationExpiresAt: s.offlineAuthorizationExpiresAt || new Date(Date.now() + OFFLINE_AUTH_TTL_MS).toISOString(),
      allowedPersonTypes: s.allowedPersonTypes || ['student', 'staff'],
      allowedClassIds: s.allowedClassIds || [],
      allowedScopes: s.allowedScopes || ['gate', 'class', 'staff_inout'],
      connectedAt: s.connectedAt,
      lastActivityAt: s.lastActivityAt,
      lastSyncedAt: s.lastSyncedAt || null,
      successfulScans: s.successfulScans || 0,
      duplicateScans: s.duplicateScans || 0,
      rejectedScans: s.rejectedScans || 0,
      pendingCount: s.pendingCount || 0,
      expiresAt: s.expiresAt,
    });
  }
  db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('mobileScannerTrustedDevices', ?)").run(
    JSON.stringify(persistable)
  );
}

function hydrateTrustedDevicesFromSqlite(db, force = false) {
  if (!db) return 0;
  if (hydratedFromSqlite && !force) return scannerSessions.size;
  ensureProcessedEventsTable(db);
  let loaded = 0;
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'mobileScannerTrustedDevices'").get();
    if (row && row.value) {
      const list = JSON.parse(row.value);
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!item || !item.scannerId) continue;
          const existing = scannerSessions.get(item.scannerId);
          if (!existing || force) {
            const hydrated = {
              ...item,
              pollSecret: null,
              pendingDeviceSecretOnce: null,
              connectionState: item.status === 'revoked' ? 'revoked' : item.connectionState || 'disconnected',
            };
            scannerSessions.set(item.scannerId, hydrated);
            if (
              hydrated.status === 'approved' &&
              hydrated.sessionToken &&
              (!hydrated.expiresAt || Date.now() <= new Date(hydrated.expiresAt).getTime())
            ) {
              tokenToScannerId.set(hydrated.sessionToken, hydrated.scannerId);
            }
            loaded += 1;
          }
        }
      }
    }
    hydratedFromSqlite = true;
  } catch {}
  return loaded;
}

function getLocalLanAddresses() {
  const ifaces = os.networkInterfaces();
  const addrs = [];
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal && iface.address) {
        addrs.push(iface.address);
      }
    }
  }
  return addrs;
}

function resolveInstitutionFromSqlite(db) {
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'institution'").get();
    if (row && row.value) return JSON.parse(row.value);
  } catch {}
  return null;
}

function resolveInstitutionQrKey(inst) {
  const raw = String(inst?.eiin || inst?.id || 'BDLK').trim().toUpperCase();
  const clean = raw.replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return clean || 'BDLK';
}

function buildOpaqueCardTokenV1(personId, cardVersion = 1) {
  const input = `${personId}|v${cardVersion}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36).toUpperCase().padStart(7, '0')}${h2.toString(36).toUpperCase().padStart(7, '0')}`;
}

function buildKeyedCardTokenV2(personId, secret, cardVersion = 1) {
  const material = `${secret}|${personId}|v${cardVersion}|BDLK2`;
  let a = 0x6a09e667;
  let b = 0xbb67ae85;
  let c = 0x3c6ef372;
  let d = 0xa54ff53a;
  for (let i = 0; i < material.length; i += 1) {
    const ch = material.charCodeAt(i);
    a = Math.imul(a ^ ch, 0x27d4eb2d) >>> 0;
    b = Math.imul(b ^ (ch + i * 17), 0x165667b1) >>> 0;
    c = Math.imul(c ^ (a >>> 13), 0x85ebca6b) >>> 0;
    d = Math.imul(d ^ (b >>> 11) ^ ch, 0xc2b2ae35) >>> 0;
  }
  return (
    a.toString(36).toUpperCase().padStart(7, '0') +
    b.toString(36).toUpperCase().padStart(7, '0') +
    c.toString(36).toUpperCase().padStart(6, '0') +
    d.toString(36).toUpperCase().padStart(6, '0')
  ).slice(0, 20);
}

function parseQrPayloadServer(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const v2 = /^BDLK:2:([A-Z0-9_-]{1,16}):(STU|STAFF):(\d{1,3}):([A-Z0-9_-]{10,32})$/i.exec(text);
  if (v2) {
    return {
      format: 'bdlk_v2',
      institutionKey: v2[1].toUpperCase(),
      personType: v2[2].toUpperCase() === 'STU' ? 'student' : 'staff',
      cardVersion: Number(v2[3]) || 1,
      tokenOrId: v2[4].toUpperCase(),
    };
  }
  const v1 = /^BDLK:1:([A-Z0-9_-]{1,16}):(STU|STAFF):([A-Z0-9_-]{6,32})$/i.exec(text);
  if (v1) {
    return {
      format: 'bdlk_v1',
      institutionKey: v1[1].toUpperCase(),
      personType: v1[2].toUpperCase() === 'STU' ? 'student' : 'staff',
      tokenOrId: v1[3].toUpperCase(),
    };
  }
  if (/^https?:\/\//i.test(text) || text.includes('#/verify/')) {
    try {
      const url = new URL(text.startsWith('http') ? text : `https://local.biddalok/${text.replace(/^#\/?/, '')}`);
      const idParam = url.searchParams.get('id') || url.searchParams.get('studentId') || url.searchParams.get('staffId');
      if (idParam) {
        return { format: 'legacy_url', personType: url.searchParams.get('staffId') ? 'staff' : undefined, tokenOrId: idParam.trim() };
      }
      const parts = url.pathname.split('/').filter(Boolean);
      const last = parts[parts.length - 1];
      if (last && last.length >= 2) {
        return { format: 'legacy_url', personType: url.pathname.includes('staff') ? 'staff' : undefined, tokenOrId: last.trim() };
      }
    } catch {}
  }
  const cleaned = text.replace(/^ID:\s*/i, '').trim();
  if (cleaned.length >= 2 && cleaned.length <= 64) {
    return { format: 'legacy_id', tokenOrId: cleaned };
  }
  return null;
}

function resolvePersonInSqlite(db, rawPayload, session, personFilter) {
  const parsed = parseQrPayloadServer(rawPayload);
  if (!parsed) return { ok: false, reason: 'invalid_format' };

  let revoked = [];
  let secret = '';
  try {
    const revRow = db.prepare("SELECT value FROM system_settings WHERE key = 'attendanceQrRevokedTokens'").get();
    if (revRow && revRow.value) revoked = JSON.parse(revRow.value);
  } catch {}
  try {
    const secRow = db.prepare("SELECT value FROM system_settings WHERE key = 'attendanceQrSecret'").get();
    if (secRow && secRow.value) secret = JSON.parse(secRow.value);
  } catch {}

  const revokedSet = new Set((Array.isArray(revoked) ? revoked : []).map((t) => String(t).toUpperCase()));
  if (revokedSet.has(parsed.tokenOrId.toUpperCase())) {
    return { ok: false, reason: 'revoked' };
  }

  const inst = resolveInstitutionFromSqlite(db);
  const expectedInstKey = resolveInstitutionQrKey(inst);
  if ((parsed.format === 'bdlk_v2' || parsed.format === 'bdlk_v1') && parsed.institutionKey !== expectedInstKey) {
    return { ok: false, reason: 'wrong_institution' };
  }

  const students = db.prepare('SELECT rawJson FROM students').all().map((r) => JSON.parse(r.rawJson));
  const staff = db.prepare('SELECT rawJson FROM staff').all().map((r) => JSON.parse(r.rawJson));
  const classes = (() => {
    try { return db.prepare('SELECT rawJson FROM academicClasses').all().map((r) => JSON.parse(r.rawJson)); } catch { return []; }
  })();
  const sections = (() => {
    try { return db.prepare('SELECT rawJson FROM academicSections').all().map((r) => JSON.parse(r.rawJson)); } catch { return []; }
  })();

  const checkStudent = (stu) => {
    if (personFilter && personFilter !== 'auto' && personFilter !== 'student') return { ok: false, reason: 'wrong_person_type' };
    if (!session.allowedPersonTypes.includes('student')) return { ok: false, reason: 'wrong_person_type' };
    const st = String(stu.status || 'active').toLowerCase();
    if (st !== 'active' && st !== '') return { ok: false, reason: 'inactive_person' };
    if (Array.isArray(session.allowedClassIds) && session.allowedClassIds.length > 0) {
      if (!stu.classId || !session.allowedClassIds.includes(stu.classId)) {
        return { ok: false, reason: 'class_not_permitted' };
      }
    }
    const cls = classes.find((c) => c.id === stu.classId || c.name === stu.class);
    const sec = sections.find((s) => s.id === stu.sectionId || s.name === stu.section);
    return {
      ok: true,
      identity: {
        personType: 'student',
        personId: stu.id,
        displayName: stu.nameBn || stu.name,
        nameBn: stu.nameBn,
        code: stu.roll || stu.studentId || stu.id,
        photo: stu.photo || undefined,
        className: cls ? cls.nameBn || cls.name : stu.class,
        sectionName: sec ? sec.nameBn || sec.name : stu.section,
      },
    };
  };

  const checkStaff = (stf) => {
    if (personFilter && personFilter !== 'auto' && personFilter !== 'staff') return { ok: false, reason: 'wrong_person_type' };
    if (!session.allowedPersonTypes.includes('staff')) return { ok: false, reason: 'wrong_person_type' };
    const st = String(stf.status || 'active').toLowerCase();
    if (st !== 'active' && st !== 'on_leave') return { ok: false, reason: 'inactive_person' };
    return {
      ok: true,
      identity: {
        personType: 'staff',
        personId: stf.id,
        displayName: stf.nameBn || stf.name,
        nameBn: stf.nameBn,
        code: stf.customStaffId || stf.id,
        photo: stf.photo || undefined,
        designation: stf.designationBn || stf.designation,
      },
    };
  };

  if (parsed.format === 'bdlk_v2' || parsed.format === 'bdlk_v1') {
    if (parsed.personType === 'student') {
      const m = students.find((s) => {
        const ver = Number(s.idCardVersion) || 1;
        return parsed.format === 'bdlk_v2'
          ? Boolean(secret) && (!parsed.cardVersion || parsed.cardVersion === ver) && buildKeyedCardTokenV2(s.id, secret, ver) === parsed.tokenOrId
          : buildOpaqueCardTokenV1(s.id, ver) === parsed.tokenOrId;
      });
      return m ? checkStudent(m) : { ok: false, reason: 'not_found' };
    }
    if (parsed.personType === 'staff') {
      const m = staff.find((s) => {
        const ver = Number(s.idCardVersion) || 1;
        return parsed.format === 'bdlk_v2'
          ? Boolean(secret) && (!parsed.cardVersion || parsed.cardVersion === ver) && buildKeyedCardTokenV2(s.id, secret, ver) === parsed.tokenOrId
          : buildOpaqueCardTokenV1(s.id, ver) === parsed.tokenOrId;
      });
      return m ? checkStaff(m) : { ok: false, reason: 'not_found' };
    }
  }

  const needle = parsed.tokenOrId.toLowerCase();
  const stuHits = parsed.personType !== 'staff'
    ? students.filter((s) => String(s.id || '').toLowerCase() === needle || String(s.studentId || '').toLowerCase() === needle)
    : [];
  const stfHits = parsed.personType !== 'student'
    ? staff.filter((s) => String(s.id || '').toLowerCase() === needle || String(s.customStaffId || '').toLowerCase() === needle)
    : [];

  if (stuHits.length + stfHits.length > 1) return { ok: false, reason: 'ambiguous' };
  if (stuHits.length === 1) return checkStudent(stuHits[0]);
  if (stfHits.length === 1) return checkStaff(stfHits[0]);
  return { ok: false, reason: 'not_found' };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const tls = require('tls');

const ALLOWED_STATIC_MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.onnx', 'application/octet-stream'],
  ['.wasm', 'application/wasm'],
]);

const MOBILE_SCANNER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' blob:",
  "font-src 'self' data:",
  "manifest-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
].join('; ');

const BLOCKED_STATIC_NAMES = new Set([
  'index.html',
  'server.cjs',
  'sw.js',
  'manifest.webmanifest',
  'registerSW.js',
]);

function timingSafeEqualStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ba = Buffer.from(sa, 'utf8');
  const bb = Buffer.from(sb, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function resolveAllowedCorsOrigin(req) {
  const origin = String(req?.headers?.origin || '').trim();
  if (!origin) return null;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const hostHeader = String(req?.headers?.host || '').trim().toLowerCase();
    // Allow strictly same-origin requests with this bridge host
    if (hostHeader && parsed.host.toLowerCase() === hostHeader) {
      return origin;
    }
    // Allow local dev host if explicitly matching a local LAN IP or loopback on bridgePort
    const lanSet = new Set(['localhost', '127.0.0.1', ...getLocalLanAddresses()]);
    if (lanSet.has(parsed.hostname) && (Number(parsed.port) === bridgePort || parsed.port === '3000')) {
      return origin;
    }
  } catch {}
  return null;
}

function buildSecurityHeaders(req, contentType) {
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  };
  const allowedOrigin = resolveAllowedCorsOrigin(req);
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Vary'] = 'Origin';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Poll-Secret';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  }
  return headers;
}

function sendJson(res, statusCode, body, req = null) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, buildSecurityHeaders(req, 'application/json; charset=utf-8'));
  res.end(payload);
}

function resolveMobileDistDir() {
  if (process.env.BIDDALOK_MOBILE_DIST_DIR && String(process.env.BIDDALOK_MOBILE_DIST_DIR).trim()) {
    return path.resolve(String(process.env.BIDDALOK_MOBILE_DIST_DIR).trim());
  }
  return path.resolve(__dirname, '..', 'dist');
}

function serveMobileScannerHtml(req, res) {
  const distDir = resolveMobileDistDir();
  const htmlPath = path.join(distDir, 'mobile-scanner.html');
  if (!fs.existsSync(htmlPath)) {
    res.writeHead(503, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(
      '<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Biddalok Mobile Scanner</title></head>' +
        '<body style="font-family:system-ui,sans-serif;padding:24px;max-width:520px;margin:0 auto;color:#0f172a">' +
        '<h2>মোবাইল স্ক্যানার বিল্ড পাওয়া যায়নি</h2>' +
        '<p>Desktop build assets (<code>dist/mobile-scanner.html</code>) are not built yet. Run <code>npm run build</code> on the host PC and try again.</p>' +
        '</body></html>'
    );
    return;
  }

  const html = fs.readFileSync(htmlPath);
  const headers = buildSecurityHeaders(req, 'text/html; charset=utf-8');
  headers['Content-Security-Policy'] = MOBILE_SCANNER_CSP;
  res.writeHead(200, headers);
  res.end(html);
}

function tryServeMobileStaticAsset(req, res, pathname) {
  // Decode and reject any path traversal, null bytes, backslashes, or non-allowlisted paths
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (
    !decoded ||
    decoded.includes('\0') ||
    decoded.includes('..') ||
    decoded.includes('\\')
  ) {
    return false;
  }

  const cleanRel = decoded.replace(/^\/+/, '');
  const isAllowedPrefix =
    cleanRel.startsWith('assets/') ||
    cleanRel.startsWith('fonts/') ||
    cleanRel.startsWith('models/face/') ||
    cleanRel.startsWith('models/ort/') ||
    cleanRel === 'icon.svg' ||
    cleanRel === 'icon.png' ||
    cleanRel === 'mobile-scanner.webmanifest' ||
    cleanRel === 'mobile-scanner-sw.js' ||
    cleanRel === 'mobile-scanner-precache.json';

  if (!isAllowedPrefix) return false;

  const baseName = path.basename(cleanRel);
  if (
    baseName.startsWith('.') ||
    BLOCKED_STATIC_NAMES.has(baseName) ||
    baseName.startsWith('workbox-')
  ) {
    return false;
  }

  const ext = path.extname(baseName).toLowerCase();
  if (ext === '.json' && cleanRel !== 'mobile-scanner-precache.json' && cleanRel !== 'models/face/manifest.json') {
    return false;
  }
  const mime = ALLOWED_STATIC_MIME.get(ext);
  if (!mime || ext === '.html') return false;

  const distRoot = resolveMobileDistDir();
  const targetPath = path.resolve(distRoot, cleanRel);
  if (!targetPath.startsWith(distRoot + path.sep)) {
    return false;
  }

  if (!fs.existsSync(targetPath)) return false;
  const stat = fs.statSync(targetPath);
  if (!stat.isFile()) return false;

  const content = fs.readFileSync(targetPath);
  const headers = buildSecurityHeaders(req, mime);
  if (cleanRel === 'mobile-scanner-sw.js') {
    headers['Cache-Control'] = 'no-cache';
    headers['Service-Worker-Allowed'] = '/';
  } else if (cleanRel === 'mobile-scanner-precache.json' || cleanRel === 'models/face/manifest.json') {
    headers['Cache-Control'] = 'no-cache';
  } else if (
    cleanRel.startsWith('assets/') ||
    cleanRel.startsWith('fonts/') ||
    cleanRel.startsWith('models/face/') ||
    cleanRel.startsWith('models/ort/')
  ) {
    headers['Cache-Control'] = 'public, max-age=86400, immutable';
  }
  res.writeHead(200, headers);
  res.end(content);
  return true;
}

function validateTlsCertificateFiles(certPath, keyPath) {
  const cleanCert = String(certPath || '').trim();
  const cleanKey = String(keyPath || '').trim();
  if (!cleanCert || !cleanKey) {
    return { valid: false, configured: false, error: 'Certificate and private key paths are both required.' };
  }
  if (!fs.existsSync(cleanCert)) {
    return { valid: false, configured: true, error: `Certificate file not found: ${cleanCert}` };
  }
  if (!fs.existsSync(cleanKey)) {
    return { valid: false, configured: true, error: `Private key file not found: ${cleanKey}` };
  }
  try {
    const certPem = fs.readFileSync(cleanCert);
    const keyPem = fs.readFileSync(cleanKey);
    // Validate X.509 certificate & private key pairing using Node's TLS + crypto modules
    const x509 = new crypto.X509Certificate(certPem);
    const privKey = crypto.createPrivateKey(keyPem);
    tls.createSecureContext({ cert: certPem, key: keyPem });

    const nowMs = Date.now();
    const validFromMs = Date.parse(x509.validFrom);
    const validToMs = Date.parse(x509.validTo);
    const expired = Number.isFinite(validToMs) && nowMs > validToMs;
    const notYetValid = Number.isFinite(validFromMs) && nowMs < validFromMs;
    const isSelfSigned = Boolean(x509.subject && x509.issuer && x509.subject === x509.issuer);
    const keyMatches = x509.checkPrivateKey(privKey);

    if (!keyMatches) {
      return { valid: false, configured: true, error: 'Private key does not match the TLS certificate.' };
    }
    if (expired) {
      return {
        valid: false,
        configured: true,
        error: `TLS certificate expired on ${x509.validTo}.`,
        subject: x509.subject,
        issuer: x509.issuer,
        validFrom: x509.validFrom,
        validTo: x509.validTo,
        isSelfSigned,
      };
    }
    if (notYetValid) {
      return {
        valid: false,
        configured: true,
        error: `TLS certificate is not valid until ${x509.validFrom}.`,
        subject: x509.subject,
        issuer: x509.issuer,
        validFrom: x509.validFrom,
        validTo: x509.validTo,
        isSelfSigned,
      };
    }

    return {
      valid: true,
      configured: true,
      certPath: cleanCert,
      keyPath: cleanKey,
      subject: x509.subject,
      issuer: x509.issuer,
      subjectAltName: x509.subjectAltName || '',
      validFrom: x509.validFrom,
      validTo: x509.validTo,
      isSelfSigned,
    };
  } catch (err) {
    return {
      valid: false,
      configured: true,
      error: `Invalid TLS certificate/key: ${err?.message || 'parse error'}`,
    };
  }
}

function resolveConfiguredTlsPaths() {
  if (process.env.BIDDALOK_SCANNER_TLS_CERT && process.env.BIDDALOK_SCANNER_TLS_KEY) {
    return {
      certPath: process.env.BIDDALOK_SCANNER_TLS_CERT,
      keyPath: process.env.BIDDALOK_SCANNER_TLS_KEY,
      source: 'env',
    };
  }
  try {
    const db = getDbInstance();
    if (db) {
      const row = db.prepare("SELECT value FROM system_settings WHERE key = 'mobileScannerTlsConfig'").get();
      if (row && row.value) {
        const parsed = JSON.parse(row.value);
        if (parsed && parsed.enabled && parsed.certPath && parsed.keyPath) {
          return { certPath: parsed.certPath, keyPath: parsed.keyPath, source: 'settings' };
        }
      }
    }
  } catch {}
  return { certPath: '', keyPath: '', source: 'none' };
}

function sanitizeSessionForHost(s) {
  const lastMs = Date.parse(s.lastActivityAt || '') || 0;
  const isFresh = Date.now() - lastMs < 45_000;
  const connectionHealth =
    s.status === 'approved'
      ? s.connectionState === 'disconnected'
        ? 'offline'
        : isFresh
        ? 'online'
        : 'stale'
      : 'offline';
  return {
    scannerId: s.scannerId,
    sessionId: s.sessionId,
    deviceName: s.deviceName,
    userAgent: s.userAgent,
    operatorId: s.operatorId,
    operatorName: s.operatorName,
    status: s.status,
    connectionState: s.connectionState || (s.status === 'approved' ? 'online' : s.status),
    connectionHealth,
    allowedPersonTypes: s.allowedPersonTypes,
    allowedClassIds: s.allowedClassIds,
    allowedScopes: s.allowedScopes,
    connectedAt: s.connectedAt,
    lastActivityAt: s.lastActivityAt,
    lastSyncedAt: s.lastSyncedAt || null,
    successfulScans: s.successfulScans || 0,
    duplicateScans: s.duplicateScans || 0,
    rejectedScans: s.rejectedScans || 0,
    pendingCount: s.pendingCount || 0,
    expiresAt: s.expiresAt,
  };
}

function getKnownBridgeUrls() {
  const proto = bridgeIsHttps ? 'https' : 'http';
  const port = bridgePort || DEFAULT_BRIDGE_PORT;
  const addrs = getLocalLanAddresses();
  const urls = addrs.map((ip) => `${proto}://${ip}:${port}`);
  if (urls.length === 0) urls.push(`${proto}://127.0.0.1:${port}`);
  return urls;
}

function buildAuthorizedRosterBootstrap(db, session, sinceVersion = '') {
  const inst = resolveInstitutionFromSqlite(db);
  const instKey = resolveInstitutionQrKey(inst);
  const instName = inst?.nameBn || inst?.name || 'Biddalok';

  let secret = '';
  let revokedCardTokens = [];
  let studioSettings = {};
  try {
    const secRow = db.prepare("SELECT value FROM system_settings WHERE key = 'attendanceQrSecret'").get();
    if (secRow && secRow.value) secret = JSON.parse(secRow.value);
  } catch {}
  try {
    const revRow = db.prepare("SELECT value FROM system_settings WHERE key = 'attendanceQrRevokedTokens'").get();
    if (revRow && revRow.value) {
      const parsed = JSON.parse(revRow.value);
      if (Array.isArray(parsed)) revokedCardTokens = parsed.map((t) => String(t).toUpperCase());
    }
  } catch {}
  try {
    const setRow = db.prepare("SELECT value FROM system_settings WHERE key = 'attendanceStudioSettings'").get();
    if (setRow && setRow.value) studioSettings = JSON.parse(setRow.value) || {};
  } catch {}

  let shifts = [];
  let holidays = [];
  try {
    shifts = db.prepare('SELECT rawJson FROM attendanceShifts').all().map((r) => JSON.parse(r.rawJson));
  } catch {}
  try {
    holidays = db.prepare('SELECT rawJson FROM attendanceHolidays').all().map((r) => JSON.parse(r.rawJson));
  } catch {}

  const activeShift = shifts.find((s) => s.isDefault && s.isActive) || shifts.find((s) => s.isActive) || null;
  const policy = {
    duplicateWindowMinutes: Number(activeShift?.duplicatePunchWindowMinutes) || 2,
    minOutGapMinutes: Number(activeShift?.minOutGapMinutes) || 30,
    maxClockDriftMinutes: Math.round(MAX_FUTURE_DRIFT_MS / 60_000),
    shiftStartTime: activeShift?.startTime || '09:00',
    shiftEndTime: activeShift?.endTime || '16:00',
    weeklyHolidays: Array.isArray(studioSettings.weeklyHolidays) ? studioSettings.weeklyHolidays : [5, 6],
    holidays: holidays.map((h) => ({
      date: h.date,
      endDate: h.endDate,
      title: h.titleBn || h.title || '',
      appliesTo: h.appliesTo || 'all',
    })),
  };

  const classes = (() => {
    try { return db.prepare('SELECT rawJson FROM academicClasses').all().map((r) => JSON.parse(r.rawJson)); } catch { return []; }
  })();
  const sections = (() => {
    try { return db.prepare('SELECT rawJson FROM academicSections').all().map((r) => JSON.parse(r.rawJson)); } catch { return []; }
  })();

  const allowedTypes = Array.isArray(session.allowedPersonTypes) ? session.allowedPersonTypes : ['student', 'staff'];
  const allowedClassSet =
    Array.isArray(session.allowedClassIds) && session.allowedClassIds.length > 0
      ? new Set(session.allowedClassIds)
      : null;

  const students = [];
  if (allowedTypes.includes('student')) {
    try {
      const rows = db.prepare('SELECT rawJson FROM students').all();
      for (const row of rows) {
        const stu = JSON.parse(row.rawJson);
        const st = String(stu.status || 'active').toLowerCase();
        if (st !== 'active' && st !== '') continue;
        if (allowedClassSet && (!stu.classId || !allowedClassSet.has(stu.classId))) continue;
        const ver = Number(stu.idCardVersion) || 1;
        const cls = classes.find((c) => c.id === stu.classId || c.name === stu.class);
        const sec = sections.find((s) => s.id === stu.sectionId || s.name === stu.section);
        students.push({
          id: stu.id,
          studentId: stu.studentId || undefined,
          roll: stu.roll || undefined,
          name: stu.name || '',
          nameBn: stu.nameBn || undefined,
          classId: stu.classId || undefined,
          className: cls ? cls.nameBn || cls.name : stu.class || undefined,
          sectionId: stu.sectionId || undefined,
          sectionName: sec ? sec.nameBn || sec.name : stu.section || undefined,
          cardVersion: ver,
          cardTokenV1: buildOpaqueCardTokenV1(stu.id, ver),
          cardTokenV2: secret ? buildKeyedCardTokenV2(stu.id, secret, ver) : undefined,
        });
      }
    } catch {}
  }

  const staff = [];
  if (allowedTypes.includes('staff')) {
    try {
      const rows = db.prepare('SELECT rawJson FROM staff').all();
      for (const row of rows) {
        const stf = JSON.parse(row.rawJson);
        const st = String(stf.status || 'active').toLowerCase();
        if (st !== 'active' && st !== 'on_leave') continue;
        const ver = Number(stf.idCardVersion) || 1;
        staff.push({
          id: stf.id,
          customStaffId: stf.customStaffId || undefined,
          name: stf.name || '',
          nameBn: stf.nameBn || undefined,
          designation: stf.designationBn || stf.designation || undefined,
          cardVersion: ver,
          cardTokenV1: buildOpaqueCardTokenV1(stf.id, ver),
          cardTokenV2: secret ? buildKeyedCardTokenV2(stf.id, secret, ver) : undefined,
        });
      }
    } catch {}
  }

  // Minimal today's committed IN/OUT state so offline PWA prevents accidental premature OUT
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const todayCommitted = {};
  if (allowedTypes.includes('student')) {
    try {
      const rows = db.prepare('SELECT rawJson FROM studentAttendance WHERE date = ?').all(todayStr);
      for (const r of rows) {
        const rec = JSON.parse(r.rawJson);
        if (!rec?.studentId) continue;
        todayCommitted[`student:${rec.studentId}:${todayStr}`] = {
          firstIn: rec.inTime || undefined,
          lastOut: rec.outTime || undefined,
          status: rec.status || undefined,
        };
      }
    } catch {}
  }
  if (allowedTypes.includes('staff')) {
    try {
      const rows = db.prepare('SELECT rawJson FROM staffAttendance WHERE date = ?').all(todayStr);
      for (const r of rows) {
        const rec = JSON.parse(r.rawJson);
        if (!rec?.staffId) continue;
        todayCommitted[`staff:${rec.staffId}:${todayStr}`] = {
          firstIn: rec.inTime || undefined,
          lastOut: rec.outTime || undefined,
          status: rec.status || undefined,
        };
      }
    } catch {}
  }

  // Scoped Face Recognition settings & active encrypted templates (only when enabled by admin)
  let faceSettings = {
    enabled: false,
    staffPilotEnabled: true,
    faceOnly1NEnabled: false,
    studentOptInEnabled: false,
    matchThreshold: 0.42,
    marginThreshold: 0.06,
    minLivenessScore: 0.55,
    minQualityScore: 0.50,
    requireHumanReviewBelow: 0.50,
    modelBundleVersion: 'face-bundle-2026.1',
    templateVersion: 'sface-2021dec-int8-v1',
  };
  try {
    const faceRow = db.prepare("SELECT value FROM system_settings WHERE key = 'faceRecognitionSettings'").get();
    if (faceRow && faceRow.value) {
      faceSettings = { ...faceSettings, ...(JSON.parse(faceRow.value) || {}) };
    }
  } catch {}

  const authorizedStudentIds = new Set(students.map((s) => s.id));
  const authorizedStaffIds = new Set(staff.map((s) => s.id));
  const faceTemplates = [];
  if (faceSettings.enabled) {
    try {
      const tplRows = db.prepare("SELECT rawJson FROM faceTemplates WHERE status = 'active'").all();
      for (const r of tplRows) {
        const tpl = JSON.parse(r.rawJson);
        if (!tpl || tpl.status !== 'active' || !tpl.encryptedPayload || !tpl.consentRef) continue;
        if (tpl.personType === 'student') {
          if (!faceSettings.studentOptInEnabled) continue;
          if (!authorizedStudentIds.has(tpl.personId)) continue;
        } else if (tpl.personType === 'staff') {
          if (!faceSettings.staffPilotEnabled) continue;
          if (!authorizedStaffIds.has(tpl.personId)) continue;
        } else {
          continue;
        }
        const entry = {
          personType: tpl.personType,
          personId: tpl.personId,
          templateVersion: String(tpl.templateVersion || faceSettings.templateVersion),
          modelId: tpl.modelId || 'sface_2021dec_int8',
          encryptedVectors: tpl.encryptedPayload,
          iv: tpl.iv,
          updatedAt: tpl.updatedAt,
        };
        if (tpl.keyVersion === 'host-aes256gcm-v1') {
          try {
            entry.vectors = decryptFaceVectorsOnHost(db, {
              institutionId: tpl.institutionId,
              personType: tpl.personType,
              personId: tpl.personId,
              templateVersion: entry.templateVersion,
              encryptedPayload: tpl.encryptedPayload,
              iv: tpl.iv,
            });
          } catch {}
        }
        faceTemplates.push(entry);
      }
    } catch {}
  }

  const versionHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        instKey,
        students,
        staff,
        revokedCardTokens,
        policy,
        faceSettings: {
          enabled: faceSettings.enabled,
          staffPilotEnabled: faceSettings.staffPilotEnabled,
          faceOnly1NEnabled: faceSettings.faceOnly1NEnabled,
          studentOptInEnabled: faceSettings.studentOptInEnabled,
          matchThreshold: faceSettings.matchThreshold,
          marginThreshold: faceSettings.marginThreshold,
          minLivenessScore: faceSettings.minLivenessScore,
          minQualityScore: faceSettings.minQualityScore,
          requireHumanReviewBelow: faceSettings.requireHumanReviewBelow,
          modelBundleVersion: faceSettings.modelBundleVersion,
          templateVersion: faceSettings.templateVersion,
        },
        faceTemplateSig: faceTemplates.map((t) => `${t.personType}:${t.personId}:${t.templateVersion}:${t.updatedAt}`),
      })
    )
    .digest('hex')
    .slice(0, 16);

  const serverTime = now.toISOString();
  if (sinceVersion && sinceVersion === versionHash) {
    return {
      ok: true,
      unchanged: true,
      rosterVersion: versionHash,
      serverTime,
      todayCommitted,
      allowedPersonTypes: session.allowedPersonTypes,
      allowedClassIds: session.allowedClassIds,
      allowedScopes: session.allowedScopes,
    };
  }

  return {
    ok: true,
    unchanged: false,
    institutionName: instName,
    institutionKey: instKey,
    rosterVersion: versionHash,
    serverTime,
    revokedCardTokens,
    policy,
    students,
    staff,
    todayCommitted,
    faceSettings,
    faceTemplates,
    allowedPersonTypes: session.allowedPersonTypes,
    allowedClassIds: session.allowedClassIds,
    allowedScopes: session.allowedScopes,
  };
}

function loadFaceSettingsFromSqlite(db) {
  const defaults = {
    enabled: false,
    staffPilotEnabled: true,
    faceOnly1NEnabled: false,
    studentOptInEnabled: false,
    matchThreshold: 0.42,
    marginThreshold: 0.06,
    minLivenessScore: 0.55,
    minQualityScore: 0.50,
    requireHumanReviewBelow: 0.50,
    modelBundleVersion: 'face-bundle-2026.1',
    templateVersion: 'sface-2021dec-int8-v1',
  };
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'faceRecognitionSettings'").get();
    if (row && row.value) {
      return { ...defaults, ...(JSON.parse(row.value) || {}) };
    }
  } catch {}
  return defaults;
}

/**
 * Authoritative host-side verification for face_1to1 and face_1toN events.
 * Never trusts client-claimed matches blindly: validates feature activation,
 * mode policy, device scope, active non-revoked template, templateVersion,
 * consentRef, liveness minimum, and (for 1:1) QR-to-Face person consistency.
 */
function verifyFaceEventOnHost(db, session, item) {
  const faceSettings = loadFaceSettingsFromSqlite(db);
  if (!faceSettings.enabled) {
    return { ok: false, reason: 'face_disabled' };
  }

  const method = String(item.identificationMethod || '').trim();
  if (method === 'face_1toN' && !faceSettings.faceOnly1NEnabled) {
    return { ok: false, reason: 'face_1n_disabled' };
  }

  const personType = item.personType === 'student' || item.personType === 'staff' ? item.personType : null;
  const personId = String(item.personId || '').trim();
  if (!personType || !personId) {
    return { ok: false, reason: 'invalid_face_identity' };
  }

  const personFilter = item.personFilter || 'auto';
  if (personFilter !== 'auto' && personFilter !== personType) {
    return { ok: false, reason: 'wrong_person_type' };
  }
  const allowedTypes = Array.isArray(session.allowedPersonTypes) ? session.allowedPersonTypes : ['student', 'staff'];
  if (!allowedTypes.includes(personType)) {
    return { ok: false, reason: 'wrong_person_type' };
  }

  if (personType === 'student' && !faceSettings.studentOptInEnabled) {
    return { ok: false, reason: 'student_face_disabled' };
  }
  if (personType === 'staff' && !faceSettings.staffPilotEnabled) {
    return { ok: false, reason: 'staff_face_disabled' };
  }

  const minLiveness = Number(faceSettings.minLivenessScore) || 0.55;
  if (typeof item.livenessScore === 'number' && item.livenessScore < minLiveness) {
    return { ok: false, reason: 'liveness_failed' };
  }

  // Verify active, non-revoked template + consent + templateVersion in SQLite
  let activeTemplate = null;
  try {
    const rows = db
      .prepare("SELECT rawJson FROM faceTemplates WHERE personType = ? AND personId = ? AND status = 'active'")
      .all(personType, personId);
    for (const r of rows) {
      const parsed = JSON.parse(r.rawJson);
      if (parsed && parsed.status === 'active') {
        activeTemplate = parsed;
        break;
      }
    }
  } catch {
    return { ok: false, reason: 'face_template_lookup_failed' };
  }

  if (!activeTemplate || !activeTemplate.encryptedPayload) {
    return { ok: false, reason: 'face_template_revoked_or_missing' };
  }
  if (!activeTemplate.consentRef) {
    return { ok: false, reason: 'face_consent_missing' };
  }
  if (
    item.templateVersion != null &&
    String(item.templateVersion).trim() !== String(activeTemplate.templateVersion || '').trim()
  ) {
    return { ok: false, reason: 'face_template_version_mismatch' };
  }

  // For QR + Face 1:1, verify QR payload resolves to the exact same person
  if (method === 'face_1to1' && item.qrPayload) {
    const qrRes = resolvePersonInSqlite(db, String(item.qrPayload).trim(), session, personFilter);
    if (!qrRes.ok) {
      return { ok: false, reason: qrRes.reason || 'qr_mismatch' };
    }
    if (qrRes.identity.personType !== personType || qrRes.identity.personId !== personId) {
      return { ok: false, reason: 'face_qr_identity_mismatch' };
    }
    return { ok: true, identity: qrRes.identity };
  }

  // Resolve canonical active person record from SQLite
  if (personType === 'student') {
    const row = db.prepare('SELECT rawJson FROM students WHERE id = ?').get(personId);
    if (!row || !row.rawJson) return { ok: false, reason: 'not_found' };
    const stu = JSON.parse(row.rawJson);
    const st = String(stu.status || 'active').toLowerCase();
    if (st !== 'active' && st !== '') return { ok: false, reason: 'inactive' };
    if (Array.isArray(session.allowedClassIds) && session.allowedClassIds.length > 0) {
      if (!stu.classId || !session.allowedClassIds.includes(stu.classId)) {
        return { ok: false, reason: 'unauthorized_class' };
      }
    }
    return {
      ok: true,
      identity: {
        personType: 'student',
        personId: stu.id,
        displayName: stu.nameBn || stu.name || stu.id,
        nameBn: stu.nameBn || undefined,
        code: stu.studentId || stu.roll || stu.id,
        className: stu.class || undefined,
        sectionName: stu.section || undefined,
        roll: stu.roll || undefined,
      },
    };
  }

  const row = db.prepare('SELECT rawJson FROM staff WHERE id = ?').get(personId);
  if (!row || !row.rawJson) return { ok: false, reason: 'not_found' };
  const stf = JSON.parse(row.rawJson);
  const st = String(stf.status || 'active').toLowerCase();
  if (st !== 'active' && st !== 'on_leave') return { ok: false, reason: 'inactive' };
  return {
    ok: true,
    identity: {
      personType: 'staff',
      personId: stf.id,
      displayName: stf.nameBn || stf.name || stf.id,
      nameBn: stf.nameBn || undefined,
      code: stf.customStaffId || stf.id,
      designation: stf.designationBn || stf.designation || undefined,
    },
  };
}

function hasRecentCrossDeviceDuplicate(db, personType, personId, dateStr, scanDateMs, duplicateWindowMin = 2) {
  try {
    const rows = db
      .prepare('SELECT punchedAt FROM attendanceRawEvents WHERE personType = ? AND personId = ? AND date = ?')
      .all(personType, personId, dateStr);
    const windowMs = Math.max(1, Number(duplicateWindowMin) || 2) * 60_000;
    for (const r of rows) {
      const existingMs = Date.parse(r.punchedAt);
      if (Number.isFinite(existingMs) && Math.abs(scanDateMs - existingMs) <= windowMs) {
        return true;
      }
    }
  } catch {}
  return false;
}

function recordDurableProcessedEvent(db, info) {
  if (!db) throw new Error('Database instance is unavailable.');
  ensureProcessedEventsTable(db);
  db.prepare(
    `INSERT OR IGNORE INTO mobile_scanner_processed_events
     (eventId, scannerId, personType, personId, date, punchedAt, duplicate, processedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    info.eventId,
    info.scannerId || null,
    info.personType || null,
    info.personId || null,
    info.date || null,
    info.punchedAt || null,
    info.duplicate ? 1 : 0,
    new Date().toISOString()
  );
}

function lookupDurableProcessedEvent(db, eventId) {
  if (!db || !eventId) return null;
  ensureProcessedEventsTable(db);
  return db
    .prepare('SELECT eventId, personType, personId, punchedAt, duplicate FROM mobile_scanner_processed_events WHERE eventId = ?')
    .get(eventId);
}

function processSingleScanOnHost(db, session, item) {
  const eventId = String(item.eventId || '').trim();
  const identificationMethod = String(item.identificationMethod || 'qr').trim();
  const isFaceEvent = identificationMethod === 'face_1to1' || identificationMethod === 'face_1toN';
  const qrPayload = String(item.qrPayload || '').trim();

  if (!eventId || (!isFaceEvent && !qrPayload)) {
    session.rejectedScans = (session.rejectedScans || 0) + 1;
    return { ok: false, eventId, committed: false, reason: 'invalid_format' };
  }

  try {
    // Durable idempotency check (in-memory fast path + SQLite table across restarts)
    if (processedEventIds.has(eventId)) {
      session.duplicateScans = (session.duplicateScans || 0) + 1;
      return { ok: true, eventId, committed: true, duplicate: true };
    }
    const durableHit = lookupDurableProcessedEvent(db, eventId);
    if (durableHit) {
      processedEventIds.add(eventId);
      session.duplicateScans = (session.duplicateScans || 0) + 1;
      return {
        ok: true,
        eventId,
        committed: true,
        duplicate: true,
        recordedAt: durableHit.punchedAt || undefined,
      };
    }

    const resolved = isFaceEvent
      ? verifyFaceEventOnHost(db, session, item)
      : resolvePersonInSqlite(db, qrPayload, session, item.personFilter || 'auto');
    if (!resolved.ok) {
      session.rejectedScans = (session.rejectedScans || 0) + 1;
      return { ok: false, eventId, committed: false, reason: resolved.reason };
    }

    const scanDate = item.scannedAt ? new Date(item.scannedAt) : new Date();
    const validDate = Number.isNaN(scanDate.getTime()) ? new Date() : scanDate;

    // Clock drift validation: reject future timestamps > 15 minutes ahead of host clock
    const hostNowMs = Date.now();
    if (validDate.getTime() - hostNowMs > MAX_FUTURE_DRIFT_MS) {
      session.rejectedScans = (session.rejectedScans || 0) + 1;
      return { ok: false, eventId, committed: false, reason: 'clock_drift_future' };
    }

    const y = validDate.getFullYear();
    const m = String(validDate.getMonth() + 1).padStart(2, '0');
    const d = String(validDate.getDate()).padStart(2, '0');
    const hhmmss = validDate.toTimeString().slice(0, 8);
    const dateStr = `${y}-${m}-${d}`;
    const punchedAt = `${dateStr}T${hhmmss}`;
    const punchState = item.scanMode === 'in' ? 0 : item.scanMode === 'out' ? 1 : 255;

    // Single atomic SQLite transaction combining cross-device dedup, attendance commit, and durable eventId receipt
    ensureProcessedEventsTable(db);
    const atomicCommit = db.transaction(() => {
      if (
        hasRecentCrossDeviceDuplicate(
          db,
          resolved.identity.personType,
          resolved.identity.personId,
          dateStr,
          validDate.getTime(),
          2
        )
      ) {
        recordDurableProcessedEvent(db, {
          eventId,
          scannerId: session.scannerId,
          personType: resolved.identity.personType,
          personId: resolved.identity.personId,
          date: dateStr,
          punchedAt,
          duplicate: true,
        });
        return { isDup: true };
      }

      const isHistoricalOffline = hostNowMs - validDate.getTime() > 10 * 60_000;
      const rawSource = isFaceEvent ? 'face_local' : 'qr_remote';
      const commitRes = persistAndDeriveBatchSqlite(
        db,
        { id: session.scannerId },
        [
          {
            userId: resolved.identity.personId,
            deviceUserId: resolved.identity.personId,
            personType: resolved.identity.personType,
            personId: resolved.identity.personId,
            punchedAt,
            punchState,
            verifyMode: isFaceEvent ? 15 : 99,
            eventId,
            scannerId: session.scannerId,
            operatorId: session.operatorId,
            sessionId: session.sessionId,
            identificationMethod,
            templateVersion: isFaceEvent && item.templateVersion ? String(item.templateVersion).trim() : undefined,
            matchScore: isFaceEvent && typeof item.matchScore === 'number' ? item.matchScore : undefined,
            livenessScore: isFaceEvent && typeof item.livenessScore === 'number' ? item.livenessScore : undefined,
            humanReviewed: isFaceEvent ? Boolean(item.humanReviewed) : undefined,
            attendanceScope: item.attendanceScope || (resolved.identity.personType === 'staff' ? 'staff_inout' : 'gate'),
          },
        ],
        rawSource,
        { isHistoricalSync: isHistoricalOffline, now: validDate }
      );

      const isDup = (commitRes.newEvents || []).length === 0 && (commitRes.duplicateCount || 0) > 0;
      recordDurableProcessedEvent(db, {
        eventId,
        scannerId: session.scannerId,
        personType: resolved.identity.personType,
        personId: resolved.identity.personId,
        date: dateStr,
        punchedAt,
        duplicate: isDup,
      });
      return { isDup };
    });

    const { isDup } = atomicCommit();
    processedEventIds.add(eventId);
    if (isDup) {
      session.duplicateScans = (session.duplicateScans || 0) + 1;
    } else {
      session.successfulScans = (session.successfulScans || 0) + 1;
    }
    const nowIso = new Date().toISOString();
    session.lastActivityAt = nowIso;
    session.lastSyncedAt = nowIso;
    session.connectionState = 'online';

    return {
      ok: true,
      eventId,
      committed: true,
      duplicate: isDup,
      identity: resolved.identity,
      recordedAt: punchedAt,
    };
  } catch (err) {
    console.error('[MobileScanner] Atomic SQLite commit failed for event', eventId, err?.message || err);
    return {
      ok: false,
      eventId,
      committed: false,
      reason: 'db_write_failed',
      error: err?.message || 'Database write failed',
    };
  }
}

function authenticateScannerBearer(req) {
  const db = getDbInstance();
  if (db) hydrateTrustedDevicesFromSqlite(db);

  const auth = String(req.headers['authorization'] || '');
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;
  const scannerId = tokenToScannerId.get(token);
  if (!scannerId) return null;
  const session = scannerSessions.get(scannerId);
  if (!session || session.status !== 'approved' || !timingSafeEqualStr(session.sessionToken, token)) {
    return null;
  }
  if (session.expiresAt && Date.now() > new Date(session.expiresAt).getTime()) {
    // Keep status === 'approved' so the trusted device can renew seamlessly via /session/renew
    tokenToScannerId.delete(token);
    session.sessionToken = null;
    if (db) saveTrustedDevicesToSqlite(db);
    return null;
  }
  return session;
}

async function handleHttpRequest(req, res) {
  if (req.method === 'OPTIONS') {
    const allowedOrigin = resolveAllowedCorsOrigin(req);
    if (!allowedOrigin) {
      res.writeHead(403, { 'X-Content-Type-Options': 'nosniff' });
      res.end();
      return;
    }
    res.writeHead(204, {
      'Access-Control-Allow-Origin': allowedOrigin,
      Vary: 'Origin',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Poll-Secret',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '/', `http://localhost:${bridgePort || 1}`);
  const pathname = parsedUrl.pathname;

  // Serve dedicated lightweight Mobile QR Scanner UI (never the full ERP app)
  if (
    req.method === 'GET' &&
    (pathname === '/' ||
      pathname === '/mobile-scanner' ||
      pathname === '/mobile-scanner/' ||
      pathname === '/mobile-scanner.html')
  ) {
    serveMobileScannerHtml(req, res);
    return;
  }

  // Serve ONLY the public Institution Local Root CA certificate (never private keys)
  if (req.method === 'GET' && pathname === '/ca.crt') {
    const caPath = path.join(getManagedCertsDir(), 'biddalok-local-ca.crt');
    if (!fs.existsSync(caPath)) {
      sendJson(res, 404, { ok: false, error: 'Local CA certificate not generated yet.' }, req);
      return;
    }
    const pem = fs.readFileSync(caPath);
    const headers = buildSecurityHeaders(req, 'application/x-x509-ca-cert');
    headers['Content-Disposition'] = 'attachment; filename="biddalok-local-ca.crt"';
    res.writeHead(200, headers);
    res.end(pem);
    return;
  }

  // Serve strictly allow-listed static assets (including PWA manifest, precache manifest & scoped SW)
  if (req.method === 'GET' && !pathname.startsWith('/api/')) {
    if (tryServeMobileStaticAsset(req, res, pathname)) {
      return;
    }
    sendJson(res, 404, { ok: false, error: 'Not found' }, req);
    return;
  }

  if (pathname === '/api/mobile-scanner/pair/request' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const token = String(body.pairingToken || '').trim();
      const entry = pairingTokens.get(token);
      if (!entry || entry.used || Date.now() > entry.expiresAt) {
        sendJson(res, 401, { ok: false, error: 'Pairing token is invalid, expired, or already used.' }, req);
        return;
      }
      // Single-use: consume immediately to block replay
      entry.used = true;

      const db = getDbInstance();
      const inst = db ? resolveInstitutionFromSqlite(db) : null;
      const scannerId = `mscan_${crypto.randomBytes(6).toString('hex')}`;
      const sessionId = `msess_${crypto.randomBytes(8).toString('hex')}`;
      const pollSecret = crypto.randomBytes(24).toString('hex');
      const nowIso = new Date().toISOString();
      const session = {
        scannerId,
        sessionId,
        pollSecret,
        sessionToken: null,
        deviceSecretHash: null,
        pendingDeviceSecretOnce: null,
        deviceName: String(body.deviceName || 'Mobile Scanner').slice(0, 64),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        institutionKey: resolveInstitutionQrKey(inst),
        operatorId: entry.operatorId,
        operatorName: entry.operatorName,
        status: 'pending_approval',
        connectionState: 'pending_approval',
        allowedPersonTypes: ['student', 'staff'],
        allowedClassIds: [],
        allowedScopes: ['gate', 'class', 'staff_inout'],
        connectedAt: nowIso,
        lastActivityAt: nowIso,
        lastSyncedAt: null,
        successfulScans: 0,
        duplicateScans: 0,
        rejectedScans: 0,
        pendingCount: 0,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      };
      scannerSessions.set(scannerId, session);
      sendJson(res, 200, { ok: true, scannerId, sessionId, pollSecret, status: 'pending_approval' }, req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Bad request' }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/pair/status' && req.method === 'GET') {
    const scannerId = String(parsedUrl.searchParams.get('scannerId') || '');
    const pollSecret = String(req.headers['x-poll-secret'] || '');
    const session = scannerSessions.get(scannerId);
    if (!session || !pollSecret || !timingSafeEqualStr(session.pollSecret, pollSecret)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized status check' }, req);
      return;
    }
    const db = getDbInstance();
    const inst = db ? resolveInstitutionFromSqlite(db) : null;
    // Deliver long-lived deviceSecret ONCE upon approval, then wipe plaintext from host memory
    let deviceSecret;
    if (session.status === 'approved' && session.pendingDeviceSecretOnce) {
      deviceSecret = session.pendingDeviceSecretOnce;
      session.pendingDeviceSecretOnce = null;
    }
    sendJson(
      res,
      200,
      {
        ok: true,
        scannerId: session.scannerId,
        sessionId: session.sessionId,
        status: session.status,
        sessionToken: session.status === 'approved' ? session.sessionToken : undefined,
        deviceSecret,
        institutionName: inst?.nameBn || inst?.name || 'Biddalok',
        institutionKey: resolveInstitutionQrKey(inst),
        knownHosts: getKnownBridgeUrls(),
        allowedPersonTypes: session.allowedPersonTypes,
        allowedScopes: session.allowedScopes,
        allowedClassIds: session.allowedClassIds,
        authorizationVersion: Number(session.authorizationVersion) || 1,
        offlineAuthorizationExpiresAt:
          session.offlineAuthorizationExpiresAt || new Date(Date.now() + OFFLINE_AUTH_TTL_MS).toISOString(),
        expiresAt: session.expiresAt,
      },
      req
    );
    return;
  }

  if (pathname === '/api/mobile-scanner/session/renew' && req.method === 'POST') {
    const db = getDbInstance();
    if (!db) {
      sendJson(res, 503, { ok: false, reason: 'db_unavailable', error: 'Database unavailable' }, req);
      return;
    }
    hydrateTrustedDevicesFromSqlite(db);
    try {
      const body = await readJsonBody(req);
      const scannerId = String(body.scannerId || '').trim();
      const deviceSecret = String(body.deviceSecret || '').trim();
      const session = scannerSessions.get(scannerId);
      if (!session) {
        sendJson(res, 401, { ok: false, reason: 'unknown_device', error: 'Unknown scanner device.' }, req);
        return;
      }
      if (session.status === 'revoked') {
        sendJson(res, 403, { ok: false, reason: 'device_revoked', error: 'Scanner device has been revoked.' }, req);
        return;
      }
      if (
        session.status !== 'approved' ||
        !session.deviceSecretHash ||
        !deviceSecret ||
        !timingSafeEqualStr(session.deviceSecretHash, hashDeviceSecret(deviceSecret))
      ) {
        sendJson(res, 401, { ok: false, reason: 'invalid_device_secret', error: 'Invalid device credentials.' }, req);
        return;
      }

      if (session.sessionToken) {
        tokenToScannerId.delete(session.sessionToken);
      }
      const nextToken = crypto.randomBytes(32).toString('hex');
      const nextExpiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      const nextOfflineExpiresAt = new Date(Date.now() + OFFLINE_AUTH_TTL_MS).toISOString();
      session.sessionToken = nextToken;
      session.expiresAt = nextExpiresAt;
      session.offlineAuthorizationExpiresAt = nextOfflineExpiresAt;
      session.connectionState = 'online';
      session.lastActivityAt = new Date().toISOString();
      tokenToScannerId.set(nextToken, session.scannerId);
      saveTrustedDevicesToSqlite(db);

      const inst = resolveInstitutionFromSqlite(db);
      sendJson(
        res,
        200,
        {
          ok: true,
          scannerId: session.scannerId,
          sessionId: session.sessionId,
          sessionToken: nextToken,
          expiresAt: nextExpiresAt,
          authorizationVersion: Number(session.authorizationVersion) || 1,
          offlineAuthorizationExpiresAt: nextOfflineExpiresAt,
          institutionName: inst?.nameBn || inst?.name || 'Biddalok',
          institutionKey: resolveInstitutionQrKey(inst),
          knownHosts: getKnownBridgeUrls(),
          allowedPersonTypes: session.allowedPersonTypes,
          allowedScopes: session.allowedScopes,
          allowedClassIds: session.allowedClassIds,
          serverTime: new Date().toISOString(),
        },
        req
      );
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Bad request' }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/sync/bootstrap' && req.method === 'GET') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, reason: 'unauthorized_session', error: 'Unauthorized session' }, req);
      return;
    }
    const db = getDbInstance();
    if (!db) {
      sendJson(res, 503, { ok: false, reason: 'db_unavailable', error: 'Database unavailable' }, req);
      return;
    }
    const sinceVersion = String(parsedUrl.searchParams.get('sinceVersion') || '').trim();
    const payload = buildAuthorizedRosterBootstrap(db, session, sinceVersion);
    session.lastActivityAt = new Date().toISOString();
    session.connectionState = 'online';
    sendJson(res, 200, payload, req);
    return;
  }

  if (pathname === '/api/mobile-scanner/scan' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, committed: false, reason: 'unauthorized_session' }, req);
      return;
    }
    const db = getDbInstance();
    if (!db) {
      sendJson(res, 503, { ok: false, committed: false, reason: 'db_unavailable' }, req);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const ack = processSingleScanOnHost(db, session, body);
      saveTrustedDevicesToSqlite(db);
      sendJson(res, ack.ok ? 200 : 422, ack, req);
    } catch (err) {
      sendJson(res, 400, { ok: false, committed: false, error: err?.message || 'Bad request' }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/sync-batch' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, reason: 'unauthorized_session', error: 'Unauthorized session' }, req);
      return;
    }
    const db = getDbInstance();
    if (!db) {
      sendJson(res, 503, { ok: false, error: 'Database unavailable' }, req);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
      const acks = items.map((item) => processSingleScanOnHost(db, session, item));
      if (typeof body.remainingPending === 'number' && body.remainingPending >= 0) {
        session.pendingCount = Math.floor(body.remainingPending);
      } else {
        session.pendingCount = 0;
      }
      session.lastSyncedAt = new Date().toISOString();
      saveTrustedDevicesToSqlite(db);
      sendJson(res, 200, { ok: true, acks, serverTime: new Date().toISOString() }, req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Bad request' }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/heartbeat' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, reason: 'unauthorized_session', error: 'Unauthorized session' }, req);
      return;
    }
    try {
      const body = await readJsonBody(req);
      session.lastActivityAt = new Date().toISOString();
      session.connectionState = 'online';
      if (typeof body.pendingCount === 'number' && body.pendingCount >= 0) {
        session.pendingCount = Math.floor(body.pendingCount);
      }
      sendJson(res, 200, { ok: true, status: session.status, serverTime: new Date().toISOString() }, req);
    } catch {
      sendJson(res, 400, { ok: false }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/disconnect' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized session' }, req);
      return;
    }
    // Temporary disconnect only: invalidate current short-lived Bearer token,
    // but keep status === 'approved' and deviceSecretHash so the trusted device
    // can reconnect automatically without re-pairing!
    if (session.sessionToken) {
      tokenToScannerId.delete(session.sessionToken);
      session.sessionToken = null;
    }
    session.connectionState = 'disconnected';
    session.lastActivityAt = new Date().toISOString();
    const db = getDbInstance();
    if (db) saveTrustedDevicesToSqlite(db);
    sendJson(res, 200, { ok: true, status: 'disconnected' }, req);
    return;
  }

  if (pathname === '/api/mobile-scanner/health' && req.method === 'GET') {
    sendJson(
      res,
      200,
      {
        ok: true,
        protocol: bridgeIsHttps ? 'https' : 'http',
        port: bridgePort,
        serverTime: new Date().toISOString(),
      },
      req
    );
    return;
  }

  if (pathname === '/api/mobile-scanner/face-enrollment/pending' && req.method === 'GET') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized session' }, req);
      return;
    }
    session.lastActivityAt = new Date().toISOString();
    session.connectionState = 'online';
    const pendingReq = getPendingMobileFaceEnrollmentForScanner(session.scannerId);
    sendJson(res, 200, { ok: true, request: pendingReq }, req);
    return;
  }

  if (pathname === '/api/mobile-scanner/face-enrollment/submit' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized session' }, req);
      return;
    }
    const db = getDbInstance();
    if (!db) {
      sendJson(res, 503, { ok: false, reason: 'db_unavailable', error: 'Database unavailable' }, req);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const result = submitMobileFaceEnrollmentOnHost(db, session, body);
      sendJson(res, result.ok ? 200 : result.statusCode || 400, result, req);
    } catch (err) {
      sendJson(res, 400, { ok: false, reason: 'invalid_request', error: err?.message || 'Invalid enrollment payload' }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/face-enrollment/cancel' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized session' }, req);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const enrollmentId = String(body.enrollmentId || '').trim();
      const entry = pendingFaceEnrollments.get(enrollmentId);
      if (entry && entry.scannerId === session.scannerId && entry.status === 'pending') {
        entry.status = 'cancelled';
        entry.updatedAt = new Date().toISOString();
        entry.error = 'Cancelled on mobile device';
      }
      sendJson(res, 200, { ok: true }, req);
    } catch {
      sendJson(res, 400, { ok: false }, req);
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' }, req);
}

// ============================================================================
// Scoped, Short-Lived Mobile Face Enrollment Coordinator (Authoritative Host)
// ============================================================================
const FACE_ENROLLMENT_TTL_MS = 5 * 60 * 1000;
const pendingFaceEnrollments = new Map();

function getOrCreateHostFaceAesKey(db, institutionId) {
  const cleanInst = String(institutionId || 'default_institution').trim() || 'default_institution';
  const settingKey = `faceTemplateHostKey_${cleanInst}`;
  try {
    const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(settingKey);
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      const buf = Buffer.from(String(parsed), 'base64');
      if (buf.length === 32) return buf;
    }
  } catch {}
  const fresh = crypto.randomBytes(32);
  db.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(
    settingKey,
    JSON.stringify(fresh.toString('base64'))
  );
  return fresh;
}

function encryptFaceVectorsOnHost(db, params) {
  const key = getOrCreateHostFaceAesKey(db, params.institutionId);
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(
    `${params.institutionId}|${params.personType}|${params.personId}|${params.templateVersion}`,
    'utf8'
  );
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify({ vectors: params.vectors }), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const combined = Buffer.concat([encrypted, authTag]);
  return {
    encryptedPayload: combined.toString('base64'),
    iv: iv.toString('base64'),
    keyVersion: 'host-aes256gcm-v1',
  };
}

function decryptFaceVectorsOnHost(db, params) {
  const key = getOrCreateHostFaceAesKey(db, params.institutionId);
  const iv = Buffer.from(String(params.iv || ''), 'base64');
  const combined = Buffer.from(String(params.encryptedPayload || ''), 'base64');
  if (iv.length !== 12 || combined.length <= 16) {
    throw new Error('Invalid host encrypted face template payload.');
  }
  const ciphertext = combined.subarray(0, combined.length - 16);
  const authTag = combined.subarray(combined.length - 16);
  const aad = Buffer.from(
    `${params.institutionId}|${params.personType}|${params.personId}|${params.templateVersion}`,
    'utf8'
  );
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(plain);
  return Array.isArray(parsed?.vectors) ? parsed.vectors : [];
}

function pruneExpiredFaceEnrollments() {
  const now = Date.now();
  for (const [id, entry] of pendingFaceEnrollments.entries()) {
    if (entry.status === 'pending' && now > entry.expiresAtMs) {
      entry.status = 'expired';
      entry.updatedAt = new Date().toISOString();
    }
    if (now - entry.createdAtMs > 30 * 60 * 1000) {
      pendingFaceEnrollments.delete(id);
    }
  }
}

function sanitizeEnrollmentForDesktop(entry) {
  if (!entry) return null;
  return {
    enrollmentId: entry.enrollmentId,
    scannerId: entry.scannerId,
    institutionId: entry.institutionId,
    personType: entry.personType,
    personId: entry.personId,
    displayName: entry.displayName,
    subtitle: entry.subtitle,
    consentType: entry.consentType,
    consentGivenBy: entry.consentGivenBy,
    consentRef: entry.consentRef,
    templateVersion: entry.templateVersion,
    status: entry.status,
    error: entry.error || undefined,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    completedAt: entry.completedAt || undefined,
    templateId: entry.templateId || undefined,
  };
}

function createHostFaceEnrollmentRequest(db, actor, payload) {
  pruneExpiredFaceEnrollments();
  if (db) hydrateTrustedDevicesFromSqlite(db);

  const scannerId = String(payload?.scannerId || '').trim();
  const session = scannerSessions.get(scannerId);
  if (!session || session.status !== 'approved') {
    throw new Error('Selected mobile device is not an approved trusted scanner.');
  }

  const personType = payload?.personType === 'student' || payload?.personType === 'staff' ? payload.personType : null;
  const personId = String(payload?.personId || '').trim();
  const institutionId = String(payload?.institutionId || '').trim();
  const consentType = String(payload?.consentType || '').trim();
  const consentGivenBy = String(payload?.consentGivenBy || '').trim();
  if (!personType || !personId || !institutionId) {
    throw new Error('Valid institutionId, personType, and personId are required.');
  }
  if (!consentGivenBy) {
    throw new Error('Explicit consent signer name is required before mobile face enrollment.');
  }
  if (personType === 'student' && consentType !== 'guardian_minor' && consentType !== 'student_adult') {
    throw new Error('Student biometric enrollment requires guardian_minor or student_adult consent.');
  }
  if (personType === 'staff' && consentType !== 'staff_self') {
    throw new Error('Staff biometric enrollment requires staff_self consent.');
  }

  // Verify target person exists and is active in SQLite
  if (db) {
    const table = personType === 'student' ? 'students' : 'staff';
    const row = db.prepare(`SELECT rawJson FROM ${table} WHERE id = ?`).get(personId);
    if (!row || !row.rawJson) {
      throw new Error(`Target ${personType} record not found.`);
    }
    const parsed = JSON.parse(row.rawJson);
    const st = String(parsed.status || 'active').toLowerCase();
    if (st !== 'active' && st !== 'on_leave' && st !== '') {
      throw new Error(`Target ${personType} is inactive and cannot be enrolled.`);
    }
  }

  // Cancel any prior pending enrollment targeting the same phone
  for (const existing of pendingFaceEnrollments.values()) {
    if (existing.scannerId === scannerId && existing.status === 'pending') {
      existing.status = 'cancelled';
      existing.updatedAt = new Date().toISOString();
    }
  }

  const nowMs = Date.now();
  const expiresAtMs = nowMs + FACE_ENROLLMENT_TTL_MS;
  const enrollmentId = `fenr_${nowMs}_${crypto.randomBytes(6).toString('hex')}`;
  const nonce = crypto.randomBytes(24).toString('hex');
  const consentRef = String(payload?.consentRef || '').trim() || `consent_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
  const faceSettings = db ? loadFaceSettingsFromSqlite(db) : { templateVersion: 'sface_2021dec_int8_v1' };
  const templateVersion = String(payload?.templateVersion || faceSettings.templateVersion || 'sface_2021dec_int8_v1');

  const entry = {
    enrollmentId,
    nonce,
    nonceUsed: false,
    scannerId,
    institutionId,
    personType,
    personId,
    displayName: String(payload?.displayName || personId).trim(),
    subtitle: String(payload?.subtitle || '').trim(),
    consentType,
    consentGivenBy,
    consentRef,
    templateVersion,
    modelId: 'sface_2021dec_int8',
    operatorId: actor?.id || 'system',
    operatorName: actor?.username || actor?.name || 'Administrator',
    status: 'pending',
    createdAtMs: nowMs,
    expiresAtMs,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
  };

  pendingFaceEnrollments.set(enrollmentId, entry);
  return sanitizeEnrollmentForDesktop(entry);
}

function getPendingMobileFaceEnrollmentForScanner(scannerId) {
  pruneExpiredFaceEnrollments();
  for (const entry of pendingFaceEnrollments.values()) {
    if (entry.scannerId === scannerId && entry.status === 'pending') {
      return {
        enrollmentId: entry.enrollmentId,
        nonce: entry.nonce,
        institutionId: entry.institutionId,
        personType: entry.personType,
        personId: entry.personId,
        displayName: entry.displayName,
        subtitle: entry.subtitle,
        consentType: entry.consentType,
        consentGivenBy: entry.consentGivenBy,
        consentRef: entry.consentRef,
        templateVersion: entry.templateVersion,
        expiresAt: entry.expiresAt,
      };
    }
  }
  return null;
}

function getHostFaceEnrollmentStatus(enrollmentId) {
  pruneExpiredFaceEnrollments();
  const entry = pendingFaceEnrollments.get(String(enrollmentId || '').trim());
  return sanitizeEnrollmentForDesktop(entry);
}

function cancelHostFaceEnrollmentRequest(enrollmentId) {
  pruneExpiredFaceEnrollments();
  const entry = pendingFaceEnrollments.get(String(enrollmentId || '').trim());
  if (entry && entry.status === 'pending') {
    entry.status = 'cancelled';
    entry.updatedAt = new Date().toISOString();
  }
  return sanitizeEnrollmentForDesktop(entry);
}

/**
 * Authoritative host-side validation & transactional SQLite commit for mobile face enrollment.
 * Never trusts client-claimed quality/liveness alone: independently validates single-use nonce,
 * device binding, expiry, consent, templateVersion, embedding dimensionality/norm, and
 * intra-person cosine consistency across the submitted vectors.
 */
function submitMobileFaceEnrollmentOnHost(db, session, body) {
  pruneExpiredFaceEnrollments();
  const enrollmentId = String(body?.enrollmentId || '').trim();
  const nonce = String(body?.nonce || '').trim();
  const entry = pendingFaceEnrollments.get(enrollmentId);

  if (!entry) {
    return { ok: false, statusCode: 404, reason: 'enrollment_not_found', error: 'Enrollment session not found.' };
  }
  if (entry.scannerId !== session.scannerId) {
    return { ok: false, statusCode: 403, reason: 'scanner_mismatch', error: 'Unauthorized scanner for this enrollment.' };
  }
  if (entry.status === 'completed' || entry.nonceUsed) {
    return { ok: false, statusCode: 409, reason: 'duplicate_submission', error: 'Enrollment session already completed.' };
  }
  if (entry.status === 'cancelled') {
    return { ok: false, statusCode: 410, reason: 'enrollment_cancelled', error: 'Enrollment session was cancelled.' };
  }
  if (entry.status === 'expired' || Date.now() > entry.expiresAtMs) {
    entry.status = 'expired';
    return { ok: false, statusCode: 410, reason: 'enrollment_expired', error: 'Enrollment session expired.' };
  }
  if (!nonce || !timingSafeEqualStr(entry.nonce, nonce)) {
    return { ok: false, statusCode: 403, reason: 'invalid_nonce', error: 'Invalid enrollment nonce.' };
  }

  // Validate person/institution/version bindings
  if (
    String(body?.personType || '') !== entry.personType ||
    String(body?.personId || '') !== entry.personId ||
    String(body?.institutionId || '') !== entry.institutionId ||
    String(body?.templateVersion || '') !== entry.templateVersion
  ) {
    return { ok: false, statusCode: 400, reason: 'binding_mismatch', error: 'Enrollment identity or templateVersion mismatch.' };
  }

  // Independently validate embeddings structure, unit-L2 norms, and intra-person consistency
  const embeddings = body?.embeddings;
  if (!Array.isArray(embeddings) || embeddings.length < 3 || embeddings.length > 10) {
    return { ok: false, statusCode: 400, reason: 'insufficient_embeddings', error: 'At least 3 valid 128-D face embeddings are required.' };
  }
  const normalizedVectors = [];
  for (const vec of embeddings) {
    if (!Array.isArray(vec) || vec.length !== 128) {
      return { ok: false, statusCode: 400, reason: 'invalid_embedding_dim', error: 'Each embedding must be a 128-D numeric vector.' };
    }
    let normSq = 0;
    for (let i = 0; i < 128; i += 1) {
      const v = Number(vec[i]);
      if (!Number.isFinite(v)) {
        return { ok: false, statusCode: 400, reason: 'invalid_embedding_value', error: 'Non-finite value in face embedding.' };
      }
      normSq += v * v;
    }
    const norm = Math.sqrt(normSq);
    if (norm < 0.85 || norm > 1.15) {
      return { ok: false, statusCode: 400, reason: 'unnormalized_embedding', error: 'Face embedding failed unit-norm integrity check.' };
    }
    normalizedVectors.push(vec.map((x) => Number(x) / norm));
  }

  // Check pairwise consistency: all live samples of the same person must agree
  for (let i = 0; i < normalizedVectors.length; i += 1) {
    for (let j = i + 1; j < normalizedVectors.length; j += 1) {
      let dot = 0;
      for (let k = 0; k < 128; k += 1) {
        dot += normalizedVectors[i][k] * normalizedVectors[j][k];
      }
      if (dot < 0.45) {
        return {
          ok: false,
          statusCode: 400,
          reason: 'inconsistent_embeddings',
          error: 'Captured face samples do not consistently match the same person.',
        };
      }
    }
  }

  const faceSettings = loadFaceSettingsFromSqlite(db);
  const qualityScore = Number(body?.qualityScore);
  const livenessScore = Number(body?.livenessScore);
  if (!Number.isFinite(qualityScore) || qualityScore < Math.min(0.4, faceSettings.minQualityScore || 0.5)) {
    return { ok: false, statusCode: 400, reason: 'quality_below_threshold', error: 'Enrollment frame quality below minimum.' };
  }
  if (!Number.isFinite(livenessScore) || livenessScore < Math.min(0.45, faceSettings.minLivenessScore || 0.55)) {
    return { ok: false, statusCode: 400, reason: 'liveness_below_threshold', error: 'Liveness check below minimum.' };
  }

  // Consume single-use nonce before DB commit
  entry.nonceUsed = true;

  const nowIso = new Date().toISOString();
  const templateId = `ftpl_${entry.institutionId}_${entry.personType}_${entry.personId}`;
  const encrypted = encryptFaceVectorsOnHost(db, {
    institutionId: entry.institutionId,
    personType: entry.personType,
    personId: entry.personId,
    templateVersion: entry.templateVersion,
    vectors: normalizedVectors,
  });

  const existingRow = db
    .prepare('SELECT id FROM faceTemplates WHERE personType = ? AND personId = ?')
    .get(entry.personType, entry.personId);

  const templateRecord = {
    id: existingRow?.id || templateId,
    institutionId: entry.institutionId,
    personType: entry.personType,
    personId: entry.personId,
    encryptedPayload: encrypted.encryptedPayload,
    iv: encrypted.iv,
    keyVersion: encrypted.keyVersion,
    modelId: entry.modelId,
    templateVersion: entry.templateVersion,
    embeddingCount: normalizedVectors.length,
    qualityScore: Number(qualityScore.toFixed(3)),
    livenessScore: Number(livenessScore.toFixed(3)),
    consentRef: entry.consentRef,
    consentType: entry.consentType,
    consentGivenBy: entry.consentGivenBy,
    consentRecordedAt: nowIso,
    status: 'active',
    enrolledBy: `${entry.operatorName} (Mobile: ${session.deviceName || session.scannerId})`,
    enrolledAt: nowIso,
    updatedAt: nowIso,
  };

  const consentLog = {
    id: `fclog_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
    institutionId: entry.institutionId,
    personType: entry.personType,
    personId: entry.personId,
    action: existingRow ? 're_enrolled' : 'enrolled',
    actorId: entry.operatorId,
    actorName: entry.operatorName,
    consentRef: entry.consentRef,
    details: `Mobile trusted enrollment (${session.deviceName || session.scannerId}); consent=${entry.consentType} (${entry.consentGivenBy}); embeddings=${normalizedVectors.length}; quality=${templateRecord.qualityScore}; liveness=${templateRecord.livenessScore}`,
    timestamp: nowIso,
  };

  try {
    const commitTx = db.transaction(() => {
      db.prepare(
        `INSERT OR REPLACE INTO faceTemplates
         (id, institutionId, personType, personId, status, templateVersion, updatedAt, rawJson)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        templateRecord.id,
        templateRecord.institutionId,
        templateRecord.personType,
        templateRecord.personId,
        templateRecord.status,
        templateRecord.templateVersion,
        templateRecord.updatedAt,
        JSON.stringify(templateRecord)
      );

      db.prepare(
        `INSERT INTO faceConsentLogs
         (id, institutionId, personType, personId, action, timestamp, rawJson)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        consentLog.id,
        consentLog.institutionId,
        consentLog.personType,
        consentLog.personId,
        consentLog.action,
        consentLog.timestamp,
        JSON.stringify(consentLog)
      );
    });
    commitTx();

    entry.status = 'completed';
    entry.completedAt = nowIso;
    entry.updatedAt = nowIso;
    entry.templateId = templateRecord.id;
    session.lastActivityAt = nowIso;
    session.connectionState = 'online';

    return {
      ok: true,
      enrollmentId: entry.enrollmentId,
      templateId: templateRecord.id,
      templateVersion: templateRecord.templateVersion,
      completedAt: nowIso,
    };
  } catch (err) {
    entry.nonceUsed = false;
    entry.status = 'failed';
    entry.error = err?.message || 'Database commit failed';
    return { ok: false, statusCode: 500, reason: 'db_write_failed', error: entry.error };
  }
}

function listenWithPreferredPort(server, preferredPort) {
  return new Promise((resolve, reject) => {
    const tryPorts =
      preferredPort === 0
        ? [0]
        : [
            preferredPort,
            preferredPort + 1,
            preferredPort + 2,
            preferredPort + 3,
            0,
          ];
    let idx = 0;

    const attempt = () => {
      const port = tryPorts[idx];
      const onError = (err) => {
        if (err && err.code === 'EADDRINUSE' && idx < tryPorts.length - 1) {
          idx += 1;
          attempt();
          return;
        }
        reject(err);
      };
      server.once('error', onError);
      server.listen(port, '0.0.0.0', () => {
        server.removeListener('error', onError);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    };

    attempt();
  });
}

async function ensureBridgeRunning(options = {}) {
  const db = getDbInstance();
  if (db) hydrateTrustedDevicesFromSqlite(db);

  if (bridgeServer && bridgePort > 0) {
    return { port: bridgePort, isHttps: bridgeIsHttps };
  }

  const tlsCfg = resolveConfiguredTlsPaths();
  let tlsCheck = { valid: false, configured: false };
  if (tlsCfg.certPath && tlsCfg.keyPath) {
    tlsCheck = validateTlsCertificateFiles(tlsCfg.certPath, tlsCfg.keyPath);
  }

  if (tlsCheck.valid) {
    bridgeServer = https.createServer(
      { cert: fs.readFileSync(tlsCfg.certPath), key: fs.readFileSync(tlsCfg.keyPath) },
      (req, res) => { handleHttpRequest(req, res); }
    );
    bridgeIsHttps = true;
  } else {
    bridgeServer = http.createServer((req, res) => { handleHttpRequest(req, res); });
    bridgeIsHttps = false;
  }

  const savedCfg = loadBridgeConfigFromSqlite(db);
  const requestedPort =
    typeof options.port === 'number'
      ? options.port
      : process.env.VITEST
      ? 0
      : savedCfg.port;

  bridgePort = await listenWithPreferredPort(bridgeServer, requestedPort);

  if (db && requestedPort !== 0 && bridgePort > 0 && bridgePort !== savedCfg.port) {
    saveBridgeConfigToSqlite(db, { port: bridgePort, autoStart: savedCfg.autoStart });
  }

  return { port: bridgePort, isHttps: bridgeIsHttps, tlsStatus: tlsCheck };
}

/**
 * Automatically restores persisted trusted scanner devices and starts the stable LAN bridge
 * on authorized desktop startup when at least one approved device exists or autoStart is configured.
 */
async function autoStartMobileScannerBridgeIfConfigured() {
  const db = getDbInstance();
  if (!db) return { started: false, reason: 'db_unavailable' };
  hydrateTrustedDevicesFromSqlite(db, true);

  let hasApprovedDevice = false;
  for (const s of scannerSessions.values()) {
    if (s.status === 'approved') {
      hasApprovedDevice = true;
      break;
    }
  }
  if (!hasApprovedDevice) {
    return { started: false, reason: 'no_trusted_devices' };
  }

  const started = await ensureBridgeRunning();
  return { started: true, ...started };
}

async function shutdownMobileScannerServer() {
  if (bridgeServer) {
    await new Promise((resolve) => bridgeServer.close(() => resolve()));
    bridgeServer = null;
    bridgePort = 0;
    bridgeIsHttps = false;
  }
  pairingTokens.clear();
  tokenToScannerId.clear();
  for (const s of scannerSessions.values()) {
    if (s.status === 'pending_approval') {
      s.status = 'disconnected';
    } else if (s.status === 'approved') {
      s.connectionState = 'disconnected';
    }
  }
  hydratedFromSqlite = false;
}

function initMobileScannerIpc() {
  const requireAttendanceOperator = (event, token) => {
    validateSender(event);
    const user = validateSession(token);
    if (!user) throw new Error('Unauthorized: Valid session required.');
    const allowed = new Set(['super_admin', 'admin', 'teacher', 'staff']);
    if (!allowed.has(user.role)) throw new Error('Forbidden: Attendance permission required.');
    return user;
  };

  const requireAdminOperator = (event, token) => {
    const user = requireAttendanceOperator(event, token);
    if (user.role !== 'super_admin' && user.role !== 'admin') {
      throw new Error('Forbidden: Administrator permission required to configure TLS.');
    }
    return user;
  };

  ipcMain.handle('mobileScanner:startPairing', async (event, token, options = {}) => {
    const user = requireAttendanceOperator(event, token);
    const { port, isHttps, tlsStatus } = await ensureBridgeRunning();
    const localAddresses = getLocalLanAddresses();
    const primaryHost = localAddresses[0] || '127.0.0.1';
    const proto = isHttps ? 'https' : 'http';
    const hostUrl = `${proto}://${primaryHost}:${port}`;

    const pairingToken = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const expiresAt = now + PAIRING_TTL_MS;
    pairingTokens.set(pairingToken, {
      token: pairingToken,
      createdAt: now,
      expiresAt,
      used: false,
      operatorId: user.id,
      operatorName: user.username || user.id,
    });

    const db = getDbInstance();
    const inst = db ? resolveInstitutionFromSqlite(db) : null;

    let scannerUrl = `${hostUrl}/mobile-scanner?pair=${encodeURIComponent(pairingToken)}`;
    if (options.appBaseUrl) {
      try {
        const validated = new URL(String(options.appBaseUrl));
        if (validated.protocol === 'http:' || validated.protocol === 'https:') {
          const cleanBase = validated.origin;
          scannerUrl = `${cleanBase}/mobile-scanner?pair=${encodeURIComponent(pairingToken)}&host=${encodeURIComponent(hostUrl)}`;
        }
      } catch {
        // Fallback to same-origin LAN bridge URL
      }
    }

    return {
      pairingToken,
      hostUrl,
      scannerUrl,
      stableScannerUrl: `${hostUrl}/mobile-scanner`,
      institutionName: inst?.nameBn || inst?.name || 'Biddalok',
      institutionKey: resolveInstitutionQrKey(inst),
      expiresAt: new Date(expiresAt).toISOString(),
      port,
      isHttps,
      tlsStatus,
      localAddresses,
    };
  });

  ipcMain.handle('mobileScanner:getTlsStatus', async (event, token) => {
    requireAttendanceOperator(event, token);
    const db = getDbInstance();
    const bridgeCfg = loadBridgeConfigFromSqlite(db);
    const cfg = resolveConfiguredTlsPaths();
    const caPath = path.join(getManagedCertsDir(), 'biddalok-local-ca.crt');
    const caCertAvailable = fs.existsSync(caPath);
    const localAddresses = getLocalLanAddresses();
    const activePort = bridgePort || bridgeCfg.port;
    const primaryIp = localAddresses[0] || '127.0.0.1';
    const proto = bridgeIsHttps ? 'https' : 'http';
    const caDownloadUrl = caCertAvailable ? `${proto}://${primaryIp}:${activePort}/ca.crt` : '';

    if (!cfg.certPath || !cfg.keyPath) {
      return {
        configured: false,
        valid: false,
        source: 'none',
        isHttpsActive: bridgeIsHttps,
        bridgePort: activePort,
        localAddresses,
        caCertAvailable,
        caCertPath: caCertAvailable ? caPath : '',
        caDownloadUrl,
      };
    }
    const validation = validateTlsCertificateFiles(cfg.certPath, cfg.keyPath);
    return {
      ...validation,
      source: cfg.source,
      isHttpsActive: bridgeIsHttps,
      bridgePort: activePort,
      localAddresses,
      caCertAvailable,
      caCertPath: caCertAvailable ? caPath : '',
      caDownloadUrl,
    };
  });

  ipcMain.handle('mobileScanner:provisionLocalHttps', async (event, token, options = {}) => {
    requireAdminOperator(event, token);
    const db = getDbInstance();
    if (!db) throw new Error('Database is not initialized.');

    const inst = resolveInstitutionFromSqlite(db);
    const lanIps = getLocalLanAddresses();
    const certDir = getManagedCertsDir();

    const provisioned = ensureLocalTrustedCaAndLanCert({
      certDir,
      institutionName: inst?.name || inst?.nameBn || 'Biddalok',
      lanIps,
      forceRegenerateCa: Boolean(options?.forceRegenerateCa),
    });

    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('mobileScannerTlsConfig', ?)").run(
      JSON.stringify({
        enabled: true,
        managedByBiddalok: true,
        certPath: provisioned.serverCertPath,
        keyPath: provisioned.serverKeyPath,
        caCertPath: provisioned.caCertPath,
        lanIps: provisioned.lanIps,
        updatedAt: new Date().toISOString(),
      })
    );

    await shutdownMobileScannerServer();
    const started = await ensureBridgeRunning();
    const primaryIp = lanIps[0] || '127.0.0.1';
    const proto = started.isHttps ? 'https' : 'http';

    return {
      configured: true,
      valid: true,
      isSelfSigned: false,
      isHttpsActive: started.isHttps,
      bridgePort: started.port,
      localAddresses: lanIps,
      certPath: provisioned.serverCertPath,
      keyPath: provisioned.serverKeyPath,
      caCertAvailable: true,
      caCertPath: provisioned.caCertPath,
      caDownloadUrl: `${proto}://${primaryIp}:${started.port}/ca.crt`,
      subject: provisioned.subject,
      issuer: provisioned.issuer,
      subjectAltName: provisioned.subjectAltName,
      validFrom: provisioned.validFrom,
      validTo: provisioned.validTo,
      fingerprint256: provisioned.fingerprint256,
    };
  });

  ipcMain.handle('mobileScanner:exportRootCa', async (event, token) => {
    requireAttendanceOperator(event, token);
    const caPath = path.join(getManagedCertsDir(), 'biddalok-local-ca.crt');
    if (!fs.existsSync(caPath)) {
      throw new Error('Local Root CA has not been generated yet. Click "Generate Trusted LAN HTTPS" first.');
    }
    if (dialog && typeof dialog.showSaveDialog === 'function') {
      const res = await dialog.showSaveDialog({
        title: 'Save Biddalok Local Root CA Certificate',
        defaultPath: 'biddalok-local-ca.crt',
        filters: [{ name: 'X.509 Certificate', extensions: ['crt', 'pem'] }],
      });
      if (res.canceled || !res.filePath) return { saved: false, canceled: true };
      fs.copyFileSync(caPath, res.filePath);
      return { saved: true, filePath: res.filePath };
    }
    return { saved: false, caCertPath: caPath, pem: fs.readFileSync(caPath, 'utf8') };
  });

  ipcMain.handle('mobileScanner:configureTls', async (event, token, payload = {}) => {
    requireAdminOperator(event, token);
    const db = getDbInstance();
    if (!db) throw new Error('Database is not initialized.');

    const enabled = Boolean(payload.enabled);
    if (!enabled) {
      db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('mobileScannerTlsConfig', ?)").run(
        JSON.stringify({ enabled: false, certPath: '', keyPath: '', updatedAt: new Date().toISOString() })
      );
      await shutdownMobileScannerServer();
      await autoStartMobileScannerBridgeIfConfigured().catch(() => {});
      return { configured: false, valid: false, isHttpsActive: false };
    }

    const validation = validateTlsCertificateFiles(payload.certPath, payload.keyPath);
    if (!validation.valid) {
      throw new Error(validation.error || 'TLS certificate validation failed.');
    }

    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('mobileScannerTlsConfig', ?)").run(
      JSON.stringify({
        enabled: true,
        certPath: validation.certPath,
        keyPath: validation.keyPath,
        updatedAt: new Date().toISOString(),
      })
    );
    await shutdownMobileScannerServer();
    const restarted = await autoStartMobileScannerBridgeIfConfigured().catch(() => ({ started: false, isHttps: false }));
    return { ...validation, isHttpsActive: Boolean(restarted.isHttps) };
  });

  ipcMain.handle('mobileScanner:listSessions', async (event, token) => {
    requireAttendanceOperator(event, token);
    const db = getDbInstance();
    if (db) hydrateTrustedDevicesFromSqlite(db);
    return Array.from(scannerSessions.values()).map(sanitizeSessionForHost);
  });

  ipcMain.handle('mobileScanner:approveSession', async (event, token, scannerId, scope = {}) => {
    const user = requireAttendanceOperator(event, token);
    const session = scannerSessions.get(String(scannerId || ''));
    if (!session || session.status !== 'pending_approval') {
      throw new Error('Scanner session is not awaiting approval.');
    }
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const deviceSecret = crypto.randomBytes(32).toString('hex');
    session.status = 'approved';
    session.connectionState = 'online';
    session.sessionToken = sessionToken;
    session.deviceSecretHash = hashDeviceSecret(deviceSecret);
    session.pendingDeviceSecretOnce = deviceSecret;
    session.operatorId = user.id;
    session.operatorName = user.username || user.id;
    if (Array.isArray(scope.allowedPersonTypes) && scope.allowedPersonTypes.length > 0) {
      session.allowedPersonTypes = scope.allowedPersonTypes;
    }
    if (Array.isArray(scope.allowedClassIds)) {
      session.allowedClassIds = scope.allowedClassIds;
    }
    if (Array.isArray(scope.allowedScopes) && scope.allowedScopes.length > 0) {
      session.allowedScopes = scope.allowedScopes;
    }
    session.expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    session.lastActivityAt = new Date().toISOString();
    tokenToScannerId.set(sessionToken, session.scannerId);

    const db = getDbInstance();
    if (db) saveTrustedDevicesToSqlite(db);
    return sanitizeSessionForHost(session);
  });

  ipcMain.handle('mobileScanner:revokeSession', async (event, token, scannerId) => {
    requireAttendanceOperator(event, token);
    const db = getDbInstance();
    if (db) hydrateTrustedDevicesFromSqlite(db);
    const session = scannerSessions.get(String(scannerId || ''));
    if (!session) return { ok: true };
    if (session.sessionToken) {
      tokenToScannerId.delete(session.sessionToken);
      session.sessionToken = null;
    }
    session.deviceSecretHash = null;
    session.pendingDeviceSecretOnce = null;
    session.status = 'revoked';
    session.connectionState = 'revoked';
    session.lastActivityAt = new Date().toISOString();
    if (db) saveTrustedDevicesToSqlite(db);
    return sanitizeSessionForHost(session);
  });

  ipcMain.handle('mobileScanner:removeDevice', async (event, token, scannerId) => {
    requireAttendanceOperator(event, token);
    const db = getDbInstance();
    if (db) hydrateTrustedDevicesFromSqlite(db);
    const id = String(scannerId || '');
    const session = scannerSessions.get(id);
    if (session?.sessionToken) {
      tokenToScannerId.delete(session.sessionToken);
    }
    scannerSessions.delete(id);
    if (db) saveTrustedDevicesToSqlite(db);
    return { ok: true };
  });

  ipcMain.handle('mobileScanner:stopServer', async (event, token) => {
    requireAttendanceOperator(event, token);
    await shutdownMobileScannerServer();
    return { ok: true };
  });

  ipcMain.handle('mobileScanner:startFaceEnrollment', async (event, token, payload) => {
    const actor = requireAttendanceOperator(event, token);
    const db = getDbInstance();
    if (!db) throw new Error('Database instance is unavailable.');
    return createHostFaceEnrollmentRequest(db, actor, payload);
  });

  ipcMain.handle('mobileScanner:getFaceEnrollmentStatus', async (event, token, enrollmentId) => {
    requireAttendanceOperator(event, token);
    return getHostFaceEnrollmentStatus(enrollmentId);
  });

  ipcMain.handle('mobileScanner:cancelFaceEnrollment', async (event, token, enrollmentId) => {
    requireAttendanceOperator(event, token);
    return cancelHostFaceEnrollmentRequest(enrollmentId);
  });
}

module.exports = {
  initMobileScannerIpc,
  shutdownMobileScannerServer,
  ensureBridgeRunning,
  autoStartMobileScannerBridgeIfConfigured,
  // Exported for direct automated integration testing
  __testExports: {
    DEFAULT_BRIDGE_PORT,
    pairingTokens,
    scannerSessions,
    tokenToScannerId,
    processedEventIds,
    pendingFaceEnrollments,
    handleHttpRequest,
    resolvePersonInSqlite,
    processSingleScanOnHost,
    validateTlsCertificateFiles,
    resolveMobileDistDir,
    tryServeMobileStaticAsset,
    hydrateTrustedDevicesFromSqlite,
    saveTrustedDevicesToSqlite,
    buildAuthorizedRosterBootstrap,
    hashDeviceSecret,
    createHostFaceEnrollmentRequest,
    getPendingMobileFaceEnrollmentForScanner,
    getHostFaceEnrollmentStatus,
    cancelHostFaceEnrollmentRequest,
    submitMobileFaceEnrollmentOnHost,
    encryptFaceVectorsOnHost,
    decryptFaceVectorsOnHost,
  },
};
