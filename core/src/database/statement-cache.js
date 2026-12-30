"use strict";
// rc.83 (2026-12-26): prepared statements are made once, and settings reads come from memory.
//
// A 60-second CPU profile of the live app (20 bots) put about 30% of the main thread in the
// database layer: plugins call db.prepare("SELECT value FROM settings WHERE key=?") on every
// read, so SQLite compiled the same SQL thousands of times a second, and the same few settings
// rows were read again and again (gathering read its jobs on every miner option lookup).
//
// - db.prepare(sql) hands out one shared Statement per SQL text. better-sqlite3 runs a statement
//   to the end before returning, so sharing is safe. A statement that is busy (an .iterate()
//   still open) is never handed out: that caller gets a fresh one. .pluck/.raw/.expand/
//   .safeIntegers/.bind change a statement for good, so on a shared one they apply to a fresh
//   copy instead (db.prepare(sql).pluck().get() works exactly as before).
// - Answers to "SELECT value FROM settings WHERE key=?" (and key='literal') come from memory.
//   Every INSERT/REPLACE/UPDATE/DELETE on settings, and any db.exec that mentions settings,
//   clears that memory. Entries also expire after 2 s, so a write from outside the app shows
//   soon. Reads inside a transaction always go to the database.
// - db.settingsVersion counts settings writes: a plugin can keep its parsed settings until the
//   number changes. db.statementCache has counters and clear().
// - rc.90: the setting core_statement_cache = "off" switches both off without a restart: a fresh
//   statement every time and every settings read from the database, as before rc.83. Settings
//   writes are still counted in db.settingsVersion, which plugins rely on.

// - Bots in several threads (threads/hub.js): share() makes db.settingsVersion one number for all
//   threads, so a write in one drops the kept answers in every other; two writes of one list at the same
//   moment are put together (threads/merge.js); and db.onOtherWrite(key, fn) tells a plugin that keeps its
//   settings in memory for good that another thread wrote them.

const switches = require("../utils/core-switches");
const { mergeText } = require("../threads/merge");
const WRITE = /^\s*(?:insert|replace|update|delete)\b[\s\S]*?\bsettings\b/i;
const READ_PARAM = /^\s*select\s+value\s+from\s+settings\s+where\s+key\s*=\s*\?\s*;?\s*$/i;
const READ_LITERAL = /^\s*select\s+value\s+from\s+settings\s+where\s+key\s*=\s*'((?:[^']|'')*)'\s*;?\s*$/i;
// The settings key a write is about, when the statement says so.
const PUT = /^\s*(?:insert\s+or\s+replace|insert|replace)\s+into\s+settings\s*\(\s*key\s*,\s*value\s*\)\s*values\s*\(\s*(\?|'(?:[^']|'')*')\s*,\s*\?\s*\)/i;
const MODES = ["pluck", "raw", "expand", "safeIntegers", "bind"];

