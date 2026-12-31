const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { Vec3 } = require("vec3");
const { parseOffers, tradeVillager, findVillagers, describeNearby } = require("../src/villagers");
const { professionName, villagerProfession } = require("../src/professions");
const { runCycle } = require("../src/runner");
const store = require("../src/store");

const ITEMS = { 1: "wheat", 2: "emerald", 3: "bread", 4: "paper" };
const ID = Object.fromEntries(Object.entries(ITEMS).map(([k, v]) => [v, Number(k)]));
const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z, r: 1 }); } } };
const offer = (input, price, uses = 0, max = 16, out = "emerald") => ({ inputItem1: { itemId: ID[input], itemCount: price, components: [] }, outputItem: { itemId: ID[out], itemCount: 1 }, inputItem2: undefined,
  tradeDisabled: false, nbTradeUses: uses, maximumNbTradeUses: max, xp: 2, specialPrice: 0, priceMultiplier: 0.05, demand: 0 });

// A fake world: the bot's 36 slots are shared by its inventory and every window it opens.
function world({ inventory = [], chests = {}, villagers = [], ignoreTrades = false }) {
  const bot = new EventEmitter();
  const player = Array(36).fill(null);
  const mk = (name, count) => ({ name, count, type: ID[name], stackSize: 64 });
  inventory.forEach(([n, c], i) => { player[i] = mk(n, c); });
  bot.registry = { items: Object.fromEntries(Object.entries(ITEMS).map(([k, v]) => [k, { name: v }])), itemsByName: {}, foodsByName: { bread: {} },
    blocksByName: { chest: { id: 50 } }, entitiesByName: { villager: { metadataKeys: ["a", "b", "baby"] } } };
  bot.entity = { position: new Vec3(0, 64, 0), eyeHeight: 1.62 };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = q => { bot.quickBarSlot = q; };
  const invProxy = new Proxy([], { get: (t, k) => /^\d+$/.test(k) ? (k >= 9 && k <= 44 ? player[k - 9] : null) : t[k] });
  bot.inventory = { slots: invProxy, items: () => player.map((it, k) => it && it.count > 0 ? Object.assign(it, { slot: 9 + k }) : null).filter(Boolean) };
  bot.supportFeature = () => true; bot._syncWindow = async () => {};
  bot.lookAt = async () => {}; bot.clearControlStates = () => {};
  bot.walks = [];
  bot.findBlocks = ({ maxDistance, point }) => Object.keys(chests).map(k => new Vec3(...k.split(",").map(Number))).filter(p => p.distanceTo(point || bot.entity.position) <= maxDistance);
  bot.blockAt = p => chests[`${p.x},${p.y},${p.z}`] ? { name: "chest", position: p, getProperties: () => ({}) } : { name: "stone", position: p };
  const windowOf = (top, extra) => {
    const n = top.length;
    const slots = new Proxy(top, { get: (t, k) => /^\d+$/.test(k) ? (Number(k) < n ? t[k] : player[k - n] ?? null) : t[k],
      set: (t, k, v) => { if (Number(k) < n) t[k] = v; else player[k - n] = v; return true; } });
    return Object.assign(new EventEmitter(), { id: 1, inventoryStart: n, inventoryEnd: n + 36, slots, selectedItem: null }, extra);
  };
  const addToPlayer = (name, count) => {   // as a shift-click into the inventory would
    for (const it of player) if (it && it.name === name && it.count < 64 && count) { const m = Math.min(count, 64 - it.count); it.count += m; count -= m; }
    for (let k = 0; k < 36 && count; k++) if (!player[k]) { const m = Math.min(count, 64); player[k] = mk(name, m); count -= m; }
    return count;
  };
  bot.openContainer = async block => {
    const c = chests[block.position.toString().replace(/[() ]/g, "")];
    const top = c.items;
    const w = windowOf(top, { type: "minecraft:generic_9x3", title: JSON.stringify({ text: c.title || "Chest" }) });
    w.kind = "chest"; bot.currentWindow = w; return w;
  };
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow;
    if (w.kind === "rvmenu") {   // RealisticVillagers' menu: a left click on Trade opens the trades
      assert.equal(mode, 0); bot.menuClicks = (bot.menuClicks || 0) + 1;
      if (w.slots[slot]?.tag === "trade") openTrades(w.v);
      return;
    }
    assert.equal(mode, 1);
    if (w.kind === "chest") {
      const it = w.slots[slot]; if (!it) return;
      if (slot < w.inventoryStart) { const left = addToPlayer(it.name, it.count); if (left) it.count = left; else w.slots[slot] = null; }
      else { const top = w.inventoryStart; for (let s = 0; s < top && it.count; s++) if (!w.slots[s]) { w.slots[s] = { ...it }; it.count = 0; } if (!it.count) w.slots[slot] = null; }
      return;
    }
    // Merchant: shift-clicking the result repeats the trade while the payment covers it.
    // Mineflayer's real clickWindow crashes without window.selectedTrade (the owner's "tradeDisabled").
    if (w.kind === "merchant") assert.ok(w.selectedTrade, "selectedTrade set before a merchant click");
    if (slot !== 2 || ignoreTrades) return;
    const o = w.offer, pay = w.slots[0];
    while (pay && pay.count >= o.price && o.uses < o.max) {
      pay.count -= o.price; o.uses++;
      if (addToPlayer("emerald", 1)) { pay.count += o.price; o.uses--; break; }
      w.trades++;
    }
    if (pay && !pay.count) w.slots[0] = null;
  };
  bot.closeWindow = w => {
    if (w.kind === "merchant" && w.slots[0]) { addToPlayer(w.slots[0].name, w.slots[0].count); w.slots[0] = null; }
    bot.currentWindow = null;
  };
  bot._client = new EventEmitter();
  bot._client.write = (name, data) => {
    if (name !== "select_trade") return;
    const w = bot.currentWindow, o = w.offers[data.slot]; w.offer = o;
    // The server moves up to a stack of the payment item into slot 0.
    let want = 64 - (w.slots[0]?.count || 0);
    for (let k = 0; k < 36 && want; k++) { const it = player[k]; if (it && it.name === o.input) { const m = Math.min(want, it.count); it.count -= m; want -= m; if (!it.count) player[k] = null; w.slots[0] = w.slots[0] ? { ...w.slots[0], count: w.slots[0].count + m } : mk(o.input, m); } }
  };
  bot.activateEntity = entity => {
    const v = entity.v;
    if (v.realistic) {
      setImmediate(() => {
        const top = Array(45).fill(null);
        top[10] = { name: "paper", count: 1, customName: JSON.stringify({ text: "Chat" }) };
        const button = v.byName ? { name: "emerald", count: 1, customName: JSON.stringify({ text: "§aTrade" }), tag: "trade" }
          : { name: "emerald", count: 1, tag: "trade", components: [{ type: "custom_data", data: { type: "compound", name: "", value: { PublicBukkitValues: { type: "compound", value: { "realisticvillagers:itemid": { type: "string", value: "trade" } } } } } }] };
        top[24] = button;
        const w = windowOf(top, { type: "minecraft:generic_9x5", id: 6, kind: "rvmenu", v, title: JSON.stringify({ text: "Bob (rep. 0)" }) });
        bot.currentWindow = w; bot._client.emit("open_window", { windowId: 6 }); bot.emit("windowOpen", w);
      });
      return;
    }
    openTrades(v);
  };
  const openTrades = v => {
    setImmediate(() => {
      const w = windowOf([null, null, null], { type: "minecraft:merchant", id: 7, kind: "merchant", trades: 0, offers: v.offers.map(o => ({ ...o })) });
      v.window = w; bot.currentWindow = w;
      bot._client.emit("open_window", { windowId: 7 });
      bot._client.emit("trade_list", { windowId: 7, trades: v.offers.map(o => offer(o.input, o.price, o.uses, o.max)) });
      w.offers.forEach((o, i) => { o.uses = v.offers[i].uses; });
      w.offer = null;
      // keep the villager's stock in sync with what the window does
      w.offers = v.offers;
      bot.emit("windowOpen", w);
    });
  };
  bot.entities = {}; bot.players = {};
  villagers.forEach((v, i) => {
    const e = v.realistic || v.realPlayer
      ? { id: 100 + i, uuid: `p${i}`, type: "player", name: "player", username: v.name || `Npc${i}`, position: new Vec3(...v.at), height: 1.8, metadata: [], v }
      : { id: 100 + i, uuid: `v${i}`, name: "villager", position: new Vec3(...v.at), height: 1.95, metadata: [null, null, false, { villagerType: 0, villagerProfession: v.profession ?? 5, level: 1 }], v };
    if (e.type === "player") bot.players[e.username] = v.realPlayer ? { username: e.username, listed: true, gamemode: 0, ping: 80, entity: e } : { username: e.username, listed: false, gamemode: 1, ping: 20, entity: e };
    bot.entities[e.id] = e;
  });
  bot.pathfinder = { goto: async g => { bot.walks.push(g); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5 + (g.r ? 0 : 0)); }, setGoal() {} };
  bot.player = player;
  return bot;
}
const walkOf = bot => (goal) => bot.pathfinder.goto(goal);
const count = (bot, name) => bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0);

