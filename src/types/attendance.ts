export type AttendanceDeviceVendor = 'zkteco_tcp';

export type AttendanceDeviceConnectionStatus =
  | 'disconnected'
  | 'offline'
  | 'connecting'
  | 'connected'
  | 'syncing'
  | 'reconnecting'
  | 'error';

export type AttendancePersonType = 'student' | 'staff';

export type AttendanceEnrollmentStatus = 'pending' | 'uploaded' | 'enrolled' | 'unknown';

export type AttendanceRawSource =
  | 'biometric_live'
  | 'biometric_sync'
  | 'qr_camera'
  | 'qr_usb'
  | 'qr_remote'
  | 'face_local'
  | 'manual';

export type UnifiedAttendanceStatus =
  | 'present'
  | 'late'
  | 'half_day'
  | 'absent'
  | 'leave'
  | 'holiday'
  | 'unmarked';

export interface AttendanceDeviceCapabilities {
  supportsLiveCapture: boolean;
  supportsLogSync: boolean;
  supportsUserUpload: boolean;
  supportsUserDelete: boolean;
  supportsClockSync: boolean;
  /** null = not yet probed; false = firmware rejected CMD_STARTENROLL (e.g. K50-A Ver 6.60) */
  supportsRemoteEnroll: boolean | null;
  remoteEnrollNote?: string;
}

