// Smoke test for a PX4 build: load the module in Node with its startup file (patches/px4/init.d-wasm), and stand in
// for the simulator. PX4's simulator_mavlink connects out to TCP 4560 through the in-memory socket shim
// (sitl/betaflight/sitl-net-pre.js); this answers in lockstep, one HIL_SENSOR per 4 ms step for a vehicle at rest
// (with a little seeded noise, since PX4 marks a sensor that repeats exactly as stale) and HIL_GPS every 25 steps,
// each step after PX4's HIL_ACTUATOR_CONTROLS for the last (or after 50 ms, counted as a stall). It requires the connection, 2000 answered steps, a
// HEARTBEAT from PX4 and its "Ready for takeoff!" (preflight passed) within 60 s, and prints the rates.
//   node scripts/smoke-px4.mjs <module.js> <startup file>
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [modulePath, startupPath] = process.argv.slice(2);
if (!startupPath) throw new Error('usage: smoke-px4.mjs <module.js> <startup file>');
const CRC_EXTRA = {0: 50, 93: 47, 107: 108, 113: 124};
const crc = (bytes, extra) => {
  let c = 0xffff;
  for (const b of [...bytes, extra]) { let t = (b ^ (c & 0xff)) & 0xff; t = (t ^ (t << 4)) & 0xff; c = ((c >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff; }
  return c;
};
let seq = 0;
const frame = (msgid, buffer) => {
  const p = [...new Uint8Array(buffer)], head = [p.length, 0, 0, seq++ & 0xff, 1, 51, msgid & 0xff, (msgid >> 8) & 0xff, msgid >> 16];
  const c = crc([...head, ...p], CRC_EXTRA[msgid]);
  return new Uint8Array([0xfd, ...head, ...p, c & 0xff, c >> 8]);
};
let seed = 0x5eed;
const uniform = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
const gauss = s => s * Math.sqrt(-2 * Math.log(uniform() || 1e-12)) * Math.cos(2 * Math.PI * uniform());
const home = {lat: 47.397742, lon: 8.545594, alt: 488};
let time = 0, steps = 0, answered = 0, heartbeats = 0, stalls = 0, waiting = false, sentAt = 0;
const sensor = () => { // at rest, level, facing north; every field but differential pressure
  const v = new DataView(new ArrayBuffer(65));
  v.setBigUint64(0, BigInt(Math.round(time * 1e6)), true);
  [gauss(0.02), gauss(0.02), -9.80665 + gauss(0.02), gauss(0.001), gauss(0.001), gauss(0.001),
    0.214 + gauss(0.002), 0.011 + gauss(0.002), 0.425 + gauss(0.002), 955 + gauss(0.02), 0, home.alt + gauss(0.1), 25]
    .forEach((x, k) => v.setFloat32(8 + 4 * k, x, true));
  v.setUint32(60, 0x1bff, true);
  return frame(107, v.buffer);
};
const gps = () => {
  const v = new DataView(new ArrayBuffer(39));
  v.setBigUint64(0, BigInt(Math.round(time * 1e6)), true);
  v.setInt32(8, Math.round(home.lat * 1e7), true); v.setInt32(12, Math.round(home.lon * 1e7), true); v.setInt32(16, home.alt * 1000, true);
  v.setUint16(20, 30, true); v.setUint16(22, 40, true); v.setUint16(32, 65535, true); v.setUint8(34, 3); v.setUint8(35, 10);
  return frame(113, v.buffer);
};
const step = () => {
  time += 0.004; steps++;
  globalThis.sitlNet.deliver(4560, sensor());
  if (steps % 25 === 0) globalThis.sitlNet.deliver(4560, gps());
  waiting = true; sentAt = Date.now();
};
globalThis.sitlNet = {onSend(port, bytes) {
  for (let i = 0; i + 12 <= bytes.length;) {
    if (bytes[i] !== 0xfd) { i++; continue; }
    const len = bytes[i + 1], msgid = bytes[i + 7] | bytes[i + 8] << 8 | bytes[i + 9] << 16;
    if (msgid === 0) heartbeats++;
    if (msgid === 93 && port === 4560 && waiting) { answered++; waiting = false; setTimeout(step, 0); }
    i += 12 + len + ((bytes[i + 2] & 1) ? 13 : 0);
  }
}};
const startup = readFileSync(startupPath);
const {default: factory} = await import(pathToFileURL(resolve(modulePath)).href);
// PX4's commander says "Ready for takeoff!" once its preflight checks pass, which needs the estimator to accept
// the simulated sensors; that is the line this test waits for.
let readyAt = null;
const watch = line => { if (readyAt === null && /Ready for takeoff/.test(line)) readyAt = +time.toFixed(3); };
await factory({print: watch, printErr: watch, arguments: ['-d', '-s', 'startup'],
  preRun: [m => { m.FS.mkdir('/px4'); m.FS.mkdir('/px4/fs'); m.FS.writeFile('/px4/startup', startup); m.FS.chdir('/px4'); }]});
const start = Date.now();
let connectedAfter = null;
await new Promise(done => {
  const wait = setInterval(() => {
    if (connectedAfter === null && globalThis.sitlNet.connected?.().includes(4560)) { connectedAfter = (Date.now() - start) / 1000; step(); }
    // PX4 lets the first few steps go unanswered while its lockstep starts; after 50 ms without a reply, step on.
    else if (waiting && Date.now() - sentAt > 50) { stalls++; waiting = false; step(); }
    if ((answered >= 2000 && heartbeats > 0 && readyAt !== null) || Date.now() - start > 60000) { clearInterval(wait); done(); }
  }, 10);
});
const seconds = (Date.now() - start) / 1000;
console.log(JSON.stringify({connectedAfter, answered, stalls, simSeconds: +time.toFixed(3), heartbeats, readyAtSimSeconds: readyAt, seconds,
  stepsPerSecond: connectedAfter === null ? 0 : +(answered / (seconds - connectedAfter)).toFixed(1)}));
if (connectedAfter === null) { console.error('PX4 did not connect to its simulator on TCP 4560 within 60 s'); process.exit(1); }
if (answered < 2000) { console.error('PX4 answered ' + answered + ' lockstep steps in 60 s; expected 2000'); process.exit(1); }
if (!heartbeats) { console.error('PX4 sent no HEARTBEAT'); process.exit(1); }
if (readyAt === null) { console.error('PX4 never said Ready for takeoff: its preflight checks did not pass within 60 s'); process.exit(1); }
process.exit(0);
