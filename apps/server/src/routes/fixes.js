// Fixes: check the console against the mix review, and the only routes that change its settings
// (apply and undo, after the user confirms). See docs/internals/02_console-writes.md.
import { randomUUID } from 'node:crypto';
import { msg, showError } from '#i18n/i18n.js';
import { json, readBody } from '#shared/http.js';
import { checkConsole, applyChanges, undoChanges, storedText } from '../fixes.js';
import { lastFix } from '../state.js';

export async function fixesRoutes(ctx, route, req, res, url, t) {
  const { store, wing, status, broadcast, sync } = ctx;
    if (route === 'GET /api/fixes') {
      if (!status.online) return json(res, 503, { error: t('The WING is not reachable, so the fixes can’t be checked.') });
      try { await sync(); } catch { /* a sync already running is fine; use the latest snapshot */ }
      if (!store.data.snapshot?.buses) return json(res, 409, { error: t('Sync from the WING first.') });
      const result = await checkConsole(wing, store.data.snapshot, t);
      return json(res, 200, { ...result, lastFix: lastFix(store) });
    }

    if (route === 'POST /api/fixes/apply' || route === 'POST /api/fixes/undo') {
      // JSON only: a cross-site form or text/plain request can't be sent without a CORS preflight.
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
      const body = await readBody(req);
      if (body.confirm !== true) return json(res, 400, { error: t('Confirm the change first.') });
      if (!status.online) return json(res, 503, { error: t('The WING is not reachable.') });
      if (status.writing) return json(res, 409, { error: t('Patchbook is sending something else to the console right now. Try again in a moment.') });
      status.writing = true;
      broadcast('status', status);
      try {
        if (route === 'POST /api/fixes/undo') {
          const entry = store.data.fixLog?.[0];
          if (!entry || entry.undone) return json(res, 400, { error: t('There is no fix to undo.') });
          const { restored, skipped, failed } = await undoChanges(wing, entry.changes);
          const at = new Date().toISOString();
          // Keep whatever couldn't be put back, so Undo stays available to retry it.
          entry.changes = failed;
          if (!failed.length) entry.undone = at;
          if (restored.length || skipped.length) {
            store.data.history.unshift({ at, changes: [
              ...restored.map((c) => ({ kind: 'fix', ...msg('Undo: {what} back to {from}', storedText(c)) })),
              ...skipped.map((c) => ({ kind: 'fix', ...msg('Undo skipped (changed again since): {what}', storedText(c)) })),
            ] });
          }
          store.save();
          await sync().catch(() => {});
          if (failed.length) {
            return json(res, 502, { error: t('The console didn’t answer for {n} setting(s), so they were not put back: {list}. Undo is still available to try again.', { n: failed.length, list: failed.map((c) => t('{what}', storedText(c))).join('; ') }) });
          }
          return json(res, 200, { restored: restored.length, skipped: skipped.map((c) => t('{what}', storedText(c))) });
        }

        // Only changes that a fresh check of the console still proposes, with the same before/after
        // values the user saw, may be written. Nothing else can be sent through this route.
        const wanted = Array.isArray(body.changes) ? body.changes : [];
        if (!wanted.length) return json(res, 400, { error: t('Choose at least one fix.') });
        // Re-read the whole console first, so names, routing and the empty test channel are current.
        try { await sync(); } catch (err) { return json(res, 409, { error: t('Couldn’t re-read the console before writing: {why}', { why: showError(t, err) }) }); }
        const fresh = await checkConsole(wing, store.data.snapshot, t);
        const allowed = new Map(fresh.findings.flatMap((f) => f.changes).map((c) => [c.address, c]));
        const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : String(a) === String(b));
        const plan = [];
        for (const w of wanted) {
          const c = allowed.get(w?.address);
          if (!c) return json(res, 400, { error: t('{what} is not one of the proposed fixes, so Patchbook won’t write it.', { what: w?.address ?? '?' }) });
          if (!same(c.to, w.to) || !same(c.from, w.from)) {
            return json(res, 409, { error: t('The console changed since you checked. Press “Check console” and review the fixes again.') });
          }
          plan.push(c);
        }
        const result = await applyChanges(wing, store.data.snapshot, plan, t);
        if (!result.ok) return json(res, 409, { error: result.error });
        const at = new Date().toISOString();
        (store.data.fixLog ??= []).unshift({ id: randomUUID().slice(0, 8), at, changes: result.applied });
        store.data.fixLog.length = Math.min(store.data.fixLog.length, 20);
        store.data.history.unshift({ at, changes: result.applied.map((c) => ({ kind: 'fix', ...msg('Fixed: {what}: {from} → {to}', storedText(c)) })) });
        store.save();
        await sync().catch(() => {});
        return json(res, 200, { applied: result.applied.length });
      } finally {
        status.writing = false;
        broadcast('status', status);
      }
    }
  return false;
}
