# ADR 001: Canonical Storage, Single-Authority Runtime Isolation & Durable Commands

## Status
Accepted & Hardened (SQLite v13 / Dexie v23)

## Context
Biddalok initially relied on a massive JSON blob (`biddalok_offline_database.json`) persisted via Zustand, `idb-keyval`, and generic IPC file writes, and subsequently accumulated dual-write paths (simultaneous Dexie + SQLite writes, academic master JSON copies in `system_settings`, and direct Dexie imports in UI/services bypassing RBAC). This caused:
1. **Data Loss & Divergence (D01, D02)**: Independent dual writes and Desktop->Dexie mirrors could diverge or overwrite authoritative data on partial failures.
2. **RBAC Bypass in Browser/PWA**: Direct Dexie access in services/UI bypassed `commandBridge` permission checks.
3. **Desktop/PWA Parity Gaps**: UI components using `dexie-react-hooks` (`useLiveQuery`) read Dexie instead of SQLite on Desktop.
4. **Silent Fallback Risk**: Desktop `commandBridge` could fall through to Dexie if `desktopApi.db.invoke` was unavailable.

## Decision
1. **One Authoritative Engine Per Runtime**:
   - **Windows/Electron Desktop**: SQLite (`better-sqlite3`, WAL mode, `synchronous = FULL`, `PRAGMA foreign_keys = ON` on every connection, schema v13) in the Electron main process (`electron/database.cjs`). Desktop MUST fail safely if `desktopApi.db.invoke` is unavailable—never silently switching to IndexedDB and never mirroring writes to Dexie.
   - **Browser/PWA**: IndexedDB via Dexie (`BiddalokDB` v23) accessed exclusively through `src/store/commandBridge.ts`.
   - **PostgreSQL**: Optional, explicitly configured synchronization infrastructure only (disabled by default).
2. **Single Canonical Data Access Boundary**:
   - All UI components, pages, stores, and domain services route through `DatabaseProvider` (`src/db/DatabaseProvider.ts`), `canonicalDb` (`src/db/canonicalClient.ts`), `canonicalPersistence` (`src/db/canonicalPersistence.ts`), and `useCanonicalQuery` / `useLiveCanonicalQuery` (`src/hooks/useCanonicalQuery.ts`).
   - `CANONICAL_ENTITY_DOMAINS` in `src/store/domainRegistry.ts` is the single source of truth mapping every canonical domain to its exact SQLite table, Dexie table, RBAC permissions, and `.bdlk` backup coverage.
3. **Transaction & Integrity Boundary**:
   - Both runtimes support `getAll`, `getById`, `insertOrReplace`, `bulkInsertOrReplace`, `replaceAll`, `delete`, `bulkDelete`, and atomic multi-table `transaction` with explicit scoped `(tx)` handles, OCC preconditions, nested savepoints, and rollback on error.
   - Academic master datasets (`academicClasses`, `academicGroups`, `academicSections`, `academicSessions`, `admissionYears`, `curriculums`, `curriculumMappings`, `masterSubjects`) are owned strictly by their canonical relational tables (migrated non-destructively from legacy `system_settings` JSON in SQLite v11).
   - Universal Admission Studio adds 11 canonical domains in SQLite v12 / Dexie v22 with authoritative OCC seat-capacity invariants (`confirmedCount + reservedCount <= totalCapacity`) on `admissionSeatPools` and a single idempotent final enrollment boundary (`admissionConversions`).
   - **Attendance Studio (SQLite v13 / Dexie v23)** adds 5 canonical relational domains (`attendanceDevices`, `attendanceDeviceUsers`, `attendanceRawEvents`, `attendanceShifts`, `attendanceCorrectionLogs`) with composite idempotency keys (`deviceId|deviceUserId|punchedAt|punchState`), multi-million-row SQLite indexes, DPAPI-encrypted Comm Keys in Electron `safeStorage`, and a pure-Node ZKTeco TCP main-process connector (`electron/zktecoAdapter.cjs`, `electron/attendanceDeviceManager.cjs`) routed exclusively through allowlisted IPC + RBAC.
4. **UI as a Cache**: Zustand serves strictly as UI state and query-derived cache; durable mutations execute once through `DatabaseProvider`.
5. **Permanent Automated Enforcement**: Enforced in CI via ESLint (`eslint.config.js` `no-restricted-imports` / `no-restricted-syntax`), `src/tests/databaseArchitectureEnforcement.test.ts`, `src/tests/canonicalTransactionIsolation.test.ts`, `src/tests/universalAdmissionStudio.test.ts`, and `src/tests/attendanceStudio.test.ts`.

## Consequences
- Zero independent dual writes across students, staff, academic masters, exam results, HSP stipend, onboarding, layout reconciliation, Universal Admission Studio, and Attendance Studio.
- All modules (Attendance Studio, Admission Studio, Finance, HR, Payroll, Guardians, CCAM, HSP, TC/Withdrawal, Promotion, Transfer, Discipline, Alumni, Hostel, Communication, Reports) operate identically on Desktop SQLite and Browser/PWA Dexie with unified RBAC enforcement.
- Explicit startup lifecycle (`open -> migrate -> reconcile -> hydrate -> ready | error`) with zero Desktop->Dexie mirror writes.
