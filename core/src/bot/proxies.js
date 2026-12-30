// SOCKS5 proxies for the programs without VPN containers (Windows and Linux; vpn.js FEATURE is false
// there). A bot's vpn field holds "proxy:<id>" (one proxy), "proxy:auto" (any of the owner's own) or
// "proxy:free" (any free public one). lane() gives session.js the same functions vpn.js has.
//
// Rules this file keeps:
//  - A bot set to a proxy never connects without one: it waits and says why.
//  - Only the game connection goes through a proxy, and the resource pack the server points the bot to
//    (route-fetch.js; never through a free one). Microsoft sign-in, updates and other downloads don't.
//  - Free public proxies are off until the owner says yes, and only bots set to them use them. Whoever
//    runs one can read and change what a bot sends on servers without Microsoft login.
//  - User names and passwords of proxies stay in the database: never sent to the page, logged or reported.
//  - A bot the server refuses stops (session.js). Nothing here looks for another address for it.
const net = require("net");
const db = require("../database/database");
const { log } = require("../utils/logger");
const route = require("./route");
const socks = require("./socks");
const { ping } = require("./server-ping");
const vpn = require("./vpn");
const bus = require("../threads/bus");

const AUTO = "proxy:auto", FREE = "proxy:free";
const MAX = 1000, MAX_LIST_BYTES = 2 * 1024 * 1024, AT_ONCE = 8, CHECK_MS = 10000;
const RECHECK_MS = 15 * 60000, SOON_MS = 60000;
// ProxyScrape's own copy of its free list, made for programs to download (github.com/proxyscrape/free-proxy-list).
// Its data is "collected from public sources and provided as-is".
const FREE_LIST = "https://cdn.jsdelivr.net/gh/proxyscrape/free-proxy-list@main/proxies/protocols/socks5/data.txt";
const FREE_WANTED = 10, FREE_TRIES = 150, FREE_SLOWEST_MS = 3000, FREE_AGAIN_MS = 10 * 60000;
const PUBLIC_LIST = /free[-_]?prox/i;   // in a list's address: free, whatever was ticked

db.exec(`CREATE TABLE IF NOT EXISTS proxies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL, port INTEGER NOT NULL,
  username TEXT NOT NULL DEFAULT '', password TEXT NOT NULL DEFAULT '',
  free INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new',
  ms INTEGER, error TEXT, checked_at INTEGER,
  UNIQUE(host, port, username)
)`);

const enabled = () => vpn.FEATURE === false;
const setting = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "{}"); } catch { return {}; } };
const save = (key, value) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(value));
const freeOn = () => setting("proxy_free").on === true;

