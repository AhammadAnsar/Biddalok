# Biddalok (বিদ্যালোক) v1.1.3 — Release Notes

**Release Date:** 2026-12-25  
**Tag:** `v1.1.3`  
**License:** Apache-2.0  
**Publisher:** SoftDows (Developed by Ansar Ahammad)

---

## Highlights in v1.1.3

### 1. Security & Access Control Hardening (C-01..C-05, CR-01..CR-09, R-01..R-02)
- Enforced centralized RBAC across Electron IPC (`electron/database.cjs`), browser command adapter (`src/store/commandBridge.ts`), Zustand store mutations (`src/store/useAppStore.ts`), and React Router routes (`src/App.tsx`).
- Blocked non-`super_admin` modification or deletion of `published`, `approved`, `locked`, or unverified exam results across every entry point (store, browser adapter, and desktop IPC).
- Denied unauthenticated reads of private tables (`staff`, `students`, `examResults`), restricted unauthenticated `system_settings` to public branding keys, and redacted sensitive `staff` PII for non-HR roles.
- Enforced single canonical revision-tracked local admin credential verification (`C-02`) rejecting stale passwords after password rotation.

### 2. Data Protection, Atomic Crash Recovery & Encrypted Backup/Restore (C-03, C-04, C-08, R-03)
- Added AES-256-GCM + PBKDF2-SHA-256 encrypted **Local Folder Backup** (File System Access API) and optional user-owned **Google Drive Backup** wired directly to the canonical full institution payload (`collectLiveInstitutionPayload`) and verified restore pipeline (`restoreInstitutionFromBackup`) inside `DataProtectionPanel.tsx`.
- Implemented key-namespaced blob deduplication and mandatory read-back + decrypt verification of every referenced attachment before publishing a snapshot manifest.
- Added Electron SQLite startup crash recovery (`recoverInterruptedRestoreIfNeeded`) reading `biddalok-restore-journal.json` before opening SQLite to atomically roll back crash-interrupted restores.

### 3. Student Master Engineering & Runtime Fixes (§§4–13)
- Added canonical Dexie `v21` & SQLite tables (`studentDocumentVerifications`, `studentIdCardRecords`) fully included in backup/restore.
- Wired per-field Document Verification Panel + Lightbox and dedicated ID Card tab rendering immutable issuance snapshots written from `StudentIdCard.tsx`.
- Fixed `ReferenceError: admissionYears is not defined` in `Students.tsx`, wired `resolveCanonicalAcademicDefaults`, upgraded Excel template & export to full bilingual schema with `@` text formatting (zero dummy rows), hardened `SmartImportModal` (removed iframe, added strict versioned JSON importer), and removed hardcoded `134/148` CA fallback guesses.

---

## Verification Summary
- `npm run typecheck`: **PASS (0 errors)**
- `npm run lint`: **PASS (0 errors, 0 warnings)**
- `npm test`: **PASS (58/58 test files, 441/441 tests)**
- `npm run build`: **PASS (Vite + PWA + `dist/server.cjs`)**
- `npm audit --omit=dev`: **PASS (0 vulnerabilities)**

## Installer & Artifacts
Official Windows NSIS installer (`Biddalok by SoftDows Setup 1.1.3.exe`), `CHECKSUMS.sha256`, `release-manifest.json`, `SBOM.json`, and `BUILD_PROVENANCE.json` are automatically built and attached by the GitHub Actions **Biddalok Reproducible Release Pipeline** on tag `v1.1.3`.
