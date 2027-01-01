"use strict";
// When a bot finds no place from where it can open a chest, the blocks between the two are kept in a small file, so the
// place can be built again elsewhere and the cause found. Only differences from the chest are in it, no places, no names of
// bots, servers or players. It stays in the folder stuck-maps beside the database and is never sent anywhere.
// save(bot, { goal, why }) -> file name or null · read(file) -> { from, goal, size, state(dx, dy, dz), cost(...), names, ... }
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const { Vec3 } = require("vec3");
const SIDE = 16, UP = 10, WIDEST = 160, HIGHEST = 64, MOST_CELLS = 700000, KEEP = 12, AGAIN_MS = 6 * 3600000, REST_MS = 60000;
const done = new Map(); let last = -Infinity;
const folder = () => path.join(path.dirname(require("../config/settings").dbPath), "stuck-maps");
const breath = () => new Promise(r => setImmediate(r));

async function save(bot, { goal, why = "" }, { dir = null, now = Date.now } = {}) {
  const me = bot.entity?.position, k = `${goal.x},${goal.y},${goal.z}`;
  if (!me || typeof bot.world?.getBlockStateId !== "function" || now() - last < REST_MS || now() - (done.get(k) ?? -Infinity) < AGAIN_MS) return null;
  dir ||= folder(); if (!fs.existsSync(path.dirname(dir))) return null;
  last = now(); done.set(k, last); if (done.size > 200) done.delete(done.keys().next().value);
  const f = me.floored(), lo = {}, size = {};
  for (const [a, room] of [["x", SIDE], ["y", UP], ["z", SIDE]]) { lo[a] = Math.min(f[a], goal[a]) - room; size[a] = Math.abs(f[a] - goal[a]) + 2 * room + 1; }
  if (size.x > WIDEST || size.z > WIDEST || size.y > HIGHEST || size.x * size.y * size.z > MOST_CELLS) return null;
  const pf = bot.pathfinder, m = pf?.movements, rules = m?.exclusionAreasStep || [], cells = new Int32Array(size.x * size.y * size.z), names = {}, costs = [];
  const p = new Vec3(0, 0, 0); let i = 0;
  for (let x = 0; x < size.x; x++) {
    for (let z = 0; z < size.z; z++) for (let y = 0; y < size.y; y++, i++) {
      p.x = lo.x + x; p.y = lo.y + y; p.z = lo.z + z;
      const loaded = bot.world.getColumnAt ? bot.world.getColumnAt(p) : true, s = loaded ? bot.world.getBlockStateId(p) : -1; cells[i] = s;
      if (s > 0) names[s] ??= bot.registry.blocksByStateId[s]?.name ?? "?";
      // What the keep-out rules ask for a step there; only where something can stand.
      if (rules.length && y && cells[i - 1] > 0 && (s === 0 || bot.registry.blocksByStateId[s]?.boundingBox === "empty")) { let c = 0; try { const b = bot.blockAt(p.clone(), false); for (const r of rules) c += Number(r(b)) || 0; } catch {} if (c) costs.push([i, c]); }
    }
    await breath(); if (!bot.entity) return null;
  }
  const rel = q => ({ x: q.x - goal.x, y: q.y - goal.y, z: q.z - goal.z }), moves = {};
  for (const [n, v] of Object.entries(m || {})) if (["boolean", "number"].includes(typeof v)) moves[n] = v;
  const head = { version: bot.version, why: String(why).replace(/-?\d+, -?\d+, -?\d+/g, "(a place)"), from: rel(me), low: rel(lo), size, names, costs, moves, think: pf?.thinkTimeout ?? null };
  const file = `stuck-${new Date(now()).toISOString().replace(/[:.]/g, "-")}.gz`, text = Buffer.from(JSON.stringify(head)), len = Buffer.alloc(4); len.writeUInt32LE(text.length);
  const data = await new Promise((ok, no) => zlib.gzip(Buffer.concat([len, text, Buffer.from(cells.buffer)]), (e, d) => e ? no(e) : ok(d)));
  await fs.promises.mkdir(dir, { recursive: true }); await fs.promises.writeFile(path.join(dir, file), data);
  const old = (await fs.promises.readdir(dir)).filter(n => /^stuck-.*\.gz$/.test(n)).sort().slice(0, -KEEP); for (const n of old) await fs.promises.unlink(path.join(dir, n)).catch(() => {});
  return file;
}
function read(file) {
  const all = zlib.gunzipSync(fs.readFileSync(file)), n = all.readUInt32LE(0), head = JSON.parse(all.subarray(4, 4 + n)), cells = new Int32Array(new Uint8Array(all.subarray(4 + n)).buffer), { size, low } = head, dear = new Map(head.costs);
  const at = (x, y, z) => { x -= low.x; y -= low.y; z -= low.z; return x < 0 || y < 0 || z < 0 || x >= size.x || y >= size.y || z >= size.z ? -1 : (x * size.z + z) * size.y + y; };
  return { ...head, state: (x, y, z) => { const i = at(x, y, z); return i < 0 ? -1 : cells[i]; }, cost: (x, y, z) => dear.get(at(x, y, z)) || 0 };
}
module.exports = { save, read, _reset: () => { done.clear(); last = -Infinity; } };
