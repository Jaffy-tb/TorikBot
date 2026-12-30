"use strict";
// The computer TorikBot runs on: processor (all cores and each one) and memory. Reading it costs
// about a millisecond, so history.js asks once per slot (5 s) and not more often.
const os = require("node:os");
const fs = require("node:fs");
const mb = n => Math.round(n / 1048576);

function createMachine({ cpus = os.cpus, total = os.totalmem, free = os.freemem, limit = () => process.constrainedMemory?.(), available = () => process.availableMemory?.() } = {}) {
  let last = null;
  // Busy share of every core since the last call, 0 to 1.
  function cores() {
    const times = cpus().map(c => c.times), before = last;
    last = times;
    if (!before || before.length !== times.length) return null;
    return times.map((t, i) => {
      const b = before[i]; let all = 0;
      for (const k in t) all += t[k] - b[k];
      return all > 0 ? Math.min(1, Math.max(0, 1 - (t.idle - b.idle) / all)) : 0;
    });
  }
  // A container can have less than the computer.
  function memory() {
    const t = total(), l = Number(limit() || 0), limited = l > 0 && l < t;
    return { totalMb: mb(t), freeMb: mb(limited ? Math.min(free(), available() ?? l) : free()), limitMb: limited ? mb(l) : null };
  }
  return { cores, memory };
}
const model = () => { try { return os.cpus()[0]?.model.replace(/\s+/g, " ").trim() || null; } catch { return null; } };
// Free space where the data is kept.
async function disk(dir) { try { const s = await fs.promises.statfs(dir); return { totalMb: mb(s.blocks * s.bsize), freeMb: mb(s.bavail * s.bsize) }; } catch { return null; } }

module.exports = { createMachine, model, disk };
