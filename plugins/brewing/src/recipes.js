// Vanilla brewing (1.21 / 26.x): which ingredient turns which potion into which.
// Pure data and planning, no bot code. A potion is { item, potion }: item is the bottle kind
// (potion, splash_potion, lingering_potion) and potion the contents (water, awkward, strength,
// long_strength, strong_strength ...).

// The potion registry in registration order (Potions.java since 1.20.5, no "empty"): the
// numeric potionId in an item's potion_contents is the index here. The bot also learns the
// real ids from what it fills and brews (store.potionIds), which win over this table.
const IDS = ["water", "mundane", "thick", "awkward", "night_vision", "long_night_vision", "invisibility", "long_invisibility",
  "leaping", "long_leaping", "strong_leaping", "fire_resistance", "long_fire_resistance", "swiftness", "long_swiftness", "strong_swiftness",
  "slowness", "long_slowness", "strong_slowness", "turtle_master", "long_turtle_master", "strong_turtle_master", "water_breathing",
  "long_water_breathing", "healing", "strong_healing", "harming", "strong_harming", "poison", "long_poison", "strong_poison",
  "regeneration", "long_regeneration", "strong_regeneration", "strength", "long_strength", "strong_strength", "weakness", "long_weakness",
  "luck", "slow_falling", "long_slow_falling", "wind_charged", "weaving", "oozing", "infested"];

// Potions you can order: label, and whether a long (redstone) / strong (glowstone) version exists.
const POTIONS = {
  awkward: { label: "Awkward" },
  night_vision: { label: "Night Vision", long: true },
  invisibility: { label: "Invisibility", long: true },
  leaping: { label: "Leaping", long: true, strong: true },
  fire_resistance: { label: "Fire Resistance", long: true },
  swiftness: { label: "Swiftness", long: true, strong: true },
  slowness: { label: "Slowness", long: true, strong: true },
  turtle_master: { label: "the Turtle Master", long: true, strong: true },
  water_breathing: { label: "Water Breathing", long: true },
  healing: { label: "Healing", strong: true },
  harming: { label: "Harming", strong: true },
  poison: { label: "Poison", long: true, strong: true },
  regeneration: { label: "Regeneration", long: true, strong: true },
  strength: { label: "Strength", long: true, strong: true },
  weakness: { label: "Weakness", long: true },
  slow_falling: { label: "Slow Falling", long: true },
  wind_charged: { label: "Wind Charging" },
  weaving: { label: "Weaving" },
  oozing: { label: "Oozing" },
  infested: { label: "Infestation" }
};

// Awkward potion + ingredient -> base potion.
const BASE = { golden_carrot: "night_vision", magma_cream: "fire_resistance", rabbit_foot: "leaping", sugar: "swiftness",
  turtle_helmet: "turtle_master", pufferfish: "water_breathing", glistering_melon_slice: "healing", spider_eye: "poison",
  ghast_tear: "regeneration", blaze_powder: "strength", phantom_membrane: "slow_falling", breeze_rod: "wind_charged",
  cobweb: "weaving", slime_block: "oozing", stone: "infested" };
// Fermented spider eye ("corrupting").
const CORRUPT = { night_vision: "invisibility", long_night_vision: "long_invisibility", leaping: "slowness", long_leaping: "long_slowness",
  swiftness: "slowness", long_swiftness: "long_slowness", healing: "harming", strong_healing: "strong_harming",
  poison: "harming", long_poison: "harming", strong_poison: "strong_harming", water: "weakness" };

// Every potion mix: [from, ingredient, to].
const MIXES = [["water", "nether_wart", "awkward"]];
for (const [ing, to] of Object.entries(BASE)) MIXES.push(["awkward", ing, to]);
for (const [from, to] of Object.entries(CORRUPT)) MIXES.push([from, "fermented_spider_eye", to]);
for (const [name, p] of Object.entries(POTIONS)) {
  if (p.long) MIXES.push([name, "redstone", `long_${name}`]);
  if (p.strong) MIXES.push([name, "glowstone_dust", `strong_${name}`]);
}
// Bottle kinds: gunpowder makes a splash potion, dragon's breath turns splash into lingering.
const FORMS = { drink: "potion", splash: "splash_potion", lingering: "lingering_potion" };
const FORM_STEPS = { drink: [], splash: [["potion", "gunpowder", "splash_potion"]], lingering: [["potion", "gunpowder", "splash_potion"], ["splash_potion", "dragon_breath", "lingering_potion"]] };
const INGREDIENTS = [...new Set([...MIXES.map(m => m[1]), "gunpowder", "dragon_breath"])];
const FUEL = "blaze_powder";
const BOTTLE_ITEMS = ["potion", "splash_potion", "lingering_potion"];

