// What a creature is and whether Kill Aura may hit it. What is read from an entity (name tag,
// tame, baby...) is kept until the server sends something new about it.
const { clean } = require("./text");

const PROTECTED = new Set(["villager", "wandering_trader", "iron_golem", "snow_golem", "copper_golem", "allay", "happy_ghast"]);
const THINGS = new Set(["armor_stand", "mannequin", "item_frame", "glow_item_frame", "painting", "item", "experience_orb"]);
const NEUTRAL = new Set(["enderman", "zombified_piglin", "piglin", "wolf", "bee", "llama", "trader_llama", "polar_bear", "goat", "panda", "dolphin", "spider", "cave_spider"]);
const HOSTILE_ANYWAY = new Set(["slime", "magma_cube", "ghast", "phantom", "shulker", "hoglin", "zoglin", "ender_dragon"]);
const ANIMAL_TYPES = new Set(["animal", "water_creature", "passive", "ambient"]);
const MOUNTS = new Set(["horse", "donkey", "mule", "llama", "trader_llama", "camel", "camel_husk", "skeleton_horse", "zombie_horse"]);
const PETS = new Set(["wolf", "cat", "parrot"]);
const SADDLE_SLOT = 7;   // equipment: 0 and 1 hands, 2 to 5 armor, 6 body armor, 7 saddle
const TAME_PET = 4, TAME_MOUNT = 2, SADDLED_MOUNT = 4;

// hostile | neutral | animal | player | protected (never hit) | null (not a creature)
function groupOf(name, type, category) {
  if (type === "player") return "player";
  if (!name || THINGS.has(name)) return null;
  if (PROTECTED.has(name)) return "protected";
  if (NEUTRAL.has(name)) return "neutral";
  if (name === "strider") return "animal";   // listed with the hostile mobs, but harmless
  if (type === "projectile" || type === "other" || type === "object") return null;
  if (HOSTILE_ANYWAY.has(name) || type === "hostile" || category === "Hostile mobs") return "hostile";
  if (ANIMAL_TYPES.has(type) || category === "Passive mobs") return "animal";
  return null;
}
const groups = new Map();
function kindOf(entity) {
  const key = `${entity.type}|${entity.name}|${entity.kind || ""}`;
  let g = groups.get(key);
  if (g === undefined) groups.set(key, g = groupOf(entity.name, entity.type, entity.kind));
  return g;
}

const places = new WeakMap();   // registry -> Map(entity name -> { key: place })
function placesFor(registry, name) {
  let byName = places.get(registry);
  if (!byName) places.set(registry, byName = new Map());
  let map = byName.get(name);
  if (!map) byName.set(name, map = Object.fromEntries((registry.entitiesByName?.[name]?.metadataKeys || []).map((k, i) => [k, i])));
  return map;
}
function meta(bot, entity, key) {
  if (!bot.registry || !entity.metadata) return undefined;
  const place = placesFor(bot.registry, entity.name)[key];
  return place === undefined ? undefined : entity.metadata[place];
}
const present = v => v !== undefined && v !== null && !(typeof v === "object" && "value" in v && v.value == null);

const known = new WeakMap();   // entity -> facts
const forget = entity => { if (entity) known.delete(entity); };
function facts(bot, entity) {
  let f = known.get(entity);
  if (f) return f;
  const get = key => meta(bot, entity, key), name = entity.name, flags = Number(get("flags")) || 0;
  f = {
    kind: kindOf(entity),
    tag: entity.type === "player" ? "" : clean(get("custom_name")),
    baby: get("baby") === true,
    owned: present(get("owneruuid")) || present(get("trusted_0")) || present(get("trusted_1"))
      || (PETS.has(name) && (flags & TAME_PET) !== 0) || (MOUNTS.has(name) && (flags & (TAME_MOUNT | SADDLED_MOUNT)) !== 0)
      || !!entity.equipment?.[SADDLE_SLOT]
  };
  known.set(entity, f);
  return f;
}
const health = (bot, entity) => { const h = meta(bot, entity, "health"); return typeof h === "number" ? h : null; };
const tag = (bot, entity) => entity ? facts(bot, entity).tag : "";
const label = (bot, entity) => entity ? entity.username || tag(bot, entity) || String(entity.name || entity.type || "something").replace(/_/g, " ") : "nothing";

// Neutral mobs that hurt the bot lately.
const HIT_BACK_MS = 30000, attackers = new WeakMap();   // entity -> when
const attacked = entity => { if (entity && kindOf(entity) === "neutral") attackers.set(entity, Date.now()); };
const wantsIt = entity => Date.now() - (attackers.get(entity) ?? -Infinity) < HIT_BACK_MS;

// May Kill Aura hit it? who: { own(name), trusted(name) }, names in any case.
function mayHit(bot, entity, options, who) {
  if (!entity || entity === bot.entity || !entity.position) return false;
  const f = facts(bot, entity), isPlayer = f.kind === "player";
  if (!f.kind || f.kind === "protected" || options.auraIgnore.includes(entity.name)) return false;
  if (!isPlayer && f.tag) { const t = f.tag.toLowerCase(); if (options.auraNeverNames.some(n => n.toLowerCase() === t)) return false; }
  if (Number.isFinite(options.auraYRange) && !isPlayer && Math.abs(Math.floor(entity.position.y + 0.01) - Math.floor(bot.entity.position.y + 0.01)) > options.auraYRange) return false;
  const alive = () => { const h = health(bot, entity); return h === null || h > 0; };
  if (options.auraOnly?.length) return !isPlayer && options.auraOnly.includes(entity.name) && alive();
  if (isPlayer) {
    if (!options.auraPlayers || !entity.username || who.own(entity.username) || who.trusted(entity.username)) return false;
    const mode = bot.players?.[entity.username]?.gamemode;
    return mode !== 1 && mode !== 3;
  }
  if (!options[{ hostile: "auraHostile", neutral: "auraNeutral", animal: "auraAnimals" }[f.kind]] && !(options.auraHitBack && f.kind === "neutral" && wantsIt(entity))) return false;
  if (f.kind !== "hostile" && f.owned) return false;
  if (options.auraIgnoreNamed && f.tag) return false;
  if (options.auraIgnoreBabies && f.baby && f.kind !== "hostile") return false;
  return alive();
}
// Must a blow meant for something else not touch it either? Only what is really protected: not a
// mob that is merely switched off by group, out of the height range or missing from an only-list,
// and nothing that is dying.
function mustSpare(bot, entity, options, who) {
  if (!entity || entity === bot.entity || !entity.position || entity.isValid === false) return false;
  const f = facts(bot, entity);
  if (!f.kind) return false;
  if (f.kind === "player") return !mayHit(bot, entity, { ...options, auraOnly: null }, who);
  const h = health(bot, entity); if (h !== null && h <= 0) return false;
  if (f.kind === "protected" || options.auraIgnore.includes(entity.name)) return true;
  if (f.tag && (options.auraIgnoreNamed || options.auraNeverNames.some(n => n.toLowerCase() === f.tag.toLowerCase()))) return true;
  return f.kind !== "hostile" && (f.owned || (options.auraIgnoreBabies && f.baby));
}
module.exports = { facts, forget, attacked, kindOf, tag, label, health, mayHit, mustSpare };
