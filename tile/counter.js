// State Counter's screen: a big number and a plus button on Mandala's ceramic glaze (a cream ground crossed by a jade
// diamond lattice running across the whole tile, terracotta dots). Each tap fills the next diamond's heart with a
// terracotta dot, nearest the middle first. The rules and the save-state messages live in state-core.js.
import { createCounter, heartOrder } from './state-core.js';

const SVG = 'http://www.w3.org/2000/svg';
const host = window.parent !== window ? window.parent : null;
const send = (msg) => { if (host) { try { host.postMessage(msg, '*'); } catch { /* the host went away */ } } };
const counter = createCounter({ send });

const sky = document.getElementById('glaze');
const numberEl = document.getElementById('number');
const pickedEl = document.getElementById('picked');
const plus = document.getElementById('plus');
const plate = document.getElementById('plate');

const el = (name, attrs = {}) => {
  const e = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

let layout = null;        // { w, h, s, cx, cy, order }
const shown = [];         // the dots on screen, in tapping order

// ---- sizes ----
function sizes() {
  const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
  const small = Math.min(w, h);
  const s = Math.round(Math.max(44, Math.min(96, small / 6)));           // one block of the lattice
  const tile = Math.round(Math.max(112, Math.min(280, w * 0.6, (h - 32) * 0.56)));
  const button = Math.round(Math.max(60, tile * 0.36));
  return { w, h, s, tile, button };
}

// ---- the glaze, the lattice and the dots ----
function draw() {
  const { w, h, s, tile, button } = sizes();
  document.documentElement.style.setProperty('--tile', `${tile}px`);
  document.documentElement.style.setProperty('--button', `${button}px`);
  const cx = w / 2, cy = h / 2;
  sky.setAttribute('viewBox', `0 0 ${w} ${h}`);
  sky.replaceChildren();
  const defs = el('defs');
  // One block of the lattice, placed so a heart sits on the middle of the frame.
  const pat = el('pattern', { id: 'lattice', patternUnits: 'userSpaceOnUse', width: s, height: s, x: cx - s / 2, y: cy - s / 2 });
  const half = s / 2;
  pat.append(
    el('path', { d: `M${half} 0 L${s} ${half} L${half} ${s} L0 ${half} Z`, fill: 'none', class: 'line' }),
    el('circle', { cx: half, cy: half, r: s * 0.045, class: 'heart' }),
    el('circle', { cx: 0, cy: 0, r: s * 0.045, class: 'heart' }), el('circle', { cx: s, cy: 0, r: s * 0.045, class: 'heart' }),
    el('circle', { cx: 0, cy: s, r: s * 0.045, class: 'heart' }), el('circle', { cx: s, cy: s, r: s * 0.045, class: 'heart' }));
  // A small four-petal mark where the lines cross (the block's edge midpoints).
  for (const [x, y] of [[half, 0], [s, half], [half, s], [0, half]]) {
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      pat.append(el('circle', { cx: x + dx * s * 0.035, cy: y + dy * s * 0.035, r: s * 0.022, class: 'petal' }));
    }
  }
  defs.append(pat);
  sky.append(defs, el('rect', { x: 0, y: 0, width: w, height: h, class: 'ground' }), el('rect', { x: 0, y: 0, width: w, height: h, fill: 'url(#lattice)' }));
  const dots = el('g', { id: 'dots' });
  sky.append(dots);

  // Which hearts are free: inside the frame, and not behind the number's tile or the button (with a little room).
  const keep = [plate.getBoundingClientRect(), plus.getBoundingClientRect()];
  const r = s * 0.17;
  const blocked = (i, j) => {
    const x = cx + i * half, y = cy + j * half;
    if (x - r < s * 0.12 || y - r < s * 0.12 || x + r > w - s * 0.12 || y + r > h - s * 0.12) return true;
    return keep.some((b) => x + r + 6 > b.left && x - r - 6 < b.right && y + r + 6 > b.top && y - r - 6 < b.bottom);
  };
  const order = heartOrder(Math.ceil(w / half), Math.ceil(h / half), blocked);
  layout = { w, h, s, cx, cy, half, r, order, dots };
  shown.length = 0;
  for (let k = 0; k < Math.min(counter.count, order.length); k++) addDot(k, false);
  document.body.dataset.hearts = String(order.length);
}

function addDot(k, fresh) {
  const { cx, cy, half, r, order, dots } = layout;
  const p = order[k];
  if (!p) return;
  const g = el('g', { class: fresh ? 'dot new' : 'dot', 'data-i': p.i, 'data-j': p.j });
  g.append(el('circle', { cx: cx + p.i * half, cy: cy + p.j * half, r, class: 'fill' }),
    el('circle', { cx: cx + p.i * half - r * 0.3, cy: cy + p.j * half - r * 0.32, r: r * 0.28, class: 'shine' }));
  dots.append(g);
  shown.push(g);
}

// ---- the number ----
function showNumber() {
  const n = counter.count;
  const text = n.toLocaleString('en-US');
  numberEl.textContent = text;
  numberEl.dataset.len = String(Math.min(text.length, 13));
  pickedEl.hidden = !counter.picked;
  document.body.dataset.count = String(n);
  document.body.dataset.picked = counter.picked ? 'yes' : 'no';
  plus.setAttribute('aria-label', `Add one (now ${text})`);
}

function sync() {
  // dots for the count now (a restore can bring many at once; a fresh start none)
  if (!layout) return;
  while (shown.length > Math.min(counter.count, layout.order.length)) shown.pop().remove();
  while (shown.length < Math.min(counter.count, layout.order.length)) addDot(shown.length, false);
}

plus.addEventListener('click', () => {
  counter.tap();
  showNumber();
  if (layout && shown.length < Math.min(counter.count, layout.order.length)) addDot(shown.length, true);
});

// ---- the host ----
// Listen first, then say hello, so the host's reply is never missed (SS11). Only the frame's parent speaks for the
// host (in Robin's loader that's the tile's runtime, which passes the host's messages on).
window.addEventListener('message', (ev) => {
  if (!host || ev.source !== host) return;
  const what = counter.receive(ev.data);
  if (what === 'start') { showNumber(); sync(); }
});

let resizeTimer = 0;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(draw, 60); });

showNumber();
draw();
counter.begin();
