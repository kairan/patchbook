// Recording: read the WING's SD card and USB stick recorders, and press their buttons (after the
// user confirms). See docs/internals/02_console-writes.md.
import { msg } from '#i18n/i18n.js';
import { json, readBody, str } from '#shared/http.js';
import { readRecorder, recorderModel, stateText } from '#wing/recorder.js';
import { recorderAction, actionsFor } from '../recorder.js';
import { publicState } from '../state.js';

export async function recorderRoutes(ctx, route, req, res, url, t) {
  const { store, wing, status, broadcast, recorderRouting, rememberRouting, noteRecorder } = ctx;
  const { OFFLINE, offlinePatch } = ctx.mode;
    if (route === 'GET /api/recorder') {
      if (!status.online) return json(res, 503, { error: t('The WING is not reachable, so the recorders can’t be read.') });
      // Routing changes rarely: read it on open (?full) and every 30 s; status on every poll.
      const full = url.searchParams.has('full') || !recorderRouting.v || Date.now() - recorderRouting.at > 30000;
      const r = await readRecorder(wing, { routing: full });
      if (full) { Object.assign(recorderRouting, { v: r.v, at: Date.now() }); await rememberRouting(r.v, r.at); }
      const model = recorderModel({ ...r.v, at: r.at }, recorderRouting.v, store.data.snapshot, t);
      // Offline copies saved before Patchbook read the recorders don't have their routing.
      model.routingMissing = OFFLINE && !offlinePatch.image.params['/io/out/CRD/1/grp'];
      if (model.routingMissing) model.warnings = model.warnings.filter((w) => !w.routing);
      if (full) noteRecorder(model).catch(() => {}); // a card that just started: note its track names
      return json(res, 200, model);
    }

    if (route === 'POST /api/recorder') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
      const body = await readBody(req);
      if (body.confirm !== true) return json(res, 400, { error: t('Confirm first.') });
      const target = String(body.target ?? '');
      const action = String(body.action ?? '');
      if (!actionsFor(target)?.[action]) return json(res, 400, { error: t('Unknown recorder button.') });
      if (!status.online) return json(res, 503, { error: t('The WING is not reachable.') });
      if (status.writing) return json(res, 409, { error: t('Patchbook is sending something else to the console right now. Try again in a moment.') });
      status.writing = true;
      broadcast('status', status);
      try {
        const result = await recorderAction(wing, { target, action, seen: body.seen ? str(body.seen, 10) : null }, t);
        // Every command that reached the console is logged, confirmed or not.
        if (result.ok || result.sent) {
          const what = { t: target === 'stick' ? 'the USB stick recorder' : `SD card ${target.slice(2)}` }; // 'SD card 1' carries its article in Portuguese
          const vars = { button: { t: actionsFor(target)[action].label }, what, state: { t: stateText(result.after) } };
          store.data.history.unshift({ at: new Date().toISOString(), changes: [{ kind: 'rec', ...(result.ok
            ? msg('Recording: pressed {button} on {what} from Patchbook (now {state})', vars)
            : msg('Recording: pressed {button} on {what} from Patchbook, but the console didn’t confirm it (still {state})', vars)) }] });
          store.data.history.length = Math.min(store.data.history.length, 200);
          store.save();
          broadcast('state', publicState(ctx));
        }
        if (!result.ok) return json(res, result.code ?? 502, { error: result.error });
        return json(res, 200, { state: result.after });
      } finally {
        status.writing = false;
        broadcast('status', status); // the state sent above still said "writing"
      }
    }
  return false;
}
