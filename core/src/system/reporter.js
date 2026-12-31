// Sends TorikBot's errors and crashes to the website. On unless the owner switched it off.
//
// Whoever never chose sees a notice on every page of the dashboard: what is sent, where to, and the
// switches. Nothing leaves this computer before five minutes after someone first saw that
// notice ("told" in config.json), so there is time to say no. A no stays a no.
//
// It listens to the Errors page (error-log.js), so core and every plugin are covered. Only
// errors go out, never warnings, chat, task contents or settings, and report-clean.js takes
// names, places and addresses out first. Repeats are counted, not sent one by one.
//
// The Minecraft server's address goes along in its own field, context.server ("host:port"), so
// a problem caused by a server's own plugins can be looked into there. It has its own switch in
// config.json ("server"), on as well unless someone switched it off, and also waits for the notice:
// an install that said yes to reports before sends them without the address until then. The message
// and stack never hold it.
//
// Everything lives in data/reports/: config.json (the choice and this install's random id),
// pending.json (what still has to be sent), raw/ (see report-spool.js) and running.json (its
// presence at startup means the last run was killed). Works the same with or without Docker.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const spool = require("./report-spool");
const { createCleaner, fingerprint, isFrame } = require("./report-clean");

const SEND_EVERY_MS = 60000, REPEAT_MS = 3600000, BEAT_MS = 60000, TIMEOUT_MS = 15000, SAVE_MS = 5000;
const MAX_ENTRIES = 200, MAX_BATCH = 20, MAX_BYTES = 60000, MAX_PER_DAY = 300, MAX_PLAYERS = 5000;
const FORGET_MS = 7 * 86400000;
const TOLD_MS = 5 * 60000;   // from the moment someone saw the notice until anything goes out
// The connection dropped or the server is away: nothing in TorikBot to fix.
const NETWORK = /\b(ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|socketClosed)\b|refused the connection|connection refused|hung up before reaching|socket hang up|client timed out|closed before the server sent a status|\bBot disconnected\b|\bProxy \S+:\d+ /i;
// The chat guard kept a console word out of the game chat: it worked, nothing to fix. Its other
// refusals (coordinates) still go out, since something tried to send them.
// rc.177: a block on a chest's lid is for whoever put it there, and the message says what to do (43 reports in an hour).
const EXPECTED = /Chat guard: refused plain chat that starts like the TorikBot console command|did not open: \w+ stands on its lid at /;

