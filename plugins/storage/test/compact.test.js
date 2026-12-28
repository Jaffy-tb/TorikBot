// Storage 1.22.0: shulker box contents in the index, item groups, compacting and trash plans,
// and stock counts for other plugins. Uses a real 26.1 item registry (prismarine-item) so the
// box contents are read the way mineflayer reads them from the server.
const { fakeCtx, corePath } = require('./helpers/host');
const path = require('node:path');
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const registry26 = require('prismarine-registry')('26.1');
const Item = require('prismarine-item')(registry26);
const id = n => registry26.itemsByName[n].id;
const net = (name, count, components = []) => ({ itemId: id(name), itemCount: count, addedComponentCount: components.length, removedComponentCount: 0, components, removeComponents: [] });
const nameComp = text => ({ type: 'custom_name', data: { type: 'compound', name: '', value: { text: { type: 'string', value: text } } } });
const damage = n => ({ type: 'damage', data: n });
// A shulker box item holding `inner` (network items, null = empty slot), as the server sends it.
const box = (inner, color = 'white') => Item.fromNotch({ itemCount: 1, itemId: id(`${color}_shulker_box`), addedComponentCount: inner ? 1 : 0, removedComponentCount: 0, components: inner ? [{ type: 'container', data: { contents: inner.map(x => x || undefined) } }] : [], removeComponents: [] });
const loose = (name, count, components) => Item.fromNotch(net(name, count, components));

let db, registry, index, compact, api, SB, chests = {};
before(() => {
  const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(':memory:');
  const shim = { prepare: s => d.prepare(s), exec: s => d.exec(s), pragma: s => d.exec('PRAGMA ' + s), transaction: fn => (...a) => { d.exec('BEGIN'); try { const v = fn(...a); d.exec('COMMIT'); return v; } catch (e) { d.exec('ROLLBACK'); throw e; } } };
  const original = Module._load;
  Module._load = function (request, parent, ...rest) { if (request === 'better-sqlite3') return function () { return shim; }; if (request === '../config/settings') return { dbPath: '/tmp/torikbot-compact-test/db', storageMinY: 0 }; return original.call(this, request, parent, ...rest); };
  db = require(path.join(corePath, 'src/database/database'));
  Module._load = original;
  const dbId = require.resolve('../src/host/database'); require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: db };
  const connId = require.resolve('../src/host/connection'); require.cache[connId] = { id: connId, filename: connId, loaded: true, exports: { getBot: () => ({ registry: registry26 }), getState: () => ({ status: 'offline' }) } };
  require('../src/database/schema').migrate(db);
  fakeCtx.tasks.enqueue = () => ({ id: 1 });
  registry = require('../src/storage/chest-registry');
  index = require('../src/storage/inventory-index');
  compact = require('../src/automation/compact');
  SB = require('../src/storage/shulker-boxes');
  api = require('../src/plugin/shared').install();
  const add = (x, role) => { const c = registry.addDiscovered({ name: `Auto chest ${x},64,0`, x, y: 64, z: 0 }); registry.updateRole(c.id, role); registry.updateScan(c.id, 54); return registry.list().find(r => r.id === c.id); };
  chests = { a: add(1, 'storage'), b: add(3, 'storage'), c: add(5, 'storage'), drop: add(9, 'dropoff'), trash: add(12, 'ignore') };
  registry.recordDetectedName(chests.trash.id, 'Trash');
});
const put = (chest, items) => index.replaceChestContents(chest.id, items.map((it, slot) => it && Object.assign(it, { slot })).filter(Boolean));

test('box contents read like loose items: same fingerprints, holes kept', () => {
  const b = box([net('stone', 64), null, net('stone', 10)]);
  const inner = SB.innerItems(b, registry26);
  assert.deepEqual(inner.map(x => x.slot), [0, 2]);
  assert.equal(inner[0].desc.fingerprint, require('../src/storage/item-identity').describeItem(loose('stone', 64), registry26).fingerprint, 'same item, same fingerprint');
  assert.equal(SB.filled(b), true); assert.equal(SB.empty(box(null)), true);
});

test('mixed boxes: filled with more than one kind of item', () => {
  assert.equal(SB.mixed(box([net('golden_apple', 5), net('totem_of_undying', 1)]), registry26), true);
  assert.equal(SB.mixed(box([net('stone', 64), net('stone', 3)]), registry26), false, 'single item');
  assert.equal(SB.mixed(box(null), registry26), false, 'empty');
  assert.equal(SB.mixed(loose('stone', 64), registry26), false);
});

