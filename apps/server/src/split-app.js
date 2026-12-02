// Split tracks on its own, in the browser: `npm run split` (the desktop app in apps/desktop is the
// same thing in its own window). Only Split tracks and Join tracks; no console needed.
// Settings and the split log are kept in data/split-app.json.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSplitServer } from '#split/server.js';
import { macChooseFolder } from '#split/os-tools.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..'); // the repo
const app = await startSplitServer({
  root: ROOT,
  dataFile: path.join(ROOT, 'data', 'split-app.json'),
  port: Number(process.env.PORT) || 4546,
  chooseFolder: process.platform === 'darwin' ? macChooseFolder : null,
});
console.log(`\nPatchbook · Split tracks is running: ${app.url}\n`);
