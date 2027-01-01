"use strict";
// Gliding in numbers: one tick of the game's own rules for a player with open wings, without any blocks.
// yaw and pitch as Mineflayer has them, in radians; pitch up is positive. s: { x, y, z, vx, vy, vz }.
//
// What follows from them, in blocks a tick (measured with core/test/elytra.test.js):
//   nose level        1.5 forward, 0.15 down: ten blocks along for each one lost
//   nose up 40        0.35 forward, 0.17 down, whatever it came in with: slow enough to touch anything unharmed
//   one small rocket, nose up 40, then level: some 750 blocks
const G = 0.08, DEG = Math.PI / 180;

function step(s, yaw, pitch, boost = false) {
  const c = Math.cos(pitch), n = Math.sin(pitch), dx = -Math.sin(yaw), dz = -Math.cos(yaw);   // where it looks, seen from above
  let { vx, vy, vz } = s;
  if (boost) { vx += dx * c * 0.1 + (dx * c * 1.5 - vx) * 0.5; vy += n * 0.1 + (n * 1.5 - vy) * 0.5; vz += dz * c * 0.1 + (dz * c * 1.5 - vz) * 0.5; }
  const along = Math.hypot(vx, vz);
  vy += G * (0.75 * c * c - 1);
  if (vy < 0 && c > 0) { const lift = vy * -0.1 * c * c; vx += dx * lift; vy += lift; vz += dz * lift; }
  if (pitch > 0 && c > 0) { const rise = along * n * 0.04; vx -= dx * rise; vy += rise * 3.2; vz -= dz * rise; }
  if (c > 0) { vx += (dx * along - vx) * 0.1; vz += (dz * along - vz) * 0.1; }
  s.vx = vx * 0.99; s.vy = vy * 0.98; s.vz = vz * 0.99;
  s.x += s.vx; s.y += s.vy; s.z += s.vz;
  return s;
}
const from = (p, v) => ({ x: p.x, y: p.y, z: p.z, vx: v.x, vy: v.y, vz: v.z });
module.exports = { step, from, DEG };
