// A fake crafting-table window driven by a fake server: it applies clicks the way the game
// does (left/right click, shift-click, number-key swap, crafting on the result slot) and
// can ignore some clicks, like a test server does.
const recipes = require("../src/recipes");

// Two stacks the game would put together (red and dark matter are both paper).
const same = (a, b) => a.name === b.name && JSON.stringify(a.components || null) === JSON.stringify(b.components || null);
function makeItem(reg, name, count, extra = {}) {
  const c = recipes.custom();
  if (c?.isKey(name)) { const id = name.slice(c.PREFIX.length).replace(/^red_matter_/, "rm_"); return makeItem(reg, c.baseOf(name), count, { components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": id } } }, { type: "item_model", data: `oraxen:${id}` }], ...extra }); }
  const d = reg.itemsByName[name];
  return { name, count, type: d.id, stackSize: d.stackSize, ...extra };
}

// Window slots past inventoryStart are the bot's inventory slots 9..44 (shared with `inv`).
function windowSlots(own, start, inv) {
  if (!inv) return Array(start + 36).fill(null);
  return new Proxy(own, {
    get(t, k) { if (k === "length") return start + 36; if (k === "slice") return (a, b) => Array.from({ length: start + 36 }, (_, i) => i < start ? t[i] : inv[9 + i - start]).slice(a, b);
      const i = typeof k === "string" && /^\d+$/.test(k) ? Number(k) : null; if (i === null) return t[k]; return i < start ? (t[i] ?? null) : (inv[9 + i - start] ?? null); },
    set(t, k, v) { const i = Number(k); if (i < start) t[i] = v; else inv[9 + i - start] = v; return true; }
  });
}

function fakeTable(reg, { ignore = 0, seed = 1, inv = null, own = null, start = 10, type = "minecraft:crafting" } = {}) {
  let rnd = seed;
  const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
  const crafting = type === "minecraft:crafting";
  const w = { id: 3, type, inventoryStart: start, inventoryEnd: start + 36, slots: windowSlots(own || Array(start).fill(null), start, inv), selectedItem: null };
  const groups = recipes.recipesFor(reg);
  const max = it => it.stackSize || 64;
  function result() {
    const grid = w.slots.slice(1, 10);
    for (const [name, list] of groups) for (const g of list) {
      if (matches(g, grid)) return { name, count: g.count };
    }
    return null;
  }
  function matches(g, grid) {
    const used = new Set(g.cells.map(c => c.slot));
    for (let s = 1; s <= 9; s++) if (!used.has(s) && grid[s - 1]) return false;
    return g.cells.every(c => grid[c.slot - 1] && c.names.some(n => grid[c.slot - 1].name === n || recipes.custom()?.isKey(n) && recipes.custom().keyOf(grid[c.slot - 1]) === n));
  }
  function refresh() { if (!crafting) return; const r = result(); w.slots[0] = r ? makeItem(reg, r.name, r.count) : null; }
  function toInv(item) {
    let left = item.count;
    const order = [...Array(36).keys()].map(i => start + i);
    for (const s of order) { const x = w.slots[s]; if (x && same(x, item) && x.count < max(x)) { const n = Math.min(left, max(x) - x.count); x.count += n; left -= n; if (!left) return 0; } }
    for (const s of order) if (!w.slots[s]) { const n = Math.min(left, max(item)); w.slots[s] = { ...item, count: n }; left -= n; if (!left) return 0; }
    return left;
  }
  const bot = {
    currentWindow: w, quickBarSlot: 0, registry: reg, clicks: 0,
    supportFeature: f => f === "stateIdUsed",
    async _syncWindow() {},
    async clickWindow(slot, button, mode) {
      bot.clicks++;
      if (rand() < ignore) return;   // the server ignored it
      const cur = w.selectedItem;
      if (mode === 0 && slot === 0 && crafting) {
        const r = w.slots[0]; if (!r) return;
        if (!cur) { w.selectedItem = { ...r }; consume(); } else if (cur.name === r.name && cur.count + r.count <= max(cur)) { cur.count += r.count; consume(); }
        return;
      }
      if (mode === 0) {
        const it = w.slots[slot];
        if (button === 0) {
          if (!cur) { w.selectedItem = it; w.slots[slot] = null; }
          else if (!it) { w.slots[slot] = cur; w.selectedItem = null; }
          else if (same(it, cur)) { const n = Math.min(cur.count, max(it) - it.count); it.count += n; cur.count -= n; if (!cur.count) w.selectedItem = null; }
          else { w.slots[slot] = cur; w.selectedItem = it; }
        } else {
          if (!cur && it) { const n = Math.ceil(it.count / 2); w.selectedItem = { ...it, count: n }; it.count -= n; if (!it.count) w.slots[slot] = null; }
          else if (cur && !it) { w.slots[slot] = { ...cur, count: 1 }; cur.count--; if (!cur.count) w.selectedItem = null; }
          else if (cur && it && same(it, cur) && it.count < max(it)) { it.count++; cur.count--; if (!cur.count) w.selectedItem = null; }
        }
      } else if (mode === 1) {
        if (!crafting) { // chest: chest <-> inventory
          const it = w.slots[slot]; if (!it) return;
          const dest = slot < start ? [...Array(36).keys()].map(i => start + i).reverse() : [...Array(start).keys()];
          let left = it.count;
          for (const d of dest) { const x = w.slots[d]; if (x && same(x, it) && x.count < max(x)) { const n = Math.min(left, max(x) - x.count); x.count += n; left -= n; } if (!left) break; }
          for (const d of dest) { if (!left) break; if (!w.slots[d]) { w.slots[d] = { ...it, count: left }; left = 0; } }
          w.slots[slot] = left ? { ...it, count: left } : null; return;
        }
        if (slot === 0) { // craft as many as possible
          const first = w.slots[0]?.name;
          for (let i = 0; i < 64 && w.slots[0] && w.slots[0].name === first; i++) { const r = w.slots[0]; if (toInv({ ...r }) > 0) break; consume(); }
          return;
        }
        if (slot >= 1 && slot <= 9 && w.slots[slot]) { const left = toInv(w.slots[slot]); w.slots[slot] = left ? { ...w.slots[slot], count: left } : null; }
      } else if (mode === 2) {
        const hb = start + 27 + button; const a = w.slots[slot], b = w.slots[hb]; w.slots[slot] = b; w.slots[hb] = a;
      }
      refresh();
    }
  };
  function consume() { for (let s = 1; s <= 9; s++) if (w.slots[s]) { w.slots[s].count--; if (!w.slots[s].count) w.slots[s] = null; } refresh(); }
  w.refresh = refresh;
  return { bot, w, count: name => w.slots.slice(start, start + 36).reduce((n, x) => n + (x?.name === name ? x.count : 0), 0), put: (slot, name, count, extra) => { w.slots[slot] = makeItem(reg, name, count, extra); } };
}

module.exports = { fakeTable, makeItem };
