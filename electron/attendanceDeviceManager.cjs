/**
 * Hardened Electron Main-Process Attendance Device Manager
 * - Persistent per-device Supervisor (survives failed retries, independent of renderer/UI)
 * - FIFO serialized command queue per device (prevents concurrent sessions & socket races)
 * - Monotonic epoch counter (drops stale socket callbacks)
 * - Keepalive health probe (detects silent LAN/router drops) + exponential backoff reconnect
 * - Atomic SQLite ingestion + daily derivation + durable SMS intent via attendanceDerivation.cjs
 * - Separate lastLiveEventAt vs lastCatchupSyncAt with 48h overlap & rollover full-rescan
 * - OS-backed safeStorage (Windows DPAPI) ONLY — no insecure path-derived encryption fallback
 * - Exact (UID AND userId) delete/enroll guards, intra-batch collision rejection, admin protection
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { ipcMain, app, safeStorage } = require('electron');
const { getDbInstance, validateSender, validateSession } = require('./database.cjs');
const { ZKTecoTcpAdapter } = require('./zktecoAdapter.cjs');
const {
  persistAndDeriveBatchSqlite,
  reconcileMissingDailyAttendanceSqlite,
  reconcileUnmappedEventsForUser,
} = require('./attendanceDerivation.cjs');

const ADAPTER_REGISTRY = new Map();
ADAPTER_REGISTRY.set('zkteco_tcp', ZKTecoTcpAdapter);

const supervisors = new Map(); // deviceId -> DeviceSupervisor
let boundMainWindow = null;
let initialized = false;

const KEEPALIVE_INTERVAL_MS = 15_000;
const KEEPALIVE_TIMEOUT_MS = 5_000;
const OVERLAP_WINDOW_MS = 48 * 60 * 60 * 1000; // 48-hour catch-up overlap to recover older missed logs

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`ETIMEDOUT: ${label || 'Operation timed out'}`)), ms);
    }),
  ]);
}

function registerVendorAdapter(vendorKey, AdapterClass) {
  ADAPTER_REGISTRY.set(vendorKey, AdapterClass);
}

function getAdapterClass(vendor) {
  const cls = ADAPTER_REGISTRY.get(vendor || 'zkteco_tcp');
  if (!cls) {
    throw createActionableError(
      'UNSUPPORTED_VENDOR',
      `Device vendor "${vendor}" is not supported/verified yet.`,
      `"${vendor}" ডিভাইস অ্যাডাপ্টার এখনো যাচাইকৃত/সমর্থিত নয়।`
    );
  }
  return cls;
}

function createActionableError(code, message, messageBn) {
  const err = new Error(message);
  err.code = code;
  err.messageBn = messageBn || message;
  return err;
}

function formatActionableError(err) {
  const raw = String(err?.message || err || 'Unknown error');
  if (err?.messageBn) {
    return { code: err.code || 'DEVICE_ERROR', message: raw, messageBn: err.messageBn };
  }
  if (/ECONNREFUSED/i.test(raw)) {
    return {
      code: 'CONN_REFUSED',
      message: 'Terminal refused connection. Verify IP, port 4370, and that the device is powered on.',
      messageBn: 'টার্মিনাল সংযোগ প্রত্যাখ্যান করেছে। ডিভাইসের IP, পোর্ট ৪৩৭০ এবং পাওয়ার চালু আছে কিনা যাচাই করুন।',
    };
  }
  if (/ETIMEDOUT|timeout|timed out/i.test(raw)) {
    return {
      code: 'TIMEOUT',
      message: 'Terminal did not respond. Check LAN cable, router, and IP address.',
      messageBn: 'টার্মিনাল থেকে সাড়া পাওয়া যায়নি। LAN ক্যাবল, রাউটার এবং IP ঠিকানা পরীক্ষা করুন।',
    };
  }
  if (/EHOSTUNREACH|ENETUNREACH/i.test(raw)) {
    return {
      code: 'HOST_UNREACHABLE',
      message: 'Network cannot reach the terminal. Ensure PC and terminal are on the same LAN.',
      messageBn: 'নেটওয়ার্ক থেকে টার্মিনালে পৌঁছানো যাচ্ছে না। কম্পিউটার ও ডিভাইস একই LAN-এ আছে কিনা দেখুন।',
    };
  }
  if (/Authentication failed|Comm Key/i.test(raw)) {
    return {
      code: 'AUTH_FAILED',
      message: 'Communication Key (Comm Key) rejected by terminal. Re-enter the correct Comm Key.',
      messageBn: 'টার্মিনাল কমিউনিকেশন কী (Comm Key) গ্রহণ করেনি। সঠিক Comm Key প্রদান করুন।',
    };
  }
  return { code: 'DEVICE_ERROR', message: raw, messageBn: raw };
}

// ============================================================================
// OS-Backed Secure Credential Vault (Windows DPAPI via Electron safeStorage)
// NO insecure path-derived fallback!
// ============================================================================
function getSecretsPath() {
  return path.join(app.getPath('userData'), 'attendance-secrets.dpapi.json');
}

function assertOsSecureStorage() {
  if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) {
    throw createActionableError(
      'SECURE_STORAGE_UNAVAILABLE',
      'OS-backed secure credential storage (Windows DPAPI) is unavailable. Cannot store device Comm Key insecurely.',
      'অপারেটিং সিস্টেম নিরাপদ ক্রেডেনশিয়াল স্টোরেজ (DPAPI) অনুপলব্ধ। অনিরাপদভাবে Comm Key সংরক্ষণ করা যাবে না।'
    );
  }
}

function readSecretsMap() {
  try {
    const p = getSecretsPath();
    if (!fs.existsSync(p)) return {};
    return JSON.parse(fs.readFileSync(p, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeSecretsMap(map) {
  const p = getSecretsPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(map, null, 2), 'utf8');
}

function saveDeviceCommKey(deviceId, commKey) {
  const map = readSecretsMap();
  const key = `device_commkey:${deviceId}`;
  const trimmed = String(commKey ?? '').trim();
  if (!trimmed || trimmed === '0') {
    delete map[key];
    writeSecretsMap(map);
    return false;
  }
  assertOsSecureStorage();
  map[key] = `dpapi:${safeStorage.encryptString(trimmed).toString('base64')}`;
  writeSecretsMap(map);
  return true;
}

function loadDeviceCommKey(deviceId) {
  const map = readSecretsMap();
  const raw = map[`device_commkey:${deviceId}`];
  if (!raw || typeof raw !== 'string') return 0;
  if (!raw.startsWith('dpapi:')) return 0;
  assertOsSecureStorage();
  try {
    const dec = safeStorage.decryptString(Buffer.from(raw.slice(6), 'base64'));
    return Number(dec) || 0;
  } catch {
    // Key restored on a different Windows user/PC -> require explicit reconfiguration
    return 0;
  }
}

function deleteDeviceCommKey(deviceId) {
  const map = readSecretsMap();
  delete map[`device_commkey:${deviceId}`];
  writeSecretsMap(map);
}

// ============================================================================
// Database & Auth Helpers
// ============================================================================
function emitToRenderer(channel, payload) {
  try {
    if (boundMainWindow && !boundMainWindow.isDestroyed() && boundMainWindow.webContents) {
      boundMainWindow.webContents.send(channel, payload);
    }
  } catch {}
}

function requireAdminAuth(event, token) {
  validateSender(event);
  const user = validateSession(token);
  if (!user) throw createActionableError('UNAUTHORIZED', 'Valid session required.', 'বৈধ লগইন সেশন প্রয়োজন।');
  if (user.role !== 'super_admin' && user.role !== 'admin') {
    throw createActionableError(
      'FORBIDDEN',
      'Administrator permission required for biometric device operations.',
      'বায়োমেট্রিক ডিভাইস পরিচালনার জন্য অ্যাডমিন অনুমতি প্রয়োজন।'
    );
  }
  return user;
}

function requireAuthenticated(event, token) {
  validateSender(event);
  const user = validateSession(token);
  if (!user || user.role === 'student') {
    throw createActionableError('UNAUTHORIZED', 'Staff/Teacher/Admin session required.', 'অনুমোদিত সেশন প্রয়োজন।');
  }
  return user;
}

function getDeviceRow(deviceId) {
  const db = getDbInstance();
  if (!db) throw new Error('Database not initialized.');
  const row = db.prepare('SELECT rawJson FROM attendanceDevices WHERE id = ?').get(deviceId);
  if (!row) throw createActionableError('NOT_FOUND', `Attendance device not found: ${deviceId}`, 'ডিভাইসটি পাওয়া যায়নি।');
  return JSON.parse(row.rawJson);
}

function updateDeviceInDb(deviceId, patch) {
  const db = getDbInstance();
  if (!db) return null;
  const row = db.prepare('SELECT rawJson FROM attendanceDevices WHERE id = ?').get(deviceId);
  if (!row) return null;
  const current = JSON.parse(row.rawJson);
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  db.prepare(`
    UPDATE attendanceDevices
    SET status = ?, serialNumber = ?, model = ?, firmware = ?, platform = ?, macAddress = ?,
        lastSyncAt = ?, lastCheckpointTs = ?, updatedAt = ?, rawJson = ?
    WHERE id = ?
  `).run(
    next.status || 'disconnected',
    next.serialNumber || null,
    next.model || null,
    next.firmware || null,
    next.platform || null,
    next.macAddress || null,
    next.lastSyncAt || null,
    next.lastCheckpointTs || null,
    next.updatedAt,
    JSON.stringify(next),
    deviceId
  );
  emitToRenderer('attendance:device-status', { deviceId, device: next });
  return next;
}

// ============================================================================
// Persistent Per-Device Supervisor (Survives Retries, Serializes Commands)
// ============================================================================
class DeviceSupervisor {
  constructor(deviceId, deps = {}) {
    this.deviceId = deviceId;
    this.adapter = null;
    this.epoch = 0;
    this.retryCount = 0;
    this.manualDisconnect = false;
    this.reconnectTimer = null;
    this.keepaliveTimer = null;
    this.state = 'disconnected';
    this._queue = Promise.resolve();
    this._queueAls = new AsyncLocalStorage();
    this._activeConnectPromise = null;
    this._needsCatchupRecovery = false;
    this._lastKnownLogCount = null;
    this._lastSuccessfulCatchupMs = 0;
    this._deps = {
      getDeviceRow: deps.getDeviceRow || getDeviceRow,
      updateDeviceInDb: deps.updateDeviceInDb || updateDeviceInDb,
      getAdapterClass: deps.getAdapterClass || getAdapterClass,
      loadDeviceCommKey: deps.loadDeviceCommKey || loadDeviceCommKey,
      syncDeviceLogs: deps.syncDeviceLogs || syncDeviceLogsInternal,
      persistLiveEvent:
        deps.persistLiveEvent ||
        ((updatedDevice, ev) => {
          const db = getDbInstance();
          if (!db) return { newEvents: [], notifications: [] };
          return persistAndDeriveBatchSqlite(db, updatedDevice, [ev], 'biometric_live', {
            isHistoricalSync: false,
          });
        }),
      emitToRenderer: deps.emitToRenderer || emitToRenderer,
      keepaliveIntervalMs: deps.keepaliveIntervalMs ?? KEEPALIVE_INTERVAL_MS,
      keepaliveTimeoutMs: deps.keepaliveTimeoutMs ?? KEEPALIVE_TIMEOUT_MS,
      periodicRecoveryIntervalMs: deps.periodicRecoveryIntervalMs ?? 5 * 60_000,
      backoffBaseMs: deps.backoffBaseMs ?? 3000,
      backoffMaxMs: deps.backoffMaxMs ?? 60_000,
    };
  }

  enqueue(fn) {
    if (this._queueAls.getStore() === this.deviceId) {
      throw new Error(
        `[DeviceSupervisor] Re-entrant enqueue detected for device ${this.deviceId}. Never await enqueue() from inside a queued task.`
      );
    }
    const wrapped = () => this._queueAls.run(this.deviceId, fn);
    const run = this._queue.then(wrapped, wrapped);
    this._queue = run.catch(() => {});
    return run;
  }

  _clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  async _teardownSocket() {
    this._clearTimers();
    this.epoch++;
    const old = this.adapter;
    this.adapter = null;
    if (old) {
      try {
        await old.disconnect();
      } catch {}
    }
  }

  async startLive(options = {}) {
    this.manualDisconnect = false;
    if (options.resetRetry) this.retryCount = 0;
    // Join an in-flight connect/reconnect attempt rather than racing it!
    if (this._activeConnectPromise) {
      return this._activeConnectPromise;
    }
    // Cancel any sleeping backoff timer so manual retry connects immediately without racing
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const syncCatchUp = options.syncCatchUp !== false;
    const promise = this.enqueue(() => this._connectLiveInternal({ syncCatchUp }));
    this._activeConnectPromise = promise;
    promise.finally(() => {
      if (this._activeConnectPromise === promise) {
        this._activeConnectPromise = null;
      }
    }).catch(() => {});
    return promise;
  }

  async stopManual() {
    this.manualDisconnect = true;
    this.retryCount = 0;
    this._clearTimers();
    return this.enqueue(async () => {
      await this._teardownSocket();
      this.state = 'disconnected';
      this._deps.updateDeviceInDb(this.deviceId, { status: 'disconnected', lastError: '', lastErrorBn: '' });
    });
  }

  async _connectLiveInternal(options = {}) {
    if (this.manualDisconnect) return null;
    const syncCatchUp = options.syncCatchUp !== false;
    await this._teardownSocket();

    const myEpoch = this.epoch;
    let device;
    try {
      device = this._deps.getDeviceRow(this.deviceId);
    } catch {
      return null; // Device deleted
    }

    const AdapterClass = this._deps.getAdapterClass(device.vendor);
    const commKey = this._deps.loadDeviceCommKey(this.deviceId);
    const adapter = new AdapterClass({
      host: device.host,
      port: device.port || 4370,
      commKey,
      timeoutMs: 8000,
    });

    this.state = 'connecting';
    this._deps.updateDeviceInDb(this.deviceId, { status: 'connecting', lastError: '', lastErrorBn: '' });

    try {
      await adapter.connect();
      const info = await adapter.getDeviceInfo();

      // Identity validation: if device already has a recorded serialNumber, verify match
      if (device.serialNumber && info.serialNumber && device.serialNumber !== info.serialNumber) {
        await adapter.disconnect().catch(() => {});
        throw createActionableError(
          'SERIAL_MISMATCH',
          `Device serial mismatch at ${device.host}: expected ${device.serialNumber}, found ${info.serialNumber}.`,
          `${device.host} ঠিকানায় ভিন্ন ডিভাইস পাওয়া গেছে (প্রত্যাশিত: ${device.serialNumber}, প্রাপ্ত: ${info.serialNumber})।`
        );
      }

      if (myEpoch !== this.epoch || this.manualDisconnect) {
        await adapter.disconnect().catch(() => {});
        return null;
      }

      this.adapter = adapter;
      this.retryCount = 0;
      this.state = 'connected';
      const nowIso = new Date().toISOString();

      const updated =
        this._deps.updateDeviceInDb(this.deviceId, {
          status: 'connected',
          serialNumber: info.serialNumber || device.serialNumber,
          model: info.model || device.model,
          firmware: info.firmware || device.firmware,
          platform: info.platform || device.platform,
          macAddress: info.macAddress || device.macAddress,
          userPacketSize: info.userPacketSize,
          deviceTimeIso: info.deviceTimeIso,
          clockOffsetSec: info.clockOffsetSec,
          totalUsersOnDevice: info.totalUsersOnDevice,
          totalFingersOnDevice: info.totalFingersOnDevice,
          totalLogsOnDevice: info.totalLogsOnDevice,
          lastConnectedAt: nowIso,
          lastHealthyAt: nowIso,
          lastError: '',
          lastErrorBn: '',
        }) || device;

      if (typeof info.totalLogsOnDevice === 'number') {
        this._lastKnownLogCount = info.totalLogsOnDevice;
      }

      // Automatic missed-log catch-up on startup, every reconnect, every interrupted temporary op,
      // or whenever a prior sync/persistence failure set _needsCatchupRecovery.
      if (syncCatchUp || this._needsCatchupRecovery) {
        this.state = 'syncing';
        this._deps.updateDeviceInDb(this.deviceId, { status: 'syncing' });
        try {
          const syncRes = await this._deps.syncDeviceLogs(adapter, updated);
          this._needsCatchupRecovery = false;
          this._lastSuccessfulCatchupMs = Date.now();
          if (syncRes && typeof syncRes.totalOnDevice === 'number') {
            this._lastKnownLogCount = syncRes.totalOnDevice;
          }
        } catch (syncErr) {
          this._needsCatchupRecovery = true;
          console.warn(`[DeviceSupervisor] Post-connect catch-up sync failed (will retry on keepalive) (${this.deviceId}):`, syncErr?.message);
        }
        if (myEpoch !== this.epoch || this.manualDisconnect) {
          await adapter.disconnect().catch(() => {});
          return null;
        }
        this.state = 'connected';
        this._deps.updateDeviceInDb(this.deviceId, {
          status: 'connected',
          lastHealthyAt: new Date().toISOString(),
        });
      }

      await adapter.startLiveCapture(
        (ev) => {
          if (myEpoch !== this.epoch || this.manualDisconnect) return;
          try {
            const res = this._deps.persistLiveEvent(updated, ev);
            const eventNow = new Date().toISOString();
            if (typeof this._lastKnownLogCount === 'number' && res && res.newEvents && res.newEvents.length > 0) {
              this._lastKnownLogCount += res.newEvents.length;
            }
            // CRITICAL: Advance lastLiveEventAt ONLY — NEVER advance lastCatchupSyncAt from live events!
            this._deps.updateDeviceInDb(this.deviceId, {
              lastLiveEventAt: eventNow,
              lastHealthyAt: eventNow,
            });
            if (res && res.newEvents && res.newEvents.length > 0) {
              this._deps.emitToRenderer('attendance:live-event', {
                deviceId: this.deviceId,
                events: res.newEvents,
                notifications: res.notifications || [],
                isCatchUp: false,
                derivedInMain: true,
              });
            }
          } catch (err) {
            // Mark for automatic catch-up recovery on next keepalive tick so punch is never lost!
            this._needsCatchupRecovery = true;
            console.error('[DeviceSupervisor] Atomic live persist/derive error (queued for catch-up recovery):', err);
          }
        },
        (closeErr) => {
          if (myEpoch !== this.epoch || this.manualDisconnect) return;
          this._handleConnectionLost(closeErr);
        }
      );

      // Start responsive keepalive health probe & punch-loss recovery check in a fresh async context
      this._queueAls.exit(() => {
        this.keepaliveTimer = setInterval(() => {
          if (myEpoch !== this.epoch || this.manualDisconnect || !this.adapter) return;
          this.enqueue(async () => {
            if (myEpoch !== this.epoch || this.manualDisconnect || !this.adapter) return;
            try {
              const sizes = await withTimeout(
                this.adapter.readSizes(),
                this._deps.keepaliveTimeoutMs,
                'Terminal heartbeat timeout'
              );
              this._deps.updateDeviceInDb(this.deviceId, {
                status: 'connected',
                lastHealthyAt: new Date().toISOString(),
                totalUsersOnDevice: sizes.users,
                totalFingersOnDevice: sizes.fingers,
                totalLogsOnDevice: sizes.records,
              });

              const logCountChanged =
                typeof this._lastKnownLogCount === 'number' &&
                typeof sizes.records === 'number' &&
                sizes.records !== this._lastKnownLogCount;
              const periodicDue =
                this._deps.periodicRecoveryIntervalMs > 0 &&
                Date.now() - this._lastSuccessfulCatchupMs >= this._deps.periodicRecoveryIntervalMs;

              // Close any punch-loss gap (missed during sync->live handoff, failed live persist, or periodic safety net)
              if (this._needsCatchupRecovery || logCountChanged || periodicDue) {
                try {
                  await this._connectLiveInternal({ syncCatchUp: true });
                } catch {
                  // _connectLiveInternal already scheduled backoff retry
                }
              }
            } catch (probeErr) {
              if (myEpoch === this.epoch && !this.manualDisconnect) {
                this._handleConnectionLost(probeErr);
              }
            }
          });
        }, this._deps.keepaliveIntervalMs);
      });

      return updated;
    } catch (err) {
      await adapter.disconnect().catch(() => {});
      this._needsCatchupRecovery = true;
      const fmtErr = formatActionableError(err);
      const isNetworkOffline =
        fmtErr.code === 'TIMEOUT' || fmtErr.code === 'HOST_UNREACHABLE' || fmtErr.code === 'CONN_REFUSED';
      this.state = isNetworkOffline ? 'offline' : 'error';
      this._deps.updateDeviceInDb(this.deviceId, {
        status: this.state,
        lastError: fmtErr.message,
        lastErrorBn: fmtErr.messageBn,
      });
      if (!this.manualDisconnect && fmtErr.code !== 'SERIAL_MISMATCH' && fmtErr.code !== 'AUTH_FAILED') {
        this._scheduleReconnect(fmtErr);
      }
      throw err;
    }
  }

  _handleConnectionLost(err) {
    if (this.manualDisconnect) return;
    this._needsCatchupRecovery = true;
    this._clearTimers();
    this.epoch++;
    const old = this.adapter;
    this.adapter = null;
    if (old) old.disconnect().catch(() => {});
    const fmtErr = formatActionableError(err || new Error('Connection lost'));
    this._scheduleReconnect(fmtErr);
  }

  _scheduleReconnect(fmtErr) {
    if (this.manualDisconnect) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.retryCount += 1;
    const delayMs = Math.min(
      this._deps.backoffMaxMs,
      this._deps.backoffBaseMs * Math.pow(2, Math.min(this.retryCount - 1, 5))
    );
    const delaySec = Math.max(1, Math.round(delayMs / 1000));
    this.state = 'reconnecting';

    this._deps.updateDeviceInDb(this.deviceId, {
      status: 'reconnecting',
      lastError: `${fmtErr.message} Retrying in ${delaySec}s (attempt ${this.retryCount})...`,
      lastErrorBn: `${fmtErr.messageBn} ${delaySec} সেকেন্ড পর পুনরায় চেষ্টা করা হবে (চেষ্টা ${this.retryCount})...`,
    });

    // Schedule reconnect timer in a fresh async context detached from the failing queued task
    this._queueAls.exit(() => {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.manualDisconnect) return;
        // Enqueue reconnect ONCE; _connectLiveInternal runs catch-up directly on the connected adapter
        // without ever re-entering enqueue() (zero deadlock!)
        this.enqueue(async () => {
          if (this.manualDisconnect) return;
          try {
            await this._connectLiveInternal({ syncCatchUp: true });
          } catch {
            // _connectLiveInternal already scheduled the next retry with exponential backoff
          }
        });
      }, delayMs);
    });
  }

  /**
   * Executes a transient hardware command (user upload/delete, log sync, clock sync, enroll)
   * strictly serialized inside this device's supervisor queue, cleanly pausing and restoring live capture
   * with automatic idempotent post-op catch-up so punches occurring during the op are never lost.
   */
  async runSerializedOp(fn, options = {}) {
    return this.enqueue(async () => {
      const wasConnectedOrReconnecting =
        !this.manualDisconnect && (this.state === 'connected' || this.state === 'reconnecting');
      const device = this._deps.getDeviceRow(this.deviceId);
      await this._teardownSocket();

      const AdapterClass = this._deps.getAdapterClass(device.vendor);
      const commKey = this._deps.loadDeviceCommKey(this.deviceId);
      const adapter = new AdapterClass({
        host: device.host,
        port: device.port || 4370,
        commKey,
        timeoutMs: 10_000,
      });

      try {
        await adapter.connect();
        return await fn(adapter, device);
      } finally {
        await adapter.disconnect().catch(() => {});
        if (wasConnectedOrReconnecting && !this.manualDisconnect) {
          // Run automatic idempotent catch-up after every interrupted session (unless op itself just synced logs)
          const needCatchUp = !options.skipPostOpCatchUp || this._needsCatchupRecovery;
          await this._connectLiveInternal({ syncCatchUp: needCatchUp }).catch(() => {});
        }
      }
    });
  }
}

