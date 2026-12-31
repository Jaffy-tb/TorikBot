// Who goes first on the crafting bot, and rule orders that are made in parts (1.10.0), with the real order queue.
const test = require("node:test"), assert = require("node:assert"), Database = require("better-sqlite3");
const storeMod = require("../src/store");
const { RULE_TURN_MS } = require("../src/turns");
const { setup } = require("./world");
let onWait = () => {};
require("../src/core-lib").speed().wait = async () => { onWait(); };

const many = (name, stacks) => Array(stacks).fill([name, 64]);
const RULE = { id: "r1", type: "all", output: "diamond_block", keep: 0, enabled: true };
function world({ chests, rules = [RULE], partMs = 0, ...rest }) {
  const S = { t: 1e12, db: new Database(":memory:"), opened: [] };
  S.db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const w = setup({ source: "network", chests, now: () => S.t, onOpen: what => { S.opened.push(what); if (what === "crafting table") S.t += partMs; S.onOpen?.(what); }, realStore: () => (S.store = storeMod.create(S.db)), ...rest });
  S.store.setConfig({ botId: 1, table: { x: 3, y: 64, z: 0 }, clickDelayMs: 50 });
  S.db.prepare("INSERT OR REPLACE INTO settings VALUES ('crafting_rules',?)").run(JSON.stringify(rules));
  let worker = w.worker;
  return Object.assign(S, { w, tick: () => worker.tick(), stop: () => worker.stop(), notes: () => worker.ruleNotes(),
    restart(db) { if (db) S.db = db; w.seen.online = true; worker = w.start(); },
    rule: count => S.store.add("diamond_block", count, { id: "r1", type: "all", reserve: {} }),
    get: o => S.store.order(o.id), inDump: n => w.count(w.dump, n), carried: n => w.count(w.bot.inventory.slots, n),
    // Every diamond is still a diamond or in a block, wherever it is.
    diamonds: () => [w.dump, w.bot.inventory.slots, ...w.net.map(c => c.slots)].reduce((a, s) => a + w.count(s, "diamond") + 9 * w.count(s, "diamond_block"), 0) });
}
// Runs fn once while the bot crafts: at the table's fifth pause, or as soon as the first blocks are made.
function midCraft(s, when, fn) {
  let at = false, n = 0;
  s.onOpen = what => { at = what === "crafting table"; };
  onWait = () => { if (at && (when === "early" ? ++n === 5 : s.carried("diamond_block"))) { onWait = () => {}; s.onOpen = null; fn(); } };
}

test("a kit's order goes after the running part, then the rule carries on where it stopped", async () => {
  const s = world({ chests: [{ items: many("diamond", 27) }, { items: [...many("diamond", 20), ["oak_log", 10]] }] });
  const big = s.rule(300);
  let kit; midCraft(s, "early", () => { kit = s.store.add("chest", 2, null, "kits"); });
  await s.tick();
  const part = s.get(big).made;
  assert.equal(s.get(big).status, "queued", s.get(big).message);
  assert.ok(part > 0 && part < 300, `a part of ${part}`);
  assert.match(s.get(big).message, new RegExp(`Order #${kit.id} goes first; this one carries on after it \\(${part} of 300 made\\)`));
  assert.deepEqual(s.store.orders().map(o => o.id), [kit.id, big.id], "the page shows them in the order they run");
  await s.tick();
  assert.equal(s.get(kit).status, "done", s.get(kit).message);
  assert.equal(s.get(big).made, part);
  await s.tick();
  assert.equal(s.get(big).status, "done", s.get(big).message);
  assert.equal(s.inDump("diamond_block"), 300);
  assert.equal(s.diamonds(), 47 * 64);
});

test("orders keep their order among themselves, and an order from a person isn't cut up", async () => {
  const s = world({ chests: [{ items: many("oak_planks", 27) }], rules: [] });
  const a = s.store.add("chest", 150);
  midCraft(s, "early", () => { s.store.add("chest", 1, null, "librarian"); });
  await s.tick();
  assert.equal(s.get(a).status, "done", s.get(a).message);
});

