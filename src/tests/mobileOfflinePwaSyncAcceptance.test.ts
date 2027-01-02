import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Module from 'module';
import {
  exportPendingOutboxForMigration,
  getOutboxStats,
  importPendingOutboxForMigration,
  listRejectedOrConflictOutbox,
  migrateLegacyLocalStorageScannerData,
  mobileScannerDb,
  persistOutboxScan,
  recoverInterruptedSyncingEvents,
  saveOfflineRosterCache,
  saveTrustedScannerSession,
  type PersistentTrustedScannerSession,
} from '../db/mobileScannerOutboxDb';
import {
  captureMobileAttendanceToOutbox,
  pullIncrementalRosterBootstrap,
  renewTrustedScannerSession,
  runSingleFlightOutboxSync,
} from '../services/attendance/mobileScannerService';

describe('Mobile Attendance PWA — Continuous Auto Scan, Persistent Trust, >1000 Offline Outbox & Bidirectional Sync Acceptance', () => {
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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-pwa-accept-'));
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

    // Setup authorized admin session for IPC
    const setup = ipcHandlers.get('auth:setup')!;
    const authRes = setup(validEvent, 'principal_pwa', ['Pwa', 'Accept', '2027'].join('-'));
    adminToken = authRes.token;

    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('institution', ?)").run(
      JSON.stringify({ id: 'inst_pwa', name: 'Biddalok Model School', nameBn: 'বিদ্যালোক মডেল স্কুল', eiin: '108999' })
    );
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('attendanceQrSecret', ?)").run(
      JSON.stringify('secret_pwa_test_2027')
    );

    // Seed 120 active students so we can run 100+ consecutive unique scans
    const insertStu = db.prepare('INSERT OR REPLACE INTO students (id, name, rawJson) VALUES (?, ?, ?)');
    for (let i = 1; i <= 120; i += 1) {
      const id = `stu_pwa_${String(i).padStart(3, '0')}`;
      const stu = {
        id,
        studentId: `S2027-${String(i).padStart(3, '0')}`,
        roll: String(i).padStart(2, '0'),
        name: `Student ${i}`,
        nameBn: `শিক্ষার্থী ${i}`,
        classId: 'cls_6',
        class: 'Class 6',
        sectionId: 'sec_a',
        section: 'A',
        status: 'active',
        idCardVersion: 1,
      };
      insertStu.run(id, stu.name, JSON.stringify(stu));
    }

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

  async function pairAndApproveTestDevice(deviceName = 'Gate Android PWA'): Promise<PersistentTrustedScannerSession> {
    const startPairing = ipcHandlers.get('mobileScanner:startPairing')!;
    const approveSession = ipcHandlers.get('mobileScanner:approveSession')!;
    const offer = await startPairing(validEvent, adminToken, {});
    const reqRes = await fetch(`${baseUrl}/api/mobile-scanner/pair/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingToken: offer.pairingToken, deviceName }),
    }).then((r) => r.json());
    expect(reqRes.ok).toBe(true);

    await approveSession(validEvent, adminToken, reqRes.scannerId, {
      allowedPersonTypes: ['student', 'staff'],
      allowedScopes: ['gate', 'class', 'staff_inout'],
    });

    const st = await fetch(
      `${baseUrl}/api/mobile-scanner/pair/status?scannerId=${encodeURIComponent(reqRes.scannerId)}`,
      { headers: { 'X-Poll-Secret': reqRes.pollSecret } }
    ).then((r) => r.json());
    expect(st.ok).toBe(true);
    expect(st.status).toBe('approved');
    expect(st.sessionToken).toBeTruthy();
    expect(st.deviceSecret).toBeTruthy();

    // Second status poll must NOT re-expose plaintext deviceSecret
    const st2 = await fetch(
      `${baseUrl}/api/mobile-scanner/pair/status?scannerId=${encodeURIComponent(reqRes.scannerId)}`,
      { headers: { 'X-Poll-Secret': reqRes.pollSecret } }
    ).then((r) => r.json());
    expect(st2.deviceSecret).toBeUndefined();

    const sess: PersistentTrustedScannerSession = {
      key: 'active',
      hostUrl: baseUrl,
      knownHosts: [baseUrl],
      scannerId: reqRes.scannerId,
      deviceSecret: st.deviceSecret,
      sessionId: st.sessionId,
      sessionToken: st.sessionToken,
      institutionName: st.institutionName,
      institutionKey: st.institutionKey,
      allowedPersonTypes: st.allowedPersonTypes,
      allowedScopes: st.allowedScopes,
      allowedClassIds: st.allowedClassIds,
      expiresAt: st.expiresAt,
      updatedAt: new Date().toISOString(),
    };
    await saveTrustedScannerSession(sess);
    return sess;
  }

  it('serves dedicated PWA manifest and scoped service worker while blocking unrelated ERP files', async () => {
    const distDir = path.resolve(process.cwd(), 'dist');
    const hasManifest = fs.existsSync(path.join(distDir, 'mobile-scanner.webmanifest'));
    const hasSw = fs.existsSync(path.join(distDir, 'mobile-scanner-sw.js'));
    if (hasManifest) {
      const mRes = await fetch(`${baseUrl}/mobile-scanner.webmanifest`);
      expect(mRes.status).toBe(200);
      expect(mRes.headers.get('content-type')).toContain('application/manifest+json');
      const manifest = await mRes.json();
      expect(manifest.start_url).toBe('/mobile-scanner');
      expect(manifest.display).toBe('standalone');
    }
    if (hasSw) {
      const swRes = await fetch(`${baseUrl}/mobile-scanner-sw.js`);
      expect(swRes.status).toBe(200);
      expect(swRes.headers.get('content-type')).toContain('application/javascript');
      expect(swRes.headers.get('service-worker-allowed')).toBe('/');
    }

    // Main ERP SW & manifest must remain strictly blocked
    expect((await fetch(`${baseUrl}/sw.js`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/manifest.webmanifest`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/index.html`)).status).toBe(404);
  });

  it('persists trusted devices across host restart, renews expired sessions automatically without re-pairing, and blocks revoked devices', async () => {
    const sess = await pairAndApproveTestDevice('Persistent Gate Phone');

    // Simulate full PC/app restart: stop server, wipe in-memory maps, auto-start from SQLite
    await serverMod.shutdownMobileScannerServer();
    serverMod.__testExports.scannerSessions.clear();
    serverMod.__testExports.tokenToScannerId.clear();

    const autoStarted = await serverMod.autoStartMobileScannerBridgeIfConfigured();
    expect(autoStarted.started).toBe(true);
    baseUrl = `http://127.0.0.1:${autoStarted.port}`;

    // Force-expire short-lived sessionToken and renew automatically using persisted deviceSecret
    const expiredSess: PersistentTrustedScannerSession = {
      ...sess,
      hostUrl: baseUrl,
      knownHosts: [baseUrl],
      sessionToken: 'expired_token_value',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    };
    const renewed = await renewTrustedScannerSession(expiredSess);
    expect(renewed.ok).toBe(true);
    expect(renewed.session?.sessionToken).toBeTruthy();
    expect(renewed.session?.sessionToken).not.toBe('expired_token_value');

    // Permanently revoke device on desktop host -> renewal must fail with revoked: true
    const revokeSession = ipcHandlers.get('mobileScanner:revokeSession')!;
    await revokeSession(validEvent, adminToken, sess.scannerId);

    const afterRevoke = await renewTrustedScannerSession(renewed.session!);
    expect(afterRevoke.ok).toBe(false);
    expect(afterRevoke.revoked).toBe(true);
  });

  it('executes 100 consecutive automatic offline QR scans using provisioned roster, blocks premature OUT, and syncs all 100 atomically', async () => {
    const sess = await pairAndApproveTestDevice('100-Scan Gate Phone');

    // Provision minimal authorized roster & policy
    const boot = await pullIncrementalRosterBootstrap(sess);
    expect(boot.ok).toBe(true);
    expect(boot.roster?.students.length).toBe(120);
    // Security check: raw QR secret is NEVER sent to mobile device
    expect(JSON.stringify(boot.roster)).not.toContain('secret_pwa_test_2027');

    // Incremental pull with unchanged version returns unchanged: true
    const boot2 = await pullIncrementalRosterBootstrap(sess, boot.roster?.rosterVersion);
    expect(boot2.ok).toBe(true);
    expect(boot2.unchanged).toBe(true);

    // Capture 100 consecutive unique student scans 100% offline (zero photo capture, zero manual click)
    const nowIso = new Date().toISOString();
    for (let i = 1; i <= 100; i += 1) {
      const stu = boot.roster!.students[i - 1];
      const qr = `BDLK:2:${boot.roster!.institutionKey}:STU:${stu.cardVersion}:${stu.cardTokenV2}`;
      const cap = await captureMobileAttendanceToOutbox({
        session: sess,
        qrPayload: qr,
        scanMode: 'auto',
        personFilter: 'auto',
        attendanceScope: 'gate',
        roster: boot.roster!,
        scannedAt: nowIso,
      });
      expect(cap.ok).toBe(true);
      if (cap.ok) {
        expect(cap.duplicate).toBe(false);
        expect(cap.localValidated).toBe(true);
      }
    }

    // Accidental premature OUT for student 1 immediately after IN must be blocked offline
    const stu1 = boot.roster!.students[0];
    const qr1 = `BDLK:2:${boot.roster!.institutionKey}:STU:${stu1.cardVersion}:${stu1.cardTokenV2}`;
    const prematureOut = await captureMobileAttendanceToOutbox({
      session: sess,
      qrPayload: qr1,
      scanMode: 'out',
      personFilter: 'auto',
      attendanceScope: 'gate',
      roster: boot.roster!,
      scannedAt: new Date(Date.now() + 3 * 60_000).toISOString(),
    });
    expect(prematureOut.ok).toBe(false);
    if ('reason' in prematureOut) expect(prematureOut.reason).toBe('premature_out');

    // Run 3 overlapping single-flight sync calls concurrently -> all 100 committed cleanly
    const [r1, r2, r3] = await Promise.all([
      runSingleFlightOutboxSync(sess, { batchSize: 50 }),
      runSingleFlightOutboxSync(sess, { batchSize: 50 }),
      runSingleFlightOutboxSync(sess, { batchSize: 50 }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);

    const finalStats = await getOutboxStats();
    expect(finalStats.pendingCount).toBe(0);
    expect(finalStats.hostConfirmedCount).toBe(100);
  });

  it('stores >1,000 pending events in IndexedDB without silent 500-record truncation, migrates legacy localStorage, and supports lossless origin export/import', async () => {
    const nowIso = new Date().toISOString();
    for (let i = 1; i <= 1100; i += 1) {
      await persistOutboxScan({
        eventId: `evt_bulk_${i}`,
        qrPayload: `S2027-${String((i % 120) + 1).padStart(3, '0')}`,
        scanMode: 'auto',
        personFilter: 'auto',
        attendanceScope: 'gate',
        scannedAt: nowIso,
        scannerId: 'mscan_bulk',
        retryCount: 0,
      });
    }
    const stats = await getOutboxStats();
    expect(stats.pendingCount).toBe(1100);
    expect(stats.totalCaptured).toBe(1100);

    // Export for HTTP->HTTPS origin migration, clear DB, and restore losslessly
    const exported = await exportPendingOutboxForMigration();
    await mobileScannerDb.outbox.clear();
    expect((await getOutboxStats()).totalCaptured).toBe(0);

    const imported = await importPendingOutboxForMigration(exported);
    expect(imported.imported).toBe(1100);
    expect((await getOutboxStats()).pendingCount).toBe(1100);

    // Legacy localStorage migration test
    const memStore = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => memStore.set(k, v),
      removeItem: (k: string) => memStore.delete(k),
    };
    localStorage.setItem(
      'biddalok_mobile_qr_queue_v1',
      JSON.stringify([
        { eventId: 'legacy_evt_1', qrPayload: 'S2027-001', scanMode: 'auto', personFilter: 'auto', attendanceScope: 'gate', scannedAt: nowIso, retryCount: 0 },
        { eventId: 'legacy_evt_2', qrPayload: 'S2027-002', scanMode: 'auto', personFilter: 'auto', attendanceScope: 'gate', scannedAt: nowIso, retryCount: 0 },
      ])
    );
    const mig = await migrateLegacyLocalStorageScannerData();
    expect(mig.migratedEvents).toBe(2);
    expect(localStorage.getItem('biddalok_mobile_qr_queue_v1')).toBeNull();
    expect((await getOutboxStats()).pendingCount).toBe(1102);
  });

  it('recovers interrupted syncing events, enforces durable host deduplication across restarts (lost ACK), and preserves clock-drift conflicts for review', async () => {
    const sess = await pairAndApproveTestDevice('Resilient Sync Phone');

    // 1. Interrupted mid-flight event stuck in 'syncing' recovers to 'pending'
    await persistOutboxScan({
      eventId: 'evt_interrupted_1',
      qrPayload: 'S2027-105',
      scanMode: 'auto',
      personFilter: 'auto',
      attendanceScope: 'gate',
      scannedAt: new Date().toISOString(),
      scannerId: sess.scannerId,
      syncStatus: 'syncing',
      retryCount: 0,
    });
    const recovered = await recoverInterruptedSyncingEvents();
    expect(recovered).toBe(1);

    // 2. Future clock-drift event (+2 hours) must be flagged as 'conflict' and preserved for review
    await persistOutboxScan({
      eventId: 'evt_future_clock_1',
      qrPayload: 'S2027-106',
      scanMode: 'auto',
      personFilter: 'auto',
      attendanceScope: 'gate',
      scannedAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
      scannerId: sess.scannerId,
      retryCount: 0,
    });

    const sync1 = await runSingleFlightOutboxSync(sess);
    expect(sync1.ok).toBe(true);
    expect(sync1.syncedCount).toBe(1);
    expect(sync1.rejectedCount).toBe(1);

    const conflicts = await listRejectedOrConflictOutbox();
    expect(conflicts.some((c) => c.eventId === 'evt_future_clock_1' && c.syncStatus === 'conflict' && c.errorReason === 'clock_drift_future')).toBe(true);

    // 3. Simulate lost ACK + full host restart (clear in-memory processedEventIds) and re-send evt_interrupted_1
    serverMod.__testExports.processedEventIds.clear();
    const retryResp = await fetch(`${baseUrl}/api/mobile-scanner/sync-batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sync1.session.sessionToken}`,
      },
      body: JSON.stringify({
        items: [
          {
            eventId: 'evt_interrupted_1',
            qrPayload: 'S2027-105',
            scanMode: 'auto',
            personFilter: 'auto',
            attendanceScope: 'gate',
            scannedAt: new Date().toISOString(),
            retryCount: 1,
          },
        ],
      }),
    }).then((r) => r.json());

    expect(retryResp.ok).toBe(true);
    expect(retryResp.acks[0].committed).toBe(true);
    expect(retryResp.acks[0].duplicate).toBe(true);
  });
});
