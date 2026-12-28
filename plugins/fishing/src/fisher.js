// Fishing helpers that work on any mineflayer bot.
const wait = ms => new Promise(r => setTimeout(r, ms));
const AIR = new Set(["air", "cave_air", "void_air"]);

// Open water near the bot: a water block with air above it, preferably 3+ blocks away
// so the line lands in the water and not at the bot's feet.
function findWater(bot, radius = 8) {
  const id = bot.registry?.blocksByName?.water?.id;
  if (id == null || !bot.entity) return null;
  const me = bot.entity.position;
  const spots = bot.findBlocks({ matching: id, maxDistance: radius, count: 256 })
    .filter(p => AIR.has(bot.blockAt(p.offset(0, 1, 0))?.name));
  if (!spots.length) return null;
  const flat = p => Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z);
  const score = p => { const d = flat(p); return d < 2.5 ? 100 + d : Math.abs(d - 5); };   // about 5 blocks out is ideal
  return spots.sort((a, b) => score(a) - score(b))[0];
}

const solid = b => !!b && b.boundingBox === "block";
const clear = b => !!b && b.boundingBox === "empty" && !/water|lava|fire/.test(b.name);
const isWater = b => b?.name === "water";

// Is there nothing solid between the eye and the top of the water block?
function lineOfSight(bot, eye, water) {
  const target = water.offset(0.5, 0.95, 0.5);
  const d = target.minus(eye), len = d.norm(), steps = Math.ceil(len / 0.2);
  for (let i = 1; i < steps; i++) {
    const p = eye.plus(d.scaled(i / steps)).floored();
    if (p.equals(water)) return true;
    const b = bot.blockAt(p);
    if (!b) return false;
    if (b.boundingBox === "block") return false;
  }
  return true;
}

// Finds open water within radius and dry shoreline blocks to stand on next to it (up
// to 4 blocks above the water) with a clear view of the water. Picks one of
// the good spots at random (all within a few blocks of the closest one), so the bot
// doesn't stand on the same block every time. Returns a reason when there's none.
function findFishingSpot(bot, radius = 32, { skip = [], random = Math.random, spread = 10 } = {}) {
  const id = bot.registry?.blocksByName?.water?.id;
  if (id == null || !bot.entity) return { reason: "this Minecraft version has no water block?" };
  const me = bot.entity.position;
  const all = bot.findBlocks({ matching: id, maxDistance: radius, count: 2000 });
  const open = all.filter(p => isOpenWater(bot, p));
  if (!all.length) return { reason: `no water within ${radius} blocks`, waterCount: 0, openCount: 0 };
  if (!open.length) return { reason: `found ${all.length} water blocks within ${radius} blocks, but none is open water (needs air above and water around it)`, waterCount: all.length, openCount: 0 };
  open.sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
  const skipKey = new Set(skip.map(p => p.toString()));
  const stands = new Map();   // feet position -> { stand, water, cost }
  let bestCost = Infinity;
  for (const w of open.slice(0, 400)) {
    if (w.distanceTo(me) > bestCost + spread + 6) break;   // too far to make the shortlist
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
      const r = Math.max(Math.abs(dx), Math.abs(dz));
      if (r < 1) continue;
      for (let dy = 0; dy <= 4; dy++) {
        const floor = w.offset(dx, dy, dz), feet = floor.offset(0, 1, 0), key = feet.toString();
        if (skipKey.has(key) || stands.has(key)) continue;
        if (!solid(bot.blockAt(floor)) || !clear(bot.blockAt(feet)) || !clear(bot.blockAt(feet.offset(0, 1, 0)))) continue;
        if (!onShore(bot, floor, w.y)) continue;
        if (!lineOfSight(bot, feet.offset(0.5, 1.62, 0.5), w)) continue;
        const cost = feet.distanceTo(me);
        stands.set(key, { stand: feet, water: w, cost });
        bestCost = Math.min(bestCost, cost);
      }
    }
  }
  if (!stands.size) return { reason: `found ${open.length} open water blocks within ${radius} blocks, but no dry block next to them with a clear view of the water`, waterCount: all.length, openCount: open.length };
  const shortlist = [...stands.values()].filter(s => s.cost <= bestCost + spread);
  const pick = shortlist[Math.floor(random() * shortlist.length)];
  return { ...pick, choices: shortlist.length, waterCount: all.length, openCount: open.length };
}

