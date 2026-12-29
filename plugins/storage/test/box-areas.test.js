// Storage 1.28.4: areas the server keeps shulker boxes out of, fewer stops, sorting at once, selling.
const { fakeCtx } = require('./helpers/host');
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { DatabaseSync } = require('node:sqlite');
function stub(name, exports) { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; }
const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE chest_contents(chest_id INT,item_name TEXT,count INT)');
stub('../src/host/database', db);
const logs = []; stub('../src/host/logger', { log: (l, m) => logs.push(m) });
let chests = []; stub('../src/storage/chest-registry', { list: () => chests });
let bot = null; stub('../src/host/connection', { getBot: () => bot, getState: () => ({ status: 'online' }), id: () => 1, runAs: (id, fn) => fn() });
const areas = require('../src/storage/box-areas');
const placement = require('../src/storage/placement');
const watch = require('../src/storage/dropoff-watch');
const sell = require('../src/automation/sell');
const { stalling } = require('../../../core/test/support/stalling-server'), hands = require('../../../core/src/shared/hands'); hands.STEADY.ms = 60; hands.STEADY.maxMs = 1500; fakeCtx.lib.hands = hands;
const chest = (id, x, role = 'storage') => ({ id, x, y: 64, z: 0, role, enabled: 1, slot_count: 27, last_scanned_at: 'now', name: `chest ${id}` });
const row = (chest_id, slot, item_name, count = 1, fingerprint = item_name) => ({ chest_id, slot, item_name, count, fingerprint, d: { stackSize: /shulker_box$/.test(item_name) ? 1 : 64 } });
beforeEach(() => { areas.reset(); watch.reset(); logs.length = 0; sell._refused.clear(); db.exec('DELETE FROM settings;DELETE FROM chest_contents'); chests = []; });

