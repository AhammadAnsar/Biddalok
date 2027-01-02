# Biddalok (বিদ্যালোক) — System Architecture, Business Logic & Agent Context

This file is automatically loaded at the start of every new session to guarantee 100% architectural continuity, relational data consistency, and exact module understanding across fresh module-focused conversations.

> **Deep Historical Context & Module File Map:** See [`docs/PROJECT_MEMORY.md`](./docs/PROJECT_MEMORY.md) for the full consolidated history across all development sessions, module-by-module file maps, and open follow-ups.
> **Mandatory Database, Localization & Student Policy:** Always follow [`docs/DATABASE_AND_STUDENT_ENGINEERING_POLICY.md`](./docs/DATABASE_AND_STUDENT_ENGINEERING_POLICY.md) across every edit, migration, import/export, and UI customization.

---

## 1. Project Overview & Core Philosophy
- **Application Name**: বিদ্যালোক (Biddalok) Education Management Software (`v1.1.7`, `Apache-2.0`, by SoftDows)
- **Tech Stack**: React 19 (TypeScript), Vite, Tailwind CSS, Zustand, React Router v7, Dexie (IndexedDB), Electron + `better-sqlite3`, Express (`server.ts`), Lucide React, QRCodeSVG, `@fontsource/noto-serif-bengali`, `jspdf`.
- **Core Directives & Non-Negotiable Rules**:
  1. **Strict No-Dummy / No-AI-Slop Policy**: Never generate dummy placeholder data, hardcoded subject/student lists, or simulated non-functional UI modules. Everything must connect to real Zustand + database state and relational models.
  2. **Relational Mapping**: Student records, classes, sections, shifts, groups, subjects, addresses, staff, and designations must always be relationally mapped using their unique IDs (e.g., `classId`, `sectionId`, `groupId`, `designationId`).
  3. **Localization & Number Formatting**: Native support for Bengali script and numerals using `toBengaliNumber()` helper, natural Bengali & English labels, and Bangladesh education board conventions (EIIN, MPO, Board Roll, Registration).
  4. **Unified Bengali PDF Engine**: All printable documents (Exam, Committee, CCAM, Admission Register, TC, Scholarships) must reuse the project's existing PDF/letterhead architecture with **`Noto Serif Bengali`** so Bengali conjuncts render crisply without breaking.
  5. **Strict Physical Dimensions**: Print cards (Student ID, Admit Cards) adhere strictly to standard CR-80 physical dimensions (`54mm` x `85.6mm`, `3.18mm` corner radius).
  6. **Backward Compatibility**: All database/state migrations must be additive and non-breaking so existing users never lose data or get forced to re-onboard.

---

## 2. Directory Structure & Key Subsystems
- `/src/types/index.ts`: Global TypeScript models (`Student`, `StaffMember`, `Institution`, `AcademicClass`, `Section`, `Group`, `Session`, `StudentIdCardSettings`, Exam/TC/Backup/CCAM models).
- `/src/store/useAppStore.ts`: Central Zustand store with relational lookup selectors (`getClassById`, `getSectionById`, `getGroupById`, `getStaffByDesignation`) and persistence mutations.
- `/src/db/`: Dual offline-first persistence layer (`database.ts`, `DatabaseProvider.ts`, `startupOrchestrator.ts`, `repositories.ts`, `resetService.ts`) paired with desktop SQLite in `/electron/database.cjs`.
- `/src/services/`: Domain services — `backupService.ts` (`.bdlk` Web + Electron + recursive `biddalok_media`), `curriculumActivationService.ts` (7-tier institution-specific auto-curriculum), `withdrawalService.ts` (TC & public verification), `hspStipendService.ts`, `ccaService.ts`, `committeeElectionService.ts`, `financeService.ts`, `hrService.ts`, `payrollService.ts`, `testimonialService.ts`, and `admission/` (`admissionCoreService.ts`, `admissionEnrollmentService.ts`, `admissionOrchestrationService.ts`, `admissionTestService.ts`, `admissionSelectionService.ts` — Universal Admission Studio).
- `/src/pages/`: All modules are **live** (zero planned modules remain in `src/data/capabilityRegistry.ts`) — including Onboarding/Login, Academic & Curriculum, Exam (Internal/Public/Other), Students (Universal Admission Studio, ID Cards, Follow-up, Promotion, Internal Transfer, Discipline, Alumni, Withdrawal/TC), Scholarships (Revenue & HSP/PMEAT), Committee Hub, CCAM, Address Management, Hostel, HR, Finance, Reports, Website, and System Admin.
- `/src/components/idcard/Format1StudentCard.tsx`, `StudentIdCardSettingsPanel.tsx`, `Format1IdCardPrintView.tsx`: Master CR-80 Format-1 Student ID Card renderer, scrollbar-free settings panel, and A4 multi-card print engine.