test("rules still get a part now and then while urgent orders keep coming", async () => {
  const s = world({ chests: [{ items: many("diamond", 27) }, { items: many("diamond", 27) }, { items: many("diamond", 27) }, { items: many("oak_log", 27) }], partMs: 60000 });
  const big = s.rule(560), ran = [];
  for (let i = 0; i < 24; i++) {
    while (s.store.active().filter(o => o.item === "chest").length < 2) s.store.add("chest", 1, null, "kits");
    const before = s.get(big).made; await s.tick(); s.t += 3000;
    ran.push(s.get(big).made > before ? "rule" : "kit");
  }
  const at = ran.flatMap((r, i) => r === "rule" ? [i] : []);
  assert.ok(at.length >= 3, ran.join(" "));
  assert.ok(at.every((x, i) => !i || x - at[i - 1] >= RULE_TURN_MS / 63000), `mostly kits: ${ran.join(" ")}`);
});

test("rules are looked at too when their turn comes, not only when the queue is empty", async () => {
  const s = world({ chests: [{ items: [...many("diamond", 9), ...many("oak_log", 9)] }] });
  s.store.add("chest", 1); s.store.add("chest", 1);
  await s.tick(); s.t += RULE_TURN_MS + 1; await s.tick();
  assert.ok(s.store.orders().find(o => o.item === "diamond_block")?.made > 0);
});

test("a rule's parts are whole stacks in every grid slot, also when they take long", async () => {
  for (const partMs of [5000, 90000]) {
    const s = world({ chests: [{ items: many("diamond", 27) }, { items: many("diamond", 27) }], partMs, inv: { 37: ["bread", 5] } }), parts = [];
    const o = s.rule(300); let was = 0;
    s.onOpen = what => { if (what === "dumpchest" && s.get(o).made > was) { parts.push(s.get(o).made - was); was = s.get(o).made; } };
    await s.tick();
    assert.equal(s.get(o).made, 300);
    assert.ok(parts.slice(0, -1).every(n => n % 64 === 0), parts.join(" "));
    assert.equal(parts[0], 192, parts.join(" "));
  }
});

// ms: how long a part of so many grids takes. Returns the sizes it picks.
function sizes(ms, n = 12, fit = 3) {
  let t = 1e12; const out = [], T = require("../src/turns").create({ store: { active: () => [] }, now: () => t });
  for (let i = 0; i < n; i++) { const g = T.grids("x", fit), took = ms(g, i); t += took; out.push(g); T.partTook("x", g, took); }
  return out;
}
test("smaller parts only where they really are quicker", () => {
  assert.deepEqual(sizes(g => 20000 * g), Array(12).fill(3), "quick enough: everything that fits");
  assert.deepEqual(sizes(g => 40000 * g).slice(0, 5), [3, 1, 2, 1, 1], "40 s a grid: one at a time");
  assert.deepEqual(sizes(g => 85000 + 1000 * g).slice(0, 5), [3, 2, 3, 3, 3], "mostly walking: back to all that fits");
  const slowOnce = sizes((g, i) => i ? 20000 * g : 200000, 100);
  assert.ok(slowOnce.lastIndexOf(1) < 12 && slowOnce.at(-1) === 3, `one slow part doesn't keep them small: ${slowOnce.join("")}`);
});

test("a restart halfway a part: nothing lost, nothing made twice", async () => {
  const s = world({ chests: [{ items: many("diamond", 27) }, { items: many("diamond", 27) }] });
  const big = s.rule(200);
  midCraft(s, "made", () => s.stop());
  await s.tick();
  const made = s.get(big).made;
  assert.equal(s.get(big).status, "queued");
  assert.ok(made > 0, "what was made in the part that was broken off counts");
  assert.equal(s.carried("diamond_block"), made);
  s.restart(); await s.tick();
  assert.equal(s.get(big).status, "done", s.get(big).message);
  assert.equal(s.inDump("diamond_block"), 200);
  assert.equal(s.diamonds(), 54 * 64);
});