test("reads 26.1 trade offers with the demand-adjusted price", () => {
  const bot = world({});
  const p = { windowId: 1, trades: [offer("wheat", 20, 3, 16), { ...offer("paper", 24), demand: 10, priceMultiplier: 0.05 }] };
  const o = parseOffers(bot, p);
  assert.equal(o[0].in1.name, "wheat"); assert.equal(o[0].price, 20); assert.equal(o[0].out.name, "emerald"); assert.equal(o[0].uses, 3); assert.equal(o[0].in2, null);
  assert.equal(o[1].price, 24 + Math.floor(24 * 10 * 0.05));
});

test("villager profession from metadata (registry index or name)", () => {
  assert.equal(professionName(5), "farmer"); assert.equal(professionName(9), "librarian"); assert.equal(professionName("minecraft:cleric"), "cleric");
  assert.equal(villagerProfession({ metadata: [null, { villagerType: 2, villagerProfession: 6, level: 2 }] }), "fisherman");
  assert.equal(villagerProfession({ metadata: [] }), null);
});

test("trades one offer until the villager is sold out, payment returned on close", async () => {
  const v = { at: [2, 64, 0], offers: [{ input: "paper", price: 24, uses: 0, max: 16 }, { input: "wheat", price: 20, uses: 10, max: 16 }] };
  const bot = world({ inventory: [["wheat", 64], ["wheat", 64], ["wheat", 64]], villagers: [v] });
  const e = Object.values(bot.entities)[0];
  const r = await tradeVillager(bot, e, { match: o => o.in1.name === "wheat" && o.out.name === "emerald" });
  assert.equal(r.status, "done"); assert.equal(r.trades, 6); assert.equal(r.gained, 6);
  assert.equal(count(bot, "emerald"), 6); assert.equal(count(bot, "wheat"), 192 - 120);
});

