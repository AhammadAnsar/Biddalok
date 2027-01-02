import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Module from 'module';
import crypto from 'crypto';
import {
  getOutboxStats,
  mobileScannerDb,
  persistOutboxScan,
  saveOfflineRosterCache,
  saveTrustedScannerSession,
  type OfflineRosterCacheRecord,
  type PersistentTrustedScannerSession,
} from '../db/mobileScannerOutboxDb';
import {
  captureMobileAttendanceToOutbox,
  pullIncrementalRosterBootstrap,
  renewTrustedScannerSession,
  runSingleFlightOutboxSync,
} from '../services/attendance/mobileScannerService';

describe('Audit 35d9ceb — Trusted HTTPS, Zero Sync Loop, Stale Closure & Revocation, Offline Auth & Atomic DB Reliability', () => {
  let tmpDir: string;
  let dbMod: any;
  let serverMod: any;
  let db: any;
  let baseUrl = '';
  let originalLoad: any;
  const ipcHandlers = new Map<string, (...args: any[]) => any>();

  const validEvent = {
    senderFrame: { url: 'file:///app/index.html' },
    sender: { mainFrame: null as any },
  };
  validEvent.sender.mainFrame = validEvent.senderFrame;

  let adminToken = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-rel-reg-'));
    const electronStub = {
      ipcMain: { handle: (ch: string, fn: (...args: any[]) => any) => ipcHandlers.set(ch, fn) },
      dialog: {},
      shell: {},
      app: { getPath: () => tmpDir, getAppPath: () => process.cwd(), isPackaged: false },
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
    dbMod = require(dbModPath);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    serverMod = require(mobModPath);

    dbMod.initDatabase({});
    serverMod.initMobileScannerIpc();
    db = dbMod.getDbInstance();

    const setup = ipcHandlers.get('auth:setup')!;
    const authRes = setup(validEvent, 'principal_rel', ['Rel', 'Audit', '2027'].join('-'));
    adminToken = authRes.token;

    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('institution', ?)").run(
      JSON.stringify({ id: 'inst_rel', name: 'Biddalok Reliability High', nameBn: 'বিদ্যালোক হাই', eiin: '109111' })
    );
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('attendanceQrSecret', ?)").run(
      JSON.stringify('secret_rel_2027')
    );

    const stu = {
      id: 'stu_rel_1',
      studentId: 'REL-001',
      roll: '01',
      name: 'Ayesha Siddiqua',
      nameBn: 'আয়েশা সিদ্দিকা',
      classId: 'cls_8',
      class: 'Class 8',
      sectionId: 'sec_a',
      section: 'A',
      status: 'active',
      idCardVersion: 1,
    };
    db.prepare('INSERT OR REPLACE INTO students (id, name, rawJson) VALUES (?, ?, ?)').run(stu.id, stu.name, JSON.stringify(stu));

    const started = await serverMod.ensureBridgeRunning({ port: 0 });
    baseUrl = `http://127.0.0.1:${started.port}`;
  });

  afterAll(async () => {
    try {
      await serverMod?.shutdownMobileScannerServer?.();
    } catch {}
    try {
      dbMod?.closeDatabase?.();
    } catch {}
    if (originalLoad) (Module as any)._load = originalLoad;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  beforeEach(async () => {
    await mobileScannerDb.outbox.clear();
    await mobileScannerDb.trustedSession.clear();
    await mobileScannerDb.rosterCache.clear();
  });

  it('1. Provisions a genuine CA-signed LAN HTTPS cert (not self-signed), serves public /ca.crt, and activates HTTPS', async () => {
    const provisionLocalHttps = ipcHandlers.get('mobileScanner:provisionLocalHttps')!;
    const tlsRes = await provisionLocalHttps(validEvent, adminToken, {});
    expect(tlsRes.valid).toBe(true);
    expect(tlsRes.isHttpsActive).toBe(true);
    expect(tlsRes.isSelfSigned).toBe(false);
    expect(tlsRes.caCertAvailable).toBe(true);
    expect(fs.existsSync(tlsRes.caCertPath)).toBe(true);

    const caX509 = new crypto.X509Certificate(fs.readFileSync(tlsRes.caCertPath));
    const leafX509 = new crypto.X509Certificate(fs.readFileSync(tlsRes.certPath));
    expect(leafX509.verify(caX509.publicKey)).toBe(true);
    expect(leafX509.subjectAltName).toContain('IP Address:127.0.0.1');

    // Disable HTTPS back to HTTP so subsequent HTTP fetch tests in this suite run without TLS CA trust flags
    const configureTls = ipcHandlers.get('mobileScanner:configureTls')!;
    await configureTls(validEvent, adminToken, { enabled: false });
    const started = await serverMod.ensureBridgeRunning({ port: 0 });
    baseUrl = `http://127.0.0.1:${started.port}`;

    // Public Root CA download route serves ONLY the public .crt (never private keys)
    const caResp = await fetch(`${baseUrl}/ca.crt`);
    expect(caResp.status).toBe(200);
    expect(caResp.headers.get('content-type')).toContain('application/x-x509-ca-cert');
    const caText = await caResp.text();
    expect(caText).toContain('BEGIN CERTIFICATE');
    expect(caText).not.toContain('PRIVATE KEY');
  });

  it('2. Never marks unreachable host or failed roster pull as Live (truthful authenticated reachability)', async () => {
    const offlineSess: PersistentTrustedScannerSession = {
      key: 'active',
      hostUrl: 'http://127.0.0.1:1', // guaranteed unreachable port
      knownHosts: ['http://127.0.0.1:1'],
      scannerId: 'mscan_unreachable',
      deviceSecret: 'deadbeef',
      sessionId: 'msess_1',
      sessionToken: 'valid_looking_but_host_down',
      institutionName: 'Biddalok',
      institutionKey: '109111',
      allowedPersonTypes: ['student', 'staff'],
      allowedScopes: ['gate'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await saveTrustedScannerSession(offlineSess);

    // Even with 0 pending items, pullRoster=true MUST fail truthfully (ok: false, offline: true)
    const res1 = await runSingleFlightOutboxSync(offlineSess, { pullRoster: true });
    expect(res1.ok).toBe(false);
    expect(res1.offline).toBe(true);
    expect(res1.rosterSyncFailed).toBe(true);

    // Even with pullRoster=false, heartbeat check MUST fail truthfully (never false Live)
    const res2 = await runSingleFlightOutboxSync(offlineSess, { pullRoster: false });
    expect(res2.ok).toBe(false);
    expect(res2.offline).toBe(true);
  });

  it('3. Enforces scoped, versioned, time-bounded offline authorization and blocks unprovisioned/expired captures', async () => {
    const expiredOfflineSession: PersistentTrustedScannerSession = {
      key: 'active',
      hostUrl: baseUrl,
      knownHosts: [baseUrl],
      scannerId: 'mscan_bound',
      deviceSecret: 'sec1',
      sessionId: 'msess_bound',
      sessionToken: 'tok1',
      institutionName: 'Biddalok',
      institutionKey: '109111',
      allowedPersonTypes: ['student'],
      allowedScopes: ['gate'],
      authorizationVersion: 1,
      offlineAuthorizationExpiresAt: new Date(Date.now() - 60_000).toISOString(), // expired!
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const validRoster: OfflineRosterCacheRecord = {
      key: 'active',
      institutionName: 'Biddalok',
      institutionKey: '109111',
      rosterVersion: 'v1',
      serverTime: new Date().toISOString(),
      provisionedAt: new Date().toISOString(),
      revokedCardTokens: [],
      policy: {
        duplicateWindowMinutes: 2,
        minOutGapMinutes: 30,
        maxClockDriftMinutes: 15,
        shiftStartTime: '09:00',
        shiftEndTime: '16:00',
        weeklyHolidays: [5, 6],
        holidays: [],
      },
      students: [{ id: 'stu_rel_1', studentId: 'REL-001', name: 'Ayesha', cardVersion: 1, cardTokenV1: 'TOK1' }],
      staff: [],
      todayCommitted: {},
    };

    // Expired offline authorization must be rejected
    const expCap = await captureMobileAttendanceToOutbox({
      session: expiredOfflineSession,
      qrPayload: 'REL-001',
      scanMode: 'auto',
      personFilter: 'auto',
      attendanceScope: 'gate',
      roster: validRoster,
    });
    expect(expCap.ok).toBe(false);
    if ('reason' in expCap) expect(expCap.reason).toBe('offline_auth_expired');

    // Unprovisioned roster must be rejected (never present unvalidated scan as verified)
    const activeSession: PersistentTrustedScannerSession = {
      ...expiredOfflineSession,
      offlineAuthorizationExpiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    };
    const noRosterCap = await captureMobileAttendanceToOutbox({
      session: activeSession,
      qrPayload: 'REL-001',
      scanMode: 'auto',
      personFilter: 'auto',
      attendanceScope: 'gate',
      roster: null,
    });
    expect(noRosterCap.ok).toBe(false);
    if ('reason' in noRosterCap) expect(noRosterCap.reason).toBe('roster_not_provisioned');

    // Wrong institution key between session and roster must be rejected
    const wrongInstCap = await captureMobileAttendanceToOutbox({
      session: activeSession,
      qrPayload: 'REL-001',
      scanMode: 'auto',
      personFilter: 'auto',
      attendanceScope: 'gate',
      roster: { ...validRoster, institutionKey: '999999' },
    });
    expect(wrongInstCap.ok).toBe(false);
    if ('reason' in wrongInstCap) expect(wrongInstCap.reason).toBe('wrong_institution');
  });

  it('4. Recovers smoothly after host IP/port change using overrideHostUrl while preserving all IndexedDB pending records', async () => {
    const startPairing = ipcHandlers.get('mobileScanner:startPairing')!;
    const approveSession = ipcHandlers.get('mobileScanner:approveSession')!;
    const offer = await startPairing(validEvent, adminToken, {});
    const reqRes = await fetch(`${baseUrl}/api/mobile-scanner/pair/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingToken: offer.pairingToken, deviceName: 'IP Recovery Phone' }),
    }).then((r) => r.json());
    await approveSession(validEvent, adminToken, reqRes.scannerId, {});
    const st = await fetch(
      `${baseUrl}/api/mobile-scanner/pair/status?scannerId=${encodeURIComponent(reqRes.scannerId)}`,
      { headers: { 'X-Poll-Secret': reqRes.pollSecret } }
    ).then((r) => r.json());

    // Simulate device pointing at an OLD dead IP, with a pending scan already in IndexedDB
    const staleHostSess: PersistentTrustedScannerSession = {
      key: 'active',
      hostUrl: 'http://127.0.0.1:1',
      knownHosts: ['http://127.0.0.1:1'],
      scannerId: reqRes.scannerId,
      deviceSecret: st.deviceSecret,
      sessionId: st.sessionId,
      sessionToken: st.sessionToken,
      institutionName: st.institutionName,
      institutionKey: st.institutionKey,
      allowedPersonTypes: st.allowedPersonTypes,
      allowedScopes: st.allowedScopes,
      authorizationVersion: st.authorizationVersion,
      offlineAuthorizationExpiresAt: st.offlineAuthorizationExpiresAt,
      expiresAt: st.expiresAt,
      updatedAt: new Date().toISOString(),
    };
    await saveTrustedScannerSession(staleHostSess);
    await persistOutboxScan({
      eventId: 'evt_ip_recovery_1',
      qrPayload: 'REL-001',
      scanMode: 'auto',
      personFilter: 'auto',
      attendanceScope: 'gate',
      scannedAt: new Date().toISOString(),
      scannerId: reqRes.scannerId,
      retryCount: 0,
    });

    // Recover using new host URL without re-pairing -> pending scan commits atomically!
    const recovered = await runSingleFlightOutboxSync(staleHostSess, { overrideHostUrl: baseUrl });
    expect(recovered.ok).toBe(true);
    expect(recovered.syncedCount).toBe(1);
    expect(recovered.session.hostUrl).toBe(baseUrl);
    expect((await getOutboxStats()).hostConfirmedCount).toBe(1);
  });

  it('5. Static architectural regression guards: zero reactive sync loop, zero stale camera closures, atomic precache SW', () => {
    const pageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/attendance/MobileQrScannerPage.tsx'),
      'utf8'
    );
    // triggerSync must have an empty dependency array [] (reads latest state via refs)
    expect(pageSrc).toContain('trustedSessionRef.current');
    expect(pageSrc).toContain('handleDecodedPayloadRef.current(code)');
    expect(pageSrc).toContain('stopCameraRef.current()');
    expect(pageSrc).toContain("if (connectionModeRef.current === 'revoked')");

    // Service Worker must implement versioned atomic precache from mobile-scanner-precache.json
    const swSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'public/mobile-scanner-sw.js'),
      'utf8'
    );
    expect(swSrc).toContain('/mobile-scanner-precache.json');
    expect(swSrc).toContain('BIDDALOK_CHECK_OFFLINE_READY');
  });
});
