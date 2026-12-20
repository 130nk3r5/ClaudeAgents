// Renders assets/icon.svg to assets/icon.png (1024x1024, transparent) using Electron's offscreen renderer.
// Run with: npm run icon
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZE = 1024;
const svg = fs.readFileSync(path.join(__dirname, '..', 'assets', 'icon.svg'), 'utf8');
const out = path.join(__dirname, '..', 'assets', 'icon.png');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: SIZE, height: SIZE, show: false, frame: false, transparent: true, useContentSize: true,
    webPreferences: { offscreen: true },
  });
  let last = null;
  win.webContents.on('paint', (_e, _dirty, image) => { last = image; });
  win.webContents.on('did-finish-load', () => setTimeout(() => {
    if (!last) { win.webContents.invalidate(); return setTimeout(save, 800); }
    save();
  }, 800));
  function save() {
    if (!last) { console.error('no frame painted'); return app.exit(1); }
    const sz = last.getSize();
    const img = sz.width === SIZE && sz.height === SIZE ? last : last.resize({ width: SIZE, height: SIZE, quality: 'best' });
    fs.writeFileSync(out, img.toPNG());
    console.log(`wrote ${out} (${img.getSize().width}x${img.getSize().height})`);
    app.quit();
  }
  const html = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden"><div style="width:${SIZE}px;height:${SIZE}px">${svg.replace("<svg ", "<svg style=\"display:block;width:100%;height:100%\" ")}</div></body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  setTimeout(() => { console.error('timed out rendering icon'); app.exit(1); }, 15000);
});
