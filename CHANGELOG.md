# Changelog

All notable changes to **Biddalok (বিদ্যালোক)** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

---

## [1.1.7] — 2027-01-02

### Added
- **Unified UX, Admission & Attendance Studio 2.0:**
  - Isolated `GlobalHeaderClock` (`Asia/Dhaka`, live online/local connectivity status) and balanced `DashboardAttendanceSummary` (indexed today queries for Students and Teachers/Staff).
  - Profile-integrated `হাজিরা` tabs in `StudentProfileModal` and `StaffProfileModal`.
  - Print-Ready Attendance Book Studio (`attendanceBookPrintService.ts` & `AttendanceBookStudioPanel.tsx`): offline embedded `Noto Serif Bengali` `@font-face`, 12-month Annual Student Attendance Book (`buildStudentAnnualAttendanceBookHtml`), and separate **Joint / Teachers Only / Staff Only** A3 registers.
  - Institution-specific Annual Holiday Calendar Packs (`bd_national_fixed`, `bd_secondary_dshe`, `bd_madrasa_bmeb`, `bd_primary_dpe`) with person-scoped (`students` / `staff` / `all`) holiday enforcement across Electron, Web, Dashboard, Profiles, and Reports.
  - Unified Daily/Weekly/Monthly/Annual attendance summary reports, Current/Historical consecutive absence streaks using dynamic applicable working days (removing hardcoded `6/12/22` thresholds), and Monthly/Annual Highest Attendance reports.
  - Focused `AdmissionSelectionPage` step-tab workflow, `ভর্তি আবেদন` naming, and deduplicated `StudentsHome` navigation.
- **Production-Ready Mobile QR Attendance Scanner & Independent Offline PWA:**
  - Dedicated standalone Mobile QR Scanner PWA (`mobile-scanner.html`, `src/mobileScannerMain.tsx`, `public/mobile-scanner-sw.js`, `public/mobile-scanner.webmanifest`, `src/pages/attendance/MobileQrScannerPage.tsx`) with continuous auto QR scanning, bundled offline `jsQR` fallback (`BarcodeDetector` + `jsQR`), rear camera selection, torch/camera switching, photo verification feedback, and transactional IndexedDB outbox (`src/db/mobileScannerOutboxDb.ts`).
  - Authenticated Electron LAN Bridge (`electron/mobileScannerServer.cjs`) with short-lived single-use pairing QR codes, explicit host approval, persistent trusted devices, revocable scoped session tokens, bidirectional sync, and atomic SQLite commits via `persistAndDeriveBatchSqlite`.
  - One-click Offline Local Trusted CA & LAN TLS Certificate Manager (`electron/localTlsCertManager.cjs`) using Node's built-in `crypto` for standards-compliant X.509 v3 LAN HTTPS camera access without internet or paid certificates.
  - Institution-secret keyed revocable `BDLK:2` QR credentials (`qrCredentialService.ts`) with full backward compatibility for `BDLK:1`, legacy verification URLs, and legacy IDs.

### Fixed & Hardened
- **Attendance Book Printing & Derivation:** Fixed `window.open` `noopener/noreferrer` blank print popup bug (plus hidden-`<iframe>` fallback), QR Auto IN/OUT (`punchState=255`) derivation, accurate source attribution (`biometric` vs `qr` vs `qr_mobile` vs `manual`), and cross-scanner duplicate suppression.
- **Institution Profile Confirmation:** Hardened `confirmInstitutionProfile` with `institution:edit_settings` RBAC, `isAuthoritativeHydrated` gating, read-back verification, and true cold-restart SQLite disk persistence test.
- **Security & CI Remediation:** Resolved all 14 moderate transitive devDependency `npm audit` advisories (`glob`, `minimatch`, `tar`, `@isaacs/nonrecursive-glob-match`) to achieve `0` vulnerabilities across all 897 packages; cleaned Gitleaks false-positive test literals and storage key patterns.

