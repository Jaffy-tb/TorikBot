"use strict";
// rc.94 (2026-12-27): every packet a bot sent was its own write to the socket, and each socket
// write is a system call that goes through Docker's network to the VPN's proxy: 4% of all CPU
// in the 12-27 profile. A physics tick alone sends two or three packets per bot (position, look,
// tick_end) back to back. Now the socket is corked at a bot's first packet of a moment and
// uncorked right after that moment (process.nextTick), so the packets of one moment leave in one
// write, in the same order. Nothing waits longer than the code that is already running.
// TORIKBOT_WRITE_BATCH=off in the environment keeps one write per packet.
const stats = { bots: 0, batches: 0 };

function install(bot, { env = process.env } = {}) {
  const client = bot && bot._client;
  if (!client || typeof client.write !== "function" || client.torikBatched) return false;
  if (String(env.TORIKBOT_WRITE_BATCH || "").toLowerCase() === "off") return false;
  const write = client.write;
  let corked = null;
  const flush = () => { const s = corked; corked = null; try { s.uncork(); } catch {} };
  client.write = function batchedWrite() {
    const s = client.socket;
    if (corked === null && s && typeof s.cork === "function" && !s.destroyed && s.writable) {
      s.cork(); corked = s; stats.batches++;
      process.nextTick(flush);
    }
    return write.apply(this, arguments);
  };
  client.torikBatched = true;
  stats.bots++;
  return true;
}

module.exports = { install, stats };
