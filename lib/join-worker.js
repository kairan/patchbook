// Runs one join (lib/join.js joinTracks) off the server's main thread.
import { parentPort, workerData } from 'node:worker_threads';
import { joinTracks } from './join.js';

try {
  const result = joinTracks(workerData, (p) => parentPort.postMessage({ type: 'progress', ...p }));
  parentPort.postMessage({ type: 'done', result });
} catch (err) {
  parentPort.postMessage({ type: 'error', error: err.message, msg: err.msg ?? null, code: err.code ?? null });
}
