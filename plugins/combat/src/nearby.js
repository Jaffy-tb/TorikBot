// The creatures close to one bot. All of the bot's entities are walked at most twice a second,
// and only while some feature asks; in between, the features look through this short list.
// A creature that appears is added at once.
const creatures = require("./creatures");
const SLACK = 8;          // blocks a creature may come closer between two walks
const WALK_MS = 500;
const FAR_STEP = 4;       // the bot moved this far: the list is out of date

const distSq = (a, b) => { const x = a.x - b.x, y = a.y - b.y, z = a.z - b.z; return x * x + y * y + z * z; };

function createNearby(bot, { wanted = e => creatures.kindOf(e) && e.type !== "player", now = Date.now } = {}) {
  let list = [], reach = 0, walkedAt = -Infinity, from = null, asked = 0, askedAt = 0;

  function walk(t) {
    const me = bot.entity.position, r = (asked + SLACK) ** 2, next = [];
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (e && e !== bot.entity && e.position && distSq(e.position, me) <= r && wanted(e)) next.push(e);
    }
    list = next; reach = asked; walkedAt = t; from = { x: me.x, y: me.y, z: me.z };
  }
  // The creatures that may be within `radius` now (a few further off are included: check).
  function around(radius) {
    if (!bot.entity?.position) return [];
    const t = now();
    if (radius >= asked) { asked = radius; askedAt = t; } else if (t - askedAt > 5000) { asked = radius; askedAt = t; }
    if (radius > reach || t - walkedAt >= WALK_MS || distSq(from, bot.entity.position) > FAR_STEP * FAR_STEP) walk(t);
    return list;
  }
  // Those really within `radius` that pass `test`, as [{ entity, distance }], nearest first.
  function within(radius, test = () => true) {
    const found = [];
    for (const entity of around(radius)) {
      if (entity.isValid === false || !entity.position) continue;
      const d = distSq(entity.position, bot.entity.position);
      if (d <= radius * radius && test(entity)) found.push({ entity, distance: Math.sqrt(d) });
    }
    return found.sort((a, b) => a.distance - b.distance);
  }
  const seen = e => { creatures.forget(e); if (e && e !== bot.entity && e.position && walkedAt > 0 && !list.includes(e) && bot.entity?.position && distSq(e.position, bot.entity.position) <= (reach + SLACK) ** 2 && wanted(e)) list.push(e); };
  const gone = e => { const i = list.indexOf(e); if (i >= 0) list.splice(i, 1); };
  return { around, within, seen, gone, stale: () => { walkedAt = -Infinity; } };
}
module.exports = { createNearby, distSq };
