// The sandwich format (tile save state, rung 2): scripts/lib/tile-state-file.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readTileFile, addState, removeState, plainTileFile, makeStateBlock, concat, varint, blockCid, headerCidOf,
  encodeBlockValue, decodeDagCbor, isPlainJson, Link, STATE_TYPE, STATE_MAX_BYTES, STATE_WORDS,
} from '../scripts/lib/tile-state-file.js';

const te = new TextEncoder();
const FILES = [
  { path: '/', bytes: te.encode('<!doctype html><p>hi</p>'), type: 'text/html' },
  { path: '/a.js', bytes: te.encode('console.log(1)'), type: 'text/javascript' },
  { path: '/same.txt', bytes: te.encode('console.log(1)'), type: 'text/plain' },   // the same bytes: one block
];
const plain = () => plainTileFile({ fields: { name: 'Tiny', description: 'A test tile' }, files: FILES });
const appendBlock = (file, block) => concat([file, block.bytes]);
const DATA = { v: 1, count: 42 };

test('a plain file reads back: its files, no state, one block for the same bytes', async () => {
  const f = await plain();
  const r = await readTileFile(f);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.name, 'Tiny');
  assert.deepEqual([...r.files.keys()], ['/', '/a.js', '/same.txt']);
  assert.deepEqual(r.files.get('/a.js'), FILES[1].bytes);
  assert.equal(r.blocks.length, 2);
  assert.deepEqual(r.state, { status: 'none' });
  assert.equal(r.manifest.resources['/'].src.$link.startsWith('bafkrei'), true);
  assert.equal(r.manifest.resources['/'].src.$link, (await blockCid(FILES[0].bytes, 0x55)).cid);
  assert.equal('version' in r.manifest || 'roots' in r.manifest, false);
});

test('adding state: the plain file is untouched in front, one block after, the same tile CID', async () => {
  const f = await plain();
  const s = await addState(f, DATA);
  assert.equal(s.ok, true, s.reason);
  assert.deepEqual(s.bytes.subarray(0, f.length), f);
  const r = await readTileFile(s.bytes);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.headerCid, (await readTileFile(f)).headerCid);
  assert.equal(r.blocks.length, 3);
  assert.equal(r.blocks[2].codec, 0x71);
  assert.equal(r.state.status, 'ok');
  assert.deepEqual(r.state.data, DATA);
  // The block as the draft describes it.
  const v = decodeDagCbor(r.blocks[2].data);
  assert.deepEqual(Object.keys(v).sort(), ['$type', 'data', 'tile', 'version']);
  assert.equal(v.$type, STATE_TYPE);
  assert.equal(v.version, 1);
  assert.ok(v.tile instanceof Link);
  assert.equal(v.tile.cid, r.headerCid);
  assert.equal(r.headerCid.startsWith('bafyrei'), true);
});

test("the tile's CID is the CID of the header's bytes", async () => {
  const f = await plain();
  const r = await readTileFile(f);
  const start = r.headerEnd - (f[0] & 0x80 ? (f[0] & 0x7f) + f[1] * 128 : f[0]);
  assert.equal(r.headerCid, await headerCidOf(f.subarray(start, r.headerEnd)));
});

test('saving again replaces the state (one state block, the new data); taking it out gives the plain file back', async () => {
  const f = await plain();
  const once = (await addState(f, DATA)).bytes;
  const twice = await addState(once, { v: 1, count: 43 });
  assert.equal(twice.ok, true);
  const r = await readTileFile(twice.bytes);
  assert.equal(r.blocks.filter((b) => b.codec === 0x71).length, 1);
  assert.deepEqual(r.state.data, { v: 1, count: 43 });
  const back = await removeState(twice.bytes);
  assert.deepEqual(back.bytes, f);
});

test('state for another tile opens fresh (other-tile); so does a block that names no tile', async () => {
  const f = await plain();
  const other = await plainTileFile({ fields: { name: 'Other' }, files: FILES });
  const otherCid = (await readTileFile(other)).headerCid;
  const r1 = await readTileFile(appendBlock(f, await makeStateBlock({ tile: otherCid, data: DATA })));
  assert.equal(r1.ok, true);
  assert.equal(r1.state.status, 'other-tile');
  assert.equal('data' in r1.state, false);
  const r2 = await readTileFile(appendBlock(f, await makeStateBlock({ data: DATA })));
  assert.equal(r2.state.status, 'other-tile');
});

test('a state block over 1 MB opens fresh (too-big); addState refuses to make one', async () => {
  const f = await plain();
  const cid = (await readTileFile(f)).headerCid;
  const big = { v: 1, note: 'x'.repeat(STATE_MAX_BYTES) };
  const r = await readTileFile(appendBlock(f, await makeStateBlock({ tile: cid, data: big })));
  assert.equal(r.ok, true);
  assert.equal(r.state.status, 'too-big');
  const a = await addState(f, big);
  assert.equal(a.ok, false);
  assert.match(a.reason, /too large/);
  // Just under the limit is fine.
  const fits = await addState(f, { n: 'x'.repeat(STATE_MAX_BYTES - 200) });
  assert.equal(fits.ok, true);
  assert.equal((await readTileFile(fits.bytes)).state.status, 'ok');
});

test('data that is not plain JSON opens fresh (not-json): bytes, a link, too deep, no data', async () => {
  const f = await plain();
  const cid = (await readTileFile(f)).headerCid;
  let deep = 1; for (let i = 0; i < 70; i++) deep = [deep];
  for (const data of [new Uint8Array([1, 2]), { a: new Link(cid) }, deep]) {
    const r = await readTileFile(appendBlock(f, await makeStateBlock({ tile: cid, data })));
    assert.equal(r.state.status, 'not-json', String(data));
  }
  const noData = encodeBlockValue({ $type: STATE_TYPE, version: 1, tile: new Link(cid) });
  const { bytes: cb } = await blockCid(noData, 0x71);
  const r = await readTileFile(concat([f, varint(cb.length + noData.length), cb, noData]));
  assert.equal(r.state.status, 'not-json');
});

