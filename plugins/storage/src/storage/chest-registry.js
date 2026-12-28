const holds=require('../storage/holds');
const settings = require("../config/settings");
const db = require("../host/database");
const { namedRole } = require("./chest-name");

// Container kinds that can be turned off for Storage (Organize page, settings key
// storage_container_types). All on by default. Other roles (Drop-Off, Bring-To...) are not affected.
const KINDS = { chest: "Chests", trapped_chest: "Trapped chests", barrel: "Barrels", shulker_box: "Shulker boxes (placed)" };
function kindOf(c) {
  const t = c.block_type || /^Auto ([a-z_]+) /.exec(c.name || "")?.[1] || null;
  if (!t) return null;
  return /shulker_box$/.test(t) ? "shulker_box" : KINDS[t] ? t : null;
}
let kindCache = null;
function containerTypes() {
  if (kindCache) return kindCache;
  let saved = {};
  try { saved = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='storage_container_types'").get()?.value || "{}"); } catch {}
  return (kindCache = Object.fromEntries(Object.keys(KINDS).map(k => [k, saved[k] !== false])));
}
function setContainerTypes(input = {}) {
  const next = { ...containerTypes() };
  for (const k of Object.keys(KINDS)) if (input[k] !== undefined) next[k] = !!input[k];
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_container_types',?)").run(JSON.stringify(next));
  kindCache = next; listCache.changes++; return next;
}
function kindOff(c) { const k = kindOf(c); return c.role === "storage" && !!k && containerTypes()[k] === false; }
// 1.26.14 (2026-12-27): list() read and sorted the whole chests table on every call (793 chests
// here, about 4 ms a time), and every storage lookup other plugins make (stock, sources) calls it:
// 2% of all CPU in the live profiles. The built list is now kept until the chests table changes.
// TEMP triggers on this connection call chestsChanged() for every insert, update and delete on
// chests, whoever runs it; PRAGMA data_version notices a write from another connection (the
// sqlite3 command line); setContainerTypes() counts as a change too. Every call checks that the
// triggers are still there (a dropped table takes them with it) and sets them up again if not.
// Inside a transaction the list is built fresh and not kept, so a write that is rolled back is
// never kept. Each caller gets its own array, but the chest objects in it are shared: read them,
// never change them (nothing in TorikBot does). Without db.function nothing is kept, as before.
const LIST_SQL = "SELECT * FROM chests ORDER BY role,COALESCE(detected_name,name)";
const TRIGGER_NAMES = ["insert", "update", "delete"].map(op => `torikbot_chests_${op}`);
const TRIGGERS_SQL = `SELECT COUNT(*) AS n FROM temp.sqlite_master WHERE type='trigger' AND name IN (${TRIGGER_NAMES.map(n => `'${n}'`).join(",")})`;
const listCache = { rows: null, at: -1, changes: 0, watch: null, retryAt: 0, dataVersion: null, hits: 0, builds: 0, fresh: 0 };
function chestsChanged() { listCache.changes++; return null; }
function watchChanges() {
  const c = listCache;
  if (c.watch === true) return true;
  if (c.watch === false && Date.now() < c.retryAt) return false;
  try {
    if (typeof db.function !== "function" || typeof db.exec !== "function") throw new Error("this database can't call back");
    db.function("torikbot_chests_changed", { deterministic: false }, chestsChanged);
    db.exec(["insert", "update", "delete"].map(op =>
      `CREATE TEMP TRIGGER IF NOT EXISTS torikbot_chests_${op} AFTER ${op.toUpperCase()} ON main.chests BEGIN SELECT torikbot_chests_changed(); END;`).join("\n"));
    c.watch = true;
  } catch { c.watch = false; c.retryAt = Date.now() + 30000; }
  c.rows = null;
  return c.watch;
}
// The triggers are all there, and no other connection has written since the last look.
function keptStillGood() {
  const c = listCache;
  try {
    if (db.prepare(TRIGGERS_SQL).get()?.n !== TRIGGER_NAMES.length) { c.watch = null; c.rows = null; return false; }
    const v = db.prepare("PRAGMA data_version").get()?.data_version ?? null;
    if (v !== c.dataVersion) { c.dataVersion = v; c.rows = null; }
    return true;
  } catch { c.rows = null; return false; }
}
function buildList() {
  return db.prepare(LIST_SQL).all().map(c => {
    const off = kindOff(c);
    return { ...c, kind: kindOf(c), kindDisabled: off, excluded: c.y < settings.storageMinY, enabled: c.y >= settings.storageMinY && !off ? c.enabled : 0 };
  });
}
function list() {
  const c = listCache;
  if (db.inTransaction === true || db.isTransaction === true || !watchChanges() || !keptStillGood()) { c.fresh++; return buildList(); }
  if (c.rows && c.at === c.changes) { c.hits++; return c.rows.slice(); }
  const at = c.changes, rows = buildList();
  c.builds++;
  if (at === c.changes) { c.rows = rows; c.at = at; }
  return rows.slice();
}
const listStats = () => ({ hits: listCache.hits, builds: listCache.builds, fresh: listCache.fresh, watching: listCache.watch === true, kept: listCache.rows ? listCache.rows.length : 0 });
function recordBlockType(id, type) {
  try { if (type) db.prepare("UPDATE chests SET block_type=? WHERE id=? AND (block_type IS NULL OR block_type<>?)").run(type, id, type); } catch {}
}
function add({ name, x, y, z, role = "storage" }) {
  if (y < settings.storageMinY) throw new Error(`Container must be at Y >= ${settings.storageMinY}`);
  const allowed = new Set(["storage", "dropoff", "bringto", "destination", "food", "ignore"]);
  if (!allowed.has(role)) throw new Error("Invalid chest role");
  const result = db.prepare(`INSERT INTO chests(name,x,y,z,role) VALUES(?,?,?,?,?)
    ON CONFLICT(x,y,z) DO UPDATE SET name=excluded.name, role=excluded.role, role_manual=1, enabled=1, last_scanned_at=CASE WHEN chests.role='ignore' THEN NULL ELSE chests.last_scanned_at END`).run(name, x, y, z, role);
  return db.prepare("SELECT * FROM chests WHERE x=? AND y=? AND z=?").get(x, y, z);
}
function addDiscovered({ name, x, y, z, halves = [] }) {
  if (y < settings.storageMinY) throw new Error(`Container must be at Y >= ${settings.storageMinY}`);
  // Already registered under the other half of the same double chest: keep that row.
  for (const h of halves) { const row = db.prepare("SELECT * FROM chests WHERE x=? AND y=? AND z=?").get(h.x, h.y, h.z); if (row) return row; }
  db.prepare(`INSERT OR IGNORE INTO chests(name,x,y,z,role,enabled,role_manual) VALUES(?,?,?,?, 'storage', 1,0)`).run(name, x, y, z);
  const t = /^Auto ([a-z_]+) /.exec(name)?.[1]; if (t) db.prepare("UPDATE chests SET block_type=? WHERE x=? AND y=? AND z=? AND block_type IS NULL").run(t, x, y, z);
  return db.prepare("SELECT * FROM chests WHERE x=? AND y=? AND z=?").get(x, y, z);
}
function updateRole(id, role) {
  const allowed = new Set(["storage", "dropoff", "bringto", "destination", "food", "ignore", "auto"]);
  if (!allowed.has(role)) throw new Error("Invalid chest role");
  const chest = db.prepare("SELECT * FROM chests WHERE id=?").get(id);
  if (!chest) throw new Error("Chest was not found");
  const automatic = role === "auto";
  db.prepare("UPDATE chests SET role=?,role_manual=?,last_scanned_at=CASE WHEN role='ignore' THEN NULL ELSE last_scanned_at END WHERE id=?")
    .run(automatic ? (namedRole(chest.detected_name) || "storage") : role, automatic ? 0 : 1, id);
  return db.prepare("SELECT * FROM chests WHERE id=?").get(id);
}
function recordDetectedName(id, detectedName) {
  const chest = db.prepare("SELECT * FROM chests WHERE id=?").get(id);
  if (!chest) throw new Error("Chest was not found");
  if (detectedName === undefined) return chest;
  // Only promote general storage to a special role automatically. Keep special
  // roles stable until explicitly changed, avoiding unintended transfer targets.
  const role = !chest.role_manual && chest.role === "storage" ? (namedRole(detectedName) || chest.role) : chest.role;
  db.prepare("UPDATE chests SET detected_name=?,role=? WHERE id=?").run(detectedName, role, id);
  return db.prepare("SELECT * FROM chests WHERE id=?").get(id);
}
function remove(id) {
  const gone = db.prepare("DELETE FROM chests WHERE id=?").run(id).changes > 0;
  // 1.26.10: its index rows went with it (ON DELETE CASCADE); tell the in-memory index too.
  if (gone) try { require("./inventory-index").changed(id); } catch {}
  return gone;
}
function updateScan(id, slotCount) {
  if (Number.isInteger(slotCount) && slotCount > 0) db.prepare("UPDATE chests SET last_scanned_at=CURRENT_TIMESTAMP, slot_count=? WHERE id=?").run(slotCount, id);
  else db.prepare("UPDATE chests SET last_scanned_at=CURRENT_TIMESTAMP WHERE id=?").run(id);
}

// A double chest is ONE container. If both halves were registered (an older scan, a
// chest added by hand, or a single chest later made double), keep one row and fold
// the others into it: their contents are dropped (the next open re-reads the real
// contents) and anything that pointed at them points at the kept row. Returns the
// number of rows removed. Never runs while a transfer is unresolved, because the
// recovery journal names chests by id.
function mergeInto(keepId, positions) {
  if (holds.any()) return 0;
  const keep = db.prepare("SELECT * FROM chests WHERE id=?").get(keepId);
  if (!keep) return 0;
  let removed = 0;
  db.transaction(() => {
    for (const p of positions) {
      const other = db.prepare("SELECT * FROM chests WHERE x=? AND y=? AND z=? AND id<>?").get(p.x, p.y, p.z, keepId);
      if (!other) continue;
      // A role someone chose by hand wins over one picked automatically.
      if (other.role_manual && !keep.role_manual) {
        db.prepare("UPDATE chests SET role=?, role_manual=1, name=? WHERE id=?").run(other.role, other.name, keepId);
        keep.role_manual = 1;
      }
      db.prepare("UPDATE item_homes SET chest_id=? WHERE chest_id=?").run(keepId, other.id);
      db.prepare("UPDATE item_preferences SET preferred_chest_id=? WHERE preferred_chest_id=?").run(keepId, other.id);
      db.prepare("DELETE FROM chest_contents WHERE chest_id=?").run(other.id);
      db.prepare("DELETE FROM shulker_contents WHERE chest_id=?").run(other.id);
      try { require("./inventory-index").changed(other.id); } catch {}
      db.prepare("DELETE FROM chests WHERE id=?").run(other.id);
      removed++;
    }
    if (removed) db.prepare("UPDATE chests SET last_scanned_at=NULL WHERE id=?").run(keepId);
  })();
  if (removed) require("../host/logger").log("info", `Double chest: merged ${removed} duplicate half into ${keep.detected_name || keep.name} (#${keepId})`);
  return removed;
}
// Moves a row to the double chest's canonical half, unless another row is already there.
function moveTo(id, p) {
  if (db.prepare("SELECT 1 FROM chests WHERE x=? AND y=? AND z=? AND id<>?").get(p.x, p.y, p.z, id)) return false;
  db.prepare("UPDATE chests SET x=?, y=?, z=? WHERE id=?").run(p.x, p.y, p.z, id);
  return true;
}
module.exports = { _listStats: listStats, KINDS, kindOf, containerTypes, setContainerTypes, recordBlockType, list, add, addDiscovered, updateRole, recordDetectedName, remove, updateScan, mergeInto, moveTo };