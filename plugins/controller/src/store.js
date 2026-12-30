// Controller settings and the request list.
//   settings key controller_config: global switches (see DEFAULTS)
//   settings key controller_bots:   { [botId]: { mode: "strict" | "auto", gatherRequests: bool } }
//   table controller_requests:      one job asking another for items (gather / smelt)
const DEFAULTS = Object.freeze({
  maxDepth: 3,                 // a request may start at most this many more requests down the chain
  cooldownMinutes: 10,         // after a request fails, the same item isn't asked for again this long
  gatherWhere: "rtp",          // rtp: gathering requests mine after /rtp | job: at the bot's own Gathering spot
  gatherTimeoutMinutes: 60,    // a gathering request gives up (and goes home with what it has) after this
  smeltTimeoutMinutes: 180,
  resumeDelaySeconds: 8,
  deliveredGraceMinutes: 30,   // items a request delivered this recently count as on their way: not asked for again       // wait this long before resuming a paused job, in case another request comes
  roundToStack: true,          // gathering requests ask for whole 64s (1 cobblestone -> 64)
  dumpFirst: true              // Auto bots run Drop inventory's home dump before a request
});
const MODES = ["strict", "auto"];
const OPEN = ["queued", "running"];

function create(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS controller_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    item TEXT NOT NULL,
    count INTEGER NOT NULL,
    got INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued',
    bot_id INTEGER,
    origin TEXT,
    refs TEXT NOT NULL DEFAULT '[]',
    chain TEXT NOT NULL DEFAULT '[]',
    ext TEXT,
    message TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP)`);

  // What it's for, when the asker said so (1.2.0), e.g. "trade": then nothing is bought for it.
  try { db.exec("ALTER TABLE controller_requests ADD COLUMN purpose TEXT"); } catch {}

  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));

  const config = () => ({ ...DEFAULTS, ...(get("controller_config") || {}) });
  function setConfig(input = {}) {
    const c = config();
    const num = (k, lo, hi) => { if (input[k] === undefined) return; const n = Math.floor(Number(input[k])); if (!Number.isFinite(n) || n < lo || n > hi) throw Object.assign(new Error(`${k} must be a whole number from ${lo} to ${hi}`), { status: 400 }); c[k] = n; };
    num("maxDepth", 1, 5); num("cooldownMinutes", 0, 1440); num("gatherTimeoutMinutes", 5, 600); num("smeltTimeoutMinutes", 5, 1440); num("resumeDelaySeconds", 0, 120); num("deliveredGraceMinutes", 0, 240);
    if (input.gatherWhere !== undefined) c.gatherWhere = input.gatherWhere === "job" ? "job" : "rtp";
    if (input.dumpFirst !== undefined) c.dumpFirst = !!input.dumpFirst;
    if (input.roundToStack !== undefined) c.roundToStack = !!input.roundToStack;
    put("controller_config", c);
    return c;
  }

  const bots = () => get("controller_bots") || {};
  const bot = id => ({ mode: "strict", gatherRequests: false, ...(bots()[id] || {}) });
  function setBot(id, input = {}) {
    const all = bots(), b = bot(id);
    if (input.mode !== undefined) { if (!MODES.includes(input.mode)) throw Object.assign(new Error("Mode must be strict or auto"), { status: 400 }); b.mode = input.mode; }
    if (input.gatherRequests !== undefined) b.gatherRequests = !!input.gatherRequests;
    all[id] = b; put("controller_bots", all);
    return b;
  }

  const parse = r => r && { ...r, refs: JSON.parse(r.refs || "[]"), chain: JSON.parse(r.chain || "[]"), ext: r.ext ? JSON.parse(r.ext) : null };
  const request = id => parse(db.prepare("SELECT * FROM controller_requests WHERE id=?").get(id));
  const requests = (limit = 200) => db.prepare("SELECT * FROM controller_requests ORDER BY CASE WHEN status IN ('queued','running') THEN 0 ELSE 1 END, id DESC LIMIT ?").all(limit).map(parse);
  const open = () => db.prepare("SELECT * FROM controller_requests WHERE status IN ('queued','running') ORDER BY id").all().map(parse);
  // purpose given: only one that is for trading too, or one that isn't either.
  const openFor = (kind, item, purpose) => db.prepare("SELECT * FROM controller_requests WHERE kind=? AND item=? AND status IN ('queued','running') ORDER BY id").all(kind, item).map(parse).find(r => purpose === undefined || (r.purpose === "trade") === (purpose === "trade")) || null;
  // Requests for this item and ref that finished in the last `ms` (their items may still be on
  // the way into storage: the dumpchest, then the storage bot's sort).
  const recentDone = (kind, item, ref, sinceIso) => db.prepare("SELECT * FROM controller_requests WHERE kind=? AND item=? AND status='done' AND updated_at>=? ORDER BY id DESC").all(kind, item, sinceIso).map(parse).filter(r => !ref || r.refs.includes(ref));
  const lastFailed = (kind, item) => parse(db.prepare("SELECT * FROM controller_requests WHERE kind=? AND item=? AND status='failed' ORDER BY id DESC LIMIT 1").get(kind, item));
  function add({ kind, item, count, origin, ref, chain, purpose }) {
    const r = db.prepare("INSERT INTO controller_requests(kind,item,count,origin,refs,chain,message,purpose) VALUES(?,?,?,?,?,?,?,?)")
      .run(kind, item, count, origin || null, JSON.stringify(ref ? [ref] : []), JSON.stringify(chain || []), "Waiting for a bot", purpose || null);
    return request(r.lastInsertRowid);
  }
  function update(id, fields) {
    const cols = { count: v => v, got: v => v, status: v => v, bot_id: v => v, message: v => v, refs: v => JSON.stringify(v), ext: v => v == null ? null : JSON.stringify(v) };
    const keys = Object.keys(fields).filter(k => cols[k]);
    if (!keys.length) return request(id);
    db.prepare(`UPDATE controller_requests SET ${keys.map(k => `${k}=?`).join(",")}, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...keys.map(k => cols[k](fields[k])), id);
    return request(id);
  }
  const clearFinished = () => db.prepare("DELETE FROM controller_requests WHERE status NOT IN ('queued','running')").run().changes;
  // After a restart nothing is running: gathering runs start over; smelting orders are watched again.
  db.prepare("UPDATE controller_requests SET status='queued', bot_id=NULL, message='Restarted; starting again' WHERE status='running' AND kind='gather'").run();

  return { config, setConfig, bots, bot, setBot, request, requests, open, openFor, recentDone, lastFailed, add, update, clearFinished, OPEN };
}

module.exports = { create, DEFAULTS, MODES };
