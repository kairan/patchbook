import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discover, probeTargets, pickWing } from './wing.js';
import { startFakeWing } from './fake-wing.js';

test('Find on network: reconnects only to the remembered console', () => {
  const a = { serial: 'A', ip: '10.0.0.5' };
  const b = { serial: 'B', ip: '10.0.0.6' };
  assert.equal(pickWing([b], 'A'), null); // another console alone on the network: not taken
  assert.equal(pickWing([b, a], 'A'), a);
  assert.equal(pickWing([b], null), b); // nothing remembered yet: the only WING found
  assert.equal(pickWing([a, b], null), null);
});

test('Find on network: asks every network the computer is on, and finds the console', async () => {
  // A Mac on Wi-Fi with the WING on an Ethernet cable (link-local), plus a VPN.
  const { broadcasts, hosts } = probeTargets({
    en0: [{ family: 'IPv4', address: '192.168.1.215', netmask: '255.255.255.0', internal: false }],
    en7: [{ family: 'IPv4', address: '169.254.10.20', netmask: '255.255.0.0', internal: false }],
    utun4: [{ family: 'IPv4', address: '100.73.73.20', netmask: '255.255.255.255', internal: false }],
    lo0: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
  });
  assert.deepEqual(broadcasts, ['255.255.255.255', '192.168.1.255', '169.254.255.255']);
  assert.equal(hosts.length, 253); // the Wi-Fi /24 host by host (not itself); the /16 only by broadcast
  assert.ok(hosts.includes('192.168.1.1') && !hosts.includes('192.168.1.215'));

  const fake = await startFakeWing({ host: '127.0.0.1' });
  const found = await discover({ ms: 800, extraHosts: ['127.0.0.1'] }).finally(() => fake.close());
  assert.ok(found.some((w) => w.name === 'Demo WING' && w.ip === '127.0.0.1'));
});
