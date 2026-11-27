import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, nativeValue } from '../lib/osc.js';
import { WingClient, discover, probeTargets, pickWing } from '../lib/wing.js';
import { readConsole, diffSnapshots } from '../lib/patch.js';
import { checkConsole, applyChanges, undoChanges, storedText } from '../lib/fixes.js';
import { mixModel } from '../public/mix.js';
import { readImage } from '../lib/image.js';
import { readRecorder, recorderModel, recorderAction, cardInputRisk } from '../lib/recorder.js';
import { translator, msg, showMsg } from '../public/i18n.js';
import { PT } from '../public/i18n-pt.js';
import { identityPlan, normalizePlan, moveSlot, planSteps, planIsEmpty } from '../public/plan.js';
import { startFakeWing } from '../tools/fake-wing.js';
import { channelLabel, outputSourceLabel, sourceLabel, inputsUsed, parseTags } from '../public/labels.js';

test('OSC encode/decode round-trip', () => {
  const buf = encode('/ch/1/name', [{ type: 's', value: 'Pastor' }, { type: 'f', value: 0.5 }, { type: 'i', value: 7 }]);
  assert.equal(buf.length % 4, 0);
  const msg = decode(buf);
  assert.equal(msg.address, '/ch/1/name');
  assert.deepEqual(msg.args, ['Pastor', 0.5, 7]);
  assert.equal(nativeValue(msg), 7);
});

test('unnamed channels show the input name, like the console', () => {
  assert.deepEqual(channelLabel('TOM', 'ESTEIRA'), { text: 'TOM', inherited: false });
  assert.deepEqual(channelLabel('', 'BUMBO'), { text: 'BUMBO', inherited: true });
  assert.deepEqual(channelLabel('', ''), { text: '', inherited: false });
  assert.deepEqual(channelLabel('', undefined), { text: '', inherited: false });
});

let fake, wing;
before(async () => {
  fake = await startFakeWing({ host: '127.0.0.1' });
  wing = new WingClient();
  await wing.start();
  wing.setHost('127.0.0.1');
});
after(() => { wing.close(); fake.close(); });

test('reads channels and S32 inputs from the console', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  assert.equal(snap.console.name, 'Demo WING');
  assert.equal(snap.channels.length, 40);
  const ch1 = snap.channels[0];
  assert.equal(ch1.name, 'Pastor');
  assert.deepEqual(ch1.src, { grp: 'A', in: 1 });
  assert.equal(snap.sources['A/1'].phantom, 1);
  assert.equal(snap.channels[32].src.grp, 'USB');
  assert.equal(snap.sources['USB/1'].name, 'Walk-in L');
  assert.equal(Object.keys(snap.sources).filter((k) => k.startsWith('A/')).length, 32);
});

test('diff reports renames, re-patches and 48V changes', async () => {
  const before = await readConsole(wing, { stageboxPort: 'A' });
  fake.params.set('/ch/2/name', ['s', 'Lead Vox']);
  fake.params.set('/ch/3/in/conn/in', ['i', 27]);
  fake.params.set('/io/in/A/20/vph', ['i', 1]);
  const after = await readConsole(wing, { stageboxPort: 'A' });
  const texts = diffSnapshots(before, after).map((c) => c.text);
  assert.ok(texts.some((t) => t.includes('Ch 2 renamed “Worship Ld” → “Lead Vox”')), texts.join('\n'));
  assert.ok(texts.some((t) => t.includes('input moved S32 3 → S32 27')), texts.join('\n'));
  assert.ok(texts.some((t) => t === 'S32 20 48V turned ON'), texts.join('\n'));
  assert.equal(diffSnapshots(after, after).length, 0);
});

