// Crafting recipes from minecraft-data, and the planner that turns "make N of X" into
// what to take out of storage and which crafts to do, in order.
//
// minecraft-data lists one recipe per wood type (stick from oak planks, stick from spruce
// planks...). Variants that differ only by swapping ONE item in the same cells are merged
// into one recipe whose cells accept any of those items, like the game's #planks tag. So
// a stick can use any planks, and the bot may mix them.

// Custom server items (ProjectE: red matter, matter tools and armour) by key, from core rc.50.
// Older cores: none.
const custom = () => { try { return require("./core-lib")("customItems"); } catch { return null; } };
const nameLabel = (reg, n) => { const c = custom(); return c?.isKey(n) ? c.labelOf(n) : reg?.itemsByName?.[n]?.displayName || n; };

// Grid slots of a crafting table window: 0 = result, 1..9 = grid (top-left first).
const gridSlot = (row, col) => 1 + row * 3 + col;

function variantCells(reg, r) {
  const name = id => reg.items[id]?.name || null;
  if (r.inShape) {
    const cells = [];
    r.inShape.forEach((row, y) => row.forEach((id, x) => { if (id !== null && id !== undefined && id !== -1) cells.push({ slot: gridSlot(y, x), name: name(id) }); }));
    return { shaped: true, sig: `s${r.inShape.length}x${Math.max(...r.inShape.map(row => row.length))}:` + r.inShape.map(row => row.map(c => (c === null || c === undefined || c === -1) ? "_" : "#").join("")).join("/"), cells };
  }
  if (r.ingredients) return { shaped: false, sig: `l${r.ingredients.length}`, cells: r.ingredients.map((id, i) => ({ slot: 1 + i, name: name(id) })) };
  return null;
}

// Merge variants that are the same recipe with one item swapped in the same cells.
function mergeVariants(variants) {
  const out = [];
  const bySig = new Map();
  for (const v of variants) { const k = `${v.sig}|${v.count}`; (bySig.get(k) || bySig.set(k, []).get(k)).push(v); }
  for (const list of bySig.values()) {
    const base = list[0];
    let diffKey = null, ok = list.length > 1;
    const subs = [];
    for (const v of list.slice(1)) {
      const diff = base.cells.map((c, i) => c.name !== v.cells[i].name ? i : -1).filter(i => i >= 0);
      const a = new Set(diff.map(i => base.cells[i].name)), b = new Set(diff.map(i => v.cells[i].name));
      const key = diff.join(",");
      // Every base cell holding the swapped item must be part of the swap.
      const whole = a.size === 1 && base.cells.every((c, i) => c.name !== [...a][0] || diff.includes(i));
      if (!diff.length || a.size !== 1 || b.size !== 1 || !whole || (diffKey !== null && key !== diffKey)) { ok = false; break; }
      diffKey = key; subs.push([...b][0]);
    }
    if (!ok) { for (const v of list) out.push({ ...v, cells: v.cells.map(c => ({ slot: c.slot, names: [c.name] })) }); continue; }
    const swapped = new Set(diffKey.split(",").map(Number));
    const family = [base.cells[[...swapped][0]].name, ...subs.filter((n, i, all) => all.indexOf(n) === i && n !== base.cells[[...swapped][0]].name)];
    out.push({ ...base, cells: base.cells.map((c, i) => ({ slot: c.slot, names: swapped.has(i) ? family : [c.name] })) });
  }
  return out;
}

// What one craft uses: [{ names, count }] (cells holding the same choice are added up).
function perCraft(cells) {
  const m = new Map();
  for (const c of cells) { const k = c.names.join("|"); const e = m.get(k) || m.set(k, { names: c.names, count: 0 }).get(k); e.count++; }
  return [...m.values()];
}

// minecraft-data lists planks from the plain log only, but the game takes the whole #logs tag
// for that wood: wood, stripped log and stripped wood too (stems, hyphae and bamboo blocks
// for those). Add those alternatives to every one-ingredient recipe that uses a log.
function logFamily(reg, name) {
  const m = /^(.*)_(log|stem)$/.exec(name);
  const wood = m ? m[1] : name === "bamboo_block" ? "bamboo" : null;
  if (!wood) return [name];
  const kinds = wood === "bamboo" ? ["bamboo_block", "stripped_bamboo_block"]
    : m[2] === "stem" ? [`${wood}_stem`, `${wood}_hyphae`, `stripped_${wood}_stem`, `stripped_${wood}_hyphae`]
    : [`${wood}_log`, `${wood}_wood`, `stripped_${wood}_log`, `stripped_${wood}_wood`];
  return kinds.filter(k => reg.itemsByName?.[k]);
}

