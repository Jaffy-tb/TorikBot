// A crew that stands still although it has what it needs: five missing buckets of water held up 720 fields, ten
// blocks most of a farm, and nobody made chests out of thousands of planks because bots far away were out for logs.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3"), reg = require("prismarine-registry")("26.1"), { setup } = require("./support/crew"), { addBenches } = require("./support/benches");
const hand = require("../src/handmade"), planner = require("../src/planner"), { createProject, PHASE } = require("../src/project"), { createBoard } = require("../src/board"), { itemsOf } = require("../src/blueprint"), f = require("../src/blocks").facts(reg);

// Builds all that is offered but for these items, and gives back what is left by phase.
function built(rooms, no, know = true) {
  const bp = planner.build({ site: "end", rooms }, reg), p = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg }), W = new Map(), at = (x, y, z) => { const w = W.get(`${x},${y},${z}`); return f.of(w?.name || "air", w?.props); }, lacks = i => itemsOf(p.want(i), reg).some(([n]) => no.includes(n));
  p.setOrder(bp.areas.map((a, k) => k + 1), 10); if (know) p.setNotHere(no); for (const i of p.cells) p.look(i, at(...p.pos(i)), at);
  const put = i => { const q = p.pos(i), w = p.want(i); W.set(q.join(), w.name === "farmland" && at(...q).name === "air" ? { name: "dirt", props: {} } : w); if (w.props.half === "lower") W.set([q[0], q[1] + 1, q[2]].join(), { name: w.name, props: { ...w.props, half: "upper" } }); p.look(i, at(...q), at); };
  for (let n = 0; n < 20000; n++) { const l = p.frontier().filter(i => !lacks(i)); if (!l.length) break; l.forEach(put); }
  const left = (name, phase) => p.cells.filter(i => p.status[i] !== 1 && (!name || p.want(i).name === name) && (phase === undefined || p.phase(i) === phase)); return { p, left, put, W, at };
}
test("a room goes on with what comes after a few things nobody has, and says what holds it up", () => {
  const no = ["redstone_block", "rail", "powered_rail", "chest"], was = built([{ type: "pumpkin" }], no, false), is = built([{ type: "pumpkin" }], no); assert.ok(was.left(null, PHASE.frame).length - is.left(null, PHASE.frame).length > 100, `${was.left(null, PHASE.frame).length} ${is.left(null, PHASE.frame).length}`);
  assert.ok(is.p.holds("redstone_block")); assert.ok(is.p.frontier().some(i => is.p.want(i).name === "redstone_block"), "what holds it up stays on offer"); assert.equal(is.left(null, PHASE.close).length, was.left(null, PHASE.close).length, "nothing gets closed before that");
  is.p.setNotHere([]); for (let n = 0; n < 20000; n++) { const l = is.p.frontier(); if (!l.length) break; l.forEach(is.put); } assert.deepEqual(is.left().map(i => is.p.want(i).name), ["iron_door"], "and all of it gets built once somebody brings them, but for the door that waits for the minecart");
});
test("walls that are missing altogether are no reason to begin with what stands in them", () => {
  const { p } = built([{ type: "furnace" }], ["cobbled_deepslate", "cobbled_deepslate_slab"]); assert.ok(p.frontier().every(i => p.phase(i) <= PHASE.frame)); assert.ok(p.frontier().length);
});
test("fields are tilled where their water is in, and stay as they are where it isn't", () => {
  const no = ["water_bucket"], one = built([{ type: "crops" }], no); assert.equal(one.left("farmland").length, 80, "it would dry out again"); assert.equal(one.p.needs(true).filter(x => x.item === "dirt").length, 0, "its soil lies there already"); assert.ok(one.p.holds("water_bucket"));
  const { p, left, put } = built([{ type: "crops", options: { plots: 4 } }], no), water = left("water"); assert.ok(water.length > 1, `${water.length}`); put(water[0]); p.setNotHere(no); const had = left("farmland").length;
  for (let n = 0; n < 500; n++) { const l = p.frontier().filter(i => p.want(i).name === "farmland"); if (!l.length) break; l.forEach(put); } assert.equal(had - left("farmland").length, 80);
  assert.ok(p.frontier().some(i => p.phase(i) === PHASE.plant), "and get planted"); assert.ok(p.frontier().filter(i => p.phase(i) === PHASE.plant).every(i => p.status[i - p.bp.at(0, 1, 0)] === 1));
});
test("chests are made of the wood there is the most use of, as many as fit the bag", () => {
  const m = o => new Map(Object.entries(o)), o = hand.outOf(reg, "chest", 767, m({ oak_planks: 3021, oak_log: 645, spruce_planks: 643, birch_log: 188 }), { room: 14 }); assert.ok(o.count >= 48 && o.count * 8 / 64 * 2 <= 28, JSON.stringify([...o.used])); assert.equal(o.used.size, 1);
  assert.equal(hand.outOf(reg, "chest", 200, m({ oak_planks: 10, spruce_planks: 643 }), { room: 27 }).count >= 60, true); assert.equal(hand.outOf(reg, "chest", 5, m({ oak_planks: 5, birch_planks: 5 })), null); assert.deepEqual([...hand.outOf(reg, "observer", 32, m({ cobblestone: 64, redstone: 64, quartz: 4 })).used], [["cobblestone", 24], ["redstone", 8], ["quartz", 4]]);
});
test("what a bot far away is out for is still open at the base, and what was put away counts once", () => {
  let t = 1000; const stock = { chest: 0 }, team = { carrying: new Map([[1, new Map()], [2, new Map([["chest", 5]])]]), making: new Map([[2, new Map([["chest", 100]])]]) }, b = createBoard({ project: { needs: () => [{ item: "chest", count: 100 }] }, team, stock: n => stock[n] || 0, now: () => t }), here = () => b.open(1, x => x === 2)[0]?.count || 0;
  assert.equal(b.open(1).length, 0); assert.equal(here(), 100); stock.chest = 30; const over = b.taking("chest", 20); stock.chest = 10; assert.equal(here(), 70, "on its way into a bag"); over(); assert.equal(here(), 90); stock.chest = 0; b.brought("chest", 40, 0); assert.equal(here(), 60, "being sorted"); stock.chest = 40; assert.equal(here(), 60, "it lies there now"); stock.chest = 0; b.took("chest", 40); team.carrying.get(1).set("chest", 40); assert.equal(here(), 60); team.carrying.get(1).delete("chest"); assert.equal(here(), 100);
});
test("a trip for the few things that hold up a lot isn't made long by anything else", () => {
  const steps = [{ item: "water_bucket", count: 5 }, { item: "oak_log", count: 700 }], next = holds => createBoard({ project: { needs: () => steps, steps: () => steps }, team: { carrying: new Map(), making: new Map() }, pace: n => n === "oak_log" ? 3 : 20, now: () => 1000 }).next(1, { room: 14, stack: n => n === "water_bucket" ? 1 : 64, holds: n => holds && n === "water_bucket" });
  assert.ok(next(false)[1].count > 300); const l = next(true); assert.equal(l[0].item, "water_bucket"); assert.ok(l[1].count <= 128, JSON.stringify(l));
});

