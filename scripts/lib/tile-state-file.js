// A tile file with its saved state inside: the "sandwich" (tile save state, rung 2). No DOM and no packages, so it
// runs the same in Node 22+ and in a browser (WebCrypto only).
//
// The format (a draft; the type's name is a placeholder):
//   - a .tile file exactly as it is without state: one CAR whose header is the tile's manifest (plus CAR's
//     `version: 1` and `roots`), then the tile's files as raw sha-256 blocks;
//   - then ONE more block, DAG-CBOR with a sha-256 CIDv1:
//       { $type: "tile-state", version: 1, tile: <CID link of the header's bytes>, data: <the tile's plain JSON> }
//   A reader takes the first block of that type. The header is untouched, so the tile's CID (the CID of the header's
//   bytes, as Robin's CARTileLoader names a file's tile) is the same with or without the state, and readers that know
//   nothing of state open the file as a plain tile.
//
// What a host does with it: hands the tile only `data`, as the reply to its hello (`start`, the save-state protocol's
// rung 1 message), and only if the block names this file's header (the same tile), is at most 1 MB, says version 1,
// and `data` is plain JSON. Otherwise the tile starts fresh and the host says it started over.
import { base32Lower, sha256 } from './cid.js';
import { encodeDagCbor, cidBytes } from './dagcbor.js';

export const STATE_TYPE = 'tile-state';           // placeholder name, to be settled with others
export const STATE_VERSION = 1;
export const STATE_MAX_BYTES = 1024 * 1024;        // the state block, as rung 1's 1 MB of JSON
export const FILE_LIMITS = Object.freeze({
  maxBytes: 100 * 1024 * 1024,   // a whole file (as Raku's reader)
  maxHeaderBytes: 1024 * 1024,   // the manifest
  maxBlocks: 2300,               // the tile's files (Raku: 2000) and other blocks (Raku: 256 DAG-CBOR)
  maxHeaderDepth: 24,
  maxJsonDepth: 64,              // the state's data (rung 1's limit)
  maxPathChars: 1024,
});
const RESERVED = '/.well-known/web-tiles/';
const CID_RAW = 0x55, CID_DAG_CBOR = 0x71, HASH_SHA256 = 0x12, SHA256_LEN = 32;

/** Short sentences a host can show, by the state's status. */
export const STATE_WORDS = Object.freeze({
  ok: 'Opened with its saved state.',
  none: 'No saved state in this file.',
  'other-tile': "This file's saved state is for a different tile, so it started over.",
  'too-big': "This file's saved state is too large (over 1 MB), so it started over.",
  'not-json': "This file's saved state isn't plain JSON, so it started over.",
  'other-version': "This file's saved state is in a newer format, so it started over.",
});

export class TileFileError extends Error {}
const refuse = (why) => { throw new TileFileError(why); };

/** A CID link, as decoded from DAG-CBOR (tag 42). */
export class Link { constructor(cid) { this.cid = cid; } toJSON() { return { $link: this.cid }; } }

// ---------- varints ----------
export function varint(n) {
  const out = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b); } while (n > 0);
  return new Uint8Array(out);
}
function readVarint(buf, at) {
  let n = 0, mul = 1;
  for (let i = 0; i < 8; i++) {
    if (at + i >= buf.length) refuse('This file is cut short, or damaged.');
    const b = buf[at + i];
    n += (b & 0x7f) * mul;
    if (!(b & 0x80)) return [n, at + i + 1];
    mul *= 128;
  }
  refuse('This file is damaged (a length that never ends).');
}

// ---------- DAG-CBOR: decoding (strict: definite lengths, text keys, tag 42 only, 64-bit floats only) ----------
const utf8 = new TextDecoder('utf-8', { fatal: true });
export function decodeDagCbor(bytes, { maxDepth = 64 } = {}) {
  let at = 0;
  const need = (n) => { if (at + n > bytes.length) refuse('A block is cut short.'); };
  const arg = (info) => {
    if (info < 24) return info;
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
    if (!size) refuse('A block uses CBOR that DAG-CBOR doesn\'t allow.');
    need(size);
    let n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + bytes[at + i];
    at += size;
    if (n > Number.MAX_SAFE_INTEGER) refuse('A block holds a number too large to read safely.');
    return n;
  };
  const one = (depth) => {
    if (depth > maxDepth) refuse('A block nests too deep.');
    need(1);
    const first = bytes[at++];
    const major = first >> 5, info = first & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      if (info === 27) { need(8); const v = new DataView(bytes.buffer, bytes.byteOffset + at, 8).getFloat64(0); at += 8; return v; }
      refuse('A block uses a CBOR value DAG-CBOR doesn\'t allow.');
    }
    const n = arg(info);
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2) { need(n); const b = bytes.slice(at, at + n); at += n; return b; }
    if (major === 3) { need(n); const s = utf8.decode(bytes.subarray(at, at + n)); at += n; return s; }
    if (major === 4) { const a = []; for (let i = 0; i < n; i++) a.push(one(depth + 1)); return a; }
    if (major === 5) {
      const o = Object.create(null);
      for (let i = 0; i < n; i++) {
        const k = one(depth + 1);
        if (typeof k !== 'string') refuse('A block has a map key that isn\'t text.');
        if (Object.prototype.hasOwnProperty.call(o, k)) refuse('A block has the same key twice.');
        o[k] = one(depth + 1);
      }
      return o;
    }
    // major 6: tags; only 42 (a CID link: a byte string, a zero byte, then the CID)
    if (n !== 42) refuse('A block uses a CBOR tag DAG-CBOR doesn\'t allow.');
    const b = one(depth + 1);
    if (!(b instanceof Uint8Array) || b.length < 2 || b[0] !== 0) refuse('A block has a malformed link.');
    return new Link('b' + base32Lower(b.subarray(1)));
  };
  const v = one(0);
  if (at !== bytes.length) refuse('A block has bytes left over after its value.');
  return v;
}

