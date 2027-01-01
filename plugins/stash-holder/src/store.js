// What is saved: the stashes, their chests and what was in them, the visits and the requests.
const zlib = require("zlib");
const { fail } = require("./util");
const DEFAULTS = {
  owners: null,                       // player names; null = the owner from Settings → General
  radius: 32,                         // how far from where the bot stands chests are looked for
  waitMinutes: 10,                    // how long a bot waits for you in the game
  leaveOnStranger: true,              // logs off as soon as a player it doesn't know is near
  acceptCommand: "/tpaccept {player}",
  askCommand: "/tpa {player}",
  setHomeCommand: "/sethome",
  requestMessages: ["{player} has requested to teleport to you", "{player} wants to teleport to you", "{player} has requested that you teleport to them", "{player} wants you to teleport to them"]
};
const PLAYER = /^[A-Za-z0-9_.*-]{1,32}$/;
const command = (v, what, { player = false, empty = false } = {}) => {
  const s = String(v ?? "").trim();
  if (!s && empty) return "";
  if (!s.startsWith("/") || s.length > 100 || /[\r\n]/.test(s)) throw fail(400, `${what} is one line that starts with /`);
  if (player && !s.includes("{player}")) throw fail(400, `${what} needs {player} in it, so that only your own request is answered`);
  return s;
};
const whole = (v, min, max, what) => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < min || n > max) throw fail(400, `${what}: a number from ${min} to ${max}`); return n; };
const json = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS stash_stashes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, bot_id INTEGER, options TEXT NOT NULL DEFAULT '{}',
  place TEXT, state TEXT NOT NULL DEFAULT '{}', around BLOB, checked_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stash_chests (id INTEGER PRIMARY KEY AUTOINCREMENT, stash_id INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, z INTEGER NOT NULL,
  block TEXT, title TEXT, slots INTEGER, used INTEGER, read_at TEXT, problem TEXT, UNIQUE(stash_id,x,y,z));
