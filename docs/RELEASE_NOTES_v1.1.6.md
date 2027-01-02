# Biddalok (বিদ্যালোক) v1.1.6 — Release Notes

**Release Date:** 2027-01-02  
**Canonical Version:** `1.1.6`  
**Previous Release:** `v1.1.5` (`c1925b6`)  
**Repository:** https://github.com/AhammadAnsar/Biddalok  
**License:** Apache-2.0

This release consolidates all work completed after `v1.1.5` — including the previously separate `feature/attendance-studio` branch — into `main`.

---

## 1. Fixed — Institution Type & Subtype confirmation reappearing on every launch

**Symptom:** On Windows desktop, every launch showed the banner
*"প্রতিষ্ঠানের ধরন ও উপধরন নিশ্চিত করুন (এককালীন) — নির্বাচিত প্রোফাইল: মাধ্যমিক (এমপিও) → নিশ্চিত করুন"*,
even after the user had already confirmed it.

**Root cause:** Before login, the SQLite IPC layer returns a branding-only view of the institution
(name, EIIN, logo, address) that deliberately omits private fields — but it also omitted
`institutionType`, `institutionSubtype`, and `institutionProfileConfirmed`. That reduced object was
hydrated into the app state, and right after login it was mirrored back to SQLite with a full
`INSERT OR REPLACE`, erasing the confirmed profile (and other institution details such as contact
and signature fields). On the next launch the profile was missing again, so the banner returned.

**Fix:**
- `electron/database.cjs` — the public branding view now includes the non-sensitive profile
  classification (`institutionType`, `institutionSubtype`, `institutionProfileConfirmed`,
  `institutionProfileConfirmedAt`, `institutionProfileVersion`). Private fields remain excluded.
- `electron/database.cjs` — writes to the `institution` setting are additive: keys omitted by a
  writer keep their stored value, and profile classification fields can never be blanked by a partial
  object. Intentional changes (changing the profile, clearing a field with `''`) still work.
- `electron/database.cjs` — `getById('system_settings', 'institution')` for non-admin sessions now
  returns the same filtered view as `getAll`.
- `src/store/useAuthStore.ts` — the post-login institution mirror no longer overwrites the stored
  record; persisted values win and the in-memory state only fills missing keys.
- `src/db/startupOrchestrator.ts` — one-time self-heal: if storage lost a profile that the app
  state still holds as confirmed, it is written back.
- Regression test: `src/tests/institutionProfileConfirmationPersistence.test.ts` (real
  `better-sqlite3` IPC; verified failing before the fix and passing after).

> [!NOTE]
> Installations whose stored profile was already erased by the old behavior will be asked **one
> last time** after upgrading. Once confirmed, it persists permanently.

## 2. Attendance Studio (merged from `feature/attendance-studio`)
- Desktop-first Attendance Studio with ZKTeco TCP device connector (SQLite `v13` / Dexie `v23`).
- Hardened device supervisor (reconnect deadlock eliminated), main-process atomic derivation,
  shared rules contract (`sharedAttendanceRules.cjs` packaged and verified in `app.asar`),
  punch-loss recovery, missing daily record reconciliation, and monthly report / PDF / Excel parity.
- Live attendance notification feed (`AttendanceLiveNotificationFeed.tsx`).

## 3. Admission, Enrollment & Selection
- Universal Admission Studio (SQLite `v12` / Dexie `v22`) with simplified decide-later flow and
  isolated Applicant Import.
- Simplified direct enrollment under `শিক্ষার্থী → নতুন ভর্তি`; optional independent
  `শিক্ষার্থী → ভর্তি নির্বাচন` (`AdmissionSelectionPage.tsx`, `enrolledSelectionService.ts`) with
  `ভর্তি পরীক্ষা` and `ভর্তি লটারি` (4-avatar Live Lottery Studio), merit/lottery-rank class roll
  finalization, and activity cascade delete that never touches admitted students.
- Code-native 2-page Admission Form, detachable sheet, and institution-scoped Form Design Studio
  (`AdmissionDocumentStudioModal.tsx`, `AdmissionOfficialDocuments.tsx`,
  `studentAdmissionDocumentMapper.ts`).
- FK-safe student delete and legacy archived application resolution.

## 4. Database & Platform Hardening
- Single-authority database architecture (SQLite `v11` parity and permanent CI boundary rules),
  isolated concurrent canonical transactions, explicit transaction scopes and OCC conflict detection.
- Canonical academic ordering utility (`academicOrdering.ts`) and dashboard context fixes.

---

## Compatibility & Migration
- **Desktop SQLite:** schema `v13` (additive; upgrades in place from `v2`–`v12`).
- **Browser/PWA IndexedDB:** Dexie `v23` (additive).
- **Upgrade path:** safe in-place upgrade from any `v1.1.x`. No data reset or re-onboarding.
- Independent lifecycles unchanged: backup format, migration revisions, dependency versions.

## Known Limitations
- Windows community installer is **unsigned** (no Authenticode certificate configured). Verify
  `CHECKSUMS.sha256` before installing; SmartScreen may warn.
- Interactive upgrade over an older installed binary on a clean Windows VM remains a manual check.
- Open Dependabot branches were **not** merged into this release (several are major-version
  upgrades such as Vite 8 and Electron 45 that need dedicated compatibility testing).

## Release Assets (built by `.github/workflows/build-release.yml`)
- `Biddalok by SoftDows Setup 1.1.6.exe`
- `CHECKSUMS.sha256`, `release-manifest.json`, `SBOM.json`, `BUILD_PROVENANCE.json`
