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
module.exports = { hardFloor };
