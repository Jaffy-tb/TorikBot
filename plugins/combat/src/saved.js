// Everything Combat & safety keeps in core's settings table, and what it reads there from others.
// A value is parsed again only when its text changed; the text is looked at again only when core
// says some setting was written (db.settingsVersion), or once in a while without that counter.
const { DEFAULTS, GATHERING, apply } = require("./fields");
const RECHECK_MS = 2000, RECHECK_OLD_CORE_MS = 1000;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Did someone choose this option for the bot, or is it just what the bot started with? A saved
// entry lists what was chosen. One from before 2.1.0 holds every option without saying so: there
// all of them count as chosen, unless nothing but the home spot differs from a new bot's.
function chose(own, key) {
  if (!own || !Object.hasOwn(own, key)) return false;
  if (!same(own[key], DEFAULTS[key])) return true;
  if (Array.isArray(own.chosen)) return own.chosen.includes(key);
  if (key === "traceHideText") return false;   // empty: never filled in
  return Object.keys(DEFAULTS).some(k => k !== "homeSpot" && Object.hasOwn(own, k) && !same(own[k], DEFAULTS[k]));
}

// gathers(id): is that bot gathering, for its own job or a request?
function createSaved(db, { now = Date.now, gathers = () => false } = {}) {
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
  const merged = new Map();   // id -> { from, gathering, value }
  let texts = { from: null, text: "" };
  // The chat text that gives a trace away is the server's, not the bot's: a bot without one uses
  // what was entered for the others, when they agree.
  function traceText(all) {
    if (texts.from !== all) {
      const found = new Set(Object.values(all).map(o => o?.traceHideText).filter(Boolean));
      texts = { from: all, text: found.size === 1 ? [...found][0] : "" };
    }
    return texts.text;
  }
  function work(all, id, gathering) {
    const own = all[id] || null, value = { ...DEFAULTS, ...(gathering ? GATHERING : null), traceHideText: traceText(all) };
    for (const key of Object.keys(DEFAULTS)) if (chose(own, key)) value[key] = own[key];
    return value;
  }
  const whenGathering = id => work(table("combat_bots"), id, true);
  function options(id) {
    const all = table("combat_bots"), gathering = !!gathers(id), hit = merged.get(id);
    if (hit && hit.from === all && hit.gathering === gathering) return hit.value;
    const value = work(all, id, gathering);
    // The same object as long as nothing in it changed (another bot's options may have).
    const kept = hit && same(hit.value, value) ? hit.value : Object.freeze(value);
    merged.set(id, { from: all, gathering, value: kept });
    return kept;
  }
  function store(id, next, chosen) {
    const entry = { chosen };
    for (const key of Object.keys(DEFAULTS)) entry[key] = chosen.includes(key) ? next[key] : DEFAULTS[key];
    write("combat_bots", { ...table("combat_bots"), [id]: entry });
    return options(id);
  }
  function change(id, sent) {
    cells.delete("combat_bots");
    const own = table("combat_bots")[id] || null, next = apply(sent, options(id));
    return store(id, next, Object.keys(DEFAULTS).filter(k => chose(own, k) || (sent && Object.hasOwn(sent, k) && sent[k] !== undefined)));
  }
  // The gathering options someone chose otherwise, and dropping those choices.
  const otherwise = id => { const own = table("combat_bots")[id] || null; return Object.keys(GATHERING).filter(k => chose(own, k) && !same(own[k], GATHERING[k])); };
  function useGathering(id) {
    cells.delete("combat_bots");
    const own = table("combat_bots")[id] || null;
    return store(id, options(id), Object.keys(DEFAULTS).filter(k => chose(own, k) && !(k in GATHERING)));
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
  return { peek, table, write, options, whenGathering, change, otherwise, useGathering, rows,
    hiding: progress("combat_hiding"), fleeing: progress("combat_flee"), gear: progress("combat_regear") };
}
module.exports = { createSaved };
