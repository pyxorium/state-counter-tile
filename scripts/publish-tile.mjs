// Publishes State Counter (the tile in tile\) from pyxarium.com, on Eurosky, so it shows in Colibri (tiles on
// Bluesky's servers show blank there since Dec 14). The Poll Ladder's publish script, for this tile. No packages: run
// from C:\thunderbird-cafe\state-counter-tile with Node 22 or later.
//
//   node scripts/publish-tile.mjs              publish (the first time: a new record) or update it in place after
//   node scripts/publish-tile.mjs --dry-run    show what would happen; ask nothing, write nothing
//   node scripts/publish-tile.mjs --new        publish as a NEW record, leaving the one in published.json as it is
//                                              (with --dry-run too). Use it when tile posts play the old version:
//                                              a post plays the version it was posted with, so updating in place
//                                              would make those posts say the tile can't be shown.
//
// The first run makes a new tile record and writes its address into published.json (commit that file). Later runs
// update that same record, so its address never changes: they upload only the files that changed, take the name,
// description and size from tile\manifest.json, and replace the record only if it hasn't changed since it was read
// (swapRecord). Every run reads the record back to check it. The app password comes from $env:BSKY_APP_PASSWORD, or
// is asked for (hidden as you type); it must belong to pyxarium.com.
//
// Each file is uploaded with its own type, and the record keeps whatever type the server says it stored (a PDS looks
// inside each file and may file it differently), so an MP4 or a JPEG goes through where appmosphe.re's publish
// (every file "application/octet-stream") would be refused.
import readline from 'node:readline';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rawCid } from './lib/cid.js';
import { dagCborCid } from './lib/dagcbor.js';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const ACCOUNT = Object.freeze({ did: 'did:plc:fu65uxhacwbm75zdaop467wu', handle: 'pyxarium.com' });
export const COLLECTION = 'ing.dasl.masl';
export const TILE = 'tile';
export const PUBLISHED_FILE = join(ROOT, 'published.json');
const BACKUP_DIR = join(ROOT, 'backups');
// The tile's files, as published: its path in the tile, the file here, its content type.
export const BASE_FILES = Object.freeze([
  { path: '/', file: join(TILE, 'index.html'), type: 'text/html' },
  { path: '/counter.js', file: join(TILE, 'counter.js'), type: 'text/javascript' },
  { path: '/state-core.js', file: join(TILE, 'state-core.js'), type: 'text/javascript' },
  { path: '/style.css', file: join(TILE, 'style.css'), type: 'text/css' },
  { path: '/icon.jpg', file: join(TILE, 'icon.jpg'), type: 'image/jpeg' },
  { path: '/card.jpg', file: join(TILE, 'card.jpg'), type: 'image/jpeg' },
]);
/** The files to publish. */
export const filesToPublish = () => [...BASE_FILES];
export const ICONS = Object.freeze([{ src: '/icon.jpg', sizes: '256x256' }]);
// The card picture hosts show before the tile starts (Colibri crops a wide strip from its middle), 1200 x 630.
export const SCREENSHOTS = Object.freeze([{ src: '/card.jpg', sizes: '1200x630' }]);
// Robin's loader's limits (build guide): 10 MiB a file, 25 MiB a tile, 256 files.
export const MAX_FILE = 10 * 1024 * 1024, MAX_TILE = 25 * 1024 * 1024;

/** A raku.lexicographer.space link that opens a tile (Raku's own link shape). */
export const rakuLink = (uri) => `https://raku.lexicographer.space/#t=${encodeURIComponent(uri)}&a=0`;

/** A new record key (a TID: microseconds since 1970 and a clock id, in atproto's sortable base32). */
export function newTid(nowMs = Date.now(), clockId = Math.floor(Math.random() * 1024)) {
  const S32 = '234567abcdefghijklmnopqrstuvwxyz';
  let n = (BigInt(Math.floor(nowMs)) * 1000n) << 10n | BigInt(clockId & 1023);
  let out = '';
  for (let i = 0; i < 13; i += 1) { out = S32[Number(n & 31n)] + out; n >>= 5n; }
  return out;
}

async function getJson(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const err = new Error((body && (body.message || body.error)) || `Request failed (${res.status})`);
    err.status = res.status; err.error = body && body.error;
    throw err;
  }
  return body;
}
/** Parses "Expected: X, Got: Y" from a PDS InvalidMimeType message (as the Foundry's publish.js). */
const mimeMismatch = (message) => { const m = /Expected:\s*([^,\s]+)\s*,\s*Got:\s*([^\s,]+)/i.exec(message || ''); return m ? { expected: m[1], got: m[2] } : null; };

