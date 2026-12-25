# Biddalok (বিদ্যালোক) Project Roadmap

> **Last Updated:** 2026-12-26 | **Current Version:** `v1.1.3` (commit `3217e17`, License: `Apache-2.0`)

This roadmap transparently distinguishes between **implemented & verified capabilities**, **partially completed / contained subsystems**, **open release verification gates**, and **future milestones (`v1.2+`)**. For detailed module file maps and decision history, see [`docs/PROJECT_MEMORY.md`](./docs/PROJECT_MEMORY.md).

---

## 1. Completed & Verified — v1.1.3 Baseline

- **Offline-First Storage & Crash Recovery:** Electron Desktop (`better-sqlite3` schema `v10`, WAL + `FULL` sync durability, startup crash-journal recovery) + Web/PWA (`Dexie.js` IndexedDB schema `v21` with `systemSettings`, `studentDocumentVerifications`, `studentIdCardRecords`) + Workbox PWA auto-update (`skipWaiting`, `clientsClaim`, `cleanupOutdatedCaches`).
- **Security, Auth & Central RBAC (`C-01..C-05`, `CR-01..CR-09`, `R-01..R-02`):** Zero default passwords, durable onboarding state machine, single monotonic revision-tracked credential authority, salted PBKDF2-SHA-256 browser auth, `timingSafeEqual` Electron auth, default-deny RBAC across routes/store/`commandBridge.ts`/Electron IPC, published-exam mutation protection, and unauthenticated read blocking.
- **Encrypted Backup & Recovery (Web/PWA & Desktop):** `.bdlk` AES-256-GCM + PBKDF2-SHA-256 bundles, recursive `biddalok_media/` handling, pre-restore SQLite snapshot + FK orphan quarantine (`quarantineRecords`), encrypted **Local Folder Backup** (File System Access API), optional encrypted **Google Drive Backup** (`drive.file`), key-namespaced blob dedup, and mandatory read-back + decrypt verification (`C-08`, `R-03`).
- **Student Lifecycle & Complete `v1.1.3` Student Policy:** Enrollment (`35×45mm` BD Govt `.svg <= 150 KB` cropper, `001–999` roll, `<= 7`-digit ID, exact 17-digit BRN, live BN/EN warnings, blank blood group, deferred `para`/`houseNo` save, first-tab reset), Student Directory (default-filtered single-row filters, script-pure Excel export), Blank Localized Bulk Import Hub (zero dummy rows, post-save reset, two-pass script-guarded mapping), Smart Import (PDF text extraction, canvas OCR, optional in-app Gemini multimodal extractor, copyable external AI prompt + strict JSON validator), 1-page A4 full student report PDF, Student Profile (strict locale, single-student marksheet, field-level `মিল আছে / মিল নেই` verification + lightbox zoom, `আইডি` tab), Promotion, Internal Transfer, Discipline, Alumni, Follow-up, and Withdrawal/TC (`#/public/tc-apply`, `#/verify/tc/:token`).
- **Academic & Curriculum:** Single `isDefault` invariant per category (`admissionYears`, `academicSessions`, `academicClasses`, `academicGroups`, `academicSections`), 7-tier database-driven NCTB/BMEB curriculum catalog, student-wise optional/4th subjects & mutual exclusion, single religion variant resolver, complete Bangladesh address hierarchy (8 Divisions / 64 Districts / 494 Upazilas / 4,540 Unions).
- **Examination & Result Engine:** Internal, Public, and Other exam modules; 5-state mark cells; pass-first failed-count merit ranking; durable `examResultTombstones`; Assessment Reconciliation & 1-click Auto-Fix; tabulation sheets & marksheets; QR verification separating authoritative live DB verification from unverified offline previews.
- **Scholarships, Committee, CCAM, HR, Finance, Hostel, Testimonials & Website:** PMEAT HSP 30-question workflow & revenue scholarships, Managing Committee & elections, DSHE 36-activity CCAM, HR & payroll with accounting/fiscal-period invariants, double-entry Finance, Hostel & Dormitory Management, Testimonials (demo fixtures removed), and privacy-gated Institutional Website publishing (Mode A static ZIP/GitHub Pages with `.biddalok-manifest.json` deletion tracking + Mode B Express site).
- **Legacy Upgrade & Layout Merge:** Automatic non-destructive reconciliation + 1-click `লেআউট মার্জ` button (`LegacyLayoutMergeBanner.tsx`).
- **Governance, Licensing & Test Hygiene (Previously Pending — Now Done):** `Apache-2.0` finalized (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, SIL OFL font notices), unused `@google/genai` removed, `fake-indexeddb` integrated across Vitest (`58/58` files, `446/446` tests), zero ESLint warnings/errors, zero `npm audit --omit=dev` vulnerabilities.

