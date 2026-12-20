const { app, BrowserWindow, ipcMain, shell, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Scanner } = require('./src/scanner');
const { Team } = require('./src/team');
const { SessionManager } = require('./src/sessions');
const { deleteSession } = require('./src/cleanup');

const scanner = new Scanner();
const sessions = new SessionManager();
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
    icon: path.join(__dirname, 'assets', 'icon.png'),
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
  if (!win || win.isDestroyed()) return;
  const snap = scanner.snapshot();
  for (const s of snap.sessions) s.conn = sessions.status(s.sessionId);
  win.webContents.send('snapshot', snap);
}

if (process.platform === 'win32') app.setAppUserModelId('com.agentwatch.app');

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

  // Team: roles live in userData (seeded from ./team) so edits survive app updates.
  const team = new Team(path.join(app.getPath('userData'), 'team'), path.join(__dirname, 'team'));
  const safe = (fn) => async (_e, ...a) => { try { return { ok: true, data: await fn(...a) }; } catch (err) { return { ok: false, error: err.message }; } };
  ipcMain.handle('team:list', safe(() => team.list()));

  // Sessions: chat history comes from the transcript; live state from the app-owned process.
  sessions.on('live', (v) => { if (win && !win.isDestroyed()) win.webContents.send('live', v); });
  ipcMain.handle('chat:get', safe((id) => ({ ...scanner.chat(id), live: sessions.views().find((v) => v.id === id) || null })));
  ipcMain.handle('session:start', safe((opts) => sessions.start(opts)));
  ipcMain.handle('session:send', safe((opts) => {
    const s = scanner.session(opts.id);
    return sessions.send({ ...opts, cwd: opts.cwd || (s && s.cwd) });
  }));
  ipcMain.handle('session:fork', safe((opts) => {
    const s = scanner.session(opts.id);
    return sessions.fork({ ...opts, cwd: s && s.cwd });
  }));
  ipcMain.handle('session:respond', safe((id, requestId, decision) => sessions.respond(id, requestId, decision)));
  ipcMain.handle('session:interrupt', safe((id) => sessions.interrupt(id)));
  ipcMain.handle('session:mode', safe((id, mode) => sessions.setMode(id, mode)));
  ipcMain.handle('session:disconnect', safe((id) => sessions.disconnect(id)));

  // Delete sessions by moving their files to the Recycle Bin. Running sessions are skipped.
  ipcMain.handle('session:delete', safe(async (ids, opts = {}) => {
    ids = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String))];
    const snap = scanner.snapshot();
    const byId = new Map(snap.sessions.map((s) => [s.sessionId, s]));
    if (opts.confirm) {
      const one = ids.length === 1 && byId.get(ids[0]);
      const r = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Move to Recycle Bin', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        title: 'Delete session',
        message: one ? `Delete "${one.title}"?` : `Delete ${ids.length} sessions?`,
        detail: 'The transcript, subagent logs and file history go to the Recycle Bin, so you can restore them from there.',
      });
      if (r.response !== 0) return { cancelled: true, deleted: [], skipped: [] };
    }
    const deleted = [], skipped = [];
    let bytes = 0;
    for (const id of ids) {
      const s = byId.get(id), raw = scanner.session(id);
      if (!s || !raw) { skipped.push({ id, reason: 'not found' }); continue; }
      const conn = sessions.status(id);
      if (conn && conn !== 'app') { skipped.push({ id, title: s.title, reason: `open in ${conn === 'background' ? 'a background process' : 'a terminal'}` }); continue; }
      if (s.status === 'running' || s.status === 'thinking') { skipped.push({ id, title: s.title, reason: 'still working' }); continue; }
      try {
        await sessions.release(id);
        const r = await deleteSession({ root: scanner.root, transcript: raw.file, trash: (p) => shell.trashItem(p) });
        bytes += r.bytes;
        deleted.push(id);
      } catch (err) { skipped.push({ id, title: s.title, reason: err.message }); }
    }
    tick();
    return { deleted, skipped, bytes };
  }));
  ipcMain.handle('team:save', safe((role, original) => team.save(role, original)));
  ipcMain.handle('team:remove', safe((name) => team.remove(name)));
  ipcMain.handle('team:reset', safe(() => team.reset()));
  ipcMain.handle('team:launch', safe((opts) => team.launch(opts)));
  ipcMain.handle('team:pickFolder', safe(async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the project the team will work in', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  }));

  // Dev aid: AGENT_WATCH_SHOT=out.png [AGENT_WATCH_JS="setView('team')"] npm start -> runs the JS, saves a screenshot, quits.
  if (process.env.AGENT_WATCH_SHOT) {
    setTimeout(async () => {
      if (process.env.AGENT_WATCH_JS) { await win.webContents.executeJavaScript(process.env.AGENT_WATCH_JS); await new Promise((r) => setTimeout(r, Number(process.env.AGENT_WATCH_WAIT || 900))); }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.AGENT_WATCH_SHOT, img.toPNG());
      app.quit();
    }, 4000);
  }
});

app.on('window-all-closed', () => { clearInterval(timer); sessions.shutdown(); app.quit(); });
