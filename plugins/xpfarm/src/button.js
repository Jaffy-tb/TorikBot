// Pressing the farm's button (or lever) like a player: hold something harmless, look at the
// button's visible face and click that face, then check the block really turned powered.
// Pauses follow the bot speed setting; each press reports click-ok / click-ignored to it.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const REACH = 4.5;   // a player's block reach
// The server (1.20.5+) accepts a click within block reach + 1 of the block's box; stay a bit inside.
const SERVER_REACH = 5.0;
const DIRS = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
const isButton = name => /_button$/.test(name || "");
const pressable = name => isButton(name) || name === "lever";

// The face to click and the exact cursor spot on it. A button "facing" north sits on the
// south face of the block behind it and shows its north side; floor/ceiling ones face up/down.
function aim(block) {
  const p = block.getProperties?.() || {};
  if (p.face === "floor") return { direction: new Vec3(0, 1, 0), cursor: new Vec3(0.5, isButton(block.name) ? 0.125 : 0.6, 0.5) };
  if (p.face === "ceiling") return { direction: new Vec3(0, -1, 0), cursor: new Vec3(0.5, isButton(block.name) ? 0.875 : 0.4, 0.5) };
  const [x, , z] = DIRS[p.facing] || [0, 0, -1], depth = isButton(block.name) ? 0.375 : 0.1;
  return { direction: new Vec3(x, 0, z), cursor: new Vec3(0.5 - x * depth, 0.5, 0.5 - z * depth) };
}
const eye = bot => bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
// Within reach when the nearest point of the button's block is close enough for the server.
function reachOf(bot, p) {
  const o = eye(bot), c = (v, lo) => Math.max(lo, Math.min(v, lo + 1));
  return o.distanceTo(new Vec3(c(o.x, p.x), c(o.y, p.y), c(o.z, p.z)));
}
function inReach(bot, p) {
  const pos = new Vec3(p.x, p.y, p.z);   // saved spots are plain {x,y,z}; Mineflayer's blockAt needs a Vec3
  if (!bot.blockAt?.(pos)) return false;
  return reachOf(bot, pos) <= SERVER_REACH;
}
// How far (degrees) the bot's head points away from a point.
function facing(bot, p) {
  const e = bot.entity, o = eye(bot), d = p.minus(o), len = d.norm?.() || Math.hypot(d.x, d.y, d.z);
  if (typeof e.yaw !== "number" || typeof e.pitch !== "number" || !len) return 0;
  const v = { x: -Math.sin(e.yaw) * Math.cos(e.pitch), y: Math.sin(e.pitch), z: -Math.cos(e.yaw) * Math.cos(e.pitch) };
  return Math.acos(Math.max(-1, Math.min(1, (v.x * d.x + v.y * d.y + v.z * d.z) / len))) * 180 / Math.PI;
}
const powered = b => b?.getProperties?.().powered === true || b?.getProperties?.().powered === "true";

