# Biddalok (বিদ্যালোক) — Permanent Project Knowledge Base & Module Handover Guide

> **Last Consolidated:** 2026-12-26  
> **Canonical Version:** `1.1.5` (Previous tag `v1.1.4` at `e24c2a8` · License: `Apache-2.0`)  
> **Repository:** `https://github.com/AhammadAnsar/Biddalok`  
> **Single Source of Truth Role:** Central consolidated memory synthesized from verified source code, Git history, test evidence, release notes, audit reports, and accessible workspace documentation. Pair with [`AGENTS.md`](../AGENTS.md) and [`docs/DATABASE_AND_STUDENT_ENGINEERING_POLICY.md`](./DATABASE_AND_STUDENT_ENGINEERING_POLICY.md) when starting a fresh, module-focused conversation.

---

## 1. Project Context, Identity & Verified Baseline

- **Product:** **বিদ্যালোক (Biddalok)** by SoftDows — Offline-First Education Institution Management ERP for Bangladesh (secondary schools, madrasahs, primary schools, colleges, and school-and-college institutions).
- **Objectives & Vision:** Give Bangladeshi educational institutions reliable, local-first record custody, board-compliant academic/exam processing, Bengali-first printable outputs, and strong privacy/RBAC without requiring continuous internet or paid cloud hosting.
- **Target Users:** Headteachers / Principals (`super_admin`), institutional admins (`admin`), teachers (`teacher`), accountants (`accountant`), office staff (`staff`), and read-only public QR verifiers (students/guardians/external bodies verifying TC, Testimonial, or Progress Report tokens).
- **Status Legend:** `Proposed` · `Approved` · `Implemented` · `Verified` · `Partially Completed` · `Pending` · `Superseded`.
- **Verified Technology Stack (`package.json`, live codebase):**
  - **UI & Routing:** React `19.0.1` (TypeScript `~5.8.2`), Vite `6.4.6`, Tailwind CSS `4.1.14`, Zustand `5.0.15`, React Router v7, Lucide React, Motion.
  - **Canonical Local Persistence:** Dual offline-first engine — **Dexie.js (`4.4.5`) IndexedDB (`BiddalokDB` schema `v21`)** for Web/PWA + **Electron `better-sqlite3` (`13.0.3`, schema `v10`, WAL + `FULL` durability)** (`electron/database.cjs`) for Windows Desktop, coordinated by `src/db/startupOrchestrator.ts` and `src/db/DatabaseProvider.ts`.
  - **Optional Server & Sync:** Express `4.22.3` (`server.ts` → `dist/server.cjs`), `multer`, `pg` (multi-device PG sync **default-off / Partially Completed**).
  - **Documents, Printing, Import & Fonts:** `@fontsource/noto-serif-bengali`, `jspdf`, `jspdf-autotable`, `html-to-image`, `html2canvas`, `docx`, `@e965/xlsx`, `qrcode.react`, `tesseract.js` (v7). Note: unused `@google/genai` was **removed** (`Superseded`).
- **Verified Engineering Gate Baseline (as of 2026-12-26, post-`BUG-ONB-01` remediation):**
  - `npm run typecheck`: **Verified** (`0` errors)
  - `npm run lint`: **Verified** (`0` errors, `0` warnings)
  - `npm run verify:version`: **Verified** (`v1.1.4` canonical consistency)
  - `npx vitest run`: **Verified** (`59/59` test files, `456/456` tests PASS — including `src/tests/onboardingLifecycleAndSecurity.test.ts` covering browser/Dexie + real `better-sqlite3` desktop atomic bootstrap)
  - `npm run build`: **Verified** (Vite + Workbox PWA `skipWaiting`/`clientsClaim` + `dist/server.cjs`)
  - `npm run smoke:prod`: **Verified** (clean onboarding with realistic Step 3 Institution Head BN/EN + PDS + Address + Contacts, 5 profiles, dashboard, curriculum, post-reload single linked HR headmaster `staff_head_primary`, upgrade transition, offline operation)
  - `npm audit --omit=dev`: **Verified** (`0` vulnerabilities in latest audit log)
  - **Unverified / Pending Release Gates:** Interactive Windows VM installer in-place upgrade over older `v1.1.1` binary (P1-12), Authenticode code signing / Microsoft Store submission, physical mobile browser & A4 print inspection, 5-year scale benchmark (7,500 students × 5 × 150 KB SVG), and external CLI scanners (`semgrep`, `gitleaks`, `coderabbit` absent from local PATH).

