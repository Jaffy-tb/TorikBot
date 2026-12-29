// Where sorted items go. Uses what the bot remembers about every Storage chest (the
// item index: which items are where, how many slots each chest has, which are empty)
// so it walks straight to a useful chest instead of opening chests until one fits.
//
// Similar items share chests: every item has a category (categories.js) and a chest
// belongs to the category filling most of its slots. For a carried item the order is:
//   1. chests of its category with room: the category's home chest first, then the
//      chest holding most of that exact item;
//   2. an empty chest claimed for the category (double chests first, near its others);
//   3. chests the bot hasn't looked inside yet;
//   4. chests where the category is a minority, then any chest with a free slot.
// The bot opens a chest once per visit and deposits every carried item routed there.
const { category } = require("./categories");
const HOME = c => "cat:" + c;
const STACK = 64;

function defaultLoad() {
  const db = require("../host/database");
  const registry = require("./chest-registry");
  const all = registry.list();
  const chests = all.filter(c => c.enabled && c.role === "storage");
  // From the parsed index snapshot (1.24.1); d is shared and read-only.
  const scanned = new Set(all.filter(c => c.role === "storage" && c.last_scanned_at).map(c => c.id));
  const rows = require("./inventory-index").snapshot().all.filter(r => scanned.has(r.chest_id))
    .map(r => ({ chest_id: r.chest_id, slot: r.slot, fingerprint: r.fingerprint, item_name: r.name, count: r.count, d: r.d }));
  const homes = new Map(db.prepare("SELECT item_name, chest_id FROM item_homes").all().map(r => [r.item_name, r.chest_id]));
  return { chests, rows, homes, layout: loadLayout(db) };
}

// Chest labels: chest id -> the group(s) it is for. A labeled chest only takes items
// of its group; an empty chest gets labeled the first time something is sorted into it.
// Stored as { chestId: [group, ...] } in settings key storage_labels.
function loadLayout(db = require("../host/database")) {
  try {
    const raw = db.prepare("SELECT value FROM settings WHERE key='storage_labels'").get()?.value;
    if (!raw) return null;
    return new Map(Object.entries(JSON.parse(raw)).map(([id, cats]) => [Number(id), new Map((Array.isArray(cats) ? cats : Object.keys(cats)).map(c => [c, null]))]));
  } catch { return null; }
}
function saveLayout(layout, db = require("../host/database")) {
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_labels',?)").run(JSON.stringify(Object.fromEntries([...layout].map(([id, m]) => [id, [...m.keys()]]))));
}
// Label a chest for an item's group if it has no label yet.
function labelChest(chestId, itemName) {
  try {
    const layout = loadLayout() || new Map();
    if (layout.has(chestId)) return false;
    layout.set(chestId, new Map([[category(itemName), null]]));
    saveLayout(layout);
    return true;
  } catch { return false; }
}
function unlabel(chestId) {
  try { const layout = loadLayout(); if (layout?.delete(chestId)) saveLayout(layout); } catch {}
}
// Words in an item id ("oak_planks" -> oak, planks): items sharing words are "named alike".
const words = name => String(name).split("_").filter(w => w.length > 2 && !["block", "the", "and", "of"].includes(w));
function nameMatch(name, d) {
  const mine = new Set(words(name)); let n = 0;
  for (const other of d.types.keys()) if (words(other).some(w => mine.has(w))) n++;
  return n;
}

