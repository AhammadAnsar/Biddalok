# Biddalok (বিদ্যালোক) v1.1.2 — Release Notes

**Release Date:** 2026-12-23  
**Tag:** `v1.1.2`  
**License:** Apache-2.0  
**Repository:** https://github.com/AhammadAnsar/Biddalok

---

## Highlights & Critical Remediations

1. **Curriculum Religion Variant & Subject Selection Fix**
   - Resolved the false `"Only one religion subject variant (Islam/Hindu/Buddhist/Christian) may be assigned per student."` conflict when selecting valid electives, continuous-assessment subjects, or 4th subjects.
   - Unified active-only subject resolution (`isActive !== false`) and student-specific religion variant mapping across selection, exam, tabulation, marksheet, and verification workflows.

2. **Durable Onboarding State Machine & Restart Password Persistence**
   - Introduced explicit `NOT_STARTED` / `IN_PROGRESS` / `COMPLETED` onboarding states via SQLite `auth:status` and canonical Dexie/IndexedDB vault resolution.
   - Incomplete onboarding now resumes cleanly from the last saved step instead of prompting for a password that was never created.
   - Eliminated concurrent vault write races and stale `localStorage` shadowing; added atomic admin creation with immediate read-back verification so valid passwords work reliably across refreshes, restarts, and updates.

3. **Electron IPC RBAC & Active Session Hardening (P0-15)**
   - Enforced `isActive === 1` on every authenticated session with immediate session revocation when accounts are disabled (`auth:set-user-active`).
   - Restricted unauthenticated `system_settings` reads strictly to public branding fields and enforced admin authorization across bulk writes, deletes, and pre-upgrade backups.

4. **Atomic SQLite Restore, Staged Media & Foreign Key Verification (P0-03, P0-04)**
   - Pre-validates and stages incoming backup media in an isolated sibling directory before mutating SQLite or existing `biddalok_media` files.
   - Runs `PRAGMA foreign_key_check` (quarantining orphaned rows into `quarantineRecords`) and `PRAGMA quick_check` before `COMMIT`.

5. **Progress Report QR & Upgrade Safety (P0-01, P0-02, P1-11)**
   - Unsigned offline QR snapshots are now clearly distinguished as **Unverified Offline QR Preview** and never displayed as `"Verified Official Academic Result"`.
   - Desktop upgrade reconciliation requires a verified pre-upgrade SQLite backup, propagates persistence errors, and verifies durable read-back counts before committing the migration ledger.

6. **Finance, Payroll, Backup, Website, Alumni & Production Hygiene (P0-05, P1-06–P1-10, P2-13)**
   - Enforced strict accounting and payroll invariants inside Dexie transactions (rejecting negative/invalid amounts, nonexistent or cross-student invoices, over-allocations, overpayments, idempotency conflicts, and hardcoded `fp_current` periods).
   - Removed demo fixture injection from production `TestimonialWorkspace`.
   - Added missing v20 institutional tables to `backupService`, `.biddalok-manifest.json` deletion tracking for unpublished website pages, and Madrasa/BMEB-aware alumni board exam detection.

---

## Verification Evidence
- `npm run typecheck`: PASS (0 errors)
- `npm run lint`: PASS (0 errors, 0 warnings)
- `npx vitest run --testTimeout 60000`: **56 / 56 test files, 396 / 396 tests PASS**
- `npm run build`: PASS
- `npm audit --omit=dev`: PASS (0 known vulnerabilities)
- Full remediation log: [`AUDIT-STATUS.md`](../AUDIT-STATUS.md)

## Checksums & Artifacts
Official Windows NSIS installer (`Biddalok by SoftDows Setup 1.1.2.exe`), `CHECKSUMS.sha256`, `release-manifest.json`, `SBOM.json`, and `BUILD_PROVENANCE.json` are automatically built and attached by the GitHub Actions **Biddalok Reproducible Release Pipeline** on tag `v1.1.2`.
