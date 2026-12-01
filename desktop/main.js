// Ludo League for Windows (Electron).
// Opens the Ludo League server for online play; falls back to the bundled web client
// (offline games vs the computer) when the server can't be reached or isn't set yet.
const { app, BrowserWindow, protocol, ipcMain, shell, Menu } = require('electron');
const fs = require('fs');
const path = require('path');

const LOCAL_ORIGIN = 'app://ludo';
const WEB_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'public');
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

function defaultServer() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'server.json'), 'utf8')).serverUrl || ''; } catch { return ''; }
}
function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8')); } catch { return {}; }
}
function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(next, null, 2));
  return next;
}
function serverUrl() {
  const s = readSettings();
  const u = (s.serverUrl !== undefined ? s.serverUrl : defaultServer()) || '';
  return u.trim().replace(/\/+$/, '');
}

let win = null;
let showingLocal = false;

function loadStart() {
  const server = serverUrl();
  if (!server) return loadLocal();
  showingLocal = false;
  win.loadURL(`${server}/`).catch(() => {});
}
function loadLocal() {
  showingLocal = true;
  win.loadURL(`${LOCAL_ORIGIN}/index.html`).catch(() => {});
}

function isAllowedUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'app:') return true;
    const server = serverUrl();
    return !!server && u.host === new URL(server).host;
  } catch { return false; }
}

function createWindow() {
  const settings = readSettings();
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 560,
    backgroundColor: '#121212',
    title: 'Ludo League',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => {
    win.maximize();
    if (settings.fullscreen) win.setFullScreen(true);
    win.show();
  });

  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (isMainFrame && !showingLocal && code !== -3 /* aborted */) loadLocal();
  });
  win.webContents.on('did-navigate', (_e, _url, status) => {
    if (!showingLocal && status >= 500) loadLocal();
  });
  // External links (WhatsApp, email, websites) open in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAllowedUrl(url)) {
      e.preventDefault();
      if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
    }
  });
  // Keyboard: F11 full screen, Esc leaves full screen, F5 reload, Ctrl+Shift+I dev tools.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { setFullscreen(!win.isFullScreen()); e.preventDefault(); }
    else if (input.key === 'Escape' && win.isFullScreen()) { setFullscreen(false); }
    else if (input.key === 'F5') { showingLocal ? loadStart() : win.webContents.reload(); e.preventDefault(); }
    else if (input.control && input.shift && input.key.toLowerCase() === 'i') { win.webContents.toggleDevTools(); e.preventDefault(); }
  });

  loadStart();
}

function setFullscreen(on) {
  if (!win) return;
  win.setFullScreen(!!on);
  writeSettings({ fullscreen: !!on });
}

ipcMain.on('ll:get-server', (e) => { e.returnValue = serverUrl(); });
ipcMain.on('ll:version', (e) => { e.returnValue = app.getVersion(); });
ipcMain.on('ll:is-fullscreen', (e) => { e.returnValue = !!win?.isFullScreen(); });
ipcMain.on('ll:set-fullscreen', (_e, on) => setFullscreen(on));
ipcMain.on('ll:reconnect', () => loadStart());
ipcMain.on('ll:set-server', (_e, url) => {
  let v = String(url || '').trim();
  if (v && !/^https?:\/\//i.test(v)) v = `https://${v}`;
  writeSettings({ serverUrl: v });
  loadStart();
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    // Serve the bundled web client on app://ludo/. There is no server here, so /api and /ws
    // answer 503 and the client switches to offline mode.
    protocol.handle('app', async (request) => {
      const url = new URL(request.url);
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.startsWith('/api/') || pathname === '/ws') {
        return new Response('{"error":"offline"}', { status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
      if (pathname === '/' || pathname === '') pathname = '/index.html';
      const file = path.normalize(path.join(WEB_ROOT, pathname));
      if (!file.startsWith(WEB_ROOT)) return new Response('Forbidden', { status: 403 });
      try {
        const body = await fs.promises.readFile(file);
        return new Response(body, { headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });

    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
