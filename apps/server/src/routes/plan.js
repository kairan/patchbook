// The re-patch plan: a layout the user is planning for the stage box. Stored in Patchbook's own
// file only; nothing here talks to the console (the person re-patches on the desk).
import { normalizePlan } from '#model/plan.js';
import { json, readBody } from '#shared/http.js';

export async function planRoutes(ctx, route, req, res, url, t) {
  const { store, broadcast } = ctx;
    if (route === 'POST /api/plan') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
      const body = await readBody(req);
      const slots = normalizePlan(body.slots);
      if (!slots) return json(res, 400, { error: t('That plan isn’t valid (each input can be used only once).') });
      store.data.plan = { at: new Date().toISOString(), slots };
      store.save();
      broadcast('plan', store.data.plan);
      return json(res, 200, { plan: store.data.plan });
    }
    if (route === 'DELETE /api/plan') {
      delete store.data.plan;
      store.save();
      broadcast('plan', null);
      return json(res, 200, { plan: null });
    }
  return false;
}
