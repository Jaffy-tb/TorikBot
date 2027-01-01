// Small things every part needs.
const sleep = ms => new Promise(done => setTimeout(done, ms));
// Thrown to unwind whatever the bot is doing: stop, gone, died, hurt, traced, stranger, time.
class Interrupt extends Error { constructor(kind, detail) { super(detail || kind); this.kind = kind; } }
const fail = (status, message) => Object.assign(new Error(message), { status });
const key = p => `${p.x},${p.y},${p.z}`;
// Another plugin may be missing or broken: ask it, and fall back.
const ask = (fn, fallback = null) => { try { const v = fn(); return v === undefined ? fallback : v; } catch { return fallback; } };
// Why something failed, without the places the shared helpers put into it.
const reasonOf = e => String(e?.message || e || "").replace(/\s*\((?:bot at|last walk|\d+ spots?)[^)]*\)*/g, "").replace(/\s*\bat -?\d+(?:\.\d+)?[, ]+-?\d+(?:\.\d+)?[, ]+-?\d+(?:\.\d+)?/g, "").replace(/-?\d+(?:\.\d+)?, ?-?\d+(?:\.\d+)?, ?-?\d+(?:\.\d+)?/g, "a spot").slice(0, 200).trim();
const count = (n, one, many = `${one}s`) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? one : many}`;

// Work that can be broken off at any moment. why() says what is in the way right now ({ kind, detail }
// or null); it is asked four times a second, also in the middle of a walk.
function createRun(why) {
  const waiting = new Set(); let stopped = null, timer = null;
  const reason = () => stopped || why();
  const check = () => { const r = reason(); if (r) throw new Interrupt(r.kind, r.detail); };
  const poke = () => { const r = reason(); if (r) for (const no of [...waiting]) no(new Interrupt(r.kind, r.detail)); };
  async function race(p) {
    Promise.resolve(p).catch(() => {});
    check();
    let no; const broken = new Promise((_, rej) => { no = rej; waiting.add(rej); });
    broken.catch(() => {});
    try { return await Promise.race([p, broken]); } finally { waiting.delete(no); }
  }
  return {
    check, race, interrupted: () => !!reason(), pause: ms => race(sleep(ms)),
    begin() { timer = setInterval(poke, 250); timer.unref?.(); },
    stop(detail = "stopped") { stopped = stopped || { kind: "stop", detail }; poke(); },
    end() { clearInterval(timer); }
  };
}
module.exports = { sleep, Interrupt, fail, key, ask, reasonOf, count, createRun };