// ---- The list ----
let cache = null;
const changed = () => { cache = null; bus.tell("proxies"); };
bus.on("proxies", () => { cache = null; });   // changed in another thread
function all() {
  if (cache) return cache;
  const rows = db.prepare("SELECT * FROM proxies ORDER BY id").all(), seen = new Map();
  const at = r => `${net.isIPv6(r.host) ? `[${r.host}]` : r.host}:${r.port}`;
  for (const r of rows) seen.set(at(r), (seen.get(at(r)) || 0) + 1);
  // Providers often give one address with a user name per exit, so the name has to tell them apart.
  return cache = rows.map(r => ({ ...r, free: !!r.free, name: seen.get(at(r)) > 1 ? `${at(r)} #${r.id}` : at(r) }));
}
const find = id => all().find(p => p.id === Number(id)) || null;
const usable = free => all().filter(p => p.free === free && p.state !== "dead");

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
function valid({ host, port, username = "", password = "" }) {
  host = String(host ?? "").trim().toLowerCase().replace(/^\[(.*)\]$/, "$1"); port = Number(port);
  username = String(username ?? ""); password = String(password ?? "");
  if (!net.isIPv6(host) && (!HOST.test(host) || host.length > 253)) throw new Error("Enter the proxy's address, like proxy.example.org or an IP address.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("The proxy's port must be a number from 1 to 65535 (often 1080).");
  for (const [v, what] of [[username, "user name"], [password, "password"]]) if (Buffer.byteLength(v) > 255 || /[\u0000-\u001f]/.test(v)) throw new Error(`The proxy's ${what} must be one line, up to 255 characters.`);
  if (password && !username) throw new Error("Enter the user name that goes with the password.");
  return { host, port, username, password };
}
// One line of a list: host:port, host:port:user:password, user:password@host:port, each also with
// socks5:// in front. Other kinds of proxy and anything else give null.
function parseLine(line) {
  let s = line.trim(); const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  if (scheme) { if (!/^socks5h?$/i.test(scheme[1])) return null; s = s.slice(scheme[0].length).replace(/\/+$/, ""); }
  let user = "", pass = "";
  const at = s.lastIndexOf("@"), text = v => { if (!scheme) return v; try { return decodeURIComponent(v); } catch { return v; } };
  if (at >= 0) { const who = s.slice(0, at), c = who.indexOf(":"); user = text(c < 0 ? who : who.slice(0, c)); pass = c < 0 ? "" : text(who.slice(c + 1)); s = s.slice(at + 1); }
  const m = /^(\[[0-9a-f:.]+\]|[^:\s]+):(\d{1,5})(?::([^:]*):(.*))?$/i.exec(s);
  if (!m || (at >= 0 && m[3] !== undefined)) return null;
  try { return valid({ host: m[1], port: m[2], username: m[3] ?? user, password: m[4] ?? pass }); } catch { return null; }
}
function parse(text) {
  const found = new Map(); let skipped = 0;
  for (const line of String(text ?? "").split(/[\r\n]+|\s*[,;]\s+/)) {
    if (!line.trim() || /^\s*(#|\/\/)/.test(line)) continue;
    const p = parseLine(line); if (p) found.set(`${p.host}|${p.port}|${p.username}`, p); else skipped++;
  }
  return { list: [...found.values()], skipped };
}

const needFree = () => { if (!freeOn()) throw new Error("Free public proxies are off. Read what they can see and turn them on first."); };
// Adds checked entries; ones that are there already keep their place (a new password counts). Returns the ids added.
function put(list, free) {
  if (free) needFree();
  const there = db.prepare("SELECT id FROM proxies WHERE host=? AND port=? AND username=?"), ids = [];
  let known = 0, room = MAX - all().length;
  for (const p of list) {
    const old = there.get(p.host, p.port, p.username);
    if (old) { known++; if (p.password) db.prepare("UPDATE proxies SET password=? WHERE id=?").run(p.password, old.id); continue; }
    if (room-- <= 0) break;
    ids.push(Number(db.prepare("INSERT INTO proxies(host,port,username,password,free) VALUES(?,?,?,?,?)").run(p.host, p.port, p.username, p.password, free ? 1 : 0).lastInsertRowid));
  }
  changed();
  return { ids, known, full: room < 0 };
}
function add(input = {}) { const p = valid(input), r = put([p], !!input.free); if (r.full) throw new Error(`The list holds up to ${MAX} proxies.`); if (!r.ids.length) throw new Error("That proxy is in the list already."); check(r.ids); return r.ids[0]; }
function addMany(text, { free = false } = {}) {
  const { list, skipped } = parse(text);
  if (!list.length) throw new Error("No SOCKS5 proxies found. Put one on each line, like 203.0.113.7:1080 or proxy.example.org:1080:user:password.");
  const r = put(list, free); check(r.ids);
  return { added: r.ids.length, known: r.known, skipped, full: r.full };
}

// ---- Lists from the web ----
async function download(url, { fetch = globalThis.fetch } = {}) {
  let res;
  try { res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20000), headers: { "User-Agent": "TorikBot" } }); }
  catch (e) { throw new Error(e.name === "TimeoutError" ? "That address took too long to answer." : "That address could not be reached."); }
  if (!res.ok) throw new Error(`That address answered with an error (HTTP ${res.status}).`);
  const parts = []; let size = 0;
  for await (const chunk of res.body) { size += chunk.length; if (size > MAX_LIST_BYTES) throw new Error("That list is too big (over 2 MB)."); parts.push(chunk); }
  const text = Buffer.concat(parts).toString("utf8");
  if (/^\s*<(!doctype|html|\?xml)/i.test(text)) throw new Error("That address is a web page, not a list. Look for its text (.txt) download or API address.");
  return text;
}
// The address is used once and not kept: a provider's download address often holds a key.
async function importFrom(address, { free = true, fetch } = {}) {
  let url; try { url = new URL(String(address || "").trim()); } catch { throw new Error("Enter the full address of the list, starting with https://."); }
  if (!/^https?:$/.test(url.protocol)) throw new Error("The list's address must start with https:// or http://.");
  if (PUBLIC_LIST.test(url.hostname + url.pathname)) free = true;
  if (free) needFree();
  const { list, skipped } = parse(await download(url.href, { fetch }));
  if (!list.length) throw new Error("There are no SOCKS5 proxies in that list.");
  const r = put(list, free); check(r.ids, { drop: true });
  return { added: r.ids.length, known: r.known, skipped, full: r.full, free };
}

