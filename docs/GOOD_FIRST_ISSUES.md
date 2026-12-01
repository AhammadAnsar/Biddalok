# Good First Issues & Beginner-Friendly Contributions

Every task listed below is derived directly from **verified unresolved issues** in the Biddalok codebase (no fabricated tasks). Maintainers can convert these directly into GitHub Issues labeled `good first issue` and `help wanted`.

---

## Issue 1: Fix UTF-8 Mojibake in Bengali Labels on `src/pages/Website.tsx`
- **Labels:** `good first issue`, `bug`, `localization`
- **Difficulty:** Beginner
- **Verified Location:** `src/pages/Website.tsx` (lines 8 and 10)
- **Problem:** `titleBn` and `descriptionBn` contain corrupted UTF-8 mojibake characters instead of readable Bengali text.
- **Acceptance Criteria:**
  - Replace corrupted Bengali strings with clean UTF-8 Bengali equivalents matching `titleEn` / `descriptionEn`.
  - Verify `npm run typecheck`, `npm run lint`, and `npm run build` pass.

## Issue 2: Resolve Remaining 10 ESLint `prefer-const` Warnings
- **Labels:** `good first issue`, `code-quality`, `chore`
- **Difficulty:** Beginner
- **Verified Locations:**
  - `electron/database.cjs` (lines 801, 802, 1166)
  - `src/pages/scholarships/modals/ScholarshipEntryModal.tsx` (lines 206, 207)
  - `src/services/ccaService.ts` (line 1973)
  - `src/tests/committeeGovernance.test.ts` (line 57)
  - `src/tests/curriculumExamRelational.test.ts` (line 146)
  - `src/tests/onboardingAndAccess.test.ts` (lines 87, 99)
- **Acceptance Criteria:**
  - Change never-reassigned `let` declarations to `const`.
  - `npm run lint` outputs **0 errors and 0 warnings**.
  - All 37 Vitest suites pass.

## Issue 3: Add Global `fake-indexeddb` Setup for Vitest to Eliminate `MissingAPIError` Stderr Noise
- **Labels:** `good first issue`, `testing`, `dx`
- **Difficulty:** Beginner–Intermediate
- **Verified Problem:** `fake-indexeddb` is already installed in `devDependencies`, but several test files (`followup.test.ts`, `phase7Curriculum.test.ts`, `academicPersistence.test.ts`, `auth.test.ts`) emit `[DexieSync] MissingAPIError IndexedDB API missing` warnings during `npm test`.
- **Acceptance Criteria:**
  - Configure a clean Vitest setup file (`fake-indexeddb/auto`) or `vitest.config.ts` so Dexie runs deterministically across all test files.
  - Ensure all 37 test files pass with zero `MissingAPIError` logs and no cross-test state leakage.

## Issue 4: Replace Mock-Only Assertions in `src/tests/phase6Media.test.ts` with Real `DocumentService` Tests
- **Labels:** `good first issue`, `testing`
- **Difficulty:** Beginner–Intermediate
- **Verified Location:** `src/tests/phase6Media.test.ts`
- **Problem:** `DocumentService` is imported on line 2 but never invoked; the test currently only calls its own local mock object.
- **Acceptance Criteria:**
  - Exercise actual `DocumentService` methods (`src/services/documentService.ts`) against mocked IPC boundaries and verify SHA-256 verification and error handling paths.

## Issue 5: Update `deployment/Dockerfile` to Node 20 LTS and Align `src/server/db.ts` with `DATABASE_URL`
- **Labels:** `good first issue`, `devops`, `docker`
- **Difficulty:** Beginner–Intermediate
- **Verified Locations:** `deployment/Dockerfile` (`FROM node:18-alpine`), `deployment/docker-compose.yml`, `src/server/db.ts`
- **Problem:** `Dockerfile` still uses EOL Node 18 while project tooling requires Node `>= 20.0.0`, and `docker-compose.yml` supplies `DATABASE_URL` which `src/server/db.ts` does not read (and `db.ts` falls back to `'secret'`).
- **Acceptance Criteria:**
  - Upgrade `Dockerfile` base image to `node:20-alpine`.
  - Support `process.env.DATABASE_URL` in `src/server/db.ts` alongside `PG_*` variables, and fail fast instead of defaulting to `'secret'` in production.

