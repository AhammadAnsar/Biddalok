const { ipcMain, app } = require('electron');
const path = require('path');
const fs = require('fs');

const RETIRED_MEDIA_IPC_ERROR =
  'Retired unauthenticated media IPC: use authenticated db:store-document / db:read-document instead.';

function initMediaIpc() {
  // Ensure standard media subdirectories exist for backup/restore and document storage
  const isPackaged = app.isPackaged;
  const baseMediaDir = isPackaged
    ? path.join(app.getPath('userData'), 'biddalok_media')
    : path.join(process.cwd(), 'biddalok_media');

  ['Students', 'Staff', 'Committee', 'Institution'].forEach((sub) => {
    const dir = path.join(baseMediaDir, sub);
    if (!fs.existsSync(dir)) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (err) {
        console.error(`Failed to create media directory ${dir}:`, err);
      }
    }
  });

  // Deliberate containment (P2-13): legacy unauthenticated media:* channels remain permanently denied.
  ipcMain.handle('media:save-file', async () => ({
    success: false,
    error: RETIRED_MEDIA_IPC_ERROR,
  }));

  ipcMain.handle('media:read-file', async () => ({
    success: false,
    error: RETIRED_MEDIA_IPC_ERROR,
  }));

  ipcMain.handle('media:delete-file', async () => ({
    success: false,
    error: RETIRED_MEDIA_IPC_ERROR,
  }));
}

module.exports = { initMediaIpc };
