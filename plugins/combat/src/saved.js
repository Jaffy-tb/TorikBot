// Everything Combat & safety keeps in core's settings table, and what it reads there from others.
// A value is parsed again only when its text changed; the text is looked at again only when core
// says some setting was written (db.settingsVersion), or once in a while without that counter.
const { DEFAULTS, apply } = require("./fields");
const RECHECK_MS = 2000, RECHECK_OLD_CORE_MS = 1000;

function createSaved(db, { now = Date.now } = {}) {
  const select = db.prepare("SELECT value FROM settings WHERE key=?");
  const upsert = db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)");
  const cells = new Map();   // key -> { text, value, version, at }
  const parse = text => { if (!text) return null; try { return JSON.parse(text); } catch { return null; } };

  // The parsed value of a settings key (shared: never change it), or null.
  function peek(key) {
    let cell = cells.get(key);
    const version = db.settingsVersion, t = now();
    if (cell && cell.version === version && t - cell.at < (version === undefined ? RECHECK_OLD_CORE_MS : RECHECK_MS)) return cell.value;
    let text = null;
    try { text = select.get(key)?.value ?? null; } catch {}
    if (!cell) cells.set(key, cell = { text: undefined, value: null });
    if (cell.text !== text) { cell.text = text; cell.value = parse(text); }
    cell.version = version; cell.at = t;
    return cell.value;
  }
  function write(key, value) { upsert.run(key, JSON.stringify(value)); cells.delete(key); }
  const table = key => { const v = peek(key); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; };

  // ---- options per bot ----
  const merged = new Map();   // id -> { from, value }
  function options(id) {
    const own = table("combat_bots")[id] || null, hit = merged.get(id);
    if (hit && hit.from === own) return hit.value;
    const value = Object.freeze({ ...DEFAULTS, ...own });
    merged.set(id, { from: own, value });
    return value;
  }
  function change(id, sent) {
    cells.delete("combat_bots");
    const next = apply(sent, options(id));
    write("combat_bots", { ...table("combat_bots"), [id]: next });
    return options(id);
  }

  // ---- one entry per bot of things under way (hiding, running away, getting gear) ----
  function progress(key) {
    return {
      get: id => table(key)[id] || null,
      set(id, entry) {
        cells.delete(key);
        const all = { ...table(key) };
        if (entry) all[id] = entry; else if (id in all) delete all[id]; else return;
        write(key, all);
      }
    };
  }


  const rows = (sql, ...args) => { try { return db.prepare(sql).all(...args); } catch { return []; } };
  return { peek, table, write, options, change, rows,
    hiding: progress("combat_hiding"), fleeing: progress("combat_flee"), gear: progress("combat_regear") };
}
module.exports = { createSaved };
