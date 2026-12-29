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
let cache = null;

const read = key => { try { return JSON.parse(dbOf().prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "{}") || {}; } catch { return {}; } };
const write = (key, v) => { try { dbOf().prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v)); } catch {} };
function load() { return cache ||= { choice: CHOICES.includes(read(KEY).choice) ? read(KEY).choice : "off", only: ids(read(KEY).bots), servers: read(KEY_SERVERS) }; }
const choice = () => load().choice;
const ids = v => Array.isArray(v) && v.length ? v.map(Number).filter(Number.isFinite) : null;
const only = () => load().only, includes = id => !load().only || load().only.includes(Number(id));
// bots: only these may fly (for a first try with one of them); none given: all.
function choose(c, bots) {
  if (!CHOICES.includes(c)) throw new Error("Flying must be off, permission or try.");
  load().choice = c; load().only = ids(bots); write(KEY, { choice: c, ...(cache.only ? { bots: cache.only } : {}) }); events.emit("change"); return c;
}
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
  CHOICES, choice, choose, only, includes, known, plain, command, plainYes, plainNo, commandIs, speed, flewWell, pulledBack, forget, events, AGAIN,
  _use(o = {}) { if (o.db) dbOf = () => o.db; if (o.address) address = o.address; if (o.now) now = o.now; cache = null; clean = 0; }
};