---

## 3. Relational Mapping & Domain Rules
1. **Academic Class, Section & Curriculum Mapping**:
   - `student.classId` -> resolves `className` / `classNameBn` from `classes[]`.
   - `student.sectionId` -> resolves `sectionName` / `sectionNameBn` from `sections[]`.
   - `student.groupId` -> resolves `groupName` from `groups[]`.
   - Subjects are 100% database-driven per institution type/tier with student-wise optional/4th-subject selection and mutual exclusion rules.
2. **Principal / Headmaster Signature**:
   - Resolved relationally from `staff[]` where `designationId === 'des_head_teacher'` or `designation === 'Head Teacher'` or `designationBn === 'প্রধান শিক্ষক'`.
   - If found and `signaturePhoto` exists, it takes precedence. Otherwise, gracefully falls back to `institution.headmasterSignature`.
3. **Emergency Contact**:
   - Uses `settings.emergencyContactNumber` if specified by the user. If left empty, relationally defaults to `institution.mobile`.
4. **Address & Location Hierarchy**:
   - Complete Bangladesh master dataset (**8 Divisions, 64 Districts, 494 Upazilas, 4,540 Unions**) linked relationally across Enrollment, Institution, and Staff forms.
5. **Exam Result Engine Integrity**:
   - Merit ranking sorts failed students by `failedSubjectCount ASC` before `totalObtained DESC`.
   - Absent subjects are tracked distinctly from written failures in both draft and final modes.
   - Clearing marks writes durable `examResultTombstones` across Zustand, Dexie, and SQLite so deleted marks never resurrect on reload.
6. **Simplified Direct Enrollment, Optional Admission Selection & Official Form Studio Invariants**:
   - **`শিক্ষার্থী → নতুন ভর্তি` (`/students/admission`, `src/pages/AdmissionEnrollment.tsx`):** Direct manual enrollment (`StudentEnrollmentModal` -> `addStudent` / `updateStudent`), Excel Student Import (`AddStudentHubModal` -> `bulkAddStudents`), Blank Excel Template, and Smart Fill create canonical `students` records directly — **zero** mandatory admission campaign, **zero** separate applicant staging, and **zero** mandatory document-verification blocker.
   - **`শিক্ষার্থী → ভর্তি নির্বাচন` (`/students/admission-selection`, `src/pages/students/AdmissionSelectionPage.tsx` & `src/services/admission/enrolledSelectionService.ts`):** Optional, independent sub-module with **exactly two options** — **`ভর্তি পরীক্ষা`** and **`ভর্তি লটারি`** (Office Mode + 4-Avatar Realistic Front-Glass-Box Paper-Unfold Auditorium `LotteryLiveDrawStudio.tsx`) — featuring professional management & statistics sub-windows, left-aligned bulk selection controls, and operating over existing enrolled `students` (manually enrolled and Excel-imported equally available).
   - **Selection Isolation, Merit-Based Class Roll Final Admission & Activity Cascade Delete (Enforced Permanently in CI):** Optional `ভর্তি পরীক্ষা` and `ভর্তি লটারি` reference existing `enrollment.id || student.id`, **NEVER** create duplicate `admissionApplicants`, **NEVER** write to academic `examResults`, **NEVER** delete `students`, and hard-block local selection if `isMandatoryCentralSelection === true`. Authorized single/bulk final admission confirmation (`applyEnrolledSelectionAdmissionDecision`) assigns 3-digit Class Rolls (`001`, `002`...) strictly by Exam Merit or Lottery Rank while preserving original `formNo` in canonical `students`; deleting an exam/lottery activity cascades 100% of that activity's records while leaving final admitted students in `students` untouched. Official result PDFs (`exportSelectionResultPdf`) render on the institution's letterhead pad with **Primary Selected** and **Waiting List** on strictly separate A4 pages.
   - **Code-Native 2-Page Admission Form, Detachable Sheet & Form Design Studio:** Reference-matched 2-page `AdmissionFormDocument`, 1-page `AdmissionDetachableSheetDocument`, and institution-scoped `ফরম ডিজাইন সেটিংস` (`AdmissionDocumentStudioModal.tsx` + `src/utils/studentAdmissionDocumentMapper.ts`) are available directly from `নতুন ভর্তি`, `শিক্ষার্থী তালিকা` (`Students.tsx` — without any full-class PDF toolbar button that could freeze the UI), and `StudentProfileModal.tsx` with zero hardcoded school data.
   - **Historical Legacy Archive Resolution & FK-Safe Student Delete:** Deleting students in `Students.tsx` / `AdmissionEnrollment.tsx` atomically cleans RESTRICT-linked `admissionConversions`, `enrollments`, `admissionTestEntries`, and `cca*` rows on both SQLite and Dexie; unresolved legacy archived applications can be reviewed in `নতুন ভর্তি` to either directly admit (`admitLegacyUnadmittedApplications`) or permanently delete (`deleteLegacyUnadmittedApplications`) alongside Excel export.