function build(reg) {
  const byResult = new Map();
  for (const [id, list] of Object.entries(reg.recipes || {})) {
    const result = reg.items[id]?.name; if (!result) continue;
    const variants = [];
    for (const r of list) {
      const v = variantCells(reg, r);
      if (!v || !v.cells.length || v.cells.some(c => !c.name) || v.cells.length > 9) continue;
      variants.push({ ...v, result: reg.items[r.result?.id]?.name || result, count: r.result?.count || 1 });
    }
    const merged = mergeVariants(variants).map(g => g.cells.length === 1 && g.cells[0].names.length === 1 && /_planks$/.test(result)
      ? { ...g, cells: [{ slot: g.cells[0].slot, names: logFamily(reg, g.cells[0].names[0]) }] } : g)
      .map((g, i) => ({ ...g, key: `${result}#${i}`, uses: perCraft(g.cells) }));
    if (merged.length) byResult.set(result, merged);
  }
  // ProjectE's recipes (crafting-table recipes on the server; its items count by key).
  for (const r of custom()?.tableRecipes?.() || []) {
    const list = byResult.get(r.result) || [];
    list.push({ shaped: r.shaped, sig: "custom", cells: r.cells, result: r.result, count: r.count, key: `${r.result}#${list.length}`, uses: perCraft(r.cells) });
    byResult.set(r.result, list);
  }
  return byResult;
}

const cache = new WeakMap();
function recipesFor(reg) {
  if (!reg) throw new Error("No item data yet (no bot is online)");
  let r = cache.get(reg); if (!r) { r = build(reg); cache.set(reg, r); }
  return r;
}

const stackSize = (reg, name) => reg.itemsByName?.[custom()?.baseOf(name) ?? name]?.stackSize || 64;
const add = (m, k, n) => { if (n) m.set(k, (m.get(k) || 0) + n); };

// plan(reg, [{name, count}], stock(name) -> number, opts)
// Returns { take: Map name->count (from storage), steps: [{ key, result, count, times, cells, uses }],
//           missing: Map name->count, extra: Map name->count (made but not needed) }.
// The ordered items themselves are always crafted, never taken from storage.
// A cell that takes any of several items (cobblestone / blackstone / cobbled deepslate, any log)
// reports the most common one as missing, so the controller asks a gathering bot for that.
const COMMON = ["cobblestone", "oak_log", "oak_planks", "coal", "iron_ingot", "sand", "white_wool"];
const missingName = names => COMMON.find(n => names.includes(n)) || names[0];
// obtainable(name): the controller can get this item itself (smelt it); ingots always count.
const SMELTED = /_ingot$/;
// 1.7.4: leather comes from animals. Its one recipe (4 rabbit hide) is used when storage has the hide,
// but a shortage is reported as leather, not as hide. 1.9.0: unless make(name) says buying the hide is cheaper.
const ANIMAL = new Set(["leather"]);
function plan(reg, targets, stockFn, { maxDepth = 6, budget = 4000, obtainable = null, make = null } = {}) {
  const recipes = recipesFor(reg);
  const obtain = name => SMELTED.test(name) || (ANIMAL.has(name) && !make?.(name)) || (typeof obtainable === "function" && (() => { try { return !!obtainable(name); } catch { return false; } })());
  const stockCache = new Map();
  const stockOf = name => { if (!stockCache.has(name)) stockCache.set(name, Math.max(0, Math.floor(Number(stockFn(name)) || 0))); return stockCache.get(name); };
  let calls = 0;
  const fresh = () => ({ used: new Map(), take: new Map(), made: new Map(), missing: new Map(), steps: [] });
  const clone = s => ({ used: new Map(s.used), take: new Map(s.take), made: new Map(s.made), missing: new Map(s.missing), steps: s.steps.map(x => ({ ...x })) });
  const avail = (s, name) => stockOf(name) - (s.used.get(name) || 0);
  const score = s => [sum(s.missing), s.steps.length, stacks(s.take)];
  const sum = m => [...m.values()].reduce((a, b) => a + b, 0);
  const stacks = m => [...m].reduce((a, [k, v]) => a + Math.ceil(v / stackSize(reg, k)), 0);
  const better = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
  const copyInto = (dst, src) => Object.assign(dst, src);

  function need(s, name, n, path, top = false) {
    calls++;
    const m = Math.min(s.made.get(name) || 0, n); if (m) { s.made.set(name, s.made.get(name) - m); n -= m; }
    if (!n) return;
    if (!top) { const a = Math.min(avail(s, name), n); if (a > 0) { add(s.used, name, a); add(s.take, name, a); n -= a; } }
    if (!n) return;
    const options = (recipes.get(name) || []).filter(g => !g.uses.some(u => u.names.some(x => path.includes(x) || x === name)));
    if (!options.length || path.length >= maxDepth) { add(s.missing, name, n); return; }
    if (options.length === 1 || calls > budget) {
      // A smelted material (iron/gold/copper ingot) that storage is short of is reported as
      // itself, so the controller smelts raw ore or sends a gathering bot. Never fall back to a
      // far scarcer form of it (the owner: an anvil order "Waiting for Iron Nugget 0/2484").
      if (top || !obtain(name)) { craft(s, options[0], name, n, path); return; }
      const before = sum(s.missing), t = clone(s); craft(t, options[0], name, n, path);
      if (sum(t.missing) > before) { add(s.missing, name, n); return; }
      copyInto(s, t); return;
    }
    let best = null, bestScore = null; const before = sum(s.missing);
    for (const g of options) {
      const t = clone(s); craft(t, g, name, n, path);
      const sc = score(t); if (!best || better(sc, bestScore)) { best = t; bestScore = sc; }
    }
    // Nothing gets all of it: report the item itself as missing (clearer than a far-off raw material).
    if (bestScore[0] > before && !top) { add(s.missing, name, n); return; }
    copyInto(s, best);
  }
  // How much of a candidate's direct ingredients is in storage (to try likely ones first).
  function promise(s, name) {
    let best = 0;
    for (const g of recipes.get(name) || []) {
      let have = 0, want = 0;
      for (const u of g.uses) { want += u.count; have += Math.min(u.count, Math.max(0, ...u.names.map(k => avail(s, k) + (s.made.get(k) || 0)))); }
      best = Math.max(best, want ? have / want : 0);
    }
    return best;
  }
  function needAny(s, names, n, path) {
    if (names.length === 1) return need(s, names[0], n, path);
    for (const k of names) { const m = Math.min(s.made.get(k) || 0, n); if (m) { s.made.set(k, s.made.get(k) - m); n -= m; } }
    for (const k of [...names].sort((a, b) => avail(s, b) - avail(s, a))) { if (!n) break; const a = Math.min(avail(s, k), n); if (a > 0) { add(s.used, k, a); add(s.take, k, a); n -= a; } }
    if (!n) return;
    const craftable = names.filter(k => recipes.has(k)).sort((a, b) => promise(s, b) - promise(s, a)).slice(0, 4);
    if (!craftable.length) { add(s.missing, missingName(names), n); return; }
    let best = null, bestScore = null; const before = sum(s.missing);
    for (const k of craftable) {
      const t = clone(s); need(t, k, n, path);
      const sc = score(t); if (!best || better(sc, bestScore)) { best = t; bestScore = sc; }
      if (calls > budget) break;
    }
    if (bestScore[0] > before) { add(s.missing, missingName(names), n); return; }
    copyInto(s, best);
  }
  function craft(s, g, name, n, path) {
    const times = Math.ceil(n / g.count);
    for (const u of g.uses) needAny(s, u.names, u.count * times, [...path, name]);
    const prev = s.steps.find(x => x.key === g.key);
    if (prev) prev.times += times; else s.steps.push({ key: g.key, result: name, count: g.count, times, cells: g.cells, uses: g.uses, shaped: g.shaped });
    add(s.made, name, times * g.count - n);
  }

  const s = fresh();
  for (const t of targets) {
    const n = Math.floor(Number(t.count));
    if (!recipes.has(t.name)) { add(s.missing, t.name, n); continue; }
    need(s, t.name, n, [], true);
  }
  const extra = new Map([...s.made].filter(([, v]) => v > 0));
  return { take: s.take, steps: s.steps, missing: s.missing, extra };
}

