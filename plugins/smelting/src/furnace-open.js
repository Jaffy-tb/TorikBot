// Walk to a furnace (or blast furnace or smoker) and open it the way the storage plugin
// opens chests on a test server: stand where a face is in plain sight and within reach,
// hold plain food (the owner's rule: custom items run actions when used on blocks), aim at
// that face and click it with the real face and cursor spot.
const { Vec3 } = require("vec3");
const FACE = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
const REACH = 4.25;
const KIND = /^(furnace|blast_furnace|smoker)$/;
const key = p => `${p.x}, ${p.y}, ${p.z}`;
const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z;
const wait = ms => new Promise(r => setTimeout(r, ms));
const speed = () => require("./core-lib").speed();   // bot speed (Settings → General)

function visibleHit(bot, feet, block) {
  if (!bot.world?.raycast) return null;
  const eye = feet.offset(0, bot.entity.eyeHeight || 1.62, 0); let best = null;
  for (const [x, y, z] of [[.5, .5, .5], [.5, .5, .02], [.5, .5, .98], [.02, .5, .5], [.98, .5, .5], [.5, .98, .5], [.5, .02, .5]]) {
    const aim = block.position.offset(x, y, z), delta = aim.minus(eye), d = eye.distanceTo(aim);
    if (d > REACH + .8 || d < .001) continue;
    const hit = bot.world.raycast(eye, delta.scaled(1 / d), Math.min(REACH, d + .02));
    if (!same(hit?.position, block.position) || !hit.intersect || !FACE[hit.face]) continue;
    const dist = eye.distanceTo(hit.intersect);
    if (dist > REACH) continue;
    if (!best || dist < best.distance) best = { block, direction: new Vec3(...FACE[hit.face]), cursor: hit.intersect.minus(block.position), distance: dist };
  }
  return best;
}
const empty = b => !!b && (Array.isArray(b.shapes) ? b.shapes.length === 0 : b.boundingBox === "empty") && !/water|lava|fire|powder_snow/.test(b.name);
const floor = b => !!b && !/lava|fire|magma|cactus|powder_snow|campfire/.test(b.name) && (Array.isArray(b.shapes) ? b.shapes.some(s => s[4] >= .5) : b.boundingBox === "block");
function standingSpots(bot, block) {
  const out = [];
  for (let dy = -2; dy <= 1; dy++) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    const p = block.position.offset(dx, dy, dz);
    if (!empty(bot.blockAt(p)) || !empty(bot.blockAt(p.offset(0, 1, 0))) || !floor(bot.blockAt(p.offset(0, -1, 0)))) continue;
    if (visibleHit(bot, p.offset(.5, 0, .5), block)) out.push(p);
  }
  return out.sort((a, b) => bot.entity.position.distanceTo(a.offset(.5, 0, .5)) - bot.entity.position.distanceTo(b.offset(.5, 0, .5)));
}

// opts: { navigate(bot, goal, opts), goals, selectSafeHand(bot), check(), log(level, text) }
async function openFurnace(bot, f, { navigate, goals, selectSafeHand, check = () => {}, log = () => {} }) {
  const pos = new Vec3(f.x, f.y, f.z);
  const name = `${(f.kind || "furnace").replace("_", " ")} at ${key(pos)}`;
  let block = bot.blockAt(pos);
  if (!block || !KIND.test(block.name)) {
    await navigate(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 3), { attempts: 2, description: name });
    block = bot.blockAt(pos);
  }
  if (!block) throw new Error(`the ${name} isn't loaded`);
  if (!KIND.test(block.name)) throw Object.assign(new Error(`there's no furnace at ${key(pos)} any more (found ${block.name})`), { gone: true });
  let hit = visibleHit(bot, bot.entity.position, block);
  if (!hit) {
    const spots = standingSpots(bot, block);
    if (spots.length) {
      const goal = new goals.GoalCompositeAny(spots.slice(0, 12).map(s => new goals.GoalBlock(s.x, s.y, s.z)));
      try { await navigate(bot, goal, { attempts: 2, description: `a spot that sees the ${name}`, accept: () => !!visibleHit(bot, bot.entity.position, block) }); } catch (e) { log("warn", `Walking to the ${name}: ${e.message}`); }
    } else {
      try { await navigate(bot, new goals.GoalGetToBlock(pos.x, pos.y, pos.z), { attempts: 2, description: name }); } catch (e) { log("warn", `Walking to the ${name}: ${e.message}`); }
    }
    check();
    hit = visibleHit(bot, bot.entity.position, block);
  }
  if (!hit && !bot.world?.raycast) hit = { block, direction: new Vec3(0, 1, 0), cursor: new Vec3(.5, .5, .5), distance: bot.entity.position.distanceTo(pos.offset(.5, .5, .5)) };
  if (!hit) throw new Error(`couldn't find a place to stand where the ${name} is in sight and within reach`);
  try { bot.pathfinder?.setGoal(null); bot.clearControlStates?.(); } catch {}
  await selectSafeHand(bot);
  check();
  try { await bot.lookAt?.(block.position.offset(hit.cursor.x, hit.cursor.y, hit.cursor.z), speed().mode() !== "vanilla"); } catch {}
  await speed().wait(bot, "wait", 150);
  let last = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    check();
    let t;
    try {
      const w = await Promise.race([bot.openBlock(hit.block, hit.direction, hit.cursor),
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error("the server didn't open it within 10 s")), 10000); })]);
      if (!/furnace|smoker/.test(String(w?.type || ""))) { try { bot.closeWindow(w); } catch {} throw new Error(`opened a ${w?.type || "different"} window, not a furnace`); }
      return w;
    } catch (e) {
      last = e.message;
      log("warn", `The ${name} didn't open (try ${attempt} of 2): ${last}`);
      try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
      await speed().wait(bot, "wait", 800);
      hit = visibleHit(bot, bot.entity.position, block) || hit;
    } finally { clearTimeout(t); }
  }
  throw new Error(`the ${name} didn't open: ${last}`);
}
module.exports = { openFurnace, visibleHit, KIND };
