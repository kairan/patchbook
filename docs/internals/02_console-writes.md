# Writing to the console

Patchbook is read-only except for two things the user asked for, each only after the user confirms it on the page:
- **Fixes:** [`fixes.js`](../../apps/server/src/fixes.js), through `POST /api/fixes/apply` and `/api/fixes/undo`, writes the fixes from the mix review.
- **Recording:** `recorderAction` in [`recorder.js`](../../apps/server/src/recorder.js), through `POST /api/recorder`, presses Record / Pause / Stop / Marker on the WING-LIVE SD card recorder and on the USB stick recorder.

The recorder never changes routing or card settings, and never plays back, formats or deletes.

Agents never call these routes or functions. A person presses the buttons.

## Fixes

Keep each of these properties if you change the write path:
- **Fresh check:** the server writes only the changes a fresh check still proposes, with the same before and after values the user saw.
- **Nothing changed since:** it refuses if anything changed on the desk since the check.
- **Write test first:** before the real changes, it does a write test on an empty, unpatched channel.
- **Read-back:** every write is read back. If one fails, everything already written is rolled back.
- **Undo:** each apply is logged in `fixLog`, so it can be undone.
- **Value types:** values are written with the type the console reports. `,f -20` sets −20 dB: floats are native values, not 0..1.

## Recorder buttons

- **Fresh state:** the server reads the recorder fresh, and sends nothing if its state differs from what the user saw, or if the action makes no sense from that state.
- **Live sound:** it refuses Record/Stop on the card when the WING-LIVE auto-input setting would switch channels to their ALT inputs. That would change the live sound.
- **Read-back:** after sending, it reads the state back and reports if it didn't change.
- **History:** each press is logged in the change history.
