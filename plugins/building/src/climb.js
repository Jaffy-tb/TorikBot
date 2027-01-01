// To the middle of the column (x, z) that the bot is going up in. A bit off it, and its shoulder catches a block
// in the next column over its head: a jump then ends right away, and every new try starts from the same spot.
// Works while the jump key stays down. Gives back whether it got there.
async function middle(bot, x, z, { ticks, near = 0.08, max = 24 }) {
  const e = bot.entity, off = () => Math.hypot(e.position.x - x, e.position.z - z), was = bot.getControlState("sneak"); if (off() < near) return true;
  try {
    bot.setControlState("sneak", true);
    for (let i = 0; i < max && off() >= near; i++) { await bot.look(Math.atan2(e.position.x - x, e.position.z - z), e.pitch, true); bot.setControlState("forward", true); await ticks(); }
  } finally { bot.setControlState("forward", false); if (!was) bot.setControlState("sneak", false); }
  await ticks(2); return off() < 0.19;
}
// Composters and cauldrons are open on top: whoever steps on one drops in, and walking doesn't get it out again.
const HOLLOW = /^(composter|(water_|lava_|powder_snow_)?cauldron)$/;
// In one: a jump out to a side where it can stand. Gives back whether it is out (or wasn't in one).
async function hopOut(bot, at, { ticks, stand }) {
  const cell = () => { const p = bot.entity.position; return [Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z)]; }, inside = () => HOLLOW.test(at(...cell())?.name || ""); if (!inside()) return true;
  const [x, y, z] = cell();
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const to = [0, 1].find(h => stand(at, x + dx, y + h, z + dz)); if (to === undefined || at(x + dx, y + 1, z + dz)?.boxes.length !== 0 || at(x + dx, y + 2, z + dz)?.boxes.length !== 0 || at(x, y + 2, z)?.boxes.length !== 0) continue;
    try {
      await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState("jump", true); await ticks(3); bot.setControlState("forward", true);
      for (let n = 0; n < 24 && (cell()[0] === x && cell()[2] === z); n++) await ticks(); bot.setControlState("jump", false);
      const flat = () => Math.hypot(bot.entity.position.x - x - dx - 0.5, bot.entity.position.z - z - dz - 0.5); for (let n = 0; n < 12 && flat() > 0.25 && !inside(); n++) await ticks();
    } finally { bot.setControlState("forward", false); bot.setControlState("jump", false); }
    await ticks(3); for (let n = 0; n < 20 && !bot.entity.onGround; n++) await ticks(); if (!inside()) return true;   // off the rim first, then down
  }
  return false;
}
module.exports = { middle, hopOut, HOLLOW };