---

## 2. Permanent Standards & Design Principles (Single Source Links)

Do **not** duplicate full policy prose here; follow the single authoritative document per topic:

- **Database, Localization, Validation, Media (`.svg <= 150 KB`), Zero-Dummy / Zero-AI-Slop & Student Rules:** [`docs/DATABASE_AND_STUDENT_ENGINEERING_POLICY.md`](./DATABASE_AND_STUDENT_ENGINEERING_POLICY.md) + auto-applied rule [`.agents/rules/biddalok-student-engineering-policy.md`](../.agents/rules/biddalok-student-engineering-policy.md)
- **Storage Architecture Decision (ADR-001):** [`docs/architecture/adr-001-canonical-storage.md`](./architecture/adr-001-canonical-storage.md)
- **System Technical Architecture & ERD:** [`docs/TECHNICAL_DOCUMENTATION.md`](./TECHNICAL_DOCUMENTATION.md)
- **Security Policy & Vulnerability Reporting:** [`SECURITY.md`](../SECURITY.md) & [`PRIVACY.md`](../PRIVACY.md)
- **UI/UX Baseline:** Human-crafted, minimal, responsive, mobile-first (`--mobile-btn-h: 2.5rem` / `40px` below `768px` in `src/index.css`); unified Bengali PDF engine using **`Noto Serif Bengali`**; CR-80 physical ID card dimensions (`54mm × 85.6mm`, `3.18mm` radius).
- **Licensing:** First-party code is `Apache-2.0` ([`LICENSE`](../LICENSE), [`NOTICE`](../NOTICE)); `"private": true` retained in `package.json`; third-party font notices in [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) & [`public/fonts/LICENSES/README.md`](../public/fonts/LICENSES/README.md).

---

## 3. Module-Wise Documentation & Verified Status

All registered entries in `src/data/capabilityRegistry.ts` are **live** (`0` `planned` entries remain). Read only the relevant module entry below when starting a module-focused chat.

### A. Core Persistence, Database, Migrations & Encrypted Backup/Restore
- **Purpose:** Canonical offline-first storage, atomic upgrades, legacy layout merge, disaster recovery, and encrypted cross-device backups.
- **Key Files:** `src/db/database.ts` (Dexie `v21`), `src/db/DatabaseProvider.ts`, `src/db/startupOrchestrator.ts`, `src/db/upgradeReconciliationService.ts`, `src/db/repositories.ts`, `src/db/resetService.ts`, `electron/database.cjs` (SQLite `v10`), `electron/preload.cjs`, `src/services/backupService.ts`, `src/services/localFolderBackupService.ts`, `src/services/googleDriveBackupService.ts`, `src/services/layoutAndSchemaMergeService.ts`, `src/components/system/DataProtectionPanel.tsx`, `src/components/system/LegacyLayoutMergeBanner.tsx`, `src/components/system/OnboardingBackupRestoreModal.tsx`.
- **Database & Logic:** Dexie `v21` adds `systemSettings`, `studentDocumentVerifications`, `studentIdCardRecords`. SQLite `v10` enforces `PRAGMA foreign_keys = ON`, pre-restore snapshot (`VACUUM INTO`), durable `biddalok-restore-journal.json` with startup crash recovery (`recoverInterruptedRestoreIfNeeded`), staged media swap, and mandatory `quarantineRecords` orphan verification.
- **Status:** **Implemented & Verified** (`masterRemediationRegression.test.ts` Suites 1, 3, 6, 8, 9; `existingInstallationUpgrade.test.ts`; `releaseRemediationRegression.test.ts`).
- **Known Issues / Pending:** 5-year multi-GB IndexedDB/Drive quota stress test (`Pending`); physical mobile File System Access permission lifecycle (`Pending`).

