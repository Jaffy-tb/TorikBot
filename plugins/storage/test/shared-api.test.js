// Storage API for other plugins (globalThis.TorikBotShared.storage): stock counts,
// plain-item filter, Drop-Off choice and deliver() task queueing.
const { fakeCtx, corePath } = require('./helpers/host');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

test('shared storage API counts stock, filters plain items and queues deliveries', async () => {
  const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(':memory:');
  const shim = { prepare: s => d.prepare(s), exec: s => d.exec(s), pragma: s => d.exec('PRAGMA ' + s), transaction: fn => (...a) => { d.exec('BEGIN'); try { const v = fn(...a); d.exec('COMMIT'); return v; } catch (e) { d.exec('ROLLBACK'); throw e; } } };
  const original = Module._load;
  Module._load = function (request, parent, ...rest) { if (request === 'better-sqlite3') return function () { return shim; }; if (request === '../config/settings') return { dbPath: '/tmp/torikbot-shared-test/db', storageMinY: 0 }; return original.call(this, request, parent, ...rest); };
  try {
    const db = require(path.join(corePath, 'src/database/database'));
    const id = require.resolve('../src/host/database'); require.cache[id] = { id, filename: id, loaded: true, exports: db };
    require('../src/database/schema').migrate(db);
    const queued = [];
    fakeCtx.tasks.enqueue = (type, payload) => { const r = db.prepare("INSERT INTO tasks(type,payload,status) VALUES(?,?,'queued')").run(type, JSON.stringify(payload)); queued.push({ id: Number(r.lastInsertRowid), type, payload }); return { id: Number(r.lastInsertRowid) }; };
    const registry = require('../src/storage/chest-registry');
    const add = (name, x, role) => { const c = registry.addDiscovered({ name, x, y: 64, z: 0 }); registry.updateRole(c.id, role); registry.updateScan(c.id, 27); return c; };
    const a = add('Auto chest 1,64,0', 1, 'storage'), b = add('Auto chest 5,64,0', 5, 'storage'), drop = add('Auto chest 9,64,0', 9, 'dropoff'), to = add('Auto chest 12,64,0', 12, 'bringto');
    registry.recordDetectedName(drop.id, 'dumpchest');
    const ins = db.prepare('INSERT INTO chest_contents(chest_id,slot,fingerprint,item_name,display_name,item_json,count,observed_at) VALUES(?,?,?,?,?,?,?,?)');
    const row = (chest, slot, fp, count, extra = {}) => ins.run(chest, slot, fp, 'sand', 'Sand', JSON.stringify({ name: 'sand', fingerprint: fp, lore: [], enchants: [], ...extra }), count, new Date().toISOString());
    row(a.id, 0, 'f-plain', 64); row(a.id, 1, 'f-plain', 30); row(b.id, 0, 'f-named', 10, { customName: 'Magic sand' }); row(b.id, 1, 'f-lore', 5, { lore: ['click me'] }); row(drop.id, 0, 'f-plain', 7);
    const api = require('../src/plugin/shared').install();
    assert.equal(globalThis.TorikBotShared.storage, api);
    assert.equal(api.stock('sand'), 94, 'plain only, Storage chests only');
    assert.equal(api.stock('sand', { plain: false }), 109);
    assert.equal(api.totals('sand'), 116, 'Storage + Drop-Off, every variant');
    assert.equal(api.dropoffChest(null).id, drop.id);
    assert.equal(api.stock('sand', { chestIds: [a.id] }), 94, 'only the chosen chest');
    assert.equal(api.stock('sand', { chestIds: [b.id], plain: false }), 15);
    assert.equal(api.stock('sand', { chestIds: [drop.id] }), 7, 'a chosen chest can have any role');
    assert.deepEqual(api.bringToChests().map(c => c.id), [to.id]);
    assert.equal(api.plainItem({ name: 'sand', count: 1, type: 1 }), true);
    // deliver(): one task per variant, biggest first; refuses when short.
    assert.throws(() => api.deliver('sand', 500), /Not enough sand/);
    const r = api.deliver('sand', 40, { requester: 'crafting' });
    assert.equal(r.tasks.length, 1); assert.equal(queued[0].type, 'deliver'); assert.equal(queued[0].payload.fingerprint, 'f-plain'); assert.equal(queued[0].payload.quantity, 40); assert.equal(queued[0].payload.destinationChestId, to.id);
    // wait() resolves once the task finished.
    const done = r.wait();
    db.prepare("UPDATE tasks SET status='completed',result=? WHERE id=?").run(JSON.stringify({ deposited: 40 }), r.tasks[0]);
    fakeCtx.tasks.events = undefined;
    const res = await Promise.race([done, new Promise(res => setTimeout(() => res('timeout'), 7000))]);
    assert.deepEqual(res, { delivered: 40, failed: [] });
    // withdraw refuses any bot but the storage bot.
    await assert.rejects(() => api.withdraw({ entity: {} }, 'sand', 5), /storage bot/);
    // reportContents (another bot took items itself): the chest's index rows follow its window.
    const rep = api.reportContents(a.id, [{ name: 'sand', count: 20, slot: 0, type: 1 }], { by: 'crafting' });
    assert.deepEqual(rep.removed, { sand: 74 });
    assert.equal(api.stock('sand', { chestIds: [a.id] }), 20, 'index updated straight away');
    assert.throws(() => api.reportContents(99999, []), /not registered/);
    db.prepare("INSERT INTO settings(key,value) VALUES('transfer_hold',?)").run(JSON.stringify({ kind: 'sort_batch', source: a.id }));
    assert.equal(api.reportContents(a.id, []).rescan, true, 'a chest in an unresolved transfer is only marked for a rescan');
    // 1.29.12: a transfer that goes on right now is no reason: only while its clicks go into this very chest.
    const during = j => { db.prepare("UPDATE settings SET value=? WHERE key='transfer_hold'").run(JSON.stringify({ kind: 'sort_batch', source: a.id, destination: to.id, ...j })); return api.reportContents(a.id, [{ name: 'sand', count: 7, slot: 0, type: 1 }], { by: 'building' }); };
    assert.equal(during({ phase: 'pending', operation: 'pickup' }).rescan, true); assert.equal(during({ phase: 'unknown' }).rescan, true);
    assert.ok(!during({ phase: 'verified', operation: 'pickup' }).rescan); assert.equal(api.stock('sand', { chestIds: [a.id] }), 7); assert.ok(!during({ phase: 'pending', operation: 'deposit' }).rescan);
    db.prepare("DELETE FROM settings WHERE key='transfer_hold'").run();
  } finally { Module._load = original; d.close(); delete globalThis.TorikBotShared; }
});
