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
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TILE = join(ROOT, 'tile');
// @dasl/tile-lexicon 4.2.0's requiredCSP (unchanged since 4.1.0; checked Dec 18 2026).
export const ROBIN_CSP = "default-src 'self' blob: data:; script-src 'self' blob: data: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' blob: data: 'unsafe-inline'; connect-src 'self' blob: data:; frame-src 'self' blob: data:; worker-src 'self'; form-action 'self'; manifest-src 'none'; object-src 'none'; base-uri 'self'";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.jpg': 'image/jpeg' };
const TILE_PORT = Number(process.env.TILE_PORT || 5310), HOST_PORT = Number(process.env.HOST_PORT || 5311);

export function startServers({ tilePort = TILE_PORT, hostPort = HOST_PORT, quiet = false } = {}) {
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
  const host = createServer((req, res) => {
    const html = readFileSync(join(ROOT, 'scripts', 'host.html'), 'utf8').replaceAll('__TILE__', `http://127.0.0.1:${tilePort}/`);
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end(html);
  }).listen(hostPort, '127.0.0.1');
  return { close: () => { tile.close(); host.close(); } };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  startServers();
  console.log(`State Counter: open http://127.0.0.1:${HOST_PORT}/ (the tile alone: http://127.0.0.1:${TILE_PORT}/). Ctrl+C stops.`);
}
