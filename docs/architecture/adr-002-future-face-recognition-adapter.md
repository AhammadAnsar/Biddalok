# ADR-002: Future On-Device Offline Facial Recognition Attendance Adapter

- **Status:** Proposed (Not Implemented in Current Phase)
- **Date:** 2027-01-02
- **Scope:** Future identification adapter for Biddalok Attendance Studio

## 1. Architectural Principle — Identification-Agnostic Attendance Engine
Biddalok's canonical attendance derivation engine (`src/services/attendance/sharedAttendanceRules.cjs` and `electron/attendanceDerivation.cjs`) is strictly **independent of identification methods**. Whether an attendance event originates from ZKTeco biometric terminals (`biometric`), desktop/mobile QR scanners (`qr_camera`, `qr_remote`), USB/Bluetooth HID scanners (`qr_hid`), or a future on-device facial recognition adapter (`face_local`), every adapter emits the same canonical raw punch event (`personType`, `personId`, `punchedAt`, `punchState`, `eventId`, `source`, `attendanceScope`) into the single authoritative database (`SQLite` on Desktop, `IndexedDB` outbox on Offline PWA).

No facial biometric data is collected, stored, or displayed in the current phase.

## 2. Target Architecture for Future Phase
When explicitly approved for a future release, facial recognition will be added solely as a pluggable, **100% on-device, offline-capable adapter** with zero mandatory cloud APIs or recurring per-scan cost:

1. **On-Device Inference Only:**
   - Runs locally (e.g., ONNX Runtime / WebGPU / WASM on desktop or mobile PWA) using quantized face-embedding models bundled locally.
   - Raw video frames are processed transiently in memory and **never** recorded, stored, or transmitted to external servers.
2. **Active & Passive Liveness Detection / Anti-Spoofing:**
   - Requires anti-spoofing checks (passive texture/depth cues + optional micro-motion/blink liveness challenge) before accepting a match, rejecting printed photos, phone-screen replays, and masks.
3. **Encrypted Biometric Templates (No Raw Face Galleries):**
   - Stores only non-reversible mathematical embeddings encrypted at rest via OS-backed key protection (Electron `safeStorage` / OS keychain), strictly scoped per institution and excluded from unencrypted exports.
   - Template deletion must permanently erase all embeddings for a student/staff member upon withdrawal, transfer, or consent withdrawal.
4. **Consent & Privacy Protection for Minors:**
   - Explicit written guardian consent (for minor students) and staff consent must be recorded and auditable before enrolling any face template.
   - Institutions can enable face recognition strictly opt-in per cohort (e.g., staff-only or consented students only).
5. **Human Review Queue & Confidence Thresholds:**
   - Borderline confidence matches (below strict auto-accept threshold, above candidate threshold) route to an operator-assisted human confirmation prompt instead of silently misattributing attendance.
   - Every match logs confidence band and adapter metadata for auditability.
6. **Mandatory Non-Biometric Alternatives:**
   - QR ID cards, USB/Bluetooth HID scanners, and manual office attendance always remain first-class, equal-priority alternatives so no student or staff member is ever penalized for declining biometric enrollment.
