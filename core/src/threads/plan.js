// Which bots go into which thread. Bots that share a storage of their own (storages/index.js) stay
// together: they share chests, a task queue and a build, and have nothing to do with the main base.
// Everything else stays in the main program, with the dashboard.
const os = require("os");
//
// A second switch: bots of the main base whose only job can do without the main program's own bots
// (gathering; a job says so with ownThread) together in one more thread. Which bots that are is known once the
// plugins run, so hub.js writes the list down (BOTS) for the next start.
const KEY = "core_threads", FAILED = "core_threads_failed", JOBS_KEY = "core_threads_jobs", JOBS_FAILED = "core_threads_jobs_failed", BOTS = "core_threads_bots", REST_MS = 24 * 3600000, MOST = 3;
const cores = () => { try { return os.availableParallelism(); } catch { return os.cpus().length || 1; } };
// One core stays free for the rest of the computer (a game server, somebody working), one is the main program's.
const room = n => Math.max(0, Math.min(MOST, n - 2));
const isOn = v => /^"?(on|true|1|yes)"?$/i.test(String(v ?? "").trim());

// records: [{ id, name, members }] of the storages. -> [{ storages: [id], bots: [id], name }]
function plan(records, threads) {
  const groups = (records || []).filter(r => r.members?.length).map(r => ({ storages: [r.id], bots: [...r.members], names: [r.name] })).sort((a, b) => b.bots.length - a.bots.length || a.storages[0] - b.storages[0]);
  const out = [];
  for (const g of groups) {
    if (out.length < threads) { out.push(g); continue; }
    const least = out.reduce((a, b) => b.bots.length < a.bots.length ? b : a, out[0]); if (!least) break;
    least.storages.push(...g.storages); least.bots.push(...g.bots); least.names.push(...g.names);
  }
  return out.map(({ names, ...g }) => ({ ...g, name: names.join(", ") }));
}
// What the saved settings say: { on, jobs (the second switch), why: text when it can't or doesn't, groups }.
// The last group may be { work: true, bots, storages: [], name }.
function look(db, { count = cores(), now = Date.now() } = {}) {
  const get = k => { try { return db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value ?? null; } catch { return null; } }, json = k => { try { return JSON.parse(get(k) || "null"); } catch { return null; } };
  const on = isOn(get(KEY)), jobs = isOn(get(JOBS_KEY)), none = why => ({ on, jobs, cores: count, why, groups: [] }), notes = [];
  if (!on && !jobs) return none(null);
  if (!room(count)) return none(`This computer has ${count} core${count === 1 ? "" : "s"}. It takes at least 3, so that one stays free.`);
  const rests = key => { const failed = Number(get(key)) || 0; if (now - failed >= REST_MS || now < failed) return false; notes.push("A thread kept stopping, so its bots run in the main program until tomorrow, or until this is switched off and on again."); return true; };
  const list = json("storages")?.list || [], apart = new Set(list.flatMap(r => r.members || []));
  const known = id => { try { return !!db.prepare("SELECT 1 FROM bots WHERE id=?").get(id); } catch { return true; } };
  let workers = jobs && !rests(JOBS_FAILED) ? [...new Set([].concat(json(BOTS) || []).map(Number))].filter(id => id && !apart.has(id) && known(id)) : [];
  const bases = on && !rests(FAILED) ? list : [], some = bases.some(r => r.members?.length);
  if (workers.length && some && room(count) < 2) { workers = []; notes.push("With 3 cores there is room for one thread, and the base with its own storage has it. Gathering bots stay in the main program."); }
  const groups = plan(bases, room(count) - (workers.length ? 1 : 0)); if (workers.length) groups.push({ work: true, storages: [], bots: workers, name: "Gathering" });
  if (on && !some && !notes.length) notes.push(`No base has bots and a storage of its own yet, so there is nothing to split up${workers.length ? " there" : ""}.`);
  return { on, jobs, cores: count, why: notes[0] || null, groups };
}
module.exports = { plan, look, room, cores, isOn, KEY, FAILED, JOBS_KEY, JOBS_FAILED, BOTS };