// Right at the water's edge: a side neighbour is water (at water level), with nothing
// solid in between, so the bot stands on the shoreline and not a few blocks back.
function onShore(bot, floor, waterY) {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (!isWater(bot.blockAt(floor.offset(dx, waterY - floor.y, dz)))) continue;
    let open = true;
    for (let y = waterY + 1; y <= floor.y + 1; y++) if (solid(bot.blockAt(floor.offset(dx, y - floor.y, dz)))) { open = false; break; }
    if (open) return true;
  }
  return false;
}

function isOpenWater(bot, p) {
  if (!isWater(bot.blockAt(p)) || !AIR.has(bot.blockAt(p.offset(0, 1, 0))?.name)) return false;
  let around = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) if (isWater(bot.blockAt(p.offset(dx, 0, dz)))) around++;
  return around >= 4;   // part of a pool, not a single source block or a stream edge
}

// A random open-water block 2-7 blocks out that the bot can see from where it stands.
function pickCastTarget(bot, fallback, random = Math.random) {
  const me = bot.entity.position, eye = me.offset(0, 1.62, 0);
  const id = bot.registry?.blocksByName?.water?.id;
  const options = bot.findBlocks({ matching: id, maxDistance: 9, count: 300 }).filter(p => {
    const flat = Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z);
    return flat >= 2 && flat <= 7 && isOpenWater(bot, p) && lineOfSight(bot, eye, p);
  });
  return options.length ? options[Math.floor(random() * options.length)] : fallback;
}

// Walking rules for fishing trips: no digging or block placing, may drop up to 3
// blocks, and no "stay above STORAGE_MIN_Y" rule (that's for the storage bot).
function fishingMovements(bot) {
  try {
    const { Movements } = require("mineflayer-pathfinder");
    const m = new Movements(bot);
    m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; m.allowParkour = false; m.maxDropDown = 3;
    return m;
  } catch { return null; }   // keep the bot's own rules
}

// Walk so the bot stands on `stand`. Checks the real position afterwards (the
// pathfinder reports success when it finds no path at all), notices when the bot stops
// making progress (jumps, steps back and tries again), and finishes with a short manual
// walk when the pathfinder stops a little early.
async function walkTo(bot, goals, stand, timeoutMs = 60000, { stuckMs = 5000, retries = 2, onStuck = () => {} } = {}) {
  const center = stand.offset(0.5, 0, 0.5);
  const flat = () => Math.hypot(bot.entity.position.x - center.x, bot.entity.position.z - center.z);
  const dy = () => Math.abs(bot.entity.position.y - stand.y);
  const arrived = () => flat() <= 0.8 && dy() < 1;
  if (arrived()) return { status: "already there" };
  if (!bot.pathfinder) throw new Error("pathfinder is not loaded on this bot");
  const before = bot.pathfinder.movements, mine = fishingMovements(bot);
  const deadline = Date.now() + timeoutMs;
  let last = null, stuckCount = 0;
  const onPath = r => { last = { status: r.status, length: r.path?.length ?? 0 }; };
  bot.on("path_update", onPath);
  try {
    bot.physicsEnabled = true;
    if (mine) bot.pathfinder.setMovements(mine);
    for (let attempt = 0; attempt <= retries && !arrived(); attempt++) {
      try { await gotoWatched(bot, goals, stand, center, Math.max(1000, deadline - Date.now()), stuckMs); }
      catch (e) {
        if (!e.stuck) throw e;
        stuckCount++; onStuck(stuckCount);
        await unstick(bot);
        continue;
      }
      break;   // the pathfinder says it's done (maybe without moving); check below
    }
    if (!arrived() && flat() <= 3 && dy() < 1.2) await approach(bot, center, 3000);
  } finally {
    bot.removeListener("path_update", onPath);
    try { bot.pathfinder.setGoal(null); bot.clearControlStates?.(); } catch {}
    if (mine && before) try { bot.pathfinder.setMovements(before); } catch {}
  }
  if (!arrived()) {
    const why = stuckCount > retries ? `got stuck ${stuckCount} times on the way`
      : !last ? "the pathfinder never started"
      : last.status === "noPath" || last.length === 0 ? "the pathfinder found no path there"
      : `stopped ${flat().toFixed(1)} blocks short`;
    throw new Error(why);
  }
  return { status: "arrived", stuck: stuckCount };
}