### B. Authentication, Onboarding, RBAC & System Administration
- **Purpose:** Zero-default-password first-run setup, durable credential authority, role-based access control, and user/role management.
- **Key Files:** `src/pages/Login.tsx`, `src/pages/OnboardingWizard.tsx`, `src/components/ui/biddalok-onboarding-shell.tsx`, `src/store/useAuthStore.ts`, `src/store/commandBridge.ts`, `src/security/permissions.ts`, `src/security/guard.ts`, `src/pages/SystemAdmin.tsx`, `src/pages/InstitutionSettings.tsx`.
- **Security & Logic:** Interactive 4-step adaptive onboarding (`NOT_STARTED` / `IN_PROGRESS` / `COMPLETED`). Single monotonic revision-tracked credential authority (`C-02`) rejects stale `localStorage` hashes after password rotation. Salted PBKDF2-SHA-256 (`100,000` iterations) in browser; `timingSafeEqual` in Electron. Default-deny RBAC across React routes (`App.tsx`), Zustand store (`useAppStore.ts`), browser `commandBridge.ts`, and Electron IPC (`electron/database.cjs`).
- **Status:** **Implemented & Verified** (Suites 1, 2, 3, 8 in `masterRemediationRegression.test.ts`; `onboardingAndAccess.test.ts`; `smoke:prod`).
- **Pending:** Interactive Windows VM installer test upgrading an older `v1.1.1` install (`Pending`).

### C. Academic, Curriculum & Subject Management
- **Purpose:** Classes, sections, groups, sessions, admission years, canonical defaults, and NCTB/BMEB database-driven curriculum.
- **Key Files:** `src/pages/Academic.tsx`, `src/pages/ClassAndSection.tsx`, `src/services/curriculumActivationService.ts`, `src/services/masterActivationService.ts`, `src/data/curriculumCatalogMaster.ts`, `src/data/educationPolicyMaster.ts`, `src/utils/academicDefaultsResolver.ts`, `src/utils/academicRelations.ts`, `src/components/curriculum/ClassSubjectsManager.tsx`, `src/components/curriculum/StudentSubjectSelectionManager.tsx`.
- **Database & Logic:** Single `isDefault: true` enforced per category across `admissionYears`, `academicSessions`, `academicClasses`, `academicGroups`, `academicSections` in `useAppStore.ts`. 7-tier automatic curriculum activation on canonical `classId`. Student-wise optional/4th subject & mutual exclusion; single applicable religion subject variant resolver (`BUG-CUR-01`); zero hardcoded `134/148` CA fallback guesses.
- **Status:** **Implemented & Verified** (`phase7Curriculum.test.ts`, `masterRemediationRegression.test.ts` Suite 9, `smoke:prod`).

### D. Student Management (Enrollment, List, Profile, Bulk Import, Smart Import, ID Cards, Lifecycle & TC)
- **Purpose:** Complete student lifecycle from enrollment and verification to ID cards, promotion, transfer, discipline, alumni, follow-up, and TC withdrawal.
- **Key Files:**
  - Universal Admission Studio (Simplified Single-Workspace Workflow: Start Campaign -> Applications -> Choose 1 of 4 Methods -> Confirm Admissions -> Print Results): `src/pages/AdmissionEnrollment.tsx`, `src/types/admission.ts`, `src/services/admission/admissionCoreService.ts` (incl. `assignCampaignSelectionMethod`, `inspectApplicationIssues`), `src/services/admission/admissionEnrollmentService.ts`, `src/services/admission/admissionOrchestrationService.ts`, `src/services/admission/admissionTestService.ts`, `src/services/admission/admissionSelectionService.ts`, `src/components/admission/CampaignPolicyModal.tsx`, `src/components/admission/AdmissionMethodPickerModal.tsx`, `src/components/admission/BulkConfirmAdmissionModal.tsx`, `src/components/admission/AdmissionTestWorkspace.tsx`, `src/components/admission/OfficialSelectionImportPanel.tsx`, `src/components/admission/LotteryLiveDrawStudio.tsx`, `src/components/admission/FinalizeAdmissionModal.tsx`, `src/utils/admissionPdfExporter.tsx` (receipt, register, admit cards, seating/attendance sheet, merit/lottery/central results, final register, admission confirmation PDF, Excel).
  - Enrollment & Media Cropper: `src/components/StudentEnrollmentModal.tsx` (supports `mode="enrollment"` and `mode="application"`), `src/components/student/GovtSvgImageCropperModal.tsx`, `src/components/CreatableSelect.tsx`, `src/utils/imageUtils.ts`, `src/utils/generateId.ts`.
  - Directory, Registry & Excel I/O: `src/pages/Students.tsx`, `src/pages/AdmissionEnrollment.tsx`, `src/utils/studentFieldRegistry.ts` (`v2.0.0`), `src/components/AddStudentHubModal.tsx`, `src/components/StudentDataMappingModal.tsx`.
  - Smart Auto-Fill: `src/components/SmartImportModal.tsx`.
  - Profile, Marksheet, Verification & Reports: `src/components/StudentProfileModal.tsx`, `src/components/student/StudentSingleMarksheetModal.tsx`, `src/components/student/StudentDocumentVerificationPanel.tsx`, `src/components/student/StudentProfileIdCardTab.tsx`, `src/components/DocumentVerificationReportModal.tsx`, `src/utils/studentReportPdfExporter.tsx`.
  - CR-80 ID Cards: `src/pages/StudentIdCard.tsx`, `src/components/idcard/Format1StudentCard.tsx`, `src/components/idcard/StudentIdCardSettingsPanel.tsx`, `src/components/idcard/Format1IdCardPrintView.tsx`.
  - Lifecycle & TC: `src/pages/students/StudentFollowup.tsx`, `StudentPromotionPage.tsx`, `StudentTransferPage.tsx`, `StudentDisciplinePage.tsx`, `StudentAlumniPage.tsx`, `src/pages/students/withdrawal/StudentWithdrawalPage.tsx`, `src/services/withdrawalService.ts`, `src/pages/PublicTransferApplicationPage.tsx` (`#/public/tc-apply`), `src/pages/TransferCertificateVerificationPage.tsx` (`#/verify/tc/:token`).
