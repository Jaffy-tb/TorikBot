// Reads a whole shop once: every page the menu leads to, without ever clicking anything that has a price.
// What only shows its price in the window behind it is found there, and that window is closed again.
// A reading that is cut off (the server wants a pause, the bot has something else to do) gives back what
// it has as a part, and the next one goes on with what that part doesn't have yet.
const MAX_PAGES = 400, MAX_DEPTH = 6;   // depth without the pages of a list
const { leads } = require("./read");
const step = e => ({ slot: e.slot, item: e.item, label: e.label });
const name = e => `${e.item}|${e.label}`, key = path => path.map(name).join(" > ");

// Resolves { goods: [{ item, path, via, buy, sell, how, stock, count }], pages, balance, cut, part }.
// part: null when all of it is read, else { goods, done, sigs, pages } for the next call. An error has it too (e.part).
async function look(menu, command, { maxMs = 8 * 60000, say = () => {}, log = () => {}, part = null } = {}) {
  const goods = new Map(Object.entries(part?.goods || {})), done = new Set(part?.done), whole = new Set(part?.sigs), all = new Set(part?.pages);   // goods: by the way to their page
  const seen = new Set(), dead = new Set(), end = Date.now() + maxMs; let fresh = 0, balance = null, cut = false, at = null;   // at: signature of the page it is on
  const take = (p, path) => {
    const out = []; if (p.balance !== null) balance = p.balance; const own = p.kind === "amount" || p.kind === "confirm";
    if (own) { const g = p.shown; if (g?.plain && (g.buy || g.sell || p.total)) out.push({ item: g.item, path, via: "window", count: 1, buy: g.buy || (p.total && !g.sell ? { each: p.total / Math.max(1, p.wanted || 1), price: p.total, per: Math.max(1, p.wanted || 1) } : g.buy), sell: g.sell, how: {}, stock: g.stock }); }
    else for (const g of p.goods) if (g.plain && (g.buy || g.sell)) out.push({ item: g.item, path, via: p.kind === "choices" ? "choices" : "page", slot: g.slot, count: g.count, buy: g.buy, sell: g.sell, how: g.how, stock: g.stock });
    const k = key(path); if (!all.has(k)) { all.add(k); fresh++; } if (out.length) goods.set(k, out); else goods.delete(k);
  };
  // A click while reading must never bring anything. If one does, reading and buying end there.
  async function press(b) { const had = menu.bag()[b.item] || 0, r = await menu.click(b); if ((menu.bag()[b.item] || 0) > had && b.item !== "air") throw Object.assign(new Error(`a click while reading the shop brought ${(menu.bag()[b.item] || 0) - had} ${b.item.replace(/_/g, " ")}`), { code: "bought", item: b.item }); return r; }
  async function explore(p, path, depth) {
    // Things without a word about them: their text may still be on its way.
    if (p.links.some(e => e.plain && !leads(e))) { await menu.wait(700); const q = menu.page(); if (q) { if (p.sig === p.full) q.sig = q.full; p = q; } }
    if (seen.has(p.sig) || whole.has(p.sig)) return; seen.add(p.sig); at = p.sig; take(p, path); say(`reading the shop, page ${all.size}: ${p.title || "menu"}`);
    if (p.kind === "amount" || p.kind === "confirm" || p.kind === "choices" || depth >= MAX_DEPTH) return;
    // Not: numbered page buttons beside a button for the next page, things without any text of their own, and what led nowhere on another page.
    const numbered = e => /^(?:page )?\d{1,3}$/i.test(e.label), one = p.links.length > 1 && p.links.every(numbered), sig = p.sig;
    const lead = [...p.links.filter(e => leads(e) && e.named && (one && !path.length || !numbered(e))), ...(p.next && leads(p.next) ? [p.next] : [])], next = p.next;
    for (const e of lead) {
      const way = key([...path, e]); if (dead.has(name(e)) || done.has(way)) continue; if (all.size >= MAX_PAGES || Date.now() > end) { cut = true; return; }
      if (at !== sig) {   // back up with the menu's own button, else from the start
        const now = menu.page(), up = now?.up || now?.back; let back = null; if (up && leads(up)) { const r = await press(up); back = r.page; } p = back?.sig === sig ? back : await menu.go(command, path); at = sig;
      }
      const b = menu.find(p, e); if (!b) continue; let r; try { r = await press(b); } catch (x) { if (x.code === "bought") done.add(way); if (x.code !== "changed") throw x; at = null; continue; }
      if (!r.page) { at = null; continue; } if (!r.changed || r.page.sig === sig && r.page.full === p.full) { if (e !== next) { dead.add(name(e)); done.add(way); } continue; }
      at = r.page.sig === sig ? sig + "#" : r.page.sig; if (r.page.sig === sig && e !== next && !next) continue;
      if (r.page.sig === sig) r.page.sig = r.page.full;   // the next page of a list whose texts only differ in numbers
      await explore(r.page, [...path, step(e)], depth + (e === next ? 0 : 1)); if (cut) return; done.add(way);
    }
    if (path.length) whole.add(sig);
  }
  const rest = () => ({ goods: Object.fromEntries(goods), done: [...done], sigs: [...whole], pages: [...all] }), list = () => [...goods.values()].flat();
  try { const p = await menu.open(command); await explore(p, [], 0); }
  catch (e) { if (all.size) Object.assign(e, { part: rest(), goods: list(), fresh }); throw e; }
  finally { await menu.close(); }
  return { goods: list(), pages: all.size, balance, cut, fresh, part: cut && all.size < MAX_PAGES ? rest() : null };
}
module.exports = { look };
