const { createWorld, item, wait, registry, HOME, SPAWN, Vec3 } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const items = require("../src/items");
const MIN = 60000, KITS = { x: 14, y: 64, z: 6 }, DUMP = { x: 6, y: 64, z: 6 }, STORE = { x: 6, y: 64, z: 14 };
const kitSet = () => ["helmet", "chestplate", "leggings", "boots", "sword", "pickaxe", "axe", "shovel"].map(k => item(`netherite_${k}`, { unbreaking: 3 }));
const box = (inside = kitSet(), color = "red") => item(`${color}_shulker_box`, { inside });

// A home with a finished kits chest, a dump chest and one storage chest.
function start({ config = {}, kits = null, store = [], bot = {}, gathering = false, claims = () => false, fishing = null, kitsConfig = {} } = {}) {
  const j = { kind: "ongoing", label: "Fishing", calls: [], has: () => true, busy: () => false, pause: async () => { j.calls.push("pause"); }, resume: async () => { j.calls.push("resume"); } };
  const w = createWorld({ jobs: { fishing: fishing || j, kits: { kind: "request", claims } }, settings: { combat_bots: { 7: { homeSpot: HOME, fleeLow: false, ...config } }, ...(gathering ? { gathering_running: { 7: true } } : {}), ...(kits ? { kits_config: { output: "chest", outputChest: KITS, ...kitsConfig } } : {}) } });
  const kitsChest = kits && w.chest(KITS.x, KITS.y, KITS.z, kits, "Finished kits"), dump = w.chest(DUMP.x, DUMP.y, DUMP.z, [], "dumpchest"), shelf = w.chest(STORE.x, STORE.y, STORE.z, store, "Gear");
  w.db.prepare("INSERT INTO chests(id,x,y,z,role,name) VALUES(1,?,?,?,'dropoff','dumpchest')").run(DUMP.x, DUMP.y, DUMP.z);
  w.shared.storage = { sources: name => shelf.slots.map((it, slot) => it?.name === name && { chest: { id: 2, ...STORE, name: "Gear" }, slot, count: it.count, desc: { name: it.name, enchants: it.enchants, components: it.components } }).filter(Boolean), reportContents: () => {} };
  return { w, j, kitsChest, dump, shelf, bot: w.connect({ at: [20.5, 64, 10.5], ...bot }) };
}
const worn = bot => [5, 6, 7, 8].map(i => bot.inventory.slots[i]?.name || null);
const settled = async (w, bot, ms = 15 * MIN) => { await wait(3000); const ok = await wait(ms, () => !bot.torikHold); await wait(1000); assert.ok(ok, `still held: ${JSON.stringify((w.combat.stats(7) && w.read("combat_regear")))}\n${w.logs.map(l => l.text).slice(-25).join("\n")}`); };
const dead = async (w, bot, where = HOME) => { await wait(3000); return bot.die({ respawnAt: where === HOME ? new Vec3(11.5, 64, 11.5) : where }); };
const say = w => w.logs.map(l => l.text).slice(-30).join("\n");

