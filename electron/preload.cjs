const { contextBridge, ipcRenderer } = require('electron');

// Explicit IPC channel allowlist - untrusted channels are strictly blocked
const ALLOWED_INVOKE_CHANNELS = new Set([
  'db:get-location-info',
  'db:select-location',
  'db:open-folder',
  'server:get-lan-status',
  'server:toggle-lan',
  'server:get-health',
  'media:save-file',
  'media:read-file',
  'media:delete-file',
  'app:get-version',
  'db:invoke',
  'db:backup',
  'db:save-backup-file',
  'db:restore',
  'db:restore-onboarding',
  'db:reset',
  'db:save-safety-snapshot',
  'db:read-safety-snapshot',
  'db:delete-safety-snapshot',
  'db:migrate-phase5-dryrun',
  'db:migrate-phase5-execute',
  'db:store-document',
  'db:read-document',
  'auth:login',
  'auth:logout',
  'auth:setup',
  'auth:status',
  'auth:set-user-active',
  'auth:change-password',
  'auth:reset-password',
  'attendance:device-test',
  'attendance:device-save-secret',
  'attendance:device-connect',
  'attendance:device-disconnect',
  'attendance:device-sync-logs',
  'attendance:device-sync-clock',
  'attendance:device-get-users',
  'attendance:device-upsert-users',
  'attendance:device-delete-user',
  'attendance:device-enroll-finger',
  'attendance:query-raw-events',
  'attendance:reconcile-unmapped',
  'mobileScanner:startPairing',
  'mobileScanner:listSessions',
  'mobileScanner:approveSession',
  'mobileScanner:revokeSession',
  'mobileScanner:removeDevice',
  'mobileScanner:stopServer',
  'mobileScanner:getTlsStatus',
  'mobileScanner:configureTls',
  'mobileScanner:provisionLocalHttps',
  'mobileScanner:exportRootCa',
  'mobileScanner:startFaceEnrollment',
  'mobileScanner:getFaceEnrollmentStatus',
  'mobileScanner:cancelFaceEnrollment',
  'faceModels:readAsset'
]);

const ALLOWED_LISTEN_CHANNELS = new Set([
  'attendance:live-event',
  'attendance:device-status',
]);

function safeInvoke(channel, ...args) {
  if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
    return Promise.reject(new Error(`Security Exception: Unauthorized IPC channel '${channel}'`));
  }
  return ipcRenderer.invoke(channel, ...args);
}

