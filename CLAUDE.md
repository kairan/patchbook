# Patchbook

A local web app that reads a Behringer WING console (OSC on UDP 2223) and keeps a patch sheet for an S32 stage box. It is read-only, with two exceptions the user asked for, both only after the user confirms in the UI:
- the **Fixes** tab (`lib/fixes.js`, `POST /api/fixes/apply` and `/api/fixes/undo`) writes the fixes from the mix review;
- the **Recording** tab (`lib/recorder.js` `recorderAction`, `POST /api/recorder`) presses Record / Pause / Stop / Marker on the WING-LIVE SD card recorder and the USB stick recorder. It never changes routing or card settings, never plays back, formats or deletes.

Never add other code that writes to the console unless the user explicitly asks for it, and never call the apply/undo/recorder routes (or `applyChanges`/`undoChanges`/`recorderAction`) yourself: a person presses those buttons.

How the write path stays safe (keep these properties if you change it): the server only writes changes that a fresh check still proposes, with the same before/after values the user saw; it refuses if anything changed on the desk since the check; it first runs a write test on an empty, unpatched channel; every write is read back, and a failed one rolls back everything already written; each apply is logged in `fixLog` so it can be undone. Values are written with the type the console reports (`,f -20` sets -20 dB; floats are native values, not 0..1).

Recorder buttons stay safe the same way: the server reads the recorder fresh and sends nothing if its state differs from what the user saw, or if the action makes no sense from that state; it refuses Record/Stop on the card when the WING-LIVE auto-input setting would switch channels to their ALT inputs (that would change the live sound); after sending, it reads the state back and reports if it didn't change. Each press is logged in the change history.

## Mixer overview

When the user asks about the mixer ("give me an overview", "what's patched", "is 48V on for the pastor's mic", "what changed since Sunday"):

1. Check that Patchbook is running: `curl -s localhost:4545/api/state >/dev/null`. If it isn't, start it in the background with `node server.js` (or `node server.js --demo` when no console is around) and wait a couple of seconds.
2. Read `curl -s 'localhost:4545/api/overview.md?sync=1'`. `?sync=1` reads the console fresh first. Leave it off to use the last sync.
3. Answer from that. For more detail use `/api/state` (JSON: snapshot, notes, history, live) or `/api/saved/<id>` (a saved patch, plus `diff` = what's different on the console now).

The computer running this must be on the same network as the WING. If the overview says the console isn't reachable, say so and suggest checking Wi-Fi and the IP under Settings.

## Code

- `lib/wing.js`: OSC client (query, discovery, `/*S` subscription). `lib/patch.js`: reads the console (channels, aux, buses, mains, matrices, DCAs, mute groups, FX, outputs) and diffs snapshots. `public/mix.js`: works out who feeds each bus/main/matrix, DCA/mute group members, FX users and S32 jacks; shared by the server overview and the UI. `server.js`: HTTP API and SSE. `public/`: the UI, with no build step.
- Finding the console: `discover()` in `lib/wing.js` sends `WING?` (UDP 2222) to the broadcast address of every network the computer is on (so the Ethernet cable's 169.254.x.x is reached even when Wi-Fi is the main network), and host by host on networks up to /22. When the console doesn't answer, the server searches by itself (`autoFind` in `server.js`): broadcasts every 30 s, and the host-by-host scan after 1, 2, 4… minutes, then every 30 min, so a switched-off WING doesn't flood the network. It connects only to the same console as before (serial number in `settings.wingSerial`), or to the only WING found when none is remembered yet (`pickWing`); it never switches by itself to a different console. Not in `--demo`/`--offline`.
- Output routing counts buses/mains/matrices in L/R pairs (`BUS 25` = Bus 13 L). Stereo sources (`/io/in/.../mode` = `ST`) use an odd/even input pair.
- Names and colours: read `/ch/N/$name` and `$col` (what the desk shows). With `clink` = 1 ("link to source") the desk shows the input's name and colour, and the channel's own `name`/`col` stay hidden. Snapshot strips have `name` (shown), `ownName` (hidden) and `linked`.
- Recorders: `/cards/wlive/...` (SD cards; card 1 records outputs `CRD 1–32`, card 2 `CRD 33–64`) and `/rec/...` (USB stick, outputs `REC 1–4`). Unverified on the real console so far: the units of `$stat/sdfree`/`etime` (taken as ms) and `/rec/$time` (taken as seconds), and that `sdlink` = `PAR` means linked cards.
- Language: the UI is in Portuguese (Brazil) by default, with English under Settings (per browser). Text goes through `t()` from `public/i18n.js`, with the English text as the key; add the Portuguese to `public/i18n-pt.js` (a test checks the placeholders match). The server translates its messages (findings, recorder warnings, errors) using the page's `x-lang` header. Change history is stored with `msg()` so each reader sees it in their language. Desk terms (Bus, Main, DCA, Routing → Outputs…) stay in English, as on the WING. `/api/overview.md` stays in English.
- `tools/fake-wing.js`: simulated console used by `--demo` and the tests, including a pretend recorder. Tests: `node --test test/*.test.js` (Node 22 doesn't accept a bare folder).
- Offline practice: saving a patch (with the WING connected) also stores an offline image (`lib/image.js`: the console's raw replies for every address Patchbook reads). `node server.js --offline [name|id]` replays it through the simulator and keeps its own `data/offline.json`, rebuilt at each start, so nothing done offline touches `data/patchbook.json` or the real console (the IP can't be changed in that mode).
- The OSC paths come from the "WING Remote Protocols" document by Patrick-Gilles Maillot.
