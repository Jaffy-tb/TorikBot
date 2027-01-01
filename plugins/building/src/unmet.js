// What the bots of a build couldn't get themselves, and what they bought: for the list on the build's page. One per build,
// saved now and then. It only takes notes: nothing here decides anything, and an error in it never stops a bot.
//   items: { item: { kind, why, left, most, first, seen, tries, retry } }
//     never: no bot can find or make it · told: whoever gets things for the build says it can't be had · hard: trips came back without it
//   buys: { item: { why, must, for } }: why it was bought. How many and for how much is in the Shop plugin's ledger.
const { clean } = require("./tracker");
const words = n => n === "quartz" ? "nether quartz" : String(n).replace(/_/g, " "), KEEP = 200;

// Where things come from that no bot goes for.
const FROM = [[/^(blaze_\w+|ghast_tear|wither_\w+|magma_cream)$/, "only found in the Nether"], [/^ender_(pearl|eye)$/, "it comes from endermen, and the bots don't hunt those"], [/^(string|spider_eye|cobweb)$/, "it comes from spiders, and the bots don't hunt those"],
  [/^slime_ball$/, "it comes from slimes, and the bots don't hunt those"], [/^gunpowder$/, "it comes from creepers, and the bots don't hunt those"], [/^(prismarine_\w+|sponge|wet_sponge)$/, "only found in ocean monuments"], [/^shulker_shell$/, "only found in the End"]];
const WORLD = { the_nether: "only found in the Nether", the_end: "only found in the End" };
const source = (n, native) => WORLD[native(n)] || FROM.find(([r]) => r.test(n))?.[1] || "the bots have no way to find it";

// Which things keep an item from being made, by the way that lacks the fewest. can(n): the bots get that one. ways(n): lists of parts.
function blockers(item, { can, ways }) {
  let steps = 0; const go = (n, path) => {
    if (can(n)) return []; let best = null; const on = [...path, n];
    if (path.length < 5) for (const parts of ways(n)) { if (parts.some(p => on.includes(p)) || ++steps > 4000) continue; const l = [...new Set(parts.flatMap(p => go(p, on)))]; if (!best || l.length < best.length) best = l; if (!best.length) break; }
    return best || [n];
  };
  return go(item, []);
}
// The same in words: { why, parts }.
function explain(item, { can, ways, native }) {
  const parts = blockers(item, { can, ways }); if (!parts.length) return null; if (parts[0] === item) return { why: source(item, native), parts: [] };
  const by = new Map(); for (const p of parts) { const s = source(p, native); by.set(s, [...(by.get(s) || []), words(p)]); }
  return { why: `it is made from ${[...by].map(([s, l]) => `${l.join(" and ")} (${l.length > 1 ? s.replace(/^it comes/, "they come") : s})`).join(" and ")}`, parts };
}

function createUnmet({ saved = null, now = Date.now, log = () => {} } = {}) {
  const items = { ...(saved?.items || {}) }, buys = { ...(saved?.buys || {}) }; let dirty = false;
  const safe = fn => (...a) => { try { return fn(...a); } catch (e) { log(e); } };
  const put = (n, v) => { const had = items[n], t = now(); if (!had && Object.keys(items).length >= KEEP) return; items[n] = { first: t, most: 0, tries: 0, ...had, ...v, seen: t }; items[n].most = Math.max(items[n].most, items[n].left || 0); if (!had || ["kind", "why", "left", "tries"].some(k => had[k] !== items[n][k])) dirty = true; };
  const drop = n => { if (items[n]) { delete items[n]; dirty = true; } };
  // left: Map item -> how many are still to come · why(item): why no bot can get it, or null · told: Map item -> why, from storage and Crafting
  const look = safe(({ left, why = () => null, told = new Map() }) => {
    for (const [n, c] of left) {
      const w = c > 0 ? told.get(n) ?? why(n) : null, had = items[n];
      if (w) put(n, { kind: told.has(n) ? "told" : "never", why: clean(w), left: c }); else if (had && c > 0) { if (had.kind === "hard") put(n, { left: c }); else drop(n); }
    }
    for (const [n, x] of Object.entries(items)) if (!(left.get(n) > 0)) { if (x.kind === "hard") drop(n); else if (x.left) put(n, { left: 0 }); }
  });
  // After a trip for it: did anything come of it?
  const tried = safe((n, got, { why = "", retry = 0, left = 0 } = {}) => { const had = items[n]; if (had && had.kind !== "hard") return; if (got) return drop(n); put(n, { kind: "hard", why: clean(why), tries: (had?.tries || 0) + 1, retry, left: had?.left || left }); });
  const bought = safe((n, { why = "", must = false, for: whole = null } = {}) => { buys[n] = { why: clean(why), must: !!must, for: whole, at: now() }; dirty = true; });
  // For the page. ledger: what the Shop plugin wrote down for this build. notes: Map item -> { way, why }, what the shop can do about it now.
  function view({ ledger = null, notes = new Map(), shop = false } = {}) {
    const t = now(), all = Object.entries(items), paid = [], sums = ledger?.items;
    if (sums) for (const [item, x] of Object.entries(sums)) if (x.count > 0) paid.push({ item, count: x.count, cost: x.spent }); 
    if (!sums) for (const x of ledger?.last || []) if (x.spent !== undefined) { const e = paid.find(p => p.item === x.item); if (e) { e.count += x.count; e.cost += x.spent; } else paid.push({ item: x.item, count: x.count, cost: x.spent }); }
    const known = paid.reduce((s, x) => s + x.cost, 0), rest = (ledger?.spent || 0) - known;
    return {
      missing: all.filter(([, x]) => x.left > 0).map(([item, x]) => { const n = shop ? notes.get(item) : null; return { item, left: x.left, never: x.kind !== "hard", why: x.why, tries: x.tries, again: x.kind === "hard" && x.retry > t ? x.retry - t : null, shop: n && /^(none|buy|earn)$/.test(n.way) ? { way: n.way, why: n.why } : null }; }).sort((a, b) => b.never - a.never || b.left - a.left),
      there: all.filter(([, x]) => !(x.left > 0) && x.kind !== "hard").map(([item, x]) => ({ item, most: x.most, why: x.why, bought: paid.some(p => p.item === item || buys[p.item]?.for === item) })).sort((a, b) => b.most - a.most),
      bought: paid.map(x => ({ ...x, cost: Math.round(x.cost * 100) / 100, ...(({ why = "", must = null, for: whole = null }) => ({ why, must, for: whole }))(buys[x.item] || {}) })).sort((a, b) => (b.must === true) - (a.must === true) || b.cost - a.cost),
      spent: ledger?.spent || 0, earlier: rest > 0.5 ? Math.round(rest * 100) / 100 : 0
    };
  }
  return { look, tried, bought, view, dump: () => { dirty = false; return { v: 1, items, buys }; }, changed: () => dirty };
}
module.exports = { createUnmet, explain, blockers };
