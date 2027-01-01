// One build in the world, shared by all bots working on it: which cells are still to do, in which
// order, who is on what, and which blocks were only put there to stand on.
const { Vec3 } = require("vec3");
const { facts, GRAVITY, PLANT, FLUID, CROP, DIRS } = require("./blocks");
const { partnerOf } = require("./place");
const { matches, isSecondHalf, itemsOf, slope } = require("./blueprint");
const loader = require("./loader"), { STARTS } = require("./starts"), { blocksXp } = require("./spots"), colors = require("./colors");

const PHASE = { clear: 0, frame: 1, parts: 2, fittings: 3, fluid: 4, soil: 5, plant: 6, tidy: 7, close: 8, last: 9 };
const NAMES = ["clearing the space", "walls, floors and roofs", "furniture and machines", "lights and small parts", "water", "farmland", "planting", "taking helper blocks away", "closing it off", "the way in"];
const FILLER = ["cobblestone", "cobbled_deepslate", "dirt", "netherrack", "stone", "deepslate", "tuff", "andesite", "diorite", "granite", "blackstone", "end_stone"];
const HOLDS = /chest|barrel|shulker|hopper|furnace|crafting|anvil|_bed$|scaffolding|sign$|door$/;   // of these somebody may have use, also when a bot put it there
const TODO = 2, DONE = 1, STUCK = 3;
const AGAIN = 3;      // rounds of tries for a leftover block that keeps a grinder from working
const FEW = 6;        // this many blocks missing in the walls of a room: they come before other rooms
const FIRST = -15;   // how much earlier than the rest a cell comes that keeps a chest shut (ahead)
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
const EDGE = 6;   // blocks around a build that are looked at too
// A build that got larger: what stood there was noted column by column, only as far as the build reached. Columns that
// reach further now are noted anew, so that nobody's blocks there are taken for the bots' own.
function regrown(before, was, box) {
  const part = (b, k) => { const [x, z] = k.split(",").map(n => n * 16); return [Math.max(b.x1 - EDGE, x), Math.min(b.x2 + EDGE, x + 15), Math.max(b.z1 - EDGE, z), Math.min(b.z2 + EDGE, z + 15), b.y1, b.y2].join(); };
  return { ...before, cols: before.cols.filter(k => part(was, k) === part(box, k)) };
}
function createProject({ id, name, bp, origin, clear = true, crops = true, temps = [], registry, onTemps = () => {}, before = null, onBefore = () => {}, end = false, now = Date.now }) {
  const f = facts(registry), n = bp.cells.length, status = new Uint8Array(n), fails = new Map(), claims = new Map(), notes = new Map();
  const want = bp.palette, phases = bp.palette.map(w => w ? phaseOf(w, f) : 0);
  const skip = want.map(w => !w || isSecondHalf(w.name, w.props) || (w.name !== "air" && w.name !== "water" && !itemsOf(w, registry).length));
  const ours = new Set(), temp = new Set(temps.map(t => k3(...t))), foreign = new Map(), groups = Math.max(1, bp.groups?.length || 1);
  const cells = []; for (let i = 0; i < n; i++) if (bp.cells[i] && !skip[bp.cells[i]]) cells.push(i);
  // A design that is built layer by layer: one phase, and in each layer blocks first, then what sits on them or
  // hangs from them, then water. A thing under a ceiling goes with the layer it hangs from.
  const step = bp.layers ? 3 : 1, part = want.map(w => { if (!w) return 0; const d = f.of(w.name, w.props); return FLUID.has(w.name) || w.props.waterlogged === "true" ? 2 : !d?.boxes.length || /_button$|^lever$/.test(w.name) ? 1 : 0; }), hangs = want.map(w => !!w && (w.props.hanging === "true" || w.props.face === "ceiling" || w.props.attachment === "ceiling"));
  const level = i => { const y = Math.floor(i / (bp.sx * bp.sz)), c = bp.cells[i]; return bp.layers ? (y + (hangs[c] ? 1 : 0)) * 3 + (hangs[c] ? 1 : part[c]) : bp.floors && !group(i) ? 100 * outward(y) + y : y; };
  // A base on several floors is built from the storage room's floor outward: there the bots stand, and the stairs lead on from it.
  // Only the tunnels and stairs: a room's own top may be as high as the next floor already, and its layers belong together.
  const base = bp.middle ? bp.middle.y - 2 : 0, outward = y => { const f = Math.min(bp.floors - 1, Math.floor(Math.max(0, y - 1) / 3)), h = Math.floor(base / 3); return f === h ? 0 : f > h ? (f - h) * 2 - 1 : (h - f) * 2; };
  if (bp.layers) want.forEach((w, c) => { if (w && phases[c] !== PHASE.clear) phases[c] = PHASE.frame; });
  // A rail only comes out as a slope when there is one at the upper end while it is put down, so what belongs there waits.
  const slopes = new Map(), topOf = i => { const s = slope(want[bp.cells[i]]); if (!s) return null; const p = bp.xyz(i); return [p.x + DIRS[s][0], p.y + 1, p.z + DIRS[s][2]]; };
  for (const i of cells) { const t = topOf(i); if (t && bp.inside(...t) && !bp.after.get(i)?.includes(bp.at(...t))) slopes.set(bp.at(...t), i); }
  const waitsFor = i => !!bp.after.get(i)?.some(j => (status[j] === TODO || status[j] === 0) && !(twoSteps(j) && !bare.has(j) && status[j]));   // something has to stand first
  // The rails of a cart's track turn by themselves to what lies beside them. One that joined the wrong neighbour is taken up and laid again.
  const track = new Map(), relaid = new Map(); for (const c of bp.carts || []) { const l = c.rails.map(p => bp.at(...p)); l.forEach((i, k) => track.set(i, [l[k - 1], l[k + 1]].filter(j => j !== undefined))); }
  const bent = (i, d, at) => {
    const joined = track.get(i).every(j => /rail$/.test(at(...pos(j))?.name)), wants = want[bp.cells[i]].props.shape; if (!joined || !wants || d.props.shape === wants) return false;
    const n = relaid.get(i) || { n: 0, at: 0 }; if (Date.now() - n.at > 3000) { n.n++; n.at = Date.now(); relaid.set(i, n); } return n.n < 6;
  };
  const planned = i => { const l = bp.late.get(i); return l !== undefined && bp.cells[i] !== 1 ? l : phases[bp.cells[i]]; };
  // Rock where a chest, a torch or a plant goes is dug out with the rest of the space, not only when that comes up.
  const rock = new Set(), bare = new Set(), phase = i => rock.has(i) ? PHASE.clear : bare.has(i) ? PHASE.frame : planned(i);
  // Soil that gets tilled, and a slab that gets its water later on: the block itself is part of the floor.
  const twoSteps = i => { const w = want[bp.cells[i]]; return /^(farmland|dirt_path)$/.test(w.name) || w.props.waterlogged === "true" && bp.late.get(i) === PHASE.fluid; };
  // bare: a field without its soil. The dirt goes in with the floor, so there is something to stand on, and gets tilled later.
  const group = i => bp.group ? bp.group[i] : 0;
  // A loading room added to a grinder that stands is one piece of work too, for one bot, from inside (loader.js, shaft.js).
  const LOADING = 63 * 64, loading = loader.inside(bp), loadingLeft = k => loading[k].cells.filter(c => { const i = bp.at(...c.p); return !skip[bp.cells[i]] && status[i] !== DONE && status[i] !== STUCK; });
  // A piece of work for one bot: a small room, or a square of about 16 blocks of a big one.
  let zones = null; function zone(i) {
    if (!zones) {
      const b = Array.from({ length: groups }, () => [Infinity, Infinity, -Infinity, -Infinity]); zones = new Int32Array(bp.cells.length);
      for (const c of cells) { const p = bp.xyz(c), q = b[group(c)]; if (p.x < q[0]) q[0] = p.x; if (p.z < q[1]) q[1] = p.z; if (p.x > q[2]) q[2] = p.x; if (p.z > q[3]) q[3] = p.z; }
      const n = b.map(q => [q[2] - q[0] + 1, q[3] - q[1] + 1].map(l => Math.max(1, Math.min(60, Math.round(l / 16)))));
      for (const c of cells) { const p = bp.xyz(c), g = group(c), q = b[g]; zones[c] = (g * 64 + Math.floor((p.x - q[0]) * n[g][0] / (q[2] - q[0] + 1))) * 64 + Math.floor((p.z - q[1]) * n[g][1] / (q[3] - q[1] + 1)); }
      loading.forEach((l, k) => { for (const c of l.cells) zones[bp.at(...c.p)] = LOADING + k; });
    }
    return zones[i];
  }
  const pos = i => { const p = bp.xyz(i); return [p.x + origin.x, p.y + origin.y, p.z + origin.z]; };
  const cellAt = (x, y, z) => bp.inside(x - origin.x, y - origin.y, z - origin.z) ? bp.at(x - origin.x, y - origin.y, z - origin.z) : -1;
  const wantAt = (x, y, z) => { const i = cellAt(x, y, z); return i < 0 ? null : want[bp.cells[i]]; };
  let version = 0, surveyed = false, seen = 0, pending = 0;
  // Unfinished cells by part, phase and layer, in the order they get built.
  const todo = Array.from({ length: groups }, () => []), where = new Map();
  function bucket(i) {
    const g = group(i), p = phase(i), y = layered(p) ? level(i) : 0, k = (g * 16 + p) * 4096 + y;
    let b = where.get(k); if (!b) { b = { phase: p, y, set: new Set() }; where.set(k, b); todo[g].push(b); if (sorted) todo[g].sort(order); } return b.set;
  }
  let sorted = false; const order = (a, b) => a.phase - b.phase || a.y - b.y;
  for (const i of cells) { bucket(i).add(i); pending++; }
  for (const l of todo) l.sort(order); sorted = true;
  const setOf = i => { const p = phase(i); return where.get((group(i) * 16 + p) * 4096 + (layered(p) ? level(i) : 0)).set; };
  function mark(i, v) { const was = status[i] === TODO || status[i] === 0, is = v === TODO || v === 0; status[i] = v; version++; if (was !== is) { if (is) { setOf(i).add(i); pending++; } else { setOf(i).delete(i); pending--; } } }

  function dugFirst(i, d) {
    const is = !!d.natural && clear && !d.replaceable && d.boxes.length > 0 && d.name !== want[bp.cells[i]].name && want[bp.cells[i]].name !== "farmland" && want[bp.cells[i]].name !== "dirt_path" && planned(i) > PHASE.frame && planned(i) < PHASE.close;
    if (is === rock.has(i)) return;
    const open = setOf(i).delete(i); if (is) rock.add(i); else rock.delete(i); if (open) bucket(i).add(i); version++;
  }
  function soilFirst(i, d) {
    if (!twoSteps(i)) return; const w = want[bp.cells[i]];
    const is = w.props.waterlogged ? d.name !== w.name : !/^(dirt|grass_block|coarse_dirt|dirt_path|farmland)$/.test(d.name); if (is === bare.has(i)) return;
    const open = setOf(i).delete(i); if (is) bare.add(i); else bare.delete(i); if (open) bucket(i).add(i); version++;
  }
  // Underground: a corner with solid blocks on every side is never seen and nothing can appear in it, so the rock there stays.
  const whole = d => !!d && !d.fluid && !GRAVITY.test(d.name) && d.boxes.length === 1 && d.boxes[0].join() === "0,0,0,1,1,1", hidden = new Set();
  // A slab with something solid on top of it counts as solid too: the gap of half a block is too low for anything.
  const there = (x, y, z, at) => { const w = wantAt(x, y, z); return w ? f.of(w.name, w.props) : at(x, y, z); };
  const shut = (x, y, z, at) => { if (/^(water|lava|farmland|dirt_path)$/.test(wantAt(x, y, z)?.name)) return true; const d = there(x, y, z, at); return whole(d) || (!!d && d.boxes.length === 1 && /_slab$/.test(d.name) && whole(there(x, y + (d.boxes[0][4] < 1 ? 1 : -1), z, at))); };
  const buried = ([x, y, z], at) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].every(([a, b, c]) => shut(x + a, y + b, z + c, at));
  function leaveRock(i, at) { const d = at(...pos(i)); if (phases[bp.cells[i]] !== PHASE.frame || !d?.natural || !whole(d)) return false; hidden.add(i); mark(i, DONE); return true; }
  // Places something else at the base uses now (setLent): the rails the villagers ride on, and the floor under them. The bots of the build leave them as they are.
  const lent = new Set(), lentAt = new Set(), setLent = l => { lent.clear(); lentAt.clear(); for (const p of l) { lentAt.add(k3(...p)); const i = cellAt(...p); if (i < 0 || skip[bp.cells[i]] || !bp.cells[i]) continue; lent.add(i); dropTemp(...p); if (!status[i]) seen++; if (status[i] !== DONE) mark(i, DONE); } version++; };
  const gone = (i, d) => !!d.air && want[bp.cells[i]].name !== "air";   // a hole where rails were being laid when their bot had to stop
  let lived = []; const given = new Set();   // lived: their boxes. given: rooms handed to their villagers (setGiven)
  // Compare one cell with the world. d: facts of the block there, or null when it isn't loaded.
  function look(i, d, at) {
    if (given.size && given.has(group(i)) && phases[bp.cells[i]] !== PHASE.frame && !skip[bp.cells[i]]) { if (!status[i]) seen++; if (status[i] !== DONE) mark(i, DONE); return DONE; }
    if (!d || skip[bp.cells[i]]) return status[i];
    if (lent.has(i) && !gone(i, d)) { if (!status[i]) seen++; if (status[i] !== DONE) mark(i, DONE); return DONE; }
    const had = status[i], w = want[bp.cells[i]], p = pos(i);
    let s = matches(d, w) || bp.either?.get(i) === d.name ? DONE : TODO; if (s === DONE && at && track.has(i) && bent(i, d, at)) s = TODO;
    if (s === TODO && w.name === "air" && behind.size && behind.has(k3(...p))) { if (d.air) behind.delete(k3(...p)); else s = DONE; }
    if (s === TODO && w.name === "air" && FILLER.includes(d.name) && !temp.has(k3(...p)) && (step > 1 && ours.has(k3(...p)) || at && ownStray(p, at))) addTemp(...p);   // one that got lost from the list: digging it now would hold up every layer above
    if (s === TODO && (w.name === "air" || w.props.flow) && temp.has(k3(...p))) s = DONE;                                       // a helper block: taken away at the end
    if (s === TODO && at && d.name === w.name && d.props.type === "single" && d.props.facing === w.props.facing) { const o = partnerOf(w, p); if (o && at(...o)?.name !== w.name) s = DONE; }  // half a double chest, waiting for the other half
    if (s === TODO && w.name === "air" && d.name === "lectern") s = DONE;         // put in front of a librarian since
    if (s === TODO && w.name === "air" && /^(pumpkin|melon|sugar_cane|cactus|bamboo)$/.test(d.name) && planted(...p, d.name)) s = DONE;   // the farm works already: cane that had grown counted as space to clear, and bots opened walls of the closed farm for it, over and over
    if (s === TODO && w.name === "air" && !clear) s = DONE;                       // asked to leave the ground alone
    if (s === TODO && d.natural && phases[bp.cells[i]] === PHASE.frame && w.name !== "air" && whole(d) && at && buried(p, at)) { s = DONE; hidden.add(i); }
    if (s === TODO && hidden.has(i) && d.natural) s = DONE;
    if (s === TODO && w.props.type === "bottom" && at && !onChest(i) && covered(i, at)) fine.add(i);           // also after a restart, when nobody remembers who doubled it
    if (s === TODO && fine.has(i) && d.name === w.name && d.props.type === "double") s = DONE;
    if (s === TODO && raised.has(i)) { if (d.name === w.name && d.props.type === "double") s = DONE; else raised.delete(i); }   // doubled to climb from, made single again near the end
    if (opened.has(i)) { if (s === DONE) opened.delete(i); else if (d.air || temp.has(k3(...p))) s = DONE; else opened.delete(i); }   // a way in through a wall: closed again near the end
    if (s === TODO && w.name === "air" && soaked(i, d)) s = DONE;
    if (fallow.has(i)) { if (s === DONE || !d.air) fallow.delete(i); else if (now() < fallow.get(i)) s = DONE; else fallow.delete(i); }
    else if (s === TODO && had === DONE && d.air && phases[bp.cells[i]] === PHASE.plant && cropRoom(i)) { fallow.set(i, now() + FALLOW); s = DONE; version++; }
    if (s === TODO && had === STUCK) s = STUCK;
    if (lidOf(i)) { if (s === TODO && whole(d)) shutBy.add(i); else shutBy.delete(i); }
    if (s === DONE) { fails.delete(i); foreign.delete(i); notes.delete(i); }
    if (!had) seen++;
    soilFirst(i, d);
    if (s === TODO) dugFirst(i, d); else rock.has(i) && dugFirst(i, { natural: false });
    if (s !== had) { mark(i, s); if (s === DONE && at && track.has(i)) for (const j of track.get(i)) if (status[j] === DONE) look(j, at(...pos(j)), at); }
    return s;
  }
  async function survey(at, pause = () => new Promise(setImmediate)) {
    for (let k = 0; k < cells.length; k++) { const i = cells[k], p = pos(i); look(i, at(...p), at); if (k % 4000 === 3999) await pause(); }
    for (const t of [...temp]) { const p = t.split(",").map(Number), d = at(...p); if (d && (d.air || d.fluid || !FILLER.includes(d.name) && !/_slab$|^rail$|^scaffolding$/.test(d.name))) dropTemp(...p); }
    surveyed = seen >= cells.length * 0.98; return surveyed;
  }
  // Slabs doubled to climb from. They wait until the rest is up, so that nobody is held up by them.
  // Under something that stands on it nobody can get at the slab any more, and nothing can appear there.
  const above = i => { const [x, y, z] = pos(i), up = wantAt(x, y + 1, z); return up && f.of(up.name, up.props)?.boxes.length ? up : null; };
  // What has to go off a chest that stands: until then it can't be opened, and the storage room's other chests wait for that too. So it comes before everything else, in whatever room.
  let lidSet = null; const shutBy = new Set(), lidOf = i => (lidSet ||= new Set(cells.filter(i => { const w = want[bp.cells[i]]; return w.name !== "air" && !whole(f.of(w.name, w.props)) && onChest(i); }))).has(i), chestUp = i => status[i - bp.at(0, 1, 0)] === DONE;
  const onChest = i => { const [x, y, z] = pos(i); return /^(trapped_)?chest$/.test(wantAt(x, y - 1, z)?.name); };   // a chest doesn't open under a doubled one
  const covered = (i, at) => { const up = above(i), [x, y, z] = pos(i), d = up && at(x, y + 1, z); return !!d && matches(d, up); };
  // climbing: slabs a bot is doubling right now. As long as there is one the build isn't finished, or its slab would stay a whole block.
  // A wall somebody opened to get to work inside stays open until the rest is done, five minutes at most: something may need it to hang on. Closed at once it would only be opened again.
  // fallow: harvested just now. Whoever harvests sows it again; counted as planting to do, a farm at work kept a build open for good.
  const FALLOW = 10 * 60000, fallow = new Map();
  const opened = new Map(), openUp = (x, y, z) => { const i = cellAt(x, y, z); if (i < 0 || !bp.cells[i] || want[bp.cells[i]].name === "air") return; opened.set(i, now() + 5 * 60000); if (status[i] === TODO) mark(i, DONE); version++; };
  const raised = new Set(), fine = new Set(), climbing = new Map(), lids = new Map(), LID_MS = 15000;   // lids: those over a chest, and until when they may stay
  function raise(x, y, z) {   // -> call it once the slab is double, or surely won't be any more
    const i = cellAt(x, y, z); if (i < 0) return () => {};
    (above(i) && !onChest(i) ? fine : raised).add(i); climbing.set(i, (climbing.get(i) || 0) + 1); version++; let over = false;
    return () => { if (over) return; over = true; const n = climbing.get(i) - 1; if (n) climbing.set(i, n); else climbing.delete(i); if (lidOf(i)) lids.set(i, now() + LID_MS); version++; };
  }
  const doubled = () => [...raised].filter(i => !climbing.has(i) && status[i] === DONE), single = i => { raised.delete(i); mark(i, TODO); };
  const lower = which => { let any = false; for (const i of [...raised]) if (!climbing.has(i) && which(i)) { raised.delete(i); if (status[i] === DONE) { mark(i, TODO); any = true; } }
    for (const i of [...opened.keys()]) if (which(i)) { opened.delete(i); if (status[i] === DONE) { mark(i, TODO); any = true; } } return any; };
  // behind: helper blocks the bots gave up on. The page says where they are, and they are no work any more until somebody has them tried again.
  // One in the shaft of a grinder or on the way to its stand keeps the room from working, so it takes AGAIN rounds before that one stays.
  const behind = new Set(), rounds = new Map(), leave = (x, y, z) => { if (again(x, y, z)) return false; behind.add(k3(x, y, z)); dropTemp(x, y, z); return true; };
  let xp = null; const vital = (x, y, z) => (xp ||= roomsOf().flatMap(r => { const d = bp.doors?.[r.g - 1]; return d && /^(endgrinder|mobtower)$/.test(r.type) ? [{ ...r, door: { x: d.x + origin.x, y: d.y + origin.y, z: d.z + origin.z } }] : []; })).some(r => blocksXp(r, [[x, y, z]]));
  const again = (x, y, z) => { const k = k3(x, y, z), n = rounds.get(k) || 0; if (n >= AGAIN || !vital(x, y, z)) return false; rounds.set(k, n + 1); return true; };
  const addTemp = (x, y, z) => { ours.add(k3(x, y, z)); behind.delete(k3(x, y, z)); if (temp.has(k3(x, y, z))) return; temp.add(k3(x, y, z)); version++; const c = cellAt(x, y, z), w = c >= 0 && bp.cells[c] ? want[bp.cells[c]] : null; if (w && (w.name === "air" || w.props.flow) && status[c] === TODO) mark(c, DONE); onTemps([...temp].map(t => t.split(",").map(Number))); };
  // ---- Blocks on no list: left by a bot that died, by a restart, or by a version from before the list could be trusted.
  // before: what stood around the build when the bots began, noted column by column (16 x 16) before the first block goes
  // into it: { cols, had }. Null for a build from before that was noted: then nobody can tell whose such blocks are, and
  // they are only reported (doubtful) until the user says so.
  const vol = { x1: origin.x - EDGE, x2: origin.x + bp.sx - 1 + EDGE, y1: origin.y - EDGE, y2: origin.y + bp.sy - 1 + EDGE, z1: origin.z - EDGE, z2: origin.z + bp.sz - 1 + EDGE };
  // over: the build was finished once. From then on others put blocks there too, a path for the villagers or something of their own, so all is
  // noted anew (cols starts empty): what stands there loose without being on a list is asked about, not taken.
  const near = ([x, y, z]) => x >= vol.x1 && x <= vol.x2 && y >= vol.y1 && y <= vol.y2 && z >= vol.z1 && z <= vol.z2;
  const cols = before && new Set(before.cols), stood = before && new Set(before.had.filter(q => near(q.split(",").map(Number)))), doubtful = new Map(), col = (x, z) => `${x >> 4},${z >> 4}`;
  let over = !!before?.over; const close = () => { if (!cols) return; over = true; cols.clear(); saveBefore(); };
  const saveBefore = () => onBefore({ cols: [...cols], had: [...stood], ...(over ? { over } : {}) });
  // The spot in front of a villager's cell, under its trapdoor: a job block goes there, or a plain block while the villager waits. Whoever looks
  // after the villagers changes it all the time (Librarian reroll), so what stands there is never one of the blocks left over.
  const jobSpots = new Set(); for (const a of bp.areas || []) if (/^(trading|librarians)$/.test(a.kind) && a.box) for (let x = a.box.x1; x <= a.box.x2; x++) for (let z = a.box.z1; z <= a.box.z2; z++) for (let y = Math.max(1, a.box.y1); y <= a.box.y2; y++) if (bp.inside(x, y, z) && /_trapdoor$/.test(bp.get(x, y, z)?.name)) jobSpots.add(k3(x + origin.x, y - 1 + origin.y, z + origin.z));
  const loose = (x, y, z, d) => !!d && FILLER.includes(d.name) && !(end ? d.name === "end_stone" : d.natural) && !wantAt(x, y, z) && !jobSpots.has(k3(x, y, z)) && !lentAt.has(k3(x, y, z)) && !lived.some(b => within(b, [x, y, z]));   // in a hall with villagers somebody may put stones in front of them
  function* column(k) { const [a, b] = k.split(",").map(Number); for (let x = Math.max(vol.x1, a * 16); x <= Math.min(vol.x2, a * 16 + 15); x++) for (let z = Math.max(vol.z1, b * 16); z <= Math.min(vol.z2, b * 16 + 15); z++) for (let y = vol.y1; y <= vol.y2; y++) yield [x, y, z]; }
  function note(at, x, z) {   // before a block goes in there
    if (!cols || cols.has(col(x, z))) return; const k = col(x, z), l = [];
    for (const [a, b, c] of column(k)) { const d = at(a, b, c); if (!d) return; if ((loose(a, b, c, d) || FILLER.includes(d.name) && !(end ? d.name === "end_stone" : d.natural) && wantAt(a, b, c)) && !ours.has(k3(a, b, c)) && !temp.has(k3(a, b, c))) l.push(k3(a, b, c)); }
    cols.add(k); for (const q of l) stood.add(q); saveBefore();
  }
  // Looks for them everywhere it can see: the bots' own go on the list of helper blocks. -> how many did
  async function strays(at, pause = () => new Promise(setImmediate)) {
    let n = 0; for (let a = vol.x1 >> 4; a <= vol.x2 >> 4; a++) for (let b = vol.z1 >> 4; b <= vol.z2 >> 4; b++) {
      const k = `${a},${b}`; for (const [x, y, z] of column(k)) { const d = at(x, y, z), q = k3(x, y, z); if (!d) continue; const own = ours.has(q) && !d.air && !d.fluid && !d.empty && !HOLDS.test(d.name) && !wantAt(x, y, z) && !lived.some(b => within(b, [x, y, z])); if (!own && !loose(x, y, z, d) || temp.has(q) || behind.has(q)) { doubtful.delete(q); continue; }
        if (ours.has(q) || cols?.has(k) && !stood.has(q)) { doubtful.delete(q); addTemp(x, y, z); n++; } else if ((!cols || over && !cols.has(k)) && !kept.has(q)) doubtful.set(q, d.name); }
      await pause();
    }
    return n;
  }
  // Put there by somebody else while the bots build: none of them was anywhere near.
  // Only around the build: what trips far away and in other worlds saw put down went on that list as well, 6,945 of 6,956.
  const others = (x, y, z) => { if (cols && near([x, y, z]) && !ours.has(k3(x, y, z)) && !stood.has(k3(x, y, z))) { stood.add(k3(x, y, z)); saveBefore(); } };
  // Everything in and around the build that the plan doesn't have: [{ at, name, whose }]. whose: "bots", "others" (stood there before, or put
  // there by somebody else) or "unknown". Of what grows in the world only small pieces that hang by themselves, as those may be a bot's.
  // done: how much of it could be seen.
  const GREW = /^(pumpkin|melon|sugar_cane|cactus|bamboo|kelp|vine|.*_vines|chorus_.*|snow|short_grass|tall_grass|fern)$/;
  async function extras(at, pause = () => new Promise(setImmediate)) {
    const out = [], wild = new Map(); let unseen = 0;
    for (let a = vol.x1 >> 4; a <= vol.x2 >> 4; a++) for (let b = vol.z1 >> 4; b <= vol.z2 >> 4; b++) {
      const k = `${a},${b}`; for (const [x, y, z] of column(k)) {
        const d = at(x, y, z); if (!d) { unseen++; continue; } if (d.air || d.fluid) continue; const w = wantAt(x, y, z), q = k3(x, y, z); if (w && w.name !== "air" || lentAt.has(q) || jobSpots.has(q) && !temp.has(q) && !behind.has(q)) continue;
        if (GREW.test(d.name) && (d.name !== "pumpkin" && d.name !== "melon" || planted(x, y, z, d.name))) continue; const name = d.name;
        if (temp.has(q) || behind.has(q) || ours.has(q)) out.push({ at: [x, y, z], name, whose: "bots" }); else if (d.natural) { if (!d.empty) wild.set(q, name); }
        else out.push({ at: [x, y, z], name, whose: stood?.has(q) ? "others" : loose(x, y, z, d) && cols?.has(k) ? "bots" : "unknown" });
      }
      await pause();
    }
    for (const q0 of [...wild.keys()]) {
      if (!wild.has(q0)) continue; const l = [q0], seen_ = new Set(l); let rim = false;
      for (const q of l) { const [x, y, z] = q.split(",").map(Number); if (x === vol.x1 || x === vol.x2 || y === vol.y1 || z === vol.z1 || z === vol.z2) rim = true; for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const e = k3(x + a, y + b, z + c); if (wild.has(e) && !seen_.has(e)) { seen_.add(e); l.push(e); } } }
      if (!rim && l.length <= 16) for (const q of l) out.push({ at: q.split(",").map(Number), name: wild.get(q), whose: stood?.has(q) ? "others" : "unknown" }); for (const q of l) wild.delete(q);
    }
    return { list: out, unseen };
  }
  const kept = new Set();   // the user said to leave these
  function settle(take) { const l = [...doubtful.keys()]; doubtful.clear(); for (const q of l) take ? addTemp(...q.split(",").map(Number)) : kept.add(q); return l.length; }
  // Helper blocks with nothing left to build anywhere near go right away: each is a spot for mobs until then.
  let spare_ = { at: -1e9, set: new Set() };
  // has(item): does anybody have it? A spot that waits for something nobody has isn't built on soon, so nothing waits there for it.
  function spare(has = () => true) {
    const t = now(); if (t - spare_.at < 4000) return spare_.set; const busy = new Set(), set = new Set(), R = 10, soon = new Map(), can = i => { const c = bp.cells[i]; if (!soon.has(c)) soon.set(c, itemsOf(want[c], registry).every(([n]) => has(n))); return soon.get(c); };
    for (const [g, l] of todo.entries()) if (!aside.has(g)) for (const b of l) if (b.phase < PHASE.last) for (const i of b.set) { if (absent.size && lacking(i) || !can(i)) continue; const [x, , z] = pos(i); busy.add(`${x >> 2},${z >> 2}`); }
    const cols_ = new Map(), clearOf = (x, z) => { const k = `${x >> 2},${z >> 2}`; if (!cols_.has(k)) { let ok = true; const n = Math.ceil(R / 4); for (let a = -n; ok && a <= n; a++) for (let b = -n; b <= n; b++) if (busy.has(`${(x >> 2) + a},${(z >> 2) + b}`)) { ok = false; break; } cols_.set(k, ok); } return cols_.get(k); };
    for (const q of temp) { const [x, , z] = q.split(",").map(Number); if (clearOf(x, z)) set.add(q); } spare_ = { at: t, set }; return set;
  }
  function dropTemp(x, y, z) { if (temp.delete(k3(x, y, z))) { version++; onTemps([...temp].map(t => t.split(",").map(Number))); } }

  // Is a helper block just what the plan wants there? Then nobody has to take it away, or could once something stands on it.
  function keeps(p, at) { const i = cellAt(...p), w = i >= 0 && bp.cells[i] ? want[bp.cells[i]] : null, d = at(...p); return !!w && !!d && w.name !== "air" && !w.props.flow && (matches(d, w) || fine.has(i) && d.name === w.name); }

  // What can be worked on now: for each part of the base its first unfinished phase, and in the
  // building phases only the lowest unfinished layer and two above it. Cells nobody could get to
  // just now are left out for a while, so they don't hold up the rest.
  let cache = { version: -1, list: [], until: 0, tidy: [], phases: [] }; const later = new Map(), front = new Map();
  const defer = (i, ms) => { later.set(i, now() + ms); version++; }, ahead = i => front.get(i) || 0;   // ahead: how much later than the rest a cell should come
  function frontier() {
    const t = now(); if (cache.version === version && t < cache.until) return cache.list;
    let until = Infinity; for (const [i, u] of later) if (u <= t || (status[i] !== TODO && status[i] !== 0)) later.delete(i); else until = Math.min(until, u);
    for (const [i, u] of [...fallow]) if (u > t) until = Math.min(until, u); else { fallow.delete(i); if (status[i] === DONE) mark(i, TODO); }
    for (const [i, u] of [...opened]) if (u > t) until = Math.min(until, u); else { opened.delete(i); if (status[i] === DONE) mark(i, TODO); }
    // One doubled over a chest keeps that shut: three of a storage room stayed so until the build was to end. It is made
    // single again as soon as the climb is over and no pillar stands on it.
    for (const [i, u] of [...lids]) { const [x, y, z] = pos(i); if (!raised.has(i)) lids.delete(i); else if (climbing.has(i) || u > t || !chestUp(i) || temp.has(k3(x, y + 1, z))) until = Math.min(until, Math.max(u, t + 5000)); else { lids.delete(i); raised.delete(i); shutBy.add(i); if (status[i] === DONE) mark(i, TODO); } }
    scan(true); if ((raised.size || opened.size) && !cache.open && !temp.size && lower(() => true)) scan(true);
    if (cache.list.length || cache.tidy.length || !later.size) { cache.until = until; return cache.list; }
    later.clear(); scan(false); return cache.list;
  }
  // What rooms further down the list have open. For whoever has things with it that go nowhere in the rooms that come first.
  let far = { version: -1, list: [] };
  function further() {
    frontier(); if (!rank || enough === Infinity || far.version === version) return rank ? far.list : [];
    const kept = [cache, waiting, new Map(front), enough], first = new Set(cache.list); enough = Infinity; scan(true); const list = cache.list.filter(i => !first.has(i));
    [cache, waiting, , enough] = kept; front.clear(); for (const [i, n] of kept[2]) front.set(i, n); far = { version, list }; return list;
  }
  const atDoor = ([x, y, z]) => { const e = bp.entrance; return !!e && Math.abs(x - e.x - origin.x) < 3 && Math.abs(z - e.z - origin.z) < 3 && Math.abs(y - e.y - origin.y) < 3; };
  // Nobody at the build has what a room waits for next, and it lies in no chest either (setNotHere): what comes after that in the
  // same room can go on. Five missing buckets of water held up 720 fields, ten blocks for a rail all of a farm above them, and
  // half a crew stood there with its bags full. Walls only as long as no more than a few blocks are missing in them.
  const GAPS = 16, shell = todo.map((l, g) => l.reduce((n, b) => n + (b.phase === PHASE.frame ? b.set.size : 0), 0)), holding = new Set(), away_ = i => notHere.size > 0 && lacking(i, notHere);
  function pass(g, b) {
    if (!notHere.size || b.phase >= PHASE.tidy || ![...b.set].every(away_)) return null; let gaps = 0; const behind = todo[g].reduce((n, x) => n + (order(x, b) > 0 && x.phase !== PHASE.tidy ? x.set.size : 0), 0);
    const holds = x => { if (behind >= GAPS) for (const i of x.set) for (const [n] of takes(i)) if (notHere.has(n)) holding.add(n); };
    for (const x of todo[g]) {
      if (!x.set.size || order(x, b) < 0) continue; if (x.phase >= PHASE.tidy || gaps > Math.max(GAPS, shell[g] / 5)) return null; let some = false, held = 0;
      for (const i of x.set) { if (away_(i)) held++; else if (ready(i)) { some = true; break; } } if (some) return x; if (held) holds(x); if (x.phase <= PHASE.frame) gaps += held;
    }
    return null;
  }
  // A field only where its water is in already, or it dries out again, and plants only on tilled soil.
  let wet = null; const REACH = 4, near_ = new Map(), watersBy = i => {
    wet ||= cells.filter(j => planned(j) === PHASE.fluid && (FLUID.has(want[bp.cells[j]].name) || want[bp.cells[j]].props.waterlogged === "true")).map(j => ({ j, ...bp.xyz(j) }));
    if (!near_.has(i)) { const a = bp.xyz(i); near_.set(i, wet.filter(q => Math.abs(q.x - a.x) <= REACH && Math.abs(q.z - a.z) <= REACH && (q.y === a.y || q.y === a.y + 1)).map(q => q.j)); } return near_.get(i);
  };
  function ready(i) {
    const name = want[bp.cells[i]].name, p = planned(i); if (waitsFor(i)) return false; if (p === PHASE.plant) { const u = i - bp.at(0, 1, 0); return u < 0 || !twoSteps(u) || status[u] === DONE; }
    if (name !== "farmland" || p !== PHASE.soil || bare.has(i)) return true; const near = watersBy(i); return !near.length || near.some(j => status[j] === DONE);
  }
  function scan(skipLater) {
    front.clear(); const out = [], tempIn = helpers(), held = new Set(), short = new Set(), best = todo.map((list, g) => {
      if (aside.has(g)) return null;
      for (const b of list) {
        if (!b.set.size) continue;
        // What nobody can get holds up its own room's last steps, but not the rest of the room or the base.
        if (absent.size && b.phase < PHASE.tidy && [...b.set].every(i => lacking(i) || (skipLater && later.has(i)))) { if ([...b.set].some(i => lacking(i))) short.add(g); else held.add(g); continue; }
        if (skipLater && later.size && b.phase < PHASE.tidy && [...b.set].every(i => later.has(i))) { held.add(g); continue; }
        if (b.phase >= PHASE.close && short.has(g)) return null;
        return b;
      }
      return null;
    });
    waiting = short;
    // Plants can take days to come, or are harvested all the time. The way in doesn't wait for them: bots get through the door as well.
    const sows = g => g > 0 && bp.areas?.[g - 1]?.kind === "crops" && todo[g].every(b => !b.set.size || b.phase === PHASE.plant), others_ = l => [...l].some(g => !sows(g));
    // Nor for blocks left lying in a room: they are like helper blocks.
    const clears = g => g > 0 && todo[g].every(b => !b.set.size || b.phase === PHASE.clear);
    const open = best.some(b => b && b.phase < PHASE.last), busy_ = best.some((b, g) => b && b.phase < PHASE.last && !sows(g) && !clears(g)); let tidy = []; const near = new Set();
    const first = new Set(); for (const i of shutBy) if (status[i] === TODO && chestUp(i) && !(skipLater && later.has(i)) && !waitsFor(i) && !(absent.size && lacking(i)) && !aside.has(group(i))) { first.add(i); out.push(i); front.set(i, FIRST); }
    // Walls, floors and roofs that miss only a few blocks go next, whatever room is on top of the list: opened for a moment and not closed
    // again, or the rest of a room. Seven of them in five rooms stood open for hours, as the grinder came first.
    if (step === 1) for (const [g, b] of best.entries()) if (b?.phase === PHASE.frame) {
      const l = todo[g].filter(x => x.phase === PHASE.frame).flatMap(x => [...x.set]); if (l.length > FEW || !l.length || aside.has(group(l[0]))) continue;
      for (const i of l) if (!first.has(i) && !(skipLater && later.has(i)) && !waitsFor(i) && !(absent.size && lacking(i)) && !(slopes.size && slopes.has(i) && [TODO, 0].includes(status[slopes.get(i)]))) { first.add(i); out.push(i); front.set(i, FIRST); }
    }
    let trunk = first.size;   // the main tunnel doesn't count: it is one long line, with room for a few bots only
    holding.clear(); const beyond = b => { const g = group([...b.set][0]), l = pass(g, b); return l ? [b, l] : [b]; };
    for (const g of turn()) for (const b of best[g] ? beyond(best[g]) : []) {
      const ahead_ = b !== best[g];   // something further on in this room
      if (rank && g && out.length - trunk >= enough) break;   // enough to do in the rooms that come first
      // Helper blocks inside a part go before it is closed; everything goes before the way in is shut.
      if (b.phase >= PHASE.close && held.has(g)) continue;
      if (b.phase === PHASE.close) { const inside = tempIn.filter(t => sealedAt(t)); if (inside.length) { tidy = tidy.concat(inside); continue; } if (lower(i => sealedAt(pos(i)))) return scan(skipLater); }
      if (b.phase === PHASE.last && (busy_ || others_(held) || others_(short) || (bp.layers ? tempIn.length : tempIn.some(atDoor)) || cartsLeft().some(c => c.group !== g))) continue;   // the minecarts go in before the door is shut too. The last helper blocks can take long, 134 of them kept it waiting, and bots get through the door as well
      let n = 0;   // two layers above the lowest, and more when only a few blocks are left in those, so that one block nobody gets to quickly doesn't hold up everybody
      for (const x of todo[g]) {
        if (x.phase !== b.phase || x.y < b.y || (step > 1 ? x.y > b.y + 5 : x.y > b.y + 6 || (x.y > b.y + 2 && n >= 40))) continue;
        n += x.set.size;
        const late = Math.floor(x.y / step) - Math.floor(b.y / step) + (g > 0 && best[0]?.phase <= PHASE.frame ? 1 : 0);
        for (const i of x.set) {
          // A helper block right beside something small, or beside a cell nobody could get to, may be what is in the way.
          if (tempIn.length && (b.phase >= PHASE.fluid || later.has(i))) { const [a, c, e] = pos(i); for (const t of tempIn) if (Math.abs(t[0] - a) + Math.abs(t[1] - c) + Math.abs(t[2] - e) === 1) near.add(t); }
          // What covers a hopper or a chest waits for it: with a helper block still in its place nobody would get to it any more.
          const u = i - bp.at(0, 1, 0); if (u >= 0 && step > 1 && !hangs[bp.cells[u]] && status[u] !== STUCK && status[u] !== DONE && bp.cells[u] && !skip[bp.cells[u]] && planned(u) === b.phase) continue;
          if (slopes.size && slopes.has(i) && [TODO, 0].includes(status[slopes.get(i)])) continue;
          if (bp.after.size && b.phase !== PHASE.clear && waitsFor(i)) continue;   // what is in the way goes at once
          if (u >= 0 && status[u] === TODO && planned(u) === b.phase && f.of(want[bp.cells[u]]?.name, want[bp.cells[u]]?.props)?.interactive) continue;
          if (absent.size && lacking(i) || ahead_ && !ready(i)) continue;
          if (!(skipLater && later.has(i)) && !first.has(i)) { out.push(i); if (late) front.set(i, late); }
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
  // aside: rooms that can wait, as nobody has a use for them now. No work, no materials, and the build is done without them.
  let aside = new Set(); const setAside = l => { const n = new Set(l); if (n.size !== aside.size || [...n].some(g => !aside.has(g))) { aside = n; version++; } };
  let rank = null, absent = new Set(), notHere = new Set(), waiting = new Set(); let enough = 64;
  const turn = () => rank ? [0, ...rank, ...Array.from({ length: groups }, (_, g) => g).filter(g => g && !rank.includes(g))] : Array.from({ length: groups }, (_, g) => g);
  const lacking = (i, no = absent) => { const w = want[bp.cells[i]]; return w.name !== "air" && takes(i).some(([n]) => no.has(n)); };
  // What a cell still takes: a field whose soil lies there only a hoe, and a slab that stands only its water.
  const takes = i => { const w = want[bp.cells[i]], l = itemsOf(w, registry); return status[i] !== TODO || bare.has(i) || !twoSteps(i) ? l : w.props.waterlogged === "true" ? l.filter(([n]) => n === "water_bucket") : []; };
  const setOrder = (l, bots = 4) => { enough = Math.max(48, bots * 16); if (JSON.stringify(l) !== JSON.stringify(rank)) { rank = l; version++; } };
  const setNotHere = l => { const n = new Set(l); if (n.size !== notHere.size || [...n].some(x => !notHere.has(x))) { notHere = n; version++; } };
  const here = names => { if (notHere.size) for (const n of names) if (notHere.delete(n)) version++; };   // somebody has it now
  const setAbsent = l => { const n = new Set(l); if (n.size !== absent.size || [...n].some(x => !absent.has(x))) { absent = n; version++; } };
  const left = g => todo[g].reduce((n, b) => n + b.set.size, 0), within = (b, [x, y, z]) => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2 && z >= b.z1 && z <= b.z2;
  let boxes = null;
  const roomsOf = () => boxes ||= (bp.areas || []).map((a, k) => ({ g: k + 1, name: a.name, type: a.kind, box: { x1: a.box.x1 + origin.x, x2: a.box.x2 + origin.x, y1: a.box.y1 + origin.y, y2: a.box.y2 + origin.y, z1: a.box.z1 + origin.z, z2: a.box.z2 + origin.z } })).filter(r => r.g < groups);
  // Every room with what is left of it. stands: all of its own blocks are there. done: and no helper block is left inside.
  const cropRoom = i => bp.areas?.[group(i) - 1]?.kind === "crops";
  // How many of these stand planted in the base's crop farms.
  let grown = { at: 0, n: new Map() };
  function plantsOf(item) {
    if (now() - grown.at > 3000) { grown = { at: now(), n: new Map() }; for (const i of cells) if (status[i] === DONE && phases[bp.cells[i]] === PHASE.plant && cropRoom(i)) for (const [n, c] of itemsOf(want[bp.cells[i]], registry)) grown.n.set(n, (grown.n.get(n) || 0) + c); }
    return grown.n.get(item) || 0;
  }
  // And with how many of them those farms are planned, without the ones that are put off.
  let sown = { at: 0, n: new Map() };
  function plantsIn(item) {
    if (now() - sown.at > 10000) { sown = { at: now(), n: new Map() }; for (const i of cells) if (phases[bp.cells[i]] === PHASE.plant && cropRoom(i) && (status[i] === DONE || !aside.has(group(i)))) for (const [n, c] of itemsOf(want[bp.cells[i]], registry)) sown.n.set(n, (sown.n.get(n) || 0) + c); }
    return sown.n.get(item) || 0;
  }
  function rooms() {
    const holes = new Set([...opened.keys()].filter(i => status[i] === DONE).map(group)), l = roomsOf().map(r => { const stands = surveyed && !left(r.g) && !holes.has(r.g) && !cartsLeft(r.g).length; return { ...r, left: new Map(), blocks: 0, stands, done: stands && ![...temp].some(t => within(r.box, t.split(",").map(Number))), waiting: waiting.has(r.g), aside: aside.has(r.g), plants: 0, other: 0 }; }), of = new Map(l.map(r => [r.g, r]));
    for (const i of cells) { const r = of.get(group(i)), w = want[bp.cells[i]]; if (r?.type === "crops") { if (phases[bp.cells[i]] === PHASE.plant) { if (status[i] === DONE) r.plants++; } else if (status[i] === TODO || status[i] === 0) r.other++; } if (!r || w.name === "air") continue; r.blocks++; if (status[i] === TODO || status[i] === 0) for (const [n, c] of itemsOf(w, registry)) r.left.set(n, (r.left.get(n) || 0) + c); }
    for (const c of cartsLeft()) { const r = of.get(c.group); if (r) r.left.set(c.name, (r.left.get(c.name) || 0) + 1); }
    for (const r of l) r.growing = surveyed && !r.done && r.plants > 0 && !r.other;   // a crop farm where only plants are missing: what stands may be harvested
    return l;
  }
  // Chests that stand in the storage rooms already, also while those aren't finished. Not the ones with a job of their own, such as the trash.
  const jobs = new Set((bp.areas || []).flatMap(a => (a.chests || []).map(c => bp.at(c.x, c.y, c.z))));
  const openWork = () => todo.flatMap((l, g) => { const n = new Map(); for (const b of l) if (b.set.size) n.set(b.phase, (n.get(b.phase) || 0) + b.set.size); return [...n].map(([phase, left]) => ({ g, phase, left })); });   // what is left by room and kind of work, without going through the cells
  // A storage room can be used as soon as its walls, floors and roof stand, with whatever chests are there: x,y,z of those.
  // The slabs and bits of wall between the chests may still be missing. The part further back needs the room around it.
  // Three in a hundred may be missing: a wall that was opened for a moment, or a block nobody has.
  const closedIn = r => { let all = 0, open = 0; for (const i of cells) { if (group(i) !== r.g || phases[bp.cells[i]] !== PHASE.frame || want[bp.cells[i]].name === "air") continue; const [x, y, z] = pos(i), b = r.box; if (x !== b.x1 && x !== b.x2 && y !== b.y1 && y !== b.y2 && z !== b.z1 && z !== b.z2) continue; all++; if (status[i] !== DONE) open++; } return open <= all * 0.03; };
  function usable(g) {
    const l = roomsOf().filter(r => r.type === "storage"), me = l.find(r => r.g === g); if (!surveyed || !me) return new Set();
    const around = l.filter(r => r.g < g && within(r.box, [me.box.x1, me.box.y1, me.box.z1]) && within(r.box, [me.box.x2, me.box.y2, me.box.z2])); if (![me, ...around].every(closedIn)) return new Set();
    return new Set(cells.filter(i => status[i] === DONE && group(i) === g && want[bp.cells[i]].name === "chest").map(i => pos(i).join(",")));
  }
  const chestsUp = () => { const g = new Set(roomsOf().filter(r => r.type === "storage").map(r => r.g)); return cells.filter(i => status[i] === DONE && g.has(group(i)) && want[bp.cells[i]].name === "chest" && !jobs.has(i)).map(pos); };
  // A finished room that villagers live in is theirs: they harvest and sow, people open trapdoors and swap job blocks. Only its
  // floor, walls and roof are looked after from then on, and no bot of the build walks in. l: the numbers of those rooms.
  const setGiven = l => { given.clear(); for (const g of l) given.add(g); lived = roomsOf().filter(r => given.has(r.g)).map(r => r.box); for (const i of cells) if (given.has(group(i)) && phases[bp.cells[i]] !== PHASE.frame && !skip[bp.cells[i]] && status[i] !== DONE) { if (!status[i]) seen++; mark(i, DONE); } version++; };
  const areaOf = ([x, y, z]) => roomsOf().find(r => x > r.box.x1 && x < r.box.x2 && z > r.box.z1 && z < r.box.z2 && y >= r.box.y1 && y < r.box.y2) || null;
  const roomFor = ([x, y, z]) => roomsOf().find(r => /^(trading|librarians|breeder)$/.test(r.type) && x > r.box.x1 && x < r.box.x2 && z > r.box.z1 && z < r.box.z2 && y >= r.box.y1 && y < r.box.y2) || null;   // the villagers' room that spot is in, finished or not
  // One of the bots' blocks lies in a room villagers live in: to get it a bot may walk in there, but changes nothing on its way.
  const fetchIn = b => [...temp].some(t => { const [x, y, z] = t.split(",").map(Number); return within(b, [x, y, z]); });
  // Somebody's block, or room for one, that the bots leave alone whatever it looks like.
  const spoken = (x, y, z) => jobSpots.has(k3(x, y, z)) || lentAt.has(k3(x, y, z)) || !!stood?.has(k3(x, y, z));
  const theirs = () => given.size ? roomsOf().filter(r => given.has(r.g) && !left(r.g)).map(r => r.box) : [];
  // All of it stands, and nothing was given up on. lived: somebody lives there already, so some of it may have changed since: then
  // it only has to be closed all round, with no helper block inside and most of the rest there.
  function whole_(g, lived_ = false) {
    let n = 0, open = 0; for (const i of cells) if (group(i) === g && !skip[bp.cells[i]]) { const ok = status[i] === DONE; if (!ok && (!lived_ || phases[bp.cells[i]] === PHASE.frame)) return false; if (phases[bp.cells[i]] !== PHASE.frame && want[bp.cells[i]].name !== "air") { n++; if (!ok) open++; } }
    if (!lived_) return true; const r = roomsOf().find(r => r.g === g); return open * 2 <= n && !helpers().some(t => within(r.box, t));
  }
  // Furnaces, crafting tables and the like of the plan that stand: [[x, y, z]].
  const kinds_ = new Map(), stations = name => { if (!kinds_.has(name)) kinds_.set(name, cells.filter(i => want[bp.cells[i]].name === name)); return kinds_.get(name).filter(i => status[i] === DONE).map(pos); };
  const helpers = () => [...temp].map(t => t.split(",").map(Number));
  const sealedAt = ([x, y, z], m = 0) => bp.sealed.some(b => { const a = x - origin.x, c = y - origin.y, e = z - origin.z; return a >= b.x1 - m && a <= b.x2 + m && c >= b.y1 - m && c <= b.y2 + m && e >= b.z1 - m && e <= b.z2 + m; });
  const tidy = () => { frontier(); return cache.tidy; };

  // Minecarts: the very last thing of a room, once all of it stands and no helper block is left inside.
  const carts = (bp.carts || []).map((c, k) => { const m = ([x, y, z]) => [x + origin.x, y + origin.y, z + origin.z], b = c.box; return { k, name: c.name, at: m([c.x, c.y, c.z]), rails: c.rails.map(m), group: group(bp.at(c.x, c.y, c.z)), box: { x1: b.x1 + origin.x, x2: b.x2 + origin.x, y1: b.y1 + origin.y, y2: b.y2 + origin.y, z1: b.z1 + origin.z, z2: b.z2 + origin.z }, rides: false }; });
  const cartsLeft = g => carts.filter(c => !c.rides && !aside.has(c.group) && (g === undefined || c.group === g)), cartsDue = () => surveyed ? cartsLeft().filter(c => !left(c.group) && !helpers().some(t => within(c.box, t))) : [];
  const riding = (c, is = true) => { if (c.rides !== is) { c.rides = is; version++; } };

  // Several bots: nobody else picks a cell somebody is working on.
  // Until free: only the bot that builds the loading room from inside works on it, and nobody else goes for it or its materials.
  const usual = new Set(bp.layers ? loading.keys() : []), apart = i => { const z = loading.length ? zone(i) - LOADING : -1; return z >= 0 && z < loading.length && !usual.has(z); };
  const claimed = (i, bot) => { if (apart(i)) return true; const c = claims.get(i); return !!c && c.bot !== bot && c.until > now(); };
  const claim = (i, bot, ms = 15000) => claims.set(i, { bot, until: now() + ms });
  const release = bot => { for (const [i, c] of claims) if (c.bot === bot) claims.delete(i); };
  function failed(i, why) {
    const x = fails.get(i) || { n: 0 }; x.n++; x.why = why; x.until = now() + Math.min(bp.layers ? 15000 : 120000, 4000 * x.n * x.n); fails.set(i, x);
    if (x.n >= 7) { mark(i, STUCK); notes.set(i, why); }
    return x.n;
  }
  const resting = i => (fails.get(i)?.until || 0) > now();
  // Something somebody built stands in the way: never broken, only reported.
  // A wall block among wall blocks of the same kind that belong to this build is the build's own: a room was added or changed
  // since it went in, and after a restart nobody remembers who put it there (one such block held up a room).
  let walls = null; const tinted = colors.under(bp);
  function ownWall([x, y, z], d) {
    if (!clear || !d) return false; walls ||= new Set(want.filter((w, c) => w && w.name !== "air" && phases[c] === PHASE.frame && whole(f.of(w.name, w.props))).map(w => w.name)); if (!walls.has(d.name) || !whole(d)) return false; if (tinted.has(cellAt(x, y, z))) return true;   // the plain floor under a chest that gets a color
    let n = 0; for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const i = cellAt(x + a, y + b, z + c); if (i >= 0 && bp.cells[i] && status[i] === DONE && want[bp.cells[i]].name === d.name) n++; } return n >= 2;
  }
  // One of the bots' helper blocks in a cell where the plan wants something else, on no list any more. It is theirs when it hangs on
  // nothing but this build: whatever stands beside it is the plan's or a helper block too, and it wasn't there before they began. All that
  // hang together are looked at as one: each piece of a pillar left in the grinder had another beside it, so all of them were "in the way"
  // for good. One that hangs in the air is theirs only where it is known what stood there before.
  function ownStray(p0, at) {
    const own = (p, d) => !!d && FILLER.includes(d.name) && whole(d) && !(end ? d.name === "end_stone" : d.natural) && !stood?.has(k3(...p));
    if (!clear || !own(p0, at(...p0)) || over && !cols.has(col(p0[0], p0[2]))) return false; const seen_ = new Set([k3(...p0)]), next = [p0]; let n = 0;
    for (const [x, y, z] of next) for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const p = [x + a, y + b, z + c], q = k3(...p); if (seen_.has(q)) continue; const e = at(...p); if (!e) return false; if (e.empty || e.fluid) continue; if (temp.has(q)) { n++; continue; }
      const w = wantAt(...p); if (w && w.name !== "air" && w.name === e.name) { n++; continue; }
      if (!own(p, e) || next.length >= 400) return false; seen_.add(q); next.push(p);
    }
    return n > 0 || !!cols?.has(col(p0[0], p0[2]));
  }
  function blocked(i, d) { foreign.set(i, d.name); mark(i, STUCK); notes.set(i, `${d.name.replace(/_/g, " ")} is in the way`); }
  const giveUp = (i, why) => { if (want[bp.cells[i]].name === "air" && again(...pos(i))) return false; mark(i, STUCK); notes.set(i, why); return true; };
  // Space that should be free and isn't, and nobody works on it any more: [[x, y, z]].
  const inTheWay = () => [...notes.keys()].filter(i => status[i] === STUCK && want[bp.cells[i]].name === "air").map(pos);
  // A plant in a cell where the plan has something else or nothing, on a field of the plan that lies there: the bots put it there or it
  // was sown wrong, so it goes. One carrot among the potatoes stayed "in the way" for good.
  const wrongPlant = ([x, y, z], d) => { const u = cellAt(x, y - 1, z); return clear && !!d && /^(wheat|carrots|potatoes|beetroots|(attached_)?(pumpkin|melon)_stem|torchflower_crop|pitcher_crop)$/.test(d.name) && u >= 0 && want[bp.cells[u]]?.name === "farmland" && status[u] === DONE && !!wantAt(x, y, z) && wantAt(x, y, z).name !== d.name; };
  // Water that keeps running into a spot meant to be dry: after it was shut off twice it stays, nothing gets done otherwise.
  const dried = new Map(), dry = (x, y, z) => { const i = cellAt(x, y, z); if (i >= 0) dried.set(i, (dried.get(i) || 0) + 1); }, soaked = (i, d) => dried.get(i) >= 2 && d.name === "water";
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
  const retry = () => { let c = 0; rounds.clear(); for (const i of cells) if (status[i] === STUCK) { mark(i, TODO); c++; } fails.clear(); foreign.clear(); notes.clear(); version++; return c; };

  // Items for everything still to do, the soonest first: [{ item, count, phase }].
  let asked = { at: 0, version: -1, list: [] };
  function needs(exact = false) {   // exact: before somebody sets out for things
    if (asked.version === version || !exact && now() - asked.at < 2000) return asked.list;
    const sum = new Map(), seat = new Map(rank ? rank.map((g, k) => [g, k + 1]) : []);   // what the room that comes first needs is fetched first
    for (const i of cells) if (status[i] === TODO || status[i] === 0) { const p = planned(i), w = want[bp.cells[i]]; if (w.name === "air" || aside.size && aside.has(group(i))) continue; for (const [item, c] of takes(i)) { const g = group(i), r = seat.get(g) ?? 0, k = `${r}:${p}:${item}`, e = sum.get(k); if (e) e.count += c; else sum.set(k, { item, count: c, phase: p, group: g, turn: r }); } }
    for (const c of cartsLeft()) sum.set(`cart:${c.k}`, { item: c.name, count: 1, phase: PHASE.last, group: c.group, turn: seat.get(c.group) ?? 0 });
    asked = { at: now(), version, list: [...sum.values()].sort((a, b) => a.turn - b.turn || a.phase - b.phase || b.count - a.count) }; return asked.list;
  }
  // The same in the order it gets built: room by room, from the bottom up. What a trip brings is taken from this, or a crew comes
  // home with thousands of slabs for floors whose walls nobody has the blocks for.
  let steps_ = { at: -1e9, list: [] };
  function steps() {
    if (now() - steps_.at < 2000) return steps_.list; const sum = new Map(), seat = new Map(rank ? rank.map((g, k) => [g, k + 1]) : []);
    for (const i of cells) if (status[i] === TODO || status[i] === 0) {
      const p = planned(i), w = want[bp.cells[i]], g = group(i); if (w.name === "air" || aside.size && aside.has(g)) continue;
      // What a crop farm gets planted with comes from villages far away, and then has to grow: that is looked for while its walls go up.
      const early = p === PHASE.plant && cropRoom(i), turn = !rank ? 0 : g ? seat.get(g) ?? rank.length + 1 : p === PHASE.last ? 1e6 : 1, y = bp.xyz(i).y;   // the main tunnel goes up together with the first room
      for (const [item, c] of takes(i)) { const at_ = early && STARTS.has(item) ? PHASE.frame : p, k = `${turn}:${at_}:${y}:${item}`, e = sum.get(k); if (e) e.count += c; else sum.set(k, { item, count: c, turn, phase: at_, y }); }
    }
    for (const c of cartsLeft()) sum.set(`cart:${c.k}`, { item: c.name, count: 1, turn: seat.get(c.group) ?? 0, phase: PHASE.last, y: 0 });
    steps_ = { at: now(), list: [...sum.values()].sort((a, b) => a.turn - b.turn || a.phase - b.phase || a.y - b.y || b.count - a.count) }; return steps_.list;
  }
  // What one piece of work still takes: [{ item, count, phase }], the soonest first.
  function needsOf(z) {
    const sum = new Map(); for (const b of todo[z >> 12] || []) for (const i of b.set) { const w = want[bp.cells[i]]; if (w.name === "air" || zone(i) !== z) continue; for (const [item, c] of takes(i)) { const e = sum.get(item); if (e) e.count += c; else sum.set(item, { item, count: c, phase: b.phase, own: true }); } }
    return [...sum.values()];
  }
  const partOf = p => NAMES[p] || "", nameOf = z => z >= LOADING && z < LOADING + loading.length ? "the loading room over the Enderman grinder" : bp.groups?.[z >> 12]?.name || name;
  // A wall that is open for the moment isn't there: the page said three spots were left when it were twenty-two.
  function progress() {
    let done = 0, stuck = 0, total = 0, left = 0;
    for (const i of cells) { if (want[bp.cells[i]].name === "air") { if (status[i] === TODO) left++; else if (status[i] === STUCK) stuck++; continue; } total++; if (status[i] === DONE && !opened.has(i)) done++; else if (status[i] === STUCK) stuck++; }
        return { total, done, stuck, toClear: left, helpers: temp.size, percent: total ? Math.floor(done / total * 1000) / 10 : 0, phase: phaseName(), surveyed,
      problems: Object.entries([...notes].reduce((o, [i, x]) => { (o[x] ||= []).push(i); return o; }, {})).map(([why, l]) => ({ why, count: l.length, at: l.slice(0, 3).map(pos) })).sort((a, b) => b.count - a.count).slice(0, 8) };
  }
  const layerNow = () => { const b = todo.flat().find(b => b.phase === PHASE.frame && b.set.size); return b ? `layer ${Math.floor(b.y / 3) + 1} of ${bp.sy}` : NAMES[1]; };
  // Scaffolding, what carries it, and in a layered design what something small sits on: opening those for a moment would bring more down than one block.
  const carries = (x, y, z) => { const w = wantAt(x, y, z), up = wantAt(x, y + 1, z); return w?.name === "scaffolding" || up?.name === "scaffolding" || !!(bp.layers && up && part[bp.cells[cellAt(x, y + 1, z)]] === 1 && up.name !== "air"); };
  const tooSoon = t => { const i = cellAt(...t); return i >= 0 && bp.after.size > 0 && waitsFor(i); };   // something else has to stand before anything goes in there
  const closing = () => { frontier(); return cache.phases.includes(PHASE.close); };   // a part is being closed off, or would be if nobody and no helper block were left in it
  const phaseName = () => { frontier(); const p = Math.min(99, ...cache.phases); if (bp.layers && p === PHASE.frame) return layerNow(); return p === 99 ? (temp.size ? NAMES[7] : "finished") : NAMES[p]; };
  const finished = () => surveyed && !frontier().length && !waiting.size && !tidy().length && pending === [...aside].reduce((n, g) => n + left(g), 0) && !climbing.size && !cartsLeft().length;
  return { id, FIRST, plantsOf, plantsIn, name, bp, origin, carries, closing, tooSoon, zone, loading, loadingLeft, loadingZone: k => LOADING + k, apart, usual, needsOf, partOf, nameOf, areaOf, topOf: i => { const t = topOf(i); return t && [t[0] + origin.x, t[1] + origin.y, t[2] + origin.z]; }, raise, doubled, single, openUp, fine, hidden, leaveRock, sealedAt, facts: f, registry, status, cells, clear, look, setGiven, setLent, theirs, roomFor, complete: whole_, survey, frontier, tidy, claimed, defer, ahead, claim, release, failed, resting, blocked, giveUp, holes: () => [...opened.keys()].filter(i => status[i] === DONE).length, wrongPlant, dry, guarded, cropAt, retry, needs, steps, further, rooms, openWork, chestsUp, usable, byDoor: i => jobs.has(i) && want[bp.cells[i]].name === "chest", stations, cartsLeft, cartsDue, riding, setOrder, setAbsent, setNotHere, here, takes, holds: n => holding.has(n), setAside, waits: () => waiting.size > 0, progress, phaseName, finished, viewOf, pos, cellAt, wantAt, want: i => want[bp.cells[i]], phase, group,
    ours: { add: (x, y, z) => ours.add(k3(x, y, z)), drop: (x, y, z) => { if (!temp.has(k3(x, y, z))) ours.delete(k3(x, y, z)); }, has: (x, y, z) => ours.has(k3(x, y, z)) || temp.has(k3(x, y, z)) }, ownWall, ownStray, fetchIn, spoken, HOLDS, tinted: i => tinted.has(i), addTemp, dropTemp, leave, vital, inTheWay, behind: () => [...behind].map(q => q.split(",").map(Number)), keeps, note, strays, others, extras, close, near: (x, y, z) => near([x, y, z]), spare: has => temp.size ? [...spare(has)].filter(q => temp.has(q)).map(q => q.split(",").map(Number)) : [], settle, doubtful: () => [...doubtful].map(([q, name]) => ({ at: q.split(",").map(Number), name })), isTemp: (x, y, z) => temp.has(k3(x, y, z)), tempCount: () => temp.size, tempList: () => helpers(), sealedAt, seen: () => surveyed, left: () => pending,
    box: { x1: origin.x, y1: origin.y, z1: origin.z, x2: origin.x + bp.sx - 1, y2: origin.y + bp.sy - 1, z2: origin.z + bp.sz - 1 } };
}
module.exports = { createProject, regrown, phaseOf, PHASE, NAMES, FILLER, HOLDS };
