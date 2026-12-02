// Notes per channel (mic, stand, notes), kept in Patchbook's own file.
import { CHANNELS, AUX_INPUTS } from '#wing/patch.js';
import { json, readBody, str } from '#shared/http.js';

export async function notesRoutes(ctx, route, req, res, url, t) {
  const { store, broadcast } = ctx;
    // Notes are keyed by channel number ("12") or aux input ("aux3").
    const noteMatch = /^\/api\/notes\/(aux)?(\d+)$/.exec(url.pathname);
    if (req.method === 'PUT' && noteMatch) {
      const num = Number(noteMatch[2]);
      if (num < 1 || num > (noteMatch[1] ? AUX_INPUTS : CHANNELS)) return json(res, 404, { error: t('No such channel') });
      const ch = noteMatch[1] ? `aux${num}` : num;
      const body = await readBody(req);
      const note = { mic: str(body.mic, 80), stand: str(body.stand, 80), notes: str(body.notes, 500) };
      if (!note.mic && !note.stand && !note.notes) delete store.data.notes[ch];
      else store.data.notes[ch] = note;
      store.save();
      broadcast('note', { ch, note });
      return json(res, 200, { ch, note });
    }
  return false;
}
