const { createWorld, item, wait, registry } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const items = require("../src/items");
const { armorPlan } = require("../src/wearing");
const start = (config, bot = {}) => { const w = createWorld({ settings: { combat_bots: { 7: config } } }); return { w, bot: w.connect({ at: [5000.5, 64, 5000.5], ...bot }) }; };

test("Auto Armor wears the best piece per slot, keeps an elytra, skips Curse of Binding", async () => {
  const { w, bot } = start({ autoArmor: true }, { items: [item("iron_helmet"), item("diamond_helmet"), item("leather_leggings"), item("diamond_chestplate"), item("diamond_boots", { binding_curse: 1 })], worn: [item("elytra")] });
  await wait(8000); const s = bot.inventory.slots;
  assert.strictEqual(s[5].name, "diamond_helmet"); assert.strictEqual(s[6].name, "elytra"); assert.strictEqual(s[7].name, "leather_leggings"); assert.strictEqual(s[8], null);
  bot.give(item("netherite_helmet")); await wait(4000); assert.strictEqual(s[5].name, "netherite_helmet"); assert.strictEqual(w.combat.stats(7).armorSwaps, 3); w.close();
});
test("armor values", () => {
  const v = i => items.armorScore(i, registry);
  assert.ok(v(item("diamond_helmet")) > v(item("iron_helmet"))); assert.ok(v(item("iron_helmet", { protection: 4 })) > v(item("diamond_helmet"))); assert.ok(v(item("turtle_helmet")) > 0);
  const worn = []; worn[10] = item("iron_boots", { used: 194 }); assert.strictEqual(armorPlan(worn, registry)[3].best, null, "nearly broken");
});
test("in the Nether one piece of gold stays on, so piglins leave the bot alone", () => {
  const slots = o => { const s = []; for (const [k, n] of Object.entries(o)) s[k] = item(n); return s; }, best = (s, nether) => armorPlan(s, registry, nether).map(p => p.best?.name || null);
  const s = slots({ 5: "diamond_helmet", 8: "diamond_boots", 10: "golden_boots", 11: "golden_helmet" }); assert.deepStrictEqual(best(s, false), [null, null, null, null]); assert.deepStrictEqual(best(s, true), [null, null, null, "golden_boots"], "one piece is enough");
  const on = slots({ 8: "golden_boots", 10: "diamond_boots", 11: "golden_helmet", 12: "diamond_helmet" }); assert.deepStrictEqual(best(on, true), ["diamond_helmet", null, null, null]); assert.deepStrictEqual(best(on, false), ["diamond_helmet", null, null, "diamond_boots"], "back to the best one afterwards");
  const s2 = slots({ 5: "diamond_helmet", 10: "golden_boots", 11: "golden_helmet" }); s2[8] = item("iron_boots", { binding_curse: 1 }); assert.deepStrictEqual(best(s2, true), ["golden_helmet", null, null, null], "what is cursed can't come off");
  assert.deepStrictEqual(best(slots({ 8: "diamond_boots" }), true), [null, null, null, null], "no gold, no change");
});
test("Auto Armor falls back to a shift-click, and says when nothing works", async () => {
  let { w, bot } = start({ autoArmor: true }, { items: [item("iron_boots")] }); bot.refuse = what => what === "use";
  await wait(6000); assert.strictEqual(bot.inventory.slots[8]?.name, "iron_boots"); assert.ok(w.logged(/by shift-click/).length); w.close();
  ({ w, bot } = start({ autoArmor: true }, { items: [item("iron_boots")] })); bot.refuse = (what, d) => what === "use" || (what === "click" && d.mode === 1);
  await wait(12000); assert.match(w.told(/Auto Armor/)[0].text, /couldn't put on iron_boots: the server didn't put iron_boots on/);
  assert.strictEqual((await w.request("GET", "/combat/:id/armor", 7)).body.plan[3].best, "iron_boots"); assert.ok(w.told(/Auto Armor/).length <= 3); w.close();
});
test("Auto Totem: always, or only at low health or on a long fall", async () => {
  let { w, bot } = start({ autoTotem: true }, { items: [item("totem_of_undying"), item("diamond_sword")] }); bot.quickBarSlot = 1;
  await wait(1500); assert.strictEqual(bot.inventory.slots[45]?.name, "totem_of_undying"); assert.strictEqual(bot.quickBarSlot, 1); w.close();
  ({ w, bot } = start({ autoTotem: true, totemMode: "smart", totemHealth: 8 }, { items: [item("totem_of_undying")] }));
  await wait(1500); assert.strictEqual(bot.inventory.slots[45], null); bot.hurt(6); await wait(1500); assert.ok(bot.inventory.slots[45]); w.close();
  ({ w, bot } = start({ autoTotem: true, totemMode: "smart", totemHealth: 8 }, { items: [item("totem_of_undying")] }));
  bot.entity.onGround = false; bot.entity.position.y = 85; await wait(200); bot.entity.position.y = 73; await wait(1500); assert.ok(bot.inventory.slots[45], "falling"); w.close();
});
test("a used totem is counted from the server's own packet", async () => {
  const { w, bot } = start({}, { offhand: item("totem_of_undying"), items: [item("totem_of_undying"), item("totem_of_undying")] });
  bot._client.emit("entity_status", { entityId: 5, entityStatus: 35 }); bot._client.emit("entity_status", { entityId: bot.entity.id, entityStatus: 35 }); bot.inventory.updateSlot(45, null);
  await wait(500); assert.deepStrictEqual(w.told(/Totem used/).map(n => n.text), ["Totem used! 2 left"]); assert.strictEqual(w.combat.stats(7).totemsUsed, 1); w.close();
});
test("eating is not this plugin's work any more", async () => {
  const { w, bot } = start({ autoEat: true }, { items: [item("bread", 5)] }); bot.food = 5; await wait(3000); assert.deepStrictEqual(bot.uses, []); w.close();
});
test("NoFall changes movement packets only while falling, and not after it is off", async () => {
  const { w, bot } = start({ noFall: true }), send = () => { const d = { x: 1, onGround: false, flags: { onGround: false } }; bot._client.write("position", d); assert.strictEqual(d.onGround, false); return bot.packets.at(-1).data; };
  await wait(200); assert.strictEqual(send().onGround, false);
  const me = bot.entity; me.onGround = false; me.velocity.y = -0.9; me.position.y = 80; await wait(100); me.position.y = 79.5; await wait(100); assert.strictEqual(send().onGround, false);
  me.position.y = 76; await wait(100); assert.strictEqual(send().onGround, true); assert.strictEqual(send().flags.onGround, true);
  bot._client.write("chat", { onGround: false }); assert.strictEqual(bot.packets.at(-1).data.onGround, false);
  me.position.y = 64; me.onGround = true; me.velocity.y = 0; await wait(100); assert.strictEqual(send().onGround, false); assert.strictEqual(w.combat.stats(7).falls, 1);
  me.onGround = false; me.velocity.y = -1; me.position.y = 80; await wait(100); me.position.y = 70; await wait(100); assert.strictEqual(send().onGround, true);
  await w.request("PUT", "/combat/:id/config", 7, { noFall: false }); assert.strictEqual(send().onGround, false); w.close();
});
test("NoFall with a water bucket: pours just before landing and picks the water up again", async () => {
  const { w, bot } = start({ noFall: true, noFallMode: "bucket" }, { items: [item("bread", 3), item("water_bucket")] }), me = bot.entity;
  me.onGround = false; me.position.y = 90; let v = 0;
  for (let i = 0; i < 200 && me.position.y > 64; i++) { v = (v + 0.08) * 0.98; me.velocity.y = -v; me.position.y = Math.max(64, me.position.y - v); await wait(50); if ([...w.blocks.values()].some(b => b.name === "water")) break; }
  assert.ok(me.position.y > 64 && me.position.y <= 66.8, `poured at ${me.position.y}`);
  me.position.y = 64; me.velocity.y = 0; me.onGround = true; me.isInWater = true; await wait(3000);
  assert.strictEqual(w.blockAt(me.position).name, "air"); assert.strictEqual(bot.has("water_bucket"), 1); assert.strictEqual(bot.heldItem.name, "bread"); w.close();
});
test("Flight hovers, flies to a place, stops at walls and unloaded ground, and gives gravity back", async () => {
  const { w, bot } = start({ flight: true, flightSpeed: 20 }), fly = body => w.request("POST", "/combat/:id/fly", 7, body), me = bot.entity.position;
  await wait(200); assert.strictEqual(bot.physics.gravity, 0);
  await fly({ action: "to", x: 5005, y: 70, z: 5000 }); await wait(2000); assert.ok(me.distanceTo(new me.constructor(5005.5, 70, 5000.5)) < 0.5, String(me)); assert.ok(w.told(/arrived at 5005, 70, 5000/).length);
  w.loaded = p => p.x < 5010; await fly({ action: "to", x: 5020, y: 70, z: 5000 }); await wait(8000); assert.ok(me.x < 5010); 
  w.loaded = () => true; const y0 = me.y; await wait(10000); assert.ok(Math.abs(me.y - y0) < 0.2, "the small dips don't add up");
  await w.request("PUT", "/combat/:id/config", 7, { flight: false }); assert.strictEqual(bot.physics.gravity, 0.08); w.close();
});
