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
const { ipcMain } = require('electron');
const { getDbInstance, validateSender, validateSession } = require('./database.cjs');
const { persistAndDeriveBatchSqlite } = require('./attendanceDerivation.cjs');

const PAIRING_TTL_MS = 5 * 60_000; // 5 minutes
const SESSION_TTL_MS = 12 * 60 * 60_000; // 12 hours
const MAX_BODY_BYTES = 256 * 1024; // 256 KB strict cap

let bridgeServer = null;
let bridgePort = 0;
let bridgeIsHttps = false;

/** @type {Map<string, { token: string; createdAt: number; expiresAt: number; used: boolean; operatorId: string; operatorName: string }>} */
const pairingTokens = new Map();

/** @type {Map<string, any>} */
const scannerSessions = new Map();

/** @type {Map<string, string>} sessionToken -> scannerId */
const tokenToScannerId = new Map();

/** @type {Set<string>} Processed eventIds for fast anti-replay check */
const processedEventIds = new Set();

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
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
]);

const MOBILE_SCANNER_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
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
    cleanRel === 'icon.svg' ||
    cleanRel === 'icon.png';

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
  if (cleanRel.startsWith('assets/') || cleanRel.startsWith('fonts/')) {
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
    s.status === 'approved' ? (isFresh ? 'online' : 'stale') : 'offline';
  return {
    scannerId: s.scannerId,
    sessionId: s.sessionId,
    deviceName: s.deviceName,
    userAgent: s.userAgent,
    operatorId: s.operatorId,
    operatorName: s.operatorName,
    status: s.status,
    connectionHealth,
    allowedPersonTypes: s.allowedPersonTypes,
    allowedClassIds: s.allowedClassIds,
    allowedScopes: s.allowedScopes,
    connectedAt: s.connectedAt,
    lastActivityAt: s.lastActivityAt,
    successfulScans: s.successfulScans,
    duplicateScans: s.duplicateScans,
    rejectedScans: s.rejectedScans,
    pendingCount: s.pendingCount,
    expiresAt: s.expiresAt,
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

function processSingleScanOnHost(db, session, item) {
  const eventId = String(item.eventId || '').trim();
  const qrPayload = String(item.qrPayload || '').trim();
  if (!eventId || !qrPayload) {
    session.rejectedScans += 1;
    return { ok: false, eventId, committed: false, reason: 'invalid_format' };
  }

  if (processedEventIds.has(eventId)) {
    session.duplicateScans += 1;
    return { ok: true, eventId, committed: true, duplicate: true };
  }

  const resolved = resolvePersonInSqlite(db, qrPayload, session, item.personFilter || 'auto');
  if (!resolved.ok) {
    session.rejectedScans += 1;
    return { ok: false, eventId, committed: false, reason: resolved.reason };
  }

  const scanDate = item.scannedAt ? new Date(item.scannedAt) : new Date();
  const validDate = Number.isNaN(scanDate.getTime()) ? new Date() : scanDate;
  const y = validDate.getFullYear();
  const m = String(validDate.getMonth() + 1).padStart(2, '0');
  const d = String(validDate.getDate()).padStart(2, '0');
  const hhmmss = validDate.toTimeString().slice(0, 8);
  const dateStr = `${y}-${m}-${d}`;
  const punchedAt = `${dateStr}T${hhmmss}`;
  const punchState = item.scanMode === 'in' ? 0 : item.scanMode === 'out' ? 1 : 255;

  // Cross-device duplicate guard: prevent two simultaneous scanners from recording duplicate attendance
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
    processedEventIds.add(eventId);
    session.duplicateScans += 1;
    session.lastActivityAt = new Date().toISOString();
    return {
      ok: true,
      eventId,
      committed: true,
      duplicate: true,
      identity: resolved.identity,
      recordedAt: punchedAt,
    };
  }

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
        verifyMode: 99,
        eventId,
        scannerId: session.scannerId,
        operatorId: session.operatorId,
        sessionId: session.sessionId,
        attendanceScope: item.attendanceScope || (resolved.identity.personType === 'staff' ? 'staff_inout' : 'gate'),
      },
    ],
    'qr_remote',
    { isHistoricalSync: false, now: validDate }
  );

  processedEventIds.add(eventId);
  const isDup = (commitRes.newEvents || []).length === 0 && (commitRes.duplicateCount || 0) > 0;
  if (isDup) {
    session.duplicateScans += 1;
  } else {
    session.successfulScans += 1;
  }
  session.lastActivityAt = new Date().toISOString();

  return {
    ok: true,
    eventId,
    committed: true,
    duplicate: isDup,
    identity: resolved.identity,
    recordedAt: punchedAt,
  };
}

