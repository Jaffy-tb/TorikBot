// 1.1.43: a piece a helper stored for one order is that order's, a stored piece that is gone is made again,
// and an order that can't go on lets the next one have its turn.
const test = require("node:test");
const assert = require("node:assert");
const { createRunner, newTeam } = require("../src/runner");
const lib = require("../src/core-lib");
const { ench, book, memDb, mkStore, fakeBot, goals, sharedFor } = require("./fake-bot");
const MIN = 60000, SWORD = "diamond_sword|sharpness:5";
const eff = (name, ...more) => ({ name, count: 1, stackSize: 1, components: [ench("enchantments", [["sharpness", 5], ...more])] });
const tool = (name, item) => ({ name, item, enchants: [{ name: "Sharpness", level: 5 }] });

// Orders of one tool each. chest = what storage holds (and its index), drop = the drop-off chest.
function setup(t, { orders = ["Sword", "Sword"], count = 1, chest = [], drop = [], items = [], start = false, helper = false } = {}) {
  const clock = { t: 1e12 }, bot = fakeBot({ items }), db = memDb(), s = mkStore(db), out = [], logs = [];
  const gear = { Sword: s.saveGear(tool("Sword", "diamond_sword")), Helmet: s.saveGear(tool("Helmet", "diamond_helmet")) };
  const list = orders.map(n => s.addOrder({ type: "gear", ref: gear[n].id, count }));
  for (const o of list) if (count > 1) s.updateOrder(o.id, { count });
  const CH = lib("trade").chests, real = { ...CH }; t.after(() => Object.assign(CH, real));
  CH.indexRows = (_, n, { roles = ["storage"] } = {}) => (roles.includes("dropoff") ? drop : chest).filter(x => x.name === n).map((item, i) => ({ chest: { id: 1, x: 0, y: 64, z: 0 }, slot: i, count: 1, item }));
  CH.takeFromNetwork = async (b, { item, pick }) => {
    const i = chest.findIndex(x => x.name === item && pick(x)); if (i < 0) return { got: 0, problems: [] };
    const slot = bot.inventory.slots.findIndex((x, j) => j >= 9 && !x); bot.inventory.slots[slot] = { ...chest.splice(i, 1)[0], slot }; return { got: 1, problems: [] };
  };
  CH.depositNamed = async (b, { pick }) => { const inv = b.inventory.slots; let n = 0; for (let i = 9; i < 45; i++) if (inv[i] && pick(inv[i])) { out.push(inv[i]); inv[i] = null; n++; } return { stored: n, left: 0, problems: [] }; };
  const sh = sharedFor(bot, { storage: { stock: () => 0 } });
  const team = newTeam(), r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh, napScale: 0.001, now: () => start ? Date.now() : clock.t, team, helper, log: (l, m) => logs.push(m) });
  if (!start) r._start();
  const stored = (o, k = SWORD, unit = 0, by = 2) => team.claims.set(`${o.id}:${unit}:0`, { by, name: "Helper", state: "stored", k });
  return { clock, bot, s, r, team, chest, drop, out, logs, stored, list, of: i => s.orders().find(o => o.id === list[i].id) };
}

test("the piece stored for one order isn't counted for or taken by another, the order it's for gets it", async t => {
  const x = setup(t, { chest: [eff("diamond_sword")] });
  x.stored(x.list[0]);
  assert.equal(await x.r._runOrder(x.of(1)), "waiting", "the second order has no sword of its own");
  assert.equal(x.chest.length, 1);
  assert.equal(await x.r._runOrder(x.of(0)), "done");
  assert.deepEqual([x.chest.length, x.out.length, x.team.claims.size], [0, 1, 0]);
});

