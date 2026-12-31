// Controller tests with fake job plugins (no Minecraft).
const test = require("node:test");
const assert = require("node:assert");
const Database = require("better-sqlite3");
const storeMod = require("../src/store");
const { createController } = require("../src/controller");

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

function setup({ bots = [{ id: 1, name: "Fisher" }, { id: 2, name: "Miner" }, { id: 9, name: "Storage" }] } = {}) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const store = storeMod.create(db);
  store.setConfig({ resumeDelaySeconds: 0, cooldownMinutes: 10, roundToStack: false });
  const events = [];
  const holders = { fishing: new Set(), gathering: new Set(), crafting: new Set(), smelting: new Set(), trading: new Set() };
  const pos = { clone: () => ({ x: 5, y: 64, z: 5 }) };
  const live = new Map(bots.map(b => [b.id, { entity: { position: pos }, inventory: { emptySlotCount: () => 30 }, registry: null }]));
  const shared = {
    jobs: {
      fishing: { label: "Fishing", kind: "ongoing", has: id => holders.fishing.has(id), pause: async id => events.push(`pause fishing ${id}`), resume: (id, o) => events.push(`resume fishing ${id} ${o.back ? "back" : ""}`) },
      gathering: { label: "Gathering", kind: "ongoing", has: id => holders.gathering.has(id), pause: async id => events.push(`pause gathering ${id}`), resume: id => events.push(`resume gathering ${id}`) },
      crafting: { label: "Crafting", kind: "on-demand", has: id => holders.crafting.has(id) },
      smelting: { label: "Smelting", kind: "on-demand", has: id => holders.smelting.has(id) },
      trading: { label: "Emerald trading", has: id => holders.trading.has(id) }
    },
    homeDump: { run: async (id, bot, reason) => { events.push(`dump ${id} (${reason})`); return { ok: true }; } },
    gathering: {
      canGather: item => ["cobblestone", "coal", "raw_iron", "oak_log", "sand"].includes(item),
      collect: async (id, o) => { events.push(`collect ${id} ${o.count} ${o.item}`); await tick(5); return { ok: true, got: o.count }; },
      cancelCollect: () => true
    },
    smelting: {
      inputFor: item => ({ iron_ingot: "raw_iron", glass: "sand", stone: "cobblestone" })[item] || null,
      orders: new Map(), next: 1,
      order(item, count, { ref }) { const id = this.next++; this.orders.set(id, { status: "waiting", collected: 0, amount: count, ref }); return { id }; },
      orderStatus(id) { return this.orders.get(id) || null; }
    }
  };
  const c = createController({ store, shared: () => shared, bots: () => bots, botOf: id => live.get(id) || null, storageBotId: () => 9 });
  return { db, store, c, shared, holders, events, live };
}

