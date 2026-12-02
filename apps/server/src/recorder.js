// Pressing the WING's recorder buttons: the second (and only other) place where Patchbook sends
// something to the console, at the user's explicit request. recorderAction() presses Record / Pause /
// Stop / Marker on a recorder, after the user confirms in the Recording tab. It never changes routing,
// card settings or anything in the mix, never starts playback, and never formats or deletes.
// Reading the recorders is packages/wing/src/recorder.js.
import { translator } from '#i18n/i18n.js';
import { CARD, statusAddresses, cardInputRisk, inputRiskText, stateText } from '#wing/recorder.js';

const EN = translator('en');

// ---- pressing the buttons --------------------------------------------------------------
// Each action: which states it may be pressed from, the command, and the state it should lead to.
const CARD_ACTIONS = {
  REC: { from: ['STOP', 'PPAUSE'], expect: 'REC', label: 'Record' },
  PPAUSE: { from: ['REC'], expect: 'PPAUSE', label: 'Pause' },
  STOP: { from: ['REC', 'PPAUSE'], expect: 'STOP', label: 'Stop' },
  MARKER: { from: ['REC'], label: 'Marker' },
};
const STICK_ACTIONS = {
  REC: { from: ['STOP', 'PAUSE'], expect: 'REC', label: 'Record' },
  PAUSE: { from: ['REC'], expect: 'PAUSE', label: 'Pause' },
  STOP: { from: ['REC', 'PAUSE'], expect: 'STOP', label: 'Stop' },
};

export function actionsFor(target) {
  return target === 'stick' ? STICK_ACTIONS : /^sd[12]$/.test(target) ? CARD_ACTIONS : null;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Presses one recorder button. `seen` is the state the user saw when they pressed it: if the
 * recorder is in a different state now (someone used the desk), nothing is sent.
 * Reads the recorder fresh, checks the action is allowed from its current state, sends one
 * command, then reads the state back until it changes (or reports that it didn't).
 */
export async function recorderAction(wing, { target, action, seen }, t = EN) {
  const table = actionsFor(target);
  const a = table?.[action];
  if (!a) return { ok: false, code: 400, error: t('Unknown recorder button.') };
  if (!seen) return { ok: false, code: 400, error: t('Patchbook doesn’t know what state you saw. Reload the page and look again before pressing.') };
  const v = await wing.values(statusAddresses(), 16);
  const what = target === 'stick' ? t('The USB stick recorder') : t('SD card {n}', { n: target.slice(2) });
  const st = (x) => t(stateText(x));
  const label = t(a.label);

  let stateAddr, cmdAddr, cmd;
  if (target === 'stick') {
    stateAddr = '/rec/$actstate';
    cmdAddr = '/rec/$action';
    cmd = { type: 's', value: action };
  } else {
    const n = Number(target.slice(2));
    if (v['/cards/$type'] !== 'WLIVE') return { ok: false, code: 409, error: t('The console has no WING-LIVE card.') };
    // Linked cards are run from card 1; the page shows no buttons for card 2 then. If they were
    // linked after the page was drawn, the user pressed a card 2 button for a state they never saw.
    if (v[`${CARD}/sdlink`] === 'PAR' && n === 2) return { ok: false, code: 409, error: t('SD card 2 is now linked to card 1, so it’s run from card 1’s buttons. Look again before pressing.') };
    const risk = cardInputRisk(v);
    if (risk && action !== 'MARKER') return { ok: false, code: 409, error: inputRiskText(risk, t) };
    // Starting a new recording needs a ready card; Resume carries on the session already open.
    const sd = v[`${CARD}/${n}/$stat/sdstate`];
    if (action === 'REC' && v[`${CARD}/${n}/$stat/state`] === 'STOP' && sd !== 'READY') return { ok: false, code: 409, error: t('{what} isn’t ready ({why}).', { what, why: sd === 'NONE' ? { t: 'no card' } : sd ?? { t: 'no answer' } }) };
    stateAddr = `${CARD}/${n}/$stat/state`;
    cmdAddr = action === 'MARKER' ? `${CARD}/${n}/$ctl/setmarker` : `${CARD}/${n}/$ctl/control`;
    cmd = action === 'MARKER' ? { type: 'i', value: 1 } : { type: 's', value: action };
  }

  const before = v[stateAddr];
  if (before == null) return { ok: false, code: 502, error: t('{what} didn’t answer.', { what }) };
  if (seen !== before) return { ok: false, code: 409, error: t('{what} changed on the desk (now {state}). Look again before pressing.', { what, state: st(before) }) };
  if (!a.from.includes(before)) return { ok: false, code: 409, error: t('{what} is {state}, so {button} does nothing now.', { what, state: st(before), button: label }) };

  const markersAddr = stateAddr.replace('/state', '/markers');
  const markersBefore = action === 'MARKER' ? await wing.value(markersAddr) : null;
  // Without the marker count before, a new marker couldn't be confirmed: send nothing.
  if (action === 'MARKER' && markersBefore == null) return { ok: false, code: 502, error: t('{what} didn’t answer.', { what }) };
  wing.send(cmdAddr, [cmd]);

  // The console doesn't echo commands: read the state back until it changes (up to ~3 s).
  for (let i = 0; i < 15; i++) {
    await wait(200);
    if (action === 'MARKER') {
      const m = await wing.value(markersAddr);
      if (m != null && markersBefore != null && m > markersBefore) return { ok: true, before, after: before };
    } else {
      const now = await wing.value(stateAddr);
      if (now === a.expect) return { ok: true, before, after: now };
    }
  }
  // The command was sent: `sent` tells the server to log the press even though it isn't confirmed.
  if (action === 'MARKER') return { ok: false, sent: true, code: 502, before, after: before, error: t('Sent Marker but {what} didn’t confirm a new marker. Check it on the desk.', { what }) };
  const now = await wing.value(stateAddr);
  return { ok: false, sent: true, code: 502, before, after: now ?? null, error: t('Sent {button} but {what} is still {state}. Check it on the desk.', { button: label, what, state: st(now ?? before) }) };
}


