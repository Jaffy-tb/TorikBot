// 1.29.18: scans don't hold up the sorting. Live (2026-12-31) a crew built 660 chests in ten minutes; its storage
// queued nine full scans for them, and what the crew put into the Drop-Off chests stayed uncounted behind those.
const { fakeCtx, corePath } = require('./helpers/host');
const { test, beforeEach } = require('node:test'); const assert = require('node:assert/strict'); const path = require('node:path'); const { DatabaseSync } = require('node:sqlite');
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const db = new DatabaseSync(':memory:');
db.transaction = fn => (...a) => { db.exec('BEGIN'); try { const r = fn(...a); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT,status TEXT,payload TEXT,result TEXT,error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,started_at TEXT,completed_at TEXT,progress TEXT,bot_id INTEGER,pin INTEGER);
 CREATE TABLE chests(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,x INTEGER,y INTEGER,z INTEGER,role TEXT DEFAULT 'storage',enabled INTEGER DEFAULT 1,role_manual INTEGER DEFAULT 0,block_type TEXT,last_scanned_at TEXT,UNIQUE(x,y,z));
 CREATE TABLE chest_contents(chest_id INTEGER,count INTEGER);`);
const spot = (x, y, z) => ({ x, y, z, floored() { return this; } }), bot = { entity: { position: spot(0, 64, 0) }, pathfinder: { goal: null }, inventory: {} }, state = () => ({ status: 'online' });
const queue = require(path.join(corePath, 'src/tasks/queue')).createQueue({ db, log() {}, bots: () => ({ storageBotId: () => 1, storageBotIds: () => [1], get: () => ({ getBot: () => bot, getState: state }) }) });
let ran = [], onScan = () => {}, shutOnes = new Set(), pace = 0;
stub('../src/host/database', db); stub('../src/host/logger', { log() {} }); stub('../src/host/tasks', queue);
stub('../src/host/connection', { getBot: () => bot, getState: state, id: () => 1 }); stub('../src/host/navigation', { ready: async () => {} });
stub('../src/bot/go-home', { ensureHome: async () => {}, intoRoom: async () => {}, reached() {} }); stub('../src/automation/food', { checkpoint: async () => {}, idle: async () => {}, getStatus: () => ({}) });
// The bag, and a transfer a failed sort left open: tries = how often cleaning it up fails first.
let bag = 0, keeps = 0, stuck = null; const holdOf = () => stuck && { value: JSON.stringify(stuck) };
stub('../src/storage/holds', { get: holdOf, all: () => [], ownerId: () => 1 });
stub('../src/automation/self-sort', { hasCargo: () => bag > 0, sortOwnInventory: async () => { if (bag) ran.push('unload'); if (bag === 99) throw Error('no room'); bag = 0; return { remaining: 0 }; } });
stub('../src/automation/sort-recovery', { leftover: () => !!stuck && !stuck.restarted && stuck.attempted, markLeftover() { stuck.restarted = true; }, markAttempted() { stuck.attempted = true; }, restartHold: () => !!stuck?.restarted, canAutoRecover: () => !!stuck && !stuck.never && (stuck.restarted || !stuck.attempted),
  recoverAndUnload: async () => { ran.push(stuck.restarted ? 'lenient' : 'strict'); if (stuck.tries-- > 0) { stuck.attempted = true; throw Error('could not verify'); } stuck = null; bag = 0; return { moved: 1 }; } });
stub('../src/requests/delivery-manager', { deliver: async () => ({}) }); stub('../src/config/speed', { profile: () => ({ scanDelayMs: 0 }) });
stub('../src/automation/sorting-engine', { sortDropoff: async () => ({}), sortAllDropoffs: async () => { ran.push('sort'); bag = keeps; return {}; }, monitorDropoffs: async () => { ran.push('check'); return { nonempty: [] }; } });
stub('../src/storage/inventory-index', { replaceChestContents() {} });
stub('../src/storage/chest-registry', { list: () => db.prepare('SELECT * FROM chests').all(), recordDetectedName: id => db.prepare('SELECT * FROM chests WHERE id=?').get(id), updateScan: id => db.prepare("UPDATE chests SET last_scanned_at='now' WHERE id=?").run(id), addDiscovered: p => db.prepare('SELECT * FROM chests WHERE x=?').get(p.x) });
let clock = 0; const realNow = Date.now; Date.now = () => realNow() + clock;
stub('../src/bot/chest-interaction', { scanChest: async (b, c) => { clock += pace; ran.push(c.id); bot.entity.position = spot(c.x, c.y, c.z); await onScan(c); if (shutOnes.has(c.id)) throw Error('did not open'); return { items: [], slotCount: 27 }; }, discoverContainers: async (b, { onFound }) => { const l = db.prepare('SELECT * FROM chests').all(); await onFound(l); return { containers: l, skippedWaypoints: 0, waypointsTotal: 1 }; } });
const plugin = require('../src/plugin/tasks'), shut = require('../src/storage/shut-chests'), own = require('../src/plugin/own-storages'); plugin.registerTasks();
const idle = async () => { for (let i = 0; i < 2000; i++) { if (!queue.anyBusy() && !queue.active().length) return; await new Promise(r => setTimeout(r, 2)); } throw Error('still busy: ' + JSON.stringify(queue.active())); };
const add = (n, from = 1, seen = null) => { for (let i = 0; i < n; i++) db.prepare('INSERT INTO chests(name,x,y,z,last_scanned_at) VALUES(?,?,64,0,?)').run(`chest ${from + i}`, from + i, seen); };
const row = id => db.prepare('SELECT * FROM tasks WHERE id=?').get(id), of = type => db.prepare('SELECT * FROM tasks WHERE type=? ORDER BY id').all(type), result = t => JSON.parse(row(t.id).result);
beforeEach(() => { db.exec("DELETE FROM tasks; DELETE FROM chests; DELETE FROM settings; DELETE FROM sqlite_sequence"); ran = []; bag = 0; keeps = 0; stuck = null; bot.currentWindow = null; onScan = () => {}; shutOnes = new Set(); pace = 0; shut._shut.clear(); bot.entity.position = spot(0, 64, 0); });

test('a scan of the new chests reads only those, the nearest first', async () => {
  add(3, 1, 'before'); add(3, 10); bot.entity.position = spot(20, 64, 0);
  const t = queue.enqueue('scan_all', { onlyNew: true }); await idle(); assert.deepEqual(ran, [6, 5, 4]); assert.equal(result(t).scanned, 3); assert.equal(result(t).complete, true);
  ran = []; const u = queue.enqueue('scan_all', { onlyNew: true }); await idle(); assert.deepEqual(ran, []); assert.equal(row(u.id).status, 'completed'); assert.match(result(u).message, /No new chests/);
});
test('chests that are built while it runs are read by the same scan', async () => {
  add(2); onScan = c => { if (c.id === 2) add(2, 3); }; queue.enqueue('scan_all', { onlyNew: true }); await idle(); assert.deepEqual(ran, [1, 2, 3, 4]);
});
test('a waiting sort goes before the rest of a running scan, and every chest is read once', async () => {
  add(8); pace = 6000; shutOnes.add(2); onScan = c => { if (c.id === 3) queue.enqueue('sort_dropoffs', {}); if (c.id === 6) queue.enqueue('sort_dropoffs', {}); };
  queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, [1, 2, 3, 'sort', 4, 5, 6, 'sort', 7, 8]);
  const [a, b, c] = of('scan_all'); assert.equal(of('scan_all').length, 3); assert.equal(result(a).paused, true); assert.equal(result(b).paused, true); assert.equal(result(c).scanned, 7); assert.equal(result(c).failed, 1); assert.match(result(c).message, /7 scanned, 1 failed: chest 2 \(#2\)/);
  assert.deepEqual(JSON.parse(c.progress).total, 8);
});
test('it gets something done before it stops, and a plain look at the Drop-Off waits two minutes', async () => {
  add(4); pace = 4000; onScan = c => { if (c.id === 1) queue.enqueue('sort_dropoffs', {}); }; queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, [1, 2, 3, 'sort', 4]);
  ran = []; pace = 50000; onScan = c => { if (c.id === 4) queue.enqueue('monitor_dropoffs', {}); }; queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, [4, 3, 2, 'check', 1]);
});
test('Discover & Scan lets the sort go first as well', async () => {
  add(5); pace = 11000; onScan = c => { if (c.id === 2) queue.enqueue('sort_dropoffs', {}); }; const t = queue.enqueue('discover_scan', { radius: 16 }); await idle();
  assert.deepEqual(ran, [1, 2, 'sort', 3, 4, 5]); assert.equal(result(t).paused, true); assert.equal(result(of('scan_all')[0]).scanned, 5);
});
test('scans left over from before are dropped when one that covers them starts; the button still works beside a scan of new chests', async () => {
  add(2); queue.pauseAutomation(); let open; const gate = new Promise(r => { open = r; }); onScan = () => gate;
  for (let i = 0; i < 9; i++) queue.enqueue('scan_all', {}); await new Promise(r => setTimeout(r, 20)); assert.ok(plugin.fullScan()); open(); await idle();
  assert.deepEqual(ran, [1, 2]); assert.deepEqual(of('scan_all').map(t => t.status), ['completed', ...Array(8).fill('cancelled')]);
  const t = db.prepare("INSERT INTO tasks(type,payload,status) VALUES('scan_all','{\"onlyNew\":true}','running')").run().lastInsertRowid; assert.equal(plugin.fullScan(), undefined); db.prepare('DELETE FROM tasks WHERE id=?').run(t);
});
test('a scan starts with an empty bag, also when it goes on after a sort', async () => {
  add(4, 1, 'before'); bag = 5; keeps = 3; pace = 11000; onScan = c => { if (c.id === 2) queue.enqueue('sort_dropoffs', {}); };   // the sort can't put everything away
  queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, ['unload', 1, 2, 'sort', 'unload', 3, 4]);
  ran = []; onScan = () => {}; queue.enqueue('discover_scan', { radius: 16 }); await idle(); assert.equal(ran.includes('unload'), false, 'nothing in the bag');
  bag = 5; ran = []; queue.enqueue('discover_scan', { radius: 16 }); await idle(); assert.equal(ran[0], 'unload');
});
test('a transfer a failed sort left open is cleaned up before the scan', async () => {
  add(2, 1, 'before'); bag = 5; stuck = { tries: 0, attempted: true }; queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, ['lenient', 1, 2]); assert.equal(stuck, null);
  ran = []; bag = 5; stuck = { tries: 1 }; queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, ['strict', 'lenient', 2, 1]); assert.equal(bag, 0);
});
test("what can't be put away doesn't stop the scan, and without scanned chests nothing is tried", async () => {
  add(2, 1, 'before'); bag = 99; const a = queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, ['unload', 1, 2]); assert.equal(row(a.id).status, 'completed');
  ran = []; bag = 5; stuck = { tries: 9, never: true, restarted: true }; queue.enqueue('scan_all', {}); await idle(); assert.deepEqual(ran, [2, 1]); assert.ok(stuck, 'left for later'); stuck = null;
  db.exec('DELETE FROM chests'); add(2, 1); ran = []; bag = 5; queue.enqueue('scan_all', { onlyNew: true }); await idle(); assert.deepEqual(ran.filter(x => x === 'unload'), []);
});
test("a base's own storage queues one scan of the new chests, however often some more stand", async () => {
  const standing = [], room = { build: 7, type: 'storage', ready: true, done: false, box: { x1: 0, y1: 0, z1: 0, x2: 99, y2: 9, z2: 9 }, door: { x: 0, y: 1, z: 1 }, chests: Array.from({ length: 60 }, (_, i) => ({ x: i, y: 1, z: 1, name: 'barrel' })), standing };
  const asked = [], waiting = []; const st = { db, rec: { name: 'Base' }, view: { storageBotId: () => 1 }, queue: { active: () => waiting, anyBusy: () => true, enqueue: (type, payload) => { asked.push([type, payload]); waiting.push({ type, status: 'queued' }); } } };
  const crew = () => ({ name: 'Base', alone: true, bots: [1] }), storages = { forBuild: () => 1, get: () => st, idOf: () => 1, isStorageBot: () => false, join() {}, list: () => [{ id: 1, storageBotId: 1, ready: true, members: [1] }] };
  const o = own.create({ storages, bots: { live: () => bot, ids: () => [1], notify() {}, nameOf: () => 'Bot' }, shared: () => ({ building: { crew, rooms: () => [{ ...room, standing: room.chests.slice(0, standing.length) }] } }) });
  const grow = async n => { standing.length = n; await o.run(true); };
  await grow(12); assert.deepEqual(asked, [['scan_all', { onlyNew: true }]]);
  for (const n of [30, 45, 59]) await grow(n); assert.ok(db.prepare('SELECT COUNT(*) AS n FROM chests').get().n > 12, 'more were entered'); assert.equal(asked.length, 1);
  waiting[0].status = 'running'; room.done = true; await o.run(true); assert.equal(asked.length, 2, 'the last ones: one more behind the running scan');
});
