// Publishing the tile (scripts/publish-tile.mjs) against a stand-in account server that, like a real PDS, files
// each upload by what it finds inside (a JPEG as image/jpeg whatever it was sent as) and hands records back in its
// own key order. After The Poll Ladder's publish tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runPublish, readManifestFields, filesToPublish, BASE_FILES, ACCOUNT, COLLECTION, ICONS, SCREENSHOTS, rakuLink, MAX_FILE } from '../scripts/publish-tile.mjs';
import { rawCid } from '../scripts/lib/cid.js';
import { dagCborCid } from '../scripts/lib/dagcbor.js';

const read = (p) => new Uint8Array(readFileSync(new URL(`../${p.replaceAll('\\', '/')}`, import.meta.url)));
const PDS = 'https://pds.eurosky.example';
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const KEY = '3n4countertest';
const quiet = () => {};
const yes = async () => 'y';

function sniff(bytes, sent) {
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'video/mp4';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  return sent;
}
function server({ sessionDid = ACCOUNT.did } = {}) {
  const records = new Map(), calls = [], blobs = new Map();
  let n = 0;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(u.host === 'plc.directory' ? 'plc' : u.pathname.split('.').pop());
    if (u.host === 'plc.directory') return json({ id: ACCOUNT.did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] });
    if (u.pathname.endsWith('createSession')) return JSON.parse(init.body).password === PASSWORD ? json({ did: sessionDid, accessJwt: 'jwt' }) : json({ error: 'AuthenticationRequired', message: 'Invalid' }, 401);
    if (u.pathname.endsWith('getRecord')) {
      const k = `${u.searchParams.get('collection')}/${u.searchParams.get('rkey')}`;
      const r = records.get(k);
      if (!r) return json({ error: 'RecordNotFound', message: 'Could not locate record' }, 400);
      return json({ uri: `at://${ACCOUNT.did}/${k}`, cid: r.cid, value: Object.fromEntries(Object.entries(r.value).reverse()) });
    }
    if (u.pathname.endsWith('uploadBlob')) {
      const bytes = new Uint8Array(init.body);
      const cid = await rawCid(bytes);
      const type = sniff(bytes, init.headers['Content-Type']);
      blobs.set(cid, type);
      return json({ blob: { $type: 'blob', ref: { $link: cid }, mimeType: type, size: bytes.length } });
    }
    if (u.pathname.endsWith('createRecord') || u.pathname.endsWith('putRecord')) {
      const b = JSON.parse(init.body);
      const k = `${b.collection}/${b.rkey}`;
      const had = records.get(k);
      if (u.pathname.endsWith('createRecord') && had) return json({ error: 'InvalidRequest', message: 'Record already exists' }, 400);
      if (u.pathname.endsWith('putRecord') && (!had || b.swapRecord !== had.cid)) return json({ error: 'InvalidSwap', message: 'swap' }, 400);
      for (const r of Object.values(b.record.tile.resources)) {
        const stored = blobs.get(r.src.ref.$link);
        if (stored && stored !== r.src.mimeType) return json({ error: 'InvalidMimeType', message: `Referenced Mimetype does not match stored Mimetype. Expected: ${stored}, Got: ${r.src.mimeType}` }, 400);
      }
      const cid = `bafyreicounter${++n}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
      records.set(k, { cid, value: b.record });
      return json({ uri: `at://${ACCOUNT.did}/${k}`, cid });
    }
    return json({ error: 'NotFound' }, 404);
  };
  return { fetchImpl, calls, records };
}
function store(initial = null) {
  let pub = initial;
  return { readPublished: () => pub, writePublished: (o) => { pub = structuredClone(o); }, get published() { return pub; } };
}
const tileNames = () => readdirSync(new URL('../tile/', import.meta.url));
const base = (s, st, over = {}) => ({ fetchImpl: s.fetchImpl, ask: yes, askHidden: async () => PASSWORD, log: quiet, env: {}, saveBackup: () => {},
  readPublished: st.readPublished, writePublished: st.writePublished, tid: () => KEY, now: () => new Date('2026-12-17T20:00:00Z'),
  listTile: tileNames, ...over });

