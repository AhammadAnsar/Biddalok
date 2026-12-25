# Biddalok (বিদ্যালোক) v1.1.4 — Release Notes

**Release Date:** 2026-12-26  
**Tag:** `v1.1.4`  
**Previous Release:** `v1.1.3` (`55b8894`)  
**Repository:** https://github.com/AhammadAnsar/Biddalok  
**License:** Apache-2.0

---

## Highlights in v1.1.4

### 1. Complete Student Module Policy & Document Workflows (`3217e17`)
- **BD Govt 35×45mm `.svg` Photo & Document Cropper (`src/components/student/GovtSvgImageCropperModal.tsx`):** In-app cropper producing optimized `.svg` images strictly capped at `<= 150 KB`, integrated directly into `StudentEnrollmentModal.tsx`.
- **Canonical Enrollment Validation & Deferred Creation:** Enforced `001–999` zero-padded roll numbers, `<= 7`-digit Student IDs, exact 17-digit Birth Registration Numbers (BRN), live Bengali/English script enforcement, blank default blood group, first-tab reset, and `deferAddNewUntilCommit` in `CreatableSelect.tsx` so `para`/`houseNo` are saved on Next/Save instead of blur.
- **Single Default Academic Category Invariant (`src/store/useAppStore.ts`):** Enforced strictly one `isDefault: true` entry across all 5 academic categories (`admissionYears`, `academicSessions`, `academicClasses`, `academicGroups`, `academicSections`).
- **1-Page A4 Full Student Report PDF & Upgraded Verification Report (`src/utils/studentReportPdfExporter.tsx`):** Compacted `FullStudentReportDocument` to fit cleanly on a single A4 page and refined `VerificationReportPage` formatting using bundled `Noto Serif Bengali`.
- **Unified Bilingual Excel Round-Trip (`src/utils/studentFieldRegistry.ts`, `src/components/StudentDataMappingModal.tsx`, `src/components/AddStudentHubModal.tsx`):** Two-pass script-guarded `autoDetectColumnMappings` preventing BN/EN column swaps, zero dummy rows in templates, and post-save hub reset.
- **Smart Import Upgrade (`src/components/SmartImportModal.tsx`):** Added PDF text-stream extraction, canvas-preprocessed OCR, and optional in-app Gemini multimodal extraction alongside strict JSON validation.
- **Student Profile Enhancements (`src/components/StudentProfileModal.tsx`, `src/components/student/StudentSingleMarksheetModal.tsx`, `src/components/student/StudentDocumentVerificationPanel.tsx`):** Added dedicated single-student marksheet modal and field-by-field `মিল আছে / মিল নেই` document attestation with zoom lightbox.

### 2. Legacy Upgrade, Layout Merge & PWA Cache Safety (`3217e17`)
- **Legacy Layout & Schema Merge (`src/services/layoutAndSchemaMergeService.ts`, `src/components/system/LegacyLayoutMergeBanner.tsx`):** Non-destructive automatic reconciliation with a 1-click `লেআউট মার্জ` banner for existing installations upgrading from older layouts/schemas.
- **Workbox PWA Auto-Update & Versioned Cache Revision (`vite.config.ts`):** Added `skipWaiting: true`, `clientsClaim: true`, `cleanupOutdatedCaches: true`, and version-keyed `workbox.cacheId` (`biddalok-v${pkg.version}`) so stale PWA caches can never serve old bundles under a newer version label.

### 3. Global Application Version Single Source of Truth & CI Gate
- **Eliminated Hardcoded Version Strings:** Updated `server.ts` `/api/health` to return `APP_VERSION` (`package.json`), removed the hardcoded `'1.1.0'` fallback in `src/services/backupService.ts`, updated `build-windows-exe.bat` to read the version dynamically from `package.json`, and updated `VersionUpgradeWelcomeModal.tsx`, `README-DESKTOP.md`, and `THIRD_PARTY_NOTICES.md`.
- **Automated Version Consistency Gate (`scripts/verify-version-consistency.cjs`):** Added `npm run verify:version` and integrated it into both `.github/workflows/ci.yml` and `.github/workflows/build-release.yml` to block CI/releases on any mismatch across `package.json`, `package-lock.json`, `src/version.ts`, `src/constants/version.ts`, `server.ts`, `backupService.ts`, `vite.config.ts`, or Git release tags (`refs/tags/v*`).

### 4. Consolidated Knowledge Base & Continuity Documentation (`7ccd027`)
- Consolidated `docs/PROJECT_MEMORY.md`, `ROADMAP.md`, `docs/TECHNICAL_DOCUMENTATION.md`, `docs/DATABASE_AND_STUDENT_ENGINEERING_POLICY.md`, `AGENTS.md`, and `README.md`.

---

## Database & Compatibility Notes
- **Desktop SQLite (`electron/database.cjs`):** Schema **v10** (additive, backward-compatible with v2–v10; no destructive migration or reset).
- **Web/PWA IndexedDB (`src/db/database.ts`):** Dexie schema **v21** (additive, backward-compatible with existing workspaces).
- **Upgrade Path:** Safe in-place upgrade from `v1.1.0` / `v1.1.1` / `v1.1.2` / `v1.1.3`. Existing institutional, student, staff, exam, finance, and auth records are preserved.
- **Independent Lifecycles Preserved:** Database schema versions (`v10` SQLite / `v21` Dexie / `v6` canonical backup schema), migration revisions, and third-party dependency versions are unchanged.

---

## Known Limitations & Unverified Hardware Gates
- **Unsigned Windows Community Installer:** Authenticode code-signing (`CSC_LINK` / `CSC_KEY_PASSWORD`) is not configured; Windows SmartScreen may display a warning on unsigned installers. Verify SHA-256 checksums from `CHECKSUMS.sha256`.
- **Interactive Windows VM In-Place Upgrade (`P1-12`):** Interactive upgrade execution of the newly built installer over an older installed binary on a clean Windows VM remains a manual post-build check.
- **External CLI Scanners:** `semgrep`, `gitleaks`, `playwright`, and `coderabbit` were not installed on local PATH; GitHub Actions workflows (`ci.yml`, `codeql.yml`, `secret-scan.yml`, `build-release.yml`) run on GitHub.
- **Optional Sync / SMS:** Multi-device PostgreSQL pull sync and live SMS gateway adapters remain disabled by default until `v1.2+`.

---

## Release Assets (Published by GitHub Actions Release Pipeline)
Tagging `v1.1.4` triggers `.github/workflows/build-release.yml` on `windows-latest`, which builds and attaches:
- `Biddalok by SoftDows Setup 1.1.4.exe`
- `CHECKSUMS.sha256`
- `release-manifest.json`
- `SBOM.json`
- `BUILD_PROVENANCE.json`