export interface AttendanceDeviceRecord {
  id: string;
  name: string;
  vendor: AttendanceDeviceVendor;
  host: string;
  port: number;
  /** Never store plaintext commKey in renderer/backup; stored securely in Electron safeStorage */
  hasCommKey: boolean;
  serialNumber?: string;
  model?: string;
  firmware?: string;
  platform?: string;
  macAddress?: string;
  userPacketSize?: number;
  capabilities?: AttendanceDeviceCapabilities;
  status: AttendanceDeviceConnectionStatus;
  clockOffsetSec?: number;
  deviceTimeIso?: string;
  lastConnectedAt?: string;
  lastHealthyAt?: string;
  lastLiveEventAt?: string;
  lastCatchupSyncAt?: string;
  lastSyncAt?: string;
  lastCheckpointTs?: string;
  lastError?: string;
  lastErrorBn?: string;
  totalUsersOnDevice?: number;
  totalFingersOnDevice?: number;
  totalLogsOnDevice?: number;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AttendanceDeviceUserMap {
  id: string;
  deviceId: string;
  personType: AttendancePersonType;
  personId: string;
  deviceUid: number;
  deviceUserId: string;
  displayName: string;
  isDeviceAdmin: boolean;
  enrollmentStatus: AttendanceEnrollmentStatus;
  /** ISO timestamp from which this deviceUserId belongs to this person (prevents reused IDs from claiming older punches) */
  effectiveFrom?: string;
  uploadedAt?: string;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AttendanceRawEvent {
  id: string;
  /** Composite idempotency key: `${deviceId}|${deviceUserId}|${punchedAt}|${punchState}` */
  idempotencyKey: string;
  deviceId: string;
  deviceSerial?: string;
  deviceUserId: string;
  personType: AttendancePersonType | 'unknown';
  personId?: string;
  /** Local institution date YYYY-MM-DD */
  date: string;
  /** ISO timestamp from device (clock-aware) */
  punchedAt: string;
  /** 0 = IN / default, 1 = OUT, 2 = Break Out, 3 = Break In, 4 = OT In, 5 = OT Out */
  punchState: number;
  verifyMode: number;
  source: AttendanceRawSource;
  hostReceivedAt: string;
  clockOffsetSec?: number;
  isIgnoredDuplicate?: boolean;
  /** Optional scanner/mobile provenance metadata */
  eventId?: string;
  scannerId?: string;
  operatorId?: string;
  sessionId?: string;
  attendanceScope?: 'gate' | 'class' | 'staff_inout';
  createdAt: string;
}

export interface AttendanceShiftRule {
  id: string;
  name: string;
  nameBn: string;
  targetType: 'student' | 'staff' | 'all';
  /** HH:mm 24-hour format */
  startTime: string;
  /** HH:mm 24-hour format */
  endTime: string;
  /** Minutes after startTime before marked late */
  graceMinutes: number;
  /** Minutes before endTime considered early departure */
  earlyLeaveMinutes: number;
  /** Ignore repeated punches within this window (minutes) so single/duplicate punches are never treated as OUT */
  duplicatePunchWindowMinutes: number;
  /** Minimum elapsed minutes after IN before a subsequent default (punchState=0) punch can qualify as OUT */
  minOutGapMinutes: number;
  /** HH:mm — do not auto-mark unmarked records absent before this time */
  closingTime: string;
  /** Honor explicit punchState=1 as OUT; when punchState=0, derive first=IN and last=OUT only after minOutGapMinutes */
  allowFirstLastDerivation: boolean;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AttendanceCorrectionLog {
  id: string;
  personType: AttendancePersonType;
  personId: string;
  personName?: string;
  date: string;
  previousStatus?: string;
  newStatus: string;
  previousInTime?: string;
  newInTime?: string;
  previousOutTime?: string;
  newOutTime?: string;
  reason: string;
  actorId: string;
  actorName: string;
  createdAt: string;
}

export interface AttendanceStudioSettings {
  /** 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat. Configurable, never hardcoded to a single locale */
  weeklyHolidays: number[];
  defaultStudentShiftId?: string;
  defaultStaffShiftId?: string;
  autoMarkAbsentAfterClosing: boolean;
  /** Optional institution-configured stipend attendance threshold (%) — null means not configured */
  stipendMinAttendancePct: number | null;
  /** Guardian SMS Outbox settings — strictly OFF by default */
  smsEnabled: boolean;
  smsTriggerOnIn: boolean;
  smsTriggerOnOut: boolean;
  smsTriggerOnAbsent: boolean;
  smsProviderType: 'disabled' | 'webhook_http' | 'test_stub';
  smsEndpointUrl?: string;
  smsSenderId?: string;
  hasSmsApiKey?: boolean;
  smsTemplateInBn: string;
  smsTemplateOutBn: string;
  smsTemplateAbsentBn: string;
  smsMaxRetries: number;
  updatedAt?: string;
}

export interface DerivedDailyAttendance {
  status: UnifiedAttendanceStatus;
  inTime: string;
  outTime: string;
  isLate: boolean;
  lateMinutes: number;
  isEarlyLeave: boolean;
  earlyLeaveMinutes: number;
  missingIn: boolean;
  missingOut: boolean;
  leaveConflict: boolean;
  workedMinutes: number | null;
  rawEventCount: number;
  validPunchCount: number;
  ignoredDuplicateCount: number;
}

export interface DeviceConnectionTestResult {
  ok: boolean;
  host: string;
  port: number;
  connectMs?: number;
  serialNumber?: string;
  model?: string;
  firmware?: string;
  platform?: string;
  macAddress?: string;
  userPacketSize?: number;
  deviceTimeIso?: string;
  clockOffsetSec?: number;
  totalUsersOnDevice?: number;
  totalFingersOnDevice?: number;
  totalLogsOnDevice?: number;
  error?: string;
}

export interface DeviceUserSummary {
  uid: number;
  userId: string;
  name: string;
  privilege: number;
  isAdmin: boolean;
  card: number;
}

export interface DeviceEnrollResult {
  supported: boolean;
  enrolled: boolean;
  guidedOnDevice: boolean;
  fingersBefore?: number;
  fingersAfter?: number;
  statusCode?: number;
  message: string;
  messageBn: string;
}

export interface DeviceSyncBatchResult {
  ok: boolean;
  deviceId: string;
  totalOnDevice: number;
  fetchedCount: number;
  newEventsCount: number;
  duplicateEventsCount: number;
  unknownUserEventsCount: number;
  checkpointTs?: string;
  durationMs: number;
  error?: string;
}

export type AttendanceScopeMode = 'gate' | 'class' | 'staff_inout';
export type MobileScannerOperationalMode = 'standalone' | 'connected';
export type MobileScannerSessionStatus = 'pending_approval' | 'approved' | 'disconnected' | 'revoked';

export interface MobileScannerSessionRecord {
  scannerId: string;
  sessionId: string;
  deviceName: string;
  userAgent?: string;
  operatorId?: string;
  operatorName?: string;
  status: MobileScannerSessionStatus;
  allowedPersonTypes: AttendancePersonType[];
  allowedClassIds?: string[];
  allowedScopes: AttendanceScopeMode[];
  connectedAt: string;
  lastActivityAt: string;
  successfulScans: number;
  duplicateScans: number;
  rejectedScans: number;
  pendingCount: number;
  expiresAt: string;
}

export interface MobilePairingOffer {
  pairingToken: string;
  hostUrl: string;
  scannerUrl: string;
  institutionName: string;
  institutionKey: string;
  expiresAt: string;
  port: number;
  isHttps: boolean;
  localAddresses: string[];
}

export interface MobileQueuedScan {
  eventId: string;
  /** Optional for face_1toN mode (never fabricate fake QR payloads) */
  qrPayload?: string;
  identificationMethod?: 'qr' | 'face_1to1' | 'face_1toN';
  personType?: AttendancePersonType;
  personId?: string;
  templateVersion?: string;
  matchScore?: number;
  livenessScore?: number;
  humanReviewed?: boolean;
  scanMode: 'auto' | 'in' | 'out';
  personFilter: 'auto' | 'student' | 'staff';
  attendanceScope: AttendanceScopeMode;
  classId?: string;
  scannedAt: string;
  retryCount: number;
  lastError?: string;
}

export interface MobileVerifiedIdentity {
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  nameBn?: string;
  code: string;
  photo?: string;
  className?: string;
  sectionName?: string;
  designation?: string;
}

export interface MobileScanAck {
  ok: boolean;
  eventId: string;
  committed: boolean;
  duplicate?: boolean;
  reason?: string;
  message?: string;
  identity?: MobileVerifiedIdentity;
  recordedAt?: string;
}

// ==========================================
// On-Device Face Recognition Attendance Types
// ==========================================
export type FaceRecognitionMode = 'qr_only' | 'qr_plus_face' | 'face_only';

export type FaceConsentType = 'staff_self' | 'guardian_minor' | 'student_adult';

export interface FaceRecognitionSettings {
  /** Strictly OFF by default; must be explicitly activated by an institution administrator */
  enabled: boolean;
  /** Supervised staff pilot gate (default true once enabled) */
  staffPilotEnabled: boolean;
  /** 1:N Face-Only mode — strictly OFF by default until empirical validation criteria are met */
  faceOnly1NEnabled: boolean;
  /** Opt-in student biometric enrollment (requires explicit guardian consent for minors) */
  studentOptInEnabled: boolean;
  /** Calibrated cosine similarity threshold for SFace 128-D normalized embeddings (default 0.42) */
  matchThreshold: number;
  /** Minimum cosine margin between top-1 and top-2 candidates to reject ambiguous matches (default 0.06) */
  marginThreshold: number;
  /** Minimum multi-signal liveness/PAD score [0..1] (default 0.55) */
  minLivenessScore: number;
  /** Minimum frame quality score [0..1] (default 0.50) */
  minQualityScore: number;
  /** Matches in [matchThreshold, requireHumanReviewBelow) require explicit human confirmation */
  requireHumanReviewBelow: number;
  modelBundleVersion: string;
  templateVersion: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface FaceTemplateRecord {
  id: string;
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  /** AES-256-GCM encrypted base64 payload of normalized float32 embedding vectors (zero raw images) */
  encryptedPayload: string;
  /** Random 96-bit base64 IV */
  iv: string;
  keyVersion: string;
  modelId: string;
  templateVersion: string;
  embeddingCount: number;
  qualityScore: number;
  livenessScore: number;
  consentRef: string;
  consentType: FaceConsentType;
  consentGivenBy: string;
  consentRecordedAt: string;
  status: 'active' | 'revoked';
  enrolledBy: string;
  enrolledAt: string;
  revokedAt?: string;
  revokedReason?: string;
  updatedAt: string;
}

export interface FaceConsentAuditLog {
  id: string;
  institutionId: string;
  personType: AttendancePersonType;
  personId: string;
  action:
    | 'consent_granted'
    | 'enrolled'
    | 're_enrolled'
    | 'revoked'
    | 'consent_withdrawn'
    | 'deleted'
    | 'human_review_approved'
    | 'human_review_rejected';
  actorId: string;
  actorName: string;
  consentRef?: string;
  details?: string;
  timestamp: string;
}

export interface ProvisionedFaceTemplateEntry {
  personType: AttendancePersonType;
  personId: string;
  templateVersion: string;
  modelId: string;
  /** Encrypted at rest on mobile IndexedDB with device-local AES-256-GCM key */
  encryptedVectors?: string;
  iv?: string;
  /** Transported inside authorized HTTPS bootstrap only for authorized device scope */
  vectors?: number[][];
  updatedAt: string;
}