---

## [1.1.6] — 2027-01-02

### Fixed
- **Institution Type & Subtype confirmation reappearing on every desktop launch:** The pre-login branding-only institution view omitted the confirmed profile, and the post-login mirror wrote that reduced object back over the full SQLite record. The public view now carries the non-sensitive profile classification, `institution` writes are additive (omitted keys keep stored values; profile fields can never be blanked), the login mirror lets persisted values win, and startup self-heals a lost confirmed profile (`electron/database.cjs`, `src/store/useAuthStore.ts`, `src/db/startupOrchestrator.ts`). Regression test: `src/tests/institutionProfileConfirmationPersistence.test.ts`.
- Non-admin `getById('system_settings', 'institution')` now returns the same filtered view as `getAll`.

### Added & Merged
- **Attendance Studio** (from `feature/attendance-studio`): ZKTeco TCP connector, hardened device supervisor, shared rules contract packaged in `app.asar`, punch-loss recovery, daily record reconciliation, report/PDF/Excel parity, live notification feed (SQLite `v13` / Dexie `v23`).
- **Admission & Selection:** Universal Admission Studio, simplified direct enrollment, optional `ভর্তি নির্বাচন` (exam / lottery with Live Lottery Studio), merit-based class roll finalization, 2-page Admission Form + Form Design Studio, FK-safe student delete.
- **Database hardening:** single-authority architecture, isolated concurrent transactions, explicit transaction scopes with OCC conflict detection, canonical academic ordering.

---

## [1.1.5] — 2026-12-26

### Fixed & Hardened (Onboarding Lifecycle & Security Remediation)
- **Canonical Onboarding State Machine & Atomic First-Admin Bootstrap (`BUG-ONB-01`):** Fixed fresh-install onboarding Step 3 -> Step 4 failure caused by invoking authenticated HR `addStaffMember`/`updateStaffMember` (`hr:manage_staff`) before admin creation. Introduced `src/services/onboardingService.ts` with explicit states (`NOT_STARTED`, `IN_PROGRESS`, `COMMITTING`, `FAILED_RECOVERABLE`, `COMPLETED`), scoped durable setup draft (`onboardingDraft`), awaited step transitions with double-click guards, local-only pre-auth image compression (removing unauthenticated `/api/upload-document` calls), atomic SQLite `auth:setup` transaction with linked headmaster HR record + readback verification on Desktop, and recoverable RBAC-enforced staged bootstrap on Browser/PWA.
- **Browser Onboarding Replay Protection & Cross-Module Permission Hardening:** Blocked replaying `setOnboarded()` / `completeOnboardingBootstrap()` after completion on Browser/PWA (matching Desktop SQLite); guarded optional HR headmaster sync in `InstitutionSettings.tsx` with `checkPermission('hr:manage_staff')` and awaited persistence before success toast.
- **Realistic Production Smoke & Regression Gates:** Updated `scripts/smoke-test-production.cjs` to populate realistic institution-head (BN/EN + PDS ID), address, and contact fields in Step 3 and verify single linked HR headmaster persistence in IndexedDB after browser reload; added `src/tests/onboardingLifecycleAndSecurity.test.ts` (10 tests covering browser + real SQLite).

---

## [1.1.4] — 2026-12-26

