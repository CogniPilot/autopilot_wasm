// Smoke test for a shared-memory physics ArduPilot build (sitl/ardupilot/shm-json.js) in Node: ArduPilot flies its
// JSON model against a plant written here that answers over the channel, never over a socket.
// Passes when ArduPilot has taken at least 2000 sensor lines over the channel, each new servo packet's frame count
// one more than the last, and sends a MAVLink HEARTBEAT on its in-memory serial port; and when the simulator then
// stops answering for 3 s, ArduPilot is not stuck: it sends its last servo packet again, as it does on a socket.
//   node scripts/smoke-shm.mjs <path to arducopter.js>
import {copyFile, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setEnvironmentData} from 'node:worker_threads';

const [modulePath] = process.argv.slice(2);
const channel = new SharedArrayBuffer(1088 + 8 * 4096), head = new Int32Array(channel, 0, 16), bytes = new Uint8Array(channel);
// Every thread ArduPilot starts loads the module file, so a copy that first reads the channel from the environment
// gives it to each of them, as a page hands it to each pthread Worker.
setEnvironmentData('fwChannel', channel);
const dir = await mkdtemp(join(tmpdir(), 'shm-smoke-')), name = basename(modulePath);
await writeFile(join(dir, name), "import {getEnvironmentData} from 'node:worker_threads';\nglobalThis.fwChannel = getEnvironmentData('fwChannel');\n" +
  await readFile(modulePath, 'utf8'));
await copyFile(join(dirname(modulePath), name.replace(/\.js$/, '.wasm')), join(dir, name.replace(/\.js$/, '.wasm')));

// The plant: at rest on the ground, level, at each frame's time.
const enc = new TextEncoder();
let served = 0, lastFrame = -1, lastLine = '', problem = null, stalled = false, stalledFrame = -1, newAfterStall = 0, resent = 0;
const answer = line => {
  const encoded = enc.encode(line + '\n'), slot = 1088 + (Atomics.load(head, 2) % 8) * 4096;
  new Int32Array(channel, slot, 1)[0] = encoded.length; bytes.set(encoded, slot + 4);
  Atomics.add(head, 2, 1); Atomics.notify(head, 2);
};
(async () => {
  for (;;) {
    const taken = Atomics.load(head, 1);
    if (Atomics.load(head, 0) === taken) { await Atomics.waitAsync(head, 0, taken).value; continue; }
    const slot = 64 + (taken % 8) * 128, v = new DataView(channel, slot + 4, new Int32Array(channel, slot, 1)[0]);
    Atomics.add(head, 1, 1); Atomics.notify(head, 1);
    if (v.byteLength < 40 || v.getUint16(0, true) !== 18458) { problem ??= 'not a servo packet'; continue; }
    const rate = v.getUint16(2, true), frame = v.getUint32(4, true);
    // Until its JSON model has parsed a line, ArduPilot sends frame 0 again, and each repeat is answered (a plant
    // answers a repeat of a later frame only once). Otherwise frames count up by one.
    if (stalled) {
      // ArduPilot runs one line ahead (frame 0 was answered twice), and a frame answered just before the stall may
      // still bring the next: at most two new frames, then it may only send its last frame again.
      if (frame === lastFrame + 1 && newAfterStall < 2) { newAfterStall++; stalledFrame = lastFrame = frame; continue; }
      if (frame === stalledFrame) resent++; else problem ??= 'frame ' + frame + ' after ' + stalledFrame + ' while no line was given';
      continue;
    }
    if (frame === lastFrame) { if (frame === 0) answer(lastLine); continue; }
    if (lastFrame >= 0 && frame !== lastFrame + 1) problem ??= 'frame ' + frame + ' after ' + lastFrame;
    lastFrame = frame;
    const line = JSON.stringify({timestamp: frame / rate, imu: {gyro: [0, 0, 0], accel_body: [0, 0, -9.80665]},
      position: [0, 0, 0], attitude: [0, 0, 0], velocity: [0, 0, 0]});
    lastLine = line;
    answer(line); if (frame === 0) answer(line);
    served++;
  }
})();

const {default: create} = await import(pathToFileURL(join(dir, name)).href);
const m = await create({arguments: ['--model', 'JSON', '--speedup', '100', '-I0', '--serial0', 'wasm', '--serial1', 'none', '--serial2', 'none'],
  print: () => {}, printErr: () => {}});
const read = m.cwrap('ardupilot_serial_read', 'number', ['number', 'number', 'number']);
const buffer = m._ardupilot_malloc(4096), deadline = Date.now() + 60000;
let heartbeat = false;
while (Date.now() < deadline && !(heartbeat && served >= 2000) && !problem) {
  const n = read(0, buffer, 4096), got = m.HEAPU8.subarray(buffer, buffer + n);
  for (let i = 0; i + 10 <= n; i++) if (got[i] === 0xfd && got[i + 7] === 0 && got[i + 8] === 0 && got[i + 9] === 0) heartbeat = true;
  await new Promise(resolve => setTimeout(resolve, 20));
}
stalled = true;
await new Promise(resolve => setTimeout(resolve, 3000));
if (problem || !heartbeat || served < 2000 || resent < 2) {
  console.error('shared-memory physics failed for ' + modulePath + ': ' + JSON.stringify({problem, heartbeat, served, lastFrame, resent}));
  process.exit(1);
}
console.log('ArduPilot took ' + served + ' sensor lines over shared memory (frames 0 to ' + lastFrame + '), sent a HEARTBEAT, and with ' +
  'no answer for 3 s sent frame ' + lastFrame + ' again ' + resent + ' times: ' + modulePath);
process.exit(0);
