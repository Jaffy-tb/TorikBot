// Pausing the other plugins' ongoing jobs (TorikBotShared.jobs) while the bot is busy here, and
// giving them back. Two features may want the same job paused: it goes on when both are done.
const { Vec3 } = require("vec3");
const PAUSE_MS = 15000;

function createJobs({ id, hold, log, shared }) {
  const paused = new Map();   // job name -> Set(owner)
  const jobs = () => shared().jobs || {};
  const label = name => jobs()[name]?.label || name;
  const has = job => { try { return !!job?.has?.(id); } catch { return false; } };
  const heldByController = () => { try { const j = shared().controller?.pausedJob?.(id); return (typeof j === "object" ? j?.name : j) || null; } catch { return null; } };

  // Resolves when all are paused; names() knows them at once. already: names paused before a restart.
  async function pause(owner, feature, already = []) {
    const skip = heldByController(), wanted = [];
    for (const [name, job] of Object.entries(jobs())) {
      if (job?.kind !== "ongoing" || typeof job.pause !== "function" || typeof job.resume !== "function" || name === skip || !has(job)) continue;
      const first = !paused.get(name)?.size;
      if (first) paused.set(name, new Set([owner])); else paused.get(name).add(owner);
      if (first) wanted.push([name, job]);
    }
    adopt(owner, already);
    await Promise.all(wanted.map(async ([name, job]) => {
      log("info", `${feature}: pausing ${label(name)}`);
      let t;
      try { await Promise.race([hold.asJob(() => Promise.resolve(job.pause(id))), new Promise(r => { t = setTimeout(r, PAUSE_MS); })]); }
      catch (e) { log("warn", `${feature}: pausing ${label(name)}: ${e.message}`); }
      finally { clearTimeout(t); }
    }));
  }
  // Jobs paused by an earlier connection: this one gives them back.
  function adopt(owner, list) { for (const name of list) if (!paused.has(name) && name !== heldByController()) paused.set(name, new Set([owner])); }
  const names = owner => [...paused].filter(([, o]) => o.has(owner)).map(([n]) => n);
  function resume(owner, feature, back = null) {
    for (const name of names(owner)) {
      const owners = paused.get(name); owners.delete(owner);
      if (owners.size) continue;
      paused.delete(name);
      const job = jobs()[name];
      if (!job?.resume || !has(job)) continue;
      log("info", `${feature}: back to ${label(name)}`);
      try { hold.asJob(() => Promise.resolve(job.resume(id, back ? { back: new Vec3(back.x, back.y, back.z) } : {})).catch(e => log("warn", `${feature}: ${label(name)} didn't go on: ${e.message}`))); }
      catch (e) { log("warn", `${feature}: ${label(name)} didn't go on: ${e.message}`); }
    }
  }
  // Another feature takes over what this one paused.
  function handOver(from, to) { for (const n of names(from)) { paused.get(n).delete(from); paused.get(n).add(to); } }
  // Is some job in the middle of something? An error while asking counts as busy.
  function busy() {
    for (const job of Object.values(jobs())) { try { if (job?.busy?.(id)) return true; } catch { return true; } }
    return false;
  }
  return { pause, adopt, resume, handOver, names, busy };
}
module.exports = { createJobs };
