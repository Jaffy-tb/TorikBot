// Bot speed (Settings → General → Bot speed). One pacing service for core and every plugin.
//
//   vanilla: normal-player timings. Clicks at human pace with a little jitter, the vanilla
//            5-tick pause between blocks broken, and every wait at least as long as written.
//   fast:    as fast as the server takes it, adjusted on the fly with no input:
//              - it backs off when the server pushes back: ignored window clicks, ghost
//                blocks (a broken block comes back), digs the server never confirms,
//                rubber-banding (setbacks while walking), and anticheat kicks;
//              - it creeps back up while everything goes through cleanly;
//              - the pace where trouble started is remembered for a while, so it doesn't
//                keep bumping into the same limit.
//            It never teleports, never walks faster than a sprinting player and never breaks
//            blocks faster than the game allows: those are what anticheat kicks and bans for.
//
// Plugins ask for delays instead of hard-coding them:
//   speed.delay(bot, kind, baseMs)  -> ms     (kind: click, wait, dig, chat)
//   await speed.wait(bot, kind, baseMs)
//   speed.report(bot, signal)       (click-ok, click-ignored, dig-ok, dig-failed, ghost,
//                                    setback, move-ok, kick)
//   speed.tuneMovements(bot, movements) -> movements (sprint and parkour for the pace)
// `bot` is a mineflayer bot (core tags it with torikId) or a bot id.
// Core reports setbacks, ghost blocks, finished paths and anticheat kicks by itself.
const { EventEmitter } = require("events");
let dbOverride = null;
const db = () => dbOverride || require("../database/database");

const MODES = ["vanilla", "fast"];
const KEY_MODE = "speed_mode", KEY_LEARNED = "speed_learned";
const CATS = ["click", "dig", "wait"];
// Fast-mode multiplier for each category: base delay × factor. Starts at START and moves
// between FLOOR (fastest) and MAX (slower than written, after repeated trouble).
const START = { click: 0.5, dig: 0.4, wait: 0.6 };
const FLOOR = { click: 0.15, dig: 0, wait: 0.25 };
const MAX = 1.5;
// Never shorter than this in fast mode (ms): the server handles one click per tick.
const ABS_MIN = { click: 50, dig: 0, wait: 50, chat: 0 };
// Vanilla floors (ms): a person can't click a slot faster than this, and the vanilla
// client waits 5 ticks after each block it breaks.
const VANILLA_MIN = { click: 130, dig: 250, wait: 0, chat: 0 };
// Clean signals needed in a row before speeding up a step, and the quiet time after trouble.
const STREAK = { click: 12, dig: 6, wait: 10 };
const CALM_MS = 20000;
const REMEMBER_MS = 10 * 60000;   // a pace that caused trouble is the limit for this long
const KICK_LOCK_MS = 30 * 60000;  // after an anticheat kick, stay careful this long
const MOVE_RECOVER_MS = 3 * 60000;
// Kinds plugins ask for, and which pace they follow:
//   click: between window clicks; verify: waiting for the server to answer a click before
//   checking it; window: after opening/closing a container; wait: other pauses between
//   steps; move: pauses around walking; teleport: settling after a teleport; dig: between blocks.
const KIND_CAT = { click: "click", verify: "click", window: "click", dig: "dig", wait: "wait", move: "wait", teleport: "wait" };
// Fast-mode minimum for some kinds (ms): a check needs the server's answer first, and the
// world needs a moment to load after a teleport.
const KIND_MIN = { verify: 150, window: 80, teleport: 600 };
const BAD = { "click-ignored": "click", "dig-failed": "dig", ghost: "dig" };
const GOOD = { "click-ok": "click", "dig-ok": "dig", "move-ok": "move", "wait-ok": "wait" };
// Kick reasons that point at anticheat (or packet limits) rather than a restart or a ban wave.
const ANTICHEAT = /fly|flying|speed|too fast|too quickly|moved wrongly|spam|packet|timer|reach|cheat|hack|illegal|invalid|nofall|velocity|scaffold|fastbreak|fast break|autoclick|cps|rate limit/i;

const events = new EventEmitter();
let modeCache = null;
const state = new Map();   // botId -> per-bot pace
let saveTimer = null;

function readSetting(key) { try { return db().prepare("SELECT value FROM settings WHERE key=?").get(key)?.value ?? null; } catch { return null; } }
function writeSetting(key, value) { try { db().prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, value); } catch {} }