- **Key Rules Verified in `v1.1.3`–`v1.1.5`:** Roll `001–999` (`1`→`001`), Student ID `<= 7` digits, BRN exact `17` ASCII digits, live BN/EN script warnings, blank default `bloodGroup`, deferred `para`/`houseNo` master save, fresh enrollment starts on `basic` tab, BD Govt `35×45mm` `.svg <= 150 KB` cropper, 1-page A4 full student report PDF, blank localized Excel templates (zero dummy rows), two-pass script-guarded column mapping, post-save bulk import state reset, Smart Import PDF text extraction + canvas OCR + optional in-app Gemini multimodal extractor + copyable external AI prompt, single-row directory filters, strict-locale profile & single-student marksheet, field-level `মিল আছে / মিল নেই` verification + lightbox zoom + `আইডি` tab; Universal Admission Studio 11 canonical tables (Dexie v22 / SQLite v12), `pending` decide-later method with lock guards once selection runs/offers/conversions exist, OCC seat-capacity invariant, single-action & bulk orchestrated confirmation (`confirmApplicationAdmission` / `confirmBulkAdmissions`) delegating strictly to `finalizeAdmission()`, CSPRNG rejection-sampled replayable lottery (`FISHER_YATES_CSPRNG_REJECTION_V1`), official import quarantine/idempotency, and isolated admission test merit engine.
- **Status:** **Implemented & Verified** (`universalAdmissionStudio.test.ts`, Suites 5, 7, 9 in `masterRemediationRegression.test.ts`; `smoke:prod`).
- **Pending / Known Caveats:** Physical A4 print legibility inspection, interactive Windows installer `v11 -> v12` upgrade QA, and live two-tab browser PWA concurrent capacity stress test (`Pending`); TC server sync endpoints in `server.ts` remain auth-contained/offline-first (`Partially Completed`).

### E. Examination & Result Engine
- **Purpose:** Internal, Public, and Other exam workflows, mark entry, GPA/merit calculation, tabulation, marksheets, and QR verification.
- **Key Files:** `src/pages/exam/`, `src/utils/examCalculations.ts`, `src/utils/assessmentReconciliation.ts`, `src/components/exam/TabulationSheetView.tsx`, `src/components/exam/MarkEntryGrid.tsx`, `src/components/exam/StudentMarksheetCard.tsx`, `src/components/exam/reports/PromotionReportStudio.tsx`, `src/pages/ProgressReportVerificationPage.tsx`.
- **Business Logic & Security:** 5-state mark cells (`entered | zero | absent | not_entered | not_applicable`); pass-first merit ranking (`failedSubjectCount ASC` before `totalObtained DESC`); durable `examResultTombstones`; published/approved/locked exam writes blocked for non-`super_admin` across store, `commandBridge.ts`, and Electron IPC (`CR-07`, `R-01`). Public `/verify/progress` fails closed on local DB lookups when logged out (`C-10`) and marks unsigned QR snapshots as unverified offline previews (`P0-01`).
- **Status:** **Implemented & Verified** (`exam.test.ts`, `examRefinement.test.ts`, `phase8Grading.test.ts`, `internalExamOverview.test.ts`, `masterRemediationRegression.test.ts`).

