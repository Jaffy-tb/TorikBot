// Materials: what the whole build still needs, what storage has, and who gets the rest. Crafting is
// asked first (it orders its own ingredients through the Controller), then the Controller, then
// bots of the build with nothing to do go out and gather.
const words = n => String(n).replace(/_/g, " ");
const RAW = { cobblestone: 1, cobbled_deepslate: 1, dirt: 1, sand: 1, gravel: 1, sugar_cane: 1 };
// Books each of these eats when Crafting makes one. Books have other uses, so that needs a yes first.
const BOOKS = { bookshelf: 3, lectern: 3, enchanting_table: 1 };
// Built things drop themselves, but mining those means breaking somebody's building.
const BUILT = /(_planks|_wool|_bricks?|_concrete|_terracotta|_glass|_carpet|_slab|_stairs|_wall|_fence|_door)$|^(glass|bookshelf|crafting_table|furnace|chest|redstone_wire|torch)$/;
function createSupplies({ registry, shared = () => globalThis.TorikBotShared || {}, log = () => {}, now = Date.now, useBooks = () => true, reach = () => true, grows = () => false, drops = () => null }) {   // drops: what lies in the Drop-Off chests counts too (drops.js). grows(item): the base's own field multiplies it (starts.js), so nobody is sent for all of it
  const orders = new Map(), missed = new Map(), out = new Map();   // out: item -> { bots that are getting it: how many }
  let last = { at: 0, text: "" };
  const inStorage = (n, anyKind = false) => { if (!anyKind && (missed.get(n) || 0) > now()) return 0; try { const s = shared().storage; const d = drops(); return d && s?.stock ? d.stock(s, n, { plain: !anyKind }) : s?.stock ? s.stock(n, { plain: !anyKind }) || 0 : s?.totals?.(n) || 0; } catch { return 0; } };
  // What no bot of the build can get to doesn't count.
  const stock = (n, anyKind = false) => reach() ? inStorage(n, anyKind) : 0;
  const miss = n => missed.set(n, now() + 3 * 60000);
  // What the build needs beyond what bots carry and storage has: [{ item, count, need, stock }]
  function missing(project, team) {
    const need = new Map(); for (const n of project.needs()) need.set(n.item, (need.get(n.item) || 0) + n.count);
    return [...need].map(([item, count]) => { let have = 0; for (const m of team.carrying.values()) have += m.get(item) || 0; const s = stock(item); return { item, need: count, stock: s, carried: have, count: Math.max(0, count - have - s) }; });
  }
  const statusOf = o => { try { if (o.kind === "craft") return shared().crafting?.orderStatus?.(o.id) || null; if (o.kind === "controller") return (shared().controller?.status?.([o.id]) || [])[0] || null; } catch {} return null; };
  const open = o => { const s = statusOf(o); return !!s && !/^(done|failed|cancelled|complete|completed|finished)$/.test(s.status); };
  function order(project, team) {
    if (now() - last.at < 10000) return last;
    const lack = missing(project, team).filter(m => m.count > 0), S = shared(), stuck = [], under = [];
    for (const m of lack) {
      const had = orders.get(m.item);
      if (had?.kind !== "self" && had && open(had)) { under.push(m); m.how = statusOf(had)?.message || "ordered"; continue; }
      if (had?.kind === "self" && (getting(m.item) || coming(had))) { under.push(m); m.self = !coming(had); m.how = getting(m.item) ? "builders are getting it" : "being sorted into storage"; continue; }
      if (BOOKS[m.item] && !useBooks()) { stuck.push(m); m.how = "making it uses up books. Allow that under Materials, or put it in storage"; continue; }
      if (had && now() < had.retry) { (had.ok ? under : stuck).push(m); m.self = had.kind === "self"; m.how = had.why; continue; }
      if (grows(m.item)) { under.push(m); m.how = "a few to start with, the field here grows the rest"; continue; }
      let ok = false, why = "nothing here can make or gather it";
      const n = Math.min(m.count, 2304);
      if (S.crafting?.request && !RAW[m.item]) try { const o = S.crafting.request(m.item, n, { requester: "building" }); if (o?.id) { orders.set(m.item, { kind: "craft", id: o.id, ok: true, retry: now() + 120000, why: "being crafted" }); ok = true; } } catch (e) { why = e.message; }
      if (!ok && raw(m.item)) { orders.set(m.item, { kind: "self", ok: true, retry: now() + 20000, why: "a builder will get it", got: [] }); ok = m.self = true; }
      if (!ok && !BOOKS[m.item] && S.controller?.supply) try { const r = S.controller.supply({ from: "building", ref: `building:${project.id}:${m.item}`, items: [[m.item, n]] }); if (r.requests?.[0]) { orders.set(m.item, { kind: "controller", id: r.requests[0].id, ok: true, retry: now() + 120000, why: "being gathered" }); ok = true; } else if (r.refused?.[0]) why = r.refused[0].reason; } catch (e) { why = e.message; }
      if (!ok) orders.set(m.item, { kind: "none", ok: false, retry: now() + 180000, why });
      m.how = orders.get(m.item).why; (ok ? under : stuck).push(m);
    }
    const say = l => l.slice(0, 4).map(x => `${x.count} ${words(x.item)}`).join(", ") + (l.length > 4 ? ` and ${l.length - 4} more` : "");
    last = { at: now(), lack, stuck, under, text: [under.length && say(under), stuck.length && `only you can bring ${say(stuck)}`].filter(Boolean).join("; ") || "on their way" }; return last;
  }
  const canGather = n => { try { return !!shared().gathering?.collect && !!shared().gathering.canGather?.(n, registry); } catch { return false; } };
  const raw = n => !BOOKS[n] && canGather(n) && (typeof shared().controller?.routeFor === "function" ? ask(() => shared().controller.routeFor(n)) === "gather" : !BUILT.test(n));
  const ask = fn => { try { return fn(); } catch { return null; } };
  const getting = item => { let n = 0; for (const c of out.get(item)?.values() || []) n += c; return n; };
  // Brought home a moment ago: the storage bot still has to sort it, so it isn't asked for again.
  const coming = o => { o.got = (o.got || []).filter(g => g.until > now()); return o.got.reduce((n, g) => n + g.n, 0); };
  const gatherers = () => new Set([...out.values()].flatMap(m => [...m.keys()])).size;
  // A bot with nothing to do gets a share of what can be mined. One bot of a team stays at the build.
  // early: it could still build, but on a big team some go ahead, so that the others don't run dry.
  function jobFor(id, bot, project, team, early = false) {
    const size = team.size(), most = early ? Math.floor(size / 3) : Math.max(1, size - 1); if (gatherers() >= most) return null;
    for (const [item, o] of orders) if (o.kind === "self" && canGather(item)) {
      const m = missing(project, team).find(x => x.item === item), left = (m?.count || 0) - getting(item) - coming(o); if (left <= 0) continue;
      const count = Math.min(left, 1152, Math.max(64, Math.ceil(left / Math.max(1, most - gatherers())))); if (!out.has(item)) out.set(item, new Map()); out.get(item).set(id, count); return { item, count, id };
    }
    return null;
  }
  const done = (job, r) => {
    out.get(job.item)?.delete(job.id); missed.delete(job.item); last.at = 0; const o = orders.get(job.item); if (!o || o.kind !== "self") return;
    if (r?.got > 0) { if (!r.kept) (o.got ||= []).push({ n: r.got, until: now() + 5 * 60000 }); } else if (!getting(job.item)) Object.assign(o, { kind: "none", ok: false, retry: now() + 10 * 60000, why: r?.message || "gathering it didn't work" });
  };
  // Before the first bot starts: what comes out of storage, what gets crafted and from what, what is mined
  // or smelted for it, and what only the user can bring.
  function preview(list) {
    const S = shared(), res = { stock: [], craft: [], from: [], get: [], you: [], books: 0, plan: true }, make = [], add = (l, item, count) => { if (count > 0) l.push({ item, count }); };
    const route = (item, count) => add(raw(item) || (!BOOKS[item] && ask(() => S.controller?.routeFor?.(item))) ? res.get : res.you, item, count);
    for (const { item, count } of list) { const have = Math.min(count, stock(item)); add(res.stock, item, have); if (count > have) make.push({ item, count: count - have }); }
    const off = m => BOOKS[m.item] && !useBooks(), plan = make.filter(m => !off(m)); // no yes for books: nothing of theirs is taken
    const p = plan.length ? ask(() => S.crafting?.preview?.(plan.map(m => ({ name: m.item, count: m.count })), Object.fromEntries(res.stock.map(x => [x.item, x.count])))) : null;
    for (const m of make) {
      const can = !RAW[m.item] && !!S.crafting?.request && (p && !off(m) ? p.made.includes(m.item) : !raw(m.item));
      if (!can) route(m.item, m.count); else if (off(m)) { add(res.you, m.item, m.count); res.books += BOOKS[m.item] * m.count; } else { add(res.craft, m.item, m.count); res.books += (BOOKS[m.item] || 0) * m.count; }
    }
    if (p) { for (const [n, c] of Object.entries(p.take)) add(res.from, n, c); for (const [n, c] of Object.entries(p.missing)) if (!make.some(m => m.item === n)) route(n, c); } else res.plan = !plan.length;
    for (const k of ["stock", "craft", "from", "get", "you"]) res[k].sort((a, b) => b.count - a.count); return res;
  }
  return { get drops() { return drops(); }, last: () => last.at ? { text: last.text, stuck: (last.stuck || []).map(x => ({ item: x.item, count: x.count, why: x.how })), coming: (last.under || []).map(x => ({ item: x.item, count: x.count, why: x.how })) } : null, stock, inStorage, miss, missing, order, jobFor, done, preview };
}
module.exports = { createSupplies };
