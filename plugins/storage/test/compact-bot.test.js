// Storage 1.22.0: the bot steps of compacting and trash on a simulated bot (no server).
require('./helpers/host');
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
function stub(name, exports) { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; }
const store = new Map();
stub('../src/host/database', { prepare: sql => ({ get: k => (/settings/.test(sql) && store.has(k) ? { value: store.get(k) } : undefined), run: (k, v) => { if (/settings/.test(sql)) store.set(k, v); }, all: () => [] }), transaction: fn => fn });
const logs = []; stub('../src/host/logger', { log: (l, m) => logs.push(`${l}: ${m}`) });
let bot; stub('../src/host/connection', { getBot: () => bot, getState: () => ({ status: 'online' }) });
const fp = i => i && `${i.name}${i.tag ? ':' + i.tag : ''}${i.full ? ':full' : ''}`;
// Window = container slots + bot inventory (36 slots), shift-click moves whole stacks across.
function makeWindow(size, contents = []) {
  const w = { slots: [], inventoryStart: size, inventoryEnd: size + 36, selectedItem: null };
  contents.forEach((it, i) => { if (it) w.slots[i] = { ...it, slot: i }; });
  for (let s = 9; s < 45; s++) { const it = bot.inventory.slots[s]; if (it) w.slots[s - 9 + size] = { ...it, slot: s - 9 + size }; }
  w.containerItems = () => w.slots.slice(0, size).filter(Boolean);
  w.commit = () => { for (let s = 9; s < 45; s++) { const it = w.slots[s - 9 + size]; bot.inventory.slots[s] = it ? { ...it, slot: s } : null; } };
  return w;
}
const shiftToContainer = (w, s) => { const free = Array.from({ length: w.inventoryStart }, (_, i) => i).find(i => !w.slots[i]); if (free == null) return; w.slots[free] = { ...w.slots[s], slot: free }; w.slots[s] = null; };
stub('../src/storage/transfer', {
  fp, playerSlots: w => Array.from({ length: 36 }, (_, i) => w.inventoryStart + i),
  totals: w => { const t = new Map(); for (const i of w.slots) if (i) t.set(i.name, (t.get(i.name) || 0) + i.count); return t; },
  shiftMany: async (b, w, slots) => { for (const s of slots) shiftToContainer(w, s); w.commit(); if (w.onShift) w.onShift(); },
  canCloseWindow: (b, w) => b.currentWindow === w, closeWindow: async (b, w) => { b.currentWindow = null; if (w.onClose) w.onClose(); }
});
let boxWindow = null, trashWindow = null;
stub('../src/bot/chest-access', { open: async (b, chest) => { const w = chest.role === 'unpack' ? boxWindow = makeWindow(27) : trashWindow = makeWindow(27); b.currentWindow = w; return w; } });
const events = [];
stub('../src/automation/shulker-unpack', {
  freeSlots: b => { let n = 0; for (let s = 9; s < 45; s++) if (s !== 36 && !b.inventory.slots[s]) n++; return n; },
  holdFood: async () => {}, resume: async () => 0,
  place: async (b, item) => { events.push('place'); const s = b.inventory.slots.findIndex(x => x && fp(x) === fp(item)); b.inventory.slots[s] = null; return { x: 1, y: 2, z: 3 }; },
  breakAndCollect: async (b, p, name, report, { filled }) => { events.push(filled ? 'collect-packed' : 'collect-empty'); const s = [...Array(36).keys()].map(i => i + 9).find(i => i !== 36 && !b.inventory.slots[i]); b.inventory.slots[s] = { name, count: 1, full: filled, packed: filled ? boxWindow.containerItems() : [] }; }
});
const takes = [];
stub('../src/plugin/shared', {
  plainItem: i => !i.tag,
  take: async (b, match, count, opts) => {
    takes.push({ what: opts.what, count });
    // Supply: one empty white box and plenty of loose items.
    const supply = [{ name: 'white_shulker_box', count: 1 }, ...Array.from({ length: 40 }, () => ({ name: 'firework_rocket', count: 64 })), ...Array.from({ length: 5 }, () => ({ name: 'stone', count: 64 }))];
    let got = 0;
    for (const it of supply) { if (got >= count || !match(it)) continue; const n = Math.min(it.count, count - got); const s = [...Array(36).keys()].map(i => i + 9).find(i => i !== 36 && !b.inventory.slots[i]); if (s == null) break; b.inventory.slots[s] = { ...it, count: n, slot: s }; got += n; }
    return { taken: got, short: count - got, chests: [] };
  }
});
stub('../src/storage/shulker-boxes', { isShulker: i => /shulker_box$/.test(i?.name || ''), empty: i => /shulker_box$/.test(i?.name || '') && !i.full, groupKey: d => `fp:${d.fingerprint}`, groupLabel: (k, d) => d?.name, filled: i => !!i?.full });
stub('../src/storage/item-identity', { describeItem: i => ({ fingerprint: fp(i), name: i.name, stackSize: 64 }), plainDesc: () => true });
const compact = require('../src/automation/compact');

beforeEach(() => {
  store.clear(); logs.length = 0; events.length = 0; takes.length = 0;
  const slots = Array(46).fill(null); slots[36] = { name: 'bread', count: 10, slot: 36 };
  bot = Object.assign(new EventEmitter(), { entity: { position: { x: 0, y: 0, z: 0 } }, quickBarSlot: 0, currentWindow: null, registry: {}, inventory: { slots, selectedItem: null, items: () => slots.filter(Boolean) }, chats: [] });
  bot.chat = msg => { bot.chats.push(msg); setTimeout(() => { const w = makeWindow(54); w.onClose = () => { trashWindow = w; }; bot.currentWindow = w; bot.emit('windowOpen', w); }, 5); };
});