// Decide which categories each chest should hold so everything fits:
//  1. a chest keeps the category that already fills most of it (if that category still needs room);
//  2. categories that still need room get unassigned chests, double chests first, preferring
//     chests that already hold some of that category;
//  3. if chests run out, small leftover categories share the chests with the most spare room.
// Chests not needed stay unassigned (free for new categories).
function computeLayout(data) {
  const info = describe(data);
  const list = [...info.values()].filter(d => d.scanned);
  const cap = d => d.slots || 27;
  const need = new Map();
  for (const d of list) for (const [cat, n] of d.cats) need.set(cat, (need.get(cat) || 0) + n);
  const layout = new Map(), used = new Map();
  const assign = (d, cat, n) => { const m = layout.get(d.chest.id) || layout.set(d.chest.id, new Map()).get(d.chest.id); m.set(cat, (m.get(cat) || 0) + n); used.set(d.chest.id, (used.get(d.chest.id) || 0) + n); need.set(cat, need.get(cat) - n); };
  // 1. keep strong owners: the fuller the share, the earlier it keeps its chest.
  for (const d of list.filter(d => d.owner).sort((a, b) => b.cats.get(b.owner) / cap(b) - a.cats.get(a.owner) / cap(a) || a.chest.id - b.chest.id))
    if (need.get(d.owner) > 0) assign(d, d.owner, Math.min(cap(d), need.get(d.owner)));
  // 2. remaining needs take unassigned chests.
  const free = () => list.filter(d => !layout.has(d.chest.id));
  for (const cat of [...need.keys()].sort((a, b) => need.get(b) - need.get(a) || a.localeCompare(b))) {
    while (need.get(cat) > 0) {
      const c = free().sort((a, b) => (b.cats.get(cat) || 0) - (a.cats.get(cat) || 0) || cap(b) - cap(a) || a.chest.id - b.chest.id)[0];
      if (!c) break;
      assign(c, cat, Math.min(cap(c), need.get(cat)));
    }
  }
  // 3. out of chests: share the ones with spare room (or, if Storage is full, where most of it already is).
  for (const cat of [...need.keys()].filter(c => need.get(c) > 0).sort((a, b) => need.get(a) - need.get(b) || a.localeCompare(b))) {
    while (need.get(cat) > 0) {
      const spare = list.filter(d => layout.has(d.chest.id) && !layout.get(d.chest.id).has(cat) && cap(d) - (used.get(d.chest.id) || 0) > 0)
        .sort((a, b) => (cap(b) - used.get(b.chest.id)) - (cap(a) - used.get(a.chest.id)) || a.chest.id - b.chest.id)[0];
      if (spare) { assign(spare, cat, Math.min(need.get(cat), cap(spare) - used.get(spare.chest.id))); continue; }
      const most = list.filter(d => d.cats.get(cat) && !layout.get(d.chest.id)?.has(cat)).sort((a, b) => b.cats.get(cat) - a.cats.get(cat))[0];
      if (most) assign(most, cat, need.get(cat)); else need.set(cat, 0);
    }
  }
  // Slot quotas only matter where categories share a chest: a sole category may fill
  // the whole chest, and a shared chest's spare room goes to its biggest category.
  for (const [id, m] of layout) {
    const d = info.get(id);
    if (m.size === 1) { m.set([...m.keys()][0], null); continue; }
    const big = [...m.keys()].sort((a, b) => m.get(b) - m.get(a))[0];
    m.set(big, m.get(big) + Math.max(0, cap(d) - [...m.values()].reduce((a, b) => a + b, 0)));
  }
  return layout;
}

function stackSizeOf(row) {
  try { return require("./stack-size").stackSize(row.d || JSON.parse(row.item_json)) || STACK; } catch { return STACK; }
}

// Builds a picture of every chest: slots used, free slots, and per-type amounts.
function describe({ chests, rows, layout = null }) {
  const byChest = new Map(chests.map(c => [c.id, {
    chest: c, scanned: !!c.last_scanned_at, slots: c.slot_count || null, used: 0, types: new Map(), partial: new Map(), cats: new Map(), catItems: new Map(), owner: null
  }]));
  for (const r of rows) {
    const d = byChest.get(r.chest_id);
    if (!d) continue;
    d.used++;
    d.types.set(r.item_name, (d.types.get(r.item_name) || 0) + r.count);
    const cat = category(r.item_name);
    d.cats.set(cat, (d.cats.get(cat) || 0) + 1);
    d.catItems.set(cat, (d.catItems.get(cat) || 0) + r.count);
    const room = Math.max(0, stackSizeOf(r) - r.count);
    if (room) d.partial.set(r.fingerprint, (d.partial.get(r.fingerprint) || 0) + room);
  }
  for (const d of byChest.values()) {
    // An old scan may not know the chest size: below 27 used slots there is surely room.
    d.free = d.slots ? Math.max(0, d.slots - d.used) : (d.used < 27 ? 27 - d.used : null);
    d.empty = d.scanned && d.used === 0;
    // The chest's category: most slots, then most items, then name (stable).
    d.owner = [...d.cats.keys()].sort((a, b) => d.cats.get(b) - d.cats.get(a) || d.catItems.get(b) - d.catItems.get(a) || a.localeCompare(b))[0] || null;
    // Categories this chest is for: the planned layout if it has one, else its main category.
    // A chest that a saved plan leaves out is meant to be emptied.
    d.quota = layout ? (layout.get(d.chest.id) || new Map()) : new Map(d.owner ? [[d.owner, null]] : []);
    d.owns = new Set(d.quota.keys());
    // Slots holding items that belong in another chest (can be swapped out to make room).
    d.misplaced = 0;
    for (const [cat, n] of d.cats) d.misplaced += !d.owns.has(cat) ? n : Math.max(0, n - (d.quota.get(cat) ?? Infinity));
  }
  return byChest;
}

