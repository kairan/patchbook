import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translator, msg, showMsg } from './i18n.js';
import { PT } from './pt.js';

test('Portuguese by default, English on request; placeholders match', async () => {
  const pt = translator(undefined);
  assert.equal(pt('Sync from WING'), 'Ler da WING');
  assert.equal(pt('{n} tracks', { n: 32 }), '32 faixas');
  assert.equal(translator('en')('Sync from WING'), 'Sync from WING');
  assert.equal(pt('Something new'), 'Something new'); // untranslated text falls back to English
  // Placeholders must match between English and Portuguese.
  const ph = (x) => [...x.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  for (const [en, tr] of Object.entries(PT)) assert.equal(ph(tr), ph(en), en);

  assert.equal(showMsg(pt, { text: 'old entry' }), 'old entry');
  assert.equal(showMsg(pt, msg('{what} renamed “{from}” → “{to}”', { what: 'Ch 1', from: { t: 'blank' }, to: 'BUMBO' })), 'Ch 1 renomeado “vazio” → “BUMBO”');
});
