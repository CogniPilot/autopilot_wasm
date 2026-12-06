# autopilot_wasm

Open-source autopilot firmware built to WebAssembly from its **official source, unmodified**, for
software-in-the-loop simulation in the browser.

| Firmware | Status | Licence |
|---|---|---|
| ArduPilot (Copter) | built from upstream's own `wasm` board | GPLv3 |
| PX4 | in progress | BSD-3-Clause |
| Betaflight | planned | GPLv3 |
| Cerebri | planned | Apache-2.0 |

## Using a build

`builds.json` on this repository's Pages site lists every build: the firmware, vehicle, upstream commit,
licence, source link, and the size and SHA-256 of each file. Paths are relative to `builds.json`. A page
loads the module (for ArduPilot, `arducopter.js` with its `arducopter.wasm`) in a Web Worker.

ArduPilot's wasm build uses WebAssembly threads, so the page that runs it must be cross-origin isolated.

## Adding a version

Add an entry to `firmware/<firmware>.json` with the upstream commit. CI then:
- fetches that commit;
- builds it with the pinned Emscripten;
- smoke-tests it (a MAVLink HEARTBEAT);
- publishes it on Pages and in `builds.json`;
- keeps a release with the firmware's licence (`COPYING.txt`) and a source note (`SOURCE.md`).

## Licences

Each build carries its firmware's licence and a link to its exact, unmodified source. Each release also
attaches a source archive of that commit and the submodules it builds with, and the workflow that built it
is linked from SOURCE.md. The firmware is never combined with anything else here. The scripts and workflow
in this repository are Apache-2.0 (LICENSE).
