// One build in the world, shared by all bots working on it: which cells are still to do, in which
// order, who is on what, and which blocks were only put there to stand on.
const { Vec3 } = require("vec3");
const { facts, GRAVITY, PLANT, FLUID, CROP } = require("./blocks");
const { partnerOf } = require("./place");
const { matches, isSecondHalf, itemsOf } = require("./blueprint");

const PHASE = { clear: 0, frame: 1, parts: 2, fittings: 3, fluid: 4, soil: 5, plant: 6, tidy: 7, close: 8, last: 9 };
const NAMES = ["clearing the space", "walls, floors and roofs", "furniture and machines", "lights and small parts", "water", "farmland", "planting", "taking helper blocks away", "closing it off", "the way in"];
const FILLER = ["cobblestone", "cobbled_deepslate", "dirt", "netherrack", "stone", "deepslate", "tuff", "andesite", "diorite", "granite", "blackstone", "end_stone"];
const TODO = 2, DONE = 1, STUCK = 3;
const k3 = (x, y, z) => `${x},${y},${z}`;

function phaseOf(w, f) {
  const n = w.name, d = f.of(n, w.props);
  if (n === "air" || w.props.flow) return PHASE.clear;
  if (FLUID.has(n)) return PHASE.fluid;
  if (n === "farmland" || n === "dirt_path") return PHASE.soil;
  if (PLANT.test(n)) return PHASE.plant;
  if (GRAVITY.test(n) || d?.interactive && d.boxes.length || /piston$|^observer$/.test(n)) return PHASE.parts;
  if (!d || !d.boxes.length || /_carpet$|lantern$|_button$|torch$|rail$|_sign$|candle$|ladder$|_bed$|_door$|_trapdoor$|_fence_gate$|chain$/.test(n) && !/^(jack_o|sea)_lantern$/.test(n)) return /_door$|_fence_gate$/.test(n) ? PHASE.last : PHASE.fittings;
  return PHASE.frame;
}

const layered = p => p === PHASE.frame || p === PHASE.close;

