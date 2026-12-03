# Patchbook

A patch sheet for church sound that keeps itself in sync with a **Behringer WING** and **S32** stage box.

- **Patch sheet:** shows every channel's name, colour, input (e.g. `S32 5`), 48V and gain, read from the console. You can add your own notes per channel: mic or DI, stand or location, anything else. Includes print and CSV export.
- **Stage box:** shows all 32 S32 jacks and which channel each one feeds, so you know what to plug where.
- **Changes:** each sync is compared with the previous one and lists what changed, e.g. "Ch 3 input moved S32 3 → S32 27" or "S32 20 48V turned ON".
- **Live:** mutes and fader levels update as the console changes.
- **Read-only:** it never changes anything on the WING, so it's safe to leave running during a service. The only exceptions are the **Fixes** and **Recording** buttons, and each one asks you first.

## Run it

Needs Node.js 22 or newer. There are no packages to install.

```sh
npm start         # real console
npm run demo      # simulated WING, to try it without the desk
```

It prints two addresses: one for the computer it runs on, and one for phones and tablets on the same Wi-Fi.
Under **Settings**, enter the WING's IP address (shown on the console under Setup → Remote) or press **Find on network**.

The computer running Patchbook must be on the same network as the WING, because it talks to the console over OSC on UDP port 2223.
Your data is saved in `data/patchbook.json`. Copy that file to back it up.

## Patchbook Split (desktop app)

Split tracks (a WING-LIVE SD card or USB stick recording → one WAV per track) and Join tracks also come as a desktop app for macOS, Windows and Linux. It doesn't need the console, but when a WING is on the network it names the tracks after it (it only reads from the console). See [apps/desktop/README.md](apps/desktop/README.md). Without installing it, `npm run split` opens the same page in a browser.

## Working on it

```sh
npm test
```

[AGENTS.md](AGENTS.md) explains where the code lives and how to add to it. [docs/internals](docs/internals) has the decisions behind it.