### F. Scholarships & Stipends (Revenue & HSP/PMEAT)
- **Purpose:** Government revenue scholarships and PMEAT Harmonized Stipend Program (HSP) 30-question form, NID certificates, and paginated registers.
- **Key Files:** `src/pages/scholarships/`, `src/services/hspStipendService.ts`, `src/pages/scholarships/hsp/hspRegisterPagination.ts`, `src/constants/authorityLogos.ts`, `src/utils/bankMfsResolver.ts`.
- **Status:** **Implemented & Verified** (relational student auto-fill, guardian mobile in English format inside register, `AuthorityLogoManager`).

### G. Committee Governance & Co-Curricular Activities (CCAM)
- **Purpose:** Managing Committee, elections, sub-committees, resolutions, DSHE 36-activity catalog, clubs/scouts, competitions, jerseys, and daily assembly.
- **Key Files:** `src/pages/committee/`, `src/components/committee/CommitteeLetterhead.tsx`, `src/services/committeeElectionService.ts`, `src/pages/Activities.tsx`, `src/services/ccaService.ts`, `src/components/cca/CcaStudentSearchSelect.tsx`.
- **Security:** `/committee` route and mutations enforce `view:committee` / `committee:manage` (`CR-09`).
- **Status:** **Implemented & Verified**.

### H. HR, Staff & Payroll
- **Purpose:** Staff directory, designations, Bangladesh pay scale grades, teacher assignments, attendance, leave, payroll runs, slips, and disbursements.
- **Key Files:** `src/pages/HumanResources.tsx`, `src/services/hrService.ts`, `src/services/payrollService.ts`, `src/components/hr/PayrollManagementTab.tsx`, `src/components/hr/StaffReportModal.tsx`.
- **Security & Integrity:** `/hr` gated on `view:hr`; payroll gated on `hr:payroll`; staff CRUD gated on `hr:manage_staff` (`CR-01`, `CR-03`, `CR-08`); non-HR `staff` reads redact sensitive PII (`R-02`); `disburseSalary` enforces open fiscal period, valid bank account, `amountMinor <= remainingUnpaid`, and idempotency intent (`C-07`, `P1-07`).
- **Status:** **Implemented & Verified**.

### I. Finance & Accounting
- **Purpose:** Double-entry chart of accounts, fiscal periods, fee heads, student invoices, receipts, concessions, and refunds.
- **Key Files:** `src/pages/Finance.tsx`, `src/services/financeService.ts`, `src/components/finance/`.
- **Integrity:** Positive safe integer amounts, valid student/feeHead/account refs, open fiscal period checks, and over-allocation prevention inside Dexie transactions (`C-07`, `P1-06`).
- **Status:** **Implemented & Verified**.

### J. Institutional Website, Testimonials, Address Master & Hostel
- **Website:** `src/pages/Website.tsx`, `src/services/websiteGithubDeployer.ts` (`.biddalok-manifest.json` deletion tracking; throws on corrupt manifest per `P1-09`), `verifyNoPrivateDataLeakage()` privacy gate. **Implemented & Verified**.
- **Testimonials:** `src/pages/Testimonial.tsx`, `src/components/testimonial/TestimonialWorkspace.tsx` (demo fixture buttons removed per `P0-05`), `src/services/testimonialService.ts` (RBAC enforced per `CR-04`). **Implemented & Verified**.
- **Address Master:** `src/pages/AddressManagement.tsx`, `src/pages/MasterDataSettings.tsx` (**8 Divisions, 64 Districts, 494 Upazilas, 4,540 Unions**). **Implemented & Verified**.
- **Hostel:** `src/pages/institution/HostelManagementPage.tsx` (buildings, rooms, overfill prevention, monthly billing). **Implemented & Verified**.

### K. Partial / Contained Subsystems (Honest Disclosure)
- **Optional PostgreSQL Multi-Device Sync (`src/server/routes/api.ts`, `src/services/SyncService.ts`):** **Partially Completed** (disabled by default via `BIDDALOK_ENABLE_PG_SYNC=false` and `ENABLE_CLOUD_SYNC=false`; pull sync & multi-domain conflict UI pending).
- **SMS / Messaging Provider (`src/services/messagingAdapter.ts`):** **Partially Completed** (`TestMessagingAdapter` active; pluggable live SMS gateway configuration pending).
- **Legacy `electron/ipcMedia.cjs`:** **Contained** (unreachable dead code removed per `P2-13`).

