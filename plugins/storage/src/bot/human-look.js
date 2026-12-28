// Makes the storage bot's head move more like a player's:
//  - while walking it looks along its path (down at the ground a few blocks ahead,
//    up or down when the path climbs or drops) instead of staring dead level;
//  - before opening a chest it turns its head to the chest quickly (a few ticks, not
//    an instant snap), tilting up or down when the chest is above or below it.
// Walking direction (yaw) is left exactly as the pathfinder sets it, so movement is
// unchanged; only where the head points is adjusted.
const installed = new WeakSet();
const wait = ms => new Promise(r => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const eye = bot => bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);

// Head angles that look at a point (mineflayer: pitch > 0 looks up).
function anglesTo(bot, point) {
  const from = eye(bot), dx = point.x - from.x, dy = point.y - from.y, dz = point.z - from.z;
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}
// Shortest signed turn from a to b.
function turn(a, b) { let d = (b - a) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; }

// Pitch while walking: aim at the path a few nodes ahead, at about foot height.
function walkPitch(bot, path) {
  const p = bot.entity.position;
  const ahead = (path || []).find(n => Math.hypot(n.x - p.x, n.z - p.z) >= 2.5) || (path || [])[path?.length - 1];
  if (!ahead) return -0.3;
  const target = { x: ahead.x, y: ahead.y + 0.2, z: ahead.z };   // path points are block-centred, on top of the floor
  return clamp(anglesTo(bot, target).pitch, -0.9, 0.6);
}

function install(bot) {
  if (!bot || installed.has(bot) || typeof bot.look !== "function") return;
  installed.add(bot);
  let path = [], pitch = -0.3;
  bot.on?.("path_update", r => { path = r?.path || []; });
  bot.on?.("goal_reached", () => { path = []; });
  const look = bot.look.bind(bot);
  bot.look = (yaw, p, force) => {
    // The pathfinder steers with look(yaw, 0) every tick while walking.
    if (p === 0 && bot.pathfinder?.isMoving?.()) {
      const want = walkPitch(bot, path);
      pitch += clamp(want - pitch, -0.12, 0.12);   // ease the head up/down, no snapping
      p = pitch;
    }
    return look(yaw, p, force);
  };
}

// Turn the head to a point over a few ticks, then pause briefly (a quick, human glance).
async function glance(bot, point, { steps = 4, tickMs = 50, pauseMs = [80, 180] } = {}) {
  if (!bot?.entity || typeof bot.look !== "function") return;
  const start = { yaw: bot.entity.yaw, pitch: bot.entity.pitch };
  const end = anglesTo(bot, point);
  const dYaw = turn(start.yaw, end.yaw), dPitch = end.pitch - start.pitch;
  // Small adjustments need fewer steps.
  const n = Math.max(1, Math.min(steps, Math.ceil(Math.max(Math.abs(dYaw), Math.abs(dPitch)) / 0.35)));
  for (let i = 1; i <= n; i++) {
    const t = i / n, ease = t * (2 - t);   // fast start, gentle stop
    await bot.look(start.yaw + dYaw * ease, start.pitch + dPitch * ease, true);
    if (i < n) await wait(tickMs);
  }
  await wait(pauseMs[0] + Math.random() * (pauseMs[1] - pauseMs[0]));
}

module.exports = { install, glance, anglesTo, walkPitch, turn };
