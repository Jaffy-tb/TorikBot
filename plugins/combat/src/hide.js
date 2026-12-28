// Hide when traced: the server says someone follows the bot's connection to where it is. The
// bot leaves its job, waits at spawn and never shows the way home meanwhile.
const lib = require("./core-lib");
const { at, plainPos } = require("./text");
const { distSq } = require("./nearby");
const OWNER = "hide", TRIES = 3, WAIT_MS = 25000, FAR = 32, WALK_FROM = 2, WALK_TO = 160;

module.exports = function createHide(guard) {
  const { bot, id, hold, jobs, saved } = guard;
  let state = saved.hiding.get(id), running = false, round = 0, away = false;
  const self = { traces: 0, lastTrace: null, spawnError: null, onLine, resume, view, active: () => !!state, hiding: () => state?.phase === "hiding", died: () => { away = false; } };
  const save = () => saved.hiding.set(id, state);
  const minutes = () => guard.options.traceHideMinutes;
  const alive = () => !guard.closed && !!bot.entity;

  function onLine(text, position) {
    // Not what a player says, also when the server passes chat on as its own lines.
    const line = String(text).replace(/§./g, "").trim();
    if (position === "chat" || line.startsWith("<")) return;
    const sign = guard.options.traceHideText.toLowerCase();
    if (!sign || !line.replace(/\s+/g, " ").toLowerCase().includes(sign)) return;
    const o = guard.refresh();
    if (!o.traceHide || !bot.entity) return;
    self.traces++; self.lastTrace = Date.now(); round++;
    const until = Date.now() + minutes() * 60000;
    if (state) {
      if (state.phase !== "hiding") away = false;
      state.until = until; state.phase = "hiding"; save();
      guard.tell(`Traced again: staying hidden for ${minutes()} more minutes`);
      if (!running) start();
      return;
    }
    const me = bot.entity.position;
    state = { until, from: plainPos(me), nearHome: guard.nearHome(), paused: [], phase: "hiding", spawned: false };
    away = false; save();
    guard.tell(`Someone is tracing this bot's connection: pausing its job, ${o.traceHideCommand}, then waiting ${minutes()} minutes (no /home meanwhile)`);
    guard.log("info", `Hide: traced at ${at(me).replace(/,/g, "")}; pausing, ${o.traceHideCommand}, back in ${minutes()} min`);
    start();
  }
  // After a reconnect or a restart.
  function resume() {
    if (!state || running) return;
    const left = state.until - Date.now();
    guard.log("info", left > 0 && state.phase === "hiding" ? `Hide: reconnected while hiding; ${Math.ceil(left / 60000)} min left` : "Hide: reconnected after the wait; going back");
    if (left <= 0) state.phase = "returning";
    start();
  }
  function start() {
    running = true;
    hold.take(OWNER);
    const pausing = jobs.pause(OWNER, "Hide", state.paused);
    state.paused = jobs.names(OWNER); save();
    hold.asHolder(OWNER, async () => {
      try {
        while (alive()) {
          if (state.phase === "hiding") await hideNow();
          if (!alive()) return;
          await pausing;
          if (await goBack()) break;
        }
        if (alive()) finish();
      } catch (e) { if (alive()) { guard.log("warn", `Hide: ${e.message}`); finish(); } }
      finally { running = false; }
    });
  }
  async function hideNow() {
    while (alive() && Date.now() < state.until) {
      if (!away) {
        // Also after a death out here: the bot may have respawned at home.
        const before = plainPos(bot.entity.position); let went = false;
        away = true; self.spawnError = null;
        for (let i = 0; i < TRIES && !went && alive() && away; i++) went = await lib("teleport").teleportStill(bot, guard.options.traceHideCommand, { waitMs: WAIT_MS, interrupted: () => !alive() || !away });
        if (!alive()) return;
        if (!away) continue;
        if (went) { state.at = plainPos(bot.entity.position); guard.log("info", `Hide: at spawn (${at(bot.entity.position).replace(/,/g, "")}); waiting`); }
        else if (!(state.at && distSq(state.at, before) < 256)) {   // standing at spawn already is fine
          self.spawnError = `${guard.options.traceHideCommand} didn't go through ${TRIES} times`;
          guard.tell(`Hide: ${self.spawnError}; the bot stays where it is with its job paused until the wait is over`);
        }
        state.spawned = went || state.spawned; save();
        continue;
      }
      await guard.nap(Math.min(1000, Math.max(20, state.until - Date.now())));
    }
    if (!alive()) return;
    guard.log("info", `Hide: ${minutes()} minutes are up; going back`);
    state.phase = "returning"; save();
  }
  // True when done; false when a new trace came in on the way.
  async function goBack() {
    const o = guard.options, mine = round, traced = () => round !== mine || !alive();
    const cmd = state.nearHome ? o.traceReturnCommand : o.traceAwayCommand;
    if (cmd && state.phase === "returning") {
      const went = await lib("teleport").teleportStill(bot, cmd, { waitMs: WAIT_MS, minDistance: state.nearHome ? 8 : FAR, interrupted: traced });
      if (traced()) return false;
      if (!went && !(state.nearHome && guard.nearHome())) guard.tell(`Hide: ${cmd} didn't go through; the job carries on from where the bot is`);
      else if (state.nearHome && state.from) {
        const far = Math.sqrt(distSq(state.from, bot.entity.position));
        if (far >= WALK_FROM && far <= WALK_TO) {
          guard.log("info", `Hide: walking back to ${at(state.from).replace(/,/g, "")} (${Math.round(far)} blocks)`);
          try { await guard.walk(new guard.goals.GoalNear(Math.floor(state.from.x), Math.floor(state.from.y), Math.floor(state.from.z), 1), "its place", 90000); }
          catch (e) { if (!traced()) guard.log("info", `Hide: walking back: ${e.message}`); }
        }
      }
    }
    return !traced();
  }
  function finish() {
    const { from } = state;
    state = null; save(); away = false;
    hold.drop(OWNER);
    jobs.resume(OWNER, "Hide", from);
    guard.log("info", "Hide: done; back to work"); guard.tell("Hide: the wait is over; back to work", "info");
  }
  function view() {
    return { hiding: !!state, phase: state?.phase || null, until: state?.until || null, left: state ? Math.max(0, state.until - Date.now()) : 0, traces: self.traces, lastTrace: self.lastTrace, spawnError: self.spawnError };
  }
  return self;
};
