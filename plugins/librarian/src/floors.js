// librarian 1.4.30: the hard emerald floor (hardEmeraldFloor, 0 = off). With fewer emeralds than
// this in storage and carried together, no run buys books, rushed or not. "Run now" and "scan"
// still go ahead. The emerald saver (emeraldFloor) only holds back books that aren't rushed, so
// the anvil rush could spend storage below the stock its owner wants kept.
// -> the waiting message, or "" to go ahead. have = storage stock (Infinity when unknown).
function hardFloor(cfg, have, inHand, reason) {
  const hard = Number(cfg && cfg.hardEmeraldFloor) || 0;
  if (hard <= 0 || reason === "Run now" || reason === "scan") return "";
  const total = (Number(have) || 0) + (Number(inHand) || 0);
  if (have === Infinity || total >= hard) return "";
  return `Waiting: only ${total} emeralds (under the hard floor of ${hard}), so it buys no books, rushed or not`;
}

// 1.4.41: emeralds kept for kits (kitsEmeralds, 0 = off), on top of the hard floor. Books kits wait for are
// bought down to the floor, all others only down to floor + kitsEmeralds, also in the middle of a run. "Run
// now" isn't held back, as with the hard floor.
// -> how many emeralds may still be spent; total = storage + carried (Infinity when unknown).
function spare(cfg, total, forKits, reason) {
  const kept = Number(cfg && cfg.kitsEmeralds) || 0;
  if (kept <= 0 || reason === "Run now" || !Number.isFinite(total)) return Infinity;
  return Math.max(0, total - (Number(cfg.hardEmeraldFloor) || 0) - (forKits ? 0 : kept));
}
module.exports = { hardFloor, spare };
