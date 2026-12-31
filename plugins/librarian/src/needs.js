// Who waits for which books, and in what order they are bought (1.4.39):
//   1. exactly what kits wait for, 2. what the anvil waits for, 3. what kits are being made without for
// now and chests that are nearly empty, and only then 4. filling the chests to their goal.
// ones: an amount in level I books. Two books of a level make the next one, so a book of level k is 2^(k-1).
const books = require("./books");
const units = level => 2 ** (Math.max(1, level || 1) - 1);
const KITS = 1, ANVIL = 2, LATER = 3, FILL = 4;
const LABEL = { [KITS]: "kits wait for", [ANVIL]: "the anvil waits for", [LATER]: "wanted soon (kits made without it for now, or a chest nearly empty)" };
const tierOf = r => r.who === "Kits" ? (r.waited === false ? LATER : KITS) : r.low ? LATER : ANVIL;

// list: [{ name, level, n, who, ones?, waited?, at?, low? }] -> Map key -> { name, at, 1..3: { ones, books } }
function byTier(list) {
  const out = new Map();
  for (const r of list || []) {
    const k = books.key(r.name); if (!k) continue;
    if (!out.has(k)) out.set(k, { name: r.name, at: 0, [KITS]: { ones: 0, books: 0 }, [ANVIL]: { ones: 0, books: 0 }, [LATER]: { ones: 0, books: 0 } });
    const o = out.get(k), t = o[tierOf(r)];
    if (r.low) t.books = Math.max(t.books, r.n || 1);
    else if (r.ones != null) { t.ones += r.ones; o.at = Math.max(o.at, r.at || 0); }   // exact, each level its own
    else t.ones = Math.max(t.ones, (r.n || 1) * units(r.level));                       // read from a message: may name the same books twice
  }
  return out;
}
const isOpen = t => !!t && (t.ones > 0 || t.books > 0);
// How many books of this level cover it.
const booksOf = (t, level) => isOpen(t) ? Math.max(Math.ceil(t.ones / units(level)), t.books) : 0;
// n books of this level were bought.
function cover(t, level, n) { t.ones = Math.max(0, t.ones - n * units(level)); t.books = Math.max(0, t.books - n); }
module.exports = { units, byTier, isOpen, booksOf, cover, KITS, ANVIL, LATER, FILL, LABEL };
