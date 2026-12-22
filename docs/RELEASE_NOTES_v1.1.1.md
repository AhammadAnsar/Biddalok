# Biddalok ERP — v1.1.1 Official Release

**Release Date:** December 22, 2026  
**Version:** `v1.1.1` (Stable)  
**Platform:** Windows Desktop (`x64` — NSIS Installer & Portable) · Web / Offline PWA  
**Database Schema:** SQLite `v9` (Desktop) · Dexie IndexedDB `v18+` (Web/PWA) — *100% backward-compatible*  
**Full Changelog:** [`v1.1.0...v1.1.1`](https://github.com/AhammadAnsar/Biddalok/compare/v1.1.0...v1.1.1)

---

## Welcome to Biddalok ERP v1.1.1

**v1.1.1** is our biggest stability, examination-accuracy, and institutional-operations milestone since `v1.1.0`. Every change in this release comes directly from real school and madrasah workflows—preventing mark-entry data loss during sudden power cuts, keeping merit lists mathematically fair and transparent, activating full student-lifecycle modules, and making encrypted disaster recovery effortless.

> **সংক্ষেপে (বাংলায়):** **বিদ্যালোক ERP v1.1.1** সংস্করণে যুক্ত হয়েছে ক্র্যাশ-সেফ SQLite v9 ডাটাবেজ সুরক্ষা (লোডশেডিং বা হঠাৎ অ্যাপ বন্ধ হলেও নম্বর হারাবে না), কেন্দ্রীয় পাস-ফার্স্ট মেধাক্রম নীতিমালা, মূল্যায়ন কাঠামো পরিবর্তনে কুইক নেভিগেশন ও ১-ক্লিক অটো-ফিক্স, বিষয়ভিত্তিক বাল্ক মার্ক ডিলিট ও Undo রিকভারি, নতুন সক্রিয়কৃত মডিউলসমূহ (প্রমোশন, ট্রান্সফার, ডিসিপ্লিন, অ্যালামনাই, হোস্টেল, ফি কালেকশন ও চার্ট অব অ্যাকাউন্টস), এনক্রিপ্টেড ব্যাকআপ সেফটি ভল্ট এবং সম্পূর্ণ অফলাইন বাংলা/ইংরেজি ফন্টসহ পিডিএফ রিপোর্ট।

---

## What's New & Improved

### 1. Crash-Safe SQLite v9 Durability & Zero-Data-Loss Mark Entry
Power outages and abrupt restarts are a daily reality in many institutions. We hardened the desktop persistence layer so entered exam marks stay safe:
- **SQLite v9 `examResults` Durability:** Dedicated crash-safe persistence for exam results with automatic WAL checkpoint flushes (`PRAGMA wal_checkpoint`).
- **Mark-Entry Unload Flush:** Unsaved edits in the Mark Entry Grid are automatically flushed before page navigation or window unload.
- **Post-Login Hydration:** Clean, deterministic hydration right after authentication guarantees desktop views always reflect the latest committed SQLite state.

### 2. Smarter Examination Engine & Assessment Reconciliation
Changing a subject's assessment structure mid-session (for example, moving a subject from MCQ to CW/Practical/CT) used to leave orphaned marks behind. Not anymore:
- **Assessment Config Versioning & Reconciliation:** Subject mappings are now versioned (`assessmentConfigVersion`, `assessmentSchemaSignature`). Whenever an edit affects existing exam marks, Biddalok launches the **Assessment Reconciliation Modal** with clear, user-approved options: *Clear Obsolete*, *Map & Merge* (with max-marks clamping), *Reset for Re-entry* (with recovery snapshot), or *Keep Untouched*.
- **Actionable Conflict Quick-Nav & 1-Click Auto-Fix:** A dedicated conflict action bar in Tabulation & Result Processing lets exam controllers jump straight to affected subjects or resolve conflicts in one click—while protecting published/approved exams from silent edits.
- **Scoped Bulk Marks Deletion + 1-Click Undo:** Safely clear marks for a single `(Session, Exam, Class, Section, Subject)` with an exact student-count preview, RBAC & Super Admin guardrails, audit logging (`EXAM_MARKS_BULK_DELETED` / `EXAM_MARKS_RESTORED`), and a 1-click **Recovery Snapshot Restore** banner.

### 3. Pass-First Merit Ranking & 5-State Mark Precision
- **Centralized Merit Ranking Policy:** Configure **Total Obtained Marks Based** or **GPA Based** ranking with deterministic tie-breakers (`GPA`, `Total Marks`, `Failed Count`, `Class Roll`) from one place in Exam Settings.
- **Mandatory 3-Tier Pass-First Hierarchy:** Across Merit List, Tabulation Sheet, Marksheet Studio, Promotion Report, Dashboard, PDF, and Excel exports, students who pass all compulsory subjects **always** rank ahead of students with one or more failed subjects (e.g., Passed `510` ranks ahead of Failed `520`), followed by absent/withheld records (`rank: 0`).
- **5-State Mark Distinction (`entered | zero | absent | not_entered | not_applicable`):** Unentered marks are never silently coerced into `0`. Blank cells stay blank (`''`), genuine zeros render as `0`/`০`, and absences render cleanly as `A`/`অনু.`.

### 4. Fixed-A4 Marksheet Studio, Tabulation & QR Verification
- **Marksheet Studio:** Fixed-A4 print precision with right-side studio controls, CA section refinements, and configurable QR verification payload modes.
- **Public Progress Report QR Verification:** Parents and officials can verify printed progress reports via QR code.
- **Tabulation Sheet & Official Reports:** Refined pie-chart summaries, maximized full-page row capacity, tightened exam committee signature footers, a new **Promotion Report Studio**, and printable **Blank Marks Entry Sheets**.

### 5. Newly Activated Institutional ERP Modules
We completed and activated several core institutional workflows end-to-end:
- **Student Lifecycle:** Student Promotion, Student Transfer, Discipline Management, and Alumni Directory.
- **Campus & Finance:** Hostel Management, Student Fee Collection Workspace, and Chart of Accounts.
- **Operations & Communication:** Official Correspondence Workspace, upgraded Guardian & Attendance workspaces, Madrasah curriculum support, and `YYCCRRR` student ID generation.
- **Admission Register:** Height-measured smart pagination with official signature footers so rows never split awkwardly across pages.

### 6. Rebuilt Encrypted Backup, Safety Vault & Disaster Recovery
- Audited and rebuilt the multi-engine **AES-256-GCM** encrypted backup and restore workspace with a dedicated **Safety Vault**, **Onboarding Backup Restore Modal** (restore straight into a fresh installation), and memory/OOM fixes for large institutional archives.

### 7. Complete Bilingual Localization, Offline PDF Fonts & Mobile-First UI
- **Master Data Localization Resolver:** Resolved English Marksheets showing subject codes instead of subject names—labels now resolve strictly from Academic Master Data according to the active report language.
- **Offline Global PDF Font Embedding:** Fonts selected in *System Admin → Font Settings* are base64-inlined (`.woff2`) into exported PDFs so Bangla and English typography look identical offline across UI, Print Preview, and PDFs.
- **Kestrel-Inspired UI & Mobile Optimization:** Cleaner navigation, Quick Command Palette, KPI strips, unified Onboarding Shell, uniform `40px` mobile touch targets, and a friendly **Version Upgrade Welcome Modal** when upgrading from `v1.1.0`.

### 8. Security, Zero-Vulnerability Dependencies & Build Integrity
- **Zero `npm audit` Vulnerabilities:** All moderate/high/critical advisories resolved (`npm audit --audit-level=moderate` clean) with CI and Docker updated to **Node.js 22**.
- **Packaged `app.asar` Integrity Gate:** Automated post-pack verification (`scripts/verify-electron-package.cjs`) validates `dist/index.html` and all asset bundles inside `app.asar`, preventing blank-screen desktop releases.

---

## Downloads & Integrity Verification (`win32` / `x64`)

Choose the installer that fits your setup:
- **Recommended (`Setup`):** Full Windows installer with Start Menu & Desktop shortcuts and safe uninstaller (`deleteAppDataOnUninstall: false`).
- **Portable:** Single standalone `.exe`—run directly from a folder or USB drive without installation.

| File | Type | Size | SHA-256 Checksum |
| :--- | :--- | ---: | :--- |
| `Biddalok by SoftDows Setup 1.1.1.exe` | Windows Installer (NSIS) | `122.1 MB` (`127,994,704` B) | `f592789594900cfe15eb0a0fef1d9981e5b616534f2e76875106ff10ee5761bc` |
| `Biddalok by SoftDows 1.1.1.exe` | Windows Portable | `121.9 MB` (`127,772,738` B) | `00c8eab8db30d8adee81fd9d2e4362a7bb6825d857f4fc06ebde30b8c91a5b0d` |
| `CHECKSUMS.sha256` | Verification Hashes | — | Official SHA-256 manifest for `v1.1.1` binaries |
| `release-manifest.json` | Release Metadata | — | Version, channel, compatibility & signing status |
| `SBOM.json` | CycloneDX 1.4 SBOM | — | Complete dependency bill of materials |
| `BUILD_PROVENANCE.json` | Build Provenance | — | Platform, Node runtime & signing attestation |

### Verify Download Integrity (Windows PowerShell)
```powershell
Get-FileHash ".\Biddalok by SoftDows Setup 1.1.1.exe" -Algorithm SHA256
```
Confirm the output matches `f592789594900cfe15eb0a0fef1d9981e5b616534f2e76875106ff10ee5761bc` (or `00c8eab8db30d8adee81fd9d2e4362a7bb6825d857f4fc06ebde30b8c91a5b0d` for the Portable build).

> **Important Disclosure — Unsigned Community Build:**  
> This release does not currently include a paid Windows Authenticode code-signing certificate (`codeSigned: false`, `signingStatus: "unsigned"`). On first launch, Windows Defender SmartScreen may show *"Windows protected your PC"*. Verify the SHA-256 checksum above, then click **More info → Run anyway** to proceed safely.

---

## Upgrading from v1.1.0 (Zero Data Loss)

1. **Take a Quick Safety Backup (Recommended):** Before upgrading a live school computer, go to **System Admin → Backup & Restore** and export a password-protected `.bdlk` backup.
2. **Run the `v1.1.1` Installer:** Close Biddalok, then run `Biddalok by SoftDows Setup 1.1.1.exe`.
3. **Automatic Schema Upgrade:** On first launch, your existing SQLite database upgrades transparently to schema `v9` with all students, staff, exams, marks, accounts, and credentials preserved intact—and you'll see the new **v1.1.1 Upgrade Welcome Modal** confirming everything is ready.

---

## Need Help or Found a Bug?
- **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/AhammadAnsar/Biddalok/issues)
- **Security Disclosures:** See [`SECURITY.md`](../SECURITY.md)
- **Maintainer:** Ansar Ahammad · SoftDows (`https://softdows.com/biddalok`)
