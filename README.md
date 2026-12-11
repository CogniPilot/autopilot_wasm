# autopilot_wasm

Open-source autopilot firmware built to WebAssembly from its **official source** for software-in-the-loop
simulation in the browser. ArduPilot and Betaflight are built unmodified; PX4 is built with a small patch set of
ours (`patches/px4`), which its SOURCE.md names and lists.

| Firmware | Status | Licence |
|---|---|---|
| ArduPilot (Copter) | built from upstream's own `wasm` board | GPLv3 |
| PX4 | its SITL target as `px4_sitl_wasm`, with our patch set `patches/px4` | BSD-3-Clause |
| Betaflight | its `SITL` target, built with Emscripten through build flags only | GPLv3 |
| Cerebri | planned | Apache-2.0 |

## Using a build

`builds.json` on this repository's Pages site lists every build: the firmware, vehicle, upstream commit,
licence, source link, and the size and SHA-256 of each file. Paths are relative to `builds.json`. A page
loads the module (for ArduPilot, `arducopter.js` with its `arducopter.wasm`) in a Web Worker.

ArduPilot's wasm build uses WebAssembly threads, so the page that runs it must be cross-origin isolated.

An ArduPilot build marked shared-memory physics (its id ends in `-shm`) is the same commit and board, linked with
`sitl/ardupilot/shm-json.js`. Its JSON model (`--model JSON`) then takes its simulator lines from a
SharedArrayBuffer instead of UDP port 9002, inside its own thread, so a simulator in the same page can run it in
step without a thread hop per frame. The page sets `globalThis.fwChannel` in the module's Worker and hands it to
each pthread Worker before it starts; the file describes the channel's layout. Without a channel it behaves like the
plain build. `scripts/smoke-shm.mjs` is a minimal simulator on the channel.

Betaflight's SITL build (`betaflight_sitl.js`, an ES module, also threaded) talks to its simulator over
the UDP ports it uses with Gazebo. The socket shim linked into it (`sitl/betaflight/sitl-net-pre.js`) keeps
those ports in memory: the page calls `sitlNet.deliver(port, bytes)` to send simulator state (port 9003) and
RC (9004), and sets `sitlNet.onSend(port, bytes)` to receive motor commands (9002). It needs its EEPROM
before it boots: start one instance with `--config <file>` to write it, then pass those bytes to the
instance that flies (`scripts/smoke-betaflight.mjs` does both).

PX4's build (`px4.js`, an ES module factory, threaded) starts from a flat startup file published beside it
(`startup-<airframe>.txt`): the page writes it into the module's file system in `preRun` and starts PX4 with
`arguments: ['-d', '-s', 'startup']`. Its simulator link (simulator_mavlink) connects out to TCP 4560 and its MAVLink
links bind UDP ports; both go through the same socket shim, so `sitlNet.deliver(4560, bytes)` answers PX4's own
connection. `patches/px4/README.md` describes the patch set and `scripts/smoke-px4.mjs` is a minimal simulator in
lockstep.

The socket shim carries a version string (`sitlNet.version`); CI checks that each build's module contains the
current one, so a build can't ship with an older shim.

## Adding a version

Add an entry to `firmware/<firmware>.json` with the upstream commit. CI (`.github/workflows/firmware.yml`) then:
- fetches that commit;
- builds it with the pinned Emscripten;
- smoke-tests it (ArduPilot: a MAVLink HEARTBEAT, and for a shared-memory physics build its JSON model flying on a
  simulator over the channel; Betaflight: motor packets answering simulator state; PX4: a
  simulator in lockstep over TCP 4560 and a HEARTBEAT);
- publishes it on Pages and in `builds.json`;
- keeps a release with the firmware's licence (`COPYING.txt`) and a source note (`SOURCE.md`).

## Licences

Each build carries its firmware's licence (COPYING.txt) and SOURCE.md, which links the exact upstream commit
and the workflow that built it. Setting `sourceArchive` in a firmware file also attaches an archive of that
commit and its submodules to the release. ArduPilot and Betaflight source is never modified. A plain ArduPilot
build is not combined with anything else here; a shared-memory physics build (below) is linked with our own
`sitl/ardupilot` (Apache-2.0), named in its SOURCE.md and attached to its release as linked-source.tar.gz. Betaflight is linked with our own code from `sitl/betaflight`
(Apache-2.0), which is named in its SOURCE.md and attached to its release as linked-source.tar.gz. PX4
(BSD-3-Clause) is the one firmware built from modified source: CI applies `patches/px4` (its changes to PX4's
files and its board overlay are BSD-3-Clause, like PX4; its standalone files are Apache-2.0) and checks the tree
differs from upstream by exactly that patch set; its SOURCE.md says it is modified,
lists the patch set, and its release carries it as patched-source.tar.gz, with the socket shim as
linked-source.tar.gz. The scripts and workflow in this repository are Apache-2.0 (LICENSE).
