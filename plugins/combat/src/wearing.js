// Auto Totem and Auto Armor: what the bot keeps in its off hand and wears.
const items = require("./items");
const { OFF_HAND } = require("./hands");
const TOTEM = "totem_of_undying";
const SLOT_NAMES = { helmet: "head", chestplate: "torso", leggings: "legs", boots: "feet" };

// Piglins leave whoever wears a piece of gold alone, so in the Nether one piece goes before better armor, when the bot has one.
const isGold = item => /^golden_/.test(item?.name || ""), GOLD_FIRST = ["boots", "helmet", "leggings", "chestplate"];
const inNether = bot => /nether/.test(String(bot.game?.dimension || ""));
function goldSlot(slots, carried, registry) {
  return items.ARMOR.find(kind => isGold(slots[items.WORN_AT[kind]]))
    || GOLD_FIRST.find(kind => carried.some(i => isGold(i) && items.kindOf(i.name) === kind && !items.cursed(i, registry) && items.sturdy(i)) && slots[items.WORN_AT[kind]]?.name !== "elytra" && !(slots[items.WORN_AT[kind]] && items.cursed(slots[items.WORN_AT[kind]], registry))) || null;
}

// For each armor slot: what is worn, what is carried for it, and the piece worth putting on.
function armorPlan(slots, registry, nether = false) {
  const carried = [];
  for (let i = 9; i < OFF_HAND; i++) if (slots[i]) carried.push(slots[i]);
  const gold = nether ? goldSlot(slots, carried, registry) : null;
  return items.ARMOR.map(kind => {
    const place = items.WORN_AT[kind], worn = slots[place] || null;
    const wornScore = worn && (kind !== gold || isGold(worn)) ? items.armorScore(worn, registry) : -1;
    const options = carried.filter(i => items.kindOf(i.name) === kind && (kind !== gold || isGold(i)))
      .map(item => ({ item, score: items.armorScore(item, registry), usable: !items.cursed(item, registry) && items.sturdy(item) })).sort((a, b) => b.score - a.score);
    const top = options.find(o => o.usable && o.score > wornScore) || null;
    const elytra = worn?.name === "elytra";
    const why = elytra ? "wearing an elytra (never taken off)" : top ? `will put on ${top.item.name}` : worn ? kind === gold ? "gold, so piglins leave it alone" : "what it wears is already the best" : "no armor for this slot in the inventory";
    return { kind, slot: SLOT_NAMES[kind], place, worn, wornScore: worn ? wornScore : null, options, best: elytra ? null : top?.item || null, why };
  });
}

function createTotem(guard) {
  const { bot, hands } = guard;
  let restUntil = 0, told = null;
  const self = { label: "Auto Totem", on: o => o.autoTotem, run, used: 0, error: null, popped, count };
  function count() { let n = 0; const s = hands.slots(); for (let i = 9; i <= OFF_HAND; i++) if (s[i]?.name === TOTEM) n += s[i].count || 1; return n; }
  function run(o) {
    if (hands.slots()[OFF_HAND]?.name === TOTEM || Date.now() < restUntil || bot.currentWindow || hands.busy) return 5;
    if (o.totemMode === "smart" && !(bot.health <= o.totemHealth) && guard.falls.distance() <= 10) return 5;
    const totem = hands.carried().find(i => i.name === TOTEM);
    if (!totem) return 5;
    guard.inTime(hands.exclusive(() => hands.toOffHand(totem))).then(() => { self.error = null; told = null; }, e => {
      restUntil = Date.now() + 10000; self.error = e.message;
      if (told !== e.message) { told = e.message; guard.log("warn", `Auto Totem: ${e.message}`); }
    });
    return 5;
  }
  // The server says a totem saved the bot (whether or not Auto Totem is on).
  function popped() {
    self.used++;
    setTimeout(() => {
      const left = count();
      guard.tell(`Totem used! ${left} left`); guard.log("warn", `Totem of undying used (${left} left)`);
    }, 250).unref?.();
  }
  return self;
}

function createArmor(guard) {
  const { bot, hands } = guard;
  const rests = new Map();   // item name -> { until, wait }
  let seen = -1, lookAgain = 0, failures = 0;
  const self = { label: "Auto Armor", on: o => o.autoArmor, run, swaps: 0, error: null, wearBest };

  function run() {
    // Nothing moved in the inventory since the last look: nothing to do.
    if (seen === guard.moves && Date.now() < lookAgain) return 20;
    if (bot.currentWindow || hands.busy || guard.eating()) return 20;
    const looked = guard.moves;
    const step = next();
    if (!step) { seen = looked; lookAgain = Date.now() + 10000; return 20; }
    guard.inTime(putOn(step)).catch(() => {});
    return 20;
  }
  const next = () => armorPlan(hands.slots(), bot.registry, inNether(bot)).find(p => p.best && Date.now() >= (rests.get(p.best.name)?.until || 0));
  async function putOn({ best, worn }) {
    try {
      const how = await hands.exclusive(() => hands.wear(best));
      rests.delete(best.name); self.swaps++; self.error = null;
      guard.log("info", `Auto Armor: put on ${best.name}${worn ? ` (was ${worn.name})` : ""} by ${how}`);
      return true;
    } catch (e) {
      const wait = Math.min(300000, (rests.get(best.name)?.wait || 7500) * 2);
      rests.set(best.name, { wait, until: Date.now() + wait });
      self.error = `couldn't put on ${best.name}: ${e.message}`;
      if (++failures <= 3) { guard.log("warn", `Auto Armor: ${self.error}`); guard.tell(`Auto Armor: ${self.error}`); }
      return false;
    }
  }
  // Put on everything better than what is worn, now, whether or not Auto Armor is on.
  async function wearBest(check = () => {}) {
    let put = 0; const tried = new Set();
    for (let i = 0; i < 8; i++) {
      check();
      const step = armorPlan(hands.slots(), bot.registry, inNether(bot)).find(p => p.best && !tried.has(p.best.slot));
      if (!step) break;
      tried.add(step.best.slot);
      if (await putOn(step)) put++;
    }
    return put;
  }
  return self;
}
module.exports = { createTotem, createArmor, armorPlan };
