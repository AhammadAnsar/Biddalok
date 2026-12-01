# Biddalok (বিদ্যালোক)

**Offline-First Education Management & School ERP System for Educational Institutions in Bangladesh**

[বাংলা সংস্করণ (Bengali README)](./README.bn.md) · [Technical Documentation](./docs/TECHNICAL_DOCUMENTATION.md) · [Final OSS Readiness Report](./docs/FINAL_OSS_READINESS_REPORT.md) · [License Decision Report](./docs/LICENSE_DECISION_REPORT.md) · [Roadmap](./ROADMAP.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [Privacy](./PRIVACY.md) · [Educational Impact](./IMPACT.md)

[![CI](https://github.com/AhammadAnsar/Biddalok/actions/workflows/ci.yml/badge.svg)](https://github.com/AhammadAnsar/Biddalok/actions/workflows/ci.yml)
[![CodeQL Static Analysis](https://github.com/AhammadAnsar/Biddalok/actions/workflows/codeql.yml/badge.svg)](https://github.com/AhammadAnsar/Biddalok/actions/workflows/codeql.yml)
[![Secret Detection](https://github.com/AhammadAnsar/Biddalok/actions/workflows/secret-scan.yml/badge.svg)](https://github.com/AhammadAnsar/Biddalok/actions/workflows/secret-scan.yml)
![Version](https://img.shields.io/badge/version-1.1.0-blue)
![Runtime](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen)
![Offline First](https://img.shields.io/badge/architecture-offline--first-teal)
![License Status](https://img.shields.io/badge/license-pending%20owner%20selection-orange)

---

## Overview

**Biddalok (বিদ্যালোক)** is an offline-first school and educational institution management ERP designed for secondary schools, madrasahs, and colleges in Bangladesh. It runs locally as a Windows desktop application (Electron + SQLite) or in a local web browser/PWA (React + IndexedDB/Dexie) without requiring continuous internet connectivity or paid cloud infrastructure.

Core design principles verified in the codebase:
- **Offline-First Local Persistence:** Operates without external internet dependency using SQLite (`better-sqlite3`, schema v6) in Electron Desktop and IndexedDB (`Dexie.js`, schema v17) in browser/PWA mode. Student records never leave the local device unless an administrator explicitly opts into self-hosted synchronization.
- **Bengali & English Localization:** Native Bengali numerals (`toBengaliNumber`), bundled offline Bengali fonts (`Noto Serif Bengali`, `Noto Sans Bengali`, `Kalpurush`, `SolaimanLipi`), and Bangladesh education conventions (EIIN, MPO, NCTB curriculum, Board Roll, Registration, PMEAT HSP Stipends, DSHE Co-Curricular Activities).
- **Relational Data Model:** Normalized references across students, classes, sections, groups, sessions, enrollments, staff, designations, exams, scholarships, and committees.
- **Print-Precision Institutional Documents:** ISO/IEC 7810 ID-1 (CR-80: `54mm × 85.6mm`) student and staff ID cards, A4 mark sheets, tabulation sheets, admit cards, seat plans, testimonials with QR verification, stipend forms/registers, and co-curricular registers.
- **Zero Default Passwords & Encrypted Backups:** Fresh installations start with zero default users and enforce interactive first-run administrator setup (`>= 10` characters), salted PBKDF2 authentication, and user-passphrase AES-256-GCM encrypted backups.

> **Open-Source Licensing Notice:** The repository does not yet contain a finalized root `LICENSE` file; `package.json` retains `"private": true` and existing files carry mixed copyright/SPDX headers. Open-source license adoption (`Apache-2.0` vs. `AGPL-3.0-or-later`) is **pending explicit owner approval** — see [docs/LICENSE_DECISION_REPORT.md](./docs/LICENSE_DECISION_REPORT.md).

---

## Application Screenshots (Synthetic Demo Data Only)

All screenshots below were captured directly from the running `v1.1.0` production build using **100% synthetic demo data** (`Adarsha Model High School (Synthetic Demo)`, EIIN `000000`, fictional students — zero real personal or institutional records).

| First-Run Institution Onboarding | Executive Dashboard (Offline & Secure) |
| :---: | :---: |
| ![First-Run Onboarding Wizard](./docs/screenshots/01-onboarding.png) | ![Executive Dashboard](./docs/screenshots/03-dashboard.png) |

| Student Directory & Profiles | CR-80 Student ID Card Studio (Front & Back) |
| :---: | :---: |
| ![Student Directory](./docs/screenshots/04-students.png) | ![CR-80 Student ID Card Studio](./docs/screenshots/05-id-card.png) |

| Examination & GPA Overview | Co-Curricular Activities Management (DSHE 36 Items) |
| :---: | :---: |
| ![Examination Overview](./docs/screenshots/06-exam.png) | ![Co-Curricular Activities Management](./docs/screenshots/08-activities.png) |

*Additional verified screenshots ([Login](./docs/screenshots/02-login.png), [Scholarships & HSP Stipends](./docs/screenshots/07-scholarships.png)) and privacy-safe capture rules are documented in [docs/screenshots/README.md](./docs/screenshots/README.md).*

---

## System Architecture

```mermaid
flowchart TB
  subgraph Client["Presentation Layer (React 19 + TypeScript + Tailwind CSS v4)"]
    UI["Modules: Students, Academic, Exam, Scholarships, HR, Committee, Finance, CCAM, Reports"]
    Store["In-Memory View Cache (Zustand 5)"]
    PDF["Offline Print & Export Engine (jsPDF, docx, xlsx, QRCode)"]
  end

  subgraph Persistence["Offline-First Local Storage Layer"]
    Dexie["Browser/PWA Store: Dexie.js (IndexedDB, Schema v17)"]
    Keyval["Settings & Audit Store: idb-keyval"]
    SQLite["Electron Desktop Canonical Store: better-sqlite3 (SQLite, Schema v6)"]
    Media["Local Media Storage (/Media or Desktop AppData)"]
  end

  subgraph OptionalServer["Optional Local / Self-Hosted Server (Express 4)"]
    API["Local Media & Security Middleware (server.ts, 127.0.0.1 default)"]
    PG["Optional PostgreSQL Sync API (/api/pg/*, Disabled by Default)"]
  end

  UI --> Store
  Store --> Dexie
  Store --> Keyval
  Store -->|Authenticated Electron IPC Bridge| SQLite
  UI --> PDF
  SQLite --> Media
  API --> Media
  API -.->|Opt-in: BIDDALOK_ENABLE_PG_SYNC=true| PG
```

---

## Feature Implementation Matrix (Verified from Codebase)

Biddalok explicitly distinguishes between implemented modules, partially implemented components, and planned roadmap features (see `src/data/capabilityRegistry.ts` and [Technical Documentation](./docs/TECHNICAL_DOCUMENTATION.md)).

| Domain | Status | Verified Capabilities |
| :--- | :--- | :--- |
| **Student Management** | Implemented | Admission & enrollment, student directory/profiles, guardian workspace, daily attendance, CR-80 ID cards, student follow-up campaigns/visits, Excel/CSV import/export |
| **Academic Structure** | Implemented | Classes, sections, groups, sessions, admission years, NCTB curriculum & subject mappings, Bangladesh administrative address hierarchy (Division → Union) |
| **Examination & Results** | Implemented | Exam settings, routines, admit cards, seat planning, mark entry grid (CQ/MCQ/Practical/Continuous), Bangladesh secondary GPA/grade calculation, tabulation sheets, merit lists, mark sheets, certificates |
| **Scholarships & Stipends** | Implemented | PMEAT Harmonized Stipend Program (HSP) 30-question form workflow, evidence attachments, validation, committee decision tracking, DSHE revenue scholarship registers & PDF exports |
| **Teacher, Staff & Payroll** | Implemented | Staff profiles, designations, Bangladesh pay scale grades, class/subject teacher assignments, staff attendance, leave management, monthly payroll calculation & slips, staff ID cards |
| **Managing Committee** | Implemented | Governing body roster, committee election workflow, meetings & digital resolutions, sub-committees, inspection print kit |
| **Co-Curricular Activities (CCAM)** | Implemented | DSHE 36-activity master catalog, clubs/scouts, event calendar, competition groups, transactional chest numbers, multi-judge scoring, sports jersey tracking, daily assembly logs |
| **Finance & Accounting** | Implemented | Chart of accounts, fiscal periods, fee heads, student invoices, receipts, double-entry journals, concessions, refunds |
| **Testimonials & Verification** | Implemented | Official testimonial generation, serial tracking, QR verification route (`#/verify/testimonial/:token`) |
| **Encrypted Backup & Recovery** | Implemented (Desktop) | AES-256-GCM + PBKDF2-SHA-256 encrypted archive export (mandatory user passphrase `>= 8` chars), dry-run validation, conflict detection, restore & emergency rollback |
| **Cloud / PostgreSQL Sync** | Partially Implemented (Disabled by Default) | Local `sync_outbox` / `syncQueue` and hardened `/api/pg/*` enrollment/push endpoints exist, but pull sync and multi-domain sync remain incomplete (`BIDDALOK_ENABLE_PG_SYNC=false` and `ENABLE_CLOUD_SYNC=false` by default) |
| **SMS / Live Messaging Gateway** | Partially Implemented | Drafts, notices, invitation wizard, and `messageQueue` exist; `messagingAdapter.ts` currently uses a simulated test adapter (`TestMessagingAdapter`) rather than a live SMS provider |
| **Planned Student & Campus Modules** | Planned (`v1.2+`) | Student promotion, transfer, withdrawal, discipline, standalone student document vault, alumni registry, hostel/dormitory management |

---

## Technology Stack

| Layer | Verified Technology & Version (`package.json`) |
| :--- | :--- |
| **Runtime** | Node.js `>= 20.0.0`, Electron `^43.4.0` (Windows x64 desktop) |
| **Frontend** | React `19.x`, TypeScript `~5.8.2`, Vite `6.x`, React Router `7.x`, Tailwind CSS `4.x` |
| **State & Local DB** | Zustand `5.x`, Dexie.js `4.4.x` (IndexedDB), `idb-keyval`, `better-sqlite3` `13.x` |
| **Server & Optional DB** | Express `4.21.x`, Multer `2.x`, PostgreSQL (`pg` `8.x`, disabled by default) |
| **Printing & Exports** | `jsPDF`, `jspdf-autotable`, `html-to-image`, `html2canvas`, `docx`, `xlsx` (`@e965/xlsx`), `qrcode.react` |
| **Testing & Quality** | Vitest `5.x`, ESLint `10.x`, TypeScript (`tsc --noEmit`), `fake-indexeddb` |

---

## Installation & Quick Start

### Prerequisites
- **Node.js** `20.x` or later (`node --version`)
- **npm** (canonical lockfile: `package-lock.json`)
- **Windows 10/11 (x64)** if building the Electron NSIS installer

### 1. Clone and Install Dependencies
```bash
git clone https://github.com/AhammadAnsar/Biddalok.git
cd Biddalok
npm ci
```

### 2. Configure Local Environment (Optional)
For local browser/desktop development, zero external database configuration is required. If running the Express server with custom ports, LAN opt-in, or experimental PostgreSQL sync:
```bash
cp .env.example .env
# Edit .env with your local settings — never commit .env
```

### 3. Run Locally
```bash
# Local Web & Express Server (default loopback: http://127.0.0.1:3000)
npm run dev

# Electron Desktop Development Mode
npm run electron:dev
```
On first launch, Biddalok opens the **Onboarding Wizard** so the institution administrator can configure the school profile and create a strong administrator password (`>= 10` characters). No default or hardcoded admin password exists.

### 4. Verify Code Quality, Tests & Production Build
```bash
# TypeScript static type check
npm run typecheck

# ESLint check (0 errors, 0 warnings)
npm run lint

# Automated Vitest suite (38 test files, 214 tests)
npm test

# Production web client + Express server bundle
npm run build
```

### 5. Build Windows Desktop Installer & Checksums
```bash
npm run electron:build:win
node scripts/generate-release-artifacts.cjs
```
Installers, `CHECKSUMS.sha256`, `release-manifest.json`, `SBOM.json`, and `BUILD_PROVENANCE.json` are written to `release/`. See [docs/RELEASE_NOTES_v1.1.0.md](./docs/RELEASE_NOTES_v1.1.0.md) for signing status and SHA-256 verification instructions.

---

## Known Limitations (Transparent Disclosure)

- **Unsigned Community Windows Binaries:** Windows NSIS installers are currently unsigned (no Authenticode certificate configured); verify SHA-256 checksums before installation.
- **Pending Open-Source License Selection:** No root `LICENSE` file is attached yet pending owner choice between `Apache-2.0` and `AGPL-3.0-or-later` (and resolution of `Kalpurush.woff2` / `SolaimanLipi.woff2` font notices).
- **Incomplete Multi-Device Cloud Sync & Live SMS:** PostgreSQL sync (`/api/pg/*`) and live SMS gateways remain disabled/simulated by default until `v1.2`.
- **Linux / macOS Desktop Packaging:** Currently built and verified on Windows x64 (`win32`); Linux/macOS desktop packaging is planned for `v1.3+`.

---

## Documentation Map

- **English Overview:** [README.md](./README.md)
- **বাংলা পরিচিতি (Bengali Overview):** [README.bn.md](./README.bn.md)
- **Technical Architecture & Module Reference:** [docs/TECHNICAL_DOCUMENTATION.md](./docs/TECHNICAL_DOCUMENTATION.md)
- **Final OSS Readiness & Remediation Report:** [docs/FINAL_OSS_READINESS_REPORT.md](./docs/FINAL_OSS_READINESS_REPORT.md)
- **License Compliance & Decision Report:** [docs/LICENSE_DECISION_REPORT.md](./docs/LICENSE_DECISION_REPORT.md)
- **Release Notes & Verification (`v1.1.0`):** [docs/RELEASE_NOTES_v1.1.0.md](./docs/RELEASE_NOTES_v1.1.0.md)
- **Institutional Pilot & Feedback Framework:** [docs/PILOT_FEEDBACK_FRAMEWORK.md](./docs/PILOT_FEEDBACK_FRAMEWORK.md)
- **Initial Audit & Remediation Report:** [docs/AUDIT_AND_REMEDIATION_REPORT.md](./docs/AUDIT_AND_REMEDIATION_REPORT.md)
- **Canonical Storage ADR:** [docs/architecture/adr-001-canonical-storage.md](./docs/architecture/adr-001-canonical-storage.md)
- **Roadmap & Impact:** [ROADMAP.md](./ROADMAP.md) · [IMPACT.md](./IMPACT.md)
- **Contributing Guide & Good First Issues:** [CONTRIBUTING.md](./CONTRIBUTING.md) · [docs/GOOD_FIRST_ISSUES.md](./docs/GOOD_FIRST_ISSUES.md)
- **Governance & Maintainers:** [GOVERNANCE.md](./GOVERNANCE.md) · [MAINTAINERS.md](./MAINTAINERS.md)
- **Security & Privacy Policies:** [SECURITY.md](./SECURITY.md) · [PRIVACY.md](./PRIVACY.md)
- **Support & Changelog:** [SUPPORT.md](./SUPPORT.md) · [CHANGELOG.md](./CHANGELOG.md)

---

## Security & Privacy Summary

Educational software handles sensitive data belonging to minors and guardians.
- Never commit `.env` files, local databases (`*.sqlite`, `*.db`), backup archives, or real student/staff photos.
- Report vulnerabilities privately following [SECURITY.md](./SECURITY.md).
- Review data handling guarantees and remediation evidence in [PRIVACY.md](./PRIVACY.md) and [docs/FINAL_OSS_READINESS_REPORT.md](./docs/FINAL_OSS_READINESS_REPORT.md).

---

## Credits & Maintainer

Initiated and developed by **Ansar Ahammad** (**SoftDows**). See [MAINTAINERS.md](./MAINTAINERS.md) for maintainer details and [GOVERNANCE.md](./GOVERNANCE.md) for community stewardship.