function getOrCreateSupervisor(deviceId) {
  let sup = supervisors.get(deviceId);
  if (!sup) {
    sup = new DeviceSupervisor(deviceId);
    supervisors.set(deviceId, sup);
  }
  return sup;
}

// ============================================================================
// Catch-Up Sync Logic (Overlap Window + Rollover Detection, NEVER Clears Logs)
// ============================================================================
async function syncDeviceLogsInternal(adapter, device) {
  const t0 = Date.now();
  const db = getDbInstance();
  if (!db) throw new Error('Database not initialized.');

  const logs = await adapter.getAttendanceLogs();
  const info = await adapter.getDeviceInfo();

  // Detect log rollover or clock drift -> force full read-only scan with idempotency dedup
  const rolloverDetected =
    typeof device.totalLogsOnDevice === 'number' && info.totalLogsOnDevice < device.totalLogsOnDevice;
  const clockDriftDetected = Math.abs(info.clockOffsetSec || 0) > 120;

  let candidateLogs = logs;
  if (device.lastCatchupSyncAt && !rolloverDetected && !clockDriftDetected) {
    const overlapFloor = new Date(new Date(device.lastCatchupSyncAt).getTime() - OVERLAP_WINDOW_MS)
      .toISOString()
      .slice(0, 19);
    candidateLogs = logs.filter((l) => l.punchedAt >= overlapFloor);
  }

  const persisted = persistAndDeriveBatchSqlite(
    db,
    { ...device, serialNumber: info.serialNumber || device.serialNumber, clockOffsetSec: info.clockOffsetSec },
    candidateLogs,
    'biometric_sync',
    { isHistoricalSync: true }
  );

  const nowIso = new Date().toISOString();
  updateDeviceInDb(device.id, {
    serialNumber: info.serialNumber || device.serialNumber,
    model: info.model || device.model,
    firmware: info.firmware || device.firmware,
    totalUsersOnDevice: info.totalUsersOnDevice,
    totalFingersOnDevice: info.totalFingersOnDevice,
    totalLogsOnDevice: info.totalLogsOnDevice,
    deviceTimeIso: info.deviceTimeIso,
    clockOffsetSec: info.clockOffsetSec,
    lastHealthyAt: nowIso,
    lastSyncAt: nowIso,
    lastCatchupSyncAt: nowIso,
    lastCheckpointTs: persisted.maxPunchedAt || device.lastCheckpointTs,
  });

  if (persisted.newEvents.length > 0) {
    emitToRenderer('attendance:live-event', {
      deviceId: device.id,
      events: persisted.newEvents,
      isCatchUp: true,
      derivedInMain: true,
    });
  }

  return {
    ok: true,
    deviceId: device.id,
    totalOnDevice: logs.length,
    fetchedCount: candidateLogs.length,
    newEventsCount: persisted.newEvents.length,
    duplicateEventsCount: persisted.duplicateCount,
    unknownUserEventsCount: persisted.unknownUserCount,
    derivedCount: persisted.derivedCount,
    checkpointTs: persisted.maxPunchedAt || device.lastCheckpointTs,
    durationMs: Date.now() - t0,
  };
}

