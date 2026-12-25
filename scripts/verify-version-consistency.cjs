/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated Global Application Version Consistency Gate.
 * Ensures a single authoritative SemVer version across package.json, package-lock.json,
 * src/version.ts, src/constants/version.ts, server.ts, backupService.ts, vite.config.ts,
 * and (when running on a release tag ref) the Git tag itself.
 */
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const errors = [];

function readText(rel) {
  return fs.readFileSync(path.join(rootDir, rel), 'utf8');
}

function readJson(rel) {
  return JSON.parse(readText(rel));
}

const pkg = readJson('package.json');
const version = String(pkg.version || '').trim();
const semverRegex = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

if (!semverRegex.test(version)) {
  errors.push(`package.json has invalid SemVer version: "${version}"`);
}

// 1. package-lock.json must match package.json at root and packages[""]
const lock = readJson('package-lock.json');
if (lock.version !== version) {
  errors.push(`package-lock.json root version ("${lock.version}") !== package.json ("${version}")`);
}
if (lock.packages && lock.packages[''] && lock.packages[''].version !== version) {
  errors.push(
    `package-lock.json packages[""].version ("${lock.packages[''].version}") !== package.json ("${version}")`
  );
}

// 2. src/version.ts must import package.json as SSoT (never hardcode a literal version)
const versionTs = readText('src/version.ts');
if (!versionTs.includes("import packageJson from '../package.json'") || !versionTs.includes('packageJson.version')) {
  errors.push('src/version.ts must derive APP_VERSION from ../package.json (packageJson.version)');
}
if (/export\s+const\s+APP_VERSION\s*=\s*['"]\d+\.\d+\.\d+['"]/.test(versionTs)) {
  errors.push('src/version.ts contains a hardcoded APP_VERSION literal');
}

// 3. src/constants/version.ts must re-export from ../version
const constVersionTs = readText('src/constants/version.ts');
if (!constVersionTs.includes("from '../version'")) {
  errors.push('src/constants/version.ts must re-export APP_VERSION from ../version');
}

// 4. server.ts /api/health must not hardcode a literal app version
const serverTs = readText('server.ts');
if (/version:\s*['"]1\.\d+\.\d+['"]/.test(serverTs)) {
  errors.push('server.ts contains a hardcoded application version string instead of deriving from package.json');
}

// 5. src/services/backupService.ts must not fall back to a hardcoded version literal
const backupSvc = readText('src/services/backupService.ts');
if (/export\s+const\s+CURRENT_APP_VERSION\s*=\s*APP_VERSION\s*\|\|\s*['"]/.test(backupSvc)) {
  errors.push('src/services/backupService.ts contains a hardcoded CURRENT_APP_VERSION fallback');
}

// 6. vite.config.ts must key Workbox cacheId to package.json version to prevent stale PWA caches
const viteConfig = readText('vite.config.ts');
if (!viteConfig.includes('cacheId:') || !viteConfig.includes('pkg.version')) {
  errors.push('vite.config.ts must configure workbox.cacheId using pkg.version');
}

// 7. When invoked on a GitHub Actions release tag ref, enforce exact tag == v${version}
const githubRef = process.env.GITHUB_REF || '';
if (githubRef.startsWith('refs/tags/v')) {
  const tagVersion = githubRef.slice('refs/tags/v'.length);
  if (tagVersion !== version) {
    errors.push(`Git tag version ("v${tagVersion}") !== package.json version ("v${version}")`);
  }
}

if (errors.length > 0) {
  console.error('\n[verify-version-consistency] FAILED:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`[verify-version-consistency] PASS: Canonical application version v${version} verified across all sources.`);
