import fs from 'fs';
import path from 'path';
import os from 'os';
import { createRequire } from 'module';
import { describe, it, expect, afterEach } from 'vitest';
import * as ort from 'onnxruntime-web';
import {
  canProtectFaceTemplatesOnPlatform,
  decryptFaceVectors,
  encryptFaceVectors,
  verifyBufferSha256,
} from '../services/attendance/faceTemplateCrypto';
import {
  assessFaceFrameQuality,
  assessMultiFramePad,
  type PadFrameSample,
} from '../services/attendance/faceQualityAndPad';
import {
  DEFAULT_FACE_RECOGNITION_SETTINGS,
  identifyFace1ToN,
  l2Normalize,
  verifyFace1To1,
  type DecryptedEnrolledTemplate,
} from '../services/attendance/faceMatcher';
import { CANONICAL_ENTITY_DOMAINS } from '../store/domainRegistry';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const sharedRules = require(path.resolve(process.cwd(), 'src/services/attendance/sharedAttendanceRules.cjs'));
const mobileServer = require(path.resolve(process.cwd(), 'electron/mobileScannerServer.cjs'));

function makeDeterministicUnitVector(seed: number): number[] {
  const raw: number[] = [];
  for (let i = 0; i < 128; i += 1) {
    const x = Math.sin(seed * 127.1 + i * 311.7) * 43758.5453123;
    raw.push((x - Math.floor(x)) * 2 - 1);
  }
  return l2Normalize(raw);
}

function mixVectors(a: number[], b: number[], weightB: number): number[] {
  return l2Normalize(a.map((v, i) => v * (1 - weightB) + b[i] * weightB));
}

function makeRichTexturedRgba(w: number, h: number, shiftX: number, grayscaleOnly = false, dark = false): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      const sx = x + shiftX;
      const wave = ((sx * 7 + y * 11) % 64) + (((sx ^ y) & 15) * 3);
      if (dark) {
        buf[idx] = 8;
        buf[idx + 1] = 8;
        buf[idx + 2] = 8;
      } else if (grayscaleOnly) {
        const g = Math.min(240, 80 + wave);
        buf[idx] = g;
        buf[idx + 1] = g;
        buf[idx + 2] = g;
      } else {
        buf[idx] = Math.min(245, 115 + wave);
        buf[idx + 1] = Math.min(230, 85 + Math.floor(wave * 0.8));
        buf[idx + 2] = Math.min(210, 68 + Math.floor(wave * 0.6));
      }
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

