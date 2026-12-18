// State Counter's rules (tile/state-core.js): the save-state messages, what counts as good carried state, and the
// order the dots fill the lattice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { UP, DOWN, MAX_COUNT, MAX_ID, helloMessage, stateMessage, toData, readData, readDown, goodId, createCounter,
  heartOrder, compareHearts } from '../tile/state-core.js';

const start = (data) => ({ action: DOWN, payload: { type: 'start', data } });
const save = (id) => ({ action: DOWN, payload: { type: 'save', id } });
const talk = () => { const sent = []; return { sent, c: createCounter({ send: (m) => sent.push(m) }) }; };

test('the names and shapes of the messages (SS12)', () => {
  assert.equal(UP, 'tiles-protocol-up-state-payload');
  assert.equal(DOWN, 'tiles-protocol-down-state-payload');
  assert.deepEqual(helloMessage(), { action: UP, payload: { type: 'hello', version: 1 } });
  assert.deepEqual(stateMessage('a1', 4), { action: UP, payload: { type: 'state', id: 'a1', data: { v: 1, count: 4 } } });
  assert.deepEqual(toData(0), { v: 1, count: 0 });
  // plain JSON: it comes back the same through JSON
  const m = stateMessage(7, 12);
  assert.deepEqual(JSON.parse(JSON.stringify(m)), m);
});

test('good carried state', () => {
  assert.deepEqual(readData({ v: 1, count: 0 }), { ok: true, count: 0 });
  assert.deepEqual(readData({ v: 1, count: 42 }), { ok: true, count: 42 });
  assert.deepEqual(readData({ v: 1, count: MAX_COUNT }), { ok: true, count: MAX_COUNT });
  assert.deepEqual(readData({ v: 1, count: 3, extra: 'ignored' }), { ok: true, count: 3 });
  assert.deepEqual(readData(Object.assign(Object.create(null), { v: 1, count: 2 })), { ok: true, count: 2 });
});

test('anything else counts as zero (state is untrusted input)', () => {
  const bad = [null, undefined, 7, '7', true, [], [1, 2], { count: 7 }, { v: 2, count: 7 }, { v: '1', count: 7 },
    { v: 1 }, { v: 1, count: '7' }, { v: 1, count: -1 }, { v: 1, count: 2.5 }, { v: 1, count: NaN },
    { v: 1, count: Infinity }, { v: 1, count: MAX_COUNT + 1 }, { v: 1, count: 2 ** 60 }, { v: 1, count: null },
    { v: 1, count: [3] }, { v: 1, count: { n: 3 } }, new Date(), new Map([['count', 3]])];
  for (const b of bad) assert.deepEqual(readData(b), { ok: false, count: 0 }, `${JSON.stringify(b)}`);
});

test('host messages: only ours, well formed', () => {
  assert.deepEqual(readDown(start({ v: 1, count: 3 })), { type: 'start', data: { v: 1, count: 3 } });
  assert.deepEqual(readDown(start(null)), { type: 'start', data: null });
  assert.deepEqual(readDown({ action: DOWN, payload: { type: 'start' } }), { type: 'start', data: null });
  assert.deepEqual(readDown(save('x')), { type: 'save', id: 'x' });
  assert.deepEqual(readDown(save(12)), { type: 'save', id: 12 });
  for (const d of [null, 'start', [], { action: UP, payload: { type: 'start', data: null } },
    { action: 'tiles-protocol-down-data-payload', payload: { type: 'start', data: null } },
    { action: DOWN }, { action: DOWN, payload: 'start' }, { action: DOWN, payload: [] }, { action: DOWN, payload: { type: 'hello' } },
    save(''), save(null), save(1.5), save({}), save('x'.repeat(MAX_ID + 1))]) {
    assert.equal(readDown(d), null, JSON.stringify(d));
  }
  assert.ok(goodId('x'.repeat(MAX_ID)));
});

test('hello on begin; no host, no messages needed: a plain counter', () => {
  const { sent, c } = talk();
  c.begin();
  assert.deepEqual(sent, [helloMessage()]);
  assert.equal(c.count, 0);
  c.tap(); c.tap(); c.tap();
  assert.equal(c.count, 3);
  assert.equal(c.picked, false);
});

