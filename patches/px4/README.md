# PX4 for WebAssembly: the patch set

The firmware workflow applies these to the PX4 commit pinned in `firmware/px4.json` and builds PX4's SITL target
with Emscripten. Each file is ours and has one purpose; PX4's own sources are not copied here. **Licences:** the
changes to PX4's files (`source/*.patch`) and the board overlay, which only make sense inside PX4, are
BSD-3-Clause, like PX4. Our standalone files (`tools/rcs-flatten.mjs`, `src/pthread_names.c`,
`include/sys/prctl.h`) are Apache-2.0, like the rest of this repository, and say so in their first lines.
`init.d-wasm/rcS.10016` is generated from PX4's own startup files (BSD-3-Clause).

| File | Purpose |
|---|---|
| `boards/px4/sitl/wasm.px4board` | The `px4_sitl_wasm` board: an overlay on SITL's `default` that turns off what a browser can't host (DDS, Zenoh and cdrstream; the Gazebo modules; UART drivers: GPS, Septentrio, MSP OSD; camera trigger, gimbal, tone alarm). Copied into the tree before configuring. |
| `source/mavlink_ftp-h.patch` | Drops `#include <sys/queue.h>` from `mavlink_ftp.h`: nothing in it uses the header, and Emscripten doesn't ship it. |
| `source/sbus-cpp.patch` | `sbus.cpp` takes its `termios` branch under Emscripten instead of Linux's `termios2`, which Emscripten lacks. |
| `source/main-cpp.patch` | Under Emscripten the posix `main` leaves out the client/server socket and its lock file (there is one PX4 and no other process), and runs a **flat** startup file in-process through `pxh`, one command per line, instead of `/bin/sh rcS`. `sleep <seconds>` pauses the script. |
| `source/lockstep-drain.patch` | PX4's POSIX lockstep component wait can consume a banked wake before the work from a step has drained. Before sending step controls, `simulator_mavlink` also calls `px4::WorkQueuesWaitIdle()`, which waits for the busy count to reach zero for up to three seconds of wall time. Each worker takes one count at its first enqueue and releases it once when it drains or stops. Under lockstep, the patched queue drops new items once stopping starts. Upstream queues them. An underflow aborts. Timers and the order of worker threads can still vary between runs. |
| `include/sys/prctl.h` | `prctl()` as a no-op (thread names go through `pthread_setname_np`). On the include path. |
| `src/pthread_names.c` | `pthread_setname_np` / `pthread_getname_np`, which Emscripten declares but doesn't define: a locked 128-slot table, names cut at 15 characters as on Linux. Linked in. |
| `tools/rcs-flatten.mjs` | Generates the flat startup file from the pinned commit's real `rcS`, airframe and the files they source, against the build's `parameters.json`, for a fresh start. It records every file it read (SHA-256), every assumption and every dropped line, and fails with file:line on shell logic it can't resolve. |
| `init.d-wasm/rcS.10016` | Its output for airframe 10016 (a quadrotor over simulator_mavlink), generated with `--omit logger,load_mon`: in a page the log would grow in memory, and there is no /proc for load_mon to read. The workflow regenerates it from each build and fails on any difference. It ships with the build as `startup-10016.txt`. |

## Two build settings outside the patch set

- **The version:** PX4 takes its version from `git describe`, which the workflow's depth-1 fetch can't answer, so it
  would build as v0.0.0. `firmware/px4.json` records upstream's own `git describe --exclude ext/* --tags --match
  "v[0-9]*"` of the pinned commit (`describe`), and the workflow tags the fetched commit with it locally, so PX4's
  describe returns exactly that value. Change it together with the commit: the job fails unless the describe's
  `-g<hash>` suffix (at least 7 characters) is a prefix of the pinned commit.
- **`-Wno-unused-but-set-global`:** clang 23 (emsdk 5.0.6) adds this warning, and PX4's `-Werror` makes it fatal.
  At the pinned commit five PX4 globals are written on every posix path and read only under NuttX:
  `src/lib/rc/sbus.cpp` (`last_rx_time`) and `daemon_task` in `src/examples/hello/hello_start.cpp`,
  `src/systemcmds/tests/hrt_test/hrt_test_start.cpp`, `src/lib/cdev/test/cdevtest_start.cpp` and
  `platforms/common/px4_work_queue/test/wqueue_start.cpp`. The workflow turns the warning off rather than patching
  each one, through `EMCC_CFLAGS`, which emcc appends after every other flag: given in `CMAKE_CXX_FLAGS` it comes
  before PX4's own `-Wall` and the warning is back on.

## Running a build

The module is an ES module factory. The host writes the startup file into its file system and starts it:

    const px4 = await createPX4({arguments: ['-d', '-s', 'startup'],
      preRun: [m => { m.FS.mkdir('/px4'); m.FS.mkdir('/px4/fs'); m.FS.writeFile('/px4/startup', startupText); m.FS.chdir('/px4'); }]});

PX4's simulator_mavlink connects out to TCP 4560, and its MAVLink links bind UDP 18570 and others. All of them go
through `sitl/betaflight/sitl-net-pre.js`: `sitlNet.onSend(port, bytes)` receives what PX4 sends, and
`sitlNet.deliver(port, bytes)` answers, both on bound ports and on connections PX4 opened. `scripts/smoke-px4.mjs`
is a minimal simulator in lockstep.
