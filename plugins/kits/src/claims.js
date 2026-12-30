// What the open kit orders wait for. Other jobs leave it in storage. s: store.js.
const lib = require("./core-lib");
const OVER = ["done", "failed", "cancelled"];
function create(s) {
  const openList = () => s.ordersView().filter(o => !OVER.includes(o.status));
  function claims(item) {
    const B = lib("trade").books, ci = lib("customItems"), key = ci.keyOf(item), namer = B.enchantNamer(s.registry() || undefined), bi = key ? ci.builtIn(key) : {};
    let have = null;
    return openList().flatMap(o => o.type === "gear" ? [o.snapshot] : o.snapshot?.gearPresets || [])
      .some(g => {
        if (!g || (ci.isKey(g.item) ? key !== g.item : key || item.customName || item.name !== g.item)) return false;
        have = have || B.storedEnchants(item, namer).filter(e => bi[B.key(e.name)] !== e.level).map(e => `${B.key(e.name)}:${e.level}`);
        if (!have.length) return ci.isKey(g.item);   // a bare red matter piece; plain netherite there is plenty of
        const want = new Set((g.enchants || []).map(e => `${B.key(e.name)}:${e.level}`));
        return have.every(x => want.has(x));
      });
  }
  return { claims, open: () => openList().length > 0 };
}
module.exports = { create };
