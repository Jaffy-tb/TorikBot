// Responsiveness watch and database housekeeping (core rc.64).
//
// - Measures how long the main thread is blocked (event-loop delay). When the app froze for
//   a second or more it logs a warning naming the slowest database queries of that time.
// - Times every database statement (better-sqlite3 runs them on the main thread, so a slow
//   query freezes the dashboard and every bot). Queries over 100 ms are remembered.
// - Keeps the task history and the activity log from growing forever: finished tasks past
//   the newest TASK_HISTORY_KEEP (default 5000) and log rows past the newest LOG_HISTORY_KEEP
//   (default 100000) are deleted in small batches, a little after start and then hourly.
// GET /api/system/health shows it all.
const fs = require("fs");
const { monitorEventLoopDelay } = require("perf_hooks");

const SLOW_MS = 100;
const slow = new Map();   // sql -> { sql, count, maxMs, totalMs, lastAt }
let windowSlow = [];      // slow queries since the last loop check
let patched = false;

function shortSql(sql) { return String(sql || "").replace(/\s+/g, " ").trim().slice(0, 180); }
function noteSlow(sql, ms) {
  const key = shortSql(sql);
  const e = slow.get(key) || { sql: key, count: 0, maxMs: 0, totalMs: 0, lastAt: null };
  e.count++; e.totalMs += ms; e.maxMs = Math.max(e.maxMs, ms); e.lastAt = new Date().toISOString();
  slow.set(key, e);
  if (slow.size > 60) { const worst = [...slow.values()].sort((a, b) => b.totalMs - a.totalMs).slice(0, 40); slow.clear(); for (const w of worst) slow.set(w.sql, w); }
  windowSlow.push({ sql: key, ms });
  if (windowSlow.length > 200) windowSlow = windowSlow.slice(-100);
}

// Wraps Statement.run/get/all once for the whole process (every plugin shares core's db).
function watchDatabase(db) {
  if (patched) return;
  try {
    const proto = Object.getPrototypeOf(db.prepare("SELECT 1"));
    for (const m of ["run", "get", "all"]) {
      const orig = proto[m];
      if (typeof orig !== "function") continue;
      proto[m] = function (...args) {
        const t = performance.now();
        try { return orig.apply(this, args); }
        finally { const ms = performance.now() - t; if (ms >= SLOW_MS) noteSlow(this.source, ms); }
      };
    }
    patched = true;
  } catch (e) { console.error("Database timing not started:", e.message); }
}

const loop = (() => { try { const h = monitorEventLoopDelay({ resolution: 20 }); h.enable(); return h; } catch { return null; } })();
const recent = [];   // last 20 windows: { at, maxMs, p99Ms }
let lastWarn = 0;

function checkLoop(log) {
  if (!loop) return;
  const maxMs = Math.round(loop.max / 1e6), p99Ms = Math.round(loop.percentile(99) / 1e6), meanMs = Math.round(loop.mean / 1e6);
  loop.reset();
  recent.push({ at: new Date().toISOString(), maxMs, p99Ms, meanMs });
  if (recent.length > 20) recent.shift();
  const culprits = windowSlow; windowSlow = [];
  if (maxMs >= 1000 && Date.now() - lastWarn > 5 * 60000) {
    lastWarn = Date.now();
    const top = Object.values(culprits.reduce((acc, q) => { const a = acc[q.sql] ||= { sql: q.sql, n: 0, ms: 0 }; a.n++; a.ms += q.ms; return acc; }, {}))
      .sort((a, b) => b.ms - a.ms).slice(0, 3);
    const what = top.length ? ` Slowest database work: ${top.map(t => `${Math.round(t.ms)} ms in ${t.n}x "${t.sql.slice(0, 90)}"`).join("; ")}.` : " No slow database query in that time, so it was plugin or bot code (see the [freeze] lines in docker logs if it was long).";
    log("warn", `TorikBot was unresponsive for ${(maxMs / 1000).toFixed(1)} s in the last 30 s (typical delay ${meanMs} ms).${what}`, { maxMs, p99Ms, meanMs, slowQueries: top });
  }
}

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : d; };
const taskKeep = () => num(process.env.TASK_HISTORY_KEEP, 5000);
const logKeep = () => num(process.env.LOG_HISTORY_KEEP, 100000);
const pause = ms => new Promise(r => setTimeout(r, ms));
let pruning = false;

