const index = require("../storage/inventory-index");
function plan(fingerprint, quantity) {
  const locations = index.locations(fingerprint);
  let remaining = quantity;
  const sources = [];
  for (const loc of locations) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, loc.count);
    sources.push({ ...loc, take });
    remaining -= take;
  }
  return { sources, available: quantity - remaining, missing: remaining };
}
module.exports = { plan };