test('the files, the account and the manifest', () => {
  assert.deepEqual(BASE_FILES.map((f) => f.path), ['/', '/counter.js', '/state-core.js', '/style.css', '/icon.jpg', '/card.jpg']);
  assert.deepEqual(filesToPublish().map((f) => f.path), BASE_FILES.map((f) => f.path));
  assert.deepEqual(tileNames().sort(), ['card.jpg', 'counter.js', 'icon.jpg', 'index.html', 'manifest.json', 'state-core.js', 'style.css']);
  assert.equal(ACCOUNT.handle, 'pyxarium.com');
  for (const f of BASE_FILES) assert.ok(read(f.file).length > 0, f.file);
  const m = readManifestFields(new TextDecoder().decode(read('tile/manifest.json')));
  assert.equal(m.name, 'State Counter');
  assert.match(m.description, /^A counter that keeps its count when a host moves it/);
  assert.deepEqual(ICONS, [{ src: '/icon.jpg', sizes: '256x256' }]);
  assert.deepEqual(SCREENSHOTS, [{ src: '/card.jpg', sizes: '1200x630' }]);
});

test('every script the page loads is a published file, loaded from beside itself', () => {
  const html = new TextDecoder().decode(read('tile/index.html'));
  const js = ['counter.js', 'state-core.js'].map((n) => new TextDecoder().decode(read(`tile/${n}`))).join('\n');
  for (const m of (html + js).matchAll(/(?:src|href)="\.\/([^"]+)"|from '\.\/([^']+)'/g)) {
    const name = m[1] || m[2];
    assert.ok(BASE_FILES.some((f) => f.path === `/${name}`), `${name} is published`);
  }
  assert.doesNotMatch(html + js, /\.\.\//, 'nothing from outside the tile');
  assert.doesNotMatch(html + js, /<iframe|new Worker|new SharedWorker|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i, "no frames, workers or outside addresses (Robin's loader)");
  assert.doesNotMatch(html, /<script(?![^>]*src)/, 'no inline script');
  assert.doesNotMatch(html, /style="/, 'no inline style');
});

test('a dry run the first time: a new record, nothing written', async () => {
  const s = server(); const st = store();
  const lines = [];
  const r = await runPublish(base(s, st, { dryRun: true, log: (l) => lines.push(l) }));
  assert.equal(r.changed, false);
  assert.deepEqual(r.due, BASE_FILES.map((f) => f.path));
  assert.match(lines.join('\n'), /makes a new record/);
  assert.deepEqual(s.calls, ['plc']);
  assert.equal(st.published, null);
});

test('the first publish: a new record from pyxarium.com, the manifest address right, published.json written', async () => {
  const s = server(); const st = store();
  const r = await runPublish(base(s, st));
  assert.equal(r.uri, `at://${ACCOUNT.did}/${COLLECTION}/${KEY}`);
  const rec = s.records.get(`${COLLECTION}/${KEY}`).value;
  assert.equal(rec.cid, await dagCborCid(rec.tile));
  assert.deepEqual(Object.keys(rec.tile.resources).sort(), BASE_FILES.map((f) => f.path).sort());
  assert.equal(rec.tile.resources['/'].src.mimeType, 'text/html');
  assert.equal(rec.tile.resources['/card.jpg'].src.mimeType, 'image/jpeg');
  assert.equal(rec.tile.name, 'State Counter');
  assert.deepEqual(rec.tile.sizing, { width: 480, height: 600 });
  assert.equal(st.published.tile.raku, rakuLink(r.uri));
  assert.equal(st.published.account.handle, 'pyxarium.com');
});

test('one file changed: only it is uploaded again, at the same address, the old record kept in published.json', async () => {
  const s = server(); const st = store();
  const first = await runPublish(base(s, st));
  s.calls.length = 0;
  const changedCss = new TextEncoder().encode('/* changed */\n');
  const r = await runPublish(base(s, st, { readFile: (f) => (f.endsWith('style.css') ? changedCss : read(f)) }));
  assert.equal(r.changed, true);
  assert.equal(r.uri, first.uri);
  assert.equal(s.calls.filter((c) => c === 'uploadBlob').length, 1);
  assert.ok(s.calls.includes('putRecord'));
  const rec = s.records.get(`${COLLECTION}/${KEY}`).value;
  assert.equal(rec.tile.resources['/style.css'].src.ref.$link, await rawCid(changedCss));
  assert.equal(rec.cid, await dagCborCid(rec.tile));
  assert.equal(st.published.tile.earlier.length, 1);
});

test('nothing changed: nothing to do, no sign-in', async () => {
  const s = server(); const st = store();
  await runPublish(base(s, st));
  s.calls.length = 0;
  const r = await runPublish(base(s, st));
  assert.equal(r.changed, false);
  assert.ok(!s.calls.includes('createSession'));
});

test('refusals: a stray file in tile\\, a file over 10 MB, another account\'s password', async () => {
  await assert.rejects(runPublish(base(server(), store(), { listTile: () => [...tileNames(), 'notes.txt'] })), /doesn't publish: notes\.txt/);
  const big = new Uint8Array(MAX_FILE + 1); big.set([0xff, 0xd8], 0);
  await assert.rejects(runPublish(base(server(), store(), { readFile: (f) => (f.endsWith('card.jpg') ? big : read(f)) })), /over the 10 MB/);
  await assert.rejects(runPublish(base(server({ sessionDid: 'did:plc:someoneelse' }), store())), /different account/);
});

test('--new: a second record beside the first, the first untouched and kept in published.json', async () => {
  const s = server(); const st = store();
  const first = await runPublish(base(s, st));
  const firstRecord = structuredClone(s.records.get(`${COLLECTION}/${KEY}`));
  s.calls.length = 0;
  const html = new TextEncoder().encode('<!doctype html><p>a new line</p>');
  const NEW_KEY = '3n5aaaaaaaaa2';
  const lines = [];
  const r = await runPublish(base(s, st, { fresh: true, tid: () => NEW_KEY, log: (l) => lines.push(l), readFile: (f) => (f.endsWith('index.html') ? html : read(f)) }));
  assert.equal(r.changed, true);
  assert.equal(r.uri, `at://${ACCOUNT.did}/${COLLECTION}/${NEW_KEY}`);
  assert.notEqual(r.uri, first.uri);
  assert.ok(s.calls.includes('createRecord'));
  assert.ok(!s.calls.includes('putRecord'));
  assert.deepEqual(s.records.get(`${COLLECTION}/${KEY}`), firstRecord, 'the first record is untouched');
  assert.match(lines.join('\n'), /stays as it is/);
  const rec = s.records.get(`${COLLECTION}/${NEW_KEY}`).value;
  assert.equal(rec.tile.resources['/'].src.ref.$link, await rawCid(html));
  assert.equal(rec.cid, await dagCborCid(rec.tile));
  assert.equal(st.published.tile.uri, r.uri);
  assert.equal(st.published.tile.publishedAt, '2026-12-17T20:00:00.000Z');
  assert.equal(st.published.tile.earlier.length, 1);
  const kept = st.published.tile.earlier[0];
  assert.equal(kept.uri, first.uri);
  assert.equal(kept.stillPublished, true);
  assert.equal(kept.cid, firstRecord.cid);
  assert.equal(kept.files['/'], await rawCid(read('tile/index.html')));
  // A later plain run updates the NEW record in place, and says what that does to posts.
  const later = [];
  await runPublish(base(s, st, { dryRun: true, log: (l) => later.push(l), readFile: (f) => (f.endsWith('style.css') ? html : f.endsWith('index.html') ? html : read(f)) }));
  assert.match(later.join('\n'), new RegExp(`Address: at://${ACCOUNT.did}/${COLLECTION}/${NEW_KEY}`));
  assert.match(later.join('\n'), /Use --new to keep them/);
});

test('--new before anything was published is a first publish', async () => {
  const s = server(); const st = store();
  const r = await runPublish(base(s, st, { fresh: true }));
  assert.equal(r.uri, `at://${ACCOUNT.did}/${COLLECTION}/${KEY}`);
  assert.deepEqual(st.published.tile.earlier, []);
});