// The storage room, a field and the furnaces stand but for most chests, the water and the plants. gets(t, bot, q): what comes of gathering.
// rooms: others than those. leave(cell, phase, name): these aren't there yet. after: what else is changed before they start. inChest: they start in the middle of the chests. slow: nobody sorts the drop-off chest, and the storage only knows what it was told.
async function base({ has, gets, n = 5, rooms = ["storage", "furnace", "workshop", "crops"], leave = null, slow = false, inChest = false, after = null }, check) {
  const lib = globalThis.TorikBotLib || require("./support/build").lib, C = lib.trade.chests, I = lib.trade.inventory, box = new Map(Object.entries({ redstone_block: 2, green_wool: 2, ...has })), asked = [], SITE = new Vec3(3.5, 65, 3.5); let t = null;
  const own = { stock: n => box.get(n) || 0, sources: n => box.get(n) ? [{ count: box.get(n), chest: { id: 1, x: 0, y: 65, z: 0 } }] : [], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  const drop = new Map(), seen = new Map(), taken = []; if (slow) Object.assign(own, { dropoffChest: (bot, name, { skip } = {}) => skip?.has(2) ? null : { id: 2, x: 0, y: 65, z: 0 }, reportContents: (id, l) => { assert.equal(id, 2); seen.clear(); for (const i of l) seen.set(i.name, (seen.get(i.name) || 0) + i.count); },
    sources: (n, { chestIds } = {}) => (chestIds ? chestIds.includes(2) && seen.get(n) ? [{ count: seen.get(n), chest: { id: 2 } }] : [] : box.get(n) ? [{ count: box.get(n), chest: { id: 1, x: 0, y: 65, z: 0 } }] : []) });
  t = await setup({ size: 10, others: { storages: { of: () => own }, gathering: { canGather: n => !/quartz/.test(n), cancelCollect() {}, collect: async (id, q) => { asked.push(`${q.item} ${q.count}`); const got = await gets(t, t.live.get(id), q, box); t.w.give(t.live.get(id).username, q.item, got); return { ok: got >= q.count, got }; } } } }); require("../index")._handmade(hand); addBenches(t.w, null, { ms: 30 }); hand._test.fast(30);
  const take = C.takeFromNetwork, use = C.useChest, into = I.putIntoChest;
  C.takeFromNetwork = async (bot, q) => { const from = q.chests ? drop : box, got = t.w.give(bot.username, q.item, Math.min(q.need, from.get(q.item) || 0)); from.set(q.item, (from.get(q.item) || 0) - got); if (q.chests) seen.set(q.item, from.get(q.item)); if (got) taken.push({ item: q.item, got, drop: !!q.chests, at: Date.now() }); await t.wait(200); return { got, problems: [] }; };
  C.useChest = async (bot, p, x, fn) => ({ matched: true, value: await fn(slow ? { inventoryStart: 54, get slots() { return [...drop].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count })).concat(Array(60).fill(null)).slice(0, 54).concat(bot.inventory.items()); } } : {}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); const to = slow ? drop : box; to.set(i.name, (to.get(i.name) || 0) + i.count); n += i.count; } await t.wait(100); return n; };
  try {
    const bots = Array.from({ length: n }, () => t.add()); for (const [k, b] of bots.entries()) { await t.enter(b.id, inChest ? SITE.offset(k % 3, 0, Math.floor(k / 3)) : SITE.offset(k, 0, k ? -2 : 0), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; for (const [n, c] of [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["diamond_sword", 1], ["diamond_hoe", 1], ["cobbled_deepslate", 64], ["cobblestone", 192], ["bread", 64], ["dirt", 90]]) t.w.give(b.username, n, c); }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: rooms.map(type => ({ type })), site: "end", floors: 3 } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 60, alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
    const b = (await t.view()).builds.find(x => x.id === bid), bp = planner.build(b.plan, t.w.registry).rotated(b.turn), e = bp.middle || bp.entrance, o = [b.at.x - e.x, b.at.y - e.y, b.at.z - e.z], chests = [], open = [], ph = leave && createProject({ id: 9, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: t.w.registry }); let k = 0;
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i), q = [p.x + o[0], p.y + o[1], p.z + o[2]]; if (leave) { if (leave(w, ph.phase(i), i, bp, ph, q)) open.push([q, w.name]); else t.w.set(...q, w.name, w.props); } else if (w.name === "chest" && k++ % 8) chests.push(q); else if (/^(potatoes|carrots|wheat|beetroots|water)$/.test(w.name)) continue; else if (w.name === "farmland") t.w.set(...q, "dirt", {}); else t.w.set(...q, w.name, w.props); }
    if (after) await after({ t, bp, o, ph, bid }); const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: bots.slice(1).map(x => x.id), count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const stand = () => chests.filter(q => t.w.at(...q)?.name === "chest").length, why = async () => JSON.stringify({ stand: stand(), of: chests.length, open: open.filter(([q, n]) => t.w.at(...q)?.name !== n).length, asked, drop: [...drop], taken: taken.slice(-12), box: [...box], bots: (await t.view()).bots.map(x => x.work), logs: t.logs.slice(-30) }, null, 1);
    assert.ok(leave || chests.length > 100); await check({ t, box, asked, stand, all: chests.length, why, open, taken, seen });
  } finally { C.takeFromNetwork = take; C.useChest = use; I.putIntoChest = into; await t.close(); }
}
test("with wood in the storage the crew makes the missing chests and lays them, also while others are out for logs", { timeout: 200000 }, () => base({ has: { dirt: 200, oak_planks: 700, spruce_planks: 400, birch_log: 80, cobbled_deepslate: 300 }, gets: async (t, bot, q) => { await t.wait(Math.min(q.timeoutMs, /log/.test(q.item) ? 150000 : 2000)); return q.count; } }, async ({ t, stand, all, why }) => {
  assert.ok(await t.until(() => stand() >= all - 6, 150000), await why()); assert.ok(!/taking \d+ dirt/.test(t.logs.join()), "no dirt for fields that have it");
}));
// The farm waited for one comparator, whose quartz lay in a chest, and for 28 observers in a drop-off chest nobody had sorted. Meanwhile bots
// fetched the blocks to close it with and put them back.
test("a farm gets its last parts out of what lies there, also what nobody has sorted yet, and nothing is fetched for closing it before", { timeout: 320000 }, () => base({ n: 4, slow: true, rooms: ["storage", "furnace", "workshop", "pumpkin"], leave: (w, phase) => phase === PHASE.close || w.name === "comparator",
  has: { quartz: 29, cobblestone: 640, redstone: 30, oak_log: 64, coal: 64, piston: 60, cobbled_deepslate: 640, cobbled_deepslate_slab: 256 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; } }, async ({ t, open, taken, why, asked }) => {
  const left = n => open.filter(([q, name]) => (!n || name === n) && t.w.at(...q)?.name !== name).length; assert.equal(left("comparator"), 1); assert.ok(left("observer") >= 28 && left() > 200, `${left()}`);
  assert.ok(await t.until(() => !left("comparator"), 150000), await why()); const at = Date.now(); assert.deepEqual(taken.filter(x => /^(cobbled_deepslate|piston|observer)$/.test(x.item) && x.at < at - 3000), [], "nothing to close it with before");
  assert.ok(await t.until(() => left() < 180, 120000), await why()); assert.ok(!asked.some(x => /quartz/.test(x)));
}));
test("what lies in the drop-off chests counts, and only once", () => {
  const { createDrops } = require("../src/drops"), index = { 1: { observer: 4 }, 2: { observer: 28 }, 3: {} }, api = both => ({ stock: n => [1, ...both ? [2] : []].reduce((t, c) => t + (index[c][n] || 0), 0), dropoffChest: (b, n, { skip }) => [2, 3].filter(c => !skip.has(c)).map(id => ({ id }))[0] || null,
    sources: (n, { chestIds = null } = {}) => (chestIds || [1, ...both ? [2] : []]).filter(c => index[c][n]).map(id => ({ chest: { id }, count: index[id][n] })), reportContents: (id, l) => { index[id] = {}; for (const i of l) index[id][i.name] = i.count; } });
  let t = 0; const d = createDrops({ now: () => t }), st = api(false); assert.equal(d.stock(st, "observer"), 32); assert.deepEqual(d.rows(st, "observer").map(r => r.chest.id), [2]); assert.equal(createDrops().stock(api(true), "observer"), 32, "a storage that counts it already");
  assert.equal(d.told(st, { id: 3 }, { inventoryStart: 2, slots: [null, { name: "piston", count: 7 }, { name: "dirt", count: 9 }] }), true); assert.equal(d.stock(st, "piston"), 7); assert.equal(d.stock(st, "dirt"), 0, "that is in the bag");
  assert.equal(d.told(st, {}, {}), false); assert.equal(createDrops().stock({ stock: () => 5 }, "dirt"), 5); assert.equal(createDrops().stock(null, "dirt"), 0);
});
test("one part that holds up the closing of a farm counts as holding it up", () => {
  const { p } = built([{ type: "pumpkin" }], ["comparator"]); assert.ok(p.holds("comparator"));
});
// "threw 4 stacks away: 258 spruce log (more than the build takes now)", by a bot that was out for 385 of them.
test("the logs a bot was sent out for aren't thrown away when enough wood came into the storage meanwhile", () => {
  const bag = require("../src/bag"), l = [["spruce_log", 64], ["spruce_log", 64], ["spruce_log", 64], ["spruce_log", 64], ["spruce_log", 2], ["granite", 64], ["granite", 64], ["granite", 64]].map(([name, count], slot) => ({ name, count, slot })), bot = { registry: reg, inventory: { items: () => l, emptySlotCount: () => 2, slots: l } };
  const gone = trip => bag.junk(bot, { keep: new Set(["chest", "oak_log", "oak_planks"]), want: 10, plain: () => true, hard: true, trip: new Set(["chest", "oak_log", "oak_planks"]), need: n => /_log$/.test(n) ? bag.woodKept(n, l, { build: 0, trip }) : 0 }).map(i => i.name);
  assert.ok(gone(0).includes("spruce_log"), "without knowing what it is out for"); assert.ok(!gone(386).includes("spruce_log")); assert.ok(gone(386).includes("granite"));
});
// A second trip that begins before it was home: what it still has of the first load counts too, until it lies in the storage.
test("logs of the trip before stay with it on the next one too, as many as it still has", () => {
  const bag = require("../src/bag"), l = [{ name: "spruce_log", count: 64 }, { name: "spruce_log", count: 64 }, { name: "birch_log", count: 20 }, { name: "dirt", count: 64 }];
  assert.equal(bag.woodOut(l, { before: 385 }), 148); assert.equal(bag.woodOut(l, { before: 100, asked: 50 }), 150); assert.equal(bag.woodOut(l, { asked: 900 }), 640); assert.equal(bag.woodOut(l, {}), 0);
  assert.equal(bag.woodKept("spruce_log", l, { trip: bag.woodOut(l, { before: 385 }) }), 128);
});
// ---- The end of a build that never came: ten bots, 21,383 of 21,386 steps, fifty opened walls in half an hour.
test("cane that has grown is no space to clear, and a wrong plant on a field of the build is dug out", () => {
  const { p, W, at } = built([{ type: "sugarcane" }, { type: "crops" }], []), cane = p.cells.filter(i => p.want(i).name === "sugar_cane"), field = p.cells.find(i => p.want(i).name === "potatoes"), key = q => q.join(), look = (q, name, props = {}) => { W.set(key(q), { name, props }); const i = p.cellAt(...q); p.look(i, at(...q), at); return p.status[i]; };
  assert.ok(cane.length > 10); const [x, y, z] = p.pos(cane[0]); assert.equal(p.wantAt(x, y + 1, z)?.name, "air"); assert.equal(look([x, y + 1, z], "sugar_cane"), 1); assert.equal(look([x, y + 1, z], "dirt"), 2, "anything else goes");
  const q = p.pos(field); assert.equal(look(q, "carrots"), 2); assert.ok(p.wrongPlant(q, at(...q))); assert.equal(p.wrongPlant([q[0], q[1] + 40, q[2]], f.of("carrots")), false, "somebody's field elsewhere"); assert.equal(look(q, "potatoes"), 1); assert.equal(p.wrongPlant(q, at(...q)), false);
});
test("a block that is left out doesn't keep the build from ending, and the page says where it is", () => {
  const { p, left, put, W, at } = built([{ type: "furnace" }], ["cobbled_deepslate"]); const l = left("cobbled_deepslate"), one = l.pop(); assert.ok(l.length > 5); l.forEach(put); for (let n = 0; n < 9000; n++) { const k = p.frontier().filter(i => i !== one); if (!k.length) break; k.forEach(put); }
  assert.notEqual(p.progress().phase, "finished"); p.giveUp(one, "no bot found a way to it"); for (let n = 0; n < 99; n++) p.frontier().forEach(put); assert.equal(p.progress().phase, "finished"); assert.deepEqual(p.progress().problems.map(x => [x.why, x.count]), [["no bot found a way to it", 1]]);
  W.set(p.pos(one).join(), p.want(one)); p.look(one, at(...p.pos(one)), at); assert.equal(p.progress().stuck, 0, "somebody put it there after all");
});
test("one block nobody can get to doesn't send the whole crew in circles", { timeout: 260000 }, () => { let pick = null;
  return base({ n: 6, rooms: ["storage", "furnace", "sugarcane"], has: { cobbled_deepslate: 640, cobbled_deepslate_slab: 200, iron_door: 1 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; },
    leave: (w, phase, i, bp, ph) => { if (pick === null) { const l = []; for (let j = 0; j < bp.cells.length; j++) if (bp.cells[j] && bp.palette[bp.cells[j]].name === "cobbled_deepslate" && ph.phase(j) === PHASE.frame && bp.areas[bp.group[j] - 1]?.kind === "furnace") l.push(j); pick = l[l.length >> 1]; } return i === pick || w.name === "iron_door"; },
    after: ({ t, bp, o }) => { const p = bp.xyz(pick); for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) t.w.set(p.x + o[0] + a, p.y + o[1] + b, p.z + o[2] + c, "obsidian", {}); } }, async ({ t, why }) => {
    assert.ok(await t.until(async () => (await t.view()).builds[0].done, 200000), await why()); const n = re => t.logs.filter(l => re.test(l)).length; assert.ok(n(/opens a wall/) <= 6, `${n(/opens a wall/)} walls opened`); assert.ok(n(/no way through from here/) <= 6, `${n(/no way through from here/)} times /home`);
  }); });
