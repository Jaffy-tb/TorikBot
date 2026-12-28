// Shared by the librarian and anvil plugins (core/src/shared/trade, via ctx.lib.trade; moved
// out of the librarian plugin in core rc.46).
// Enchanted books: which enchantments a book (or a villager's offer) carries, and their names.
// a test server runs SuperEnchants, which adds REAL enchantments to the game's enchantment
// registry (like a datapack), so librarians sell its books with normal stored enchantments.
// Enchantment ids on the wire are indexes into the server's registry, which the server sends
// at login (registry_data) together with each enchantment's display name ("Blindness") and
// max level. Without that, the game's built-in order (alphabetical, minecraft-data) is used.
// Enchantments are matched by their display NAME everywhere (wanted list, chest names),
// because that is what the owner sees in game and what his chests are named after.
const { titleText } = require("../chest-title");
const TRADEABLE = [["aqua_affinity", 1], ["bane_of_arthropods", 5], ["binding_curse", 1], ["blast_protection", 4], ["breach", 4], ["channeling", 1], ["density", 5],
  ["depth_strider", 3], ["efficiency", 5], ["feather_falling", 4], ["fire_aspect", 2], ["fire_protection", 4], ["flame", 1], ["fortune", 3], ["frost_walker", 2],
  ["impaling", 5], ["infinity", 1], ["knockback", 2], ["looting", 3], ["loyalty", 3], ["luck_of_the_sea", 3], ["lunge", 3], ["lure", 3], ["mending", 1],
  ["multishot", 1], ["piercing", 4], ["power", 5], ["projectile_protection", 4], ["protection", 4], ["punch", 2], ["quick_charge", 3], ["respiration", 3],
  ["riptide", 3], ["sharpness", 5], ["silk_touch", 1], ["smite", 5], ["sweeping_edge", 3], ["thorns", 3], ["unbreaking", 3], ["vanishing_curse", 1]];
