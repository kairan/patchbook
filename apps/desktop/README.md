# Patchbook Split

A desktop app for macOS, Windows and Linux with only two parts of Patchbook: **Split tracks** (a WING recording, from a WING-LIVE SD card or the USB stick recorder → one WAV per track) and **Join tracks** (tracks → one stereo WAV). It doesn't need the console; with a WING on the same network it reads the track names from it, and never changes anything on the desk.

It runs the same code as the "Split tracks" tab in the web app, so a fix in one shows up in the other:

- `packages/split/src/service.js`: the Split/Join routes (shared with the web app's server).
- `packages/split/src/server.js`: the app's own small server, on 127.0.0.1 only.
- `apps/web/src/tabs/split.js`: the screen (shared with the web app). `split.html` and `split-main.js` are the app's page, and `page.js` what both pages share.
- `apps/desktop/main.js`: the Electron window, the system's folder window, and the question before quitting while a split runs.

`scripts/stage.mjs` copies those folders (same layout) into `apps/desktop/core/`, which is what gets packaged. Edit the originals, never `core/`. More in [docs/internals/01_architecture.md](../../docs/internals/01_architecture.md).

## Run it while working on it

```sh
cd apps/desktop
npm install
npm start
```

Without Electron, the same page also runs in a browser: `npm run split` (from the repo root), then open http://127.0.0.1:4546.

## Build

Each system builds its own app:

```sh
npm run dist -- --mac dmg --arm64 --x64   # on a Mac
npm run dist -- --win nsis --x64          # on Windows
npm run dist -- --linux AppImage --x64    # on Linux
```

The files land in `apps/desktop/dist/`. To check that a build starts: run the app with `--smoke-test`. It opens the page, prints the result and quits.

The GitHub workflow **Patchbook Split app** (`.github/workflows/split-app.yml`) builds all three. You can run it from the Actions tab, or push a tag like `split-v0.1.0` to also publish the builds as a release.

## Opening an unsigned build

The builds aren't signed with an Apple or Microsoft certificate yet, so each system warns the first time:

- **macOS:** open the `.dmg` and drag the app to Applications. The first time, macOS says it can't verify the app. Go to System Settings → Privacy & Security and click **Open Anyway**. If it says the app is "damaged", run `xattr -cr "/Applications/Patchbook Split.app"` once.
- **Windows:** SmartScreen says "Windows protected your PC". Click **More info → Run anyway**.
- **Linux:** make the AppImage executable (`chmod +x`) and run it.

Settings (save folder, added folders, speeds) are kept in the app's data folder: `~/Library/Application Support/Patchbook Split` on macOS, `%APPDATA%\Patchbook Split` on Windows, `~/.config/Patchbook Split` on Linux.

## Differences from the web app's tab

- **Track names:** with the computer on the WING's network, the app finds the console by itself (or use **Find on network**, or type its IP) and names the tracks after what feeds them, like the web app. Names are noted when a card or the USB stick starts recording only while the app is open. Without a WING, you type the names, or leave them blank and the files are just numbered.
- **macOS:** the first time it looks for the WING, macOS asks to allow access to the local network. Allow it, or the console can't be found.
- **Windows:** the first time, Windows Firewall asks whether Patchbook Split may use the network. Allow it on private networks, or the console's answers don't get through.
- **Eject:** works on macOS and Linux. On Windows, eject the card or stick from File Explorer.
