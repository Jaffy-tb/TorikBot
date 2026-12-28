const test = require("node:test");
const assert = require("node:assert");
const { DatabaseSync } = require("node:sqlite");
const xpb = n => ({ type: "custom_data", data: { type: "compound", value: { "superenchants:enchantments": { type: "compound", value: { "superenchants:xpboost": { type: "int", value: n } } } } } });
const sword = (sharp, xp, o = {}) => ({ name: "netherite_sword", count: 1, components: [...(sharp ? [{ type: "enchantments", data: { enchantments: [{ id: "sharpness", level: sharp }] } }] : []), ...(xp ? [xpb(xp)] : [])], ...o });

test("claims: only a piece an open order waits for", t => {
  const db = new DatabaseSync(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const routes = {}, reg = m => (p, f) => { routes[`${m} ${p}`] = f; }; globalThis.TorikBotShared = { jobs: {} };
  const plugin = require("../index");
  plugin.init({ db, log() {}, lib: {}, bot: { goals: {} }, http: { get: reg("get"), put: reg("put"), post: reg("post"), delete: reg("delete") }, bots: { list: () => [], notify() {}, onConnect() {}, storageBotId: () => null, rolesChanged() {} } });
  t.after(() => plugin.shutdown?.());
  const claims = globalThis.TorikBotShared.jobs.kits.claims, s = require("../src/store").create(db, { itemName: n => n, stackSize: () => 1, isGear: () => true });
  assert.equal(claims(sword(15, 5)), false, "no orders");
  const g = s.saveGear({ name: "XP Grinder Sword", item: "netherite_sword", enchants: [{ name: "XP Boost", level: 5 }, { name: "Sharpness", level: 15 }] });
  const o = s.addOrder({ type: "gear", ref: g.id });
  assert.equal(claims(sword(15, 5)), true); assert.equal(claims(sword(15, 0)), true, "started piece");
  assert.equal(globalThis.TorikBotShared.jobs.kits.making(5, sword(15, 5)), false, "not a kits bot"); assert.equal(claims(sword(12, 0)), false); assert.equal(claims(sword(5, 5)), false); assert.equal(claims(sword(0, 0)), false, "plain netherite is free");
  assert.equal(claims({ ...sword(15, 0), name: "diamond_sword" }), false);
  s.updateOrder(o.id, { status: "done" }); assert.equal(claims(sword(15, 5)), false);
});
