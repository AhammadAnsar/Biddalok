/**
 * Electron Main-Process Attendance Device Manager
 * - Reusable vendor-adapter registry (currently verified: 'zkteco_tcp')
 * - Secure credential vault via Electron safeStorage (Windows DPAPI)
 * - Multi-device live capture, auto-reconnect backoff, bounded-batch log catch-up
 * - Direct authoritative SQLite persistence (attendanceRawEvents, attendanceDevices)
 * - Strict sender + session + RBAC enforcement on every IPC channel
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ipcMain, app, safeStorage } = require('electron');
const { getDbInstance, validateSender, validateSession } = require('./database.cjs');
const { ZKTecoTcpAdapter } = require('./zktecoAdapter.cjs');

const ADAPTER_REGISTRY = new Map();
ADAPTER_REGISTRY.set('zkteco_tcp', ZKTecoTcpAdapter);

const activeConnections = new Map(); // deviceId -> { adapter, status, reconnectTimer, retryCount, config }
let boundMainWindow = null;
let initialized = false;

function registerVendorAdapter(vendorKey, AdapterClass) {
  ADAPTER_REGISTRY.set(vendorKey, AdapterClass);
}

function getAdapterClass(vendor) {
  const cls = ADAPTER_REGISTRY.get(vendor || 'zkteco_tcp');
  if (!cls) throw new Error(`Unsupported attendance device vendor: ${vendor}`);
  return cls;
}

// ============================================================================
// Secure Credential Vault (Comm Keys & Optional SMS Provider Secrets)
// ============================================================================
function getSecretsPath() {
  return path.join(app.getPath('userData'), 'attendance-secrets.vault.json');
}

function getMachineFallbackKey() {
  const seed = `${app.getPath('userData')}|biddalok-att-vault-v1`;
  return crypto.createHash('sha256').update(seed).digest();
}

function encryptSecret(plain) {
  const text = String(plain ?? '');
  if (!text) return '';
  try {
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      return `dpapi:${safeStorage.encryptString(text).toString('base64')}`;
    }
  } catch {}
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getMachineFallbackKey(), iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `aes:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptSecret(encoded) {
  if (!encoded || typeof encoded !== 'string') return '';
  try {
    if (encoded.startsWith('dpapi:') && safeStorage && typeof safeStorage.decryptString === 'function') {
      return safeStorage.decryptString(Buffer.from(encoded.slice(6), 'base64'));
    }
    if (encoded.startsWith('aes:')) {
      const [, ivB64, tagB64, dataB64] = encoded.split(':');
      const decipher = crypto.createDecipheriv('aes-256-gcm', getMachineFallbackKey(), Buffer.from(ivB64, 'base64'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
    }
  } catch {}
  return '';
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
  if (commKey === undefined || commKey === null || String(commKey).trim() === '') {
    delete map[key];
  } else {
    map[key] = encryptSecret(String(commKey).trim());
  }
  writeSecretsMap(map);
}

function loadDeviceCommKey(deviceId) {
  const map = readSecretsMap();
  const raw = map[`device_commkey:${deviceId}`];
  const dec = decryptSecret(raw);
  return dec ? Number(dec) || 0 : 0;
}

function deleteDeviceCommKey(deviceId) {
  const map = readSecretsMap();
  delete map[`device_commkey:${deviceId}`];
  writeSecretsMap(map);
}

// ============================================================================
// Helpers & Event Persistence (Authoritative SQLite)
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
  if (!user) throw new Error('Unauthorized: Valid session required.');
  if (user.role !== 'super_admin' && user.role !== 'admin') {
    throw new Error('Forbidden: Administrator permission required for biometric device operations.');
  }
  return user;
}

function requireAuthenticated(event, token) {
  validateSender(event);
  const user = validateSession(token);
  if (!user || user.role === 'student') {
    throw new Error('Unauthorized: Staff/Teacher/Admin session required.');
  }
  return user;
}

function getDeviceRow(deviceId) {
  const db = getDbInstance();
  if (!db) throw new Error('Database not initialized.');
  const row = db.prepare('SELECT rawJson FROM attendanceDevices WHERE id = ?').get(deviceId);
  if (!row) throw new Error(`Attendance device not found: ${deviceId}`);
  return JSON.parse(row.rawJson);
}

function updateDeviceStatusInDb(deviceId, patch) {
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

function persistRawEventsBatchSqlite(device, rawLogs, source) {
  const db = getDbInstance();
  if (!db) throw new Error('Database not initialized.');
  if (!Array.isArray(rawLogs) || rawLogs.length === 0) {
    return { newEvents: [], duplicateCount: 0, unknownUserCount: 0, checkpointTs: device.lastCheckpointTs };
  }

  // Build mapping lookup for this device
  const mapRows = db.prepare('SELECT deviceUserId, personType, personId FROM attendanceDeviceUsers WHERE deviceId = ?').all(device.id);
  const userMap = new Map();
  for (const m of mapRows) {
    userMap.set(String(m.deviceUserId), { personType: m.personType, personId: m.personId });
  }

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO attendanceRawEvents (
      id, idempotencyKey, deviceId, deviceSerial, deviceUserId, personType, personId,
      date, punchedAt, punchState, verifyMode, source, hostReceivedAt, createdAt, rawJson
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const newEvents = [];
  let duplicateCount = 0;
  let unknownUserCount = 0;
  let maxTs = device.lastCheckpointTs || '';
  const nowIso = new Date().toISOString();

  const BATCH_SIZE = 500;
  const runBatch = db.transaction((slice) => {
    for (const log of slice) {
      const deviceUserId = String(log.userId || '').trim();
      const punchedAt = String(log.punchedAt || '').trim();
      if (!deviceUserId || !punchedAt) continue;
      const date = punchedAt.slice(0, 10);
      const punchState = Number(log.punchState) || 0;
      const verifyMode = Number(log.verifyMode) || 0;
      const idempotencyKey = `${device.id}|${deviceUserId}|${punchedAt}|${punchState}`;
      const mapped = userMap.get(deviceUserId);
      const personType = mapped ? mapped.personType : 'unknown';
      const personId = mapped ? mapped.personId : null;
      const hostReceivedAt = log.hostReceivedAt || nowIso;
      const id = `raw_${crypto.createHash('sha1').update(idempotencyKey).digest('hex').slice(0, 16)}`;

      const record = {
        id,
        idempotencyKey,
        deviceId: device.id,
        deviceSerial: device.serialNumber || undefined,
        deviceUserId,
        personType,
        personId: personId || undefined,
        date,
        punchedAt,
        punchState,
        verifyMode,
        source,
        hostReceivedAt,
        clockOffsetSec: device.clockOffsetSec,
        createdAt: nowIso,
      };

      const info = insertStmt.run(
        record.id,
        record.idempotencyKey,
        record.deviceId,
        record.deviceSerial || null,
        record.deviceUserId,
        record.personType,
        record.personId || null,
        record.date,
        record.punchedAt,
        record.punchState,
        record.verifyMode,
        record.source,
        record.hostReceivedAt,
        record.createdAt,
        JSON.stringify(record)
      );

      if (info.changes > 0) {
        newEvents.push(record);
        if (personType === 'unknown') unknownUserCount++;
      } else {
        duplicateCount++;
      }

      if (!maxTs || punchedAt > maxTs) {
        maxTs = punchedAt;
      }
    }
  });

  for (let i = 0; i < rawLogs.length; i += BATCH_SIZE) {
    runBatch(rawLogs.slice(i, i + BATCH_SIZE));
  }

  return { newEvents, duplicateCount, unknownUserCount, checkpointTs: maxTs };
}

// ============================================================================
// Connection Pool, Live Push & Exponential-Backoff Auto-Reconnect
// ============================================================================
async function disconnectDeviceInternal(deviceId, clearReconnect = true) {
  const entry = activeConnections.get(deviceId);
  if (entry) {
    if (clearReconnect && entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }
    try {
      await entry.adapter.disconnect();
    } catch {}
    if (clearReconnect) {
      activeConnections.delete(deviceId);
    }
  }
  updateDeviceStatusInDb(deviceId, { status: 'disconnected' });
}

function scheduleReconnect(deviceId) {
  const entry = activeConnections.get(deviceId);
  if (!entry || entry.manualDisconnect) return;
  if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);

  const retryCount = (entry.retryCount || 0) + 1;
  entry.retryCount = retryCount;
  const delayMs = Math.min(60000, 5000 * Math.pow(2, Math.min(retryCount - 1, 4)));

  updateDeviceStatusInDb(deviceId, {
    status: 'reconnecting',
    lastError: `Connection lost. Reconnecting in ${Math.round(delayMs / 1000)}s (attempt ${retryCount})...`,
  });

  entry.reconnectTimer = setTimeout(async () => {
    try {
      await connectDeviceLive(deviceId);
    } catch (err) {
      updateDeviceStatusInDb(deviceId, {
        status: 'error',
        lastError: err && err.message ? err.message : 'Reconnect failed',
      });
      scheduleReconnect(deviceId);
    }
  }, delayMs);
}

async function connectDeviceLive(deviceId) {
  const device = getDeviceRow(deviceId);
  await disconnectDeviceInternal(deviceId, true);

  const AdapterClass = getAdapterClass(device.vendor);
  const commKey = loadDeviceCommKey(deviceId);
  const adapter = new AdapterClass({
    host: device.host,
    port: device.port || 4370,
    commKey,
    timeoutMs: 8000,
  });

  updateDeviceStatusInDb(deviceId, { status: 'connecting', lastError: '' });

  await adapter.connect();
  const info = await adapter.getDeviceInfo();

  const updatedDevice = updateDeviceStatusInDb(deviceId, {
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
    lastConnectedAt: new Date().toISOString(),
    lastError: '',
  }) || device;

  const entry = { adapter, retryCount: 0, reconnectTimer: null, manualDisconnect: false };
  activeConnections.set(deviceId, entry);

  await adapter.startLiveCapture(
    (ev) => {
      try {
        const result = persistRawEventsBatchSqlite(updatedDevice, [ev], 'biometric_live');
        if (result.newEvents.length > 0) {
          updateDeviceStatusInDb(deviceId, {
            lastSyncAt: new Date().toISOString(),
            lastCheckpointTs: result.checkpointTs || updatedDevice.lastCheckpointTs,
          });
          emitToRenderer('attendance:live-event', {
            deviceId,
            events: result.newEvents,
          });
        }
      } catch (err) {
        console.error('[AttendanceDeviceManager] Failed to persist live event:', err);
      }
    },
    (err) => {
      if (!entry.manualDisconnect) {
        console.warn(`[AttendanceDeviceManager] Device ${deviceId} disconnected:`, err?.message || 'closed');
        scheduleReconnect(deviceId);
      }
    }
  );

  return updatedDevice;
}

async function runWithTransientAdapter(deviceId, fn) {
  const device = getDeviceRow(deviceId);
  const wasLive = activeConnections.has(deviceId);
  if (wasLive) {
    const entry = activeConnections.get(deviceId);
    entry.manualDisconnect = true;
    await disconnectDeviceInternal(deviceId, true);
  }

  const AdapterClass = getAdapterClass(device.vendor);
  const commKey = loadDeviceCommKey(deviceId);
  const adapter = new AdapterClass({
    host: device.host,
    port: device.port || 4370,
    commKey,
    timeoutMs: 10000,
  });

  try {
    await adapter.connect();
    return await fn(adapter, device);
  } finally {
    await adapter.disconnect().catch(() => {});
    if (wasLive) {
      connectDeviceLive(deviceId).catch((e) => {
        console.warn('[AttendanceDeviceManager] Post-op live reconnect warning:', e?.message);
      });
    }
  }
}

// ============================================================================
// IPC Registration
// ============================================================================
function initAttendanceDeviceIpc(mainWindow) {
  boundMainWindow = mainWindow || null;
  if (initialized) return;
  initialized = true;

  // 1. Test Connection (Guided setup — no DB writes)
  ipcMain.handle('attendance:device-test', async (event, token, config) => {
    requireAdminAuth(event, token);
    const vendor = config?.vendor || 'zkteco_tcp';
    const host = String(config?.host || '').trim();
    const port = Number(config?.port) || 4370;
    const commKey = config?.commKey !== undefined && config?.commKey !== ''
      ? Number(config.commKey) || 0
      : (config?.deviceId ? loadDeviceCommKey(config.deviceId) : 0);

    const AdapterClass = getAdapterClass(vendor);
    const adapter = new AdapterClass({ host, port, commKey, timeoutMs: 8000 });
    try {
      const conn = await adapter.connect();
      const info = await adapter.getDeviceInfo();
      return { ok: true, host, port, connectMs: conn.connectMs, ...info };
    } catch (err) {
      return { ok: false, host, port, error: err && err.message ? err.message : 'Connection failed' };
    } finally {
      await adapter.disconnect().catch(() => {});
    }
  });

  // 2. Save Secure Comm Key (never returned to renderer)
  ipcMain.handle('attendance:device-save-secret', async (event, token, payload) => {
    requireAdminAuth(event, token);
    if (!payload?.deviceId) throw new Error('deviceId is required');
    if (payload.remove) {
      deleteDeviceCommKey(payload.deviceId);
      return { ok: true, hasCommKey: false };
    }
    saveDeviceCommKey(payload.deviceId, payload.commKey);
    return { ok: true, hasCommKey: Boolean(String(payload.commKey || '').trim()) };
  });

  // 3. Connect Live Listener
  ipcMain.handle('attendance:device-connect', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const device = await connectDeviceLive(deviceId);
    return { ok: true, device };
  });

  // 4. Disconnect Live Listener
  ipcMain.handle('attendance:device-disconnect', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const entry = activeConnections.get(deviceId);
    if (entry) entry.manualDisconnect = true;
    await disconnectDeviceInternal(deviceId, true);
    return { ok: true };
  });

  // 5. Read-Only Missed-Log Catch-Up Sync (NEVER clears device logs)
  ipcMain.handle('attendance:device-sync-logs', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    const t0 = Date.now();
    return runWithTransientAdapter(deviceId, async (adapter, device) => {
      const logs = await adapter.getAttendanceLogs();
      const info = await adapter.getDeviceInfo();
      const checkpoint = device.lastCheckpointTs || '';
      const candidateLogs = checkpoint
        ? logs.filter((l) => l.punchedAt >= checkpoint)
        : logs;

      const persisted = persistRawEventsBatchSqlite(
        { ...device, serialNumber: info.serialNumber || device.serialNumber, clockOffsetSec: info.clockOffsetSec },
        candidateLogs,
        'biometric_sync'
      );

      updateDeviceStatusInDb(deviceId, {
        serialNumber: info.serialNumber || device.serialNumber,
        model: info.model || device.model,
        firmware: info.firmware || device.firmware,
        totalUsersOnDevice: info.totalUsersOnDevice,
        totalFingersOnDevice: info.totalFingersOnDevice,
        totalLogsOnDevice: info.totalLogsOnDevice,
        deviceTimeIso: info.deviceTimeIso,
        clockOffsetSec: info.clockOffsetSec,
        lastSyncAt: new Date().toISOString(),
        lastCheckpointTs: persisted.checkpointTs || device.lastCheckpointTs,
      });

      if (persisted.newEvents.length > 0) {
        emitToRenderer('attendance:live-event', {
          deviceId,
          events: persisted.newEvents,
          isCatchUp: true,
        });
      }

      return {
        ok: true,
        deviceId,
        totalOnDevice: logs.length,
        fetchedCount: candidateLogs.length,
        newEventsCount: persisted.newEvents.length,
        duplicateEventsCount: persisted.duplicateCount,
        unknownUserEventsCount: persisted.unknownUserCount,
        checkpointTs: persisted.checkpointTs,
        durationMs: Date.now() - t0,
        newEvents: persisted.newEvents,
      };
    });
  });

  // 6. Optional Authorized Clock Sync
  ipcMain.handle('attendance:device-sync-clock', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    return runWithTransientAdapter(deviceId, async (adapter) => {
      const newTime = await adapter.setTime(new Date());
      updateDeviceStatusInDb(deviceId, { deviceTimeIso: newTime, clockOffsetSec: 0 });
      return { ok: true, deviceTimeIso: newTime, clockOffsetSec: 0 };
    });
  });

  // 7. Read Device Users (metadata only — zero biometric templates)
  ipcMain.handle('attendance:device-get-users', async (event, token, deviceId) => {
    requireAdminAuth(event, token);
    return runWithTransientAdapter(deviceId, async (adapter) => {
      const users = await adapter.getUsers();
      const sizes = await adapter.readSizes();
      updateDeviceStatusInDb(deviceId, {
        totalUsersOnDevice: sizes.users,
        totalFingersOnDevice: sizes.fingers,
        totalLogsOnDevice: sizes.records,
      });
      return { ok: true, users, sizes };
    });
  });

  // 8. Upload Single or Bulk Non-Admin Users (protects device admins & prevents ID collisions)
  ipcMain.handle('attendance:device-upsert-users', async (event, token, deviceId, usersToUpload) => {
    requireAdminAuth(event, token);
    if (!Array.isArray(usersToUpload) || usersToUpload.length === 0) {
      throw new Error('No users provided for upload.');
    }
    return runWithTransientAdapter(deviceId, async (adapter) => {
      const existing = await adapter.getUsers();
      const byUid = new Map(existing.map((u) => [u.uid, u]));
      const byUserId = new Map(existing.map((u) => [String(u.userId), u]));
      let maxUid = existing.reduce((m, u) => Math.max(m, u.uid), 0);

      const results = [];
      for (const item of usersToUpload) {
        const targetUserId = String(item.deviceUserId || '').trim();
        if (!targetUserId) continue;

        const existingById = byUserId.get(targetUserId);
        if (existingById && existingById.isAdmin) {
          results.push({ deviceUserId: targetUserId, ok: false, error: 'Protected device administrator cannot be overwritten.' });
          continue;
        }

        let targetUid = item.deviceUid ? Number(item.deviceUid) : (existingById ? existingById.uid : ++maxUid);
        const existingAtUid = byUid.get(targetUid);
        if (existingAtUid && existingAtUid.isAdmin) {
          targetUid = ++maxUid;
        } else if (existingAtUid && String(existingAtUid.userId) !== targetUserId) {
          targetUid = ++maxUid;
        }

        await adapter.upsertUser({
          uid: targetUid,
          userId: targetUserId,
          name: String(item.displayName || targetUserId).slice(0, 23),
          privilege: 0, // Never escalate to device admin
          card: Number(item.card) || 0,
        });

        byUid.set(targetUid, { uid: targetUid, userId: targetUserId, isAdmin: false });
        byUserId.set(targetUserId, { uid: targetUid, userId: targetUserId, isAdmin: false });
        results.push({ deviceUserId: targetUserId, deviceUid: targetUid, ok: true });
      }

      const sizes = await adapter.readSizes();
      updateDeviceStatusInDb(deviceId, {
        totalUsersOnDevice: sizes.users,
        totalFingersOnDevice: sizes.fingers,
      });
      return { ok: true, results, sizes };
    });
  });

  // 9. Delete Single Non-Admin User from Device (NEVER deletes ERP student/staff or attendance history)
  ipcMain.handle('attendance:device-delete-user', async (event, token, deviceId, target) => {
    requireAdminAuth(event, token);
    return runWithTransientAdapter(deviceId, async (adapter) => {
      const existing = await adapter.getUsers();
      const match = existing.find(
        (u) => (target.deviceUid && u.uid === Number(target.deviceUid)) || String(u.userId) === String(target.deviceUserId)
      );
      if (!match) {
        return { ok: true, alreadyAbsent: true };
      }
      if (match.isAdmin) {
        throw new Error('Forbidden: Cannot delete a protected device administrator from the terminal.');
      }
      await adapter.deleteUser(match.uid);
      const sizes = await adapter.readSizes();
      updateDeviceStatusInDb(deviceId, {
        totalUsersOnDevice: sizes.users,
        totalFingersOnDevice: sizes.fingers,
      });
      return { ok: true, deletedUid: match.uid, sizes };
    });
  });

  // 10. Probe & Trigger Remote Fingerprint Enrollment (honest fallback to guided on-device enrollment)
  ipcMain.handle('attendance:device-enroll-finger', async (event, token, deviceId, target) => {
    requireAdminAuth(event, token);
    return runWithTransientAdapter(deviceId, async (adapter, device) => {
      const res = await adapter.probeAndEnrollFinger({
        uid: Number(target.deviceUid),
        userId: String(target.deviceUserId),
        fingerIdx: Number(target.fingerIdx) || 0,
        timeoutMs: 45000,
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
      updateDeviceStatusInDb(deviceId, {
        capabilities: caps,
        totalFingersOnDevice: res.fingersAfter ?? device.totalFingersOnDevice,
      });
      return res;
    });
  });

  // 11. Indexed Paginated Query for Raw Events (handles 500k–2.5M rows with bounded memory)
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
}

async function shutdownAttendanceDevices() {
  for (const [deviceId, entry] of activeConnections.entries()) {
    entry.manualDisconnect = true;
    if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
    try {
      await entry.adapter.disconnect();
    } catch {}
    activeConnections.delete(deviceId);
  }
}

module.exports = {
  initAttendanceDeviceIpc,
  shutdownAttendanceDevices,
  registerVendorAdapter,
  persistRawEventsBatchSqlite,
};