test('reads buses, mains, sends, outputs, effects, DCAs and aux inputs', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  assert.equal(snap.buses[0].name, 'Wedge Pastor');
  assert.equal(snap.buses[0].mono, 1);
  assert.deepEqual(snap.channels[0].sends[0], { on: 1, lvl: 0, mode: 'PRE' });
  assert.equal(snap.buses[12].inserts.pre, 'FX1');
  assert.equal(snap.fx[0].model, 'PLATE');
  assert.equal(snap.mains[1].delay, 4.5);
  assert.equal(snap.dcas[0].name, 'Vocals');
  assert.equal(snap.muteGroups[2].mute, 1);
  assert.equal(snap.aux[0].name, 'Laptop');
  const out1 = snap.outputs.find((o) => o.grp === 'A' && o.n === 1);
  assert.equal(outputSourceLabel(out1.src.grp, out1.src.in, 'A'), 'Bus 1 L');
  assert.deepEqual(inputsUsed(snap.channels[16].src, snap.sources), [17, 18]);
  assert.equal(snap.channels[38].sends, undefined, 'unused channels skip the detail read');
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

test('fixes: check, apply with read-back, refuse stale changes, undo', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap);
  const sub = findings.find((f) => f.id === 'voices-in-sub');
  assert.equal(sub.status, 'fixable');
  assert.ok(sub.changes.some((c) => c.address === '/ch/1/main/2/on' && c.from === 1 && c.to === 0), JSON.stringify(sub.changes));
  assert.equal(findings.find((f) => f.id === 'maxed-sends').status, 'ok');

  // A value changed on the desk after the check: nothing is written.
  const plan = sub.changes.slice(0, 2);
  fake.params.set(plan[0].address, ['i', 0]);
  const stale = await applyChanges(wing, snap, plan);
  assert.equal(stale.ok, false);
  assert.match(stale.error, /Changed on the desk/);
  assert.equal(fake.params.get(plan[1].address)[1], 1, 'second change must not have been written');
  fake.params.set(plan[0].address, ['i', 1]);

  const res = await applyChanges(wing, snap, plan);
  assert.equal(res.ok, true, res.error);
  for (const c of plan) assert.equal(fake.params.get(c.address)[1], 0);
  assert.equal(fake.params.get('/ch/40/gate/thr')?.[1] ?? -40, -40, 'safety test must leave the spare channel as it was');

  const undo = await undoChanges(wing, res.applied);
  assert.equal(undo.restored.length, 2);
  for (const c of plan) assert.equal(fake.params.get(c.address)[1], 1);
});

test('fixes: two findings never target the same setting', async () => {
  // Ch 9 and 10 share a mic; ch 10's gate is both slow (fix #2) and different from ch 9's (fix #8).
  fake.params.set('/ch/10/in/conn/in', ['i', 9]);
  for (const [ch, thr, att] of [[9, -20, 10], [10, -30, 50]]) {
    fake.params.set(`/ch/${ch}/gate/on`, ['i', 1]);
    fake.params.set(`/ch/${ch}/gate/thr`, ['f', thr]);
    fake.params.set(`/ch/${ch}/gate/att`, ['f', att]);
  }
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap);
  const addrs = findings.flatMap((f) => f.changes.map((c) => c.address));
  assert.equal(new Set(addrs).size, addrs.length, `duplicate targets: ${addrs.join(', ')}`);
  const att = findings.find((f) => f.id === 'gate-timing').changes.find((c) => c.address === '/ch/10/gate/att');
  assert.equal(att.to, 1);
  assert.ok(findings.find((f) => f.id === 'split-gates').items.some((i) => i.includes('already changed by fix #2')));
  fake.params.set('/ch/10/in/conn/in', ['i', 10]);
});

test('fixes: a value the console won’t take is put back, along with everything before it', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const before = fake.params.get('/ch/1/main/2/on')[1];
  fake.params.set('/ch/9/gate/rel', ['f', 50]);
  fake.clamps.set('/ch/9/gate/rel', 100); // asks for 150, console stops at 100
  const plan = [
    { address: '/ch/1/main/2/on', label: 'Ch 1 sub', type: 'i', from: before, to: 0, fromText: 'on', toText: 'off' },
    { address: '/ch/9/gate/rel', label: 'Ch 9 release', type: 'f', from: 50, to: 150, fromText: '50', toText: '150' },
  ];
  const res = await applyChanges(wing, snap, plan);
  fake.clamps.clear();
  assert.equal(res.ok, false);
  assert.match(res.error, /Everything was put back/);
  assert.equal(fake.params.get('/ch/1/main/2/on')[1], before);
  assert.equal(fake.params.get('/ch/9/gate/rel')[1], 50, 'the clamped setting itself must be restored');
});