test('packs 27 stacks of one item into an empty box and picks the packed box up', async () => {
  const r = await compact.packGroup(bot, { key: 'fp:firework_rocket', name: 'firework_rocket', label: 'Firework Rocket', stackSize: 64 });
  assert.equal(r.packed, 27 * 64);
  assert.deepEqual(takes.map(t => t.count), [1, 27 * 64], 'one empty box, then exactly 27 stacks');
  assert.deepEqual(events, ['place', 'collect-packed']);
  assert.equal(boxWindow.containerItems().length, 27);
  assert.ok(boxWindow.containerItems().every(i => i.name === 'firework_rocket'), 'only that item went in');
  assert.equal(bot.inventory.slots[36].name, 'bread', 'hand food never moves');
  assert.ok(bot.inventory.items().some(i => i.full), 'the packed box is back in the inventory');
});

test('/trash: types the command, shift-clicks only the matching items, never the hand food', async () => {
  // The bot carries 3 stacks of stone and 1 of dirt.
  for (const [s, name] of [[9, 'stone'], [10, 'stone'], [11, 'dirt'], [12, 'stone']]) bot.inventory.slots[s] = { name, count: 64, slot: s };
  bot.inventory.slots[36] = { name: 'stone', count: 5, slot: 36 };   // even stone in the hand stays
  const n = await compact.dispose(bot, i => i.name === 'stone', { method: 'command', command: '/trash' });
  assert.equal(n, 3 * 64);
  assert.deepEqual(bot.chats, ['/trash']);
  assert.equal(trashWindow.containerItems().length, 3);
  assert.ok(bot.inventory.items().some(i => i.name === 'dirt'));
  assert.equal(bot.inventory.slots[36].count, 5);
});

test('/trash that never opens a window fails with a clear message', async () => {
  bot.inventory.slots[9] = { name: 'stone', count: 64, slot: 9 };
  bot.chat = msg => bot.chats.push(msg);
  const t0 = Date.now();
  await assert.rejects(() => compact.dispose(bot, i => i.name === 'stone', { method: 'command', command: '/trash' }), /didn't open a window/);
  assert.ok(Date.now() - t0 >= 9000);
});


test('keeps a lifetime count of trashed items', () => {
  compact.recordTrashed('Stone', 640); compact.recordTrashed('Stone', 64); compact.recordTrashed('Dirt', 5); compact.recordTrashed('Dirt', 0);
  const s = compact.trashStats();
  assert.equal(s.total, 709); assert.deepEqual(s.items, { Stone: 704, Dirt: 5 }); assert.ok(s.since);
  assert.deepEqual(s.recent.map(r => [r.label, r.n]), [['Dirt', 5], ['Stone', 64], ['Stone', 640]], 'newest first');
});


// 1.26.9: a full Trash chest (or /trash window).
function trashCommand(contents) {
  bot.chat = msg => { bot.chats.push(msg); setTimeout(() => {
    const w = makeWindow(54, contents);
    w.onClose = () => { for (let i = 0; i < 54; i++) contents[i] = w.slots[i] ? { name: w.slots[i].name, count: w.slots[i].count } : null; };
    bot.currentWindow = w; bot.emit('windowOpen', w);
  }, 5); };
}
const cmd = { method: 'command', command: '/trash' };
test('a full /trash window with nothing taken is a TrashFull error (same message as before)', async () => {
  bot.inventory.slots[9] = { name: 'stone', count: 64, slot: 9 };
  trashCommand(Array.from({ length: 54 }, () => ({ name: 'dirt', count: 64 })));
  await assert.rejects(() => compact.dispose(bot, i => i.name === 'stone', cmd), e => e.name === 'TrashFull' && /\/trash window is full/.test(e.message));
  assert.equal(bot.inventory.slots[9].count, 64, 'the stone is still carried');
  assert.equal(bot.currentWindow, null, 'the window was closed');
});
test('a window that fills up part way: returns what went in and says it is full', async () => {
  for (const s of [9, 10, 11, 12]) bot.inventory.slots[s] = { name: 'stone', count: 64, slot: s };
  trashCommand([...Array.from({ length: 52 }, () => ({ name: 'dirt', count: 64 })), null, null]);
  const state = {};
  const n = await compact.dispose(bot, i => i.name === 'stone', cmd, () => {}, state);
  assert.equal(n, 128); assert.equal(state.full, true);
  assert.equal(bot.inventory.items().filter(i => i.name === 'stone').length, 2, 'two stacks still carried, to go back to storage');
});
test('after a full chest, trash waits 5 minutes and is not counted as work meanwhile', async () => {
  store.set('storage_trash', JSON.stringify({ enabled: true, method: 'command', command: '/trash', rules: [{ match: 'name', name: 'stone', keep: 0 }] }));
  assert.equal(compact.trashWaiting(), false);
  compact.noteTrashFull();
  assert.equal(compact.trashWaiting(), true);
  const r = await compact.runTrash(bot);
  assert.equal(r.trashed, 0); assert.match(r.waiting, /next try in 5 min/);
  assert.equal(bot.chats.length, 0, 'no trip while it waits');
});
