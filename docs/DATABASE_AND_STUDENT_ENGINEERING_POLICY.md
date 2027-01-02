# Biddalok (বিদ্যালোক) — Permanent Database, Localization & Student Engineering Policy

> **Mandatory Architectural Policy:** Every future feature, bugfix, migration, UI edit, import/export modification, or customization in Biddalok MUST strictly obey this policy without exception.

---

## 1. Zero-Dummy, Zero-Junk & Zero-AI-Slop Mandate
1. **No Hardcoded or Dummy Data:** Never seed, export, template, or fall back to fake rows (`John Doe`, `জন ডো`, `Sample School`, hardcoded subject codes like `134/148`, fabricated `Male` gender, fabricated today's date as `dateOfBirth`, or default blood groups).
2. **Human-Crafted UI Only:** Every button, label, table, and modal must serve a real operational task for school administrators and teachers. Do not add decorative badges, redundant studio toolbars inside single-student views, or vague toast messages.
3. **Single Source of Truth Storage:** All records persist relationally through canonical IDs (`classId`, `sectionId`, `groupId`, `sessionId`, `admissionYearId`, `locationId`) across Dexie (`BiddalokDB`) on Web/PWA and SQLite (`electron/database.cjs`) on Windows Desktop.

---

## 2. Canonical Academic Defaults (`Academic > Class & Section`)
1. **Single Default Invariant:** Across `admissionYears`, `academicSessions`, `academicClasses`, `academicGroups`, and `academicSections`, **at most ONE** active item per category may have `isDefault === true`. Setting a new default automatically unsets any previous default in that category.
2. **Cross-Module Default Consumption:** Student Enrollment, Bulk Excel Import Hub, and the Student Directory (`Students.tsx`) MUST initialize from `resolveCanonicalAcademicDefaults()`. Users may freely change filters to view other cohorts or `'all'`.

---

## 3. Strict Bilingual Separation (Bangla vs. English Interface & Columns)
1. **Locale-Pure UI Rendering:** When `language === 'bn'`, all dropdowns, profile fields, academic labels (`yearBn`, `nameBn`), and location hierarchies (`villageBn`, `postOfficeBn`, `unionBn`, `upazilaBn`, `districtBn`, `divisionBn`) MUST render Bangla data. When `language === 'en'`, they MUST render English data (`year`, `name`, `village`, `postOffice`, `union`, `upazila`, `district`, `division`).
2. **Script Validation & Live Warnings:**
   - Bangla text fields (`nameBn`, `fatherNameBn`, `motherNameBn`, Bangla address fields) MUST reject/warn immediately if English Latin characters (`[A-Za-z]`) are entered.
   - English text fields (`name`, `fatherName`, `motherName`, `guardianNameEn`) MUST reject/warn immediately if Bangla characters (`[\u0980-\u09FF]`) are entered.
3. **Excel Template, Import & Export Integrity:**
   - Sample Excel templates are generated dynamically from the live `STUDENT_FIELD_REGISTRY` (all Student DB columns, pure Bangla headers in Bangla mode, pure English headers in English mode, `@` text format for IDs/BRN/NID/mobile/roll, **zero dummy rows**).
   - Excel export MUST keep Bangla values strictly in Bangla columns and English values strictly in English columns so round-trip re-importing never swaps scripts.
   - Confirming & saving a bulk import MUST clear staged file state so re-opening Bulk Import starts clean; closing without saving preserves unsaved staged work.

---

## 4. Field-Level Identifiers & Domain Constraints
1. **Class Roll (`roll`):** Strictly `1–3` digits (`001`–`999`). Typing `1` (or `১`) automatically formats to `001`. Never exceed 3 digits.
2. **Student ID (`studentId`):** Strictly maximum `7` ASCII digits (`YYCCRRR`). Never overflow to 8+ digits.
3. **Online Birth Registration Number (`birthRegistrationNo`):** Strictly **exact `17` ASCII English digits (`0-9`)**. Warn immediately if `< 17`, `> 17`, or non-English digits are typed.
4. **Blood Group (`bloodGroup`):** Must start blank (`""`) by default—never pre-select a blood group or force a conflicting value.
5. **Deferred Address Master Learning (`para`, `houseNo`):** Free-text Para/Mohalla and House Name/Holding No must NOT mutate `masterData` on keystroke; persist new master items only when advancing to another tab or saving the form.
6. **Fresh Enrollment Tab Reset:** Opening a new student enrollment form MUST always start on the first tab (`basic`), never on the last visited tab of a previously saved student.

---

## 5. Media & Document Policy (Bangladesh Govt Format `.svg` `<= 150 KB`)
1. **In-System Cropper & `.svg` Storage:** Student photos (Bangladesh Government official passport/student aspect ratio `35mm × 45mm`) and uploaded supporting documents MUST pass through the built-in cropper/compressor and be stored as **inert `.svg` (`data:image/svg+xml;base64,...`)** strictly **`<= 150 KB` (`150,000` bytes)**. Active/executable SVG scripts or event handlers are strictly forbidden.

---

## 6. Student Profile, Single-Page A4 PDF & Verification Standards
1. **Full Student Report PDF:** Must fit cleanly onto **one A4 page** with readable `Noto Serif Bengali` typography, stacked Bangla/English parent names in a single row, and combined Parent Profession + Income in a single row/column.
2. **Assigned Curriculum Subjects:** Show only subjects actively mapped to the student's class, group, optional 4th subject, religion, and the **explicitly configured class Continuous Assessment subject** from Academic > Curriculum (never dump unchosen CA pool subjects).
3. **Single-Student Marksheet & Progress View:** Clicking "View Marksheet" inside a Student Profile must display **only that student's marksheet and progress summary**—never mount the multi-student Result Statement Studio (`StudentMarksheetCard` studio chrome).
4. **Official Admission Form, Design Studio & ID Card Tab:**
   - Filled 2-page Official Admission Forms (`AdmissionFormDocument`), 1-page Detachable Admit Card / Admission Confirmation Sheets (`AdmissionDetachableSheetDocument`), and institution-scoped `ফরম ডিজাইন সেটিংস` (`AdmissionDocumentStudioModal`) are downloadable directly (individual, selected, and bulk PDF) from `নতুন ভর্তি`, `শিক্ষার্থী তালিকা`, and `StudentProfileModal` using real database records with zero fabricated values.
   - Document verification is never a mandatory digital gate blocking enrollment or selection; historical `studentDocumentVerifications` records remain preserved non-destructively while printable office-use verification spaces remain on Page 2 of the Admission Form.
   - Provide a dedicated **ID (`আইডি`)** tab displaying the student's issued CR-80 ID card (or an honest empty state if not yet generated).

---

## 7. Seamless Legacy Upgrade & Layout/Structure Merge
1. Every update must automatically migrate and reconcile legacy device state non-destructively (clearing outdated PWA caches via `skipWaiting`/`cleanupOutdatedCaches`, enforcing single academic defaults, normalizing 3-digit rolls, and backfilling bilingual location labels from `learnedLocations`).
2. Whenever legacy layout/cache/schema drift is detected—or at the user's request—provide a 1-click **Merge Latest Layout & Structure** action that upgrades UI/schema state while preserving 100% of institutional data.

---

## 8. Lifecycle-Aware Authorization, Transactional Integrity & Idempotency
1. **Lifecycle-Scoped Drafts vs. Authenticated Mutations:** Pre-authentication workflows (such as fresh installation onboarding) MUST persist only strictly scoped, validated setup drafts (`onboardingDraft` + `onboardingState`) and MUST NEVER call ordinary authenticated business mutations (`addStaffMember`, `updateStaffMember`, `/api/upload-document`, etc.).
2. **Atomic / Recoverable First-Admin Bootstrap & Replay Lock:** Final onboarding submission commits admin credentials, institution configuration, academic master data, and at most one deterministically linked institution-head HR record (`CANONICAL_HEADMASTER_STAFF_ID = 'staff_head_primary'`) atomically (SQLite `BEGIN IMMEDIATE TRANSACTION` on Desktop; recoverable RBAC-enforced staged commit with durable read-back verification on Browser/PWA). Completed onboarding is strictly terminal and replay-blocked on both runtimes.
3. **No Silent Persistence Failures or Optimistic False Success:** Critical state transitions and settings saves MUST await durable persistence and verify read-back where applicable before advancing UI state or displaying success notifications; failures must roll back transient state and surface specific localized errors.
4. **Cross-Module Permission Guards:** When an authenticated screen performs an optional secondary sync to another domain (e.g., `InstitutionSettings` syncing headmaster metadata to HR `staff`), it MUST check the secondary domain's permission (`checkPermission('hr:manage_staff')`) before mutating and handle errors cleanly.

---

## 9. Permanent Database Master Rules & Automated Boundary Enforcement
1. **One Logical Database, One Authority Per Runtime:** Windows/Electron uses SQLite (`electron/database.cjs`, schema v12, `PRAGMA foreign_keys = ON`) exclusively and fails loudly if IPC is unavailable (never silently switching to IndexedDB or mirroring to Dexie). Browser/PWA uses Dexie (`BiddalokDB` v22) exclusively through `src/store/commandBridge.ts`. PostgreSQL remains optional and disabled by default.
2. **Canonical Access Boundary:** All feature code, UI components, pages, stores, and domain services MUST read/write strictly through `DatabaseProvider`, `canonicalDb` (`src/db/canonicalClient.ts`), `canonicalPersistence` (`src/db/canonicalPersistence.ts`), and `useCanonicalQuery` / `useLiveCanonicalQuery` (`src/hooks/useCanonicalQuery.ts`). Direct `dexie`, `dexie-react-hooks`, `idb-keyval`, `src/db/database`, or `desktopApi.db.invoke` usage outside approved persistence infrastructure is forbidden. All dependent multi-table writes MUST use explicit scoped `(tx)` transaction handles (`canonicalDb.transaction('rw', tables, async (tx) => { ... })`).
3. **Single-Owner Canonical Tables & Zero Dual Writes:** Every domain in `CANONICAL_ENTITY_DOMAINS` (`src/store/domainRegistry.ts`) has one canonical owner and 100% SQLite/Dexie/`.bdlk` backup parity. Academic master datasets (`academicClasses`, `academicGroups`, `academicSections`, `academicSessions`, `admissionYears`, `curriculums`, `curriculumMappings`, `masterSubjects`) reside strictly in their canonical relational tables (non-destructively migrated from legacy `system_settings` JSON in SQLite v11). All 11 `admission*` tables (`SQLite v12` / `Dexie v22`) remain preserved for optional selection activities (`ESEL-*`) and historical legacy archives.
4. **Permanent CI Safeguards:** Enforced automatically on every build/PR by ESLint (`eslint.config.js` boundary rules) and `src/tests/databaseArchitectureEnforcement.test.ts` + `src/tests/simplifiedAdmissionAndSelection.test.ts` + `src/tests/universalAdmissionStudio.test.ts`.
5. **Direct Enrollment vs. Optional Independent Selection Separation:**
   - **`শিক্ষার্থী → নতুন ভর্তি` (`/students/admission`)** directly creates canonical `students` records via Manual Enrollment (`StudentEnrollmentModal` → `addStudent`) and Excel Student Import (`AddStudentHubModal` → `bulkAddStudents`) without requiring any admission campaign, applicant staging, or digital document-verification gate.
   - **`শিক্ষার্থী → ভর্তি নির্বাচন` (`/students/admission-selection`)** provides two optional, independent selection activities over existing enrolled `students` — **`ভর্তি পরীক্ষা`** and **`ভর্তি লটারি`** (`enrolledSelectionService.ts`) — featuring management & statistics sub-windows, left-aligned bulk selection controls, NEVER creating duplicate `admissionApplicants`, NEVER deleting `students`, NEVER writing marks into academic `examResults`, and enforcing mandatory official central-selection blocks. Authorized single/bulk final admission confirmation (`applyEnrolledSelectionAdmissionDecision`) assigns 3-digit Class Rolls (`001`, `002`...) strictly by Exam Merit or Lottery Rank while preserving `formNo`; deleting an exam/lottery activity cascades 100% of that activity's records while leaving final admitted students in `students` untouched. Official result PDFs render on the institution's letterhead pad with **Primary Selected** and **Waiting List** on strictly separate A4 pages.
   - Deleting students in `Students.tsx` / `AdmissionEnrollment.tsx` atomically cleans RESTRICT-linked `admissionConversions`, `enrollments`, `admissionTestEntries`, and `cca*` rows on both SQLite and Dexie; historical unresolved legacy archived applications can be reviewed in `নতুন ভর্তি` to either directly admit (`admitLegacyUnadmittedApplications`) or permanently delete (`deleteLegacyUnadmittedApplications`) alongside Excel export.



