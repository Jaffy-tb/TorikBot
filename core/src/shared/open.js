// Shared by the crafting, smelting, autoeat, inventory-drop, trading and librarian plugins
// (core/src/shared, via ctx.lib). Pauses follow the bot speed setting.
// Open a chest or crafting table the way the storage plugin does (copied from the
// inventory-drop plugin, which opens dumpchest reliably on a test server): stand where a
// face of the block is in plain sight, aim at that face, and click it with the real face
// and cursor spot (not Mineflayer's default top face, which some servers refuse when the
// top isn't visible). Every failure says why.
const { Vec3 } = require("vec3");
const FACE = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
const REACH = 4.25;
// Anvils too since core rc.46 (the anvil plugin), brewing stands since rc.48 (the brewing
// plugin); they open with openBlock like a crafting table.
// Shulker boxes since rc.50 (the kits plugin packs kits into them).
const CONTAINER = /^(chest|trapped_chest|barrel|crafting_table|anvil|chipped_anvil|damaged_anvil|brewing_stand|([a-z_]+_)?shulker_box)$/;
const NOT_A_CHEST = /^(crafting_table|anvil|chipped_anvil|damaged_anvil|brewing_stand)$/;
// Whether openChest opens this kind of block (plugins check before relying on a newer core).
const canOpen = name => CONTAINER.test(String(name || ""));
const speed = require("../bot/speed");
const wait = ms => new Promise(r => setTimeout(r, ms));
const key = p => `${p.x}, ${p.y}, ${p.z}`;
const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z;

