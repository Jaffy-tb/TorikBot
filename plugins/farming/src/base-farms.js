// The crop fields in the base of a crew on its own (Base building). Nobody has to set these up: when enough is ripe,
// the crew bot closest by does a short shift. It harvests, plants again, brings the crops to the crew's own storage
// and goes back to what it did. A field of a normal base stays as it is: that one is set up on the Farming page.
const { Vec3 } = require("vec3");
const crops = require("./crops");
const FIELD = ["wheat", "carrots", "potatoes", "beetroot"], cropOf = new Map(FIELD.flatMap(n => crops.CROPS[n].blocks.map(b => [b, n])));
const RIPE = 0.4;                 // a shift starts when this part of the field is ripe...
const WAIT_MS = 12 * 60000;       // ...or when something has been ripe for this long
const FEW = 8;                    // but never for less than this
const LATE_MS = 40 * 60000;       // while a crew only clears up, its builders are left alone, unless something has been ripe for this long
const REST_MS = 3 * 60000;        // between two shifts on one field
const SHIFT_MS = 6 * 60000;       // no shift takes longer than this, and 2 seconds more for every plant
const AGAIN_MS = 15 * 60000;      // a bot that couldn't get there isn't asked again for this long
const NEAR = 160;
// Crops only grow close to a player, on some servers four chunks. After its shift a bot is at the storage or at home, which
// can be far off, and a field nobody is near stands still and isn't even seen. So one bot of the crew stays there.
const CLOSE = 40, ALONE_MS = 60000;

// Where the plants of a room stand: [[corner, corner], ...], null while not all of it is loaded. A big field is cut up,
// so that several bots can work on it at once: strips with a wall between them, and pieces of two plots (18 blocks).
const PIECE = 18;
function partsOf(at, b) {
  const soil = [], y2 = Math.min(b.y1 + 2, b.y2);
  for (let x = b.x1; x <= b.x2; x++) for (let z = b.z1; z <= b.z2; z++) for (let y = b.y1; y <= y2; y++) { const n = at(x, y, z); if (n == null) return null; if (n === "farmland") soil.push({ x, y, z }); }
  // Runs of rows with soil in them, along one axis. A run longer than one piece and a bit is cut.
  const runs = (list, k) => {
    const rows = [...new Set(list.map(c => c[k]))].sort((p, q) => p - q), out = []; for (const v of rows) out.length && out.at(-1)[1] === v - 1 ? out.at(-1)[1] = v : out.push([v, v]);
    return out.flatMap(([from, to]) => { const n = Math.ceil((to - from - 1) / PIECE) || 1; return Array.from({ length: n }, (_, i) => [from + i * PIECE, i === n - 1 ? to : from + (i + 1) * PIECE - 1]); });
  };
  const inside = (list, k, [from, to]) => list.filter(c => c[k] >= from && c[k] <= to), out = [];
  for (const rx of runs(soil, "x")) { const row = inside(soil, "x", rx); for (const rz of runs(row, "z")) {
    const part = inside(row, "z", rz), end = f => Object.fromEntries(["x", "y", "z"].map(k => [k, part.reduce((m, c) => f(m, c[k]), part[0][k])])); out.push([end(Math.min), end(Math.max)]);
  } }
  return out;
}

