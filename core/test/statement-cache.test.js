const { test } = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const Database = require('better-sqlite3');
const cache = require('../src/database/statement-cache');

function freshDb(opts) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE t (a INTEGER)');
  cache.install(db, opts);
  return db;
}
const GET = 'SELECT value FROM settings WHERE key=?';
const PUT = 'INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)';

test('the same SQL gives the same statement; other SQL a different one', () => {
  const db = freshDb();
  assert.equal(db.prepare(GET), db.prepare(GET));
  assert.notEqual(db.prepare(GET), db.prepare('SELECT 1'));
  assert.ok(db.statementCache.stats.reused >= 1);
});

test('settings reads come from memory and every write clears them', () => {
  const db = freshDb();
  db.prepare(PUT).run('a', '"one"');
  assert.equal(db.prepare(GET).get('a').value, '"one"');
  const misses = db.statementCache.stats.rowMisses;
  for (let i = 0; i < 50; i++) assert.equal(db.prepare(GET).get('a').value, '"one"');
  assert.equal(db.statementCache.stats.rowMisses, misses, 'no database reads for repeats');
  const v = db.settingsVersion;
  db.prepare(PUT).run('a', '"two"');
  assert.equal(db.settingsVersion, v + 1);
  assert.equal(db.prepare(GET).get('a').value, '"two"');
  db.prepare('UPDATE settings SET value=? WHERE key=?').run('"three"', 'a');
  assert.equal(db.prepare(GET).get('a').value, '"three"');
  db.prepare('DELETE FROM settings WHERE key=?').run('a');
  assert.equal(db.prepare(GET).get('a'), undefined);
  db.exec(`INSERT INTO settings(key,value) VALUES('a','"four"')`);
  assert.equal(db.prepare(GET).get('a').value, '"four"');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='a'").get().value, '"four"');
});

test('a changed answer object does not change the next answer', () => {
  const db = freshDb();
  db.prepare(PUT).run('k', '1');
  const r = db.prepare(GET).get('k'); r.value = 'tampered';
  assert.equal(db.prepare(GET).get('k').value, '1');
});

test('a write from another connection shows after the time limit', async () => {
  const file = path.join(os.tmpdir(), `sc-${process.pid}-${Date.now()}.db`);
  const a = new Database(file); a.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  cache.install(a, { ttlMs: 60 });
  const b = new Database(file);
  try {
    a.prepare(PUT).run('x', '1');
    assert.equal(a.prepare(GET).get('x').value, '1');
    b.prepare(PUT).run('x', '2');
    assert.equal(a.prepare(GET).get('x').value, '1', 'still the remembered value');
    await new Promise(r => setTimeout(r, 80));
    assert.equal(a.prepare(GET).get('x').value, '2');
  } finally { a.close(); b.close(); for (const f of [file, file + '-wal', file + '-shm']) try { fs.unlinkSync(f); } catch {} }
});

test('inside a transaction reads go to the database, and a rollback leaves no stale value', () => {
  const db = freshDb();
  db.prepare(PUT).run('t', 'old');
  assert.equal(db.prepare(GET).get('t').value, 'old');
  assert.throws(() => db.transaction(() => {
    db.prepare(PUT).run('t', 'new');
    assert.equal(db.prepare(GET).get('t').value, 'new');
    throw new Error('roll back');
  })());
  assert.equal(db.prepare(GET).get('t').value, 'old');
});

test('pluck on a shared statement does not change it for everyone else', () => {
  const db = freshDb();
  db.prepare(PUT).run('p', 'v');
  assert.equal(db.prepare(GET).pluck().get('p'), 'v');
  assert.deepEqual(db.prepare(GET).get('p'), { value: 'v' });
  assert.deepEqual(db.prepare('SELECT value FROM settings').raw().all(), [['v']]);
  assert.deepEqual(db.prepare('SELECT value FROM settings').all(), [{ value: 'v' }]);
  const bound = db.prepare('INSERT INTO t(a) VALUES(?)').bind(7); bound.run();
  db.prepare('INSERT INTO t(a) VALUES(?)').run(8);
  assert.deepEqual(db.prepare('SELECT a FROM t ORDER BY a').all().map(r => r.a), [7, 8]);
});

test('a statement still iterating is not handed out again', () => {
  const db = freshDb();
  for (const k of ['a', 'b', 'c']) db.prepare(PUT).run(k, '1');
  const it = db.prepare('SELECT key FROM settings ORDER BY key').iterate();
  assert.equal(it.next().value.key, 'a');
  assert.deepEqual(db.prepare('SELECT key FROM settings ORDER BY key').all().map(r => r.key), ['a', 'b', 'c']);
  assert.equal(it.next().value.key, 'b');
  it.return();
  assert.equal(db.prepare('SELECT key FROM settings ORDER BY key').all().length, 3);
});

test('at most max statements are kept', () => {
  const db = freshDb({ max: 5 });
  for (let i = 0; i < 20; i++) db.prepare(`SELECT ${i}`).get();
  assert.ok(db.statementCache.size() <= 5);
});

test('other tables named like settings are not mistaken for it', () => {
  const db = freshDb();
  db.exec('CREATE TABLE plugin_settings (k TEXT)');
  const v = db.settingsVersion;
  db.prepare('INSERT INTO plugin_settings(k) VALUES(?)').run('z');
  assert.equal(db.settingsVersion, v);
});

test('rc.90: switched off, every statement is fresh and settings reads go to the database; writes still count', () => {
  const sw = require('../src/utils/core-switches');
  const db = freshDb();
  const held = db.prepare(GET);
  db.prepare(PUT).run('a', '"one"');
  assert.equal(held.get('a').value, '"one"');
  sw.on.statementCache = false;
  try {
    assert.notEqual(db.prepare(GET), db.prepare(GET), 'a fresh statement each time');
    const v = db.settingsVersion;
    db.prepare(PUT).run('a', '"two"');
    assert.equal(db.settingsVersion, v + 1, 'writes still counted');
    assert.equal(db.prepare(GET).get('a').value, '"two"');
    const hits = db.statementCache.stats.rowHits;
    for (let i = 0; i < 5; i++) assert.equal(held.get('a').value, '"two"');
    assert.equal(db.statementCache.stats.rowHits, hits, 'a statement handed out before reads the database too');
  } finally { sw.on.statementCache = true; }
  assert.equal(db.prepare(GET), db.prepare(GET), 'back on: shared again');
});
