"use strict";
// rc.82 (2026-12-26): keeps bot.time on the server's clock.
//
// On 26.1 servers the time packet carries the world clocks (day time) only when one changes:
// at join, on /time set, when a night is slept through or the daylight cycle is switched.
// Every second it sends just the world age. Mineflayer counts the clocks forward itself, one
// tick per physics tick, and a busy process drops physics ticks, so each bot's day clock fell
// further behind the longer it was online (the farm bot read 4943, morning, at night).
//
// This pins every clock the server told us about to the age the server sends every second:
//   ticks = ticks at the last clock update + (age now - age then) * rate
// It runs just before Mineflayer's own time handler, which then computes timeOfDay, isDay and
// the rest from the corrected clock. Older servers (time inside the packet) are left alone.
//
// bot.time.serverSynced: true once the bot's current dimension has a clock from the server.
// bot.time.syncedAt: Date.now() of the last time packet (the server sends one every second).

const toBig = v => {
  if (typeof v === "bigint") return v;
  if (Array.isArray(v) && v.length === 2) return (BigInt(v[0] | 0) << 32n) | BigInt(v[1] >>> 0);   // protodef i64 [high, low]
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  return null;
};

function install(bot, log = () => {}) {
  const client = bot && bot._client;
  if (!client || typeof client.prependListener !== "function") return null;
  const anchors = new Map();   // clock name -> { ticks: BigInt, partial, rate, age: BigInt }
  const nameOf = id => { try { return bot.registry?.dimensionsById?.[id]?.name ?? null; } catch { return null; } };
  let warned = false;
  const onTime = packet => {
    try {
      if (!packet || !Array.isArray(packet.clockUpdates)) return;   // pre-26.1 packet: Mineflayer reads packet.time
      const age = toBig(packet.age);
      if (age === null) return;
      const fresh = new Set();
      for (const u of packet.clockUpdates) {
        const name = nameOf(u && u.id), ticks = toBig(u && u.totalTicks);
        if (!name || ticks === null) continue;
        anchors.set(name, { ticks, partial: Number(u.partialTick) || 0, rate: Number(u.rate) || 0, age });
        fresh.add(name);   // Mineflayer stores this update itself, right after this handler
      }
      const time = bot.time;
      if (!time) return;
      const clocks = time.clocks || (time.clocks = {});
      for (const [name, a] of anchors) {
        if (fresh.has(name)) continue;
        const elapsed = Number(age - a.age);
        if (!(elapsed >= 0)) continue;   // an out-of-order packet: keep what we have
        const exact = a.partial + elapsed * a.rate, whole = Math.floor(exact);
        const c = clocks[name] || (clocks[name] = { id: null, totalTicks: 0, partialTick: 0, rate: a.rate });
        const ticks = a.ticks + BigInt(whole);
        c.totalTicks = typeof c.totalTicks === "bigint" ? ticks : Number(ticks);
        c.partialTick = exact - whole;
        c.rate = a.rate;
      }
      time.serverSynced = anchors.has(bot.game?.dimension);
      time.syncedAt = Date.now();
    } catch (e) {
      if (!warned) { warned = true; try { log("warn", `Game time: couldn't follow the server clock (${e.message}); using Mineflayer's own count`); } catch {} }
    }
  };
  client.prependListener("update_time", onTime);
  return { stop: () => client.removeListener("update_time", onTime), anchors };
}

module.exports = { install, toBig };
