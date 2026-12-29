"use strict";
// A bot that ended up somewhere it can't walk off (a pit, a ledge, a roof with no
// way down) gets itself home. Three walks within 10 minutes that found no path, all from about the
// same place, and then no way to walk home from there either: a search that gives up for good, not
// one that runs out of time (a bot far out at work just runs out of time, and nothing happens). Then
// it sends the home command (Drop inventory's, /home by default) standing still for the warm-up. At
// home already, more than 320 blocks from it, or with no home known: nothing. A check at most every
// 2 minutes, the command at most every 30 minutes per bot. Off with the setting
// unstick_home {"enabled": false}.
const { Vec3 } = require("vec3");
const wait = ms => new Promise(r => setTimeout(r, ms));
const WINDOW_MS = 10 * 60000, CHECK_MS = 2 * 60000, COOLDOWN_MS = 30 * 60000, NEAR = 2, TIMES = 3, SEARCH_MS = 2000, AT_HOME = 16, FAR = 320;
function enabledSetting() {
  try { const db = require("../database/database"); const v = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='unstick_home'").get()?.value || "{}"); return v?.enabled !== false; } catch { return true; }
}
// After bot.loadPlugin(pathfinder): Mineflayer adds plugins once it may ("inject_allowed").
function install(bot, opts = {}) {
  if (!bot) return null;
  if (bot.pathfinder) return setup(bot, opts);
  if (typeof bot.once === "function") bot.once("inject_allowed", () => { try { setup(bot, opts); } catch {} });
  return null;
}
function setup(bot, opts) {
  const pf = bot.pathfinder;
  if (!pf || typeof pf.goto !== "function" || pf.__torikUnstick) return null;
  const home = require("../shared/home");
  const o = { log: () => {}, goals: null, homeOf: home.homeOf, homeCommand: home.homeCommand, enabled: enabledSetting,
    teleport: (b, cmd) => require("../shared/teleport").teleportStill(b, cmd, { waitMs: 15000 }), now: Date.now, ...opts };
  pf.__torikUnstick = true;
  const fails = []; let busy = false, lastCheck = -Infinity, lastSent = -Infinity;
  const orig = pf.goto;
  pf.goto = function (...a) {
    const p = orig.apply(this, a);
    if (p && typeof p.catch === "function") p.catch(e => { if (/no path/i.test(String(e && e.message))) noted(); });
    return p;
  };
  function noted() {
    const me = bot.entity && bot.entity.position; if (!me) return;
    const t = o.now();
    fails.push({ at: t, p: me.clone() });
    while (fails.length && t - fails[0].at > WINDOW_MS) fails.shift();
    if (fails.length > 20) fails.splice(0, fails.length - 20);
    if (busy || t - lastCheck < CHECK_MS || t - lastSent < COOLDOWN_MS) return;
    if (fails.filter(f => f.p.distanceTo(me) <= NEAR).length < TIMES) return;
    lastCheck = t; busy = true;
    check().catch(() => {}).finally(() => { busy = false; });
  }
  async function wayHome(h) {
    const goals = o.goals, me = bot.entity && bot.entity.position;
    if (!goals || typeof goals.GoalNear !== "function" || typeof pf.getPathFromTo !== "function" || !pf.movements || !me) return null;
    let mv; try { mv = Object.assign(Object.create(Object.getPrototypeOf(pf.movements)), pf.movements); } catch { return null; }
    const route = bot.torikRoute, before = route ? route.search : undefined, t0 = Date.now();
    try {
      const gen = pf.getPathFromTo(mv, me.floored().offset(.5, 0, .5), new goals.GoalNear(h.x, h.y, h.z, 3), { timeout: SEARCH_MS, tickTimeout: 8, optimizePath: false });
      for (let s = gen.next(); !s.done; s = gen.next()) {
        const st = s.value && s.value.result && s.value.result.status;
        if (st === "success" || st === "noPath") return st;
        if (st !== "partial" || Date.now() - t0 > SEARCH_MS + 500) return "timeout";
        await wait(5);
      }
    } catch { return null; } finally { if (route) route.search = before; }
    return null;
  }
  async function check() {
    if (!o.enabled()) return;
    const h0 = o.homeOf(bot), me = bot.entity && bot.entity.position;
    if (!h0 || !me) return;
    const h = new Vec3(Math.floor(h0.x), Math.floor(h0.y), Math.floor(h0.z)), d = h.distanceTo(me);
    if (d <= AT_HOME || d > FAR) return;
    if (bot.torikHold) return;   // Combat holds it (hiding, running away): not now
    if (await wayHome(h) !== "noPath") return;
    lastSent = o.now(); fails.length = 0;
    const cmd = o.homeCommand();
    o.log("warn", `Stuck: ${TIMES} walks found no path from here and there's no way to walk home; going home with ${cmd}`);
    let ok = false; try { ok = await o.teleport(bot, cmd); } catch {}
    o.log(ok ? "info" : "warn", ok ? `${cmd} took the bot home` : `${cmd} didn't move the bot (is a home set on the server?)`);
  }
  return { check, fails, noted };
}
module.exports = { install, WINDOW_MS, CHECK_MS, COOLDOWN_MS, TIMES };
