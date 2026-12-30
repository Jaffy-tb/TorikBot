"use strict";
// rc.157: a proxy in front of a server can park a bot in a small empty world of its own ("limbo") while it
// has no place for it, for seconds or minutes, and then puts it back where it was. The bot stands or falls
// near 0, 0 there with nothing around it. Its jobs went on: chests and villagers "weren't there", the bot
// was "far from home", walks failed.
//
// Here the bot is held (bot.torikHold, which every job already waits for) from the moment it's moved until
// it is back and the blocks around it are loaded. How it is noticed: a second login on the same connection
// (the proxy changed servers), or a move to near 0, 0 where there is nothing to stand on.
//   bot.torikWaiting    true while the bot isn't in the real world: where it is says nothing
//   bot.torikArrivedAt  when it last arrived in the real world with the blocks around it loaded
const NEAR = 32, FEW = 16;                 // blocks from 0, 0; and fewer blocks than this around it is "nothing"
const POLL_MS = 100, WATCH_MS = 15000;     // after a move to near 0, 0: how long it is looked at
const EMPTY_MS = 300, UNLOADED_MS = 2000;  // that long without blocks: in chunks the server sent, or without any chunk
const SETTLE_MS = 10000, QUIET_MS = 1000, BUSY_MS = 3000;
const UNKNOWN_MS = 30000, MAX_MS = 600000; // after that long the bot goes on anyway
const AFTER_MS = 60000;                    // errors that long after it still come from it
const WAITS = ["openBlock", "openContainer", "openChest", "openDispenser", "openFurnace", "openEnchantmentTable", "openAnvil", "openVillager", "openEntity",
  "activateBlock", "activateEntity", "activateEntityAt", "placeBlock", "placeEntity", "dig", "toss", "tossStack", "craft", "fish"];
const HIDING = "Waiting: the bot is hiding at spawn (someone traced its connection)";
const PARKED = "Waiting: the server has the bot in its waiting world";
const why = bot => bot?.torikParked ? PARKED : HIDING;

// Which bots are or just were away, for the bug reports: name or id -> until when.
const away = new Map();
const lower = v => String(v).toLowerCase();
const isAway = v => v != null && typeof v !== "object" && (away.get(lower(v)) || 0) > Date.now();
// Is this line about a bot that is or just was away? By the bot it is marked with, named in [brackets] at
// its start, or whose work is running.
function about({ message = "", details = null, bot = null } = {}) {
  if (!away.size) return false;
  if (bot != null) return typeof bot === "object" ? isAway(bot.id) || isAway(bot.name) : isAway(bot);
  if (details && typeof details === "object") for (const k of ["botId", "bot_id", "bot", "botName", "username"]) if (isAway(details[k])) return true;
  for (let rest = String(message), m; (m = /^\s*\[([^\]\n]{1,40})\]\s*/.exec(rest)); rest = rest.slice(m[0].length)) if (isAway(m[1].trim())) return true;
  return isAway(require("../tasks/context").botId());
}

