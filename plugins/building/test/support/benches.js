// Crafting tables, furnaces and dropped blocks for the test world: the server keeps its own copy of
// each open window and answers from that, like the game does. ms: how long one item smelts.
const { Vec3 } = require("vec3");
function addBenches(world, server, { ms = 40 } = {}) {
  const { registry, players } = world, Item = require("prismarine-item")(registry), windows = require("prismarine-windows")(registry), ovens = new Map(), byId = n => registry.itemsByName[n].id;
  const SM = { raw_iron: "iron_ingot", sand: "glass", cobblestone: "stone", stone: "smooth_stone", beef: "cooked_beef", porkchop: "cooked_porkchop", mutton: "cooked_mutton", chicken: "cooked_chicken", rabbit: "cooked_rabbit", cod: "cooked_cod", salmon: "cooked_salmon", potato: "baked_potato", clay: "terracotta", cactus: "green_dye" }, log = { opened: [], crafted: {}, left: 0 }; let ids = 1;
  const recipes = Object.values(registry.recipes).flat();
  function result(slots, side) {
    const g = []; for (let y = 0; y < side; y++) g.push(Array.from({ length: side }, (_, x) => slots[1 + y * side + x]?.type ?? null));
    const rows = g.filter(r => r.some(Boolean)); if (!rows.length) return null; const xs = [...Array(side).keys()].filter(x => g.some(r => r[x])), ys = [...Array(side).keys()].filter(y => g[y].some(Boolean));
    const cut = g.slice(ys[0], ys[ys.length - 1] + 1).map(r => r.slice(xs[0], xs[xs.length - 1] + 1)), flat = g.flat().filter(Boolean).sort().join();
    const r = recipes.find(r => r.inShape ? r.inShape.length === cut.length && r.inShape.every((row, y) => row.length === cut[y].length && row.every((id, x) => (id ?? null) === cut[y][x])) : [...r.ingredients].sort().join() === flat);
    return r ? new Item(r.result.id, r.result.count) : null;
  }
  function state(p) {
    const o = p.open; if (o && o.kind === "furnace") { const f = o.f; tick(f); for (let i = 0; i < 3; i++) o.w.slots[i] = f.s[i]; }
    return o || { w: p.own || (p.own = Object.assign(windows.createWindow(0, "minecraft:inventory", "Inventory"), {})), kind: "own" };
  }
  function tick(f) { const n = Date.now(); while (f.s[0] && SM[f.s[0].name] && n >= f.at) { if (!f.heat) { if (!f.s[1]) { f.at = n + ms; return; } f.heat = 8; f.s[1] = f.s[1].count > 1 ? new Item(f.s[1].type, f.s[1].count - 1) : null; } f.heat--; f.s[2] = new Item(byId(SM[f.s[0].name]), (f.s[2]?.count || 0) + 1); f.s[0] = f.s[0].count > 1 ? new Item(f.s[0].type, f.s[0].count - 1) : null; f.at += ms; } if (!f.s[0]) f.at = n + ms; }
  const copy = i => i ? new Item(i.type, i.count) : null;
  const load = (p, o) => { const { w } = o, a = w.inventoryStart, n = w.inventoryEnd - a; for (let i = 0; i < n; i++) w.updateSlot(a + i, copy(p.slots[9 + i])); for (let i = 0; i < a; i++) if (w.slots[i]) w.slots[i].slot = i; };
  const store = (p, o) => { const { w } = o, a = w.inventoryStart, n = w.inventoryEnd - a; for (let i = 0; i < n; i++) p.slots[9 + i] = copy(w.slots[a + i]); if (o.kind === "own") for (let i = 5; i < 9; i++) p.slots[i] = copy(w.slots[i]); };
  const show = (p, o) => p.c.write("window_items", { windowId: o.w.id, stateId: 1, items: o.w.slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(o.w.selectedItem) });
  const back = (p, it) => { if (it) world.give(p.name, it.name, it.count); };
  world.hooks = {
    open(p, block, at) {
      const kind = block.name === "crafting_table" ? "crafting" : block.name === "furnace" ? "furnace" : null; if (!kind) return false;
      const k = at.join(","), f = kind === "furnace" && (ovens.get(k) || ovens.set(k, { s: [null, null, null], heat: 0, at: 0 }).get(k)), w = windows.createWindow(ids = ids % 100 + 1, `minecraft:${kind}`, kind);
      p.open = { w, kind, f }; log.opened.push(kind); p.c.write("open_window", { windowId: w.id, inventoryType: windows.windows?.[`minecraft:${kind}`]?.type ?? registry.windowsByName?.[`minecraft:${kind}`]?.type ?? (kind === "crafting" ? 12 : 14), windowTitle: { type: "string", value: kind } });
      const o = state(p); load(p, o); show(p, o); return true;
    },
    click(p, q) {
      const o = state(p); if (q.windowId !== o.w.id) return; const { w } = o; load(p, o); const side = o.kind === "crafting" ? 3 : 2, bench = o.kind !== "furnace", last = side * side;
      if (q.mode === 0 && q.slot === -999 && w.selectedItem) world.threw(p, w.selectedItem.name, q.mouseButton === 1 ? 1 : w.selectedItem.count);
      if (q.mode !== 5) {
        if (bench) w.slots[0] = result(w.slots, side);
        if (bench && q.slot === 0) {
          const res = w.slots[0]; if (res && q.mode === 1) { let n = 0; while (w.slots[0]?.type === res.type) { n += res.count; for (let i = 1; i <= last; i++) if (w.slots[i]) w.slots[i] = w.slots[i].count > 1 ? new Item(w.slots[i].type, w.slots[i].count - 1) : null; w.slots[0] = result(w.slots, side); } log.crafted[res.name] = (log.crafted[res.name] || 0) + n; store(p, o); back(p, new Item(res.type, n)); load(p, o); }
        } else w.acceptClick({ slot: q.slot, mouseButton: q.mouseButton, mode: q.mode, windowId: w.id, item: w.slots[q.slot] });
        if (bench) w.slots[0] = result(w.slots, side);
        if (o.f) { for (let i = 0; i < 3; i++) o.f.s[i] = w.slots[i] || null; if (!o.f.s[0]) o.f.at = Date.now() + ms; }
      }
      store(p, o); show(p, o);
    },
    close(p) { const o = state(p); if (o.kind === "furnace") { back(p, o.w.selectedItem); p.open = null; return; } load(p, o); const n = o.kind === "crafting" ? 9 : 4; for (let i = 1; i <= n; i++) { back(p, o.w.slots[i]); o.w.slots[i] = null; } back(p, o.w.selectedItem); o.w.selectedItem = null; p.open = null; },
    dug(p, name, at) {
      const f = ovens.get(at.join(",")); if (f) { log.left += f.s.filter(Boolean).length; ovens.delete(at.join(",")); }
      if (name === "furnace" && !/_pickaxe$/.test(p.slots[36 + p.held]?.name || "")) return; if (/^(crafting_table|furnace)$/.test(name)) setTimeout(() => world.give(p.name, name, 1), 100);
    }
  };
  return log;
}
module.exports = { addBenches };
