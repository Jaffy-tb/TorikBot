// The job of a villager that a server plugin (RealisticVillagers) shows as a player. The figure itself doesn't tell it, but
// over it float a sign with its name and job, and its job block in small. Both ride on the figure (sign on figure, block on sign).
// Told by what is there, so without them (they can be switched off) the answer is null and the villager's menu has to tell.
const WORDS = { nitwit: /\bnitwit\b/i, none: /\b(unemployed|jobless)\b/i, librarian: /\blibrarian\b/i, farmer: /\bfarmer\b/i };
const BLOCKS = { lectern: "librarian", composter: "farmer", blast_furnace: "armorer", smoker: "butcher", cartography_table: "cartographer", brewing_stand: "cleric", barrel: "fisherman", fletching_table: "fletcher", cauldron: "leatherworker", stonecutter: "mason", loom: "shepherd", smithing_table: "toolsmith", grindstone: "weaponsmith" };

function plain(v) {
  if (v == null) return ""; if (typeof v !== "object") return String(v); if (Array.isArray(v)) return v.map(plain).join("");
  if ("value" in v && "type" in v) return plain(v.value);
  return [v.text, v[""], v.translate, v.extra, v.with].filter(x => x != null && x !== "").map(plain).join("");
}
const riders = (e, depth = 0) => depth > 2 ? [] : (e?.passengers || []).filter(Boolean).flatMap(p => [p, ...riders(p, depth + 1)]);
function part(registry, e, key) { const at = (registry?.entitiesByName?.[e.name]?.metadataKeys || []).indexOf(key); return at < 0 ? undefined : (e.metadata || [])[at]; }

// "librarian", "none", "nitwit" ..., or null when nothing over it tells.
function shownJob(registry, e) {
  let job = null;
  for (const r of riders(e)) {
    if (r.name === "text_display") { const t = plain(part(registry, r, "text")); for (const [k, re] of Object.entries(WORDS)) if (re.test(t)) return k; }
    if (r.name === "block_display") { const v = part(registry, r, "block_state"), b = typeof v === "number" ? registry.blocksByStateId?.[v]?.name : null; if (b) job = /^(cave_|void_)?air$/.test(b) ? "none" : BLOCKS[b] || job; }
  }
  return job;
}
module.exports = { shownJob, plain };