// ---------- plain JSON (rung 1's rule: null, booleans, finite numbers, text, lists, plain objects) ----------
/** Is this plain JSON (as decoded, or as a tile hands it over)? Depth at most maxDepth. */
export function isPlainJson(v, maxDepth = FILE_LIMITS.maxJsonDepth) {
  const ok = (x, depth) => {
    if (depth > maxDepth) return false;
    if (x === null || typeof x === 'boolean' || typeof x === 'string') return true;
    if (typeof x === 'number') return Number.isFinite(x);
    if (Array.isArray(x)) return x.every((y) => ok(y, depth + 1));
    if (typeof x === 'object') {
      const proto = Object.getPrototypeOf(x);
      if (proto !== Object.prototype && proto !== null) return false;
      return Object.values(x).every((y) => ok(y, depth + 1));
    }
    return false;
  };
  return ok(v, 0);
}
/** A decoded map (no prototype) as an ordinary object, all the way down. */
const plainCopy = (x) => Array.isArray(x) ? x.map(plainCopy)
  : x && typeof x === 'object' && !(x instanceof Uint8Array) && !(x instanceof Link) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plainCopy(v)])) : x;

// ---------- DAG-CBOR: encoding the state block (plain JSON, plus the one link) ----------
const enc = new TextEncoder();
function head(major, n, out) {
  const m = major << 5;
  if (n < 24) out.push(m | n);
  else if (n < 0x100) out.push(m | 24, n);
  else if (n < 0x10000) out.push(m | 25, n >> 8, n & 0xff);
  else if (n < 0x100000000) out.push(m | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  else { const hi = Math.floor(n / 0x100000000), lo = n >>> 0; out.push(m | 27, hi >>> 24, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff, lo >>> 24, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff); }
}
function encodeValue(v, out) {
  if (v === null) return out.push(0xf6);
  if (v === true) return out.push(0xf5);
  if (v === false) return out.push(0xf4);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new TileFileError('Not plain JSON (a number that isn\'t finite).');
    if (Number.isSafeInteger(v)) return v >= 0 ? head(0, v, out) : head(1, -1 - v, out);
    const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); out.push(0xfb, ...b); return undefined;
  }
  if (typeof v === 'string') { const b = enc.encode(v); head(3, b.length, out); for (const x of b) out.push(x); return undefined; }
  if (v instanceof Link) { const b = cidBytes(v.cid); head(6, 42, out); head(2, b.length + 1, out); out.push(0, ...b); return undefined; }
  if (v instanceof Uint8Array) { head(2, v.length, out); for (const x of v) out.push(x); return undefined; }
  if (Array.isArray(v)) { head(4, v.length, out); for (const x of v) encodeValue(x, out); return undefined; }
  if (typeof v === 'object') {
    // Keys in DAG-CBOR's order: shorter first, then bytewise. A `{ $link }` inside data stays an ordinary map.
    const keys = Object.keys(v).map((k) => [enc.encode(k), k]);
    keys.sort((a, b) => a[0].length - b[0].length || (() => { for (let i = 0; i < a[0].length; i++) if (a[0][i] !== b[0][i]) return a[0][i] - b[0][i]; return 0; })());
    head(5, keys.length, out);
    for (const [kb, k] of keys) { head(3, kb.length, out); for (const x of kb) out.push(x); encodeValue(v[k], out); }
    return undefined;
  }
  throw new TileFileError(`Can't write ${typeof v} into a state block.`);
}
/** DAG-CBOR bytes of a value (Link for links). */
export function encodeBlockValue(v) { const out = []; encodeValue(v, out); return new Uint8Array(out); }