function install(db, { ttlMs = 2000, max = 1000 } = {}) {
  if (!db || typeof db.prepare !== "function" || db.statementCache) return db;
  const rawPrepare = db.prepare.bind(db), rawExec = db.exec.bind(db);
  const statements = new Map();   // sql -> shared Statement (oldest first)
  const rows = new Map();         // settings key -> { row, at }
  const stats = { prepared: 0, reused: 0, rowHits: 0, rowMisses: 0, writes: 0 };
  let version = 0, seen = 0, shared = null;   // shared: { counter, tell } with bots in several threads
  const known = new Map();        // settings key -> the text this thread last read or wrote (only with threads)
  const others = new Map();       // settings key -> what to do when another thread wrote it
  const changed = (key = null) => { version++; stats.writes++; rows.clear(); if (shared) { seen = Atomics.add(shared.counter, 0, 1) + 1; shared.tell(key); } };
  const current = () => { if (!shared) return version; const v = Atomics.load(shared.counter, 0); if (v !== seen) { seen = v; rows.clear(); } return v; };
  const protoOf = st => Object.getPrototypeOf(st);

  function cachedRow(key, st, args) {
    if (db.inTransaction || !switches.on.statementCache) return protoOf(st).get.apply(st, args);
    const now = Date.now(); if (shared) current(); const hit = rows.get(key);
    if (hit && now - hit.at < ttlMs) { stats.rowHits++; return hit.row && { ...hit.row }; }
    stats.rowMisses++;
    const row = protoOf(st).get.apply(st, args);
    rows.set(key, { row: row && { ...row }, at: now }); if (shared) known.set(key, row?.value);
    return row;
  }

  // One write among several threads: what another one saved since this thread last looked stays.
  let now_ = null;
  function together(key, a, at, run) {
    const go = () => { const mine = a[at]; a[at] = mergeText(known.get(key), mine, now_.get(key)?.value); const r = run(); known.set(key, mine); return r; };
    now_ ||= rawPrepare("SELECT value FROM settings WHERE key=?");
    return db.inTransaction ? go() : db.transaction(go)();
  }
  function share({ counter, tell }) {
    shared = { counter, tell }; seen = Atomics.load(counter, 0); rows.clear();
    // Two threads write to one file: a transaction that starts with reading would fail when the other one
    // writes meanwhile, so all of them wait for their turn at the start.
    const rawTransaction = db.transaction.bind(db), begin = db.exec;
    db.transaction = fn => rawTransaction(fn).immediate;
    db.exec = sql => begin(/^\s*begin\s*;?\s*$/i.test(String(sql)) ? "BEGIN IMMEDIATE" : sql);
  }

  function decorate(st, sql, { shared, cacheReads }) {
    if (WRITE.test(sql)) {
      const put = PUT.exec(sql), literal = put && put[1] !== "?" ? put[1].slice(1, -1).replace(/''/g, "'") : null;
      st.run = function (...a) {
        const key = literal ?? (put && typeof a[0] === "string" ? a[0] : null), at = literal === null ? 1 : 0, run = () => protoOf(this).run.apply(this, a);
        try { return shared && key !== null && typeof a[at] === "string" ? together(key, a, at, run) : run(); } finally { changed(key); }
      };
    } else if (cacheReads && READ_PARAM.test(sql)) {
      st.get = function (...a) { return a.length === 1 && typeof a[0] === "string" ? cachedRow(a[0], this, a) : protoOf(this).get.apply(this, a); };
    } else if (cacheReads) {
      const m = READ_LITERAL.exec(sql);
      if (m) { const key = m[1].replace(/''/g, "'"); st.get = function (...a) { return a.length === 0 ? cachedRow(key, this, a) : protoOf(this).get.apply(this, a); }; }
    }
    if (shared) {
      for (const mode of MODES) {
        if (typeof protoOf(st)[mode] !== "function") continue;
        st[mode] = function (...a) { const fresh = decorate(rawPrepare(sql), sql, { shared: false, cacheReads: false }); return protoOf(fresh)[mode].apply(fresh, a); };
      }
    }
    return st;
  }

  db.prepare = function prepare(source) {
    const sql = String(source);
    if (!switches.on.statementCache) { stats.prepared++; return decorate(rawPrepare(sql), sql, { shared: false, cacheReads: false }); }
    const hit = statements.get(sql);
    if (hit && !hit.busy) {
      stats.reused++;
      statements.delete(sql); statements.set(sql, hit);   // most recently used last
      return hit;
    }
    stats.prepared++;
    if (hit) return decorate(rawPrepare(sql), sql, { shared: false, cacheReads: false });   // the shared one is mid-iterate
    const st = decorate(rawPrepare(sql), sql, { shared: true, cacheReads: true });
    statements.set(sql, st);
    if (statements.size > max) statements.delete(statements.keys().next().value);
    return st;
  };
  db.exec = function exec(sql) {
    try { return rawExec(sql); }
    finally { if (/\bsettings\b/i.test(String(sql))) changed(); }
  };
  Object.defineProperty(db, "settingsVersion", { get: current, configurable: true });
  Object.defineProperty(db, "onOtherWrite", { value: (key, fn) => { (others.get(key) || others.set(key, []).get(key)).push(fn); }, configurable: true });
  Object.defineProperty(db, "otherWrite", { value: key => { rows.clear(); for (const [k, fns] of others) if (key == null || k === key) for (const fn of fns) try { fn(); } catch {} }, configurable: true });
  Object.defineProperty(db, "share", { value: share, configurable: true });
  Object.defineProperty(db, "statementCache", {
    value: { stats, size: () => statements.size, rows: () => rows.size, clear: () => { statements.clear(); changed(); } },
    configurable: true
  });
  return db;
}

module.exports = { install };