// ---- Checks: does the owner's own Minecraft server answer through it, and how fast ----
const server = () => require("./server-address").get();
async function reach(p) {
  const s = server(); if (!s.host) throw new Error("Set the Minecraft server's address first (Settings → General).");
  const to = await route.resolveServer(s.host, s.port);
  return ping(await socks.open(p, to.host, to.port, CHECK_MS), s.host, to.port, CHECK_MS);
}
let work = null;         // { total, done, working, note } of the round of checks under way or the last one
let queue = Promise.resolve();
const pinned = id => bots().some(b => b.vpn === `proxy:${id}`);
let bots = () => [];     // [{ id, vpn, enabled, vpnActive }], set by start()
const remove = id => { db.prepare("DELETE FROM proxies WHERE id=?").run(id); changed(); };
function note(id, state, ms, error) { db.prepare("UPDATE proxies SET state=?, ms=?, error=?, checked_at=? WHERE id=?").run(state, ms, error, Date.now(), id); changed(); }

// Runs fn(proxy) for each, a few at once, until stop() says so.
async function each(list, fn, stop = () => false) {
  const todo = list.slice();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (todo.length && !stop()) await fn(todo.shift()); }));
}
// drop: ones that don't work leave the list (free ones always do, unless a bot is set to that one).
// When none of them works, the server or this PC's own connection is the likelier cause, so nothing that
// worked before is dropped or skipped for it.
function check(ids, { drop = false } = {}) {
  const run = async () => {
    const list = (ids || all().map(p => p.id)).map(find).filter(Boolean);
    if (!list.length) return;
    const round = work = { running: true, total: list.length, done: 0, working: 0, note: null }, failed = [];
    if (!server().host) { round.running = false; round.note = "Set the Minecraft server's address first (Settings → General)."; return; }
    await each(list, async p => {
      try { const ms = await reach(p); picker.markUp(p.name); round.working++; note(p.id, "ok", ms, null); } catch (e) { failed.push([p, e.message]); }
      round.done++;
    });
    const doubt = !round.working && list.some(p => p.state === "ok");
    let dropped = 0;
    for (const [p, why] of failed) {
      if (!find(p.id)) continue;
      if (doubt) note(p.id, p.state, p.ms, why);
      else if ((drop || p.free) && !pinned(p.id)) { remove(p.id); dropped++; }
      else note(p.id, "dead", null, why);
    }
    round.running = false;
    round.note = doubt ? "None of them reached the Minecraft server, so the server may be down. Nothing was removed." : `${round.working} of ${round.total} reached the Minecraft server${dropped ? `; ${dropped} that didn't ${dropped === 1 ? "was" : "were"} removed` : ""}.`;
    log("info", `Proxies checked: ${round.note}`);
  };
  return queue = queue.then(run).catch(e => { if (work) { work.running = false; work.note = "The check stopped. Try again."; } log("warn", `Proxy check stopped: ${e.message}`); });
}