test('groups: stackables by exact item, gear by name / custom name, never mixed', () => {
  const g = it => SB.groupKey(require('../src/storage/item-identity').describeItem(it, registry26));
  assert.equal(g(loose('diamond_chestplate', 1, [nameComp('bone'), damage(3)])), g(loose('diamond_chestplate', 1, [nameComp('bone'), damage(40)])), 'wear does not split a group');
  assert.notEqual(g(loose('diamond_chestplate', 1, [nameComp('bone')])), g(loose('diamond_chestplate', 1, [nameComp('skull')])), 'different names never share a box');
  assert.notEqual(g(loose('diamond_chestplate', 1, [nameComp('bone')])), g(loose('diamond_helmet', 1, [nameComp('bone')])), 'different items never share a box');
  assert.notEqual(g(loose('diamond_chestplate', 1, [nameComp('bone')])), g(loose('diamond_chestplate', 1)), 'named and plain differ');
  assert.equal(g(loose('diamond_chestplate', 1, [damage(5)])), g(loose('diamond_chestplate', 1)), 'plain gear is one group');
  assert.notEqual(g(loose('firework_rocket', 64)), g(loose('firework_rocket', 64, [nameComp('x')])), 'stackables only with the exact same item');
  // Oraxen custom paper (custom data, no name) is not plain paper.
  const oraxen = { type: 'custom_data', data: { type: 'compound', name: '', value: { PublicBukkitValues: { type: 'compound', value: { 'oraxen:id': { type: 'string', value: 'red_matter' } } } } } };
  assert.notEqual(g(loose('paper', 64, [oraxen])), g(loose('paper', 64)));
});

test('index: a compacted box lists its contents, a mixed box (a kit) stays one item', () => {
  const rockets = Array.from({ length: 27 }, () => net('firework_rocket', 64));
  const bones = Array.from({ length: 27 }, (_, i) => net('diamond_chestplate', 1, [nameComp('bone'), damage(i)]));
  put(chests.a, [box(rockets), box(bones, 'red'), box([net('golden_apple', 5), net('totem_of_undying', 1)], 'blue'), loose('firework_rocket', 64), box(null, 'lime')]);
  const items = index.search('', 1, 250).items;
  const rocket = items.find(i => i.item_name === 'firework_rocket');
  assert.equal(rocket.total, 28 * 64); assert.equal(rocket.in_shulkers, 27 * 64); assert.equal(rocket.stored, 28 * 64, 'requestable');
  assert.ok(!items.some(i => i.item_name === 'white_shulker_box'), 'the compacted box itself is not listed');
  assert.ok(items.some(i => i.item_name === 'blue_shulker_box'), 'a kit box is listed as the box');
  assert.ok(!items.some(i => i.item_name === 'golden_apple'), 'kit contents are not stock');
  assert.equal(items.filter(i => i.item_name === 'diamond_chestplate').reduce((n, i) => n + i.in_shulkers, 0), 27);
  const f = rocket.fingerprint;
  const b = index.boxes(f);
  assert.equal(b.length, 1); assert.equal(b[0].pure, true); assert.equal(b[0].total, 27 * 64);
  assert.equal(index.locations(f).reduce((n, r) => n + r.count, 0), 64, 'locations = loose only');
  assert.equal(api.stock('firework_rocket'), 28 * 64, 'other plugins count the boxed rockets');
  assert.equal(api.totals('firework_rocket'), 28 * 64);
  assert.equal(api.stock('golden_apple'), 0);
  // Another bot that takes items itself asks the storage bot to unpack when loose runs short.
  assert.equal(api.unpack('firework_rocket', 64).task, null, 'enough loose already');
  assert.equal(api.unpack('firework_rocket', 500).task, 1, 'queued an unpack task');
  // The chest changes: rows are rewritten.
  put(chests.a, [loose('firework_rocket', 64)]);
  assert.equal(index.boxes(f).length, 0);
});

