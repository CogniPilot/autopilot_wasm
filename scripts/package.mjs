// Package one firmware build for publishing: copy the module and its glue, add the firmware's licence
// and a source note, and write the build's index entry with sizes and SHA-256 digests.
//   node scripts/package.mjs <firmware.json> <build id> <bin dir> <licence file> <out dir>
// RECIPE_URL (this repository's workflow at the commit that built it) and BUILD_TOOLS (the tool versions)
// go into SOURCE.md: under GPLv3 the scripts that control compilation are part of the Corresponding Source.
import {createHash} from 'node:crypto';
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const [manifestPath, id, binDir, licencePath, outDir] = process.argv.slice(2);
if (!outDir) throw new Error('usage: package.mjs <firmware.json> <build id> <bin dir> <licence file> <out dir>');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const build = manifest.builds.find(b => b.id === id);
if (!build) throw new Error('no build ' + id + ' in ' + manifestPath);

const dir = join(outDir, id);
await mkdir(dir, {recursive: true});
const files = {};
for (const name of [build.target + '.js', build.target + '.wasm']) {
  await copyFile(join(binDir, name), join(dir, name));
  const bytes = await readFile(join(dir, name));
  files[name] = {size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
}
await copyFile(licencePath, join(dir, 'COPYING.txt'));
const source = `${manifest.repository}/tree/${build.commit}`;
await writeFile(join(dir, 'SOURCE.md'), [
  `# ${build.label}`, '',
  `Built from ${manifest.repository} at commit ${build.commit}, **unmodified**,`,
  `with its \`${manifest.board}\` board and Emscripten ${manifest.emscripten}.`, '',
  `Corresponding source: ${source}`, '',
  `Build recipe (the scripts that control compilation): ${process.env.RECIPE_URL ?? 'not recorded'}`, '',
  `Build tools: ${process.env.BUILD_TOOLS ?? 'not recorded'}`, '',
  `Licence: ${manifest.license} (COPYING.txt in this folder).`, ''].join('\n'));
const entry = {id, firmware: manifest.firmware, vehicle: build.vehicle, label: build.label, ref: build.ref, commit: build.commit,
  board: manifest.board, emscripten: manifest.emscripten, license: manifest.license, source, recipe: process.env.RECIPE_URL ?? null,
  module: build.target + '.js', wasm: build.target + '.wasm', files};
await writeFile(join(dir, 'entry.json'), JSON.stringify(entry, null, 2) + '\n');
console.log(JSON.stringify(entry));
