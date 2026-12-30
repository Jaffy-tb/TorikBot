"use strict";
// Who uses the processor (rc.148).
//
// Every bot, every plugin and the dashboard share one thread, so the operating system can't say
// which of them is busy. This measures it: each piece of work Node starts (a packet that came in, a
// timer, the rest of an async function) carries an owner, a bot and a part of the program, and the
// time the piece takes goes to that owner.
//  - Work started by other work has the same owner, through timers and awaits (Node's async hooks,
//    which the task queue's context switches on anyway).
//  - A bot's connection belongs to that bot, so everything its packets set off does too (session.js).
//  - What a plugin sets up belongs to the plugin: its timers, page routes, tasks and listeners (host.js).
//  - A plugin's timer that looks after several bots starts without a bot. The first call that is
//    clearly for one bot (blockAt, a route) makes the work that bot's, until a call for another bot.
// Time is only added up here; history.js keeps it per minute. A program with several threads has one
// meter per thread. No memory is kept per piece of work, and nothing here may throw: an error inside
// an async hook ends the program.
const { createHook, executionAsyncResource } = require("node:async_hooks");
const now = performance.now.bind(performance);

const OWNER = Symbol("torikLoad");
// Parts of the core. A plugin's part is "plugin:<name>".
const PARTS = Object.freeze({ other: "other", server: "server", walking: "walking", routes: "routes", dashboard: "dashboard" });

const MAX = 16384;                      // owners (bot and part); more than that count as "other"
const used = new Float64Array(MAX);     // ms per owner since the start
const owners = [{ bot: null, part: PARTS.other, loose: true }];
const index = new Map();                // key -> owner number
const partNames = [PARTS.other], partIds = new Map([[PARTS.other, 0]]);
const PARTS_MAX = 1024;

let on = false;
let cur = 0;          // owner of the work that is running
let since = 0;        // when it was last counted; 0: nothing is being counted
const outer = [];     // work that is waiting for work inside it

function partId(name) {
  let id = partIds.get(name);
  if (id === undefined) { if (partNames.length >= PARTS_MAX) return 0; id = partNames.length; partNames.push(name); partIds.set(name, id); }
  return id;
}
// loose: the bot was only worked out from a call (see touch).
function owner(bot, part, loose = false) {
  const p = partId(part), b = bot == null ? -1 : bot;
  const key = ((b + 1) * PARTS_MAX + p) * 2 + (loose ? 1 : 0);
  let i = index.get(key);
  if (i === undefined) {
    if (owners.length >= MAX) return 0;
    i = owners.length; owners.push({ bot: b < 0 ? null : b, part, loose: !!loose }); index.set(key, i);
  }
  return i;
}
owner(null, PARTS.other, true);

function change(to) {
  if (to === cur) return;
  if (since !== 0) { const t = now(); used[cur] += t - since; since = t; }
  cur = to;
}

const hook = createHook({
  init(id, type, trigger, resource) { if (cur !== 0) resource[OWNER] = cur; },
  before() {
    const t = now();
    if (since !== 0) { used[cur] += t - since; outer.push(cur); }
    const o = executionAsyncResource()[OWNER];
    cur = o === undefined ? 0 : o; since = t;
  },
  after() {
    const t = now();
    if (since !== 0) used[cur] += t - since;
    if (outer.length !== 0) { cur = outer.pop(); since = t; } else { cur = 0; since = 0; }
  }
});

// Runs fn as owner number o; what fn starts belongs to o as well.
function runAs(o, fn, self, args) {
  if (!on || o === cur) return args === undefined ? fn.call(self) : fn.apply(self, args);
  const before = cur, counting = since !== 0;
  let t = now();
  if (counting) used[before] += t - since;
  cur = o; since = t;
  try { return args === undefined ? fn.call(self) : fn.apply(self, args); }
  finally {
    t = now(); used[cur] += t - since;
    cur = before; since = counting ? t : 0;
  }
}
// For a bot: its connection and everything that follows from it.
const forBot = (id, fn) => runAs(owner(id == null ? null : id, PARTS.server, id == null), fn);
// For the same bot (if any), another part.
const forPart = (part, fn) => runAs(sameBot(part), fn);
const sameBot = part => { const o = owners[cur]; return owner(o.bot, part, o.loose); };
// A task or call that now works for this bot; the part stays.
const asBot = (id, fn) => id == null ? fn() : runAs(owner(id, owners[cur].part), fn);
const isPlugin = part => part.startsWith("plugin:");
// Part of the core at work, unless a plugin asked for it: then it is that plugin's.
const forCore = (part, fn) => isPlugin(owners[cur].part) ? fn() : runAs(sameBot(part), fn);