---

## 4. ID Card Format-1 Configuration Schema
- **Top Header Graphic Themes**: `'classic_clean'` | `'curved_header'` | `'geometric_header'` | `'ribbon_header'` | `'wave_header'` | `'minimal_header'`.
- **Top Graphic Text Contrast**: If a dark/filled top header graphic is active, the institute name automatically turns `#ffffff` (pure white) with white-tinted address text to guarantee optical readability.
- **Photo Shapes**: `'rounded'` (rounded-md) | `'circle'` (rounded-full) | `'square'` (rounded-none) | `'oval'` | `'hexagon'` (clip-path).
- **Photo Frames**: `'simple'` | `'double'` | `'gold'` | `'accent'` | `'shadow'` | `'none'`.
- **Back Divider Styles**: `'solid'` | `'double'` | `'gradient'` | `'dashed'` | `'wave'`.
- **Signature Box Background**: `'white'` | `'light_tint'` | `'transparent'`.
- **Signature Text Color Mode**: `'auto'` | `'white'` | `'gold'` | `'dark'`.

---

## 5. Permanent Database Master Rules, Engineering Mandates & Automated Enforcement
On every new conversation and across **all modules** (not only onboarding) — **NON-NEGOTIABLE**:
1. **One Logical Database, One Authority Per Runtime (Master Rule A):**
   - **Windows/Electron Desktop:** SQLite (`better-sqlite3`, schema v12, `PRAGMA foreign_keys = ON`) via `electron/database.cjs`. Desktop MUST fail safely if `desktopApi.db.invoke` is unavailable—NEVER silently fall back to IndexedDB/Dexie and NEVER mirror SQLite writes to Dexie.
   - **Browser/PWA:** IndexedDB via Dexie (`BiddalokDB` v22) exclusively through `src/store/commandBridge.ts`.
   - **PostgreSQL:** Optional, explicitly configured sync infrastructure only (disabled by default; never required for local operation).
   - **Zustand** is UI state and a query-derived cache—never the authoritative database.
2. **Canonical Data Access Boundary (Master Rule B):**
   - Every business read, write, bulk operation, and multi-table transaction MUST flow through `Domain Service / Store -> DatabaseProvider / canonicalDb -> commandBridge -> Runtime Adapter`.
   - **Zero** direct `dexie`, `dexie-react-hooks` (`useLiveQuery`), `idb-keyval`, `src/db/database`, or `desktopApi.db.invoke` imports/calls in UI components, pages, or domain services. Use `DatabaseProvider`, `canonicalDb` (`src/db/canonicalClient.ts`), `canonicalPersistence` (`src/db/canonicalPersistence.ts`), and `useCanonicalQuery` / `useLiveCanonicalQuery` (`src/hooks/useCanonicalQuery.ts`).
   - Enforced permanently by ESLint (`eslint.config.js` `no-restricted-imports` & `no-restricted-syntax`) and `src/tests/databaseArchitectureEnforcement.test.ts` in CI.
