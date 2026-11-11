# Patchbook

A local web app that reads a Behringer WING console (OSC on UDP 2223) and keeps a patch sheet for an S32 stage box. It is read-only: never add code that writes parameters to the console unless the user explicitly asks for it.

## Mixer overview

When the user asks about the mixer ("give me an overview", "what's patched", "is 48V on for the pastor's mic", "what changed since Sunday"):

1. Check that Patchbook is running: `curl -s localhost:4545/api/state >/dev/null`. If it isn't, start it in the background with `node server.js` (or `node server.js --demo` when no console is around) and wait a couple of seconds.
2. Read `curl -s 'localhost:4545/api/overview.md?sync=1'`. `?sync=1` reads the console fresh first. Leave it off to use the last sync.
3. Answer from that. For more detail use `/api/state` (JSON: snapshot, notes, history, live) or `/api/saved/<id>` (a saved patch, plus `diff` = what's different on the console now).

The computer running this must be on the same network as the WING. If the overview says the console isn't reachable, say so and suggest checking Wi-Fi and the IP under Settings.

## Code

- `lib/wing.js`: OSC client (query, discovery, `/*S` subscription). `lib/patch.js`: reads the console and diffs snapshots. `server.js`: HTTP API and SSE. `public/`: the UI, with no build step.
- `tools/fake-wing.js`: simulated console used by `--demo` and the tests. Tests: `node --test test/`.
- The OSC paths come from the "WING Remote Protocols" document by Patrick-Gilles Maillot.