test("two stored, one there: the first has it; with a spare one the other order takes just that", async t => {
  const x = setup(t, { chest: [eff("diamond_sword")] });
  x.stored(x.list[0]); x.stored(x.list[1]);
  assert.equal(await x.r._runOrder(x.of(1)), "later");
  assert.match(x.of(1).message, /waiting for Sword \(Helper put it in storage/);
  assert.equal(x.chest.length, 1);
  assert.equal(await x.r._runOrder(x.of(0)), "done");
  const y = setup(t, { chest: [eff("diamond_sword"), eff("diamond_sword")] });
  y.stored(y.list[0]);
  assert.equal(await y.r._runOrder(y.of(1)), "done");
  assert.equal(await y.r._runOrder(y.of(0)), "done");
});

test("a helper leaves alone what is stored for another piece", t => {
  const x = setup(t, { chest: [eff("diamond_sword")], items: [], helper: true });
  x.stored(x.list[0], SWORD, 0, 3);
  assert.equal(x.r._findWork(), null, "no sword and no book for the second order");
  x.chest.push({ name: "diamond_sword", count: 1, components: [] }, book("sharpness", 5));
  assert.equal(x.r._findWork().o.id, x.list[1].id);
});

test("a helper's claim says which piece it stored", async t => {
  const x = setup(t, { orders: ["Sword"], items: [eff("diamond_sword")], helper: true }), o = x.of(0), g = x.r._piecesOf(o)[0];
  x.team.claims.set(`${o.id}:0:0`, { by: 1, name: "Helper", state: "holding", o: o.id, g, k: SWORD });
  assert.equal(await x.r._handOver(), true);
  assert.deepEqual([x.team.claims.get(`${o.id}:0:0`).state, x.team.claims.get(`${o.id}:0:0`).k, x.out.length], ["stored", SWORD, 1]);
});

test("a stored piece that is gone is made again after 5 minutes, or 10 when it never got there, 30 in the drop-off chest", async t => {
  for (const [seen, drop, wait] of [[true, false, 5], [false, false, 10], [true, true, 30]]) {
    const x = setup(t, { orders: ["Sword"], chest: [], drop: drop ? [eff("diamond_sword")] : [] });
    x.stored(x.list[0]); if (seen) x.team.claims.get(`${x.list[0].id}:0:0`).seen = true;
    assert.equal(await x.r._runOrder(x.of(0)), "later");
    x.clock.t += (wait - 1) * MIN; assert.equal(await x.r._runOrder(x.of(0)), "later", `still waits after ${wait - 1} min`);
    x.clock.t += MIN; assert.equal(await x.r._runOrder(x.of(0)), "waiting");
    assert.equal(x.team.claims.size, 0);
    assert.match(x.of(0).message, /Diamond Sword|diamond_sword/i, "it asks for a new sword");
    assert.ok(x.logs.some(m => /hasn't been there for \d+ minutes; it is made again/.test(m)));
  }
  // Back in time: the count starts over.
  const x = setup(t, { orders: ["Sword"] }); x.stored(x.list[0]);
  await x.r._runOrder(x.of(0)); x.clock.t += 9 * MIN; x.chest.push(eff("diamond_sword"));
  assert.equal(await x.r._runOrder(x.of(0)), "done");
});

test("claims of orders that are gone or done, of packed kits and of a bot that left hold nothing", async t => {
  const x = setup(t, { orders: ["Sword", "Sword", "Sword"], chest: [eff("diamond_sword")] });
  x.stored(x.list[0]); x.s.updateOrder(x.list[0].id, { status: "done" });
  x.stored(x.list[1]); x.s.removeOrder(x.list[1].id);
  x.team.claims.set(`${x.list[2].id}:0:0`, { by: 5, name: "Gone", state: "holding", k: SWORD }); x.team.alive = id => id !== 5;
  assert.equal(await x.r._runOrder(x.of(2)), "later"); assert.equal(x.team.claims.size, 1);
  x.clock.t += 9 * MIN; assert.equal(await x.r._runOrder(x.of(2)), "later");
  x.clock.t += MIN; assert.equal(await x.r._runOrder(x.of(2)), "done");
});

test("a stored piece it can't take is made again after three tries", async t => {
  const x = setup(t, { orders: ["Sword"], chest: [eff("diamond_sword")] }); x.stored(x.list[0]);
  lib("trade").chests.takeFromNetwork = async () => ({ got: 0, problems: [] });
  for (const n of [1, 1, 0]) { assert.equal(await x.r._runOrder(x.of(0)), "later"); assert.equal(x.team.claims.size, n); }
});

test("while the first order waits for a helper's piece the next one is made, then the first (a whole run)", async t => {
  const x = setup(t, { orders: ["Sword", "Helmet"], chest: [eff("diamond_helmet")], start: true });
  x.team.claims.set(`${x.list[0].id}:0:0`, { by: 2, name: "Helper", state: "working" });
  let ticks = 0; const iv = setInterval(() => ticks++, 10); t.after(() => { clearInterval(iv); x.r.stop(); });
  x.r.start();
  const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(f(), JSON.stringify(x.s.orders().map(o => [o.status, o.message]))); };
  await until(() => x.of(1).status === "done");
  assert.equal(x.of(0).status, "queued"); assert.match(x.of(0).message, /Helper is making it/);
  await new Promise(r => setTimeout(r, 200)); assert.ok(ticks > 10, "the rest of the program runs on");
  x.chest.push(eff("diamond_sword")); x.stored(x.list[0]);
  await until(() => x.of(0).status === "done");
});