/** A block's CID bytes and string for its data and codec. */
export async function blockCid(data, codec) {
  const digest = await sha256(data);
  const b = new Uint8Array(4 + SHA256_LEN);
  b.set([0x01, codec, HASH_SHA256, SHA256_LEN], 0);
  b.set(digest, 4);
  return { bytes: b, cid: 'b' + base32Lower(b) };
}
/** The CID of a header's bytes (a DAG-CBOR CIDv1): the tile's CID, as Robin's CARTileLoader computes it. */
export async function headerCidOf(headerBytes) { return (await blockCid(headerBytes, CID_DAG_CBOR)).cid; }

/**
 * A state block for a tile: { bytes (the CAR section: length, CID, data), cid, size }. No checks beyond encoding:
 * `stateFor` and `addState` check; tests and the stand-in host build broken blocks with this on purpose.
 */
export async function makeStateBlock({ tile, data, version = STATE_VERSION, type = STATE_TYPE, extra = {} }) {
  const value = { ...extra, $type: type, version, data };
  if (tile !== undefined) value.tile = tile instanceof Link ? tile : new Link(tile);
  const body = encodeBlockValue(value);
  const { bytes: cb, cid } = await blockCid(body, CID_DAG_CBOR);
  return { bytes: concat([varint(cb.length + body.length), cb, body]), cid, size: body.length };
}

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---------- reading a .tile ----------
/**
 * Reads a .tile file (with or without state). Every block's hash is checked; the manifest must have a name, a "/"
 * page, and every file it lists inside. → { ok: true, name, manifest, headerCid, files: Map(path → bytes),
 * blocks: [{ cid, codec, start, end, data }], headerEnd, state: { status, data?, cid? } }, or { ok: false, reason }.
 * A damaged state block (its hash wrong) refuses the whole file, as any damaged block does.
 */
export async function readTileFile(input, limits = FILE_LIMITS) {
  try {
    const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (buf.length > limits.maxBytes) refuse(`This file is too large to open (more than ${Math.round(limits.maxBytes / 1048576)} MB).`);
    const [hlen, hstart] = readVarint(buf, 0);
    if (hlen > limits.maxHeaderBytes) refuse("This file's header is too large for a tile file.");
    if (hstart + hlen > buf.length) refuse("This isn't a tile file (or it's cut short).");
    const headerBytes = buf.subarray(hstart, hstart + hlen);
    let head;
    try { head = decodeDagCbor(headerBytes, { maxDepth: limits.maxHeaderDepth }); } catch { refuse("This isn't a tile file (its header can't be read)."); }
    if (!head || typeof head !== 'object' || Array.isArray(head) || !head.resources || typeof head.resources !== 'object' || Array.isArray(head.resources)) refuse("This isn't a tile file (no list of files).");
    if (typeof head.name !== 'string' || !head.name.trim()) refuse('This tile file has no name.');
    const paths = Object.keys(head.resources);
    if (!paths.includes('/')) refuse('This tile file has no page to show (no "/").');
    for (const p of paths) {
      const e = head.resources[p];
      if (!p.startsWith('/') || p.length > limits.maxPathChars || p.startsWith(RESERVED)) refuse(`This tile file has a path that can't be used (${p.slice(0, 60)}).`);
      if (!e || typeof e !== 'object' || !(e.src instanceof Link)) refuse(`This tile file lists ${p.slice(0, 60)} without a file address.`);
    }
    const headerEnd = hstart + hlen;
    const blocks = [];
    let at = headerEnd;
    while (at < buf.length) {
      if (blocks.length >= limits.maxBlocks) refuse('This tile file has too many blocks inside.');
      const start = at;
      const [len, s] = readVarint(buf, at);
      const end = s + len;
      if (end > buf.length || len < 4 + SHA256_LEN) refuse('This tile file is cut short, or damaged.');
      const codec = buf[s + 1];
      if (buf[s] !== 0x01 || (codec !== CID_RAW && codec !== CID_DAG_CBOR) || buf[s + 2] !== HASH_SHA256 || buf[s + 3] !== SHA256_LEN) refuse('This tile file stores a block a way this reader doesn\'t accept (only sha-256 addresses).');
      const data = buf.subarray(s + 4 + SHA256_LEN, end);
      const got = await sha256(data);
      for (let i = 0; i < SHA256_LEN; i++) if (got[i] !== buf[s + 4 + i]) refuse("A block inside this file doesn't match its address: the file has been changed or damaged.");
      blocks.push({ cid: 'b' + base32Lower(buf.subarray(s, s + 4 + SHA256_LEN)), codec, start, end, data });
      at = end;
    }
    const raw = new Map(blocks.filter((b) => b.codec === CID_RAW).map((b) => [b.cid, b.data]));
    const files = new Map();
    for (const p of paths) {
      const d = raw.get(head.resources[p].src.cid);
      if (!d) refuse(`This tile file lists ${p.slice(0, 60)}, but the file isn't inside.`);
      files.set(p, d);
    }
    const { version, roots, ...rest } = head;
    const manifest = JSON.parse(JSON.stringify(plainCopy(rest), (k, v) => (v instanceof Uint8Array ? undefined : v)));
    const headerCid = await headerCidOf(headerBytes);
    const state = await stateFor(blocks, headerCid, limits);
    return { ok: true, name: head.name.trim().slice(0, 120), manifest, headerCid, files, blocks, headerEnd, buf, state };
  } catch (err) {
    if (err instanceof TileFileError) return { ok: false, reason: err.message };
    return { ok: false, reason: "This file couldn't be read as a tile file." };
  }
}

