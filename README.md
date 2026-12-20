# State Counter

A test web tile for saving a tile's state: a big number and a plus button, on a glaze after Mandala Blocks' ceramic
block (a cream ground, a jade diamond lattice, terracotta dots; each tap fills one more diamond's heart). When a host
moves it to a new window, or opens it from a file saved with its state, the count comes with it and the tile says
"picked up where you left off". With no host answering, it is a plain counter.

Published from pyxarium.com (on Eurosky), so it also shows in Colibri.

## The save-state protocol, version 1

Four messages in the loaders' usual envelope, `{ action, payload }`:

| Direction | `action` | `payload` | When |
|---|---|---|---|
| tile → host | `tiles-protocol-up-state-payload` | `{ type: "hello", version: 1 }` | on start: "I can save my state" |
| host → tile | `tiles-protocol-down-state-payload` | `{ type: "start", data }` | the reply to hello: `data` is the carried state, or `null` to start fresh |
| host → tile | `tiles-protocol-down-state-payload` | `{ type: "save", id }` | "give me your state" |
| tile → host | `tiles-protocol-up-state-payload` | `{ type: "state", id, data }` | the answer, with the same `id`; `data` is plain JSON |

- A tile that never says hello can't save: a host moves it as it always has (a fresh copy).
- A host replies to every hello with a `start`, so the tile always knows which case it's in. It hands carried state
  in once.
- The host treats `data` as opaque. This tile's is `{ v: 1, count }`.
- The tile treats `data` as untrusted: anything but a whole `count` from 0 to 1,000,000,000 with `v: 1` counts as
  zero (and no "picked up" line).
- The tile takes only the first `start`, and none after a tap, so a slow host can't wipe what was just done.
- It listens only to its frame's parent (in Robin's loader, the tile's runtime, which passes the host's messages on).
- How Raku plays the host (a tile post's "open in a new tab" arrow): ask on the click, wait about one second, accept
  up to 1 MB of plain JSON, stop the post's copy, hand the state to the new copy's hello. Anything else: the new tab
  starts over and the post keeps playing.

## A tile file with its state inside (rung 2, a draft)

A `.tile` file can carry the state a tile handed over, so a game or a count can be kept, sent, and opened where it was
left off. The file is a plain `.tile` with **one more block on the end**:

- The `.tile` part is exactly as without state: one CAR whose header is the tile's manifest (plus CAR's `version: 1`
  and `roots`), then the tile's files as raw sha-256 blocks.
- Then one DAG-CBOR block (a CIDv1 with sha-256):
  `{ $type: "tile-state", version: 1, tile: <CID link of the header's bytes>, data: <the tile's plain JSON> }`.
  `"tile-state"` is a placeholder name.
- A reader takes the **first** block of that type.

Because the header doesn't change, the tile's CID (the CID of the header's bytes) is the same with or without the
state, and readers that know nothing about state open the file as a plain tile: Raku's reader and the
`CARTileLoader` in `@dasl/tile-loader` 5.3.0 both do. Two CARs one after the other would not open in either.

What a host does when it opens one: it hands the tile only `data`, in the `start` message above (the reply to the
tile's hello). It does that only if the block's `tile` is this file's header CID (the same tile), the block is at
most 1 MB, `version` is 1 and `data` is plain JSON. Otherwise the tile starts fresh and the host says it started over.
A block whose bytes don't match its address makes the whole file refused, as for any damaged block. Saving again
replaces the state block; the tile part stays byte for byte the same. A later version may let a host hand state to a
newer version of the tile, telling the tile which version wrote it.

`scripts\lib\tile-state-file.js` reads and writes these files (no packages, no DOM: Node and browsers):
`readTileFile`, `addState`, `removeState`, `plainTileFile`. The `samples\` folder has State Counter as a plain
`.tile` and with `{ v: 1, count: 42 }` inside, made from the published tile by `scripts\make-sample.mjs`.

## Files

- `tile\` is what gets published (and nothing else may sit there):
  - `index.html`
  - `counter.js`: the screen, the lattice and the dots
  - `state-core.js`: the rules and the messages, with no DOM
  - `style.css`
  - `manifest.json`
  - `card.jpg` (1200 × 630) and `icon.jpg` (256), made by `art\make-pictures.py`
- `scripts\dev.mjs` and `scripts\host.html`: the local try-out.
- `scripts\publish-tile.mjs` (with `scripts\lib\`): publishing.
- `scripts\lib\tile-state-file.js`: tile files with state inside.
- `scripts\make-sample.mjs` and `samples\`: the sample files.
- `test\`: the checks.

## Trying it

In `C:\thunderbird-cafe\state-counter-tile`:

```
node scripts/dev.mjs
```

Then open http://127.0.0.1:5311/. The post is on the left; tap its plus a few times, then press **Open in a new tab →**.
The menus try each way a move can fail, bad data handed in, and the frame shapes. The tile alone, with no host, is
at http://127.0.0.1:5310/. The tile server sends Robin's required tile policy as a header.

To open a tile file into the new tab: **Open a tile file…**, drop a file on the page, or pick one of the test files
the dev server makes from `tile\` (with state, plain, and each way a file opens fresh; **download it** saves the same
file). A tile opened from a file runs on its own origin, http://127.0.0.1:5312/.

## Checks

```
npm test
python test/browser/check_tile.py
python test/browser/check_file.py
```

`npm test` runs the rules, the file format, the samples and publishing against a stand-in server. The browser checks
need Python with Playwright and its Chromium; they start the dev server themselves (`check_tile.py` on ports 5320 and
5321, `check_file.py` on 5330 to 5332).

## Publishing

```
node scripts/publish-tile.mjs --dry-run
node scripts/publish-tile.mjs
```

The first run makes a new tile record in pyxarium.com and writes its address into `published.json` (commit that
file). Later runs update the same record in place, which makes tile posts of it stop showing it (a post plays the
version it was posted with). `--new` publishes a new record instead and keeps the old one listed in `published.json`.
The app password comes from `$env:BSKY_APP_PASSWORD`, or is asked for.

After publishing, `node scripts/make-sample.mjs` remakes the samples from the published tile (`--check` compares).
