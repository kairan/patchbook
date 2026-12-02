// The console connection, sync, settings, live updates (SSE), and the CSV and overview exports.
import { discover } from '#wing/wing.js';
import { showError } from '#i18n/i18n.js';
import { json, readBody, str } from '#shared/http.js';
import { publicState } from '../state.js';
import { csv, overviewMarkdown } from '../export.js';

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

export async function consoleRoutes(ctx, route, req, res, url, t) {
  const { store, status, broadcast, clients, sync, checkConnection } = ctx;
  const { DEMO, OFFLINE } = ctx.mode;
    if (route === 'GET /api/state') return json(res, 200, publicState(ctx));

    if (route === 'GET /api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`event: state\ndata: ${JSON.stringify(publicState(ctx))}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => { clients.delete(res); clearInterval(ping); });
      return;
    }

    if (route === 'POST /api/sync') {
      try { return json(res, 200, await sync()); }
      catch (err) { return json(res, 502, { error: showError(t, err) }); }
    }

    if (route === 'POST /api/settings') {
      const body = await readBody(req);
      const s = store.data.settings;
      if (body.wingIp !== undefined && (OFFLINE || DEMO) && body.wingIp !== store.data.settings.wingIp) {
        return json(res, 403, { error: t('This is a practice copy, so it can’t connect to a real console. Start Patchbook normally (npm start) for that.') });
      }
      if (body.wingIp !== undefined) {
        const ip = str(body.wingIp, 15).trim();
        if (ip && !IPV4.test(ip)) return json(res, 400, { error: t('Enter an IP address like 192.168.1.50') });
        // An IP the user typed is kept (no automatic switching) until a console has answered there.
        if (ip !== s.wingIp) s.wingIpManual = !!ip;
        s.wingIp = ip;
      }
      if (body.stageboxPort !== undefined) {
        if (!['A', 'B', 'C'].includes(body.stageboxPort)) return json(res, 400, { error: t('Stage box port must be A, B or C') });
        s.stageboxPort = body.stageboxPort;
      }
      store.save();
      status.online = false;
      await checkConnection();
      broadcast('state', publicState(ctx));
      return json(res, 200, { settings: s, status });
    }

    if (route === 'POST /api/discover') {
      return json(res, 200, { found: await discover({ extraHosts: DEMO || OFFLINE ? ['127.0.0.1'] : [] }), current: store.data.settings.wingIp });
    }

    if (route === 'GET /api/overview.md') {
      let note = '';
      if (url.searchParams.has('sync') && status.online) {
        try { await sync(); } catch (err) { note = `> Sync failed: ${err.message}\n\n`; }
      }
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
      return res.end(note + overviewMarkdown(ctx));
    }

    if (route === 'GET /api/export.csv') {
      const date = (store.data.snapshot?.at ?? new Date().toISOString()).slice(0, 10);
      res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="patch-sheet-${date}.csv"` });
      return res.end(csv(store.data.snapshot, store.data.notes, t));
    }
  return false;
}