test('fixes: undo with the console unreachable keeps the changes for a retry', async () => {
  const dead = new WingClient();
  await dead.start();
  dead.setHost('127.0.0.2');
  const res = await undoChanges(dead, [{ address: '/ch/1/main/2/on', label: 'x', type: 'i', from: 1, to: 0 }]);
  dead.close();
  assert.equal(res.restored.length, 0);
  assert.equal(res.failed.length, 1);
  assert.equal(res.skipped.length, 0);
});

test('a channel linked to its source shows the input name, not its hidden own name', async () => {
  fake.params.set('/ch/14/clink', ['i', 1]);
  fake.params.set('/ch/14/$name', ['s', 'OH L']);
  fake.params.set('/ch/14/name', ['s', 'Old Name']);
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const ch = snap.channels[13];
  assert.equal(ch.name, 'OH L');
  assert.equal(ch.ownName, 'Old Name');
  assert.equal(ch.linked, 1);
  const row = mixModel(snap).inputs.find((r) => r.kind === 'ch' && r.n === 14);
  assert.equal(row.display, 'OH L');
  assert.equal(row.inherited, true);
  const { findings } = await checkConsole(wing, snap);
  assert.ok(findings.find((f) => f.id === 'hidden-names').items.some((i) => i.includes('hidden own name is Old Name')));
  for (const k of ['clink', '$name']) fake.params.delete(`/ch/14/${k}`);
  fake.params.set('/ch/14/name', ['s', 'OH L']);
});

test('an offline copy replays the console exactly', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap);
  const image = await readImage(wing, snap);
  assert.ok(Object.keys(image.params).length > 1000);

  fake.close();
  const copy = await startFakeWing({ host: '127.0.0.1', image });
  try {
    const again = await readConsole(wing, { stageboxPort: 'A' });
    assert.match(again.console.name, /offline copy/);
    const strip = (x) => JSON.stringify({ ...x, at: null, console: null });
    assert.equal(strip(again), strip(snap));
    const recheck = await checkConsole(wing, again);
    assert.deepEqual(recheck.findings.map((f) => [f.id, f.status, f.changes.length]), findings.map((f) => [f.id, f.status, f.changes.length]));
    // Practising a fix changes the copy and reads back like the real console.
    const c = recheck.findings.flatMap((f) => f.changes)[0];
    if (c) assert.equal((await applyChanges(wing, again, [c])).ok, true);
  } finally {
    copy.close();
    fake = await startFakeWing({ host: '127.0.0.1' });
  }
});

