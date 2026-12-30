const db = require("../database/database");
const { EventEmitter } = require("events");
const secret = require("../system/secret-places");
const events = new EventEmitter();

// meta (optional): { plugin, bot } tags for the Errors page; not stored in the database.
// far: in a thread with a group of bots (threads/group.js) the main program saves and shows the line.
let far = null;
function log(level, message, details = null, meta = null) {
  // rc.157: errors of a bot the server has in its waiting world are shown, but not reported (waiting-world.js).
  if (level === "error" && require("../bot/waiting-world").about({ message, details, bot: meta?.bot })) meta = { ...meta, away: true };
  if (far) return far({ level, message, details, meta });
  message = secret.hide(message); details = secret.hideDetails(details);   // rc.125
  const serialized = details == null ? null : JSON.stringify(details);
  // rc.108: once the database has closed at exit (database.js), a late line goes to the console only.
  if (db.open) db.prepare("INSERT INTO logs(level,message,details) VALUES(?,?,?)").run(level, message, serialized);
  const entry = { level, message, details, created_at: new Date().toISOString() };
  if (meta) Object.defineProperty(entry, "meta", { value: meta, enumerable: false });
  events.emit("log", entry);
  console[level === "error" ? "error" : "log"](`[${level}] ${message}`, details || "");
}
module.exports = { log, events, sendTo: fn => { far = fn; } };
