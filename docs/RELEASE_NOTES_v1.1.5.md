# Biddalok (বিদ্যালোক) v1.1.5 — Release Notes

**Release Date:** 2026-12-26  
**Canonical Version:** `1.1.5`  
**Previous Release:** `v1.1.4`

---

## Highlights & Critical Fixes

### 1. Fresh-Install Onboarding Step 3 → Step 4 Remediation (`BUG-ONB-01`)
- **Root Cause Resolved:** Eliminated premature unauthenticated HR mutations (`addStaffMember` / `updateStaffMember`) and unauthenticated `/api/upload-document` requests during fresh installation onboarding.
- **Canonical Onboarding State Machine (`src/services/onboardingService.ts`):** Introduced explicit lifecycle states (`NOT_STARTED`, `IN_PROGRESS`, `COMMITTING`, `FAILED_RECOVERABLE`, `COMPLETED`) with scoped durable setup draft persistence (`onboardingDraft`), awaited step transitions, double-click/re-entrancy guards, and deterministic idempotent institution-head linkage (`staff_head_primary`).
- **Atomic Desktop SQLite & Recoverable Browser/PWA First-Admin Bootstrap:**
  - **Desktop (Electron SQLite):** `auth:setup` now commits admin credentials, session, institution configuration, academic master data, and the single linked headmaster HR record inside one atomic `BEGIN IMMEDIATE TRANSACTION` with WAL checkpoint and durable read-back verification.
  - **Browser / PWA (Dexie + IDB Vault):** Runs a recoverable, idempotent staged commit with real unmodified `hr:manage_staff` RBAC enforcement, durable read-back verification, and automatic rollback to `FAILED_RECOVERABLE` (preserving draft) on transient persistence errors.

### 2. Security & Cross-Module Hardening
- **Browser Onboarding Replay Lock:** `setOnboarded()` and `completeOnboardingBootstrap()` strictly reject replay once a completed `super_admin` exists (matching Desktop SQLite `auth:setup`).
- **Lifecycle-Scoped Draft Access:** `onboardingDraft` read/write is strictly restricted to pre-completion initial onboarding and deleted upon atomic commit.
- **Cross-Module Permission Guard (`InstitutionSettings.tsx`):** Guarded optional HR headmaster sync with `checkPermission('hr:manage_staff')` and awaited durable institution settings persistence before showing success feedback.

### 3. Permanent Regression & Production Smoke Gates
- Upgraded `scripts/smoke-test-production.cjs` to populate realistic Step 3 institution-head (Bangla + English + PDS ID), address, and contact fields and verify post-reload single linked HR headmaster persistence in IndexedDB.
- Added `src/tests/onboardingLifecycleAndSecurity.test.ts` (10 automated regression & security tests covering Browser/Dexie and real `better-sqlite3` Desktop IPC).

---

## Verification Summary
- `npm run verify:version`: PASS (`v1.1.5`)
- `npm run typecheck`: PASS (`0` errors)
- `npm run lint`: PASS (`0` errors, `0` warnings)
- `npm test`: PASS (`59/59` test files, `456/456` tests)
- `npm run build`: PASS (Vite + Workbox PWA + `dist/server.cjs`)
- `npm run smoke:prod`: PASS (all 6 production Chromium stages)
- `gitleaks`: PASS (`0` leaks)
