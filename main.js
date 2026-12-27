'use strict';

const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;

const PROJECT_FILTERS = [
  { name: 'Scripto Project', extensions: ['scripto'] },
  { name: 'All Files', extensions: ['*'] },
];

let win = null;

// Paths the renderer is allowed to write project data to. Only paths that came
// from a file dialog or from the app's own settings are ever added.
const approvedPaths = new Set();

// ---------------------------------------------------------------- settings --

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const defaultProjectPath = () => path.join(app.getPath('userData'), 'My Series.scripto');

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  try {
    const next = { ...readSettings(), ...patch };
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(next, null, 2));
  } catch (err) {
    console.error('Could not write settings:', err);
  }
}

// ------------------------------------------------------------- file writes --

let tmpCounter = 0;
const tmpName = (file) => `${file}.${process.pid}.${++tmpCounter}.tmp`;

async function writeAtomic(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  await fsp.writeFile(tmp, text, 'utf8');
  try {
    await fsp.rename(tmp, file);
  } catch {
    // Rename can fail on Windows if another process briefly holds the file.
    await fsp.writeFile(file, text, 'utf8');
    await fsp.rm(tmp, { force: true });
  }
}

function writeAtomicSync(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, text, 'utf8');
    fs.rmSync(tmp, { force: true });
  }
}

function assertApproved(file) {
  if (typeof file !== 'string' || !approvedPaths.has(file)) {
    throw new Error(`Refusing to write to an unapproved path: ${file}`);
  }
}

function safeFileName(name, fallback) {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|]+/g, '').trim();
  return cleaned || fallback;
}

// --------------------------------------------------------------------- IPC --

ipcMain.handle('project:load-initial', async () => {
  const { lastFile } = readSettings();
  for (const file of [lastFile, defaultProjectPath()]) {
    if (!file) continue;
    try {
      const data = await fsp.readFile(file, 'utf8');
      approvedPaths.add(file);
      writeSettings({ lastFile: file });
      return { path: file, data };
    } catch {
      // Missing or unreadable: try the next candidate.
    }
  }
  const file = defaultProjectPath();
  approvedPaths.add(file);
  writeSettings({ lastFile: file });
  return { path: file, data: null };
});

ipcMain.handle('project:save', async (_event, file, data) => {
  assertApproved(file);
  await writeAtomic(file, data);
  return true;
});

ipcMain.on('project:save-sync', (event, file, data) => {
  try {
    assertApproved(file);
    writeAtomicSync(file, data);
    event.returnValue = true;
  } catch (err) {
    console.error('Sync save failed:', err);
    event.returnValue = false;
  }
});

ipcMain.handle('project:open', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Open Project',
    properties: ['openFile'],
    filters: PROJECT_FILTERS,
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const file = result.filePaths[0];
  const data = await fsp.readFile(file, 'utf8');
  return { path: file, data };
});

// The renderer calls this once it has parsed an opened file successfully.
ipcMain.handle('project:adopt', async (_event, file) => {
  approvedPaths.add(file);
  writeSettings({ lastFile: file });
  return true;
});

ipcMain.handle('project:save-as', async (_event, data, opts = {}) => {
  const result = await dialog.showSaveDialog(win, {
    title: opts.title || 'Save Project As',
    defaultPath: path.join(
      app.getPath('documents'),
      `${safeFileName(opts.name, 'My Series')}.scripto`,
    ),
    filters: PROJECT_FILTERS,
  });
  if (result.canceled || !result.filePath) return null;
  await writeAtomic(result.filePath, data);
  approvedPaths.add(result.filePath);
  writeSettings({ lastFile: result.filePath });
  return result.filePath;
});

ipcMain.handle('export:text', async (_event, { name, content, extension, label }) => {
  const result = await dialog.showSaveDialog(win, {
    title: `Export ${label}`,
    defaultPath: path.join(app.getPath('documents'), `${safeFileName(name, 'Episode')}.${extension}`),
    filters: [{ name: label, extensions: [extension] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fsp.writeFile(result.filePath, content, 'utf8');
  return result.filePath;
});

ipcMain.handle('export:pdf', async (_event, { name, html }) => {
  const result = await dialog.showSaveDialog(win, {
    title: 'Export PDF',
    defaultPath: path.join(app.getPath('documents'), `${safeFileName(name, 'Episode')}.pdf`),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return null;

  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, javascript: false },
  });
  try {
    await pdfWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdf = await pdfWin.webContents.printToPDF({
      pageSize: 'Letter',
      printBackground: true,
      margins: { top: 1, bottom: 1, left: 0, right: 0 }, // left and right come from the page's padding
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate:
        '<div style="width:100%;font-family:Courier New,monospace;font-size:9pt;text-align:right;padding-right:0.75in;"><span class="pageNumber"></span>.</div>',
    });
    await fsp.writeFile(result.filePath, pdf);
    return result.filePath;
  } finally {
    pdfWin.destroy();
  }
});

// -------------------------------------------------------------------- menu --

function send(action) {
  win?.webContents.send('menu', action);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'New Project…', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: 'Save Project As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('saveAs') },
        { type: 'separator' },
        { label: 'Export Episode as Fountain…', click: () => send('exportFountain') },
        { label: 'Export Episode as PDF…', accelerator: 'CmdOrCtrl+P', click: () => send('exportPdf') },
        { label: 'Export Episode Subtitles…', click: () => send('exportSubtitles') },
        { label: 'Export Episode for Unreal…', click: () => send('exportUnreal') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        // Shown in the menu, but the keys themselves are handled in the page so
        // text fields keep their own native undo.
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', registerAccelerator: false, click: () => send('undo') },
        {
          label: 'Redo',
          accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y',
          registerAccelerator: false,
          click: () => send('redo'),
        },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '&View',
      submenu: [
        { label: 'Series', accelerator: 'CmdOrCtrl+1', click: () => send('section:series') },
        { label: 'Characters', accelerator: 'CmdOrCtrl+2', click: () => send('section:characters') },
        { label: 'Locations', accelerator: 'CmdOrCtrl+3', click: () => send('section:locations') },
        { label: 'Episodes', accelerator: 'CmdOrCtrl+4', click: () => send('section:episodes') },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+B', click: () => send('toggleSidebar') },
        { type: 'separator' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: '&Help',
      submenu: [{ label: 'Keyboard Shortcuts', accelerator: 'F1', click: () => send('shortcuts') }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ window --

function createWindow() {
  const { bounds } = readSettings();
  win = new BrowserWindow({
    icon: path.join(__dirname, 'src', 'icons', 'icon-512.png'), // Windows taskbar and Linux; macOS uses the bundle's icon
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 820,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 820,
    minHeight: 520,
    backgroundColor: '#1e1e1e',
    title: 'Scripto',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win.show());
  win.on('close', () => {
    if (!win.isMinimized() && !win.isMaximized()) writeSettings({ bounds: win.getBounds() });
  });
  win.on('closed', () => {
    win = null;
  });

  win.loadFile(path.join(__dirname, 'src', 'index.html'));
}

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
