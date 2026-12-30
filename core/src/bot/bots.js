// Bot accounts. Every account gets its own Minecraft session; one of them is the
// "storage bot", the one the task queue and plugins act through (see connection.js).
const { EventEmitter } = require("events");
const crypto = require("crypto");
const db = require("../database/database");
const settings = require("../config/settings");
const { log } = require("../utils/logger");
const { createSession } = require("./session");
const vpn = require("./vpn");
const proxies = require("./proxies");
const switches = require("../utils/core-switches");

db.exec(`CREATE TABLE IF NOT EXISTS bots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  auth TEXT NOT NULL DEFAULT 'microsoft',
  vpn TEXT,
  auto_start INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
// Auto-login for offline-mode ("cracked") servers with a login screen.
// The password is kept here, server-side only: it is never sent to the browser or logged.
{
  const cols = new Set(db.prepare("PRAGMA table_info(bots)").all().map(c => c.name));
  if (!cols.has("login_password")) db.exec("ALTER TABLE bots ADD COLUMN login_password TEXT");
  if (!cols.has("login_button")) db.exec("ALTER TABLE bots ADD COLUMN login_button TEXT");
  if (!cols.has("login_command")) db.exec("ALTER TABLE bots ADD COLUMN login_command TEXT");
  // A new password the server hasn't confirmed yet (ownPassword below).
  if (!cols.has("login_password_next")) db.exec("ALTER TABLE bots ADD COLUMN login_password_next TEXT");
  // Accounts made by "Generate new cracked account": register on first join, then log in.
  if (!cols.has("needs_register")) db.exec("ALTER TABLE bots ADD COLUMN needs_register INTEGER NOT NULL DEFAULT 0");
  if (!cols.has("register_command")) db.exec("ALTER TABLE bots ADD COLUMN register_command TEXT");
}
// A fresh install starts with the account from .env, as before.
if (!db.prepare("SELECT id FROM bots LIMIT 1").get() && settings.username) {
  db.prepare("INSERT INTO bots(name,username,auth,auto_start) VALUES(?,?,?,?)").run(settings.username, settings.username, settings.auth, settings.autoStart ? 1 : 0);
}

const events = new EventEmitter();       // "state" (state), "chat" (botId, entry), "chat-cleared" (botId), "storage-bot" (id)
const sessions = new Map();               // id -> session
const vetoes = [];
const connectHooks = [];                  // fn(mineflayerBot, { id, name }) for every new connection of every bot                        // fn(fromId, toId) -> error string | null

const AUTH = ["microsoft", "offline"];
const row = id => db.prepare("SELECT * FROM bots WHERE id=?").get(id);
const toAccount = r => ({ id: r.id, name: r.name, username: r.username, auth: r.auth, vpn: r.vpn || null, autoStart: !!r.auto_start,
  loginPassword: r.login_password || "", loginButton: r.login_button || "", loginCommand: r.login_command || "",
  loginPasswordNext: r.login_password_next || "", needsRegister: !!r.needs_register, registerCommand: r.register_command || "" });
// What the dashboard may see of an account: never the password itself.
const publicAccount = a => { const { loginPassword, loginPasswordNext, registerCommand, ...rest } = a; return { ...rest, hasLoginPassword: !!loginPassword }; };

// Bots in several threads (threads/hub.js): one that another thread runs has a stand-in here, and
// every thread hears when an account changed.
const place = require("../threads/place"), bus = require("../threads/bus");
const tellChanged = id => bus.tell("account", { id: Number(id) });
function attach(r) {
  const session = place.here(r.id) ? createSession(toAccount(r)) : place.far(toAccount(r));
  session.events.on("state", state => events.emit("state", state));
  session.events.on("chat", entry => events.emit("chat", r.id, entry));
  session.events.on("chat-cleared", () => events.emit("chat-cleared", r.id));
  session.events.on("registered", () => { db.prepare("UPDATE bots SET needs_register=0 WHERE id=?").run(r.id); tellChanged(r.id); log("info", `[${session.account.name}] Account registered; it logs in normally from now on`); events.emit("roles-changed"); });
  // taken: the server took the new password (it is the one from now on); otherwise the old one still works.
  session.events.on("password-changed", taken => {
    db.prepare(`UPDATE bots SET ${taken ? "login_password=login_password_next, " : ""}login_password_next=NULL WHERE id=?`).run(r.id); tellChanged(r.id);
    Object.assign(session.account, { ...(taken ? { loginPassword: session.account.loginPasswordNext } : {}), loginPasswordNext: "" });
    log("info", `[${session.account.name}] ${taken ? "Its new password works; the old one is forgotten" : "The server kept the old password"}`);
  });
  // Account limit: switch the bot off (it stays in the list, with the reason on its card).
  session.events.on("register-refused", () => { db.prepare("UPDATE bots SET auto_start=0 WHERE id=?").run(r.id); tellChanged(r.id); session.account.autoStart = false; events.emit("roles-changed"); });
  session.events.on("connected", bot => { for (const fn of connectHooks) { try { fn(bot, { id: session.id, name: session.account.name }); } catch (e) { log("warn", `Plugin connection hook failed: ${e.message}`); } } });
  sessions.set(r.id, session);
  return session;
}
for (const r of db.prepare("SELECT * FROM bots ORDER BY id").all()) attach(r);
// Another thread changed, added or removed a bot's account.
bus.on("account", ({ id }) => {
  const r = row(id), s = sessions.get(id);
  if (!r) { if (s) { s.stop(); sessions.delete(id); events.emit("roles-changed"); } return; }
  if (!s) { attach(r); events.emit("roles-changed"); return; }
  s.update(toAccount(r));
});
// The bot goes on in another thread from now on, or here (place.here says which). It left before that.
function rehost(id) { const r = row(id), old = sessions.get(Number(id)); if (!r || !old || !!old.far !== place.here(id)) return old || null; if (!old.far && old.getState().enabled) old.stop(); old.events.removeAllListeners(); const s = attach(r); events.emit("state", s.getState()); return s; }

// Bots of another storage (storages/index.js) never become the main storage's bot by default.
let elsewhere = () => false;
function setElsewhere(fn) { elsewhere = fn; }
function storageBotId() {
  const saved = Number(db.prepare("SELECT value FROM settings WHERE key='storage_bot_id'").get()?.value);
  if (sessions.has(saved)) return saved;
  const first = [...sessions.keys()].find(id => !elsewhere(id)) ?? null;
  return first;
}
Object.assign(place, { rehost, joinInTurn });   // for threads/hub.js and group.js
function get(id) { return sessions.get(Number(id)) || null; }
// Storage helpers (rc.65): extra bots that share the storage work with the storage bot. Each
// runs its own lane of the task queue; plugins split the work so they never use the same chest
// at once. Settings key storage_helper_ids (JSON list of bot ids).
const helperVetoes = [];
function storageHelperIds() {
  let ids = [];
  try { ids = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='storage_helper_ids'").get()?.value || "[]"); } catch {}
  const primary = storageBotId();
  return [...new Set((Array.isArray(ids) ? ids : []).map(Number))].filter(id => sessions.has(id) && id !== primary);
}
// The storage bot first, then its helpers.
function storageBotIds() { const p = storageBotId(); return p == null ? [] : [p, ...storageHelperIds()]; }
const isStorageBot = id => storageBotIds().includes(Number(id));
// fn(id, on) returns an error string to refuse (e.g. the bot has another job, or carries items
// mid-transfer).
function addStorageHelperVeto(fn) { helperVetoes.push(fn); }
function setStorageHelper(id, on) {
  const session = get(id); if (!session) throw new Error("No such bot");
  if (session.id === storageBotId()) throw new Error("This is the storage bot already.");
  const ids = storageHelperIds();
  if (!!on === ids.includes(session.id)) return session;
  for (const veto of helperVetoes) { let reason = null; try { reason = veto(session.id, !!on); } catch (e) { reason = e.message; } if (reason) throw new Error(reason); }
  const next = on ? [...ids, session.id] : ids.filter(x => x !== session.id);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_helper_ids',?)").run(JSON.stringify(next));
  log("info", `${session.account.name} ${on ? "now helps the storage bot" : "no longer helps the storage bot"}`);
  events.emit("storage-helpers", next);
  events.emit("roles-changed");
  return session;
}
function storageBot() { const id = storageBotId(); return id == null ? null : sessions.get(id); }

function validate(input, currentId) {
  const name = String(input.name ?? "").trim();
  const username = String(input.username ?? "").trim();
  if (!/^[\w .-]{1,32}$/.test(name)) throw new Error("Give the bot a name: up to 32 letters, numbers, spaces, dots, dashes or underscores.");
  if (!username || username.length > 64) throw new Error("Enter the Minecraft account (Microsoft email or username).");
  const auth = String(input.auth || "microsoft");
  if (!AUTH.includes(auth)) throw new Error("Login type must be microsoft or offline.");
  const vpnName = input.vpn ? String(input.vpn) : null;
  if (proxies.owns(vpnName)) { if (vpnName !== get(currentId)?.account.vpn) proxies.validate(vpnName); }
  else if (vpnName === vpn.AUTO) { if (!vpn.list().length) throw new Error("No VPNs are set up on this server yet, so there is nothing to pick from."); }
  else if (vpnName && !vpn.find(vpnName)) throw new Error(`VPN "${vpnName}" is not set up on this server.`);
  const clash = db.prepare("SELECT id FROM bots WHERE name=? AND id IS NOT ?").get(name, currentId ?? null);
  if (clash) throw new Error(`A bot named ${name} already exists.`);
  // loginPassword: undefined keeps the saved one, "" clears it.
  const loginPassword = input.loginPassword === undefined ? undefined : String(input.loginPassword);
  if (loginPassword && (loginPassword.length > 100 || /[\r\n\u0000-\u001f]/.test(loginPassword))) throw new Error("The login password must be one line, up to 100 characters.");
  const loginButton = String(input.loginButton ?? "").trim().slice(0, 64);
  const loginCommand = String(input.loginCommand ?? "").trim();
  if (loginCommand && (!loginCommand.includes("{password}") || loginCommand.length > 200)) throw new Error("The login message must contain {password}, for example /login {password}.");
  return { name, username, auth, vpn: vpnName, auto_start: input.autoStart === false ? 0 : 1, login_password: loginPassword, login_button: loginButton || null, login_command: loginCommand || null };
}

// Roles decide which pages a bot gets in the dashboard. Core gives the storage bot the
// "storage" role; plugins add their own with addRoleProvider(fn): fn({ id, name, username })
// returns a role name, a list of them, or nothing. Call rolesChanged() when they change.
const roleProviders = [];
// rc.85 (2026-12-26): list() was 12% of all CPU in the live profile (20 bots). Combat and
// gathering call it on every tick, and every call asked each role provider (12 plugins) about
// every bot, each one reading and parsing its settings again. A bot's roles are now kept until
// rolesChanged(), a settings write (db.settingsVersion, rc.83), a provider added or removed, a
// change of storage bot or helpers, or a rename; and for 1 s at most, so a provider that changes
// without saying so still shows within a second.
const ROLE_TTL_MS = 1000;
let roleGen = 0, roleKey = null, roleAt = 0, roleMemo = new Map();
function addRoleProvider(fn) { roleProviders.push(fn); roleGen++; return () => { const i = roleProviders.indexOf(fn); if (i >= 0) { roleProviders.splice(i, 1); roleGen++; } }; }
function rolesFor(s, storageId, helpers = storageHelperIds()) {
  const roles = s.id === storageId ? ["storage"] : helpers.includes(s.id) ? ["storage-helper"] : [];
  for (const fn of roleProviders) {
    try { for (const r of [].concat(fn({ id: s.id, name: s.account.name, username: s.account.username }) || [])) if (typeof r === "string" && r && !roles.includes(r)) roles.push(r); }
    catch {}
  }
  return roles;
}
function cachedRoles(s, storageId, helpers) {
  if (!switches.on.roleCache) return rolesFor(s, storageId, helpers);   // rc.90: core_role_cache = off
  const key = `${roleGen}|${db.settingsVersion ?? "-"}|${storageId}|${helpers.join(",")}`, now = Date.now();
  if (key !== roleKey || now - roleAt >= ROLE_TTL_MS) { roleMemo = new Map(); roleKey = key; roleAt = now; }
  const a = s.account, hit = roleMemo.get(s.id);
  if (hit && hit.name === a.name && hit.username === a.username) return hit.roles.slice();
  const roles = rolesFor(s, storageId, helpers);
  roleMemo.set(s.id, { name: a.name, username: a.username, roles });
  return roles.slice();
}
const rolesChanged = () => { roleGen++; events.emit("roles-changed"); };
// rc.89 (2026-12-26): a bot's state (position, the block under it, health...) is built when it is
// first read, not for every bot on every list(). Most callers look for one bot
// (list().find(b => b.id === id), about 40 times a second from Gathering alone), and building every
// bot's state read the block under it each time (1.2% of all CPU in the 12-26 profile). The entry
// looks the same to every reader: state is an own, enumerable property (JSON and spreads include it)
// and reads the same object every time once read; assigning to it works as before.
function lazyState(entry, s) {
  const fix = v => { Object.defineProperty(entry, "state", { value: v, writable: true, enumerable: true, configurable: true }); return v; };
  Object.defineProperty(entry, "state", { enumerable: true, configurable: true, get: () => fix(s.getState()), set: fix });
  return entry;
}
// rc.90: core_lazy_state = off builds every state at once again.
function list() {
  const storageId = storageBotId(), helpers = storageHelperIds(), lazy = switches.on.lazyState;
  return [...sessions.values()].map(s => {
    const entry = { ...publicAccount(s.account), storageBot: s.id === storageId, storageHelper: helpers.includes(s.id), roles: cachedRoles(s, storageId, helpers) };
    if (lazy) return lazyState(entry, s);
    entry.state = s.getState();
    return entry;
  });
}
function add(input) {
  const v = validate(input);
  const id = db.prepare("INSERT INTO bots(name,username,auth,vpn,auto_start,login_password,login_button,login_command) VALUES(?,?,?,?,?,?,?,?)").run(v.name, v.username, v.auth, v.vpn, v.auto_start, v.login_password || null, v.login_button, v.login_command).lastInsertRowid;
  const session = attach(row(Number(id)));
  log("info", `Bot added: ${v.name}${v.vpn && !proxies.owns(v.vpn) ? ` (VPN ${v.vpn})` : ""}`);
  if (sessions.size === 1) events.emit("storage-bot", session.id);
  session.events.emit("state", session.getState()); tellChanged(id);
  return place.claim(id) ? rehost(id) : session;   // a bot that a thread made runs in that thread
}
function update(id, input) {
  const session = get(id); if (!session) throw new Error("No such bot");
  const { loginPassword: _saved, loginPasswordNext: _next, ...known } = session.account;
  const v = validate({ ...known, ...input }, session.id);
  db.prepare("UPDATE bots SET name=?,username=?,auth=?,vpn=?,auto_start=?,login_button=?,login_command=? WHERE id=?").run(v.name, v.username, v.auth, v.vpn, v.auto_start, v.login_button, v.login_command, session.id);
  if (v.login_password !== undefined) db.prepare("UPDATE bots SET login_password=?, login_password_next=NULL WHERE id=?").run(v.login_password || null, session.id);
  const reconnect = session.getState().enabled && (v.username !== session.account.username || v.auth !== session.account.auth || v.vpn !== session.account.vpn);
  session.update(toAccount(row(session.id))); tellChanged(session.id);
  if (reconnect) { session.stop(); session.start(); }
  return session;
}
function canChangeStorageBot(fromId, toId) {
  for (const veto of vetoes) { const reason = veto(fromId, toId); if (reason) return reason; }
  return null;
}
function remove(id) {
  const session = get(id); if (!session) throw new Error("No such bot");
  if (session.id === storageBotId() && sessions.size > 1) {
    const reason = canChangeStorageBot(session.id, null);
    if (reason) throw new Error(reason);
  }
  session.stop();
  sessions.delete(session.id);
  db.prepare("DELETE FROM bots WHERE id=?").run(session.id); tellChanged(session.id);
  log("info", `Bot removed: ${session.account.name}`);
  events.emit("storage-bot", storageBotId());
  return true;
}
function setStorageBot(id) {
  const session = get(id); if (!session) throw new Error("No such bot");
  const from = storageBotId();
  if (from === session.id) return session;
  const reason = canChangeStorageBot(from, session.id);
  if (reason) throw new Error(reason);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_bot_id',?)").run(String(session.id));
  // A helper made the storage bot stops being a helper; the old storage bot doesn't become one.
  log("info", `Storage bot is now ${session.account.name}`);
  events.emit("storage-bot", session.id);
  return session;
}
// Core and plugins can refuse a storage-bot change (e.g. while items are mid-transfer).
function addStorageBotVeto(fn) { vetoes.push(fn); }
// Plugins: run fn for every new Minecraft connection of every bot.
function onConnect(fn) { connectHooks.push(fn); }
// Plugins: post a line to one bot's dashboard console.
function notify(id, text, kind = "alert") { return get(id)?.notice(require("../system/secret-places").hide(String(text)), kind) || null; }
// Bots join and leave one at a time with a random gap, so the server doesn't see them
// all appear or vanish at once. The range is set on the Manage bots page.
const envNum = (v, d) => Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d;
function staggerRange() {
  const def = { min: envNum(process.env.BOT_STAGGER_MIN_SECONDS, 3), max: envNum(process.env.BOT_STAGGER_MAX_SECONDS, 8) };
  try { return { ...def, ...JSON.parse(db.prepare("SELECT value FROM settings WHERE key='bot_stagger'").get()?.value || "{}") }; } catch { return def; }
}
function setStaggerRange(input = {}) {
  const min = Number(input.min), max = Number(input.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max > 120 || min > max) throw new Error("Use seconds from 0 to 120, with the first number no bigger than the second.");
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('bot_stagger',?)").run(JSON.stringify({ min, max }));
  return staggerRange();
}
// Random gaps (ms) for n bots: none before the first one. Scaled down to fit maxTotalMs.
function gaps(n, maxTotalMs = Infinity, random = Math.random) {
  const { min, max } = staggerRange();
  const out = Array.from({ length: n }, (_, i) => i === 0 ? 0 : (min + random() * (max - min)) * 1000);
  const total = out.reduce((a, b) => a + b, 0);
  return total > maxTotalMs ? out.map(g => g * maxTotalMs / total) : out;
}
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// rc.125: bots a plugin wants left where they are (stash holder: a bot parked in a stash joins only for
// a trip). fn(id) -> true or a reason. "Log in all", the login times and the start of the program pass
// them by; the bot's own Log in switch still works.
const stayOuts = [];
function addStayOut(fn) { stayOuts.push(fn); }
const staysOut = id => stayOuts.some(fn => { try { return !!fn(id); } catch { return false; } });
const starting = new Set();   // the rounds of joins under way
function autoStart() { return joinInTurn([...sessions.values()].filter(s => s.account.autoStart && !staysOut(s.id)), s => s.account.autoStart); }
// A server address was set: the bots that were waiting for one join now, one at a time. Only what was
// running joins again, whatever its "Log in" switch says, and not when somebody stops it while it waits its turn.
function serverSet() {
  const running = [...sessions.values()].filter(s => { const now = s.getState(); return now.enabled && now.status === "needs_configuration"; });
  for (const s of running) s.stop();
  const stops = new Map(running.map(s => [s, s.stops()]));
  return joinInTurn(running, s => s.stops() === stops.get(s));
}
// still(session): may it join, asked when its turn comes?
async function joinInTurn(chosen, still) {
  const wanted = shuffle(chosen);
  const delays = gaps(wanted.length);
  const run = { cancelled: false };
  starting.add(run);
  for (let i = 0; i < wanted.length && !run.cancelled; i++) {
    if (delays[i]) { log("info", `Next bot joins in ${Math.round(delays[i] / 1000)}s (${i + 1} of ${wanted.length})`); await sleep(delays[i]); }
    if (run.cancelled) break;
    const s = sessions.get(wanted[i].id);   // may have moved to another thread meanwhile (rehost)
    if (s && still(wanted[i]) && s.getState().status === "offline") s.start();
  }
  starting.delete(run);
}
// Disconnect every bot. staggered: one at a time with random gaps, all within maxTotalMs.
async function stopAll(options = {}) { return stopSessions([...sessions.values()], options); }
async function stopSessions(all, { staggered = false, maxTotalMs = Infinity } = {}) {
  for (const run of starting) run.cancelled = true;
  const inGame = s => !!s.getBot() || (!!s.far && !/^(offline|needs_configuration|waiting)/.test(s.getState().status));
  const connected = shuffle(all.filter(inGame));
  for (const s of all) if (!connected.includes(s)) s.stop();   // not in game: just stop reconnecting
  if (!staggered) { for (const s of connected) s.stop(); return; }
  // Nothing steers the bots any more while they wait for their turn, and one in water sinks: three drowned
  // like that in one restart (2026-12-29). So those leave first, and swim up until then.
  const swims = s => { if (s.far) return !!s.swims; try { const e = s.getBot()?.entity; return !!(e?.isInWater || e?.isInLava); } catch { return false; } };
  connected.sort((a, b) => swims(b) - swims(a));
  const up = () => { for (const s of connected) if (!s.far && swims(s)) try { s.getBot().setControlState("jump", true); } catch {} };
  up(); const swim = setInterval(up, 500); swim.unref?.();
  try {
    const delays = gaps(connected.length, maxTotalMs);
    for (let i = 0; i < connected.length; i++) {
      if (delays[i]) await sleep(delays[i]);
      log("info", `[${connected[i].account.name}] Leaving the server (${i + 1} of ${connected.length})`);
      connected[i].stop();
    }
  } finally { clearInterval(swim); }
}

// The dashboard's "Log in" switch: on saves autoStart and joins now, off saves it and leaves.
// The choice sticks, so after a restart only the bots that are switched on join.
function setLogin(id, on) {
  const session = get(id); if (!session) throw new Error("No such bot");
  if (session.account.autoStart !== !!on) update(session.id, { autoStart: !!on });
  if (on) { if (!session.getState().enabled) session.start(); } else session.stop();
  return session;
}
// For a plugin's trip (rc.125): joins or leaves now and leaves the Log in switch as it is. forGood: also
// switches it off, so the bot isn't back after a restart.
function visit(id, on, { forGood = false } = {}) {
  const session = get(id); if (!session) throw new Error("No such bot");
  if (forGood && session.account.autoStart) update(session.id, { autoStart: false });
  if (on) { if (!session.getState().enabled) session.start(); } else session.stop();
  events.emit("roles-changed");
  return session;
}
// Several bots at once (default: all), joining or leaving one at a time with the usual gaps.
async function setLoginMany(ids, on) {
  const chosen = (ids ? ids.map(get).filter(Boolean) : [...sessions.values()]).filter(s => !on || !staysOut(s.id));
  for (const s of chosen) if (s.account.autoStart !== !!on) update(s.id, { autoStart: !!on });
  if (on) return autoStart();
  return stopSessions(chosen, { staggered: true });
}

// ---- Generate new cracked account ----
// Defaults live in settings key new_account_defaults. The password never leaves the server.
const NEW_KEY = "new_account_defaults";
function newAccountDefaultsRaw() {
  try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(NEW_KEY)?.value || "{}"); } catch { return {}; }
}
function newAccountDefaults() {
  const d = newAccountDefaultsRaw();
  return { hasPassword: !!d.password, registerCommand: d.registerCommand || "", loginCommand: d.loginCommand || "", loginButton: d.loginButton || "",
    defaultRegisterCommand: require("./auto-login").DEFAULT_REGISTER_COMMAND, defaultLoginCommand: require("./auto-login").DEFAULT_COMMAND };
}
function checkPassword(pw) {
  if (pw.length < 4 || pw.length > 100) throw new Error("The password must be 4 to 100 characters.");
  if (/\s|[\u0000-\u001f]/.test(pw)) throw new Error("The password can't contain spaces (it is sent as /register password password).");
}
function setNewAccountDefaults(input = {}) {
  const d = newAccountDefaultsRaw();
  if (input.password !== undefined) { const pw = String(input.password); if (pw) checkPassword(pw); d.password = pw || undefined; }
  for (const [k, needs] of [["registerCommand", "{password}"], ["loginCommand", "{password}"], ["loginButton", null]]) {
    if (input[k] === undefined) continue;
    const v = String(input[k] ?? "").trim().slice(0, 200);
    if (v && needs && !v.includes(needs)) throw new Error(`The ${k === "registerCommand" ? "register" : "login"} message must contain {password}.`);
    d[k] = v || undefined;
  }
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(NEW_KEY, JSON.stringify(d));
  return newAccountDefaults();
}
// Random English-sounding Minecraft names (see names.js).
const { randomUsername } = require("./names");
const nameTaken = n => !!db.prepare("SELECT id FROM bots WHERE lower(name)=lower(?) OR lower(username)=lower(?)").get(n, n);
function freshUsername() { for (let i = 0; i < 50; i++) { const n = randomUsername(); if (!nameTaken(n)) return n; } throw new Error("Could not find a free name; try again."); }
const randomPassword = () => { const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"; return Array.from({ length: 16 }, () => abc[crypto.randomInt(abc.length)]).join(""); };
// ---- Passwords and free proxies ----
// Whoever runs a free proxy can read the login password of a bot that uses it. When other bots (or the
// default for new accounts) have the same one, that opens them too.
function sharesPassword(id, password) {
  return !!password && (newAccountDefaultsRaw().password === password || [...sessions.values()].some(s => s.id !== id && s.account.loginPassword === password));
}
// The question to ask first when this change would send a shared password through a free proxy, else null.
function freeProxyQuestion(input, id = null) {
  const now = id == null ? {} : get(id)?.account || {};
  if (!proxies.isFree(input.vpn) || proxies.isFree(now.vpn) || (input.auth || now.auth) !== "offline") return null;
  return sharesPassword(id, input.loginPassword || now.loginPassword) ? "Whoever runs a free proxy can read this bot's login password, and it is also the password of other bots or your default for new accounts." : null;
}
// Gives a bot a random password of its own. An account that is registered has to change it on the server,
// so the bot must be in the game, and not through a free proxy.
async function ownPassword(id) {
  const s = get(id); if (!s) throw new Error("No such bot");
  const a = s.account, next = randomPassword();
  if (a.auth !== "offline" || !a.loginPassword) throw new Error("This bot has no login password.");
  const store = v => { db.prepare("UPDATE bots SET login_password_next=? WHERE id=?").run(v || null, s.id); tellChanged(s.id); a.loginPasswordNext = v; };
  if (a.needsRegister) { store(next); s.events.emit("password-changed", true); return { result: "changed" }; }
  if (proxies.isFree(a.vpn)) throw new Error("This bot uses a free proxy, which could read the new password too. Set it to None or a proxy of your own first.");
  if (s.getState().status !== "online") throw new Error("Log this bot in first: it has to change the password on the server.");
  store(next);   // saved before it is sent: if TorikBot stops now, the next login tries both
  const r = await require("./auto-login").changePassword(s.getBot(), a.loginPassword, next);
  if (r.result !== "unsure") s.events.emit("password-changed", r.result === "changed");
  return r;
}
// input: { username?, password?, vpn?, ownPassword? }. Empty password = the saved default, or a random one.
function generateAccount(input = {}) {
  const d = newAccountDefaultsRaw();
  const username = String(input.username || "").trim() || freshUsername();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) throw new Error("Minecraft names are 3 to 16 letters, numbers or underscores.");
  if (nameTaken(username)) throw new Error(`A bot named ${username} already exists.`);
  const password = String(input.password || "") || (input.ownPassword ? randomPassword() : d.password || "");
  if (!password) throw new Error("Enter a password, or save a default password first.");
  checkPassword(password);
  const session = add({ name: username, username, auth: "offline", vpn: input.vpn === undefined ? (vpn.list().length ? vpn.AUTO : null) : input.vpn,
    autoStart: true, loginPassword: password, loginButton: d.loginButton || "", loginCommand: d.loginCommand || "" });
  db.prepare("UPDATE bots SET needs_register=1, register_command=? WHERE id=?").run(d.registerCommand || null, session.id);
  session.update(toAccount(row(session.id))); tellChanged(session.id);
  log("info", `New cracked account generated: ${username} (registers on first join)`);
  return session;
}

module.exports = { serverSet, addStayOut, visit, setElsewhere, freeProxyQuestion, ownPassword, randomUsername, freshUsername, generateAccount, newAccountDefaults, setNewAccountDefaults, setLogin, setLoginMany, events, addRoleProvider, rolesChanged, list, get, add, update, remove, storageBot, storageBotId, setStorageBot, storageHelperIds, storageBotIds, isStorageBot, setStorageHelper, addStorageHelperVeto, addStorageBotVeto, onConnect, notify, autoStart, stopAll, staggerRange, setStaggerRange, gaps, __stopAllFor: stopSessions };
