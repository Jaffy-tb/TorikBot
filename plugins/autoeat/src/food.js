// Which food a bot may eat and carry, and which to eat first. The rules are the ones the
// gathering and storage bots used:
//   - only plain food (no custom name, lore or extra components: the server's custom items
//     run actions when used);
//   - the most filling food first; risky food (rotten flesh, spider eyes...) last;
//   - golden apples only when health is low, and never fetched from chests;
//   - raw meat, fish and potatoes are cooked first (1.5.0, setting cookRaw): they don't count as
//     food to carry, and are only eaten raw by a bot that can't get anything cooked (mayEatRaw).
// Foods whose bite can hurt or move the eater, by the game's own rules: hunger (rotten flesh,
// raw chicken), poison, a random teleport, or an effect nobody can know beforehand.
const RISKY = new Set(["chicken", "chorus_fruit", "poisonous_potato", "pufferfish", "rotten_flesh", "spider_eye", "suspicious_stew"]);
const LAST_RESORT = 2;   // hunger at which it eats what it otherwise never would
const GOLDEN = new Set(["golden_apple", "enchanted_golden_apple"]);
// Foods the bot never counts as food, whatever the list says (they don't feed or are harmful).
const NEVER = new Set(["ominous_bottle"]);
// What a furnace or smoker makes of raw food.
const COOKED = Object.freeze({ beef: "cooked_beef", porkchop: "cooked_porkchop", mutton: "cooked_mutton", chicken: "cooked_chicken", rabbit: "cooked_rabbit",
  cod: "cooked_cod", salmon: "cooked_salmon", potato: "baked_potato" });
const isRaw = (name, cfg) => !!cfg.cookRaw && Object.hasOwn(COOKED, name);
// Used when the server's food list can't be read (no bot online and no minecraft-data).
const FALLBACK_FOODS = ["apple", "baked_potato", "beetroot", "beetroot_soup", "bread", "carrot", "chorus_fruit", "cooked_beef", "cooked_chicken", "cooked_cod",
  "cooked_mutton", "cooked_porkchop", "cooked_rabbit", "cooked_salmon", "cookie", "dried_kelp", "enchanted_golden_apple", "glow_berries", "golden_apple",
  "golden_carrot", "honey_bottle", "melon_slice", "mushroom_stew", "poisonous_potato", "potato", "pufferfish", "pumpkin_pie", "rabbit_stew", "beef",
  "chicken", "cod", "mutton", "porkchop", "rabbit", "salmon", "rotten_flesh", "spider_eye", "suspicious_stew", "sweet_berries", "tropical_fish"];

const foodsOf = bot => bot?.registry?.foodsByName || {};
const isFood = (bot, item) => !!item && !NEVER.has(item.name) && (foodsOf(bot)[item.name]?.foodPoints > 0 || (!bot?.registry?.foodsByName && FALLBACK_FOODS.includes(item.name)));

// Same test as the storage plugin's safe-hand: food with nothing but food components.
const PLAIN_COMPONENTS = new Set(["food", "consumable", "max_stack_size", "use_remainder", "use_cooldown"]);
function plain(item) {
  if (!item) return false;
  try {
    if (item.customName) return false;
    if ((item.customLore || []).some(l => l && String(l).trim())) return false;
    if ((item.enchants || []).length) return false;
    if (item.removedComponents?.length) return false;
    const keys = [...(item.components || []).map(c => c?.type), ...(item.componentMap instanceof Map ? [...item.componentMap.keys()] : [])];
    return keys.every(k => PLAIN_COMPONENTS.has(String(k).replace(/^minecraft:/, "")));
  } catch { return false; }
}

// Every food the bot's version knows, for the page's checklist.
function allFoods(bot) {
  const list = Object.keys(foodsOf(bot));
  if (list.length) return list.filter(n => !NEVER.has(n)).sort();
  for (const v of ["26.1", "1.21.4"]) { try { const n = Object.keys(require("minecraft-data")(v)?.foodsByName || {}); if (n.length) return n.filter(x => !NEVER.has(x)).sort(); } catch {} }
  return [...FALLBACK_FOODS].sort();
}
// "Every safe food": all foods except the risky ones (golden apples stay in: they are only
// ever eaten when health is low).
const defaultSet = names => names.filter(n => !RISKY.has(n));
// What a crew on its own still has to plant (Base building) is no food, unless the bot starves.
const kept = (bot, cfg) => { const l = bot?.torikPlants?.(); return !l?.size || desperate(bot, cfg) ? [] : l; };
function allowedSet(cfg, bot) {
  const set = new Set(cfg.foods?.length ? cfg.foods : defaultSet(allFoods(bot)));
  if (cfg.cookRaw) for (const n of [...set]) if (Object.hasOwn(COOKED, n)) set.add(COOKED[n]);   // raw beef ticked: it eats that cooked
  for (const n of kept(bot, cfg)) set.delete(n);
  return set;
}
// May eat it (plain and on the list).
const allowed = (bot, item, cfg, set = allowedSet(cfg, bot)) => isFood(bot, item) && set.has(item.name) && plain(item);
// May carry and fetch it: allowed, not a golden apple, and not something to cook first (raw: true = only that).
const fetchable = (bot, item, cfg, set, { raw = false } = {}) => allowed(bot, item, cfg, set) && !GOLDEN.has(item.name) && isRaw(item.name, cfg) === raw;
// Raw food worth cooking: plain, and the bot may eat what comes of it. Raw chicken counts too, cooked it is safe.
const cookable = (bot, item, cfg, set = allowedSet(cfg, bot)) => !!item && isRaw(item.name, cfg) && set.has(COOKED[item.name]) && plain(item) && ![...kept(bot, cfg)].includes(item.name);
const rawItems = (bot, cfg) => { const set = allowedSet(cfg, bot); return (bot.inventory?.items?.() || []).filter(i => cookable(bot, i, cfg, set)); };
const rawCount = (bot, cfg) => rawItems(bot, cfg).reduce((n, i) => n + i.count, 0);
// So hungry or hurt that raw food is better than none.
const desperate = (bot, cfg) => bot.food <= Math.max(cfg.starveAt, 1) || bot.health <= Math.max(cfg.goldenAt, cfg.eatHealthAt, 4);
// A bot of a crew on its own has no kitchen to go to, so it eats what it hunted, unless it is cooking right now
// (bot.torikCooking, set by whoever cooks for it). It fights and falls a lot, and an empty stomach heals nothing.
const onItsOwn = bot => !!bot?.torikAlone?.() && !bot.torikCooking;
const mayEatRaw = (bot, cfg) => desperate(bot, cfg) || onItsOwn(bot);