// The door was the one thing missing, and for half an hour every bot took helper blocks away, up to 190 of them.
test("the door of the way in comes before the last helper blocks, however many there are", { timeout: 200000 }, () => { const heap = [];
  return base({ n: 2, rooms: ["storage", "furnace"], has: { iron_door: 1, cobblestone: 640 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; }, leave: w => w.name === "iron_door",
    after: async ({ t, bp, o, bid }) => {
      const cols = [], had = []; for (let x = -10; x <= 10; x++) for (let z = -12; z <= 12; z++) cols.push(`${x},${z}`); for (let x = -80; x <= 80; x++) for (let z = -80; z <= 80; z++) for (let y = 55; y < 72; y++) if (!["air", undefined].includes(t.w.at(x, y, z)?.name) && !bp.get(x - o[0], y - o[1], z - o[2])) had.push(`${x},${y},${z}`);
      for (const { box: b } of bp.areas) for (let x = b.x1 + 1; x < b.x2; x += 2) for (let z = b.z1 + 1; z < b.z2; z += 2) { let y = b.y2 + 6; while (y > b.y1 && t.w.at(x + o[0], y - 1 + o[1], z + o[2])?.name === "air") y--; for (const up of [0, 1]) { const q = [x + o[0], y + up + o[1], z + o[2]]; heap.push(q); t.w.set(...q, "cobblestone", {}); } }
      t.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(`building_before_${bid}`, JSON.stringify({ cols, had })); await t.wait(5000);
    } }, async ({ t, open, why }) => {
    const [q] = open.find(x => x[1] === "iron_door"), left = () => heap.filter(p => t.w.at(...p)?.name === "cobblestone").length; assert.ok(heap.length > 70, `${heap.length}`);
    assert.ok(await t.until(() => t.w.at(...q)?.name === "iron_door", 90000), await why()); assert.ok(left() > heap.length * 0.7, `${left()} of ${heap.length} still there when the door went in`);
    assert.ok(await t.until(async () => left() < heap.length / 2, 60000), "and they go on with the rest"); }); });