const areas = () => require("./box-areas");
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Category home chests, from item_homes rows keyed "cat:<category>".
function homeMap(data) {
  const out = new Map();
  for (const [key, id] of data.homes || []) if (String(key).startsWith("cat:")) out.set(key.slice(4), id);
  return out;
}

// Ordered chest candidates for each carried entry.
// entries: [{ fingerprint, name, count }]; excluded: Set of "fingerprint|chestId".
// consolidateFrom (Sort storage chests): { accepts(entry, d) -> bool, allowEmpty(entry) -> bool }
// limits targets to the chests that entry may move to.
// claimed: Map of empty chest id -> group that another storage bot is filling (storage 1.24.0):
// treated like a home, so only items of that group are planned into it.
function plan(entries, data, { position = { x: 0, y: 0, z: 0 }, exclude = [], excluded = new Set(), consolidateFrom = null, claimed = null, boxFull = null, info = describe(data) } = {}) {
  const skip = new Set(exclude);
  const usable = [...info.values()].filter(d => !skip.has(d.chest.id));
  const fits = (d, e) => d.free == null || d.free > 0 || (d.partial.get(e.fingerprint) || 0) > 0;
  // Where categories share a chest, each keeps to its planned number of slots.
  const quotaOk = (d, cat, e) => { const q = d.quota.get(cat); return q == null || (d.cats.get(cat) || 0) < q || (d.partial.get(e.fingerprint) || 0) > 0; };
  // Sorting existing chests can swap out misplaced items at a full chest.
  const roomFor = (d, e, cat) => quotaOk(d, cat, e) && (fits(d, e) || (consolidateFrom?.swap && d.misplaced > 0));
  const homes = homeMap(data);
  const homeOf = cat => { const id = homes.get(cat); return id != null && info.has(id) ? id : null; };
  const reservedBy = new Map();   // empty chest id -> category, from homes and this plan
  for (const [cat, id] of homes) if (info.get(id)?.empty) reservedBy.set(id, cat);
  for (const [id, cat] of claimed || []) if (info.get(id)?.empty && !reservedBy.has(id)) reservedBy.set(id, cat);
  const result = new Map();
  // Biggest loads pick their empty chest first.
  for (const e of [...entries].filter(e => e.count > 0).sort((a, b) => b.count - a.count)) {
    const cat = category(e.name);
    // 1.28.4: no shulker boxes for chests in an area where the server takes no more of them.
    const noBox = boxFull && areas().isBox(e.name);
    const ok = d => !excluded.has(`${e.fingerprint}|${d.chest.id}`) && !(noBox && boxFull(d.chest));
    const home = homeOf(cat);
    const near = (a, b) => dist(a.chest, position) - dist(b.chest, position);
    let owned = usable.filter(d => ok(d) && d.owns.has(cat) && roomFor(d, e, cat))
      .sort((a, b) => (b.chest.id === home) - (a.chest.id === home) || (b.types.get(e.name) || 0) - (a.types.get(e.name) || 0) || nameMatch(e.name, b) - nameMatch(e.name, a) || (b.cats.get(cat) || 0) - (a.cats.get(cat) || 0) || near(a, b));
    if (consolidateFrom) owned = owned.filter(d => consolidateFrom.accepts(e, d));
    const anchor = owned[0]?.chest || (home != null ? info.get(home).chest : null) || position;
    const empties = usable.filter(d => ok(d) && d.empty && !d.owns.size)
      .sort((a, b) => ((b.slots || 27) - (a.slots || 27)) || dist(a.chest, anchor) - dist(b.chest, anchor));
    const mine = empties.filter(d => reservedBy.get(d.chest.id) === cat);
    const free = empties.filter(d => !reservedBy.has(d.chest.id));
    const claimed = mine[0] || free[0];
    if (claimed && !owned.length) reservedBy.set(claimed.chest.id, cat);
    const emptyList = [...mine, ...free].map(d => d.chest);
    let list;
    if (consolidateFrom) list = [...owned.map(d => d.chest), ...(consolidateFrom.allowEmpty(e) ? emptyList : [])];
    else {
      const unknown = usable.filter(d => ok(d) && !d.scanned).sort(near).map(d => d.chest);
      const minority = usable.filter(d => ok(d) && d.scanned && !d.owns.has(cat) && d.cats.has(cat) && fits(d, e)).sort(near).map(d => d.chest);
      const mixed = usable.filter(d => ok(d) && d.scanned && !d.empty && !d.cats.has(cat) && fits(d, e)).sort(near).map(d => d.chest);
      const otherEmpty = empties.filter(d => reservedBy.has(d.chest.id) && reservedBy.get(d.chest.id) !== cat).map(d => d.chest);
      list = [...owned.map(d => d.chest), ...emptyList, ...unknown, ...minority, ...mixed, ...otherEmpty];
    }
    result.set(e.fingerprint, [...new Map(list.map(c => [c.id, c])).values()]);
  }
  return result;
}

