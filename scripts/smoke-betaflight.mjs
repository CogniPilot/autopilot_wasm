// Smoke test for a Betaflight SITL build: load the module in Node, feed it level, at-rest simulator state
// through the in-memory socket shim (sitl/betaflight/sitl-net-pre.js) for a few seconds, and require that it
// binds its ports and answers with motor packets, as it does under Gazebo. Betaflight in wasm needs its
// EEPROM present before it boots (a first boot that creates it stalls the motor output), so a first instance
// writes the configuration with --config, and the flying instance starts with those bytes in its file system.
//   node scripts/smoke-betaflight.mjs <module.js>
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('usage: smoke-betaflight.mjs <module.js>');
let packets = 0;
globalThis.sitlNet = {onSend(port, bytes) { if (port === 9002 && bytes.length === 16) packets++; }};
const at = t => { // fdm_packet: time, FRD gyro, FRD specific force (-g on z at rest), quaternion, ENU velocity, lon/lat/alt, pressure
  const b = new DataView(new ArrayBuffer(144));
  [t, 0, 0, 0, 0, 0, -9.80665, 1, 0, 0, 0, 0, 0, 0, 8, 47, 0, 101325].forEach((v, i) => b.setFloat64(8 * i, v, true));
  return new Uint8Array(b.buffer);
};
const {default: factory} = await import(pathToFileURL(resolve(modulePath)).href);
const quiet = {print: () => {}, printErr: () => {}};
const setup = await factory({...quiet, arguments: ['--config', '/setup.txt'], preRun: [m => m.FS.writeFile('/setup.txt', 'save\n')]});
const eeprom = await new Promise((done, fail) => {
  const started = Date.now(), wait = setInterval(() => {
    let bytes; try { bytes = setup.FS.readFile('eeprom.bin'); } catch {}
    if (bytes?.length === 32768) { clearInterval(wait); setTimeout(() => done(setup.FS.readFile('eeprom.bin')), 500); }
    else if (Date.now() - started > 30000) { clearInterval(wait); fail(new Error('Betaflight did not write its EEPROM from --config')); }
  }, 100);
});
await factory({...quiet, arguments: [], preRun: [m => m.FS.writeFile('eeprom.bin', eeprom)]});
const start = Date.now();
const bound = await new Promise((done, fail) => {
  const wait = setInterval(() => {
    const ports = globalThis.sitlNet.bound?.() ?? [];
    if ([9003, 9004].every(p => ports.includes(p))) { clearInterval(wait); done(ports); }
    else if (Date.now() - start > 30000) { clearInterval(wait); fail(new Error('Betaflight did not bind its simulator ports: ' + JSON.stringify(ports))); }
  }, 50);
});
const t0 = Date.now();
const feed = setInterval(() => globalThis.sitlNet.deliver(9003, at((Date.now() - t0) / 1000)), 1);
await new Promise(done => setTimeout(done, 3000));
clearInterval(feed);
console.log(JSON.stringify({bound, motorPackets: packets, seconds: 3}));
if (packets < 500) { console.error('Betaflight answered ' + packets + ' motor packets in 3 s; expected one per state packet'); process.exit(1); }
process.exit(0);
