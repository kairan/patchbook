// Saved patches: save the current patch by name (with an offline copy), open, export, delete.
import { randomUUID } from 'node:crypto';
import { diffSnapshots } from '#wing/patch.js';
import { json, readBody, str } from '#shared/http.js';
import { readImage } from '../image.js';
import { publicState, savedSummary } from '../state.js';
import { csv } from '../export.js';

export async function savedRoutes(ctx, route, req, res, url, t) {
  const { store, wing, status, broadcast } = ctx;
    if (route === 'POST /api/saved') {
      const body = await readBody(req);
      const name = str(body.name, 80).trim();
      if (!name) return json(res, 400, { error: t('Give the patch a name, e.g. “Easter Sunday”.') });
      if (!store.data.snapshot) return json(res, 400, { error: t('Sync from the WING first — there is no patch to save yet.') });
      const entry = {
        id: randomUUID().slice(0, 8),
        name,
        at: new Date().toISOString(),
        snapshot: structuredClone(store.data.snapshot),
        notes: structuredClone(store.data.notes),
      };
      // Keep an exact copy of the console's values too, so this patch can be opened at home (--offline).
      if (status.online) {
        try { entry.image = await readImage(wing, store.data.snapshot); } catch (err) { console.warn('Offline copy failed:', err.message); }
      }
      store.data.saved.unshift(entry);
      store.save();
      broadcast('state', publicState(ctx));
      return json(res, 201, savedSummary(entry));
    }

    const savedMatch = /^\/api\/saved\/([\w-]+)(\/export\.csv)?$/.exec(url.pathname);
    if (savedMatch) {
      const idx = store.data.saved.findIndex((p) => p.id === savedMatch[1]);
      if (idx === -1) return json(res, 404, { error: t('That saved patch no longer exists.') });
      const entry = store.data.saved[idx];
      if (req.method === 'GET' && savedMatch[2]) {
        const safe = entry.name.replace(/[^\w -]+/g, '').trim() || 'patch';
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="${safe}.csv"` });
        return res.end(csv(entry.snapshot, entry.notes, t));
      }
      if (req.method === 'GET') {
        // "diff" lists what is different on the console now compared with this saved patch.
        const diff = store.data.snapshot ? diffSnapshots(entry.snapshot, store.data.snapshot) : [];
        return json(res, 200, { ...entry, diff });
      }
      if (req.method === 'DELETE') {
        store.data.saved.splice(idx, 1);
        store.save();
        broadcast('state', publicState(ctx));
        return json(res, 200, { deleted: entry.id });
      }
    }
  return false;
}