// Deletes in batches of 2000 with a short pause between, so the app keeps answering.
async function prune(db, log) {
  if (pruning) return { tasks: 0, logs: 0 };
  pruning = true;
  let tasks = 0, logs = 0;
  try {
    const cut = db.prepare("SELECT id FROM tasks WHERE status NOT IN ('queued','running') ORDER BY id DESC LIMIT 1 OFFSET ?").get(taskKeep());
    if (cut) {
      const del = db.prepare("DELETE FROM tasks WHERE id IN (SELECT id FROM tasks WHERE id<=? AND status NOT IN ('queued','running') LIMIT 2000)");
      for (let n; (n = del.run(cut.id).changes); ) { tasks += n; await pause(50); }
    }
    const top = db.prepare("SELECT MAX(id) AS id FROM logs").get()?.id || 0;
    const logCut = top - logKeep();
    if (logCut > 0) {
      const del = db.prepare("DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE id<=? LIMIT 2000)");
      for (let n; (n = del.run(logCut).changes); ) { logs += n; await pause(50); }
    }
    if (tasks || logs) log("info", `Housekeeping: removed ${tasks.toLocaleString()} old finished tasks and ${logs.toLocaleString()} old log lines (keeping the newest ${taskKeep().toLocaleString()} tasks and ${logKeep().toLocaleString()} log lines)`);
  } catch (e) { log("warn", "Housekeeping failed", { error: e.message }); }
  finally { pruning = false; }
  return { tasks, logs };
}

function fileMb(p) { try { return Math.round(fs.statSync(p).size / 1048576 * 10) / 10; } catch { return 0; } }
function dbStats(db, dbPath) {
  const one = sql => { try { return db.prepare(sql).get()?.n ?? null; } catch { return null; } };
  return {
    tasks: one("SELECT COUNT(*) AS n FROM tasks"),
    openTasks: one("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('queued','running')"),
    logRows: one("SELECT MAX(id)-MIN(id)+1 AS n FROM logs"),
    fileMb: fileMb(dbPath), walMb: fileMb(dbPath + "-wal")
  };
}

const more = {};   // name -> function, added by other parts
function status(db, dbPath) {
  const m = process.memoryUsage();
  return {
    uptimeS: Math.round(process.uptime()),
    loop: recent.slice(-10),
    slowQueries: [...slow.values()].sort((a, b) => b.totalMs - a.totalMs).slice(0, 15).map(q => ({ ...q, maxMs: Math.round(q.maxMs), totalMs: Math.round(q.totalMs) })),
    memoryMb: { rss: Math.round(m.rss / 1048576), heap: Math.round(m.heapUsed / 1048576) },
    database: dbStats(db, dbPath),
    keep: { tasks: taskKeep(), logs: logKeep() },
    ...Object.fromEntries(Object.entries(more).map(([k, fn]) => [k, fn()]))
  };
}

// others(fn): the databases of other storages, kept short the same way.
function start({ db, dbPath, log, others = async () => {} }) {
  watchDatabase(db);
  const s = dbStats(db, dbPath);
  log("info", `Database: ${s.tasks?.toLocaleString() ?? "?"} tasks, about ${s.logRows?.toLocaleString() ?? "?"} log lines, ${s.fileMb} MB (+${s.walMb} MB WAL)`);
  setInterval(() => checkLoop(log), 30000).unref();
  const all = async () => { await prune(db, log); await others(prune); };
  setTimeout(all, 2 * 60000).unref();
  setInterval(all, 60 * 60000).unref();
}

module.exports = { also: (name, fn) => { more[name] = fn; }, loop: () => recent.slice(-10), start, status, prune, watchDatabase, checkLoop, _slow: slow };