test('compacting plan: 30+ stacks -> 27 packed, 3 kept; limited by empty boxes; holds and exclusions', () => {
  db.exec('DELETE FROM chest_contents; DELETE FROM shulker_contents');
  put(chests.a, Array.from({ length: 54 }, () => loose('cobblestone', 64)));
  put(chests.b, [...Array.from({ length: 29 }, () => loose('dirt', 64)), ...Array.from({ length: 20 }, () => loose('diamond_chestplate', 1, [nameComp('bone')]))]);
  put(chests.c, [...Array.from({ length: 12 }, () => loose('diamond_chestplate', 1, [nameComp('bone'), damage(9)])), box(null), box(null, 'red')]);
  let p = compact.planCompact({ cfg: { enabled: true, exclude: [], spot: null }, trash: { enabled: false, rules: [] }, hold: {} });
  assert.equal(p.emptyBoxes, 2);
  const cob = p.wanted.find(g => g.name === 'cobblestone'), bone = p.wanted.find(g => g.name === 'diamond_chestplate');
  assert.equal(cob.stacks, 54); assert.equal(cob.boxes, 1, '54 stacks: one box of 27, 27 stay loose (>= 3)');
  assert.equal(bone.stacks, 32); assert.equal(bone.boxes, 1, '32 "bone" chestplates: 27 packed, 5 kept');
  assert.ok(!p.wanted.some(g => g.name === 'dirt'), '29 stacks: not yet');
  assert.equal(p.plan.reduce((n, g) => n + g.boxes, 0), 2);
  // One empty box only.
  p = compact.planCompact({ cfg: { enabled: true, exclude: [] }, trash: { enabled: false, rules: [] }, hold: {}, boxes: 1 });
  assert.equal(p.plan.length, 1); assert.equal(p.plan[0].name, 'cobblestone', 'biggest first'); assert.equal(p.short, 1);
  // Excluded, or handled by a trash rule.
  p = compact.planCompact({ cfg: { enabled: true, exclude: [{ key: cob.key }] }, trash: { enabled: true, rules: [{ match: 'group', group: bone.key, keep: 5 }] }, hold: {} });
  assert.equal(p.wanted.length, 0);
  // 1.26.0: a crafting rule uses plain cobblestone -> it stays loose; named chestplates still pack.
  p = compact.planCompact({ cfg: { enabled: true, exclude: [] }, trash: { enabled: false, rules: [] }, hold: {}, crafting: { cobblestone: 640, diamond_chestplate: 0 } });
  assert.ok(!p.wanted.some(g => g.name === 'cobblestone'), 'cobblestone is left for crafting');
  assert.equal(p.forCrafting.length, 1);
  assert.ok(p.wanted.some(g => g.name === 'diamond_chestplate'), 'named items are not what a rule crafts with');
  globalThis.TorikBotShared = { crafting: { consumes: () => ({ cobblestone: 0 }) } };
  try { assert.ok(!compact.planCompact({ cfg: { enabled: true, exclude: [] }, trash: { enabled: false, rules: [] }, hold: {} }).wanted.some(g => g.name === 'cobblestone'), 'asks the crafting plugin'); }
  finally { delete globalThis.TorikBotShared; }
  // Unpacked while it still had 30+ stacks: wait until it grows by a box (or falls under 30).
  assert.equal(compact.eligible({ key: 'k', stacks: 40 }, { k: 35 }), false);
  assert.equal(compact.eligible({ key: 'k', stacks: 62 }, { k: 35 }), true);
  assert.equal(compact.eligible({ key: 'k', stacks: 31 }, {}), true);
});

