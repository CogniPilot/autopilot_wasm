# autopilot_wasm

Open-source autopilot firmware built to WebAssembly from its **official source, unmodified**, for
software-in-the-loop simulation in the browser.

| Firmware | Status | Licence |
|---|---|---|
| ArduPilot (Copter) | built from upstream's own `wasm` board | GPLv3 |
| PX4 | in progress | BSD-3-Clause |
| Betaflight | its `SITL` target, built with Emscripten through build flags only | GPLv3 |
| Cerebri | planned | Apache-2.0 |

## Using a build

`builds.json` on this repository's Pages site lists every build: the firmware, vehicle, upstream commit,
licence, source link, and the size and SHA-256 of each file. Paths are relative to `builds.json`. A page
loads the module (for ArduPilot, `arducopter.js` with its `arducopter.wasm`) in a Web Worker.

ArduPilot's wasm build uses WebAssembly threads, so the page that runs it must be cross-origin isolated.

Betaflight's SITL build (`betaflight_sitl.js`, an ES module, also threaded) talks to its simulator over
the UDP ports it uses with Gazebo. The socket shim linked into it (`sitl/betaflight/sitl-net-pre.js`) keeps
those ports in memory: the page calls `sitlNet.deliver(port, bytes)` to send simulator state (port 9003) and
RC (9004), and sets `sitlNet.onSend(port, bytes)` to receive motor commands (9002). It needs its EEPROM
before it boots: start one instance with `--config <file>` to write it, then pass those bytes to the
instance that flies (`scripts/smoke-betaflight.mjs` does both).

## Adding a version

Add an entry to `firmware/<firmware>.json` with the upstream commit. CI (`.github/workflows/firmware.yml`) then:
- fetches that commit;
- builds it with the pinned Emscripten;
- smoke-tests it (ArduPilot: a MAVLink HEARTBEAT; Betaflight: motor packets answering simulator state);
- publishes it on Pages and in `builds.json`;
- keeps a release with the firmware's licence (`COPYING.txt`) and a source note (`SOURCE.md`).

## Licences

Each build carries its firmware's licence (COPYING.txt) and SOURCE.md, which links the exact, unmodified
upstream commit and the workflow that built it. Setting `sourceArchive` in a firmware file also attaches an
archive of that commit and its submodules to the release. Upstream source is never modified. ArduPilot is
not combined with anything else here. Betaflight is linked with our own code from `sitl/betaflight`
(Apache-2.0), which is named in its SOURCE.md and attached to its release as linked-source.tar.gz. The scripts and workflow in this repository are Apache-2.0 (LICENSE).