test("stops when the bot runs out of the trade item", async () => {
  const v = { at: [2, 64, 0], offers: [{ input: "wheat", price: 20, uses: 0, max: 16 }] };
  const bot = world({ inventory: [["wheat", 50]], villagers: [v] });
  const r = await tradeVillager(bot, Object.values(bot.entities)[0], { match: o => o.in1.name === "wheat" });
  assert.equal(r.status, "no-input"); assert.equal(r.trades, 2); assert.equal(count(bot, "wheat"), 10);
});

test("reports when the server ignores the trade clicks", async () => {
  const v = { at: [2, 64, 0], offers: [{ input: "wheat", price: 20, uses: 0, max: 16 }] };
  const bot = world({ inventory: [["wheat", 64]], villagers: [v], ignoreTrades: true });
  const r = await tradeVillager(bot, Object.values(bot.entities)[0], { match: o => o.in1.name === "wheat" });
  assert.equal(r.status, "ignored"); assert.equal(r.trades, 0); assert.equal(count(bot, "wheat"), 64);
});

test("no such trade", async () => {
  const v = { at: [2, 64, 0], offers: [{ input: "paper", price: 24, uses: 0, max: 16 }] };
  const bot = world({ inventory: [["wheat", 64]], villagers: [v] });
  const r = await tradeVillager(bot, Object.values(bot.entities)[0], { match: o => o.in1.name === "wheat" });
  assert.equal(r.status, "no-trade");
});

test("finds only villagers of the chosen type", () => {
  const bot = world({ villagers: [{ at: [3, 64, 0], profession: 5, offers: [] }, { at: [5, 64, 0], profession: 9, offers: [] }, { at: [200, 64, 0], profession: 5, offers: [] }] });
  const list = findVillagers(bot, { radius: 32, profession: "farmer" });
  assert.equal(list.length, 1); assert.equal(list[0].entity.position.x, 3);
});

function db() {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  return d;
}

test("a full run: refill, trade with every farmer, refill again, emeralds into the Emeralds chest, leftovers back", async () => {
  const supply = { items: [...Array(12)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 })).concat(Array(15).fill(null)), title: "Wheat" };
  const emer = { items: Array(27).fill(null), title: "Emeralds" };
  const decoy = { items: Array(27).fill(null), title: "Junk" };
  const vs = [0, 1, 2].map(i => ({ at: [10 + i * 2, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 12 }] }));
  const bot = world({ inventory: [["bread", 10]], chests: { "0,64,5": supply, "12,64,4": decoy, "14,64,4": emer }, villagers: vs });
  const s = store.create(db());
  const cfg = s.setConfig({ inputItem: "wheat", profession: "farmer", supplyChests: [{ x: 0, y: 64, z: 5 }], freeSlots: 3, emeraldTarget: "chest" });
  // Only 4 stacks fit at once (forces a refill): fill the rest of the inventory with paper.
  for (let k = 1; k < 29; k++) bot.player[k] = { name: "paper", count: 64, type: 4, stackSize: 64 };
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s });
  assert.equal(r.trades, 36, says.join("\n")); assert.equal(r.emeralds, 36); assert.equal(r.villagers, 3); assert.equal(r.soldOut, 3);
  assert.equal(emer.items.filter(Boolean).reduce((n, i) => n + i.count, 0), 36);
  assert.equal(decoy.items.filter(Boolean).length, 0, "never puts emeralds in a chest with another name");
  assert.equal(count(bot, "emerald"), 0);
  assert.equal(count(bot, "wheat"), 0, "leftover wheat went back");
  assert.equal(supply.items.filter(Boolean).reduce((n, i) => n + i.count, 0), 768 - 36 * 20);
  assert.ok(r.taken > 256, "refilled at least once");
  assert.ok(s.chestsNamed("Emeralds").some(p => p.x === 14), "remembers where the Emeralds chest is");
});

test("storage network: emeralds go only into the dumpchest", async () => {
  const supply = { items: [{ name: "wheat", count: 64, type: 1, stackSize: 64 }].concat(Array(26).fill(null)), title: "x" };
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (40,64,0,'dropoff','Drop','dumpchest',1)").run();
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 12 }] }];
  const bot = world({ chests: { "0,64,5": supply, "40,64,0": dump }, villagers: vs });
  const s = store.create(d);
  const cfg = s.setConfig({ supplyChests: [{ x: 0, y: 64, z: 5 }], emeraldTarget: "storage", returnLeftovers: false });
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: () => {}, check: () => {}, store: s });
  assert.equal(r.emeralds, 3); assert.equal(r.stored, 3);
  assert.equal(dump.items.filter(Boolean)[0].name, "emerald");
  assert.equal(count(bot, "wheat"), 4);
});

