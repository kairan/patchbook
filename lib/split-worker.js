// Runs one copy-and-split (lib/split.js processSession) off the server's main thread, so the page
// and the console connection stay responsive while gigabytes go through.
import { parentPort, workerData } from 'node:worker_threads';
import { processSession } from './split.js';

try {
  const result = processSession(workerData, (p) => parentPort.postMessage({ type: 'progress', ...p }));
  parentPort.postMessage({ type: 'done', result });
} catch (err) {
  parentPort.postMessage({ type: 'error', error: err.message, msg: err.msg ?? null, code: err.code ?? null });
}
