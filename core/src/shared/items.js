"use strict";
// What an item is, for plugins that keep a list of items of their own (ctx.lib.items). The same
// answers as the storage plugin's item list gives (plugins/storage/src/storage/item-identity.js,
// shulker-boxes.js, stack-size.js), so an item has one fingerprint everywhere; test/items.test.js
// holds the two together. That plugin keeps its own copy because it also runs on older cores.
const crypto = require("crypto");
const bare = t => String(t || "").replace(/^minecraft:/, "");
// Object keys in order, big numbers and maps kept; lists keep their order.
function canonical(v) {
  if (v == null) return null;
  if (typeof v === "bigint") return { $bigint: v.toString() };
  if (v instanceof Map) return { $map: [...v].map(([k, x]) => [canonical(k), canonical(x)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
  if (Buffer.isBuffer(v)) return { $buffer: v.toString("base64") };
  if (ArrayBuffer.isView(v)) return { $typed: v.constructor.name, values: Array.from(v, canonical) };
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === "object") return Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, canonical(v[k])]));
  return v;
}
const sorted = a => (Array.isArray(a) ? a : []).map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const get = (item, key) => { try { return item[key]; } catch { return undefined; } };
function text(v, depth = 0) {
  if (v == null || depth > 20) return "";
  if (typeof v === "string") { try { if (/^[{["]/.test(v.trim())) return text(JSON.parse(v), depth + 1); } catch {} return v.replace(/§[0-9a-fk-or]/gi, ""); }
  if (Array.isArray(v)) return v.map(x => text(x, depth + 1)).join("");
  if (typeof v === "object") {
    if (v.type === "list" && v.value?.value) return text(v.value.value, depth + 1);
    if (v.type && "value" in v) return text(v.value, depth + 1);
    return text(v.text ?? v.translate ?? "", depth + 1) + text(v.extra ?? "", depth + 1);
  }
  return String(v);
}
function enchantments(item, registry) {
  const result = [];
  const add = (id, level) => {
    if (id && typeof id === "object") id = id.value ?? id.name ?? id.id;
    if (level && typeof level === "object") level = level.value;
    if (id == null || !Number.isFinite(Number(level))) return;
    const name = typeof id === "number" || /^\d+$/.test(String(id)) ? (registry?.enchantments?.[id]?.name ?? `#${id}`) : bare(id);
    if (!result.some(e => e.name === name && e.level === Number(level))) result.push({ name, level: Number(level) });
  };
  const read = (v, depth = 0) => {
    if (!v || depth > 12) return;
    if (Array.isArray(v)) { v.forEach(x => read(x, depth + 1)); return; }
    if (typeof v !== "object") return;
    if (v.type === "list" && v.value?.value) { read(v.value.value, depth + 1); return; }
    if (v.type && "value" in v) { read(v.value, depth + 1); return; }
    const id = v.name ?? v.id ?? v.enchantment ?? v.enchantmentId, lvl = v.lvl ?? v.level;
    if (id != null && lvl != null) { add(id, lvl); return; }
    if (v.levels || v.enchantments) { read(v.levels ?? v.enchantments, depth + 1); return; }
    for (const [k, x] of Object.entries(v)) if (k !== "showInTooltip" && k !== "show_in_tooltip" && typeof x === "number") add(k, x);
  };
  const components = Array.isArray(item.components) ? item.components : [];
  for (const c of components) if (["enchantments", "stored_enchantments"].includes(bare(c.type))) read(c.data);
  for (const k of ["enchantments", "stored_enchantments"]) read(item.componentMap?.get?.(k)?.data);
  for (const k of ["Enchantments", "StoredEnchantments", "ench"]) read(item.nbt?.value?.[k]);
  read(get(item, "enchants"));
  return result.sort((a, b) => a.name.localeCompare(b.name) || a.level - b.level);
}
const sizeOk = n => Number.isInteger(n) && n > 0 && n <= 99 ? n : null;
function stackSize(item, registry) {
  const raw = (Array.isArray(item?.components) ? item.components : []).find(c => bare(c.type) === "max_stack_size")?.data ?? item?.componentMap?.get?.("max_stack_size")?.data;
  return sizeOk(raw?.value ?? raw) ?? sizeOk(item?.stackSize) ?? sizeOk(registry?.itemsByName?.[item?.name]?.stackSize) ?? null;
}
function describe(item, registry) {
  const components = sorted(item.components), removedComponents = sorted(item.removedComponents);
  const map = item.componentMap instanceof Map ? new Map([...item.componentMap].filter(([k]) => !components.some(c => c.type === k))) : null;
  const part = k => item.components?.find?.(c => c.type === k)?.data, mapped = k => item.componentMap?.get?.(k)?.data;
  const customName = part("custom_name") ?? mapped("custom_name") ?? get(item, "customName") ?? null;
  const itemName = mapped("item_name") ?? part("item_name");
  const lore = part("lore") ?? mapped("lore") ?? get(item, "customLore") ?? [];
  const damage = part("damage") ?? mapped("damage") ?? get(item, "durabilityUsed") ?? item.damage ?? null;
  const maxDurability = part("max_damage") ?? item.maxDurability ?? null;
  const name = item.name || "unknown";
  const identity = canonical({ version: 2, name, unknownType: name === "unknown" ? item.type : null, metadata: item.metadata ?? null, damage, nbt: item.nbt ?? null, components, removedComponents,
    componentMap: map?.size ? map : null, customName, itemName: itemName ?? null, lore, legacyEnchants: !components.length && !item.nbt && !map?.size ? get(item, "enchants") ?? [] : null });
  const enchants = enchantments(item, registry);
  return { fingerprint: crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex"), name, displayName: text(customName) || text(itemName) || item.displayName || name, customName: text(customName) || null,
    count: item.count || 0, stackSize: stackSize(item, registry), damage, maxDurability, components, lore: Array.isArray(lore) ? lore.map(x => text(x)) : [text(lore)], enchants,
    enchanted: enchants.length > 0 || name === "enchanted_book" || components.some(c => ["enchantments", "stored_enchantments"].includes(c.type) && c.data != null) };
}
const fingerprint = (item, registry) => describe(item, registry).fingerprint;

const isShulker = i => !!i && /(^|_)shulker_box$/.test(bare(i.name));
// What lies inside a shulker box, as [{ slot, raw }]: newer versions send a list with holes, older ones full slots.
function rawContents(i) {
  if (!isShulker(i)) return [];
  const comps = [...(Array.isArray(i.components) ? i.components : []), ...(i.componentMap instanceof Map ? [...i.componentMap.values()] : [])];
  const c = comps.find(x => bare(x?.type) === "container");
  if (c) {
    const d = c.data, list = Array.isArray(d) ? d : Array.isArray(d?.contents) ? d.contents : [];
    return list.map((x, slot) => ({ slot: Number.isInteger(x?.slot) ? x.slot : slot, raw: x?.item ?? x })).filter(x => x.raw && (x.raw.itemCount ?? x.raw.count ?? 0) > 0);
  }
  const items = i.nbt?.value?.BlockEntityTag?.value?.Items?.value?.value;
  return Array.isArray(items) ? items.filter(x => (x?.Count?.value ?? x?.count?.value ?? 0) > 0).map((raw, slot) => ({ slot: raw?.Slot?.value ?? slot, raw })) : [];
}
// The same, described like items that lie in a chest: [{ slot, desc }]. One it can't read is left out.
function inside(i, registry) {
  const raws = rawContents(i); if (!raws.length) return [];
  let Item = null; try { if (registry) Item = require("prismarine-item")(registry); } catch {}
  const out = [];
  for (const { slot, raw } of raws) { try { if (Item && raw.itemId != null) out.push({ slot, desc: describe(Item.fromNotch({ ...raw, itemCount: raw.itemCount ?? raw.count }), registry) }); } catch {} }
  return out;
}
// The address of an item's picture (the storage plugin serves them; without it pages show a letter).
function iconUrl(d) {
  const data = t => (Array.isArray(d.components) ? d.components : []).find(c => bare(c?.type) === t)?.data, look = {}, model = data("item_model"), cmd = data("custom_model_data");
  if (typeof model === "string") look.model = model;
  if (cmd != null) look.cmd = typeof cmd === "number" ? { floats: [cmd], strings: [], flags: [] } : { floats: cmd.floats || [], strings: cmd.strings || [], flags: cmd.flags || [] };
  try { const key = require("./custom-items").keyOf(d); if (typeof key === "string") look.key = key; } catch {}
  return `/api/icons/${encodeURIComponent(d.name || "unknown")}?v=19${/^[a-f0-9]{64}$/.test(d.fingerprint || "") ? `&variant=${d.fingerprint}` : ""}${Object.keys(look).length ? `&look=${encodeURIComponent(JSON.stringify(look))}` : ""}`;
}
module.exports = { describe, fingerprint, stackSize, isShulker, rawContents, inside, iconUrl, text };
