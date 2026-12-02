// What the page gets as "the state" (GET /api/state and the 'state' event).

/** Everything the page shows, without what other tabs read on their own. */
export function publicState(ctx) {
  const { store, status, live, liveStrips } = ctx;
  const { DEMO, OFFLINE, offlinePatch } = ctx.mode;
    const { saved, ...rest } = store.data;
    const { fixLog, recordings, splitLog, cardRouting, ...shown } = rest; // the Split tracks tab reads its own
    return { ...shown, saved: saved.map(savedSummary), status, live, liveStrips, lastFix: lastFix(store), demo: DEMO,
      offline: OFFLINE ? { name: offlinePatch.name, at: offlinePatch.at } : null };
}

// The last confirmed fix, for the Undo button.
export function lastFix(store) {
  const f = store.data.fixLog?.[0];
  return f ? { id: f.id, at: f.at, undone: !!f.undone, count: f.changes.length } : null;
}

export function savedSummary(p) {
  return { id: p.id, name: p.name, at: p.at, syncedAt: p.snapshot.at, patched: p.snapshot.channels.filter((c) => c.src.grp !== 'OFF').length, offlineReady: !!p.image };
}