function authenticateScannerBearer(req) {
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
  if (Date.now() > new Date(session.expiresAt).getTime()) {
    session.status = 'disconnected';
    tokenToScannerId.delete(token);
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

  // Serve strictly allow-listed static assets for the mobile scanner UI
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
        sendJson(res, 401, { ok: false, error: 'Pairing token is invalid, expired, or already used.' });
        return;
      }
      // Single-use: consume immediately to block replay
      entry.used = true;

      const scannerId = `mscan_${crypto.randomBytes(6).toString('hex')}`;
      const sessionId = `msess_${crypto.randomBytes(8).toString('hex')}`;
      const pollSecret = crypto.randomBytes(24).toString('hex');
      const nowIso = new Date().toISOString();
      const session = {
        scannerId,
        sessionId,
        pollSecret,
        sessionToken: null,
        deviceName: String(body.deviceName || 'Mobile Scanner').slice(0, 64),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        operatorId: entry.operatorId,
        operatorName: entry.operatorName,
        status: 'pending_approval',
        allowedPersonTypes: ['student', 'staff'],
        allowedClassIds: [],
        allowedScopes: ['gate', 'class', 'staff_inout'],
        connectedAt: nowIso,
        lastActivityAt: nowIso,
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
    sendJson(
      res,
      200,
      {
        ok: true,
        scannerId: session.scannerId,
        sessionId: session.sessionId,
        status: session.status,
        sessionToken: session.status === 'approved' ? session.sessionToken : undefined,
        institutionName: inst?.nameBn || inst?.name || 'Biddalok',
        allowedPersonTypes: session.allowedPersonTypes,
        allowedScopes: session.allowedScopes,
        allowedClassIds: session.allowedClassIds,
        expiresAt: session.expiresAt,
      },
      req
    );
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
      sendJson(res, ack.ok ? 200 : 422, ack, req);
    } catch (err) {
      sendJson(res, 400, { ok: false, committed: false, error: err?.message || 'Bad request' }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/sync-batch' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized session' }, req);
      return;
    }
    const db = getDbInstance();
    if (!db) {
      sendJson(res, 503, { ok: false, error: 'Database unavailable' }, req);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
      const acks = items.map((item) => processSingleScanOnHost(db, session, item));
      session.pendingCount = 0;
      sendJson(res, 200, { ok: true, acks }, req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Bad request' }, req);
    }
    return;
  }

  if (pathname === '/api/mobile-scanner/heartbeat' && req.method === 'POST') {
    const session = authenticateScannerBearer(req);
    if (!session) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized session' }, req);
      return;
    }
    try {
      const body = await readJsonBody(req);
      session.lastActivityAt = new Date().toISOString();
      if (typeof body.pendingCount === 'number' && body.pendingCount >= 0) {
        session.pendingCount = Math.floor(body.pendingCount);
      }
      sendJson(res, 200, { ok: true, status: session.status }, req);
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
    if (session.sessionToken) {
      tokenToScannerId.delete(session.sessionToken);
      session.sessionToken = null;
    }
    session.status = 'disconnected';
    session.lastActivityAt = new Date().toISOString();
    sendJson(res, 200, { ok: true, status: 'disconnected' }, req);
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' }, req);
}

async function ensureBridgeRunning() {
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

  await new Promise((resolve, reject) => {
    bridgeServer.once('error', reject);
    bridgeServer.listen(0, '0.0.0.0', () => {
      const addr = bridgeServer.address();
      bridgePort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve();
    });
  });

  return { port: bridgePort, isHttps: bridgeIsHttps, tlsStatus: tlsCheck };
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
    if (s.status === 'approved' || s.status === 'pending_approval') {
      s.status = 'disconnected';
    }
  }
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
    const cfg = resolveConfiguredTlsPaths();
    if (!cfg.certPath || !cfg.keyPath) {
      return { configured: false, valid: false, source: 'none', isHttpsActive: bridgeIsHttps };
    }
    const validation = validateTlsCertificateFiles(cfg.certPath, cfg.keyPath);
    return {
      ...validation,
      source: cfg.source,
      isHttpsActive: bridgeIsHttps,
    };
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
    return { ...validation, isHttpsActive: false };
  });

  ipcMain.handle('mobileScanner:listSessions', async (event, token) => {
    requireAttendanceOperator(event, token);
    return Array.from(scannerSessions.values()).map(sanitizeSessionForHost);
  });

  ipcMain.handle('mobileScanner:approveSession', async (event, token, scannerId, scope = {}) => {
    const user = requireAttendanceOperator(event, token);
    const session = scannerSessions.get(String(scannerId || ''));
    if (!session || session.status !== 'pending_approval') {
      throw new Error('Scanner session is not awaiting approval.');
    }
    const sessionToken = crypto.randomBytes(32).toString('hex');
    session.status = 'approved';
    session.sessionToken = sessionToken;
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
    session.lastActivityAt = new Date().toISOString();
    tokenToScannerId.set(sessionToken, session.scannerId);
    return sanitizeSessionForHost(session);
  });

  ipcMain.handle('mobileScanner:revokeSession', async (event, token, scannerId) => {
    requireAttendanceOperator(event, token);
    const session = scannerSessions.get(String(scannerId || ''));
    if (!session) return { ok: true };
    if (session.sessionToken) {
      tokenToScannerId.delete(session.sessionToken);
      session.sessionToken = null;
    }
    session.status = 'revoked';
    session.lastActivityAt = new Date().toISOString();
    return sanitizeSessionForHost(session);
  });

  ipcMain.handle('mobileScanner:stopServer', async (event, token) => {
    requireAttendanceOperator(event, token);
    await shutdownMobileScannerServer();
    return { ok: true };
  });
}

module.exports = {
  initMobileScannerIpc,
  shutdownMobileScannerServer,
  ensureBridgeRunning,
  // Exported for direct automated integration testing
  __testExports: {
    pairingTokens,
    scannerSessions,
    tokenToScannerId,
    processedEventIds,
    handleHttpRequest,
    resolvePersonInSqlite,
    processSingleScanOnHost,
    validateTlsCertificateFiles,
    resolveMobileDistDir,
    tryServeMobileStaticAsset,
  },
};
