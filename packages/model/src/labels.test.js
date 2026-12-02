import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelLabel, outputSourceLabel, sourceLabel, inputsUsed, parseTags } from './labels.js';

test('unnamed channels show the input name, like the console', () => {
  assert.deepEqual(channelLabel('TOM', 'ESTEIRA'), { text: 'TOM', inherited: false });
  assert.deepEqual(channelLabel('', 'BUMBO'), { text: 'BUMBO', inherited: true });
  assert.deepEqual(channelLabel('', ''), { text: '', inherited: false });
  assert.deepEqual(channelLabel('', undefined), { text: '', inherited: false });
});

test('labels: paired outputs, bus-fed inputs, tags', () => {
  assert.equal(outputSourceLabel('BUS', 25, 'A'), 'Bus 13 L');
  assert.equal(outputSourceLabel('MAIN', 4, 'A'), 'Main 2 R');
  assert.equal(sourceLabel('BUS', 23, 'A'), 'Bus 12 L');
  assert.equal(sourceLabel('A', 7, 'A'), 'S32 7');
  assert.deepEqual(parseTags('#D1,#M1,#D16'), { dca: [1, 16], mgrp: [1] });
  const st = { 'A/9': { mode: 'ST' }, 'A/10': { mode: 'ST' } };
  assert.deepEqual(inputsUsed({ grp: 'A', in: 9 }, st), [9, 10]);
  assert.deepEqual(inputsUsed({ grp: 'A', in: 10 }, st), [9, 10]);
});