test('another version opens fresh (other-version)', async () => {
  const f = await plain();
  const cid = (await readTileFile(f)).headerCid;
  const r = await readTileFile(appendBlock(f, await makeStateBlock({ tile: cid, data: DATA, version: 2 })));
  assert.equal(r.state.status, 'other-version');
});

test('the first tile-state block counts, even when a later one is good', async () => {
  const f = await plain();
  const cid = (await readTileFile(f)).headerCid;
  const bad = await makeStateBlock({ tile: 'bafyreigd2avfn3fgxmjs6coiyct5vwbff7qddjh7rbdg4qnbo4wrc5e44y', data: DATA });
  const good = await makeStateBlock({ tile: cid, data: DATA });
  assert.equal((await readTileFile(concat([f, bad.bytes, good.bytes]))).state.status, 'other-tile');
  assert.equal((await readTileFile(concat([f, good.bytes, bad.bytes]))).state.status, 'ok');
});

test('other DAG-CBOR blocks (a saved proof, say) are passed over, also ones that do not decode', async () => {
  const f = await plain();
  const cid = (await readTileFile(f)).headerCid;
  const proof = encodeBlockValue({ did: 'did:plc:x', sig: new Uint8Array(64), $type: 'not-state' });
  const { bytes: pb } = await blockCid(proof, 0x71);
  const junk = new Uint8Array([0xff, 0x00, 0x13]);
  const { bytes: jb } = await blockCid(junk, 0x71);
  const state = await makeStateBlock({ tile: cid, data: DATA });
  const file = concat([f, varint(pb.length + proof.length), pb, proof, varint(jb.length + junk.length), jb, junk, state.bytes]);
  const r = await readTileFile(file);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.state.status, 'ok');
  // Saving again keeps the proof and the junk block, and replaces only the state.
  const again = await readTileFile((await addState(file, { v: 1, count: 1 })).bytes);
  assert.equal(again.blocks.length, 5);
  assert.deepEqual(again.state.data, { v: 1, count: 1 });
});

test('a damaged state block refuses the whole file (as any damaged block)', async () => {
  const s = (await addState(await plain(), DATA)).bytes;
  const broken = s.slice();
  broken[broken.length - 2] ^= 1;
  const r = await readTileFile(broken);
  assert.equal(r.ok, false);
  assert.match(r.reason, /changed or damaged/);
  const cut = await readTileFile(s.subarray(0, s.length - 3));
  assert.equal(cut.ok, false);
});

test('data comes back exactly: numbers, text, nesting, null, a $link key kept a plain map', async () => {
  const data = { v: 1, f: 2.5, neg: -7, big: 9007199254740991, tiny: 1e-300, s: 'héllo ✓ 🐦', list: [null, true, false, { a: [] }], empty: {}, $link: 'not a link', b: { $link: 'bafkrei' } };
  const r = await readTileFile((await addState(await plain(), data)).bytes);
  assert.equal(r.state.status, 'ok');
  assert.deepEqual(r.state.data, data);
  assert.equal(Object.getPrototypeOf(r.state.data), Object.prototype);
});

test('addState refuses what a tile should never hand over', async () => {
  const f = await plain();
  for (const data of [null, undefined, NaN, Infinity, new Map(), () => 1, { a: undefined }, [1n]]) {
    const r = await addState(f, data);
    assert.equal(r.ok, false, String(data));
  }
});

test('the reader refuses what is not a whole tile', async () => {
  const bad = async (fields, files) => (await readTileFile(await plainTileFile({ fields, files }))).reason;
  assert.match(await bad({ name: 'X' }, [FILES[1]]), /no page/);
  assert.match(await bad({}, FILES), /no name/);
  assert.match(await bad({ name: 'X' }, [...FILES, { path: '/.well-known/web-tiles/x', bytes: te.encode('x'), type: 'text/plain' }]), /can't be used/);
  const f = await plain();
  const r = await readTileFile(f);
  const missing = concat([f.subarray(0, r.headerEnd), f.subarray(r.blocks[1].start, r.blocks[1].end)]);
  assert.match((await readTileFile(missing)).reason, /isn't inside/);
  assert.equal((await readTileFile(te.encode('hello'))).ok, false);
  assert.equal((await readTileFile(new Uint8Array(0))).ok, false);
  assert.equal((await readTileFile(f, { ...(await import('../scripts/lib/tile-state-file.js')).FILE_LIMITS, maxBytes: 10 })).ok, false);
});

test('the decoder is strict: no indefinite lengths, no other tags, no repeated keys, nothing left over', () => {
  assert.throws(() => decodeDagCbor(new Uint8Array([0x9f, 0xff])));
  assert.throws(() => decodeDagCbor(new Uint8Array([0xc1, 0x00])));
  assert.throws(() => decodeDagCbor(new Uint8Array([0xa2, 0x61, 0x61, 0x01, 0x61, 0x61, 0x02])));
  assert.throws(() => decodeDagCbor(new Uint8Array([0x01, 0x02])));
  assert.throws(() => decodeDagCbor(new Uint8Array([0xf7])));          // undefined
  assert.equal(isPlainJson({ a: [1, 'x', null] }), true);
  assert.equal(isPlainJson({ a: new Date() }), false);
});

test('every status has words for a host', () => {
  for (const s of ['ok', 'none', 'other-tile', 'too-big', 'not-json', 'other-version']) assert.equal(typeof STATE_WORDS[s], 'string');
});