let listens = false;
function mode() {
  if (modeCache) return modeCache;
  if (!listens) { listens = true; try { db().onOtherWrite?.(KEY_MODE, () => { modeCache = null; }); } catch {} }   // changed in another thread
  const v = readSetting(KEY_MODE);
  if (MODES.includes(v)) return (modeCache = v);
  // First start: carry over the old storage-only speed (storage plugin's Fast switch).
  return (modeCache = readSetting("storage_speed") === "fast" ? "fast" : "vanilla");
}
function setMode(m) {
  if (!MODES.includes(m)) throw new Error("Bot speed must be vanilla or fast.");
  writeSetting(KEY_MODE, m); modeCache = m;
  events.emit("change", { mode: m });
  return m;
}
// Tests: "exact" uses every delay exactly as written (no floors, no jitter, no adapting).
function useMode(m) { modeCache = MODES.includes(m) || m === "exact" ? m : null; }

let learned = null;
function loadLearned() {
  if (learned) return learned;
  try { learned = JSON.parse(readSetting(KEY_LEARNED) || "{}") || {}; } catch { learned = {}; }
  return learned;
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const out = {};
    for (const [id, s] of state) out[id] = { f: s.f, limit: s.limit, limitUntil: s.limitUntil, tier: s.tier, lockUntil: s.lockUntil };
    writeSetting(KEY_LEARNED, JSON.stringify(out));
  }, 30000);
  saveTimer.unref?.();
}

