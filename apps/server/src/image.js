// An "offline image": the console's raw replies for every address Patchbook reads (sync, Fixes checks, recorders),
// stored with a saved patch. the simulator (packages/wing/src/fake-wing.js) can replay it, so Patchbook works at home without the WING.
// Taking an image only reads from the console.
import { syncAddresses } from '#wing/patch.js';
import { checkAddresses } from './fixes.js';
import { recorderAddresses } from '#wing/recorder.js';

export async function readImage(wing, snap, concurrency = 32) {
  const addrs = [...new Set([...syncAddresses(snap), ...checkAddresses(snap), ...recorderAddresses()])];
  const params = {};
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, addrs.length) }, async () => {
    while (i < addrs.length) {
      const a = addrs[i++];
      const msg = await wing.query(a, { timeout: 400, retries: 2 });
      if (msg && msg.args.length) params[a] = { t: msg.types, a: msg.args };
    }
  }));
  return { at: new Date().toISOString(), console: snap.console, stageboxPort: snap.stageboxPort, params };
}