test("which piece is better", () => {
  const better = (a, b) => assert.ok(items.compare(items.rank(a, registry), items.rank(b, registry)) > 0);
  better(item("diamond_sword", { sharpness: 12 }), item("diamond_sword", { sharpness: 5, xp: 5 })); better(item("diamond_sword", { sharpness: 15 }), item("netherite_sword", { sharpness: 12 })); better(item("diamond_sword", { sharpness: 5, xp: 1 }), item("netherite_sword", { sharpness: 5 }));
  assert.ok(items.compare(items.byXp(items.swordFacts(item("diamond_sword", { sharpness: 7, xp: 5 }), registry)), items.byXp(items.swordFacts(item("netherite_sword", { sharpness: 12 }), registry))) > 0);
});
test("died near home: picks everything up, wears it again, no kit used", async () => {
  const { w, bot, j, kitsChest } = start({ kits: [box()], bot: { items: [item("diamond_sword", { sharpness: 5 }), item("bread", 12), item("iron_ingot", 40)], worn: [item("iron_helmet")] } });
  await dead(w, bot); assert.ok(bot.torikHold); assert.strictEqual((await w.overview(7)).regear.pending, true); await settled(w, bot);
  assert.deepStrictEqual(bot.has(), { diamond_sword: 1, bread: 12, iron_ingot: 40, iron_helmet: 1 }); assert.strictEqual(worn(bot)[0], "iron_helmet"); assert.deepStrictEqual(kitsChest.names(), ["red_shulker_box"]);
  assert.deepStrictEqual(bot.chats, []); assert.match(w.told(/Got back/)[0].text, /54 of 54/); assert.deepStrictEqual(w.read("combat_regear"), {}); assert.strictEqual(j.calls.filter(c => c === "resume").length, 0, "the job wasn't paused"); w.close();
});
test("respawned far away: /home once although it's held, then the gear", async () => {
  const { w, bot } = start({ bot: { items: [item("diamond_sword")] } }); await dead(w, bot, SPAWN); assert.ok(bot.torikHold); await settled(w, bot);
  assert.deepStrictEqual(bot.chats, ["/home"]); assert.ok(w.logged(/\/home took the bot home/).length); assert.strictEqual(bot.has("diamond_sword"), 1, say(w)); w.close();
});
test("/home that fails is tried 3 times, then the bot is let go; near home later the gear run goes on", async () => {
  const { w, bot } = start({ bot: { items: [item("diamond_sword")] }, store: [item("iron_sword")] }); bot.teleportsWork = () => false; const lying = await dead(w, bot, SPAWN); await settled(w, bot);
  assert.strictEqual(bot.chats.length, 3); assert.ok(w.told(/didn't get the bot home/).length); assert.ok(w.read("combat_regear")[7]); lying.forEach(e => bot.remove(e));
  bot.jump(new Vec3(12.5, 64, 12.5)); await wait(20000); await settled(w, bot); assert.strictEqual(bot.has("iron_sword"), 1, say(w)); assert.deepStrictEqual(w.read("combat_regear"), {}); w.close();
});
test("items gone: one finished kit, worn, the box broken and its empty box in the dump chest", async () => {
  const { w, bot, kitsChest, dump } = start({ kits: [item("netherite_sword"), box(), box(kitSet(), "blue")], bot: { items: [item("diamond_sword")], worn: [item("iron_helmet"), item("iron_boots")] } });
  (await dead(w, bot)).forEach(e => bot.remove(e)); await settled(w, bot);
  assert.deepStrictEqual(worn(bot), ["netherite_helmet", "netherite_chestplate", "netherite_leggings", "netherite_boots"], say(w)); assert.strictEqual(bot.has("netherite_sword"), 1);
  assert.deepStrictEqual(kitsChest.names(), ["netherite_sword", "blue_shulker_box"]); assert.ok(dump.names().includes("red_shulker_box"), say(w)); assert.deepStrictEqual(bot.dug, ["red_shulker_box"]);
  assert.strictEqual((await w.overview(7)).regear.kits, 1); assert.strictEqual(w.read("combat_kits_seen").kits, 1); w.close();
});
test("no kit: the best unclaimed sword from storage, and armor for the slots storage can fill", async () => {
  const { w, bot, shelf } = start({ store: [item("netherite_sword", { sharpness: 12 }), item("diamond_sword", { sharpness: 15 }), item("diamond_sword", { sharpness: 15, xp: 5 }), item("diamond_helmet"), item("iron_helmet"), item("iron_boots", { binding_curse: 1 })], claims: i => (i.components || []).some(c => c.type === "custom_data"), bot: { items: [item("iron_sword")] } });
  (await dead(w, bot)).forEach(e => bot.remove(e)); await settled(w, bot);
  assert.deepStrictEqual(bot.inventory.slots.filter(Boolean).filter(i => /sword/.test(i.name)).map(i => items.swordFacts(i, registry).sharp), [15], say(w)); assert.deepStrictEqual(worn(bot), ["diamond_helmet", null, null, null]);
  assert.strictEqual(shelf.names().length, 4); w.close();
});
test("a bot without a sword gets none; with every switch off nothing is held or saved", async () => {
  let { w, bot } = start({ store: [item("iron_sword")], bot: { items: [item("bread", 3)] } }); (await dead(w, bot)).forEach(e => bot.remove(e)); await settled(w, bot); assert.strictEqual(bot.has("iron_sword"), 0); w.close();
  ({ w, bot } = start({ config: { recoverItems: false, useKits: false, regear: false, storageArmor: false }, bot: { items: [item("iron_sword")] } })); await dead(w, bot, SPAWN); assert.ok(!bot.torikHold); await wait(30000); assert.deepStrictEqual(bot.chats, ["/home"]); assert.deepStrictEqual(w.read("combat_regear") || {}, {}); w.close();
});
test("the third death in 10 minutes: a pause, the items stay, gear is still fetched", async () => {
  const { w, bot } = start({ store: [item("iron_sword"), item("stone_sword")], bot: { items: [item("diamond_sword")] } });
  for (let i = 0; i < 2; i++) { await dead(w, bot); await settled(w, bot); } const lying = await dead(w, bot, SPAWN); await wait(60000); assert.strictEqual(bot.chats.length, 0); assert.ok(w.told(/died 3 times/).length);
  await settled(w, bot); assert.ok(lying.some(e => e.isValid)); assert.strictEqual(bot.has("iron_sword"), 1, say(w)); w.close();
});
test("a second death on the way takes the place of the first trip", async () => {
  const { w, bot } = start({ bot: { items: [item("diamond_sword")] } }); await dead(w, bot, SPAWN); await wait(2500); await dead(w, bot, SPAWN); await settled(w, bot); assert.strictEqual(bot.chats.filter(c => c === "/home").length <= 2, true); assert.strictEqual(bot.has("diamond_sword"), 1, say(w)); w.close();
});
test("reconnected between the death and home: it still goes home", async () => {
  const { w, bot } = start({ store: [item("iron_sword")], bot: { items: [item("diamond_sword")] } }); await dead(w, bot, SPAWN); await wait(1000); bot.leave(); await wait(3000);
  const again = w.connect({ keep: true, at: [3000.5, 64, 3000.5] }); await wait(10000); await settled(w, again); assert.ok(again.chats.includes("/home")); assert.strictEqual(again.has("iron_sword") + again.has("diamond_sword"), 1, say(w)); w.close();
});
test("a death with no known home doesn't stay pending", async () => {
  const { w, bot } = start({ config: { homeSpot: null }, bot: { items: [item("diamond_sword")] } }); w.db.prepare("DELETE FROM chests").run(); await wait(11000); await dead(w, bot, SPAWN); await settled(w, bot); assert.deepStrictEqual(bot.chats, ["/home"]); assert.deepStrictEqual(w.read("combat_regear"), {}); w.close();
});
test("running away in the middle: the step stops and is finished afterwards", async () => {
  const { w, bot } = start({ config: { fleeLow: true }, store: [item("iron_sword")], bot: { items: [item("diamond_sword"), ...Array(6).fill(0).map(() => item("bread", 10))] } });
  const lying = await dead(w, bot); lying.forEach(e => { e.position.x += 9; }); await wait(20000, () => bot.pathfinder.walks > 0); const z = bot.spawnMob("zombie", 13.5, 64, 11.5); bot.hurt(8, z); bot.remove(z);
  await wait(20000); assert.ok(bot.chats.includes("/rtp")); bot.heal(20); await settled(w, bot); assert.deepStrictEqual(bot.chats, ["/rtp", "/home"]); assert.strictEqual(bot.has("diamond_sword") + bot.has("iron_sword"), 1, say(w)); assert.strictEqual(w.read("combat_regear")[7], undefined); w.close();
});
test("an idle bot fills empty armor slots from storage; a busy one doesn't", async () => {
  for (const busy of [false, true]) { const fishing = { kind: "ongoing", has: () => busy, busy: () => busy, pause: async () => {}, resume: async () => {} }, { w, bot } = start({ store: [item("iron_helmet")], fishing }); await wait(MIN); assert.strictEqual(worn(bot)[0], busy ? null : "iron_helmet"); assert.ok(!bot.torikHold); w.close(); }
});
test("gear-up: a far gatherer in iron goes home, unloads, takes one kit and ends in netherite", async () => {
  const old = ["helmet", "chestplate", "leggings", "boots"].map(k => item(`iron_${k}`)), { w, bot, j, kitsChest, dump } = start({ gathering: true, kits: [box(), box(kitSet(), "blue")], bot: { at: [5000.5, 64, 5000.5], worn: old, items: [item("iron_pickaxe"), item("bread", 20), ...Array(15).fill(0).map(() => item("cobblestone", 64)), ...Array(9).fill(0).map(() => item("arrow", 64))] } });
  const r = await w.request("POST", "/combat/:id/gear-up", 7, {}); assert.strictEqual(r.status, 200, r.body.error); assert.match((await w.request("POST", "/combat/:id/gear-up", 7, {})).body.error, /already/); await settled(w, bot);
  assert.deepStrictEqual(worn(bot), ["netherite_helmet", "netherite_chestplate", "netherite_leggings", "netherite_boots"], say(w));
  for (const t of ["sword", "pickaxe", "axe", "shovel"]) assert.strictEqual(bot.has(`netherite_${t}`), 1, t); assert.strictEqual(bot.has("bread"), 20); assert.strictEqual(bot.has("cobblestone"), 0); assert.strictEqual(bot.has("iron_helmet"), 0, say(w));
  assert.ok(["iron_helmet", "iron_boots", "red_shulker_box", "cobblestone"].every(n => dump.names().includes(n)), String(dump.names())); assert.deepStrictEqual(kitsChest.names(), ["blue_shulker_box"]); assert.deepStrictEqual(j.calls, ["pause", "resume"]); assert.ok(w.told(/^Geared up$/).length, say(w)); w.close();
});
test("gear-up in full netherite takes no kit, unless forced", async () => {
  for (const force of [false, true]) { const k = kitSet(), { w, bot, kitsChest } = start({ kits: [box()], bot: { worn: k.slice(0, 4), items: [k[4]] } }); await w.request("POST", "/combat/:id/gear-up", 7, { force }); await settled(w, bot); assert.strictEqual(kitsChest.names().length, force ? 0 : 1); w.close(); }
});
test("gear-up without a kit: better armor from storage, and the report says what is still below netherite", async () => {
  const { w, bot, dump } = start({ store: [item("diamond_helmet"), item("netherite_sword", { sharpness: 5 })], bot: { worn: ["helmet", "chestplate", "leggings", "boots"].map(k => item(`iron_${k}`)), items: [item("stone_sword")] } }); await w.request("POST", "/combat/:id/gear-up", 7, { kit: false }); await settled(w, bot);
  assert.strictEqual(worn(bot)[0], "diamond_helmet", say(w)); assert.strictEqual(bot.has("netherite_sword"), 1); assert.match(w.told(/Gear-up incomplete/)[0].text, /below netherite: helmet \(diamond\), chestplate \(iron\)/); assert.ok(dump.names().includes("iron_helmet")); assert.ok(dump.names().includes("stone_sword"), String(dump.names())); w.close();
});
test("no way home: one more try, then the job goes on", async () => {
  const { w, bot, j } = start({ kits: [box()], bot: { at: [5000.5, 64, 5000.5] } }); bot.teleportsWork = () => false; await w.request("POST", "/combat/:id/gear-up", 7, {}); await settled(w, bot, 30 * MIN); await wait(20000); await settled(w, bot, 30 * MIN);
  assert.ok(w.told(/isn't at home/).length, say(w)); assert.strictEqual(j.calls.at(-1), "resume"); assert.deepStrictEqual(w.read("combat_regear"), {}); w.close();
});
test("no free floor beside the kits chest: further away, then the packing spot, then the kit goes back", async () => {
  const floor = (w, r, name) => { for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (let y = -3; y < 0; y++) w.setBlock(KITS.x + x, 64 + y, KITS.z + z, name); };
  let s = start({ kits: [box()] }); floor(s.w, 5, "glass"); await s.w.request("POST", "/combat/:id/gear-up", 7, {}); await settled(s.w, s.bot); assert.ok(worn(s.bot)[0] === "netherite_helmet", say(s.w)); s.w.close();
  s = start({ kits: [box()], kitsConfig: { packSpot: { x: 20, y: 64, z: 6 } } }); floor(s.w, 40, "glass"); await s.w.request("POST", "/combat/:id/gear-up", 7, {}); await settled(s.w, s.bot); assert.deepStrictEqual(s.bot.placed.map(String), ["(20, 64, 6)"], say(s.w)); assert.strictEqual(worn(s.bot)[0], "netherite_helmet"); s.w.close();
  s = start({ kits: [box()] }); floor(s.w, 40, "glass"); await s.w.request("POST", "/combat/:id/gear-up", 7, {}); await settled(s.w, s.bot); await wait(20000); await settled(s.w, s.bot); assert.deepStrictEqual(s.kitsChest.names(), ["red_shulker_box"], say(s.w)); assert.ok(s.w.logged(/x glass/).length); s.w.close();
});
test("a kit box that won't break is tried again on the next run; only one kit is used", async () => {
  const { w, bot, kitsChest } = start({ kits: [box(), box(kitSet(), "blue")] }); bot.refuse = what => what === "dig"; await w.request("POST", "/combat/:id/gear-up", 7, {}); await settled(w, bot); assert.ok(w.read("combat_regear")[7].box); assert.ok(!w.told(/^Geared up$/).length);
  bot.refuse = null; await wait(20000); await settled(w, bot); assert.ok(w.told(/^Geared up$/).length, say(w)); assert.strictEqual(kitsChest.names().length, 1); assert.deepStrictEqual(w.read("combat_regear"), {}); w.close();
});
test("a box left standing: emptied without taking a kit; far ones refused; one already gone is said", async () => {
  const { w, bot, kitsChest, dump } = start({ kits: [box()] }); w.chest(18, 64, 8, kitSet(), "Shulker Box", "blue_shulker_box");
  assert.match((await w.request("POST", "/combat/:id/gear-up", 7, { box: { x: 99, y: 64, z: 8 } })).body.error, /within 32 blocks/); assert.strictEqual((await w.request("POST", "/combat/:id/gear-up", 7, { box: { x: 18, y: 64, z: 8 } })).status, 200); await settled(w, bot);
  assert.strictEqual(worn(bot)[0], "netherite_helmet", say(w)); assert.strictEqual(kitsChest.names().length, 1); assert.ok(dump.names().includes("blue_shulker_box")); w.close();
  const s = start({ kits: [] }); await s.w.request("POST", "/combat/:id/gear-up", 7, { box: { x: 18, y: 64, z: 8 } }); await settled(s.w, s.bot); assert.ok(s.w.logged(/18, 64, 8/).length, say(s.w)); s.w.close();
});
test("the kits chest's count is remembered, whichever bot opens it", async () => {
  const { w } = start({ kits: [box(), item("diamond_sword", { sharpness: 9, xp: 3 })] }), other = w.connect({ id: 8, at: [15.5, 64, 8.5] }); const block = w.blockAt(new Vec3(KITS.x, KITS.y, KITS.z)); let win; other.openBlock(block).then(x => { win = x; }); await wait(300); other.closeWindow(win);
  const seen = w.read("combat_kits_seen"); assert.strictEqual(seen.kits, 1); assert.deepStrictEqual(seen.swords, [{ name: "diamond_sword", sharp: 9, xp: 3, tier: 3 }]); w.close();
});
test("a finished sword for the XP farm: only a better one, never a box", async () => {
  const { w, bot, kitsChest } = start({ kits: [box(), item("diamond_sword", { sharpness: 9, xp: 3 }), item("netherite_sword", { sharpness: 15 })] }); let got = [];
  w.combat.takeFinishedSword(7, { better: f => f.xp >= 5 }).then(r => got.push(r)); await wait(20000); w.combat.takeFinishedSword(7, { better: f => f.xp >= 2 }).then(r => got.push(r)); await wait(20000);
  assert.deepStrictEqual(got, [false, true]); assert.strictEqual(bot.has("diamond_sword"), 1); assert.deepStrictEqual(kitsChest.names(), ["red_shulker_box", "netherite_sword"]); w.close();
});
