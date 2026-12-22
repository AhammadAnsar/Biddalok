# Biddalok (বিদ্যালোক) v1.1.1 — Release Notes

**Release Date:** 2026-12-22  
**Application Version:** `1.1.1` (SemVer Single Source of Truth via `package.json` → `src/version.ts`)  
**Database Schema Version:** `CURRENT_SCHEMA_VERSION = 6` (backward-compatible; no destructive schema migration required)

---

## Highlights

### 1. Assessment Configuration Versioning & Marks Reconciliation
- **Root Cause Fixed:** Changing a subject's assessment structure (for example, Class 7 Agriculture Studies switching from MCQ to `CW / Prac / CT`) previously allowed legacy MCQ marks to be summed into totals and rendered as extra columns.
- **Solution:**
  - `evaluateSubjectMarks()` now strictly evaluates active components defined by `getActiveAssessmentSchema(subject)`.
  - `ClassSubjectsManager` versions subject configurations (`assessmentConfigVersion`, `assessmentSchemaSignature`) and launches `AssessmentReconciliationModal` whenever existing exam marks are impacted.
  - Supports user-approved `Clear Obsolete`, `Map & Merge` (with max-marks clamping), `Reset for Re-entry` (with recovery snapshot), and `Keep Untouched`.
  - Published/approved exams are protected from silent mutation; final policy approval in Tabulation Sheet is gated while unreconciled conflicts exist.

### 2. Subject-wise Bulk Marks Deletion & 1-Click Recovery
- Mark Entry (`MarkEntryGrid`) now includes a scoped **Delete Subject Marks** action bound strictly to `(Session, Exam, Class, Section, Subject)`.
- Displays exact affected student count before confirmation, enforces RBAC (`examination:marks_entry`, plus Super Admin restriction for published exams), records tamper-evident Audit Log entries (`EXAM_MARKS_BULK_DELETED` / `EXAM_MARKS_RESTORED`), and provides a **1-Click Undo / Restore** banner backed by recovery snapshots.

### 3. Centralized Merit Ranking Policy (Mandatory Pass-First Hierarchy)
- Added **Merit Ranking Policy** configuration under Exam Settings (`InternalExamSettings`) supporting **Total Obtained Marks Based** and **GPA Based** ranking with configurable deterministic tie-breaker priority (`GPA`, `Total Marks`, `Failed Count`, `Class Roll`).
- Enforces the mandatory 3-tier hierarchy for **both** policies:
  1. Passed all compulsory subjects (e.g., Passed `510` always ranks ahead of Failed `520`)
  2. Failed 1+ compulsory subjects (ranked descending by selected policy)
  3. Completely absent / unentered / withheld (`rank: 0`)
- Applied uniformly via `calculateClassMeritList()` across Merit List, Tabulation Sheet, Marksheet Studio, Promotion/Progress Report, Result Analytics, Dashboard, PDF, and Excel exports.

### 4. 5-State Missing Marks vs Zero vs Absent Handling
- Preserves distinct states across DB and Result Engine: `entered`, `zero` (genuine `0`), `absent` (`A`), `not_entered` (`null`/`undefined`), and `not_applicable`.
- Eliminates numeric zero coercion during auto-save in `MarkEntryGrid`.
- Renders `not_entered` cells as empty (`''`) across Marksheet, Tabulation Sheet, Progress Report, and Excel exports while preserving genuine `0` (`0`/`০`) and absent (`A`/`অনু.`).

### 5. Global Font Configuration & Offline PDF Font Embedding
- `System Admin → Font Settings` now propagates consistently across the entire UI, Print Preview, and exported PDFs via language-aware `--font-active` priority and offline base64-inlined local `.woff2` `@font-face` embedding in `pdfGenerator.ts`.

### 6. Complete Bilingual Localization
- Fixed English Marksheets displaying Subject Code instead of Subject Name by resolving Subject, Class, Group, and Section labels directly from Academic Master Data (`src/utils/localizationResolver.ts`).
- Eliminated mixed Bangla/English labels across Marksheet, Merit List, Tabulation Sheet, Blank Marks Entry Sheet, Promotion Report, and Exam Statistics.

### 7. Canonical Version Management (`1.1.1`)
- Unified `package.json`, `src/version.ts`, `src/constants/version.ts`, `electron/main.cjs`, and `src/server/routes/api.ts` under a single canonical `APP_VERSION = '1.1.1'`, decoupled from `CURRENT_SCHEMA_VERSION`.

---

## Migration Notes
- **Backward Compatible:** All new metadata fields (`subjectCode`, `assessmentConfigVersion`, `assessmentSchemaSignature`, `reconciledAt`, `reconciledBy`, `meritRankingPolicy`) are optional on existing Dexie/SQLite records. Existing databases upgrade transparently with zero data loss.