// Finds free proxies that work: tries the newest list in a random order until enough do.
let freeAt = 0;
async function findFree({ fetch } = {}) {
  needFree();
  freeAt = Date.now();
  let text;   // a list that can't be read is told to the caller and shown on the page; the rest goes on by itself
  try { text = await download(FREE_LIST, { fetch }); }
  catch (e) { if (!work?.running) work = { running: false, total: 0, done: 0, working: 0, note: `The list of free proxies could not be read: ${e.message}` }; throw e; }
  queue = queue.then(async () => {
    const have = new Set(all().map(p => `${p.host}|${p.port}`)), list = parse(text).list.filter(p => !have.has(`${p.host}|${p.port}`));
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    list.length = Math.min(list.length, FREE_TRIES);
    const round = work = { running: true, total: list.length, done: 0, working: 0, note: null };
    if (!server().host) { round.running = false; round.note = "Set the Minecraft server's address first (Settings → General)."; return; }
    await each(list, async p => {
      try {
        const ms = await reach({ ...p, name: p.host });
        if (ms <= FREE_SLOWEST_MS && round.working < FREE_WANTED && freeOn()) { const { ids } = put([p], true); if (ids.length) { note(ids[0], "ok", ms, null); round.working++; } }
      } catch {}
      round.done++;
    }, () => round.working >= FREE_WANTED || !freeOn());
    round.running = false;
    round.note = round.working ? `Added ${round.working} free proxies that reach the Minecraft server (tried ${round.done}).` : `None of the ${round.done} free proxies tried reached the Minecraft server. Try again later.`;
    log("info", round.note);
  }).catch(e => { if (work) { work.running = false; work.note = "The search stopped. Try again."; } log("warn", `Free proxy search stopped: ${e.message}`); });
}
// Free proxies die within hours: when a bot finds none that works, look for new ones.
function refill() { if (freeOn() && Date.now() - freeAt > FREE_AGAIN_MS) findFree().catch(e => log("warn", `Free proxies: ${e.message}`)); }

// agreed: the owner read the warning on the page. Off removes the free ones; bots set to them wait.
function setFree({ on, agreed } = {}) {
  if (on && !agreed) throw new Error("Read the warning and confirm it first.");
  save("proxy_free", { on: !!on, agreedAt: on ? new Date().toISOString() : null });
  if (!on) { db.prepare("DELETE FROM proxies WHERE free=1").run(); changed(); freeAt = 0; }
  log("info", `Free public proxies ${on ? "on" : "off"}`);
}

// ---- Choosing one for a bot ----
const picker = route.createPicker({ kind: "Proxy", list: all });
const POLICY = "proxy_policy";
function setPolicy({ perProxy, overflow } = {}) {
  const n = Number(perProxy); if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error("Bots per proxy must be a whole number from 0 (no limit) to 100.");
  save(POLICY, { perProxy: n, overflow: overflow !== false }); loadPolicy();
}
const loadPolicy = () => { const p = setting(POLICY); picker.setPolicy({ perVpn: p.perProxy, overflow: p.overflow }); };
loadPolicy();
const getPolicy = () => { const p = picker.getPolicy(); return { perProxy: p.perVpn, overflow: p.overflow }; };

