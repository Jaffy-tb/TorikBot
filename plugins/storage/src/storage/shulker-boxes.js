// What is inside shulker boxes, and which items belong together in one box.
//
// the owner's compacting rule (2026-12-15): a shulker box only ever holds ONE kind of item. For
// items that stack that means the exact same item (same fingerprint). For items that don't
// stack (armour, tools) it means the same base item with the same custom name ("bone"
// diamond chestplates), the same custom item (core customItems.keyOf: ProjectE / Oraxen),
// or plain items of the same name; different items are never mixed.
//
// A box whose contents are all one group is a "compacted" box: its contents are indexed
// (table shulker_contents), shown on Item Storage and count as stock for other plugins.
// A box with mixed contents (a kit) stays one opaque item.
const crypto = require('crypto');
const { describeItem, plainDesc } = require('./item-identity');

const isShulker = i => !!i && /(^|_)shulker_box$/.test(String(i.name || i.item_name || '').replace(/^minecraft:/, ''));
const strip = t => String(t || '').replace(/^minecraft:/, '');

// The container component's list: [{slot, raw}] of the stacks inside (raw = network item).
// 26.1 sends an array of optional item templates (holes for empty slots); older versions
// send full slots with itemCount 0 for empty ones.
function rawContents(i) {
  if (!isShulker(i)) return [];
  const comps = [...(Array.isArray(i.components) ? i.components : []), ...(i.componentMap instanceof Map ? [...i.componentMap.values()] : [])];
  const c = comps.find(x => strip(x?.type) === 'container');
  if (c) {
    const d = c.data, list = Array.isArray(d) ? d : Array.isArray(d?.contents) ? d.contents : [];
    return list.map((x, slot) => ({ slot: Number.isInteger(x?.slot) ? x.slot : slot, raw: x?.item ?? x }))
      .filter(x => x.raw && (x.raw.itemCount ?? x.raw.count ?? 0) > 0);
  }
  const items = i.nbt?.value?.BlockEntityTag?.value?.Items?.value?.value;
  return Array.isArray(items) ? items.filter(x => (x?.Count?.value ?? x?.count?.value ?? 0) > 0).map((raw, slot) => ({ slot: raw?.Slot?.value ?? slot, raw })) : [];
}
// The stacks inside as described items (the same fingerprints as when they lie in a chest,
// since mineflayer builds window items with the same prismarine-item fromNotch).
function innerItems(i, registry) {
  const raws = rawContents(i); if (!raws.length) return [];
  let Item = null;
  try { if (registry) Item = require('prismarine-item')(registry); } catch {}
  const out = [];
  for (const { slot, raw } of raws) {
    let item = null;
    try { if (Item && raw.itemId != null) item = Item.fromNotch({ ...raw, itemCount: raw.itemCount ?? raw.count }); } catch {}
    if (!item) continue;
    try { out.push({ slot, desc: describeItem(item, registry), item }); } catch {}
  }
  return out;
}
const filled = i => rawContents(i).length > 0;
const empty = i => isShulker(i) && !filled(i);

// Identity without wear: two "bone" chestplates with different damage are the same group.
const WEAR = new Set(['damage', 'repair_cost']);
function variantHash(d) {
  const comps = (Array.isArray(d.components) ? d.components : []).filter(c => !WEAR.has(strip(c?.type)));
  return crypto.createHash('sha256').update(JSON.stringify([d.name, comps, d.nbt ?? null, d.lore || [], d.enchants || []])).digest('hex').slice(0, 24);
}
const customItems = () => globalThis.TorikBotLib?.customItems || null;
// The group an item belongs to (see the top of this file).
function groupKey(d) {
  if (!d) return null;
  if ((d.stackSize ?? 64) > 1) return `fp:${d.fingerprint}`;
  let key = null; try { key = customItems()?.keyOf?.(d) || null; } catch {}
  if (key) return `key:${key}|${d.name}`;
  if (d.customName) return `name:${d.name}|${d.customName}`;
  if (plainDesc(d)) return `plain:${d.name}`;
  return `var:${d.name}|${variantHash(d)}`;
}
// What a group is called on the dashboard.
function groupLabel(key, d) {
  const pretty = n => String(n || '').replace(/_/g, ' ');
  if (!key) return '';
  if (key.startsWith('fp:')) return d?.displayName || pretty(d?.name);
  if (key.startsWith('plain:')) return `${pretty(key.slice(6))} (plain)`;
  if (key.startsWith('name:')) { const rest = key.slice(5), i = rest.indexOf('|'); return `${pretty(rest.slice(0, i))} named "${rest.slice(i + 1)}"`; }
  if (key.startsWith('key:')) { try { return customItems()?.labelOf?.(key.slice(4).split('|')[0]) || d?.displayName; } catch { return d?.displayName; } }
  return d?.displayName || pretty(d?.name);
}
// A compacted box: every stack inside is the same group. null for empty or mixed boxes.
function boxGroup(i, registry) {
  const inner = innerItems(i, registry);
  if (!inner.length || inner.length !== rawContents(i).length) return null;   // an item we can't read: treat as opaque
  const key = groupKey(inner[0].desc);
  if (!key || inner.some(x => groupKey(x.desc) !== key)) return null;
  return { key, inner, count: inner.reduce((n, x) => n + x.desc.count, 0), stacks: inner.length };
}
// A filled box with more than one kind of item (or an item we can't read). The owner (2026-12-16):
// the only filled boxes allowed in Storage are single-item ones; mixed boxes are unpacked, or
// left in the Drop-Off chest to try again.
const mixed = (i, registry) => filled(i) && !boxGroup(i, registry);
module.exports = { mixed, isShulker, rawContents, innerItems, filled, empty, groupKey, groupLabel, boxGroup, variantHash };
