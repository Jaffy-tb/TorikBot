const { createWorld } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const creatures = require("../src/creatures");
const { DEFAULTS } = require("../src/fields");

function setup() {
  const w = createWorld(), bot = w.connect({ at: [5000.5, 64, 5000.5] });
  const who = { own: n => n === "TestBot8", trusted: n => n === "Friend" };
  const may = (e, options = {}) => creatures.mayHit(bot, e, { ...DEFAULTS, auraNeverNames: ["Rex"], ...options }, who);
  const mob = (name, more, y = 64) => bot.spawnMob(name, 5002.5, y, 5000.5, more);
  return { w, bot, may, mob };
}
const uuid = "00000000-0000-0000-0000-000000000001";

test("who may be hit", () => {
  const { w, bot, may, mob } = setup();
  for (const n of ["zombie", "cow", "wolf", "phantom", "slime", "enderman", "horse", "strider"]) assert.ok(may(mob(n)), n);
  assert.ok(may(mob("zombie", { meta: { baby: true } })), "baby zombie");
  for (const n of ["villager", "wandering_trader", "iron_golem", "snow_golem", "allay", "happy_ghast", "armor_stand", "item_frame", "arrow", "oak_boat", "text_display"]) assert.ok(!may(mob(n)), n);
  assert.ok(!may(mob("wolf", { meta: { owneruuid: uuid } })), "someone's wolf");
  assert.ok(!may(mob("cat", { meta: { flags: 4 } })), "tame cat");
  assert.ok(!may(mob("horse", { meta: { flags: 2 } })), "tame horse");
  assert.ok(!may(mob("fox", { meta: { trusted_0: uuid } })), "trusting fox");
  for (const n of ["pig", "horse", "camel", "strider"]) { const e = mob(n); assert.ok(may(e)); e.equipment[7] = { name: "saddle" }; bot.emit("entityEquip", e); assert.ok(!may(e), `saddled ${n}`); }
  assert.ok(!may(mob("pig", { tag: "Rosie" }))); assert.ok(may(mob("pig", { tag: "Rosie" }), { auraIgnoreNamed: false }));
  assert.ok(!may(mob("pig", { meta: { baby: true } }))); assert.ok(may(mob("pig", { meta: { baby: true } }), { auraIgnoreBabies: false }));
  assert.ok(!may(mob("zombie", { meta: { health: 0 } })), "already dead");
  assert.ok(!may(mob("zombified_piglin"), { auraNeutral: false })); assert.ok(!may(mob("cow"), { auraIgnore: ["cow"] })); assert.ok(!may(mob("cow"), { auraAnimals: false }));
  assert.ok(!may(bot.entity));
  w.close();
});
test("players", () => {
  const { w, bot, may } = setup(), p = (n, mode) => bot.spawnPlayer(n, 5002, 64, 5000, mode);
  assert.ok(!may(p("Stranger"))); assert.ok(may(p("Stranger"), { auraPlayers: true }));
  for (const [n, mode] of [["Friend", 0], ["TestBot8", 0], ["Watcher", 3], ["Builder", 1]]) assert.ok(!may(p(n, mode), { auraPlayers: true }), n);
  w.close();
});
test("only-list: nothing else, never a player", () => {
  const { w, bot, may, mob } = setup(), o = { auraOnly: ["silverfish", "villager"], auraPlayers: true };
  assert.ok(may(mob("silverfish"), o));
  for (const n of ["armadillo", "zombie", "villager"]) assert.ok(!may(mob(n), o), n);
  assert.ok(!may(bot.spawnPlayer("Stranger", 5002, 64, 5000), o)); w.close();
});
test("a protected name is safe in every form, also on the only-list", () => {
  const { w, may, mob } = setup();
  const forms = ["Rex", "§crex", '{"text":"Rex"}', '{"text":"","extra":[{"text":"R"},"ex"]}', { type: "compound", value: { text: { type: "string", value: "§6REX" } } }, { type: "string", value: "Rex" }];
  for (const f of forms) { const e = mob("zombie", { meta: { custom_name: f } }); assert.ok(!may(e, { auraIgnoreNamed: false }), JSON.stringify(f)); assert.ok(!may(e, { auraOnly: ["zombie"] })); }
  assert.ok(may(mob("zombie", { tag: "Zombie #12" }), { auraIgnoreNamed: false })); w.close();
});
test("a name given later counts at once", () => {
  const { w, bot, may, mob } = setup(), e = mob("zombie"); assert.ok(may(e, { auraIgnoreNamed: false }));
  e.metadata[2] = { type: "string", value: "Rex" }; bot.emit("entityUpdate", e);
  assert.ok(!may(e, { auraIgnoreNamed: false })); assert.strictEqual(w.combat.nameOf(bot, e), "Rex"); w.close();
});
test("height range", () => {
  const { w, may, mob } = setup(), y0 = { auraYRange: 0 };
  assert.ok(may(mob("zombie"), y0)); assert.ok(!may(mob("zombie", {}, 65), y0)); assert.ok(!may(mob("zombie", {}, 63.2), y0));
  assert.ok(may(mob("zombie", {}, 65), { auraYRange: 1 })); assert.ok(may(mob("zombie", {}, 68))); w.close();
});
test("a level or health the server writes over a mob is no name tag", () => {
  const { w, may, mob } = setup();
  for (const t of ["Lv 6 zombie", "[Lv.12] Zombie", "Level 3 Zombie", "Zombie 18/20", "Zombie \u2764 20", "Zombie", "[7] Zombie"]) assert.ok(may(mob("zombie", { tag: t })), t);
  for (const t of ["Bob", "Zombie Bob", "Elvis 2", "Night Watcher"]) assert.ok(!may(mob("zombie", { tag: t })), t);
  for (const t of ["Rex", "Lv 6 Rex", "Rex 18/20"]) assert.ok(!may(mob("zombie", { tag: t }), { auraNeverNames: ["Rex"] }), t);
  assert.ok(may(mob("zombie", { tag: "Lv 6 T-Rexy" }))); assert.ok(!may(mob("wolf", { tag: "Lv 6 wolf" })), "only hostile mobs"); w.close();
});
test("a sweep never reaches calm endermen, unless neutral mobs are fair game", () => {
  const { w, bot, mob } = setup(), who = { own: () => false, trusted: () => false }, e = mob("enderman");
  assert.ok(creatures.mustSpare(bot, e, { ...DEFAULTS, auraNeutral: false }, who)); assert.ok(!creatures.mustSpare(bot, e, DEFAULTS, who));
  creatures.attacked(e); assert.ok(!creatures.mustSpare(bot, e, { ...DEFAULTS, auraNeutral: false }, who)); w.close();
});
test("the endermite of an Enderman grinder is left alone, endermen there are not", () => {
  const { w, bot, may, mob } = setup(), who = { own: () => false, trusted: () => false }, o = { ...DEFAULTS, auraNeverNames: [], auraIgnoreNamed: false };
  const lure = mob("endermite", { tag: "Mite Wazowski" }), wild = mob("endermite"), man = mob("enderman", { tag: "Bob" });
  assert.ok(!may(lure, { auraIgnoreNamed: false })); assert.ok(!may(lure, { auraIgnoreNamed: false, auraOnly: ["endermite"] })); assert.ok(creatures.mustSpare(bot, lure, o, who), "and no sword sweeps beside it");
  assert.ok(may(wild), "one without a name is a mob like any other"); assert.ok(!creatures.mustSpare(bot, wild, o, who)); assert.ok(may(man, { auraIgnoreNamed: false }));
  w.close();
});
