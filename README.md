# Patchbook

A patch sheet for church sound that keeps itself in sync with a **Behringer WING** and **S32** stage box.

- **Patch sheet:** shows every channel's name, colour, input (e.g. `S32 5`), 48V and gain, read from the console. You can add your own notes per channel: mic or DI, stand or location, anything else. Includes print and CSV export.
- **Stage box:** shows all 32 S32 jacks and which channel each one feeds, so you know what to plug where.
- **Changes:** each sync is compared with the previous one and lists what changed, e.g. "Ch 3 input moved S32 3 → S32 27" or "S32 20 48V turned ON".
- **Live:** mutes and fader levels update as the console changes.
- **Read-only:** it never changes anything on the WING, so it's safe to leave running during a service.

## Run it

Needs Node.js 20 or newer. There are no packages to install.

```sh
node server.js          # real console
node server.js --demo   # simulated WING, to try it without the desk
```

It prints two addresses: one for the computer it runs on, and one for phones and tablets on the same Wi-Fi.
Under **Settings**, enter the WING's IP address (shown on the console under Setup → Remote) or press **Find on network**.

The computer running Patchbook must be on the same network as the WING, because it talks to the console over OSC on UDP port 2223.
Your data is saved in `data/patchbook.json`. Copy that file to back it up.

## Tests

```sh
node --test test/
```
