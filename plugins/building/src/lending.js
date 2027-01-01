// A bot with another job can still build: its job is paused for as long as it builds, and goes on
// afterwards. Which job waits is saved, so it also survives a restart.
const { Vec3 } = require("vec3");
function createLending({ store, shared = () => globalThis.TorikBotShared || {}, botOf, building, begin, stays = () => false, away = () => false, notify = () => {}, log = () => {} }) {
  const waiting = new Set(), returning = new Set();   // waiting: a request drives the bot, it starts after that
  const ask = (fn, other = null) => { try { return fn() ?? other; } catch { return other; } };
  const jobs = () => shared().jobs || {}, ctl = () => shared().controller;
  const has = (name, id) => !!ask(() => jobs()[name]?.has?.(id), false);
  // What this bot does now: { waits: [job names that would be paused], text } or { no: why it can't build }.
  function look(id) {
    const now = Object.entries(jobs()).filter(([name]) => name !== "building" && has(name, id)).map(([name, j]) => ({ name, label: j.label || name, extra: j.kind === "on-demand", can: typeof j.pause === "function" && typeof j.resume === "function" }));
    const auto = ask(() => ctl()?.mode?.(id)) === "auto", stuck = now.find(j => j.extra ? !auto : !j.can);
    if (stuck) return { no: `it's busy with ${stuck.label}, which can't wait for a build` };
    const waits = now.filter(j => !j.extra); return { waits: waits.map(j => j.name), text: waits.map(j => j.label).join(" and ") };
  }
  // Something else (a request) drives the bot, or is about to give it back to its own job.
  const driven = id => !!ask(() => ctl()?.busy?.(id), false) || ![null, undefined, "building"].includes(ask(() => ctl()?.pausedJob?.(id)));
  function lend(id, waits) {
    if (!waits.length) return; const p = botOf(id)?.entity?.position;
    store.setLent(id, { jobs: waits, back: p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null });
  }
  const names = id => store.lent()[id]?.jobs || [];
  // Pauses the bot's own job. false: not yet, tick() starts the bot when it is free.
  async function hold(id) {
    if (!names(id).length) return true;
    if (driven(id)) { waiting.add(id); return false; }
    waiting.delete(id); await pause(id); return true;
  }
  const pause = async id => { for (const n of names(id)) if (has(n, id)) try { await jobs()[n].pause(id); } catch (e) { log("warn", `couldn't pause ${n}: ${e.message}`); } };
  async function giveBack(id) {
    if (returning.has(id) || driven(id) || ask(() => ctl()?.pausedJob?.(id)) === "building") return; returning.add(id);
    try {
      const l = store.lent()[id], mine = l.jobs.filter(n => has(n, id)), bot = botOf(id);
      if (mine.length && bot?.entity && shared().homeDump?.run) try { await shared().homeDump.run(id, bot, "done building"); } catch (e) { log("warn", `couldn't put the rest away: ${e.message}`); }
      if (building(id)) return;   // started on a build again meanwhile
      store.setLent(id, null);
      for (const n of mine) { try { jobs()[n].resume(id, { back: l.back ? new Vec3(l.back.x, l.back.y, l.back.z) : null }); notify(id, `Base building: back to ${jobs()[n].label || n}`, "info"); } catch (e) { log("warn", `couldn't go on with ${n}: ${e.message}`); } }
    } finally { returning.delete(id); }
  }
  // Every few seconds. Pausing again does nothing to a job that waits already, and catches one that was
  // started by a reconnect or by a plugin that looks after its own bots.
  async function tick() {
    for (const id of Object.keys(store.lent()).map(Number)) {
      if (away(id)) continue;   // another thread runs it
      // Its home is at a build now, so its own job can't go on: that waits until the user says otherwise.
      if (!building(id) && stays(id)) await pause(id);
      else if (!building(id)) { waiting.delete(id); giveBack(id).catch(() => {}); }
      else if (waiting.has(id)) { if (!driven(id)) begin(id); }
      else await pause(id);
    }
  }
  return { look, lend, hold, tick, waiting: id => waiting.has(id), jobs: names, returning: id => returning.has(id) };
}
module.exports = { createLending };