test("settings are checked", () => {
  const s = store.create(db());
  assert.throws(() => s.setConfig({ profession: "wizard" }), /Unknown villager type/);
  assert.throws(() => s.setConfig({ inputItem: "emerald" }), /not the emeralds/);
  assert.throws(() => s.setConfig({ supplyChests: [{ x: 1, y: "a", z: 2 }] }), /numbers/);
  const c = s.setConfig({ inputItem: "minecraft:Paper", profession: "librarian", cycleMinutes: 99999, supplyChests: [{ x: 1.7, y: 64, z: 2 }, { x: 1, y: 64, z: 2 }] });
  assert.equal(c.inputItem, "paper"); assert.equal(c.cycleMinutes, 1440); assert.equal(c.supplyChests.length, 1);
});

test("RealisticVillagers: fake-player villagers are found (real players aren't), and trades open through the menu's Trade button", async () => {
  const supply = { items: [{ name: "wheat", count: 64, type: 1, stackSize: 64 }, { name: "wheat", count: 64, type: 1, stackSize: 64 }].concat(Array(25).fill(null)), title: "x" };
  const emer = { items: Array(27).fill(null), title: "Emeralds" };
  const vs = [
    { realistic: true, name: "Bob", at: [10, 64, 0], offers: [{ input: "wheat", price: 20, uses: 0, max: 3 }] },
    { realistic: true, byName: true, name: "abcdefghijklmnño", at: [12, 64, 0], offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] },
    { realistic: true, name: "Ann", at: [14, 64, 0], offers: [{ input: "paper", price: 24, uses: 0, max: 5 }] },
    { realPlayer: true, name: "Alex", at: [11, 64, 0], offers: [] }
  ];
  const bot = world({ chests: { "0,64,5": supply, "16,64,2": emer }, villagers: vs });
  const found = findVillagers(bot, { radius: 32, profession: "farmer" });
  assert.deepEqual(found.map(v => v.kind), ["realistic", "realistic", "realistic"]);
  assert.match(describeNearby(bot, { radius: 32 }), /3 RealisticVillagers villagers \(Bob, \(no name\), Ann\), 1 player \(Alex gm0 ping80\)/);
  const s = store.create(db());
  const cfg = s.setConfig({ supplyChests: [{ x: 0, y: 64, z: 5 }], returnLeftovers: false });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s });
  assert.equal(r.trades, 5, says.join("\n")); assert.equal(r.villagers, 2); assert.equal(r.noTrade, 1);
  assert.equal(bot.menuClicks, 3);
  assert.ok(says.some(t => /RealisticVillagers/.test(t)));
});

test("a villager in a cell the bot can't walk into: right-clicks from just outside it", async () => {
  const v = { at: [3.7, 64, 0], offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] };
  const bot = world({ inventory: [["wheat", 64]], villagers: [v] });
  bot.entity.position = new Vec3(0, 64, 0);
  bot.pathfinder.goto = async () => {};   // no path into the cell
  const { approach, boxDistance } = require("../src/villagers");
  const e = Object.values(bot.entities)[0];
  await approach(bot, e, { goals, walk: walkOf(bot) });
  assert.ok(boxDistance(bot, e) < 4);
  const r = await tradeVillager(bot, e, { match: o => o.in1.name === "wheat" });
  assert.equal(r.trades, 2);
  bot.entity.position = new Vec3(-6, 64, 0);
  await assert.rejects(approach(bot, e, { goals, walk: walkOf(bot) }), /couldn't get within reach/);
});

test("an emptied supply chest isn't checked again for a while (hoppers refill slowly)", async () => {
  const a = { items: [{ name: "wheat", count: 16, type: 1, stackSize: 64 }].concat(Array(26).fill(null)), title: "A" };
  const b = { items: [...Array(10)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 })).concat(Array(17).fill(null)), title: "B" };
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (40,64,0,'dropoff','Drop','dumpchest',1)").run();
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] }];
  const bot = world({ chests: { "0,64,5": a, "3,64,5": b, "40,64,0": dump }, villagers: vs });
  for (let k = 1; k < 30; k++) bot.player[k] = { name: "paper", count: 64, type: 4, stackSize: 64, components: [{ type: "custom_data" }] };
  const s = store.create(d);
  const cfg = s.setConfig({ supplyChests: [{ x: 0, y: 64, z: 5 }, { x: 3, y: 64, z: 5 }], emeraldTarget: "storage", returnLeftovers: false, freeSlots: 1, recheckMinutes: 10 });
  bot.entity.position = new Vec3(0, 64, 4);
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: () => {}, check: () => {}, store: s });
  assert.equal(a.items.filter(Boolean).length, 0, "A emptied");
  assert.ok(s.drained()["0,64,5"], "A remembered as emptied");
  const says = [];
  bot.entity.position = new Vec3(0, 64, 4);
  for (const it of bot.inventory.items()) if (it.name === "wheat") bot.player[it.slot - 9] = null;
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s });
  assert.ok(says.some(t => /1 emptied in the last 10 minutes are checked only if these don't fill it/.test(t)), says.join("\n"));
});