test('recorders: status, track sources and buttons that only press from the right state', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const r = await readRecorder(wing);
  const m = recorderModel(r.v, r.v, snap);
  assert.equal(m.hasCard, true);
  assert.equal(m.cards[0].sd, 'READY');
  assert.equal(m.cards[1].sd, 'NONE');
  assert.deepEqual([m.cards[0].sources[0].label, m.cards[0].sources[0].feeds[0]], ['S32 1', 'Ch 1 Pastor']);
  assert.deepEqual(m.stick.sources.slice(0, 2).map((s) => [s.label, s.name]), [['Main 1 L', 'PA'], ['Main 1 R', 'PA']]);
  assert.ok(m.warnings.some((w) => /nothing is plugged into/.test(w.text)));

  // A stale screen (the desk was used meanwhile) or a button that makes no sense sends nothing.
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'STOP', seen: 'REC' })).code, 409);
  assert.equal(fake.recorder.cards[0].state, 'STOP');
  assert.equal((await recorderAction(wing, { target: 'sd2', action: 'REC', seen: 'STOP' })).ok, false); // no card
  // Without the state the user saw, nothing is sent.
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'REC' })).code, 400);
  assert.equal(fake.recorder.cards[0].state, 'STOP');
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'PLAY' })).code, 400); // never plays back

  assert.deepEqual(await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'STOP' }), { ok: true, before: 'STOP', after: 'REC' });
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'MARKER', seen: 'REC' })).ok, true);
  assert.equal(fake.recorder.cards[0].markers, 1);
  // Resume a paused session even if the card no longer reports READY; a new recording needs READY.
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'PPAUSE', seen: 'REC' })).after, 'PPAUSE');
  fake.recorder.cards[0].sd = 'PROTECT';
  try {
    assert.equal((await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'PPAUSE' })).after, 'REC');
  } finally { fake.recorder.cards[0].sd = 'READY'; }
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'STOP', seen: 'REC' })).after, 'STOP');
  fake.recorder.cards[0].sd = 'PROTECT';
  try {
    assert.equal((await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'STOP' })).code, 409);
  } finally { fake.recorder.cards[0].sd = 'READY'; }
  assert.equal((await recorderAction(wing, { target: 'stick', action: 'REC', seen: 'STOP' })).after, 'REC');
  assert.equal((await recorderAction(wing, { target: 'stick', action: 'STOP', seen: 'REC' })).after, 'STOP');

  // If Record/Stop would switch channel inputs (to ALT, or back to main), Patchbook refuses to press it.
  for (const auto_rec of ['ALT', 'MAIN']) {
    Object.assign(fake.recorder, { autoin: '1', auto_rec });
    try {
      const res = await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'STOP' });
      assert.equal(res.code, 409, auto_rec);
      assert.equal(fake.recorder.cards[0].state, 'STOP');
    } finally {
      Object.assign(fake.recorder, { autoin: 'OFF', auto_rec: 'KEEP' });
    }
  }

  // Cards linked on the desk after the page was drawn: a card 2 button sends nothing.
  Object.assign(fake.recorder, { sdlink: 'PAR' });
  try {
    assert.equal((await recorderAction(wing, { target: 'sd2', action: 'REC', seen: 'STOP' })).code, 409);
    assert.equal(fake.recorder.cards[0].state, 'STOP');
  } finally {
    Object.assign(fake.recorder, { sdlink: 'IND' });
  }
});

test('re-patch planner: cables, channels to repoint, 48V, gain and stereo pairs', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const mix = mixModel(snap);
  assert.equal(Number(snap.sources['A/1'].color), 9); // the input's own colour, as in Routing → Inputs
  const id = identityPlan();
  assert.ok(planIsEmpty(planSteps(id, snap, mix)));

  // Swap Pastor (input 1, 48V) with EGtr (input 20, no 48V).
  let s = planSteps(moveSlot(id, 0, 19), snap, mix);
  assert.deepEqual(s.cables.map((c) => [c.name, c.from, c.to]), [['EGtr', 20, 1], ['Pastor', 1, 20]]);
  assert.ok(s.channels.some((c) => c.label === 'Ch 1' && c.from === 'S32 1' && c.to === 'S32 20' && !c.alt));
  assert.deepEqual([s.phantomOn.map((x) => x.n), s.phantomOff.map((x) => x.n)], [[20], [1]]); // 48V stays with the input number
  assert.deepEqual(s.gains.map((g) => [g.n, g.gain, g.now]), [[1, 35, 27], [20, 27, 35]]);
  assert.equal(s.stereoProblems.length, 0);

  // Pushing everything one input along puts Keys L/R (17/18) on 18/19: not a stereo pair any more.
  let p = moveSlot(id, 31, 0, 'insert');
  s = planSteps(p, snap, mix);
  assert.deepEqual(s.stereoProblems.map((x) => [x.l, x.r]), [[18, 19]]);
  assert.ok(s.channels.find((c) => c.label === 'Ch 17' && !c.alt).broken);
  // One more along: 19/20 is a pair again, and the desk's stereo setting moves with it.
  p = moveSlot(p, 31, 0, 'insert');
  s = planSteps(p, snap, mix);
  assert.equal(s.stereoProblems.length, 0);
  assert.deepEqual(s.modes.filter((m) => m.stereo).map((m) => m.n), [19, 20]);
  assert.deepEqual(s.modes.filter((m) => !m.stereo).map((m) => m.n), [17, 18]);

  // Taking a cable out: nothing moves for it, and the channels that used it are listed to sort out.
  const out = identityPlan().map((x) => (x.from === 1 ? { ...x, removed: true } : x));
  s = planSteps(normalizePlan(out), snap, mix);
  assert.deepEqual(s.unplugged.map((c) => [c.name, c.from]), [['Pastor', 1]]);
  assert.ok(s.orphans.some((c) => c.label === 'Ch 1' && c.from === 'S32 1'));
  assert.deepEqual(s.phantomOff.map((x) => x.n), [1]);
  assert.equal(s.cables.length, 0);

  // A plan can't use an input twice or lose one.
  assert.deepEqual(normalizePlan(p), p);
  assert.equal(normalizePlan(id.map((x, i) => (i === 1 ? { from: 1, name: null } : x))), null);
  assert.equal(normalizePlan(id.slice(1)), null);
});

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

