const { app, BrowserWindow, ipcMain, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { Scanner } = require('./src/scanner');

const scanner = new Scanner();
let win = null;
let timer = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    backgroundColor: '#06070c',
    title: 'Agent Watch',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => win.webContents.send('win:state', { maximized: true }));
  win.on('unmaximize', () => win.webContents.send('win:state', { maximized: false }));
  // Never navigate the app window away; open links externally.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function tick() {
  try { scanner.scan(); } catch (e) { console.error('scan failed', e); }
  if (win && !win.isDestroyed()) win.webContents.send('snapshot', scanner.snapshot());
}

app.whenReady().then(() => {
  createWindow();
  win.webContents.once('did-finish-load', tick);
  timer = setInterval(tick, 1200);

  ipcMain.handle('win:minimize', () => win.minimize());
  ipcMain.handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
  ipcMain.handle('win:close', () => win.close());
  ipcMain.handle('copy', (_e, text) => clipboard.writeText(String(text)));
  ipcMain.handle('openFolder', (_e, dir) => {
    const d = String(dir || '');
    if (d && fs.existsSync(d) && fs.statSync(d).isDirectory()) return shell.openPath(d);
    return 'not a folder';
  });
  ipcMain.handle('refresh', tick);

  // Dev aid: AGENT_WATCH_SHOT=out.png npm start  -> saves a screenshot after 4s and quits.
  if (process.env.AGENT_WATCH_SHOT) {
    setTimeout(async () => {
      if (process.env.AGENT_WATCH_DRAWER) { await win.webContents.executeJavaScript("document.querySelector('.card')?.click()"); await new Promise((r) => setTimeout(r, 700)); }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.AGENT_WATCH_SHOT, img.toPNG());
      app.quit();
    }, 4000);
  }
});

app.on('window-all-closed', () => { clearInterval(timer); app.quit(); });
