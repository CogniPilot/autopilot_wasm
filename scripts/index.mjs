// Gather every packaged build's entry.json under <site dir> into <site dir>/builds.json, the one index the
// game fetches for its flight-controller menu. Paths in the index are relative to builds.json.
//   node scripts/index.mjs <site dir>
import {readdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const site = process.argv[2];
if (!site) throw new Error('usage: index.mjs <site dir>');
const builds = [];
for (const name of (await readdir(site, {withFileTypes: true})).filter(d => d.isDirectory()).map(d => d.name).sort()) {
  const entry = JSON.parse(await readFile(join(site, name, 'entry.json'), 'utf8'));
  builds.push({...entry, path: name + '/'});
}
await writeFile(join(site, 'builds.json'), JSON.stringify({schema: 1, generated: new Date().toISOString(), builds}, null, 2) + '\n');
console.log(builds.length + ' builds indexed');
