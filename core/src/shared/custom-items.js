// Custom server items that plugins can ask for by a key, like plain items by name.
//
// a test server runs the ProjectE plugin. Its items are vanilla items with extra data. On that
// server red matter and dark matter are PAPER renamed "Red Matter" / "Dark Matter" with
// plugin data on it, and the gear is named netherite (the owner, 2026-12-15).
// Plugins name them by a key, "projecte:red_matter_sword", wherever a plain item is named
// by its name ("diamond_sword").
//
//   keyOf(item)        "projecte:red_matter" for a ProjectE item, else null
//   matches(item, k)   k a key: that ProjectE item; k a name: a PLAIN item of that name
//   baseOf(k)          the base item on a test server (paper, netherite_sword); basesOf(k) every
//                      base it may have, with any other base such an item was seen on
//   labelOf(k) / isKey(k) / keys()
//   learn(k, item)     remember what a freshly crafted k looks like (crafting does this)
//   builtIn(k)         { enchantment: level } k is crafted with (red matter pickaxe: efficiency 6);
//                      isBuiltIn(k, name, level), extraEnchants(item), learnBuiltIn(k, item)
//   RECIPES            the owner's crafting-table recipes for matter gear, cells by key
//
// An item is recognised by, in order: a ProjectE or Oraxen id in its custom data (PublicBukkitValues
// "projecte:projecte_id" / "oraxen:id"), its item_model ("oraxen:red_matter"), its name ("Red Matter" on paper, "Red
// Matter Sword" on a sword), and what crafting learned.
// Red and dark matter are never crafted: they come from storage.
const { plain } = require("./clicks");

const strip = v => String(v ?? "").toLowerCase().replace(/^minecraft:/, "");
// id: { label, bases }. The pieces and their names are the ones on the server's own wiki;
// the bases are what a test server uses: matter is paper, gear is
// netherite. Diamond is listed too, since netherite gear is upgraded from it. The wiki calls the
// hammer a mace that mines like a pickaxe, says the katar does the work of the sword, axe, hoe and
// shears, and that the morning star mines, digs and makes paths, so those have several bases.
const gear = (...names) => [...names.map(n => `netherite_${n}`), ...names.map(n => `diamond_${n}`)];
const PIECES = { pickaxe: gear("pickaxe"), axe: gear("axe"), shovel: gear("shovel"), hoe: gear("hoe"), sword: gear("sword"),
  shears: ["shears"], hammer: [...gear("pickaxe"), "mace"],
  helmet: gear("helmet"), chestplate: gear("chestplate"), leggings: gear("leggings"), boots: gear("boots") };
const RED_ONLY = { katar: [...gear("axe", "sword", "hoe"), "shears"], morningstar: [...gear("pickaxe", "shovel"), "mace"] };
const ITEMS = {};
for (const [id, label, pieces] of [["dark_matter", "Dark Matter", PIECES], ["red_matter", "Red Matter", { ...PIECES, ...RED_ONLY }]]) {
  ITEMS[id] = { label, bases: ["paper"] };
  for (const [p, bases] of Object.entries(pieces)) ITEMS[`${id}_${p}`] = { label: `${label} ${p[0].toUpperCase()}${p.slice(1)}`, bases };
}
const PREFIX = "projecte:";
const isKey = k => typeof k === "string" && k.startsWith(PREFIX) && Object.hasOwn(ITEMS, k.slice(PREFIX.length));
const idOf = k => isKey(k) ? k.slice(PREFIX.length) : null;
const labelOf = k => isKey(k) ? ITEMS[idOf(k)].label : k;
const keys = () => Object.keys(ITEMS).map(id => PREFIX + id);
const MATTER = new Set(["dark_matter", "red_matter"]);
// Every item a key's piece may be: the table's bases, then any other item keyOf found carrying
// that piece's id (another server may build its matter from something else than paper). Those
// extra bases only widen the search; a name alone still counts on the table's bases only.
const seenBases = new Map();   // key -> [base], kept in data/custom-items-learned.json
function basesOf(k) {
  if (!isKey(k)) return [k];
  loadLearned();
  return [...ITEMS[idOf(k)].bases, ...(seenBases.get(k) || [])];
}
const baseOf = k => isKey(k) ? ITEMS[idOf(k)].bases[0] : k;   // paper, netherite_sword, ...
function seen(key, base) {
  if (!base || ITEMS[idOf(key)].bases.includes(base)) return key;
  loadLearned();
  const list = seenBases.get(key) || [];
  if (!list.includes(base)) { seenBases.set(key, [...list, base]); saveLearned(); }
  return key;
}

