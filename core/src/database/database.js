const Database = require("better-sqlite3");
const fs = require("fs");
const path = require("path");
const settings = require("../config/settings");

fs.mkdirSync(path.dirname(settings.dbPath), { recursive: true });
// The main database, or that of another storage (storages/index.js), with core's tables in it.
function open(file) {
const db = new Database(file);
// Bot logins and the server address are in here: only the account running TorikBot may read it.
for (const f of ["", "-wal", "-shm"]) { try { fs.chmodSync(file + f, 0o600); } catch {} }
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
// rc.64: WAL + NORMAL is crash-safe (only the last moments can be lost on a power cut) and
// stops every log line and task update from waiting for the disk on the main thread.
db.pragma("synchronous = NORMAL");
// Closing puts everything from storage.db-wal into storage.db, so after a stop the one file is
// complete and a copy of it is a full backup.
process.once("exit", () => { try { db.close(); } catch {} });

db.exec(`
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  payload TEXT NOT NULL,
  result TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TEXT,
  completed_at TEXT
);
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Core migration only. Plugins create and migrate their own tables in init(ctx).
db.transaction(() => {
  const columns = new Set(db.prepare("PRAGMA table_info(tasks)").all().map(c=>c.name));
  if (!columns.has('progress')) db.exec('ALTER TABLE tasks ADD COLUMN progress TEXT');
  // rc.65: bot_id = the bot that ran the task; pin = the only bot allowed to run it (null: any
  // bot the task type allows).
  if (!columns.has('bot_id')) db.exec('ALTER TABLE tasks ADD COLUMN bot_id INTEGER');
  if (!columns.has('pin')) db.exec('ALTER TABLE tasks ADD COLUMN pin INTEGER');
})();
// rc.64: the queue asks for queued/running tasks many times a second. Without this index
// every ask read the whole task history, which grew without limit.
db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, id)");
// rc.83: one prepared statement per SQL text, settings reads from memory (statement-cache.js).
require("./statement-cache").install(db);
return db;
}
const db = open(settings.dbPath);
Object.defineProperty(db, "openAnother", { value: open, configurable: true });
// rc.90: one setting per core speed-up to switch it off without a restart (utils/core-switches.js).
// The export comes first: a switch that is off at the start is logged at once, and the logger asks for
// this module. It got an empty one before, and then no log line was saved until the next restart.
module.exports = db;
{ const switches = require("../utils/core-switches"); switches.start({ read: switches.readerFor(db) }); }