---

## 4. Audit & Issue Tracking Summary

Full row-by-row matrices with root causes, affected files, and test names are maintained in these two authoritative trackers (no duplicate table copied here):
- **Full Master Remediation (`C-01..C-10`, `CR-01..CR-09`, `R-01..R-03`, `STU-V113-COMPLETE`):** [`docs/BIDDALOK-REMEDIATION-STATUS.md`](./BIDDALOK-REMEDIATION-STATUS.md)
- **Original Release Defect Matrix (`BUG-CUR-01`, `BUG-AUTH-01`, `P0-01..P0-15`, `P1-06..P1-12`, `P2-13..P2-14`):** [`AUDIT-STATUS.md`](../AUDIT-STATUS.md)

---

## 5. Key Decision & Change History

| Date / Commit | Decision / Change | Status | Rationale / Source |
|---|---|---|---|
| Pre-`1.1.0` | Adopt SQLite (`better-sqlite3`) on Desktop + Dexie on Web/PWA; Zustand as UI cache only | **Implemented** | Prevent full-blob overwrites & memory exhaustion ([`adr-001-canonical-storage.md`](./architecture/adr-001-canonical-storage.md)) |
| `2ea005e` | License first-party code under `Apache-2.0` (`private: true`); remove unused `@google/genai` | **Implemented & Verified** | Clear OSS licensing & clean supply chain ([`LICENSE`](../LICENSE), [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)) |
| `38df5df`–`49baa19` | Pass-first failed-count merit ranking, absent separation, mark tombstones, 7-tier curriculum catalog, mutual exclusion | **Implemented & Verified** | Eliminate grading/resurrection defects & hardcoded subjects (`v1.1.1`) |
| `56019a9`–`44169ed` | Durable onboarding state machine, atomic SQLite restore + FK check, religion variant resolver, single CA lifecycle | **Implemented & Verified** | Resolve restart password bug & curriculum conflicts (`v1.1.2`) |
| `8e85f18`–`55b8894` (`v1.1.3`) | Central RBAC (`CR-01..CR-09`, `R-01..R-02`), single credential revision (`C-02`), encrypted Local Folder + Drive backup (`C-08`, `R-03`), crash recovery (`Gap #4`), Dexie `v21` verification/ID tables | **Implemented & Verified** | Close all P0/P1 audit & CodeRabbit findings ([`RELEASE_NOTES_v1.1.3.md`](./RELEASE_NOTES_v1.1.3.md)) |
| `3217e17` | Single `isDefault` invariant, BD Govt `35×45mm` `.svg <= 150 KB` cropper, 1-page A4 student report PDF, script-pure Excel I/O, Smart Import PDF/OCR/optional Gemini AI, Profile single marksheet + verification lightbox + `আইডি` tab, automatic & 1-click legacy layout merge | **Implemented & Verified** | Complete owner student module policy review ([`DATABASE_AND_STUDENT_ENGINEERING_POLICY.md`](./DATABASE_AND_STUDENT_ENGINEERING_POLICY.md)) |
| `v1.1.5` (DB Hardening) | Single-authority SQLite v11 (90 tables, non-destructive v10→v11 academic master migration, `PRAGMA foreign_keys = ON`), fail-safe Desktop `commandBridge` isolation, `canonicalDb` + `canonicalPersistence` + `useCanonicalQuery`, elimination of all student/staff/academic/examResult/HSP/onboarding dual writes & 43 direct Dexie UI/service imports, permanent ESLint boundary rules + `databaseArchitectureEnforcement.test.ts` | **Implemented & Verified** | Enforce Permanent Database Master Rules A–E across all modules & CI ([`adr-001-canonical-storage.md`](./architecture/adr-001-canonical-storage.md)) |
| `2026-12-27` (`v1.1.5` Universal Admission Studio) | Implemented complete 4-stage Universal Admission Studio (Dexie `v22` / SQLite `v12`, 11 canonical tables, 12 granular `admission:*` RBAC permissions, 5 selection routes: Direct, TC Transfer, isolated Admission Test & Merit Engine, Auditable CSPRNG Rejection-Sampled Lottery + Live Draw Studio, Official Selection Import with Quarantine & Idempotency; OCC seat capacity invariant; single idempotent `finalizeAdmission()` boundary; bilingual PDF/Excel exports; `.bdlk` backup/restore parity) | **Implemented & Verified** | Deliver production-ready Universal Admission Studio on Biddalok's canonical single-authority persistence architecture (`src/tests/universalAdmissionStudio.test.ts`) |
| `2026-12-27` (`v1.1.5` Admission Import Isolation & Live Lottery Studio) | Fixed root-cause bug where Applicant List opened `AddStudentHubModal` (`bulkAddStudents`); added 2-choice New Admission entry (`সরাসরি ভর্তি` vs `ভর্তি প্রক্রিয়া`); built dedicated campaign-scoped `ApplicantImportModal` + `importAdmissionApplicantsBatch()` (`admission:application_write`, 17-digit BRN & leading-zero mobile precision via `XLSX.read(..., { raw: true })`, zero `students`/`enrollments`/`finance` writes, repeat duplicate rejection); redesigned `LotteryLiveDrawStudio.tsx` into a projector-ready 2.5D auditorium ceremony (articulated schoolchild + transparent glass jar + 6-phase reveal + chronological right-hand floating list + privacy mask + refresh cursor resume); added read-only `auditErroneousAdmissionImports()`; added Suite 7 static isolation guard + Suite 9 100-row/300-seat/SQLite tests + real CDP browser verification (`1920×1080` & `390×844`) | **Implemented & Verified** | Permanently isolate Applicant Import from Student Import & Final Admission and deliver projector-ready auditorium Live Lottery Studio (`src/tests/databaseArchitectureEnforcement.test.ts`, `src/tests/universalAdmissionStudio.test.ts`) |
| Superseded | Legacy iframe-based Smart Import browser, static default backup keys, `btoa()` browser passwords, dummy Excel sample rows, multi-student Studio inside single-student profile, direct Dexie/useLiveQuery in UI & services, Desktop→Dexie mirror writes, opening `AddStudentHubModal` from campaign Applicant List | **Superseded** | Security (CSP/auth/RBAC), single-authority DB integrity, import isolation, and UX clarity |