// 1.28.4: fewer stops. Each item used to go only to its own first choice, so a trip with ten kinds
// of items could mean ten chests, many of them for a handful of items. An item may also go into
// another chest of its group that already holds that same item and has room for all of it, so
// nothing gets spread over more chests than before. The stops are picked so that the fewest chests
// get opened: again and again the one that takes the most of what is left (the nearest if equal).
function fewerStops(entries, plans, info, firstChoice) {
  const stops = new Map();
  const add = (chest, f) => { const s = stops.get(chest.id) || stops.set(chest.id, { chest, set: new Set() }).get(chest.id); s.set.add(f); };
  for (const s of firstChoice.values()) for (const f of s.fingerprints) add(s.chest, f);
  for (const e of entries) {
    const cat = category(e.name);
    for (const c of plans.get(e.fingerprint) || []) {
      const d = info.get(c.id);
      if (!d || !d.owns.has(cat)) break;   // the group's own chests come first in the plan
      if (!d.types.has(e.name) || d.quota.get(cat) != null) continue;
      if ((d.free || 0) * STACK + (d.partial.get(e.fingerprint) || 0) >= e.count) add(c, e.fingerprint);
    }
  }
  const left = new Set([...stops.values()].flatMap(s => [...s.set])), out = [];
  while (left.size) {
    let best = null, most = 0;
    for (const s of stops.values()) { let n = 0; for (const f of s.set) if (left.has(f)) n++; if (n > most || (n === most && n && firstChoice.has(s.chest.id) && !firstChoice.has(best.chest.id))) { best = s; most = n; } }
    if (!best) break;
    const fingerprints = [...best.set].filter(f => left.has(f));
    for (const f of fingerprints) left.delete(f);
    out.push({ chest: best.chest, fingerprints });
  }
  return out;
}

// Step-by-step routing for one unload: which chest to open next, and which carried
// items to put in it. Call done(step, entries) after each visit.
// claimed() -> Map(empty chest id -> group) other storage bots are filling; claim(chestId, group)
// is called when this route picks an empty chest (storage 1.24.0).
function router({ exclude = [], consolidateFrom = null, load = defaultLoad, claimed = null, claim = null } = {}) {
  const excluded = new Set();
  const read = () => {
    try { return load(); }
    catch {   // no index available: every chest is "not looked inside yet"
      const chests = require("./chest-registry").list().filter(c => c.enabled && c.role === "storage").map(c => ({ ...c, last_scanned_at: null }));
      return { chests, rows: [], homes: new Map() };
    }
  };
  function next(entries, position) {
    const live = entries.filter(e => e.count > 0);
    if (!live.length) return null;
    const data = read();
    const info = describe(data);
    const plans = plan(live, data, { position, exclude, excluded, consolidateFrom, claimed: claimed ? claimed() : null, boxFull: areas().checker(data), info });
    const firstChoice = new Map();
    for (const e of live) { const c = plans.get(e.fingerprint)?.[0]; if (c) (firstChoice.get(c.id) || firstChoice.set(c.id, { chest: c, fingerprints: [] }).get(c.id)).fingerprints.push(e.fingerprint); }
    if (!firstChoice.size) return null;
    const stops = consolidateFrom ? [...firstChoice.values()] : fewerStops(live, plans, info, firstChoice);
    const step = stops.sort((a, b) => dist(a.chest, position) - dist(b.chest, position))[0];
    if (claim && step) {
      const used = data.rows.some(r => r.chest_id === step.chest.id), labeled = data.layout?.has(step.chest.id);
      const first = live.find(e => e.fingerprint === step.fingerprints[0]);
      if (!used && !labeled && step.chest.last_scanned_at && first) claim(step.chest.id, category(first.name));
    }
    return step;
  }
  // Whatever wasn't stored at that chest won't be tried there again.
  function done(step, entries) {
    for (const f of step.fingerprints) { const e = entries.find(x => x.fingerprint === f); if (e && e.count > 0) excluded.add(`${f}|${step.chest.id}`); }
  }
  function unreachable(chestId, entries) { for (const e of entries) excluded.add(`${e.fingerprint}|${chestId}`); }
  return { next, done, unreachable };
}