const idOf = bot => bot == null ? "_" : typeof bot === "object" ? String(bot.torikId ?? bot.username ?? "_") : String(bot);
function pace(bot) {
  const id = idOf(bot);
  let s = state.get(id);
  if (!s) {
    const saved = loadLearned()[id] || {};
    s = {
      id,
      f: { ...START, ...(saved.f || {}) },
      limit: { ...(saved.limit || {}) }, limitUntil: { ...(saved.limitUntil || {}) },
      tier: Number(saved.tier) || 0, lockUntil: Number(saved.lockUntil) || 0,
      good: { click: 0, dig: 0, wait: 0, move: 0 }, lastBad: {}, lastMoveBad: 0,
      counts: {}, recent: []
    };
    for (const c of CATS) s.f[c] = clamp(Number(s.f[c]) || START[c], FLOOR[c], MAX);
    state.set(id, s);
  }
  return s;
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const jitter = () => 0.9 + Math.random() * 0.4;

// The delay to use now, in ms. base = the delay the code was written with.
function delay(bot, kind = "wait", base = 0) {
  if (bot && bot.torikId !== undefined) require("../system/load/meter").touch(bot.torikId);   // rc.148: the caller works for this bot
  base = Math.max(0, Number(base) || 0);
  if (kind === "chat" || mode() === "exact") return base;   // chat spam kicks: never faster than written
  const cat = KIND_CAT[kind] || "wait";
  if (mode() === "vanilla") {
    const floor = VANILLA_MIN[cat] || 0;
    return Math.round(Math.max(base, floor) * (base || floor ? jitter() : 1));
  }
  const s = pace(bot);
  const f = s.f[cat];
  if (base <= 0) return 0;
  const min = KIND_MIN[kind] ?? ABS_MIN[cat] ?? 0;
  return Math.round(Math.max(Math.min(base, min), base * f));
}
function wait(bot, kind, base) {
  const ms = delay(bot, kind, base);
  return ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
}

function note(s, signal, detail) {
  s.counts[signal] = (s.counts[signal] || 0) + 1;
  if (!GOOD[signal]) { s.recent.unshift({ at: Date.now(), signal, detail: detail ? String(detail).slice(0, 160) : null }); s.recent.length = Math.min(s.recent.length, 12); }
}

function slowDown(s, cat, now, strong) {
  const before = s.f[cat];
  // Several problems close together: jump straight to written speed or slower.
  const burst = s.recent.filter(r => BAD[r.signal] === cat && now - r.at < 30000).length >= 3;
  s.f[cat] = clamp(strong || burst ? Math.max(1, before * 1.6) : before * 1.5 + 0.05, FLOOR[cat], MAX);
  s.limit[cat] = Math.max(s.limit[cat] || 0, Math.min(MAX, before * 1.15));
  s.limitUntil[cat] = now + REMEMBER_MS;
  s.lastBad[cat] = now; s.good[cat] = 0;
}

// A signal from the bot's work. Fast mode adjusts; vanilla only keeps count (for the page).
function report(bot, signal, detail) {
  const s = pace(bot);
  const now = Date.now();
  note(s, signal, detail);
  if (mode() !== "fast") return;
  const before = JSON.stringify([s.f, s.tier]);
  if (BAD[signal]) slowDown(s, BAD[signal], now, false);
  else if (signal === "setback") {
    // Rubber-banding: the server put the bot back. Walk more carefully: no parkour, then no sprint.
    s.tier = Math.min(2, s.tier + 1); s.lastMoveBad = now; s.good.move = 0;
    s.f.wait = clamp(s.f.wait * 1.2, FLOOR.wait, MAX);
  } else if (signal === "kick") {
    for (const c of CATS) { s.f[c] = Math.max(s.f[c], 1); s.limit[c] = 1; s.limitUntil[c] = now + KICK_LOCK_MS; s.lastBad[c] = now; }
    s.tier = 2; s.lastMoveBad = now; s.lockUntil = now + KICK_LOCK_MS;
  } else if (GOOD[signal] === "move") {
    if (s.tier > 0 && now - s.lastMoveBad > MOVE_RECOVER_MS && ++s.good.move >= 5) { s.tier--; s.good.move = 0; s.lastMoveBad = now - MOVE_RECOVER_MS / 2; }
  } else if (GOOD[signal]) {
    const cat = GOOD[signal];
    if (now < (s.lockUntil || 0)) return;
    if (now - (s.lastBad[cat] || 0) < CALM_MS) return;
    if (++s.good[cat] < STREAK[cat]) return;
    s.good[cat] = 0;
    const limit = now < (s.limitUntil[cat] || 0) ? (s.limit[cat] || 0) : 0;
    s.f[cat] = clamp(Math.max(s.f[cat] * 0.88, limit), FLOOR[cat], MAX);
    // Clean work at a slow pace also nudges general waits down.
    if (cat !== "wait" && s.f.wait > FLOOR.wait && ++s.good.wait >= STREAK.wait) { s.good.wait = 0; s.f.wait = clamp(Math.max(s.f.wait * 0.92, now < (s.limitUntil.wait || 0) ? s.limit.wait || 0 : 0), FLOOR.wait, MAX); }
  }
  if (JSON.stringify([s.f, s.tier]) !== before) { scheduleSave(); events.emit("change", { id: s.id }); }
}

// Is this kick reason anticheat-like? Then report it (fast mode backs right off).
function kicked(bot, reason) {
  const text = String(reason || "");
  if (!ANTICHEAT.test(text)) return false;
  report(bot, "kick", text);
  return true;
}

// Walking rules for the current pace. Plugins call this on Movements they build; core also
// applies it whenever a plugin sets new movements on a bot. Never turns parkour ON for
// movements that had it off (plugins choose that for safety); only switches things off when
// the server pushes back, and sprints in both modes (normal players sprint).
function tuneMovements(bot, m, { parkour } = {}) {
  if (!m) return m;
  const s = pace(bot);
  const fast = mode() === "fast";
  if (parkour !== undefined) m.allowParkour = !!parkour && fast;
  if (fast && s.tier >= 1) m.allowParkour = false;
  m.allowSprinting = !(fast && s.tier >= 2) && m.allowSprinting !== false;
  if (fast && s.tier >= 2) m.allowSprinting = false;
  return m;
}

// For the Settings page.
function status(id) {
  const s = state.get(String(id));
  const m = mode();
  if (!s) return { id: String(id), mode: m, pace: m === "fast" ? paceLabel(START) : null, counts: {}, recent: [] };
  return {
    id: s.id, mode: m,
    factors: { ...s.f }, tier: s.tier,
    pace: m === "fast" ? paceLabel(s.f) : null,
    walking: ["sprint + parkour", "sprint, no parkour", "walking (setbacks)"][s.tier],
    careful: Date.now() < (s.lockUntil || 0),
    counts: { ...s.counts }, recent: s.recent.slice(0, 8)
  };
}
// One number for the page: how much faster than written the bot works now (100% = as written).
function paceLabel(f) {
  const avg = (1 / Math.max(0.1, f.click) + 1 / Math.max(0.1, f.wait)) / 2;
  return Math.round(avg * 100);
}
function forget(id) { state.delete(String(id)); const l = loadLearned(); delete l[String(id)]; scheduleSave(); }
function resetAll() { state.clear(); learned = {}; writeSetting(KEY_LEARNED, "{}"); events.emit("change", {}); }
function useDb(d) { dbOverride = d; }   // tests
function _reset() { state.clear(); learned = {}; modeCache = null; clearTimeout(saveTimer); saveTimer = null; }

// Core installs this on every new connection (session.js): setback, ghost-block and path
// signals, plus the vanilla click floor. Returns nothing; listeners end with the bot.
const GRAVITY = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|anvil|chipped_anvil|damaged_anvil|.*concrete_powder|pointed_dripstone|scaffolding|dragon_egg)$/;
function install(bot, id) {
  if (!bot || bot.__torikSpeed) return;
  bot.__torikSpeed = true;
  bot.torikId = id;
  // Setbacks: the server moved the bot a short way back while it was walking. A long jump
  // or a dimension change is a teleport (/home, /rtp), not a setback.
  let lastPos = null, lastTeleportAsk = 0;
  bot.on("physicsTick", () => { const p = bot.entity?.position; if (p) lastPos = p.clone(); });
  bot.on("forcedMove", () => {
    const p = bot.entity?.position; if (!p || !lastPos || bot.torikFlying) return;   // flying keeps its own count (flight/)
    const d = p.distanceTo(lastPos);
    const walking = !!bot.pathfinder?.isMoving?.() || ["forward", "back", "left", "right", "sprint", "jump"].some(k => bot.controlState?.[k]);
    if (walking && d > 0.3 && d < 10 && Date.now() - lastTeleportAsk > 15000) report(bot, "setback", `${d.toFixed(1)} blocks`);
  });
  const chat = bot.chat?.bind(bot);
  if (chat) bot.chat = msg => { if (/^\/(home|rtp|spawn|tp|warp|back|tpa)/i.test(String(msg))) lastTeleportAsk = Date.now(); return chat(msg); };
  bot.on("goal_reached", () => report(bot, "move-ok"));
  // Window clicks: in vanilla mode no two clicks closer than a person could manage.
  const click = bot.clickWindow;
  if (typeof click === "function") {
    let lastClick = 0;
    bot.clickWindow = async function (...args) {
      if (mode() === "vanilla") {
        const gap = delay(bot, "click", 0) - (Date.now() - lastClick);
        if (gap > 0) await new Promise(r => setTimeout(r, gap));
      }
      lastClick = Date.now();
      return click.apply(this, args);
    };
  }
  // Digging: the pause between blocks follows the pace, and a block that comes back after
  // breaking it (the server said no) counts as a ghost block.
  const dig = bot.dig;
  if (typeof dig === "function") {
    let lastDig = 0;
    bot.dig = async function (block, ...rest) {
      const gap = delay(bot, "dig", 250) - (Date.now() - lastDig);
      if (gap > 0) await new Promise(r => setTimeout(r, gap));
      const name = block?.name, pos = block?.position?.clone?.();
      let ok = false;
      try { const r = await dig.call(this, block, ...rest); ok = true; return r; }
      finally {
        lastDig = Date.now();
        // Only a dig that finished is checked: a stopped dig leaves the block on purpose.
        if (ok && pos && name) setTimeout(() => {
          try {
            const now = bot.blockAt?.(pos);
            if (!now) return;
            if (now.name === name && !GRAVITY.test(name) && !/water|lava/.test(name)) report(bot, "ghost", `${name} came back`);
            else report(bot, "dig-ok");
          } catch {}
        }, 600).unref?.();
      }
    };
  }
  // New movements from any plugin get the current pace's walking rules.
  const applyMoves = () => {
    const pf = bot.pathfinder; if (!pf || pf.__torikSpeed) return;
    pf.__torikSpeed = true;
    const set = pf.setMovements.bind(pf);
    pf.setMovements = m => set(tuneMovements(bot, m));
  };
  if (bot.pathfinder) applyMoves(); else bot.once("spawn", applyMoves);
}

module.exports = { MODES, mode, setMode, useMode, delay, wait, report, kicked, tuneMovements, status, forget, resetAll, install, events, useDb, _reset, ANTICHEAT };