## Issue 6: Fix Missing Composite Unique Constraint in PostgreSQL Migration (`src/server/migrations.ts`)
- **Labels:** `good first issue`, `bug`, `database`
- **Difficulty:** Beginner–Intermediate
- **Verified Location:** `src/server/migrations.ts` (lines 39–60)
- **Problem:** `students` defines `FOREIGN KEY (class_id, institution_id) REFERENCES academic_classes(id, institution_id)`, which requires `UNIQUE(id, institution_id)` on `academic_classes` in PostgreSQL.
- **Acceptance Criteria:**
  - Add `UNIQUE(id, institution_id)` to `academic_classes` in Version 1 migration.
  - Add a SQL schema verification test or PostgreSQL smoke test.

## Issue 7: Remove Unused `@google/genai` Dependency and Duplicate `bun.lock`
- **Labels:** `good first issue`, `dependencies`, `chore`
- **Difficulty:** Beginner
- **Verified Locations:** `package.json` (`"@google/genai": "^2.4.0"`), `bun.lock`
- **Problem:** `@google/genai` is never imported anywhere in the codebase, and `bun.lock` duplicates the canonical `package-lock.json`.
- **Acceptance Criteria:**
  - Remove `@google/genai` from `package.json`, regenerate `package-lock.json` via `npm install`, remove `bun.lock`, and confirm `typecheck`, `lint`, `test`, and `build` succeed.

## Issue 8: Reconcile Stale Toolchain & Schema Versions in `OPERATOR_RUNBOOK.md`, `README-DESKTOP.md`, and `AGENTS.md`
- **Labels:** `good first issue`, `documentation`
- **Difficulty:** Beginner
- **Verified Locations:** `OPERATOR_RUNBOOK.md` (lists `v2.5.0`, React 18, Dexie v6), `README-DESKTOP.md` (lists Electron `33.2.1`), `AGENTS.md` (lists React 18).
- **Acceptance Criteria:**
  - Update version references to match verified `package.json` (`v1.1.0`, React 19, Electron 43, Dexie v17, SQLite v6).

## Issue 9: Replace `btoa()` Password Storage and Hardcoded Fallback Logins in `src/store/useAuthStore.ts`
- **Labels:** `security`, `help wanted`, `priority:high`
- **Difficulty:** Intermediate
- **Verified Location:** `src/store/useAuthStore.ts` (lines 67, 78, 99, 159, 171)
- **Problem:** Browser-only mode stores `btoa(pass)` in `localStorage` and accepts hardcoded `admin`/`admin123` and `106103`/`Admin123456!` fallbacks.
- **Acceptance Criteria:**
  - Use `generateSalt()`, `hashPassword()`, and `verifyPassword()` from `src/utils/security.ts` (PBKDF2-SHA-256).
  - Remove hardcoded fallback credentials and update `src/tests/onboardingPersistenceAndSidebar.test.ts` accordingly.

## Issue 10: Capture Synthetic-Data Application Screenshots for `docs/screenshots/`
- **Labels:** `good first issue`, `documentation`, `design`
- **Difficulty:** Beginner
- **Verified Location:** `docs/screenshots/README.md`
- **Acceptance Criteria:**
  - Run Biddalok locally with **100% synthetic test data** (no real students, staff, or institutions).
  - Capture clean desktop PNG screenshots of Dashboard, Student Directory, Exam Mark Entry/Tabulation, CR-80 ID Card Studio, HSP Stipend Workspace, and CCAM Activities, and link them in `README.md` and `README.bn.md`.
