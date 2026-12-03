# Patchbook

Patchbook reads a Behringer WING console (OSC on UDP 2223) and keeps a patch sheet for an S32 stage box. It is a local web app: one computer in the booth runs it, and any phone, tablet or laptop on the same network opens it. It also splits the WING's recordings (WING-LIVE SD cards and the USB stick recorder) into one WAV per track. That part also ships alone as a desktop app, **Patchbook Split**, for macOS, Windows and Linux.

Plain JavaScript (Node ESM, browser ES modules), with no build step and no packages for the web app. Keep it that way: the smallest thing that makes the right behaviour obvious.

## Rules you can't break

1. **The console is read-only, with two exceptions.** Both run only after a person confirms in the UI:
   - the **Fixes** tab writes the fixes from the mix review;
   - the **Recording** tab presses Record / Pause / Stop / Marker.

   Never add other code that writes to the console unless the user explicitly asks for it. Never call the apply, undo or recorder routes yourself (`POST /api/fixes/apply`, `/api/fixes/undo`, `/api/recorder`), or `applyChanges` / `undoChanges` / `recorderAction`: a person presses those buttons. How the write path stays safe: [02_console-writes.md](docs/internals/02_console-writes.md).
2. **A recording card or USB stick is read-only.** Split tracks never writes, deletes or formats a card or a stick. Deleting sessions from a Mac once left the card as `ERASE` on the WING until it was formatted there.
3. **`data/` is the user's real data** (`data/patchbook.json`: notes, saved patches, history). Read it, never clean it up. Tests and `--demo` use their own files.
4. **Kill only what you started.** Never `pkill -f` or kill by name. Patchbook may be running for a service right now.

## Answering questions about the mixer

When the user asks about the mixer ("give me an overview", "what's patched", "is 48V on for the pastor's mic", "what changed since Sunday"):

1. Check that Patchbook is running: `curl -s localhost:4545/api/state >/dev/null`. If it isn't, start it in the background with `npm start` (or `npm run demo` when no console is around), and wait a couple of seconds.
2. Read `curl -s 'localhost:4545/api/overview.md?sync=1'`. `?sync=1` reads the console fresh first; leave it off to use the last sync.
3. Answer from that. For more detail use `/api/state` (JSON: snapshot, notes, history, live) or `/api/saved/<id>` (a saved patch, plus `diff`: what is different on the console now).

The computer running Patchbook must be on the same network as the WING. If the overview says the console isn't reachable, say so, and suggest checking the Wi-Fi and the IP under Settings.

## Where code lives

| Folder | What it is |
| --- | --- |
| `apps/server` | The Patchbook server. `src/main.js` starts it (mode, data file, HTTP). `console.js`: the connection to the WING, live changes and sync. `routes/`: one file per feature with its URLs (console and settings, notes, saved, plan, fixes, recorder). The feature logic sits next to them: `fixes.js`, `recorder.js` (the recorder buttons), `image.js` (offline copies), `export.js` (CSV and overview), `state.js` (what the page gets). `split-app.js` runs Split tracks alone, for a browser. |
| `apps/web` | The pages, with no build step. `index.html` + `app.js` is the full Patchbook: `app.js` has the header, the tab switching and the live updates, and `tabs/` has one file per tab. `split.html` + `split-main.js` is the Split tracks app, which shows `tabs/split.js` alone. `page.js` is what every page needs (language, `api`, toast, confirm dialog); `store.js` is the page's copy of the server state. |
| `apps/desktop` | Patchbook Split: Electron around the Split server and page. See its [README](apps/desktop/README.md). |
| `packages/wing` | Talking to the WING: the OSC codec, the client and network discovery (`wing.js`), reading the console into a snapshot and diffing snapshots (`patch.js`), reading the recorders (`recorder.js`), and the simulator (`fake-wing.js`). Read-only: the code that writes to the console stays in `apps/server`. |
| `packages/model` | Pure functions on a snapshot, used by both the server and the pages: labels, who feeds what (`mix.js`), the re-patch plan (`plan.js`). |
| `packages/i18n` | `t()`, stored messages (`msg`, `msgError`) and the Portuguese text (`pt.js`). Used by the server and the pages. |
| `packages/split` | Split tracks and Join tracks: reading cards and USB sticks, the worker threads, the HTTP routes (`service.js`), track names from the WING (`names.js`), and the Split app's own server (`server.js`) with its optional, read-only WING connection (`desk.js`). |
| `packages/shared` | Small Node helpers: HTTP (`http.js`) and the JSON store (`store.js`). |
| `scripts` | Repo checks (`layout.test.js`). |

