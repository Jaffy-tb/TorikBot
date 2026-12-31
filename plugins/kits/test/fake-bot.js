// A bot, an anvil and a settings table for the tests.
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { Vec3 } = require("vec3");
const store = require("../src/store");
const lib = require("../src/core-lib");
const B = lib("trade").books, CI = lib("customItems");

const ench = (type, list) => ({ type, data: { enchantments: list.map(([id, level]) => ({ id, level })) } });
const book = (id, level) => ({ name: "enchanted_book", count: 1, stackSize: 1, components: [ench("stored_enchantments", [[id, level]])] });
const enchOf = it => { const c = (it.components || []).find(x => x.type === "enchantments" || x.type === "stored_enchantments"); return c ? c.data.enchantments.map(e => [e.id, e.level]) : []; };
const rcOf = it => it?.components?.find(c => c.type === "repair_cost")?.data || 0;

function memDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  return db;
}
const mkStore = db => store.create(db, { itemName: n => String(n).toLowerCase().replace(/\s+/g, "_"), stackSize: n => /apple|totem/.test(n) ? (n.includes("totem") ? 1 : 64) : 64, isGear: n => /_(sword|helmet|chestplate|leggings|boots|pickaxe)$/.test(CI.baseOf(n)) });

// ---- A fake bot at an anvil that merges any two items (union of enchantments) ----
function fakeBot({ level = 0, items = [], anvilAt = new Vec3(5, 64, 0), refuse = () => false } = {}) {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entity = { position: new Vec3(0.5, 64, 0.5) };
  bot.experience = { level };
  bot.registry = { itemsByName: { diamond_sword: { displayName: "Diamond Sword", stackSize: 1 } }, foodsByName: {}, blocksByName: {} };
  bot.supportFeature = () => false;
  const inv = new Array(46).fill(null);
  items.forEach((it, i) => { inv[9 + i] = { stackSize: 1, count: 1, components: [], ...it, slot: 9 + i }; });
  bot.inventory = { slots: inv, items: () => inv.filter((x, i) => x && i >= 9 && i <= 44) };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = q => { bot.quickBarSlot = q; };
  bot.blockAt = p => { const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); const name = q.equals(anvilAt) ? "anvil" : q.y < 64 ? "stone" : "air"; return { name, position: q, boundingBox: name === "air" ? "empty" : "block", getProperties: () => ({}) }; };
  bot.lookAt = async () => {}; bot.clearControlStates = () => {};
  bot.pathfinder = { setGoal() {}, goto: async g => { bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 1.5); } };
  bot.stats = { steps: [] };
  let price = 0;
  function recompute(w) {
    const [a, b] = [w.slots[0], w.slots[1]]; w.slots[2] = null; price = 0;
    if (a && b && !refuse(a, b)) {
      const right = enchOf(b);
      price = right.reduce((n, [id, lv]) => n + B.bookMult(id) * lv, 0) + rcOf(a) + rcOf(b);
      const all = [...enchOf(a), ...right];
      const type = a.name === "enchanted_book" ? "stored_enchantments" : "enchantments";
      w.slots[2] = { ...a, slot: 2, components: [...(a.components || []).filter(c => !["enchantments", "stored_enchantments", "repair_cost"].includes(c.type)), ench(type, all), { type: "repair_cost", data: Math.max(rcOf(a), rcOf(b)) * 2 + 1 }] };
    }
    setTimeout(() => bot._client.emit("craft_progress_bar", { windowId: w.id, property: 0, value: price }), 5);
  }
  bot.openBlock = async () => {
    const w = { id: 3, type: "minecraft:anvil", slots: new Array(39).fill(null), inventoryStart: 3, inventoryEnd: 39, selectedItem: null };
    for (let s = 9; s <= 44; s++) w.slots[s - 6] = inv[s] ? { ...inv[s], slot: s - 6 } : null;
    bot.currentWindow = w; return w;
  };
  bot.openContainer = bot.openBlock;
  bot.closeWindow = w => {
    for (const s of [0, 1]) if (w.slots[s]) { const e = w.slots.findIndex((x, i) => i >= 3 && !x); w.slots[e] = { ...w.slots[s], slot: e }; w.slots[s] = null; }
    for (let s = 3; s < 39; s++) inv[s + 6] = w.slots[s] ? { ...w.slots[s], slot: s + 6 } : null;
    bot.currentWindow = null;
  };
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow; if (!w || mode !== 1) throw new Error("shift-clicks only");
    const it = w.slots[slot]; if (!it) return;
    if (slot >= 3) { const e = [0, 1].find(s => !w.slots[s]); if (e === undefined) return; w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; recompute(w); return; }
    const e = w.slots.findIndex((x, i) => i >= 3 && !x);
    if (slot === 2) { if (bot.experience.level < price) return; w.slots[e] = { ...it, slot: e }; w.slots[0] = w.slots[1] = w.slots[2] = null; bot.experience.level -= price; bot.stats.steps.push(price); return; }
    w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; recompute(w);
  };
  bot.equip = async () => {};
  return bot;
}
const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
const sharedFor = (bot, extra = {}) => ({
  anvil: { config: () => ({ anvil: { x: 5, y: 64, z: 0 } }), borrow: () => ({ release() {} }) },
  xpfarm: { ready: () => null, farmTo: (id, lv) => ({ done: Promise.resolve().then(() => { bot.experience.level = Math.max(bot.experience.level, lv); }), stop() {} }) },
  ...extra
});
module.exports = { ench, book, enchOf, rcOf, memDb, mkStore, fakeBot, goals, sharedFor };
