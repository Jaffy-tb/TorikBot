// Log in / log out times (Settings → VPN). Each rule flips the bots' "Log in" switch
// at a time of day, on chosen weekdays, in a chosen time zone: the same as pressing
// "Log in all" / "Log out all" (or the switches of the chosen bots), so the bots join
// and leave one at a time and the choice survives a restart.
// Saved in settings key login_schedule: { enabled, timezone, rules: [{ id, time:"HH:MM",
// action:"login"|"logout", days:[0..6] (0 = Sunday), bots:"all"|[botId...] }] }.
const db = require("../database/database");
const { log } = require("../utils/logger");

const KEY = "login_schedule";
const DEFAULT_TZ = process.env.TZ && process.env.TZ !== "UTC" ? process.env.TZ : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const lastRun = new Map();   // rule id -> local date it last ran on

function validTimezone(tz) { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } }
function get() {
  let s = {};
  try { s = JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(KEY)?.value || "{}"); } catch {}
  return { enabled: !!s.enabled, timezone: s.timezone && validTimezone(s.timezone) ? s.timezone : DEFAULT_TZ, rules: Array.isArray(s.rules) ? s.rules : [] };
}
function set(input = {}, { botIds = null } = {}) {
  const timezone = String(input.timezone || DEFAULT_TZ).trim();
  if (!validTimezone(timezone)) throw new Error(`Unknown time zone "${timezone}". Use a name like America/Costa_Rica.`);
  const rules = (Array.isArray(input.rules) ? input.rules : []).map((r, i) => {
    const time = String(r.time || "").trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(`Rule ${i + 1}: use a time like 08:00 or 23:30.`);
    if (r.action !== "login" && r.action !== "logout") throw new Error(`Rule ${i + 1}: pick Log in or Log out.`);
    const days = [...new Set((Array.isArray(r.days) ? r.days : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    if (!days.length) throw new Error(`Rule ${i + 1}: pick at least one day.`);
    let bots = "all";
    if (Array.isArray(r.bots)) {
      bots = [...new Set(r.bots.map(Number).filter(Number.isInteger))];
      if (botIds) bots = bots.filter(id => botIds.includes(id));
      if (!bots.length) throw new Error(`Rule ${i + 1}: pick at least one bot, or All bots.`);
    }
    const id = /^[a-z0-9]{4,16}$/.test(r.id || "") ? r.id : Math.random().toString(36).slice(2, 10);
    return { id, time, action: r.action, days, bots };
  });
  if (rules.length > 50) throw new Error("At most 50 rules.");
  const value = { enabled: !!input.enabled, timezone, rules };
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, JSON.stringify(value));
  return get();
}

// Local date, weekday and HH:MM of a moment in a time zone.
function localParts(at, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(at).map(p => [p.type, p.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday, time: `${parts.hour}:${parts.minute}`, y: +parts.year, m: +parts.month, d: +parts.day, hh: +parts.hour, mm: +parts.minute };
}
// When each rule runs next (ms timestamps), for the dashboard.
function nextRuns(now = Date.now(), sched = get()) {
  const out = {};
  for (const r of sched.rules) {
    const [hh, mm] = r.time.split(":").map(Number);
    for (let day = 0; day <= 7 && !out[r.id]; day++) {
      const base = localParts(new Date(now + day * 86400000), sched.timezone);
      // Guess the moment, then correct by the zone's offset at that moment.
      let guess = Date.UTC(base.y, base.m - 1, base.d, hh, mm);
      const p = localParts(new Date(guess), sched.timezone);
      guess -= (Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm) - Date.UTC(base.y, base.m - 1, base.d, hh, mm));
      const at = localParts(new Date(guess), sched.timezone);
      if (guess > now && r.days.includes(at.weekday)) out[r.id] = guess;
    }
  }
  return out;
}

// One check: run every rule whose minute it is now (once per day per rule).
function tick({ now = Date.now(), runRule } = {}) {
  const sched = get();
  if (!sched.enabled) return [];
  const local = localParts(new Date(now), sched.timezone);
  const ran = [];
  for (const r of sched.rules) {
    if (r.time !== local.time || !r.days.includes(local.weekday) || lastRun.get(r.id) === local.date) continue;
    lastRun.set(r.id, local.date);
    ran.push(r);
    try { runRule(r); } catch (e) { log("warn", `Login schedule: rule at ${r.time} failed`, { error: e.message }); }
  }
  return ran;
}

let timer = null;
function start(bots) {
  if (timer) return;
  const runRule = r => {
    const ids = r.bots === "all" ? null : r.bots;
    const on = r.action === "login";
    log("info", `Login schedule: ${on ? "logging in" : "logging out"} ${ids ? `${ids.length} bot(s)` : "all bots"} (${r.time})`);
    Promise.resolve(bots.setLoginMany(ids, on)).catch(e => log("warn", "Login schedule failed", { error: e.message }));
  };
  timer = setInterval(() => tick({ runRule }), 20000);
  timer.unref?.();
}
module.exports = { get, set, tick, nextRuns, localParts, start, DEFAULT_TZ, _lastRun: lastRun };
