// The sample files (scripts/make-sample.mjs): State Counter plain, and with { v: 1, count: 42 } inside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeSamples, SAMPLES, SAMPLE_PLAIN, SAMPLE_STATE } from '../scripts/make-sample.mjs';
import { BASE_FILES, PUBLISHED_FILE, ROOT } from '../scripts/publish-tile.mjs';
import { rawCid } from '../scripts/lib/cid.js';
import { readTileFile } from '../scripts/lib/tile-state-file.js';

const URI = 'at://did:plc:fu65uxhacwbm75zdaop467wu/ing.dasl.masl/3n5testtesttt';
async function publishedAsHere() {
  const files = {};
  for (const f of BASE_FILES) files[f.path] = await rawCid(new Uint8Array(readFileSync(join(ROOT, f.file))));
  return { tile: { uri: URI, cid: 'bafyreifmhuzr5xxfgttqn4y2cxhuocntbbohyftjuke6pp5zgt34c2xxny', files } };
}

test('the samples: the same tile plain and with count 42, saying where they came from', async () => {
  const { plain, withState } = await makeSamples({ published: await publishedAsHere() });
  const p = await readTileFile(plain);
  const s = await readTileFile(withState);
  assert.equal(p.ok && s.ok, true);
  assert.equal(p.name, 'State Counter');
  assert.deepEqual(p.state, { status: 'none' });
  assert.equal(s.state.status, 'ok');
  assert.deepEqual(s.state.data, { v: 1, count: 42 });
  assert.equal(s.headerCid, p.headerCid);
  assert.deepEqual(withState.subarray(0, plain.length), plain);
  assert.equal(p.manifest.savedFrom.uri, URI);
  assert.equal(p.manifest.savedFrom.did, 'did:plc:fu65uxhacwbm75zdaop467wu');
  assert.deepEqual(p.manifest.sizing, { width: 480, height: 600 });
  assert.deepEqual([...p.files.keys()].sort(), BASE_FILES.map((f) => f.path).sort());
  for (const f of BASE_FILES) assert.deepEqual(p.files.get(f.path), new Uint8Array(readFileSync(join(ROOT, f.file))), f.path);
  assert.match(new TextDecoder().decode(p.files.get('/')), /picked up where you left off/);
  // The same on every run.
  const again = await makeSamples({ published: await publishedAsHere() });
  assert.deepEqual(again.withState, withState);
});

test('refused when tile\\ is not what was published', async () => {
  const pub = await publishedAsHere();
  pub.tile.files['/'] = 'bafkreigd2avfn3fgxmjs6coiyct5vwbff7qddjh7rbdg4qnbo4wrc5e44y';
  await assert.rejects(makeSamples({ published: pub }), /publish first/);
  await assert.rejects(makeSamples({ published: {} }), /publish first/);
});

test('once published: the committed samples are the published tile, made by the script', async (t) => {
  const published = JSON.parse(readFileSync(PUBLISHED_FILE, 'utf8'));
  let made;
  try { made = await makeSamples({ published }); } catch (err) {
    t.skip('tile\\ is not the published tile yet (publish with --new, then make the samples)');
    return;
  }
  for (const [name, bytes] of [[SAMPLE_PLAIN, made.plain], [SAMPLE_STATE, made.withState]]) {
    const file = join(SAMPLES, name);
    assert.ok(existsSync(file), `samples\\${name} is there (node scripts/make-sample.mjs)`);
    assert.deepEqual(new Uint8Array(readFileSync(file)), bytes, `samples\\${name} is up to date`);
  }
});
