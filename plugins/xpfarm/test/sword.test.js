const test = require("node:test");
const assert = require("node:assert");
const lib = require("../src/core-lib");
const S = require("../src/sword");
const { create } = require("../src/boost");
const xpb = n => ({ type: "custom_data", data: { type: "compound", value: { "superenchants:enchantments": { type: "compound", value: { "superenchants:xpboost": { type: "int", value: n } } } } } });
const sword = (sharp, xp, name = "netherite_sword") => ({ name, count: 1, stackSize: 1, components: [{ type: "enchantments", data: { enchantments: [{ id: 33, level: sharp }] } }, ...(xp ? [xpb(xp)] : [])] });
const book = n => ({ name: "enchanted_book", count: 1, stackSize: 1, components: [xpb(n)] });
const registry = { enchantments: { 33: { name: "sharpness" } } };
const r = (s, x) => S.rate(sword(s, x), registry);

test("sword from storage: highest Sharpness first, XP Boost breaks a tie", () => {
  const list = [r(5, 5), r(12, 0), r(15, 0), r(15, 5)].sort(S.order).reverse();
  assert.deepEqual(list.map(x => [x.sharp, x.xp]), [[15, 5], [15, 0], [12, 0], [5, 5]]);
  assert.ok(S.wants(null, r(5, 0))); assert.ok(!S.wants(r(5, 5), r(15, 0)), "never gives up XP Boost"); assert.ok(S.wants(r(5, 0), r(7, 0))); assert.ok(!S.wants(r(5, 0), r(6, 0)));
});

function setup(t, { carried = [], stored = [], level = 30, combine, kits = null, sharp = true, db = null }) {
  const A = lib("anvil"), CH = lib("trade").chests, I = lib("trade").inventory, old = [A.openAnvil, A.combine, A.syncInventory, CH.takeFromNetwork, CH.depositNamed, I.closeWin];
  t.after(() => { [A.openAnvil, A.combine, A.syncInventory, CH.takeFromNetwork, CH.depositNamed, I.closeWin] = old; });
  let inv = [...carried]; const log = [], calls = []; let clock = 1e9;
  const bot = { registry, experience: { level }, inventory: { items: () => inv } };
  A.openAnvil = async () => { const slots = [null, null, null, ...inv]; while (slots.length < 39) slots.push(null); return { slots, inventoryStart: 3, inventoryEnd: 39 }; };
  A.syncInventory = () => {}; I.closeWin = () => {};
  A.combine = async (b, w, a, bk, o) => { calls.push([w.slots[a], w.slots[bk]]); const out = combine(w.slots[a], w.slots[bk]); if (out.result) { if (!o.expect(out.result)) return { status: "wrong-result" }; inv = inv.filter(i => i !== w.slots[a] && i !== w.slots[bk]); inv.push(out.result); } return out; };
  CH.takeFromNetwork = async (b, o) => { const i = stored.findIndex(o.pick); if (i < 0) return { got: 0, problems: ["gone"] }; inv.push(stored.splice(i, 1)[0]); return { got: 1, problems: [] }; };
  let dumped = 0; CH.depositNamed = async (b, o) => { const n = inv.length; inv = inv.filter(i => !o.pick(i)); dumped += n - inv.length; };
  const b = create({ bot, id: 1, db, sharpBooks: () => sharp, goals: {}, walk: () => {}, log: (l, m) => log.push(m), now: () => clock, shared: () => ({ jobs: kits ? { kits } : {}, anvil: { config: () => ({ anvil: { x: 1, y: 2, z: 3 } }) }, storage: { sources: () => stored.map(desc => ({ chest: { id: 1 }, desc })) } }) });
  return { b, bot, log, calls, inv: () => inv, tick: ms => { clock += ms; }, dumped: () => dumped };
}

test("1.5.3: a second booster for the same bot within 10 minutes doesn't read storage again; another bot does", async t => {
  const x = setup(t, { carried: [sword(15, 5)], stored: [book(5)], combine: () => { throw new Error("no"); } });
  let reads = 0; const shared = () => ({ jobs: {}, anvil: { config: () => ({ anvil: { x: 1, y: 2, z: 3 } }) }, storage: { sources: () => { reads++; return []; } } });
  const make = (bot, clock) => create({ bot, id: 1, db: null, sharpBooks: () => true, goals: {}, walk: () => {}, log: () => {}, now: () => clock, shared });
  assert.equal(await make(x.bot, 1e9).step(), false); assert.equal(reads, 1, "the first booster looks");
  assert.equal(await make(x.bot, 1e9 + 60000).step(), false); assert.equal(reads, 1, "a new booster for the same bot a minute later doesn't");
  assert.equal(await make(x.bot, 1e9 + 11 * 60000).step(), false); assert.equal(reads, 2, "11 minutes later it looks again");
  const other = { ...x.bot }; assert.equal(await make(other, 1e9 + 11 * 60000).step(), false); assert.equal(reads, 3, "another bot looks at once");
});