// Is there a Storage chest that can take another shulker box? (1.28.4: packing asks this first.)
function boxRoom(data = null) {
  data = data || defaultLoad();
  const full = areas().checker(data);
  return [...describe(data).values()].some(d => d.scanned && (d.free == null || d.free > 0) && !(full && full(d.chest)));
}

// Remember the chest an item's category was put in, if the category has no home yet.
function rememberHome(itemName, chestId) {
  const key = HOME(category(itemName));
  try {
    const db = require("../host/database");
    db.prepare(`INSERT INTO item_homes(item_name, chest_id) VALUES(?, ?)
      ON CONFLICT(item_name) DO UPDATE SET chest_id=excluded.chest_id
      WHERE item_homes.chest_id NOT IN (SELECT id FROM chests WHERE role='storage' AND enabled=1)`).run(key, chestId);
  } catch {}
}

// After the sorting options change, give every labeled chest the group that now fills
// most of it, and free labeled chests that are empty. Items that no longer fit their
// chest's label show as unsorted, and the next Sort moves them.
function relabelAll(data = defaultLoad()) {
  const layout = data.layout || new Map(); if (!layout.size) return { relabeled: 0, freed: 0 };
  const info = describe({ ...data, layout: null });
  let relabeled = 0, freed = 0;
  for (const [id, groups] of [...layout]) {
    const d = info.get(id);
    if (!d) continue;
    if (d.empty) { layout.delete(id); freed++; continue; }
    if (!d.owner) continue;
    if (groups.size !== 1 || !groups.has(d.owner)) relabeled++;
    layout.set(id, new Map([[d.owner, null]]));
  }
  // Groups that now span more chests than they need (an option was turned off): keep the
  // fullest chests that can hold the group, and unlabel the rest so the next Sort merges them.
  const byGroup = new Map();
  for (const [id, groups] of layout) { if (groups.size !== 1) continue; const g = [...groups.keys()][0]; const d = info.get(id); if (d) (byGroup.get(g) || byGroup.set(g, []).get(g)).push(d); }
  for (const list of byGroup.values()) {
    if (list.length < 2) continue;
    const need = list.reduce((n, d) => n + d.used, 0);
    list.sort((a, b) => b.used - a.used || (b.slots || 27) - (a.slots || 27) || a.chest.id - b.chest.id);
    let room = 0;
    for (const d of list) { if (room >= need) { layout.delete(d.chest.id); relabeled++; } else room += d.slots || 27; }
  }
  saveLayout(layout);
  return { relabeled, freed };
}
// Optimise storage: give the chests nearest the Drop-Off chests to the groups, biggest
// group first, so everything ends up close to where items come in. Every group gets enough
// whole chests for its stacks plus 10% room to grow. Chests further out lose their labels;
// the next Sort storage chests moves the items to match (far chests end up empty).
function optimiseLayout(anchors, data = defaultLoad()) {
  if (!anchors?.length) return { ok: false, message: "Set at least one Drop-Off chest first: chests are ordered by distance to it" };
  const info = describe({ ...data, layout: null });
  const unscanned = [...info.values()].filter(d => !d.scanned).length;
  if (unscanned) return { ok: false, message: `${unscanned} Storage chest(s) haven't been looked inside yet. Scan them first (Chest Manager) so nothing is missed` };
  const need = new Map();
  for (const d of info.values()) for (const [g, n] of d.cats) need.set(g, (need.get(g) || 0) + n);
  const near = c => Math.min(...anchors.map(a => dist(c, a)));
  const chests = [...info.values()].sort((a, b) => near(a.chest) - near(b.chest) || a.chest.id - b.chest.id);
  const groups = [...need].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const layout = new Map(); let i = 0;
  for (const [g, n] of groups) {
    const want = n + Math.ceil(n * 0.1); let room = 0;
    while (room < want && i < chests.length) { const d = chests[i++]; layout.set(d.chest.id, new Map([[g, null]])); room += d.slots || 27; }
    if (room < want) return { ok: false, message: `Not enough Storage chests: ${g} needs ${want} slots but only ${room} are left. Add chests and try again` };
  }
  let changed = 0;
  for (const d of info.values()) { const g = layout.get(d.chest.id); const now = d.owner; if (!d.empty && (!g || !g.has(now))) changed++; }
  return { ok: true, layout, used: layout.size, free: chests.length - layout.size, changed, groups: groups.length };
}
module.exports = { boxRoom, fewerStops, optimiseLayout, relabelAll, plan, router, describe, rememberHome, defaultLoad, homeMap, computeLayout, loadLayout, saveLayout, labelChest, unlabel, nameMatch, words };