// ============================================================================
// Startup Reset & Background Auto-Supervision
// ============================================================================
function startBackgroundSupervisors(customDb) {
  const db = customDb || getDbInstance();
  if (!db) return { resetCount: 0, reconciledCount: 0, startedCount: 0 };
  let resetCount = 0;
  let reconciledCount = 0;
  let startedCount = 0;
  try {
    // 1. Heal any existing raw events missing daily attendance (e.g. from earlier builds) with ZERO historical SMS
    try {
      const rec = reconcileMissingDailyAttendanceSqlite(db);
      reconciledCount = rec.reconciledCount || 0;
    } catch (recErr) {
      console.warn('[AttendanceDeviceManager] Startup missing-daily reconciliation note:', recErr?.message);
    }

    // 2. Clear any stale 'connected'/'connecting'/'reconnecting' status left from a previous app crash/shutdown
    const rows = db.prepare('SELECT id, rawJson FROM attendanceDevices').all();
    for (const r of rows) {
      const dev = JSON.parse(r.rawJson);
      if (dev.status === 'connected' || dev.status === 'connecting' || dev.status === 'reconnecting') {
        updateDeviceInDb(dev.id, { status: 'disconnected' });
        resetCount++;
      }
      if (dev.isEnabled) {
        const sup = getOrCreateSupervisor(dev.id);
        sup.startLive({ resetRetry: true, syncCatchUp: true }).catch(() => {});
        startedCount++;
      }
    }
  } catch (err) {
    console.warn('[AttendanceDeviceManager] Startup supervisor init note:', err?.message);
  }
  return { resetCount, reconciledCount, startedCount };
}

