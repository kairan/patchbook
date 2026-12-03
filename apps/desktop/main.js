// Patchbook Split: the desktop app (macOS, Windows, Linux) for Split tracks and Join tracks only.
// It runs the same code as Patchbook's "Split tracks" tab (packages/split, apps/web/src/tabs/split.js),
// copied into core/ by scripts/stage.mjs, on a small server that only this computer can reach, and
// shows it in its own window. It only reads cards and folders, and (optional) the track names from a WING.
import { app, BrowserWindow, dialog, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSplitServer } from '#split/server.js';
import { translator } from '#i18n/i18n.js';

const core = path.join(path.dirname(fileURLToPath(import.meta.url)), 'core');

// One window: opening the app again brings it to the front. The second copy stops here, before it
// starts a server on the same data file.
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null;
let server = null;
let quitting = false;
let stopping = false; // cancelled on quit: waiting for the jobs to delete what they wrote

// The page keeps its language choice; before the page has one, follow the computer's language.
async function pageLang() {
  try { return (await win?.webContents.executeJavaScript("localStorage.getItem('patchbook.lang')")) || app.getLocale(); } catch { return app.getLocale(); }
}

/** The system's folder window, for the page's "Choose…" buttons. */
async function chooseFolder(start, prompt) {
  const r = await dialog.showOpenDialog(win, { title: prompt, message: prompt, defaultPath: start, properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return { cancelled: true };
  return { path: r.filePaths[0] };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 860, minWidth: 420, minHeight: 400,
    title: 'Patchbook Split',
    backgroundColor: '#121418',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.removeMenu?.(); // Windows/Linux: no menu bar (macOS keeps the app menu, with copy and paste)
  win.loadURL(server.url);

  // Only the app's own page in the window; any other link opens in the browser.
  const own = (url) => url.startsWith(`${server.url}/`) || url === server.url;
  win.webContents.on('will-navigate', (e, url) => { if (!own(url)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url) && !own(url)) shell.openExternal(url); return { action: 'deny' }; });

  // Closing while a split or join runs: ask first. Quitting cancels it (what was written so far is deleted).
  win.on('close', async (e) => {
    if (quitting) return;
    if (stopping) return e.preventDefault();
    if (!server.service.busy()) return;
    e.preventDefault();
    const t = translator(await pageLang());
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: [t('Keep working'), t('Quit and cancel it')],
      defaultId: 0, cancelId: 0,
      message: t('A split or join is still running.'),
      detail: t('If you quit now, it is cancelled and what was written so far is deleted. The card or stick is not touched.'),
    });
    if (response !== 1 || stopping) return;
    stopping = true;
    server.service.cancelAll();
    // Quit once the workers have stopped and deleted their partial files (a minute at most).
    const until = Date.now() + 60e3;
    while (server.service.busy() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    quitting = true;
    app.quit();
  });
  win.on('closed', () => { win = null; });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  server = await startSplitServer({
    root: core,
    dataFile: path.join(app.getPath('userData'), 'split-app.json'),
    port: Number(process.env.PATCHBOOK_SPLIT_PORT) || 0, // fixed only for testing; any free port otherwise
    chooseFolder,
  });
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); }); // macOS: click on the Dock icon
  if (app.commandLine.hasSwitch('smoke-test')) smokeTest();
});

// `--smoke-test` (CI and after a build): open the page, check it drew the Split and Join sections
// without errors, print the result and quit (exit code 1 on a problem).
function smokeTest() {
  const errors = [];
  win.setContentSize(1100, 900); // a headless screen is small
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  win.webContents.once('did-finish-load', () => setTimeout(async () => {
    const page = await win.webContents.executeJavaScript(`({ title: document.title, split: !!document.querySelector('#splitCards'), join: !!document.querySelector('#joinBox'), text: document.querySelector('#view-split').innerText.slice(0, 200) })`).catch((err) => ({ error: err.message }));
    const ok = page.split && page.join && !errors.length;
    console.log(JSON.stringify({ ok, version: app.getVersion(), page, errors }, null, 2));
    const shot = app.commandLine.getSwitchValue('smoke-shot'); // --smoke-shot=file.png: a picture of the window
    if (shot) (await import('node:fs')).writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
    quitting = true;
    app.exit(ok ? 0 : 1);
  }, 2000));
}

// A small tool: closing the window quits, on every system.
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { server?.close(); });