test('start with state: restored, and picked up (the line shows)', () => {
  const { c } = talk();
  c.begin();
  assert.equal(c.receive(start({ v: 1, count: 9 })), 'start');
  assert.equal(c.count, 9);
  assert.equal(c.picked, true);
  c.tap();
  assert.equal(c.count, 10);
  assert.equal(c.picked, true);
});

test('start with null: fresh, no line', () => {
  const { c } = talk();
  assert.equal(c.receive(start(null)), 'start');
  assert.equal(c.count, 0);
  assert.equal(c.picked, false);
});

test('start with bad state: zero, no line', () => {
  for (const data of [{ v: 1, count: '9' }, { v: 1, count: -4 }, [9], 'nine', { v: 9, count: 9 }]) {
    const { c } = talk();
    assert.equal(c.receive(start(data)), 'start');
    assert.equal(c.count, 0, JSON.stringify(data));
    assert.equal(c.picked, false);
  }
});

test('a start after a tap, or a second start, is ignored', () => {
  const a = talk();
  a.c.tap(); a.c.tap();
  assert.equal(a.c.receive(start({ v: 1, count: 50 })), 'late');
  assert.equal(a.c.count, 2);
  assert.equal(a.c.picked, false);
  const b = talk();
  b.c.receive(start({ v: 1, count: 5 }));
  assert.equal(b.c.receive(start({ v: 1, count: 80 })), 'late');
  assert.equal(b.c.receive(start(null)), 'late');
  assert.equal(b.c.count, 5);
});

test('save: answered at once with the same id and the count now', () => {
  const { sent, c } = talk();
  c.tap(); c.tap();
  assert.equal(c.receive(save('r1')), 'save');
  assert.deepEqual(sent.at(-1), stateMessage('r1', 2));
  c.tap();
  c.receive(save(44));
  assert.deepEqual(sent.at(-1), { action: UP, payload: { type: 'state', id: 44, data: { v: 1, count: 3 } } });
  // a bad request isn't answered
  const before = sent.length;
  assert.equal(c.receive(save({ evil: true })), null);
  assert.equal(sent.length, before);
});

test('save before any start still answers (the count so far)', () => {
  const { sent, c } = talk();
  c.receive(save('early'));
  assert.deepEqual(sent.at(-1), stateMessage('early', 0));
});

test('the count stops at its limit', () => {
  const { c } = talk();
  c.receive(start({ v: 1, count: MAX_COUNT }));
  c.tap();
  assert.equal(c.count, MAX_COUNT);
});

test('the dots: hearts only, nearest the middle first, clockwise from straight up, none blocked', () => {
  const order = heartOrder(4, 4);
  for (const p of order) assert.equal(((p.i + p.j) % 2 + 2) % 2, 0);
  assert.deepEqual(order[0], { i: 0, j: 0 });
  // the four at distance √2, clockwise from up-right
  assert.deepEqual(order.slice(1, 5), [{ i: 1, j: -1 }, { i: 1, j: 1 }, { i: -1, j: 1 }, { i: -1, j: -1 }]);
  // then the four at distance 2: up, right, down, left
  assert.deepEqual(order.slice(5, 9), [{ i: 0, j: -2 }, { i: 2, j: 0 }, { i: 0, j: 2 }, { i: -2, j: 0 }]);
  for (let k = 1; k < order.length; k++) assert.ok(compareHearts(order[k - 1], order[k]) < 0, `strictly ordered at ${k}`);
  const free = heartOrder(4, 4, (i, j) => Math.abs(i) <= 1 && Math.abs(j) <= 1);
  assert.deepEqual(free.slice(0, 4), [{ i: 0, j: -2 }, { i: 2, j: 0 }, { i: 0, j: 2 }, { i: -2, j: 0 }]);
  assert.equal(free.length, order.length - 5);
  // the same order every time
  assert.deepEqual(heartOrder(9, 7), heartOrder(9, 7));
});