---

## 2. Partially Completed / Contained Subsystems

- **Optional PostgreSQL Multi-Device Sync (`src/server/routes/api.ts`, `src/services/SyncService.ts`):** Disabled by default (`BIDDALOK_ENABLE_PG_SYNC=false`, `ENABLE_CLOUD_SYNC=false`). Hardened push/enrollment endpoints exist; cursor-based pull sync, multi-domain sync beyond core tables, and conflict resolution UI remain **Pending**.
- **Pluggable SMS / Messaging Gateway (`src/services/messagingAdapter.ts`):** Offline message queue and drafts are live; currently backed by `TestMessagingAdapter`. Live institutional SMS provider configuration interface remains **Pending**.
- **Online TC Server Sync Endpoints (`server.ts`):** Auth-contained under Phase 01 security policy while local/offline TC workflows are 100% live.

---

## 3. Open Release Verification Gates (Before Public Installer / Store Submission)

1. **Interactive Windows Installer In-Place Upgrade (`P1-12`):** Test upgrading an actual older installed `v1.1.1` binary to a newly built `Biddalok Setup 1.1.3.exe` on a clean Windows VM.
2. **Authenticode Code Signing (Optional for Community Release):** Configure `CSC_LINK` / `CSC_KEY_PASSWORD` in GitHub Secrets when available for Windows SmartScreen / Microsoft Store submission.
3. **Physical Mobile & A4 Print QA:** Live Android Chrome / iOS Safari PWA persistence + File System Access lifecycle check and physical A4 Bengali PDF print legibility inspection.
4. **5-Year Scale Benchmark:** Multi-GB IndexedDB / Drive quota stress test (`7,500` students × `5` × `150 KB` SVG ≈ `5.625 GB`) on low-end hardware.
5. **External Security Scanners:** Run `semgrep`, `gitleaks`, and `coderabbit` when installed on CI/local PATH alongside existing Vitest security suite.

---

## 4. Planned Future Milestones — v1.2+

- **Complete Optional Multi-Device Sync:** Cursor-based pull sync, idempotency keys, conflict resolution UI, and multi-domain sync.
- **Live SMS Gateway Adapter:** Configurable third-party institutional SMS gateways with delivery status tracking.
- **Cross-Platform Desktop Packaging:** Verify Linux (AppImage / `.deb`) and macOS builds alongside Windows NSIS installers.
- **Automated Browser E2E Suite:** Playwright E2E coverage for onboarding, enrollment, exam grading, PDF generation, and encrypted backup/restore using synthetic data.
- **Incremental Strict TypeScript & Refactoring (`P2-14`):** Gradually enable `noUnusedLocals` and split oversized UI modal files (e.g., `StudentEnrollmentModal.tsx`) without altering behavior.
- **Accessibility (WCAG) & Verified Pilot Studies:** Keyboard/focus/ARIA audit across Bengali/English forms and opt-in pilot impact studies in `IMPACT.md`.

---

*Timeline note: Milestones are organized by engineering readiness rather than fixed calendar dates.*