function install(bot, { id = null, names = [], log = () => {} } = {}) {
  const keys = [id, ...names].filter(v => v != null && v !== "").map(lower);
  // "new": not logged in yet; "away"; "settling": back, but not everything is loaded; "here".
  let state = "new", since = 0, real = false, placed = false, watchUntil = 0, emptySince = 0, lastNew = 0, parkedAt = 0, gaveUp = false, ended = false;
  let round = 0, timer = null, held = null, free = null, others = bot.torikHold || null;
  let far = false;   // the bot was away from 0, 0 before: a few blocks to stand on there aren't where it was
  const queue = []; let halt = () => {};
  const now = () => Date.now();
  const canSee = () => typeof bot.world?.getColumn === "function";
  const known = () => { const p = bot.entity?.position; return placed && !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z); };
  const column = (dx, dz) => { const p = bot.entity.position; try { return bot.world.getColumn((Math.floor(p.x) >> 4) + dx, (Math.floor(p.z) >> 4) + dz) || null; } catch { return null; } };
  function loaded(r) { for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) if (!column(x, z)) return false; return true; }
  function nothingAround() {
    let n = 0;
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (const s of column(x, z)?.sections || []) {
      if (s) n += s.solidBlockCount ?? FEW;   // a section that doesn't say: not empty
      if (n >= FEW) return false;
    }
    return true;
  }
  const stands = () => { try { return bot.entity.onGround && bot.blockAt(bot.entity.position.offset(0, -0.1, 0))?.boundingBox === "block"; } catch { return false; } };
  const looksEmpty = () => { const p = bot.entity.position; return Math.abs(p.x) <= NEAR && Math.abs(p.z) <= NEAR && nothingAround() && (far || !stands()); };

  Object.defineProperty(bot, "torikHold", { configurable: true, enumerable: true, get: () => others || held, set: v => { others = v || null; } });
  Object.defineProperty(bot, "torikParked", { configurable: true, get: () => !others && !!held });
  Object.defineProperty(bot, "torikWaiting", { configurable: true, get: () => state === "away" });
  bot.torikArrivedAt = 0;

  const run = () => { if (!timer) { timer = setInterval(poll, POLL_MS); timer.unref?.(); } };
  const rest = () => { clearInterval(timer); timer = null; };
  const mark = until => { for (const k of keys) away.set(k, until); };
  function leave(parked) {
    if (ended) return;
    if (parked && !real) { real = true; parkedAt = now(); mark(Infinity); log("info", "The server moved the bot to its waiting world; its jobs wait until it is back"); }
    if (state !== "away") { state = "away"; since = now(); }
    if (!held) {
      held = new Promise(r => { free = r; }); round++;
      try { bot.stopDigging?.(); } catch {}
      try { halt(); } catch {}
      try { bot.clearControlStates?.(); } catch {}
      if (bot.currentWindow) try { bot.closeWindow(bot.currentWindow); } catch {}
    }
    run();
  }
  function arrive() {
    const t = now();
    if (real) { mark(t + AFTER_MS); log("info", `The bot is back from the server's waiting world after ${Math.max(1, Math.round((t - parkedAt) / 1000))} s`); }
    state = "here"; real = false; emptySince = 0; bot.torikArrivedAt = t;
    if (!watchUntil) rest();
    const done = free; held = free = null; done?.();
    for (const fn of queue.splice(0)) fn();
  }
  function poll() {
    if (ended) return rest();
    const t = now();
    if (state === "here") {
      if (t > watchUntil) { watchUntil = 0; emptySince = 0; return rest(); }
      if (!known() || !looksEmpty()) { emptySince = 0; return; }
      emptySince = emptySince || t;
      if (t - emptySince >= (column(0, 0) ? EMPTY_MS : UNLOADED_MS)) { watchUntil = 0; leave(true); }
      return;
    }
    const empty = known() && looksEmpty();
    if (state === "away") {
      if (known() && column(0, 0) && !empty) { state = "settling"; since = t; lastNew = t; }
      else {
        // The first world after the login is an empty one: that is a waiting world, too.
        if (!real && empty && t - since > UNLOADED_MS) leave(true);
        if (t - since > (real ? MAX_MS : UNKNOWN_MS)) { gaveUp = true; if (real) log("warn", "The bot is still in an empty world near 0, 0; its jobs go on"); arrive(); }
      }
      return;
    }
    if (empty) return leave(real);
    const ms = t - since;
    if (ms > SETTLE_MS || loaded(2) && (t - lastNew >= QUIET_MS || ms > BUSY_MS)) arrive();
  }

  bot.on("login", () => { const first = state === "new"; placed = false; gaveUp = false; leave(!first); });
  bot.on("forcedMove", () => {
    placed = true; const p = bot.entity?.position;
    if (state === "here" && !gaveUp && p && canSee() && Math.abs(p.x) <= NEAR && Math.abs(p.z) <= NEAR) { watchUntil = now() + WATCH_MS; run(); }
  });
  bot.on("move", () => { if (state === "here") { const p = bot.entity?.position; if (p) far = Math.abs(p.x) > 4 * NEAR || Math.abs(p.z) > 4 * NEAR; } });
  bot.on("entitySpawn", () => { if (state === "settling") lastNew = now(); });
  bot.once("end", () => {
    ended = true; rest(); if (real) mark(now() + AFTER_MS); queue.length = 0;
    const done = free; held = free = null; if (state === "away") state = "here"; done?.();
  });

  // A job's own calls wait, and a walk that was cut short starts again once the bot is back.
  const back = async () => { while (held && !ended) await held; if (ended) throw new Error("Bot disconnected"); };
  function calls() {
    for (const name of WAITS) {
      const orig = bot[name];
      if (typeof orig === "function") bot[name] = async function (...args) { if (held) await back(); return orig.apply(this, args); };
    }
  }
  let asked = 0;   // a stop or another goal while a walk waits ends that walk
  function walks() {
    const pf = bot.pathfinder; if (!pf || typeof pf.goto !== "function" || typeof pf.setGoal !== "function") return;
    const goTo = pf.goto, setGoal = pf.setGoal, stop = pf.stop;
    halt = () => setGoal.call(pf, null);
    pf.goto = async function (...args) {
      for (let again = 0; ; again++) {
        if (held) {
          const mine = asked; await back();
          if (mine !== asked) throw Object.assign(new Error("The goal was changed before it could be completed!"), { name: "GoalChanged" });
        }
        const started = round;
        try { return await goTo.apply(this, args); }
        catch (e) { if (started === round || ended || again >= 5) throw e; }
      }
    };
    pf.setGoal = function (...args) { if (held) { asked++; if (args[0]) return; } return setGoal.apply(this, args); };
    if (typeof stop === "function") pf.stop = function (...args) { if (held) asked++; return stop.apply(this, args); };
  }
  // Mineflayer adds its parts once it may; this comes a moment later, around what the others added then.
  const wrap = () => { walks(); calls(); };
  if (bot.pathfinder) wrap(); else bot.loadPlugin?.(() => { setImmediate(wrap); });

  return {
    // fn once the bot is in a real world with the blocks around it loaded; at once when it is.
    whenHere(fn) { if (state === "here" || state === "new" || !canSee()) fn(); else if (!queue.includes(fn)) queue.push(fn); },
    get state() { return state; }
  };
}
module.exports = { install, about, why, _away: away };