const ALL = [...TRADEABLE.map(e => e[0]), "soul_speed", "swift_sneak", "wind_burst"].sort();
const MAX = Object.fromEntries([...TRADEABLE, ["soul_speed", 3], ["swift_sneak", 3], ["wind_burst", 3]]);
const strip = v => String(v ?? "").toLowerCase().replace(/^minecraft:/, "");
const SPECIAL = { binding_curse: "Curse of Binding", vanishing_curse: "Curse of Vanishing", luck_of_the_sea: "Luck of the Sea", bane_of_arthropods: "Bane of Arthropods" };
const titleCase = id => String(id).replace(/^.*:/, "").split(/[_\s]+/).filter(Boolean).map(w => w.replace(/^./, c => c.toUpperCase())).join(" ");
// "Mending", "Silk Touch", "Curse of Binding" for a vanilla id; "superenchants:chain_lightning" -> "Chain Lightning".
const displayName = id => SPECIAL[strip(id)] || titleCase(strip(id));
// Same name however it is written: "Curse of Binding", "curse_of_binding", "§cCurse Of Binding".
const key = name => String(name ?? "").replace(/§[0-9a-fk-or]/gi, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const fromRoman = s => { const i = ROMAN.indexOf(String(s).toUpperCase()); return i > 0 ? i : (/^\d+$/.test(s) ? Number(s) : 0); };

// Network NBT ({ type, value }) to plain values; text components are left to titleText.
function plainNbt(v) {
  if (!v || typeof v !== "object") return v;
  if ("type" in v && "value" in v && Object.keys(v).length <= 3) {
    if (v.type === "compound") return Object.fromEntries(Object.entries(v.value || {}).map(([k, x]) => [k, plainNbt(x)]));
    if (v.type === "list") return (v.value?.value || []).map(x => plainNbt(v.value.type === "compound" ? { type: "compound", value: x } : x));
    return v.value;
  }
  if (Array.isArray(v)) return v.map(plainNbt);
  return v;
}
// A text component (string, JSON, NBT) as plain text. A translation key the bot has no
// language file for ("enchantment.minecraft.sharpness") becomes the id's name.
function text(v) {
  const t = titleText(v);
  if (t == null) return null;
  const m = /^enchantment\.([\w.-]+)\.([\w-]+)$/.exec(t);
  return m ? (m[1] === "minecraft" ? displayName(m[2]) : titleCase(m[2])) : t.trim();
}

// The server's enchantment registry (registry_data entries, in order) as
// [{ id, name, max }]. Entries the client already knows (vanilla, sent without data) get the
// built-in name and level.
function parseRegistry(entries) {
  return (entries || []).map(e => {
    const id = strip(e?.key ?? e?.id ?? "");
    let name = null, max = MAX[id] || null;
    const raw = e?.value ?? e?.element ?? e?.data;
    if (raw != null) {
      const v = raw.type === "compound" ? raw.value : raw;
      if (v && typeof v === "object") {
        if (v.description != null) name = text(v.description);
        const m = plainNbt(v.max_level);
        if (Number.isFinite(Number(m)) && Number(m) > 0) max = Number(m);
      }
    }
    return { id, name: name || displayName(id), max: max || 1 };
  });
}

// Looks up an enchantment by registry index or id: { id, name, max }.
// `fromServer` is parseRegistry's list, or (older callers) a list of ids.
function enchantNamer(fromServer) {
  const list = (fromServer || []).map(e => typeof e === "string" ? { id: strip(e), name: displayName(e), max: MAX[strip(e)] || 1 } : e);
  const byId = new Map(list.map(e => [e.id, e]));
  const info = ref => {
    if (typeof ref === "string") { const id = strip(ref); return byId.get(id) || { id, name: displayName(id), max: MAX[id] || 1 }; }
    if (list[ref]) return list[ref];
    const id = ALL[ref];
    return id ? { id, name: displayName(id), max: MAX[id] } : { id: `#${ref}`, name: `Enchantment #${ref}`, max: 1 };
  };
  const nameOf = ref => info(ref).id;     // kept for old callers: the id
  nameOf.info = info;
  nameOf.list = list;
  return nameOf;
}
const infoOf = (nameOf, ref) => (nameOf?.info ? nameOf : enchantNamer()).info(ref);

const componentsOf = item => item?.components || item?.raw?.components || [];
// Lore lines that read like an enchantment: "Blindness III", "§7Soulbound" (only when that
// name is a known enchantment). For plugins that write enchantments into the lore.
function loreEnchants(item, known = []) {
  const lines = [];
  for (const c of componentsOf(item)) {
    if (strip(c?.type) !== "lore") continue;
    const list = Array.isArray(c.data) ? c.data : (c.data?.lines || c.data?.value || []);
    for (const l of (Array.isArray(list) ? list : [])) { const t = text(l); if (t) lines.push(t); }
  }
  const knownKeys = new Set(known.map(key));
  const out = [];
  for (const line of lines) {
    const m = /^([A-Za-z][A-Za-z' -]{1,30}?)\s+([IVX]{1,4}|\d{1,2})$/.exec(line.trim());
    if (m && fromRoman(m[2])) out.push({ id: null, name: m[1].trim(), level: fromRoman(m[2]) });
    else if (knownKeys.has(key(line))) out.push({ id: null, name: line.trim(), level: 1 });
  }
  return out;
}

// The enchantments of an enchanted book, from a raw slot (trade offer) or a mineflayer
// item: [{ id, name, level, max }]. Stored enchantments first; lore lines add any the
// stored ones don't already name.
function storedEnchants(item, nameOf, known = []) {
  if (!item) return [];
  const out = [];
  for (const c of componentsOf(item)) {
    const type = strip(c?.type);
    if (type !== "stored_enchantments" && type !== "enchantments") continue;
    const list = c.data?.enchantments || c.data || [];
    for (const e of (Array.isArray(list) ? list : [])) {
      const i = infoOf(nameOf, e.id ?? e.name);
      out.push({ id: i.id, name: i.name, level: e.level ?? e.lvl ?? 1, max: i.max });
    }
  }
  // SuperEnchants keeps its own enchantments in the item's plugin data, not as enchantments
  // (the owner's Critical book: custom_data PublicBukkitValues {"superenchants:enchantments":
  // {"superenchants:critical": 1, "superenchants:lore_count": 1}}).
  for (const [id, level] of pluginEnchants(item)) {
    const i = infoOf(nameOf, id);
    if (!out.some(e => key(e.name) === key(i.name) || strip(e.id) === id)) out.push({ id: i.id, name: i.name, level, max: Math.max(i.max || 1, level) });
  }
  if (!out.length) {
    try { const e = item.enchants; if (Array.isArray(e)) for (const x of e) { const i = infoOf(nameOf, String(x.name)); out.push({ id: i.id, name: i.name, level: x.lvl, max: i.max }); } } catch {}
  }
  const knownNames = [...known, ...(nameOf?.list || []).map(e => e.name)];
  for (const l of loreEnchants(item, knownNames)) if (!out.some(e => key(e.name) === key(l.name))) out.push({ ...l, max: Math.max(l.level, 1) });
  return out;
}
// [[id, level]] from an "...:enchantments" compound in the item's custom data.
function pluginEnchants(item) {
  const found = [];
  const walk = (v, depth) => {
    if (!v || typeof v !== "object" || depth > 6) return;
    for (const [k, x] of Object.entries(v)) {
      if (/(^|:)enchantments$/i.test(k) && x && typeof x === "object" && !Array.isArray(x)) {
        for (const [ek, lv] of Object.entries(x)) {
          const id = strip(ek).replace(/^[a-z0-9_.-]+:/, ""), n = Number(lv);
          if (/count$/.test(id) || !Number.isFinite(n) || n < 1) continue;
          found.push([id, n]);
        }
      } else walk(x, depth + 1);
    }
  };
  for (const c of componentsOf(item)) if (strip(c?.type) === "custom_data") walk(plainNbt(c.data), 0);
  return found;
}
// An item's anvil work penalty count (repair_cost component; 0 for a fresh book).
function repairCost(item) {
  for (const c of componentsOf(item)) if (strip(c?.type) === "repair_cost") { const v = Number(plainNbt(c.data?.value ?? c.data)); return Number.isFinite(v) ? v : 0; }
  try { const v = item?.repairCost ?? item?.nbt?.value?.RepairCost?.value; if (Number.isFinite(v)) return v; } catch {}
  return 0;
}
// Calls onList([{ id, name, max }]) whenever the server sends its enchantment registry
// (registry_data at login/configuration). Returns a function that stops listening.
function watchRegistry(bot, onList, onError = () => {}) {
  const c = bot?._client; if (!c?.on) return () => {};
  const h = p => {
    if (!/(^|:)enchantment$/.test(String(p?.id || p?.codec?.id || ""))) return;
    try { onList(parseRegistry(p.entries || [])); } catch (e) { onError(e); }
  };
  c.on("registry_data", h);
  return () => c.removeListener?.("registry_data", h);
}
// Anvil prices (vanilla): an enchantment's multiplier when it comes from a book (halved),
// unknown (custom) enchantments 2. A first guess; the anvil's real price wins.
const BOOK_MULT = { protection: 1, sharpness: 1, efficiency: 1, power: 1, unbreaking: 1, // common
  fire_protection: 1, feather_falling: 1, projectile_protection: 1, smite: 1, bane_of_arthropods: 1, knockback: 1, loyalty: 1, piercing: 1, quick_charge: 1, density: 1, // uncommon
  blast_protection: 2, respiration: 2, aqua_affinity: 2, depth_strider: 2, frost_walker: 2, fire_aspect: 2, looting: 2, sweeping_edge: 2, fortune: 2, punch: 2, flame: 2,
  luck_of_the_sea: 2, lure: 2, impaling: 2, riptide: 2, multishot: 2, mending: 2, breach: 2, lunge: 2, // rare
  thorns: 4, silk_touch: 4, infinity: 4, channeling: 4, binding_curse: 4, vanishing_curse: 4, soul_speed: 4, swift_sneak: 4, wind_burst: 4 };   // very rare
const bookMult = id => BOOK_MULT[strip(id)] ?? 2;
// XP points to go from level 0 to `level` (vanilla formula).
function pointsForLevel(level) {
  const l = Math.max(0, level);
  if (l <= 16) return l * l + 6 * l;
  if (l <= 31) return Math.round(2.5 * l * l - 40.5 * l + 360);
  return Math.round(4.5 * l * l - 162.5 * l + 2220);
}
const label1 = e => `${e.name}${(e.max || MAX[e.id] || 1) > 1 || e.level > 1 ? ` ${ROMAN[e.level] || e.level}` : ""}`;
const bookLabel = list => list.map(label1).join(", ") || "unknown book";
module.exports = { pluginEnchants, BOOK_MULT, bookMult, pointsForLevel, TRADEABLE, ALL, MAX, displayName, enchantNamer, parseRegistry, watchRegistry, storedEnchants, loreEnchants, bookLabel, repairCost, ROMAN, fromRoman, key, text, plainNbt };