3. **Single-Owner Relational Integrity & Zero Dual Writes (Master Rule C):**
   - Every canonical entity domain in `CANONICAL_ENTITY_DOMAINS` (`src/store/domainRegistry.ts`) has ONE owner, ONE SQLite table, ONE Dexie table, and 100% `.bdlk` backup/restore parity.
   - `academicClasses`, `academicGroups`, `academicSections`, `academicSessions`, `admissionYears`, `curriculums`, `curriculumMappings`, and `masterSubjects` are owned strictly by their canonical relational tables (never dual-written to `system_settings` JSON).
   - `students` is the single student master; `students_v2` is a retired legacy staging table.
4. **Transactional Integrity, Idempotency & No Silent Failures (Master Rule D):**
   - Validate inputs and permissions before mutation. Use atomic `DatabaseProvider.transaction(...)` / `canonicalDb.transaction(...)` for dependent multi-table writes.
   - A durable mutation executes once and must succeed before UI state or success notifications advance. Never swallow persistence errors or poison tombstones after a failed delete.
5. **Lifecycle-Aware Authorization & Security by Default (Master Rule E):**
   - Authentication, RBAC, entity scope, and published-exam locks are enforced at the authoritative `commandBridge` / `electron/database.cjs` command boundary on BOTH runtimes.
   - Never add permission bypasses, anonymous business mutations, or hardcoded admins. Bootstrap/onboarding paths remain narrowly scoped and replay-blocked after completion.
6. **Realistic Testing & Regression-First Development:** Every confirmed defect requires a permanent automated regression test that fails before the fix and passes afterward, tested with real RBAC, Bengali/English data, failure paths, and restarts.
7. **Documentation & Verification Gate:** Load targeted context (`AGENTS.md`, `docs/DATABASE_AND_STUDENT_ENGINEERING_POLICY.md`, `docs/architecture/adr-001-canonical-storage.md`, `docs/PROJECT_MEMORY.md`), preserve mobile uniform button height (`--mobile-btn-h: 2.5rem` / `40px` under `< 768px`) and canonical `package.json` version (`1.1.7` — never bump without explicit authorization), and always run `npm run typecheck`, `npm run lint`, `npm test` (plus `npm run build` and `npm run smoke:prod` for structural/startup/DB changes) before concluding.

---

## 6. Mandatory Automatic Sync & Push Rule (`Biddalok - GitHub Ready`)
Owner standing instruction (approved 2026-12-12) — *unless explicitly held/overridden by the user for a specific turn*:
- **Whenever any feature update, bugfix, security remediation, or documentation edit is completed and verified** (`npm run typecheck`, `npm run lint`, `npm test` pass):
  1. Immediately synchronize all clean project updates into `g:\Vibe Projects\Biddalok\Biddalok - GitHub Ready` using `node scripts/sync-github-ready.cjs "<conventional-commit-message>"`.
  2. **Never** delete or re-initialize `Biddalok - GitHub Ready/.git` and **never** rewrite pushed history on `origin/main` (`https://github.com/AhammadAnsar/Biddalok.git`). Always fast-forward (`git pull --ff-only origin main`) before committing so pushing updates the existing repository cleanly.
  3. **Strictly exclude** `node_modules`, `dist`, `release`, `archive`, `scratch`, `biddalok_media`, `Website Demo with CMS`, `assets`, `metadata.json`, `docs/remediation`, `.env*` (except `.env.example`), and local `*.sqlite`/`*.db`/`*.bdlk`/`*.exe` files.
  4. Attempt non-interactive push (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`) to `origin main`. If local Git Credential Manager has no stored token yet, clearly notify the owner to complete the one-time sign-in or click Push in GitHub Desktop.