// Network NBT ({ type, value }) or plain objects: an id under a key naming projecte or oraxen
// ("projecte:projecte_id", "oraxen:id", ...). Only ids this table knows count.
// the owner's matter is an ORAXEN item (his NBT, 2026-12-15): paper, custom_data PublicBukkitValues
// {"oraxen:id": "dark_matter"}, item_model "oraxen:dark_matter", a gradient item_name.
// Short ids as Oraxen packs often name them ("rm_sword", "dm_pickaxe", "rm_morning_star").
function knownId(s) {
  if (typeof s !== "string") return null;
  let id = strip(s).replace(/^(projecte|oraxen):/, "").replace(/^(item|items|gear)\//, "").replace(/-/g, "_");
  id = id.replace(/^rm_/, "red_matter_").replace(/^dm_/, "dark_matter_").replace(/^(red_|dark_)?matter_?morning_?star$/, "red_matter_morningstar").replace(/morning_star$/, "morningstar");
  if (id === "rm" || id === "redmatter") id = "red_matter"; if (id === "dm" || id === "darkmatter") id = "dark_matter";
  if (Object.hasOwn(ITEMS, id)) return id;
  const sq = id.replace(/_/g, "");   // "redmattersword"
  return SQUASHED.get(sq) || null;
}
const SQUASHED = new Map(Object.keys(ITEMS).map(k => [k.replace(/_/g, ""), k]));
function findId(v, depth = 0) {
  if (!v || typeof v !== "object" || depth > 8) return null;
  if ("type" in v && "value" in v && typeof v.type === "string") return findId(v.value, depth + 1);
  for (const [k, x] of Object.entries(v)) {
    if (/projecte|oraxen|(^|:)id$/i.test(k)) { const s = x && typeof x === "object" && "value" in x ? x.value : x; const id = knownId(s); if (id) return id; }
    const deep = findId(x, depth + 1); if (deep) return deep;
  }
  return null;
}
const comps = item => Array.isArray(item?.components) ? item.components : [];
const comp = (item, t) => comps(item).find(x => strip(x?.type) === t)?.data;
// Plain text of a name: a string, JSON text, a text component or network NBT of one.
function text(v, depth = 0) {
  if (v == null || depth > 40) return "";
  if (typeof v === "string") {
    const t = v.trim();
    if (/^[{["]/.test(t)) { try { return text(JSON.parse(t), depth + 1); } catch {} }
    return v;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(x => text(x, depth + 1)).join("");
  if (typeof v === "object") {
    if (typeof v.type === "string" && "value" in v) return text(v.value, depth + 1);   // network NBT (may carry a name too)
    return text(v.text ?? v[""] ?? "", depth + 1) + text(v.extra ?? [], depth + 1);
  }
  return "";
}
const norm = s => String(s || "").replace(/§[0-9a-fk-orx]/gi, "").replace(/\s+/g, " ").trim().toLowerCase();
function namesOf(item) {
  const out = [comp(item, "custom_name"), comp(item, "item_name"), item?.customName].map(x => norm(text(x))).filter(Boolean);
  return [...new Set(out)];
}
const BY_LABEL = new Map(Object.entries(ITEMS).map(([id, v]) => [v.label.toLowerCase(), id]));
BY_LABEL.set("red matter morning star", "red_matter_morningstar");   // the wiki's spelling
const repairCost = item => Number(comp(item, "repair_cost")?.value ?? comp(item, "repair_cost") ?? 0) || 0;

// What crafting saw come out of the table for a key, when nothing above recognised it (the owner:
// the red matter sword came out as a netherite sword the bot didn't know). Its identifying data
// (model, custom data, names) is kept in data/custom-items-learned.json, so it survives restarts.
const fs = require("fs"), path = require("path");
const LEARN_FILE = () => path.join(process.env.TORIKBOT_DATA_DIR || path.join(path.resolve(__dirname, "../.."), "..", "data"), "custom-items-learned.json");
const sigOf = item => JSON.stringify([comp(item, "item_model") ?? null, comp(item, "custom_data") ?? null, namesOf(item)]);
const learned = new Map();   // key -> [{ name, sig }]
let loaded = false;
function loadLearned() {
  if (loaded) return; loaded = true;
  try {
    const all = JSON.parse(fs.readFileSync(LEARN_FILE(), "utf8"));
    for (const [k, list] of Object.entries(all)) if (isKey(k) && Array.isArray(list)) learned.set(k, list);
    for (const [k, e] of Object.entries(all.__builtIn || {})) if (isKey(k) && e && typeof e === "object") builtInLearned.set(k, e);
    for (const [k, list] of Object.entries(all.__bases || {})) if (isKey(k) && Array.isArray(list)) seenBases.set(k, list.filter(b => typeof b === "string"));
  } catch {}
}
function learn(key, item) {
  loadLearned();
  if (!isKey(key) || !item || keyOf(item) === key) return false;
  const e = { name: item.name, sig: sigOf(item) };
  if (e.sig === JSON.stringify([null, null, []])) return false;   // nothing to tell it apart by
  const list = learned.get(key) || [];
  if (!list.some(x => x.name === e.name && x.sig === e.sig)) list.push(e);
  learned.set(key, list);
  saveLearned();
  return true;
}
// Enchantments a piece comes with from the server (the owner's NBT 2026-12-15: red matter pickaxe,
// axe and shovel come with Efficiency VI, helmet Protection IV + Aqua Affinity + Respiration III,
// chestplate, leggings and boots Protection IV). Such a piece is still fresh: it counts as plain
// gear, crafting ingredient and kit gear, and kits doesn't buy books its built-in levels cover.
// Seeded with what the owner showed; crafting learns the rest from what the table hands over.
const enchKey = n => strip(n).replace(/^[a-z0-9_.-]+:/, "").replace(/[^a-z0-9]+/g, "");
const BUILT_IN = { red_matter_pickaxe: { efficiency: 6 }, red_matter_axe: { efficiency: 6 }, red_matter_shovel: { efficiency: 6 },
  red_matter_helmet: { protection: 4, aquaaffinity: 1, respiration: 3 }, red_matter_chestplate: { protection: 4 }, red_matter_leggings: { protection: 4 }, red_matter_boots: { protection: 4 } };
const builtInLearned = new Map();   // key -> { enchantment: level }
// Network items name enchantments by registry number ({ id: 8, level: 6 }), so the bot's
// registry turns numbers into names (core sets it on every connection; the owner: a crafted red
// matter pickaxe read as "8: 6", not Efficiency VI, so crafting never counted it and kept going).
let registry = null;
const setRegistry = r => { if (r?.enchantments) registry = r; };
const enchName = id => {
  if (typeof id === "number" || /^\d+$/.test(String(id))) { const e = registry?.enchantments?.[Number(id)]; return e ? e.name : `#${id}`; }
  return id;
};
// { enchantment: level } of an item's real enchantments (not books), names without namespace.
function rawEnchants(item) {
  const out = {};
  if (Array.isArray(item?.enchants)) for (const e of item.enchants) if (e?.name != null) out[enchKey(e.name)] = Number(e.lvl ?? e.level ?? 1);
  const c = comp(item, "enchantments");
  if (c != null) {
    const v = c.levels ?? c.enchantments ?? c.value?.levels ?? c.value ?? c;
    if (Array.isArray(v)) { for (const e of v) if (e && (e.id ?? e.name) != null) out[enchKey(enchName(e.id ?? e.name))] = Number(e.level ?? e.lvl ?? 1); }
    else if (v && typeof v === "object") for (const [k, l] of Object.entries(v.value ?? v)) out[enchKey(k)] = Number(l?.value ?? l) || 1;
  }
  return out;
}
const builtIn = key => { loadLearned(); const id = idOf(key); return isKey(key) ? { ...(BUILT_IN[id] || {}), ...(builtInLearned.get(key) || {}) } : {}; };
const isBuiltIn = (key, name, level) => builtIn(key)[enchKey(name)] === Number(level);
// Enchantments beyond the built-in ones.
function extraEnchants(item) {
  const bi = builtIn(keyOf(item)), out = {};
  for (const [k, l] of Object.entries(rawEnchants(item))) if (bi[k] !== l) out[k] = l;
  return out;
}
// A freshly crafted k: its enchantments are k's built-in ones.
function learnBuiltIn(key, item) {
  loadLearned();
  if (!isKey(key) || !item || MATTER.has(idOf(key))) return;
  const e = rawEnchants(item), had = JSON.stringify(builtInLearned.get(key) || null);
  if (!Object.keys(e).length && !builtInLearned.has(key)) return;
  builtInLearned.set(key, e);
  if (JSON.stringify(e) !== had) saveLearned();
}
function saveLearned() {
  try { const f = LEARN_FILE(); if (fs.existsSync(path.dirname(f))) fs.writeFileSync(f, JSON.stringify({ ...Object.fromEntries(learned), __builtIn: Object.fromEntries(builtInLearned), __bases: Object.fromEntries(seenBases) }, null, 1)); } catch {}
}
const learnedKey = item => { loadLearned(); const sig = sigOf(item); for (const [k, list] of learned) if (list.some(x => x.name === item.name && x.sig === sig)) return k; return null; };

// "projecte:<id>" for a ProjectE item, else null.
function keyOf(item) {
  if (!item) return null;
  const cd = comps(item).find(x => strip(x?.type) === "custom_data");
  const id = cd ? findId(cd.data) : findId(item.nbt);
  if (id) return seen(PREFIX + id, item.name);
  const model = comp(item, "item_model");
  const mid = typeof model === "string" && !/^minecraft:/.test(model) ? knownId(model.replace(/^[a-z0-9_.-]+:/, "")) : null;
  if (mid) return seen(PREFIX + mid, item.name);
  const names = namesOf(item);
  for (const n of names) {
    const nid = BY_LABEL.get(n);
    if (!nid || !ITEMS[nid].bases.includes(item.name)) continue;
    // Matter renamed by a player in an anvil carries a repair cost; the plugin's never does.
    if (MATTER.has(nid) && repairCost(item) > 0) continue;
    return PREFIX + nid;
  }
  return learnedKey(item);
}
// What a recipe cell or an order means by `want`: a key = that ProjectE item (any extra data
// it carries, such as its charge; gear only while unenchanted, so crafting a katar never eats
// an enchanted sword); a plain name = a plain item of that name.
// Enchanted = any enchantment beyond the ones the piece is crafted with.
const enchanted = item => Object.keys(extraEnchants(item)).length > 0;
const fresh = (item, want) => MATTER.has(idOf(want)) || !enchanted(item);
const matches = (item, want) => !!item && (isKey(want) ? keyOf(item) === want && fresh(item, want) : item.name === want && plain(item));
// Same, from a storage index row (item_json: { name, components, customName, enchants }).
const matchesDesc = (d, want) => !!d && (isKey(want) ? keyOf(d) === want && fresh(d, want) : d.name === want);

// The server's recipes (the owner 2026-12-15, the server's wiki). Matter gear has a matter
// head; dark matter tools use diamonds where sticks go, red matter tools use dark matter.
// Armour is the vanilla shape in matter. Shears = 2 matter (vanilla shape), hammer = matter,
// handle, matter on top and a handle column. Katar and morning star use fresh red matter tools.
// A letter maps to an item name or key; shapes sit top-left in the grid.
const P = id => PREFIX + id;
const R = (result, rows, legend, count = 1) => ({ result: P(result), rows, legend, count });
const TOOLS = { pickaxe: ["HHH", " S ", " S "], axe: ["HH", "HS", " S"], shovel: ["H", "S", "S"], hoe: ["HH", " S", " S"], sword: ["H", "H", "S"] };
const ARMOUR = { helmet: ["HHH", "H H"], chestplate: ["H H", "HHH", "HHH"], leggings: ["HHH", "H H", "H H"], boots: ["H H", "H H"] };
Object.assign(TOOLS, { shears: [" H", "H "], hammer: ["HSH", " S ", " S "] });
const RECIPES = [
  ...Object.entries(TOOLS).map(([t, rows]) => R(`dark_matter_${t}`, rows, { H: P("dark_matter"), S: "diamond" })),
  ...Object.entries(TOOLS).map(([t, rows]) => R(`red_matter_${t}`, rows, { H: P("red_matter"), S: P("dark_matter") })),
  R("red_matter_katar", ["CAS", "RHR", "RRR"], { C: P("red_matter_shears"), A: P("red_matter_axe"), S: P("red_matter_sword"), H: P("red_matter_hoe"), R: P("red_matter") }),
  R("red_matter_morningstar", ["MPS", "RRR", "RRR"], { M: P("red_matter_hammer"), P: P("red_matter_pickaxe"), S: P("red_matter_shovel"), R: P("red_matter") }),
  ...Object.entries(ARMOUR).map(([t, rows]) => R(`dark_matter_${t}`, rows, { H: P("dark_matter") })),
  ...Object.entries(ARMOUR).map(([t, rows]) => R(`red_matter_${t}`, rows, { H: P("red_matter") }))
];
// As crafting-table cells: [{ result, count, cells: [{ slot, names: [nameOrKey] }] }] (slot 1..9).
function tableRecipes() {
  return RECIPES.map(r => {
    const cells = [];
    r.rows.forEach((row, y) => [...row].forEach((ch, x) => { if (ch !== " ") cells.push({ slot: 1 + y * 3 + x, names: [r.legend[ch]] }); }));
    return { result: r.result, count: r.count, shaped: true, cells };
  });
}
// Never crafted: they come from storage (or ProjectE itself).
const neverCraft = k => isKey(k) && MATTER.has(idOf(k));
module.exports = { PREFIX, isKey, idOf, baseOf, basesOf, labelOf, keys, keyOf, matches, matchesDesc, learn, learnBuiltIn, setRegistry, builtIn, isBuiltIn, extraEnchants, rawEnchants, neverCraft, namesOf, RECIPES, tableRecipes };
