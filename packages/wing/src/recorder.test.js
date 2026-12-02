import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recorderModel, cardInputRisk } from './recorder.js';

test('recorders: the page and the server read the WING-LIVE auto input setting the same way', () => {
  const C = '/cards/wlive';
  const base = { '/cards/$type': 'WLIVE', [`${C}/1/$stat/sdstate`]: 'READY', [`${C}/1/$stat/state`]: 'STOP' };
  const cases = [
    [{ [`${C}/autoin`]: 'OFF' }, null],
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'KEEP', [`${C}/auto_stop`]: 'KEEP' }, null],
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'ALT', [`${C}/auto_stop`]: 'KEEP' }, 'ALT'],
    [{ [`${C}/auto_rec`]: 'KEEP', [`${C}/auto_stop`]: 'KEEP' }, null], // autoin didn't answer, but nothing switches
    [{ [`${C}/auto_rec`]: 'ALT' }, 'ALT'],
    [{}, 'UNKNOWN'], // none of the three answered
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'MAIN', [`${C}/auto_stop`]: 'KEEP' }, 'MAIN'], // would take channels off their ALT input
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 2, [`${C}/auto_stop`]: 'KEEP' }, 'UNKNOWN'], // a value Patchbook doesn't know is never taken as safe
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'alt', [`${C}/auto_stop`]: 'KEEP' }, 'UNKNOWN'],
    [{ [`${C}/autoin`]: '1', [`${C}/auto_stop`]: 'KEEP' }, 'UNKNOWN'],
  ];
  for (const [v, risk] of cases) {
    assert.equal(cardInputRisk({ ...base, ...v }), risk);
    const m = recorderModel({ ...base, ...v }, {}, null);
    assert.equal(m.cardBlocked, !!risk);
    assert.equal(m.warnings.some((w) => /ALT/.test(w.text)), !!risk);
  }
});

test('recorders: the main mix on an empty card 2 doesn’t count as recorded', () => {
  const C = '/cards/wlive';
  const v = { '/cards/$type': 'WLIVE', [`${C}/sdlink`]: 'IND', [`${C}/autoin`]: 'OFF', [`${C}/1/$stat/sdstate`]: 'READY', [`${C}/2/$stat/sdstate`]: 'NONE',
    '/io/out/CRD/1/grp': 'A', '/io/out/CRD/1/in': 1, '/io/out/CRD/33/grp': 'MAIN', '/io/out/CRD/33/in': 1 };
  const noMain = (x) => recorderModel(x, {}, null).warnings.some((w) => /not the main mix/.test(w.text));
  assert.equal(noMain(v), true);
  assert.equal(noMain({ ...v, [`${C}/2/$stat/sdstate`]: 'READY' }), false);
  assert.equal(noMain({ ...v, '/io/out/CRD/1/grp': 'OFF' }), false); // card 1 records nothing at all: the "no source" warning says it
});