test('Find on network: reconnects only to the remembered console', () => {
  const a = { serial: 'A', ip: '10.0.0.5' };
  const b = { serial: 'B', ip: '10.0.0.6' };
  assert.equal(pickWing([b], 'A'), null); // another console alone on the network: not taken
  assert.equal(pickWing([b, a], 'A'), a);
  assert.equal(pickWing([b], null), b); // nothing remembered yet: the only WING found
  assert.equal(pickWing([a, b], null), null);
});

test('Portuguese by default: page text, findings, recorder warnings and stored history', async () => {
  const pt = translator(undefined);
  assert.equal(pt('Sync from WING'), 'Ler da WING');
  assert.equal(pt('{n} tracks', { n: 32 }), '32 faixas');
  assert.equal(translator('en')('Sync from WING'), 'Sync from WING');
  assert.equal(pt('Something new'), 'Something new'); // untranslated text falls back to English
  // Placeholders must match between English and Portuguese.
  const ph = (x) => [...x.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  for (const [en, tr] of Object.entries(PT)) assert.equal(ph(tr), ph(en), en);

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
  assert.equal(showMsg(pt, { text: 'old entry' }), 'old entry');
  assert.equal(showMsg(pt, msg('{what} renamed “{from}” → “{to}”', { what: 'Ch 1', from: { t: 'blank' }, to: 'BUMBO' })), 'Ch 1 renomeado “vazio” → “BUMBO”');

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

  const found = await discover({ ms: 800, extraHosts: ['127.0.0.1'] });
  assert.ok(found.some((w) => w.name === 'Demo WING' && w.ip === '127.0.0.1'));
});

test('unreachable console gives a clear error', async () => {
  const w = new WingClient();
  await w.start();
  w.setHost('127.0.0.2');
  await assert.rejects(readConsole(w), /No reply from a WING/);
  w.close();
});

test('split tracks: reads a WING-LIVE card, copies, checks and splits into one WAV per track', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { findCards, listSessions, processSession, fatTime, trackFileName, sessionFolderName } = await import('../lib/split.js');
  const { namesFromSources, matchCapture, estimateSeconds } = await import('../lib/split-jobs.js');

  // A pretend card: one recording of 4 tracks in two pieces, 32-bit samples with the low byte unused.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-card-'));
  const id = '5D7653BA'; // 2026-11-22 10:29:52
  const dir = path.join(root, 'WINGLIVE', 'X_LIVE', id);
  fs.mkdirSync(dir, { recursive: true });
  const CH = 4, RATE = 48000;
  const piece = (frames, startFrame) => {
    const data = Buffer.alloc(frames * CH * 4);
    for (let f = 0; f < frames; f++) for (let c = 0; c < CH; c++) {
      const v = c === 2 ? 0 : ((startFrame + f) * (c + 1)) % 100000 - 50000; // track 3 silent
      data.writeInt32LE(v * 256, (f * CH + c) * 4); // 24-bit value in the top three bytes
    }
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(CH, 22);
    h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * CH * 4, 28); h.writeUInt16LE(CH * 4, 32); h.writeUInt16LE(32, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  fs.writeFileSync(path.join(dir, '00000001.WAV'), piece(30000, 0));
  fs.writeFileSync(path.join(dir, '00000002.WAV'), piece(18000, 30000));
  const log = Buffer.alloc(2048);
  [parseInt(id, 16), CH, RATE, parseInt(id, 16), 2, 1, 48000, 30000 * CH, 18000 * CH].forEach((w, i) => log.writeUInt32LE(w, i * 4));
  log.writeUInt32LE(24000, 0x41c); // a marker half a second in
  fs.writeFileSync(path.join(dir, 'SE_LOG.BIN'), log);

  assert.equal(fatTime(parseInt(id, 16)), '2026-11-22T10:29:52');
  assert.deepEqual(findCards([root]).map((c) => c.name), ['WINGLIVE']);
  const [s] = listSessions(path.join(root, 'WINGLIVE'));
  assert.equal(s.start, '2026-11-22T10:29:52');
  assert.equal(s.frames, 48000);
  assert.equal(s.seconds, 1);
  assert.deepEqual(s.markers, [0.5]);
  assert.equal(sessionFolderName(s), '2026-11-22 10h29 (1 min)');
  assert.equal(trackFileName(17, 'PAD/VS'), '17 PAD-VS.wav');

  const out = path.join(root, 'out', sessionFolderName(s));
  const phases = new Set();
  const r = processSession({ session: s, outDir: out, verify: true, tracks: [{ track: 1, name: 'BUMBO' }, { track: 3, name: 'CAIXA' }, { track: 4, name: '' }] }, (p) => phases.add(p.phase));
  assert.deepEqual([...phases], ['copy', 'verify', 'split']);
  assert.equal(r.verified, true);
  assert.equal(r.bits, 24);
  assert.equal(r.lowBitsLost, 0);
  assert.deepEqual(fs.readdirSync(out).sort(), ['01 BUMBO.wav', '03 CAIXA.wav', '04.wav', 'original']);
  // The originals are copied exactly.
  for (const f of ['00000001.WAV', '00000002.WAV', 'SE_LOG.BIN']) assert.ok(fs.readFileSync(path.join(out, 'original', f)).equals(fs.readFileSync(path.join(dir, f))));
  // Each track file holds that channel's samples, across both pieces, as 24-bit mono.
  const wav = fs.readFileSync(path.join(out, '04.wav'));
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(40), 48000 * 3);
  for (const f of [0, 29999, 30000, 47999]) assert.equal(wav.readIntLE(44 + f * 3, 3), (f * 4) % 100000 - 50000);
  assert.equal(r.tracks.find((x) => x.track === 3).peakDb, null); // silent
  // It never overwrites: the same folder again is refused.
  assert.throws(() => processSession({ session: s, outDir: out, tracks: [{ track: 1, name: 'BUMBO' }] }));

  // Names: a stereo pair sharing one name becomes L / R.
  const names = namesFromSources([
    { track: 1, name: 'BUMBO', src: { grp: 'A', in: 1 } },
    { track: 2, name: 'TECLAS', src: { grp: 'A', in: 13 } }, { track: 3, name: 'TECLAS', src: { grp: 'A', in: 14 } },
    { track: 4, name: '', label: 'Off', off: true, src: { grp: 'OFF', in: 1 } },
  ]);
  assert.deepEqual(names.map((x) => x.name), ['BUMBO', 'TECLAS L', 'TECLAS R', '']);
  // The names noted when recording started are found by time, or by length if the console clock is off.
  const local = (iso) => new Date(iso).toISOString();
  const caps = [
    { start: local('2026-11-22T09:00:00'), stop: local('2026-11-22T09:30:00'), card: 1, tracks: [] },
    { start: local('2026-11-22T10:30:05'), stop: null, card: 1, tracks: [{ track: 1, name: 'RIGHT' }] },
  ];
  assert.equal(matchCapture(s, caps).tracks[0].name, 'RIGHT');
  const long = { ...s, start: '2026-11-22T13:00:00', seconds: 1800 }; // console clock 4 h off
  assert.equal(matchCapture(long, caps), caps[0]);
  assert.equal(matchCapture({ ...s, start: '2026-11-23T10:00:00' }, caps), null);
  assert.ok(estimateSeconds(85e6, true) > estimateSeconds(85e6, false));
  fs.rmSync(root, { recursive: true, force: true });
});

