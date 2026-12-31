// Groups of bots in threads of their own.
//
// Node runs everything of one program on one core. With many bots that core is full, and each bot waits
// for all the others: answers to the server come late and one slow calculation stops everybody. So the
// bots of a base with a storage of its own can run in a worker thread (group.js): their connections,
// their plugins and their storage. The main program keeps the dashboard, the list of bots, the order in
// which they join and leave, and the bots of the main base.
//
//   main program (hub.js, web.js)          thread (group.js)
//   stand-ins for the group's bots   <-->  the bots themselves (state, chat, start, stop)
//   dashboard requests               --->  answered there (web.js)
//   activity log, errors, tasks      <---
//   settings, accounts, VPNs in use  <-->  the same database file; bus.js tells what changed
//
// With a second switch (core_threads_jobs), bots of the main base that only gather run in a thread as well.
// The storage, the Controller, the anvil's line and the kits stay in the main program; those plugins leave a
// part in the thread that asks there (remote(ctx) in their index.js).
//
// Off unless the setting core_threads is "on"; it counts from the next start. A thread that stops is
// started again; if it keeps doing that, its bots go on in the main program.
const path = require("path"), os = require("os"), fs = require("fs"), crypto = require("crypto");
const planner = require("./plan"), place = require("./place"), bus = require("./bus");
const LOST_MS = Math.max(5, Number(process.env.TORIKBOT_THREAD_LOST_SECONDS) || 120) * 1000, WARN_MS = 15000, FAILS = 3, FAIL_WINDOW_MS = 15 * 60000, NOTE_MS = 60000;
const wait = ms => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); });