// live: id -> bot in the game; runner({ id, bot, farm, memory, once }) -> a farming runner; busy(id): it does something that can't wait
function create({ shared, live, runner, finder, busy = () => false, on = () => true, log = () => {}, nameOf = id => `bot ${id}`, now = Date.now }) {
  const parts = new Map(), guards = new Map(), fields = new Map(), shifts = new Map();   // room -> its parts; part -> what is known of that field; bot id -> its shift
  const ask = (fn, or = null) => { try { return fn() ?? or; } catch { return or; } };
  const flat = (bot, b) => Math.hypot(Math.max(b.x1 - bot.entity.position.x, 0, bot.entity.position.x - b.x2), Math.max(b.z1 - bot.entity.position.z, 0, bot.entity.position.z - b.z2)) + Math.abs(bot.entity.position.y - b.y1) / 4;
  const world = d => String(d || "").replace(/^minecraft:/, "");
  function crewOf(build) {
    const S = shared().storages, c = ask(() => shared().building.crew(build)); if (!c?.alone) return null;
    const st = ask(() => S.list().find(s => s.build != null && s.build === build)); if (!st) return null;   // not forBuild: cores before rc.178 don't have it for plugins, and no crew ever harvested
    return { ending: !!c.ending, ids: [...new Set([...(c.bots || []).map(b => Number(b?.id ?? b)), ...(st.members || []).map(b => Number(b?.id ?? b))])].filter(id => id !== st.storageBotId && !(st.helpers || []).map(Number).includes(id)), dimension: c.dimension };
  }
  const chests = id => ask(() => shared().storages.dumpOf(id).putChests().length, 0);

  const eyes = (room, ids) => ids.map(live).filter(bot => bot?.entity && (!room.dimension || world(bot.game?.dimension) === world(room.dimension)) && flat(bot, room.box) <= NEAR);
  const seeing = bot => (x, y, z) => bot.blockAt(new Vec3(x, y, z), false)?.name ?? null;
  function look(f, room, ids) {
    for (const bot of eyes(room, ids)) {
      const at = seeing(bot), c = f.corners; if (c.some(q => at(q.x, q.y, q.z) == null)) continue;
      const area = crops.box(c[0], c[1]), r = crops.scan(bot, { area, enabled: new Set(FIELD), want: () => true, memory: f.memory, finder: finder(bot), layout: "same" });
      const seen = Object.values(r.seen), ripe = seen.reduce((n, s) => n + s.ripe, 0), all = ripe + seen.reduce((n, s) => n + s.growing, 0); f.ripe = ripe; f.plants = all; f.seen = r.seen; f.at = now();
      if (ripe >= FEW) f.since ||= now(); else f.since = 0;
      return true;
    }
    return false;
  }

  function begin(f, id, guard = false) {
    const bot = live(id), B = shared().jobs?.building, building = !!ask(() => B.has(id)), keep = {};
    for (const i of bot.inventory.items()) if (crops.allItems().has(i.name)) keep[i.name] = (keep[i.name] || 0) + i.count;
    const farm = { ...require("./store").FARM_DEFAULTS, name: f.name, corner1: f.corners[0], corner2: f.corners[1], layout: "same", plan: p => cropOf.get(ask(() => shared().building.planAt(f.build, p.x, p.y + 1, p.z))), keepSeeds: 32, keep, returnCommand: "/home", crops: Object.fromEntries(FIELD.map(n => [n, { on: true, target: 0 }])) };
    const shift = { id, key: f.key || "", build: f.build, since: now(), building, guard, runner: null, paused: false, timer: null, ended: false }; shifts.set(id, shift); f.by = id;
    // back: false when something else holds the bot now, and gives it back to its build itself.
    shift.end = (message, back = true) => {
      if (shift.ended) return; shift.ended = true; clearTimeout(shift.timer); ask(() => shift.runner?.stop()); f.by = null; if (!guard) { f.last = now(); f.since = 0; f.said = message; } if (shifts.get(id) === shift && back) shifts.delete(id);
      if (!guard) log("info", `[${nameOf(id)}] Farming: shift on the ${f.name} over: ${message}`); if (back) resume(shift);
    };
    (async () => {
      if (building) await B.pause(id); if (shift.ended) return; if (live(id) !== bot || !bot.entity) return shift.end("the bot left");
      log("info", `[${nameOf(id)}] Farming: ${guard ? `goes to the ${f.name} and stays there, so that it grows` : `${f.ripe} plants are ripe on the ${f.name}, so it harvests them and brings them to storage`}`);
      shift.runner = runner({ id, bot, farm: () => farm, memory: f.memory, guard, once: r => { f.done = (f.done || 0) + (r.ok ? 1 : 0); f.bad = r.ok ? 0 : (f.bad || 0) + 1; if (!r.ok) f.lost.set(id, now()); shift.end(r.message); } }); shift.runner.start();
      if (!guard) shift.timer = setTimeout(() => shift.end("it took too long"), SHIFT_MS + f.plants * 2000); shift.timer?.unref?.();
    })().catch(e => shift.end(e.message));
  }
  function resume(shift) { if (shift.building) ask(() => shared().jobs.building.resume(shift.id)); }

  function check() {
    const B = shared().building; if (!on() || typeof B?.rooms !== "function" || typeof B.crew !== "function" || !shared().storages) return;
    // growing: only plants are missing, and what stands there is what fills the rest.
    const rooms = ask(() => B.rooms(), []).filter(r => r.type === "crops" && (r.done || r.growing) && r.box), crews = new Map(), keys = new Set();
    const known = new Set(), working = new Map();   // build -> how many of its bots are in a field
    for (const x of shifts.values()) if (!x.guard) working.set(x.build, (working.get(x.build) || 0) + 1);
    for (const room of rooms) {
      const base = `${room.build}:${room.box.x1},${room.box.y1},${room.box.z1}`; known.add(base); if (ask(() => shared().otherThreads?.build(room.build), false)) continue;
      if (!crews.has(room.build)) crews.set(room.build, crewOf(room.build)); const crew = crews.get(room.build); if (!crew) continue;
      if (!parts.has(base)) for (const bot of eyes(room, crew.ids)) { const p = partsOf(seeing(bot), room.box); if (p?.length) { parts.set(base, p); break; } }
      const cut = parts.get(base) || [], here = d => (bot => bot?.entity && (!room.dimension || world(bot.game?.dimension) === world(room.dimension)) && flat(bot, room.box) <= d);
      const fit = (id, f) => { const bot = live(id); return here(NEAR)(bot) && !(now() - f.lost.get(id) < AGAIN_MS) && !busy(id); };
      cut.forEach((corners, i) => {
        const key = `${base}:${i}`; keys.add(key);
        let f = fields.get(key); if (!f) fields.set(key, f = { key, build: room.build, name: cut.length > 1 ? `${room.name}, part ${i + 1} of ${cut.length}` : room.name, corners, memory: new Map(), lost: new Map(), last: 0, since: 0, by: null }); if (f.by != null) return;
        if (!look(f, room, crew.ids) || f.ripe < (room.growing ? Math.max(1, Math.min(FEW, Math.ceil(f.plants * RIPE))) : FEW) || now() - f.last < (f.bad && f.bad < 4 ? 20000 : REST_MS)) return;
        if (f.ripe < f.plants * RIPE && now() - f.since < WAIT_MS) return;
        // At most half of the crew is in the fields, so that the build goes on.
        if ((working.get(room.build) || 0) >= Math.max(1, Math.ceil(crew.ids.length / 2))) { f.why = "enough of the crew is in the fields already"; return; }
        const middle = { x1: corners[0].x, x2: corners[1].x, y1: corners[0].y, z1: corners[0].z, z2: corners[1].z };
        // Builders last, and not at all while they take their last helper blocks away: each shift of six minutes put them off.
        const builds = id => !!ask(() => shared().jobs.building.has(id)), leave = crew.ending && now() - f.since < LATE_MS;
        const free = crew.ids.filter(id => !(leave && builds(id)) && (!shifts.has(id) || shifts.get(id).guard) && fit(id, f) && chests(id) && (live(id).inventory?.emptySlotCount?.() ?? 0) >= 4);
        f.why = free.length ? null : leave ? "the builders clear up first" : "no crew bot close by has its hands free"; if (!free.length) return;
        working.set(room.build, (working.get(room.build) || 0) + 1); const id = free.sort((a, b) => flat(live(a), middle) - flat(live(b), middle))[0]; const g = shifts.get(id); if (g) { g.end("it harvests now", false); shifts.delete(id); } begin(f, id);
      });
      // Nobody near for a while: the closest one that can goes there. While there is still something to build it takes more than two bots to spare one.
      let g = guards.get(base); if (!g) guards.set(base, g = { build: room.build, name: room.name, corners: cut[0] || [{ x: room.box.x1, y: room.box.y1, z: room.box.z1 }, { x: room.box.x2, y: room.box.y2, z: room.box.z2 }], memory: new Map(), lost: new Map(), alone: 0, by: null });
      if (cut[0]) g.corners = cut[0]; const others = [...shifts.values()].some(x => !x.guard && x.key.startsWith(`${base}:`));
      // One stays for all the fields close together, also while it is still on its way.
      const mid = q => ({ entity: { position: { x: (q[0].x + q[1].x) / 2, y: q[0].y, z: (q[0].z + q[1].z) / 2 } } }), sent = [...guards.values()].some(o => o !== g && o.by != null && o.build === room.build && flat(mid(o.corners), room.box) <= CLOSE);
      if (g.by != null || others || sent || crew.ids.some(id => here(CLOSE)(live(id)))) { g.alone = 0; continue; } g.alone ||= now(); if (now() - g.alone < ALONE_MS) continue;
      const up = crew.ids.filter(id => live(id)?.entity), can = up.filter(id => !shifts.has(id) && fit(id, g) && (up.length > 2 || !ask(() => shared().jobs.building.has(id))));
      if (can.length) begin(g, can.sort((a, b) => flat(live(a), room.box) - flat(live(b), room.box))[0], true);
    }
    for (const k of parts.keys()) if (!known.has(k)) parts.delete(k);
    for (const [k, g] of guards) if (!known.has(k)) { guards.delete(k); if (g.by != null) shifts.get(g.by)?.end("the field is gone"); }
    for (const k of fields.keys()) if (!keys.has(k)) fields.delete(k);
  }
  // What the crew of a build harvests at home, to plant or to use: nobody has to look for that or buy it.
  const grows = build => !on() ? [] : [...new Set([...fields.values()].filter(f => f.build === build && f.at > now() - 30 * 60000).flatMap(f => Object.keys(f.seen || {}).flatMap(n => crops.CROPS[n] ? [crops.CROPS[n].seed, crops.CROPS[n].item] : [])))];
  return { check, grows, tends: () => !!on(), has: id => shifts.has(id), gone: id => shifts.get(id)?.end("the bot left"),
    // Something more urgent (eating, a fight): the shift is over. The bot goes back to its build once that is done.
    pause: id => { const s = shifts.get(id); if (s) { s.paused = true; s.end("called away", false); } }, resume: id => { const s = shifts.get(id); if (s?.ended) { shifts.delete(id); resume(s); } },
    stop: () => { for (const s of [...shifts.values()]) s.end("the plugin stops"); }, viewOf: id => shifts.get(id)?.runner?.view() || null,
    view: () => [...fields.values()].map(f => ({ build: f.build, name: f.name, plants: f.plants ?? null, ripe: f.ripe ?? null, seen: f.seen || {}, by: f.by, last: f.last || null, said: f.said || null, why: f.why || null })) };
}
module.exports = { create, partsOf };