function create({ dataDir, core = "?", settings = {}, bots = () => [], players = () => [], hosts = () => [], server = () => null, vpns = () => [], plugins = () => [], tail = () => [],
  log = () => {}, env = process.env, fetch = globalThis.fetch, now = Date.now } = {}) {
  const dir = spool.dirFor(dataDir);
  const file = n => path.join(dir, n);
  const url = String(settings.reportUrl || "").trim();
  let config = spool.readJson(file("config.json")) || {};
  let entries = new Map((spool.readJson(file("pending.json")) || []).filter(e => e?.fingerprint).map(e => [e.fingerprint, e]));
  let seen = new Set(), timers = [], saveTimer = null, sending = false;
  let lastTry = null, lastSentAt = null, lastError = null, failures = 0, waitUntil = 0;
  let day = null, sentToday = 0;
  const startedAt = now();

  const envSet = spool.envChoice(env) !== null;
  const enabled = () => spool.enabled(dir, env);
  const told = () => config.told > 0 && now() - config.told >= TOLD_MS;
  const maySend = () => enabled() && (config.enabled === true || spool.envChoice(env) === true || told());
  const maySendServer = () => config.server === true || (config.server !== false && told());
  // What the dashboard still has to tell: "all", "server" (chose reports before the address was part of them) or null.
  const notice = () => !enabled() || !url || !allowed(url) ? null : typeof config.enabled !== "boolean" && !envSet ? "all" : typeof config.server !== "boolean" ? "server" : null;
  const serverAddress = () => { try { return publicAddress(server()); } catch { return null; } };
  const saveConfig = () => spool.writeJson(file("config.json"), config);

  function cleaner() {
    try { for (const p of players() || []) { if (seen.size >= MAX_PLAYERS) break; seen.add(String(p)); } } catch {}
    const safe = fn => { try { return fn() || []; } catch { return []; } };
    return createCleaner({ bots: safe(bots).flatMap(b => [b.name, b.username]), players: seen, hosts: safe(hosts), vpns: safe(vpns) });
  }
  const versionOf = name => { if (name === "core") return core; try { return plugins().find(p => p.name === name)?.version || null; } catch { return null; } };

  // From an Errors page entry only its message, error text and stack are used. The rest of the
  // details (items, chests, players) stays here.
  function read(e) {
    if (e.level !== "error" || e.away) return null;
    let message = String(e.message || ""), stack = null, kind = "error", taskType = null;
    if (/^Caught an error that would have crashed TorikBot/.test(message)) return null;   // the console line of the same crash is used
    if (EXPECTED.test(message)) return null;
    // The chat guard quotes the refused chat line: only the reason goes out.
    message = message.replace(/(Chat guard: refused [^;]*);[\s\S]*/, "$1");
    const text = String(e.details || "");
    const task = /^Task #\d+ failed: ([\s\S]*?)(?: \((\w+)\))?$/.exec(message);
    if (task) { kind = "task_failed"; message = task[1]; taskType = task[2] || null; }
    let d = null; try { d = JSON.parse(text); } catch {}
    if (d && typeof d === "object") {
      if (typeof d.stack === "string") stack = d.stack;
      if (typeof d.error === "string" && !message.includes(d.error)) message += `: ${d.error}`;
    } else if (text.split("\n").some(isFrame)) stack = text;
    if (/^\[(uncaughtException|unhandledRejection)\]/.test(message)) kind = "crash";
    else if (/^Plugin \S+ failed to load/.test(message)) kind = "plugin_load";
    else if (/^Core update to .* failed/.test(message)) kind = "update_rollback";
    if ((kind === "error" || kind === "task_failed") && NETWORK.test(message) && !/(?:core[\\/]src|plugins)[\\/]/.test(stack || "")) return null;
    return { kind, message, stack, taskType, component: e.plugin || "core" };
  }

  function shape(raw, clean = cleaner()) {
    const component = raw.component || "core";
    const r = { kind: raw.kind || "error", component, componentVersion: String(raw.version || versionOf(component) || "unknown").replace(/[^\w.+-]/g, "_").slice(0, 60),
      message: clean.text(raw.message) || "(no message)", stack: raw.stack ? clean.stack(raw.stack) : null,
      context: { uptimeSec: raw.uptimeSec ?? Math.round((now() - startedAt) / 1000), rssMb: raw.rssMb ?? Math.round(process.memoryUsage.rss() / 1048576) } };
    if (raw.taskType) r.context.taskType = raw.taskType;
    const address = config.server === false ? null : serverAddress();
    if (address) r.context.server = address;
    r.fingerprint = fingerprint(r);
    return r;
  }

  function record(raw) {
    if (!raw || !enabled()) return null;
    const r = shape(raw), at = raw.at || new Date(now()).toISOString();
    let e = entries.get(r.fingerprint);
    if (!e) {
      if (entries.size >= MAX_ENTRIES) {
        const old = [...entries.values()].filter(x => !x.count && !x.inflight).sort((a, b) => a.lastSeen < b.lastSeen ? -1 : 1)[0];
        if (!old) return null;
        entries.delete(old.fingerprint);
      }
      e = { fingerprint: r.fingerprint, count: 0, sentAt: 0 };
      entries.set(r.fingerprint, e);
    }
    if (!e.count) e.firstSeen = at;
    Object.assign(e, r); e.count++; e.lastSeen = at;
    if (r.kind === "crash") flush(); else scheduleSave();
    return e;
  }
  const onEntry = e => { try { record(read(e)); } catch {} };

  function flush() {
    clearTimeout(saveTimer); saveTimer = null;
    try { spool.writeJson(file("pending.json"), [...entries.values()]); } catch {}
  }
  function scheduleSave() { if (!saveTimer) { saveTimer = setTimeout(flush, SAVE_MS); saveTimer.unref?.(); } }

  // New errors go with the next batch; repeats of a sent one at most once an hour. An entry
  // keeps its reportId and count until the website has answered, so a retry isn't counted twice.
  function batch() {
    const t = now(), out = [];
    const today = new Date(t).toISOString().slice(0, 10);
    if (day !== today) { day = today; sentToday = 0; }
    for (const [k, e] of entries) if (!e.count && !e.inflight && t - e.sentAt > FORGET_MS) entries.delete(k);
    let bytes = 500;
    for (const e of entries.values()) {
      if (out.length >= Math.min(MAX_BATCH, MAX_PER_DAY - sentToday)) break;
      if (!e.inflight) {
        if (!e.count || (e.sentAt && t - e.sentAt < REPEAT_MS)) continue;
      }
      const r = e.inflight || { reportId: crypto.randomUUID(), fingerprint: e.fingerprint, kind: e.kind, component: e.component, componentVersion: e.componentVersion,
        message: e.message, stack: e.stack, context: maySendServer() ? e.context : { ...e.context, server: undefined }, count: e.count, firstSeen: e.firstSeen, lastSeen: e.lastSeen };
      const size = Buffer.byteLength(JSON.stringify(r)) + 1;
      if (out.length && bytes + size > MAX_BYTES) break;
      bytes += size;
      if (!e.inflight) { e.inflight = r; e.count = 0; }
      out.push(e);
    }
    return out;
  }

  const allowed = u => { try { const p = new URL(u); return p.protocol === "https:" || (p.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(p.hostname)); } catch { return false; } };

  async function send() {
    if (sending || !maySend() || config.stopped || !url || now() < waitUntil) return { sent: 0 };
    if (!allowed(url)) { lastError = "The report address must start with https://"; return { sent: 0 }; }
    sending = true;
    try {
      ingest();
      const list = batch();
      if (!list.length) return { sent: 0 };
      flush();   // the reportIds are on disk before the first try
      lastTry = new Date(now()).toISOString();
      let res;
      try {
        res = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "Content-Type": "application/json", "User-Agent": `TorikBot/${core}` },
          body: JSON.stringify({ schema: 1, installId: config.installId, app: { project: "torikbot", core, node: process.versions.node, platform: process.platform, edition: edition(env) }, reports: list.map(e => e.inflight) }) });
        try { await res.body?.cancel(); } catch {}
      } catch (e) { return backoff(`Could not reach the website (${e.cause?.code || e.name})`); }
      if (res.ok || res.status === 400 || res.status === 413) {
        for (const e of list) { e.inflight = null; e.sentAt = now(); }
        failures = 0; waitUntil = 0;
        if (res.ok) { sentToday += list.length; lastSentAt = new Date(now()).toISOString(); lastError = null; }
        else lastError = `The website refused a batch (HTTP ${res.status}); it was dropped`;
        flush();
        return { sent: res.ok ? list.length : 0 };
      }
      if (res.status === 410) { config.stopped = true; saveConfig(); lastError = "The website asked this version to stop sending reports"; return { sent: 0 }; }
      const after = res.headers.get("retry-after");
      const wait = after == null ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now();
      return backoff(`The website answered HTTP ${res.status}`, wait);
    } catch (e) { lastError = e.message; return { sent: 0 }; }
    finally { sending = false; }
  }
  function backoff(why, wait) {
    failures++; lastError = why;
    waitUntil = now() + Math.min(86400000, Number.isFinite(wait) && wait > 0 ? wait : Math.min(6 * 3600000, SEND_EVERY_MS * 2 ** Math.min(failures, 9)));
    return { sent: 0 };
  }

  function ingest() { for (const r of spool.take(dir)) { try { record(r); } catch {} } }

  let leaving = false;
  function beat() { if (leaving) return; try { spool.writeJson(file("running.json"), { pid: process.pid, core, startedAt: new Date(startedAt).toISOString(), at: new Date(now()).toISOString(), uptimeSec: Math.round((now() - startedAt) / 1000), rssMb: Math.round(process.memoryUsage.rss() / 1048576) }); } catch {} }
  function markExit() { try { fs.rmSync(file("running.json"), { force: true }); } catch {} if (entries.size) flush(); }

  // A stop was asked for. If the process is killed before it is done (Docker's or Windows' time
  // limit), that is no crash: the next start must not report one.
  function stopAsked() { leaving = true; markExit(); }

  function start({ errorLog } = {}) {
    if (enabled()) ensureId();
    const last = spool.readJson(file("running.json"));
    if (last) record({ kind: "crash", component: "core", version: last.core, at: last.at, uptimeSec: last.uptimeSec, rssMb: last.rssMb, message: "TorikBot was stopped without shutting down (killed, out of memory, or a power cut)" });
    ingest();
    beat();
    process.on("exit", markExit);
    // For whoever runs it without looking at the dashboard. Reading this doesn't count as having been shown it.
    if (notice() && !config.told) log("info", notice() === "all"
      ? "Error reports are on: when something goes wrong, TorikBot tells its website, with the address of the Minecraft server. Nothing is sent before someone has seen the notice on the dashboard. Switch it off there, or with TORIKBOT_REPORTS=off in .env"
      : "Error reports will also hold the address of the Minecraft server, once someone has seen the notice on the dashboard. Switch that off there, or on the Errors page");
    if (errorLog) {
      // Errors from before this point (plugins that failed to load, a rolled back update).
      for (const e of errorLog.list({ level: "error", limit: 600 }).reverse()) onEntry(e);
      errorLog.onEntry(onEntry);
    }
    const every = (ms, fn) => { const t = setInterval(fn, ms); t.unref?.(); timers.push(t); };
    every(BEAT_MS, beat);
    every(30000, () => { if (enabled()) cleaner(); });   // remembers players who have left since
    every(SEND_EVERY_MS, () => { send(); });
    return api;
  }
  function stop() { for (const t of timers) clearInterval(t); timers = []; process.removeListener("exit", markExit); markExit(); }

  function ensureId() { if (!config.installId) { config.installId = crypto.randomUUID(); saveConfig(); } }
  function setEnabled(on) {
    if (envSet) throw new Error("Error reports are set by TORIKBOT_REPORTS in .env. Change it there.");
    config.enabled = !!on; config.stopped = false;
    if (on) { if (!config.installId) config.installId = crypto.randomUUID(); }
    else { entries.clear(); spool.take(dir); }   // nothing kept for later after a no
    saveConfig(); flush();
    log("info", `Error reports to the website turned ${on ? "on" : "off"}`);
    return status();
  }
  // The dashboard has shown the notice. Only the first time counts.
  function setTold() { if (!config.told && notice()) { config.told = now(); saveConfig(); } return status(); }
  // Whether the server's address may go along. A no also takes it off what is still waiting.
  function setServer(on) {
    config.server = !!on;
    if (!on) for (const e of entries.values()) { delete e.context?.server; delete e.inflight?.context?.server; }
    saveConfig(); flush();
    log("info", `Error reports ${on ? "now include" : "leave out"} the Minecraft server's address`);
    return status();
  }
  function status() {
    return { enabled: enabled(), server: config.server !== false, notice: notice(), waitsForNotice: enabled() && !maySend(), fixedByEnv: envSet, ready: !!url && allowed(url), stopped: !!config.stopped,
      waiting: [...entries.values()].filter(e => e.count || e.inflight).length, lastTry, lastSentAt, lastError };
  }
  // The newest errors as they would be sent, so the owner can look before anything goes out.
  function preview(list, limit = 20) {
    const clean = cleaner(), out = [], have = new Set();
    for (const e of list) {
      const raw = read(e); if (!raw) continue;
      const r = shape(raw, clean); if (have.has(r.fingerprint)) continue;
      have.add(r.fingerprint); delete r.context; out.push(r); if (out.length >= limit) break;
    }
    return out;
  }
  const api = { start, stop, stopAsked, send, onEntry, record, setEnabled, setServer, setTold, status, preview, previewServer: () => config.server === false ? null : serverAddress(), _entries: entries };
  return api;
}
// "host:port" of a server others can reach. Home network addresses say nothing to anyone else.
function publicAddress({ host, port } = {}) {
  const h = String(host || "").trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) || /\.(local|lan|home|internal|localhost|arpa)$/.test(h)) return null;
  if (/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$/.test(h)) return null;
  return `${h}:${Number(port) || 25565}`;
}
const edition = env => env.TORIKBOT_EDITION || (fs.existsSync("/.dockerenv") ? "docker" : "source");

function routes(app, reporter, errorLog) {
  app.get("/api/settings/reports", (req, res) => res.json(reporter.status()));
  app.get("/api/settings/reports/preview", (req, res) => res.json({ reports: reporter.preview(errorLog.list({ level: "error", limit: 600 })), server: reporter.previewServer() }));
  app.put("/api/settings/reports", (req, res) => {
    const { enabled, server, told } = req.body || {}, ok = v => v === undefined || typeof v === "boolean";
    if (told === true && enabled === undefined && server === undefined) return res.json(reporter.setTold());
    if (!ok(enabled) || !ok(server) || (enabled === undefined && server === undefined)) return res.status(400).json({ error: "enabled and server must be true or false" });
    try {
      if (enabled !== undefined) reporter.setEnabled(enabled);
      res.json(server !== undefined ? reporter.setServer(server) : reporter.status());
    } catch (e) { res.status(409).json({ error: e.message }); }
  });
}
module.exports = { create, routes };