// Press it once. Out of reach: approach() walks somewhere closer first (the runner's
// no-dig walk to the press spot, or next to the button). Resolves { ok, walked, how } or
// throws with the reason. A press counts when the button turns powered OR a splash potion
// flies out near it. A test server (a newer version via a translator)
// can show a button as powered all the time, so "powered" alone is never trusted to skip
// the click (1.0.1 skipped it and said "pressed": the bot never looked or clicked).
async function press(bot, pos, { approach, say = () => {}, nap = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const at = new Vec3(pos.x, pos.y, pos.z);
  let block = bot.blockAt?.(at);
  if (!block) throw new Error(`the button at ${pos.x}, ${pos.y}, ${pos.z} isn't loaded`);
  if (!pressable(block.name)) throw new Error(`there's no button at ${pos.x}, ${pos.y}, ${pos.z} (found ${block.name})`);
  let walked = false;
  if (!inReach(bot, at)) {
    const d = reachOf(bot, at).toFixed(1);
    if (!approach) throw new Error(`the button is ${d} blocks away, out of reach (${SERVER_REACH})`);
    await approach(d);
    walked = true;
    if (!inReach(bot, at)) throw new Error(`still out of reach of the button after walking (${reachOf(bot, at).toFixed(1)} blocks away)`);
  }
  // Still powered from a press a moment ago: wait for it to pop back (1-1.5 s). If it never
  // does, the bot's view of it is stuck and only the potion can confirm the press.
  let stuck = false;
  if (isButton(block.name) && powered(block)) {
    for (let t = 0; t < 40 && powered(bot.blockAt(at)); t++) await nap(50);
    stuck = powered(bot.blockAt(at));
    if (stuck) say("the button still shows as pressed (the bot's view of it may be stuck); clicking it anyway");
  }
  // A splash potion appearing near the button = the dispenser fired.
  let potion = false;
  const onSpawn = e => { if (/potion/.test(e?.name || "") && e.position && e.position.distanceTo(at) <= 10) potion = true; };
  bot.on?.("entitySpawn", onSpawn);
  try {
    try { await lib("hands").holdSafe(bot); } catch {}
    const flips = block.name === "lever" ? (powered(block) ? 3 : 2) : 1;
    for (let attempt = 1; attempt <= 2; attempt++) {
      block = bot.blockAt(at);
      const a = aim(block), before = powered(block);
      // Turn the head to it and give the rotation two ticks to reach the server before the
      // click (servers that check where the player looks drop clicks that come first).
      const target = at.plus(a.cursor);
      let lookErr = "";
      try { await bot.lookAt?.(target, true); } catch (e) { lookErr = e.message; }
      await nap(100);
      await lib.pace(bot, "click", 150);
      const view = facing(bot, target);
      say(`clicking the ${block.name} ${a.direction.y > 0 ? "top" : a.direction.y < 0 ? "bottom" : "side"} face from ${eye(bot).distanceTo(target).toFixed(1)} blocks, head ${view.toFixed(0)}° off it${lookErr ? ` (look failed: ${lookErr})` : ""}, it shows as ${powered(block) ? "pressed" : "not pressed"} (try ${attempt})`);
      await bot.activateBlock(block, a.direction, a.cursor);
      try { bot.swingArm?.("right"); } catch {}
      let ok = false;
      for (let t = 0; t < 30 && !ok; t++) { await nap(50); ok = potion || (!stuck && powered(bot.blockAt(at)) !== before); }
      lib.report(bot, ok ? "click-ok" : "click-ignored");
      if (ok) {
        for (let f = 1; f < flips; f++) { await lib.pace(bot, "click", 250); const b = bot.blockAt(at), d = aim(b); await bot.activateBlock(b, d.direction, d.cursor); }
        return { ok: true, walked, how: potion ? "a potion flew out" : "the button turned on" };
      }
      // Can't tell from the button and no potion seen: don't click twice (it may have worked).
      if (stuck) return { ok: true, walked, how: "clicked, but couldn't confirm it (no potion seen, button shows as stuck pressed)" };
      say(`the button didn't react (try ${attempt} of 2)`);
      await lib.pace(bot, "verify", 400);
    }
  } finally { bot.removeListener?.("entitySpawn", onSpawn); }
  throw new Error("the button didn't react to two clicks (out of reach for the server, or something in the bot's hand blocked it)");
}
// Buttons have no hitbox in the bot's world data, so a look-ray passes through them and
// hits the block they're stuck to (the owner: "the dispenser the bot is looking at"). From the
// block the bot looks at, find the button: first on the face it looks at, else any button
// stuck to that block (the one nearest the bot's look point). Null when there is none.
const FACES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
function supportOf(b) {
  const p = b.getProperties?.() || {};
  if (p.face === "floor") return b.position.offset(0, -1, 0);
  if (p.face === "ceiling") return b.position.offset(0, 1, 0);
  const [x, , z] = DIRS[p.facing] || [0, 0, 0];
  return b.position.offset(-x, 0, -z);
}
function buttonOn(bot, hit) {
  if (!hit) return null;
  if (pressable(hit.name)) return hit;
  const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
  const found = [];
  for (const [x, y, z] of FACES) {
    const n = bot.blockAt(hit.position.offset(x, y, z));
    if (n && pressable(n.name) && same(supportOf(n), hit.position)) found.push(n);
  }
  if (!found.length) return null;
  const f = FACES[hit.face];
  const onFace = f && found.find(n => same(n.position, hit.position.offset(...f)));
  if (onFace) return onFace;
  const look = hit.intersect || hit.position.offset(0.5, 0.5, 0.5);
  return found.sort((a, b) => a.position.offset(0.5, 0.5, 0.5).distanceTo(look) - b.position.offset(0.5, 0.5, 0.5).distanceTo(look))[0];
}
module.exports = { press, aim, inReach, reachOf, pressable, buttonOn, REACH, SERVER_REACH };
