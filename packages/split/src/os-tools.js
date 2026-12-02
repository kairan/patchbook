// What the computer itself does for Split tracks: eject a card and (in the web app on a Mac) open
// the system's folder window. Each OS does these its own way; the desktop app has Electron's dialog.
import { execFile } from 'node:child_process';

const run = (cmd, args, timeout = 30000) => new Promise((resolve) => execFile(cmd, args, { timeout }, (err, stdout, stderr) => resolve({ err, out: String(stdout).trim(), text: `${stdout}${stderr}`.trim() })));

/**
 * Can this computer eject a card from here? Mac: diskutil. Linux: udisksctl (the desktop's own
 * eject). Windows: no reliable command (the menu verb has a different name in each language), so
 * the page says to use the File Explorer instead.
 */
export const canEject = () => process.platform === 'darwin' || process.platform === 'linux';

/** Ejects the card mounted at `mountPath`. Returns null when done, or the computer's error text. */
export async function ejectCard(mountPath) {
  if (process.platform === 'darwin') {
    const r = await run('diskutil', ['eject', mountPath]);
    return r.err ? (r.text || r.err.message) : null;
  }
  if (process.platform === 'linux') {
    const dev = await run('findmnt', ['-n', '-o', 'SOURCE', '--target', mountPath]);
    if (dev.err || !dev.out.startsWith('/dev/')) return dev.err && dev.text ? dev.text : 'not a removable disk';
    const r = await run('udisksctl', ['unmount', '-b', dev.out]);
    if (r.err) return r.text || r.err.message;
    await run('udisksctl', ['power-off', '-b', dev.out]); // the reader may not support it: unmounted is enough
    return null;
  }
  return 'not supported on this computer';
}

/** The Mac's own folder window (Finder's), for the web app. { path } | { cancelled } | { error }. */
export function macChooseFolder(start, prompt) {
  const q = (x) => `"${String(x).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const script = `activate\nPOSIX path of (choose folder with prompt ${q(prompt)} default location (POSIX file ${q(start)}))`;
  return new Promise((resolve) => execFile('osascript', ['-e', script], { timeout: 10 * 60e3 }, (err, stdout, stderr) => {
    if (err) return resolve(/-128/.test(stderr) ? { cancelled: true } : { error: (stderr || err.message).trim() });
    resolve({ path: stdout.trim().replace(/\/$/, '') || '/' });
  }));
}