// The block and, for a double chest, its other half.
function halves(bot, p) {
  const b = bot.blockAt(p); if (!b || !CONTAINER.test(b.name)) return [];
  const out = [b]; if (!/^(chest|trapped_chest)$/.test(b.name)) return out;
  const a = b.getProperties?.() || {};
  const clockwise = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] };
  if (!["left", "right"].includes(a.type) || !clockwise[a.facing]) return out;
  const [dx, dz] = clockwise[a.facing], sign = a.type === "left" ? 1 : -1;
  const other = bot.blockAt(p.offset(dx * sign, 0, dz * sign)); const q = other?.getProperties?.() || {};
  if (other?.name === b.name && q.facing === a.facing && q.type === (a.type === "left" ? "right" : "left")) out.push(other);
  return out;
}
// The closest chest face the bot can see from `feet`, with the exact spot to click.
function visibleHit(bot, feet, blocks) {
  if (!bot.world?.raycast) return null;
  const eye = feet.offset(0, bot.entity.eyeHeight || 1.62, 0); let best = null;
  for (const b of blocks) {
    for (const [x, y, z] of [[.5, .5, .5], [.25, .35, .5], [.75, .35, .5], [.5, .35, .25], [.5, .35, .75], [.5, .75, .5]]) {
      const aim = b.position.offset(x, y, z), delta = aim.minus(eye), d = eye.distanceTo(aim);
      if (d > REACH + .8 || d < .001) continue;
      const hit = bot.world.raycast(eye, delta.scaled(1 / d), Math.min(REACH, d + .02));
      if (!same(hit?.position, b.position) || !hit.intersect || !FACE[hit.face]) continue;
      const dist = eye.distanceTo(hit.intersect), v = hit.intersect.minus(eye);
      if (dist > REACH || dist < .001 || v.x * delta.x + v.y * delta.y + v.z * delta.z <= 0) continue;
      if (!best || dist < best.distance) best = { block: b, direction: new Vec3(...FACE[hit.face]), cursor: hit.intersect.minus(b.position), distance: dist };
    }
  }
  return best;
}
// What a ray from `feet` to the chest's middle hits first (for the error message).
function blocker(bot, feet, blocks) {
  if (!bot.world?.raycast) return null;
  const eye = feet.offset(0, bot.entity.eyeHeight || 1.62, 0), aim = blocks[0].position.offset(.5, .5, .5), d = eye.distanceTo(aim);
  if (d < .001) return null;
  const hit = bot.world.raycast(eye, aim.minus(eye).scaled(1 / d), d + .02);
  return hit && !blocks.some(b => same(b.position, hit.position)) ? `${hit.name} at ${key(hit.position)}` : null;
}
// Last resort when no clear ray reaches the chest but it IS within reach (the owner: bot right
// next to the supply chests, still "couldn't find a place to stand"). The server only
// checks the distance, not the line of sight, so click the face that points at the bot,
// preferring one whose neighbour block is open.
function reachHit(bot, feet, blocks) {
  const eye = feet.offset(0, bot.entity.eyeHeight || 1.62, 0); let best = null;
  for (const b of blocks) for (let f = 0; f < 6; f++) {
    const [x, y, z] = FACE[f], n = new Vec3(x, y, z);
    const center = b.position.offset(.5 + x * .5, .5 + y * .5, .5 + z * .5);
    // The point of that face closest to the eyes (that's what reach is measured to).
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), q = b.position;
    const spot = new Vec3(x ? center.x : clamp(eye.x, q.x + .1, q.x + .9), y ? center.y : clamp(eye.y, q.y + .1, q.y + .8), z ? center.z : clamp(eye.z, q.z + .1, q.z + .9));
    const dist = eye.distanceTo(spot);
    if (dist > 4.5) continue;                                   // a player's block reach
    const toEye = eye.minus(spot);
    if (toEye.x * x + toEye.y * y + toEye.z * z <= 0) continue;   // face points away from the bot
    const nb = bot.blockAt(b.position.offset(x, y, z));
    const open = !nb || nb.boundingBox === "empty" || (Array.isArray(nb.shapes) && nb.shapes.length === 0) || blocks.some(o => same(o.position, nb.position));
    const score = dist + (open ? 0 : 3);
    if (!best || score < best.score) best = { block: b, direction: n, cursor: spot.minus(b.position), distance: dist, score, noRay: true };
  }
  return best;
}
const empty = b => !!b && (Array.isArray(b.shapes) ? b.shapes.length === 0 : b.boundingBox === "empty") && !/water|lava|fire|powder_snow/.test(b.name);
const floor = b => !!b && !/lava|fire|magma|cactus|powder_snow|campfire/.test(b.name) && (Array.isArray(b.shapes) ? b.shapes.some(s => s[4] >= .5 && s[0] <= .5 && s[3] >= .5 && s[2] <= .5 && s[5] >= .5) : b.boundingBox === "block");
const feetOk = b => empty(b) || (!!b && Array.isArray(b.shapes) && b.shapes.length > 0 && b.shapes.every(s => s[4] <= .2) && !/water|lava|fire|powder_snow/.test(b.name));
// Spots to stand on (within 4 blocks) that see a face of the chest, nearest first.
function standingSpots(bot, blocks) {
  const seen = new Set(), out = [];
  for (const b of blocks) for (let dy = -3; dy <= 2; dy++) for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
    const p = b.position.offset(dx, dy, dz), k = key(p); if (seen.has(k)) continue; seen.add(k);
    if (!feetOk(bot.blockAt(p)) || !empty(bot.blockAt(p.offset(0, 1, 0))) || !floor(bot.blockAt(p.offset(0, -1, 0)))) continue;
    if (visibleHit(bot, p.offset(.5, 0, .5), blocks)) out.push(p);
  }
  return out.sort((a, b) => bot.entity.position.distanceTo(a.offset(.5, 0, .5)) - bot.entity.position.distanceTo(b.offset(.5, 0, .5)));
}
// rc.104 (12-27): a standing spot is used only if the bot could walk back from it to where it
// stands now. A bot walked to a spot on a ledge that it could only drop
// onto, found no way back up, and its orders failed for hours. The way back is planned
// with the bot's own route rules but no long drops into water, for 1.5 s at most; only a definite
// "no way" counts. A search that runs out of time counts as a way back, as before rc.104.
const BACK_MS = 1500;
async function wayBack(bot, spot, goals) {
  const pf = bot.pathfinder, me = bot.entity && bot.entity.position;
  if (!me || !pf || typeof pf.getPathFromTo !== "function" || !pf.movements || !goals || typeof goals.GoalNear !== "function") return true;
  let mv;
  try { mv = Object.assign(Object.create(Object.getPrototypeOf(pf.movements)), pf.movements); mv.infiniteLiquidDropdownDistance = false; } catch { return true; }
  const goal = new goals.GoalNear(Math.floor(me.x), Math.floor(me.y), Math.floor(me.z), 2);
  const route = bot.torikRoute, before = route ? route.search : undefined;   // path-budget's note of the bot's own search
  const t0 = Date.now();
  try {
    const gen = pf.getPathFromTo(mv, new Vec3(spot.x + .5, spot.y, spot.z + .5), goal, { timeout: BACK_MS, tickTimeout: 8, optimizePath: false });
    for (let s = gen.next(); !s.done; s = gen.next()) {
      const st = s.value && s.value.result && s.value.result.status;
      if (st === "success") return true;
      if (st === "noPath") return false;
      if (st !== "partial" || Date.now() - t0 > BACK_MS + 500) return true;
      await wait(5);
    }
  } catch { return true; } finally { if (route) route.search = before; }
  return true;
}
// rc.104: when the bot is far from the chest (the caller's own walk didn't get it close), the
// spot it can walk to goes first. The nearest spots can be ones it can't reach: a bot came
// from above, its four nearest spots were on a ledge it couldn't get to (or only by
// dropping, with no way back), and the floor spots it had used all morning came later. One
// planning search to any of the spots (the bot doesn't move), 3 s at most; a spot with no way
// back is left out and the search runs again (3 rounds at most). Anything unclear: the old order.
const PICK_MS = 3000;
async function reachableFirst(bot, spots, goals, say = () => {}) {
  const pf = bot.pathfinder, me = bot.entity && bot.entity.position;
  if (!me || !pf || typeof pf.getPathFromTo !== "function" || !pf.movements || !goals || typeof goals.GoalCompositeAny !== "function" || typeof goals.GoalNear !== "function" || spots.length < 2) return spots;
  let mv; try { mv = Object.assign(Object.create(Object.getPrototypeOf(pf.movements)), pf.movements); } catch { return spots; }
  const route = bot.torikRoute, before = route ? route.search : undefined;
  const left = new Set(spots), dropped = [];
  try {
    for (let round = 0; round < 3 && left.size; round++) {
      const list = spots.filter(s => left.has(s)), t0 = Date.now();
      const gen = pf.getPathFromTo(mv, me, new goals.GoalCompositeAny(list.map(s => new goals.GoalNear(s.x, s.y, s.z, 0))), { timeout: PICK_MS, tickTimeout: 8, optimizePath: false });
      let pick = null, done = false;
      for (let st = gen.next(); !st.done; st = gen.next()) {
        const r = st.value && st.value.result, status = r && r.status;
        if (status === "success") { const end = r.path && r.path[r.path.length - 1]; pick = end ? list.find(s => s.x === Math.floor(end.x) && s.y === Math.floor(end.y) && s.z === Math.floor(end.z)) || null : null; break; }
        if (status !== "partial" || Date.now() - t0 > PICK_MS + 500) { done = true; break; }
        await wait(5);
      }
      if (route) route.search = before;
      if (!pick || done) break;
      if (await wayBack(bot, pick, goals)) {
        if (pick !== spots[0]) say(`walking to the spot at ${key(pick)} first: it's one the bot can get to`, "info");
        return [pick, ...spots.filter(s => s !== pick && !dropped.includes(s))];
      }
      left.delete(pick); dropped.push(pick);
    }
  } catch { /* the old order */ } finally { if (route) route.search = before; }
  return dropped.length ? [...spots.filter(s => !dropped.includes(s)), ...dropped] : spots;
}
// Walk to `target` in a straight line with the movement keys (no pathfinder), jumping up
// one block when needed. Stops when there, when it stops getting closer, or after a while.
// Only for short hops (up to 10 blocks, about the same height).
// Never steps off an edge (the owner, 2026-12-13: a bot walked into a hole
// and died): before every step it checks the ground just ahead and stops at a drop deeper
// than one block, at lava, fire, water or magma, or where the world isn't loaded.
const HAZARD = /lava|fire|magma|powder_snow|cactus|sweet_berry|water|wither_rose|pointed_dripstone/;
function edgeAhead(bot, target, look = .8) {
  const p = bot.entity.position, dx = target.x - p.x, dz = target.z - p.z, d = Math.hypot(dx, dz);
  if (d < .05) return null;
  const k = Math.min(look, d) / d, ax = Math.floor(p.x + dx * k), az = Math.floor(p.z + dz * k), fy = Math.floor(p.y + .01);
  const at = dy => bot.blockAt(new Vec3(ax, fy + dy, az));
  const feet = at(0), below = at(-1), below2 = at(-2), spot = `${ax}, ${fy - 1}, ${az}`;
  if (!feet || !below) return `the ground ahead (${spot}) isn't loaded`;
  for (const b of [feet, below]) if (HAZARD.test(b.name)) return `${b.name} ahead at ${b.position ? key(b.position) : spot}`;
  if (!empty(feet)) return null;                       // a wall or a step: jumping or stalling handles it
  if (floor(below)) return null;
  if (empty(below) && below2 && floor(below2) && !HAZARD.test(below2.name)) return null;   // a one-block step down
  return `a drop ahead at ${spot}`;
}
async function straightWalk(bot, target, ms = 10000) {
  const flat = () => Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z);
  if (flat() > 10 || Math.abs(target.y - bot.entity.position.y) > 1.5 || typeof bot.setControlState !== "function") return { arrived: false, left: flat() };
  const start = Date.now(); let best = flat(), lastGain = Date.now(), stopped = null;
  try {
    while (Date.now() - start < ms) {
      const d = flat(); if (d < .35) break;
      const p = bot.entity.position;
      if (bot.blockAt && (stopped = edgeAhead(bot, target))) break;
      try { await bot.lookAt(new Vec3(target.x, p.y + (bot.entity.eyeHeight || 1.62), target.z), true); } catch {}
      bot.setControlState("forward", true);
      bot.setControlState("jump", target.y > p.y + .5 && bot.entity.isCollidedHorizontally !== false);
      await wait(50);
      if (flat() < best - .05) { best = flat(); lastGain = Date.now(); } else if (Date.now() - lastGain > 1200) break;
    }
  } finally { try { bot.clearControlStates(); } catch {} }
  await stopMoving(bot);
  return { arrived: flat() < .7, left: flat(), stopped };
}
async function stopMoving(bot) {
  try { bot.pathfinder?.setGoal(null); } catch {}
  try { bot.clearControlStates?.(); } catch {}
  for (let i = 0; i < 8; i++) { const v = bot.entity?.velocity; if (!v || (Math.abs(v.x) < .01 && Math.abs(v.z) < .01)) break; await wait(100); }
  await wait(150);
}

