// Which farms a base has a use for. A farm that grows something for the villagers (rooms.js: grows) comes with
// "every room" only when a bot has the Emerald trading job for it. Anyone can still add it by hand.
const { ROOMS } = require("./rooms");
const words = n => String(n).replace(/_/g, " ");
// What the bots give to villagers: item -> bot ids. get(key): a setting; only: just these bots (a crew on its own);
// sold: items the crew sells to the villagers in its hall without an Emerald trading job for it.
function traded(get, only = null, sold = []) {
  const c = get("trading_config") || {}, bots = get("trading_bots") || {}, all = [{ id: "main", inputItem: c.inputItem || "wheat" }, ...(c.trades || [])], out = new Map([...sold || []].map(n => [n, []]));
  for (const [id, b] of Object.entries(bots)) {
    if (only && !only.map(Number).includes(Number(id))) continue;
    for (const t of all) if (t.inputItem && (!Array.isArray(b?.trades) || b.trades.includes(t.id))) out.set(t.inputItem, [...(out.get(t.inputItem) || []), Number(id)]);
  }
  return out;
}
// The farms that wait for a use: { type, label, items, wanted: the item somebody trades, or null }
function farms(get, only = null, sold = []) {
  const t = traded(get, only, sold);
  return Object.entries(ROOMS).filter(([, r]) => r.grows).map(([type, r]) => ({ type, label: r.label, items: r.grows.map(words), wanted: r.grows.find(n => t.has(n)) || null }));
}
const unwanted = (get, only, sold) => farms(get, only, sold).filter(x => !x.wanted).map(x => x.type);
module.exports = { traded, farms, unwanted };
