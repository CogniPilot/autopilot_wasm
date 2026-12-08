// Package one firmware build for publishing: copy the module and its glue, add the firmware's licence
// and a source note, and write the build's index entry with sizes and SHA-256 digests.
//   node scripts/package.mjs <firmware.json> <build id> <bin dir> <licence file> <out dir>
// RECIPE_URL (this repository's workflow at the commit that built it) and BUILD_TOOLS (the tool versions)
// go into SOURCE.md: under GPLv3 the scripts that control compilation are part of the Corresponding Source.
// A firmware file's `linkedWith` names our own code that the build links in (Betaflight: sitl/betaflight); a build's
// own `linkedWith` does the same for that build alone (ArduPilot's shared-memory physics builds: sitl/ardupilot). It
// is packed into linked-source.tar.gz on the release and named in SOURCE.md, since it is part of that source too.
// A firmware file's `patchedWith` names a patch set of ours applied to the upstream source before the build (PX4:
// patches/px4). SOURCE.md then says the build is modified and lists the patch set's files, which are packed into
// patched-source.tar.gz. A build's `extraFiles` ([{from, as, role}]) are copied into the build folder (a page may
// need them, such as PX4's startup file) and listed with their sizes and digests in entry.json.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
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
const linked = build.linkedWith ?? manifest.linkedWith, patched = manifest.patchedWith;
if (linked) execFileSync('tar', ['-czf', join(dir, 'linked-source.tar.gz'), linked.path]);
let patchFiles = [];
if (patched) {
  const walk = async d => (await Promise.all((await readdir(d, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : 1)
    .map(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))).flat();
  patchFiles = await walk(patched.path);
  execFileSync('tar', ['-czf', join(dir, 'patched-source.tar.gz'), patched.path]);
}
const extraFiles = {};
for (const extra of build.extraFiles ?? []) {
  await copyFile(extra.from, join(dir, extra.as));
  const bytes = await readFile(join(dir, extra.as));
  extraFiles[extra.as] = {role: extra.role, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
}
const source = `${manifest.repository}/tree/${build.commit}`;
await writeFile(join(dir, 'SOURCE.md'), [
  `# ${build.label}`, '',
  ...(patched ? [`Built from ${manifest.repository} at commit ${build.commit}, **modified** by this repository's patch set`,
    `\`${patched.path}\` (${patched.license}; in patched-source.tar.gz on this build's release), applied before the build:`,
    `${patched.what}. Built with its \`${manifest.board}\` board and Emscripten ${manifest.emscripten}.`, '',
    'The patch set:', '', ...patchFiles.map(f => `- \`${f}\``), '']
    : [`Built from ${manifest.repository} at commit ${build.commit}, **unmodified**,`,
      `with its \`${manifest.board}\` board and Emscripten ${manifest.emscripten}.`, '']),
  ...(linked ? [`Linked with our own code from this repository's \`${linked.path}\` (${linked.license}; in linked-source.tar.gz`,
    `on this build's release): ${linked.what}.${patched ? '' : ' None of it changes the upstream source.'}`, ''] : []),
  `Corresponding source: ${source}`, '',
  `Build recipe (the scripts that control compilation): ${process.env.RECIPE_URL ?? 'not recorded'}`, '',
  `Build tools: ${process.env.BUILD_TOOLS ?? 'not recorded'}`, '',
  `Licence: ${manifest.license} (COPYING.txt in this folder).`, ''].join('\n'));
const entry = {id, firmware: manifest.firmware, vehicle: build.vehicle, label: build.label, ref: build.ref, commit: build.commit,
  board: manifest.board, emscripten: manifest.emscripten, license: manifest.license, source, recipe: process.env.RECIPE_URL ?? null,
  module: build.target + '.js', wasm: build.target + '.wasm', files, ...(linked ? {linkedWith: {path: linked.path, license: linked.license}} : {}),
  ...(patched ? {patchedWith: {path: patched.path, license: patched.license}} : {}),
  ...(Object.keys(extraFiles).length ? {extraFiles} : {})};
await writeFile(join(dir, 'entry.json'), JSON.stringify(entry, null, 2) + '\n');
console.log(JSON.stringify(entry));
