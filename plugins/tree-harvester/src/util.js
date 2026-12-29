// Small things every part needs.
const sleep = ms => new Promise(done => setTimeout(done, ms));
// Thrown to unwind whatever the bot is doing: stop, hold, trip, health, water, dead.
class Interrupt extends Error { constructor(kind, detail) { super(detail || kind); this.kind = kind; this.cancelled = true; } }
const key = p => `${p.x},${p.y},${p.z}`;
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const pretty = n => String(n || "").replace(/_/g, " ");
// Another plugin may be missing or broken: ask it, and fall back.
const ask = (fn, fallback = null) => { try { const v = fn(); return v === undefined ? fallback : v; } catch { return fallback; } };

// One bot's work that can be broken off at any moment. why() says what is in the way right now
// ({ kind, detail } or null); it is asked four times a second, also in the middle of a walk or dig.
function createRun(why) {
  const waiting = new Set(); let stopped = false, timer = null;
  const reason = () => stopped ? { kind: "stop", detail: "stopped" } : why();
  const check = () => { const r = reason(); if (r) throw new Interrupt(r.kind, r.detail); };
  const poke = () => { if (!waiting.size) return; const r = reason(); if (r) for (const no of [...waiting]) no(new Interrupt(r.kind, r.detail)); };
  async function race(p) {
    Promise.resolve(p).catch(() => {});   // also when this throws right away and nobody waits for p any more
    check();
    let no; const broken = new Promise((_, rej) => { no = rej; waiting.add(rej); });
    broken.catch(() => {});
    try { return await Promise.race([p, broken]); } finally { waiting.delete(no); }
  }
  return {
    check, race, poke, interrupted: () => !!reason(), pause: ms => race(sleep(ms)),
    begin() { timer = setInterval(poke, 250); timer.unref?.(); },
    stop() { stopped = true; clearInterval(timer); poke(); }, get stopped() { return stopped; },
    rethrow(e) { if (e instanceof Interrupt) throw e; check(); }
  };
}
module.exports = { sleep, Interrupt, key, flat, pretty, ask, createRun };
