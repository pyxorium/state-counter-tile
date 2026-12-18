# State Counter

A test web tile for saving a tile's state: a big number and a plus button, on a glaze after Mandala Blocks' ceramic
block (a cream ground, a jade diamond lattice, terracotta dots; each tap fills one more diamond's heart). When a host
moves it to a new window, the count goes with it and the tile says "picked up from the post". With no host
answering, it is a plain counter.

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
- `test\`: the checks.

## Trying it

In `C:\thunderbird-cafe\state-counter-tile`:

```
node scripts/dev.mjs
```

Then open http://127.0.0.1:5311/. The post is on the left; tap its plus a few times, then press **Open in a new tab →**.
The menus try each way a move can fail, bad data handed in, and the frame shapes. The tile alone, with no host, is
at http://127.0.0.1:5310/. The tile server sends Robin's required tile policy as a header.

## Checks

```
npm test
python test/browser/check_tile.py
```

`npm test` runs the rules and publishing against a stand-in server. `check_tile.py` needs Python with Playwright and
its Chromium; it starts the dev server itself on ports 5320 and 5321.

## Publishing

```
node scripts/publish-tile.mjs --dry-run
node scripts/publish-tile.mjs
```

The first run makes a new tile record in pyxarium.com and writes its address into `published.json` (commit that
file). Later runs update the same record in place. The app password comes from `$env:BSKY_APP_PASSWORD`, or is asked
for.
