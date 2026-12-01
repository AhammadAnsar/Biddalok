# Biddalok (বিদ্যালোক)

**Offline-First Education Management & School ERP System for Educational Institutions in Bangladesh**

[বাংলা সংস্করণ (Bengali README)](./README.bn.md) · [Technical Documentation](./docs/TECHNICAL_DOCUMENTATION.md) · [Audit & Remediation Report](./docs/AUDIT_AND_REMEDIATION_REPORT.md) · [Roadmap](./ROADMAP.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [Privacy](./PRIVACY.md) · [Educational Impact](./IMPACT.md)

![Version](https://img.shields.io/badge/version-1.1.0-blue)
![Runtime](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen)
![Stack](https://img.shields.io/badge/React%2019%20%7C%20TypeScript%205.8%20%7C%20Electron%2043-slate)
![Offline First](https://img.shields.io/badge/architecture-offline--first-teal)
![License Status](https://img.shields.io/badge/license-pending%20owner%20selection-orange)

---

## Overview

**Biddalok (বিদ্যালোক)** is an offline-first school and educational institution management ERP designed for secondary schools, madrasahs, and colleges in Bangladesh. It runs locally as a Windows desktop application (Electron + SQLite) or in a local web browser/PWA (React + IndexedDB/Dexie) without requiring continuous internet connectivity or paid cloud infrastructure.

Core design principles verified in the codebase:
- **Offline-First Local Persistence:** Operates without external internet dependency using SQLite (`better-sqlite3`, schema v6) in Electron Desktop and IndexedDB (`Dexie.js`, schema v17) in browser/PWA mode.
- **Bengali & English Localization:** Native Bengali numerals (`toBengaliNumber`), bundled offline Bengali OpenType/WOFF2 fonts (`Noto Serif Bengali`, `Noto Sans Bengali`, `Kalpurush`, `SolaimanLipi`), and Bangladesh education conventions (EIIN, MPO, NCTB curriculum, Board Roll, Registration, PMEAT HSP Stipends, DSHE Co-Curricular Activities).
- **Relational Data Model:** Normalized references across students, classes, sections, groups, sessions, enrollments, staff, designations, exams, scholarships, and committees.
- **Print-Precision Institutional Documents:** ISO/IEC 7810 ID-1 (CR-80: `54mm × 85.6mm`) student and staff ID cards, A4 mark sheets, tabulation sheets, admit cards, seat plans, testimonials with QR verification, stipend forms/registers, and co-curricular registers.

> **Open-Source Licensing Notice:** The repository currently has no finalized open-source `LICENSE` file; `package.json` is marked `"private": true` and existing files contain conflicting copyright/SPDX headers. Open-source license selection is **pending explicit owner decision** (see [Audit & Remediation Report — Dependency License Audit](./docs/AUDIT_AND_REMEDIATION_REPORT.md#dependency-license-audit--licensing-options)).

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
    API["Local Media & Security Middleware (server.ts)"]
    PG["Optional PostgreSQL Sync API (/api/pg/*, Partial)"]
  end

  UI --> Store
  Store --> Dexie
  Store --> Keyval
  Store -->|Electron IPC Bridge| SQLite
  UI --> PDF
  SQLite --> Media
  API --> Media
  API --> PG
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
| **Encrypted Backup & Recovery** | Implemented (Desktop) | AES-256-GCM + PBKDF2-SHA-256 encrypted archive export, dry-run validation, conflict detection, restore & emergency rollback in Electron Desktop |
| **Cloud / PostgreSQL Sync** | Partially Implemented | Local `sync_outbox` / `syncQueue` tables and Express `/api/pg/*` routes exist, but `SyncService.ts` endpoint mismatch, pull sync, and multi-domain sync remain incomplete |
| **SMS / Live Messaging Gateway** | Partially Implemented | Drafts, notices, invitation wizard, and `messageQueue` exist; `messagingAdapter.ts` currently uses a simulated test adapter (`TestMessagingAdapter`) rather than a live SMS provider |
| **Planned Student & Campus Modules** | Planned (`v1.2+`) | Student promotion, transfer, withdrawal, discipline, standalone student document vault, alumni registry, hostel/dormitory management |

---

## Technology Stack

| Layer | Verified Technology & Version (`package.json`) |
| :--- | :--- |
| **Runtime** | Node.js `>= 20.0.0`, Electron `^43.4.0` (Windows desktop) |
| **Frontend** | React `19.x`, TypeScript `~5.8.2`, Vite `6.x`, React Router `7.x`, Tailwind CSS `4.x` |
| **State & Local DB** | Zustand `5.x`, Dexie.js `4.4.x` (IndexedDB), `idb-keyval`, `better-sqlite3` `13.x` |
| **Server & Optional DB** | Express `4.21.x`, Multer `2.x`, PostgreSQL (`pg` `8.x`) |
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
git clone <repository-url>
cd Biddalok
npm ci
```

### 2. Configure Local Environment (Optional)
For local browser/desktop development, zero external database configuration is required. If running the Express server with custom ports, LAN opt-in, or PostgreSQL sync:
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

### 4. Verify Code Quality, Tests & Production Build
```bash
# TypeScript static type check
npm run typecheck

# ESLint check
npm run lint

# Automated Vitest suite
npm test

# Production web client + Express server bundle
npm run build
```

### 5. Build Windows Desktop Installer
```bash
npm run electron:build:win
```
Installers are written to `release/`.

---

## Screenshots

Real application screenshots are intentionally **not fabricated or mocked**. To keep student and institutional privacy protected, screenshots should only be captured using synthetic test data (never real school databases) and placed under `docs/screenshots/`. See [docs/screenshots/README.md](./docs/screenshots/README.md) for the screenshot checklist and capture guidelines.

---

## Documentation Map

- **English Overview:** [README.md](./README.md)
- **বাংলা পরিচিতি (Bengali Overview):** [README.bn.md](./README.bn.md)
- **Technical Architecture & Module Reference:** [docs/TECHNICAL_DOCUMENTATION.md](./docs/TECHNICAL_DOCUMENTATION.md)
- **Repository Audit, Security & License Report:** [docs/AUDIT_AND_REMEDIATION_REPORT.md](./docs/AUDIT_AND_REMEDIATION_REPORT.md)
- **Canonical Storage ADR:** [docs/architecture/adr-001-canonical-storage.md](./docs/architecture/adr-001-canonical-storage.md)
- **Roadmap:** [ROADMAP.md](./ROADMAP.md)
- **Educational Impact:** [IMPACT.md](./IMPACT.md)
- **Contributing Guide & Good First Issues:** [CONTRIBUTING.md](./CONTRIBUTING.md) · [docs/GOOD_FIRST_ISSUES.md](./docs/GOOD_FIRST_ISSUES.md)
- **Governance & Maintainers:** [GOVERNANCE.md](./GOVERNANCE.md) · [MAINTAINERS.md](./MAINTAINERS.md)
- **Security & Privacy Policies:** [SECURITY.md](./SECURITY.md) · [PRIVACY.md](./PRIVACY.md)
- **Support & Changelog:** [SUPPORT.md](./SUPPORT.md) · [CHANGELOG.md](./CHANGELOG.md)

---

## Security & Privacy Summary

Educational software handles sensitive data belonging to minors and guardians.
- Never commit `.env` files, local databases (`*.sqlite`, `*.db`), backup archives, or real student/staff photos.
- Report vulnerabilities privately following [SECURITY.md](./SECURITY.md).
- Review data handling guarantees and known hardening gaps in [PRIVACY.md](./PRIVACY.md) and [docs/AUDIT_AND_REMEDIATION_REPORT.md](./docs/AUDIT_AND_REMEDIATION_REPORT.md).

---

## Credits & Maintainer

Initiated and developed by **Ansar Ahammad** (**SoftDows**). See [MAINTAINERS.md](./MAINTAINERS.md) for maintainer details and [GOVERNANCE.md](./GOVERNANCE.md) for community stewardship.