How the pieces connect: [01_architecture.md](docs/internals/01_architecture.md). In short:
- Another package is imported by its alias, the same way in Node and in the browser: `import { t } from '#i18n/i18n.js'`. The aliases are in `package.json` under `"imports"`; the pages get the same names from an import map.
- Inside a package, use relative imports.
- Packages never import from `apps/`.
- `packages/model` and `packages/i18n` run in the browser too, so they never import Node modules.
- `scripts/layout.test.js` checks all of this.

## Adding things

- **An API route:** add it to the feature's file in `apps/server/src/routes/` (Split/Join: `packages/split/src/service.js`). A new feature gets its own routes file, listed in `ROUTES` in `apps/server/src/main.js`. A routes function answers its own URLs and returns `false` for the others. Keep the work in a module next to it, and keep the route thin.
- **A tab:** add a button and a `<section id="view-…">` in `index.html`, and a file in `apps/web/src/tabs/` that draws it, with a `render` function that `renderAll()` in `app.js` calls. Take shared helpers from `page.js` and the server state from `store.js`.
- **Something the page and the server both compute:** put it in `packages/model`, never in two copies.
- **UI text:** wrap it in `t('English text')` and add the Portuguese to `packages/i18n/src/pt.js`. Details: [04_i18n.md](docs/internals/04_i18n.md).
- **A test:** write it next to the file it tests, as `<name>.test.js`. For tests that need a console, use `fakeConsole()` from `#wing/fake-wing.js`.
- **A new package:** create `packages/<name>/src/`, add `"#<name>/*"` to `package.json` `"imports"`, and, if the pages use it, add it to the import maps in `apps/web/src/*.html` and to `BROWSER_PACKAGES` in `packages/shared/src/http.js`. If the desktop app needs it, also add it to `apps/desktop/scripts/stage.mjs` and `apps/desktop/package.json`.

## Hit every surface

The Split/Join code runs in three places, so a change to it must work in all of them:
- the full web app's Split tracks tab;
- the Split app in a browser (`npm run split`);
- the desktop app on macOS, Windows and Linux. Its paths, eject and folder rules differ per OS.

Text needs both languages. Check whether the docs still hold.

## Verifying

- `npm test` runs every test (`*.test.js` in `apps/`, `packages/` and `scripts/`). They run one file at a time, because the simulator uses the WING's fixed UDP ports. One file: `node --test packages/split/src/join.test.js`.
- `npm run demo` starts the full app against the simulator (port 4545); `npm run split` starts the Split app (port 4546).
- After changing a page, open it and check there are no console errors.
- Desktop: `cd apps/desktop && npm install && npm start`. The `--smoke-test` flag opens the app, checks the page, prints the result and quits.
- Testing practices: [05_testing.md](docs/internals/05_testing.md).

## Internal docs

| Area | Read first |
| --- | --- |
| Layout, aliases, how the desktop app is built from the same code | [01_architecture.md](docs/internals/01_architecture.md) |
| Fixes and Recording: how writes to the console stay safe | [02_console-writes.md](docs/internals/02_console-writes.md) |
| WING OSC facts checked on the real console, discovery, recorders, offline copies | [03_wing.md](docs/internals/03_wing.md) |
| Translations | [04_i18n.md](docs/internals/04_i18n.md) |
| Tests and the simulator | [05_testing.md](docs/internals/05_testing.md) |
| Split tracks and Join tracks: card format, names, the desktop app | [06_split-tracks.md](docs/internals/06_split-tracks.md) |

These docs hold decisions, their reasons, and the traps the code can't show. They are not file catalogs. When a decision changes, rewrite the paragraph; don't append to it.

## Taste

- Complexity belongs at the edges (talking to the console, reading cards, each OS). The model stays pure, and the page stays dumb.
- Default to no comment. Write one for a constraint, a console quirk or an invariant the code can't show.
- Commit or push only when the user asks.
