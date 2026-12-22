# Changelog

All notable changes to **Biddalok (বিদ্যালোক)** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

---

## [1.1.1] — 2026-12-22

### Added
- **Assessment Configuration Versioning & Reconciliation (`src/utils/assessmentReconciliation.ts`, `src/components/exam/AssessmentReconciliationModal.tsx`, `src/components/curriculum/ClassSubjectsManager.tsx`):** Detects existing exam marks affected by Assessment Structure changes (e.g., removing MCQ and moving to CW/Prac/CT), versions subject mappings (`assessmentConfigVersion`, `assessmentSchemaSignature`), protects published/approved exams from silent mutation, and provides user-approved reconciliation strategies (`Clear Obsolete`, `Map & Merge` with max-marks clamping, `Reset for Re-entry` with recovery snapshot, or `Keep Untouched`).
- **Subject-wise Bulk Marks Deletion with Undo Recovery (`src/components/exam/MarkEntryGrid.tsx`, `src/store/useAppStore.ts`):** Scoped strictly to `(Session, Exam, Class, Section, Subject)` with exact affected student count preview, RBAC permission check, published-exam super-admin guard, audit trail (`EXAM_MARKS_BULK_DELETED`, `EXAM_MARKS_RESTORED`), and 1-click Recovery Snapshot restore.
- **Centralized Merit Ranking Policy with Mandatory Pass-First Hierarchy (`src/components/exam/internal/InternalExamSettings.tsx`, `src/utils/examCalculations.ts`):** Configurable `Total Obtained Marks Based` vs `GPA Based` ranking and deterministic tie-breaker order in Exam Settings, enforcing 3-tier Pass-First priority (All Compulsory Passed > Failed 1+ > Absent/Withheld/Unentered) uniformly across Merit List, Tabulation Sheet, Marksheet, Progress Report, Result Statement, Dashboard, PDF, and Excel exports.
- **5-State Mark Distinction (`entered | zero | absent | not_entered | not_applicable`):** Eliminates silent coercion of unentered/absent marks to numeric `0` in both DB saves and evaluation; renders `not_entered` cells as blank (`''`), genuine `0` as `0`/`০`, and `absent` as `A`/`অনু.`.
- **Offline Global Font Embedding for PDFs (`src/utils/fontLoader.ts`, `src/utils/pdfGenerator.ts`, `src/hooks/useSystemFontSync.ts`, `src/index.css`):** Language-aware `--font-active` typography stack and base64-inlined local `.woff2` `@font-face` embedding so System Admin → Font Settings apply identically across UI, Print Preview, and exported PDFs offline.
- **Master Data Bilingual Localization Resolver (`src/utils/localizationResolver.ts`):** Fixes English Marksheets displaying Subject Code instead of Subject Name, resolves Subject/Class/Group/Section labels strictly from Academic Master Data by active report language, and adds translation completeness validation.
- **Release Engineering (`v1.1.1`):** Unified canonical SemVer `1.1.1` from `package.json` → `src/version.ts` → `src/constants/version.ts`, `electron/main.cjs`, and `src/server/routes/api.ts`, decoupled from `CURRENT_SCHEMA_VERSION`.

### Fixed
- Obsolete legacy MCQ marks are no longer summed into Continuous Assessment totals or displayed as extra columns in Tabulation Sheets.
- Unreconciled assessment mismatches now block final exam policy approval until resolved.
- Updated `src/tests/examAndSystemFixes.test.ts` and added `src/tests/v111ReleaseEngineering.test.ts` covering all v1.1.1 requirements.

