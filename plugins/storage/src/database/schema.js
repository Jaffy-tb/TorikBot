// Storage plugin schema. Core has already created tasks, settings and logs.
// Runs on every start; every step is idempotent (same SQL as rc.18).
function migrate(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS chests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  x INTEGER NOT NULL, y INTEGER NOT NULL, z INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'storage',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_scanned_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(x,y,z)
);
CREATE TABLE IF NOT EXISTS chest_contents (
  chest_id INTEGER NOT NULL REFERENCES chests(id) ON DELETE CASCADE,
  slot INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  item_name TEXT NOT NULL,
  display_name TEXT,
  item_json TEXT NOT NULL,
  count INTEGER NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY(chest_id, slot)
);
CREATE INDEX IF NOT EXISTS idx_contents_fingerprint ON chest_contents(fingerprint);
CREATE TABLE IF NOT EXISTS item_homes (
  item_name TEXT PRIMARY KEY,
  chest_id INTEGER NOT NULL REFERENCES chests(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Storage 1.22.0: what compacted shulker boxes hold (boxes with one kind of item only).
-- (chest_id, slot) is the box's row in chest_contents; inner_slot the slot inside the box.
CREATE TABLE IF NOT EXISTS shulker_contents (
  chest_id INTEGER NOT NULL REFERENCES chests(id) ON DELETE CASCADE,
  slot INTEGER NOT NULL,
  inner_slot INTEGER NOT NULL,
  box_fingerprint TEXT NOT NULL,
  group_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  item_name TEXT NOT NULL,
  display_name TEXT,
  item_json TEXT NOT NULL,
  count INTEGER NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY(chest_id, slot, inner_slot)
);
CREATE INDEX IF NOT EXISTS idx_shulker_fingerprint ON shulker_contents(fingerprint);
-- 1.23.2: other plugins look items up by name (crafting, kits, smelting...). Without these
-- every lookup read the whole index on the main thread.
CREATE INDEX IF NOT EXISTS idx_contents_item_name ON chest_contents(item_name);
CREATE INDEX IF NOT EXISTS idx_shulker_item_name ON shulker_contents(item_name);
CREATE TABLE IF NOT EXISTS item_preferences (
  fingerprint TEXT PRIMARY KEY,
  preferred_chest_id INTEGER REFERENCES chests(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

  // In-place migration: preserve inventory, coordinates and existing assigned roles.
  db.transaction(() => {
    const columns = new Set(db.prepare("PRAGMA table_info(chests)").all().map(c => c.name));
    if (!columns.has("detected_name")) db.exec("ALTER TABLE chests ADD COLUMN detected_name TEXT");
    // Container size seen on the last open: 27 single chest/barrel/shulker, 54 double chest.
    if (!columns.has("slot_count")) db.exec("ALTER TABLE chests ADD COLUMN slot_count INTEGER");
    // Block type (chest, trapped_chest, barrel, red_shulker_box...), learned when found or opened.
    if (!columns.has("block_type")) db.exec("ALTER TABLE chests ADD COLUMN block_type TEXT");
    if (!columns.has("role_manual")) {
      db.exec("ALTER TABLE chests ADD COLUMN role_manual INTEGER NOT NULL DEFAULT 1");
      // Legacy automatically discovered general-storage rows can learn a named role.
      db.exec("UPDATE chests SET role_manual=0 WHERE role='storage' AND name LIKE 'Auto %'");
    }
  })();
  // Retain historical snapshots but never offer old fingerprints for retrieval.
  db.transaction(() => {
    if (!db.prepare("SELECT value FROM settings WHERE key='item_identity_version'").get()) {
      db.exec("UPDATE chests SET last_scanned_at=NULL WHERE last_scanned_at IS NOT NULL");
      db.exec("UPDATE tasks SET status='failed',error='Item identity upgraded; rescan and submit a new request',completed_at=CURRENT_TIMESTAMP WHERE status='queued' AND type='deliver'");
      db.prepare("INSERT INTO settings(key,value) VALUES('item_identity_version','2')").run();
    }
  })();
}
module.exports = { migrate };
