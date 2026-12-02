# Split tracks and Join tracks

## The card

A WING-LIVE card holds `X_LIVE/<session>/`: `SE_LOG.BIN` plus one multichannel WAV, in pieces of up to 4 GB.
- **Folder name:** a FAT date-time of when the recording started, by the console's clock.
- **Sample format:** the WAVs are 32-bit, with the lowest byte always 0. So tracks are written as 24-bit, unless a sampled check finds the low byte in use.

Split tracks only reads the card. It never writes, deletes or formats it.

## Where recordings come from

- **A card in this computer's reader:** found on macOS at `/Volumes/*/X_LIVE`, on Linux under `/media`, `/run/media` and `/mnt`, and on Windows on drive letters D: to Z:. `PATCHBOOK_CARD_ROOTS` overrides where it looks, for testing.
  - A recording on a card is first copied to a folder on the computer (with an optional byte-by-byte check, off by default), then the copy is split.
- **Folders the card's files were copied to:** `settings.splitSources`, which can be a copied `X_LIVE` folder, loose session folders or one session (see `sessionDirs`).
  - Files already on the computer are split where they are. Nothing is copied, and the source is left untouched.

The split runs in a worker thread and writes one mono WAV per track, with progress and a time estimate. The speeds it learns are kept in `settings.splitSpeeds`.

## Track names

- **Noted while recording:** when a card starts recording, the full app notes each track's source name (`store.data.recordings`, checked every 15 s; see `noteRecorder` in [`recordings.js`](../../apps/server/src/recordings.js)).
- **Used by a split, in this order:**
  1. the names noted for that recording, matched by time, or by length when the console clock is off;
  2. otherwise, the desk's names now;
  3. the page lets you edit them in either case.
- **In the desktop app:** there is no console, so the names are typed, or the files are just numbered.

## Join

Join puts mono WAVs from a split recording into one new stereo WAV in the same folder. Each track goes left, right or to both sides, at a chosen level.
- **Exact copy:** one track per side at 0 dB copies the samples exactly, in their own format.
- **Mix:** anything else is mixed into 32-bit float. If the mix goes over 0 dBFS, the whole file is lowered so it peaks at −0.1 dBFS.
- **Safe writing:** the file is written as a hidden `.part` and renamed when done. It never replaces a file: it adds " 2", " 3"… to the name.
- **One at a time:** one join runs at a time, in a worker thread.

## Each OS

- **Folder rules:** `onThisComputer` in [`service.js`](../../packages/split/src/service.js). On macOS and Linux, a save folder must be in the home folder or on a mounted disk (`/Volumes`, `/media`, `/run/media`, `/mnt`); on Windows, any drive or network path is accepted.
- **Eject:** [`os-tools.js`](../../packages/split/src/os-tools.js) uses `diskutil` on macOS and `udisksctl` on Linux. On Windows there is none: the page says to use File Explorer.
- **Choosing a folder:**
  - in the full app on a Mac, the Mac's own folder window, but only for a page open on that Mac;
  - in the desktop app, Electron's dialog;
  - otherwise, typing a path.

## The desktop app

- **Builds:** `.github/workflows/split-app.yml` builds a dmg, an nsis installer and an AppImage, each on its own OS's runner. It opens each build once with `--smoke-test`. A tag `split-v*` publishes a release.
- **Signing:** builds are unsigned. Opening them is explained in the desktop [README](../../apps/desktop/README.md).