test('trash plan (1.26.13): rows looked up by rule give the same totals as every rule on every row', () => {
  db.exec('DELETE FROM chest_contents; DELETE FROM shulker_contents'); index.changed();
  const desc = it => require('../src/storage/item-identity').describeItem(it, registry26);
  const bone = n => loose('diamond_chestplate', 1, [nameComp('bone'), damage(n)]);
  // 31+ stacks of cobblestone and stone, so both are groups the compacting plan wants.
  put(chests.a, [...Array.from({ length: 34 }, () => loose('cobblestone', 64)), loose('stone', 64, [nameComp('Spawn stone')]), bone(3), bone(40), loose('dirt', 32), loose('diamond_chestplate', 1), loose('white_shulker_box', 1)]);
  put(chests.b, [...Array.from({ length: 33 }, () => loose('stone', 64)), box(Array.from({ length: 5 }, () => net('cobblestone', 64))), box([net('golden_apple', 5), net('totem_of_undying', 1)]), box(null)]);
  put(chests.c, [box(Array.from({ length: 3 }, () => net('stone', 64)), 'red'), box([net('diamond_chestplate', 1, [nameComp('bone'), damage(9)])])]);
  const named = desc(loose('stone', 64, [nameComp('Spawn stone')]));
  const boneKey = SB.groupKey(desc(bone(3)));
  const rules = [
    { id: 'p1', match: 'plain', name: 'stone', keep: 100 },
    { id: 'p2', match: 'plain', name: 'cobblestone', keep: 0 },
    { id: 'p3', match: 'plain', name: 'white_shulker_box', keep: 0 },
    { id: 'n1', name: 'dirt', keep: 1 },
    { id: 'e1', match: 'exact', fingerprint: named.fingerprint, keep: 0 },
    { id: 'e2', match: 'exact', fingerprint: 'no-such-item', keep: 0 },
    { id: 'g1', match: 'group', group: boneKey, keep: 0 },
    { id: 'g2', match: 'group', group: 'no-such-group', keep: 0 },
    { id: 'p4', match: 'plain', name: 'diamond_chestplate', keep: 0 },
    { id: 'p1b', match: 'plain', name: 'stone', keep: 5000 }
  ];
  const L = compact.looseRows(), B = compact.boxedRows();
  const want = rules.map(rule => {
    const inLoose = L.filter(r => compact.ruleMatches(rule, r.d)).reduce((n, r) => n + r.count, 0);
    const inBoxes = B.filter(r => compact.ruleMatches(rule, r.d)).reduce((n, r) => n + r.count, 0);
    return { id: rule.id, total: inLoose + inBoxes, inLoose, inBoxes, excess: Math.max(0, inLoose + inBoxes - rule.keep) };
  });
  const got = compact.planTrash({ rules }).map(p => ({ id: p.rule.id, total: p.total, inLoose: p.inLoose, inBoxes: p.inBoxes, excess: p.excess }));
  assert.deepEqual(got, want);
  assert.ok(want.some(w => w.inLoose > 0) && want.some(w => w.inBoxes > 0) && want.some(w => w.total === 0), 'hits in chests, hits in boxes and misses are all covered');
  assert.equal(want.find(w => w.id === 'p3').total, 0, 'a shulker box is never matched by a trash rule');
  // The compacting plan leaves out exactly the groups some trash rule matches.
  const cfg = { enabled: true, exclude: [] }, trashedBefore = g => rules.some(r => compact.ruleMatches(r, g.sample) || (r.match === 'plain' && r.name === g.name));
  const all = compact.planCompact({ cfg, trash: { enabled: false, rules: [] }, hold: {}, boxes: 50, crafting: {} });
  assert.ok(all.wanted.length >= 2, 'both big groups are wanted with trash off');
  for (const subset of [rules, rules.filter(r => r.match === 'group'), rules.filter(r => r.match !== 'plain'), [{ match: 'plain', name: 'cobblestone', keep: 0 }]]) {
    const before = g => subset.some(r => compact.ruleMatches(r, g.sample) || (r.match === 'plain' && r.name === g.name));
    const some = compact.planCompact({ cfg, trash: { enabled: true, rules: subset }, hold: {}, boxes: 50, crafting: {} });
    assert.deepEqual(some.wanted.map(g => g.key), all.wanted.filter(g => !before(g)).map(g => g.key));
  }
  assert.ok(all.wanted.some(trashedBefore), 'the full rule list does remove a wanted group');
  put(chests.c, []); index.changed();   // the next test only refills chests a and b
});

test('trash plan: keep limits count loose and boxed items; rules match plain / group / exact', () => {
  db.exec('DELETE FROM chest_contents; DELETE FROM shulker_contents');
  put(chests.a, [...Array.from({ length: 12 }, () => loose('stone', 64)), loose('stone', 64, [nameComp('Spawn stone')])]);
  put(chests.b, [box(Array.from({ length: 27 }, () => net('stone', 64)))]);
  const [r] = compact.planTrash({ rules: [{ id: 'r1', match: 'plain', name: 'stone', keep: 640 }] });
  assert.equal(r.inLoose, 12 * 64); assert.equal(r.inBoxes, 27 * 64); assert.equal(r.excess, 39 * 64 - 640, 'the named stone is never trashed by a plain rule');
  const named = require('../src/storage/item-identity').describeItem(loose('stone', 64, [nameComp('Spawn stone')]), registry26);
  const [e] = compact.planTrash({ rules: [{ id: 'r2', match: 'exact', fingerprint: named.fingerprint, keep: 0 }] });
  assert.equal(e.excess, 64);
  assert.equal(compact.trashChest({ chestId: null }).id, chests.trash.id, 'found by its name');
  assert.equal(compact.trashChest({ chestId: chests.a.id }).id, chests.trash.id, 'a Storage chest is never the Trash chest');
});