### Added & Improved
- **Complete Student Module Policy & Document Workflows (`3217e17`):** In-app BD Govt 35×45mm `.svg` (`<= 150 KB`) photo/document cropper (`GovtSvgImageCropperModal.tsx`), `001–999` roll padding, `<= 7`-digit Student ID, exact 17-digit BRN validation, live BN/EN script warnings, `deferAddNewUntilCommit` in `CreatableSelect.tsx`, 1-page A4 `FullStudentReportDocument`, unified bilingual Excel round-trip (`STUDENT_FIELD_REGISTRY` + two-pass script-guarded mapping), Smart Import PDF text extraction / OCR / optional Gemini multimodal runner, single-student marksheet modal (`StudentSingleMarksheetModal.tsx`), and field-by-field document verification with zoom lightbox.
- **Single Default Academic Category Invariant (`src/store/useAppStore.ts`):** Enforced strictly one `isDefault: true` record across `admissionYears`, `academicSessions`, `academicClasses`, `academicGroups`, and `academicSections`.
- **Legacy Layout & Schema Merge (`layoutAndSchemaMergeService.ts`, `LegacyLayoutMergeBanner.tsx`):** Automatic non-destructive reconciliation + 1-click `লেআউট মার্জ` banner for upgrading installations.
- **Versioned PWA Cache Revision (`vite.config.ts`):** Added `workbox.cacheId` (`biddalok-v${pkg.version}`), `skipWaiting`, `clientsClaim`, and `cleanupOutdatedCaches` so stale caches cannot serve older bundles under a newer version label.
- **Global Version Single Source of Truth & CI Gate (`scripts/verify-version-consistency.cjs`):** Removed hardcoded version literals from `server.ts` (`/api/health`), `src/services/backupService.ts`, and `build-windows-exe.bat`; updated `VersionUpgradeWelcomeModal.tsx`, `README-DESKTOP.md`, and `THIRD_PARTY_NOTICES.md`; added `npm run verify:version` to `.github/workflows/ci.yml` and `.github/workflows/build-release.yml`.
- **Knowledge Base Consolidation (`7ccd027`):** Consolidated `docs/PROJECT_MEMORY.md`, `ROADMAP.md`, `docs/TECHNICAL_DOCUMENTATION.md`, `docs/DATABASE_AND_STUDENT_ENGINEERING_POLICY.md`, `AGENTS.md`, and `README.md`.

---

## [1.1.3] — 2026-12-25