const value = (bot, item) => { const f = foodsOf(bot)[item.name]; return (f?.foodPoints || 0) + (f?.saturation || 0); };

// What to eat now, or null. lowHealth: golden apples are allowed (and come first). raw: raw food will do.
function pick(bot, cfg, { lowHealth = false, raw = false } = {}) {
  const set = allowedSet(cfg, bot);
  const items = (bot.inventory?.items?.() || []).filter(i => allowed(bot, i, cfg, set));
  if (bot.food >= 20) return lowHealth && bot.health < 20 ? items.find(i => GOLDEN.has(i.name)) || null : null;
  if (lowHealth) { const g = items.find(i => GOLDEN.has(i.name)); if (g) return g; }
  const normal = items.filter(i => !GOLDEN.has(i.name) && !isRaw(i.name, cfg));
  if (!normal.length && (raw || mayEatRaw(bot, cfg))) {
    normal.push(...items.filter(i => isRaw(i.name, cfg)));
    if (!normal.length && bot.food <= 2) normal.push(...rawItems(bot, cfg));   // raw chicken, before it starves
  }
  // Nothing else on it at all: rotten flesh fills more than the hunger it brings takes away, and starving is worse.
  if (!normal.length && bot.food <= LAST_RESORT) normal.push(...(bot.inventory?.items?.() || []).filter(i => i.name === "rotten_flesh" && isFood(bot, i) && plain(i)));
  normal.sort((a, b) => Number(RISKY.has(a.name)) - Number(RISKY.has(b.name)) || value(bot, b) - value(bot, a));
  return normal[0] || null;
}
// Food it carries that counts toward "food to carry" (golden apples and raw food don't).
function count(bot, cfg) {
  const set = allowedSet(cfg, bot);
  return (bot.inventory?.items?.() || []).filter(i => fetchable(bot, i, cfg, set)).reduce((n, i) => n + i.count, 0);
}
// What it has to live on: with the raw food, for a bot that eats that too.
function supply(bot, cfg) {
  const set = allowedSet(cfg, bot);
  return count(bot, cfg) + (mayEatRaw(bot, cfg) ? (bot.inventory?.items?.() || []).filter(i => fetchable(bot, i, cfg, set, { raw: true })).reduce((n, i) => n + i.count, 0) : 0);
}
// Should it eat now? hungry at eatAt, or hurt at eatHealthAt (health only regenerates when fed).
function wants(bot, cfg) {
  if (!Number.isFinite(bot.food) || bot.food >= 20) return false;
  if (bot.game?.gameMode === "creative" || bot.game?.gameMode === "spectator") return false;
  return bot.food <= cfg.eatAt || (cfg.eatHealthAt > 0 && bot.health <= cfg.eatHealthAt);
}
// Hungry or hurt enough to eat where a bot would rather wait.
const urgent = (bot, cfg) => bot.food <= Math.max(cfg.starveAt, 1) || (cfg.eatHealthAt > 0 && bot.health <= cfg.eatHealthAt);
// Close to dying of hunger: getting food comes before any job.
const dying = bot => Number.isFinite(bot.food) && bot.food < 18 && (bot.food <= 2 || (bot.health ?? 20) <= 6);
const lowHealth = (bot, cfg) => cfg.goldenAt > 0 && bot.health <= cfg.goldenAt;

// Inventory slots of food the bot keeps when a job empties its inventory: the allowed food,
// biggest stacks first, up to `carry` items (at least the stack in its hand).
function keepSlots(bot, cfg) {
  const set = allowedSet(cfg, bot), keep = new Set();
  // Raw food only stays with a bot that has nothing else to eat. The rest goes to storage and gets cooked there.
  const some = count(bot, cfg) > 0;
  const items = (bot.inventory?.items?.() || []).filter(i => allowed(bot, i, cfg, set) && !(some && isRaw(i.name, cfg))).sort((a, b) => b.count - a.count);
  let left = Math.max(cfg.carry, 1);
  const hand = bot.inventory?.slots?.[36 + (bot.quickBarSlot || 0)];
  if (hand && allowed(bot, hand, cfg, set) && !(some && isRaw(hand.name, cfg))) { keep.add(hand.slot ?? 36 + (bot.quickBarSlot || 0)); if (!GOLDEN.has(hand.name)) left -= hand.count; }
  for (const i of items) {
    if (GOLDEN.has(i.name)) { keep.add(i.slot); continue; }
    if (left <= 0) break;
    keep.add(i.slot); left -= i.count;
  }
  return keep;
}

module.exports = { RISKY, GOLDEN, COOKED, isRaw, cookable, rawItems, rawCount, desperate, mayEatRaw, supply, FALLBACK_FOODS, isFood, plain, allFoods, defaultSet, allowedSet, allowed, fetchable, pick, count, wants, urgent, dying, lowHealth, keepSlots, value };