test("a crash halfway a part, and a kit's order is first in line afterwards", async () => {
  const s = world({ chests: [{ items: many("diamond", 27) }, { items: [...many("diamond", 26), ["oak_log", 10]] }] });
  const big = s.rule(200); let snapshot;
  midCraft(s, "made", () => { snapshot = s.db.serialize(); s.w.seen.online = false; });   // the database as the crash leaves it
  await s.tick();
  const had = s.carried("diamond_block"); assert.ok(had > 0);
  s.restart(new Database(snapshot));
  assert.equal(s.get(big).made, 0);
  const kit = s.store.add("chest", 1, null, "kits");
  await s.tick();
  assert.equal(s.get(kit).status, "done", s.get(kit).message);
  assert.equal(s.get(big).made, had);
  await s.tick();
  assert.equal(s.get(big).status, "done", s.get(big).message);
  assert.equal(s.inDump("diamond_block"), 200);
  assert.equal(s.diamonds(), 53 * 64);
});

test("a lost connection: a person's order that is tried again doesn't make it twice", async () => {
  const s = world({ chests: [{ items: many("diamond", 27) }], rules: [] });
  const o = s.store.add("diamond_block", 100);
  midCraft(s, "made", () => { s.w.seen.online = false; });
  await s.tick();
  assert.equal(s.get(o).status, "failed");
  assert.ok(s.store.retry(o.id));
  // Just logged in: the server hasn't sent the inventory yet.
  s.w.seen.online = true; const slots = s.w.bot.inventory.slots.splice(0, 46, ...Array(46).fill(null));
  await s.tick(); assert.equal(s.get(o).status, "queued");
  s.w.bot.inventory.slots.splice(0, 46, ...slots);
  await s.tick();
  assert.equal(s.get(o).status, "done", s.get(o).message);
  assert.equal(s.inDump("diamond_block"), 100);
  assert.equal(s.diamonds(), 27 * 64);
});

test("while an order waits for ingredients the rules go on, but leave what it needs", async () => {
  const s = world({ chests: [{ items: many("diamond", 9) }] });   // 576
  globalThis.TorikBotShared.controller = { version: 1, routeFor: () => "gather", status: ids => ids.map(id => ({ id, item: "stick", status: "running", got: 0, count: 10 })), acquire: async () => ({ release() {} }), supply: () => ({ requests: [{ id: 1, item: "stick", kind: "gather" }], refused: [] }) };
  const o = s.store.add("diamond_pickaxe", 10, null, "kits");   // 30 diamonds, and sticks that aren't there
  await s.tick();
  assert.equal(s.get(o).status, "waiting", s.get(o).message);
  await s.tick(); await s.tick();
  assert.equal(s.get(o).status, "waiting");
  assert.equal(s.inDump("diamond_block"), 60, JSON.stringify([s.notes(), s.store.orders()]));
  assert.equal(s.w.indexed("diamond"), 36);
});

test("storage unpacking boxes for a rule doesn't keep an urgent order waiting", async () => {
  const s = world({ chests: [{ items: [...many("diamond", 9), ["oak_log", 10]] }] });
  let asked = 0; const api = globalThis.TorikBotShared.storage, real = api.sources;
  api.unpack = () => { asked++; return { task: 1, wait: () => new Promise(() => {}) }; };
  api.sources = (n, o) => o?.plain && n === "diamond" && !asked ? [] : real(n);
  const big = s.rule(60);
  const run = s.tick(); setTimeout(() => s.store.add("chest", 1), 50); await run;
  assert.equal(asked, 1);
  assert.equal(s.get(big).status, "queued");
  assert.match(s.get(big).message, /goes first/);
});

test("a rule that is switched off takes its waiting order with it", async () => {
  const s = world({ chests: [{ items: many("diamond", 9) }], rules: [{ ...RULE, enabled: false }] });
  const big = s.rule(60);
  await s.tick();
  assert.equal(s.get(big).status, "cancelled");
  assert.equal(s.inDump("diamond_block"), 0);
});