---

## 6. Source Index, Missing Sources & Unverified Notes

- **Verified Primary Sources:** `package.json` (`v1.1.5`), `AGENTS.md`, `src/db/database.ts` (`v22`), `electron/database.cjs` (`v12`), `src/store/domainRegistry.ts`, `src/db/canonicalClient.ts`, `src/db/canonicalPersistence.ts`, `eslint.config.js`, `src/data/capabilityRegistry.ts`, `src/constants/featureFlags.ts`, `src/services/messagingAdapter.ts`, Git log (`Biddalok - GitHub Ready`, `a0bdb0e` → `3217e17`), `CHANGELOG.md`, `AUDIT-STATUS.md`, `docs/BIDDALOK-REMEDIATION-STATUS.md`, `docs/RELEASE_NOTES_v1.1.0..v1.1.5.md`.
- **Missing / Inaccessible Sources:** Earlier Oct–Nov 2026 raw chat transcripts are not stored verbatim in this repository; only their consolidated outcomes recorded in Git commits and prior `docs/PROJECT_MEMORY.md` entries are available. No content from inaccessible chats has been invented or assumed.
- **Historical Doc / Version Notes:** `docs/remediation/phase-*.md` and `docs/RELEASE_NOTES_v1.1.0..v1.1.2.md` are **historical snapshots** kept intact for audit trail; for current state always rely on `docs/PROJECT_MEMORY.md`, `docs/BIDDALOK-REMEDIATION-STATUS.md`, and `AUDIT-STATUS.md`.
- **External CLI Limitations:** `semgrep` and `playwright` CLI were not installed on local PATH; `gitleaks` (`0` leaks found) and full local Vitest/TypeScript/ESLint/production build/smoke tests were executed instead.

---

## 7. How to Start a Fresh Module-Focused Conversation

Keep new prompts concise to conserve context and tokens:

> *"Read `AGENTS.md`, `docs/PROJECT_MEMORY.md` (Section 3 — [Module Name]), and the listed files only. Today we are working on [specific task]. Follow all shared Biddalok policies, verify with tests, and update the relevant status/decision docs when done."*
