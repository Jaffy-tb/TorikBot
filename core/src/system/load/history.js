"use strict";
// Keeps what meter.js adds up (rc.148): the last minute in slots of 5 seconds, the last day in
// minutes, and every moment the program stood still, with whose work that was. In memory only.
//
// A stand-still is found by a timer that should come every BEAT_MS: when it is late, everything was.
// The time counted since its last beat says whose work took so long; when TorikBot itself used little
// processor time meanwhile, the computer was busy with something else (or asleep).
const { PerformanceObserver, performance: perf } = require("node:perf_hooks");
const v8 = require("node:v8");
const meter = require("./meter");
const { createMachine } = require("./machine"), bus = require("../../threads/bus");

const BEAT_MS = 100, SLOT_MS = 5000, SLOTS = 12, MINUTES = 24 * 60;
const FREEZE_MS = 250, FREEZES = 300;
const ASLEEP_MS = 5 * 60000;          // longer than this: the computer slept
const KEEP_MS = 0.5;                  // an owner's time in a slot below this is only counted in the total

// With bots in several threads (threads/hub.js) only this thread's, where Node can tell.
const cpuMs = () => { const u = bus.active() && process.threadCpuUsage ? process.threadCpuUsage() : process.cpuUsage(); return (u.user + u.system) / 1000; };

