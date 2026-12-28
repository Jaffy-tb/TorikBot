// The XP farm sword (the owner 2026-12-22: "if the bot doesnt have a sword with xpboost and
// sharpness then the zombie xp grinder will be very slow", "very high sharpness").
// XP Boost is the server's superenchants plugin enchant, kept in custom_data; Sharpness is a
// normal enchantment (numeric id -> name through the registry). Works on a live item and on
// the item description the storage index keeps (same components shape).
const XP_BOOST = /superenchants:xpboost"\s*:\s*\{[^}]*?"value"\s*:\s*(\d+)/;
const TIER = { wooden: 0, golden: 0, stone: 1, iron: 2, diamond: 3, netherite: 4 };
const SWORDS = ["netherite_sword", "diamond_sword", "iron_sword", "golden_sword", "stone_sword", "wooden_sword"];
function enchList(it, registry) {
  let raw = null;
  try { raw = it.enchants; } catch {}
  if (!raw && Array.isArray(it.components)) raw = it.components.find(c => c?.type === "enchantments")?.data;
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.enchantments) ? raw.enchantments : [];
  return arr.map(e => ({ name: String(e.name ?? registry?.enchantments?.[e.id]?.name ?? "").replace(/^minecraft:/, ""), lvl: Number(e.lvl ?? e.level ?? 1) }));
}
function rate(it, registry) {
  if (!it || !/_sword$/.test(it.name || "")) return { xp: 0, sharp: 0, tier: 0, score: -1 };
  let s = "";
  try { s = JSON.stringify([it.components ?? null, it.nbt ?? null]); } catch {}
  const xp = Number(XP_BOOST.exec(s)?.[1] || 0);
  let sharp = 0;
  try { sharp = enchList(it, registry).find(e => e.name === "sharpness")?.lvl || 0; } catch {}
  const tier = TIER[it.name.split("_")[0]] ?? 0;
  return { xp, sharp, tier, score: xp * 1000 + sharp * 10 + tier };
}
// The owner, 2026-12-24: the highest Sharpness first; XP Boost gets added to that sword (boost.js).
const order = (a, b) => a.sharp - b.sharp || a.xp - b.xp || a.tier - b.tier;
// The best sword a bot carries, as Kill Aura picks it (XP Boost, then Sharpness); null = none.
function best(items, registry) {
  let top = null;
  for (const i of items) { const r = rate(i, registry); if (r.score >= 0 && (!top || r.score > top.score)) top = { ...r, item: i }; }
  return top;
}
// Is a stored sword worth fetching? None carried: any. Else better in one and worse in neither.
const wants = (mine, sc) => sc.score >= 0 && (!mine || (sc.xp >= mine.xp && sc.sharp >= mine.sharp && (sc.xp > mine.xp || sc.sharp >= mine.sharp + 2)));
const label = it => it?.customName || it?.displayName || it?.name || "sword";
module.exports = { enchList, rate, order, best, wants, label, SWORDS };
