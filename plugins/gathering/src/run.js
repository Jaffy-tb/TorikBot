// One run of a bot's work, and how everything it does can be interrupted at once.
// Someone calls signal(kind); whatever is waiting in race() or pause() is thrown out with an
// Interrupt. Each kind has a rank; during an escape or a home trip only some are let through.
const { Interrupt } = require("./util");

const RANK = { trip: 1, health: 2, stuck: 3, yield: 4, danger: 5, air: 5.2, buried: 5.5, held: 6, dead: 7, stop: 9 };
const LET_THROUGH = {
  work: ["trip", "health", "stuck", "yield", "danger", "air", "buried", "held", "dead"],
  home: ["yield", "danger", "air", "buried", "held", "dead"],
  waiting: ["danger", "air", "buried", "dead"],
  unstick: ["health", "yield", "danger", "air", "buried", "held", "dead"],
  // Nearly out of air: that ends every other escape, but not the way up itself.
  escape: ["air", "buried", "held", "dead"],
  breathe: ["buried", "held", "dead"],
  digout: ["held", "dead"]
};
function createRun({ onInterrupt = () => {} } = {}) {
  let pending = null, mode = "work", stopped = false;
  const waiting = new Set();
  const run = {
    get stopped() { return stopped; },
    get mode() { return mode; },
    interrupted: () => !!pending,
    signal(kind, detail) {
      if (stopped) return;
      if (kind !== "stop" && !LET_THROUGH[mode].includes(kind)) return;
      if (pending && RANK[pending.kind] >= RANK[kind]) return;
      pending = new Interrupt(kind, detail);
      if (kind === "stop") stopped = true;
      try { onInterrupt(kind); } catch {}
      for (const reject of [...waiting]) reject(pending);
      waiting.clear();
    },
    check() { if (pending) throw pending; },
    // Hand over the interruption, so work can go on. A stop stays.
    take() { const p = pending; if (!stopped) pending = null; return p; },
    rethrow(e) { if (e instanceof Interrupt || e?.cancelled) throw pending || e; },
    async race(promise) {
      if (pending) { Promise.resolve(promise).catch(() => {}); throw pending; }
      let reject;
      const thrown = new Promise((_, no) => { reject = no; waiting.add(no); });
      try { return await Promise.race([promise, thrown]); }
      finally { waiting.delete(reject); Promise.resolve(promise).catch(() => {}); }
    },
    async pause(ms) {
      let timer;
      try { await run.race(new Promise(done => { timer = setTimeout(done, ms); })); } finally { clearTimeout(timer); }
    },
    async during(name, fn) {
      const before = mode; mode = name;
      try { return await fn(); } finally { mode = before; }
    }
  };
  return run;
}
module.exports = { createRun };
