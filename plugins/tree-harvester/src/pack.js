// What the bot carries: which axe to use, what is wood, what is thrown away.
const { LOGS } = require("./trees");
const { ask } = require("./util");
const lib = require("./core-lib");
const RANK = ["wooden", "golden", "stone", "copper", "iron", "diamond", "netherite"];
const FILLER = ["dirt", "cobblestone", "cobbled_deepslate", "netherrack"];
const RISKY = new Set(["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish", "chicken", "suspicious_stew", "chorus_fruit", "golden_apple", "enchanted_golden_apple"]);
const items = bot => (bot.inventory?.slots || []).slice(9, 45).filter(Boolean);
const free = bot => 36 - items(bot).length;
const plain = i => ask(() => lib("clicks").plain(i), false);
const isWood = i => LOGS.has(i.name) && plain(i);
const count = (bot, pick) => items(bot).reduce((n, i) => n + (pick(i) ? i.count : 0), 0);

// Everything a server can call an item by, except its lore.
function namesOf(item) {
  const parts = [item.name, item.displayName, item.customName];
  for (const c of Array.isArray(item.components) ? item.components : []) if (!/lore/.test(String(c?.type))) parts.push(c?.type, c?.data);
  parts.push(item.nbt?.value ? Object.fromEntries(Object.entries(item.nbt.value).filter(([k]) => k !== "display")) : null, ask(() => item.nbt.value.display.value.Name));
  return (ask(() => JSON.stringify(parts, (k, v) => typeof v === "bigint" ? String(v) : v), "") || "").toLowerCase();
}
const named = (item, name) => { const all = namesOf(item), n = name.toLowerCase(); return all.includes(n) || all.includes(n.replace(/\s+/g, "_")); };
const special = i => !plain(i);
// An enchanted or named axe is never worn down to nothing.
const spent = i => { const max = i.maxDurability, used = i.durabilityUsed || 0; return !!max && special(i) && max - used <= 5; };
const efficiency = (bot, i) => ask(() => lib("enchants").of(bot, i).find(e => e.name === "efficiency")?.lvl, 0) || 0;
// { item, named } or null: no axe (it can still cut by hand), or not the one that was asked for.
function chooseAxe(bot, cfg) {
  const all = items(bot).filter(i => !spent(i));
  const wanted = cfg.axeName ? all.find(i => named(i, cfg.axeName)) : null;
  if (wanted) return { item: wanted, named: true };
  if (cfg.axeOnly) return null;
  const worth = i => RANK.indexOf(i.name.replace(/_axe$/, "")) * 2 + efficiency(bot, i);
  const best = all.filter(i => /_axe$/.test(i.name)).sort((a, b) => worth(b) - worth(a))[0];
  return best ? { item: best, named: false } : null;
}
const patterns = list => list.map(s => new RegExp(`^${s.replace(/\*+/g, ".*")}$`));
// Stacks to throw away: the junk list, and building blocks beyond two stacks. Special items never.
function junk(bot, cfg) {
  const res = patterns(cfg.junk); let filler = 0;
  return items(bot).filter(i => {
    if (!plain(i) || LOGS.has(i.name)) return false;
    if (FILLER.includes(i.name)) { filler += i.count; return filler > 128; }
    return res.some(r => r.test(i.name));
  });
}
function food(bot) { const f = bot.registry?.foodsByName || {}; return items(bot).filter(i => f[i.name] && !RISKY.has(i.name) && plain(i)).sort((a, b) => (f[b.name].foodPoints || 0) - (f[a.name].foodPoints || 0))[0] || null; }
module.exports = { items, free, plain, isWood, count, chooseAxe, named, junk, food, FILLER, spent };
