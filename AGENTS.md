# Bidyalok (বিদ্যালোক) — System Architecture, Business Logic & Agent Context

This file is automatically loaded by the AI Studio Agent to ensure 100% architectural continuity, relational data consistency, and exact module understanding across Remixes, branches, and new sessions.

---

## 1. Project Overview & Core Philosophy
- **Application Name**: বিদ্যালোক (Bidyalok) Education Management Software
- **Tech Stack**: React 18 (TypeScript), Vite, Tailwind CSS, Zustand, Lucide React, QRCodeSVG.
- **Core Directives & Non-Negotiable Rules**:
  1. **Strict No-Dummy Policy**: Never generate dummy placeholder data or simulated non-functional UI modules. Everything must be connected to real state and relational models.
  2. **Relational Mapping**: Student records, classes, sections, shifts, groups, staff, and designations must always be relationally mapped using their unique IDs (e.g., `classId`, `sectionId`, `groupId`, `designationId`).
  3. **Localization & Number Formatting**: Native support for Bengali script and numerals using `toBengaliNumber()` helper, dual language labels (Bengali & English), and Bangladesh education board conventions (EIIN, MPO, Board Roll, Registration).
  4. **Strict Physical Dimensions**: Print cards (Student ID, Admit Cards) adhere strictly to standard CR-80 physical dimensions (`54mm` x `85.6mm`, `3.18mm` corner radius).

---

## 2. Directory Structure & Key Files
- `/src/types/index.ts`: Global TypeScript models and types:
  - `Student`, `StaffMember`, `Institution`, `AcademicClass`, `Section`, `Group`, `Session`.
  - `StudentIdCardSettings`: Complete granular settings for Format-1 ID cards (dimensions, fonts, offsets, themes, contrast modes, photo shapes, back-side layout).
- `/src/store/useAppStore.ts`: Central Zustand store containing:
  - State slices: `students`, `staff`, `classes`, `sections`, `groups`, `institution`, `studentIdCardSettings`.
  - Relational lookup selectors: `getClassById`, `getSectionById`, `getGroupById`, `getStaffByDesignation`.
  - Mutation methods: update, insert, delete, reset.
- `/src/components/idcard/Format1StudentCard.tsx`: Master renderer for CR-80 Format-1 Student Identity Card:
  - Front side: Institute header, fixed separator bar, pill badge with independent top/bottom margins, student photo with shape & frame styling, student ID, student name, 2-column academic or parent details with custom font sizes (DOB, mobile, etc.), dynamic top header graphics with automatic text contrast, and HR-mapped principal signature with crisp white contrast box.
  - Back side: Customizable logo size, adjustable header line height and spacing, EIIN/MPO code font sizes, customizable divider bar (solid, double, gradient, dashed, wave) with vertical offset, 2-column academic info sticker, dynamic emergency contact (defaults to institution phone), and QR code with customizable instruction font size.
- `/src/components/idcard/StudentIdCardSettingsPanel.tsx`: A modern, scrollbar-free tabbed configuration panel for real-time live preview adjustments.
- `/src/components/idcard/Format1IdCardPrintView.tsx`: High-resolution print engine with A4 multi-card grid support.

---

## 3. Relational Mapping Rules
1. **Academic Class & Section Mapping**:
   - `student.classId` -> resolves `className` / `classNameBn` from `classes[]`.
   - `student.sectionId` -> resolves `sectionName` / `sectionNameBn` from `sections[]`.
   - `student.groupId` -> resolves `groupName` from `groups[]`.
2. **Principal / Headmaster Signature**:
   - Resolved relationally from `staff[]` where `designationId === 'des_head_teacher'` or `designation === 'Head Teacher'` or `designationBn === 'প্রধান শিক্ষক'`.
   - If found and `signaturePhoto` exists, it takes precedence. Otherwise, it gracefully falls back to `institution.headmasterSignature`.
3. **Emergency Contact**:
   - Uses `settings.emergencyContactNumber` if specified by the user. If left empty, relationally defaults to `institution.mobile`.

---

## 4. ID Card Format-1 Configuration Schema
- **Top Header Graphic Themes**: `'classic_clean'` | `'curved_header'` | `'geometric_header'` | `'ribbon_header'` | `'wave_header'` | `'minimal_header'`.
- **Top Graphic Text Contrast**: If a dark/filled top header graphic is active, the institute name automatically turns `#ffffff` (pure white) with white-tinted address text to guarantee optical readability.
- **Photo Shapes**: `'rounded'` (rounded-md) | `'circle'` (rounded-full) | `'square'` (rounded-none) | `'oval'` | `'hexagon'` (clip-path).
- **Photo Frames**: `'simple'` | `'double'` | `'gold'` | `'accent'` | `'shadow'` | `'none'`.
- **Back Divider Styles**: `'solid'` | `'double'` | `'gradient'` | `'dashed'` | `'wave'`.
- **Signature Box Background**: `'white'` | `'light_tint'` | `'transparent'`.
- **Signature Text Color Mode**: `'auto'` | `'white'` | `'gold'` | `'dark'`.

---

## 5. Development Guidelines for Future Turns & Remixed Apps
- Always inspect `/src/types/index.ts` and `/src/store/useAppStore.ts` before modifying state.
- Keep UI components responsive, clean, accessible, and free of unnecessary scrollbars.
- Always run `npm run typecheck`, `npm run lint`, and `npm test` to verify zero errors before concluding a turn.

---

## 6. Mandatory Automatic Sync & Push Rule (`Biddalok - GitHub Ready`)
Owner standing instruction (approved 2026-12-12):
- **Whenever any feature update, bugfix, security remediation, or documentation edit is completed and verified** (`npm run typecheck`, `npm run lint`, `npm test` pass):
  1. Immediately synchronize all clean project updates into `g:\Vibe Projects\Biddalok\Biddalok - GitHub Ready` using `node scripts/sync-github-ready.cjs "<conventional-commit-message>"`.
  2. **Never** delete or re-initialize `Biddalok - GitHub Ready/.git` and **never** rewrite pushed history on `origin/main` (`https://github.com/AhammadAnsar/Biddalok.git`). Always fast-forward (`git pull --ff-only origin main`) before committing so pushing updates the existing repository cleanly.
  3. **Strictly exclude** `node_modules`, `dist`, `release`, `archive`, `scratch`, `biddalok_media`, `Website Demo with CMS`, `assets`, `metadata.json`, `docs/remediation`, `.env*` (except `.env.example`), and local `*.sqlite`/`*.db`/`*.bdlk`/`*.exe` files.
  4. Attempt non-interactive push (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`) to `origin main`. If local Git Credential Manager has no stored token yet, clearly notify the owner to complete the one-time sign-in or click Push in GitHub Desktop.
