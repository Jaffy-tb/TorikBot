// Trusted players list and settings, in the shared TorikBot database.
const DEFAULTS = {
  // What the server says when someone sends /tpa. {player} marks the name.
  tpaMessages: ["{player} has requested to teleport to you", "{player} wants to teleport to you"],
  acceptCommand: "/tpaccept {player}",
  denyUntrusted: false,
  denyCommand: "/tpdeny {player}",
  alertUntrusted: true,
  alertCooldownSeconds: 120,
  autoTrustBots: true      // every TorikBot bot (now and future) is on the list, tagged "bot"
};
const NAME = /^[A-Za-z0-9_]{1,16}$/;

function create(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS trusted_players (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    note TEXT,
    added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  // is_bot = added automatically because it's one of TorikBot's own bots.
  if (!db.prepare("PRAGMA table_info(trusted_players)").all().some(c => c.name === "is_bot")) db.exec("ALTER TABLE trusted_players ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0");
  // Read again every 10 s: core puts names on the list too.
  let cache = null, readAt = 0;
  const load = () => { readAt = Date.now(); return (cache = new Set(db.prepare("SELECT name FROM trusted_players").all().map(r => r.name.toLowerCase()))); };
  load();
  function list() { return db.prepare("SELECT name, note, added_at, is_bot FROM trusted_players ORDER BY is_bot DESC, name COLLATE NOCASE").all().map(r => ({ ...r, bot: !!r.is_bot })); }
  // Put these bot usernames on the list, tagged as bots. Names that aren't valid Minecraft
  // usernames (e.g. a Microsoft email before its first login) are skipped.
  function addBots(names) {
    if (!config().autoTrustBots) return 0;
    let n = 0;
    const up = db.prepare("INSERT INTO trusted_players(name, note, is_bot) VALUES(?, 'TorikBot bot', 1) ON CONFLICT(name) DO UPDATE SET is_bot=1");
    const seen = new Set();
    for (const name of names.map(x => String(x ?? "").trim()).filter(x => NAME.test(x))) {
      if (seen.has(name.toLowerCase())) continue; seen.add(name.toLowerCase()); if (!cache.has(name.toLowerCase()) || !db.prepare("SELECT is_bot FROM trusted_players WHERE name=?").get(name)?.is_bot) { up.run(name); n++; } }
    if (n) load();
    return n;
  }
  function isTrusted(name) { if (Math.abs(Date.now() - readAt) > 10000) load(); return !!name && cache.has(String(name).toLowerCase()); }
  function add(name, note) {
    name = String(name ?? "").trim();
    if (!NAME.test(name)) throw new Error("Enter a Minecraft username: 1 to 16 letters, numbers or underscores.");
    db.prepare("INSERT INTO trusted_players(name, note) VALUES(?, ?) ON CONFLICT(name) DO UPDATE SET note=excluded.note").run(name, note ? String(note).slice(0, 100) : null);
    load(); return list();
  }
  function remove(name) { db.prepare("DELETE FROM trusted_players WHERE name=?").run(String(name)); load(); return list(); }

  function config() {
    try { return { ...DEFAULTS, ...JSON.parse(db.prepare("SELECT value FROM settings WHERE key='trusted_players_config'").get()?.value || "{}") }; }
    catch { return { ...DEFAULTS }; }
  }
  function setConfig(input = {}) {
    const next = { ...config() };
    if (input.tpaMessages !== undefined) {
      const lines = [].concat(input.tpaMessages).map(s => String(s).trim()).filter(Boolean);
      if (!lines.length || lines.some(l => !l.includes("{player}") || l.length > 200)) throw new Error("Each TPA message needs {player} where the name goes.");
      next.tpaMessages = lines.slice(0, 10);
    }
    for (const key of ["acceptCommand", "denyCommand"]) if (input[key] !== undefined) {
      const v = String(input[key]).trim();
      if (!v.startsWith("/") || !v.includes("{player}") || v.length > 100) throw new Error("Commands must start with / and include {player}, e.g. /tpaccept {player}.");
      next[key] = v;
    }
    for (const key of ["denyUntrusted", "alertUntrusted", "autoTrustBots"]) if (input[key] !== undefined) next[key] = !!input[key];
    if (input.alertCooldownSeconds !== undefined) next.alertCooldownSeconds = Math.max(0, Math.min(3600, Math.floor(Number(input.alertCooldownSeconds) || 0)));
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('trusted_players_config', ?)").run(JSON.stringify(next));
    return next;
  }
  return { list, isTrusted, add, addBots, remove, config, setConfig };
}
module.exports = { create, DEFAULTS };
