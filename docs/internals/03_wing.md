# The WING

The OSC paths come from the "WING Remote Protocols" document by Patrick-Gilles Maillot. Facts marked "checked" were confirmed on the real console.

## Finding the console

`discover()` in [`wing.js`](../../packages/wing/src/wing.js) sends `WING?` to UDP port 2222 in two ways:
- **Broadcast:** to the broadcast address of every network the computer is on. So an Ethernet cable on 169.254.x.x is reached even when Wi-Fi is the main network.
- **Host by host:** to every address on networks up to /22.

When the console doesn't answer, the server searches by itself (`autoFind` in [`console.js`](../../apps/server/src/console.js)):
- It broadcasts every 30 s.
- It does the host-by-host scan after 1, 2, 4… minutes, then every 30 min, so a switched-off WING doesn't flood the network.
- It connects only to the same console as before (serial number in `settings.wingSerial`), or to the only WING found when none is remembered yet (`pickWing`). It never switches to a different console by itself.
- It doesn't search in `--demo` or `--offline`.

## Values (checked on the real console, 2026-11-20)

- **Integer settings:** one sent as `,i` takes the number shown on screen, not a 0-based index. `/io/in/A/n/col` `,i 1` is colour "1", the default; `/ch/N/in/conn/in` `,i 7` is input 7.
- **S32 input gain:** `/io/in/A/n/g`, sent as `,f` in dB, moves in 2.5 dB steps from −2.0 to 45.5. So 0 dB doesn't exist: it stays at 0.5.
- **Stereo input pairs:** an ST pair shares its name and gain. Writing `/io/in/A/10/name` also renames input 9. Name a pair once, and give the two inputs separate names only after setting them to mono (`M`).
- **Output routing:** buses, mains and matrices are counted in L/R pairs (`BUS 25` is Bus 13 L). Stereo sources (`/io/in/.../mode` = `ST`) use an odd/even input pair.

## Names and colours

Read `/ch/N/$name` and `$col`: what the desk shows. With `clink` = 1 ("link to source"), the desk shows the input's name and colour, and the channel's own `name`/`col` stay hidden. Snapshot strips have `name` (shown), `ownName` (hidden) and `linked`.

## Recorders

- **SD cards:** `/cards/wlive/...`. Card 1 records outputs `CRD 1–32`, card 2 records `CRD 33–64`.
- **USB stick:** `/rec/...`, outputs `REC 1–4`.
- **Free space:** `$stat/sdfree` is in ms. Checked 2026-11-20: 10386060 is the console's own "2:53:06:06" on a 64 GB card with 32 tracks.
- **Not checked yet:**
  - `etime`: taken as ms, like `sdfree`;
  - `/rec/$time`: taken as seconds;
  - `sdlink` = `PAR`: taken as linked cards.

## Offline copies

Saving a patch while the WING is connected also stores an offline image: [`image.js`](../../apps/server/src/image.js) records the console's raw replies for every address Patchbook reads.

`npm start -- --offline [name|id]` replays that image through the simulator. It keeps its own `data/offline.json`, rebuilt at each start, so nothing done offline touches `data/patchbook.json` or the real console. The IP can't be changed in that mode.