test('split tracks: recordings already copied to the computer are found and split where they are', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { sessionDirs, listSessions, processSession } = await import('../lib/split.js');
  const { phasesFor, estimateSeconds } = await import('../lib/split-jobs.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-copied-'));
  const wav = (ch, frames) => {
    const data = Buffer.alloc(frames * ch * 4);
    for (let i = 0; i < frames * ch; i++) data.writeInt32LE(((i % 97) - 48) * 65536, i * 4);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22);
    h.writeUInt32LE(48000, 24); h.writeUInt32LE(48000 * ch * 4, 28); h.writeUInt16LE(ch * 4, 32); h.writeUInt16LE(32, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  // Three ways the files may have been copied: the whole X_LIVE folder, loose session folders, one session.
  const mk = (dir) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '00000001.WAV'), wav(2, 1000)); return dir; };
  mk(path.join(root, 'whole', 'X_LIVE', '5D7653BA'));
  mk(path.join(root, 'loose', '5D7653BA'));
  mk(path.join(root, 'loose', '5D7658D3'));
  fs.mkdirSync(path.join(root, 'loose', 'already split')); // a folder with no card audio is skipped
  fs.writeFileSync(path.join(root, 'loose', 'already split', '01 BUMBO.wav'), wav(1, 10));
  const one = mk(path.join(root, 'one', '5D74A5EA'));
  assert.deepEqual(sessionDirs(path.join(root, 'whole')).map((x) => x.id), ['5D7653BA']);
  assert.deepEqual(sessionDirs(path.join(root, 'loose')).map((x) => x.id).sort(), ['5D7653BA', '5D7658D3']);
  assert.deepEqual(sessionDirs(one).map((x) => x.id), ['5D74A5EA']);
  assert.deepEqual(sessionDirs(path.join(root, 'nothing-here')), []);

  const [s] = listSessions(one);
  const before = fs.readdirSync(one);
  const out = path.join(root, 'out', 'x');
  fs.mkdirSync(path.dirname(out));
  const phases = new Set();
  const r = processSession({ session: s, outDir: out, copy: false, verify: true, tracks: [{ track: 2, name: 'R' }] }, (p) => phases.add(p.phase));
  assert.deepEqual([...phases], ['split']); // no copy, so no check either
  assert.equal(r.copied, false);
  assert.deepEqual(fs.readdirSync(out), ['02 R.wav']);
  assert.deepEqual(fs.readdirSync(one), before); // the source folder is left as it was
  assert.deepEqual(phasesFor(false, true), ['split']);
  assert.ok(estimateSeconds(1e9, false, undefined, false) < estimateSeconds(1e9, false));
  fs.rmSync(root, { recursive: true, force: true });
});

