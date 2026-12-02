import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, nativeValue } from './osc.js';

test('OSC encode/decode round-trip', () => {
  const buf = encode('/ch/1/name', [{ type: 's', value: 'Pastor' }, { type: 'f', value: 0.5 }, { type: 'i', value: 7 }]);
  assert.equal(buf.length % 4, 0);
  const msg = decode(buf);
  assert.equal(msg.address, '/ch/1/name');
  assert.deepEqual(msg.args, ['Pastor', 0.5, 7]);
  assert.equal(nativeValue(msg), 7);
});
