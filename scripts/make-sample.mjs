// Makes the sample files for tile save state, rung 2: State Counter as a plain .tile, and the same tile with its state
// inside (a "sandwich", count 42). No packages: run from C:\thunderbird-cafe\state-counter-tile with Node 22 or later,
// AFTER publishing (the files in tile\ must be the ones in published.json, so the sample is the published tile).
//
//   node scripts/make-sample.mjs           write samples\state-counter.tile and samples\state-counter-42.tile
//   node scripts/make-sample.mjs --check   compare those two files with a fresh build; write nothing
//
// The header is the manifest as published (name, description, size, icon, card picture, files), with each file's
// address as a CID link, and `savedFrom` naming the published record (as Raku's "Save this tile as a file" does), so
// Raku can say where it came from. No time in it, so the files come out the same on every run.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, TILE, BASE_FILES, ICONS, SCREENSHOTS, PUBLISHED_FILE, readManifestFields } from './publish-tile.mjs';
import { rawCid } from './lib/cid.js';
import { plainTileFile, addState, readTileFile } from './lib/tile-state-file.js';

export const SAMPLES = join(ROOT, 'samples');
export const SAMPLE_PLAIN = 'state-counter.tile';
export const SAMPLE_STATE = 'state-counter-42.tile';
export const SAMPLE_DATA = Object.freeze({ v: 1, count: 42 });

const readTile = (f) => new Uint8Array(readFileSync(join(ROOT, f)));

/** The tile in tile\ as a plain .tile (with `header` added: savedFrom, say). */
export async function tileFromFolder({ header = {}, readFile = readTile } = {}) {
  const fields = readManifestFields(new TextDecoder().decode(readFile(join(TILE, 'manifest.json'))));
  const files = BASE_FILES.map((f) => ({ path: f.path, bytes: readFile(f.file), type: f.type }));
  return plainTileFile({ fields: { ...fields, icons: ICONS, screenshots: SCREENSHOTS }, files, header });
}

/** Both sample files, checked against published.json. → { plain, withState, uri } (bytes). Throws if tile\ isn't what was published. */
export async function makeSamples({ published, readFile = readTile } = {}) {
  const t = published && published.tile;
  if (!t || !t.uri || !t.files) throw new Error('published.json names no published tile: publish first.');
  for (const f of BASE_FILES) {
    if ((await rawCid(readFile(f.file))) !== t.files[f.path]) {
      throw new Error(`${f.file} isn't the file published at ${t.uri}: publish first (node scripts/publish-tile.mjs --new), then make the samples.`);
    }
  }
  const did = t.uri.split('/')[2];
  const savedFrom = { uri: t.uri, did, record: { $link: t.cid }, savedBy: 'state-counter-tile (scripts/make-sample.mjs)' };
  const plain = await tileFromFolder({ header: { savedFrom }, readFile });
  const s = await addState(plain, SAMPLE_DATA);
  if (!s.ok) throw new Error(s.reason);
  const back = await readTileFile(s.bytes);
  if (!back.ok || back.state.status !== 'ok' || back.state.data.count !== 42) throw new Error("The sample doesn't read back as expected.");
  return { plain, withState: s.bytes, uri: t.uri };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  (async () => {
    const published = JSON.parse(readFileSync(PUBLISHED_FILE, 'utf8'));
    const { plain, withState, uri } = await makeSamples({ published });
    const out = [[SAMPLE_PLAIN, plain], [SAMPLE_STATE, withState]];
    if (process.argv.slice(2).includes('--check')) {
      let same = true;
      for (const [name, bytes] of out) {
        const file = join(SAMPLES, name);
        const ok = existsSync(file) && Buffer.compare(readFileSync(file), Buffer.from(bytes)) === 0;
        console.log(`${ok ? 'same' : 'DIFFERENT'}: samples\\${name}`);
        same &&= ok;
      }
      if (!same) process.exitCode = 1;
      return;
    }
    mkdirSync(SAMPLES, { recursive: true });
    for (const [name, bytes] of out) {
      writeFileSync(join(SAMPLES, name), bytes);
      console.log(`Wrote samples\\${name} (${(bytes.length / 1024).toFixed(0)} KB)`);
    }
    console.log(`Both are State Counter as published at ${uri}; ${SAMPLE_STATE} opens at 42. Commit the samples folder.`);
  })().catch((err) => { console.error(err.message); process.exitCode = 1; });
}
