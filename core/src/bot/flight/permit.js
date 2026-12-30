"use strict";
// May a bot fly on this server? Three things are kept apart:
//   ability: the server itself has given this bot flight (creative, a rank, /fly). It says so in a packet.
//   command: /fly gave a bot flight here, so other bots ask for it the same way.
//   plain:   the server takes flying without giving it ("allow-flight"). Only found out by trying.
// The choice of the person (setting `flight`): off (from the start) · permission (the first two) · try (all three).
// What was found out is kept per server under a number made from its address, never the address itself.
const crypto = require("crypto");
const CHOICES = ["off", "permission", "try"];
const KEY = "flight", KEY_SERVERS = "flight_servers";
const DAY = 86400000;
const AGAIN = { yes: 30 * DAY, pulled: 7 * DAY, kicked: 30 * DAY, command: 7 * DAY };
const START = 10, SLOWEST = 6, FASTEST = { plain: 11, ability: 20 };   // blocks a second; normal flying is 10.9, sprinting 5.6
const { EventEmitter } = require("events");
const events = new EventEmitter();
let dbOf = () => require("../../database/database"), address = () => require("../server-address").get(), now = () => Date.now();
let cache = null, listens = false;

const read = key => { try { return JSON.parse(dbOf().prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "{}") || {}; } catch { return {}; } };
const write = (key, v) => { try { dbOf().prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v)); } catch {} };
function load() {
  if (cache) return cache;
  if (!listens) { listens = true; for (const k of [KEY, KEY_SERVERS]) try { dbOf().onOtherWrite?.(k, () => { cache = null; events.emit("change"); }); } catch {} }   // changed in another thread
  const k = read(KEY);
  return cache = { choice: CHOICES.includes(k.choice) ? k.choice : "off", only: ids(k.bots), saves: ids(k.saves), until: Number(k.until) || null, rest: k.rest?.until ? k.rest : null, servers: read(KEY_SERVERS) };
}
const save = () => { const { choice: c, only: bots, saves, until, rest } = cache; write(KEY, { choice: c, ...(bots ? { bots } : {}), ...(saves ? { saves } : {}), ...(until ? { until } : {}), ...(rest ? { rest } : {}) }); events.emit("change"); };
const choice = () => load().choice;
const ids = v => Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : null;
// Two things apart: getting around by flying, and flying out of the void, lava or a deadly fall.
// bots: only these get around by flying ([]: none), saves: only these save themselves; not given: all.
// hours: after that long no bot gets around by flying any more; saving themselves goes on.
const has = (list, id) => !list || list.includes(Number(id));
const only = () => load().only, saves = () => load().saves, includes = id => has(load().only, id), rescues = id => has(load().saves, id);
const until = () => load().until, over = () => !!load().until && now() >= load().until;
const resting = () => load().rest && now() < load().rest.until ? load().rest : null;
const trips = id => includes(id) && !over() && !resting();
function choose(c, bots, { saves: s, hours } = {}) {
  if (!CHOICES.includes(c)) throw new Error("Flying must be off, permission or try.");
  if ((bots != null && !Array.isArray(bots)) || (s != null && !Array.isArray(s))) throw new Error("Bots are given as a list of their numbers.");
  if (hours != null && !(Number(hours) > 0)) throw new Error("Hours must be more than 0.");
  Object.assign(load(), { choice: c, only: ids(bots), saves: ids(s), until: hours != null ? now() + Number(hours) * 3600000 : null, rest: null }); save(); return c;
}
// Something went wrong on the way: nobody gets around by flying until then, or until somebody chooses again.
function rest(why, ms = DAY) { load().rest = { until: now() + ms, why }; save(); }
function serverKey() { try { const a = address(); return a?.host ? crypto.createHash("sha256").update(`${String(a.host).toLowerCase()}:${a.port || 25565}`).digest("hex").slice(0, 16) : null; } catch { return null; } }
const known = () => load().servers[serverKey()] || {};
function learn(patch) {
  const k = serverKey(); if (!k) return;
  load().servers[k] = { ...known(), ...patch }; write(KEY_SERVERS, load().servers); events.emit("change");
}
function forget() { const k = serverKey(); if (k) { delete load().servers[k]; write(KEY_SERVERS, load().servers); events.emit("change"); } }

// "yes", "no" or "unknown" (never tried, or so long ago that it may be tried again).
const state = entry => entry && now() < entry.until ? entry.state : "unknown";
const plain = () => state(known().plain), command = () => state(known().command);
const plainYes = why => learn({ plain: { state: "yes", at: now(), until: now() + AGAIN.yes, why } });
const plainNo = (why, kicked = false) => learn({ plain: { state: "no", at: now(), until: now() + (kicked ? AGAIN.kicked : AGAIN.pulled), why } });
const commandIs = yes => learn({ command: { state: yes ? "yes" : "no", at: now(), until: now() + (yes ? AGAIN.yes : AGAIN.command) } });

// The speed a server takes: a little faster after clean flights, much slower after a pull-back.
const fastest = how => how === "plain" ? FASTEST.plain : FASTEST.ability;
const speed = how => Math.min(fastest(how), known().speed || START);
let clean = 0;
function flewWell(how) { if (++clean < 5) return; clean = 0; const v = speed(how); if (v < fastest(how)) learn({ speed: Math.min(fastest(how), Math.round(v * 11) / 10) }); }
function pulledBack(how) { clean = 0; learn({ speed: Math.max(SLOWEST, Math.round(speed(how) * 6) / 10) }); }

module.exports = {
  CHOICES, choice, choose, only, saves, includes, rescues, trips, until, over, rest, resting, known, plain, command, plainYes, plainNo, commandIs, speed, flewWell, pulledBack, forget, events, AGAIN,
  _use(o = {}) { if (o.db) dbOf = () => o.db; if (o.address) address = o.address; if (o.now) now = o.now; cache = null; listens = false; clean = 0; }
};
