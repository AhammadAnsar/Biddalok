import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateHostOrigin } from '../services/attendance/mobileScannerService';

const require = createRequire(import.meta.url);

async function httpRequest(
  baseUrl: string,
  reqPath: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  const url = new URL(reqPath, baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: options?.method || 'GET',
        headers: options?.headers || {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (options?.body) req.write(options.body);
    req.end();
  });
}

describe('Mobile QR Attendance Scanner — Real LAN HTTP, Security, Multi-Device & End-to-End Integration', () => {
  let tmpDir = '';
  let db: any = null;
  let dbMod: any = null;
  let serverMod: any = null;
  let originalLoad: any = null;
  let baseUrl = '';
  let pairingTokens: Map<string, any>;
  let scannerSessions: Map<string, any>;
  let tokenToScannerId: Map<string, string>;
  let processedEventIds: Set<string>;
  let validateTlsCertificateFiles: (certPath: string, keyPath: string) => any;

  let prevMobileDistDir: string | undefined;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-mobile-lan-'));
    prevMobileDistDir = process.env.BIDDALOK_MOBILE_DIST_DIR;

    // On clean CI checkouts, `npm test` runs before `npm run build`, so `dist/mobile-scanner.html`
    // does not exist yet. Provide an isolated fixture dist directory so static serving, MIME types,
    // CSP headers, and path-traversal guards are still rigorously tested without 503 flakiness.
    const repoDistHtml = path.resolve(process.cwd(), 'dist', 'mobile-scanner.html');
    if (!fs.existsSync(repoDistHtml)) {
      const fixtureDist = path.join(tmpDir, 'fixture-dist');
      fs.mkdirSync(path.join(fixtureDist, 'assets'), { recursive: true });
      fs.writeFileSync(
        path.join(fixtureDist, 'mobile-scanner.html'),
        '<!doctype html><html lang="bn"><head><meta charset="utf-8"><link rel="stylesheet" href="./assets/mobile-scanner-ci.css"></head><body><div id="root"></div><script type="module" src="./assets/mobile-scanner-ci.js"></script></body></html>',
        'utf8'
      );
      fs.writeFileSync(path.join(fixtureDist, 'assets', 'mobile-scanner-ci.js'), 'console.log("biddalok-mobile-scanner");\n', 'utf8');
      fs.writeFileSync(path.join(fixtureDist, 'assets', 'mobile-scanner-ci.css'), 'body{margin:0;}\n', 'utf8');
      fs.writeFileSync(path.join(fixtureDist, 'mobile-scanner.webmanifest'), JSON.stringify({ name: 'Biddalok Mobile Scanner', start_url: '/mobile-scanner' }), 'utf8');
      fs.writeFileSync(path.join(fixtureDist, 'mobile-scanner-sw.js'), '// sw fixture\n', 'utf8');
      fs.writeFileSync(path.join(fixtureDist, 'mobile-scanner-precache.json'), JSON.stringify({ version: 'v-ci', assets: ['/mobile-scanner'] }), 'utf8');
      process.env.BIDDALOK_MOBILE_DIST_DIR = fixtureDist;
    }

    const dbModPath = path.resolve(process.cwd(), 'electron/database.cjs');
    const mobModPath = path.resolve(process.cwd(), 'electron/mobileScannerServer.cjs');
    delete require.cache[dbModPath];
    delete require.cache[mobModPath];

    const electronStub = {
      app: { getPath: () => tmpDir, isPackaged: false },
      ipcMain: { handle: () => {}, removeHandler: () => {} },
      safeStorage: { isEncryptionAvailable: () => false },
    };
    originalLoad = (Module as any)._load;
    (Module as any)._load = function (req: string, parent: any, isMain: boolean) {
      if (req === 'electron') return electronStub;
      return originalLoad.apply(this, [req, parent, isMain]);
    };

    dbMod = require(dbModPath);
    serverMod = require(mobModPath);
    ({
      pairingTokens,
      scannerSessions,
      tokenToScannerId,
      processedEventIds,
      validateTlsCertificateFiles,
    } = serverMod.__testExports);

    dbMod.initDatabase({});
    db = dbMod.getDbInstance();

    // Seed real institution + student in SQLite
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('institution', ?)").run(
      JSON.stringify({ id: 'inst_lan', name: 'Biddalok Test High School', nameBn: 'বিদ্যালোক টেস্ট উচ্চ বিদ্যালয়', eiin: '108245' })
    );
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('attendanceQrSecret', ?)").run(
      JSON.stringify('test_lan_secret_key_2027')
    );
    const stu = {
      id: 'stu_lan_1',
      studentId: 'STU-2027-001',
      roll: '01',
      name: 'Nadia Islam',
      nameBn: 'নাদিয়া ইসলাম',
      classId: 'cls_6',
      class: 'Class 6',
      sectionId: 'sec_a',
      section: 'A',
      status: 'active',
    };
    db.prepare(
      'INSERT OR REPLACE INTO students (id, name, rawJson) VALUES (?, ?, ?)'
    ).run(stu.id, stu.name, JSON.stringify(stu));

    pairingTokens.clear();
    scannerSessions.clear();
    tokenToScannerId.clear();
    processedEventIds.clear();

    const started = await serverMod.ensureBridgeRunning();
    baseUrl = `http://127.0.0.1:${started.port}`;
  }, 20_000);

  afterAll(async () => {
    try {
      await serverMod?.shutdownMobileScannerServer?.();
    } catch {}
    try {
      dbMod?.closeDatabase?.();
    } catch {}
    if (originalLoad) (Module as any)._load = originalLoad;
    if (prevMobileDistDir === undefined) {
      delete process.env.BIDDALOK_MOBILE_DIST_DIR;
    } else {
      process.env.BIDDALOK_MOBILE_DIST_DIR = prevMobileDistDir;
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('serves real HTML (not JSON 404) for the generated /mobile-scanner?pair=... URL and loads all referenced JS/CSS assets with strict security headers', async () => {
    const token = crypto.randomBytes(16).toString('hex');
    pairingTokens.set(token, {
      token,
      createdAt: Date.now(),
      expiresAt: Date.now() + 300_000,
      used: false,
      operatorId: 'op_1',
      operatorName: 'Admin',
    });

    const pageRes = await httpRequest(baseUrl, `/mobile-scanner?pair=${encodeURIComponent(token)}`);
    expect(pageRes.status).toBe(200);
    expect(String(pageRes.headers['content-type'] || '')).toContain('text/html');
    expect(pageRes.text.toLowerCase()).toContain('<!doctype html>');
    expect(pageRes.text).not.toContain('"error":"Not found"');
    expect(pageRes.headers['x-content-type-options']).toBe('nosniff');
    expect(pageRes.headers['x-frame-options']).toBe('DENY');
    expect(String(pageRes.headers['content-security-policy'] || '')).toContain("default-src 'self'");
    // No wildcard CORS!
    expect(pageRes.headers['access-control-allow-origin']).not.toBe('*');

    // Every local ./assets/* script/stylesheet referenced by mobile-scanner.html must load with 200 & accurate MIME
    const assetMatches = Array.from(pageRes.text.matchAll(/(?:src|href)=["']\.\/(assets\/[^"']+)["']/g)).map((m) => m[1]);
    expect(assetMatches.length).toBeGreaterThan(0);

    for (const rel of assetMatches) {
      const assetRes = await httpRequest(baseUrl, `/${rel}`);
      expect(assetRes.status).toBe(200);
      if (rel.endsWith('.js')) {
        expect(String(assetRes.headers['content-type'] || '')).toContain('application/javascript');
      } else if (rel.endsWith('.css')) {
        expect(String(assetRes.headers['content-type'] || '')).toContain('text/css');
      }
    }
  });

  it('blocks path traversal, unrelated ERP files (index.html, server.cjs, sw.js), and cross-origin preflight requests', async () => {
    const blockedPaths = [
      '/index.html',
      '/server.cjs',
      '/sw.js',
      '/assets/../../package.json',
      '/%2e%2e/package.json',
      '/electron/database.cjs',
    ];
    for (const p of blockedPaths) {
      const res = await httpRequest(baseUrl, p);
      expect(res.status).toBe(404);
    }

    const evilCors = await httpRequest(baseUrl, '/api/mobile-scanner/scan', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-attacker.example' },
    });
    expect(evilCors.status).toBe(403);
    expect(evilCors.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('executes full pairing -> approval -> multi-device duplicate prevention -> offline queue sync -> heartbeat -> disconnect & immediate revocation', async () => {
    // 1. Expired & invalid tokens rejected
    const expiredToken = 'expired_tok_123';
    pairingTokens.set(expiredToken, {
      token: expiredToken,
      createdAt: Date.now() - 600_000,
      expiresAt: Date.now() - 1000,
      used: false,
      operatorId: 'op_1',
      operatorName: 'Admin',
    });
    const expRes = await httpRequest(baseUrl, '/api/mobile-scanner/pair/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingToken: expiredToken, deviceName: 'Phone Expired' }),
    });
    expect(expRes.status).toBe(401);

    // 2. Pair Device A with single-use token, then verify replay fails
    const tokA = crypto.randomBytes(16).toString('hex');
    pairingTokens.set(tokA, {
      token: tokA,
      createdAt: Date.now(),
      expiresAt: Date.now() + 300_000,
      used: false,
      operatorId: 'op_1',
      operatorName: 'Admin',
    });
    const pairARes = await httpRequest(baseUrl, '/api/mobile-scanner/pair/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingToken: tokA, deviceName: 'Gate Android A' }),
    });
    expect(pairARes.status).toBe(200);
    const pairA = JSON.parse(pairARes.text);
    expect(pairA.ok).toBe(true);
    expect(pairA.status).toBe('pending_approval');

    // Replay of same pairing token must be rejected
    const replayRes = await httpRequest(baseUrl, '/api/mobile-scanner/pair/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingToken: tokA, deviceName: 'Attacker Replay' }),
    });
    expect(replayRes.status).toBe(401);

    // Approve Device A (simulate host approval)
    const sessA = scannerSessions.get(pairA.scannerId);
    const bearerA = crypto.randomBytes(24).toString('hex');
    sessA.status = 'approved';
    sessA.sessionToken = bearerA;
    tokenToScannerId.set(bearerA, sessA.scannerId);

    // Poll status returns sessionToken only with valid pollSecret
    const badPoll = await httpRequest(baseUrl, `/api/mobile-scanner/pair/status?scannerId=${encodeURIComponent(pairA.scannerId)}`, {
      headers: { 'X-Poll-Secret': 'wrong_secret' },
    });
    expect(badPoll.status).toBe(401);

    const goodPoll = await httpRequest(baseUrl, `/api/mobile-scanner/pair/status?scannerId=${encodeURIComponent(pairA.scannerId)}`, {
      headers: { 'X-Poll-Secret': pairA.pollSecret },
    });
    expect(goodPoll.status).toBe(200);
    expect(JSON.parse(goodPoll.text).sessionToken).toBe(bearerA);

    // Pair & approve Device B simultaneously
    const tokB = crypto.randomBytes(16).toString('hex');
    pairingTokens.set(tokB, {
      token: tokB,
      createdAt: Date.now(),
      expiresAt: Date.now() + 300_000,
      used: false,
      operatorId: 'op_1',
      operatorName: 'Admin',
    });
    const pairB = JSON.parse(
      (
        await httpRequest(baseUrl, '/api/mobile-scanner/pair/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pairingToken: tokB, deviceName: 'Gate iOS B' }),
        })
      ).text
    );
    const sessB = scannerSessions.get(pairB.scannerId);
    const bearerB = crypto.randomBytes(24).toString('hex');
    sessB.status = 'approved';
    sessB.sessionToken = bearerB;
    tokenToScannerId.set(bearerB, sessB.scannerId);

    // 3. Device A scans student -> committed to SQLite
    const nowIso = new Date().toISOString();
    const scanARes = await httpRequest(baseUrl, '/api/mobile-scanner/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerA}` },
      body: JSON.stringify({
        eventId: 'evt_devA_1',
        qrPayload: 'STU-2027-001',
        scanMode: 'in',
        personFilter: 'student',
        attendanceScope: 'gate',
        scannedAt: nowIso,
      }),
    });
    expect(scanARes.status).toBe(200);
    const ackA = JSON.parse(scanARes.text);
    expect(ackA.ok).toBe(true);
    expect(ackA.committed).toBe(true);
    expect(ackA.duplicate).toBe(false);
    expect(ackA.identity.personId).toBe('stu_lan_1');

    // 4. Device B scans SAME student seconds later -> cross-device duplicate prevented!
    const scanBRes = await httpRequest(baseUrl, '/api/mobile-scanner/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerB}` },
      body: JSON.stringify({
        eventId: 'evt_devB_1',
        qrPayload: 'STU-2027-001',
        scanMode: 'in',
        personFilter: 'student',
        attendanceScope: 'gate',
        scannedAt: nowIso,
      }),
    });
    expect(scanBRes.status).toBe(200);
    const ackB = JSON.parse(scanBRes.text);
    expect(ackB.ok).toBe(true);
    expect(ackB.duplicate).toBe(true);

    // Confirm exactly 1 raw event & 1 daily attendance record exist in SQLite
    const rawCount = db.prepare('SELECT COUNT(*) AS cnt FROM attendanceRawEvents WHERE personId = ?').get('stu_lan_1').cnt;
    const dailyCount = db.prepare('SELECT COUNT(*) AS cnt FROM studentAttendance WHERE studentId = ?').get('stu_lan_1').cnt;
    expect(rawCount).toBe(1);
    expect(dailyCount).toBe(1);

    // 5. Offline queue sync-batch works cleanly
    const syncRes = await httpRequest(baseUrl, '/api/mobile-scanner/sync-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerA}` },
      body: JSON.stringify({
        items: [
          {
            eventId: 'evt_devA_1', // replay of already committed event
            qrPayload: 'STU-2027-001',
            scanMode: 'in',
            scannedAt: nowIso,
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);
    const syncData = JSON.parse(syncRes.text);
    expect(syncData.ok).toBe(true);
    expect(syncData.acks[0].duplicate).toBe(true);

    // 6. Heartbeat succeeds while active, then Disconnect immediately invalidates Bearer token
    const hbOk = await httpRequest(baseUrl, '/api/mobile-scanner/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerA}` },
      body: JSON.stringify({ pendingCount: 0 }),
    });
    expect(hbOk.status).toBe(200);

    const discRes = await httpRequest(baseUrl, '/api/mobile-scanner/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerA}` },
      body: '{}',
    });
    expect(discRes.status).toBe(200);

    // Subsequent scan or heartbeat with disconnected token must be rejected with 401
    const afterDisc = await httpRequest(baseUrl, '/api/mobile-scanner/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerA}` },
      body: JSON.stringify({ pendingCount: 0 }),
    });
    expect(afterDisc.status).toBe(401);
  });

  it('validates host URLs strictly and rejects invalid/missing TLS certificate files', () => {
    expect(validateHostOrigin('https://192.168.0.10:51234/mobile-scanner')).toBe('https://192.168.0.10:51234');
    expect(validateHostOrigin('http://192.168.0.10:51234')).toBe('http://192.168.0.10:51234');
    expect(validateHostOrigin('javascript:alert(1)')).toBeNull();
    expect(validateHostOrigin('file:///C:/Windows/win.ini')).toBeNull();
    expect(validateHostOrigin('')).toBeNull();

    const missingTls = validateTlsCertificateFiles('/nonexistent/cert.pem', '/nonexistent/key.pem');
    expect(missingTls.valid).toBe(false);
    expect(missingTls.error).toContain('not found');
  });
});
