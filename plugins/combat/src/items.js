// Reading items: enchantments, materials, and which of two pieces is the better one. Works on
// live items and on the storage plugin's descriptions of stored ones.
const bare = s => String(s ?? "").replace(/^minecraft:/, "");
const component = (item, type) => { for (const c of Array.isArray(item?.components) ? item.components : []) if (bare(c?.type) === type) return c.data; return undefined; };

// { sharpness: 5, unbreaking: 3 }
function enchantments(item, registry) {
  const out = {};
  const take = list => {
    if (!Array.isArray(list)) return false;
    for (const e of list) { const name = bare(e?.name ?? registry?.enchantments?.[e?.id]?.name ?? (typeof e?.id === "string" ? e.id : "")); if (name) out[name] = Math.max(out[name] || 0, Number(e.lvl ?? e.level ?? 1) || 0); }
    return list.length > 0;
  };
  const open = raw => take(raw) || take(raw?.enchantments) || take(raw?.levels);
  let raw = null; try { raw = item?.enchants; } catch {}
  if (!open(raw)) open(component(item, "enchantments"));
  return out;
}
// The server's own "XP Boost" enchantment sits somewhere inside the custom data.
function xpBoost(item) {
  const search = (v, depth) => {
    if (!v || typeof v !== "object" || depth > 12) return 0;
    for (const [k, x] of Object.entries(v)) {
      if (k === "superenchants:xpboost") return Number(typeof x === "object" && x ? x.value : x) || 0;
      const deeper = search(x, depth + 1); if (deeper) return deeper;
    }
    return 0;
  };
  return search(component(item, "custom_data") ?? item?.nbt, 0);
}
const facts = new WeakMap();   // item -> its enchantments (items are replaced when they change)
function enchOf(item, registry) {
  let f = facts.get(item);
  if (!f) facts.set(item, f = { ...enchantments(item, registry), xp: xpBoost(item) });
  return f;
}
const cursed = (item, registry) => !!enchOf(item, registry).binding_curse || !!enchOf(item, registry).curse_of_binding;

// ---- kinds ----
const ARMOR = ["helmet", "chestplate", "leggings", "boots"];
const TOOLS = ["sword", "pickaxe", "axe", "shovel"];
const WORN_AT = { helmet: 5, chestplate: 6, leggings: 7, boots: 8 };
function kindOf(name) {
  if (name === "turtle_helmet") return "helmet";
  const cut = String(name || "").lastIndexOf("_");
  const last = cut > 0 ? name.slice(cut + 1) : "";
  return ARMOR.includes(last) || TOOLS.includes(last) ? last : null;
}
const materialOf = name => { const cut = String(name || "").lastIndexOf("_"); return cut > 0 ? name.slice(0, cut) : ""; };
const TIER = { wooden: 0, golden: 0, stone: 1, copper: 1, iron: 2, diamond: 3, netherite: 4 };
const tierOf = name => TIER[materialOf(name)] ?? 0;
const MATERIALS = { armor: ["netherite", "diamond", "iron", "copper", "chainmail", "golden", "leather"], tool: ["netherite", "diamond", "iron", "copper", "stone", "golden", "wooden"] };
// Every item name of a kind, best material first.
const namesOf = kind => (ARMOR.includes(kind) ? MATERIALS.armor : MATERIALS.tool).map(m => `${m}_${kind}`).concat(kind === "helmet" ? ["turtle_helmet"] : []);

// ---- armor ---- the game's armor points per piece, and toughness
const POINTS = { leather: [1, 3, 2, 1, 0], golden: [2, 5, 3, 1, 0], chainmail: [2, 5, 4, 1, 0], copper: [2, 4, 3, 1, 0], iron: [2, 6, 5, 2, 0], diamond: [3, 8, 6, 3, 2], netherite: [3, 8, 6, 3, 3] };
const OTHER_PROTECTION = ["fire_protection", "blast_protection", "projectile_protection"];
function armorScore(item, registry) {
  const kind = kindOf(item?.name); if (!ARMOR.includes(kind)) return 0;
  const row = item.name === "turtle_helmet" ? [2, 0, 0, 0, 0] : POINTS[materialOf(item.name)], e = enchOf(item, registry);
  const base = row ? row[ARMOR.indexOf(kind)] + row[4] / 2 : 0;
  return base + (e.protection || 0) + 0.4 * OTHER_PROTECTION.reduce((n, k) => n + (e[k] || 0), 0) + 0.1 * ((e.unbreaking || 0) + (e.mending || 0));
}
// At least 5% and 5 points of durability left.
function sturdy(item) {
  const max = item?.maxDurability; if (!max) return true;
  const left = max - (item.durabilityUsed || 0);
  return left >= 5 && left >= max * 0.05;
}

// ---- weapons ---- damage and hits per second as the game has them
const DAMAGE = { sword: [4, 5, 6, 7, 8], axe: { wooden: 7, golden: 7, stone: 9, copper: 9, iron: 9, diamond: 9, netherite: 10 } };
function hitsPerSecond(name) {
  if (name === "trident") return 1.1;
  if (name === "mace") return 0.6;
  const cut = String(name || "").lastIndexOf("_"), type = cut > 0 ? name.slice(cut + 1) : "", m = materialOf(name);
  if (type === "sword") return 1.6;
  if (type === "axe") return m === "wooden" || m === "stone" ? 0.8 : m === "iron" ? 0.9 : 1;
  if (type === "pickaxe") return 1.2;
  if (type === "shovel") return 1;
  if (type === "hoe") return { wooden: 1, golden: 1, stone: 2, copper: 2, iron: 3 }[m] ?? 4;
  return 4;
}
// Damage per second at full charge, Sharpness included. 0 = not a weapon.
function weaponScore(item, registry) {
  if (!item) return 0;
  const kind = kindOf(item.name);
  const hit = kind === "sword" ? DAMAGE.sword[tierOf(item.name)] : kind === "axe" ? DAMAGE.axe[materialOf(item.name)] || 7 : item.name === "trident" ? 9 : item.name === "mace" ? 6 : 0;
  if (!hit) return 0;
  const sharp = enchOf(item, registry).sharpness || 0;
  return (hit + (sharp ? 0.5 + sharp * 0.5 : 0)) * hitsPerSecond(item.name);
}
// Compare by several numbers, the first difference decides. > 0: a is better.
const compare = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
const swordFacts = (item, registry) => { const e = enchOf(item, registry); return { sharp: e.sharpness || 0, xp: e.xp || 0, tier: tierOf(item.name) }; };
// XP farm swords: XP Boost first. Swords out of storage: Sharpness first.
const byXp = f => [f.xp, f.sharp, f.tier];
const bySharp = f => [f.sharp, f.xp, f.tier];
// How good a piece of any kind is, as numbers for compare().
function rank(item, registry) {
  const kind = kindOf(item?.name);
  if (ARMOR.includes(kind)) return [armorScore(item, registry), 0, 0];
  if (kind === "sword") return bySharp(swordFacts(item, registry));
  const e = enchOf(item, registry);
  return [tierOf(item.name) * 10 + (e.efficiency || 0) * 2 + (e.unbreaking || 0) + (e.mending || 0), 0, 0];
}
const words = name => String(name || "").replace(/_/g, " ");
module.exports = { component, enchOf, cursed, ARMOR, TOOLS, WORN_AT, kindOf, materialOf, tierOf, namesOf, armorScore, sturdy, hitsPerSecond, weaponScore, compare, swordFacts, byXp, bySharp, rank, words };
