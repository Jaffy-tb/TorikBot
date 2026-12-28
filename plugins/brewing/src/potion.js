// Reading potions and brewing items off item stacks (26.1 item components).
//
// a test server has reskinned custom items (core rc.41 plain rule): only plain vanilla items
// count. For ingredients that is core's clicks.plain (no name, lore, enchantments or item
// components beyond damage/repair_cost). Potions always carry a potion_contents component,
// so a plain potion is one with ONLY potion_contents, and that holding just a potion id
// (no custom effects, colour or name).
const lib = require("./core-lib");
const { IDS, BOTTLE_ITEMS } = require("./recipes");
const HARMLESS = new Set(["damage", "repair_cost"]);
const ctype = c => String(c?.type || "").replace(/^minecraft:/, "");
const comps = item => Array.isArray(item?.components) ? item.components : [];

function contents(item) {
  const c = comps(item).find(x => ctype(x) === "potion_contents");
  return c ? (c.data ?? c.value ?? {}) : null;
}
// The raw potion id: a number (registry id) or a name, or null for no contents.
function rawId(item) {
  const d = contents(item); if (!d) return null;
  const v = d.potionId ?? d.potion_id ?? d.potion;
  if (v == null) return null;
  if (typeof v === "object") return v.value ?? v.id ?? null;
  return typeof v === "string" ? v.replace(/^minecraft:/, "") : Number(v);
}
// Turn a raw id into a contents name. learned = { name: id } the bot saw itself.
function nameOf(raw, learned = {}) {
  if (raw == null) return null;
  if (typeof raw === "string") return raw;
  for (const [n, id] of Object.entries(learned)) if (id === raw && !n.startsWith("sig:")) return n;
  return IDS[raw] || `potion#${raw}`;
}
const isBottle = item => !!item && BOTTLE_ITEMS.includes(item.name);
// Components that make a potion a reskinned custom item (a test server). Anything else the
// server or a version translator adds to a brewed potion is fine (the owner, 1.1.2: freshly brewed
// Infestation potions were refused as "something else" by a stricter check).
const CUSTOM = new Set(["custom_name", "item_name", "lore", "custom_data", "custom_model_data", "item_model", "enchantments", "stored_enchantments", "equippable"]);
function plainPotion(item) {
  if (!isBottle(item)) return false;
  if (item.customName || (item.customLore || []).some(l => l && String(l).trim()) || (item.enchants || []).length) return false;
  for (const c of comps(item)) {
    const t = ctype(c);
    if (HARMLESS.has(t)) continue;
    if (CUSTOM.has(t)) return false;
    if (t !== "potion_contents") continue;
    const d = c.data ?? c.value ?? {};
    if ((d.customEffects || []).length || d.customName != null) return false;
  }
  return rawId(item) != null;
}
// For messages: "potion #41 [potion_contents, potion_duration_scale]".
const describe = item => item ? `${item.name} #${rawId(item)}${item.customName ? " (named)" : ""} [${comps(item).map(ctype).join(", ")}]` : "nothing";
// a test server (or a version translator) gives some brewed potions a custom name and a stand-in
// potion id (Infestation came back as "potion #1 (named)"). Such a potion is told apart by its
// signature: bottle + id + name. onlyNamed = plain apart from that name.
function nameText(item) {
  const c = comps(item).find(x => ctype(x) === "custom_name");
  if (c) return JSON.stringify(c.data ?? c.value ?? null);
  return item?.customName ? JSON.stringify(item.customName) : null;
}
function onlyNamed(item) {
  if (!isBottle(item) || nameText(item) == null || rawId(item) == null) return false;
  if ((item.customLore || []).some(l => l && String(l).trim()) || (item.enchants || []).length) return false;
  for (const c of comps(item)) {
    const t = ctype(c);
    if (t === "custom_name" || HARMLESS.has(t)) continue;
    if (CUSTOM.has(t)) return false;
    // The stand-in carries the real potion's effects as custom effects (the owner, 1.1.4 still
    // refused "potion #1 (named)": id 1 is Mundane, so the effects must come from somewhere).
  }
  return true;
}
// Bottle + the whole potion_contents (id, custom effects, colour) + the name.
const signature = item => `${item.name}|${JSON.stringify(contents(item))}|${nameText(item)}`;
const sigKey = (item, potion) => `sig:${item}:${potion}`;
// { item, potion } of a plain potion stack (or a named one whose signature the bot learned), or null.
function read(item, learned = {}) {
  if (plainPotion(item)) return { item: item.name, potion: nameOf(rawId(item), learned) };
  if (onlyNamed(item)) {
    const sig = signature(item);
    for (const [k, v] of Object.entries(learned)) if (v === sig && k.startsWith(`sig:${item.name}:`)) return { item: item.name, potion: k.slice(`sig:${item.name}:`.length) };
  }
  return null;
}
const plain = item => lib("clicks").plain(item);
// A plain stack of `name` (ingredients, glass bottles, blaze powder).
const plainOf = name => item => !!item && item.name === name && plain(item);

module.exports = { contents, rawId, nameOf, plainPotion, onlyNamed, signature, sigKey, describe, read, plain, plainOf, isBottle };
