// Copies what the app runs from the rest of the repo into apps/desktop/core/, with the same folder
// layout, which is what electron-builder packs: the pages (apps/web/src) and the packages they and
// the Split server use. One codebase: edit the originals, never core/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.join(desktop, '..', '..');
const core = path.join(desktop, 'core');
const PACKAGES = ['i18n', 'model', 'shared', 'split', 'wing'];
const dirs = ['apps/web/src', ...PACKAGES.map((p) => `packages/${p}/src`)];

fs.rmSync(core, { recursive: true, force: true });
for (const dir of dirs) {
  fs.cpSync(path.join(repo, dir), path.join(core, dir), { recursive: true, filter: (f) => !f.endsWith('.test.js') });
}
// The copied files import each other as `#split/…`, `#i18n/…`: give core/ the repo's aliases.
const { imports } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
const staged = Object.fromEntries(Object.entries(imports).filter(([k]) => PACKAGES.includes(k.slice(1, -2))));
fs.writeFileSync(path.join(core, 'package.json'), `${JSON.stringify({ type: 'module', private: true, imports: staged }, null, 2)}\n`);
console.log(`Staged ${dirs.join(', ')} into ${path.relative(repo, core)}/`);