### Added (Pre-1.1.1 Unreleased Rollup)
- **Student Withdrawal & Transfer Certificate (TC) Module (Dexie v18, SQLite v7):** Office and public (`#/public/tc-apply`) TC intake, financial clearance & review workflow, atomic certificate sequence allocation, printable Transfer Certificate, Acknowledgement Receipt, Official Letter, paginated Distribution Register, delivery confirmation, certificate archive, and public QR verification (`#/verify/tc/:token`).
- **Institutional Website Management & Dual-Mode Deployment:** Relational `websitePublicProjector.ts` with automated `verifyNoPrivateDataLeakage()` privacy gate, Mode A static HTML/CSS/JS ZIP & GitHub → Cloudflare Pages deployer (`websiteStaticBuilder.ts`, `websiteGithubDeployer.ts`), Mode B integrated Node.js public site (`#/site`, `/api/public/website`), and deployment guide (`docs/WEBSITE_DEPLOYMENT_GUIDE.md`).
- **Relational Authority Logo Manager & HSP Stipend Enhancements:** Centralized `AuthorityLogoManager` (`src/constants/authorityLogos.ts`), HSP Parent NID Certificate issuance & modal, paginated HSP register engine, Bank/MFS resolver (`src/utils/bankMfsResolver.ts`), student PDF report exporter, and 5 new test suites (`43` test files, `298` tests passing).
- Open-source foundation documentation: `README.bn.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `PRIVACY.md`, `ROADMAP.md`, `GOVERNANCE.md`, `MAINTAINERS.md`, `SUPPORT.md`, `IMPACT.md`, `CHANGELOG.md`.
- Technical, governance, and readiness documentation: `docs/TECHNICAL_DOCUMENTATION.md`, `docs/AUDIT_AND_REMEDIATION_REPORT.md`, `docs/LICENSE_DECISION_REPORT.md`, `docs/PILOT_FEEDBACK_FRAMEWORK.md`, `docs/RELEASE_NOTES_v1.1.0.md`, `docs/FINAL_OSS_READINESS_REPORT.md`, `docs/GOOD_FIRST_ISSUES.md`, and 8 real synthetic-data screenshots under `docs/screenshots/`.
- GitHub engineering infrastructure: hardened `ci.yml` (CycloneDX SBOM generation + dependency audit), `codeql.yml`, `secret-scan.yml` + surgical `.gitleaks.toml`, `dependabot.yml`, `PULL_REQUEST_TEMPLATE.md`, and structured Issue Templates (`bug_report.yml`, `feature_request.yml`, `config.yml`).
- Real SQLite/IPC security & legacy v2→v6 upgrade preservation integration tests in `src/tests/electronDatabaseSecurity.test.ts` (4 tests), expanded security tests in `src/tests/phase3Security.test.ts` (17 tests), and real `DocumentService` tests in `src/tests/phase6Media.test.ts` (3 tests).
- Explicit `vitest.config.ts` isolating canonical unit/integration test discovery from export directories.
- Co-Curricular Activities Management (CCAM) module with DSHE 36-activity seed, clubs/scouts, event calendar, multi-judge scoring, sports jerseys, and daily assembly logs (Dexie v15–v16, SQLite v6, PostgreSQL v2).
- PMEAT Harmonized Stipend Program (HSP) 30-question form workflow, evidence attachment handling, and committee decision audit trail (Dexie v17, SQLite v6, PostgreSQL v3).

### Security & Privacy
- **Gitleaks Secret Scan Resolution:** Verified all 10 findings from run `46592203939` as false positives on HSP form question keys in `src/pages/scholarships/hsp/hspFormDefinition.ts`; added surgical `.gitleaks.toml` allowlist (confirmed `0` leaks on repository history while retaining full detection on real secrets).
- **Browser Auth Hardening (`src/store/useAuthStore.ts`):** Replaced Base64 (`btoa`) password storage with salted PBKDF2-SHA-256 (`100,000` iterations), added transparent one-time migration for legacy Base64 records on login, removed all hardcoded fallback credentials (`admin`/`admin123`, `106103`/`Admin123456!`), and enforced current-password + policy validation on `changePassword()` and `addUser()`.
- **Electron SQLite & IPC Hardening (`electron/database.cjs`, `electron/preload.cjs`):** Removed fixed `admin123` bootstrap user (fresh installs require interactive `auth:setup` with strong password policy >= 10 chars and lock permanently after completion), added constant-time `crypto.timingSafeEqual` verification, added authenticated `auth:change-password` IPC with sibling-session invalidation, fixed fail-open unauthenticated `db:invoke` access, enforced session & path-containment checks on `db:store-document`, `db:read-document`, `db:restore`, and `db:migrate-phase5-*`.
- **Mandatory Backup Passphrases (`src/security/backupCrypto.ts`, `src/services/backupService.ts`, `src/pages/SystemAdmin.tsx`):** Required user-provided passphrases (`>= 8` characters) for new AES-256-GCM backups and rejected static default keys while retaining explicit legacy-fallback decryption (`allowLegacyFallback: true`) for pre-1.1.0 archives.
- **PostgreSQL & Sync Hardening (`src/server/db.ts`, `src/server/migrations.ts`, `src/server/routes/api.ts`, `server.ts`, `src/constants/featureFlags.ts`, `src/services/SyncService.ts`):** Removed `'secret'` DB password fallback, gated `/api/pg/*` off by default (`BIDDALOK_ENABLE_PG_SYNC=false`), required timing-safe `X-Biddalok-Admin-Token` authentication (`BIDDALOK_ENROLL_ADMIN_TOKEN` >= 24 chars) and strict UUID/batch validation when enabled, disabled client cloud sync by default (`ENABLE_CLOUD_SYNC=false`), and added missing `UNIQUE(id, institution_id)` on `academic_classes`.
- **Upload Defense-in-Depth (`src/security/uploadGuard.ts`):** Implemented real magic-byte file signature checks (JPEG, PNG, PDF, WebP), MIME-to-extension validation, polyglot payload scanning, and strict one-way path containment.
- **PII & Hygiene Cleanup:** Sanitized test PII in `src/tests/scholarship.test.ts` and hardcoded placeholders in `src/store/useAppStore.ts`, `src/locales/autoGenerated.ts`, `src/pages/Login.tsx`, and `src/utils/security.ts`.

### Changed & Fixed
- Reordered SQLite schema migrations in `electron/database.cjs` to strictly ascending order (`v2 → v3 → v4 → v5 → v6`), eliminating fresh-install `no such table: students` warnings while preserving existing v2+ databases untouched.
- Updated `scripts/generate-release-artifacts.cjs` to report signed vs. unsigned binary status honestly and hash only distributable installer binaries in `CHECKSUMS.sha256`.
- Upgraded `deployment/Dockerfile` from EOL `node:18-alpine` to `node:20-alpine`.
- Fixed Bengali UTF-8 mojibake in `src/pages/Website.tsx`.
- Resolved all ESLint errors and warnings (`31 errors, 10 warnings → 0 errors, 0 warnings`).
- Updated `README.md` and `README.bn.md` with verified repository URL, live GitHub Actions badges, and real synthetic screenshots.

---

## [1.1.0] — Baseline Commit (`a0bdb0e`)

### Verified Baseline Capabilities
- Offline-first React 19 + TypeScript 5.8 + Vite 6 + Tailwind CSS v4 + Electron desktop architecture.
- Local persistence via Dexie.js (IndexedDB) and Electron `better-sqlite3` with IPC bridge and startup hydration orchestrator.
- Core institutional modules: Institution settings, Bangladesh address hierarchy, Master data, Academic classes/sections/groups/sessions, NCTB curriculum, Student admission/profile/guardian/attendance/follow-up/CR-80 ID cards, Examination (settings, routines, admit cards, seat planning, mark entry, GPA/tabulation/merit lists/mark sheets/certificates), Revenue & HSP scholarships, Testimonials with QR verification, HR/Staff/Payroll, Managing Committee governance, Finance double-entry ledger, Reports, and Encrypted Desktop Backup/Restore (AES-256-GCM).