// spec: { id, name, bp, origin, clear }. temps: [[x, y, z]] helper blocks still standing from earlier.
function createProject({ id, name, bp, origin, clear = true, crops = true, temps = [], registry, onTemps = () => {}, now = Date.now }) {
  const f = facts(registry), n = bp.cells.length, status = new Uint8Array(n), fails = new Map(), claims = new Map(), notes = new Map();
  const want = bp.palette, phases = bp.palette.map(w => w ? phaseOf(w, f) : 0);
  const skip = want.map(w => !w || isSecondHalf(w.name, w.props) || (w.name !== "air" && w.name !== "water" && !itemsOf(w, registry).length));
  const ours = new Set(), temp = new Set(temps.map(t => k3(...t))), foreign = new Map(), groups = Math.max(1, bp.groups?.length || 1);
  const cells = []; for (let i = 0; i < n; i++) if (bp.cells[i] && !skip[bp.cells[i]]) cells.push(i);
  const planned = i => { const l = bp.late.get(i); return l !== undefined && bp.cells[i] !== 1 ? l : phases[bp.cells[i]]; };
  // Rock where a chest, a torch or a plant goes is dug out with the rest of the space, not only when that comes up.
  const rock = new Set(), bare = new Set(), phase = i => rock.has(i) ? PHASE.clear : bare.has(i) ? PHASE.frame : planned(i);
  // bare: a field without its soil. The dirt goes in with the floor, so there is something to stand on, and gets tilled later.
  const group = i => bp.group ? bp.group[i] : 0;
  const pos = i => { const p = bp.xyz(i); return [p.x + origin.x, p.y + origin.y, p.z + origin.z]; };
  const cellAt = (x, y, z) => bp.inside(x - origin.x, y - origin.y, z - origin.z) ? bp.at(x - origin.x, y - origin.y, z - origin.z) : -1;
  const wantAt = (x, y, z) => { const i = cellAt(x, y, z); return i < 0 ? null : want[bp.cells[i]]; };
  let version = 0, surveyed = false, seen = 0, pending = 0;
  // Unfinished cells by part, phase and layer, in the order they get built.
  const todo = Array.from({ length: groups }, () => []), where = new Map();
  function bucket(i) {
    const g = group(i), p = phase(i), y = layered(p) ? Math.floor(i / (bp.sx * bp.sz)) : 0, k = (g * 16 + p) * 4096 + y;
    let b = where.get(k); if (!b) { b = { phase: p, y, set: new Set() }; where.set(k, b); todo[g].push(b); if (sorted) todo[g].sort(order); } return b.set;
  }
  let sorted = false; const order = (a, b) => a.phase - b.phase || a.y - b.y;
  for (const i of cells) { bucket(i).add(i); pending++; }
  for (const l of todo) l.sort(order); sorted = true;
  const setOf = i => { const p = phase(i); return where.get((group(i) * 16 + p) * 4096 + (layered(p) ? Math.floor(i / (bp.sx * bp.sz)) : 0)).set; };
  function mark(i, v) { const was = status[i] === TODO || status[i] === 0, is = v === TODO || v === 0; status[i] = v; version++; if (was !== is) { if (is) { setOf(i).add(i); pending++; } else { setOf(i).delete(i); pending--; } } }

  function dugFirst(i, d) {
    const is = !!d.natural && clear && !d.replaceable && d.boxes.length > 0 && d.name !== want[bp.cells[i]].name && want[bp.cells[i]].name !== "farmland" && want[bp.cells[i]].name !== "dirt_path" && planned(i) > PHASE.frame && planned(i) < PHASE.close;
    if (is === rock.has(i)) return;
    const open = setOf(i).delete(i); if (is) rock.add(i); else rock.delete(i); if (open) bucket(i).add(i); version++;
  }
  function soilFirst(i, d) {
    if (!/^(farmland|dirt_path)$/.test(want[bp.cells[i]].name)) return;
    const is = !/^(dirt|grass_block|coarse_dirt|dirt_path|farmland)$/.test(d.name); if (is === bare.has(i)) return;
    const open = setOf(i).delete(i); if (is) bare.add(i); else bare.delete(i); if (open) bucket(i).add(i); version++;
  }
  // Underground: a corner with solid blocks on every side is never seen and nothing can appear in it, so the rock there stays.
  const whole = d => !!d && !d.fluid && !GRAVITY.test(d.name) && d.boxes.length === 1 && d.boxes[0].join() === "0,0,0,1,1,1", hidden = new Set();
  // A slab with something solid on top of it counts as solid too: the gap of half a block is too low for anything.
  const there = (x, y, z, at) => { const w = wantAt(x, y, z); return w ? f.of(w.name, w.props) : at(x, y, z); };
  const shut = (x, y, z, at) => { if (/^(water|lava|farmland|dirt_path)$/.test(wantAt(x, y, z)?.name)) return true; const d = there(x, y, z, at); return whole(d) || (!!d && d.boxes.length === 1 && /_slab$/.test(d.name) && whole(there(x, y + (d.boxes[0][4] < 1 ? 1 : -1), z, at))); };
  const buried = ([x, y, z], at) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].every(([a, b, c]) => shut(x + a, y + b, z + c, at));
  function leaveRock(i, at) { const d = at(...pos(i)); if (phases[bp.cells[i]] !== PHASE.frame || !d?.natural || !whole(d)) return false; hidden.add(i); mark(i, DONE); return true; }
  // Compare one cell with the world. d: facts of the block there, or null when it isn't loaded.
  function look(i, d, at) {
    if (!d || skip[bp.cells[i]]) return status[i];
    const had = status[i], w = want[bp.cells[i]], p = pos(i);
    let s = matches(d, w) ? DONE : TODO;
    if (s === TODO && (w.name === "air" || w.props.flow) && temp.has(k3(...p))) s = DONE;                                       // a helper block: taken away at the end
    if (s === TODO && at && d.name === w.name && d.props.type === "single" && d.props.facing === w.props.facing) { const o = partnerOf(w, p); if (o && at(...o)?.name !== w.name) s = DONE; }  // half a double chest, waiting for the other half
    if (s === TODO && w.name === "air" && d.name === "lectern") s = DONE;         // put in front of a librarian since
    if (s === TODO && w.name === "air" && !clear) s = DONE;                       // asked to leave the ground alone
    if (s === TODO && d.natural && phases[bp.cells[i]] === PHASE.frame && w.name !== "air" && whole(d) && at && buried(p, at)) { s = DONE; hidden.add(i); }
    if (s === TODO && hidden.has(i) && d.natural) s = DONE;
    if (s === TODO && w.props.type === "bottom" && at && covered(i, at)) fine.add(i);           // also after a restart, when nobody remembers who doubled it
    if (s === TODO && fine.has(i) && d.name === w.name && d.props.type === "double") s = DONE;
    if (s === TODO && raised.has(i)) { if (d.name === w.name && d.props.type === "double") s = DONE; else raised.delete(i); }   // doubled to climb from, made single again near the end
    if (opened.has(i)) { if (s === DONE) opened.delete(i); else if (d.air || temp.has(k3(...p))) s = DONE; else opened.delete(i); }   // a way in through a wall: closed again near the end
    if (s === TODO && had === STUCK) s = STUCK;
    if (s === DONE) { fails.delete(i); foreign.delete(i); notes.delete(i); }
    if (!had) seen++;
    soilFirst(i, d);
    if (s === TODO) dugFirst(i, d); else rock.has(i) && dugFirst(i, { natural: false });
    if (s !== had) mark(i, s);
    return s;
  }
  async function survey(at, pause = () => new Promise(setImmediate)) {
    for (let k = 0; k < cells.length; k++) { const i = cells[k], p = pos(i); look(i, at(...p), at); if (k % 4000 === 3999) await pause(); }
    for (const t of [...temp]) { const p = t.split(",").map(Number), d = at(...p); if (d && (d.air || d.fluid || !FILLER.includes(d.name) && !/_slab$/.test(d.name))) dropTemp(...p); }
    surveyed = seen >= cells.length * 0.98; return surveyed;
  }
  // Slabs doubled to climb from. They wait until the rest is up, so that nobody is held up by them.
  // Under something that stands on it nobody can get at the slab any more, and nothing can appear there.
  const above = i => { const [x, y, z] = pos(i), up = wantAt(x, y + 1, z); return up && f.of(up.name, up.props)?.boxes.length ? up : null; };
  const covered = (i, at) => { const up = above(i), [x, y, z] = pos(i), d = up && at(x, y + 1, z); return !!d && matches(d, up); };
  // climbing: slabs a bot is doubling right now. As long as there is one the build isn't finished, or its slab would stay a whole block.
  // A wall somebody opened to get to work inside stays open until the rest is done, five minutes at most: something may need it to hang on. Closed at once it would only be opened again.
  const opened = new Map(), openUp = (x, y, z) => { const i = cellAt(x, y, z); if (i < 0 || !bp.cells[i] || want[bp.cells[i]].name === "air") return; opened.set(i, now() + 5 * 60000); if (status[i] === TODO) mark(i, DONE); version++; };
  const raised = new Set(), fine = new Set(), climbing = new Map();
  function raise(x, y, z) {   // -> call it once the slab is double, or surely won't be any more
    const i = cellAt(x, y, z); if (i < 0) return () => {};
    (above(i) ? fine : raised).add(i); climbing.set(i, (climbing.get(i) || 0) + 1); version++; let over = false;
    return () => { if (over) return; over = true; const n = climbing.get(i) - 1; if (n) climbing.set(i, n); else climbing.delete(i); version++; };
  }
  const lower = which => { let any = false; for (const i of [...raised]) if (!climbing.has(i) && which(i)) { raised.delete(i); if (status[i] === DONE) { mark(i, TODO); any = true; } }
    for (const i of [...opened.keys()]) if (which(i)) { opened.delete(i); if (status[i] === DONE) { mark(i, TODO); any = true; } } return any; };
  const addTemp = (x, y, z) => { ours.add(k3(x, y, z)); if (temp.has(k3(x, y, z))) return; temp.add(k3(x, y, z)); version++; const c = cellAt(x, y, z), w = c >= 0 && bp.cells[c] ? want[bp.cells[c]] : null; if (w && (w.name === "air" || w.props.flow) && status[c] === TODO) mark(c, DONE); onTemps([...temp].map(t => t.split(",").map(Number))); };
  function dropTemp(x, y, z) { if (temp.delete(k3(x, y, z))) { version++; onTemps([...temp].map(t => t.split(",").map(Number))); } }

  // What can be worked on now: for each part of the base its first unfinished phase, and in the
  // building phases only the lowest unfinished layer and two above it. Cells nobody could get to
  // just now are left out for a while, so they don't hold up the rest.
  let cache = { version: -1, list: [], until: 0, tidy: [], phases: [] }; const later = new Map(), front = new Map();
  const defer = (i, ms) => { later.set(i, now() + ms); version++; }, ahead = i => front.get(i) || 0;   // ahead: how much later than the rest a cell should come
  function frontier() {
    const t = now(); if (cache.version === version && t < cache.until) return cache.list;
    let until = Infinity; for (const [i, u] of later) if (u <= t || (status[i] !== TODO && status[i] !== 0)) later.delete(i); else until = Math.min(until, u);
    for (const [i, u] of [...opened]) if (u > t) until = Math.min(until, u); else { opened.delete(i); if (status[i] === DONE) mark(i, TODO); }
    scan(true); if ((raised.size || opened.size) && !cache.open && !temp.size && lower(() => true)) scan(true);
    if (cache.list.length || cache.tidy.length || !later.size) { cache.until = until; return cache.list; }
    later.clear(); scan(false); return cache.list;
  }
  function scan(skipLater) {
    front.clear(); const out = [], tempIn = helpers(), held = new Set(), short = new Set(), best = todo.map((list, g) => {
      for (const b of list) {
        if (!b.set.size) continue;
        // What nobody can get holds up its own room's last steps, but not the rest of the room or the base.
        if (absent.size && b.phase < PHASE.tidy && [...b.set].every(i => lacking(i) || (skipLater && later.has(i)))) { if ([...b.set].some(lacking)) short.add(g); else held.add(g); continue; }
        if (skipLater && later.size && b.phase < PHASE.tidy && [...b.set].every(i => later.has(i))) { held.add(g); continue; }
        if (b.phase >= PHASE.close && short.has(g)) return null;
        return b;
      }
      return null;
    });
    waiting = short;
    const open = best.some(b => b && b.phase < PHASE.last); let tidy = []; const near = new Set();
    let trunk = 0;   // the main tunnel doesn't count: it is one long line, with room for a few bots only
    for (const g of turn()) {
      const b = best[g]; if (!b) continue;
      if (rank && g && out.length - trunk >= enough) break;   // enough to do in the rooms that come first
      // Helper blocks inside a part go before it is closed; everything goes before the way in is shut.
      if (b.phase >= PHASE.close && held.has(g)) continue;
      if (b.phase === PHASE.close) { const inside = tempIn.filter(t => sealedAt(t)); if (inside.length) { tidy = tidy.concat(inside); continue; } if (lower(i => sealedAt(pos(i)))) return scan(skipLater); }
      if (b.phase === PHASE.last && (open || held.size || short.size || tempIn.length)) continue;
      let n = 0;   // two layers above the lowest, and more when only a few blocks are left in those, so that one block nobody gets to quickly doesn't hold up everybody
      for (const x of todo[g]) {
        if (x.phase !== b.phase || x.y < b.y || x.y > b.y + 6 || (x.y > b.y + 2 && n >= 40)) continue;
        n += x.set.size;
        const late = x.y - b.y + (g > 0 && best[0]?.phase <= PHASE.frame ? 1 : 0);
        for (const i of x.set) {
          // A helper block right beside something small, or beside a cell nobody could get to, may be what is in the way.
          if (tempIn.length && (b.phase >= PHASE.fluid || later.has(i))) { const [a, c, e] = pos(i); for (const t of tempIn) if (Math.abs(t[0] - a) + Math.abs(t[1] - c) + Math.abs(t[2] - e) === 1) near.add(t); }
          // What covers a hopper or a chest waits for it: with a helper block still in its place nobody would get to it any more.
          const u = i - bp.at(0, 1, 0); if (u >= 0 && status[u] === TODO && planned(u) === b.phase && f.of(want[bp.cells[u]]?.name, want[bp.cells[u]]?.props)?.interactive) continue;
          if (absent.size && lacking(i)) continue;
          if (!(skipLater && later.has(i))) { out.push(i); if (late) front.set(i, late); }
        }
      }
      if (!g) trunk = out.length;
    }
    if (!open && !held.size && tempIn.length) tidy = tempIn; else if (near.size && (!out.length || out.every(i => phase(i) >= PHASE.fluid))) tidy = [...new Set([...tidy, ...near])];
    // Scaffolding inside a finished room goes at once, so the room can be used.
    if (rank && open && tempIn.length) { const ready = roomsOf().filter(r => !left(r.g)); if (ready.length) tidy = [...new Set([...tidy, ...tempIn.filter(t => ready.some(r => within(r.box, t)))])]; }
    cache = { version, open: open || held.size > 0, list: out, tidy, phases: best.map(b => b ? b.phase : 99), until: Infinity };
  }
  // ---- Rooms: which come first, what nobody can get, and which are done
  let rank = null, absent = new Set(), waiting = new Set(); let enough = 64;
  const turn = () => rank ? [0, ...rank, ...Array.from({ length: groups }, (_, g) => g).filter(g => g && !rank.includes(g))] : Array.from({ length: groups }, (_, g) => g);
  const lacking = i => { const w = want[bp.cells[i]]; return w.name !== "air" && itemsOf(w, registry).some(([n]) => absent.has(n)); };
  const setOrder = (l, bots = 4) => { enough = Math.max(48, bots * 16); if (JSON.stringify(l) !== JSON.stringify(rank)) { rank = l; version++; } };
  const setAbsent = l => { const n = new Set(l); if (n.size !== absent.size || [...n].some(x => !absent.has(x))) { absent = n; version++; } };
  const left = g => todo[g].reduce((n, b) => n + b.set.size, 0), within = (b, [x, y, z]) => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2 && z >= b.z1 && z <= b.z2;
  let boxes = null;
  const roomsOf = () => boxes ||= (bp.areas || []).map((a, k) => ({ g: k + 1, name: a.name, type: a.kind, box: { x1: a.box.x1 + origin.x, x2: a.box.x2 + origin.x, y1: a.box.y1 + origin.y, y2: a.box.y2 + origin.y, z1: a.box.z1 + origin.z, z2: a.box.z2 + origin.z } })).filter(r => r.g < groups);
  // Every room with what is left of it. done: all of it stands and no scaffolding is left inside.
  function rooms() {
    const l = roomsOf().map(r => ({ ...r, left: new Map(), blocks: 0, done: surveyed && !left(r.g) && ![...temp].some(t => within(r.box, t.split(",").map(Number))), waiting: waiting.has(r.g) })), of = new Map(l.map(r => [r.g, r]));
    for (const i of cells) { const r = of.get(group(i)), w = want[bp.cells[i]]; if (!r || w.name === "air") continue; r.blocks++; if (status[i] === TODO || status[i] === 0) for (const [n, c] of itemsOf(w, registry)) r.left.set(n, (r.left.get(n) || 0) + c); }
    return l;
  }
  const helpers = () => [...temp].map(t => t.split(",").map(Number));
  const sealedAt = ([x, y, z], m = 0) => bp.sealed.some(b => { const a = x - origin.x, c = y - origin.y, e = z - origin.z; return a >= b.x1 - m && a <= b.x2 + m && c >= b.y1 - m && c <= b.y2 + m && e >= b.z1 - m && e <= b.z2 + m; });
  const tidy = () => { frontier(); return cache.tidy; };

  // Several bots: nobody else picks a cell somebody is working on.
  const claimed = (i, bot) => { const c = claims.get(i); return !!c && c.bot !== bot && c.until > now(); };
  const claim = (i, bot, ms = 15000) => claims.set(i, { bot, until: now() + ms });
  const release = bot => { for (const [i, c] of claims) if (c.bot === bot) claims.delete(i); };
  function failed(i, why) {
    const x = fails.get(i) || { n: 0 }; x.n++; x.why = why; x.until = now() + Math.min(120000, 4000 * x.n * x.n); fails.set(i, x);
    if (x.n >= 7) { mark(i, STUCK); notes.set(i, why); }
    return x.n;
  }
  const resting = i => (fails.get(i)?.until || 0) > now();
  // Something somebody built stands in the way: never broken, only reported.
  function blocked(i, d) { foreign.set(i, d.name); mark(i, STUCK); notes.set(i, `${d.name.replace(/_/g, " ")} is in the way`); }
  // A crop somebody may be growing, or the ground under it. Not what grew here from the plan itself.
  // Cane and cactus grow up from what was planted, pumpkins and melons beside their stem.
  const planted = (x, y, z, name) => {
    for (let b = 0; b <= 3; b++) if (wantAt(x, y - b, z)?.name === name) return true;
    return [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, c]) => (wantAt(x + a, y, z + c)?.name || "").replace("attached_", "").replace(/_stem$/, "") === name.replace("attached_", "").replace(/_stem$/, "") && /^(attached_)?(pumpkin|melon)/.test(name));
  };
  const cropAt = (at, x, y, z) => { const d = at(x, y, z); return d && CROP.test(d.name) && !ours.has(k3(x, y, z)) && !planted(x, y, z, d.name) ? d : null; };
  const guarded = (at, [x, y, z]) => crops ? null : cropAt(at, x, y, z) || cropAt(at, x, y + 1, z);
  // The world as one bot sees it: at(x, y, z) -> facts of the block, null where nothing is loaded.
  const viewOf = bot => { const v = new Vec3(0, 0, 0); let cx, cz, col = null, when = 0; return (x, y, z) => {
    const a = x >> 4, b = z >> 4, t = now(); if (a !== cx || b !== cz || t !== when || !col) { cx = a; cz = b; when = t; col = bot.world?.getColumn?.(a, b) || null; }
    if (!col) return null; v.x = x & 15; v.y = y; v.z = z & 15; return f.describe(col.getBlockStateId(v) || 0); }; };
  const retry = () => { let c = 0; for (const i of cells) if (status[i] === STUCK) { mark(i, TODO); c++; } fails.clear(); foreign.clear(); notes.clear(); version++; return c; };

  // Items for everything still to do, the soonest first: [{ item, count, phase }].
  let asked = { at: 0, version: -1, list: [] };
  function needs() {
    if (asked.version === version || now() - asked.at < 2000) return asked.list;
    const sum = new Map(), seat = new Map(rank ? rank.map((g, k) => [g, k + 1]) : []);   // what the room that comes first needs is fetched first
    for (const i of cells) if (status[i] === TODO || status[i] === 0) { const p = planned(i), w = want[bp.cells[i]]; if (w.name === "air") continue; for (const [item, c] of itemsOf(w, registry)) { const g = group(i), r = seat.get(g) ?? 0, k = `${r}:${p}:${item}`, e = sum.get(k); if (e) e.count += c; else sum.set(k, { item, count: c, phase: p, group: g, turn: r }); } }
    asked = { at: now(), version, list: [...sum.values()].sort((a, b) => a.turn - b.turn || a.phase - b.phase || b.count - a.count) }; return asked.list;
  }
  function progress() {
    let done = 0, stuck = 0, total = 0, left = 0;
    for (const i of cells) { if (want[bp.cells[i]].name === "air") { if (status[i] === TODO) left++; else if (status[i] === STUCK) stuck++; continue; } total++; if (status[i] === DONE) done++; else if (status[i] === STUCK) stuck++; }
        return { total, done, stuck, toClear: left, helpers: temp.size, percent: total ? Math.floor(done / total * 1000) / 10 : 0, phase: phaseName(), surveyed,
      problems: Object.entries([...notes.values()].reduce((o, x) => { o[x] = (o[x] || 0) + 1; return o; }, {})).map(([why, count]) => ({ why, count })).sort((a, b) => b.count - a.count).slice(0, 8) };
  }
  const phaseName = () => { frontier(); const p = Math.min(99, ...cache.phases); return p === 99 ? (temp.size ? NAMES[7] : "finished") : NAMES[p]; };
  const finished = () => surveyed && !frontier().length && !waiting.size && !tidy().length && !pending && !climbing.size;
  return { id, name, bp, origin, raise, openUp, fine, hidden, leaveRock, sealedAt, facts: f, registry, status, cells, clear, look, survey, frontier, tidy, claimed, defer, ahead, claim, release, failed, resting, blocked, guarded, cropAt, retry, needs, rooms, setOrder, setAbsent, waits: () => waiting.size > 0, progress, phaseName, finished, viewOf, pos, cellAt, wantAt, want: i => want[bp.cells[i]], phase, group,
    ours: { add: (x, y, z) => ours.add(k3(x, y, z)), has: (x, y, z) => ours.has(k3(x, y, z)) || temp.has(k3(x, y, z)) }, addTemp, dropTemp, isTemp: (x, y, z) => temp.has(k3(x, y, z)), tempCount: () => temp.size, tempList: () => helpers(), sealedAt, seen: () => surveyed, left: () => pending,
    box: { x1: origin.x, y1: origin.y, z1: origin.z, x2: origin.x + bp.sx - 1, y2: origin.y + bp.sy - 1, z2: origin.z + bp.sz - 1 } };
}
module.exports = { createProject, phaseOf, PHASE, NAMES, FILLER };