### Security, Integrity & Crash Recovery
- **Browser Command Adapter RBAC & Exam Protection (R-01, R-02):** Enforced published/approved/locked and missing-status exam protection across all browser `commandBridge.ts` `examResults` mutations/deletions; enforced centralized read authentication, public-only unauthenticated `system_settings`, and non-HR `staff` PII redaction.
- **Full RBAC & CodeRabbit Remediation (CR-01..CR-09, Gap #2):** Enforced `isActive !== false` across `guard.ts` & `RequireRole`, locked `/hr`, `/testimonial`, and `/committee` routes and store mutations, enforced `students:create` on `addStudent` and `students:edit`/`students:delete` on all student mutations, and moved internal auth credential persistence directly to canonical Dexie `systemSettings`.
- **Key-Aware Local Folder & Google Drive Encrypted Backup/Restore (C-08, R-03, Gap #1):** Added AES-256-GCM + PBKDF2-SHA-256 encrypted Local Folder (File System Access API) and optional Google Drive backup/restore integrated with `collectLiveInstitutionPayload()` and `restoreInstitutionFromBackup()`, key-namespaced blob deduplication, and mandatory read-back + decrypt verification of every referenced blob.
- **Electron SQLite Startup Crash Recovery & v21 Tables (C-03, C-04, Gap #3, Gap #4):** Added `recoverInterruptedRestoreIfNeeded` on SQLite startup to roll back crash-interrupted `DB_COMMITTED` restores from pre-restore snapshots; added canonical SQLite & backup support for `studentDocumentVerifications` and `studentIdCardRecords`.
- **Finance, Payroll & Media Integrity (C-07, C-09):** Enforced student/feeHead/account/open-fiscal-period validation inside Dexie transactions; enforced 150,000-byte cap, active SVG rejection, EXIF stripping, and inert SVG wrapping in `imageUtils.ts`.

### Student Workflows & UI Fixes
- **Student Profile (§13) & Immutable ID Card Issuance:** Added per-field document reconciliation (`StudentDocumentVerificationPanel`), dedicated ID Card tab (`StudentProfileIdCardTab`) rendering immutable issuance snapshots persisted from `StudentIdCard.tsx`, active-only curriculum resolution, and locale-strict addresses.
- **Enrollment, Smart Import & Excel Round-Trip (§§4–11):** Wired `resolveCanonicalAcademicDefaults` into `StudentEnrollmentModal` and `Students` (fixing `ReferenceError: admissionYears is not defined`), removed dummy Excel template rows and fabricated defaults, upgraded Excel export to full bilingual schema with `@` text formatting, rebuilt `SmartImportModal` without CSP-blocked iframes, and removed hardcoded `134/148` CA fallback guesses in `academicRelations.ts`.

---

## [1.1.2] — 2026-12-23

### Security & Critical Fixes
- **Electron IPC RBAC & Active Session Enforcement (P0-15):** Enforced `user.isActive === 1` with automatic session revocation on account disablement (`auth:set-user-active`), restricted unauthenticated `system_settings` reads strictly to public branding keys, and enforced admin authorization across `bulkInsertOrReplace`, `delete`, `bulkDelete`, and `createPreUpgradeBackup`.
- **Atomic SQLite Restore, Staged Media & Foreign Key Integrity (P0-03, P0-04):** Pre-validates and stages incoming backup media in an isolated directory before DB mutation; enforces `PRAGMA foreign_key_check` (quarantining orphaned rows to `quarantineRecords`) and `PRAGMA quick_check` before `COMMIT` with automatic rollback on failure.
- **Onboarding State Machine & Password Persistence Fix:** Added explicit durable onboarding states (`NOT_STARTED` / `IN_PROGRESS` / `COMPLETED`) via SQLite `auth:status` and canonical Dexie/IDB vault resolution so incomplete onboarding resumes safely instead of prompting for a non-existent password, and committed passwords verify reliably across restarts.
- **Curriculum Religion Variant & Subject Eligibility Fix:** Added shared canonical resolvers (`resolveStudentReligionSubjectCode`, `resolveStudentValidationSubjectCodes`) that exclude inactive subjects and bulk religion variants, eliminating false multi-religion conflicts when selecting valid electives, CA, or 4th subjects while preserving strict multi-religion conflict rejection.
- **Progress Report QR Verification & Canonical Policy Resolution (P0-01, P1-11):** Separated authoritative live DB verification from unsigned offline QR previews (amber unverified preview banner) and aligned public verification with active-only curriculum, per-student subjects, configured `examRankingPolicy`, and strict term matching.
- **Upgrade Reconciliation Safety (P0-02):** Required verified desktop pre-upgrade SQLite backups, propagated write failures (`throwOnError`), and added durable read-back verification before committing `dataMigrationLedger`.
- **Finance & Payroll Accounting Invariants (P1-06, P1-07):** Enforced positive safe integer amounts, existing same-student posted invoice checks, over-allocation/overpayment rejection, idempotency intent checks, collision-free voucher numbers, and authoritative source run `periodId`.
- **Production Hygiene & Domain Fixes (P0-05, P1-08, P1-09, P1-10, P2-13):** Removed demo fixture injection from production `TestimonialWorkspace`, added missing v20 master/activation tables to `backupService`, added `.biddalok-manifest.json` deletion tracking for unpublished website pages, made alumni board exam detection Madrasa/BMEB-aware, and removed unreachable code in `electron/ipcMedia.cjs`.

---

## [1.1.1] — 2026-12-22

### Added
- **Crash-Safe SQLite v9 Durability & Unload Flush (`electron/database.cjs`, `src/db/database.ts`, `src/db/startupOrchestrator.ts`, `src/components/exam/MarkEntryGrid.tsx`):** Dedicated SQLite v9 `examResults` durability, automatic WAL checkpoint flushing, deterministic post-login hydration, and mark-entry unload flush to prevent data loss on abrupt restarts or power cuts.
- **Assessment Configuration Versioning, Reconciliation & 1-Click Auto-Fix (`src/utils/assessmentReconciliation.ts`, `src/components/exam/AssessmentReconciliationModal.tsx`, `src/components/exam/AssessmentConflictActionBar.tsx`, `src/components/curriculum/ClassSubjectsManager.tsx`):** Detects existing exam marks affected by Assessment Structure changes (e.g., removing MCQ and moving to CW/Prac/CT), versions subject mappings (`assessmentConfigVersion`, `assessmentSchemaSignature`), protects published/approved exams from silent mutation, adds an actionable conflict quick-nav & 1-click Auto-Fix bar, and provides user-approved reconciliation strategies (`Clear Obsolete`, `Map & Merge` with max-marks clamping, `Reset for Re-entry` with recovery snapshot, or `Keep Untouched`).
- **Subject-wise Bulk Marks Deletion with Undo Recovery (`src/components/exam/MarkEntryGrid.tsx`, `src/store/useAppStore.ts`):** Scoped strictly to `(Session, Exam, Class, Section, Subject)` with exact affected student count preview, RBAC permission check, published-exam super-admin guard, audit trail (`EXAM_MARKS_BULK_DELETED`, `EXAM_MARKS_RESTORED`), and 1-click Recovery Snapshot restore.
- **Centralized Merit Ranking Policy with Mandatory Pass-First Hierarchy (`src/components/exam/internal/InternalExamSettings.tsx`, `src/utils/examCalculations.ts`):** Configurable `Total Obtained Marks Based` vs `GPA Based` ranking and deterministic tie-breaker order in Exam Settings, enforcing 3-tier Pass-First priority (All Compulsory Passed > Failed 1+ > Absent/Withheld/Unentered) uniformly across Merit List, Tabulation Sheet, Marksheet, Progress Report, Result Statement, Dashboard, PDF, and Excel exports.
- **5-State Mark Distinction (`entered | zero | absent | not_entered | not_applicable`):** Eliminates silent coercion of unentered/absent marks to numeric `0` in both DB saves and evaluation; renders `not_entered` cells as blank (`''`), genuine `0` as `0`/`০`, and `absent` as `A`/`অনু.`.
- **Fixed-A4 Marksheet Studio, Promotion Report Studio & QR Verification (`src/components/exam/StudentMarksheetCard.tsx`, `src/components/exam/reports/PromotionReportStudio.tsx`, `src/pages/ProgressReportVerificationPage.tsx`):** Right-side marksheet studio controls, configurable QR payload modes, public progress-report QR verification, refined tabulation pie charts & full-page row capacity, and printable Blank Marks Entry Sheets.
- **Activated Core Institutional ERP Modules (`src/pages/students/*`, `src/pages/institution/HostelManagementPage.tsx`, `src/components/finance/*`, `src/pages/communication/components/OfficialCorrespondenceWorkspace.tsx`):** Activated Student Promotion, Transfer, Discipline, Alumni, Hostel Management, Student Fee Collection Workspace, Chart of Accounts, and Official Correspondence Workspace, alongside Madrasah curriculum support and `YYCCRRR` student ID generation.
- **Rebuilt Multi-Engine Encrypted Backup, Safety Vault & Disaster Recovery (`src/components/system/BackupRestoreWorkspace.tsx`, `src/components/system/OnboardingBackupRestoreModal.tsx`, `src/services/backupService.ts`):** Audited AES-256-GCM backup/restore engine with Safety Vault, onboarding disaster-recovery restore modal, and large-archive OOM fixes.
- **Offline Global Font Embedding & Bilingual Localization (`src/utils/fontLoader.ts`, `src/utils/pdfGenerator.ts`, `src/utils/localizationResolver.ts`, `src/hooks/useSystemFontSync.ts`):** Language-aware `--font-active` typography stack with offline base64-inlined `.woff2` PDF embedding, plus Master Data bilingual label resolution fixing English Marksheets displaying Subject Code instead of Subject Name.
- **Kestrel-Inspired UI, Mobile Optimization & Upgrade Welcome Modal (`src/components/ui/VersionUpgradeWelcomeModal.tsx`, `src/components/ui/QuickCommandPalette.tsx`, `src/components/ui/biddalok-onboarding-shell.tsx`):** System-wide UI refinement, uniform `40px` mobile touch targets, height-measured smart pagination for Admission Register, unified Onboarding Shell, and a one-time Version Upgrade Welcome Modal (`v1.1.0 → v1.1.1`).
- **Release Engineering & Packaging Integrity (`v1.1.1`):** Unified canonical SemVer `1.1.1` from `package.json` → `src/version.ts`, added packaged `app.asar` integrity verification gate (`scripts/verify-electron-package.cjs`), real headless Chromium production browser smoke test (`scripts/smoke-test-production.cjs`) in CI & Release workflows, upgraded CI/Docker to Node 22, filtered `CHECKSUMS.sha256` to active release binaries, and achieved zero `npm audit` vulnerabilities.
- **Universal Bangladesh Education Policy Master & Onboarding Optimization (Dexie v20, SQLite v10):** Replaced institution cards with compact searchable dependent dropdowns (`SearchableSelect`), multi-wing academic support, dynamic profile-aware placeholders, simplified calendar/manual establishment date picker, verified Designation Master (`src/data/educationPolicyMaster.ts`), profile-driven idempotent activation (`src/services/masterActivationService.ts`), profile-change impact preview, and centralized examination centre resolution.
- **Database-Driven Multi-Level Curriculum & Automatic Profile Activation (`src/data/curriculumCatalogMaster.ts`, `src/services/curriculumActivationService.ts`):** Complete NCTB/BMEB curriculum catalog across Primary, Secondary, Higher Secondary/College, School & College, Ebtedayi, Dakhil, and Alim with stable subject IDs, automatic compulsory/optional class-subject binding on canonical `classId`, awaited onboarding persistence, and idempotent startup repair while preserving existing assessment policies.
- **Student-Wise Subject Selection, Mutual Exclusion & Dynamic Tabulation Slots (`src/components/curriculum/StudentSubjectSelectionManager.tsx`, `src/utils/academicRelations.ts`, `src/components/exam/TabulationSheetView.tsx`, `src/pages/exam/ExamResults.tsx`):** Per-student elective, Class 6–8 continuous-assessment select-1, alternative compulsory mutual exclusion (Biology vs Higher Math, Economics vs Civics), and 4th-subject allocation with duplicate prevention, pending-selection reminders, existing-marks confirmation guard, Mark Entry filtering, and shared logical tabulation column groups displaying Subject Master short codes.
- **Apache-2.0 Open-Source Licensing & Security Hardening (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, `public/fonts/LICENSES/`):** Finalized Apache-2.0 licensing for first-party code, bundled verified SIL OFL notices for Kalpurush and SolaimanLipi, hardened `.gitleaks.toml`, and upgraded CodeQL to v4.

### Fixed
- Resolved fresh-browser production startup crash (`Minified React error #130`) in `biddalok-onboarding-shell.tsx` and added automated production browser smoke testing.
- Fixed P0 empty class-wise subject lists after fresh onboarding by resolving canonical `classId`/`className` binding across all 14 institution profiles, awaiting Dexie/SQLite persistence before completing onboarding, and adding multi-wing class auto-resolution in `ClassSubjectsManager`.
- Obsolete legacy MCQ marks are no longer summed into Continuous Assessment totals or displayed as extra columns in Tabulation Sheets.
- Unreconciled assessment mismatches now block final exam policy approval until resolved.
- Resolved `node-gyp` `tar@8` CI/Vercel build crashes and prevented Electron blank-screen packaging regressions.
- Expanded automated test suite to `53` test files (`373` tests passing) covering all 14 institution profiles, curriculum rules, student-wise mutual exclusion, assessment-policy preservation, SQLite v10 migrations, and release engineering.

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