// First thing at the start, before the bots are set up.
function prepare(db, { supported = () => true } = {}) {
  const found = planner.look(db); let why = found.why;
  const fit = found.groups.filter(g => supported(g.work ? "remote" : "tend")); if (fit.length < found.groups.length) { found.groups = fit; why = "The Storage plugin is off or too old for this."; }
  const threads = found.groups.map((g, i) => ({ n: i + 1, name: g.name, work: !!g.work, bots: new Set(g.bots.map(Number)), storages: new Set(g.storages.map(Number)), worker: null, ready: false, waiting: [], fails: [], stats: null, over: false }));
  const ofBot = id => threads.find(t => t.bots.has(Number(id))) || null, ofStorage = id => threads.find(t => t.storages.has(Number(id))) || null;
  const counter = threads.length ? new Int32Array(new SharedArrayBuffer(4)) : null, searching = threads.length ? new Int32Array(new SharedArrayBuffer(8 * (threads.length + 1))) : null;
  const read = key => db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value ?? null, put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, v);
  const send = (t, m) => { if (t.over) return; if (t.worker) t.worker.postMessage(m); else t.waiting.push(m); };
  const all = (m, except) => { for (const t of threads) if (t !== except) send(t, m); };
  if (threads.length) {
    place.use({ isHere: id => !ofBot(id), storageHere: id => !ofStorage(id), send: (id, what, args) => { const t = ofBot(id); if (t) send(t, { t: "do", id, what, args }); }, claim: () => {} });
    bus.start((kind, data) => all({ t: "bus", kind, data }));
    db.share({ counter, tell: key => bus.tell("setting", { key }) });
    require("../bot/path-budget").shareWith(searching, 0);   // one limit for route search in all threads together
    bus.on("chest-closed", e => require("../shared/containers").fromOthers(e));
    bus.on("setting", ({ key }) => db.otherWrite(key));
  }
  const hub = { on: threads.length > 0, why, cores: found.cores, threads, ofBot, ofStorage, start, web: (req, res, next) => next(), players: () => threads.flatMap(t => t.stats?.players || []), quiet, end, view,
    // For plugins that go through everything there is (TorikBotShared.otherThreads): what another thread looks after.
    elsewhere: { bot: id => !!ofBot(id), build: () => false, refuses: id => ofBot(id) && !ofBot(id).work ? "it belongs to a base that has a storage of its own" : null } };

  let o = null, leaving = false, dir = null;
  // o: { app, bots, storages, log, errorLog, io, memoryMb }
  function start(given) {
    o = given; const { bots, storages, log, app } = o; require("../system/health").also("threads", () => view().threads);
    app.get("/api/settings/threads", (req, res) => res.json(view()));
    app.put("/api/settings/threads", (req, res) => { for (const [k, what] of [["on", "bases with their own storage"], ["jobs", "gathering bots"]]) if (typeof req.body?.[k] === "boolean") { hub.choose({ [k]: req.body[k] }); log("info", `Bots on several cores, ${what}: switched ${req.body[k] ? "on" : "off"}; it counts from the next start`); } res.json(view()); });
    if (found.jobs) setInterval(note, NOTE_MS).unref();
    if (!threads.length) return hub;
    dir = process.platform === "win32" ? null : fs.mkdtempSync(path.join(os.tmpdir(), "torikbot-"));   // only this account may look inside
    process.once("exit", () => { try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
    hub.elsewhere.build = bid => !!ofStorage(storages.forBuild(Number(bid)));
    require("./addon-point")().main?.({ ...o, bus, db, shared: globalThis.TorikBotShared });
    hub.web = require("./web").create({ hub, storages, log }); app.use("/api", hub.web);
    storages.events.on("changed", () => { settle().catch(e => log("warn", `Bots in threads: ${e.message}`)); });
    for (const t of threads) { run(t); t.unload = require("../system/load").addThread(t.name, minutes => ask(t, { t: "load", minutes }, 2000)); }
    const beat = setInterval(watch, 5000); beat.unref?.();
    log("info", `Bots on several cores: ${threads.map(t => `${t.name} (${t.bots.size} bots)`).join("; ")} in ${threads.length === 1 ? "a thread of its own" : "threads of their own"}`);
    settle().catch(() => {});
    return hub;
  }
  function run(t) {
    const { Worker } = require("node:worker_threads"), token = crypto.randomBytes(24).toString("hex"), id = crypto.randomBytes(6).toString("hex");
    t.pipe = process.platform === "win32" ? `\\\\.\\pipe\\torikbot-${id}` : path.join(dir, `${id}.sock`); t.token = token; t.ready = false; t.beat = new Int32Array(new SharedArrayBuffer(8)); t.startedAt = Date.now(); t.warned = false;
    const heap = o.memoryMb || Math.round(require("node:v8").getHeapStatistics().heap_size_limit / 1048576);
    const w = new Worker(path.join(__dirname, "group.js"), { env: require("node:worker_threads").SHARE_ENV, name: `torikbot-group-${t.n}`, resourceLimits: { maxOldGenerationSizeMb: heap },
      workerData: { name: t.name, bots: [...t.bots], storages: [...t.storages], work: t.work, pipe: t.pipe, token, counter, searching, seat: t.n, beat: t.beat } });
    t.worker = w;
    w.on("message", m => { try { hear(t, m); } catch (e) { o.log("warn", `Bots in a thread: ${e.message}`); } });
    w.on("error", e => { t.error = e; console.error(`[threads] ${t.name}: ${e.stack || e.message}`); });
    w.on("exit", code => { if (t.worker === w) gone(t, code); });
    for (const m of t.waiting.splice(0)) w.postMessage(m);
  }
  function hear(t, m) {
    const { bots, storages, log, errorLog, io } = o, s = m.id == null ? null : bots.get(m.id);
    switch (m.t) {
      case "ready": t.ready = true; t.plugins = new Set(m.plugins); return;
      case "state": if (s?.far && ofBot(m.id) === t) s.hear(m.state); return;
      case "chat": if (s?.far) s.events.emit("chat", { ...m.entry, text: require("../system/secret-places").hide(m.entry.text) }); return;
      case "chat-cleared": if (s?.far) s.events.emit("chat-cleared"); return;
      case "do": if (s && /^(start|stop|connect|notice|sendChat|clearChatHistory)$/.test(m.what)) { try { s[m.what](...m.args); } catch (e) { log("warn", `Bots in a thread: ${e.message}`); } } return;
      case "claim": t.bots.add(Number(m.id)); return;
      case "bus": bus.hear(m.kind, m.data); if (!m.main) all({ t: "bus", kind: m.kind, data: m.data }, t); return;
      case "log": return log(m.line.level, m.line.message, m.line.details, m.line.meta);
      case "error": errorLog.add(m.entry); return;
      case "roles": return bots.rolesChanged();
      case "storage": storages.events.emit(m.event, m.data); return;
      case "io": io.emit(m.event, ...m.args); return;
      case "stats": t.stats = { ...m.stats, at: Date.now() }; for (const id of t.bots) { const b = bots.get(id); if (b?.far) b.swims = m.stats.swims.includes(id); } return;
      case "answer": t.answers?.get(m.n)?.(m.value); t.answers?.delete(m.n); return;
    }
  }
  function ask(t, message, ms) { t.answers ||= new Map(); const n = (t.asked = (t.asked || 0) + 1); return new Promise(res => { const timer = setTimeout(() => { t.answers.delete(n); res(null); }, ms); t.answers.set(n, v => { clearTimeout(timer); res(v); }); send(t, { ...message, n }); }); }

  // ---- When a thread stops or hangs
  function gone(t, code) {
    t.worker = null; t.ready = false; for (const f of t.answers?.values() || []) f(null); t.answers?.clear(); if (leaving || t.over) return;
    const { bots, log } = o, now = Date.now(), why = t.error?.message || (t.stuck ? "it was stuck" : `it ended with code ${code}`); t.error = null; t.stuck = false;
    const back = [...t.bots].filter(id => bots.get(id)?.far && bots.get(id).wanted());
    for (const id of t.bots) if (bots.get(id)?.far) bots.get(id).lost("The thread with this bot stopped; it comes back by itself.");
    t.fails = [...t.fails.filter(x => now - x < FAIL_WINDOW_MS), now];
    log("error", `The thread with the bots of ${t.name} stopped: ${why}. ${t.fails.length >= FAILS ? "It keeps doing that, so its bots go on in the main program." : "It starts again and the bots come back."}`);
    if (t.fails.length >= FAILS) return takeBack(t, back);
    const pause = 3000 * 4 ** (t.fails.length - 1); setTimeout(() => { if (leaving) return; run(t); rejoin(back); }, pause).unref?.();
  }
  function rejoin(ids) { const { bots } = o; for (const id of ids) bots.get(id) && (bots.get(id).back = true); place.joinInTurn(ids.map(id => bots.get(id)).filter(Boolean), s => { const go = s.back; s.back = false; return !!go && s.getState().status === "offline"; }).catch(() => {}); }
  // All its bots and its storages go on here, as without threads.
  function takeBack(t, back) {
    const { bots, storages } = o, ids = [...t.bots]; t.over = true; t.unload?.(); t.bots.clear(); t.storages.clear();
    try { db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(t.work ? planner.JOBS_FAILED : planner.FAILED, String(Date.now())); } catch {}
    for (const id of ids) place.rehost(id); storages.start(); rejoin(back);
  }
  let seen = null;
  function watch() {
    if (leaving) return;
    // Another job, or another mode, is a setting that was written.
    if (threads.some(t => t.work && !t.over) && db.settingsVersion !== seen) { seen = db.settingsVersion; settle().catch(e => o.log("warn", `Bots in threads: ${e.message}`)); }
    for (const t of threads) {
      if (!t.worker) continue; const last = Atomics.load(t.beat, 0), now = Math.floor(Date.now() / 1000), behind = (now - (last || Math.floor(t.startedAt / 1000))) * 1000, limit = last ? LOST_MS : 3 * LOST_MS;
      if (behind >= WARN_MS && last && !t.warned) { t.warned = true; o.log("warn", `The thread with the bots of ${t.name} hasn't answered for ${Math.round(behind / 1000)} s`); } else if (behind < 5000) t.warned = false;
      if (behind >= limit) { t.stuck = true; t.worker.terminate(); }
    }
  }

  // ---- Bots of the main base with one job
  const jobsOf = id => Object.values(globalThis.TorikBotShared?.jobs || {}).filter(j => { try { return !!j?.has?.(id); } catch { return false; } });
  // May stay in that thread: no job that needs the main program, and nothing that hands it other work (the
  // Controller, for an Auto bot). One that has no job at the moment stays where it is.
  function stays(id) {
    if (o.storages.idOf(id) != null || o.bots.isStorageBot(id)) return false;
    try { if (globalThis.TorikBotShared?.controller?.mode?.(id) === "auto") return false; } catch { return false; }
    return jobsOf(id).every(j => j.ownThread);
  }
  // The bots for the next start.
  function note() { try { const ids = o.bots.list().map(b => b.id).filter(id => stays(id) && jobsOf(id).length === 1), text = JSON.stringify(ids); if (read(planner.BOTS) !== text) put(planner.BOTS, text); } catch (e) { o.log("warn", `Bots in threads: ${e.message}`); } }

  // ---- A bot that changes to another base: it leaves, and comes back in the thread of that base
  let settling = null, again = false;
  function settle() { if (settling) { again = true; return settling; } return settling = (async () => { try { do { again = false; await sort(); } while (again); } finally { settling = null; } })(); }
  async function sort() {
    const { bots, storages, log } = o;
    for (const { id } of bots.list()) {
      if (leaving) return; const sid = storages.idOf(id), from = ofBot(id), to = sid != null ? ofStorage(sid) : from?.work ? (stays(id) ? from : null) : from && from.members?.has(id) ? null : from;
      if (to && sid != null) (to.members ||= new Set()).add(id);
      if (to === from || (to && to.over)) continue;
      const s = bots.get(id), on = s.far ? s.wanted() : s.getState().enabled; from?.members?.delete(id);
      log("info", `${s.account.name} moves ${to ? `into the thread with the bots of ${to.name}` : "back into the main program"}${on ? " and logs in again" : ""}`);
      if (on) { s.stop(); await wait(3000); } if (leaving) return;
      if (from) { from.bots.delete(id); send(from, { t: "drop", id }); } if (to) { to.bots.add(id); send(to, { t: "take", id }); }
      const next = from && to ? s : place.rehost(id); if (on && !leaving) next.start();
    }
  }

  // ---- Shutting down
  async function quiet(ms) { if (found.jobs) note(); leaving = true; await Promise.all(threads.filter(t => t.worker).map(t => ask(t, { t: "quiet", ms }, ms + 3000))); }
  async function end() { leaving = true; await Promise.all(threads.filter(t => t.worker).map(async t => { await ask(t, { t: "end" }, 3000); try { await t.worker.terminate(); } catch {} })); }
  // For Settings and /api/system/health.
  function view() {
    const on = planner.isOn(read(planner.KEY)), jobs = planner.isOn(read(planner.JOBS_KEY)), same = on === found.on && jobs === found.jobs;
    return { on, jobs, running: threads.some(t => !t.over), restartNeeded: !same, cores: found.cores, why: same ? why : null,
      threads: threads.filter(t => !t.over).map(t => ({ name: t.name, work: t.work, bots: [...t.bots], ready: t.ready, loop: t.stats?.loop || [], heapMb: t.stats?.heapMb ?? null })) };
  }
  // on: bases with a storage of their own. jobs: bots of the main base whose job allows it.
  hub.choose = ({ on, jobs }) => {
    if (on !== undefined) { put(planner.KEY, on ? "on" : "off"); put(planner.FAILED, "0"); }
    if (jobs !== undefined) { put(planner.JOBS_KEY, jobs ? "on" : "off"); put(planner.JOBS_FAILED, "0"); if (jobs) { note(); } }
  };
  return hub;
}
module.exports = { prepare };