/** The tile-state block, or undefined, for a DAG-CBOR block (anything that doesn't decode isn't one). */
function asStateBlock(b) {
  if (b.codec !== CID_DAG_CBOR) return undefined;
  // Read deep enough to see the type even when the data nests too deep for JSON (then: not-json).
  try { const v = decodeDagCbor(b.data, { maxDepth: 1000 }); return v && typeof v === 'object' && !Array.isArray(v) && v.$type === STATE_TYPE ? v : undefined; }
  catch { return undefined; }
}

/** The state a host hands the tile: the first tile-state block, checked. → { status, data?, cid? } (STATE_WORDS). */
export async function stateFor(blocks, headerCid, limits = FILE_LIMITS) {
  for (const b of blocks) {
    if (b.codec !== CID_DAG_CBOR) continue;
    const v = asStateBlock(b);
    if (!v) continue;
    if (b.data.length > STATE_MAX_BYTES) return { status: 'too-big', cid: b.cid };
    if (v.version !== STATE_VERSION) return { status: 'other-version', cid: b.cid };
    if (!(v.tile instanceof Link) || v.tile.cid !== headerCid) return { status: 'other-tile', cid: b.cid };
    if (!('data' in v) || !isPlainJson(v.data, limits.maxJsonDepth)) return { status: 'not-json', cid: b.cid };
    return { status: 'ok', data: plainCopy(v.data), cid: b.cid };
  }
  return { status: 'none' };
}

// ---------- writing ----------
/** A file of the same tile with only its own blocks: every tile-state block left out (the header untouched). */
function withoutState(r) {
  return [r.buf.subarray(0, r.headerEnd), ...r.blocks.filter((b) => !asStateBlock(b)).map((b) => r.buf.subarray(b.start, b.end))];
}

/**
 * Adds a tile's state to a .tile file (plain, or one that already has state: the old state is replaced).
 * `data` is what the tile handed over (rung 1's `state` answer). → { ok: true, bytes, headerCid } or { ok: false, reason }.
 */
export async function addState(fileBytes, data, limits = FILE_LIMITS) {
  const r = await readTileFile(fileBytes, limits);
  if (!r.ok) return r;
  if (data === null || data === undefined) return { ok: false, reason: 'There is no state to save.' };
  if (!isPlainJson(data, limits.maxJsonDepth)) return { ok: false, reason: "The tile's state isn't plain JSON." };
  const block = await makeStateBlock({ tile: r.headerCid, data });
  if (block.size > STATE_MAX_BYTES) return { ok: false, reason: "The tile's state is too large to save (over 1 MB)." };
  return { ok: true, bytes: concat([...withoutState(r), block.bytes]), headerCid: r.headerCid };
}

/** The same file with no state in it ("Just the tile" from a file that has some). → { ok, bytes } or { ok: false, reason }. */
export async function removeState(fileBytes, limits = FILE_LIMITS) {
  const r = await readTileFile(fileBytes, limits);
  if (!r.ok) return r;
  return { ok: true, bytes: concat(withoutState(r)), headerCid: r.headerCid };
}

/**
 * A plain .tile from a tile's files, as the Foundry and Raku write them: the header is the manifest (`fields`, then
 * `resources` with each file's raw CID as a link and its content type), `version: 1`, empty `roots`, and anything in
 * `header` (Raku's `savedFrom`, say); then each file once. files: [{ path, bytes, type }].
 */
export async function plainTileFile({ fields, files, header = {} }) {
  const resources = {};
  const blocks = [];
  const seen = new Set();
  for (const f of files) {
    const { bytes: cb, cid } = await blockCid(f.bytes, CID_RAW);
    resources[f.path] = { src: { $link: cid }, 'content-type': f.type };
    if (!seen.has(cid)) { seen.add(cid); blocks.push(varint(cb.length + f.bytes.length), cb, f.bytes); }
  }
  const head = encodeDagCbor({ ...fields, resources, ...header, version: 1, roots: [] });
  return concat([varint(head.length), head, ...blocks]);
}