// Inventory slots a plan needs at most: what it takes, plus everything it makes.
function slotsNeeded(reg, p) {
  let n = 0;
  for (const [k, v] of p.take) n += Math.ceil(v / stackSize(reg, k));
  for (const st of p.steps) n += Math.ceil(st.times * st.count / stackSize(reg, st.result));
  return n;
}

// Plain-object view of a plan for the dashboard.
function describe(reg, p) {
  const label = n => nameLabel(reg, n);
  const list = m => [...m].map(([name, count]) => ({ name, label: label(name), count }));
  // "any Planks" when the choices share their last word, else the first few names.
  const anyOf = names => {
    const last = names.map(n => n.split("_").pop());
    if (last.every(x => x === last[0])) return `any ${label(names.find(n => n.endsWith(last[0])) || names[0]).split(" ").pop()}`;
    return `any of ${names.slice(0, 3).map(label).join(", ")}${names.length > 3 ? "…" : ""}`;
  };
  return {
    take: list(p.take), missing: list(p.missing), extra: list(p.extra),
    steps: p.steps.map(st => ({ result: st.result, label: label(st.result), times: st.times, makes: st.times * st.count,
      uses: st.uses.map(u => ({ names: u.names, label: u.names.length > 1 ? anyOf(u.names) : label(u.names[0]), count: u.count * st.times })) }))
  };
}

function craftable(reg) {
  return [...recipesFor(reg).keys()].sort().map(name => ({ name, label: nameLabel(reg, name) }));
}

module.exports = { custom, nameLabel, build, recipesFor, plan, slotsNeeded, describe, craftable, gridSlot, mergeVariants, stackSize };