function safeOn(channel, listener) {
  if (!ALLOWED_LISTEN_CHANNELS.has(channel) || typeof listener !== 'function') {
    return () => {};
  }
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

// Expose strictly bounded, hardened desktop bridge to renderer
contextBridge.exposeInMainWorld('desktopApi', {
  isDesktop: true,
  platform: process.platform,
  version: process.versions.electron,
  db: {
    getLocationInfo: () => safeInvoke('db:get-location-info'),
    selectLocation: (token) => safeInvoke('db:select-location', token),
    openFolder: (token) => safeInvoke('db:open-folder', token),
    invoke: (action, domain, payload, token) => safeInvoke('db:invoke', action, domain, payload, token),
    backup: (token, password) => safeInvoke('db:backup', token, password),
    saveBackupFile: (token, suggestedFileName, serializedContent) =>
      safeInvoke('db:save-backup-file', token, suggestedFileName, serializedContent),
    restore: (token, payload, mode, options) => safeInvoke('db:restore', token, payload, mode, options),
    restoreOnboarding: (payload, adminCreds) => safeInvoke('db:restore-onboarding', payload, adminCreds),
    reset: (token) => safeInvoke('db:reset', token),
    saveSafetySnapshot: (token, snapshotId, serialized) =>
      safeInvoke('db:save-safety-snapshot', token, snapshotId, serialized),
    readSafetySnapshot: (token, snapshotId) =>
      safeInvoke('db:read-safety-snapshot', token, snapshotId),
    deleteSafetySnapshot: (token, snapshotId) =>
      safeInvoke('db:delete-safety-snapshot', token, snapshotId),
    migratePhase5DryRun: (token) => safeInvoke('db:migrate-phase5-dryrun', token),
    migratePhase5Execute: (token) => safeInvoke('db:migrate-phase5-execute', token),
    storeDocument: (token, meta, buffer) => safeInvoke('db:store-document', token, meta, buffer),
    readDocument: (token, id) => safeInvoke('db:read-document', token, id)
  },
  auth: {
    login: (user, pass, eiin) => safeInvoke('auth:login', user, pass, eiin),
    logout: (token) => safeInvoke('auth:logout', token),
    setup: (user, pass, bootstrapBundle) => safeInvoke('auth:setup', user, pass, bootstrapBundle),
    status: () => safeInvoke('auth:status'),
    setUserActive: (token, targetUserId, isActive) => safeInvoke('auth:set-user-active', token, targetUserId, isActive),
    changePassword: (token, currentPass, newPass) => safeInvoke('auth:change-password', token, currentPass, newPass),
    resetPassword: (payload) => safeInvoke('auth:reset-password', payload)
  },
  attendance: {
    testDevice: (token, config) => safeInvoke('attendance:device-test', token, config),
    saveDeviceSecret: (token, payload) => safeInvoke('attendance:device-save-secret', token, payload),
    connectDevice: (token, deviceId) => safeInvoke('attendance:device-connect', token, deviceId),
    disconnectDevice: (token, deviceId) => safeInvoke('attendance:device-disconnect', token, deviceId),
    syncDeviceLogs: (token, deviceId) => safeInvoke('attendance:device-sync-logs', token, deviceId),
    syncDeviceClock: (token, deviceId) => safeInvoke('attendance:device-sync-clock', token, deviceId),
    getDeviceUsers: (token, deviceId) => safeInvoke('attendance:device-get-users', token, deviceId),
    upsertDeviceUsers: (token, deviceId, users) => safeInvoke('attendance:device-upsert-users', token, deviceId, users),
    deleteDeviceUser: (token, deviceId, target) => safeInvoke('attendance:device-delete-user', token, deviceId, target),
    enrollDeviceFinger: (token, deviceId, target) => safeInvoke('attendance:device-enroll-finger', token, deviceId, target),
    queryRawEvents: (token, filter) => safeInvoke('attendance:query-raw-events', token, filter),
    reconcileUnmapped: (token, payload) => safeInvoke('attendance:reconcile-unmapped', token, payload),
    onLiveEvent: (cb) => safeOn('attendance:live-event', cb),
    onDeviceStatus: (cb) => safeOn('attendance:device-status', cb),
  },
  mobileScanner: {
    startPairing: (token, options) => safeInvoke('mobileScanner:startPairing', token, options),
    listSessions: (token) => safeInvoke('mobileScanner:listSessions', token),
    approveSession: (token, scannerId, scope) => safeInvoke('mobileScanner:approveSession', token, scannerId, scope),
    revokeSession: (token, scannerId) => safeInvoke('mobileScanner:revokeSession', token, scannerId),
    removeDevice: (token, scannerId) => safeInvoke('mobileScanner:removeDevice', token, scannerId),
    stopServer: (token) => safeInvoke('mobileScanner:stopServer', token),
    getTlsStatus: (token) => safeInvoke('mobileScanner:getTlsStatus', token),
    configureTls: (token, payload) => safeInvoke('mobileScanner:configureTls', token, payload),
    provisionLocalHttps: (token, options) => safeInvoke('mobileScanner:provisionLocalHttps', token, options),
    exportRootCa: (token) => safeInvoke('mobileScanner:exportRootCa', token),
    startFaceEnrollment: (token, payload) => safeInvoke('mobileScanner:startFaceEnrollment', token, payload),
    getFaceEnrollmentStatus: (token, enrollmentId) => safeInvoke('mobileScanner:getFaceEnrollmentStatus', token, enrollmentId),
    cancelFaceEnrollment: (token, enrollmentId) => safeInvoke('mobileScanner:cancelFaceEnrollment', token, enrollmentId),
  },
  faceModels: {
    readAsset: (relPath) => safeInvoke('faceModels:readAsset', relPath),
  },
  server: {
    getLanStatus: () => safeInvoke('server:get-lan-status'),
    toggleLan: (enable) => safeInvoke('server:toggle-lan', enable),
    getHealth: () => safeInvoke('server:get-health'),
  },
  media: {
    saveFile: (data) => safeInvoke('media:save-file', data),
    readFile: (filePath) => safeInvoke('media:read-file', filePath),
    deleteFile: (filePath) => safeInvoke('media:delete-file', filePath),
  },
  app: {
    getVersion: () => safeInvoke('app:get-version'),
  },
});