// ============================================================================
// IPC Registration
// ============================================================================
function initAttendanceDeviceIpc(mainWindow) {
  boundMainWindow = mainWindow || null;
  if (initialized) return;
  initialized = true;

  // Launch background supervisors automatically after DB is ready (independent of Attendance page!)
  setTimeout(() => startBackgroundSupervisors(), 1500);

  // 1. Test Connection
  ipcMain.handle('attendance:device-test', async (event, token, config) => {
    requireAdminAuth(event, token);
    const vendor = config?.vendor || 'zkteco_tcp';
    const host = String(config?.host || '').trim();
    const port = Number(config?.port) || 4370;
    const commKey =
      config?.commKey !== undefined && config?.commKey !== ''
        ? Number(config.commKey) || 0
        : config?.deviceId
        ? loadDeviceCommKey(config.deviceId)
        : 0;

    const AdapterClass = getAdapterClass(vendor);
    const adapter = new AdapterClass({ host, port, commKey, timeoutMs: 8000 });
    try {
      const conn = await adapter.connect();
      const info = await adapter.getDeviceInfo();
      return { ok: true, host, port, connectMs: conn.connectMs, ...info };
    } catch (err) {
      const fmtErr = formatActionableError(err);
      return { ok: false, host, port, code: fmtErr.code, error: fmtErr.message, errorBn: fmtErr.messageBn };
    } finally {
      await adapter.disconnect().catch(() => {});
    }
  });

  // 2. Save Secure Comm Key (OS DPAPI ONLY)
  ipcMain.handle('attendance:device-save-secret', async (event, token, payload) => {
    requireAdminAuth(event, token);
    if (!payload?.deviceId) throw new Error('deviceId is required');
    if (payload.remove) {
      deleteDeviceCommKey(payload.deviceId);
      return { ok: true, hasCommKey: false };
    }
    const hasCommKey = saveDeviceCommKey(payload.deviceId, payload.commKey);
    return { ok: true, hasCommKey };
  });

  // 3. Connect Live Supervisor
  ipcMain.handle('attendance:device-connect', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const sup = getOrCreateSupervisor(deviceId);
    const device = await sup.startLive({ resetRetry: true });
    return { ok: true, device };
  });

  // 4. Manual Disconnect (cancels retries until user explicitly reconnects)
  ipcMain.handle('attendance:device-disconnect', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const sup = getOrCreateSupervisor(deviceId);
    await sup.stopManual();
    return { ok: true };
  });

  // 5. Read-Only Missed-Log Catch-Up Sync (NEVER clears logs)
  ipcMain.handle('attendance:device-sync-logs', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const sup = getOrCreateSupervisor(deviceId);
    return sup.runSerializedOp(
      async (adapter, dev) => {
        try {
          const res = await syncDeviceLogsInternal(adapter, dev);
          sup._needsCatchupRecovery = false;
          sup._lastSuccessfulCatchupMs = Date.now();
          if (typeof res.totalOnDevice === 'number') {
            sup._lastKnownLogCount = res.totalOnDevice;
          }
          return res;
        } catch (err) {
          sup._needsCatchupRecovery = true;
          throw err;
        }
      },
      { skipPostOpCatchUp: true }
    );
  });

  // 6. Optional Authorized Clock Sync
  ipcMain.handle('attendance:device-sync-clock', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const sup = getOrCreateSupervisor(deviceId);
    return sup.runSerializedOp(async (adapter) => {
      const newTime = await adapter.setTime(new Date());
      updateDeviceInDb(deviceId, { deviceTimeIso: newTime, clockOffsetSec: 0, lastHealthyAt: new Date().toISOString() });
      return { ok: true, deviceTimeIso: newTime, clockOffsetSec: 0 };
    });
  });

  // 7. Read Device Users (metadata only — zero biometric templates)
  ipcMain.handle('attendance:device-get-users', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const sup = getOrCreateSupervisor(deviceId);
    return sup.runSerializedOp(async (adapter) => {
      const users = await adapter.getUsers();
      const sizes = await adapter.readSizes();
      updateDeviceInDb(deviceId, {
        totalUsersOnDevice: sizes.users,
        totalFingersOnDevice: sizes.fingers,
        totalLogsOnDevice: sizes.records,
        lastHealthyAt: new Date().toISOString(),
      });
      return { ok: true, users, sizes };
    });
  });

  // 8. Upload Single/Bulk Non-Admin Users (intra-batch collision check, admin protection, read-back verify)
  ipcMain.handle('attendance:device-upsert-users', async (event, token, deviceId, usersToUpload) => {
    requireAdminAuth(event, token);
    if (!Array.isArray(usersToUpload) || usersToUpload.length === 0) {
      throw createActionableError('EMPTY_BATCH', 'No users provided for upload.', 'আপলোডের জন্য কোনো ব্যক্তি নির্বাচিত হয়নি।');
    }

    // Intra-batch duplicate deviceUserId validation BEFORE touching hardware
    const seenBatchIds = new Set();
    for (const item of usersToUpload) {
      const uidStr = String(item.deviceUserId || '').trim();
      if (!uidStr || !/^\d{1,9}$/.test(uidStr)) {
        throw createActionableError(
          'INVALID_DEVICE_USER_ID',
          `Invalid numeric Terminal User ID "${uidStr}" for ${item.displayName || item.personId}.`,
          `"${uidStr}" বৈধ টার্মিনাল ইউজার আইডি নয় (১–৯ অঙ্কের সংখ্যা প্রয়োজন)।`
        );
      }
      if (seenBatchIds.has(uidStr)) {
        throw createActionableError(
          'BATCH_COLLISION',
          `Duplicate Terminal User ID "${uidStr}" detected inside the same upload batch.`,
          `একই আপলোড ব্যাচে ডুপ্লিকেট টার্মিনাল আইডি "${uidStr}" পাওয়া গেছে।`
        );
      }
      seenBatchIds.add(uidStr);
    }

    const sup = getOrCreateSupervisor(deviceId);
    return sup.runSerializedOp(async (adapter) => {
      const existing = await adapter.getUsers();
      const byUid = new Map(existing.map((u) => [u.uid, u]));
      const byUserId = new Map(existing.map((u) => [String(u.userId), u]));
      let maxUid = existing.reduce((m, u) => Math.max(m, u.uid), 0);

      const results = [];
      for (const item of usersToUpload) {
        const targetUserId = String(item.deviceUserId).trim();
        const existingById = byUserId.get(targetUserId);
        if (existingById && existingById.isAdmin) {
          results.push({ deviceUserId: targetUserId, ok: false, error: 'Protected device administrator cannot be overwritten.' });
          continue;
        }
        // Never silently overwrite an existing terminal user belonging to a different person unless explicitly matched
        if (existingById && !item.deviceUid) {
          results.push({
            deviceUserId: targetUserId,
            ok: false,
            error: `Terminal ID ${targetUserId} already exists on device (UID ${existingById.uid}, "${existingById.name}"). Reconcile or choose another ID.`,
          });
          continue;
        }

        let targetUid = item.deviceUid ? Number(item.deviceUid) : ++maxUid;
        const atUid = byUid.get(targetUid);
        if (atUid && (atUid.isAdmin || String(atUid.userId) !== targetUserId)) {
          targetUid = ++maxUid;
        }

        try {
          await adapter.upsertUser({
            uid: targetUid,
            userId: targetUserId,
            name: String(item.displayName || targetUserId).slice(0, 23),
            privilege: 0,
            card: Number(item.card) || 0,
          });
          byUid.set(targetUid, { uid: targetUid, userId: targetUserId, isAdmin: false });
          byUserId.set(targetUserId, { uid: targetUid, userId: targetUserId, isAdmin: false });
          results.push({ deviceUserId: targetUserId, deviceUid: targetUid, ok: true });
        } catch (upErr) {
          results.push({ deviceUserId: targetUserId, ok: false, error: upErr?.message || 'Hardware write failed' });
        }
      }

      // Read-back reconciliation to guarantee DB reflects actual terminal state
      const afterUsers = await adapter.getUsers();
      const verifiedSet = new Set(afterUsers.map((u) => `${u.uid}|${u.userId}`));
      for (const r of results) {
        if (r.ok && !verifiedSet.has(`${r.deviceUid}|${r.deviceUserId}`)) {
          r.ok = false;
          r.error = 'Read-back verification failed: user not present on terminal.';
        }
      }

      const sizes = await adapter.readSizes();
      updateDeviceInDb(deviceId, {
        totalUsersOnDevice: sizes.users,
        totalFingersOnDevice: sizes.fingers,
        lastHealthyAt: new Date().toISOString(),
      });
      return { ok: true, results, sizes };
    });
  });

  // 9. Exact-Match (UID AND userId) Device-Only User Delete (protects admins & ERP records)
  ipcMain.handle('attendance:device-delete-user', async (event, token, deviceId, target) => {
    requireAdminAuth(event, token);
    const targetUid = Number(target?.deviceUid);
    const targetUserId = String(target?.deviceUserId || '').trim();
    if (!Number.isInteger(targetUid) || targetUid <= 0 || !targetUserId) {
      throw createActionableError(
        'EXACT_IDENTITY_REQUIRED',
        'Both deviceUid and deviceUserId are required for exact-match terminal user deletion.',
        'টার্মিনাল ইউজার মুছতে সঠিক UID এবং User ID উভয়ই প্রয়োজন।'
      );
    }

    const sup = getOrCreateSupervisor(deviceId);
    return sup.runSerializedOp(async (adapter) => {
      const existing = await adapter.getUsers();
      const exactMatch = existing.find((u) => u.uid === targetUid && String(u.userId) === targetUserId);
      if (!exactMatch) {
        return { ok: true, alreadyAbsent: true };
      }
      if (exactMatch.isAdmin) {
        throw createActionableError(
          'ADMIN_PROTECTED',
          'Cannot delete a protected device administrator from the terminal.',
          'সুরক্ষিত ডিভাইস অ্যাডমিন মুছে ফেলা যাবে না।'
        );
      }
      await adapter.deleteUser(exactMatch.uid);
      const sizes = await adapter.readSizes();
      updateDeviceInDb(deviceId, {
        totalUsersOnDevice: sizes.users,
        totalFingersOnDevice: sizes.fingers,
        lastHealthyAt: new Date().toISOString(),
      });
      return { ok: true, deletedUid: exactMatch.uid, sizes };
    });
  });

  // 10. Probe & Trigger Remote Fingerprint Enrollment (exact UID+userId match; honest fallback)
  ipcMain.handle('attendance:device-enroll-finger', async (event, token, deviceId, target) => {
    requireAdminAuth(event, token);
    const targetUid = Number(target?.deviceUid);
    const targetUserId = String(target?.deviceUserId || '').trim();
    const sup = getOrCreateSupervisor(deviceId);

    return sup.runSerializedOp(async (adapter, device) => {
      const existing = await adapter.getUsers();
      const exact = existing.find((u) => u.uid === targetUid && String(u.userId) === targetUserId);
      if (!exact) {
        throw createActionableError(
          'USER_NOT_ON_DEVICE',
          `User (UID ${targetUid}, ID ${targetUserId}) was not found on terminal. Upload the user first.`,
          `টার্মিনালে এই ইউজার (UID ${targetUid}, ID ${targetUserId}) পাওয়া যায়নি। প্রথমে আপলোড করুন।`
        );
      }
      if (exact.isAdmin) {
        throw createActionableError('ADMIN_PROTECTED', 'Cannot remotely re-enroll a device administrator.', 'ডিভাইস অ্যাডমিন রিমোট এনরোল করা যাবে না।');
      }

      const res = await adapter.probeAndEnrollFinger({
        uid: targetUid,
        userId: targetUserId,
        fingerIdx: Number(target?.fingerIdx) || 0,
        timeoutMs: 45_000,
      });

      const caps = {
        supportsLiveCapture: true,
        supportsLogSync: true,
        supportsUserUpload: true,
        supportsUserDelete: true,
        supportsClockSync: true,
        ...(device.capabilities || {}),
        supportsRemoteEnroll: res.supported,
        remoteEnrollNote: res.message,
      };
      updateDeviceInDb(deviceId, {
        capabilities: caps,
        totalFingersOnDevice: res.fingersAfter ?? device.totalFingersOnDevice,
        lastHealthyAt: new Date().toISOString(),
      });
      return res;
    });
  });

  // 11. Indexed Paginated Query for Raw Events
  ipcMain.handle('attendance:query-raw-events', async (event, token, filter) => {
    requireAuthenticated(event, token);
    const db = getDbInstance();
    if (!db) throw new Error('Database not initialized.');

    const where = [];
    const params = [];
    if (filter?.deviceId) { where.push('deviceId = ?'); params.push(filter.deviceId); }
    if (filter?.personId) { where.push('personId = ?'); params.push(filter.personId); }
    if (filter?.personType) { where.push('personType = ?'); params.push(filter.personType); }
    if (filter?.dateFrom) { where.push('date >= ?'); params.push(filter.dateFrom); }
    if (filter?.dateTo) { where.push('date <= ?'); params.push(filter.dateTo); }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(filter?.limit) || 200, 1), 2000);
    const offset = Math.max(Number(filter?.offset) || 0, 0);

    const rows = db
      .prepare(`SELECT rawJson FROM attendanceRawEvents ${whereSql} ORDER BY punchedAt DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM attendanceRawEvents ${whereSql}`)
      .get(...params);

    return {
      rows: rows.map((r) => JSON.parse(r.rawJson)),
      total: totalRow ? totalRow.cnt : 0,
      limit,
      offset,
    };
  });

  // 12. Reconcile Unmapped Terminal Users (links raw events & derives daily attendance with ZERO historical SMS)
  ipcMain.handle('attendance:reconcile-unmapped', async (event, token, payload) => {
    requireAdminAuth(event, token);
    const db = getDbInstance();
    if (!db) throw new Error('Database not initialized.');
    return reconcileUnmappedEventsForUser(db, payload);
  });
}

async function shutdownAttendanceDevices() {
  for (const sup of supervisors.values()) {
    sup.manualDisconnect = true;
    sup._clearTimers();
    await sup._teardownSocket().catch(() => {});
  }
  supervisors.clear();
}

module.exports = {
  initAttendanceDeviceIpc,
  shutdownAttendanceDevices,
  registerVendorAdapter,
  DeviceSupervisor,
  startBackgroundSupervisors,
  syncDeviceLogsInternal,
  formatActionableError,
};