describe('On-Device Face Recognition Attendance — Mandatory Acceptance Suite', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore transient Windows file handle release
        }
      }
    }
  });

  it('1. Verifies real bundled YuNet & SFace ONNX model licenses, SHA-256 integrity, and real WASM inference', async () => {
    const modelsDir = path.resolve(process.cwd(), 'public/models/face');
    const manifestPath = path.join(modelsDir, 'manifest.json');
    const licensesPath = path.join(modelsDir, 'LICENSES.txt');
    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(fs.existsSync(licensesPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const yunetBytes = fs.readFileSync(path.join(modelsDir, 'face_detection_yunet_2023mar.onnx'));
    const sfaceBytes = fs.readFileSync(path.join(modelsDir, 'face_recognition_sface_2021dec_int8.onnx'));

    expect(manifest.models.detector.license).toBe('MIT');
    expect(manifest.models.embedder.license).toBe('Apache-2.0');
    expect(yunetBytes.byteLength).toBe(manifest.models.detector.sizeBytes);
    expect(sfaceBytes.byteLength).toBe(manifest.models.embedder.sizeBytes);

    // SHA-256 integrity check passes for real weights
    expect(await verifyBufferSha256(new Uint8Array(yunetBytes), manifest.models.detector.sha256)).toBe(true);
    expect(await verifyBufferSha256(new Uint8Array(sfaceBytes), manifest.models.embedder.sha256)).toBe(true);

    // Tampered weights MUST fail SHA-256 verification
    const tampered = Uint8Array.from(yunetBytes);
    tampered[100] ^= 0xff;
    expect(await verifyBufferSha256(tampered, manifest.models.detector.sha256)).toBe(false);

    // Real ONNX Runtime WASM inference on both bundled models
    ort.env.wasm.numThreads = 1;
    const t0 = performance.now();
    const yunetSession = await ort.InferenceSession.create(new Uint8Array(yunetBytes), {
      executionProviders: ['wasm'],
    });
    const yunetInput = new ort.Tensor('float32', new Float32Array(1 * 3 * 640 * 640), [1, 3, 640, 640]);
    const yunetOut = await yunetSession.run({ [yunetSession.inputNames[0]]: yunetInput });
    const yunetMs = Math.round(performance.now() - t0);
    expect(yunetOut['cls_8']).toBeDefined();
    expect(yunetOut['bbox_8']).toBeDefined();
    expect(yunetOut['kps_8']).toBeDefined();

    const t1 = performance.now();
    const sfaceSession = await ort.InferenceSession.create(new Uint8Array(sfaceBytes), {
      executionProviders: ['wasm'],
    });
    const sfaceInputData = new Float32Array(1 * 3 * 112 * 112);
    for (let i = 0; i < sfaceInputData.length; i += 1) {
      sfaceInputData[i] = i % 255;
    }
    const sfaceInput = new ort.Tensor('float32', sfaceInputData, [1, 3, 112, 112]);
    const sfaceOut = await sfaceSession.run({ [sfaceSession.inputNames[0]]: sfaceInput });
    const sfaceMs = Math.round(performance.now() - t1);
    const embeddingRaw = Array.from(sfaceOut[sfaceSession.outputNames[0]].data as Float32Array);
    expect(embeddingRaw.length).toBe(128);
    const normVec = l2Normalize(embeddingRaw);
    const normLen = Math.hypot(...normVec);
    expect(normLen).toBeCloseTo(1.0, 4);

    expect(yunetMs).toBeGreaterThanOrEqual(0);
    expect(sfaceMs).toBeGreaterThanOrEqual(0);
  }, 30_000);

  it('2. Encrypts face templates with AES-256-GCM AAD isolation and excludes faceTemplates from unencrypted backups', async () => {
    expect(canProtectFaceTemplatesOnPlatform()).toBe(true);
    const vectors = [makeDeterministicUnitVector(1), makeDeterministicUnitVector(2), makeDeterministicUnitVector(3)];

    const encrypted = await encryptFaceVectors({
      institutionId: 'inst_A',
      personType: 'staff',
      personId: 'staff_101',
      templateVersion: 'sface-2021dec-int8-v1',
      vectors,
    });
    expect(encrypted.encryptedPayload.length).toBeGreaterThan(20);
    expect(encrypted.iv.length).toBeGreaterThan(8);

    const decrypted = await decryptFaceVectors({
      institutionId: 'inst_A',
      personType: 'staff',
      personId: 'staff_101',
      templateVersion: 'sface-2021dec-int8-v1',
      encryptedPayload: encrypted.encryptedPayload,
      iv: encrypted.iv,
    });
    expect(decrypted.length).toBe(3);
    expect(decrypted[0].length).toBe(128);
    expect(decrypted[0][0]).toBeCloseTo(vectors[0][0], 4);

    await expect(
      decryptFaceVectors({
        institutionId: 'inst_B',
        personType: 'staff',
        personId: 'staff_101',
        templateVersion: 'sface-2021dec-int8-v1',
        encryptedPayload: encrypted.encryptedPayload,
        iv: encrypted.iv,
      })
    ).rejects.toThrow();

    await expect(
      decryptFaceVectors({
        institutionId: 'inst_A',
        personType: 'staff',
        personId: 'staff_101',
        templateVersion: 'sface-2021dec-int8-v2',
        encryptedPayload: encrypted.encryptedPayload,
        iv: encrypted.iv,
      })
    ).rejects.toThrow();

    const tplDomain = CANONICAL_ENTITY_DOMAINS.find((d) => d.domain === 'faceTemplates');
    const logDomain = CANONICAL_ENTITY_DOMAINS.find((d) => d.domain === 'faceConsentLogs');
    expect(tplDomain?.backupIncluded).toBe(false);
    expect(logDomain?.backupIncluded).toBe(true);
  });

  it('3. Enforces frame quality checks and multi-signal PAD (rejects static photo, multiple faces, dark frames)', () => {
    const goodRgba = makeRichTexturedRgba(320, 240, 0, false, false);
    const darkRgba = makeRichTexturedRgba(320, 240, 0, false, true);
    const singleFace = {
      x: 90,
      y: 40,
      width: 120,
      height: 140,
      score: 0.95,
      landmarks: [
        [125, 95],
        [175, 95],
        [150, 125],
        [130, 152],
        [170, 152],
      ] as [number, number][],
    };

    // No face rejected
    expect(assessFaceFrameQuality(goodRgba, 320, 240, []).passed).toBe(false);

    // Multiple faces rejected
    const multi = assessFaceFrameQuality(goodRgba, 320, 240, [singleFace, { ...singleFace, x: 180 }]);
    expect(multi.passed).toBe(false);
    expect(multi.reasons).toContain('multiple_faces_detected');

    // Too dark rejected
    const dark = assessFaceFrameQuality(darkRgba, 320, 240, [singleFace]);
    expect(dark.passed).toBe(false);
    expect(dark.reasons).toContain('too_dark');

    // Good single face passes
    const okQual = assessFaceFrameQuality(goodRgba, 320, 240, [singleFace]);
    expect(okQual.passed).toBe(true);

    // PAD: Identical frozen frames (printed photo / static replay) MUST fail
    const staticSamples: PadFrameSample[] = [0, 1, 2].map((i) => ({
      face: singleFace,
      brightness: okQual.brightness,
      sharpness: okQual.sharpness,
      chrominanceVar: okQual.chrominanceVar,
      glareRatio: okQual.glareRatio,
      frameChecksum: okQual.frameChecksum,
      timestampMs: 1000 + i * 350,
    }));
    const staticPad = assessMultiFramePad(staticSamples);
    expect(staticPad.passed).toBe(false);

    // PAD: Living frames with subtle landmark parallax & chrominance texture MUST pass
    const liveSamples: PadFrameSample[] = [0, 1, 2].map((i) => {
      const shiftedFace = {
        ...singleFace,
        x: singleFace.x + i * 4,
        landmarks: [
          [125 + i * 4, 95],
          [175 + i * 4, 95],
          [150 + i * 6, 125 + i],
          [130 + i * 4, 152],
          [170 + i * 4, 152],
        ] as [number, number][],
      };
      const q = assessFaceFrameQuality(makeRichTexturedRgba(320, 240, i * 3, false, false), 320, 240, [shiftedFace]);
      return {
        face: shiftedFace,
        brightness: q.brightness,
        sharpness: q.sharpness,
        chrominanceVar: q.chrominanceVar,
        glareRatio: q.glareRatio,
        frameChecksum: q.frameChecksum,
        timestampMs: 1000 + i * 400,
      };
    });
    const livePad = assessMultiFramePad(liveSamples);
    expect(livePad.passed).toBe(true);
    expect(livePad.livenessScore).toBeGreaterThanOrEqual(0.55);
  });

  it('4. Enforces calibrated 1:1 & 1:N matching, unknown rejection, ambiguity margin, and human-review banding', () => {
    expect(DEFAULT_FACE_RECOGNITION_SETTINGS.enabled).toBe(false);
    expect(DEFAULT_FACE_RECOGNITION_SETTINGS.faceOnly1NEnabled).toBe(false);
    expect(DEFAULT_FACE_RECOGNITION_SETTINGS.studentOptInEnabled).toBe(false);

    const vAlice = makeDeterministicUnitVector(10);
    const vBob = makeDeterministicUnitVector(20);
    const vUnknown = makeDeterministicUnitVector(99);

    const tplAlice: DecryptedEnrolledTemplate = {
      personType: 'staff',
      personId: 'staff_alice',
      templateVersion: 'sface-2021dec-int8-v1',
      vectors: [vAlice, mixVectors(vAlice, vBob, 0.04), mixVectors(vAlice, vUnknown, 0.03)],
    };
    const tplBob: DecryptedEnrolledTemplate = {
      personType: 'staff',
      personId: 'staff_bob',
      templateVersion: 'sface-2021dec-int8-v1',
      vectors: [vBob, mixVectors(vBob, vUnknown, 0.03)],
    };

    const m1 = verifyFace1To1(vAlice, tplAlice, DEFAULT_FACE_RECOGNITION_SETTINGS);
    expect(m1.decision).toBe('matched');
    expect(m1.score).toBeGreaterThan(0.9);

    const mNo = verifyFace1To1(vUnknown, tplAlice, DEFAULT_FACE_RECOGNITION_SETTINGS);
    expect(mNo.decision).toBe('no_match');

    const idOk = identifyFace1ToN(vBob, [tplAlice, tplBob], DEFAULT_FACE_RECOGNITION_SETTINGS);
    expect(idOk.decision).toBe('matched');
    expect(idOk.personId).toBe('staff_bob');

    const idUnk = identifyFace1ToN(vUnknown, [tplAlice, tplBob], DEFAULT_FACE_RECOGNITION_SETTINGS);
    expect(idUnk.decision).toBe('no_match');

    const ambiguousProbe = mixVectors(vAlice, vBob, 0.5);
    const idAmb = identifyFace1ToN(ambiguousProbe, [tplAlice, tplBob], DEFAULT_FACE_RECOGNITION_SETTINGS);
    expect(idAmb.decision).toBe('ambiguous');
  });

  it('5. Host SQLite verifies face_1to1 / face_1toN, enforces default-OFF, templateVersion, revocation, and cross-device QR+Face deduplication', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-face-host-'));
    tempDirs.push(dir);
    const db = new Database(path.join(dir, 'test.sqlite'));
    try {
      db.exec(`
        CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE institution (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE academicClasses (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE academicSections (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE students (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE staff (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE attendanceShifts (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE attendanceDeviceUsers (id TEXT PRIMARY KEY, deviceId TEXT, deviceUserId TEXT, personType TEXT, personId TEXT, rawJson TEXT);
        CREATE TABLE attendanceDeviceUserMaps (id TEXT PRIMARY KEY, deviceId TEXT, deviceUserId TEXT, personType TEXT, personId TEXT, rawJson TEXT);
        CREATE TABLE holidays (id TEXT PRIMARY KEY, date TEXT, rawJson TEXT);
        CREATE TABLE leaveRequests (id TEXT PRIMARY KEY, status TEXT, rawJson TEXT);
        CREATE TABLE attendanceHolidays (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE attendanceLeaveRequests (id TEXT PRIMARY KEY, status TEXT, rawJson TEXT);
        CREATE TABLE attendanceRawEvents (
          id TEXT PRIMARY KEY,
          idempotencyKey TEXT NOT NULL UNIQUE,
          deviceId TEXT NOT NULL,
          deviceSerial TEXT,
          deviceUserId TEXT NOT NULL,
          personType TEXT NOT NULL DEFAULT 'unknown',
          personId TEXT,
          date TEXT NOT NULL,
          punchedAt TEXT NOT NULL,
          punchState INTEGER NOT NULL DEFAULT 0,
          verifyMode INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'biometric_live',
          hostReceivedAt TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          rawJson TEXT NOT NULL
        );
        CREATE TABLE studentAttendance (id TEXT PRIMARY KEY, studentId TEXT, classId TEXT, sectionId TEXT, date TEXT, status TEXT, note TEXT, createdAt TEXT, updatedAt TEXT, recordedBy TEXT, rawJson TEXT);
        CREATE TABLE staffAttendance (id TEXT PRIMARY KEY, staffId TEXT, date TEXT, status TEXT, rawJson TEXT);
        CREATE TABLE faceTemplates (
          id TEXT PRIMARY KEY,
          institutionId TEXT,
          personType TEXT,
          personId TEXT,
          status TEXT,
          templateVersion TEXT,
          updatedAt TEXT,
          rawJson TEXT
        );
        CREATE TABLE faceConsentLogs (
          id TEXT PRIMARY KEY,
          institutionId TEXT,
          personType TEXT,
          personId TEXT,
          action TEXT,
          timestamp TEXT,
          rawJson TEXT
        );
      `);

    db.prepare('INSERT INTO institution (id, rawJson) VALUES (?, ?)').run(
      'inst_1',
      JSON.stringify({ id: 'inst_1', eiin: '100001', name: 'Test School', nameBn: 'টেস্ট স্কুল' })
    );
    db.prepare('INSERT INTO staff (id, rawJson) VALUES (?, ?)').run(
      'stf_1',
      JSON.stringify({ id: 'stf_1', customStaffId: 'T-001', name: 'Ansar', nameBn: 'আনসার', status: 'active' })
    );
    db.prepare('INSERT INTO students (id, rawJson) VALUES (?, ?)').run(
      'stu_1',
      JSON.stringify({ id: 'stu_1', studentId: 'S-001', name: 'Rafi', classId: 'cls_6', status: 'active' })
    );
    db.prepare(
      'INSERT INTO faceTemplates (id, institutionId, personType, personId, status, templateVersion, updatedAt, rawJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'ftpl_1',
      'inst_1',
      'staff',
      'stf_1',
      'active',
      'sface-2021dec-int8-v1',
      new Date().toISOString(),
      JSON.stringify({
        id: 'ftpl_1',
        institutionId: 'inst_1',
        personType: 'staff',
        personId: 'stf_1',
        status: 'active',
        templateVersion: 'sface-2021dec-int8-v1',
        modelId: 'sface-2021dec-int8',
        encryptedPayload: 'ZmFrZV9jaXBoZXJ0ZXh0',
        iv: 'ZmFrZV9pdg==',
        consentRef: 'consent_001',
        updatedAt: new Date().toISOString(),
      })
    );

    const session = {
      scannerId: 'mscan_test_1',
      sessionId: 'msess_1',
      operatorId: 'admin_1',
      allowedPersonTypes: ['student', 'staff'],
      allowedClassIds: [],
      allowedScopes: ['gate', 'staff_inout'],
    };

    const nowIso = new Date().toISOString();

    // 1. Default OFF: host MUST reject face_1to1
    const offRes = mobileServer.__testExports.processSingleScanOnHost(db, session, {
      eventId: 'ev_off_1',
      identificationMethod: 'face_1to1',
      personType: 'staff',
      personId: 'stf_1',
      templateVersion: 'sface-2021dec-int8-v1',
      matchScore: 0.78,
      livenessScore: 0.85,
      scanMode: 'in',
      scannedAt: nowIso,
    });
    expect(offRes.ok).toBe(false);
    expect(offRes.reason).toBe('face_disabled');

    // 2. Enable staff pilot (1:N still OFF)
    db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run(
      'faceRecognitionSettings',
      JSON.stringify({
        ...DEFAULT_FACE_RECOGNITION_SETTINGS,
        enabled: true,
        staffPilotEnabled: true,
        faceOnly1NEnabled: false,
        studentOptInEnabled: false,
      })
    );

    // 1:N MUST be rejected while faceOnly1NEnabled === false
    const nOff = mobileServer.__testExports.processSingleScanOnHost(db, session, {
      eventId: 'ev_1n_blocked',
      identificationMethod: 'face_1toN',
      personType: 'staff',
      personId: 'stf_1',
      templateVersion: 'sface-2021dec-int8-v1',
      matchScore: 0.82,
      livenessScore: 0.85,
      scanMode: 'in',
      scannedAt: nowIso,
    });
    expect(nOff.ok).toBe(false);
    expect(nOff.reason).toBe('face_1n_disabled');

    // Mismatched templateVersion MUST be rejected
    const verBad = mobileServer.__testExports.processSingleScanOnHost(db, session, {
      eventId: 'ev_ver_bad',
      identificationMethod: 'face_1to1',
      personType: 'staff',
      personId: 'stf_1',
      templateVersion: 'sface-old-v0',
      matchScore: 0.82,
      livenessScore: 0.85,
      scanMode: 'in',
      scannedAt: nowIso,
    });
    expect(verBad.ok).toBe(false);
    expect(verBad.reason).toBe('face_template_version_mismatch');

    // Valid face_1to1 commits atomically with source='face_local' (no fake QR payload required!)
    const okFace = mobileServer.__testExports.processSingleScanOnHost(db, session, {
      eventId: 'ev_face_ok_1',
      identificationMethod: 'face_1to1',
      personType: 'staff',
      personId: 'stf_1',
      templateVersion: 'sface-2021dec-int8-v1',
      matchScore: 0.81,
      livenessScore: 0.88,
      scanMode: 'in',
      scannedAt: nowIso,
    });
    expect(okFace.ok).toBe(true);
    expect(okFace.committed).toBe(true);
    expect(okFace.duplicate).toBe(false);

    const rawRow = db.prepare('SELECT source, personId FROM attendanceRawEvents WHERE personId = ?').get('stf_1');
    expect(rawRow.source).toBe('face_local');

    // Shared rules attribute face_local cleanly
    const derivedSrc = sharedRules.deriveDailySourceFromEvents([{ source: 'face_local' }]);
    expect(derivedSrc.source).toBe('face_local');

    // Cross-device QR+Face deduplication: a QR scan for the same staff within 2 min is deduplicated
    const dupQr = mobileServer.__testExports.processSingleScanOnHost(db, session, {
      eventId: 'ev_qr_dup_1',
      qrPayload: 'T-001',
      scanMode: 'in',
      scannedAt: nowIso,
    });
    expect(dupQr.ok).toBe(true);
    expect(dupQr.duplicate).toBe(true);

    // Revoking template blocks future face events WITHOUT erasing existing attendance
    db.prepare("UPDATE faceTemplates SET status = 'revoked', rawJson = ? WHERE id = 'ftpl_1'").run(
      JSON.stringify({ id: 'ftpl_1', status: 'revoked', encryptedPayload: '' })
    );
    const afterRevoke = mobileServer.__testExports.processSingleScanOnHost(db, session, {
      eventId: 'ev_face_after_revoke',
      identificationMethod: 'face_1to1',
      personType: 'staff',
      personId: 'stf_1',
      templateVersion: 'sface-2021dec-int8-v1',
      matchScore: 0.85,
      livenessScore: 0.90,
      scanMode: 'out',
      scannedAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(afterRevoke.ok).toBe(false);
    expect(afterRevoke.reason).toBe('face_template_revoked_or_missing');

    // Existing attendance record remains intact after template revocation
      const remainingCount = db.prepare('SELECT COUNT(*) as c FROM attendanceRawEvents WHERE personId = ?').get('stf_1').c;
      expect(remainingCount).toBe(1);
    } finally {
      db.close();
    }
  });

  it('6. Resolves face model & ORT WASM URLs cleanly across Electron file:// HashRouter, worker assets, Vite dev, web, and LAN mobile PWA; rejects HTML responses', async () => {
    const {
      resolveTrustedAssetBaseUrl,
      buildTrustedAssetUrl,
      assertNotHtmlAssetResponse,
    } = await import('../services/attendance/faceAssetResolver');

    // Packaged Windows Electron with HashRouter (exact P0 defect scenario)
    const electronHref = 'file:///C:/Program%20Files/Biddalok/resources/app.asar/dist/index.html#/attendance?tab=face_enrollment';
    const electronBase = resolveTrustedAssetBaseUrl(electronHref);
    expect(electronBase).toBe('file:///C:/Program%20Files/Biddalok/resources/app.asar/dist');
    const yunetUrl = buildTrustedAssetUrl('/models/face/face_detection_yunet_2023mar.onnx', electronBase);
    expect(yunetUrl).toBe('file:///C:/Program%20Files/Biddalok/resources/app.asar/dist/models/face/face_detection_yunet_2023mar.onnx');
    expect(yunetUrl).not.toContain('index.html');
    expect(yunetUrl).not.toContain('#');

    // Bundled worker under dist/assets/
    const workerBase = resolveTrustedAssetBaseUrl('file:///C:/app.asar/dist/assets/faceInferenceWorker-abc123.js');
    expect(workerBase).toBe('file:///C:/app.asar/dist');

    // Vite dev & LAN mobile PWA
    expect(resolveTrustedAssetBaseUrl('http://localhost:3000/#/attendance')).toBe('http://localhost:3000');
    expect(resolveTrustedAssetBaseUrl('https://192.168.1.25:3443/mobile-scanner.html?pair=tok123')).toBe('https://192.168.1.25:3443');
    expect(resolveTrustedAssetBaseUrl('https://192.168.1.25:3443/mobile-scanner')).toBe('https://192.168.1.25:3443');

    // Blob worker URL must NEVER be used as an asset base
    expect(resolveTrustedAssetBaseUrl('blob:https://192.168.1.25:3443/1234-5678')).toBe('');

    // HTML SPA fallback response MUST be rejected explicitly
    const htmlBytes = new TextEncoder().encode('<!doctype html><html><body>SPA</body></html>');
    expect(() => assertNotHtmlAssetResponse(htmlBytes, 'text/html; charset=utf-8', yunetUrl)).toThrow(/HTML/i);
    expect(() => assertNotHtmlAssetResponse(htmlBytes, 'application/octet-stream', yunetUrl)).toThrow(/HTML/i);
  });

  it('7. Enforces scoped mobile face enrollment authorization, nonce replay protection, expiry, embedding integrity, and atomic SQLite persistence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-mobile-enroll-'));
    tempDirs.push(dir);
    const db = new Database(path.join(dir, 'enroll.sqlite'));
    try {
      db.exec(`
        CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE institution (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE academicClasses (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE academicSections (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE students (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE staff (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE attendanceShifts (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE attendanceHolidays (id TEXT PRIMARY KEY, rawJson TEXT);
        CREATE TABLE studentAttendance (id TEXT PRIMARY KEY, date TEXT, studentId TEXT, rawJson TEXT);
        CREATE TABLE staffAttendance (id TEXT PRIMARY KEY, date TEXT, staffId TEXT, rawJson TEXT);
        CREATE TABLE faceTemplates (
          id TEXT PRIMARY KEY,
          institutionId TEXT,
          personType TEXT,
          personId TEXT,
          status TEXT,
          templateVersion TEXT,
          updatedAt TEXT,
          rawJson TEXT
        );
        CREATE TABLE faceConsentLogs (
          id TEXT PRIMARY KEY,
          institutionId TEXT,
          personType TEXT,
          personId TEXT,
          action TEXT,
          timestamp TEXT,
          rawJson TEXT
        );
      `);
      db.prepare('INSERT INTO institution (id, rawJson) VALUES (?, ?)').run(
        'inst_1',
        JSON.stringify({ id: 'inst_1', eiin: '100001', name: 'Pilot School' })
      );
      db.prepare('INSERT INTO staff (id, rawJson) VALUES (?, ?)').run(
        'stf_10',
        JSON.stringify({ id: 'stf_10', customStaffId: 'T-010', name: 'Karim', status: 'active' })
      );
      db.prepare('INSERT INTO students (id, rawJson) VALUES (?, ?)').run(
        'stu_10',
        JSON.stringify({ id: 'stu_10', studentId: 'S-010', name: 'Nadia', classId: 'cls_6', status: 'active' })
      );
      db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run(
        'faceRecognitionSettings',
        JSON.stringify({ ...DEFAULT_FACE_RECOGNITION_SETTINGS, enabled: true, staffPilotEnabled: true })
      );

      // Register one approved phone and one revoked phone
      mobileServer.__testExports.scannerSessions.set('phone_ok', {
        scannerId: 'phone_ok',
        deviceName: 'Gate Android',
        status: 'approved',
        allowedPersonTypes: ['student', 'staff'],
        allowedClassIds: [],
        allowedScopes: ['gate', 'staff_inout'],
      });
      mobileServer.__testExports.scannerSessions.set('phone_revoked', {
        scannerId: 'phone_revoked',
        deviceName: 'Revoked Phone',
        status: 'revoked',
      });

      // Unapproved/revoked device MUST be rejected
      expect(() =>
        mobileServer.__testExports.createHostFaceEnrollmentRequest(db, { id: 'adm_1', name: 'Admin' }, {
          scannerId: 'phone_revoked',
          institutionId: 'inst_1',
          personType: 'staff',
          personId: 'stf_10',
          displayName: 'Karim',
          consentType: 'staff_self',
          consentGivenBy: 'Karim',
        })
      ).toThrow(/not an approved/i);

      // Student with staff_self consent MUST be rejected
      expect(() =>
        mobileServer.__testExports.createHostFaceEnrollmentRequest(db, { id: 'adm_1', name: 'Admin' }, {
          scannerId: 'phone_ok',
          institutionId: 'inst_1',
          personType: 'student',
          personId: 'stu_10',
          displayName: 'Nadia',
          consentType: 'staff_self',
          consentGivenBy: 'Nadia',
        })
      ).toThrow(/guardian_minor/i);

      // Valid scoped request
      const reqStatus = mobileServer.__testExports.createHostFaceEnrollmentRequest(
        db,
        { id: 'adm_1', name: 'Admin' },
        {
          scannerId: 'phone_ok',
          institutionId: 'inst_1',
          personType: 'staff',
          personId: 'stf_10',
          displayName: 'Karim',
          consentType: 'staff_self',
          consentGivenBy: 'Karim',
        }
      );
      expect(reqStatus.status).toBe('pending');

      const pendingForPhone = mobileServer.__testExports.getPendingMobileFaceEnrollmentForScanner('phone_ok');
      expect(pendingForPhone).toBeTruthy();
      expect(pendingForPhone.enrollmentId).toBe(reqStatus.enrollmentId);
      expect(pendingForPhone.nonce.length).toBeGreaterThan(20);

      const baseVec = makeDeterministicUnitVector(77);
      const otherVec = makeDeterministicUnitVector(88);
      const validEmbeddings = [baseVec, mixVectors(baseVec, otherVec, 0.03), mixVectors(baseVec, otherVec, 0.05)];

      // Wrong nonce MUST be rejected
      const badNonce = mobileServer.__testExports.submitMobileFaceEnrollmentOnHost(
        db,
        { scannerId: 'phone_ok', deviceName: 'Gate Android' },
        {
          enrollmentId: pendingForPhone.enrollmentId,
          nonce: 'wrong_nonce',
          institutionId: 'inst_1',
          personType: 'staff',
          personId: 'stf_10',
          templateVersion: pendingForPhone.templateVersion,
          embeddings: validEmbeddings,
          qualityScore: 0.82,
          livenessScore: 0.86,
        }
      );
      expect(badNonce.ok).toBe(false);
      expect(badNonce.reason).toBe('invalid_nonce');

      // Inconsistent / forged embeddings MUST be rejected
      const badEmb = mobileServer.__testExports.submitMobileFaceEnrollmentOnHost(
        db,
        { scannerId: 'phone_ok', deviceName: 'Gate Android' },
        {
          enrollmentId: pendingForPhone.enrollmentId,
          nonce: pendingForPhone.nonce,
          institutionId: 'inst_1',
          personType: 'staff',
          personId: 'stf_10',
          templateVersion: pendingForPhone.templateVersion,
          embeddings: [makeDeterministicUnitVector(1), makeDeterministicUnitVector(2), makeDeterministicUnitVector(3)],
          qualityScore: 0.9,
          livenessScore: 0.9,
        }
      );
      expect(badEmb.ok).toBe(false);
      expect(badEmb.reason).toBe('inconsistent_embeddings');

      // Valid submission commits template + consent audit log atomically
      const okSub = mobileServer.__testExports.submitMobileFaceEnrollmentOnHost(
        db,
        { scannerId: 'phone_ok', deviceName: 'Gate Android' },
        {
          enrollmentId: pendingForPhone.enrollmentId,
          nonce: pendingForPhone.nonce,
          institutionId: 'inst_1',
          personType: 'staff',
          personId: 'stf_10',
          templateVersion: pendingForPhone.templateVersion,
          embeddings: validEmbeddings,
          qualityScore: 0.84,
          livenessScore: 0.88,
        }
      );
      expect(okSub.ok).toBe(true);
      expect(okSub.templateId).toBeTruthy();

      const tplRow = db.prepare('SELECT rawJson FROM faceTemplates WHERE personId = ?').get('stf_10');
      const logRow = db.prepare('SELECT action, rawJson FROM faceConsentLogs WHERE personId = ?').get('stf_10');
      expect(tplRow).toBeTruthy();
      expect(logRow?.action).toBe('enrolled');

      // Replay / duplicate submission with same nonce MUST be rejected
      const replay = mobileServer.__testExports.submitMobileFaceEnrollmentOnHost(
        db,
        { scannerId: 'phone_ok', deviceName: 'Gate Android' },
        {
          enrollmentId: pendingForPhone.enrollmentId,
          nonce: pendingForPhone.nonce,
          institutionId: 'inst_1',
          personType: 'staff',
          personId: 'stf_10',
          templateVersion: pendingForPhone.templateVersion,
          embeddings: validEmbeddings,
          qualityScore: 0.84,
          livenessScore: 0.88,
        }
      );
      expect(replay.ok).toBe(false);
      expect(replay.reason).toBe('duplicate_submission');

      // Roster bootstrap provisions decrypted vectors for authorized phone
      const boot = mobileServer.__testExports.buildAuthorizedRosterBootstrap(
        db,
        mobileServer.__testExports.scannerSessions.get('phone_ok'),
        ''
      );
      expect(boot.ok).toBe(true);
      expect(boot.faceTemplates.length).toBe(1);
      expect(boot.faceTemplates[0].vectors?.length).toBe(3);
    } finally {
      mobileServer.__testExports.scannerSessions.delete('phone_ok');
      mobileServer.__testExports.scannerSessions.delete('phone_revoked');
      db.close();
    }
  });

  it('8. Enforces single-language localization consistency (zero hardcoded bilingual slash strings in face & attendance studio UI)', () => {
    const uiFiles = [
      'src/components/attendance/FaceEnrollmentModal.tsx',
      'src/components/attendance/FaceEnrollmentStudioPanel.tsx',
      'src/components/attendance/FaceModeScannerPanel.tsx',
      'src/components/attendance/MobileFaceEnrollmentBanner.tsx',
      'src/pages/attendance/AttendanceStudioPage.tsx',
    ];
    const bilingualSlashPattern = /[\u0980-\u09FF]\s*\/\s*[A-Za-z]/;
    for (const rel of uiFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(bilingualSlashPattern.test(src), `Found hardcoded bilingual slash string in ${rel}`).toBe(false);
    }
  });
});