test('after one refusal no chest of that chunk is tried for a shulker box; other items and other chunks still are', () => {
  // Chests 1 to 3 in one chunk, 4 in the next.
  const list = [chest(1, 1), chest(2, 3), chest(3, 5), chest(4, 20)];
  const rows = [row(1, 0, 'red_shulker_box'), row(2, 0, 'red_shulker_box'), row(4, 0, 'stone', 64)];
  const load = () => ({ chests: list, rows, homes: new Map(), layout: null });
  const box = { fingerprint: 'b', name: 'white_shulker_box', count: 1 }, at = { x: 0, y: 64, z: 0 };
  const r = placement.router({ load });
  assert.equal(r.next([box], at).chest.id, 1);
  areas.refused(list[0], { count: 2 });
  assert.equal(r.next([box], at).chest.id, 4, 'straight to the next chunk');
  assert.notEqual(r.next([{ fingerprint: 'r', name: 'repeater', count: 5 }], at), null);
  assert.equal(r.next([{ fingerprint: 'stone', name: 'stone', count: 5 }], { x: 20, y: 64, z: 0 }).chest.id, 4);
  assert.match(logs[0], /doesn't take more shulker boxes/);
  areas.refused(list[3], { count: 0 });
  assert.equal(r.next([box], at), null, 'nowhere left: the box goes back instead of round every chest');
  assert.equal(placement.boxRoom(load()), false);
});
test('a full area opens again once boxes were taken out, is remembered over a restart and lapses', () => {
  const c = chest(1, 1), list = [c], now = Date.now(), rows = n => Array.from({ length: n }, (_, i) => row(1, i, 'shulker_box'));
  areas.refused(c, { count: 3, now });
  const full = (n, t) => areas.checker({ chests: list, rows: rows(n) }, t)(c);
  assert.equal(full(2, now + 1000), true, 'closed for a moment whatever the index says');
  assert.equal(full(3, now + areas.HOLD_MS + 1), true);
  assert.equal(full(2, now + areas.HOLD_MS + 1), false, 'one box fewer');
  areas.reset(); assert.equal(full(3, now + areas.HOLD_MS + 1), true, 'saved');
  assert.equal(full(3, now + areas.FORGET_MS + 1), false);
  areas.accepted(c, { count: 3 }); assert.equal(full(3, now + areas.HOLD_MS + 1), true);
  areas.accepted(c, { count: 4 }); assert.equal(areas.checker({ chests: list, rows: rows(3) }), null, 'it took more than that');
  assert.notEqual(areas.areaOf({ x: -1, z: 0 }), areas.areaOf({ x: 0, z: 0 }));
});
test('items share a stop when that chest already holds them; nothing is spread to new chests', () => {
  const list = [chest(1, 0), chest(2, 10), chest(3, 20)];
  // Stone & building chests. stone is mostly in 1, andesite mostly in 2, tuff only in 3; chest 2 holds stone and andesite.
  const rows = [row(1, 0, 'stone', 640), row(2, 0, 'andesite', 640), row(2, 1, 'stone', 64), row(3, 0, 'tuff', 64)];
  const load = () => ({ chests: list, rows, homes: new Map(), layout: null });
  const items = [{ fingerprint: 'stone', name: 'stone', count: 5 }, { fingerprint: 'andesite', name: 'andesite', count: 5 }, { fingerprint: 'tuff', name: 'tuff', count: 5 }];
  const r = placement.router({ load }), seen = [];
  for (let k = 0; k < 5; k++) { const s = r.next(items, { x: 0, y: 64, z: 0 }); if (!s) break; seen.push([s.chest.id, [...s.fingerprints].sort()]); for (const f of s.fingerprints) items.find(i => i.fingerprint === f).count = 0; }
  assert.deepEqual(seen, [[2, ['andesite', 'stone']], [3, ['tuff']]]);
});
test('a chest without room for all of it is no shared stop', () => {
  const list = [chest(1, 0), chest(2, 10)];
  const rows = [row(1, 0, 'stone', 640), ...Array.from({ length: 27 }, (_, i) => row(2, i, i ? 'andesite' : 'stone', 60))];
  const r = placement.router({ load: () => ({ chests: list, rows, homes: new Map(), layout: null }) });
  const s = r.next([{ fingerprint: 'stone', name: 'stone', count: 50 }, { fingerprint: 'andesite', name: 'andesite', count: 5 }], { x: 10, y: 64, z: 0 });
  assert.deepEqual([s.chest.id, s.fingerprints], [2, ['andesite']]);
});
test('a Drop-Off chest closed by somebody else is noticed, our own closing is not', () => {
  chests = [chest(7, 5, 'dropoff'), chest(8, 6)];
  const lid = (x, open, now) => watch.onLid({ location: { x, y: 64, z: 0 }, byte1: 1, byte2: open }, now), t = Date.now();
  assert.equal(lid(5, 1, t), false, 'opened'); assert.equal(lid(6, 0, t), false, 'a Storage chest');
  watch.closedByUs(chests[0], t); assert.equal(lid(5, 0, t + 100), false);
  assert.equal(lid(5, 0, t + 5000), true); assert.deepEqual(watch.take(t + 5000), [7]); assert.deepEqual(watch.take(t + 5000), []);
  lid(5, 0, t + 9000); watch.closedByUs(chests[0], t + 9500); assert.deepEqual(watch.take(t + 9600), [], 'we looked inside since');
  const c = new EventEmitter(); watch.watch({ _client: c }); watch.watch({ _client: c }); assert.equal(c.listenerCount('block_action'), 1);
});
test('a sort is queued at once, never while one is already waiting', () => {
  chests = [chest(7, 5, 'dropoff'), chest(8, 6)];
  const queued = []; let active = [];
  db.exec('CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY,type TEXT,status TEXT,error TEXT,completed_at TEXT)');
  stub('../src/host/tasks', { ...fakeCtx.tasks, automationPaused: () => false, lanes: () => [{ botId: 1, primary: true, online: true, busy: true }], busy: () => true, blocker: () => null, active: types => active.filter(t => types == null || [].concat(types).includes(t.type)), enqueue: (type, p) => queued.push([type, p]) });
  delete require.cache[require.resolve('../src/plugin/tasks')];
  const tasks = require('../src/plugin/tasks'), hint = () => watch.onLid({ location: { x: 5, y: 64, z: 0 }, byte1: 1, byte2: 0 });
  hint(); active = [{ id: 1, type: 'sort_dropoffs', status: 'running' }]; tasks.tick(); assert.equal(queued.length, 0);
  active = []; tasks.tick(); assert.deepEqual(queued, [['sort_dropoffs', { chestIds: [7] }]]);
  tasks.tick(); assert.equal(queued.length, 1);
});

// ---- selling ----
function seller(items) {
  const b = new EventEmitter(), slots = Array(46).fill(null);
  items.forEach(([s, i]) => { slots[s] = i; });
  Object.assign(b, { quickBarSlot: 0, currentWindow: null, registry: {}, chats: [], entity: {},
    inventory: { slots, items: () => slots.map((x, i) => x && Object.assign(x, { slot: i })).filter(x => x && x.slot >= 9) },
    setQuickBarSlot(n) { b.quickBarSlot = n; },
    async clickWindow(s, hb, mode) { assert.equal(mode, 2); [slots[s], slots[36 + hb]] = [slots[36 + hb], slots[s]]; },
    chat(m) { b.chats.push([m, slots[36 + b.quickBarSlot]?.name]); const it = slots[36 + b.quickBarSlot]; slots[36 + b.quickBarSlot] = null; setImmediate(() => b.emit('messagestr', `Sold ${it.count} for $${(it.count * 0.5).toFixed(2)}`)); } });
  return b;
}
const it = (name, count, extra = {}) => ({ name, count, stackSize: 64, ...extra });
test('/sell hand: only the rule\'s plain items, never past the limit, food back in the hand, money counted', async () => {
  bot = seller([[36, it('bread', 9)], [10, it('tuff', 64)], [11, it('tuff', 64, { customName: 'Special', components: [{ type: 'custom_name', data: 'Special' }] })], [12, it('dirt', 64)], [37, it('tuff', 64)], [13, it('tuff', 64)]]);
  const r = await sell.sellStacks(bot, { name: 'tuff', label: 'Tuff', match: 'plain' }, { most: 128 });
  assert.equal(r.sold, 128); assert.equal(r.money, 64);
  assert.deepEqual(bot.chats, [['/sell hand', 'tuff'], ['/sell hand', 'tuff']]);
  assert.equal(bot.quickBarSlot, 0); assert.equal(bot.inventory.slots[36].name, 'bread');
  assert.ok(bot.inventory.items().some(i => i.customName === 'Special')); assert.ok(bot.inventory.items().some(i => i.name === 'dirt'));
  const s = sell.stats(); assert.deepEqual([s.total, s.money, s.items.Tuff.n], [128, 64, 128]);
});
test('/sell hand is not sent when something else ends up in the hand', async () => {
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]);
  bot.setQuickBarSlot = n => { bot.quickBarSlot = n; if (n === 1) bot.inventory.slots[37] = it('netherite_pickaxe', 1); };
  const r = await sell.sellStacks(bot, { name: 'tuff', label: 'Tuff' }, {});
  assert.equal(r.sold, 0); assert.match(r.refused, /hand changed/); assert.deepEqual(bot.chats, []);
});
// 1.29.2: a server may handle /sell hand before the slot change, and then it sells what was in the hand before.
test('1.29.2: the command waits until the hand has been still, also when something turned it meanwhile', async () => {
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]);
  let at = Date.now(), turns = 0; const set = n => { if (bot.quickBarSlot !== n) at = Date.now(); bot.quickBarSlot = n; bot.emit('heldItemChanged'); };
  bot.setQuickBarSlot = n => { set(n); if (n === 1 && turns++ < 2) setTimeout(() => set(0), 40); };
  const chat = bot.chat; let still = 0; bot.chat = m => { still = Date.now() - at; chat(m); };
  const r = await sell.sellStacks(bot, { name: 'tuff', label: 'Tuff' }, {});
  assert.equal(r.sold, 64); assert.ok(turns >= 3); assert.ok(still >= 55, `still for ${still} ms`); assert.deepEqual(bot.chats, [['/sell hand', 'tuff']]);
  assert.equal(bot.listenerCount('heldItemChanged') + bot.listenerCount('messagestr'), 0);
});
test('1.29.4: a server that stands still for 3 seconds sells the tuff, not the food; without an answer nothing is sold', async () => {
  const rule = { name: 'tuff', label: 'Tuff' };
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]); let server = stalling(bot); server.stall(3000);
  let r = await sell.sellStacks(bot, rule, {});
  assert.deepEqual(server.sold, ['tuff']); assert.equal(r.sold, 64); assert.equal(bot.inventory.slots[36].name, 'bread');
  // It stops just before the command: that runs later, with the hand the server has by then.
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]); server = stalling(bot, { late: true }); server.stallAtCommand(4600);
  r = await sell.sellStacks(bot, rule, {}); assert.deepEqual(server.sold, ['tuff']); assert.equal(r.sold, 64); assert.equal(sell.waiting(rule), false);
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]); server = stalling(bot); server.stall(3000); hands.STEADY.answerMs = 200;
  try { r = await sell.sellStacks(bot, rule, {}); } finally { hands.STEADY.answerMs = 15000; }
  assert.equal(r.sold, 0); assert.deepEqual(server.sold, []); assert.equal(sell.waiting(rule), false);
});
test('1.29.2: a hand that never stays still sells nothing and is not a refusal', async () => {
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]);
  bot.setQuickBarSlot = n => { bot.quickBarSlot = n; if (n === 1) setTimeout(() => { bot.quickBarSlot = 0; }, 20); };
  const rule = { name: 'tuff', label: 'Tuff' }, r = await sell.sellStacks(bot, rule, {});
  assert.equal(r.sold, 0); assert.deepEqual(bot.chats, []); assert.equal(sell.waiting(rule), false);
});
test('1.29.2: when the shop took something else it asks once more, and the item does not count as refused', async () => {
  const rule = { name: 'tuff', label: 'Tuff' };
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]); const chat = bot.chat; let n = 0;
  bot.chat = m => { if (n++) return chat(m); setImmediate(() => bot.emit('messagestr', 'shop | You sold 9x Bread for $4.')); };
  let r = await sell.sellStacks(bot, rule, {}); assert.equal(r.sold, 64); assert.equal(n, 2);
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]); n = 0;
  bot.chat = () => { n++; setImmediate(() => bot.emit('messagestr', 'shop | you have to hold an item in your hand in order to sell it.')); };
  r = await sell.sellStacks(bot, rule, {}); assert.equal(r.sold, 0); assert.equal(n, 2); assert.equal(sell.waiting(rule), false);
});
test('an item the server does not buy waits; the reply is only read as money when it names an amount', async () => {
  bot = seller([[36, it('bread', 9)], [37, it('tuff', 64)]]); bot.chat = () => { setImmediate(() => bot.emit('messagestr', 'You cannot sell that item')); };
  const rule = { name: 'tuff', label: 'Tuff' }, r = await sell.sellStacks(bot, rule, {});
  assert.equal(r.sold, 0); assert.equal(sell.waiting(rule), true);
  assert.equal(sell.money('Sold 64 x Tuff for $1,234.50'), 1234.5); assert.equal(sell.money('+$1.2k'), 1200); assert.equal(sell.money('You sold 64 tuff'), null);
});
test('only plain rules can be sold, and a sell rule waits for a whole stack over its limit', () => {
  stub('../src/storage/inventory-index', { snapshot: () => ({ all: [], loose: [], boxed: [] }), generation: () => 1, changed() {} });
  const c = require('../src/automation/compact');
  assert.throws(() => c.setTrashConfig({ rules: [{ match: 'group', group: 'name:x|y', keep: 0, sell: true }] }), /only plain/);
  const t = c.setTrashConfig({ rules: [{ match: 'plain', name: 'tuff', keep: 1728, sell: true }, { match: 'plain', name: 'dirt', keep: 5 }], sellCommand: '/sell hand' });
  assert.deepEqual(t.rules.map(r => r.sell), [true, undefined]);
  assert.equal(c.overLimit({ rule: t.rules[0], excess: 63 }), false); assert.equal(c.overLimit({ rule: t.rules[0], excess: 64 }), true); assert.equal(c.overLimit({ rule: t.rules[1], excess: 1 }), true);
  assert.throws(() => c.setTrashConfig({ sellCommand: 'sell' }), /start with/);
});
test('a whole sell run: loose stacks first, then one box at a time, and it stops at the limit', async () => {
  const d = { name: 'tuff', fingerprint: 'tuff', stackSize: 64 }, T64 = 64, chestRow = chest(1, 1); chests = [chestRow];
  let loose = [], boxed = [], takes = 0, opened = 0, stored = 0;
  stub('../src/storage/inventory-index', { snapshot: () => ({ all: loose, loose, boxed }), generation: () => Math.random(), changed() {} });
  const put = n => { let s = 9; while (n > 0) { while (bot.inventory.slots[s] || s === 36) s++; bot.inventory.slots[s] = it('tuff', Math.min(T64, n)); n -= T64; } };
  stub('../src/plugin/shared', { take: async (b, match, n) => { takes++; assert.ok(match(it('tuff', 1))); assert.ok(!match(it('dirt', 1))); let left = n; loose = loose.filter(r => { if (left >= r.count) { left -= r.count; return false; } return true; }); put(n - left); return { taken: n - left }; }, plainItem: () => true });
  stub('../src/automation/self-sort', { sortOwnInventory: async () => { stored++; return { moved: 0, remaining: 0 }; } });
  stub('../src/automation/shulker-unpack', { freeSlots: b => 35 - b.inventory.items().filter(i => i.slot !== 36).length, holdFood: async () => {}, enabled: () => false });
  delete require.cache[require.resolve('../src/automation/compact')];
  const c = require('../src/automation/compact'), looseRow = slot => ({ chest_id: 1, slot, name: 'tuff', count: 64, d });
  const box = slot => Array.from({ length: 27 }, (_, k) => ({ chest_id: 1, slot, count: 64, d, boxFingerprint: 'B', groupKey: 'g', inner: k }));
  c.setTrashConfig({ enabled: true, rules: [{ match: 'plain', name: 'tuff', label: 'Tuff', keep: 1728, sell: true }] });
  bot = seller([[36, it('bread', 9)]]); loose = [looseRow(0), looseRow(1), looseRow(2)]; boxed = box(5);
  const r = await c.runSell(bot);
  assert.equal(r.sold, 192); assert.equal(r.earned, 96); assert.equal(takes, 1); assert.equal(bot.chats.length, 3);
  assert.equal(loose.length + boxed.length, 27, 'one full box stays'); assert.equal(stored, 1);
  assert.equal((await c.runSell(bot)).sold, 0, 'at the limit nothing more is sold');
});