const owns = value => typeof value === "string" && value.startsWith("proxy:");
const isFree = value => value === FREE || (owns(value) && !!find(value.slice(6))?.free);
// Throws when a bot can't be set to this.
function validate(value) {
  if (!enabled()) throw new Error("This version of TorikBot uses VPNs, not proxies.");
  if (value === FREE) return needFree();
  if (value === AUTO) { if (!all().some(p => !p.free)) throw new Error("Add a proxy first (Settings → Proxies)."); return; }
  if (!find(value.slice(6))) throw new Error("That proxy is no longer in the list.");
}
async function connect(p, host, port) {
  try { const s = await socks.open(p, host, port); picker.markUp(p.name); return s; }
  catch (e) { if (e.proxyDown) picker.markDown(p.name, Date.now(), e.message.replace(`Proxy ${p.name} `, "")); throw e; }
}
let soonAt = 0;
function recheckSoon() { if (Date.now() - soonAt > SOON_MS && !work?.running) { soonAt = Date.now(); check(all().filter(p => !p.free && p.state === "dead").map(p => p.id)); } }
// What session.js uses in place of vpn.js for a bot whose vpn field is ours, or null.
function lane(value) {
  if (!owns(value)) return null;
  const free = value === FREE, among = () => value === AUTO || (free && freeOn()) ? usable(free) : [];
  return {
    ...picker, KIND: "Proxy", AUTO: value === AUTO || free ? value : null, stuckSeconds: vpn.stuckSeconds,
    find: v => { const p = find(v.slice(6)); return p && (!p.free || freeOn()) ? p : null; },
    pick: botId => { const list = among(), p = picker.pick(botId, { among: list }); if (free && !list.some(x => !picker.downUntil(x.name))) refill(); return p; },
    // The same proxy again, after the server (not the proxy) ended the connection.
    stillGood: name => among().find(p => p.name === name) || null,
    waiting: botId => {
      if (free ? !freeOn() : !all().some(p => !p.free)) return null;
      const list = among();
      if (picker.full(botId, list)) return { status: "waiting_for_proxy", error: `Every proxy already has ${picker.getPolicy().perVpn} bot(s). Waiting for a free place (or allow more in Settings → Proxies).` };
      if (list.length) return null;
      if (free) refill(); else recheckSoon();
      return { status: "waiting_for_proxy", error: `${free ? "No free proxy works right now; TorikBot looks for new ones." : "None of your proxies works right now."} The bot waits, and doesn't join from your own address.` };
    },
    missing: v => v === FREE ? "Free public proxies are off. Turn them on in Settings → Proxies, or pick something else for this bot on the Bots page."
      : v === AUTO ? "This bot is set to use any of your proxies, but there are none. Add one in Settings → Proxies, or pick None on the Bots page."
      : "The proxy this bot was set to is no longer in the list. Pick another one, or None, on the Bots page.",
    // For what the server offers to download. It never marks the proxy down: some only allow the game's port.
    open: p => p.free ? null : (host, port) => socks.open(p, host, port),
    connector: (p, host, port) => route.connector((h, n) => connect(p, h, n), host, port)
  };
}

// ---- What the dashboard sees: never a password, and only whether a user name is saved ----
function view() {
  const list = bots();
  return {
    proxies: all().map(p => ({ id: p.id, value: `proxy:${p.id}`, name: p.name, free: p.free, login: !!p.username, state: p.state, ms: p.ms, error: p.error, checkedAt: p.checked_at,
      down: p.state !== "dead" && !!picker.downUntil(p.name), bots: list.filter(b => owns(b.vpn) && b.vpnActive === p.name).map(b => b.name), pinned: list.filter(b => b.vpn === `proxy:${p.id}`).map(b => b.name) })),
    policy: getPolicy(), free: freeOn(), work: work && { ...work }, server: !!server().host
  };
}
// The choices for a bot, for the lists on the Bots page.
function choices() {
  const list = all(), own = list.filter(p => !p.free), free = freeOn();
  return [...(own.length ? [{ value: AUTO, label: "Any of my proxies (auto)" }] : []), ...(free ? [{ value: FREE, label: "Any free public proxy (auto)", free: true }] : []),
    ...list.map(p => ({ value: `proxy:${p.id}`, label: `${p.name}${p.free ? " (free)" : ""}${p.state === "dead" ? " (not working)" : ""}`, free: p.free }))];
}
const removeDead = () => { const gone = all().filter(p => p.state === "dead" && !pinned(p.id)); for (const p of gone) remove(p.id); return gone.length; };
// Words that must not leave this PC in an error report.
const words = () => all().flatMap(p => [p.name, p.host, p.username, p.password]).filter(s => s && s.length > 2);

// getBots(): the bots with their state. Proxies are checked again every 15 minutes while a bot that is
// logged in uses one; those that carry a bot right now are known to work.
function start(getBots) {
  bots = getBots;
  const t = setInterval(() => {
    const using = bots().filter(b => b.enabled && owns(b.vpn)); if (!using.length || work?.running) return;
    const busy = new Set(using.map(b => b.vpnActive).filter(Boolean)), wanted = new Set(using.map(b => b.vpn));
    const ids = all().filter(p => !busy.has(p.name) && (wanted.has(`proxy:${p.id}`) || wanted.has(p.free ? FREE : AUTO))).map(p => p.id);
    if (ids.length) check(ids);
  }, RECHECK_MS);
  t.unref?.();
}

module.exports = { AUTO, FREE, FREE_LIST, enabled, freeOn, setFree, owns, isFree, validate, lane, list: all, find, parse, add, addMany, importFrom, findFree, check, remove, idle: () => queue,
  removeDead, setPolicy, getPolicy, view, choices, words, start, _picker: picker };