// After a restart the one builder came out of the waiting world, far off, and left for hoppers and walls the base had long, with ten others
// standing there. Nobody had looked at anything yet, so all of it counted as missing, and the fields as well.
for (const near of [true, false]) test(`after a restart nobody goes out for what stands there already: ${near ? "another bot at the base looks it over" : "the builder goes home and looks itself"}`, { timeout: 200000 }, () => base({ n: 2, rooms: ["storage", "furnace"], has: { iron_door: 1, cobblestone: 640 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; }, leave: w => w.name === "iron_door" }, async ({ t, box, asked, why }) => {
  const now = async () => (await t.view()).builds[0]; assert.ok(await t.until(async () => (await now()).done, 100000), await why()); const [a, b] = [...t.live.values()], bid = (await now()).id, home = t.homes[a.username], from = t.said.length, went = asked.length;
  // Starting a finished build again forgets what was seen, as a restart does.
  t.w.warp(a.username, new Vec3(-70.5, 65, 60.5), "overworld"); if (!near) t.w.warp(b.username, new Vec3(-60.5, 65, 60.5), "overworld"); await t.wait(1500); for (const n of box.keys()) box.set(n, 0); for (const i of a.inventory.items()) if (!/diamond_|bread/.test(i.name)) t.w.take(a.username, i.name, i.count); t.w.give(a.username, "diamond_pickaxe", 1); if (near) t.homes[a.username] = null;
  const r = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1], agreed: true }); assert.equal(r.code, 200, r.out.error); assert.deepEqual(r.out.result?.refused || [], []); await t.wait(3500);
  assert.ok(await t.until(async () => (await now()).progress?.surveyed, 25000), await why()); assert.ok((await now()).progress.done >= (await now()).progress.total - 2, JSON.stringify((await now()).progress));
  const said = t.said.slice(from).filter(x => x.startsWith(a.username)); assert.deepEqual(asked.slice(went), []); assert.ok(!said.some(x => /\/rtp/.test(x)), said.join("\n")); if (!near) assert.ok(said.some(x => /\/home/.test(x)), said.join("\n")); assert.ok(home && b);
}));
test("a bot whose home is in the middle of the chests gets let out by another one, and blames no block", { timeout: 320000 }, () => base({ n: 4, slow: true, inChest: true, rooms: ["storage", "furnace", "workshop", "pumpkin"], leave: (w, phase) => phase === PHASE.close,
  has: { cobblestone: 640, redstone: 30, piston: 60, observer: 28, cobbled_deepslate: 640, cobbled_deepslate_slab: 256, hopper_minecart: 1 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; } }, async ({ t, open, why }) => {
  const left = () => open.filter(([q, name]) => t.w.at(...q)?.name !== name).length, n = re => t.logs.filter(l => re.test(l)).length, had = left(); assert.ok(had > 200);
  assert.ok(await t.until(() => left() < had - 60, 200000), await why()); assert.ok(n(/is shut in where it stands/) > 0, await why()); assert.ok(n(/opens a wall/) <= 8, `${n(/opens a wall/)} walls opened`);
}));
test("a wall that is open for a moment counts as open on the page and for its room", async () => {
  const { p, left, put, at } = built([{ type: "crops" }, { type: "furnace" }], ["furnace"]), n = left().length, i = p.cells.find(i => p.want(i).name === "cobbled_deepslate" && p.phase(i) === PHASE.frame && p.group(i) === 1), all = p.progress(), room = () => p.rooms()[0].stands; await p.survey(at); assert.ok(n > 0); assert.equal(room(), true);
  p.openUp(...p.pos(i)); assert.equal(p.status[i], 1); assert.equal(p.progress().done, all.done - 1); assert.equal(p.holes(), 1); assert.equal(room(), false); put(i); assert.equal(p.progress().done, all.done); assert.equal(p.holes(), 0); assert.equal(room(), true);
});
test("a harvested field isn't work for the builders until nobody has sown it again for a while", async () => {
  const real = Date.now; let later = 0; Date.now = () => real() + later;
  try { const { p, left, put, W, at } = built([{ type: "crops" }], []), i = p.cells.find(i => p.phase(i) === PHASE.plant), k = p.pos(i).join(); assert.equal(left().length, 0); assert.equal(p.frontier().length, 0); await p.survey(at);
    W.delete(k); p.look(i, at(...p.pos(i)), at); assert.equal(p.frontier().length, 0); assert.equal(p.progress().done, p.progress().total); assert.equal(p.rooms()[0].stands, true);
    put(i); W.delete(k); p.look(i, at(...p.pos(i)), at); later = 9 * 60000; assert.equal(p.frontier().length, 0); later = 11 * 60000; assert.deepEqual(p.frontier(), [i]); p.look(i, at(...p.pos(i)), at); assert.deepEqual(p.frontier(), [i], "from then on it is planted by the build");
    W.set(k, { name: "carrots" === p.want(i).name ? "potatoes" : "carrots", props: {} }); p.look(i, at(...p.pos(i)), at); assert.notEqual(p.status[i], 1, "a wrong crop is still a wrong crop"); } finally { Date.now = real; }
});
test("the way in is closed though the fields still wait for plants", () => {
  const no = ["potato"], { p, left } = built([{ type: "crops" }, { type: "furnace" }], no); assert.ok(left("potatoes").length > 10); assert.equal(left("iron_door").length, 0); assert.ok(left().every(i => p.want(i).name === "potatoes"), [...new Set(left().map(i => p.want(i).name))].join());
  const two = built([{ type: "crops" }, { type: "furnace" }], ["furnace"]); assert.ok(two.left("iron_door").length > 0, "for a furnace it does wait");
});
// Twelve helper blocks under a field were given up on four times, and stood there when the base was finished. Somebody may have laid a path
// beside it meanwhile, which looks the same.
test("a base finished with helper blocks under a field: its crew takes just those away, closes the floor again, and lists what else stands there", { timeout: 300000 }, () => base({ n: 2, rooms: ["storage", "furnace", "workshop", "crops", "crops"], has: { iron_door: 1, cobblestone: 640, dirt: 64 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; }, leave: w => w.name === "iron_door" }, async ({ t, why }) => {
  const now = async () => (await t.view()).builds[0], get = k => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "null"), put = (k, v) => t.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
  assert.ok(await t.until(async () => (await now()).done, 100000), await why()); const bid = (await now()).id, first = get("building_builds").list[0]; assert.equal(first.result.leftover, 0); assert.ok(await t.until(() => get(`building_before_${bid}`).over, 15000), "from now on others put blocks there too"); assert.ok(first.crew?.length === 2);
  const b = first, bp = planner.build(b.plan, t.w.registry).rotated(b.turn), e = bp.middle || bp.entrance, o = [b.at.x - e.x, b.at.y - e.y, b.at.z - e.z], left = [];
  const free = (x, y, z) => bp.get(x, y, z)?.name === "farmland" && [1, 2, 3, 4].every(n => !bp.get(x, y - n, z) && t.w.at(x + o[0], y - n + o[1], z + o[2])?.name === "air");
  for (let y = 0; y < bp.sy; y++) for (let x = 0; x < bp.sx; x++) for (let z = 0; z < bp.sz; z++) for (const [a, c] of [[1, 0], [0, 1]]) if (!left.length && [0, 1, 2, 3, 4].every(k => free(x + a * k, y, z + c * k))) left.push(...[0, 1, 2, 3, 4].map(k => [x + a * k + o[0], y - 3 + o[1], z + c * k + o[2]]));
  assert.equal(left.length, 5, "a field with nothing under it"); const path = [0, 1, 2].map(k => [o[0] - 3, o[1] + 2, o[2] + 4 + k]); for (const p of [...left, ...path]) { assert.equal(t.w.at(...p)?.name, "air"); t.w.set(...p, "cobblestone", {}); } await t.wait(5000);
  const is = p => t.w.at(...p)?.name, seen = (await t.call("get", "/building/builds/:bid/extras", { bid })).out, of = (l, p) => l.find(x => String(x.at) === String(p)); assert.ok(seen.live); for (const p of [...left, ...path]) assert.equal(of(seen.extras, p)?.whose, "unknown"); assert.match(of(seen.extras, left[0]).where, /^under the Crop farm/); assert.ok(seen.dim.some(x => String(x.at) === String([left[0][0], left[0][1] + 1, left[0][2]])), "a spot for mobs, each of them");
  // As a version before this one left it.
  const saved = get("building_builds"); Object.assign(saved.list[0].result, { leftover: 5, leftAt: left }); delete saved.list[0].result.tidied; const { over, ...was } = get(`building_before_${bid}`); put(`building_before_${bid}`, was); put("building_builds", saved); t.rewrote("building_builds");
  assert.ok(await t.until(() => left.every(p => is(p) === "air"), 120000), await why()); assert.ok(await t.until(async () => (await now()).done, 90000), await why()); assert.ok(path.every(p => is(p) === "cobblestone"), "nobody can tell whose that is"); const end = get("building_builds").list[0].result; assert.equal(end.leftover, 0); assert.equal(end.stuck, 0);
  await t.wait(6000); const r = get("building_builds").list[0]; assert.ok(r.done, "and that was it"); assert.deepEqual(r.result.extras.filter(x => x.name === "cobblestone").map(x => String(x.at)).sort(), path.map(String).sort()); assert.ok(!t.logs.some(l => /error/i.test(l) && /Base building/.test(l)), t.logs.filter(l => /error/i.test(l)).join());
}));
for (const [old, own] of [[false], [true], [false, true]]) test(`${own ? "a crew without colored blocks makes them itself" : old ? "a base finished before that gets them too" : "once a base stands"}: red under the dump chests and green under the output chest, and the chests stay`, { timeout: 300000 }, () => base({ n: 2, rooms: ["storage", "furnace"], has: { iron_door: 1, cobblestone: 640, redstone_block: own ? 0 : 9, green_wool: own ? 0 : 5 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; }, leave: w => w.name === "iron_door",
  after: ({ t }) => { if (!old) return; const l = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); l.list[0].painted = true; t.db.prepare("UPDATE settings SET value=? WHERE key='building_builds'").run(JSON.stringify(l)); t.rewrote("building_builds"); } }, async ({ t, why }) => {
  const now = async () => (await t.view()).builds[0], b = await now(), bp = planner.build(b.plan, t.w.registry).rotated(b.turn), e = bp.middle || bp.entrance, o = [b.at.x - e.x, b.at.y - e.y, b.at.z - e.z], area = bp.areas.find(a => a.kind === "storage"), name = (c, d) => t.w.at(c.x + o[0], c.y + d + o[1], c.z + o[2])?.name;
  const under = r => area.chests.filter(c => c.role === r && bp.get(c.x, c.y - 1, c.z).name !== "chest").map(c => name(c, -1)), broken = []; const set = t.w.set; t.w.set = (x, y, z, n, ...r) => { if (t.w.at(x, y, z)?.name === "chest" && n !== "chest") broken.push([x, y, z]); return set.call(t.w, x, y, z, n, ...r); };
  if (old) { assert.ok(await t.until(async () => (await now()).done, 100000), await why()); assert.deepEqual([...under("dropoff"), ...under("bringto")], Array(4).fill("cobbled_deepslate")); const l = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); delete l.list[0].painted; t.db.prepare("UPDATE settings SET value=? WHERE key='building_builds'").run(JSON.stringify(l)); t.rewrote("building_builds"); }
  assert.ok(await t.until(async () => under("dropoff").concat(under("bringto")).every(n => /redstone|green/.test(n)) && (await now()).done, 150000), await why());
  assert.deepEqual(under("dropoff"), ["redstone_block", "redstone_block"]); assert.deepEqual(under("bringto"), Array(2).fill(own ? "green_terracotta" : "green_wool")); assert.ok(area.chests.every(c => name(c, 0) === "chest")); assert.deepEqual(broken, [], "no chest was ever taken away"); assert.ok(under("trash").every(n => n === "cobbled_deepslate"));
  const wrong = []; for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i), n = t.w.at(p.x + o[0], p.y + o[1], p.z + o[2])?.name; if (n !== w.name && !/^(redstone_block|green_wool|green_terracotta)$/.test(n)) wrong.push(`${w.name} ${n}`); } assert.deepEqual(wrong, [], "all else as it was"); await t.wait(5000); assert.ok((await now()).done);
}));
// Four cobblestone and two slabs nobody could account for stood at a finished base, among 29 blocks of the villager halls.
test("blocks picked on the page are taken away from a finished base, also out of a hall with villagers, and nothing else; the halls' own blocks aren't on the list", { timeout: 300000 }, () => base({ n: 2, rooms: ["storage", "furnace", "librarians"], has: { iron_door: 1, cobblestone: 640 }, gets: async (t, bot, q) => { await t.wait(1500); return q.count; }, leave: w => w.name === "iron_door" }, async ({ t, why }) => {
  const now = async () => (await t.view()).builds[0], b = await now(), bid = b.id, bp = planner.build(b.plan, t.w.registry).rotated(b.turn), e = bp.middle || bp.entrance, o = [b.at.x - e.x, b.at.y - e.y, b.at.z - e.z], is = p => t.w.at(...p)?.name, box = bp.areas.find(a => a.kind === "librarians").box, hatch = [], aisle = [];
  assert.ok(await t.until(async () => (await now()).done, 100000), await why()); assert.ok(await t.until(() => t.db.prepare("SELECT value FROM settings WHERE key=?").get(`building_before_${bid}`)?.value.includes('"over":true'), 15000));
  for (let x = box.x1 + 1; x < box.x2; x++) for (let z = box.z1 + 1; z < box.z2; z++) for (let y = box.y1 + 1; y < box.y2; y++) if (/_trapdoor$/.test(bp.get(x, y, z)?.name)) hatch.push([x + o[0], y - 1 + o[1], z + o[2]]);
  const mid = [Math.floor((box.x1 + box.x2) / 2), Math.floor((box.z1 + box.z2) / 2)]; for (let z = box.z1 + 3; z < box.z2 - 2; z++) if (["air"].includes(is([mid[0] + o[0], hatch[0][1], z + o[2]])) && is([mid[0] + o[0], hatch[0][1] - 1, z + o[2]]) !== "air") aisle.push([mid[0] + o[0], hatch[0][1], z + o[2]]);
  assert.ok(hatch.length > 4 && aisle.length > 2, `${hatch.length} ${aisle.length}`); const own = [[hatch[0], "composter"], [hatch[1], "lectern"], [hatch[2], "oak_planks"], [hatch[3], "cobblestone"]];
  const hang = [o[0] - 2, o[1] + 2, o[2] + 5], slab = [o[0] - 1, o[1] + 2, o[2] + 8], stays = [o[0] - 2, o[1] + 2, o[2] + 12], chest = [o[0] - 2, o[1] + 2, o[2] + 15], picks = [aisle[1], hang, slab];
  for (const [p, n] of [...own, [aisle[1], "cobblestone"], [hang, "cobblestone"], [slab, "cobbled_deepslate_slab"], [stays, "cobblestone"], [chest, "chest"]]) { assert.equal(is(p), "air", `${n} ${p}`); t.w.set(...p, n, {}); } await t.wait(5000);
  const list = async () => (await t.call("get", "/building/builds/:bid/extras", { bid })).out, of = (l, p) => l.extras.find(x => String(x.at) === String(p)), l = await list(); for (const [p, n] of own) assert.equal(of(l, p), undefined, n); for (const p of [...picks, stays, chest]) assert.equal(of(l, p)?.whose, "unknown", String(p)); assert.ok(of(l, chest).holds);
  const walls = []; for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const p = bp.xyz(i), q = [p.x + o[0], p.y + o[1], p.z + o[2]]; walls.push([q, is(q)]); }
  assert.equal((await t.call("post", "/building/builds/:bid/extras/take", { bid }, { at: [chest] })).code, 409); const r = await t.call("post", "/building/builds/:bid/extras/take", { bid }, { at: [...picks, chest, hatch[0]] }); assert.equal(r.code, 200, r.out.error); assert.deepEqual(r.out.result, { count: 3, start: false });
  assert.ok(await t.until(() => picks.every(p => is(p) === "air"), 120000), `${picks.map(is)} ${await why()}`); assert.ok(await t.until(async () => (await now()).done, 90000), await why()); await t.wait(3000);
  assert.equal(is(stays), "cobblestone"); assert.equal(is(chest), "chest"); for (const [p, n] of own) assert.equal(is(p), n); const gone = new Set(picks.map(String)); assert.deepEqual(walls.filter(([q, n]) => !gone.has(String(q)) && is(q) !== n).map(([q, n]) => `${n} ${is(q)}`), [], "all else as it was");
}));
test("one helper block three under a floor that hangs over the void: out through a gap in that floor, once, and nothing new is left", { timeout: 60000 }, async () => {
  const registry = require("prismarine-registry")("26.1"), { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), { Vec3 } = require("vec3"), planner = require("../src/planner"), loader = require("../src/loader");
  for (const turn of [0, 1]) {
    const conf = planner.validate({ site: "end", floors: 0, rooms: [{ type: "endgrinder", options: { loader: false } }] }, planner.DEFAULTS, registry), bp = loader.addTo(planner.build(conf, registry).rotated(turn), planner.styleOf(conf, registry)), o = { x: 5 - bp.entrance.x, y: 65 - bp.entrance.y, z: 5 - bp.entrance.z }, l = loader.lines(bp)[0];
    const name = (x, y, z) => bp.get(x, y, z)?.name || "air", free = (...p) => name(...p) === "air"; let pad = 0; for (let y = l.foot.y; y < l.top.y; y++) if (name(l.top.x, y, l.top.z) === "cobbled_deepslate" || name(l.top.x + 4, y, l.top.z + 4) === "cobbled_deepslate") pad = y;
    const spots = []; for (let x = 0; x < bp.sx; x++) for (let z = 0; z < bp.sz; z++) if (!free(x, pad, z) && [1, 2, -1, -2, -3].every(n => free(x, pad + n, z))) spots.push([Math.abs(x - l.end.x) + Math.abs(z - l.end.z), x, z]); assert.ok(spots.length, "a floor over nothing"); spots.sort((a, b) => a[0] - b[0]);
    const t = [spots[8][1] + o.x, pad - 3 + o.y, spots[8][2] + o.z];
    const w = await createWorld({ ground: null, size: 8, build: ({ set }) => { for (const [i, b] of bp.blocks()) { const p = bp.xyz(i); set(p.x + o.x, p.y + o.y, p.z + o.z, b.name, b.props); } set(...t, "cobblestone", {}); } });
    try {
      const b = await w.join("bot", new Vec3(l.end.x + o.x + 5.5, pad + o.y + 1, l.end.z + o.z + 0.5)), r = await runBuild(w, { bp, origin: o, bots: [b], ms: 25000, temps: [t], opened: bp.openings });
      assert.ok(r.project.finished(), JSON.stringify(r.project.progress())); assert.deepEqual(r.wrong, []); assert.equal(w.at(...t).name, "air"); assert.equal(r.project.tempCount(), 0); assert.ok(b.entity.position.y > pad + o.y, "still on the floor");
    } finally { w.close(); }
  }
});