CREATE TABLE IF NOT EXISTS stash_kinds (fingerprint TEXT PRIMARY KEY, name TEXT NOT NULL, label TEXT NOT NULL, stack INTEGER, words TEXT NOT NULL, item TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stash_items (chest_id INTEGER NOT NULL, slot INTEGER NOT NULL, boxed INTEGER NOT NULL DEFAULT 0, fingerprint TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY(chest_id, slot, boxed, fingerprint)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_stash_items_kind ON stash_items(fingerprint);
CREATE TABLE IF NOT EXISTS stash_visits (id INTEGER PRIMARY KEY AUTOINCREMENT, stash_id INTEGER NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL, ok INTEGER NOT NULL, message TEXT, report TEXT);
CREATE TABLE IF NOT EXISTS stash_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, stash_id INTEGER NOT NULL, at TEXT NOT NULL, items TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, message TEXT);`;
const KEY = "stash_holder", VISITS = 30, REQUESTS = 40;

function create(db, { now = () => new Date().toISOString() } = {}) {
  db.exec(SCHEMA);
  const one = (sql, ...a) => db.prepare(sql).get(...a), all = (sql, ...a) => db.prepare(sql).all(...a), run = (sql, ...a) => db.prepare(sql).run(...a);
  const setting = k => one("SELECT value FROM settings WHERE key=?", k)?.value;
  const inOne = fn => { if (db.inTransaction) return fn(); db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch {} throw e; } };

  // ---- Settings
  function config() {
    const c = { ...DEFAULTS, ...json(setting(KEY) || "{}", {}) };
    if (!c.owners) { const o = setting("bot_owner"); c.owners = o && PLAYER.test(o) ? [o] : []; }
    return c;
  }
  function setConfig(input = {}) {
    const saved = json(setting(KEY) || "{}", {});
    if (input.owners !== undefined) {
      const list = (Array.isArray(input.owners) ? input.owners : String(input.owners).split(/[\s,]+/)).map(s => String(s).trim()).filter(Boolean);
      for (const n of list) if (!PLAYER.test(n)) throw fail(400, `"${n}" isn't a player name`);
      saved.owners = [...new Set(list)].slice(0, 10);
    }
    if (input.radius !== undefined) saved.radius = whole(input.radius, 4, 64, "Blocks around the bot");
    if (input.waitMinutes !== undefined) saved.waitMinutes = whole(input.waitMinutes, 1, 60, "Minutes to wait");
    if (input.leaveOnStranger !== undefined) saved.leaveOnStranger = !!input.leaveOnStranger;
    if (input.acceptCommand !== undefined) saved.acceptCommand = command(input.acceptCommand, "The accept command", { player: true });
    if (input.askCommand !== undefined) saved.askCommand = command(input.askCommand, "The teleport command", { player: true });
    if (input.setHomeCommand !== undefined) saved.setHomeCommand = command(input.setHomeCommand, "The set home command");
    if (input.requestMessages !== undefined) {
      const list = (Array.isArray(input.requestMessages) ? input.requestMessages : String(input.requestMessages).split("\n")).map(s => String(s).trim()).filter(Boolean).slice(0, 20);
      if (!list.length || list.some(s => !s.includes("{player}") || s.length > 200)) throw fail(400, "Each request message needs {player} where the name stands");
      saved.requestMessages = list;
    }
    run("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", KEY, JSON.stringify(saved));
    return config();
  }

  // ---- Stashes. options: { connected, returnCommand, output }, state: { away, signs, carrying, seen }
  let cache = null;
  const shape = r => ({ id: r.id, name: r.name, botId: r.bot_id, options: json(r.options, {}), place: json(r.place, null), state: json(r.state, {}), checkedAt: r.checked_at, createdAt: r.created_at });
  const stashes = () => cache ||= all("SELECT id,name,bot_id,options,place,state,checked_at,created_at FROM stash_stashes ORDER BY name").map(shape);
  const stash = id => stashes().find(s => s.id === Number(id)) || null;
  const ofBot = botId => stashes().find(s => s.botId === Number(botId)) || null;
  const nameOk = (name, id = null) => {
    const n = String(name ?? "").replace(/[<>"`\u0000-\u001f]/g, "").trim().slice(0, 40);
    if (!n) throw fail(400, "Give the stash a name");
    if (/-?\d+[ ,;/]+-?\d+/.test(n)) throw fail(400, "Leave coordinates out of the name: the name shows in more places than this page");
    if (stashes().some(s => s.id !== id && s.name.toLowerCase() === n.toLowerCase())) throw fail(400, "There is a stash with that name already");
    return n;
  };
  function addStash({ name, botId, options = {} }) {
    const n = nameOk(name); cache = null;
    return Number(run("INSERT INTO stash_stashes(name,bot_id,options,created_at) VALUES(?,?,?,?)", n, botId, JSON.stringify(options), now()).lastInsertRowid);
  }
  function update(id, patch) {
    const s = stash(id); if (!s) throw fail(404, "No such stash");
    const name = patch.name !== undefined ? nameOk(patch.name, s.id) : s.name, put = (k, v) => patch[k] === undefined ? v : patch[k];
    run("UPDATE stash_stashes SET name=?, bot_id=?, options=?, place=?, state=?, checked_at=? WHERE id=?", name, put("botId", s.botId), JSON.stringify({ ...s.options, ...patch.options }),
      put("place", s.place) ? JSON.stringify(put("place", s.place)) : null, JSON.stringify({ ...s.state, ...patch.state }), put("checkedAt", s.checkedAt), s.id);
    cache = null; return stash(id);
  }
  function removeStash(id) {
    inOne(() => {
      forget(id); run("DELETE FROM stash_visits WHERE stash_id=?", id); run("DELETE FROM stash_requests WHERE stash_id=?", id);
      if (!run("DELETE FROM stash_stashes WHERE id=?", id).changes) throw fail(404, "No such stash");
    });
    cache = null; tidy();
  }
  // Its chests and everything in them, for a stash that moved.
  function forget(id) {
    run("DELETE FROM stash_items WHERE chest_id IN (SELECT id FROM stash_chests WHERE stash_id=?)", id);
    run("DELETE FROM stash_chests WHERE stash_id=?", id); run("UPDATE stash_stashes SET around=NULL WHERE id=?", id);
  }
  const tidy = () => { run("DELETE FROM stash_kinds WHERE fingerprint NOT IN (SELECT fingerprint FROM stash_items)"); };
  const around = id => { const b = one("SELECT around FROM stash_stashes WHERE id=?", id)?.around; if (!b) return null; try { return JSON.parse(zlib.gunzipSync(b)); } catch { return null; } };
  const setAround = (id, v) => { run("UPDATE stash_stashes SET around=? WHERE id=?", v ? zlib.gzipSync(JSON.stringify(v)) : null, id); };

  // ---- Chests
  const chests = id => all("SELECT * FROM stash_chests WHERE stash_id=? ORDER BY id", id);
  const chest = id => one("SELECT * FROM stash_chests WHERE id=?", id) || null;
  const addChest = (stashId, p, block) => Number(run("INSERT INTO stash_chests(stash_id,x,y,z,block) VALUES(?,?,?,?,?) ON CONFLICT(stash_id,x,y,z) DO UPDATE SET block=excluded.block", stashId, p.x, p.y, p.z, block).lastInsertRowid) && one("SELECT * FROM stash_chests WHERE stash_id=? AND x=? AND y=? AND z=?", stashId, p.x, p.y, p.z);
  const problem = (id, text) => run("UPDATE stash_chests SET problem=? WHERE id=?", text, id);
  const dropChest = id => inOne(() => { run("DELETE FROM stash_items WHERE chest_id=?", id); run("DELETE FROM stash_chests WHERE id=?", id); });
  // stacks: [{ slot, desc, inside: [desc] }]
  function write(chestId, { slots, title, block, stacks }) {
    const kind = db.prepare("INSERT OR IGNORE INTO stash_kinds(fingerprint,name,label,stack,words,item) VALUES(?,?,?,?,?,?)"), put = db.prepare("INSERT INTO stash_items(chest_id,slot,boxed,fingerprint,count) VALUES(?,?,?,?,?)");
    const know = d => { const words = [d.displayName, d.name.replace(/_/g, " "), d.name, ...(d.enchants || []).map(e => `${e.name.replace(/_/g, " ")} ${e.level}`), ...(d.lore || [])].join("\n").toLowerCase(); kind.run(d.fingerprint, d.name, d.displayName, d.stackSize, words, JSON.stringify({ enchants: d.enchants, enchanted: d.enchanted, lore: d.lore, damage: d.damage, maxDurability: d.maxDurability, icon: d.icon })); };
    inOne(() => {
      run("DELETE FROM stash_items WHERE chest_id=?", chestId);
      for (const s of stacks) {
        know(s.desc); put.run(chestId, s.slot, 0, s.desc.fingerprint, s.desc.count);
        const sum = new Map(); for (const d of s.inside || []) { know(d); sum.set(d.fingerprint, (sum.get(d.fingerprint) || 0) + d.count); }
        for (const [f, n] of sum) put.run(chestId, s.slot, 1, f, n);
      }
      run("UPDATE stash_chests SET slots=?, used=?, title=?, block=COALESCE(?,block), read_at=?, problem=NULL WHERE id=?", slots, stacks.length, title, block || null, now(), chestId);
    });
  }
  // What lies in these chests, loose and in boxes together: fingerprint -> count
  function totals(chestIds) {
    const out = new Map(), q = db.prepare("SELECT fingerprint, SUM(count) AS n FROM stash_items WHERE chest_id=? GROUP BY fingerprint");
    for (const id of chestIds) for (const r of q.all(id)) out.set(r.fingerprint, (out.get(r.fingerprint) || 0) + r.n);
    return out;
  }
  const where = (stashId, fingerprint) => all("SELECT i.chest_id, i.slot, i.boxed, i.count, c.x, c.y, c.z FROM stash_items i JOIN stash_chests c ON c.id=i.chest_id WHERE c.stash_id=? AND i.fingerprint=?", stashId, fingerprint);
  const boxAt = (chestId, slot) => one("SELECT fingerprint FROM stash_items WHERE chest_id=? AND slot=? AND boxed=0", chestId, slot)?.fingerprint || null;
  const label = f => one("SELECT label FROM stash_kinds WHERE fingerprint=?", f)?.label || "an item";

  // ---- Search: every word has to be in the name, id, enchantments ("sharpness 5") or lore.
  function search({ q = "", stashIds = null, page = 1, size = 100 } = {}) {
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10), of = stashIds ? stashIds.map(Number).filter(Number.isInteger) : null;
    if (of && !of.length) return { items: [], total: 0, page: 1, pages: 1 };
    const rows = all(`SELECT i.fingerprint AS f, c.stash_id AS s, SUM(CASE WHEN i.boxed=0 THEN i.count ELSE 0 END) AS loose, SUM(CASE WHEN i.boxed=1 THEN i.count ELSE 0 END) AS boxed, COUNT(DISTINCT i.chest_id) AS chests
      FROM stash_items i JOIN stash_chests c ON c.id=i.chest_id ${words.length ? `JOIN stash_kinds k ON k.fingerprint=i.fingerprint` : ""}
      WHERE 1=1 ${of ? `AND c.stash_id IN (${of.join(",")})` : ""} ${words.map(() => "AND instr(k.words, ?) > 0").join(" ")} GROUP BY i.fingerprint, c.stash_id`, ...words);
    const by = new Map();
    for (const r of rows) { const it = by.get(r.f) || by.set(r.f, { fingerprint: r.f, total: 0, loose: 0, boxed: 0, chests: 0, stashes: [] }).get(r.f); it.total += r.loose + r.boxed; it.loose += r.loose; it.boxed += r.boxed; it.chests += r.chests; it.stashes.push({ id: r.s, loose: r.loose, boxed: r.boxed }); }
    const phrase = words.join(" "), kindOf = db.prepare("SELECT * FROM stash_kinds WHERE fingerprint=?");
    let list = [...by.values()].sort((a, b) => b.total - a.total || (a.fingerprint < b.fingerprint ? -1 : 1));
    const pages = Math.max(1, Math.ceil(list.length / size)), p = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pages), total = list.length;
    const full = it => { const k = kindOf.get(it.fingerprint), d = json(k?.item, {}); return { ...it, item_name: k?.name || "unknown", display_name: k?.label || "unknown", stack_size: k?.stack || 1, enchants: d.enchants || [], enchanted: !!d.enchanted, lore: d.lore || [], damage: d.damage, maxDurability: d.maxDurability, icon: d.icon || "", stashes: it.stashes.sort((a, b) => b.loose + b.boxed - a.loose - a.boxed) }; };
    if (phrase) { const rank = i => { const n = i.display_name.toLowerCase(); return n === phrase ? 0 : n.startsWith(phrase) ? 1 : n.includes(phrase) ? 2 : 3; }; list = list.map(full).sort((a, b) => rank(a) - rank(b) || b.total - a.total).slice((p - 1) * size, p * size); }
    else list = list.slice((p - 1) * size, p * size).map(full);
    return { items: list, total, page: p, pages };
  }
  const stats = id => ({ ...one("SELECT COUNT(*) AS chests, SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread, SUM(CASE WHEN problem IS NOT NULL THEN 1 ELSE 0 END) AS problems, SUM(slots) AS slots, SUM(used) AS used FROM stash_chests WHERE stash_id=?", id),
    ...one("SELECT SUM(i.count) AS items, COUNT(DISTINCT i.fingerprint) AS kinds FROM stash_items i JOIN stash_chests c ON c.id=i.chest_id WHERE c.stash_id=?", id) });

  // ---- Visits and requests
  function addVisit(stashId, kind, ok, message, report = {}) {
    run("INSERT INTO stash_visits(stash_id,kind,at,ok,message,report) VALUES(?,?,?,?,?,?)", stashId, kind, now(), ok ? 1 : 0, message, JSON.stringify(report));
    run("DELETE FROM stash_visits WHERE stash_id=? AND id NOT IN (SELECT id FROM stash_visits WHERE stash_id=? ORDER BY id DESC LIMIT ?)", stashId, stashId, VISITS);
  }
  const visits = (id, n = VISITS) => all("SELECT * FROM stash_visits WHERE stash_id=? ORDER BY id DESC LIMIT ?", id, n).map(v => ({ id: v.id, kind: v.kind, at: v.at, ok: !!v.ok, message: v.message, ...json(v.report, {}) }));
  const readRequest = r => r && ({ id: r.id, stashId: r.stash_id, at: r.at, items: json(r.items, []), target: json(r.target, {}), status: r.status, message: r.message });
  function addRequest(stashId, items, target) {
    const id = Number(run("INSERT INTO stash_requests(stash_id,at,items,target,status) VALUES(?,?,?,?,'waiting')", stashId, now(), JSON.stringify(items), JSON.stringify(target)).lastInsertRowid);
    run("DELETE FROM stash_requests WHERE status NOT IN ('waiting','running') AND id NOT IN (SELECT id FROM stash_requests ORDER BY id DESC LIMIT ?)", REQUESTS);
    return id;
  }
  const request = id => readRequest(one("SELECT * FROM stash_requests WHERE id=?", id));
  const requests = () => all("SELECT * FROM stash_requests ORDER BY id DESC LIMIT ?", REQUESTS).map(readRequest);
  const setRequest = (id, { items, status, message }) => { const r = request(id); if (r) run("UPDATE stash_requests SET items=?, status=?, message=? WHERE id=?", JSON.stringify(items || r.items), status || r.status, message === undefined ? r.message : message, id); };
  // A restart ended every trip that was under way.
  run("UPDATE stash_requests SET status='failed', message='TorikBot was restarted meanwhile. Ask again.' WHERE status IN ('waiting','running')");

  return { config, setConfig, command, stashes, stash, ofBot, addStash, update, removeStash, forget, tidy, around, setAround, chests, chest, addChest, problem, dropChest, write, totals, where, boxAt, label, search, stats,
    addVisit, visits, addRequest, request, requests, setRequest };
}
module.exports = { create, DEFAULTS };
