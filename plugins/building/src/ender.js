// Working among endermen, and over the void. Endermen only attack who looks them in the eyes for a moment
// (closer than 64 blocks, the crosshair on the head, nothing in between). A bot looks all over the place
// while it builds, so when its look rests on a head for two ticks it looks at the ground. A carved pumpkin
// on the head makes that unnecessary. And a bot that falls past its build with nothing below can still be
// saved by the command that brings it back there.
const EYES = 2.55, FAR = 64;
// Does a player at eye, looking along yaw and pitch (as Mineflayer has them), look into these eyes?
// The game's own rule is 0.025 / distance; this is a little wider.
function stares(eye, yaw, pitch, head) {
  const d = [head.x - eye.x, head.y - eye.y, head.z - eye.z], far = Math.hypot(...d); if (far > FAR || far < 0.01) return false;
  const c = Math.cos(pitch), v = [-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
  return (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / far > 1 - 0.04 / Math.max(1, far);
}
// at(x, y, z) -> facts of a block or null. box: the build. back(): the command to the build, or null.
function watch(bot, { at, box, back = () => null, say = () => {} }) {
  let near = [], n = 0, held = 0, called = 0, last = null, ours = false;
  const masked = () => bot.inventory?.slots?.[5]?.name === "carved_pumpkin";
  const empty = p => { for (let y = Math.floor(p.y) - 1; y > p.y - 48; y--) { const d = at(Math.floor(p.x), y, Math.floor(p.z)); if (d === null) return y < -64; if (d.boxes.length || d.fluid) return false; } return true; };
  const tick = () => {
    const me = bot.entity; if (!me?.position) return;
    if (n++ % 10 === 0) near = Object.values(bot.entities || {}).filter(e => e.name === "enderman" && e.position && e.position.distanceTo(me.position) < FAR);
    if (near.length && !masked()) {
      const eye = { x: me.position.x, y: me.position.y + (me.eyeHeight || 1.62), z: me.position.z };
      const on = near.some(e => e.position && stares(eye, me.yaw, me.pitch, { x: e.position.x, y: e.position.y + EYES, z: e.position.z }));
      held = on ? held + 1 : 0; if (held >= 2) { me.pitch = me.pitch < -1 ? -0.7 : -1.3; held = 0; }
    }
    // Only a fall that began here: it stood at the build and wasn't moved since. A server's waiting room may let bots drop before they log in.
    const p = me.position; if (last && Math.hypot(p.x - last.x, p.z - last.z) + Math.max(0, Math.abs(p.y - last.y) - 5) > 8) ours = false; last = { x: p.x, y: p.y, z: p.z };
    if (me.onGround) ours = p.x > box.x1 - 24 && p.x < box.x2 + 25 && p.z > box.z1 - 24 && p.z < box.z2 + 25 && p.y >= box.y1 - 8 && p.y <= box.y2 + 25;
    if (ours && me.velocity?.y < -0.7 && !me.onGround && me.position.y < box.y1 - 4 && Date.now() - called > 5000 && back() && empty(me.position)) { called = Date.now(); say(`fell past the build, so it goes back with ${back()}`); bot.chat(back()); }
  };
  bot.on("physicsTick", tick); return () => bot.removeListener("physicsTick", tick);
}
module.exports = { stares, watch };
