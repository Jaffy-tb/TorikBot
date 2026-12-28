// A clock for tests: minutes pass in milliseconds. Load it before the plugin.
const { AsyncResource } = require("node:async_hooks");
const real = { setImmediate: globalThis.setImmediate, now: Date.now };
let time = 1_700_000_000_000, order = 0;
const timers = new Set();
class Timer { ref() { return this; } unref() { return this; } hasRef() { return true; } }
function add(fn, ms, every, args) {
  const wait = Math.max(1, Number(ms) || 0);
  const t = Object.assign(new Timer(), { n: ++order, at: time + wait, every: every ? wait : 0, run: AsyncResource.bind(() => fn(...args)) });
  timers.add(t); return t;
}
Date.now = () => time;
globalThis.setTimeout = (fn, ms, ...args) => add(fn, ms, false, args);
globalThis.setInterval = (fn, ms, ...args) => add(fn, ms, true, args);
globalThis.clearTimeout = globalThis.clearInterval = t => { timers.delete(t); };
// Let everything that waits only on promises go on.
const settle = async () => { for (let i = 0; i < 2; i++) await new Promise(r => real.setImmediate(r)); };
// Pass time until `done()`, for at most ms. Resolves to whether it was done.
async function pass(ms, done = null) {
  const end = time + ms;
  await settle();
  for (;;) {
    if (done?.()) return true;
    let next = null;
    for (const t of timers) if (!next || t.at < next.at || (t.at === next.at && t.n < next.n)) next = t;
    if (!next || next.at > end) { time = end; return !!done?.(); }
    time = Math.max(time, next.at);
    if (next.every) { next.at = time + next.every; next.n = ++order; } else timers.delete(next);
    next.run();
    await settle();
  }
}
module.exports = { pass, settle, now: () => time, clear: () => timers.clear(), realNow: real.now };