function contentsName(base, variant) {
  if (!POTIONS[base]) throw new Error(`unknown potion "${base}"`);
  if (variant === "long") { if (!POTIONS[base].long) throw new Error(`${POTIONS[base].label} has no longer version`); return `long_${base}`; }
  if (variant === "strong") { if (!POTIONS[base].strong) throw new Error(`${POTIONS[base].label} has no stronger (II) version`); return `strong_${base}`; }
  return base;
}

// Every shortest chain of potion mixes from water to `target` (contents name).
function chains(target) {
  let frontier = [["water"]];
  const seen = new Set(["water"]);
  for (let depth = 0; depth < 8; depth++) {
    const found = frontier.filter(p => p.at(-1) === target);
    if (found.length) return found.map(p => p.slice(1).map((to, i) => MIXES.find(m => m[0] === p[i] && m[2] === to)));
    const next = [], add = new Set();
    for (const p of frontier) for (const m of MIXES) if (m[0] === p.at(-1) && !seen.has(m[2])) { next.push([...p, m[2]]); add.add(m[2]); }
    for (const a of add) seen.add(a);
    frontier = next;
    if (!frontier.length) break;
  }
  return [];
}

// The brewing steps for an order, in the order they go into the stand. stock(item) = how many
// the bot could get (carried + storage); the chain whose ingredients are most in stock wins
// when there's a choice (Harming from Healing or from Poison).
// Steps: [{ ingredient, from: { item, potion }, to: { item, potion } }].
function plan({ potion, variant = "base", form = "drink" }, stock = () => 0) {
  const target = contentsName(potion, variant);
  if (!FORMS[form]) throw new Error(`unknown bottle kind "${form}"`);
  const options = chains(target);
  if (!options.length) throw new Error(`no brewing recipe makes ${target}`);
  const score = c => c.reduce((n, m) => n + (stock(m[1]) > 0 ? 1 : 0), 0);
  const best = options.slice().sort((a, b) => score(b) - score(a))[0];
  const steps = best.map(([from, ing, to]) => ({ ingredient: ing, from: { item: "potion", potion: from }, to: { item: "potion", potion: to } }));
  for (const [fromItem, ing, toItem] of FORM_STEPS[form]) steps.push({ ingredient: ing, from: { item: fromItem, potion: target }, to: { item: toItem, potion: target } });
  return { target: { item: FORMS[form], potion: target }, steps };
}

// Steps that finish an order from a potion part-way along (the owner, 2026-12-14: take potions from
// storage that aren't the level we want and upgrade them, e.g. Fire Resistance -> splash).
// `from` = { item, potion }: its contents must be on the order's chain and its bottle no
// further than the order's (potion < splash < lingering; potion mixes work in any bottle).
// Returns the remaining steps ([] = already the target), or null when it can't get there.
const BOTTLE_ORDER = ["potion", "splash_potion", "lingering_potion"];
function stepsFrom(order, from, pl = plan(order)) {
  const target = pl.target;
  const contentSteps = pl.steps.filter(s => s.from.item === "potion" && s.to.item === "potion");
  const chain = ["water", ...contentSteps.map(s => s.to.potion)];
  const i = chain.indexOf(from.potion), ci = BOTTLE_ORDER.indexOf(from.item), ti = BOTTLE_ORDER.indexOf(target.item);
  if (i < 0 || ci < 0 || ci > ti) return null;
  const steps = contentSteps.slice(i).map(s => ({ ingredient: s.ingredient, from: { item: from.item, potion: s.from.potion }, to: { item: from.item, potion: s.to.potion } }));
  for (const [a, ing, b] of [["potion", "gunpowder", "splash_potion"], ["splash_potion", "dragon_breath", "lingering_potion"]].slice(ci, ti)) steps.push({ ingredient: ing, from: { item: a, potion: target.potion }, to: { item: b, potion: target.potion } });
  return steps;
}

const PREFIX = { splash_potion: "Splash ", lingering_potion: "Lingering ", potion: "" };
function label({ item = "potion", potion }) {
  if (potion === "water") return item === "potion" ? "Water Bottle" : `${PREFIX[item]}Water Bottle`;
  const m = /^(long|strong)_(.+)$/.exec(potion), base = m ? m[2] : potion;
  const name = POTIONS[base]?.label || base.replace(/_/g, " ");
  if (base === "awkward" || base === "mundane" || base === "thick") return `${PREFIX[item]}${name[0].toUpperCase()}${name.slice(1)} Potion`;
  return `${PREFIX[item]}Potion of ${name}${m?.[1] === "strong" ? " II" : ""}${m?.[1] === "long" ? " (long)" : ""}`;
}
const itemLabel = name => name.replace(/_/g, " ");

module.exports = { IDS, POTIONS, MIXES, FORMS, INGREDIENTS, FUEL, BOTTLE_ITEMS, contentsName, chains, plan, stepsFrom, label, itemLabel };
