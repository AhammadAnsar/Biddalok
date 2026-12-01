# Security Policy

Biddalok (বিদ্যালোক) manages educational records containing personal information of students (including minors), guardians, teachers, staff, and institutional finances. Security and student privacy are foundational priorities for this project.

## Supported Versions

| Version | Supported | Notes |
| :--- | :--- | :--- |
| `1.1.x` | Yes | Active development branch |
| `< 1.1.0` | No | Upgrade to latest `1.1.x` release |

## Reporting a Vulnerability

**Do NOT open a public GitHub issue for security vulnerabilities, exposed credentials, or student data privacy risks.**

Please report security issues privately using one of the following channels:
1. **GitHub Private Vulnerability Reporting** (preferred once enabled on the repository under **Security → Advisories → Report a vulnerability**).
2. **Direct Security Contact:** Email the lead maintainer listed in [MAINTAINERS.md](./MAINTAINERS.md) with subject prefix `[SECURITY][Biddalok]`.

### What to Include in a Report
- Affected component, file path, or endpoint
- Impact assessment (e.g., authentication bypass, path traversal, data exposure, backup decryption weakness)
- Minimal reproduction steps using **synthetic data only** (never include real student or institutional records)
- Suggested remediation, if known

### Expected Response Timeline
Because Biddalok is maintained as an open-source education project with limited maintainer capacity:
- **Acknowledgment:** Within 5 business days
- **Initial triage & severity assessment:** Within 10 business days
- **Remediation & coordinated disclosure:** Prioritized by severity (Critical/High issues addressed before public disclosure)

## Security Architecture Summary (Verified)

The current codebase implements the following security controls:
- **Electron Process Hardening (`electron/main.cjs`, `electron/preload.cjs`):** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, explicit IPC channel allowlist, navigation and `window.open` restrictions, and IPC sender frame/origin validation (`electron/database.cjs`).
- **Loopback-First Server Binding (`server.ts`):** Binds to `127.0.0.1` by default; LAN exposure (`0.0.0.0`) requires explicit `BIDDALOK_ENABLE_LAN=true`.
- **Upload Defense-in-Depth (`src/security/uploadGuard.ts`, `server.ts`):** Extension allowlist, MIME-to-extension validation, magic-byte file signature checks (JPEG, PNG, PDF, WebP), polyglot script/HTML/PHP payload scanning, 10 MB upload limit, and strict one-way path containment.
- **Desktop Authentication (`electron/database.cjs`):** PBKDF2-SHA-512 password hashing (100,000 iterations, random 16-byte salt) and 512-bit random session tokens stored in SQLite `auth_sessions`.
- **Backup Cryptography (`src/security/backupCrypto.ts`):** AES-256-GCM authenticated encryption with PBKDF2-SHA-256 (100,000 iterations), random 16-byte salt and 12-byte IV, SHA-256 integrity checksums, and dry-run verification.
- **Role-Based Access Control (`src/security/permissions.ts`, `src/App.tsx`):** Default-deny route and action permission checks across roles (`super_admin`, `admin`, `teacher`, `accountant`, `staff`, `student`).

## Known Security Hardening Backlog (Transparent Disclosure)

Audit findings currently tracked for remediation (see [docs/AUDIT_AND_REMEDIATION_REPORT.md](./docs/AUDIT_AND_REMEDIATION_REPORT.md) for full evidence):
1. **Browser-mode authentication (`src/store/useAuthStore.ts`):** Browser-only mode currently encodes local admin passwords with Base64 (`btoa`) in `localStorage` and retains hardcoded development fallback credentials (`admin`/`admin123`, `106103`/`Admin123456!`). Production deployments should use Electron Desktop mode until browser auth is migrated to WebCrypto PBKDF2 and fallback credentials are removed.
2. **Initial SQLite bootstrap password (`electron/database.cjs`):** Fresh desktop SQLite databases seed `admin` with default password `admin123` (`mustChangePassword = 1`). Operators must change this immediately during onboarding; future releases should enforce first-run setup without a fixed default password.
3. **Backup fallback passphrase (`src/security/backupCrypto.ts`):** If a user exports a backup without entering a password, a hardcoded system fallback phrase is used. Operators should **always** set a strong institution-specific backup passphrase.
4. **PostgreSQL optional sync server (`src/server/db.ts`, `src/server/routes/api.ts`):** Not yet production-hardened (`PG_PASSWORD` defaults to `'secret'`; `/api/pg/enroll` lacks admin authentication). Do not expose `/api/pg/*` to the public internet until hardened.
5. **Upstream npm advisories:** Tracked via `npm audit` and Dependabot (`.github/dependabot.yml`).

## Credential & Data Exposure Protocol

If a credential, private key, or real institutional/student record is ever accidentally committed:
1. Immediately revoke and rotate any affected tokens, passwords, or signing keys.
2. Do not leave real PII in public issue trackers or pull requests.
3. Coordinate with the repository owner before performing any Git history rewrite (`git filter-repo`) or public visibility change.
