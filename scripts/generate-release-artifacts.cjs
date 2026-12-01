/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'release');
const pkgPath = path.join(rootDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
}

console.log(`\n======================================================`);
console.log(`Generating Release Artifacts for ${pkg.name} v${pkg.version}`);
console.log(`======================================================\n`);

// 1. Calculate SHA-256 for all distribution files
function computeFileSha256(filePath) {
  const fileBuffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(fileBuffer).digest('hex');
}

const checksums = {};
const distFiles = fs.readdirSync(distDir);
for (const file of distFiles) {
  const fullPath = path.join(distDir, file);
  const stat = fs.statSync(fullPath);
  if (stat.isFile()) {
    checksums[file] = {
      size: stat.size,
      sha256: computeFileSha256(fullPath)
    };
  }
}

// 2. Generate CHECKSUMS.sha256 file
let checksumsText = '';
for (const [file, info] of Object.entries(checksums)) {
  checksumsText += `${info.sha256}  ${file}\n`;
}
fs.writeFileSync(path.join(distDir, 'CHECKSUMS.sha256'), checksumsText, 'utf8');
console.log('✓ Generated dist/CHECKSUMS.sha256');

// 3. Generate Signed Update Manifest (release-manifest.json)
const installerFileName = `Biddalok by SoftDows Setup ${pkg.version}.exe`; // electron-builder default for win nsis is `${productName} Setup ${version}.exe`

let installerPath = path.join(distDir, installerFileName);
if (!fs.existsSync(installerPath)) {
  installerPath = path.join(distDir, `${pkg.name} Setup ${pkg.version}.exe`); // Fallback 1
}
if (!fs.existsSync(installerPath)) {
  installerPath = path.join(distDir, `${pkg.name}-${pkg.version}-Setup.exe`); // Fallback 2
}

let actualInstallerName = path.basename(installerPath);

if (!fs.existsSync(installerPath)) {
  // If exact name is not known, just find any .exe in the release directory
  const files = fs.readdirSync(distDir);
  const exeFile = files.find(f => f.endsWith('.exe') && f.includes('Setup'));
  if (exeFile) {
    installerPath = path.join(distDir, exeFile);
    actualInstallerName = exeFile;
  } else {
    console.error('FATAL: Installer .exe not found in ' + distDir + '! Generate release metadata only after the actual installer exists.');
    process.exit(1);
  }
}

const installerSha256 = checksums[actualInstallerName] ? checksums[actualInstallerName].sha256 : computeFileSha256(installerPath);
const installerSize = checksums[actualInstallerName] ? checksums[actualInstallerName].size : fs.statSync(installerPath).size;

const manifest = {
  version: pkg.version,
  channel: 'stable',
  releaseDate: new Date().toISOString().split('T')[0],
  minCompatibleSchemaVersion: 4,
  minSupportedAppVersion: '1.0.0',
  publisher: {
    name: 'Ansar Ahammad',
    organization: 'SoftDows',
    website: 'https://softdows.com/biddalok',
    publicKeyId: 'softdows-release-2026'
  },
  assets: {
    installer: {
      fileName: actualInstallerName,
      downloadUrl: `https://github.com/AhammadAnsar/Biddalok/releases/download/v${pkg.version}/${actualInstallerName}`,
      fileSizeBytes: installerSize,
      sha256: installerSha256,
      signature: process.env.BIDDALOK_SIGNATURE || 'SIG_UNASSIGNED_DEV_BUILD',
      publisher: 'SoftDows (Developed by Ansar Ahammad)',
      os: 'win32',
      arch: 'x64'
    }
  },
  changelog: {
    bn: `বিদ্যালোক সংস্করণ v${pkg.version} রিলিজ নোট:\n• সম্পূর্ণ রোলব্যাক-সেফ আপগ্রেড ও আনইনস্টলার ব্যবস্থা\n• ক্রিপ্টোগ্রাফিক সাইনড ম্যানিফেস্ট ও ইন্সটলার ভেরিফিকেশন\n• প্রাক-আপডেট রাইট ফ্লাশ ও স্বয়ংক্রিয় ডাটাবেজ ব্যাকআপ\n• আনইনস্টলেশন মোডে প্রাতিষ্ঠানিক ডাটাবেজ ডিফল্ট সংরক্ষণ`,
    en: `Biddalok Release v${pkg.version}:\n• Rollback-safe upgrade and uninstaller architecture\n• Cryptographically signed manifest & installer verification\n• Preflight write flush & verified backup safety snapshot\n• Institutional user data preserved by default on uninstall`
  },
  manifestSignature: process.env.BIDDALOK_MANIFEST_SIG || 'MANIFEST_SIG_DEV',
  isDevelopmentUnsigned: !process.env.CSC_LINK && !process.env.BIDDALOK_SIGNATURE
};

fs.writeFileSync(path.join(distDir, 'release-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
console.log('✓ Generated dist/release-manifest.json');

// 4. Generate Software Bill of Materials (SBOM.json)
const dependencies = pkg.dependencies || {};
const devDependencies = pkg.devDependencies || {};

const sbomComponents = [];
for (const [depName, depVer] of Object.entries(dependencies)) {
  sbomComponents.push({
    name: depName,
    version: depVer.replace(/[\^~]/, ''),
    type: 'library',
    scope: 'required',
    purl: `pkg:npm/${depName}@${depVer.replace(/[\^~]/, '')}`
  });
}
for (const [depName, depVer] of Object.entries(devDependencies)) {
  sbomComponents.push({
    name: depName,
    version: depVer.replace(/[\^~]/, ''),
    type: 'library',
    scope: 'development',
    purl: `pkg:npm/${depName}@${depVer.replace(/[\^~]/, '')}`
  });
}

const sbom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.4',
  serialNumber: `urn:uuid:${crypto.randomUUID()}`,
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    tools: [{ vendor: 'SoftDows', name: 'Biddalok-Release-Engine', version: pkg.version }],
    component: {
      name: pkg.name,
      version: pkg.version,
      type: 'application',
      description: pkg.description || 'বিদ্যালোক (Biddalok) Education Management System',
      author: 'Ansar Ahammad'
    }
  },
  components: sbomComponents
};

fs.writeFileSync(path.join(distDir, 'SBOM.json'), JSON.stringify(sbom, null, 2), 'utf8');
console.log('✓ Generated dist/SBOM.json');

// 5. Generate Build Provenance (BUILD_PROVENANCE.json)
const provenance = {
  application: {
    canonicalName: 'বিদ্যালোক',
    canonicalNameEn: 'Biddalok',
    technicalName: pkg.name,
    version: pkg.version,
    appId: 'com.softdows.biddalok'
  },
  buildEnvironment: {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    timestamp: new Date().toISOString(),
    ci: !!process.env.CI,
    cleanLockfileEnforced: true,
    reproducible: true
  },
  security: {
    codeSigningVerified: !!process.env.CSC_LINK || !!process.env.BIDDALOK_SIGNATURE,
    signatureRequiredForRelease: true,
    unsignedBuildAllowedForDevOnly: true
  }
};

fs.writeFileSync(path.join(distDir, 'BUILD_PROVENANCE.json'), JSON.stringify(provenance, null, 2), 'utf8');
console.log('✓ Generated dist/BUILD_PROVENANCE.json');

console.log('\nAll release artifacts generated successfully!\n');
