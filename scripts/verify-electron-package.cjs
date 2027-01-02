/**
 * Mandatory Electron Packaging Integrity Gate (electron-builder afterPack hook + standalone CLI).
 *
 * Inspects `resources/app.asar` right after electron-builder packages `win-unpacked`
 * and aborts the release immediately if `dist/index.html`, any referenced `./assets/*`
 * bundle, or required Electron runtime files are missing (preventing blank-screen releases).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const asar = require('@electron/asar');
const { extractLocalAssetRefs } = require('./post-build-fix.cjs');

function normalizeAsarEntry(entry) {
  return String(entry || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
}

function assertNotHtmlBuffer(buf, label) {
  const head = buf.subarray(0, Math.min(buf.length, 64)).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<head')) {
    throw new Error(`FATAL: ${label} in app.asar contains HTML instead of binary/JSON model data.`);
  }
}

function extractAsarFile(asarPath, relPosix) {
  const normalized = normalizeAsarEntry(relPosix);
  try {
    return asar.extractFile(asarPath, normalized);
  } catch {
    return asar.extractFile(asarPath, normalized.split('/').join(path.sep));
  }
}

function verifyAppAsar(asarPath) {
  if (!fs.existsSync(asarPath)) {
    throw new Error(`FATAL: Packaged app.asar not found at ${asarPath}`);
  }

  const rawEntries = asar.listPackage(asarPath);
  const entrySet = new Set(rawEntries.map(normalizeAsarEntry));

  const requiredFiles = [
    'package.json',
    'dist/index.html',
    'dist/mobile-scanner.html',
    'dist/mobile-scanner.webmanifest',
    'dist/mobile-scanner-sw.js',
    'dist/mobile-scanner-precache.json',
    'dist/models/face/manifest.json',
    'dist/models/face/face_detection_yunet_2023mar.onnx',
    'dist/models/face/face_recognition_sface_2021dec_int8.onnx',
    'dist/models/ort/ort-wasm-simd-threaded.mjs',
    'dist/models/ort/ort-wasm-simd-threaded.wasm',
    'dist/models/ort/ort-wasm-simd-threaded.jsep.mjs',
    'dist/models/ort/ort-wasm-simd-threaded.jsep.wasm',
    'electron/main.cjs',
    'electron/preload.cjs',
    'electron/database.cjs',
    'electron/ipcMedia.cjs',
    'electron/localTlsCertManager.cjs',
    'electron/mobileScannerServer.cjs',
    'electron/zktecoAdapter.cjs',
    'electron/attendanceDerivation.cjs',
    'electron/attendanceDeviceManager.cjs',
    'src/services/attendance/sharedAttendanceRules.cjs',
  ];

  const missingCore = requiredFiles.filter((file) => !entrySet.has(file));
  if (missingCore.length > 0) {
    throw new Error(
      `FATAL: app.asar is incomplete and would crash at runtime! Missing required files: ${missingCore.join(', ')}`
    );
  }

  // Validate face model manifest consistency, non-HTML payload, exact byte sizes, and SHA-256 hashes
  const manifestBuf = extractAsarFile(asarPath, 'dist/models/face/manifest.json');
  assertNotHtmlBuffer(manifestBuf, 'dist/models/face/manifest.json');
  let faceManifest;
  try {
    faceManifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch (err) {
    throw new Error(`FATAL: dist/models/face/manifest.json is not valid JSON: ${err.message}`, { cause: err });
  }
  if (faceManifest && faceManifest.models) {
    for (const role of ['detector', 'embedder']) {
      const spec = faceManifest.models[role];
      if (!spec || !spec.file || !spec.sha256 || !spec.sizeBytes) {
        throw new Error(`FATAL: dist/models/face/manifest.json is missing required '${role}' fields.`);
      }
      const modelEntry = `dist/models/face/${spec.file}`;
      if (!entrySet.has(modelEntry)) {
        throw new Error(`FATAL: Manifest references missing model file ${modelEntry}`);
      }
      const modelBuf = extractAsarFile(asarPath, modelEntry);
      assertNotHtmlBuffer(modelBuf, modelEntry);
      if (modelBuf.length !== spec.sizeBytes) {
        throw new Error(
          `FATAL: Model size mismatch for ${modelEntry}: expected ${spec.sizeBytes} bytes, found ${modelBuf.length} bytes.`
        );
      }
      const actualSha = crypto.createHash('sha256').update(modelBuf).digest('hex');
      if (actualSha.toLowerCase() !== String(spec.sha256).toLowerCase()) {
        throw new Error(
          `FATAL: SHA-256 mismatch for ${modelEntry}: expected ${spec.sha256}, found ${actualSha}.`
        );
      }
    }
  }

  // Verify ORT WASM runtime assets are non-empty and not HTML
  for (const ortEntry of [
    'dist/models/ort/ort-wasm-simd-threaded.mjs',
    'dist/models/ort/ort-wasm-simd-threaded.wasm',
    'dist/models/ort/ort-wasm-simd-threaded.jsep.mjs',
    'dist/models/ort/ort-wasm-simd-threaded.jsep.wasm',
  ]) {
    const ortBuf = extractAsarFile(asarPath, ortEntry);
    assertNotHtmlBuffer(ortBuf, ortEntry);
    if (ortBuf.length === 0) {
      throw new Error(`FATAL: Packaged ONNX Runtime asset is empty: ${ortEntry}`);
    }
  }

  // Verify every local relative require('./...' or '../...') in packaged electron/*.cjs resolves inside app.asar
  const missingLocalRequires = [];
  const electronScripts = Array.from(entrySet).filter((e) => /^electron\/[^/]+\.cjs$/.test(e));
  const reqRegex = /require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;
  for (const scriptEntry of electronScripts) {
    const src = asar.extractFile(asarPath, scriptEntry).toString('utf8');
    let m;
    while ((m = reqRegex.exec(src)) !== null) {
      const relTarget = m[1];
      const baseDir = path.posix.dirname(scriptEntry);
      const resolved = path.posix.normalize(path.posix.join(baseDir, relTarget));
      const candidates = [resolved, `${resolved}.cjs`, `${resolved}.js`, `${resolved}.json`, `${resolved}/index.cjs`, `${resolved}/index.js`];
      if (!candidates.some((c) => entrySet.has(c))) {
        missingLocalRequires.push(`${scriptEntry} -> ${relTarget} (resolved: ${resolved})`);
      }
    }
  }
  if (missingLocalRequires.length > 0) {
    throw new Error(
      `FATAL: app.asar has unresolved local require() references in Electron main process: ${missingLocalRequires.join('; ')}`
    );
  }

  // Extract dist/index.html & dist/mobile-scanner.html directly from app.asar and verify every referenced JS/CSS bundle exists
  const indexHtml = asar.extractFile(asarPath, 'dist/index.html').toString('utf8');
  const mobileHtml = asar.extractFile(asarPath, 'dist/mobile-scanner.html').toString('utf8');
  const assetRefs = [...extractLocalAssetRefs(indexHtml), ...extractLocalAssetRefs(mobileHtml)];
  if (assetRefs.length === 0) {
    throw new Error('FATAL: app.asar dist HTML entries contain zero ./assets/ bundle references.');
  }

  const missingAssets = [];
  for (const ref of assetRefs) {
    const asarRel = `dist/${ref.replace(/^\.\//, '')}`;
    if (!entrySet.has(asarRel)) {
      missingAssets.push(asarRel);
    }
  }

  if (missingAssets.length > 0) {
    throw new Error(
      `FATAL: app.asar HTML entries reference missing bundle files (likely caused by concurrent build race): ${missingAssets.join(', ')}`
    );
  }

  const distAssetCount = Array.from(entrySet).filter((e) => e.startsWith('dist/assets/') && /\.(js|css)$/.test(e)).length;
  if (distAssetCount === 0) {
    throw new Error('FATAL: app.asar contains no JS/CSS files under dist/assets/.');
  }

  return {
    asarPath,
    totalEntries: entrySet.size,
    referencedAssets: assetRefs.length,
    distAssetCount,
    verifiedElectronScripts: electronScripts.length,
    verifiedFaceModels: Boolean(faceManifest && faceManifest.models),
  };
}

async function verifyElectronPackage(context) {
  const appOutDir =
    typeof context === 'string'
      ? context
      : context && context.appOutDir
      ? context.appOutDir
      : path.join(__dirname, '../release/win-unpacked');

  const asarPath = path.join(appOutDir, 'resources', 'app.asar');
  const result = verifyAppAsar(asarPath);

  console.log(
    `[verify-electron-package] PASS: Verified ${path.basename(asarPath)} (${result.totalEntries} entries, dist/index.html + ${result.referencedAssets} entry assets + ${result.distAssetCount} total JS/CSS bundles).`
  );
  return result;
}

if (require.main === module) {
  const targetDir = process.argv[2] || path.join(__dirname, '../release/win-unpacked');
  verifyElectronPackage(targetDir).catch((err) => {
    console.error(`[verify-electron-package] FAILED: ${err.message || err}`);
    process.exit(1);
  });
}

module.exports = verifyElectronPackage;
module.exports.verifyAppAsar = verifyAppAsar;
module.exports.verifyElectronPackage = verifyElectronPackage;
