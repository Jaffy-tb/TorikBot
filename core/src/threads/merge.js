// Two threads wrote the same saved list at the same moment, each from what it knew. Keeps both changes:
// base is what the writer started from, mine what it wants to save, theirs what is saved meanwhile.
// Objects go by key, lists of things with an id by that id; for anything else the writer wins if it
// changed it.
const plain = v => v !== null && typeof v === "object" && !Array.isArray(v), same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const ided = l => Array.isArray(l) && l.every(x => plain(x) && x.id !== undefined);
function merge(base, mine, theirs) {
  if (same(mine, theirs) || same(base, theirs)) return mine;
  if (same(base, mine)) return theirs;
  if (plain(mine) && plain(theirs)) {
    const b = plain(base) ? base : {}, out = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) { const v = merge(b[k], mine[k], theirs[k]); if (v !== undefined) out[k] = v; }
    return out;
  }
  if (ided(mine) && ided(theirs) && (base === undefined || ided(base))) {
    const by = l => new Map((l || []).map(x => [x.id, x])), b = by(base), m = by(mine), t = by(theirs);
    return [...new Set([...m.keys(), ...t.keys()])].map(id => merge(b.get(id), m.get(id), t.get(id))).filter(x => x !== undefined);
  }
  return mine;
}
// The same for texts. Text that isn't JSON: the writer wins.
function mergeText(base, mine, theirs) {
  if (theirs === undefined || base === undefined || theirs === base || theirs === mine) return mine;
  try { return JSON.stringify(merge(JSON.parse(base), JSON.parse(mine), JSON.parse(theirs))); } catch { return mine; }
}
module.exports = { merge, mergeText };