test("not full enough: also checks the recently emptied chests (the owner: fill up more before trading)", async () => {
  const a = { items: [...Array(5)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 })).concat(Array(22).fill(null)), title: "A" };
  const b = { items: [{ name: "wheat", count: 64, type: 1, stackSize: 64 }].concat(Array(26).fill(null)), title: "B" };
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (40,64,0,'dropoff','Drop','dumpchest',1)").run();
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 0 }] }];
  const bot = world({ chests: { "0,64,5": a, "3,64,5": b, "40,64,0": dump }, villagers: vs });
  for (let k = 1; k < 28; k++) bot.player[k] = { name: "paper", count: 64, type: 4, stackSize: 64 };
  const s = store.create(d);
  s.markDrained("0,64,5", Date.now() - 60000);   // A emptied a minute ago; the hoppers have put 5 stacks in since
  const cfg = s.setConfig({ supplyChests: [{ x: 0, y: 64, z: 5 }, { x: 3, y: 64, z: 5 }], emeraldTarget: "storage", returnLeftovers: false, freeSlots: 1, recheckMinutes: 10 });
  bot.entity.position = new Vec3(0, 64, 4);
  const says = [];
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s }).catch(() => {});
  assert.ok(says.some(t => /checking 1 recently emptied supply chest/.test(t)), says.join("\n"));
  assert.ok(says.some(t => /took 384 wheat; carrying 384 in 6 slots \(75%.*27 slots hold other things \(paper\)/.test(t)), says.join("\n"));
});

test("finds more supply chests near the listed ones (the owner: a whole lot of pumpkin chests it never used)", async () => {
  const wheat = n => [...Array(n)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 }));
  const a = { items: Array(27).fill(null), title: "A" };                                  // listed, empty
  const c = { items: wheat(3).concat(Array(24).fill(null)), title: "C" };                 // not listed, has wheat
  const p = { items: [{ name: "paper", count: 5, type: 4, stackSize: 64 }].concat(Array(26).fill(null)), title: "P" };   // something else
  const far = { items: wheat(3).concat(Array(24).fill(null)), title: "far" };             // too far from the supply chests
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (6,64,5,'dropoff','Drop','dumpchest',1)").run();
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 0 }] }];
  const bot = world({ chests: { "0,64,5": a, "3,64,5": c, "2,64,8": p, "30,64,5": far, "6,64,5": dump }, villagers: vs });
  const s = store.create(d);
  const cfg = s.setConfig({ supplyChests: [{ x: 0, y: 64, z: 5 }], emeraldTarget: "storage", returnLeftovers: false, freeSlots: 1, recheckMinutes: 10 });
  bot.entity.position = new Vec3(0, 64, 4);
  const says = [];
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s }).catch(() => {});
  assert.ok(says.some(t => /found 1 more supply chest with wheat \(3, 64, 5\); added to the supply list/.test(t)), says.join("\n"));
  assert.deepEqual(s.config().supplyChests.map(q => `${q.x},${q.y},${q.z}`), ["0,64,5", "3,64,5"]);
  assert.ok(s.notSupply()["wheat@2,64,8"] && !s.notSupply()["wheat@2,64,8"].empty, "the paper chest is remembered as not a supply chest");
  assert.ok(!s.notSupply()["wheat@6,64,5"], "the dumpchest is never opened as a supply chest");
  assert.equal(far.items.filter(Boolean).length, 3, "the far chest wasn't touched");
});

test("a second trade (the owner: sticks with their own chests and hall): its own settings, finds its own chests, leaves the other trade's alone", async () => {
  const stack = (name, n) => [...Array(n)].map(() => ({ name, count: 64, type: ID[name], stackSize: 64 }));
  const a = { items: stack("wheat", 2).concat(Array(25).fill(null)), title: "A" };        // the first trade's supply chest
  const p = { items: Array(27).fill(null), title: "P" };                                   // the second trade's, empty
  const q = { items: stack("paper", 2).concat(Array(25).fill(null)), title: "Q" };        // unlisted, holds paper
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (40,64,0,'dropoff','Drop','dumpchest',1)").run();
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "paper", price: 20, uses: 0, max: 0 }] }];
  const bot = world({ chests: { "0,64,5": a, "3,64,5": p, "2,64,8": q, "40,64,0": dump }, villagers: vs });
  const s = store.create(d);
  s.setConfig({ inputItem: "wheat", profession: "farmer", supplyChests: [{ x: 0, y: 64, z: 5 }], emeraldTarget: "storage", returnLeftovers: false, freeSlots: 1, cycleMinutes: 30 });
  const t = s.addTrade({ name: "Paper", profession: "farmer", inputItem: "paper" });
  s.setConfig({ trade: t.id, supplyChests: [{ x: 3, y: 64, z: 5 }], hallSpot: { x: 10, y: 64, z: 2 } });
  const cfg = { ...s.tradeConfig(t.id), otherSupply: s.trade("main").supplyChests };
  assert.equal(cfg.cycleMinutes, 30, "shared settings come along");
  assert.equal(cfg.inputItem, "paper"); assert.deepEqual(cfg.hallSpot, { x: 10, y: 64, z: 2 });
  assert.equal(s.tradeConfig("main").hallSpot, null, "the first trade keeps its own hall spot");
  bot.entity.position = new Vec3(0, 64, 4);
  const says = [];
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s }).catch(() => {});
  assert.ok(says.some(x => /found 1 more supply chest with paper \(2, 64, 8\)/.test(x)), says.join("\n"));
  assert.deepEqual(s.trade(t.id).supplyChests.map(c => `${c.x},${c.y},${c.z}`), ["3,64,5", "2,64,8"]);
  assert.deepEqual(s.trade("main").supplyChests.map(c => `${c.x},${c.y},${c.z}`), ["0,64,5"]);
  assert.equal(a.items.filter(Boolean).length, 2, "the wheat chest wasn't touched");
  // Helpers: bot 2 set to the paper trade takes it over from bot 1 (All trades) while online.
  s.setBot(1, true); s.setBot(2, true); s.setBotTrades(2, [t.id]);
  assert.deepEqual(s.tradesFor(1, () => true).map(x => x.id), ["main"]);
  assert.deepEqual(s.tradesFor(1, id => id !== 2).map(x => x.id), ["main", t.id]);
  assert.deepEqual(s.tradesFor(2).map(x => x.id), [t.id]);
});

