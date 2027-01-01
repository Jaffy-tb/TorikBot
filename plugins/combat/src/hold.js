// The hold: while the bot hides, runs away, gets its gear or, starving, some food, its jobs wait. bot.torikHold is a
// promise that core and the other plugins look at; the gates here make a job's own calls wait,
// run again or fail with a reason. The holder's calls pass.
//
// Whose call it is follows the asynchronous work itself (AsyncLocalStorage): everything started
// from asHolder(owner, fn) belongs to that owner, however long it takes.
const { AsyncLocalStorage } = require("node:async_hooks");
const whose = new AsyncLocalStorage();

const ORDER = ["hide", "rescue", "flee", "regear", "food"];   // the first one that holds decides
const WAITS = ["openBlock", "openContainer", "openChest", "openDispenser", "openFurnace", "openEnchantmentTable", "openAnvil", "openVillager", "openEntity",
  "activateBlock", "activateEntity", "activateEntityAt", "placeBlock", "placeEntity", "toss", "tossStack", "craft", "fish"];
const TELEPORT = /^\/(rtp|wild|homes?|spawn|back|warp|tp|tpa\w*)(\s|$)/i;
const SHOWS_HOME = /^\/(homes?|h|back|warps?|tp|tpa|tpahere|tpaccept|tpyes)(\s|$)/i;
const CLOSED_MS = 5000;

class Preempted extends Error { constructor() { super("something more urgent took over"); this.name = "Preempted"; } }

function createHold({ bot, log, tell, stopMoving, hiding = () => false, steers = () => false }) {
  const owners = new Set();
  let release = null, round = 0, closedAt = 0, gated = false, stopped = false, lastHeld = null, lastRefused = null;
  const top = () => ORDER.find(o => owners.has(o)) || null;
  const caller = () => { const c = whose.getStore(); return c?.bot === bot ? c.owner : null; };
  // The caller is the one that holds the bot now (or may ignore every hold).
  const ended = () => !!whose.getStore()?.token?.over;
  const mine = () => { if (ended()) return false; const c = caller(); return c === "anyone" || (!!c && c === top()); };
  const passes = () => !ended() && (!bot.torikHold || mine());

  function take(owner) {
    if (stopped || owners.has(owner)) return;
    owners.add(owner); round++;
    // Core can have a hold of its own on the bot at the same time (the server's waiting world).
    if (!release) { bot.torikHold = new Promise(r => { release = r; }); lastHeld = null; }
    // Whatever was going on stops here.
    anyway(() => { try { bot.stopDigging?.(); } catch {} stopMoving(); });
    if (bot.currentWindow) { closedAt = Date.now(); try { bot.closeWindow(bot.currentWindow); } catch {} }
  }
  function drop(owner) {
    if (!owners.delete(owner) || owners.size) return;
    const done = release; release = null; bot.torikHold = null; lastRefused = null;
    done?.();
  }
  // token.over = true ends everything started with it, whatever it is waiting for.
  const asHolder = (owner, fn, token = null) => whose.run({ bot, owner, token }, fn);
  const anyway = fn => whose.run({ bot, owner: "anyone" }, fn);
  const asJob = fn => whose.exit(fn);

  // A job waits here. A holder's step that something more urgent interrupted gives up instead.
  async function turn() {
    if (ended()) throw new Preempted();
    while (!passes()) { if (caller()) throw new Preempted(); await bot.torikHold; }
  }
  // For the holder's own steps: stop here when something more urgent has the bot.
  function check() { if (stopped || ended() || (caller() && !mine())) throw new Preempted(); }
  const same = (a, b) => !!a && !!b && a.name === b.name;

  function gate() {
    if (gated || stopped) return;
    gated = true;
    for (const name of WAITS) {
      const real = bot[name]; if (typeof real !== "function") continue;
      bot[name] = async function (...args) { if (!passes()) await turn(); return real.apply(this, args); };
    }
    const dig = bot.dig;
    if (dig) bot.dig = async function (block, ...rest) {
      for (let again = 0; ; again++) {
        if (!passes()) {
          await turn();
          const now = block?.position && bot.blockAt(block.position);
          if (now && !same(now, block)) throw new Error("the block changed while the bot was away");
          block = now || block;
        }
        const started = round;
        try { return await dig.call(this, block, ...rest); }
        catch (e) {
          if (started === round || caller() || again >= 3) throw e;
          await turn();
          const now = block?.position && bot.blockAt(block.position);
          if (!same(now, block)) throw e;
          block = now;
        }
      }
    };
    const click = bot.clickWindow;
    if (click) bot.clickWindow = async function (...args) {
      if (!passes() && bot.currentWindow) throw new Error("the window closed: Combat & safety is using the bot");
      if (!bot.currentWindow && closedAt && !caller() && Date.now() - closedAt < CLOSED_MS) throw new Error("the chest was closed: the bot is hiding at spawn, running away, or getting its gear back or food (Combat & safety)");
      return click.apply(this, args);
    };
    bot.on("windowOpen", () => { closedAt = 0; });
    const pf = bot.pathfinder;
    if (pf) {
      const goTo = pf.goto, setGoal = pf.setGoal;
      if (goTo) pf.goto = async function (...args) {
        for (let again = 0; ; again++) {
          if (!passes()) await turn();
          const started = round;
          try { return await goTo.apply(this, args); }
          catch (e) { if (started === round || caller() || again >= 3) throw e; await turn(); }
        }
      };
      if (setGoal) pf.setGoal = function (...args) { if (passes()) return setGoal.apply(this, args); };
    }
    // While the bot saves itself it steers with the keys. A job that ends just then lets go of all of them,
    // and in the water that is enough to drown.
    for (const name of ["setControlState", "clearControlStates"]) { const real = bot[name]; if (real) bot[name] = function (...args) { if (!steers() || passes()) return real.apply(this, args); }; }
    const chat = bot.chat;
    if (chat) bot.chat = function (message, ...rest) {
      const text = String(message ?? "").trim();
      if (text[0] === "/" && refused(text)) return undefined;
      return chat.call(this, message, ...rest);
    };
  }
  function refused(text) {
    if (hiding() && SHOWS_HOME.test(text)) {
      if (lastRefused !== text) log("warn", `Hiding from a trace: refused ${text.split(/\s/)[0]} (it would show the way to the base)`);
      lastRefused = text;
      if (bot.torikManualChat) tell("That command wasn't sent: the bot is hiding from a trace, and it would show the way to the base", "info");
      return true;
    }
    if (passes() || bot.torikManualChat || !TELEPORT.test(text)) return false;
    if (lastHeld !== text) log("warn", `Combat & safety is using the bot: held back ${text.split(/\s/)[0]}`);
    lastHeld = text;
    return true;
  }
  function stop() {
    stopped = true;
    for (const o of [...owners]) drop(o);
  }
  bot.torikHoldMine = mine;
  return { take, drop, asHolder, anyway, asJob, gate, top, ended, check, stop, has: o => owners.has(o) };
}
module.exports = { createHold, Preempted, TELEPORT, SHOWS_HOME };