// opts: { goals, walk(goal, description, ms), say(text, kind), log(level, text) }
// Returns the open window. Throws an Error that says why it couldn't open.
async function openChest(bot, pos, { goals, walk, say = () => {}, label = `chest at ${key(pos)}` } = {}) {
  let blocks = halves(bot, pos);
  if (!blocks.length) {
    // Not loaded or not a chest: walk close first, then look again.
    if (walk && goals) { try { await walk(new goals.GoalNear(pos.x, pos.y, pos.z, 3), label, 60000); } catch (e) { throw new Error(`couldn't get to the ${label}: ${e.message}`); } }
    blocks = halves(bot, pos);
    if (!blocks.length) { const b = bot.blockAt(pos); throw new Error(`there's no ${label.replace(/ at .*/, "")} at ${key(pos)} (${b ? `found ${b.name}` : "that spot isn't loaded"})`); }
  }
  let hit = visibleHit(bot, bot.entity.position, blocks), lastWalk = "";
  // Within reach but no clear ray: click anyway (the server doesn't check line of sight).
  const tryReach = () => { const r = reachHit(bot, bot.entity.position, blocks); if (r) say(`no clear line of sight to the ${label}${blocker(bot, bot.entity.position, blocks) ? ` (${blocker(bot, bot.entity.position, blocks)} is in the way)` : ""}; it's within reach, so clicking its ${faceName(r.direction)} face anyway`, "info"); return r; };
  if (!hit && bot.world?.raycast) hit = tryReach();
  // Walk somewhere close. When the pathfinder gives up without moving the bot (seen:
  // "no path" even to open floor 2 blocks away), walk there in a straight line instead.
  const walkTo = async (goal, what, target) => {
    const from = bot.entity.position.clone(); let err = "";
    if (walk && goal) { try { await walk(goal, what, 60000); } catch (e) { err = e.message; } }
    await stopMoving(bot);
    if (target && bot.entity.position.distanceTo(from) < .5 && bot.entity.position.distanceTo(target) > .7) {
      say(`the pathfinder didn't move the bot toward ${key(target.floored())} (no path); walking there in a straight line`, "info");
      const moved = await straightWalk(bot, target);
      if (!moved.arrived) err = `the pathfinder found no path and walking straight there stopped ${moved.left.toFixed(1)} blocks short${moved.stopped ? ` (${moved.stopped})` : ""}${err ? ` (${err})` : ""}`;
    } else if (target && bot.entity.position.distanceTo(target) > 1.5) err = `the path ended ${bot.entity.position.distanceTo(target).toFixed(1)} blocks short${err ? ` (${err})` : ""}`;
    if (err) lastWalk = `${key(target ? target.floored() : pos)}: ${err}`;
    return visibleHit(bot, bot.entity.position, blocks) || tryReach();
  };
  if (!hit && bot.world?.raycast) {
    // Spots that see an open face (chests in a wall often have one open side), nearest first.
    let spots = standingSpots(bot, blocks);
    if (walk && goals && spots.length > 1 && bot.entity.position.distanceTo(pos.offset(.5, .5, .5)) > 6) spots = await reachableFirst(bot, spots, goals, say);
    spots = spots.slice(0, 4);
    let traps = 0;
    for (const s of spots) {
      if (hit || !goals) break;
      // rc.104: never a spot it couldn't walk back from (wayBack).
      if (walk && bot.entity.position.distanceTo(s.offset(.5, 0, .5)) > 1.5 && !(await wayBack(bot, s, goals))) {
        traps++; say(`not using the spot at ${key(s)} to open the ${label}: no way to walk back from it`, "info"); continue;
      }
      hit = await walkTo(walk ? new goals.GoalNear(s.x, s.y, s.z, 0) : null, `a spot that can see the ${label}`, s.offset(.5, 0, .5));
    }
    // Then straight up to it (a glass wall in front: click through it from within reach). Not
    // when spots that see it had no way back: walking "near" it would end on the same spots.
    for (const r of [2, 3]) {
      if (hit || !goals?.GoalNear || traps) break;
      const me = bot.entity.position, c = pos.offset(.5, 0, .5), d = me.distanceTo(c);
      const target = d > r ? me.plus(c.minus(me).scaled((d - r) / d)) : null;
      hit = await walkTo(walk ? new goals.GoalNear(pos.x, pos.y, pos.z, r) : null, label, target && new Vec3(target.x, me.y, target.z));
    }
    if (!spots.length && !hit && walk && goals) hit = await walkTo(new goals.GoalGetToBlock(pos.x, pos.y, pos.z), label, null);
    if (!hit) {
      const me = bot.entity.position, why = blocker(bot, me, blocks);
      throw new Error(`couldn't find a place to stand where the ${label} is in sight and within reach (bot at ${key(me.floored())}, ${me.distanceTo(pos.offset(.5, .5, .5)).toFixed(1)} blocks away${why ? `; ${why} blocks the view` : ""}${lastWalk ? `; last walk to ${lastWalk}` : spots.length ? `; ${spots.length} spots looked usable` : "; no free spot near it"}${traps ? `; ${traps} spot${traps > 1 ? "s" : ""} that could see it had no way to walk back` : ""})`);
    }
  }
  if (!hit) {
    // No raycast available (old Mineflayer): plain open after walking next to it.
    if (bot.entity.position.distanceTo(pos.offset(.5, .5, .5)) > 4 && walk && goals) await walk(new goals.GoalGetToBlock(pos.x, pos.y, pos.z), label, 60000);
    hit = { block: blocks[0], direction: new Vec3(0, 1, 0), cursor: new Vec3(.5, .5, .5) };
  }
  await stopMoving(bot);
  const me = bot.entity.position;
  say(`standing at ${Math.floor(me.x)}, ${Math.floor(me.y)}, ${Math.floor(me.z)}; opening the ${label} by its ${faceName(hit.direction)} face${hit.distance ? ` (${hit.distance.toFixed(1)} blocks)` : ""}`, "info");

  // Two tries. Watch the packets so the error can say what the server did.
  const c = bot._client; let opened = 0, items = 0;
  const onOpen = () => { opened++; }, onItems = () => { items++; };
  c?.on?.("open_window", onOpen); c?.on?.("window_items", onItems);
  try {
    let last = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt > 1) {
        try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
        await speed.wait(bot, "wait", 800); await stopMoving(bot);
        hit = visibleHit(bot, bot.entity.position, blocks) || hit;
      }
      // Vanilla speed turns the head smoothly like a player; fast snaps to the spot.
      try { await bot.lookAt?.(hit.block.position.offset(hit.cursor.x, hit.cursor.y, hit.cursor.z), speed.mode() !== "vanilla"); } catch {}
      opened = 0; items = 0;
      let t;
      try {
        const opening = NOT_A_CHEST.test(hit.block.name) ? bot.openBlock(hit.block, hit.direction, hit.cursor) : bot.openContainer(hit.block, hit.direction, hit.cursor);
        return await Promise.race([opening,
          new Promise((_, rej) => { t = setTimeout(() => rej(new Error("timeout")), 8000); })]);
      } catch (e) {
        last = e.message === "timeout"
          ? (opened ? "the server opened it but never sent what's inside" : "the server didn't open it (no reply to the click)")
          : e.message;
        say(`the ${label} didn't open (try ${attempt} of 2): ${last}; clicked the ${faceName(hit.direction)} face from ${hit.distance ? hit.distance.toFixed(1) : "?"} blocks`, "alert");
      } finally { clearTimeout(t); }
    }
    throw new Error(`the ${label} didn't open: ${last}`);
  } finally { c?.removeListener?.("open_window", onOpen); c?.removeListener?.("window_items", onItems); }
}
function faceName(d) { return d.y > 0 ? "top" : d.y < 0 ? "bottom" : d.x > 0 ? "east" : d.x < 0 ? "west" : d.z > 0 ? "south" : "north"; }
module.exports = { reachableFirst, wayBack, openChest, canOpen, visibleHit, reachHit, halves, standingSpots, straightWalk, edgeAhead };
