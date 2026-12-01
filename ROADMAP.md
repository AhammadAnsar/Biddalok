# Biddalok (বিদ্যালোক) Project Roadmap

This roadmap transparently distinguishes between **verified implemented capabilities**, **in-progress / partial subsystems**, **pre-public-release security & licensing blockers**, and **planned future milestones** (`v1.2+`).

---

## Current Status — v1.1.0 (Implemented & Verified)

- **Offline-First Local Core:** Electron Desktop (`better-sqlite3` v6) + Web/PWA (`Dexie.js` IndexedDB v17) with offline-bundled Bengali fonts and zero mandatory cloud dependency.
- **Student Lifecycle (Core):** Admission & enrollment, student directory & profile modal, guardian workspace, daily student attendance, CR-80 student ID cards (front/back), student follow-up campaigns & home visit registers, bulk Excel import/export.
- **Academic & Curriculum:** Class, section, group, session, admission year management; NCTB curriculum and subject mapping; Bangladesh Division → Union administrative geography.
- **Examination & Result Engine:** Exam terms/settings, routine builder, admit cards, seat planning, CQ/MCQ/Practical/Continuous mark entry grid, Bangladesh secondary GPA/grade computation, tabulation sheets, merit lists, mark sheets, and certificates.
- **Scholarships & Stipends:** PMEAT Harmonized Stipend Program (HSP) 30-question form workflow with evidence attachments & committee decisions, plus DSHE revenue scholarships and PDF registers.
- **HR, Staff & Payroll:** Staff profiles, designations, Bangladesh pay scale grades, teacher assignments, attendance, leave requests, payroll calculation/slips, staff ID cards.
- **Managing Committee Governance:** Roster, election workflow, meetings & digital resolutions, sub-committees, inspection print kit.
- **Co-Curricular Activities (CCAM):** Official DSHE 36-activity catalog, clubs/scouts, event calendar, competition groups, chest numbers, multi-judge scoring, jersey assignments, daily assembly logs.
- **Finance & Accounting:** Chart of accounts, fiscal periods, fee heads, student invoices, receipts, double-entry journals, concessions, refunds.
- **Testimonials & Verification:** Testimonial issuance with serial tracking and QR verification view.
- **Desktop Encrypted Backup & Restore:** AES-256-GCM + PBKDF2-SHA-256 backup export, dry-run validation, conflict detection, restore, and emergency rollback.

---

## Immediate Priority — Open-Source Public Release Readiness (Pre-v1.2 Blockers)

These concrete items are verified in [docs/AUDIT_AND_REMEDIATION_REPORT.md](./docs/AUDIT_AND_REMEDIATION_REPORT.md) and should be resolved before making the repository public:

1. **Owner Licensing Decision:** Select and adopt a single OSI-approved license (`LICENSE` file + `package.json` `"license"` field) and reconcile conflicting `SPDX-License-Identifier: Apache-2.0` vs `"All rights reserved"` notices.
2. **Git History Privacy Hygiene:** Review commit `a0bdb0e` for sensitive test fixture PII (now sanitized in working tree) and owner/third-party phone numbers before public push.
3. **Authentication Hardening:**
   - Replace `btoa(pass)` in `src/store/useAuthStore.ts` with WebCrypto PBKDF2 (`src/utils/security.ts`).
   - Remove hardcoded browser fallback credentials (`admin`/`admin123`, `106103`/`Admin123456!`).
   - Require interactive first-run super-admin password setup in `electron/database.cjs` instead of seeding `'admin123'`.
4. **Backup Security Hardening:** Require user-supplied passphrases for encrypted backups instead of silently falling back to `DEFAULT_SYSTEM_BACKUP_PHRASE` (`src/security/backupCrypto.ts`).
5. **Dependency Vulnerability Remediation:** Resolve high/critical npm advisories (`npm audit`) and remove unused `@google/genai` dependency (and duplicate `bun.lock`).
6. **Repository Hygiene:** Decide disposition of `archive/` (269 legacy patch scripts & previous audit artifacts) and fix UTF-8 mojibake in `src/pages/Website.tsx`.

---

## Short-Term Milestone — v1.2 (Hardening, Sync & Core Extensions)

### Stabilize Partially Implemented Subsystems
- **Optional PostgreSQL Sync Server (`src/server/db.ts`, `src/server/migrations.ts`, `src/server/routes/api.ts`, `src/services/SyncService.ts`):**
  - Remove hardcoded `'secret'` DB password fallback; support `DATABASE_URL` and `PG_*` consistently.
  - Add missing `UNIQUE(id, institution_id)` constraint on `academic_classes` in `src/server/migrations.ts`.
  - Protect `/api/pg/enroll` with admin/provisioning authentication.
  - Align `SyncService.ts` endpoint URL (`/api/pg/sync/:domain`), implement delete & multi-domain sync, idempotency (`syncId`), and cursor-based pull sync.
  - Update `deployment/Dockerfile` from Node 18 to Node 20 LTS.
- **Modular SMS / Messaging Provider Interface (`src/services/messagingAdapter.ts`):** Replace the hardcoded `TestMessagingAdapter` with a pluggable provider configuration interface for institutional SMS gateways while preserving full offline queueing.
- **Test Infrastructure Reliability:** Add global `fake-indexeddb` setup in Vitest so IndexedDB-backed characterization tests run cleanly without `MissingAPIError` stderr noise; replace mock-only assertions in `src/tests/phase6Media.test.ts` with real `DocumentService` tests.

### Planned Domain Modules (from `src/data/capabilityRegistry.ts`)
- **Student Promotion:** End-of-year batch class promotion preserving historical session enrollments (`enrollments` table).
- **Student Transfer (TC):** Transfer certificate issuance, clearance checks, and status transition.
- **Student Withdrawal:** Formal dropout/withdrawal recording linked with Student Follow-up outcomes.
- **Student Discipline:** Incident and conduct log linked to student profiles and guardian notices.
- **Student Documents Vault:** Dedicated document registry & verification view built on `DocumentService`.
- **Alumni Registry:** Graduated student archive linked to past board exam results and testimonials.
- **Hostel & Dormitory Management:** Room allocation, resident tracking, and hostel fee integration.

---

## Medium-Term Milestone — v1.3+ (Ecosystem & Cross-Platform)

- **Cross-Platform Desktop Packaging:** Verify Linux (AppImage/`.deb`) and macOS builds alongside Windows NSIS installers.
- **Automated End-to-End (E2E) Testing:** Add Playwright E2E workflows covering onboarding, admission, exam grading, and backup/restore using synthetic test data.
- **Accessibility (WCAG) Audit:** Systematic keyboard navigation, focus states, ARIA labels, and contrast improvements across Bengali/English forms.
- **Verified Pilot Impact Studies:** Publish opt-in, privacy-preserving pilot evaluations from real adopting schools in `IMPACT.md`.

---

*Timeline note: Milestones are organized by engineering readiness rather than fixed calendar dates, reflecting realistic open-source maintainer capacity.*