function createHistory({ machine = createMachine(), wallNow = Date.now } = {}) {
  const beatBase = new Float64Array(meter.MAX), slotBase = new Float64Array(meter.MAX), fresh = new Float64Array(meter.MAX);
  const slots = [], minutes = [], freezes = [];
  const startedAt = wallNow();
  let beatAt = 0, beatCpu = 0, slotAt = 0, slotCpu = 0, elu = null, gcMs = 0, slotLate = 0, waiting = null;
  let timer = null, watcher = null, gcs = [];

  function onGc(list) {
    for (const e of list.getEntries()) { gcMs += e.duration; if (e.duration > 20) { gcs.push({ at: e.startTime, ms: e.duration }); if (gcs.length > 50) gcs.shift(); } }
  }
  // Clean-ups are reported a moment after they happened, so a stand-still is written down one beat later.
  function finish(f) {
    const gc = gcs.reduce((n, g) => n + (g.at + g.ms > f.from && g.at < f.to ? g.ms : 0), 0);
    const cause = f.cpu < f.ms * 0.5 ? "computer" : gc > f.ms * 0.5 ? "memory" : "work";
    freezes.push({ at: f.at, ms: Math.round(f.ms), cause, who: cause === "work" ? f.who : [] });
    if (freezes.length > FREEZES) freezes.shift();
  }
  function beat() {
    const t = perf.now(), cpu = cpuMs(), late = t - beatAt - BEAT_MS;
    meter.tidy();
    if (waiting) { finish(waiting); waiting = null; }
    const n = meter.read(fresh);
    if (late > slotLate && late < ASLEEP_MS) slotLate = late;
    if (late >= FREEZE_MS && late < ASLEEP_MS) {
      const who = [];
      for (let i = 1; i < n; i++) { const ms = fresh[i] - beatBase[i]; if (ms >= late * 0.2) who.push({ bot: meter.owners[i].bot, part: meter.owners[i].part, ms: Math.round(ms) }); }
      who.sort((a, b) => b.ms - a.ms);
      waiting = { at: wallNow() - Math.round(late), from: beatAt, to: t, ms: late, cpu: cpu - beatCpu, who: who.slice(0, 3) };
    }
    beatBase.set(fresh.subarray(0, n)); beatAt = t; beatCpu = cpu;
    if (t - slotAt >= SLOT_MS - BEAT_MS / 2) slot(t, cpu, n);
  }
  function slot(t, cpu, n) {
    const e = perf.eventLoopUtilization(), d = elu ? perf.eventLoopUtilization(e, elu) : { active: 0 };
    const use = []; let counted = 0;
    for (let i = 1; i < n; i++) { const ms = fresh[i] - slotBase[i]; counted += ms; if (ms >= KEEP_MS) use.push(i, ms); }
    slotBase.set(fresh.subarray(0, n));
    let cores = null, memory = null;
    try { cores = machine.cores(); memory = machine.memory(); } catch {}
    const m = process.memoryUsage();
    const wall = t - slotAt;
    // A computer that slept in between didn't work all that time.
    if (wall < ASLEEP_MS) slots.push({ at: wallNow(), wall, busy: Math.min(wall, d.active), cpu: cpu - slotCpu, gc: gcMs, late: slotLate, counted, use, cores, memory, rss: m.rss, heap: m.heapUsed });
    slotAt = t; slotCpu = cpu; elu = e; gcMs = 0; slotLate = 0;
    if (slots.length % SLOTS === 0 && slots.length) minutes.push(join(slots.slice(-SLOTS)));
    if (slots.length >= 2 * SLOTS) slots.splice(0, SLOTS);
    if (minutes.length > MINUTES) minutes.shift();
  }
  // Several slots or minutes as one.
  function join(list) {
    const sum = k => list.reduce((n, s) => n + s[k], 0), last = list[list.length - 1] || {};
    const use = new Map();
    for (const s of list) for (let i = 0; i < s.use.length; i += 2) use.set(s.use[i], (use.get(s.use[i]) || 0) + s.use[i + 1]);
    const withCores = list.filter(s => s.cores && s.cores.length === (last.cores || []).length), wall = withCores.reduce((n, s) => n + s.wall, 0);
    const cores = wall ? last.cores.map((_, c) => withCores.reduce((n, s) => n + s.cores[c] * s.wall, 0) / wall) : null;
    return { at: last.at, wall: sum("wall"), busy: sum("busy"), cpu: sum("cpu"), gc: sum("gc"), counted: sum("counted"), late: list.reduce((n, s) => Math.max(n, s.late), 0),
      use: [...use].flat(), cores, memory: last.memory || null, rss: last.rss || 0, heap: last.heap || 0 };
  }

  // What happened in the last `ago` minutes; 1 is the last minute, in slots.
  function report(ago = 1) {
    const list = ago <= 1 ? slots.slice(-SLOTS) : minutes.length ? minutes.slice(-ago) : slots.slice(-SLOTS);
    const s = join(list), wall = s.wall || 1, share = ms => ms / wall;
    const bots = new Map(), rest = new Map();
    for (let i = 0; i < s.use.length; i += 2) {
      const { bot, part } = meter.owners[s.use[i]], ms = s.use[i + 1];
      const into = bot === null ? rest : bots.get(bot) || bots.set(bot, new Map()).get(bot);
      into.set(part, (into.get(part) || 0) + ms);
    }
    const parts = m => [...m].map(([part, ms]) => ({ part, share: share(ms) })).sort((a, b) => b.share - a.share);
    const from = wallNow() - ago * 60000;
    return {
      measuring: meter.isOn(), since: startedAt, minutes: ago, covers: s.wall,
      busy: share(s.busy), cpu: share(s.cpu), cleaning: share(s.gc), late: Math.round(s.late),
      bots: [...bots].map(([id, m]) => { const p = parts(m); return { id, share: p.reduce((n, x) => n + x.share, 0), parts: p }; }).sort((a, b) => b.share - a.share),
      shared: parts(rest).filter(p => p.part !== meter.PARTS.other),
      other: Math.max(0, share(s.busy - s.counted)),
      freezes: freezes.filter(f => f.at >= from),
      memory: { rssMb: Math.round(s.rss / 1048576), heapMb: Math.round(s.heap / 1048576), heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576) },
      machine: { cores: s.cores, memory: s.memory },
      line: thin(list).map(x => ({ at: x.at, busy: x.busy / (x.wall || 1), machine: x.cores ? x.cores.reduce((a, b) => a + b, 0) / x.cores.length : null, late: Math.round(x.late), rssMb: Math.round(x.rss / 1048576) }))
    };
  }
  // At most 120 points for the page's line.
  function thin(list) {
    const step = Math.ceil(list.length / 120);
    if (step <= 1) return list;
    const out = [];
    for (let i = 0; i < list.length; i += step) out.push(join(list.slice(i, i + step)));
    return out;
  }

  function start() {
    if (timer) return;
    beatAt = slotAt = perf.now(); beatCpu = slotCpu = cpuMs(); elu = perf.eventLoopUtilization();
    const n = meter.read(fresh); beatBase.set(fresh.subarray(0, n)); slotBase.set(fresh.subarray(0, n));
    try { machine.cores(); } catch {}
    try { watcher = new PerformanceObserver(onGc); watcher.observe({ entryTypes: ["gc"] }); } catch { watcher = null; }
    timer = setInterval(beat, BEAT_MS); timer.unref?.();
  }
  function stop() { clearInterval(timer); timer = null; watcher?.disconnect(); watcher = null; }
  return { start, stop, report, _beat: beat };
}

module.exports = { createHistory, FREEZE_MS, MINUTES };
