// Watching over a bot while it works: lava, fire, drowning, creepers, damage from mobs, being
// stuck. One clock serves all bots; for a bot with nothing wrong a round is a few comparisons.
const { ask, between } = require("./util");
const { heldByOther } = require("./hold");

const EVERY_MS = 250;
const watched = new Set();
let clock = null;
function watch(guard) {
  watched.add(guard);
  if (!clock) { clock = setInterval(() => { for (const g of watched) { try { g.round(); } catch {} } }, EVERY_MS); clock.unref?.(); }
  return () => { watched.delete(guard); if (!watched.size && clock) { clearInterval(clock); clock = null; } };
}

function createGuard({ bot, id, cfg, terrain, foes, others, signal, progress, situation }) {
  const losses = [];             // { at, hp, mob: one stood close by } of the last seconds
  let health = bot.health ?? 20, burnSeen = 0;
  const muted = new Map();       // danger -> not reported again before this time
  let anchor = null, anchorAt = 0, water = null, waterAt = 0;
  const now = () => Date.now();
  const onFire = () => !!((bot.entity?.metadata?.[0] ?? 0) & 1);

  const burning = p => terrain.burnsAt(p) || [0, 1, -0.4].some(y => /^(lava|magma_block|campfire|soul_campfire)$/.test(terrain.at(p.offset(0, y, 0))?.name || ""));

  const defended = () => { const c = others.combat(); return !!c && (ask(() => c.isFighting?.(id), false) || ask(() => c.isEscaping?.(id), false)); };
  function danger() {
    const e = bot.entity;
    const feet = terrain.at(e.position), wet = e.isInWater || terrain.isWater(feet);
    if (e.isInLava || terrain.isLava(feet)) return "lava";
    if (onFire() && !wet) {
      if (burning(e.position)) return "fire";
      if ((bot.health ?? 20) <= 10) {   // healthier than that: it goes out by itself
        if (now() - burnSeen >= 8000) { burnSeen = now(); return "burning"; }
      }
    }
    if ((bot.oxygenLevel ?? 20) <= 14 && terrain.isWater(terrain.at(e.position.offset(0, 1.6, 0)))) return "drowning";
    if (situation().fighting || !(situation().atWork || situation().wary)) return null;
    if (foes.within(5).some(f => f.name === "creeper")) return "creeper";
    if (defended()) return null;   // Combat deals with this one
    const t = now();
    while (losses.length && t - losses[0].at > 8000) losses.shift();
    const lost = losses.reduce((n, l) => n + (t - l.at <= 3000 ? l.hp : 0), 0), hits = losses.filter(l => l.mob).length;
    // In good armour a mob takes little at a time and kills all the same. New hits before it counts again.
    if ((lost >= 4 && foes.within(6).length) || hits >= 2 || (hits && health < cfg.healthThreshold + 4)) { losses.length = 0; return "mobs"; }
    return null;
  }

  function stuck() {
    const s = situation(), p = bot.entity.position, t = now();
    if (cfg.stuckWatch === false || !s.judged) { anchor = water = null; return null; }
    const active = progress();
    if (!anchor || between(p, anchor) >= 2 || active > anchorAt || s.searching) { anchor = p.clone(); anchorAt = t; }
    const wet = bot.entity.isInWater || terrain.isWater(terrain.at(p));
    if (!wet) water = null;
    else if (!water || between(p, water) >= 4 || active > waterAt) { water = p.clone(); waterAt = t; }
    if (water && t - waterAt > 20000) return "in the water";
    if (t - anchorAt > 90000) return "in one place";
    return null;
  }

  const guard = {
    danger: null,
    // Nothing helps against this one right now: get on with the work for a while.
    mute: (kind, ms) => muted.set(kind, now() + ms),
    round() {
      if (!bot.entity?.position) return;
      const hp = bot.health ?? 20;
      if (hp < health) losses.push({ at: now(), hp: health - hp, mob: foes.within(4).length > 0 });
      health = hp;
      // Whoever holds the bot also looks after its safety.
      if (heldByOther(bot)) { anchor = water = null; guard.danger = null; signal("held", "Combat & safety has the bot"); return; }
      // Its head in sand or gravel, or in anything else that hurts: that can't wait for whatever it is doing.
      const shut = terrain.buriedIn();
      if (shut.length && (shut.some(terrain.isLoose) || losses.some(l => now() - l.at < 1500))) { guard.danger = "buried"; signal("buried", `buried in ${shut[0].name}`); return; }
      if (cfg.avoidDanger && (bot.oxygenLevel ?? 20) <= 7 && terrain.isWater(terrain.at(bot.entity.position.offset(0, 1.6, 0)))) { guard.danger = "drowning"; signal("air", "drowning"); return; }
      let d = cfg.avoidDanger ? danger() : null;
      if (d && muted.get(d) > now()) d = null;
      guard.danger = d;
      if (d && (d === "lava" || d === "fire" || d === "burning" || d === "drowning" || situation().atWork || situation().wary)) { signal("danger", d); return; }
      if (defended()) { anchor = water = null; signal("yield", "Combat & safety has the bot"); return; }
      if (situation().atWork && hp < cfg.healthThreshold) { signal("health", `health ${Math.round(hp)}`); return; }
      const where = stuck();
      if (where) { anchor = water = null; signal("stuck", where); }
    },
    settle() { losses.length = 0; anchor = water = null; }
  };
  guard.stop = watch(guard);
  return guard;
}
module.exports = { createGuard, _watched: watched };
