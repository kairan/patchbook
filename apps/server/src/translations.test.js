import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { translator, msg, showMsg } from '#i18n/i18n.js';
import { readConsole, diffSnapshots } from '#wing/patch.js';
import { fakeConsole } from '#wing/fake-wing.js';
import { checkConsole, storedText } from './fixes.js';
import { readRecorder, recorderModel } from '#wing/recorder.js';

let fake, wing, sim;
before(async () => { sim = await fakeConsole(); ({ fake, wing } = sim); });
after(() => sim.close());

test('the server speaks Portuguese: findings, recorder warnings and stored history', async () => {
  const pt = translator(undefined);
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap, pt);
  assert.ok(findings.some((f) => f.title === 'Gates que abrem devagar ou fecham de repente'));
  const r = await readRecorder(wing);
  assert.ok(recorderModel(r.v, r.v, snap, pt).warnings.some((w) => /^Cartão SD 1: as faixas/.test(w.text)));

  // History keeps English text for old readers and is shown in the reader's language.
  const prev = structuredClone(snap);
  prev.sources['A/1'].phantom = 0;
  snap.sources['A/1'].phantom = 1;
  const [c] = diffSnapshots(prev, snap).filter((x) => x.kind === 'phantom');
  assert.equal(c.text, 'S32 1 48V turned ON');
  assert.equal(showMsg(pt, c), 'S32 1 48V LIGADO');

  // A fix applied from a Portuguese page is stored so an English reader sees it in English, and back.
  const en = (await checkConsole(wing, snap)).findings.flatMap((f) => f.changes);
  const [one] = findings.flatMap((f) => f.changes).filter((c) => c.label !== en.find((x) => x.address === c.address)?.label);
  assert.ok(one, 'the demo has a fix whose label differs between languages');
  const fixed = msg('Fixed: {what}: {from} → {to}', storedText(one));
  assert.ok(fixed.text.startsWith(`Fixed: ${en.find((x) => x.address === one.address).label}: `), fixed.text);
  assert.ok(showMsg(pt, fixed).includes(one.label), showMsg(pt, fixed));
  for (const ch of findings.flatMap((f) => f.changes)) {
    const e = en.find((x) => x.address === ch.address);
    assert.equal(translator('en')('{what}|{from}|{to}', storedText(ch)), `${e.label}|${e.fromText}|${e.toText}`, ch.address);
  }
});