// The owner 2026-12-17: supply chests empty -> storage network; none there -> crafting; and finish the round.
test("supply chests empty: takes the trade item from the storage network (counts reported)", async () => {
  const supply = { items: Array(27).fill(null), title: "Wheat" };
  const net = { items: [...Array(3)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 })).concat(Array(24).fill(null)), title: "Wheat storage" };
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] }];
  const bot = world({ chests: { "0,64,5": supply, "5,64,5": net }, villagers: vs });
  const d = db(); const s = store.create(d);
  const cfg = { ...s.setConfig({ inputItem: "wheat", profession: "farmer", supplyChests: [{ x: 0, y: 64, z: 5 }], freeSlots: 1, emeraldTarget: "chest", returnLeftovers: false, autoFindSupply: false }) && s.tradeConfig("main") };
  let reported = 0;
  const storage = { stock: n => n === "wheat" ? net.items.filter(i => i?.name === "wheat").reduce((m, i) => m + i.count, 0) : 0,
    sources: n => n === "wheat" ? [{ chest: { id: 1, x: 5, y: 64, z: 5, name: "Wheat storage" }, count: net.items.filter(i => i?.name === "wheat").reduce((m, i) => m + i.count, 0) }] : [], reportContents: () => { reported++; } };
  const says = [];
  const r = await runCycle({ bot, cfg, storage, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s }).catch(e => ({ error: e.message }));
  assert.ok(says.some(t => /took 192 wheat from storage/.test(t)), says.join("\n"));
  assert.ok(reported >= 1, "storage counts updated");
  assert.equal(r.trades, 2, JSON.stringify(r));
});

test("what was bought or made for something else stays in storage", async () => {
  const net = { items: [...Array(3)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 })).concat(Array(24).fill(null)), title: "Wheat storage" };
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] }];
  const s = store.create(db()), left = () => net.items.filter(i => i?.name === "wheat").reduce((m, i) => m + i.count, 0);
  s.setConfig({ inputItem: "wheat", profession: "farmer", supplyChests: [], freeSlots: 1, emeraldTarget: "chest", returnLeftovers: false, autoFindSupply: false });
  const storage = { stock: n => n === "wheat" ? left() : 0, sources: n => n === "wheat" && left() ? [{ chest: { id: 1, x: 5, y: 64, z: 5, name: "Wheat storage" }, count: left() }] : [], reportContents() {}, unpack() { throw new Error("nothing is boxed"); } };
  const bot = world({ chests: { "5,64,5": net }, villagers: vs });
  await runCycle({ bot, cfg: s.tradeConfig("main"), storage, crafting: { heldBack: n => n === "wheat" ? 128 : 0 }, goals, walk: walkOf(bot), say: () => {}, check: () => {}, store: s });
  assert.equal(left(), 128);
});

test("none in storage either: asks the crafting bot for a shulker box worth", async () => {
  const supply = { items: [{ name: "wheat", count: 30, type: 1, stackSize: 64 }].concat(Array(26).fill(null)), title: "Wheat" };
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 1 }] }];
  const bot = world({ chests: { "0,64,5": supply }, villagers: vs });
  const s = store.create(db());
  s.setConfig({ inputItem: "wheat", profession: "farmer", supplyChests: [{ x: 0, y: 64, z: 5 }], freeSlots: 1, emeraldTarget: "chest", returnLeftovers: false, whenOut: "request" });
  const asked = [];
  const crafting = { request: (item, n, o) => { asked.push([item, n, o.requester, o.purpose]); return { id: 7, item, count: n, status: "queued" }; }, orderStatus: () => ({ status: "queued", made: 0, count: 1728 }) };
  const storage = { stock: () => 0, sources: () => [], reportContents() {} };
  const r = await runCycle({ bot, cfg: s.tradeConfig("main"), storage, crafting, goals, walk: walkOf(bot), say: () => {}, check: () => {}, store: s });
  assert.deepEqual(asked[0].slice(0, 2), ["wheat", 1728]); assert.equal(asked[0][3], "trade", "nothing is bought for it");
  assert.match(r.message, /crafting asked for 1728 wheat \(order #7\)/);
});

