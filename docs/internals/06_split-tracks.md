# Split tracks and Join tracks

## The card

A WING-LIVE card holds `X_LIVE/<session>/`: `SE_LOG.BIN` plus one multichannel WAV, in pieces of up to 4 GB.
- **Folder name:** a FAT date-time of when the recording started, by the console's clock.
- **Sample format:** the WAVs are 32-bit, with the lowest byte always 0. So tracks are written as 24-bit, unless a sampled check finds the low byte in use.

## The USB stick

The WING's 4-track USB recorder writes one WAV per recording into the folder chosen on the console (REC PATH): 2 or 4 tracks, 16 or 24-bit. "NEW FILE" on the console starts another file without stopping.
- **No naming rule to rely on:** Behringer's manual doesn't give the file names, so a recording is any plain-PCM WAV with 2 or 4 tracks, at most two folders down (`stickFiles` in [`split.js`](../../packages/split/src/split.js)). `X_LIVE`, WING-LIVE pieces, hidden files (the Mac's `._` copies) and `original` folders (a split's copy, when the save folder is on a small disk) are left out. Headers are cached by size and time of last write: the page asks every 4 s.
- **Piece names:** `00000001.WAV`… make a WING-LIVE recording only with `SE_LOG.BIN`, an 8-hex session folder name or 32-bit samples (`isLiveSession`). Without those, each such file is a stick take of its own, since the stick's own names aren't known.
- **The rule's limit:** a save folder is refused on a card or a stick the app found. A stick it doesn't find by itself (over 512 GB, so added as a folder) isn't protected that way: there is no telling it apart from an external drive the user may want to save on.
- **Which disks:** only disks of their own (a folder under `/media` or `/mnt` on the computer's disk isn't one) up to 512 GB are searched by themselves, at most 200 folders each (the page asks every 4 s). The WING wants a FAT32 stick; a big external drive with music would otherwise fill the list. Its files can still be used by adding the folder.
- **Start time:** the file's creation time (the console's clock, kept by the stick), when it is at least the recording's length before the last write (more after a pause). Otherwise, as after a copy that stamps both with the copy's time, the last write minus the length.
- **A recording, not checked on a real stick yet:** the file names, `/rec/$actfile` (taken as a path whose last part is the file's name) and whether files are cut at 4 GB.

Split tracks only reads the card and the stick. It never writes, deletes or formats them.

## Where recordings come from

- **A card in this computer's reader, or a USB stick:** found on macOS under `/Volumes`, on Linux under `/media`, `/run/media` and `/mnt`, and on Windows on drive letters D: to Z:. A card has an `X_LIVE` folder; a stick has recordings from the USB recorder. `PATCHBOOK_CARD_ROOTS` overrides where it looks, for testing.
  - A recording on a card or a stick is first copied to a folder on the computer (with an optional byte-by-byte check, off by default), then the copy is split.
- **Folders the files were copied to:** `settings.splitSources`, which can be a copied `X_LIVE` folder, loose session folders, one session, or the files from a stick (see `recordingsIn`).
  - Files already on the computer are split where they are. Nothing is copied, and the source is left untouched.

The split runs in a worker thread and writes one mono WAV per track, with progress and a time estimate. The speeds it learns are kept in `settings.splitSpeeds`.

## Track names

- **Noted while recording:** when a card or the USB stick starts recording, the app notes each track's source name (`store.data.recordings`, checked every 15 s; see `noteRecorder` in [`names.js`](../../packages/split/src/names.js)). For the stick it also notes the file the console says it's writing. Both apps do this while they're open and a WING answers. A take first seen already recording or paused (the app started mid-take) is noted then, as `joined`, even if an earlier run left a take with the same file name open (names repeat). A poll with no answer changes nothing. A new file name on the stick ("NEW FILE") is the same take in another file, with the same names, even though its time starts again. Otherwise, while recording, a take's time that fell below half of the last one read while recording means a new take, even when a stop and a start fell between two looks (half, because card `etime` is taken as ms and `/rec/$time` as s, both unchecked; a pause may show 0, so pauses aren't compared). A stop time is only written for a take seen ending.
- **Routing kept for later:** card and stick routing are compared apart, with the keys sorted (the console's answers come in any order). A recorder whose answers didn't all come back keeps what was known (a timed-out query isn't a routing). Without the console's source names, a recorder whose routing changed has none until a read that has them; that read is tried again at most once a minute.
- **Used by a split, in this order:**
  1. the names noted for that recording: for a stick, by its file name (names repeat, so the take with that name that started closest to it, within a day); otherwise by time, or by length when the console clock is off;
  2. otherwise, the desk's names now (card 1's tracks `CRD 1–32`, or the stick's `REC 1–4`);
  3. the page lets you edit them in either case.
- **In the desktop app:** the WING is optional. With one on the network (found by itself, by "Find on network", or by its IP), the names come from it the same way. [`desk.js`](../../packages/split/src/desk.js) only reads from it; the desktop app has no code that writes to the console. With no WING, the names are typed, or the files are just numbered.

## Join

Join puts mono WAVs from a split recording into one new stereo WAV in the same folder. Each track goes left, right or to both sides, at a chosen level.
- **Exact copy:** one track per side at 0 dB copies the samples exactly, in their own format.
- **Mix:** anything else is mixed into 32-bit float. If the mix goes over 0 dBFS, the whole file is lowered so it peaks at −0.1 dBFS.
- **Safe writing:** the file is written as a hidden `.part` and renamed when done. It never replaces a file: it adds " 2", " 3"… to the name.
- **One at a time:** one join runs at a time, in a worker thread.

## Each OS

- **Folder rules:** `onThisComputer` in [`service.js`](../../packages/split/src/service.js). On macOS and Linux, a save folder must be in the home folder or on a mounted disk (`/Volumes`, `/media`, `/run/media`, `/mnt`); on Windows, any drive or network path except the Windows, Program Files and ProgramData folders. A save folder is never on a card or a stick: `onCard` checks the real path (links, letter case and accents on a Mac, `\\?\E:\` on Windows) and the disk itself, since a card or a stick is always a disk of its own.
- **Eject:** [`os-tools.js`](../../packages/split/src/os-tools.js) uses `diskutil` on macOS and `udisksctl` on Linux. On Windows there is none: the page says to use File Explorer.
- **Choosing a folder:**
  - in the full app on a Mac, the Mac's own folder window, but only for a page open on that Mac;
  - in the desktop app, Electron's dialog;
  - otherwise, typing a path.

## The desktop app

- **Builds:** `.github/workflows/split-app.yml` builds a dmg, an nsis installer and an AppImage, each on its own OS's runner. It opens each build once with `--smoke-test`. A tag `split-v*` publishes a release.
- **Signing:** builds are unsigned. Opening them is explained in the desktop [README](../../apps/desktop/README.md).
