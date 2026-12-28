// Combat & safety can take a bot over for a while (hiding, running, getting its gear back).
// While somebody else holds it, this plugin neither moves it nor opens anything.
const heldByOther = bot => {
  if (!bot?.torikHold) return false;
  try { return !bot.torikHoldMine?.(); } catch { return true; }
};
module.exports = { heldByOther };
