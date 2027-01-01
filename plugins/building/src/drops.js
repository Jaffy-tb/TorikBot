// What lies in the Drop-Off chests of a crew's own storage. Its storage only counts what has been sorted into the other chests, and that
// takes a while when the storage bot is busy: 28 observers lay in a drop-off chest for as long as that took, while the build called
// them missing. So a builder tells the storage what is in there when it closes one, and builders count it too and
// take it from there once the other chests have none.
const LIST_MS = 30000, HELD_MS = 3000;
function createDrops({ now = Date.now } = {}) {
  let known = { at: -Infinity, list: [] }; const held = new Map();
  function chests(st) {
    if (now() - known.at < LIST_MS) return known.list; const l = new Map(), skip = new Set();
    try { for (let i = 0; i < 24; i++) { const c = st.dropoffChest?.(null, undefined, { skip }); if (c?.id == null || l.has(c.id)) break; l.set(c.id, c); skip.add(c.id); } } catch {}
    return (known = { at: now(), list: [...l.values()] }).list;
  }
  // [{ chest, count }]: only chests that the storage's own count leaves out.
  function rows(st, item, { plain = true } = {}) {
    if (typeof st?.sources !== "function") return []; const key = `${item} ${plain}`, h = held.get(key); if (h && now() - h.at < HELD_MS) return h.l; let l = [];
    try { const ids = chests(st).map(c => c.id), mine = new Set(ids); if (ids.length) l = (st.sources(item, { plain, chestIds: ids }) || []).filter(r => mine.has(r.chest?.id)); if (l.length) { const own = new Set(st.sources(item, { plain }).map(r => r.chest?.id)); l = l.filter(r => !own.has(r.chest.id)); } } catch { l = []; }
    held.set(key, { at: now(), l }); return l;
  }
  const stock = (st, item, opt = {}) => ((st?.stock ? st.stock(item, opt) : st?.totals?.(item)) || 0) + rows(st, item, opt).reduce((n, r) => n + r.count, 0);
  const forget = () => held.clear();
  // The window of such a chest, before it closes. A storage that can't be told goes on as before.
  function told(st, chest, w, registry) {
    forget(); if (chest?.id == null || typeof st?.reportContents !== "function" || !Array.isArray(w?.slots) || !(w.inventoryStart > 0)) return false;
    try { st.reportContents(chest.id, w.slots.slice(0, w.inventoryStart).map((it, slot) => it && { ...it, slot }).filter(Boolean), { by: "building", registry }); return true; } catch { return false; }
  }
  return { chests, rows, stock, told, forget };
}
module.exports = { createDrops };
