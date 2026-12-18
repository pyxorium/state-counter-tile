// State Counter's rules, apart from the screen (no DOM: tested in Node, and wasm-ready in the build guide's sense:
// plain data in and out, whole numbers only, nothing from the clock or Math.random).
//
// The save-state protocol, rung 1 (claude/tile-save-state-notes.md, SS8 to SS12), in the loaders' envelope:
//
//   tile → host   tiles-protocol-up-state-payload     { type: "hello", version: 1 }      on start: "I can save my state"
//   host → tile   tiles-protocol-down-state-payload   { type: "start", data }            the reply to hello: data is the
//                                                                                        carried state, or null to start fresh
//   host → tile   tiles-protocol-down-state-payload   { type: "save", id }               "give me your state"
//   tile → host   tiles-protocol-up-state-payload     { type: "state", id, data }        the answer, plain JSON
//
// This tile's data is { v: 1, count }. Whatever a host hands in is untrusted (it may have been edited on the way):
// anything that isn't that shape, with a whole count from 0 to MAX_COUNT, counts as zero.

export const UP = 'tiles-protocol-up-state-payload';
export const DOWN = 'tiles-protocol-down-state-payload';
export const VERSION = 1;
export const DATA_V = 1;
export const MAX_COUNT = 1_000_000_000;
export const MAX_ID = 200;            // the longest request id answered (a string), so a host can't make the tile echo a novel

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** The hello, sent once on start when there is a host to send it to. */
export const helloMessage = () => ({ action: UP, payload: { type: 'hello', version: VERSION } });

/** This tile's state as plain JSON. */
export const toData = (count) => ({ v: DATA_V, count });

/** The answer to a save request. */
export const stateMessage = (id, count) => ({ action: UP, payload: { type: 'state', id, data: toData(count) } });

/** Carried state → { ok, count }: ok only for this tile's own shape; anything else is zero. */
export function readData(data) {
  if (!plain(data) || data.v !== DATA_V) return { ok: false, count: 0 };
  const n = data.count;
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_COUNT) return { ok: false, count: 0 };
  return { ok: true, count: n };
}

/** A request id worth answering: a short string or a whole number. */
export const goodId = (id) => (typeof id === 'string' && id.length > 0 && id.length <= MAX_ID) || Number.isSafeInteger(id);

/** A message from the host → { type: 'start', data } | { type: 'save', id } | null when it isn't one of ours. */
export function readDown(d) {
  if (!plain(d) || d.action !== DOWN || !plain(d.payload)) return null;
  const p = d.payload;
  if (p.type === 'start') return { type: 'start', data: 'data' in p ? p.data : null };
  if (p.type === 'save' && goodId(p.id)) return { type: 'save', id: p.id };
  return null;
}

/**
 * The counter and its side of the protocol. send(message) posts a message to the host (or does nothing without one).
 *   begin()     says hello (call once listening)
 *   tap()       one more
 *   receive(d)  a host message → 'start' (taken: restored or fresh), 'late' (a start after a tap, or a second one:
 *               ignored, so a slow host can't wipe what was just done), 'save' (answered), or null (not ours)
 * picked: the count came from a handover (drives the "picked up from the post" line).
 */
export function createCounter({ send = () => {} } = {}) {
  let count = 0, picked = false, started = false, touched = false;
  return {
    get count() { return count; },
    get picked() { return picked; },
    begin() { send(helloMessage()); },
    tap() { touched = true; if (count < MAX_COUNT) count += 1; return count; },
    receive(d) {
      const m = readDown(d);
      if (!m) return null;
      if (m.type === 'save') { send(stateMessage(m.id, count)); return 'save'; }
      if (started || touched) { started = true; return 'late'; }
      started = true;
      if (m.data === null) { count = 0; picked = false; return 'start'; }
      const r = readData(m.data);
      count = r.count; picked = r.ok;
      return 'start';
    },
  };
}

// ---- the dots along the lattice ----
// The lattice is a diamond per block, as Mandala's ceramic block: on a grid of half-steps (i, j) from the middle,
// the diamonds' hearts are where i + j is even (the middle is one) and the lines cross where it is odd. Each tap
// fills the next heart, nearest the middle first; at the same distance, clockwise from straight up. Whole numbers
// only, so every browser orders them alike.

// Clockwise from straight up (screen y grows downward): quadrant first, then the cross product within it.
function quadrant(i, j) {
  if (i >= 0 && j < 0) return 0;      // up to right
  if (i > 0 && j >= 0) return 1;      // right to down
  if (i <= 0 && j > 0) return 2;      // down to left
  return 3;                           // left to up
}
export function clockwise(a, b) {
  const qa = quadrant(a.i, a.j), qb = quadrant(b.i, b.j);
  if (qa !== qb) return qa - qb;
  return b.i * a.j - a.i * b.j;       // a before b when a is less far round
}
export function compareHearts(a, b) {
  const da = a.i * a.i + a.j * a.j, db = b.i * b.i + b.j * b.j;
  return da - db || clockwise(a, b);
}

/**
 * The hearts a dot can go in, in tapping order: within reach (|i| ≤ maxI, |j| ≤ maxJ) and not under anything
 * (blocked(i, j) → true for a heart behind the number's tile or the button). The middle (0, 0) is behind the tile.
 */
export function heartOrder(maxI, maxJ, blocked = () => false) {
  const out = [];
  for (let j = -maxJ; j <= maxJ; j++) {
    for (let i = -maxI; i <= maxI; i++) {
      if (((i + j) % 2 + 2) % 2 !== 0 || blocked(i, j)) continue;
      out.push({ i, j });
    }
  }
  return out.sort(compareHearts);
}