// The pathfinder's goto, plus a time limit and a check that the bot keeps getting closer.
function gotoWatched(bot, goals, stand, center, timeoutMs, stuckMs) {
  return new Promise((resolve, reject) => {
    let best = Infinity, bestAt = Date.now(), done = false;
    const finish = (err) => { if (done) return; done = true; clearInterval(watch); clearTimeout(timer); err ? reject(err) : resolve(); };
    const watch = setInterval(() => {
      const d = bot.entity.position.distanceTo(center);
      if (d < best - 0.25) { best = d; bestAt = Date.now(); }
      else if (Date.now() - bestAt > stuckMs) { try { bot.pathfinder.setGoal(null); } catch {} finish(Object.assign(new Error("stuck"), { stuck: true })); }
    }, 250);
    const timer = setTimeout(() => finish(new Error(`walking took longer than ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    Promise.resolve(bot.pathfinder.goto(new goals.GoalBlock(stand.x, stand.y, stand.z))).then(() => finish(), e => finish(e));
  });
}

// Hop and back off a little, so the next path starts from a fresh spot.
async function unstick(bot) {
  try {
    bot.clearControlStates?.();
    bot.setControlState?.("jump", true); bot.setControlState?.("back", true);
    await wait(450);
    bot.setControlState?.("back", false); bot.setControlState?.("jump", false);
    bot.setControlState?.("left", Math.random() < 0.5); bot.setControlState?.("right", false);
    await wait(250);
  } finally { bot.clearControlStates?.(); await wait(250); }
}

// Walk straight at the block centre for the last metre or two, hopping if blocked.
async function approach(bot, center, timeoutMs) {
  const end = Date.now() + timeoutMs;
  try {
    while (Date.now() < end) {
      const p = bot.entity.position;
      if (Math.hypot(p.x - center.x, p.z - center.z) <= 0.35) break;
      await bot.lookAt(center.offset(0, 1.6, 0), true);
      bot.setControlState?.("sprint", false);
      bot.setControlState?.("forward", true);
      bot.setControlState?.("jump", !!bot.entity.isCollidedHorizontally);
      await wait(100);
    }
  } finally { bot.clearControlStates?.(); }
}

const BOBBER_NAMES = new Set(["fishing_bobber", "fishing_hook", "fishing_float"]);
const bobbers = bot => Object.values(bot.entities || {}).filter(e => BOBBER_NAMES.has(e.name) && e.position);

// Right-click once, then watch for our bobber (one that wasn't there before) to settle
// in water. Returns { ok, reason, bobber }.
async function castAndCheck(bot, { settleMs = 3000 } = {}) {
  const before = new Set(bobbers(bot).map(e => e.id));
  bot.activateItem();
  const end = Date.now() + settleMs;
  let mine = null;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, Math.min(250, settleMs)));
    mine = bobbers(bot).filter(e => !before.has(e.id)).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] || mine;
  }
  if (!mine) return { ok: false, reason: "no bobber appeared after casting" };
  if (!bot.entities[mine.id]) return { ok: false, reason: "the bobber disappeared right after casting" };
  const p = mine.position, here = bot.blockAt(p.floored()), below = bot.blockAt(p.offset(0, -0.4, 0).floored());
  if (isWater(here) || isWater(below)) return { ok: true, bobber: mine };
  return { ok: false, reason: `the bobber landed on ${here?.name === "air" || !here ? (below?.name || "something") : here.name}, not in water`, bobber: mine, landed: true };
}

const isRod = item => item?.name === "fishing_rod";
async function equipRod(bot) {
  if (isRod(bot.heldItem)) return bot.heldItem;
  const rod = bot.inventory.items().find(isRod);
  if (!rod) throw new Error("No fishing rod in the inventory");
  await bot.equip(rod, "hand");
  return rod;
}

async function aimAt(bot, water, random = Math.random) {
  // A slightly different point on the water each time.
  await bot.lookAt(water.offset(0.2 + random() * 0.6, 1, 0.2 + random() * 0.6), true);
}

// One catch: cast, wait for the bite (mineflayer reels in by itself), with a time limit
// so a line stuck on land doesn't hang forever.
async function catchOne(bot, timeoutMs = 90000) {
  let timer;
  try {
    await Promise.race([bot.fish(), new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error("No bite in time"), { timeout: true })), timeoutMs); })]);
    return true;
  } catch (e) {
    if (e.timeout) { try { bot.activateItem(); } catch {} return false; }   // reel the line back in
    throw e;
  } finally { clearTimeout(timer); }
}

const BOBBERS = new Set(["fishing_bobber", "fishing_hook", "fishing_float"]);
const bobberNear = (bot, pos, range = 3) => Object.values(bot.entities || {})
  .some(e => BOBBERS.has(e.name) && e.position && e.position.distanceTo(pos.offset(0.5, 1, 0.5)) <= range);

module.exports = { findFishingSpot, walkTo, lineOfSight, pickCastTarget, castAndCheck, isOpenWater, findWater, equipRod, aimAt, catchOne, isRod, bobberNear, wait };
