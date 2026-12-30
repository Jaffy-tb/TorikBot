// Where the wanted blocks are. One search fills a list; after that the list is kept right by
// the block changes the server reports anyway, so mining a vein costs no further searches.
const { Vec3 } = require("vec3");
const { keyOf, between } = require("./util");
const { SIDES } = require("./terrain");
const { PLANT } = require("./catalog");
const { WATER } = require("./cells");

const MOVED = 14;            // blocks from where the last search was made before looking again
const STALE_MS = 45000, EMPTY_MS = 10000;
const NEARBY_S = 12;         // veins this many seconds of digging apart count as close together
const FAR = 128;             // about as far as servers show the world
const WET = 24;              // blocks a dry one may be further away than one under water
const BATCH = 400;           // blocks checked for open sides in one go

function createScout({ bot, cfg, target, finder, turnstile, terrain, log = () => {} }) {
  const legit = cfg.mineMode === "legit";
  const inBand = p => (cfg.minY === null || p.y >= cfg.minY) && (cfg.maxY === null || p.y <= cfg.maxY);
  const spots = new Map();         // key -> position
  const givenUp = new Set();       // out of reach, for as long as this run lasts
  const veins = new Map();         // key -> the vein it belongs to: { p, count, worth }
  const byVein = !!target.band && cfg.mineMode === "xray" && !target.trees;
  let centre = null, searchedAt = 0, complete = false, pending = null;

  const onChange = (before, after) => {
    const p = after?.position || before?.position; if (!p) return;
    const k = keyOf(p);
    if (after && target.ids.has(after.type)) { if (inBand(p) && between(p, bot.entity?.position || p) <= cfg.searchRadius) spots.set(k, p); }
    else if (spots.size) spots.delete(k);
    // Legit mode: a block that opens up shows its neighbours.
    if (legit && after?.boundingBox === "empty") for (const [x, y, z] of SIDES) {
      const n = p.offset(x, y, z), b = terrain.at(n);
      if (b && target.ids.has(b.type) && inBand(n)) spots.set(keyOf(n), n);
    }
  };
  bot.on("blockUpdate", onChange);

  async function search() {
    const me = bot.entity.position.clone(), radius = cfg.searchRadius;
    // Outside the wanted heights: look from the nearest wanted one.
    const y = Math.max(cfg.minY ?? -Infinity, Math.min(cfg.maxY ?? Infinity, me.y));
    const points = [new Vec3(me.x, y, me.z)];
    // Ore far below or above: look around its best level too.
    if (target.band && cfg.mineMode === "xray" && Math.abs(me.y - target.band.best) > radius / 2) points.push(new Vec3(me.x, target.band.best, me.z));
    const found = new Map(); let cut = false;
    for (const point of points) await turnstile(() => {
      if (!bot.entity) return;
      const started = Date.now();
      const opts = { matching: [...target.ids], point, maxDistance: radius, count: legit || cfg.minY !== null || cfg.maxY !== null ? 4000 : target.band ? 256 : 128, budgetMs: 40 };
      const list = finder ? finder.findBlocks(bot, opts) : bot.findBlocks(opts);
      if (finder?.findBlocks.lastTruncated) cut = true;
      for (const p of list) if (inBand(p)) found.set(keyOf(p), p);
      const took = Date.now() - started;
      if (took > 250) log("warn", `a block search took ${took} ms`);
    });
    // Legit mode only wants what touches air. Sorted out here, a piece at a time.
    let list = [...found];
    if (legit) {
      const open = [];
      for (let i = 0; i < list.length && open.length < 256; i += BATCH) await turnstile(() => { for (const e of list.slice(i, i + BATCH)) if (terrain.exposed(e[1])) open.push(e); });
      list = open;
    }
    spots.clear();
    for (const [k, p] of list) spots.set(k, p);
    if (byVein) countVeins();
    centre = me; searchedAt = Date.now(); complete = !cut;
  }
  // Blocks that touch each other are one vein. A vein is worth its own blocks plus a share of
  // those in the veins near it: a rich corner beats a lone block that is a little closer.
  function countVeins() {
    veins.clear();
    const all = [];
    for (const [k, p] of spots) {
      if (veins.has(k)) continue;
      const vein = { p, count: 1, worth: 0 }, queue = [p]; veins.set(k, vein); all.push(vein);
      for (const q of queue) for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
        const n = q.offset(x, y, z), nk = keyOf(n);
        if (spots.has(nk) && !veins.has(nk)) { veins.set(nk, vein); vein.count++; queue.push(n); }
      }
    }
    for (const v of all) for (const o of all) v.worth += v === o ? v.count : o.count * Math.max(0, 1 - digging(v.p, o.p) / NEARBY_S);
  }
  // Seconds it roughly takes to dig from one place to the other: level tunnels go quickest (it
  // walks while it digs), stairs take three blocks and a pause, and straight down is one block
  // and a fall per level. Straight up is stairs again.
  function digging(a, b) {
    const flat = Math.max(0, Math.abs(a.x - b.x) + Math.abs(a.z - b.z) - 1), high = Math.abs(a.y - b.y), stairs = Math.min(flat, high);
    return stairs * 1.15 + (flat - stairs) * 0.55 + (high - stairs) * (b.y > a.y ? 1.15 : 0.55);
  }
  // Digging under water takes five times as long and the bot has to come up for air in between, so
  // dry blocks come first even when they are some way off. Water plants only grow there.
  const dryRather = !target.blocks.every(n => PLANT.test(n));
  const wet = p => !!((terrain.look(p.x, p.y + 1, p.z) | terrain.look(p.x + 1, p.y, p.z) | terrain.look(p.x - 1, p.y, p.z) | terrain.look(p.x, p.y, p.z + 1) | terrain.look(p.x, p.y, p.z - 1)) & WATER);
  function price(k, p, me) {
    if (!byVein) return Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z) + Math.abs(p.y - me.y) * 1.3 + (dryRather && wet(p) ? WET : 0);   // height counts a little more
    const near = Math.hypot(p.x + 0.5 - me.x, p.y - 1.1 - me.y, p.z + 0.5 - me.z);
    if (near < 5) return near - 100;   // what is within reach comes first
    return (digging(me, { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }) + 2) / Math.pow(Math.max(1, veins.get(k)?.worth || 1), 0.7);
  }
  function due() {
    if (!centre) return true;
    const age = Date.now() - searchedAt;
    if (between(centre, bot.entity.position) > MOVED) return true;
    if (!spots.size) return age > (complete ? EMPTY_MS : 1500);
    return age > STALE_MS;
  }

  return {
    givenUp, spots,
    // Everything the server has sent so far, twice as far as the usual look or more: the middle of
    // the richest corner for its distance, and how much there is in all. null when there is nothing.
    async far() {
      let list = [];
      const point = bot.entity.position.clone();
      await turnstile(() => { if (!bot.entity) return; const opts = { matching: [...target.ids], point, maxDistance: FAR, count: 200, budgetMs: 60 }; list = (finder ? finder.findBlocks(bot, opts) : bot.findBlocks(opts)).filter(p => inBand(p) && !givenUp.has(keyOf(p))); });
      let best = null;
      for (const p of list) {
        const worth = list.reduce((n, o) => n + (between(o, p) < 24), 0) / (between(p, point) + 40);
        if (!best || worth > best.worth) best = { p, worth };
      }
      return best && { p: best.p, count: list.length };
    },
    async refresh(force = false) {
      if (!pending && (force || due())) pending = search().finally(() => { pending = null; });
      if (pending) await pending;
    },
    // Best candidates first.
    candidates(max = 24, accept = () => true) {
      const me = bot.entity.position, out = [];
      for (const [k, p] of spots) {
        if (givenUp.has(k)) continue;
        out.push({ p, d: price(k, p, me) });
      }
      out.sort((a, b) => a.d - b.d);
      const good = [];
      for (const { p } of out) {
        const b = terrain.at(p);
        if (b && !target.ids.has(b.type)) { spots.delete(keyOf(p)); continue; }
        if (b && accept(b)) good.push(p);
        if (good.length >= max) break;
      }
      return good;
    },
    giveUp: p => givenUp.add(keyOf(p)),
    forget: p => spots.delete(keyOf(p)),
    reset() { centre = null; },
    stop() { bot.removeListener("blockUpdate", onChange); spots.clear(); }
  };
}
module.exports = { createScout };
