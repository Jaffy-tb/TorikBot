// storage 1.26.14: the chest list is kept until a chest changes (chest-registry list()).
// Runs on its own temp database file; nothing here touches the live database.
const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'torik-list-cache-')); const file = path.join(dir, 'storage.db');
process.env.DB_PATH = path.join(dir, 'never-used.db');
const { corePath } = require('./helpers/host');
const { test, after } = require('node:test'); const assert = require('node:assert/strict'); const Module = require('module');
const { DatabaseSync } = require('node:sqlite');

const d = new DatabaseSync(file);
let listReads = 0;
// Like the other tests' shim, plus db.function and the transaction flag that keeping needs.
const shim = {
  function: (...a) => d.function(...a),
  get isTransaction() { return d.isTransaction; },
  prepare: s => {
    const st = d.prepare(s);
    if (/FROM chests ORDER BY role/.test(s)) { const all = st.all.bind(st); st.all = (...a) => { listReads++; return all(...a); }; }
    return st;
  },
  exec: s => d.exec(s), pragma: s => d.exec('PRAGMA ' + s),
  transaction: fn => (...a) => { d.exec('BEGIN'); try { const v = fn(...a); d.exec('COMMIT'); return v; } catch (e) { d.exec('ROLLBACK'); throw e; } }
};
const original = Module._load;
Module._load = function (request, parent, ...rest) {
  if (request === 'better-sqlite3') return function () { return shim; };
  if (request === '../config/settings') return { dbPath: file, storageMinY: 0 };
  if (request === '../host/connection') return { getBot: () => null };
  return original.call(this, request, parent, ...rest);
};
const db = require(path.join(corePath, 'src/database/database'));
const dbId = require.resolve('../src/host/database'); require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: db };
require('../src/database/schema').migrate(db);
const registry = require('../src/storage/chest-registry');
after(() => { Module._load = original; try { d.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

// What list() returned before 1.26.14, read straight from the table every time.
const oldList = () => d.prepare('SELECT * FROM chests ORDER BY role,COALESCE(detected_name,name)').all().map(c => {
  const k = registry.kindOf(c), off = c.role === 'storage' && !!k && registry.containerTypes()[k] === false;
  return { ...c, kind: k, kindDisabled: off, excluded: c.y < 0, enabled: c.y >= 0 && !off ? c.enabled : 0 };
});
const idOf = name => d.prepare('SELECT id FROM chests WHERE name=?').get(name).id;

test('the list is read once and kept until a chest changes; each caller gets its own array', () => {
  registry.add({ name: 'A', x: 1, y: 64, z: 1 });
  registry.addDiscovered({ name: 'Auto chest B', x: 2, y: 64, z: 1 });
  registry.add({ name: 'Drop', x: 3, y: 64, z: 1, role: 'dropoff' });
  const before = listReads;
  const a = registry.list(), b = registry.list(), c = registry.list();
  assert.equal(listReads - before, 1, 'one table read for three lists');
  assert.deepStrictEqual(a, oldList());
  assert.notStrictEqual(a, b, 'each caller gets its own array');
  assert.strictEqual(a[0], b[0], 'the chest objects are shared');
  a.push({ id: -1 }); b.sort((x, y) => y.id - x.id); c.length = 0;
  assert.deepStrictEqual(registry.list(), oldList(), 'changing your own array leaves the kept list alone');
  assert.ok(registry._listStats().watching);
  assert.ok(registry._listStats().hits >= 2);
});

test('every way a chest changes is seen at once, including writes from other files and the kind switches', () => {
  registry.add({ name: 'E', x: 5, y: 64, z: 1 }); registry.add({ name: 'F', x: 6, y: 64, z: 1 });
  const steps = [
    ['add', () => registry.add({ name: 'C', x: 4, y: 64, z: 1, role: 'dropoff' })],
    ['add again (upsert)', () => registry.add({ name: 'C2', x: 4, y: 64, z: 1, role: 'bringto' })],
    ['addDiscovered', () => registry.addDiscovered({ name: 'Auto barrel D', x: 7, y: 64, z: 1 })],
    ['updateRole', () => registry.updateRole(idOf('A'), 'food')],
    ['updateRole auto', () => registry.updateRole(idOf('A'), 'auto')],
    ['recordDetectedName', () => registry.recordDetectedName(idOf('A'), 'Food chest')],
    ['updateScan', () => registry.updateScan(idOf('A'), 54)],
    ['updateScan without a size', () => registry.updateScan(idOf('E'))],
    ['recordBlockType', () => registry.recordBlockType(idOf('A'), 'trapped_chest')],
    ['moveTo', () => registry.moveTo(idOf('C2'), { x: 40, y: 64, z: 1 })],
    ['a direct UPDATE like transfer.js invalidate()', () => db.prepare('UPDATE chests SET last_scanned_at=NULL WHERE id=?').run(idOf('A'))],
    ['a direct UPDATE like food.js', () => db.prepare('UPDATE chests SET last_scanned_at=NULL WHERE id=?').run(idOf('E'))],
    ['barrels turned off', () => registry.setContainerTypes({ barrel: false })],
    ['barrels turned back on', () => registry.setContainerTypes({ barrel: true })],
    ['mergeInto', () => assert.equal(registry.mergeInto(idOf('E'), [{ x: 6, y: 64, z: 1 }]), 1)],
    ['remove', () => assert.equal(registry.remove(idOf('C2')), true)],
    ['a db.exec that writes chests', () => db.exec("UPDATE chests SET enabled=0 WHERE name='Drop'")]
  ];
  for (const [name, change] of steps) {
    registry.list(); registry.list();
    change();
    assert.deepStrictEqual(registry.list(), oldList(), name);
  }
  // The kind switch shows in kindDisabled and enabled.
  registry.setContainerTypes({ barrel: false });
  const barrel = registry.list().find(c => c.name === 'Auto barrel D');
  assert.equal(barrel.kindDisabled, true); assert.equal(barrel.enabled, 0);
  registry.setContainerTypes({ barrel: true });
  assert.equal(registry.list().find(c => c.name === 'Auto barrel D').kindDisabled, false);
});

test('a write inside a transaction that is rolled back is never kept', () => {
  registry.list();
  assert.throws(() => db.transaction(() => {
    db.prepare("UPDATE chests SET name='ghost' WHERE id=?").run(idOf('A'));
    assert.ok(registry.list().some(c => c.name === 'ghost'), 'inside the transaction the list shows the write');
    assert.ok(registry.list().some(c => c.name === 'ghost'));
    throw new Error('roll back');
  })(), /roll back/);
  assert.ok(!registry.list().some(c => c.name === 'ghost'), 'gone after the rollback');
  assert.deepStrictEqual(registry.list(), oldList());
  // A committed transaction shows its writes.
  db.transaction(() => { db.prepare("UPDATE chests SET name='kept' WHERE name='Auto chest B'").run(); registry.list(); })();
  assert.ok(registry.list().some(c => c.name === 'kept'));
  assert.deepStrictEqual(registry.list(), oldList());
});

test('a write from another connection (the sqlite3 command line) shows on the next look', () => {
  registry.list();
  const other = new DatabaseSync(file);
  other.prepare("UPDATE chests SET name='from the command line' WHERE name='kept'").run();
  other.close();
  assert.ok(registry.list().some(c => c.name === 'from the command line'));
  assert.deepStrictEqual(registry.list(), oldList());
});

test('triggers that disappear (table dropped and made again) are set up again, and nothing stale is served', () => {
  registry.list();
  d.exec('DROP TRIGGER temp.torikbot_chests_update');
  d.prepare("UPDATE chests SET name='unseen by a trigger' WHERE name='from the command line'").run();
  assert.ok(registry.list().some(c => c.name === 'unseen by a trigger'), 'a missing trigger means a fresh read');
  assert.ok(registry.list().some(c => c.name === 'unseen by a trigger'));
  db.prepare("UPDATE chests SET name='after' WHERE name='unseen by a trigger'").run();
  assert.ok(registry.list().some(c => c.name === 'after'), 'the update trigger works again');
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM temp.sqlite_master WHERE type='trigger' AND name LIKE 'torikbot_chests_%'").get().n, 3);
  assert.deepStrictEqual(registry.list(), oldList());
});

test('speed: 800 chests, kept list against reading the table every time', () => {
  const add = d.prepare("INSERT INTO chests(name,x,y,z,role,enabled,role_manual,last_scanned_at) VALUES(?,?,?,?,'storage',1,0,CURRENT_TIMESTAMP)");
  for (let i = 0; i < 800; i++) add.run(`Auto chest ${i}`, 100 + i, 64, 50);
  assert.deepStrictEqual(registry.list(), oldList());
  const time = (fn, n) => { const t = process.hrtime.bigint(); for (let i = 0; i < n; i++) fn(); return Number(process.hrtime.bigint() - t) / 1e6 / n; };
  const kept = time(() => registry.list().filter(c => c.enabled && c.role === 'storage' && c.last_scanned_at), 200);
  const read = time(() => oldList().filter(c => c.enabled && c.role === 'storage' && c.last_scanned_at), 50);
  console.log(`chest list with ${registry.list().length} chests: kept ${kept.toFixed(3)} ms, read every time ${read.toFixed(3)} ms (${(read / kept).toFixed(0)}x)`);
  assert.ok(kept < read, 'keeping the list is faster');
});