test('settings are checked before saving', () => {
  assert.throws(() => compact.setTrashConfig({ command: 'trash' }), /start with \//);
  assert.throws(() => compact.setTrashConfig({ rules: [{ match: 'plain', keep: -1, name: 'stone' }] }), /keep/);
  const t = compact.setTrashConfig({ enabled: true, method: 'command', command: '/trash', rules: [{ match: 'plain', name: 'stone', label: 'Stone', keep: 640 }] });
  assert.equal(t.rules[0].keep, 640); assert.equal(compact.trashConfig().method, 'command');
  const c = compact.setCompactConfig({ enabled: true, spot: { x: 1, y: 64, z: '2' } });
  assert.deepEqual(c.spot, { x: 1, y: 64, z: 2 });
  assert.equal(require('../src/storage/chest-name').namedRole('Trash'), 'ignore', 'a chest named Trash never becomes Storage');
});

// 1.24.1 (the owner 2026-12-16: the Trash & compacting page froze TorikBot): plans read a parsed
// snapshot of the index, kept until the index is rewritten, and must still see every change.
test('index snapshot: reused while unchanged, rebuilt after a chest is rewritten', () => {
  put(chests.c, [loose('cobblestone', 64), loose('cobblestone', 64)]);
  const s1 = index.snapshot();
  assert.equal(index.snapshot(), s1, 'no rewrite: same snapshot, no new read');
  const cobble = () => compact.looseRows({ name: 'cobblestone' }).filter(r => r.chest.id === chests.c.id).reduce((n, r) => n + r.count, 0);
  assert.equal(cobble(), 128);
  put(chests.c, [loose('cobblestone', 5)]);
  assert.notEqual(index.snapshot(), s1, 'rewritten: new snapshot');
  assert.equal(cobble(), 5);
  const rows = compact.looseRows({ name: 'cobblestone' });
  assert.ok(rows.every(r => r.d && r.d.name === 'cobblestone'));
  put(chests.c, []);
  assert.equal(cobble(), 0);
});

test('search and totals follow each chest: refills, roles, box contents, cargo, any word order (1.26.7)', () => {
  const sum = () => index.search().items.reduce((n, i) => n + i.total, 0);
  const sharp = l => [{ type: 'enchantments', data: { enchantments: [{ id: 16, level: l }] } }];
  for (const c of Object.values(chests)) { put(c, []); registry.updateScan(c.id, 54); }
  assert.equal(index.search().total, 0);
  put(chests.a, [loose('emerald', 5), box([net('emerald', 64), net('emerald', 1)])]); put(chests.drop, [loose('emerald', 7)]);
  let e = index.search('emerald').items[0];
  assert.deepEqual([e.total, e.stored, e.pending, e.in_shulkers, e.chest_count], [77, 70, 7, 65, 2]);
  assert.equal(index.totals().total_items, 77); assert.equal(sum(), 77, 'the box is counted by its contents');
  put(chests.a, [loose('emerald', 2)]); e = index.search('emerald').items[0];
  assert.deepEqual([e.total, e.in_shulkers], [9, 0], 'a refilled chest replaces its old counts');
  registry.updateRole(chests.drop.id, 'ignore'); assert.equal(sum(), 2, 'an ignored chest does not count');
  registry.updateRole(chests.drop.id, 'dropoff'); registry.updateScan(chests.drop.id, 54); assert.equal(sum(), 9);
  put(chests.b, [loose('diamond_sword', 1, sharp(5)), loose('diamond_sword', 1)]);
  assert.equal(index.search('sword diamond').total, 2); assert.equal(index.search('zzz').total, 0);
  for (const c of [chests.a, chests.b, chests.drop]) put(c, []);
});


// 1.26.10: a changed chest is read again on its own; the result matches a full read (same rows,
// same order), and parsed item data is shared across rebuilds.
test('index snapshot: only changed chests are read again, same as a full read (1.26.10)', () => {
  put(chests.a, [loose('cobblestone', 64), box([net('emerald', 64), net('emerald', 3)]), loose('dirt', 7)]);
  put(chests.b, [loose('cobblestone', 12), loose('granite', 30)]);
  put(chests.c, [box([net('diamond', 5)])]);
  const s1 = index.snapshot();
  const granite = s1.all.find(r => r.chest_id === chests.b.id && r.name === 'granite').d;
  put(chests.a, [loose('cobblestone', 5), loose('dirt', 9)]);
  put(chests.c, [box([net('diamond', 6)]), loose('granite', 1)]);
  const reads = [], prep = db.prepare;
  db.prepare = sql => { reads.push(sql); return prep.call(db, sql); };
  let s2; try { s2 = index.snapshot(); } finally { db.prepare = prep; }
  assert.notEqual(s2, s1);
  assert.ok(reads.length === 2 && reads.every(sql => /WHERE chest_id IN \(\?,\?\)/.test(sql)), 'only the two changed chests were read: ' + reads.join(' | '));
  assert.equal(s2.all.find(r => r.chest_id === chests.b.id && r.name === 'granite').d, granite, 'rows of an unchanged chest keep their parsed data');
  assert.equal(index.snapshot(), s2, 'nothing changed since: same snapshot');
  const view = s => ['all', 'loose', 'boxed'].map(k => s[k].map(r => [r.chest_id, r.slot, r.count, r.d?.name ?? null]));
  index.changed();
  assert.deepEqual(view(s2), view(index.snapshot()), 'same rows in the same order as a full read');
  assert.equal(compact.looseRows({ name: 'cobblestone' }).filter(r => r.chest.id === chests.a.id).reduce((n, r) => n + r.count, 0), 5);
});

test('removing a chest drops its rows from the index snapshot (1.26.10)', () => {
  const extra = registry.addDiscovered({ name: 'Auto chest 20,64,0', x: 20, y: 64, z: 0 });
  registry.updateRole(extra.id, 'storage'); registry.updateScan(extra.id, 54);
  put({ id: extra.id }, [loose('gold_ingot', 9)]);
  assert.ok(index.snapshot().all.some(r => r.chest_id === extra.id));
  assert.equal(registry.remove(extra.id), true);
  assert.ok(!index.snapshot().all.some(r => r.chest_id === extra.id));
});

test('1.26.11: the upkeep check reads the index once per change, not for every storage bot on every tick', (t) => {
  db.exec('DELETE FROM chest_contents; DELETE FROM shulker_contents');
  put(chests.a, Array.from({ length: 12 }, () => loose('stone', 64)));
  const saved = compact.trashConfig();
  compact.setTrashConfig({ enabled: true, method: 'chest', chestId: null, rules: [{ id: 'r1', match: 'plain', name: 'stone', keep: 640 }] });
  const orig = index.snapshot; let reads = 0;
  index.snapshot = (...a) => { reads++; return orig(...a); };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    assert.equal(compact.hasWork(), true, '768 stone over a keep of 640');
    const first = reads; assert.ok(first > 0);
    for (let i = 0; i < 5; i++) assert.equal(compact.hasWork(), true);
    assert.equal(reads, first, 'five more checks, no more index reads');
    compact.setTrashConfig({ rules: [{ id: 'r1', match: 'plain', name: 'stone', keep: 2000 }] });
    assert.equal(compact.hasWork(), false, 'a settings change shows at once');
    put(chests.b, Array.from({ length: 80 }, () => loose('stone', 64)).slice(0, 54));
    assert.equal(compact.hasWork(), true, 'an index change shows at once (54 more stacks: 4224 over 2000)');
    const after = reads;
    assert.equal(compact.hasWork(), true); assert.equal(reads, after);
    t.mock.timers.tick(10001);
    compact.hasWork(); assert.ok(reads > after, 'never older than 10 s');
  } finally {
    t.mock.timers.reset(); index.snapshot = orig;
    compact.setTrashConfig({ enabled: saved.enabled, method: saved.method, chestId: saved.chestId, rules: saved.rules });
  }
});
