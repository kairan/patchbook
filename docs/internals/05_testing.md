# Testing

- **Where tests live:** next to the file they test, as `<name>.test.js`. `npm test` finds them in `apps/`, `packages/` and `scripts/`.
- **One file at a time:** `npm test` runs with `--test-concurrency=1`, because the simulator binds the WING's real UDP ports (2222 and 2223), so two files can't each start one. For the same reason, stop `npm run demo` before running the tests.
- **The simulator:** [`fake-wing.js`](../../packages/wing/src/fake-wing.js) is the simulated console behind `--demo`, `--offline` and the tests. It includes a pretend recorder. `fakeConsole()` starts one on 127.0.0.1 together with a client pointed at it. Tests in one file share it and may change its values, so put a setting back when a later test relies on it.
- **Fixing a bug:** first add a test that fails without the fix.
- **Pages:** a page change needs a real look. Run `npm run demo` (or `npm run split`), open the page, and check there are no console errors. In the desktop app, `--smoke-test` opens the page, checks it drew the Split and Join sections without errors, and quits.