test("runs out mid-round: the next run starts at the villager it ran out on", async () => {
  const supply = { items: [{ name: "wheat", count: 40, type: 1, stackSize: 64 }].concat(Array(26).fill(null)), title: "Wheat" };
  const vs = [0, 1, 2].map(i => ({ at: [10 + i * 3, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] }));
  const bot = world({ chests: { "0,64,5": supply }, villagers: vs });
  const s = store.create(db());
  s.setConfig({ inputItem: "wheat", profession: "farmer", supplyChests: [{ x: 0, y: 64, z: 5 }], freeSlots: 1, emeraldTarget: "chest", returnLeftovers: false, maxRefills: 0, useStorage: false });
  bot.entity.position = new Vec3(0, 64, 4);
  const r = await runCycle({ bot, cfg: s.tradeConfig("main"), goals, walk: walkOf(bot), say: () => {}, check: () => {}, store: s });
  assert.equal(r.trades, 2); assert.equal(r.unfinished, 2, r.message);
  const saved = s.resume("main");
  assert.equal(saved.pending.length, 2);
  // Next run: more wheat; it starts with the villagers it didn't reach.
  supply.items[0] = { name: "wheat", count: 64, type: 1, stackSize: 64 }; supply.items[1] = { name: "wheat", count: 64, type: 1, stackSize: 64 };
  const says = [];
  bot.entity.position = new Vec3(0, 64, 4);
  const r2 = await runCycle({ bot, cfg: s.tradeConfig("main"), goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s });
  assert.ok(says.some(t => /finishing the last round first: 2 villagers left/.test(t)), says.join("\n"));
  const firstVisit = says.find(t => /^villager at /.test(t));
  assert.ok(/villager at 13, 64, 0|villager at 16, 64, 0/.test(firstVisit), firstVisit);
  assert.equal(r2.unfinished, 0); assert.equal(s.resume("main"), null);
});

test("no supply chests at all: takes the trade item straight from the storage network (the owner's stick trade)", async () => {
  const net = { items: [...Array(2)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 })).concat(Array(25).fill(null)), title: "Wheat storage" };
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] }];
  const bot = world({ chests: { "5,64,5": net }, villagers: vs });
  const s = store.create(db());
  s.setConfig({ inputItem: "wheat", profession: "farmer", supplyChests: [], hallSpot: { x: 10, y: 64, z: 2 }, freeSlots: 1, emeraldTarget: "chest", returnLeftovers: false });
  const storage = { stock: n => n === "wheat" ? net.items.filter(i => i?.name === "wheat").reduce((m, i) => m + i.count, 0) : 0,
    sources: n => n === "wheat" ? [{ chest: { id: 1, x: 5, y: 64, z: 5, name: "Wheat storage" }, count: net.items.filter(i => i?.name === "wheat").reduce((m, i) => m + i.count, 0) }] : [], reportContents() {} };
  const says = [];
  const r = await runCycle({ bot, cfg: s.tradeConfig("main"), storage, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s });
  assert.ok(says.some(t => /took 128 wheat from storage/.test(t)), says.join("\n"));
  assert.equal(r.trades, 2);
});

test("storage counts are remembered for 2 s and forgotten on demand (1.4.19)", () => {
  const { memoFor } = require("../src/memo");
  let t = 1000, calls = 0; const m = memoFor(2000, () => t);
  const ask = () => m.get("s:stick", () => ++calls);
  assert.strictEqual(ask(), 1); for (let i = 0; i < 200; i++) ask();
  assert.strictEqual(calls, 1, "one storage read for 200 asks");
  assert.strictEqual(m.get("s:oak_log", () => 7), 7, "each item has its own count");
  t += 1500; assert.strictEqual(ask(), 1, "still remembered after 1.5 s");
  t += 600; assert.strictEqual(ask(), 2, "read again once 2 s have passed");
  m.forget(); assert.strictEqual(ask(), 3, "forget() drops the counts at once");
  let boom = 0; assert.throws(() => m.get("s:x", () => { boom++; throw new Error("storage away"); }));
  assert.throws(() => m.get("s:x", () => { boom++; throw new Error("storage away"); })); assert.strictEqual(boom, 2, "a failed read isn't remembered");
});

