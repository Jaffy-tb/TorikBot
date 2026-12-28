// Small things every part of the plugin needs.
const sleep = ms => new Promise(done => setTimeout(done, ms));

// Thrown to unwind whatever a bot is doing. `kind` says why: stop, dead, danger, yield, health, trip.
// `cancelled` tells the shared chest helpers this was on purpose, not a problem to report.
class Interrupt extends Error {
  constructor(kind, detail = "") {
    super(detail || kind);
    this.name = "Interrupt";
    this.kind = kind;
    this.cancelled = true;
  }
}

// The job can't go on at all; the message is shown to the user.
class JobOver extends Error {}

const keyOf = p => `${p.x},${p.y},${p.z}`;
const showPos = p => p ? `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}` : "unknown";
const between = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const across = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const pretty = name => String(name || "").replace(/_/g, " ");

// JSON of game data, which can hold numbers too big for plain JSON.
const jsonOf = v => { try { return JSON.stringify(v, (k, x) => typeof x === "bigint" ? String(x) : x) || ""; } catch { return ""; } };

// Another plugin may be missing, half loaded or broken: ask it, and fall back.
function ask(fn, fallback = null) {
  try { const v = fn(); return v === undefined ? fallback : v; } catch { return fallback; }
}
async function askAsync(fn, fallback = null) {
  try { const v = await fn(); return v === undefined ? fallback : v; } catch (e) { if (e instanceof Interrupt) throw e; return fallback; }
}

// Heavy work (block searches) of all bots goes through one line with a pause between two
// pieces, so many bots at once never add up to one long stall.
function createTurnstile(gapMs = 15) {
  let tail = Promise.resolve();
  return work => {
    const mine = tail.then(work);
    tail = mine.catch(() => {}).then(() => sleep(gapMs));
    return mine;
  };
}

module.exports = { sleep, Interrupt, JobOver, keyOf, showPos, between, across, pretty, jsonOf, ask, askAsync, createTurnstile };
