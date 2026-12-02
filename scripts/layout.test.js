// Keeps the layout honest (see AGENTS.md "Where code lives"): who may import what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const { imports: ALIASES } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// Run in the browser as well as in Node: no node: modules, and only other browser code.
const BROWSER = ['apps/web/src', 'packages/i18n/src', 'packages/model/src'];
const BROWSER_ALIASES = ['#i18n/', '#model/'];

function sources(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return sources(rel);
    return /\.m?js$/.test(e.name) ? [rel] : [];
  });
}
const specifiers = (file) => [...fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/(?:^import\b[^'"]*?\bfrom\s*|^import\s*|\bimport\()\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
const owner = (file) => file.split('/').slice(0, 3).join('/'); // e.g. packages/split/src
const all = [...fs.readdirSync(path.join(ROOT, 'apps')).map((a) => `apps/${a}/src`), ...fs.readdirSync(path.join(ROOT, 'packages')).map((p) => `packages/${p}/src`)]
  .filter((d) => fs.existsSync(path.join(ROOT, d))).flatMap(sources);

test('layout: relative imports stay in their own folder, other packages go through #aliases', () => {
  for (const file of all) {
    for (const s of specifiers(file)) {
      if (s.startsWith('.')) {
        const target = path.relative(ROOT, path.join(ROOT, path.dirname(file), s)).split(path.sep).join('/');
        assert.ok(target.startsWith(`${owner(file)}/`), `${file} imports ${s}: use a #alias from package.json for another package`);
      } else if (s.startsWith('#')) {
        assert.ok(`${s.split('/')[0]}/*` in ALIASES, `${file} imports ${s}: no such alias in package.json "imports"`);
      }
    }
  }
});

test('layout: packages never import from apps, and browser code never imports Node-only code', () => {
  for (const file of all) {
    const browser = BROWSER.includes(owner(file)) && !file.endsWith('.test.js'); // tests run in Node
    for (const s of specifiers(file)) {
      assert.ok(!s.includes('apps/'), `${file} imports ${s}: packages and apps never reach into an app`);
      if (browser && !s.startsWith('.')) {
        assert.ok(BROWSER_ALIASES.some((a) => s.startsWith(a)), `${file} runs in the browser but imports ${s}`);
      }
    }
  }
});