// ---- a bag full of odds and ends (1.4.23) ----
const LOST = { type: "custom_data", data: { type: "compound", value: { key: { type: "string", value: "vote" } } } };
function fullBag({ dumpItems, dumpTitle = "dumpchest", extra = [], foods = { bread: {}, rotten_flesh: {} }, whenOut = "off", inputItem = "wheat", fill = "rotten_flesh", keep } = {}) {
  const net = { items: [...Array(3)].map(() => ({ name: "wheat", count: 64, type: 1, stackSize: 64 })).concat(Array(24).fill(null)), title: "Wheat storage" };
  const dump = { items: dumpItems || Array(54).fill(null), title: dumpTitle };
  const vs = [{ at: [10, 64, 0], profession: 5, offers: [{ input: "wheat", price: 20, uses: 0, max: 2 }] }];
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (3,64,8,'dropoff','Drop','dumpchest',1)").run();
  const bot = world({ chests: { "5,64,5": net, "3,64,8": dump }, villagers: vs });
  bot.registry.foodsByName = foods;
  [...extra, ...Array(36)].slice(0, 36).forEach((it, k) => { bot.player[k] = it ? { count: 1, stackSize: 64, ...it } : { name: fill, count: 3, stackSize: 64 }; });
  const s = store.create(d);
  s.setConfig({ inputItem, profession: "farmer", supplyChests: [], hallSpot: { x: 10, y: 64, z: 2 }, freeSlots: 3, emeraldTarget: "chest", returnLeftovers: false, whenOut });
  const left = n => net.items.filter(i => i?.name === n).reduce((m, i) => m + i.count, 0);
  const storage = { stock: left, sources: n => left(n) ? [{ chest: { id: 1, x: 5, y: 64, z: 5, name: "Wheat storage" }, count: left(n) }] : [], reportContents() {} };
  const says = [];
  const go = () => runCycle({ bot, cfg: s.tradeConfig("main"), storage, goals, walk: walkOf(bot), say: t => says.push(t), check: () => {}, store: s, keep });
  return { bot, dump, net, says, go, put: () => dump.items.filter(Boolean).map(i => i.name) };
}
test("a bag full of odds and ends: they go into the dumpchest, gear, food, one bow and items with their own data stay", async () => {
  const gear = ["diamond_sword", "iron_pickaxe", "shield", "elytra", "totem_of_undying", "fishing_rod", "bread"].map(name => ({ name }));
  const own = [{ name: "paper", components: [LOST] }, { name: "paper", customName: "Vote Key" }, { name: "bow", enchants: [{ name: "power", lvl: 5 }] }, { name: "potion", components: [{ type: "potion_contents" }] }];
  const w = fullBag({ extra: [...gear, ...own, { name: "bow", components: [{ type: "damage", data: 20 }] }, { name: "bow" }, { name: "crossbow" }, { name: "crossbow" }, { name: "paper", count: 9 }, { name: "saddle" }], keep: i => i.name === "saddle" });
  const r = await w.go();
  assert.equal(r.trades, 2, r.message);
  assert.deepEqual([...new Set(w.put())].sort(), ["bow", "crossbow", "paper", "rotten_flesh"]);
  assert.equal(w.put().filter(n => n === "bow").length, 2, "the enchanted bow is the one that stays"); assert.equal(w.put().filter(n => n === "crossbow").length, 1);
  assert.ok(w.dump.items.filter(Boolean).every(i => !i.customName && !i.enchants && !(i.components || []).some(c => c.type !== "damage")));
  for (const g of gear) assert.equal(count(w.bot, g.name), 1, g.name);
  assert.equal(count(w.bot, "paper"), 2); assert.equal(count(w.bot, "potion"), 1); assert.equal(count(w.bot, "saddle"), 1);
  assert.ok(!r.problems.some(p => /too full|make room/.test(p)), r.problems.join("; "));
});
test("a bag with enough room is left alone", async () => {
  const w = fullBag({ extra: Array(36).fill(null) });
  for (let k = 0; k < 36; k++) if (k > 9) w.bot.player[k] = null;
  await w.go();
  assert.deepEqual(w.put(), []);
});
test("still no room: the message says the bag is full, and with what", async () => {
  const w = fullBag({ extra: [...Array(30).fill({ name: "paper", components: [LOST] }), ...Array(6).fill({ name: "diamond_sword" })] });
  await assert.rejects(w.go(), e => { assert.match(e.message, /^No room for wheat: the bag is too full to take wheat: 30 slots of paper with its own name or data, 6 of diamond sword/); return true; });
  assert.deepEqual(w.put(), []);
});
test("the dumpchest is full, or another chest stands there: nothing goes in, and the message names both", async () => {
  const stone = () => [...Array(54)].map(() => ({ name: "stone", count: 64, stackSize: 64 }));
  const a = fullBag({ dumpItems: stone() });
  await assert.rejects(a.go(), /No room for wheat: the bag is too full to take wheat: 36 slots of rotten flesh; couldn't make room: nothing more fits into "dumpchest"/);
  const b = fullBag({ dumpTitle: "Potions" });
  await assert.rejects(b.go(), /too full to take wheat: 36 slots of rotten flesh; couldn't make room: .*named "Potions"/);
  assert.deepEqual(b.put(), []);
});
test("sticks to craft with a full bag: never \"No stick in the storage network\"", async () => {
  const w = fullBag({ inputItem: "stick", whenOut: "craft", extra: [...Array(33).fill({ name: "paper", components: [LOST] }), { name: "oak_log", count: 64 }, { name: "stone_sword" }, { name: "stone_sword" }] });
  await assert.rejects(w.go(), e => { assert.match(e.message, /^No room for stick: the bag is too full to take stick: 33 slots of paper with its own name or data, 2 of stone sword/); assert.doesNotMatch(e.message, /storage network/); return true; });
  assert.equal(count(w.bot, "oak_log"), 64, "what it crafts from stays");
});
test("logs and planks nobody crafts with go too, a crafter keeps four stacks", async () => {
  const wood = [...Array(20).fill({ name: "oak_planks", count: 64 }), ...Array(16).fill({ name: "bread" })];
  const a = fullBag({ extra: wood }); await a.go();
  assert.equal(a.put().filter(n => n === "oak_planks").length, 20);
  const b = fullBag({ inputItem: "stick", whenOut: "craft", extra: wood }); await b.go().catch(() => {});
  assert.equal(b.put().filter(n => n === "oak_planks").length, 11, "11 free slots are enough");
});
