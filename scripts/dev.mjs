// A local try-out for State Counter. No packages: run from C:\thunderbird-cafe\state-counter-tile with Node 22 or later.
//
//   node scripts/dev.mjs        then open http://127.0.0.1:5311/
//
// Two servers: the tile's own files on http://127.0.0.1:5310/ (its own origin, as a tile gets from a loader), sent
// with Robin's required tile policy as a header (his loader requires it of every tile document; the tile's own
// policy comes from its page), and a stand-in host page on http://127.0.0.1:5311/ with two frames side by side that
// plays the host's part of the save-state protocol as Raku will: "the post" on the left, "the new tab" on the right,
// and the ways a move can fail (no answer, too big, not JSON, a tile that never says hello). After The Poll
// Ladder's dev server. Like a PDS, the tile server ignores Range and sends whole files.
//
// Rung 2 (a tile file with its state inside): the host page can open a .tile file (picked, dropped, or one of the
// test files this server makes from tile\ at /made/<kind>.tile). The page sends the file to /open; this server reads
// it with scripts\lib\tile-state-file.js and serves the opened tile's files on a third origin,
// http://127.0.0.1:5312/ (with Robin's policy, as the tile server), and the page hands the state to the tile's hello.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTileFile, addState, makeStateBlock, concat, STATE_WORDS } from './lib/tile-state-file.js';
import { tileFromFolder } from './make-sample.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TILE = join(ROOT, 'tile');
// @dasl/tile-lexicon 4.2.0's requiredCSP (unchanged since 4.1.0; checked Dec 18 2026).
export const ROBIN_CSP = "default-src 'self' blob: data:; script-src 'self' blob: data: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' blob: data: 'unsafe-inline'; connect-src 'self' blob: data:; frame-src 'self' blob: data:; worker-src 'self'; form-action 'self'; manifest-src 'none'; object-src 'none'; base-uri 'self'";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.jpg': 'image/jpeg' };
const TILE_PORT = Number(process.env.TILE_PORT || 5310), HOST_PORT = Number(process.env.HOST_PORT || 5311);
const FILE_PORT = Number(process.env.FILE_PORT || HOST_PORT + 1);
const MAX_UPLOAD = 100 * 1024 * 1024;

/** Test files made from tile\ (no publishing needed): the ways a file can open. */
export const MADE = Object.freeze({
  'with-state': 'with its state (count 42)',
  plain: 'a plain .tile (no state)',
  'other-tile': 'state for a different tile',
  'too-big': 'state over 1 MB',
  'not-json': 'state that isn\'t plain JSON',
  'other-version': 'state in a newer format (version 2)',
  damaged: 'damaged (a changed byte in the state)',
});
export async function madeFile(kind) {
  const plain = await tileFromFolder();
  const r = await readTileFile(plain);
  const tile = r.headerCid;
  const add = async (o) => concat([plain, (await makeStateBlock({ tile, data: { v: 1, count: 42 }, ...o })).bytes]);
  if (kind === 'with-state') return (await addState(plain, { v: 1, count: 42 })).bytes;
  if (kind === 'plain') return plain;
  if (kind === 'other-tile') return add({ tile: (await readTileFile(await tileFromFolder({ header: { name: 'Another tile' } }))).headerCid });
  if (kind === 'too-big') return add({ data: { v: 1, count: 42, pad: 'x'.repeat(1024 * 1024) } });
  if (kind === 'not-json') return add({ data: { v: 1, count: new Uint8Array([4, 2]) } });
  if (kind === 'other-version') return add({ version: 2 });
  if (kind === 'damaged') { const b = (await addState(plain, { v: 1, count: 42 })).bytes.slice(); b[b.length - 3] ^= 1; return b; }
  return null;
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(parts))));
    req.on('error', reject);
  });
}

export function startServers({ tilePort = TILE_PORT, hostPort = HOST_PORT, filePort = FILE_PORT, quiet = false } = {}) {
  // The tile opened from a file (one at a time): its files by path, each with its content type.
  let opened = null;
  const fileServer = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const entry = opened && opened.manifest.resources[path];
    const data = entry && opened.files.get(path);
    if (!data) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    if (!quiet) console.log(`file: ${path}`);
    res.writeHead(200, { 'Content-Type': entry['content-type'] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Security-Policy': ROBIN_CSP });
    res.end(data);
  }).listen(filePort, '127.0.0.1');
  const tile = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const rel = path === '/' ? 'index.html' : normalize(path).replace(/^[/\\]+/, '');
    const file = join(TILE, rel);
    if (!file.startsWith(TILE) || !existsSync(file) || !statSync(file).isFile() || rel === 'manifest.json') {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return;
    }
    if (!quiet) console.log(`tile: ${path}`);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Security-Policy': ROBIN_CSP });
    res.end(readFileSync(file));
  }).listen(tilePort, '127.0.0.1');
  const host = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      // Open a tile file: read it, serve its tile on the file origin, say what the host should hand the tile.
      if (req.method === 'POST' && url.pathname === '/open') {
        const r = await readTileFile(await readBody(req, MAX_UPLOAD));
        if (r.ok) opened = { manifest: r.manifest, files: r.files };
        const answer = r.ok
          ? { ok: true, name: r.name, headerCid: r.headerCid, files: r.files.size, savedFrom: r.manifest.savedFrom?.uri || null, state: r.state, words: STATE_WORDS[r.state.status], url: `http://127.0.0.1:${filePort}/` }
          : { ok: false, reason: r.reason };
        if (!quiet) console.log(`open: ${r.ok ? `${r.name}, state ${r.state.status}` : r.reason}`);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(answer));
        return;
      }
      const made = /^\/made\/([a-z-]+)\.tile$/.exec(url.pathname);
      if (made && Object.hasOwn(MADE, made[1])) {
        const bytes = await madeFile(made[1]);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="state-counter-${made[1]}.tile"`, 'Cache-Control': 'no-store' });
        res.end(bytes);
        return;
      }
      if (url.pathname !== '/') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
      const options = Object.entries(MADE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
      const html = readFileSync(join(ROOT, 'scripts', 'host.html'), 'utf8').replaceAll('__TILE__', `http://127.0.0.1:${tilePort}/`).replace('__MADE__', options);
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(String(err && err.message));
    }
  }).listen(hostPort, '127.0.0.1');
  return { close: () => { tile.close(); host.close(); fileServer.close(); } };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  startServers();
  console.log(`State Counter: open http://127.0.0.1:${HOST_PORT}/ (the tile alone: http://127.0.0.1:${TILE_PORT}/; a tile opened from a file: http://127.0.0.1:${FILE_PORT}/). Ctrl+C stops.`);
}