test("XP Boost: best book from storage goes on the sword, Sharpness stays", async t => {
  const x = setup(t, { carried: [sword(15, 0)], stored: [book(1), book(3), book(2)], combine: (s, b) => ({ status: "done", cost: 12, result: sword(15, x.b.bookOf(b).lv) }) });
  assert.equal(x.b.bookOf(book(3)).lv, 3, x.log.join("\n")); assert.ok(await x.b.step());
  assert.deepEqual([S.best(x.inv(), registry).xp, S.best(x.inv(), registry).sharp], [3, 15], x.log.join("\n"));
  assert.equal(await x.b.step(), false, "books below its level don't help"); assert.equal(x.calls.length, 1);
});

test("XP Boost: too few levels = farms on to what the anvil asks; a refusal rests for hours and puts the book away", async t => {
  let ok = false; const x = setup(t, { carried: [sword(15, 0)], stored: [book(3)], level: 10, combine: () => ok ? { status: "done", cost: 25, result: sword(15, 3) } : { status: "need-level", cost: 25 } });
  await x.b.step(); assert.equal(x.b.wantsLevel(), 25); assert.equal(await x.b.step(), false); x.bot.experience.level = 25; ok = true; assert.ok(await x.b.step()); assert.equal(S.best(x.inv(), registry).xp, 3); assert.equal(x.b.wantsLevel(), 0);
  const y = setup(t, { carried: [sword(15, 3)], stored: [book(3)], combine: () => ({ status: "done", result: sword(15, 3) }) });
  await y.b.step(); assert.equal(y.dumped(), 1); y.tick(3600000); assert.equal(await y.b.step(), false);
});

test("XP Boost: no sword, low level or nothing to put on = stays at the farm", async t => {
  const none = () => { throw new Error("no"); };
  for (const o of [{ carried: [] , stored: [book(3)] }, { carried: [sword(15, 0)], stored: [book(3)], level: 2 }, { carried: [sword(15, 0)] }, { carried: [sword(15, 5)], stored: [book(5)] }]) assert.equal(await setup(t, { ...o, combine: none }).b.step(), false);
});

const sbook = n => ({ name: "enchanted_book", count: 1, stackSize: 1, components: [{ type: "stored_enchantments", data: { enchantments: [{ id: "sharpness", level: n }] } }] });
test("Sharpness above 8 goes on a sword that has XP Boost: the highest book, XP Boost first, never on a kit's piece", async t => {
  const on = (s, b) => { const r = S.rate(s, registry), k = sbookLv(b); return { status: "done", cost: 20, result: k ? sword(k, r.xp) : sword(r.sharp, 5) }; };
  const sbookLv = b => b.components[0].type === "stored_enchantments" ? b.components[0].data.enchantments[0].level : 0;
  const x = setup(t, { carried: [sword(5, 5)], stored: [sbook(8), sbook(10), sbook(15)], combine: on });
  assert.ok(await x.b.step()); assert.deepEqual([S.best(x.inv(), registry).sharp, S.best(x.inv(), registry).xp], [15, 5], x.log.join("\n")); assert.equal(await x.b.step(), false);
  const y = setup(t, { carried: [sword(12, 0)], stored: [sbook(15), book(5)], combine: on });
  await y.b.step(); assert.deepEqual([S.best(y.inv(), registry).sharp, S.best(y.inv(), registry).xp], [12, 5]); await y.b.step(); assert.equal(S.best(y.inv(), registry).sharp, 15);
  for (const o of [{ carried: [sword(5, 5)], stored: [sbook(8)] }, { carried: [sword(12, 5)], stored: [sbook(13)] }, { carried: [sword(5, 5)], stored: [sbook(15)], kits: { making: () => true } }, { carried: [sword(5, 5)], stored: [sbook(15)], sharp: false }]) assert.equal(await setup(t, { ...o, combine: on }).b.step(), false);
});
test("Sharpness needs more levels: the farm goes on to them, then the book goes on", async t => {
  let ok = false; const x = setup(t, { carried: [sword(5, 5)], stored: [sbook(15)], level: 8, combine: () => ok ? { status: "done", cost: 22, result: sword(15, 5) } : { status: "need-level", cost: 22 } });
  await x.b.step(); assert.equal(x.b.wantsLevel(), 22); assert.equal(x.b.due(), false); x.bot.experience.level = 22; ok = true; assert.equal(x.b.due(), true); await x.b.step(); assert.equal(S.best(x.inv(), registry).sharp, 15); assert.equal(x.b.due(), false);
});
test("a Sharpness book in the enchantment's own chest is found too", async t => {
  const { DatabaseSync } = require("node:sqlite"), db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE chests(id,x,y,z,name,detected_name,role,enabled); CREATE TABLE chest_contents(chest_id,slot,count,item_name,item_json)");
  db.exec("INSERT INTO chests VALUES(333,1,2,3,'Auto chest','Sharpness','destination',1),(5,1,2,3,'Alex','Alex','destination',1)");
  for (const [c, n] of [[333, 14], [5, 15]]) db.prepare("INSERT INTO chest_contents VALUES(?,0,1,'enchanted_book',?)").run(c, JSON.stringify(sbook(n)));
  const x = setup(t, { carried: [sword(5, 5)], stored: [], combine: () => ({}), db });
  const b = x.b.find(S.best(x.inv(), registry)); assert.deepEqual([b.lv, b.chest.id], [14, 333], "never from someone's own chest");
});