// Call for one bot. Work without a bot of its own becomes that bot's from here on.
function touch(id) {
  if (!on) return;
  const o = owners[cur];
  if (!o.loose || o.bot === id || o.part === PARTS.dashboard) return;
  change(owner(id, o.part, true));
}
// The running timer or connection belongs to this part of its bot from now on.
function claim(part) {
  if (!on) return;
  const o = owners[cur];
  if (o.part !== PARTS.server || o.bot === null) return;
  const to = owner(o.bot, part);
  try { executionAsyncResource()[OWNER] = to; } catch {}
  change(to);
}
// A connection that Node itself opened (the dashboard's): what arrives on it is this part's work.
function tag(resource, part) { if (resource && typeof resource === "object") try { resource[OWNER] = owner(null, part, true); } catch {} }

// fn, always run as this part, for the bot at work then.
function wrap(part, fn) {
  if (typeof fn !== "function") return fn;
  const p = part;
  return function measured() { return on ? runAs(sameBot(p), fn, this, arguments) : fn.apply(this, arguments); };
}

// Listeners that a plugin adds to this emitter from now on are counted as the plugin's.
// `listener` on the wrapper is Node's own way to find and remove the original function.
// skip: events another module keeps a list of its own for ("end", bot/end-hub.js).
function listen(emitter, { bot = null, skip = [] } = {}) {
  if (!emitter || typeof emitter.on !== "function" || emitter.torikLoadListen) return false;
  const { on: add, prependListener: front, once, prependOnceListener: frontOnce } = emitter;
  const passes = (event, fn) => typeof fn !== "function" || skip.includes(event) || !isPlugin(owners[cur].part);
  const as = part => bot == null ? sameBot(part) : owner(bot, part);
  const make = (fn, part) => {
    const w = function measured() { return on ? runAs(as(part), fn, this, arguments) : fn.apply(this, arguments); };
    w.listener = fn;
    return w;
  };
  const makeOnce = (em, event, fn, part) => {
    let done = false;
    const w = function measured() {
      if (done) return undefined;
      done = true; em.removeListener(event, w);
      return on ? runAs(as(part), fn, this, arguments) : fn.apply(this, arguments);
    };
    w.listener = fn;
    return w;
  };
  emitter.on = emitter.addListener = function (event, fn) { return add.call(this, event, passes(event, fn) ? fn : make(fn, owners[cur].part)); };
  if (front) emitter.prependListener = function (event, fn) { return front.call(this, event, passes(event, fn) ? fn : make(fn, owners[cur].part)); };
  if (once) emitter.once = function (event, fn) { return passes(event, fn) ? once.call(this, event, fn) : add.call(this, event, makeOnce(this, event, fn, owners[cur].part)); };
  if (frontOnce) emitter.prependOnceListener = function (event, fn) { return passes(event, fn) ? frontOnce.call(this, event, fn) : front.call(this, event, makeOnce(this, event, fn, owners[cur].part)); };
  Object.defineProperty(emitter, "torikLoadListen", { value: true });
  return true;
}

// Adds what is running right now, so that a reading is up to date.
function settle() { if (since !== 0) { const t = now(); used[cur] += t - since; since = t; } }
// Copies the times per owner into `to` and gives the number of owners.
function read(to) { settle(); const n = owners.length; to.set(n === MAX ? used : used.subarray(0, n)); return n; }
// From a timer of our own, which nothing can be around: work that never reported its end is forgotten.
function tidy() { outer.length = 0; }

function start() { if (!on) { on = true; hook.enable(); } }
function stop() { if (on) { on = false; hook.disable(); cur = 0; since = 0; outer.length = 0; } }

module.exports = { PARTS, MAX, start, stop, isOn: () => on, owner, owners, forBot, asBot, forPart, forCore, touch, claim, tag, wrap, listen, read, tidy, isPlugin, plugin: name => `plugin:${name}`, current: () => owners[cur] };
