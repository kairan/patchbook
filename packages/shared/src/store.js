// Tiny JSON-file store. Writes are atomic (temp file + rename).
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  settings: { wingIp: '', stageboxPort: 'A' },
  snapshot: null,   // last full read from the console
  notes: {},        // { [ch]: { mic, stand, notes } } — things the console doesn't know
  history: [],
  saved: [],        // [{ id, name, at, snapshot, notes }] — patches the team chose to keep
  fixLog: [],       // [{ id, at, changes: [{ address, label, type, from, to, fromText, toText }], undone? }] — newest first, for Undo
};

export class Store {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      this.data = { ...structuredClone(DEFAULTS), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch (err) {
      if (err.code !== 'ENOENT') {
        const backup = `${file}.broken-${Date.now()}`;
        fs.copyFileSync(file, backup);
        console.warn(`Could not read ${file} (${err.message}); saved a copy to ${backup} and started fresh.`);
      }
      this.data = structuredClone(DEFAULTS);
    }
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
