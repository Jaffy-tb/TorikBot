// Which food a bot may eat and carry, and which to eat first. The rules are the ones the
// gathering and storage bots used:
//   - only plain food (no custom name, lore or extra components: the server's custom items
//     run actions when used);
//   - the most filling food first; risky food (rotten flesh, spider eyes...) last;
//   - golden apples only when health is low, and never fetched from chests.
// Foods whose bite can hurt or move the eater, by the game's own rules: hunger (rotten flesh,
// raw chicken), poison, a random teleport, or an effect nobody can know beforehand.
const RISKY = new Set(["chicken", "chorus_fruit", "poisonous_potato", "pufferfish", "rotten_flesh", "spider_eye", "suspicious_stew"]);
const GOLDEN = new Set(["golden_apple", "enchanted_golden_apple"]);
// Foods the bot never counts as food, whatever the list says (they don't feed or are harmful).
const NEVER = new Set(["ominous_bottle"]);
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
function allowedSet(cfg, bot) {
  return new Set(cfg.foods?.length ? cfg.foods : defaultSet(allFoods(bot)));
}
// May eat it (plain and on the list).
const allowed = (bot, item, cfg, set = allowedSet(cfg, bot)) => isFood(bot, item) && set.has(item.name) && plain(item);
// May carry and fetch it: allowed, not a golden apple.
const fetchable = (bot, item, cfg, set) => allowed(bot, item, cfg, set) && !GOLDEN.has(item.name);

const value = (bot, item) => { const f = foodsOf(bot)[item.name]; return (f?.foodPoints || 0) + (f?.saturation || 0); };

// What to eat now, or null. lowHealth: golden apples are allowed (and come first).
function pick(bot, cfg, { lowHealth = false } = {}) {
  const set = allowedSet(cfg, bot);
  const items = (bot.inventory?.items?.() || []).filter(i => allowed(bot, i, cfg, set));
  if (bot.food >= 20) return lowHealth && bot.health < 20 ? items.find(i => GOLDEN.has(i.name)) || null : null;
  if (lowHealth) { const g = items.find(i => GOLDEN.has(i.name)); if (g) return g; }
  const normal = items.filter(i => !GOLDEN.has(i.name));
  normal.sort((a, b) => Number(RISKY.has(a.name)) - Number(RISKY.has(b.name)) || value(bot, b) - value(bot, a));
  return normal[0] || null;
}
// Food it carries that counts toward "food to carry" (golden apples don't).
function count(bot, cfg) {
  const set = allowedSet(cfg, bot);
  return (bot.inventory?.items?.() || []).filter(i => fetchable(bot, i, cfg, set)).reduce((n, i) => n + i.count, 0);
}
// Should it eat now? hungry at eatAt, or hurt at eatHealthAt (health only regenerates when fed).
function wants(bot, cfg) {
  if (!Number.isFinite(bot.food) || bot.food >= 20) return false;
  if (bot.game?.gameMode === "creative" || bot.game?.gameMode === "spectator") return false;
  return bot.food <= cfg.eatAt || (cfg.eatHealthAt > 0 && bot.health <= cfg.eatHealthAt);
}
// Hungry or hurt enough to eat where a bot would rather wait.
const urgent = (bot, cfg) => bot.food <= Math.max(cfg.starveAt, 1) || (cfg.eatHealthAt > 0 && bot.health <= cfg.eatHealthAt);
const lowHealth = (bot, cfg) => cfg.goldenAt > 0 && bot.health <= cfg.goldenAt;

// Inventory slots of food the bot keeps when a job empties its inventory: the allowed food,
// biggest stacks first, up to `carry` items (at least the stack in its hand).
function keepSlots(bot, cfg) {
  const set = allowedSet(cfg, bot), keep = new Set();
  const items = (bot.inventory?.items?.() || []).filter(i => allowed(bot, i, cfg, set)).sort((a, b) => b.count - a.count);
  let left = Math.max(cfg.carry, 1);
  const hand = bot.inventory?.slots?.[36 + (bot.quickBarSlot || 0)];
  if (hand && allowed(bot, hand, cfg, set)) { keep.add(hand.slot ?? 36 + (bot.quickBarSlot || 0)); if (!GOLDEN.has(hand.name)) left -= hand.count; }
  for (const i of items) {
    if (GOLDEN.has(i.name)) { keep.add(i.slot); continue; }
    if (left <= 0) break;
    keep.add(i.slot); left -= i.count;
  }
  return keep;
}

module.exports = { RISKY, GOLDEN, FALLBACK_FOODS, isFood, plain, allFoods, defaultSet, allowedSet, allowed, fetchable, pick, count, wants, urgent, lowHealth, keepSlots, value };
