// Hitting mobs for the farm jobs (Mob farm, XP farm) when the Combat & safety plugin isn't used.
// A job switches it on for its bot with setOverride, the same call Combat has. It only hits what
// the job allows, within reach. No chasing, armor, totems or running away: that is Combat's part.
const { Vec3 } = require("vec3");
const { titleText } = require("../shared/chest-title");
const NEVER = new Set(["villager", "wandering_trader", "iron_golem", "snow_golem", "copper_golem", "allay", "happy_ghast", "armor_stand", "item_frame", "glow_item_frame", "painting"]);
const NEUTRAL = new Set(["enderman", "zombified_piglin", "piglin", "wolf", "bee", "llama", "trader_llama", "polar_bear", "goat", "panda", "dolphin", "spider", "cave_spider"]);
const HOSTILE = new Set(["slime", "magma_cube", "ghast", "phantom", "shulker", "hoglin", "zoglin"]);
const METAL = ["golden", "wooden", "stone", "copper", "iron", "diamond", "netherite"];
const RULES = { killAura: false, auraRange: 3, auraHostile: true, auraNeutral: false, auraAnimals: false, auraIgnoreNamed: true, auraNeverNames: [], auraOnly: [], auraNoSweep: false };
const TICK = 100, SWORD_MS = 650, HAND_MS = 300;

function kind(e) {
  if (!e?.name || NEVER.has(e.name) || e.type === "player") return null;
  if (NEUTRAL.has(e.name)) return "neutral";
  if (HOSTILE.has(e.name) || e.type === "hostile" || e.kind === "Hostile mobs") return "hostile";
  return ["animal", "passive", "water_creature", "ambient"].includes(e.type) || e.kind === "Passive mobs" ? "animal" : null;
}
const nameOf = e => { try { const n = e.getCustomName?.(); return n ? titleText(n.json ?? n) || String(n) : ""; } catch { return ""; } };
// Pets, saddled and other owned animals are never hit, unless the job names that kind.
const owned = (bot, e) => { try { const keys = bot.registry.entitiesByName[e.name].metadataKeys || [], v = e.metadata?.[keys.indexOf("owneruuid")]; return keys.includes("owneruuid") && v != null; } catch { return false; } };

function mayHit(bot, e, rules) {
  const group = kind(e);
  if (!group || e.isValid === false || !e.position) return false;
  const tag = nameOf(e);
  if (tag && rules.auraNeverNames.some(n => n.toLowerCase() === tag.toLowerCase())) return false;
  if (Number.isFinite(rules.auraYRange) && Math.abs(Math.floor(e.position.y + .01) - Math.floor(bot.entity.position.y + .01)) > rules.auraYRange) return false;
  if (rules.auraOnly?.length) return rules.auraOnly.includes(e.name);
  if (!rules[{ hostile: "auraHostile", neutral: "auraNeutral", animal: "auraAnimals" }[group]]) return false;
  return !(rules.auraIgnoreNamed && tag) && !(group !== "hostile" && owned(bot, e));
}
const rank = i => { const m = /^(\w+)_sword$/.exec(i.name); return m ? METAL.indexOf(m[1]) : -1; };

function create({ botOf, now = Date.now }) {
  const jobs = new Map();   // bot id -> { owners: Map(owner -> rules), ... }
  let timer = null;
  const of = id => { id = Number(id); if (!jobs.has(id)) jobs.set(id, { owners: new Map(), hits: 0, kills: 0, last: null, at: 0, fought: 0, equipping: false, struck: new Set() }); return jobs.get(id); };
  const rulesOf = j => Object.assign({}, RULES, ...j.owners.values());
  function step(id, j) {
    const rules = rulesOf(j), bot = botOf(id);
    if (!rules.killAura || !bot?.entity || bot.currentWindow || bot.usingHeldItem || j.equipping || bot.torikHold) return;
    if (j.bot !== bot) { j.bot = bot; j.struck.clear(); bot.on("entityDead", e => { if (j.struck.delete(e.id)) j.kills++; }); bot.on("entityGone", e => j.struck.delete(e.id)); }
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0), range = Math.min(3, rules.auraRange || 3);   // a player's reach
    const gap = (v, lo, hi) => Math.max(lo - v, 0, v - hi);
    const reach = e => { const h = (e.width || .6) / 2, p = e.position; return Math.hypot(gap(eye.x, p.x - h, p.x + h), gap(eye.y, p.y, p.y + (e.height || 1.8)), gap(eye.z, p.z - h, p.z + h)); };
    let target = null, best = Infinity;
    for (const e of Object.values(bot.entities)) if (e !== bot.entity && e.position && Math.abs(e.position.x - eye.x) < 6 && Math.abs(e.position.z - eye.z) < 6) { const d = reach(e); if (d <= range && d < best && mayHit(bot, e, rules)) { target = e; best = d; } }
    if (!target) return;
    j.fought = now(); j.last = nameOf(target) || target.name.replace(/_/g, " ");
    const sword = bot.inventory.items().filter(i => rank(i) >= 0).sort((a, b) => rank(b) - rank(a))[0];
    if (sword && rank(bot.heldItem || { name: "" }) < rank(sword)) { j.equipping = true; Promise.resolve(bot.equip(sword, "hand")).catch(() => {}).finally(() => { j.equipping = false; j.at = now(); }); return; }
    // A sword sweeps only at full charge: without sweeps, hit a little before that.
    const wait = sword ? rules.auraNoSweep ? SWORD_MS * .7 : SWORD_MS : HAND_MS;
    if (now() - j.at < wait) return;
    if (sword && rules.auraNoSweep && now() - j.at > SWORD_MS * .88) { bot.swingArm(); j.at = now(); return; }
    const p = target.position;
    Promise.resolve(bot.lookAt(new Vec3(p.x, p.y + (target.height || 1.8) * .6, p.z), true)).catch(() => {});
    bot.attack(target); j.at = now(); j.hits++; j.struck.add(target.id);
  }
  function sync() {
    const any = [...jobs.values()].some(j => rulesOf(j).killAura);
    if (any && !timer) { timer = setInterval(() => { for (const [id, j] of jobs) { try { step(id, j); } catch {} } }, TICK); timer.unref?.(); }
    else if (!any && timer) { clearInterval(timer); timer = null; }
  }
  return {
    basic: true,
    setOverride(id, owner, patch) { of(id).owners.set(owner, Object.fromEntries(Object.entries(patch || {}).filter(([, v]) => v !== undefined))); sync(); return true; },
    clearOverride(id, owner) { jobs.get(Number(id))?.owners.delete(owner); sync(); return true; },
    stats: id => { const j = jobs.get(Number(id)); return j ? { fighting: now() - j.fought < 1500, lastTarget: j.last, hits: j.hits, kills: j.kills } : null; },
    isFighting: id => { const j = jobs.get(Number(id)); return !!j && now() - j.fought < 1500; },
    isEscaping: () => false, isFlying: () => false, isNearHome: () => false, isHiding: () => false, isFleeing: () => false, isRegearing: () => false,
    nameOf: (bot, e) => nameOf(e), step, stop: () => { clearInterval(timer); timer = null; }
  };
}
module.exports = { create, mayHit, kind };