test('join tracks: MAIN L + MAIN R copied exactly, + SUB mixed in float and kept under 0 dBFS', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { folderTracks, defaultSide, defaultJoinName, joinFileName, joinPlan, joinTracks, JoinJobs } = await import('../lib/join.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-join-'));
  const frames = 300001; // more than one block of the joiner (2^18 frames)
  const mono24 = (fn) => {
    const data = Buffer.alloc(frames * 3);
    for (let i = 0; i < frames; i++) data.writeIntLE(fn(i), i * 3, 3);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(48000, 24); h.writeUInt32LE(48000 * 3, 28); h.writeUInt16LE(3, 32); h.writeUInt16LE(24, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  const FULL = 8388607;
  fs.writeFileSync(path.join(root, '29 MAIN L.wav'), mono24((i) => (i % 2 ? FULL : -FULL))); // full scale
  fs.writeFileSync(path.join(root, '30 MAIN R.wav'), mono24((i) => (i % 100) * 1000 - 50000));
  fs.writeFileSync(path.join(root, '31 SUB.wav'), mono24((i) => (i % 2 ? FULL >> 1 : -(FULL >> 1))));
  fs.writeFileSync(path.join(root, 'notes.txt'), 'x');

  const tracks = folderTracks(root);
  assert.deepEqual(tracks.map((x) => x.name), ['29 MAIN L', '30 MAIN R', '31 SUB']);
  assert.deepEqual(tracks.map((x) => defaultSide(x.name)), ['L', 'R', 'LR']);
  assert.equal(defaultJoinName(['29 MAIN L', '30 MAIN R']), 'MAIN LR');
  assert.equal(defaultJoinName(['29 MAIN L', '30 MAIN R', '31 SUB']), 'MAIN L + MAIN R + SUB');
  const [L, R, SUB] = tracks;

  // 1. Left and right, one track each at 0 dB: the samples are copied as they are (24-bit).
  const file = joinFileName(root, 'MAIN LR');
  const phases = new Set();
  const a = joinTracks({ dir: root, file, tracks: [{ ...L, side: 'L', gainDb: 0 }, { ...R, side: 'R', gainDb: 0 }] }, (p) => phases.add(p.phase));
  assert.equal(a.exact, true);
  assert.equal(a.bits, 24);
  assert.deepEqual([...phases], ['join']);
  const out = fs.readFileSync(path.join(root, 'MAIN LR.wav'));
  assert.equal(out.readUInt16LE(22), 2); // stereo
  assert.equal(out.length, 44 + frames * 6);
  const src = (t) => fs.readFileSync(t.file).subarray(44);
  const l = src(L), r = src(R);
  for (const i of [0, 1, 12345, frames - 1]) {
    assert.ok(out.subarray(44 + i * 6, 47 + i * 6).equals(l.subarray(i * 3, i * 3 + 3)));
    assert.ok(out.subarray(47 + i * 6, 50 + i * 6).equals(r.subarray(i * 3, i * 3 + 3)));
  }
  assert.equal(joinFileName(root, 'MAIN LR'), 'MAIN LR 2.wav'); // never replaces a file
  assert.equal(folderTracks(root).length, 3); // the stereo file isn't offered as a track

  // 2. SUB in both sides: a mix, written as float; it went over 0 dBFS, so it was brought down to −0.1.
  const b = joinTracks({ dir: root, file: joinFileName(root, 'MAIN + SUB'), tracks: [{ ...L, side: 'L', gainDb: 0 }, { ...R, side: 'R', gainDb: 0 }, { ...SUB, side: 'LR', gainDb: -6 }] }, (p) => phases.add(p.phase));
  assert.equal(b.exact, false);
  assert.equal(b.float, true);
  assert.ok(b.loweredDb > 0);
  assert.ok(phases.has('level'));
  assert.equal(Math.max(...b.peakDb), -0.1);
  const m = fs.readFileSync(path.join(root, 'MAIN + SUB.wav'));
  assert.equal(m.readUInt16LE(20), 3); // IEEE float
  assert.equal(m.toString('ascii', 50, 54), 'data');
  const at = 58;
  let peak = 0;
  for (let k = 0; k < frames * 2; k++) peak = Math.max(peak, Math.abs(m.readFloatLE(at + k * 4)));
  assert.ok(peak <= 10 ** (-0.1 / 20) + 1e-6 && peak > 0.98);
  assert.ok(!fs.readdirSync(root).some((n) => n.endsWith('.part')));

  // 3. A gain on a single track per side is a mix too; the plan says so before anything is written.
  assert.equal(joinPlan([{ ...L, side: 'L', gainDb: -3 }, { ...R, side: 'R', gainDb: 0 }]).exact, false);
  assert.equal(joinPlan([{ ...SUB, side: 'LR', gainDb: 0 }]).exact, true); // the same track in both sides

  // 4. Through the job runner (worker thread), as the server does it.
  const views = [];
  const jobs = new JoinJobs({ onChange: (v) => views.push(v), translate: () => (s) => s });
  await new Promise((resolve) => {
    jobs.onChange = (v) => { views.push(v); if (!v.current && v.finished.length) resolve(); };
    jobs.start({ dir: root, name: 'MAIN LR', tracks: [{ ...L, side: 'L', gainDb: 0 }, { ...R, side: 'R', gainDb: 0 }], lang: 'en' });
  });
  assert.equal(jobs.finished[0].status, 'done', jobs.finished[0].error);
  assert.equal(jobs.finished[0].result.file, 'MAIN LR 2.wav');
  fs.rmSync(root, { recursive: true, force: true });
});
