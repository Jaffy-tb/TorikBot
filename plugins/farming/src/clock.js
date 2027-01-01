// 1.1.3: can this bot's game clock be trusted?
// The owner (2026-12-26): "its night and its still farming". On 26.1 mineflayer counted the day clock
// forward itself and fell about 16,000 ticks behind while the process was busy, so the bot read
// morning at night. Core rc.82 pins bot.time to the server's clock again; this is the farm's
// own check on top: a missing clock, or one that disagrees with most of the other bots in the
// same world, is not trusted, and farming then treats it as night (a lost harvest beats a bot
// in the farm at night).
const DAY = 24000;
const bots = new Map();   // bot id -> bot

function watch(id, bot) {
  bots.set(id, bot);
  bot.once("end", () => { if (bots.get(id) === bot) bots.delete(id); });
}
const timeOf = bot => { const t = bot?.time?.timeOfDay; return typeof t === "number" && Number.isFinite(t) ? ((t % DAY) + DAY) % DAY : null; };
const noNight = dimension => /^(minecraft:)?the_(end|nether)$/.test(dimension);
// Shortest distance between two times of day (wraps at 24000).
const apart = (a, b) => { const d = Math.abs(a - b) % DAY; return Math.min(d, DAY - d); };

// { time, ok, why, others } for one bot. ok=false: don't trust it, treat as night.
function read(id, { now = Date.now() } = {}) {
  const bot = bots.get(id), own = timeOf(bot);
  const dim = String(bot?.game?.dimension || "");
  const others = [...bots.entries()].filter(([k, o]) => k !== id && o?.entity && String(o.game?.dimension || "") === dim && timeOf(o) !== null)
    .map(([k, o]) => ({ id: k, time: Math.round(timeOf(o)) }));
  const base = { time: own === null ? null : Math.round(own), cycle: bot?.time?.doDaylightCycle ?? null, synced: bot?.time?.serverSynced ?? null, syncAgeMs: typeof bot?.time?.syncedAt === "number" ? now - bot.time.syncedAt : null, others };
  // No nights there. And on 26.1 a bot's clock in the End always reads 0 and is tied to nothing, which counted as night for good.
  if (noNight(dim)) return { ...base, time: 6000, ok: true, why: "" };
  if (own === null) return { ...base, ok: false, why: "no game time from the server yet" };
  // Core rc.82: serverSynced = tied to the server's clock; syncedAt = Date.now() of the last time packet (one a second).
  if (bot.time.serverSynced === false) return { ...base, ok: false, why: "the clock isn't tied to the server" };
  if (typeof bot.time.syncedAt === "number" && now - bot.time.syncedAt > 5000) return { ...base, ok: false, why: `no time packet for ${Math.round((now - bot.time.syncedAt) / 1000)}s` };
  const off = others.filter(o => apart(o.time, own) > 1200);
  if (others.length && off.length * 2 >= others.length) return { ...base, ok: false, why: `its clock disagrees with ${off.length} of ${others.length} other bots` };
  return { ...base, ok: true, why: "" };
}

module.exports = { watch, read, apart, _bots: bots, DAY };
