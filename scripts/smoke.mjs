// Smoke test for an ArduPilot wasm build in Node: start it with its built-in physics and wait for a MAVLink
// HEARTBEAT on its in-memory serial port, the same check as upstream's Tools/autotest/wasm_plane_smoke_test.mjs.
//   node scripts/smoke.mjs <path to arducopter.js> <model>
import {pathToFileURL} from 'node:url';

const [modulePath, model = 'quad'] = process.argv.slice(2);
const {default: create} = await import(pathToFileURL(modulePath).href);
const m = await create({arguments: ['--model', model, '--serial0', 'wasm', '--serial1', 'none', '--serial2', 'none'], print: () => {}, printErr: () => {}});
const read = m.cwrap('ardupilot_serial_read', 'number', ['number', 'number', 'number']);
const buffer = m._ardupilot_malloc(4096), deadline = Date.now() + 30000;
while (Date.now() < deadline) {
  const n = read(0, buffer, 4096);
  const bytes = m.HEAPU8.subarray(buffer, buffer + n);
  for (let i = 0; i + 10 <= n; i++) {
    if (bytes[i] === 0xfd && bytes[i + 7] === 0 && bytes[i + 8] === 0 && bytes[i + 9] === 0) {
      console.log('HEARTBEAT received from ' + modulePath);
      process.exit(0);
    }
  }
  await new Promise(resolve => setTimeout(resolve, 20));
}
console.error('no HEARTBEAT within 30 s from ' + modulePath);
process.exit(1);
