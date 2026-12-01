# Application Screenshots Guide (Privacy-Safe)

To maintain strict student and institutional privacy, **never capture screenshots from a live school database**. All repository screenshots must be generated using **synthetic test data only**.

## Recommended Screenshot Set

Once captured, save optimized PNG files (`1280×800` or `1440×900`, `< 500 KB` each) in this directory and reference them from `README.md` and `README.bn.md`:

1. `01-onboarding-or-login.png` — Onboarding Wizard / Login screen (Bengali/English toggle visible)
2. `02-dashboard.png` — Main Executive Dashboard with synthetic metrics
3. `03-student-directory.png` — Student Directory & Profile Modal (synthetic names & `01700000001` phones)
4. `04-student-id-card.png` — CR-80 Format-1 Student ID Card Studio (Front & Back preview)
5. `05-exam-mark-entry.png` — Examination Mark Entry Grid / Tabulation Sheet
6. `06-hsp-stipend.png` — PMEAT HSP Stipend Application Workspace (synthetic form values)
7. `07-ccam-activities.png` — Co-Curricular Activities Management (DSHE 36 items & event register)

## How to Capture Safely

1. Start the application cleanly in an isolated browser profile or fresh Electron test data directory (`npm run dev` or `npm run electron:dev`).
2. Complete onboarding with a fictional institution name (e.g., `Adarsha Model High School`, EIIN `000000`).
3. Add 3–5 synthetic student records (e.g., `Test Student 01`, mobile `01700000001`, BRN `20110000000000001`).
4. Capture full-window screenshots without OS taskbar clutter or personal browser bookmarks.
5. Inspect every screenshot before committing to confirm zero real personal names, phone numbers, NIDs, or school EIINs appear.