/** The manifest's own fields from tile\\manifest.json, checked. */
export function readManifestFields(text) {
  const m = JSON.parse(text);
  if (!m || typeof m.name !== 'string' || !m.name.trim()) throw new Error('tile\\manifest.json needs a name.');
  const out = { name: m.name.trim() };
  if (typeof m.description === 'string' && m.description.trim()) out.description = m.description.trim();
  const s = m.sizing;
  if (s && Number.isInteger(s.width) && Number.isInteger(s.height) && s.width > 0 && s.height > 0) out.sizing = { width: s.width, height: s.height };
  return out;
}

export async function runPublish({ fetchImpl = fetch, ask, askHidden, log = console.log, dryRun = false, env = process.env,
  readFile = (f) => new Uint8Array(readFileSync(join(ROOT, f))),
  readText = (f) => readFileSync(join(ROOT, f), 'utf8'),
  saveBackup = (name, text) => { mkdirSync(BACKUP_DIR, { recursive: true }); writeFileSync(join(BACKUP_DIR, name), text); },
  readPublished = () => (existsSync(PUBLISHED_FILE) ? JSON.parse(readFileSync(PUBLISHED_FILE, 'utf8')) : null),
  writePublished = (o) => writeFileSync(PUBLISHED_FILE, JSON.stringify(o, null, 2) + '\n'),
  listTile = () => readdirSync(join(ROOT, TILE)),
  now = () => new Date(), tid = () => newTid(), fresh = false } = {}) {
  const FILES = filesToPublish();
  const fields = readManifestFields(readText(join(TILE, 'manifest.json')));
  const whole = readPublished() || {};
  // --new: the record in published.json stays as it is, and this run publishes as if for the first time.
  const kept = fresh && whole.tile && whole.tile.uri ? whole.tile : null;
  const published = kept ? null : whole.tile || null;
  // Everything in tile\ is published (but manifest.json, which becomes the record's own fields): nothing extra hides there.
  const known = new Set(['manifest.json', ...FILES.map((f) => f.file.slice(TILE.length + 1))]);
  const extra = listTile().filter((n) => !known.has(n));
  if (extra.length) throw new Error(`tile\\ holds files this script doesn't publish: ${extra.join(', ')}. Move them out (or add them to BASE_FILES); nothing was changed.`);
  const doc = await getJson(fetchImpl, `https://plc.directory/${ACCOUNT.did}`);
  const svc = (doc.service || []).find((s) => s.type === 'AtprotoPersonalDataServer' || String(s.id).endsWith('#atproto_pds'));
  if (!svc) throw new Error(`Could not find ${ACCOUNT.handle}'s server.`);
  const pds = String(svc.serviceEndpoint).replace(/\/+$/, '');

  // The record now (none the first time).
  const rkey = published && published.uri ? published.uri.split('/').pop() : null;
  if (published && published.uri && !published.uri.startsWith(`at://${ACCOUNT.did}/${COLLECTION}/`)) throw new Error('published.json names a tile record of another account; nothing was changed.');
  const recordUrl = (key) => `${pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(ACCOUNT.did)}&collection=${COLLECTION}&rkey=${encodeURIComponent(key)}`;
  let current = null;
  if (rkey) {
    current = await getJson(fetchImpl, recordUrl(rkey));
    const manifest = current.value && current.value.tile;
    if (!manifest || !manifest.resources) throw new Error("That record isn't a web tile; nothing was changed.");
    if ((await dagCborCid(manifest)) !== current.value.cid) throw new Error("The tile's manifest address doesn't recompute the way this script expects, so it stopped without changing anything.");
  }
  const before = current ? current.value.tile : { resources: {} };

  const files = [];
  for (const f of FILES) {
    const bytes = readFile(f.file);
    const cid = await rawCid(bytes);
    const was = before.resources[f.path];
    if (bytes.length > MAX_FILE) throw new Error(`${f.file} is ${(bytes.length / 1048576).toFixed(1)} MB, over the 10 MB a file Robin's loader allows; nothing was changed.`);
    files.push({ ...f, bytes, cid, changed: !was || was.src?.ref?.$link !== cid, was });
  }
  const totalBytes = files.reduce((n, f) => n + f.bytes.length, 0);
  if (totalBytes > MAX_TILE) throw new Error(`The tile is ${(totalBytes / 1048576).toFixed(1)} MB, over the 25 MB Robin's loader allows; nothing was changed.`);
  const dropped = Object.keys(before.resources).filter((p) => !FILES.some((f) => f.path === p));
  const changed = files.filter((f) => f.changed);
  const fieldsChanged = ['name', 'description'].some((k) => (before[k] ?? null) !== (fields[k] ?? null))
    || JSON.stringify(before.sizing ?? null) !== JSON.stringify(fields.sizing ?? null)
    || JSON.stringify(before.icons ?? null) !== JSON.stringify(ICONS)
    || JSON.stringify(before.screenshots ?? null) !== JSON.stringify(SCREENSHOTS)
    || dropped.length > 0;
  const uri = rkey ? `at://${ACCOUNT.did}/${COLLECTION}/${rkey}` : null;

  log(`\nTile: ${fields.name}  (@${ACCOUNT.handle})`);
  log(`Files: ${files.length}, ${(totalBytes / 1024).toFixed(0)} KB in all`);
  log(uri ? `Address: ${uri}\nRecord now: ${current.cid}` : kept ? `A new record; the one at ${kept.uri} stays as it is.` : 'Not published yet: this makes a new record.');
  if (current) log('Updating in place: tile posts of this tile will stop showing it (a post plays the version it was posted with). Use --new to keep them.');
  if (current && !changed.length && !fieldsChanged) { log('\nThe files and settings in tile\\ are the ones already published. Nothing to change.'); return { changed: false, uri }; }
  log('\nThis will:');
  for (const f of changed) log(`  - ${f.was ? 'replace' : 'add'} ${f.path} with ${f.file} (${(f.bytes.length / 1024).toFixed(1)} KB, ${f.cid})`);
  for (const f of files.filter((x) => !x.changed)) log(`  - keep ${f.path} as it is`);
  for (const p of dropped) log(`  - take ${p} out of the tile (no file for it in tile\\ now)`);
  if (fieldsChanged) log(`  - ${current ? 'set' : 'give it'} the name, description, size and icon from tile\\manifest.json, and the preview picture`);
  if (current) log('  - keep its address; anything that shows this address gets the new version');
  if (dryRun) { log('\nDry run: nothing was written.'); return { changed: false, due: changed.map((f) => f.path), uri }; }

  let password = (env.BSKY_APP_PASSWORD || '').trim();
  if (password) log(`\nUsing the app password in $env:BSKY_APP_PASSWORD (${password.length} characters).`);
  else password = await askHidden(`\nApp password for @${ACCOUNT.handle} (hidden): `);
  if (!password) throw new Error('No app password given; nothing was changed.');
  const session = await getJson(fetchImpl, `${pds}/xrpc/com.atproto.server.createSession`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: ACCOUNT.did, password }),
  });
  if (session.did !== ACCOUNT.did) throw new Error('That app password belongs to a different account; nothing was changed.');
  const auth = { Authorization: `Bearer ${session.accessJwt}` };
  const ok = (await ask(current ? `Update ${fields.name} at ${uri}? [y/N] ` : `Publish ${fields.name} as a new tile from @${ACCOUNT.handle}${kept ? ' (the one at ' + kept.uri + ' stays)' : ''}? [y/N] `)).trim().toLowerCase();
  if (ok !== 'y' && ok !== 'yes') { log('Stopped; nothing was changed.'); return { changed: false, uri }; }

  if (current) {
    const backupName = `backup-state-counter-${rkey}-${now().toISOString().replace(/[:.]/g, '-')}.json`;
    saveBackup(backupName, JSON.stringify(current, null, 2) + '\n');
    log(`Saved a backup of the current record: backups\\${backupName}`);
  }

  const next = { ...structuredClone(before), ...fields, icons: structuredClone(ICONS), screenshots: structuredClone(SCREENSHOTS) };
  if (!fields.description) delete next.description;
  if (!fields.sizing) delete next.sizing;
  next.resources = { ...(next.resources || {}) };
  for (const p of dropped) delete next.resources[p];
  for (const f of changed) {
    const res = await getJson(fetchImpl, `${pds}/xrpc/com.atproto.repo.uploadBlob`, { method: 'POST', headers: { ...auth, 'Content-Type': f.type }, body: f.bytes });
    const link = res && res.blob && res.blob.ref && res.blob.ref.$link;
    if (link !== f.cid) throw new Error(`The server stored ${f.path} under a different address than expected; ${current ? 'the record is unchanged' : 'nothing was published'}.`);
    next.resources[f.path] = { ...(f.was || {}), src: { $type: 'blob', ref: { $link: link }, mimeType: res.blob.mimeType || f.type, size: res.blob.size ?? f.bytes.length }, 'content-type': f.type };
    log(`Uploaded ${f.path}`);
  }
  const key = rkey || tid();
  const target = `at://${ACCOUNT.did}/${COLLECTION}/${key}`;
  const createdAt = current ? current.value.createdAt || now().toISOString() : now().toISOString();
  const build = async () => ({ $type: COLLECTION, cid: await dagCborCid(next), tile: next, createdAt });
  let record = await build();
  let put;
  for (let attempt = 1; ; attempt++) {
    try {
      const body = { repo: ACCOUNT.did, collection: COLLECTION, rkey: key, record, validate: false };
      // The first time: createRecord, which refuses rather than overwrite a record already at that key.
      put = current
        ? await getJson(fetchImpl, `${pds}/xrpc/com.atproto.repo.putRecord`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, swapRecord: current.cid }) })
        : await getJson(fetchImpl, `${pds}/xrpc/com.atproto.repo.createRecord`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      break;
    } catch (err) {
      // A server that already held these bytes under another type says so: use its type, once.
      const mm = err.error === 'InvalidMimeType' ? mimeMismatch(err.message) : null;
      const which = mm && changed.find((f) => next.resources[f.path].src.mimeType === mm.got);
      if (attempt === 1 && which) { next.resources[which.path].src.mimeType = mm.expected; record = await build(); continue; }
      if (err.error === 'InvalidSwap') throw new Error('The record changed after it was read (someone else updated it?), so it was not replaced. Run this again.');
      throw new Error(`${current ? 'Replacing the record' : 'Publishing'} failed: ${err.message}.${current ? ' The old record is unchanged.' : ''}`);
    }
  }
  const after = await getJson(fetchImpl, recordUrl(key));
  if (!after.value || after.value.cid !== record.cid || after.cid !== put.cid) throw new Error(`The record was ${current ? 'replaced' : 'written'}, but reading it back didn't match. Check it${current ? ', and restore the backup if needed' : ''}.`);

  const filesNow = Object.fromEntries(FILES.map((f) => [f.path, next.resources[f.path].src.ref.$link]));
  const entry = { uri: target, cid: put.cid, manifestCid: record.cid, files: filesNow, [current ? 'revisedAt' : 'publishedAt']: now().toISOString() };
  const earlier = current
    ? [{ uri: target, cid: current.cid, manifestCid: current.value.cid, files: Object.fromEntries(Object.entries(before.resources).map(([k, v]) => [k, v?.src?.ref?.$link || null])), replacedAt: now().toISOString() },
      ...((published && published.earlier) || [])]
    : kept
      ? [{ uri: kept.uri, cid: kept.cid, manifestCid: kept.manifestCid, files: kept.files, publishedAt: kept.publishedAt, ...(kept.revisedAt ? { revisedAt: kept.revisedAt } : {}),
          stillPublished: true, keep: 'a separate record: tile posts of it play this version', supersededAt: now().toISOString() },
        ...(kept.earlier || [])]
      : [];
  writePublished({ ...whole, account: whole.account || { handle: ACCOUNT.handle, did: ACCOUNT.did }, tile: { ...entry, raku: rakuLink(target), earlier } });
  log(`\nDone. ${fields.name} is at ${target}, record ${put.cid}.`);
  log(`  open it in Raku: ${rakuLink(target)}`);
  log(`  look: https://pdsls.dev/${target}`);
  log('Commit published.json. Delete this app password once you are done with it (in the app where you made it).');
  return { changed: true, record, cid: put.cid, uri: target };
}

function makeAsk() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let muted = false;
  const write = rl._writeToOutput.bind(rl);
  rl._writeToOutput = (s) => { if (!muted || s.includes('\n')) write(muted ? '\n' : s); };
  const ask = (q) => new Promise((r) => rl.question(q, r));
  const askHidden = (q) => new Promise((r) => { process.stdout.write(q); muted = true; rl.question('', (a) => { muted = false; r(a.trim()); }); });
  return { ask, askHidden, close: () => rl.close() };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const io = makeAsk();
  const args = process.argv.slice(2);
  runPublish({ ask: io.ask, askHidden: io.askHidden, dryRun: args.includes('--dry-run'), fresh: args.includes('--new') })
    .catch((err) => { console.error(`\n${err.message}`); process.exitCode = 1; })
    .finally(() => io.close());
}
