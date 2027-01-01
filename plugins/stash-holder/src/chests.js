// Looking into the chests of a stash, and taking things out or putting them in. Everything is checked
// against what the server shows, and a chest's saved contents are always what was seen last.
const { Vec3 } = require("vec3");
const lib = require("./core-lib"), { pace } = lib;
const { key, reasonOf, Interrupt } = require("./util");
const KINDS = /^(chest|trapped_chest|barrel|([a-z_]+_)?shulker_box)$/;
const PER_CHEST_MS = 60000;

function create(bot, { goals, check = () => {} }) {
  const items = lib("items"), open = lib("open"), registry = () => bot.registry;
  const fp = i => items.fingerprint(i, registry());
  const isChest = p => KINDS.test(bot.blockAt(new Vec3(p.x, p.y, p.z), false)?.name || "");
  const loaded = p => !!bot.blockAt(new Vec3(p.x, p.y, p.z), false);

  // Every container within r blocks of `point`; the two halves of a double chest are one: [{ x, y, z, block, halves: ["x,y,z"] }]
  function find(point, r) {
    const ids = Object.values(registry().blocksByName).filter(b => KINDS.test(b.name)).map(b => b.id), seen = new Set(), out = [];
    for (const p of lib("finder").findBlocks(bot, { matching: ids, point: new Vec3(point.x, point.y, point.z), maxDistance: r, count: 3000, budgetMs: 1500 })) {
      if (seen.has(key(p))) continue;
      const parts = open.halves(bot, p).map(b => b.position); if (!parts.length) parts.push(p);
      parts.sort((a, b) => a.x - b.x || a.z - b.z || a.y - b.y); parts.forEach(q => seen.add(key(q)));
      out.push({ x: parts[0].x, y: parts[0].y, z: parts[0].z, block: bot.blockAt(parts[0], false)?.name || "chest", halves: parts.map(key) });
    }
    return out;
  }
  // Opens it, does fn(window, clicks) and closes it again. Walking there takes a minute at most.
  async function use(c, fn) {
    const until = Date.now() + PER_CHEST_MS, go = lib("hands").walker(bot);
    const walk = (goal, what, ms) => { check(); const left = until - Date.now(); if (left < 1000) throw new Error("getting there took too long"); return go(goal, what, Math.min(ms || PER_CHEST_MS, left)); };
    await lib("hands").holdSafe(bot);
    const w = await open.openChest(bot, new Vec3(c.x, c.y, c.z), { goals, walk, label: "chest" });
    try { const clicks = lib("clicks").create(bot, w, { check }); await clicks.sync(); return await fn(w, clicks); }
    finally { try { if (bot.currentWindow === w) bot.closeWindow(w); } catch {} await pace(bot, "window", 250); }
  }
  function contents(w, c) {
    const stacks = [];
    for (let s = 0; s < w.inventoryStart; s++) { const i = w.slots[s]; if (i) stacks.push({ slot: s, desc: described(i), inside: items.isShulker(i) ? items.inside(i, registry()).map(x => withIcon(x.desc)) : [] }); }
    return { slots: w.inventoryStart, title: lib("chestTitle").titleText(w.title), block: bot.blockAt(new Vec3(c.x, c.y, c.z), false)?.name, stacks };
  }
  const withIcon = d => ({ ...d, icon: items.iconUrl(d) }), described = i => withIcon(items.describe(i, registry()));
  // What the bot has on it, armour and off hand included: fingerprint -> count
  function carried() { const out = new Map(); for (let s = 5; s <= 45; s++) { const i = bot.inventory.slots[s]; if (i) { const f = fp(i); out.set(f, (out.get(f) || 0) + i.count); } } return out; }
  const inWindow = w => { const out = new Map(); for (let s = w.inventoryStart; s < w.inventoryEnd; s++) { const i = w.slots[s]; if (i) { const f = fp(i); out.set(f, (out.get(f) || 0) + i.count); } } return out; };
  const room = () => { let n = 0; for (let s = 9; s < 45; s++) if (!bot.inventory.slots[s]) n++; return n; };

  const read = c => use(c, async w => contents(w, c));
  // want: Map fingerprint -> how many. slots: whole stacks to take, by slot, as [{ slot, fingerprint }] (shulker boxes).
  // -> { got: Map, after: contents }
  async function take(c, want, boxes = []) {
    return use(c, async (w, k) => {
      const before = inWindow(w), left = new Map(want);
      for (let s = 0; s < w.inventoryStart; s++) {
        const i = w.slots[s]; if (!i) continue; check();
        const f = fp(i), n = left.get(f) || 0; if (n <= 0 || !k.emptyInv().length) continue;
        const was = inWindow(w).get(f) || 0;
        if (n >= i.count) await k.shift(s); else await k.takeExact(s, n);
        left.set(f, n - Math.max(0, (inWindow(w).get(f) || 0) - was));
      }
      for (const b of boxes) {
        if (!k.emptyInv().length) break; check();
        const s = w.slots[b.slot] && fp(w.slots[b.slot]) === b.fingerprint ? b.slot : Array.from({ length: w.inventoryStart }, (_, q) => q).find(q => w.slots[q] && fp(w.slots[q]) === b.fingerprint);
        if (s !== undefined) await k.shift(s);
      }
      await k.clearCursor(); await k.sync();
      const got = new Map(); for (const [f, n] of inWindow(w)) { const more = n - (before.get(f) || 0); if (more > 0) got.set(f, more); }
      return { got, after: contents(w, c) };
    });
  }
  // Puts these in, never more of a kind than asked. -> { put: Map, after }
  async function put(c, what) {
    return use(c, async (w, k) => {
      const before = inWindow(w), left = new Map(what);
      for (let round = 0; round < 3; round++) for (let s = w.inventoryStart; s < w.inventoryEnd; s++) {
        const i = w.slots[s]; if (!i) continue; check();
        const f = fp(i), n = left.get(f) || 0; if (n <= 0) continue;
        const was = inWindow(w).get(f) || 0;
        if (i.count <= n) { await k.click(s, 0, 1); await k.sync(); }
        else {   // some of the stack is the bot's own: place single ones
          const to = Array.from({ length: w.inventoryStart }, (_, q) => q).find(q => !w.slots[q]); if (to === undefined) continue;
          await k.click(s, 0, 0); await k.sync(); for (let q = 0; q < n && w.selectedItem; q++) await k.click(to, 1, 0); await k.sync(); await k.clearCursor(s);
        }
        left.set(f, n - Math.max(0, was - (inWindow(w).get(f) || 0)));
      }
      const now = inWindow(w), done = new Map(); for (const [f] of what) { const n = (before.get(f) || 0) - (now.get(f) || 0); if (n > 0) done.set(f, n); }
      return { put: done, after: contents(w, c) };
    });
  }
  // Throws these at the feet of whoever stands there. -> how many left the bot, per kind
  async function toss(what, aim) {
    const before = carried(), left = new Map(what);
    try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
    for (let s = 45; s >= 5; s--) {
      const i = bot.inventory.slots[s]; if (!i) continue; check();
      const f = fp(i), n = left.get(f) || 0; if (n <= 0) continue;
      const at = aim(); if (at) await bot.lookAt(at, true);
      if (i.count <= n) { await pace(bot, "click", 200); await bot.clickWindow(s, 1, 4); left.set(f, n - i.count); }
      else { for (let q = 0; q < n; q++) { await pace(bot, "click", 60); await bot.clickWindow(s, 0, 4); } left.set(f, 0); }
    }
    await pace(bot, "wait", 600); check();
    try { if (typeof bot._syncWindow === "function" && bot.supportFeature?.("stateIdUsed")) await Promise.race([bot._syncWindow(bot.inventory), new Promise(r => setTimeout(r, 3000))]); } catch {}
    const now = carried(), done = new Map(); for (const [f] of what) { const n = (before.get(f) || 0) - (now.get(f) || 0); if (n > 0) done.set(f, n); }
    return done;
  }
  const why = e => { if (e instanceof Interrupt) throw e; check(); return reasonOf(e) || "it didn't open"; };
  return { find, read, take, put, toss, carried, room, isChest, loaded, why, fp };
}
module.exports = { create, KINDS };