test("Strict bots keep one job; Auto bots add on-demand jobs to one ongoing job", () => {
  const { c, store, holders } = setup();
  holders.fishing.add(1);
  assert.match(c.allows(1, "crafting"), /Strict bot with the Fishing job/);
  store.setBot(1, { mode: "auto" });
  assert.equal(c.allows(1, "crafting"), null);
  assert.match(c.allows(1, "gathering"), /one ongoing job at a time/);
  holders.crafting.add(1);
  assert.equal(c.allows(1, "smelting"), null);
  // Trading can't be paused: it can't share a bot.
  holders.trading.add(2); store.setBot(2, { mode: "auto" });
  assert.match(c.allows(2, "crafting"), /can't be paused/);
  // A bot with no job may take anything.
  assert.equal(c.allows(3, "fishing"), null);
});

test("a request pauses the ongoing job, dumps at home, and resumes it afterwards", async () => {
  const { c, store, holders, events } = setup();
  holders.fishing.add(1); holders.crafting.add(1); store.setBot(1, { mode: "auto" });
  const lease = await c.acquire(1, "crafting", { reason: "crafting order #4" });
  assert.deepEqual(events, ["pause fishing 1", "dump 1 (crafting order #4)"]);
  assert.equal(c.busy(1), true);
  lease.release();
  await tick(10);
  assert.deepEqual(events.slice(2), ["resume fishing 1 back"]);
  assert.equal(c.busy(1), false);
});

test("a second request waits its turn, and the job resumes only after the last one", async () => {
  const { c, store, holders, events } = setup();
  holders.fishing.add(1); store.setBot(1, { mode: "auto" });
  const a = await c.acquire(1, "crafting", { reason: "A", dump: false });
  let got = false;
  const pb = c.acquire(1, "smelting", { reason: "B", dump: false }).then(l => { got = true; return l; });
  await tick(5);
  assert.equal(got, false);
  a.release();
  const b = await pb;
  assert.equal(events.filter(e => e.startsWith("resume")).length, 0);
  assert.equal(events.filter(e => e.startsWith("pause")).length, 1);
  b.release(); await tick(10);
  assert.deepEqual(events.filter(e => e.startsWith("resume")), ["resume fishing 1 back"]);
});

test("Strict bots are never paused or sent home", async () => {
  const { c, holders, events } = setup();
  holders.crafting.add(1);
  const l = await c.acquire(1, "crafting", { reason: "x" });
  l.release(); await tick(5);
  assert.deepEqual(events, []);
});

test("loop guards: chain, depth, shared requests and cooldown", () => {
  const { c, store } = setup();
  const a = c.request({ kind: "gather", item: "cobblestone", count: 8, from: "crafting", ref: "crafting:1", chain: ["craft:furnace"] });
  assert.ok(a.ok);
  // Another order needing cobblestone shares the request (counts add up); the same order again doesn't add.
  const b = c.request({ kind: "gather", item: "cobblestone", count: 8, from: "crafting", ref: "crafting:2", chain: ["craft:furnace"] });
  assert.equal(b.request.id, a.request.id); assert.equal(b.request.count, 16);
  const b2 = c.request({ kind: "gather", item: "cobblestone", count: 4, from: "crafting", ref: "crafting:2" });
  assert.equal(b2.request.count, 16);
  // An item already in the chain is never asked for again.
  const loop = c.request({ kind: "smelt", item: "iron_ingot", count: 1, from: "smelting", chain: ["craft:hopper", "smelt:iron_ingot"] });
  assert.equal(loop.ok, false); assert.match(loop.reason, /further up this chain/);
  const deep = c.request({ kind: "gather", item: "sand", count: 1, from: "x", chain: ["a", "b", "c"] });
  assert.equal(deep.ok, false); assert.match(deep.reason, /limit is 3/);
  // A failed item isn't asked for again during the cooldown.
  store.update(a.request.id, { status: "failed", message: "no stone found" });
  const again = c.request({ kind: "gather", item: "cobblestone", count: 8, from: "crafting", ref: "crafting:3" });
  assert.equal(again.ok, false); assert.equal(again.cooldown, true); assert.match(again.reason, /asking again in 10 min/);
});

test("crafting's missing items: blocks are gathered, smelted items ordered, others refused", () => {
  const { c } = setup();
  const r = c.supply({ from: "crafting order #1", ref: "crafting:1", items: [["cobblestone", 8], ["iron_ingot", 5]], chain: ["craft:x"] });
  assert.deepEqual(r.requests.map(x => `${x.kind} ${x.item} ${x.count}`), ["gather cobblestone 8", "smelt iron_ingot 5"]);
  const bad = c.supply({ from: "crafting order #2", ref: "crafting:2", items: [["diamond_block", 1]], chain: ["craft:x"] });
  assert.equal(bad.refused.length, 1); assert.match(bad.refused[0].reason, /nothing can gather or smelt diamond_block/);
});

test("smelting asks for coal, but its own rules never send anyone for their input", () => {
  const { c } = setup();
  const fuel = c.need({ kind: "fuel", count: 32 });
  assert.ok(fuel.ok); assert.equal(fuel.request.item, "coal"); assert.equal(fuel.request.kind, "gather");
  assert.ok(c.need({ kind: "fuel" }).already, "only one coal request at a time");
  const own = c.need({ kind: "input", item: "raw_iron", count: 64, ref: null });
  assert.equal(own.ok, false);
  // A smelting order that crafting asked for may ask for its input.
  const s = c.request({ kind: "smelt", item: "iron_ingot", count: 5, from: "crafting", chain: ["craft:hopper"] });
  const input = c.need({ kind: "input", item: "raw_iron", count: 5, ref: `controller:${s.request.id}` });
  assert.ok(input.ok); assert.deepEqual(input.request.chain, ["craft:hopper", "smelt:iron_ingot"]);
  // ...but raw iron can't loop back to iron ingots.
  const back = c.request({ kind: "smelt", item: "iron_ingot", count: 5, from: "x", chain: input.request.chain });
  assert.equal(back.ok, false);
});

test("a gathering request runs on an Auto gathering bot, which goes back to its own job", async () => {
  const { c, store, holders, events } = setup();
  holders.gathering.add(2); store.setBot(2, { mode: "auto" });
  holders.fishing.add(1);   // Strict fisher: never picked
  const r = c.request({ kind: "gather", item: "cobblestone", count: 8, from: "crafting", ref: "crafting:1" }).request;
  await c.tick();
  await tick(30);
  assert.equal(store.request(r.id).status, "done");
  assert.deepEqual(events, ["pause gathering 2", "collect 2 8 cobblestone", "resume gathering 2"]);
});

test("no Auto gathering bot: the request waits", async () => {
  const { c, store, holders } = setup();
  holders.gathering.add(2);   // Strict
  const r = c.request({ kind: "gather", item: "coal", count: 8, from: "smelting" }).request;
  await c.tick();
  assert.equal(store.request(r.id).status, "queued");
  assert.match(store.request(r.id).message, /Waiting for an Auto bot/);
  store.setBot(1, { mode: "auto", gatherRequests: true });   // a fishing bot that also takes requests
  await c.tick(); await tick(30);
  assert.equal(store.request(r.id).status, "done");
});

test("a smelting request becomes a smelting order and finishes with it", async () => {
  const { c, store, shared } = setup();
  const r = c.request({ kind: "smelt", item: "iron_ingot", count: 5, from: "crafting" }).request;
  await c.tick();
  const ext = store.request(r.id).ext;
  assert.ok(ext.ruleId);
  assert.equal(shared.smelting.orders.get(ext.ruleId).ref, `controller:${r.id}`);
  shared.smelting.orders.get(ext.ruleId).collected = 3;
  await c.tick();
  assert.match(store.request(r.id).message, /3 \/ 5/);
  Object.assign(shared.smelting.orders.get(ext.ruleId), { status: "done", collected: 5 });
  await c.tick();
  assert.equal(store.request(r.id).status, "done");
});

test("two gathering requests at once go to the same bot together under one pause (gathering 1.6.3 canJoin)", async () => {
  const { c, store, holders, events, shared } = setup();
  holders.gathering.add(2); store.setBot(2, { mode: "auto" });
  shared.gathering.canJoin = () => true;
  shared.gathering.collect = async (id, o) => { events.push(`collect ${id} ${o.count} ${o.item}`); await tick(o.item === "raw_iron" ? 30 : 5); return { ok: true, got: o.count }; };
  const a = c.request({ kind: "gather", item: "cobblestone", count: 8, from: "crafting", ref: "crafting:1" }).request;
  const b = c.request({ kind: "gather", item: "raw_iron", count: 3, from: "crafting", ref: "crafting:1" }).request;
  await c.tick();
  await tick(10);
  assert.equal(store.request(a.id).status, "done");
  assert.equal(store.request(b.id).status, "running");
  assert.ok(!events.includes("resume gathering 2"), "the job stays paused while the second request runs");
  await tick(60);
  assert.equal(store.request(b.id).status, "done");
  assert.deepEqual(events, ["pause gathering 2", "collect 2 8 cobblestone", "collect 2 3 raw_iron", "resume gathering 2"]);
});

test("items already delivered for the same ref aren't asked for again (raw iron gathered, waiting to be smelted)", async () => {
  const { c, store } = setup();
  const s = c.request({ kind: "smelt", item: "iron_ingot", count: 5, from: "crafting", chain: ["craft:piston"] }).request;
  const first = c.need({ kind: "input", item: "raw_iron", count: 5, ref: `controller:${s.id}` });
  assert.ok(first.ok);
  store.update(first.request.id, { status: "done", got: 5 });
  // Smelting still sees no raw iron in storage (it's in the dumpchest): no second trip.
  const again = c.need({ kind: "input", item: "raw_iron", count: 5, ref: `controller:${s.id}` });
  assert.ok(again.ok); assert.ok(again.already);
  assert.equal(store.open().filter(r => r.item === "raw_iron").length, 0);
  // Asking for more than was delivered asks only for the rest.
  const more = c.need({ kind: "input", item: "raw_iron", count: 8, ref: `controller:${s.id}` });
  assert.equal(more.request.count, 3);
});

test("supply is all or nothing; cooldown items come back marked for later", () => {
  const { c, store } = setup();
  const r = c.supply({ from: "crafting order #1", ref: "crafting:1", items: [["cobblestone", 4], ["iron_ingot", 1], ["diamond_block", 1]], chain: ["craft:x"] });
  assert.equal(r.requests.length, 0);
  assert.equal(store.open().length, 0, "the cobblestone and iron requests were cancelled again");
  // Cobblestone failed a minute ago: iron is still asked for, cobblestone comes back as cooldown.
  const f = store.add({ kind: "gather", item: "cobblestone", count: 4, origin: "x" }); store.update(f.id, { status: "failed", message: "x" });
  const r2 = c.supply({ from: "crafting order #2", ref: "crafting:2", items: [["cobblestone", 4], ["iron_ingot", 1]], chain: ["craft:piston"] });
  assert.deepEqual(r2.requests.map(x => x.item), ["iron_ingot"]);
  assert.equal(r2.refused[0].cooldown, true);
  // Planks are never gathered (that means breaking builds).
  assert.equal(c.routeFor("oak_planks"), null);
});

test("a restart and a manual resend clear the cooldown; automatic requests keep it", async () => {
  const { c, store, shared } = setup();
  const f = c.request({ kind: "gather", item: "coal", count: 8, from: "smelting" }).request;
  store.update(f.id, { status: "failed", message: "no coal found" });
  assert.equal(c.request({ kind: "gather", item: "coal", count: 8, from: "smelting" }).ok, false, "automatic: cooldown");
  // A restart: a new controller on the same saved requests starts without cooldowns.
  await tick(1100);
  const c2 = createController({ store, shared: () => shared, bots: () => [], botOf: () => null, storageBotId: () => 9 });
  const after = c2.request({ kind: "gather", item: "coal", count: 8, from: "smelting" });
  assert.ok(after.ok);
  store.update(after.request.id, { status: "failed", message: "again" });
  assert.equal(c2.request({ kind: "gather", item: "coal", count: 8, from: "smelting" }).ok, false, "fails after the restart count again");
  // Sending it again by hand clears the cooldown and queues the same request.
  const r = c2.retry(after.request.id);
  assert.equal(r.status, "queued");
  assert.equal(store.request(after.request.id).status, "queued");
});

test("a fresh ask ignores the on-its-way credit", () => {
  const { c, store } = setup();
  const a = c.supply({ from: "crafting order #1", ref: "crafting:1", items: [["cobblestone", 8]] }).requests[0];
  store.update(a.id, { status: "done", got: 8 });
  assert.equal(c.supply({ from: "crafting order #1", ref: "crafting:1", items: [["cobblestone", 8]] }).requests[0].id, a.id, "credited");
  const b = c.supply({ from: "crafting order #1", ref: "crafting:1", items: [["cobblestone", 8]], fresh: true }).requests[0];
  assert.notEqual(b.id, a.id); assert.equal(b.count, 8); assert.equal(b.status, "queued");
});

test("a stalled smelting order: the controller asks for its input, or nudges smelting when the input is in storage", async () => {
  const { c, store, shared } = setup();
  const r = c.request({ kind: "smelt", item: "iron_ingot", count: 51, from: "crafting", chain: ["craft:piston"] }).request;
  await c.tick();
  const ruleId = store.request(r.id).ext.ruleId;
  Object.assign(shared.smelting.orders.get(ruleId), { note: "nothing to smelt in storage", loaded: 0 });
  await c.tick();
  const child = store.open().find(x => x.item === "raw_iron");
  assert.ok(child, "raw iron requested by the controller itself");
  assert.equal(child.count, 51);
  assert.deepEqual(child.chain, ["craft:piston", "smelt:iron_ingot"]);
  assert.match(store.request(r.id).message, /asked for 51 raw_iron/);
  // The raw iron arrives in storage but smelting doesn't move: it gets a nudge, no second gather.
  store.update(child.id, { status: "done", got: 51 });
  let kicks = 0; shared.smelting.kick = () => { kicks++; };
  shared.storage = { stock: n => n === "raw_iron" ? 51 : 0, totals: n => n === "raw_iron" ? 51 : 0 };
  await c.tick();
  assert.equal(kicks, 1);
  assert.equal(store.open().filter(x => x.item === "raw_iron").length, 0);
  assert.match(store.request(r.id).message, /in storage; waiting for the smelting bot/);
});

test("gathering requests round up to whole 64s; smelting keeps the exact amount", () => {
  const { c, store } = setup();
  store.setConfig({ roundToStack: true });
  assert.equal(c.request({ kind: "smelt", item: "iron_ingot", count: 1, from: "crafting", ref: "crafting:1" }).request.count, 1);
  assert.equal(c.request({ kind: "gather", item: "cobblestone", count: 70, from: "crafting", ref: "crafting:1" }).request.count, 128);
  // Another order sharing it: 128 + 10 -> 192.
  assert.equal(c.request({ kind: "gather", item: "cobblestone", count: 10, from: "crafting", ref: "crafting:2" }).request.count, 192);
});

test("messages between jobs: tell reaches every listener and is kept for the page", () => {
  const store = storeMod.create(new Database(":memory:"));
  const c = createController({ store, bots: () => [{ id: 3, name: "anvilbot" }] });
  const got = [];
  const off = c.listen("book-taken", d => got.push(d));
  const n = c.tell("book-taken", { enchant: "Mending", levels: { 1: 2 }, count: 2, from: { kind: "chest", name: "Mending", x: 1, y: 2, z: 3 }, by: 3 });
  assert.equal(n, 1); assert.equal(got.length, 1);
  assert.match(c.view().messages[0].text, /anvilbot took 2 Mending books \(2x level 1\) from the "Mending" chest at 1, 2, 3/);
  off(); assert.equal(c.tell("book-taken", { enchant: "X", count: 1 }), 0);
});

test("a bot that another job offers gathers what was asked for, Strict or not, and goes back to that job", async () => {
  const { c, store, holders, events, shared } = setup(); let idle = false;
  holders.gathering.add(2);   // Strict, so it takes no requests itself
  shared.jobs.building = { label: "Base building", kind: "ongoing", has: id => id === 1, pause: async id => events.push(`pause building ${id}`), resume: id => events.push(`resume building ${id}`), gatherHelper: id => idle && id === 1 };
  const r = c.request({ kind: "gather", item: "cobblestone", count: 8, from: "crafting", ref: "crafting:1" }).request;
  await c.tick(); await tick(30); assert.deepEqual(events, [], "nobody is offered yet");
  idle = true; await c.tick(); await tick(40);
  assert.equal(store.request(r.id).status, "done"); assert.deepEqual(events, ["pause building 1", "collect 1 8 cobblestone", "resume building 1"]);
});

test("1.2.1: a bot that another thread runs shows as online, and gets no requests", async () => {
  const bots = [{ id: 1, name: "Here" }, { id: 2, name: "Elsewhere", state: { status: "online" } }, { id: 3, name: "Gone", state: { status: "offline" } }, { id: 9, name: "Storage" }];
  const { c, store, holders, live, events } = setup({ bots }); live.delete(2); live.delete(3); holders.gathering.add(2); store.setBot(2, { mode: "auto" });
  assert.deepEqual(c.view().bots.map(b => [b.name, b.online]), [["Here", true], ["Elsewhere", true], ["Gone", false], ["Storage", true]]);
  c.request({ kind: "gather", item: "cobblestone", count: 64, from: "test", ref: "t:1" }); c.tick(); await tick(20);
  assert.deepEqual(events, [], "it can't be steered from here"); assert.match(store.requests(1)[0].message, /Waiting for an Auto bot/);
});
