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
  'db:restore',
  'db:reset',
  'db:migrate-phase5-dryrun',
  'db:migrate-phase5-execute',
  'db:store-document',
  'db:read-document',
  'auth:login',
  'auth:logout',
  'auth:setup',
  'auth:change-password',
  'auth:reset-password'
]);

function safeInvoke(channel, ...args) {
  if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
    return Promise.reject(new Error(`Security Exception: Unauthorized IPC channel '${channel}'`));
  }
  return ipcRenderer.invoke(channel, ...args);
}

// Expose strictly bounded, hardened desktop bridge to renderer
contextBridge.exposeInMainWorld('desktopApi', {
  isDesktop: true,
  platform: process.platform,
  version: process.versions.electron,
  db: {
    getLocationInfo: () => safeInvoke('db:get-location-info'),
    selectLocation: () => safeInvoke('db:select-location'),
    openFolder: () => safeInvoke('db:open-folder'),
    invoke: (action, domain, payload, token) => safeInvoke('db:invoke', action, domain, payload, token),
    backup: (token, password) => safeInvoke('db:backup', token, password),
    restore: (token, payload, mode) => safeInvoke('db:restore', token, payload, mode),
    reset: (token) => safeInvoke('db:reset', token),
    migratePhase5DryRun: (token) => safeInvoke('db:migrate-phase5-dryrun', token),
    migratePhase5Execute: (token) => safeInvoke('db:migrate-phase5-execute', token),
    storeDocument: (token, meta, buffer) => safeInvoke('db:store-document', token, meta, buffer),
    readDocument: (token, id) => safeInvoke('db:read-document', token, id)
  },
  auth: {
    login: (user, pass, eiin) => safeInvoke('auth:login', user, pass, eiin),
    logout: (token) => safeInvoke('auth:logout', token),
    setup: (user, pass) => safeInvoke('auth:setup', user, pass),
    changePassword: (token, currentPass, newPass) => safeInvoke('auth:change-password', token, currentPass, newPass),
    resetPassword: (payload) => safeInvoke('auth:reset-password', payload)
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
