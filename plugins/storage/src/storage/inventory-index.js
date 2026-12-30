const {storageMinY} = require("../config/settings");
const db = require("../host/database");
const { describeItem } = require("./item-identity");
const { iconUrl } = require("./item-icons");

const SB = () => require("./shulker-boxes");
const registryOf = () => require("../host/connection").getBot()?.registry;
// Index rows for what a compacted shulker box holds (see shulker-boxes.js). Mixed boxes get none.
function insertBoxRows(chestId, slot, boxFingerprint, item, registry, now) {
  const g = SB().boxGroup(item, registry); if (!g) return 0;
  const insert = db.prepare(`INSERT OR REPLACE INTO shulker_contents
    (chest_id,slot,inner_slot,box_fingerprint,group_key,fingerprint,item_name,display_name,item_json,count,observed_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  for (const x of g.inner) insert.run(chestId, slot, x.slot, boxFingerprint, g.key, x.desc.fingerprint, x.desc.name, x.desc.displayName, JSON.stringify(x.desc), x.desc.count, now);
  return g.inner.length;
}
function replaceChestContents(chestId, items) {
  changed(chestId);
  const now = new Date().toISOString();
  const registry = registryOf();
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM chest_contents WHERE chest_id=?").run(chestId);
    db.prepare("DELETE FROM shulker_contents WHERE chest_id=?").run(chestId);
    const insert = db.prepare(`INSERT INTO chest_contents
      (chest_id,slot,fingerprint,item_name,display_name,item_json,count,observed_at)
      VALUES(?,?,?,?,?,?,?,?)`);
    for (const item of items) {
      if (!item || !item.name || !item.count) continue;
      const d = describeItem(item, registry);
      variants.delete(d.fingerprint);
      insert.run(chestId, item.slot, d.fingerprint, d.name, d.displayName, JSON.stringify(d), d.count, now);
      if (SB().isShulker(item)) try { insertBoxRows(chestId, item.slot, d.fingerprint, item, registry, now); } catch {}
    }
  });
  tx();
}
// The same rows without writing them, for a bot in another thread (plugin/from-afar.js): { rows, boxes }.
function describeRows(items, registry) {
  const now = new Date().toISOString(), rows = [], boxes = [];
  for (const item of items) {
    const d = describeItem(item, registry), at = { slot: item.slot, observed_at: now };
    rows.push({ ...at, fingerprint: d.fingerprint, item_name: d.name, display_name: d.displayName, item_json: JSON.stringify(d), count: d.count });
    let g = null; if (SB().isShulker(item)) try { g = SB().boxGroup(item, registry); } catch {}
    for (const x of g?.inner || []) boxes.push({ ...at, inner_slot: x.slot, box_fingerprint: d.fingerprint, group_key: g.key, fingerprint: x.desc.fingerprint, item_name: x.desc.name, display_name: x.desc.displayName, item_json: JSON.stringify(x.desc), count: x.desc.count });
  }
  return { rows, boxes };
}
// Rows that are described already (storage 1.28.0): written as they are.
function writeRows(chestId, rows, boxes = []) {
  db.transaction(() => {
    db.prepare("DELETE FROM chest_contents WHERE chest_id=?").run(chestId);
    db.prepare("DELETE FROM shulker_contents WHERE chest_id=?").run(chestId);
    const loose = db.prepare("INSERT INTO chest_contents(chest_id,slot,fingerprint,item_name,display_name,item_json,count,observed_at) VALUES(?,?,?,?,?,?,?,?)");
    for (const r of rows) loose.run(chestId, r.slot, r.fingerprint, r.item_name, r.display_name ?? null, r.item_json, r.count, r.observed_at);
    const boxed = db.prepare("INSERT INTO shulker_contents(chest_id,slot,inner_slot,box_fingerprint,group_key,fingerprint,item_name,display_name,item_json,count,observed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    for (const r of boxes) boxed.run(chestId, r.slot, r.inner_slot, r.box_fingerprint, r.group_key, r.fingerprint, r.item_name, r.display_name ?? null, r.item_json, r.count, r.observed_at);
  })();
  changed(chestId);
}
// Fill shulker_contents for boxes indexed before 1.22.0 (from their saved item data), once
// per start when the storage bot connects. The next open of each chest rewrites them exactly.
function rebuildShulkerIndex(registry = registryOf()) {
  changed();
  if (!registry) return 0;
  let n = 0;
  const rows = db.prepare("SELECT chest_id,slot,fingerprint,item_json,observed_at FROM chest_contents WHERE item_name LIKE '%shulker_box'").all();
  db.transaction(() => {
    for (const r of rows) {
      if (db.prepare("SELECT 1 FROM shulker_contents WHERE chest_id=? AND slot=?").get(r.chest_id, r.slot)) continue;
      let d = null; try { d = JSON.parse(r.item_json); } catch {}
      if (d) try { n += insertBoxRows(r.chest_id, r.slot, r.fingerprint, { name: d.name, components: d.components }, registry, r.observed_at) ? 1 : 0; } catch {}
    }
  })();
  return n;
}
// ---- Stock in memory (1.26.7) ----
// Item search and the dashboard totals used to read and JSON-search every row of the index, about
// a second on a storage, with every bot waiting meanwhile. Each chest's counts are now kept per
// item and read again only after that chest changes. Which chests count is still asked every time.
//
// Incoming stock is visible before sorting, but only stored stock is requestable.
// A verified batch journal counts cargo once while it is between chest snapshots.
// Items inside compacted shulker boxes count too; the box itself is then not listed
// (its contents are). Mixed boxes (kits) are listed as the box.
let stockByChest = null; // chest id -> Map(fingerprint -> {loose, boxed, at})
const variants = new Map(); // fingerprint -> what search and the item list need of its item_json
const ROWS = where => [
  `SELECT cc.chest_id,cc.fingerprint,cc.count,cc.observed_at,0 AS boxed FROM chest_contents cc
   WHERE NOT EXISTS (SELECT 1 FROM shulker_contents b WHERE b.chest_id=cc.chest_id AND b.slot=cc.slot)${where && ` AND cc.${where}`}`,
  `SELECT chest_id,fingerprint,count,observed_at,1 AS boxed FROM shulker_contents${where && ` WHERE ${where}`}`
];
function addRows(rows) {
  for (const r of rows) {
    let items = stockByChest.get(r.chest_id); if (!items) stockByChest.set(r.chest_id, items = new Map());
    let e = items.get(r.fingerprint); if (!e) items.set(r.fingerprint, e = { loose: 0, boxed: 0, at: "" });
    if (r.boxed) e.boxed += r.count; else e.loose += r.count;
    if (r.observed_at > e.at) e.at = r.observed_at;
  }
}
function chestStock(id) {
  if (!stockByChest) { stockByChest = new Map(); for (const sql of ROWS("")) addRows(db.prepare(sql).iterate()); }
  if (!stockByChest.has(id)) { stockByChest.set(id, new Map()); for (const sql of ROWS("chest_id=?")) addRows(db.prepare(sql).all(id)); }
  return stockByChest.get(id);
}
// Cargo of verified sorting batches: between chests right now.
function transitCargo() {
  const out = [];
  for (const { value } of db.prepare("SELECT value FROM settings WHERE key='transfer_hold' OR key LIKE 'transfer_hold:%'").all()) {
    let j; try { j = JSON.parse(value); } catch { continue; }
    if (j?.kind === "sort_batch" && j.phase === "verified" && Array.isArray(j.cargo)) out.push(...j.cargo.filter(x => x?.count > 0));
  }
  return out;
}
// Everything the index holds now: Map(fingerprint -> row of counts).
function currentStock() {
  const stock = new Map(), scanned = new Set();
  const row = fingerprint => { let r = stock.get(fingerprint); if (!r) stock.set(fingerprint, r = { fingerprint, total: 0, stored: 0, pending: 0, in_transit: 0, in_shulkers: 0, chest_count: 0, observed_at: "", cargo: null }); return r; };
  for (const c of db.prepare(`SELECT id,role FROM chests WHERE role IN ('storage','dropoff') AND enabled=1 AND y >= ${storageMinY} AND last_scanned_at IS NOT NULL`).all()) {
    for (const [fingerprint, e] of chestStock(c.id)) {
      const r = row(fingerprint), n = e.loose + e.boxed;
      r.total += n; r.chest_count++;
      if (c.role === "storage") { r.stored += n; r.in_shulkers += e.boxed; } else r.pending += n;
      if (e.at > r.observed_at) r.observed_at = e.at;
      scanned.add(c.id);
    }
  }
  const now = new Date().toISOString();
  for (const x of transitCargo()) { const r = row(x.fingerprint), n = Math.trunc(Number(x.count)); r.total += n; r.in_transit += n; r.cargo = x; if (!r.observed_at) r.observed_at = now; }
  return { stock, scannedChests: scanned.size };
}
function variantOf(row) {
  let v = variants.get(row.fingerprint); if (v) return v;
  const found = db.prepare("SELECT item_name,display_name,item_json FROM chest_contents WHERE fingerprint=? LIMIT 1").get(row.fingerprint)
    || db.prepare("SELECT item_name,display_name,item_json FROM shulker_contents WHERE fingerprint=? LIMIT 1").get(row.fingerprint);
  let d = row.cargo || {}; if (found) try { d = JSON.parse(found.item_json); } catch {}
  const name = found?.item_name ?? d.name, displayName = found ? found.display_name : d.displayName;
  const enchants = d.enchants || [], lore = d.lore || [];
  v = {
    item_name: name, display_name: displayName, enchants, enchanted: !!d.enchanted, damage: d.damage, maxDurability: d.maxDurability, lore, customName: d.customName,
    look: require("./pack-icons").lookOf(d),
    // Only what stackSize() reads.
    size: { name, stackSize: d.stackSize, components: (Array.isArray(d.components) ? d.components : []).filter(c => /(^|:)max_stack_size$/.test(String(c?.type))) },
    text: [name, displayName, JSON.stringify(enchants), ...enchants.map(e => `${String(e.name).replace(/_/g, " ")} ${e.level}`), JSON.stringify(lore)].join("\n").toLowerCase(),
    order: String(displayName ?? "").toLowerCase()
  };
  if (variants.size > 30000) variants.clear();
  variants.set(row.fingerprint, v);
  return v;
}
// Every word must be in the name, id, enchantments ("sharpness 5") or lore.
function search(q = "", page = 1, pageSize = 250) {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  const found = [];
  for (const row of currentStock().stock.values()) { const v = variantOf(row); if (words.every(w => v.text.includes(w))) found.push([row, v]); }
  const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  found.sort(([a, v], [b, w]) => cmp(v.order, w.order) || cmp(a.fingerprint, b.fingerprint));
  const total = found.length;
  pageSize = Math.max(1, Math.min(250, Math.floor(Number(pageSize) || 250)));
  const pages = Math.max(1, Math.ceil(total / pageSize)); page = Math.max(1, Math.min(pages, Math.floor(Number(page) || 1)));
  const registry = registryOf(), { stackSize } = require("./stack-size");
  const items = found.slice((page - 1) * pageSize, page * pageSize).map(([{ cargo, ...row }, { look, size, text, order, ...v }]) =>
    ({ ...row, ...v, stack_size: stackSize(size, registry), icon: iconUrl(v.item_name, row.fingerprint, look) }));
  return { items, total, page, pages, pageSize };
}
// Storage containers of a kind turned off on the Organize page are not used for deliveries.
const offIds=()=>new Set(require('./chest-registry').list().filter(c=>c.kindDisabled).map(c=>c.id));
function locations(fingerprint) {
  const off=offIds();
  return db.prepare(`SELECT c.id AS chest_id,COALESCE(c.detected_name,c.name) AS name,c.x,c.y,c.z,cc.slot,cc.count,cc.item_json
    FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id
    WHERE cc.fingerprint=? AND c.role='storage' AND c.enabled=1 AND c.y >= ${storageMinY} AND c.last_scanned_at IS NOT NULL ORDER BY c.name,cc.slot`).all(fingerprint)
    .filter(r=>!off.has(r.chest_id));
}
// The dashboard header shows these on every status push: kept 5 s, or until the index changes.
let totalsCache = null, totalsAt = 0;

// ---- Parsed index snapshot (1.24.1) ----
// The owner 2026-12-16: the Trash & compacting page and the idle upkeep check read and JSON-parsed
// every row of both index tables several times per refresh, freezing TorikBot for seconds at a
// time (bots were dropped). The parsed rows are now kept until the index is rewritten.
// Rows share one parsed object per distinct item_json: treat r.d as read-only.
// 1.26.10 (2026-12-26): any chest change threw the whole snapshot away, so the next look read
// and parsed both tables again (about 16k rows here, 0.1 s with every bot waiting), after every
// sort. Now only the chests that changed are read again. Their new rows go to the end, which is
// where SQLite puts rewritten rows, so the order is the same as a full read. Parsed item data is
// kept across rebuilds (one object per distinct item_json, still read-only).
let snap = null, gen = 0, snapFull = true;
const snapDirty = new Set(), snapParsed = new Map();
// chestId: the only chest whose rows changed. Without it, every chest is read again.
function changed(chestId) {
  gen++; totalsCache = null;
  if (chestId == null) { stockByChest = null; snapFull = true; }
  else { stockByChest?.delete(Number(chestId)); snapDirty.add(Number(chestId)); }
}
const parseJson = j => {
  let d = snapParsed.get(j);
  if (d === undefined) { try { d = JSON.parse(j); } catch { d = null; } if (snapParsed.size >= 20000) snapParsed.clear(); snapParsed.set(j, d); }
  return d;
};
// Index rows of these chests (all chests when ids is null), in table order.
function readRows(ids) {
  const where = ids ? ` WHERE chest_id IN (${ids.map(() => '?').join(',')})` : '', args = ids || [];
  const boxed = db.prepare(`SELECT chest_id,slot,count,item_json,box_fingerprint,group_key FROM shulker_contents${where} ORDER BY rowid`).all(...args)
    .map(r => ({ chest_id: r.chest_id, slot: r.slot, count: r.count, d: parseJson(r.item_json), boxFingerprint: r.box_fingerprint, groupKey: r.group_key }));
  const boxSlots = new Set(boxed.map(r => r.chest_id * 100 + r.slot));
  const loose = [], all = [];
  for (const r of db.prepare(`SELECT chest_id,slot,count,item_name,fingerprint,item_json FROM chest_contents${where} ORDER BY rowid`).all(...args)) {
    const row = { chest_id: r.chest_id, slot: r.slot, count: r.count, name: r.item_name, fingerprint: r.fingerprint, d: parseJson(r.item_json) };
    all.push(row);
    if (!boxSlots.has(r.chest_id * 100 + r.slot)) loose.push(row);
  }
  return { loose, boxed, all };
}
function snapshot() {
  if (snap && !snapFull && !snapDirty.size) return snap;
  if (!snap || snapFull || snapDirty.size > 200) { snapFull = false; snapDirty.clear(); snap = { gen, ...readRows(null) }; return snap; }
  const ids = [...snapDirty]; snapDirty.clear();
  const fresh = readRows(ids), gone = new Set(ids), keep = r => !gone.has(r.chest_id);
  snap = { gen, loose: snap.loose.filter(keep).concat(fresh.loose), boxed: snap.boxed.filter(keep).concat(fresh.boxed), all: snap.all.filter(keep).concat(fresh.all) };
  return snap;
}
const generation = () => gen;
function totals() {
 if (totalsCache && Date.now() - totalsAt < 5000) return totalsCache;
 totalsCache = totalsNow(); totalsAt = Date.now();
 return totalsCache;
}
function totalsNow() {
  const { stock, scannedChests } = currentStock();
  const t = { unique_items: stock.size, total_items: 0, pending_items: 0, transit_items: 0, scanned_chests: scannedChests };
  for (const r of stock.values()) { t.total_items += r.total; t.pending_items += r.pending; t.transit_items += r.in_transit; }
  return t;
}
// Compacted shulker boxes in Storage chests that hold this item:
// [{chest_id,name,x,y,z,slot,box_fingerprint,group_key,count (of this item),total (all inside),stacks,pure}]
// pure = everything inside is this exact item (the box can be delivered as it is).
function boxes(fingerprint) {
  const off = offIds();
  return db.prepare(`SELECT c.id AS chest_id,COALESCE(c.detected_name,c.name) AS name,c.x,c.y,c.z,sc.slot,sc.box_fingerprint,sc.group_key,
      SUM(CASE WHEN sc.fingerprint=? THEN sc.count ELSE 0 END) AS count,SUM(sc.count) AS total,COUNT(*) AS stacks,
      SUM(CASE WHEN sc.fingerprint<>? THEN 1 ELSE 0 END)=0 AS pure
    FROM shulker_contents sc JOIN chests c ON c.id=sc.chest_id
    WHERE c.role='storage' AND c.enabled=1 AND c.y >= ${storageMinY} AND c.last_scanned_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM shulker_contents x WHERE x.chest_id=sc.chest_id AND x.slot=sc.slot AND x.fingerprint=?)
    GROUP BY sc.chest_id,sc.slot ORDER BY pure DESC,total DESC`).all(fingerprint, fingerprint, fingerprint)
    .filter(r => !off.has(r.chest_id)).map(r => ({ ...r, pure: !!r.pure }));
}
// Every compacted box in Storage chests (Trash & compacting page).
function allBoxes() {
  const off = offIds();
  return db.prepare(`SELECT c.id AS chest_id,COALESCE(c.detected_name,c.name) AS name,c.x,c.y,c.z,sc.slot,sc.box_fingerprint,sc.group_key,
      MIN(sc.item_json) AS item_json,SUM(sc.count) AS total,COUNT(*) AS stacks,cc.item_name AS box_name
    FROM shulker_contents sc JOIN chests c ON c.id=sc.chest_id LEFT JOIN chest_contents cc ON cc.chest_id=sc.chest_id AND cc.slot=sc.slot
    WHERE c.role='storage' AND c.enabled=1 AND c.y >= ${storageMinY} AND c.last_scanned_at IS NOT NULL
    GROUP BY sc.chest_id,sc.slot ORDER BY sc.group_key,c.id`).all().filter(r => !off.has(r.chest_id));
}
module.exports = { changed, snapshot, generation, replaceChestContents, writeRows, describeRows, rebuildShulkerIndex, search, locations, boxes, allBoxes, totals };