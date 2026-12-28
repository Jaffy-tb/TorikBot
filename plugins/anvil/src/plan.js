// Pure planning for the auto anvil (no bot, no I/O), so it can be tested on its own.
//
// a test server (custom enchants): two books of the SAME enchantment and level combine in an
// anvil into the next level, past the vanilla maximum (2x Fortune III -> Fortune IV,
// 2x Fortune IV -> Fortune V, ...). So a book of level k is worth 2^k "points" of level-0, and
// a target of level T is built like a binary counter.

// Which books to use for one book of `target` level.
// have: [{ level, rc, source, ref }] books of the target enchantment only (one enchantment
// on the book), rc = its anvil work penalty, source = "inventory" | "chest" | "storage".
// Top-down: one book at the target level, else two at the level below, and so on. Higher
// books first (fewer combines, less XP), inventory before chest before storage, low work
// penalty first. Returns { use: [book], byLevel: { level: n }, combines, short }:
// short = null, or { level, n } = n more books of that level are missing (the lowest level
// any book exists at, or `minLevel`).
const SOURCE_ORDER = { inventory: 0, chest: 1, storage: 2 };
function planBooks(have, target, { minLevel = null } = {}) {
  const books = have.filter(b => b.level >= 1 && b.level <= target);
  const lowest = Math.min(minLevel ?? Infinity, ...books.map(b => b.level), target);
  const byLevelHave = new Map();
  for (const b of books) { if (!byLevelHave.has(b.level)) byLevelHave.set(b.level, []); byLevelHave.get(b.level).push(b); }
  for (const list of byLevelHave.values()) list.sort((a, b) => (SOURCE_ORDER[a.source] ?? 3) - (SOURCE_ORDER[b.source] ?? 3) || (a.rc || 0) - (b.rc || 0));
  const use = [], byLevel = {};
  let need = 1, combines = 0;
  for (let k = target; k >= lowest; k--) {
    const avail = byLevelHave.get(k) || [];
    const take = Math.min(need, avail.length);
    use.push(...avail.slice(0, take));
    if (take) byLevel[k] = take;
    need -= take;
    if (!need) break;
    if (k > lowest) need *= 2;
  }
  // Combines: every pair of books merges into one, so books used - 1 combines make one book.
  combines = Math.max(0, use.length - 1);
  return { use, byLevel, combines: need ? null : combines, short: need ? { level: lowest, n: need } : null };
}

// The next pair to combine among the books the bot carries: the lowest level with two books
// below the target (cheapest first: the owner wants the most XP-efficient order), the two with the
// lowest work penalty. books: [{ level, rc, ... }]. Returns [a, b] or null.
function nextPair(books, target) {
  const by = new Map();
  for (const b of books) if (b.level < target) { if (!by.has(b.level)) by.set(b.level, []); by.get(b.level).push(b); }
  for (const k of [...by.keys()].sort((a, b) => a - b)) {
    const list = by.get(k).sort((a, b) => (a.rc || 0) - (b.rc || 0));
    if (list.length >= 2) return [list[0], list[1]];
  }
  return null;
}

// Vanilla's anvil price for book + book of one enchantment: the right book's enchantment
// multiplier (book prices are halved) times the resulting level, plus both work penalties.
// SuperEnchants may price its own enchantments differently, so this is only a first guess:
// the price the anvil really shows is learned (see costKey) and used from then on.
// Book multipliers and the XP formula live in core (trade/books.js, rc.50), shared with kits.
const B = () => require("./core-lib")("trade").books;
function estimateCost(enchantId, level, rcA = 0, rcB = 0) {
  const mult = B().bookMult(enchantId);
  return mult * (level + 1) + (rcA || 0) + (rcB || 0);
}
// Learned prices are keyed by enchantment, the level being combined and both work penalties.
const costKey = (enchantKey, level, rcA = 0, rcB = 0) => `${enchantKey}|${level}|${Math.min(rcA, rcB)}|${Math.max(rcA, rcB)}`;
// a test server caps anvil prices (2026-12-17: Sharpness X + X with work 31/31 is 73 in vanilla,
// the anvil showed 30). The cap = the highest learned price among combines vanilla would call
// "Too Expensive!" even at its cheapest (multiplier 1: level + 1 + both work penalties >= 40);
// null with no such evidence.
function serverCeiling(learned = {}) {
  let top = null;
  for (const [k, cost] of Object.entries(learned)) {
    const [, lv, a, b] = k.split("|").map(Number);
    if (!Number.isFinite(lv) || !(cost > 0)) continue;
    if ((lv + 1) + (a || 0) + (b || 0) >= 40 && cost < 40) top = Math.max(top ?? 0, cost);
  }
  return top;
}
// A guess for a price the anvil hasn't shown yet: vanilla's, held down to the server's cap.
// The runner never farms for a guess; it reads the real price from the anvil first (1.2.7).
function guessCost(enchantId, level, rcA = 0, rcB = 0, learned = {}) {
  const v = estimateCost(enchantId, level, rcA, rcB), cap = serverCeiling(learned);
  return cap != null ? Math.min(v, cap) : v;
}

// XP points to go from level 0 to `level` (vanilla formula). Used to show what a run costs:
// spending 30 levels from level 30 takes far more points than 5 levels from level 5, which is
// why the bot farms only up to each combine's price and spends it right away.
const pointsForLevel = level => B().pointsForLevel(level);

// Expected levels and XP points for building one target book from the planned books
// (pairing lowest levels first; vanilla prices unless learned ones exist).
function estimateRun(plan, target, { enchantId, enchantKey, learned = {} } = {}) {
  let books = plan.use.map(b => ({ level: b.level, rc: b.rc || 0 }));
  let levels = 0, points = 0, maxCost = 0, steps = 0;
  for (let pair; (pair = nextPair(books, target)); steps++) {
    const [a, b] = pair, k = a.level;
    const cost = learned[costKey(enchantKey, k, a.rc, b.rc)] ?? guessCost(enchantId, k, a.rc, b.rc, learned);
    levels += cost; points += pointsForLevel(cost); maxCost = Math.max(maxCost, cost);
    books = books.filter(x => x !== a && x !== b);
    books.push({ level: k + 1, rc: Math.max(a.rc, b.rc) * 2 + 1 });
    if (steps > 4096) break;
  }
  return { levels, points, maxCost, combines: steps };
}
// While short of books (the owner, 2026-12-14: "combine as high as he can go so it makes more
// space for future books"): the next books to take so they pair up, lowest level first.
// carried / sources: [{ level }]. Returns { level, n } or null when nothing more pairs.
function nextTake(carried, sources, target) {
  const count = (list, k) => list.filter(b => b.level === k).length;
  const levels = [...new Set(sources.map(b => b.level))].filter(k => k < target).sort((a, b) => a - b);
  for (const k of levels) {
    const c = count(carried, k) % 2, s = count(sources, k);
    if (c === 1 && s >= 1) return { level: k, n: 1 + 2 * Math.floor((s - 1) / 2) };
    if (c === 0 && s >= 2) return { level: k, n: 2 * Math.floor(s / 2) };
  }
  return null;
}
module.exports = { nextTake, planBooks, nextPair, estimateCost, guessCost, serverCeiling, costKey, pointsForLevel, estimateRun, get BOOK_MULT() { return B().BOOK_MULT; } };
