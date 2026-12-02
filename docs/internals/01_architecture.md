# Architecture

Patchbook is plain JavaScript with no build step. Node runs the server files as they are, and the browser loads the page files as they are. Keep it so: a fix is an edit and a reload, and anyone can open any file and read what runs.

## Apps and packages

Taken from T3 Code's layout:
- `apps/` are things you start: the server, the pages, the desktop app.
- `packages/` are the parts they share.

A package never imports from an app, and code that runs in the browser never imports Node modules. [`scripts/layout.test.js`](../../scripts/layout.test.js) fails when either rule is broken.

There is one `package.json` (at the root), not one per package. No package has dependencies, so a package is just a folder with a `src/`. The desktop app is the exception: it has its own `package.json`, because Electron and electron-builder live only there. The web app still needs nothing installed.

## One import name in Node and in the browser

Shared code is imported by alias, for example `#i18n/i18n.js` or `#model/mix.js`:
- **Node** resolves these through `"imports"` in the root `package.json`.
- **The pages** resolve the same names through an import map in each HTML file.
- **The servers** serve `/packages/<name>/…` from `packages/<name>/src`, but only for the packages listed in `BROWSER_PACKAGES` in [`http.js`](../../packages/shared/src/http.js). Server code is never served.

So a module in `packages/model` runs unchanged on both sides, and the server's overview and the page always compute "who feeds what" the same way.

## Two servers, one Split service

- **The full app:** [`apps/server/src/main.js`](../../apps/server/src/main.js) owns the console connection and every console route. It listens on every address, so phones can open it.
  - What the server's parts share is one `ctx` object: the store, the WING client, `broadcast`, and what [`console.js`](../../apps/server/src/console.js) and [`names.js`](../../packages/split/src/names.js) add (status, live values, `sync`, the track names…).
  - Each file in `routes/` is a function `(ctx, route, req, res, url, t)` that answers its own URLs and returns `false` for the others. `main.js` asks each one in turn.
- **The Split routes:** they live in [`packages/split/src/service.js`](../../packages/split/src/service.js), as one `handle(route, …)` that returns `false` for routes that aren't its own. The full app passes its routes through it.
- **The Split app's server:** [`packages/split/src/server.js`](../../packages/split/src/server.js) serves only that service and `split.html`. A WING is optional: [`desk.js`](../../packages/split/src/desk.js) connects to one, read-only, only for the track names. It listens on 127.0.0.1 only, refuses any `Host` header that isn't its own (against DNS rebinding), and refuses changes from another `Origin`.

## The desktop app is staged from the same files

[`apps/desktop/scripts/stage.mjs`](../../apps/desktop/scripts/stage.mjs) copies the folders the Split app needs (`apps/web/src` and four packages, without tests) into `apps/desktop/core/`. They keep the same layout, and the script writes a `core/package.json` with the matching aliases.
- The Electron main process imports `#split/…` and `#i18n/…` through `apps/desktop/package.json`, which points the aliases into `core/`.
- `core/` is generated and ignored by git. Edit the originals.
- `asar` is off so the worker threads (`split-worker.js`, `join-worker.js`) load from real files.

## The pages

`app.js` keeps only the header, the tab switching and the live updates from `/api/events`. It hands each event to the tab it concerns.
- **One file per tab:** each tab is in `apps/web/src/tabs/`. A tab draws itself from the state in [`store.js`](../../apps/web/src/store.js), which `app.js` replaces with `setState` when the server sends a new one.
- **Drawn only when open:** the mix tabs (stage box, re-patch, buses, mains, matrix, DCA, effects) are drawn only while on screen, because live fader moves would redraw them all the time.
- **Shared basics:** [`page.js`](../../apps/web/src/page.js) holds what every page needs. The Split tracks app's page uses it as well.
