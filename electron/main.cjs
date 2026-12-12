const { app, BrowserWindow, Menu, globalShortcut, shell } = require('electron');

// Force app name to 'biddalok' so userData and AppData paths perfectly match the previous version
// This guarantees no data loss and clean updates without hacky migration scripts.
app.name = 'biddalok';

const path = require('path');
const fs = require('fs');

let mainWindow;
const { initDatabase, closeDatabase } = require('./database.cjs');
const { initMediaIpc } = require('./ipcMedia.cjs');

// Single Instance Lock (Crucial for database integrity and performance)
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    // Focus existing window if another instance tries to open
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // Optimize performance and RAM memory usage
  app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');
  app.commandLine.appendSwitch('disable-http-cache', 'false');
  app.commandLine.appendSwitch('disable-renderer-backgrounding', 'false');

  // Set Windows AppUserModelId for taskbar, start menu and pin grouping
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.softdows.biddalok');
  }
  
  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    closeDatabase();
  });

  app.on('will-quit', () => {
    closeDatabase();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      closeDatabase();
      app.quit();
    }
  });
}

function createWindow() {
  // Resolve high-resolution brand icon safely (ICO preferred on Windows, PNG on cross-platform)
  let iconPath = path.join(__dirname, '../build/icon.ico');
  if (!fs.existsSync(iconPath)) {
    iconPath = path.join(__dirname, '../public/icon.ico');
  }
  if (!fs.existsSync(iconPath)) {
    iconPath = path.join(__dirname, '../public/icon.png');
  }
  if (!fs.existsSync(iconPath)) {
    iconPath = path.join(__dirname, 'icon.png');
  }
  
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'Biddalok by SoftDows',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false, // Don't show until ready (prevents white flash)
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true, // Chromium Security Model & Same-Origin Policy strictly enforced
      backgroundThrottling: true, // Throttles timers & animations in background to save CPU and RAM
      spellcheck: false, // Disables background spellcheck dictionary loading to save ~40MB RAM
      sandbox: true
    },
    autoHideMenuBar: false,
  });

  // Disallow window opening to arbitrary unapproved URLs
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (['https:', 'http:', 'mailto:', 'tel:'].includes(parsed.protocol)) {
        shell.openExternal(url);
      }
    } catch (e) {}
    return { action: 'deny' };
  });

  // Disallow navigating the main window away from the local application
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    const isLocal = navigationUrl.startsWith('http://localhost:3000') ||
                    navigationUrl.startsWith('http://127.0.0.1:3000') ||
                    navigationUrl.startsWith('file://');
    if (!isLocal) {
      event.preventDefault();
      try {
        shell.openExternal(navigationUrl);
      } catch (e) {}
    }
  });

  // Release inactive memory when minimized
  mainWindow.on('minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.invalidate();
    }
  });

  // Show window gracefully when ready
  initDatabase(mainWindow);
  initMediaIpc();
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // Ensure window title remains Biddalok by SoftDows
  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    mainWindow.setTitle('Biddalok by SoftDows');
  });

  const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

  if (isDev && process.env.ELECTRON_START_URL) {
    mainWindow.loadURL(process.env.ELECTRON_START_URL);
  } else if (isDev && !app.isPackaged) {
    // If run locally in dev without start url, try local Vite port 3000
    mainWindow.loadURL('http://localhost:3000').catch(() => {
      mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    });
  } else {
    // Production packaged build
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html')).catch((err) => {
      console.error('Failed to load local index.html:', err);
    });
  }

  // DevTools is only enabled in explicit developer builds or when BIDDALOK_DEVTOOLS=true
  const enableDevTools = (!app.isPackaged && isDev) || process.env.BIDDALOK_DEVTOOLS === 'true';

  if (!enableDevTools) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      // Block F12 and Ctrl+Shift+I / Cmd+Option+I
      if (input.key === 'F12' || 
         ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i')) {
        event.preventDefault();
      }
    });
  }

  // Build standard menu with Bangla/English support and zoom controls for easy printing preview
  const viewSubmenu = [
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];

  if (enableDevTools) {
    viewSubmenu.push({
      label: 'Developer Tools (ডেভেলপার টুলস)',
      accelerator: 'F12',
      click: () => {
        if (mainWindow) mainWindow.webContents.toggleDevTools();
      }
    });
  }

  const menuTemplate = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Print (প্রিন্ট করুন)',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            if (mainWindow) mainWindow.webContents.print();
          }
        },
        {
          label: 'Reload (রিলোড)',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (mainWindow) mainWindow.reload();
          }
        },
        { type: 'separator' },
        {
          label: 'Exit (বন্ধ করুন)',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            app.quit();
          }
        }
      ]
    },
    {
      label: 'View',
      submenu: viewSubmenu
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About Biddalok by SoftDows',
          click: () => {
            const { dialog } = require('electron');
            let version = '1.1.0';
            try {
              const pkg = require('../package.json');
              if (pkg && pkg.version) version = pkg.version;
            } catch (e) {}
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'বিদ্যালোক (Biddalok) by SoftDows',
              message: 'বিদ্যালোক (Biddalok) - School & Institution Management System',
              detail: `Developed by:\nAnsar Ahammad\nFounder, SoftDows\n\nMobile: 01813011052\nEmail: ahammadansar75@gmail.com\nWebsite: https://softdows.com/biddalok\n\nVersion: v${version} (Offline-First Official Release)\nCanonical Name: বিদ্যালোক`
            });
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

