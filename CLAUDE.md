# Patchbook

A local web app that reads a Behringer WING console (OSC on UDP 2223) and keeps a patch sheet for an S32 stage box. It is read-only, with one exception the user asked for: the **Fixes** tab (`lib/fixes.js`, `POST /api/fixes/apply` and `/api/fixes/undo`) writes the fixes from the mix review, only after the user confirms them in the UI. Never add other code that writes parameters to the console unless the user explicitly asks for it, and never call the apply/undo routes (or `applyChanges`/`undoChanges`) yourself: a person presses that button.

How the write path stays safe (keep these properties if you change it): the server only writes changes that a fresh check still proposes, with the same before/after values the user saw; it refuses if anything changed on the desk since the check; it first runs a write test on an empty, unpatched channel; every write is read back, and a failed one rolls back everything already written; each apply is logged in `fixLog` so it can be undone. Values are written with the type the console reports (`,f -20` sets -20 dB; floats are native values, not 0..1).

## Mixer overview

When the user asks about the mixer ("give me an overview", "what's patched", "is 48V on for the pastor's mic", "what changed since Sunday"):

1. Check that Patchbook is running: `curl -s localhost:4545/api/state >/dev/null`. If it isn't, start it in the background with `node server.js` (or `node server.js --demo` when no console is around) and wait a couple of seconds.
2. Read `curl -s 'localhost:4545/api/overview.md?sync=1'`. `?sync=1` reads the console fresh first. Leave it off to use the last sync.
3. Answer from that. For more detail use `/api/state` (JSON: snapshot, notes, history, live) or `/api/saved/<id>` (a saved patch, plus `diff` = what's different on the console now).

The computer running this must be on the same network as the WING. If the overview says the console isn't reachable, say so and suggest checking Wi-Fi and the IP under Settings.

## Code

- `lib/wing.js`: OSC client (query, discovery, `/*S` subscription). `lib/patch.js`: reads the console (channels, aux, buses, mains, matrices, DCAs, mute groups, FX, outputs) and diffs snapshots. `public/mix.js`: works out who feeds each bus/main/matrix, DCA/mute group members, FX users and S32 jacks; shared by the server overview and the UI. `server.js`: HTTP API and SSE. `public/`: the UI, with no build step.
- Output routing counts buses/mains/matrices in L/R pairs (`BUS 25` = Bus 13 L). Stereo sources (`/io/in/.../mode` = `ST`) use an odd/even input pair.
- Names and colours: read `/ch/N/$name` and `$col` (what the desk shows). With `clink` = 1 ("link to source") the desk shows the input's name and colour, and the channel's own `name`/`col` stay hidden. Snapshot strips have `name` (shown), `ownName` (hidden) and `linked`.
- `tools/fake-wing.js`: simulated console used by `--demo` and the tests. Tests: `node --test test/`.
- Offline practice: saving a patch (with the WING connected) also stores an offline image (`lib/image.js`: the console's raw replies for every address Patchbook reads). `node server.js --offline [name|id]` replays it through the simulator and keeps its own `data/offline.json`, rebuilt at each start, so nothing done offline touches `data/patchbook.json` or the real console (the IP can't be changed in that mode).
- The OSC paths come from the "WING Remote Protocols" document by Patrick-Gilles Maillot.
