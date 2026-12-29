// One bot on a build: gets there, does whatever the shared project says comes next, fetches what it
// needs from storage, and takes its helper blocks away again. It digs and places only inside the
// box of the build (and right beside it), never breaks blocks somebody else placed, and stops at
// once for Combat & safety, trips home and other jobs.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const place = require("./place");
const { DIRS } = require("./blocks");
const { itemsOf } = require("./blueprint");
const kit = require("./kit"), { PHASE, FILLER } = require("./project"), ender = require("./ender");
const { REACH } = place;
const HANGS = /wall_torch|ladder|lever|hook|redstone_wire|hopper/;   // what drops when the block it hangs on goes, or leads somewhere
const TAKE = 5;   // taking helper blocks away: the game allows 5.5 from the eyes to the nearest side of a block
const TOOLS = { pickaxe: /_pickaxe$/, shovel: /_shovel$/, axe: /_axe$/, hoe: /_hoe$/ }, BEST = ["netherite", "diamond", "iron", "copper", "stone", "golden", "wooden"];
const plain = i => { try { return lib("clicks").plain(i); } catch { return !i?.customName; } };
const words = n => String(n).replace(/_/g, " ");
const { createTravel, native } = require("./travel");
const { createAlone } = require("./alone"), bag = require("./bag"), { createBuyer } = require("./shop");
const { MARGIN } = require("./zones");   // how far around the box it may put helper blocks

// opts: { bot, id, name, project, settings() -> build settings, team, supplies, online(), notify, log, goals }
// team: { carrying: Map bot id -> Map item -> count, sites: Map bot id -> Mineflayer bot at the site }
function createRunner({ bot, id, name, project, settings, team, supplies, online, notify = () => {}, log = () => {}, goals, onDone = () => {},
  storageClose = () => true, storageWalk = () => false, handmade = null, rates = null, travel = createTravel({ lib, goals }), home = null, shared = () => globalThis.TorikBotShared || {}, now = Date.now, napScale = 1 }) {
  let lookAt = 0, active = false, trip = null, moves = null, lastNote = "", at = null, building = false, empty = new Map(), undo = null, shopAfter = 0, tpTries = 0, patience = 0, alone = false;
  const aborts = new Set(), naps = new Set(), waiters = [], unreachable = new Map();
  const state = { status: "starting", detail: "", placed: 0, dug: 0, trips: 0, failed: 0, since: now(), missing: [] };
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); naps.delete(done); res(); } naps.add(done); });
  const ticks = async (n = 1) => { for (let i = 0; i < n; i++) await new Promise(done => { const t = setTimeout(fin, 200); function fin() { clearTimeout(t); bot.removeListener("physicsTick", fin); done(); } bot.once("physicsTick", fin); }); };
  const pace = (kind, ms) => nap((() => { try { return lib.delay(bot, kind, ms); } catch { return ms; } })());
  const fail = (why, extra) => Object.assign(new Error(why), extra);
  const combatBusy = () => { const c = shared().combat; try { return !!bot.torikHold || !!(c?.isHiding?.(id) || c?.isFleeing?.(id) || c?.isEscaping?.(id) || c?.isRegearing?.(id)); } catch { return false; } };
  const held = () => !active || !bot.entity || combatBusy();
  const check = () => { if (!active) throw fail("stopped", { cancelled: true }); if (!bot.entity) throw fail("not in the game", { hold: true }); if (combatBusy()) throw fail("Combat & safety has the bot", { hold: true }); };
  function set(status, detail = "", kind) { state.status = status; state.detail = detail; const note = `${status}: ${detail}`; if (kind && note !== lastNote) { lastNote = note; notify(`Base building: ${detail || status}`, kind); } }

  // ---- What it carries
  const items = () => bot.inventory?.items() || [];   // no inventory yet while it logs in
  const carried = n => items().reduce((t, i) => t + (i.name === n && plain(i) ? i.count : 0), 0);
  const slots = () => bot.inventory?.emptySlotCount?.() ?? 9;
  const tellTeam = () => { const m = new Map(); for (const i of items()) if (plain(i)) m.set(i.name, (m.get(i.name) || 0) + i.count); team.carrying.set(id, m); };
  const others = n => { let t = 0; if (alone) return 0; for (const l of [team.carrying, team.making || []]) for (const [b, m] of l) if (b !== id) t += m.get(n) || 0; return t; };
  // Helper blocks: a kind the plan itself doesn't use, so building never eats the bot's way up.
  const inPlan = new Set(); for (const w of project.bp.palette) if (w) for (const [n] of itemsOf(w, project.registry)) inPlan.add(n);
  const spare = FILLER.filter(n => !inPlan.has(n)), fillerNames = () => spare.length ? spare : FILLER;
  const helpers = () => items().filter(i => fillerNames().includes(i.name) && plain(i)), helperCount = () => helpers().reduce((t, i) => t + i.count, 0);
  const filler = () => helpers().sort((a, b) => b.count - a.count)[0] || null;
  const wanted = () => { const s = new Set(FILLER); for (const w of project.bp.palette) if (w) for (const [n] of itemsOf(w, project.registry)) s.add(n); return s; };
  const isTool = i => Object.values(TOOLS).some(r => r.test(i.name)) || /bucket$/.test(i.name) || (!!settings().alone && kit.isGear(i.name));
  async function hold(item) {
    const have = bot.heldItem; if (have && have.name === item && plain(have)) return true;
    const it = items().filter(i => i.name === item && plain(i)).sort((a, b) => a.count - b.count)[0]; if (!it) return false;
    await bot.equip(it, "hand"); return bot.heldItem?.name === item;
  }

  // ---- The box, and what may be changed in it
  const box = project.box, inBox = (p, m = 0) => p.x >= box.x1 - m && p.x < box.x2 + 1 + m && p.y >= box.y1 - m && p.y <= box.y2 + 1 + m && p.z >= box.z1 - m && p.z < box.z2 + 1 + m;
  let breakOut = 0, shutIn = 0;
  const gap = (p, who = bot) => settings().dimension && travel.worldOf(who) !== settings().dimension ? Infinity : Math.hypot(Math.max(box.x1 - p.x, 0, p.x - box.x2 - 1), Math.max(box.y1 - p.y, 0, p.y - box.y2 - 1), Math.max(box.z1 - p.z, 0, p.z - box.z2 - 1));
  // May the bot dig this cell on its way? Helper blocks, and ground that has to go anyway.
  function mayDig(x, y, z) {
    if (project.isTemp(x, y, z)) return true;
    if (now() < breakOut && (project.ours.has(x, y, z) || project.wantAt(x, y, z)?.name === at(x, y, z)?.name) && project.phase(project.cellAt(x, y, z)) === PHASE.frame && at(x, y - 1, z)?.empty === false && !/farmland|dirt/.test(at(x, y, z)?.name) && !Object.values(DIRS).some(([a, b, c]) => HANGS.test(at(x + a, y + b, z + c)?.name) || HANGS.test(project.wantAt(x + a, y + b, z + c)?.name))) return true;   // never the floor over nothing, nor what something hangs on or will
    const w = project.wantAt(x, y, z), d = at(x, y, z); if (!w || w.props.flow || !project.clear || !d || !d.natural || d.fluid || lavaBy(x, y, z) || project.guarded(at, [x, y, z])) return false;
    return w.name === "air" || project.status[project.cellAt(x, y, z)] !== 1;
  }
  const lavaBy = (x, y, z) => Object.values(DIRS).some(([a, b, c]) => at(x + a, y + b, z + c)?.name === "lava");
  function rules() {
    if (moves) return moves;
    const { Movements } = require("mineflayer-pathfinder"), m = moves = new Movements(bot), reg = bot.registry;
    m.canDig = true; m.allow1by1towers = true; m.allowParkour = false; m.canOpenDoors = false; m.maxDropDown = 3; m.infiniteLiquidDropdownDistance = false; m.digCost = 2; m.placeCost = 6; m.liquidCost = 4;
    m.scafoldingBlocks = fillerNames().map(n => reg.itemsByName[n]?.id).filter(x => x !== undefined);
    for (const n of ["lava", "fire", "soul_fire", "cactus", "magma_block", "sweet_berry_bush", "powder_snow", "wither_rose", "campfire", "soul_campfire"]) if (reg.blocksByName[n]) m.blocksToAvoid.add(reg.blocksByName[n].id);
    m.exclusionAreasBreak.push(b => !b?.position ? 0 : mayDig(b.position.x, b.position.y, b.position.z) ? 0 : 1000);
    m.exclusionAreasPlace.push(b => { if (!b?.position) return 0; const p = b.position; if (!inBox(p, MARGIN) || mateIn(p.x, p.y, p.z)) return 1000; const w = project.wantAt(p.x, p.y, p.z); return w && w.name !== "air" ? 20 : 0; });
    m.exclusionAreasStep.push(b => !b?.position ? 0 : at(b.position.x, b.position.y - 1, b.position.z)?.name === "farmland" ? 12 : mateIn(b.position.x, b.position.y, b.position.z) ? 10 : 0);
    return m;
  }
  // Every block the pathfinder puts down is written down as a helper block. Going straight up it
  // must wait until the feet are above the new block, or the server refuses it.
  function watchPlacing() {
    const had = Object.prototype.hasOwnProperty.call(bot, "placeBlock"), orig = bot.placeBlock;
    const mine = async (ref, face, ...rest) => {
      const p = ref.position.plus(face), me = bot.entity.position;
      if (!inBox(p, MARGIN + 1)) throw new Error("outside the build");
      if (mateIn(p.x, p.y, p.z)) { team.away.set(`${p.x},${p.y},${p.z}`, { t: [p.x, p.y, p.z], until: now() + 6000 }); await nap(400); throw new Error("another bot stands there"); }
      if (face.y === 1 && Math.abs(p.x + 0.5 - me.x) < 0.8 && Math.abs(p.z + 0.5 - me.z) < 0.8) {
        for (let i = 0; i < 12 && bot.entity.position.y < p.y + 1; i++) await ticks();
        if (bot.entity.position.y < p.y + 1) throw new Error("no room to jump");
        await ticks();
      }
      const before = at(p.x, p.y, p.z); project.addTemp(p.x, p.y, p.z); steps?.push([p.x, p.y, p.z]);
      try { return await orig.call(bot, ref, face, ...rest); }
      finally { const d = at(p.x, p.y, p.z), i = project.cellAt(p.x, p.y, p.z); if (d && before && d.sid === before.sid) setTimeout(() => { if (at?.(p.x, p.y, p.z)?.sid === before.sid) project.dropTemp(p.x, p.y, p.z); }, 3000).unref?.(); else if (i >= 0 && project.bp.cells[i] && project.look(i, d, at) === 1 && project.want(i).name !== "air" && !project.want(i).props.flow) project.dropTemp(p.x, p.y, p.z); }
    };
    bot.placeBlock = mine; return () => { if (bot.placeBlock === mine) { if (had) bot.placeBlock = orig; else delete bot.placeBlock; } };
  }
  // The pathfinder's own goto() calls it arrived when the first few milliseconds of a search have found
  // nothing yet. With many bots sharing the time that is most of the time, so this waits for the real end.
  function follow(pf, goal) {
    let off = () => {};
    return new Promise((ok, no) => {
      const heard = { goal_reached: () => ok(), path_stop: () => no(new Error("stopped on the way")), goal_updated: g => { if (g !== goal) no(new Error("sent somewhere else on the way")); },
        path_update: r => { if (r.status === "noPath") no(new Error("no way there")); else if (r.status === "timeout") no(new Error("no way there found in time")); else if (r.status === "success" && !r.path.length) ok(); } };
      for (const e in heard) bot.on(e, heard[e]); off = () => { for (const e in heard) bot.removeListener(e, heard[e]); };
      pf.setGoal(goal);
    }).finally(() => off());
  }
  // When the pathfinder stops it moves the bot to the middle of whatever cell it is in, also when that
  // cell has no floor and the bot was only leaning over the edge. Up in the sky that is a long fall.
  function snapGuard() {
    const had = Object.prototype.hasOwnProperty.call(bot, "clearControlStates"), orig = bot.clearControlStates;
    const floor = (x, y, z) => [[-0.299, -0.299], [-0.299, 0.299], [0.299, -0.299], [0.299, 0.299]].some(([a, c]) => { const d = at(Math.floor(x + a), Math.floor(y - 0.01), Math.floor(z + c)); return !d || d.boxes.length > 0; });
    const inside = (x, y, z) => { for (const a of [-0.29, 0.29]) for (const c of [-0.29, 0.29]) for (const h of [0.05, 1]) { const X = x + a, Y = y + h, Z = z + c, d = at(Math.floor(X), Math.floor(Y), Math.floor(Z)); if (d?.boxes.some(k => X - Math.floor(X) > k[0] && X - Math.floor(X) < k[3] && Y - Math.floor(Y) > k[1] && Y - Math.floor(Y) < k[4] && Z - Math.floor(Z) > k[2] && Z - Math.floor(Z) < k[5])) return true; } return false; };
    const mine = (...a) => {
      const p = bot.entity?.position, x = p?.x, y = p?.y, z = p?.z, r = orig.apply(bot, a);
      if (p && !bot.entity.onGround) queueMicrotask(() => { if (p.y === y) { p.x = x; p.z = z; } });   // moved to the middle of the block while still dropping
      else if (p) queueMicrotask(() => { if ((p.x !== x || p.z !== z) && p.y === y && ((floor(x, y, z) && !floor(p.x, y, p.z)) || (inside(p.x, y, p.z) && !inside(x, y, z)))) { p.x = x; p.z = z; } });
      return r;
    };
    bot.clearControlStates = mine;
    return () => { if (bot.clearControlStates === mine) { if (had) bot.clearControlStates = orig; else delete bot.clearControlStates; } };
  }
  // All the time at the build: before the last bit of floor is gone from under it, with a long fall below,
  // the bot sneaks, which stops it at the edge. Also when it only drifts there slowly.
  function edgeGuard() {
    let low = false;
    const solid = (x, y, z) => { const d = at(Math.floor(x), Math.floor(y), Math.floor(z)); return !d || d.boxes.length > 0 || d.fluid; }, R = [[-0.12, -0.12], [-0.12, 0.12], [0.12, -0.12], [0.12, 0.12]];
    // Does it stand on something after the next step, or land at most four blocks down with the speed it has now? A ledge below is no help to a bot that runs past it.
    const safe = (p, v) => {
      let x = p.x + v.x, y = p.y, z = p.z + v.z, vx = v.x * 1.8, vz = v.z * 1.8, vy = 0; if (R.some(([a, c]) => solid(x + a, y - 0.01, z + c))) return true;
      while (y > p.y - 4) { vy = (vy - 0.08) * 0.98; vx *= 0.93; vz *= 0.93; if (!solid(x + vx, y + 0.1, z + vz)) { x += vx; z += vz; } y += vy; if (R.some(([a, c]) => solid(x + a, y, z + c))) return true; }
      return false;
    };
    const edge = () => { const e = bot.entity, p = e?.position, v = e?.velocity; return !!(p && v && at && e.onGround && inBox(p, 8)) && !safe(p, v); };
    // The same for a jump: does it come down on something? What it jumps for may be gone by now.
    // Both with a good run-up and with hardly any: from a crouch at the edge it gets half a block far.
    const lands = () => flies(1) && flies(0) && (!bot.getControlState("sprint") || flies(3)), flies = run => {
      const { position: p, velocity: v, yaw } = bot.entity, go = (run ? 0.02 : 0.006) * (bot.getControlState("forward") - bot.getControlState("back")), ax = -Math.sin(yaw) * go, az = -Math.cos(yaw) * go; if (!at || !inBox(p, 8)) return true;
      let { x, y, z } = p, vx = run ? v.x * 1.8 + ax * 5 * run : v.x + ax, vz = run ? v.z * 1.8 + az * 5 * run : v.z + az, vy = 0.42; const free = (a, b, c) => !solid(a, b + 0.1, c) && !solid(a, b + 1.1, c);
      while (y > p.y - 4) {
        if (free(x + vx + Math.sign(vx) * 0.28, y, z)) x += vx; else vx = 0; if (free(x, y, z + vz + Math.sign(vz) * 0.28)) z += vz; else vz = 0;
        y += vy; vy = (vy - 0.08) * 0.98; vx = vx * 0.91 + ax; vz = vz * 0.91 + az; if (vy < 0 && R.some(([a, c]) => solid(x + a, y, z + c))) return true;
      }
      return false;
    };
    // Whoever lets go of sneaking at an edge (the end of a step, the pathfinder) doesn't get it before the next look: one tick upright is enough to slip off.
    const set_ = bot.setControlState, guarded = (key, on) => { if (key === "sneak" && !on && bot.getControlState("sneak") && edge()) { low = true; return; } if (key === "sneak" && on) low = false; if (key === "jump" && on && bot.entity?.onGround && !lands()) on = false; set_.call(bot, key, on); };
    bot.setControlState = guarded;
    const watch = () => {
      if (!bot.entity?.onGround) return; const e = edge(); if (bot.getControlState("jump") && !lands()) set_.call(bot, "jump", false);
      if (e && !bot.getControlState("sneak")) { set_.call(bot, "sneak", true); low = true; } else if (!e && low) { low = false; set_.call(bot, "sneak", false); }
      // Sneaking alone doesn't hold it when there is a block close by at another height, so with the very last bit of floor it stops walking too.
      if (e) {
        const { position: p, velocity: v, yaw } = bot.entity, go = 0.04 * (bot.getControlState("forward") - bot.getControlState("back")), x = p.x + v.x - Math.sin(yaw) * go, z = p.z + v.z - Math.cos(yaw) * go;
        // Not once it is past it, on the way down to a ledge: there the run it has is what gets it there.
        const on = (x, z, r) => [[-r, -r], [-r, r], [r, -r], [r, r]].some(([a, c]) => solid(x + a, p.y - 0.01, z + c));
        if (on(p.x, p.z, 0.29) && !on(x, z, 0.25)) { v.x = v.z = 0; for (const k of ["forward", "back", "left", "right", "jump"]) if (bot.getControlState(k)) set_.call(bot, k, false); }
      }
    };
    bot.on("physicsTick", watch);
    return () => { bot.removeListener("physicsTick", watch); if (bot.setControlState === guarded) bot.setControlState = set_; if (low) try { set_.call(bot, "sneak", false); } catch {} };
  }
  // Both for as long as this bot builds: the pathfinder also moves it a moment after a walk. After a restart
  // the runner is there before the bot is in the world, and Mineflayer adds its controls only then.
  let guards = null; const hookUp = () => { if (guards || !bot.entity || typeof bot.setControlState !== "function" || typeof bot.clearControlStates !== "function") return; unhook(); guards = [snapGuard(), edgeGuard()]; };
  const unhook = () => { bot.removeListener?.("spawn", hookUp); bot.removeListener?.("physicsTick", hookUp); }, unguard = () => { unhook(); for (const f of guards || []) f(); guards = null; };
  hookUp(); if (!guards) { bot.on("spawn", hookUp); bot.on("physicsTick", hookUp); }
  async function walk(goal, { ms = 20000, think = 2500, edits = true } = {}) {
    if (settings().noHelpers) edits = false; check(); const pf = bot.pathfinder; if (!pf) throw new Error("no pathfinder on this bot");
    const m = rules(), before = pf.movements; m.canDig = !!edits; m.allow1by1towers = edits === true; const sc = m.scafoldingBlocks; if (edits !== true) m.scafoldingBlocks = [];
    const isEnd = goal.isEnd; goal.isEnd = n => (!n.toBreak && n.y > bot.entity.position.y + 0.6 ? false : isEnd.call(goal, n));
    let t, stop, poll; const think0 = pf.thinkTimeout, tick0 = pf.tickTimeout, restore = edits ? watchPlacing() : null;
    pf.thinkTimeout = think; team.planning.add(pf); for (const p of team.planning) p.tickTimeout = Math.max(5, Math.floor(24 / team.planning.size));   // light on the host, however many bots
    const planned = () => { team.planning.delete(pf); }; bot.once("path_update", r => { if (r?.status !== "partial") planned(); });
    pf.setMovements(m);
    try {
      const go = follow(pf, goal); go.catch(() => {});
      await Promise.race([go, new Promise((_, no) => { t = setTimeout(() => no(new Error("walking took too long")), Math.max(ms, think * 3)); }),
        new Promise((_, no) => { stop = () => no(fail("stopped", { cancelled: true })); aborts.add(stop); poll = setInterval(() => { if (held()) no(fail("interrupted", { hold: true })); }, 250); })]);
    } finally {
      clearTimeout(t); clearInterval(poll); planned(); aborts.delete(stop); restore?.(); m.scafoldingBlocks = sc;
      try { pf.setGoal(null); bot.clearControlStates?.(); } catch {}
      pf.thinkTimeout = think0; pf.tickTimeout = tick0; if (before && before !== m) try { pf.setMovements(before); } catch {}
    }
  }
  const plainWalk = (goal, label, ms) => walk(goal, { ms: ms || 60000, think: 5000, edits: false });

  // ---- Getting there
  // home (null: this bot's /home is at storage): a bot whose only home is at a build. See crew.js.
  //   own(): that home is at this build · homeless(): it still has to save one here · settleIn(io): does that · lost(): /home didn't lead here
  const own = () => !!home?.own(), backCommand = () => own() ? settings().homeCommand || "/home" : settings().returnCommand;
  const tripIo = () => ({ interrupted: () => !active || !bot.entity, say: t => { state.detail = t; } });
  async function teleport(cmd) {
    const ok = await lib("teleport").teleportStill(bot, cmd, { waitMs: (settings().returnWaitSeconds + 15) * 1000, interrupted: () => !active, say: (t, k) => notify(`Base building: ${t}`, k) });
    if (ok) try { await Promise.race([bot.waitForChunksToLoad?.(), nap(8000)]); } catch {}
    return ok;
  }
  // Leaving a build far from storage: only a bot that stays there can let the others back in. So the last
  // one waits for another to come back, unless a command brings it there. While new bots are still on
  // their way (team.coming), somebody stays in any case.
  const ways = () => team.ways ||= new Map();   // bot -> its command to the build works or not
  const relief = () => team.relief ||= new Set();   // bots that want to leave but are the last one there
  const letting = () => travel.letting;   // bots that let another one in right now, one at a time
  // Servers without /home or /tpa: it goes for materials on foot and walks back. Only where walking gets
  // it there and back: in the overworld, or with the chests in the same world and near enough.
  const usable = cmd => cmd && !lib("teleport").missing(bot, cmd) ? cmd : null;
  const hikeMax = () => settings().hikeMax ?? 5000;
  const onFoot = () => hikeMax() > 0 && (team.size() < 2 || !settings().bringBots || !usable(settings().tpaCommand)) && (settings().alone ? travel.worldOf(bot) === "overworld" : storageWalk());
  const canReturn = () => !!usable(backCommand()) && ways().get(id) !== false || (settings().bringBots && !!usable(settings().tpaCommand) && hosts().length > 0);
  const hosts = () => [...team.sites].filter(([b, o]) => b !== id && o.bot.entity && o.name && gap(o.bot.entity.position, o.bot) <= 24).map(([b, o]) => ({ ...o, id: b }));
  function mayLeave() {
    if (!bot.entity || gap(bot.entity.position) > 24) return true;
    if (team.coming?.() && !hosts().length) return false;
    if (storageClose()) return true;
    if (letting().has(id)) return false;
    const s = settings(), works = usable(backCommand()) ? ways().get(id) ?? (own() || undefined) : false;
    if (onFoot()) return true;
    return !!works || (s.bringBots && hosts().length > 0) || (works === undefined && team.size() < 2);
  }
  function leave() { if (!mayLeave()) { relief().add(id); return false; } relief().delete(id); team.sites.delete(id); return true; }
  async function stay() {
    if (team.coming?.() && !hosts().length) set("waiting", "for the new bots, to let them in"); else if (team.size() > 1 && settings().bringBots) set("waiting", "for another bot to come back, so that somebody can let it in again"); else set("waiting", "This bot can't get back here if it goes for materials. Add a second bot, or set a command to the build, such as /warp build.", "alert");
    await holdSafely(); await nap(4000);
  }
  const settleSpot = () => { const p = bot.entity.position; return { x: Math.floor(Math.max(box.x1 - 3, Math.min(p.x, box.x2 + 3))), y: null, z: Math.floor(Math.max(box.z1 - 3, Math.min(p.z, box.z2 + 3))) }; };
  async function getThere() {
    if (gap(bot.entity.position) <= 24) { tpTries = 0; return true; }
    const s = settings(), far = () => Math.round(gap(bot.entity.position)), knows = ways(), cmd = backCommand();
    if (far() > s.walkMax) {
      if (usable(cmd) && (knows.get(id) !== false || tpTries % 4 === 3)) { set("going there", cmd); const went = await teleport(cmd); check(); knows.set(id, far() <= s.walkMax); if (went && own() && far() > s.walkMax) home.lost(); }
      // A bot already at the build lets it in. It saves no home there: with a second home, many servers
      // answer a plain /home with a list, and then no trip home works any more.
      if (far() > s.walkMax && s.bringBots && usable(s.tpaCommand)) {
        const free = () => hosts().find(h => !letting().has(h.id)), until = now() + 90000 * napScale;
        while (active && !free() && hosts().length && now() < until) { set("going there", "waiting for its turn to teleport over"); await nap(500); }
        check(); const host = free();
        if (host) { set("going there", `asking ${host.name} to let it teleport over`); await travel.visit(bot, id, host, s, tripIo()); check(); }
      }
      // No command and nobody to let it in: on foot, if that isn't too far.
      if (far() > s.walkMax && far() <= hikeMax()) {
        set("going there", `walking to the build, ${far()} blocks`, "info"); const to = settleSpot(), r = await lib("hike").hike(bot, to, { within: 12, quiet: 64, limit: hikeMax() + 200, interrupted: tripIo().interrupted, say: t => { state.detail = t; }, goals }); check();
        if (!r.ok) log("info", `couldn't walk to the build: ${r.why}`); else if (gap(bot.entity.position) <= 24) { tpTries = 0; return true; }
      }
      tpTries++;
      if (far() > s.walkMax) { set("can't get there", s.bringBots ? "Couldn't get to the build. Take one bot there yourself, and it lets the others in with /tpa. Or set a command to the build, such as /warp build." : "Couldn't get to the build. Set a command to the build, such as /warp build, or take the bot there.", "alert"); const alone = !hosts().length, end = now() + Math.min(120000, 15000 * tpTries) * napScale; while (active && now() < end && !(alone && s.bringBots && hosts().length)) await nap(1000); return false; }
    }
    set("going there", "walking to the build");
    const c = [(box.x1 + box.x2) / 2, (box.z1 + box.z2) / 2], me = bot.entity.position, x = Math.max(box.x1 - 2, Math.min(me.x, box.x2 + 2)), z = Math.max(box.z1 - 2, Math.min(me.z, box.z2 + 2));
    await walk(new goals.GoalNearXZ(Math.floor(x + Math.sign(c[0] - x)), Math.floor(z + Math.sign(c[1] - z)), 6), { ms: 60000 + gap(me) * 1500, think: 6000, edits: false });
    return true;
  }

  // ---- One block at a time
  const cost = d => Math.hypot(...d);
  const feet = () => { const p = bot.entity.position; return [p.x, p.y, p.z]; };
  const blockAt = t => bot.blockAt(new Vec3(...t));
  async function waitFor(test, ms = 1200) { const end = now() + ms * napScale; while (now() < end) { if (test()) return true; await ticks(); } return test(); }
  // Bots of the same build: known exactly, so they stay out of each other's way.
  const mateIn = (x, y, z) => { for (const [b, o] of team.sites) if (b !== id && o.bot.entity) { const q = o.bot.entity.position; if (place.overlaps([q.x, q.y, q.z], [x, y, z])) return true; } return false; };
  const someoneIn = t => mateIn(...t) || Object.values(bot.entities || {}).some(e => e !== bot.entity && e.position && (e.type === "player" || e.type === "mob" || e.type === "hostile" || e.type === "animal") && place.overlaps([e.position.x, e.position.y, e.position.z], t));
  const someoneOn = t => mateIn(t[0], t[1] + 1, t[2]) || Object.values(bot.entities || {}).some(e => e !== bot.entity && e.type === "player" && e.position && place.overlaps([e.position.x, e.position.y - 0.5, e.position.z], t));
  async function aim(p, look) {
    if (look) await bot.look(look[0], look[1], true); else await bot.lookAt(new Vec3(...p), true);
    await ticks(1);   // a look reaches the server with the next tick
  }
  // Put item at t the way plan says. Returns true when the block changed.
  async function put(t, item, plan) {
    if (!await hold(item)) return false;
    const before = at(...t)?.sid, ref = blockAt(plan.ref); if (!ref) return false;
    project.ours.add(...t);   // before it goes out: the other bots may see the block first
    if (plan.sneak) { bot.setControlState("sneak", true); await ticks(1); }
    try {
      await aim(plan.point, plan.look);
      bot._genericPlace(ref, new Vec3(...DIRS[plan.face]), { forceLook: "ignore", delta: new Vec3(...plan.cursor), swingArm: "right" }).catch(() => {});
      const ok = await waitFor(() => at(...t)?.sid !== before); if (plan.tier >= 2) { if (ok) team.blind.ok++; else team.blind.bad++; }
      lib.report(bot, ok ? "click-ok" : "click-ignored", "place"); return ok;
    } finally { if (plan.sneak) bot.setControlState("sneak", false); }
  }
  async function useOn(t, faces = null) {
    const s = place.sight(at, feet(), t, { faces }), b = blockAt(t); if (!s || !b) return false;
    await aim(s.point); await bot.activateBlock(b, new Vec3(...DIRS[s.face]), new Vec3(...s.cursor)); return true;
  }
  // A piece of floor over nothing: not while another bot is right beside it or coming along, as it may step on it.
  function crossing([x, y, z]) {
    if (!at(x, y - 1, z)?.empty || at(x, y, z)?.empty || !(at(x, y + 1, z)?.empty || project.isTemp(x, y + 1, z) || /door$|_carpet$/.test(at(x, y + 1, z)?.name))) return false;
    const k = `${x},${y},${z}`; for (const [b, set] of team.paths) if (b !== id && set.has(k)) return true;   // on somebody's way right now
    return [...team.sites].some(([b, o]) => { const q = b !== id && o.bot.entity?.position, v = o.bot.entity?.velocity; if (!q || q.y < y - 1.1 || q.y > y + 2.3) return false; const r = v && Math.hypot(v.x, v.z) > 0.05 ? (q.y > y ? 4 : 2.5) : q.y > y ? 0.9 : 0; return Math.abs(q.x - x - 0.5) < r && Math.abs(q.z - z - 0.5) < r; });
  }
  async function digOut(t) {
    const hole = at(t[0], t[1] - 1, t[2])?.empty && t.join(","), reserve = ms => hole && team.holes.set(hole, now() + ms); reserve(5000);   // nobody sets out over it from now on until it is closed again
    if (crossing(t)) team.away.set(t.join(","), { t, r: 2.4, until: now() + 6000 });   // whoever is there steps aside
    for (let n = 0; n < 10 && crossing(t); n++) await nap(250); if (crossing(t)) { team.holes.delete(hole); return false; } reserve(2500);
    // A wall that is opened may be what somebody is about to step down onto.
    if (!project.isTemp(...t) && now() < breakOut && [...team.sites].some(([b, o]) => { const p = b !== id && o.bot.entity?.position; return p && Math.abs(p.x - t[0] - 0.5) < 3 && Math.abs(p.z - t[2] - 0.5) < 3 && p.y > t[1] - 1 && p.y < t[1] + 6; })) { team.holes.delete(hole); return false; }
    const d = at(...t), b = blockAt(t); if (!d || d.air) { if (d) project.dropTemp(...t); return true; }
    if (!bot.canDigBlock(b)) return false;
    const s = place.sight(at, feet(), t, { reach: project.isTemp(...t) ? TAKE : REACH }); if (!s) return false;
    let tool = null; try { tool = bot.pathfinder.bestHarvestTool(b); } catch {}
    if (tool && tool !== bot.heldItem && (tool.type !== bot.heldItem?.type)) await bot.equip(tool, "hand");
    const limit = setTimeout(() => { try { bot.stopDigging?.(); } catch {} }, 20000);
    // By hand this takes seconds: it stays closed off for as long as it takes, and whoever steps onto it all the same comes first.
    let gaveWay = false; const keep = hole ? setInterval(() => { reserve(2500); if (!gaveWay && crossing(t)) { gaveWay = true; try { bot.stopDigging?.(); } catch {} } }, 50) : null;
    try { await bot.dig(b, true, new Vec3(...DIRS[s.face])); }
    catch (e) { if (gaveWay) { team.holes.delete(hole); await nap(300); return at(...t)?.sid !== d.sid; } log("debug", `digging: ${e.message}`); lib.report(bot, "dig-failed"); return at(...t)?.sid !== d.sid; } finally { clearTimeout(limit); clearInterval(keep); }
    const ok = await waitFor(() => at(...t)?.sid !== d.sid); if (ok && now() < breakOut && !project.isTemp(...t)) project.openUp(...t); if (ok) { state.dug++; lib.report(bot, "dig-ok"); }
    if (ok && project.isTemp(...t)) project.dropTemp(...t);
    return ok;
  }
  const maxTier = () => team.blind.bad < 3 || team.blind.ok > team.blind.bad * 4 ? 3 : 1;

  // What the block at cell i needs next, from where the feet are: { do, ... }, or null when it can't be
  // done from here. from: feet position; dry: only ask whether it can be done.
  const inSealed = (p, m) => project.sealedAt(p.map(v => Math.floor(v + 0.01)), m);
  function nextStep(i, from, reach = REACH) {
    const t = project.pos(i), w = project.want(i), d = at(...t); if (!d) return null;
    if (project.look(i, d, at) === 1) return { do: "done" };
    // What closes a part off goes in from outside, once everybody is out of there.
    if (project.phase(i) === PHASE.close && inSealed(from)) return null;
    if (project.phase(i) === PHASE.close) for (const [b, o] of team.sites) if (b !== id && o.bot.entity && inSealed([o.bot.entity.position.x, o.bot.entity.position.y, o.bot.entity.position.z])) return null;
    const f = project.facts, digIt = () => { const s = canDigFrom(from, t, reach); return s ? { do: "dig", t } : null; };
    const crop = !project.ours.has(...t) && project.guarded(at, t);   // somebody's crop: left alone unless the build may dig it
    // Water or lava beside a cell that gets opened is shut off first, else it runs in.
    if (w.name === "air") {
      if (d.fluid) { if (w.props.flow) return { do: "done" }; const fl = filler(); if (!fl) return { do: "need", item: fillerFor() || fillerNames()[0] }; return fill(from, t, fl.name, true); }
      if ((crop || !d.natural) && !project.ours.has(...t)) return { do: "blocked", d: crop || d };
      const wet = Object.values(DIRS).map(([a, b, c]) => [t[0] + a, t[1] + b, t[2] + c]).find(n => { const x = at(...n), q = project.wantAt(...n); return x?.fluid && !(q && (q.name === "water" || q.name === "lava")); });
      if (wet) { const fl = filler(); if (!fl) return { do: "need", item: fillerFor() || fillerNames()[0] }; const o = project.wantAt(...wet); const p = fill(from, wet, fl.name, !!o); if (p) return p; }
      return digIt();
    }
    const [[item] = []] = itemsOf(w, project.registry); if (crop && !d.replaceable && d.name !== w.name) return { do: "blocked", d: crop };
    if (w.name === "farmland" || w.name === "dirt_path") {
      if (/^(dirt|grass_block|coarse_dirt|dirt_path)$/.test(d.name)) {
        const above = at(t[0], t[1] + 1, t[2]); if (above && !above.air) { const u = [t[0], t[1] + 1, t[2]], s = above.empty && !above.fluid && project.ours.has(...u) && canDigFrom(from, u, reach); return s ? { do: "dig", t: u } : null; }   // trampled under its plant
        const re = w.name === "farmland" ? TOOLS.hoe : TOOLS.shovel; if (!items().some(x => re.test(x.name))) return { do: "need", tool: w.name === "farmland" ? "hoe" : "shovel" };
        return place.sight(at, from, t, { faces: ["up"], reach }) ? { do: "till", t, re } : null;
      }
    }
    if (w.name === "water" || w.name === "lava") {
      if (!d.replaceable) return d.natural || project.ours.has(...t) ? digIt() : { do: "blocked", d };
      if (!carried(item)) return { do: "need", item };
      return pourFrom(from, t, reach) ? { do: "pour", t, item } : null;
    }
    if (d.name === w.name && !d.replaceable) {        // the right block, not finished or turned wrong
      if (/_slab$/.test(w.name) && w.props.type === "double" && d.props.type !== "double") { if (!carried(item)) return { do: "need", item }; const s = place.sight(at, from, t, { faces: [d.props.type === "bottom" ? "up" : "down"] }); return s ? { do: "put", t, item, plan: { ref: t, face: s.face, cursor: s.cursor, point: s.point, tier: 0, sneak: false, look: null } } : null; }
      if (/candle$/.test(w.name) && Number(d.props.candles) < Number(w.props.candles)) { if (!carried(item)) return { do: "need", item }; const s = place.sight(at, from, t); return s ? { do: "put", t, item, plan: { ref: t, face: s.face, cursor: s.cursor, point: s.point, tier: 0, sneak: false, look: null } } : null; }
      const click = w.name === "repeater" ? d.props.facing === w.props.facing && d.props.delay !== w.props.delay : w.name === "comparator" ? d.props.facing === w.props.facing && d.props.mode !== w.props.mode
        : /_trapdoor$|_fence_gate$/.test(w.name) && !/^iron_/.test(w.name) ? (!/_trapdoor$/.test(w.name) || (d.props.facing === w.props.facing && d.props.half === w.props.half)) && d.props.open !== w.props.open : false;
      if (click) return place.sight(at, from, t) ? { do: "click", t } : null;
      return digIt();
    }
    if (!d.replaceable || (d.name === "snow" && d.props.layers !== "1")) {
      if (project.ours.has(...t) || (d.natural && project.clear) || (w.name === "farmland" && d.name === "dirt")) return digIt();
      return { do: "blocked", d };
    }
    const put_ = w.name === "farmland" || w.name === "dirt_path" ? "dirt" : item; if (!put_) return { do: "blocked", d: { name: w.name } };
    if (!carried(put_)) return { do: "need", item: put_ };
    const o = place.partnerOf(w, t), other = o && at(...o), pair = other && other.name === w.name && other.props.type === "single" && other.props.facing === w.props.facing ? o : null;
    // The second half of a bed, door or tall plant needs its place too: a helper block there goes first.
    const h = /_bed$/.test(w.name) ? DIRS[w.props.facing] : w.props.half === "lower" ? [0, 1, 0] : null, u = h && [t[0] + h[0], t[1] + h[1], t[2] + h[2]];
    if (u && project.isTemp(...u) && !at(...u)?.empty) { const s = canDigFrom(from, u, reach); return s ? { do: "dig", t: u } : null; }
    const wf = f.of(w.name === "farmland" ? "dirt" : w.name, w.props) || { boxes: [[0, 0, 0, 1, 1, 1]] };
    const plan = place.plan(at, from, t, w.name === "farmland" ? { name: "dirt", props: {} } : w, wf, { maxTier: maxTier(), partner: pair, reach });
    return plan ? { do: "put", t, item: put_, plan } : null;
  }
  function fill(from, t, item, helper, reach = REACH) { const p = place.plan(at, from, t, { name: item, props: {} }, { boxes: [[0, 0, 0, 1, 1, 1]] }, { maxTier: maxTier(), reach }); return p ? { do: "put", t, item, plan: p, helper, filler: true } : null; }
  // Digging a block it stands on is fine only when there is something right below to land on.
  function canDigFrom(from, t, reach = REACH) {
    if (reach > REACH && Math.hypot(t[0] + 0.5 - from[0], t[1] + 0.5 - from[1] - place.EYE, t[2] + 0.5 - from[2]) > 5.05) return null;   // Mineflayer's own limit
    const fy = Math.floor(from[1] - 0.01), over = () => { for (let y = fy; y > t[1]; y--) if (!at(t[0], y, t[2])?.empty) return false; return true; };   // also while it is still dropping onto it
    const under = fy >= t[1] && fy < t[1] + 5 && over() && Math.abs(from[0] - t[0] - 0.5) < 0.8 && Math.abs(from[2] - t[2] - 0.5) < 0.8;
    if (under) { const b = at(t[0], t[1] - 1, t[2]); if (!b || b.empty || b.fluid || !(Math.abs(from[0] - t[0] - 0.5) < 0.3 && Math.abs(from[2] - t[2] - 0.5) < 0.3)) return null; }
    return someoneOn(t) ? null : place.sight(at, from, t, { reach });
  }
  // A bucket goes where the server sees the bot looking: at a side of a block beside the cell.
  function pourFrom(from, t, reach = REACH) {
    if (place.overlaps(from, t)) return null;
    for (const [face, [nx, ny, nz]] of Object.entries(DIRS)) { const r = [t[0] - nx, t[1] - ny, t[2] - nz], d = at(...r); if (!d || d.empty || d.fluid || d.interactive || d.props.waterlogged !== undefined) continue; const s = place.sight(at, from, r, { faces: [face], reach }); if (s) return s; }
    return null;
  }
  async function doStep(i, s) {
    if (s.do === "done") return true;
    if (s.do === "dig") {
      const m = crossing(s.t); if (m) { team.away.set(s.t.join(","), { t: s.t, r: 2.4, until: now() + 6000 }); return null; }
      return digOut(s.t);
    }
    if (s.do === "put") {
      if (someoneIn(s.t) && project.facts.of(s.item)?.boxes.length !== 0) { team.away.set(s.t.join(","), { t: s.t, until: now() + 6000 }); return null; }
      const ok = await put(s.t, s.item, s.plan); if (ok) { state.placed++; if (s.helper) { const k = project.cellAt(...s.t); if (k < 0 || !project.bp.cells[k] || project.want(k).name === "air" || project.want(k).props.flow || project.look(k, at(...s.t), at) !== 1) { project.addTemp(...s.t); steps?.push([...s.t]); } } } return ok;
    }
    if (s.do === "till") { const tool = items().find(x => s.re.test(x.name)); await bot.equip(tool, "hand"); const was = at(...s.t).sid; return await useOn(s.t, ["up"]) && waitFor(() => at(...s.t)?.sid !== was); }
    if (s.do === "click") { const was = at(...s.t).sid; await holdNothing(); return await useOn(s.t) && waitFor(() => at(...s.t)?.sid !== was); }
    if (s.do === "pour") { const p = pourFrom(feet(), s.t); if (!p || !await hold(s.item)) return false; await aim(p.point); await ticks(1); const was = at(...s.t).sid; bot.activateItem(); return waitFor(() => at(...s.t)?.sid !== was); }
    return false;
  }
  const holdNothing = async () => { try { if (bot.heldItem) await lib("hands").holdSafe(bot, {}); } catch {} };
  // Work on one cell until it's right. "ok" | "fail" | "need" | "far" | "wait"
  async function work(i) {
    project.claim(i, id); const part = project.phase(i);
    for (let n = 0; n < 8; n++) {
      check(); if (project.status[i] === 3 || project.phase(i) !== part) return "ok";   // the rock is out, the rest comes later
      const s = nextStep(i, feet());
      if (!s) return n ? "ok" : "far";
      if (s.do === "done") return "ok";
      if (s.do === "need") { empty.set(s.item || s.tool, now()); return "need"; }
      if (s.do === "blocked") { project.blocked(i, s.d); return "ok"; }
      const r = await doStep(i, s); if (r === null) return "wait";
      if (!r) { state.failed++; project.failed(i, `the server didn't take ${s.do === "put" ? words(s.item) : s.do === "dig" ? "digging" : "a click"}`); return "fail"; }
      await pace("click", 50);
    }
    project.failed(i, "it kept coming out wrong"); return "fail";
  }

  // ---- Which cell next
  const canDo = (i, has = carried) => { const w = project.want(i); if (w.name === "air") return true; const [[item] = []] = itemsOf(w, project.registry); const soil = w.name === "farmland" || w.name === "dirt_path", x = soil ? "dirt" : item;
    if (soil && /^(dirt|grass_block)$/.test(at(...project.pos(i))?.name)) return items().some(t => (w.name === "farmland" ? TOOLS.hoe : TOOLS.shovel).test(t.name));
    if (has(x)) return true; const d = at(...project.pos(i)); return !d || !d.replaceable && !d.fluid && d.name !== w.name || d.name === w.name && !/_slab$|candle$/.test(w.name); };
  const skip = new Map();   // cells it couldn't get to itself just now
  function choices() {
    const t = now(), me = feet(), list = [], have = new Map(), has = n => { if (!have.has(n)) have.set(n, carried(n)); return have.get(n); };
    const inside = [...team.sites.values()].some(o => o.bot.entity && inSealed([o.bot.entity.position.x, o.bot.entity.position.y, o.bot.entity.position.z]));
    for (const i of project.frontier()) {
      if (inside && project.phase(i) === PHASE.close) continue;   // somebody is still in there
      if (project.claimed(i, id) || project.resting(i) || (skip.get(i) || 0) > t) continue;
      if (!canDo(i, has)) continue;
      const p = project.pos(i); list.push({ i, p, dist: Math.hypot(p[0] + 0.5 - me[0], (p[1] + 0.5 - me[1] - 1) * 1.2, p[2] + 0.5 - me[2]), crowd: project.ahead(i) * 4 });
    }
    // Bots spread out: cells close to another bot of this build count as further away.
    for (const [b, o] of team.sites) if (b !== id && o.bot.entity) { const q = o.bot.entity.position; for (const x of list) if (Math.hypot(x.p[0] - q.x, x.p[1] - q.y, x.p[2] - q.z) < 6) x.crowd += 5; }
    return list.sort((a, b) => a.dist + (a.crowd || 0) - b.dist - (b.crowd || 0));
  }
  const near6 = p => Object.values(DIRS).map(([a, b, c]) => [p[0] + a, p[1] + b, p[2] + c]);
  // Can anything be done at this cell yet: is there a side to click, or an open side to dig from?
  function open(i, p) { const d = at(...p); if (!d) return false; return d.replaceable || d.air ? near6(p).some(q => { const x = at(...q); return x && !x.empty && !x.fluid && !x.replaceable; }) : near6(p).some(q => { const x = at(...q); return x && x.empty; }); }
  // Nothing to build against: the way through the air from the cells wanted to the nearest block, and
  // of that way the first cell that can be filled. -> { p, i } | null
  function bridge(list) {
    const from = new Map(), q = []; for (const c of list.slice(0, 40)) { const k = c.p.join(","); if (!from.has(k)) { from.set(k, null); q.push(c.p); } }
    for (let k = 0; k < q.length && k < 6000; k++) { const p = q[k]; for (const n of near6(p)) { const d = at(...n); if (!d) continue; if (!d.empty && !d.fluid && !d.replaceable) return k < list.length && from.get(p.join(",")) === null ? null : p; const x = n.join(","); if (from.has(x) || !inBox({ x: n[0], y: n[1], z: n[2] }, MARGIN) || !d.replaceable) continue; from.set(x, p); q.push(n); } }
    return null;
  }
  async function bridgeOver(list) {
    const p = bridge(list), b = team.bridge; if (!p) return false; const fl = filler(); if (!fl) { empty.set("filler", now()); return false; }
    if (b && b.id !== id && b.until > now() && Math.hypot(b.p[0] - p[0], b.p[1] - p[1], b.p[2] - p[2]) < 6) return false;   // one bot at a time bridges to the same spot
    team.bridge = { id, p, until: now() + 15000 };
    set("building", "putting helper blocks out to build from");
    // A cell the plan fills anyway gets its own block, not a helper.
    const real = project.cellAt(...p), own = real >= 0 && project.want(real)?.name !== "air" && project.bp.cells[real] ? () => { const s = nextStep(real, feet()); return s?.do === "put" ? s : null; } : () => null;
    const go = () => own() || fill(feet(), p, fl.name, true);
    if (!go()) try { await approach([{ p, i: 0 }], (_, f) => !!fill(f, p, fl.name, true, REACH - 0.3)); } catch (e) { if (e.cancelled || e.hold) throw e; log("debug", `helper block at ${p}: ${e.message}`); await nap(1000); return false; }
    const s = go(); return !!s && await doStep(0, s) === true;
  }
  // The cell it stands in: the one whose floor carries it, also when it hangs over an edge a little.
  function footCell() {
    const p = bot.entity.position, x = Math.floor(p.x), z = Math.floor(p.z), y = Math.floor(p.y) + (p.y - Math.floor(p.y) > 0.3 ? 1 : 0); if (place.stand(at, x, y, z)) return [x, y, z];
    const near = Object.values(DIRS).concat([[1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1]]).filter(d => !d[1]).map(([a, , c]) => [x + a, y, z + c]).filter(q => Math.abs(p.x - q[0] - 0.5) < 0.85 && Math.abs(p.z - q[2] - 0.5) < 0.85 && place.stand(at, ...q));
    return near.sort((a, b) => Math.hypot(p.x - a[0] - 0.5, p.z - a[2] - 0.5) - Math.hypot(p.x - b[0] - 0.5, p.z - b[2] - 0.5))[0] || [x, y, z];
  }
  const footing = () => footCell().join(",");
  const settle = async () => { if (!bot.entity.onGround) await waitFor(() => bot.entity.onGround, 800); const p = bot.entity.position, [a, , c] = footCell(), x = a + 0.5, z = c + 0.5; if (Math.hypot(p.x - x, p.z - z) > 0.12) try { await lib("open").straightWalk(bot, new Vec3(x, p.y, z), 1200); } catch {} };
  // Up from a floor of bottom slabs a jump doesn't reach the top of a whole block. So the slab under the
  // feet is doubled first. The plan wants a single one there, so it gets put right again later.
  const slabs = new Set(project.bp.palette.filter(w => w && /_slab$/.test(w.name) && w.props.type === "bottom").map(w => w.name)), slabName = [...slabs][0];
  async function lift() {
    await settle(); const [x, y, z] = footCell(), t = [x, y - 1, z], d = at(...t), ref = blockAt(t); if (!d || !/_slab$/.test(d.name) || d.props.type !== "bottom") return;
    if (!await hold(d.name)) throw new Error("no slab in hand");
    if (someoneIn(t)) { team.away.set(t.join(","), { t, until: now() + 6000 }); throw new Error("another bot stands there too"); }   // it would end up inside the block
    await bot.look(bot.entity.yaw, -Math.PI / 2, true); let up = () => {}; bot.setControlState("jump", true);
    try {
      for (let n = 0; n < 12 && bot.entity.position.y < y + 0.02; n++) await ticks(1);
      if (bot.entity.position.y < y) throw new Error("no room to jump");
      check(); if (project.finished()) throw new Error("nothing left to climb for");
      up = project.raise(...t); bot._genericPlace(ref, new Vec3(0, 1, 0), { forceLook: "ignore", delta: new Vec3(0.5, 0.5, 0.5), swingArm: "right" }).catch(() => {});
      bot.setControlState("jump", false);
      if (!await waitFor(() => at(...t)?.props.type === "double")) throw new Error("couldn't double the slab");
    } finally { bot.setControlState("jump", false); if (at?.(...t)?.props.type === "double") up(); else setTimeout(up, 3000).unref?.(); }   // a slow server may still do it
    await waitFor(() => bot.entity.onGround, 1000);
  }
  function slabAt(from, t, name) { const p = place.plan(at, from, t, { name, props: { type: "bottom" } }, { boxes: [[0, 0, 0, 1, 0.5, 1]] }, { maxTier: maxTier() }); return p ? { do: "put", t, item: name, plan: p, helper: true } : null; }
  // One block further over nothing: sneak out over the edge, put a block against the one underneath, step on it.
  async function bridgeStep(x, y, z, dx, dz) {
    const t = [x, y - 1, z]; await settle();
    // From a floor of slabs the bot stands too low for a whole block beside it, so there it goes on with slabs.
    const low = bot.entity.position.y < y - 0.2 && at(x - dx, y - 1, z - dz)?.name, fl = low ? items().find(i => i.name === low && slabs.has(low)) : filler();
    if (at(...t)?.empty) {
      if (!fl) throw new Error("no helper block"); if (!await hold(fl.name)) throw new Error("no helper block in hand");
      const out = () => (bot.entity.position.x - x - 0.5) * dx + (bot.entity.position.z - z - 0.5) * dz;   // -1 in the middle of its own cell
      bot.setControlState("sneak", true);
      try {
        await ticks(2); await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState("forward", true);
        for (let n = 0; n < 30 && out() < -0.55; n++) await ticks(1);
        bot.setControlState("forward", false); await ticks(3);
        const real = project.cellAt(...t), s = (real >= 0 && project.bp.cells[real] ? (s => s?.do === "put" ? s : null)(nextStep(real, feet())) : null) || (low ? slabAt(feet(), t, low) : fill(feet(), t, fl.name, true));
        if (!s) throw new Error("couldn't see the side to build on");  if (await doStep(0, s) !== true) throw new Error("couldn't put the block");
      } finally {
        bot.setControlState("forward", false);
        if (at(...t)?.empty !== false) { await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState("back", true); for (let n = 0; n < 30 && out() > -0.7; n++) await ticks(1); bot.setControlState("back", false); await ticks(3); }   // nothing there: back off the edge first
        bot.setControlState("sneak", false);
      }
    }
    await lib("open").straightWalk(bot, new Vec3(x + 0.5, y, z + 0.5), 2500);
  }
  // Down over an edge: sneak out, put a block against the wall two further down, and drop onto it.
  async function downStep(x, y, z, dx, dz) {
    const t = [x, y - 1, z], fl = filler(); await settle(); if (!fl || !await hold(fl.name)) throw new Error("no helper block in hand");
    await leaning(x, z, dx, dz, async () => { const s = fill(feet(), t, fl.name, true); if (!s) throw new Error("couldn't see the wall below"); if (await doStep(0, s) !== true) throw new Error("couldn't put the block"); }, () => at(...t)?.empty !== false);
    await stepTo(x, y, z);
  }
  // Sneaks out over the edge towards column x, z, does something there, and comes back (unless there is no need to).
  async function leaning(x, z, dx, dz, act, back = () => true) {
    const out = () => (bot.entity.position.x - x - 0.5) * dx + (bot.entity.position.z - z - 0.5) * dz; bot.setControlState("sneak", true);
    try {
      await ticks(2); await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState("forward", true); for (let n = 0; n < 40 && out() < -0.42; n++) await ticks(1); bot.setControlState("forward", false); await ticks(3);
      return await act();
    } finally {
      bot.setControlState("forward", false); if (back()) { await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState("back", true); for (let n = 0; n < 30 && out() > -0.7; n++) await ticks(1); bot.setControlState("back", false); await ticks(3); } bot.setControlState("sneak", false);
    }
  }
  // Which way to lean out from a place to get at something further down in the next column, or in its own column under
  // the block it stands on: [x, z of the column to lean over, dx, dz], or null.
  function leanTo(f, t) {
    const cx = Math.floor(f[0]), cz = Math.floor(f[2]), dx = t[0] - cx, dz = t[2] - cz, far = Math.abs(dx) + Math.abs(dz); if (far > 1 || t[1] > f[1] - (far ? 1.5 : 1.9) || someoneOn(t)) return null;
    const y = Math.floor(f[1] + 0.01);
    for (const [a, c] of far ? [[dx, dz]] : [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!at(cx + a, y, cz + c)?.empty || !at(cx + a, y + 1, cz + c)?.empty) continue;
      if (place.sight(at, [cx + 0.5 + a * 0.62, f[1], cz + 0.5 + c * 0.62], t, { reach: TAKE - 0.2 })) return [cx + a, cz + c, a, c];
    }
    return null;
  }
  const leanDig = async p => { await settle(); const l = leanTo(feet(), p); return !!l && !!await leaning(...l, async () => p[1] < feet()[1] - 1.4 && await digOut(p)); };   // settled first: while it drops, the block it lands on still looks far below
  // At the end a bot takes the helper blocks it puts out for itself away again as it goes on, or it would never come to an end.
  let steps = null;
  async function pickUp() {
    if (!steps?.length || [...team.sites].some(([b, o]) => b !== id && o.bot.entity && steps.some(p => Math.hypot(o.bot.entity.position.x - p[0] - 0.5, o.bot.entity.position.z - p[2] - 0.5) < 2.5 && o.bot.entity.position.y > p[1] - 3))) return;
    const f = footCell(); steps = steps.filter(p => project.isTemp(...p) && !at(...p)?.air);
    for (const p of [...steps].sort((a, b) => a[1] - b[1])) { if (p[0] === f[0] && p[1] === f[1] - 1 && p[2] === f[2]) continue; try { if (canDigFrom(feet(), p, TAKE)) await digOut(p); else if (leanTo(feet(), p)) await leanDig(p); } catch (e) { if (e.cancelled || e.hold) throw e; } }
  }
  // The cheapest way to a place from which able(i, feet, p) says one of the cells can be worked on. It
  // knows only what builders do: walk, go up on helper blocks, bridge a gap with them and dig them
  // out again. That makes it far quicker than the pathfinder, which is then only asked to walk each
  // short stretch. -> [[how, x, y, z], ...] with how = walk | up | edit, or null
  const ROOM = 8, badEnds = new Map(), badSteps = new Map();   // places it couldn't work from or get past, left alone for a while
  // Looks everywhere around first. In the open that is a lot of air, so when it isn't there yet after a good
  // part of it, it looks for a way over what stands there already, and then straight toward the work.
  let halfway = false, climb = false;   // climb: a big heap high up is worth a way of its own
  async function route(list, able, dear = 1, build = true) {
    halfway = false;
    let way = await search(list, able, dear, build, 0); if (way !== null || reached < SEARCH || !build) return way;
    way = await search(list, able, dear, "walk", 0); if (way || !list.every(c => c.p)) return way;
    if (dear > 2 && !climb && !list.some(c => (unreachable.get("n" + c.i) || 0) >= 3)) return null;   // a few helper blocks to take away aren't worth new ones: somebody closer may get there
    // Then in two parts, so that nobody bridges the open air between two rooms: over what stands there to under or
    // over the work, or down from high up, and from there straight to it.
    const q = bot.entity.position, beside = (c, g) => Math.hypot(c.p[0] + 0.5 - g[0], c.p[2] + 0.5 - g[2]) <= 6, top = Math.max(...list.map(c => c.p[1])) + 5;
    if (!list.some(c => beside(c, [q.x, q.y, q.z]))) {
      let part = await search(list.map(c => ({ p: null, i: c })), beside, dear, "walk", 0);
      if (!part?.length && q.y > top + 3) part = await search([{ p: null, i: 0 }], (_, g) => g[1] <= top, dear, "down", 0);
      if (part?.length) { halfway = true; return part; }
    }
    return search(list, able, dear, build, 12 * Math.max(1, dear));
  }
  const SEARCH = 25000;
  async function search(list, able, dear, build, pull) {
    const est = (x, y, z) => { if (!pull) return 0; let m = Infinity; for (const { p } of list) m = Math.min(m, Math.abs(p[0] - x) + Math.abs(p[1] - y - 1) + Math.abs(p[2] - z)); return pull * Math.max(0, m - 4); };
    const b = project.box, x0 = b.x1 - ROOM, y0 = b.y1 - ROOM, z0 = b.z1 - ROOM, nx = b.x2 - b.x1 + 1 + ROOM * 2, ny = b.y2 - b.y1 + 1 + ROOM * 2, nz = b.z2 - b.z1 + 1 + ROOM * 2;
    const id_ = (x, y, z) => x < x0 || y < y0 || z < z0 || x >= x0 + nx || y >= y0 + ny || z >= z0 + nz ? -1 : (x - x0) + nx * ((z - z0) + nz * (y - y0));
    const [sx, sy, sz] = footing().split(",").map(Number), first = id_(sx, sy, sz); if (first < 0) return undefined;
    const help = build && !settings().noHelpers, put = help && build === true, drop = put || (help && build === "down"), down = filler()?.name, cost = new Map([[first, 0]]), from = new Map(), done = new Set(), queue = [[[sx, sy, sz, bot.entity.position.y]]], t = now(); let turn = 0;
    for (const m of [badEnds, badSteps]) for (const [k, u] of m) if (u < t) m.delete(k);
    const clearAt = (x, y, z) => { const d = at(x, y, z); return !d ? 99 : project.isTemp(x, y, z) && !d.empty ? (help ? 4 : 99) : d.fluid ? 99 : d.empty ? 0 : now() < breakOut && mayDig(x, y, z) ? 15 : 99; };
    const step = (n, k, c, how, x, y, z, h) => { const q = id_(x, y, z); if (q < 0 || done.has(q) || (badSteps.size && badSteps.has(`${x},${y},${z}`))) return; c += n + (mateIn(x, y, z) ? 6 : 0); if (c >= (cost.get(q) ?? Infinity)) return; cost.set(q, c); from.set(q, [k, how, x, y, z]); const o = c + est(x, y, z); (queue[o] ||= []).push([x, y, z, h]); if (o < turn) turn = o; };
    for (const next = []; ;) {
      while (turn < queue.length && (next[turn] || 0) >= (queue[turn]?.length || 0)) turn++;
      if (turn >= queue.length) break; const m = next[turn] || 0; next[turn] = m + 1;
      const [x, y, z, h] = queue[turn][m], k = id_(x, y, z), c = cost.get(k); if (done.has(k) || c >= 900) continue; done.add(k);
      if (done.size % 1500 === 0) { await new Promise(setImmediate); check(); if (done.size > (put ? SEARCH : SEARCH * 2)) { reached = done.size; return null; } }
      const f = [x + 0.5, h, z + 0.5];
      if (!badEnds.has(`${x},${y},${z}`) && !(k !== first && mateIn(x, y, z))) for (const { p, i } of list) if ((!p || Math.hypot(p[0] - x, p[1] - y - 1, p[2] - z) < REACH + 1.2) && able(i, f, p)) {
        shutIn = 0; const out = []; for (let q = k; q !== first;) { const [o, how, a, e, g] = from.get(q); out.push([how, a, e, g]); q = o; } return out.reverse();
      }
      const roof = clearAt(x, y + 2, z);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = x + dx, g = z + dz, body = clearAt(a, y + 1, g), low = at(a, y, g); if (!low) continue;
        // Through a fence gate of the build: a fence can't be climbed under a low ceiling.
        if (/_fence_gate$/.test(low.name) && project.wantAt(a, y, g)?.name === low.name && !body) { const s = place.stand(at, a + dx, y, g + dz); if (s && Math.abs(s[1] - h) < 0.7) step(c, k, 8, `gate ${a} ${g}`, a + dx, y, g + dz, s[1]); continue; }
        if (!roof || (help && roof < 99)) { const s = place.stand(at, a, y + 1, g); if (s && s[1] - h < 1.2) step(c, k, 2 + roof, roof ? "edit" : "walk", a, y + 1, g, s[1]); }
        if (body >= 99) continue;
        const s = !body && place.stand(at, a, y, g);
        if (s) { if (s[1] - h < 1.2) step(c, k, 1 + (/farmland/.test(at(a, y - 1, g).name) ? 6 : 0), "walk", a, y, g, s[1]); continue; }
        const feetIn = clearAt(a, y, g); if (feetIn >= 99) continue; const under = at(a, y - 1, g); if (!under) continue;
        if (body || feetIn) { if (!under.empty && !under.fluid && under.top >= 0.5) step(c, k, 1 + body + feetIn, "edit", a, y, g, y - 1 + Math.min(1, under.top)); continue; }
        if (!under.empty) continue;
        let land = false; for (let d = 1; d <= 3; d++) { const s = place.stand(at, a, y - d, g); if (s) { step(c, k, 1 + d + (at(a, y - d - 1, g)?.name === "farmland" ? 20 : 0), "walk", a, y - d, g, s[1]); land = true; break; } if (clearAt(a, y - d, g)) { land = true; break; } }
        // A long way down: a helper block against the wall below, two down, to drop onto.
        if (drop && !land && down && inBox({ x: a, y: y - 3, z: g }, MARGIN) && Object.values(DIRS).some(([i, j, l]) => { const d = !j && at(a + i, y - 3, g + l); return d && !d.empty && !d.fluid && !d.replaceable; }) && fill([x + 0.5 + dx * 0.62, h, z + 0.5 + dz * 0.62], [a, y - 3, g], down, true)) step(c, k, 14 * dear, `down ${dx} ${dz}`, a, y - 2, g, y - 2);
        if (put && inBox({ x: a, y: y - 1, z: g }, MARGIN) && (h >= y - 0.2 || c > 0 || carried(at(x, y - 1, z)?.name) > 0)) { const w = project.wantAt(a, y - 1, g); step(c, k, (w && w.name !== "air" ? 12 : 8) * dear, `bridge ${dx} ${dz}`, a, y, g, h < y - 0.2 ? y - 0.5 : y); }
      }
      if (h < y - 0.2 && put && !roof && at(x, y, z)?.air && inBox({ x, y, z }, MARGIN)) { const d = at(x, y - 1, z); if (d && slabs.has(d.name) && d.props.type === "bottom" && carried(d.name) > 0) step(c, k, 16 * dear, "lift", x, y + 1, z, y + 1); }
      if (put && h >= y - 0.2 && !roof && at(x, y, z)?.air && inBox({ x, y, z }, MARGIN)) step(c, k, project.wantAt(x, y, z)?.name === "water" ? 40 : 6 * dear, "up", x, y + 1, z, y + 1);
      if (help && project.isTemp(x, y - 1, z)) { const u = at(x, y - 2, z); if (u && !u.empty && !u.fluid) step(c, k, 4, "edit", x, y - 1, z, y - 2 + u.top); }
    }
    reached = done.size; return null;
  }
  let reached = 0;
  const gapTo = p => { const q = bot.entity.position; return Math.hypot(p[0] + 0.5 - q.x, p[1] + 0.5 - q.y, p[2] + 0.5 - q.z); };
  // Straight up from where it stands, a helper block under the feet for every step.
  async function pillar(top) {
    await settle(); const restore = watchPlacing();
    try {
      for (let n = 0; n < 20; n++) {
        const q = bot.entity.position.floored(); if (bot.entity.position.y - q.y > 0.3) q.y++; if (q.y >= top) return;
        const roof = at(q.x, q.y + 2, q.z), under = blockAt([q.x, Math.ceil(bot.entity.position.y - 0.01) - 1, q.z]), fl = filler(), y0 = bot.entity.position.y; check();
        if (!roof || !roof.empty || !under || !fl || at(q.x, q.y, q.z)?.air === false) throw new Error("no room to go up");
        if (!await hold(fl.name)) throw new Error("no helper block in hand");
        const click = at(under.position.x, under.position.y, under.position.z)?.interactive; if (click) { bot.setControlState("sneak", true); await ticks(2); }   // else the click opens it
        bot.setControlState("jump", true);
        try { await bot.placeBlock(under, new Vec3(0, 1, 0)); } catch (e) { log("debug", `going up: ${e.message}`); if ((n > 0 || /another bot/.test(e.message)) && bot.entity.position.y <= y0 + 0.1) throw e; } finally { bot.setControlState("jump", false); if (click) bot.setControlState("sneak", false); }
        await waitFor(() => bot.entity.onGround, 1000); await pace("click", 50);
      }
    } finally { restore(); }
  }
  // Go to where the work can be done. Throws when there is no such place or no way to it.
  const noWay = team.noWay ||= new Map();
  async function approach(list, able, dear) {
    await settle(); const shut = list.some(c => noWay.get(c.i) >= (dear > 2 ? 5 : 2)), way = shut ? null : await route(list, able, dear);   // shut: looking for an open way once more only takes time
    if (way === undefined) { const p = list[0].p; await walk(new goals.GoalNear(...p, 6), { ms: 40000, think: 4000 }); return true; }   // still outside
    if (way !== null) { if (!halfway) for (const c of list) noWay.delete(c.i); }
    // Nobody finds a way to it any more: two tries by any of the bots are enough to know.
    else for (const c of list) noWay.set(c.i, (noWay.get(c.i) || 0) + 1);
    const above = dear > 2 && reached >= 1200 && list.every(c => c.p[1] > project.box.y2 + 1);   // helper blocks up in the open: no wall is in the way of those
    if (way === null && !above && (shut || ++shutIn >= (reached < 1200 ? 3 : 4))) {   // walled in by the others, or the work is inside and no way in is left: through a wall the bots built, which gets put back
      shutIn = 0; breakOut = now() + 60000; log("info", "no way through, so it opens a wall for a moment"); set("building", "opening a wall to get through");
      // On its own way, not the pathfinder's: that one climbs and bridges in the open, and falls.
      try { const out = await route(list, able, dear); if (!out) throw new Error("no way to get to it"); await take(out); } finally { breakOut = 0; } return true;
    }
    if (way === null) {   // shut in rock: dig up to it
      const c = list.find(c => { const d = at(...c.p); return d && !d.empty && !d.fluid && !project.isTemp(...c.p) && !/^(farmland|dirt|dirt_path)$/.test(project.wantAt(...c.p)?.name) && mayDig(...c.p); }); if (!c || gapTo(c.p) < 2.5) throw new Error("no way to get to it");
      await walk(new goals.GoalNear(...c.p, 2), { ms: 25000, think: 2500 }); await settle(); return true;
    }
    const half = halfway; await take(way); return half;   // half: down from high up, the rest of the way comes next
  }
  // One cell further, also a jump up or a drop of a few blocks.
  async function stepTo(x, y, z) {
    const h = place.stand(at, x, y, z)?.[1] ?? y, me = () => bot.entity.position, flat = () => Math.hypot(x + 0.5 - me().x, z + 0.5 - me().z), end = now() + 2500;
    const go = flat() > 0.1;
    try {
      while (go && now() < end && (flat() > 0.2 || !bot.entity.onGround)) {
        check(); if (bot.entity.onGround && (!place.stand(at, x, y, z) || h - me().y > 1.3)) break;   // gone, or it dropped too low to get up there: a jump would only take it over the edge
        const on = flat() > 0.2; if (on) await bot.look(Math.atan2(me().x - x - 0.5, me().z - z - 0.5), 0, true);
        bot.setControlState("forward", on); bot.setControlState("jump", on && h > me().y + 0.6); await ticks(1);
      }
    } finally { bot.setControlState("forward", false); bot.setControlState("jump", false); }
    await waitFor(() => bot.entity.onGround && Math.abs(bot.entity.velocity.x) + Math.abs(bot.entity.velocity.z) < 0.02, 600);
  }
  // Farmland is a bit lower than a whole block: the pathfinder goes round it or never counts as there.
  const soft = c => { const [x, y, z] = c.split(",").map(Number); return at(x, y - 1, z)?.name === "farmland"; };
  async function take(way) {
    const cells = [footing(), ...way.map(w => w.slice(1).join(","))];
    for (let k = 0; k < way.length; k++) {
      const how = way[k][0], one = !(steps ? /^walk$/ : /^(up|walk)$/).test(how), from = k; while (!one && k + 1 < way.length && way[k + 1][0] === how) k++;
      const [, x, y, z] = way[k], there = () => footing() === cells[k + 1];
      const floors = way.slice(from, k + 1).map(([, a, b, c]) => `${a},${b - 1},${c}`); let held = 0; while (team.holes.size && floors.some(q => (team.holes.get(q) || 0) > now())) { if (++held > 40) throw new Error("somebody is working on the floor there"); await nap(250); }
      for (const [q, u] of team.holes) if (u < now()) team.holes.delete(q); team.paths.set(id, new Set(floors)); if (how === "walk" && way.slice(from, k + 1).some(([, a, b, c]) => at(a, b, c) && !place.stand(at, a, b, c))) { team.paths.delete(id); throw new Error("the floor there is gone"); }
      try {
        if (how === "up") await pillar(y); else if (how === "lift") { await lift(); await pillar(y); } else if (how.startsWith("bridge")) await bridgeStep(x, y, z, ...how.split(" ").slice(1).map(Number));
        else if (how.startsWith("down")) await downStep(x, y, z, ...how.split(" ").slice(1).map(Number));
        else if (how.startsWith("gate")) {
          const [a, c] = how.split(" ").slice(1).map(Number), gate = [a, y, c], shut = () => at(...gate)?.props.open === "false", click = async () => { await holdNothing(); const was = shut(); return await useOn(gate) && waitFor(() => shut() !== was); };
          if (shut() && !await click()) throw new Error("couldn't open the gate");
          try { await stepTo(x, y, z); } finally { if (!shut() && Math.hypot(bot.entity.position.x - a - 0.5, bot.entity.position.z - c - 0.5) > 0.8) await click(); }
        }
        else if (how === "edit") {   // through helper blocks, or down by digging out the one it stands on
          const [a, b, c] = cells[k].split(",").map(Number), down = a === x && c === z && y < b;
          if (down && at(x, y - 1, z)?.empty !== false) throw new Error("nothing left to land on");
          for (const t of down ? [[x, y, z]] : [[a, b + 2, c], [x, y + 1, z], [x, y, z]]) if ((down || y > b || t[1] !== b + 2) && (project.isTemp(...t) || !down && now() < breakOut && mayDig(...t)) && !at(...t)?.empty && !await digOut(t)) throw new Error("couldn't dig the helper block out");
          if (down) await waitFor(() => bot.entity.onGround && bot.entity.position.y < b - 0.4, 1500); else await stepTo(x, y, z);
        } else for (let a = from; a <= k && footing() === cells[a];) {
          // In short stretches: asked for a place far along, the pathfinder gives up in the middle and
          // leaves the bot right above or beside it. What it can't make of one goes cell by cell.
          const b = Math.min(k + 1, a + 10); check();
          if (b - a > 1 && !cells.slice(a, b + 1).some(soft)) await walk(new goals.GoalBlock(...cells[b].split(",").map(Number)), { ms: 8000, think: 1000, edits: false }).catch(e => { if (e.cancelled || e.hold) throw e; });
          if (!bot.entity.onGround) await waitFor(() => bot.entity.onGround, 800);
          let at0 = cells.indexOf(footing(), a);
          if (at0 < 0) {   // it cut a corner: back onto the way
            const f = footCell(), m = cells.findLastIndex((c, m) => { const [x, y, z] = c.split(",").map(Number); return m >= a && m <= b && y <= f[1] + 1 && y >= f[1] - 3 && Math.abs(x - f[0]) + Math.abs(z - f[2]) === 1; });
            if (m >= 0) { await stepTo(...cells[m].split(",").map(Number)); at0 = cells.indexOf(footing(), a); }
          }
          if (at0 >= 0 && at0 < b) for (let m = at0 + 1; m <= b; m++) {
            check(); await stepTo(...cells[m].split(",").map(Number)); if (footing() === cells[m]) continue;
            badSteps.set(cells[m], now() + 30000); break;
          }
          a = Math.max(b, at0);
        }
        if (!there()) throw new Error(`ended up somewhere else (${cells.slice(from, k + 2).join(" > ")}, at ${footing()})`); await settle(); if (steps) await pickUp();
      } catch (e) {
        if (!e.cancelled && !e.hold) { badEnds.set(cells[cells.length - 1], now() + 15000); if (how !== "walk") badSteps.set(cells[from + 1], now() + 15000); }
        e.message = `${how} ${way[k]}: ${e.message}`; throw e;
      } finally { team.paths.delete(id); }
    }
  }

  // Standing where another bot wants to put something: step aside.
  async function makeWay() {
    for (const [k, a] of team.away) if (a.until < now()) team.away.delete(k);
    if (inSealed(feet()) && !project.tidy().some(p => project.sealedAt(p)) && project.frontier().some(i => project.phase(i) === PHASE.close)) {
      set("building", "getting out before this part is closed off");
      const way = await route([{ p: null, i: 0 }], (_, g) => !inSealed(g, 1)); if (way?.length) { await aside(way); return true; }
    }
    const f = feet(), list = [...team.away.values()], inWay = (a, g) => a.r ? Math.abs(g[0] - a.t[0] - 0.5) < a.r && Math.abs(g[2] - a.t[2] - 0.5) < a.r && Math.abs(g[1] - a.t[1] - 1) < 1.5 : place.overlaps(g, a.t), t = list.find(a => inWay(a, f))?.t; if (!t) return false;
    const way = await route([{ p: t, i: 0 }], (_, g) => !list.some(a => inWay(a, g)) && Math.hypot(g[0] - t[0] - 0.5, g[2] - t[2] - 0.5) > 1.4); if (!way?.length) return false;
    await aside(way); return true;
  }
  const aside = way => take(way).catch(e => { if (e.cancelled || e.hold) throw e; log("debug", `stepping aside: ${e.message}`); return nap(300); });
  async function buildSome() {
    let list = choices(); if (!list.length) return false;
    // Everything in reach first.
    let did = false;
    for (const c of list.filter(c => c.dist < REACH + 2).slice(0, 80)) {
      check(); if (trip) return true;
      const st = project.status[c.i]; if ((st !== 2 && st !== 0) || project.claimed(c.i, id) || !nextStep(c.i, feet())) continue;
      const r = await work(c.i);
      if (r === "ok" || r === "fail") { did = true; set("building", `${project.phaseName()} (${project.bp.groups?.[project.group(c.i)]?.name || project.name})`); }
    }
    if (did) return true;
    // Then the nearest it can walk to.
    const unloaded = list.filter(c => !at(...c.p));
    const near = []; for (const c of list) if (near.length < 6 && open(c.i, c.p)) near.push(c);
    if (!near.length) for (const c of list) { const d = at(...c.p); if (near.length < 10 && d && !d.replaceable && !d.air) near.push(c); }   // shut in rock: dig a way there
    if (!near.length && !settings().noHelpers && list.length > unloaded.length && await bridgeOver(list.filter(c => at(...c.p)))) return true;
    if (near.length) {
      for (const c of near) project.claim(c.i, id, 12000);
      try { if (await approach(near, (i, f) => { const s = nextStep(i, f, REACH - 0.3); return !!s && s.do !== "need"; }) || near.some(c => nextStep(c.i, feet()))) return true; throw new Error("nothing to reach from there"); }
      catch (e) {
        if (e.cancelled || e.hold) throw e;
        // Is it a helper block that is in the way? And rock that can't be got at any more behind what stands in front of it can stay.
        const hide = near.flatMap(c => near6(c.p)).find(q => project.isTemp(...q) && !at(...q)?.empty);
        if (hide) try { await approach([{ p: hide, i: 0 }], (_, f) => !!canDigFrom(f, hide, REACH - 0.3)); if (canDigFrom(feet(), hide) && await digOut(hide)) { await nap(50); return true; } } catch (x) { if (x.cancelled || x.hold) throw x; }
        for (const c of near) if ((unreachable.get(-c.i) || 0) >= 3 && project.leaveRock(c.i, at)) unreachable.delete(-c.i);
        log("debug", `no way to work at ${near.length} spots (${near[0].p} ${project.want(near[0].i).name}): ${e.message}`);
        // It leaves these alone for a while itself. Only when no bot here got to them do they stop holding up the rest.
        for (const c of near) {
          const n = (unreachable.get(-c.i) || 0) + 1, t = now(), who = team.tried.get(c.i) || new Map(); unreachable.set(-c.i, n); skip.set(c.i, t + Math.min(8000, 1500 * n)); who.set(id, t); team.tried.set(c.i, who);
          if ([...team.sites.keys()].every(b => t - (who.get(b) || 0) < 45000)) { project.defer(c.i, Math.min(60000, 3000 * n)); if (n >= 8) { unreachable.delete(-c.i); project.failed(c.i, "couldn't get close enough"); } }
        }
        await nap(200); return true;
      } finally { for (const c of near) if (project.claimed(c.i, -1)) project.claim(c.i, id, 0); }
    }
    if (unloaded.length) { const p = unloaded[0].p; set("building", "walking to the next part"); await walk(new goals.GoalNearXZ(p[0], p[2], 8), { ms: 60000, think: 5000 }).catch(e => { if (e.cancelled || e.hold) throw e; for (const c of unloaded.slice(0, 200)) project.defer(c.i, 10000); }); return true; }
    return false;
  }
  // Helper blocks: the ones furthest from anything solid first, so nobody is cut off.
  const gone = new Map(); let stairs = 0;
  const doorAt = () => { const e = project.bp.entrance, o = project.origin; return e && [e.x + o.x, e.y + o.y, e.z + o.z]; };
  // Which helper blocks can go now without cutting anybody off. The ones to walk on form trees with their
  // roots at what stays: a floor, the ground, a roof. They go from the tips inward, columns from the top down.
  function removable(list, all) {
    const on = p => [p[0], p[1] + 1, p[2]], nodes = new Map(), stand = new Map(), before = new Map(), spot = (x, y, z) => { const k = `${x},${y},${z}`; if (!stand.has(k)) stand.set(k, place.stand(at, x, y, z)); return stand.get(k); };
    for (const p of all) { const c = on(p); if (spot(...c)) nodes.set(c.join(","), c); }
    const around = function* ([x, y, z]) { const h = spot(x, y, z)[1]; for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) { const s = spot(x + dx, y + dy, z + dz); if (s && Math.abs(s[1] - h) <= 1.2) { yield [x + dx, y + dy, z + dz]; break; } } };
    const grow = q => { for (let n = 0; n < q.length; n++) for (const c of around(q[n])) { const k = c.join(","); if (nodes.has(k) && !before.has(k)) { before.set(k, q[n].join(",")); q.push(c); } } }, roots = [];
    for (const [k, c] of nodes) for (const o of around(c)) if (!nodes.has(o.join(","))) { before.set(k, null); roots.push(c); break; }
    grow(roots); for (const [k, c] of nodes) if (!before.has(k)) { before.set(k, null); grow([c]); }
    const needed = new Set(), keep = k => { for (; k && !needed.has(k); k = before.get(k)) needed.add(k); }, cell = q => [Math.floor(q.x), Math.ceil(q.y - 0.3), Math.floor(q.z)].join(",");
    for (const k of nodes.keys()) keep(before.get(k));
    const mates = [...team.sites].filter(([b, o]) => b !== id && o.bot.entity).map(([, o]) => o.bot.entity.position); for (const q of mates) if (nodes.has(cell(q))) keep(cell(q));
    const mine = cell(bot.entity.position); if (nodes.has(mine)) keep(before.get(mine));
    // A column may be the way down for whoever is up there.
    const high = (q, p) => { const d = Math.hypot(q[0] - p[0], q[2] - p[2]); return q[1] > p[1] + (d < 1.5 ? 1.5 : 4) && d < 12; }, up = mates.map(q => [q.x - 0.5, q.y, q.z - 0.5]);
    return list.filter(p => { if ((project.isTemp(p[0], p[1] + 1, p[2]) || project.isTemp(p[0], p[1] - 1, p[2])) && up.some(q => high(q, p))) return false; const c = on(p), k = c.join(","); if (project.isTemp(...c) || needed.has(k)) return false; if (k === mine) return !at(p[0], p[1] - 1, p[2])?.empty; return nodes.has(k) || !mates.some(q => q.y > p[1] + 1.5 && Math.hypot(q.x - p[0] - 0.5, q.z - p[2] - 0.5) < 3); });
  }
  // Helper blocks standing together: at the end each heap has its own bots, who stay with it, so nobody builds a new way to the same one.
  function heaps(list) {
    const rest = new Map(list.map(p => [p.join(","), p])), of = new Map();
    for (const [k0, p0] of [...rest]) { if (!rest.delete(k0)) continue; const heap = [p0]; for (let n = 0; n < heap.length; n++) for (const [k, q] of rest) if (Math.max(Math.abs(q[0] - heap[n][0]), Math.abs(q[1] - heap[n][1]), Math.abs(q[2] - heap[n][2])) <= 2) { rest.delete(k); heap.push(q); } for (const p of heap) of.set(p.join(","), heap); }
    return of;
  }
  const crowded = heap => new Set(heap.map(p => team.tidy.get(p.join(","))?.id).filter(b => b && b !== id)).size >= Math.ceil(heap.length / 12);
  async function tidyUp() {
    // A helper block that isn't there (any more) comes off the list, once it has been gone for a moment.
    for (const p of project.tidy()) { const k = p.join(","); if (!at(...p)?.air) gone.delete(k); else if (!gone.has(k)) gone.set(k, now()); else if (now() - gone.get(k) > 2000) { gone.delete(k); project.dropTemp(...p); } }
    const list = project.tidy().filter(p => !at(...p)?.air); if (!list.length) { if (project.tidy().length) { await nap(500); return true; } return false; }
    set("tidying", `taking ${project.tempCount()} helper blocks away`);
    const key = p => p.join(","), left = new Map(list.map(p => [key(p), p])), far = new Map(); let ring = [];
    for (const p of left.values()) if (Object.values(DIRS).some(([a, b, c]) => { const q = [p[0] + a, p[1] + b, p[2] + c], d = at(...q); return d && !d.empty && !project.isTemp(...q); })) { far.set(key(p), 1); ring.push(p); }
    while (ring.length) { const next = []; for (const p of ring) for (const [a, b, c] of Object.values(DIRS)) { const q = [p[0] + a, p[1] + b, p[2] + c], k = key(q); if (left.has(k) && !far.has(k)) { far.set(k, far.get(key(p)) + 1); next.push(q); } } ring = next; }
    let order = [...left.values()].filter(p => at(...p)).sort((a, b) => (far.get(key(b)) ?? 999) - (far.get(key(a)) ?? 999) || b[1] - a[1]).filter(p => (unreachable.get(key(p)) || 0) < now());
    // The last few blocks can take long to get at: most bots clear up meanwhile the way they do at the end.
    const open = project.frontier().length, ending = !open || (open < 15 && left.size > 150);
    if (!ending) { const y = bot.entity.position.y; order = order.filter(p => p[1] < y + 6); }   // what is high up is for whoever works up there, or for the end
    // At the very end from the outside in: never a block that somebody, or the way to another helper block, still needs to get back.
    if (ending) steps ||= []; else steps = null;
    if (ending && order.length) { const free = removable(order, [...left.values()]); if (free.length) stairs = 0; else stairs = stairs || now(); if (free.length || stairs + 6000 > now()) order = free; }
    if (!order.length) { if (list.some(p => !at(...p))) { const p = list.find(p => !at(...p)); await walk(new goals.GoalNearXZ(p[0], p[2], 8), { ms: 60000 }); return true; } if (!ending) { await nap(1500); return true; } }
    // The last few can go round in circles: each needs a new helper block to get at. After two minutes
    // (eight, when there are many) without getting any further those stay, and the page says where.
    if (!ending) team.low = null;
    else if (!team.low || left.size < team.low.n || left.size > team.low.n * 3 + 20) team.low = { n: left.size, at: now() };
    else if (now() - team.low.at > (left.size > 12 ? 480000 : 120000) * napScale) { const l = [...left.values()].filter(p => !someoneOn(p)); if (l.length) { log("warn", `left ${l.length} helper blocks behind: no way to take them without putting out others`); for (const p of l) { team.leftover++; (team.left ||= []).push(p); project.dropTemp(...p); } team.low = null; return true; } }
    // Everybody takes a few nearby ones of its own, so they don't all climb up to the same block.
    for (const [k, c] of team.tidy) if (c.until < now()) team.tidy.delete(k);
    const me = feet(), foot = footCell(), heap = ending ? heaps([...left.values()]) : null, own = heap && [...team.tidy].find(([k, c]) => c.id === id && heap.has(k)), home = own && heap.get(own[0]), mine = order.filter(p => { const c = team.tidy.get(key(p)); return (!c || c.id === id) && (!heap || !crowded(heap.get(key(p)))); }).map(p => [p, Math.hypot(p[0] + 0.5 - me[0], (p[1] + 0.5 - me[1]) * 1.5, p[2] + 0.5 - me[2]) - (ending ? 0 : 2) * Math.min(12, far.get(key(p)) ?? 12) + (crossing(p) ? 8 : 0) + (!ending ? 0 : p[1] > me[1] + 3 ? 6 * (p[1] - me[1] - 3) : p[1] < me[1] - 5 ? 60 : 0) + (ending && foot[0] === p[0] && foot[2] === p[2] && p[1] < foot[1] ? 90 : 0) + (home && heap.get(key(p)) !== home ? 30 : 0)]).sort((a, b) => a[1] - b[1]).filter((x, _, l) => !ending || x[1] < 50 || l[0][1] >= 50).map(x => x[0])
      // Its own column and what is far below come last.
      // Climbing takes a new column every time, so what is high up is left to whoever is up there already.
      .filter((p, _, l) => !ending || l[0][1] <= me[1] + 5 || ![...team.sites].some(([b, o]) => b !== id && Math.abs((o.bot.entity?.position.y ?? -99) - l[0][1]) < 5));   // near ones, and the far end of a bridge before its start
    // For a few blocks a few bots are enough. The rest would stand in their way, so they go and stand on something that stays.
    const busy = new Set([...team.tidy.values()].map(c => c.id).filter(b => b !== id)).size;
    const all = mine.concat(mine.splice(5)), near = all.filter(p => Math.hypot(p[0] + 0.5 - me[0], p[1] + 0.5 - me[1], p[2] + 0.5 - me[2]) < 12), rest = (near.length ? near : all).slice(0, 60);   // done here before it goes over there
    const own1 = [foot[0], foot[1] - 1, foot[2]].join(","), alone = ending && heap.get(own1)?.length === 1 && mine.concat(rest).every(p => key(p) === own1);   // on the last one of its heap
    if (!mine.length || alone || (busy >= Math.max(1, Math.ceil(left.size / 6)) && !(ending && project.isTemp(foot[0], foot[1] - 1, foot[2])))) {
      for (const [k, c] of team.tidy) if (c.id === id) team.tidy.delete(k);
      const f = footCell(); const door = doorAt(), up = ending && project.tempCount() === left.size && !list.some(p => p[1] > f[1] - 3) && door && f[1] > door[1] + 1;
      if (project.isTemp(f[0], f[1] - 1, f[2]) || up) { set("tidying", "stepping off the helper blocks"); const off = build => route([{ p: null, i: 0 }], (_, g) => { const y = Math.ceil(g[1] - 0.01) - 1, x = Math.floor(g[0]), z = Math.floor(g[2]); return !project.isTemp(x, y, z) && !inSealed(g) && (!up || y < door[1] + 1); }, 1, build), way = await off(!!up || alone) || (ending && !up && !alone ? await off(true) : null); if (way?.length) { await aside(way); return true; } }
      set("waiting", "the others take the last helper blocks away"); await nap(1500); return true;
    }
    if (ending) for (const [k, c] of team.tidy) if (c.id === id) team.tidy.delete(k);
    for (const p of mine) { team.tidy.set(key(p), { id, until: now() + (ending ? 40000 : 15000) }); if (someoneOn(p)) { const u = [p[0], p[1] + 1, p[2]]; team.away.set(key(u), { t: u, until: now() + 6000 }); } }   // whoever stands on it steps off
    let dug = 0; for (const p of mine) if (canDigFrom(feet(), p, TAKE) && !crossing(p)) { if (await digOut(p)) dug++; } if (dug) return true;   // everything in reach that nobody is walking over
    for (const p of mine) if (canDigFrom(feet(), p, TAKE)) { if (await digOut(p)) return true; unreachable.set(key(p), now() + 5000); team.tidy.delete(key(p)); }
    const inReach = (i, f, p) => !!canDigFrom(f, p, TAKE - 0.3) || !!leanTo(f, p);
    // What it can simply walk to goes before anything it has to build a way to.
    if (ending) { await settle(); const way = await route(rest.map(p => ({ p, i: key(p) })), inReach, 1, false); if (way) { await aside(way); const p = rest.find(p => canDigFrom(feet(), p, TAKE)) || rest.find(p => leanTo(feet(), p)); if (p && (canDigFrom(feet(), p, TAKE) ? await digOut(p) : await leanDig(p))) return true; } }
    try { climb = ending && heap.get(key(mine[0]))?.length >= 6; try { await approach(mine.slice(0, 4).map(p => ({ p, i: key(p) })), inReach, 4); } finally { climb = false; } if (mine.some(p => canDigFrom(feet(), p, TAKE))) return true; const p = mine.find(p => leanTo(feet(), p)); if (!p || !await leanDig(p)) throw new Error("not in reach"); }
    catch (e) { for (const p of mine) team.tidy.delete(key(p)); if (e.cancelled || e.hold) throw e; for (const p of mine.slice(0, 4)) { const n = (unreachable.get("n" + key(p)) || 0) + 1; unreachable.set("n" + key(p), n); unreachable.set(key(p), now() + 4000 * n); if (n > 5) { log("warn", `left a helper block behind: ${e.message}`); team.leftover++; (team.left ||= []).push(p); project.dropTemp(...p); } } }
    return true;
  }

  // ---- Fetching things
  function toolsWanted() {
    const out = [], has = re => items().some(i => re.test(i.name)), need = project.needs(), soil = need.some(n => n.phase === PHASE.soil) || project.bp.palette.some(w => w?.name === "farmland");
    if (!has(TOOLS.pickaxe)) out.push("pickaxe"); if (!has(TOOLS.shovel) && project.clear) out.push("shovel"); if (soil && !has(TOOLS.hoe) && project.frontier().some(i => project.phase(i) >= PHASE.fittings)) out.push("hoe");
    return out;
  }
  // Which kind of helper block to bring. The plan's own materials are no good for that. A crew on its own takes
  // what is quickest to dig up in the overworld, and another kind when nobody could find it. null: none to be had.
  const EASY = ["cobblestone", "dirt", "andesite", "granite", "diorite", "tuff", "cobbled_deepslate"];
  function fillerFor() {
    const fl = fillerNames(), n = fl.find(x => supplies.stock(x) > 0); if (n || !settings().alone) return n || fl[0];
    return EASY.find(x => fl.includes(x) && own_.possible(x) && !(tooHard().get(x) > now())) || null;
  }
  // What to bring next: the soonest parts of the plan first, sharing with the other bots.
  function shopping(room = 26) {
    const list = [], taken = new Map(); let left = room;
    if (helperCount() < 64 && !settings().noHelpers) { const n = fillerFor(); if (n) { list.push({ item: n, count: 128, filler: true }); left -= 2; } }
    if (slabName && carried(slabName) < 6 && !settings().noHelpers) { list.push({ item: slabName, count: 24, filler: true }); left--; }
    for (const n of project.needs()) {
      if (left <= 0) break;
      const used = taken.get(n.item) || 0, mine = Math.max(0, carried(n.item) - used), theirs = Math.max(0, others(n.item) - Math.max(0, used - carried(n.item))); taken.set(n.item, used + n.count);
      let c = Math.max(0, n.count - mine - theirs); if (!c) continue;
      const stack = project.registry.itemsByName[n.item]?.stackSize || 64; c = Math.min(c, stack === 1 ? Math.min(3, left) : left * stack);
      const share = Math.max(stack, Math.ceil(c / Math.max(1, team.size()))); c = Math.min(c, Math.ceil(share / stack) * stack);
      const old = list.find(x => x.item === n.item && !x.filler); if (old) old.count += c; else list.push({ item: n.item, count: c }); left -= Math.ceil(c / stack);
    }
    return list;
  }
  const store_ = () => settings().alone ? bot.torikStorage?.() || null : shared().storage;
  let dryUntil = 0;   // its own storage had nothing after all
  async function fetch() {
    const st = store_(); tellTeam();
    if (settings().alone) {   // out of its own base's storage first, once that stands
      const l = shopping(), some = st && now() >= dryUntil && (l.some(x => supplies.stock(x.item) > 0) || toolsWanted().some(t => BEST.some(m => (st.stock?.(`${m}_${t}`, { plain: false }) || 0) > 0)));
      if (!some && lacks().length && !(resting && now() < kitAfter) && mayLeave()) { if (!await gearUp(true)) { set("waiting", "makes its own gear first, and tries that again in a moment"); await nap(2000); } return; }
      if (!some) return onItsOwn(shopping(14), toolsWanted());   // the raw things need room too
    }
    const list = shopping(), tools = toolsWanted();
    if (!st?.sources) { set("waiting", "Needs a storage network or chests on the Your chests page to take materials from", "alert"); await nap(20000); return; }
    const there = list.filter(x => supplies.stock(x.item) > 0), bestTool = t => BEST.map(m => `${m}_${t}`).find(n => (st.stock?.(n, { plain: false }) || 0) > 0), tl = tools.map(bestTool).filter(Boolean);
    if (!there.length && !tl.length) { await waitForSupplies(list); return; }
    if (now() < shopAfter || (home?.has() && !travel.byStorage(bot) && !storageClose() && !travel.depots(id).length && !(hikeMax() > 0 && storageWalk()))) { await waitForSupplies(list); return; }
    if (!leave()) return stay();
    state.trips++; set("fetching", `going for ${there.slice(0, 3).map(x => `${x.count} ${words(x.item)}`).join(", ") || tl.map(words).join(", ")}${there.length > 3 ? ` and ${there.length - 3} more` : ""}`);
    const T = lib("trade").chests; let got = 0;
    await goHome(st, there[0]?.item || tl[0]);
    await st.refresh?.(bot, { goals, walk: plainWalk, say: () => {}, check });
    // Rock dug out and other things this build has no use for go to storage on the way.
    const useful = wanted(), extra = i => plain(i) && !isTool(i) && (!useful.has(i.name) || FILLER.includes(i.name) && !project.needs().some(n => n.item === i.name) && carried(i.name) > 192) && !shared().autoeat?.isFood?.(i) && !i.name.startsWith("cooked_") && !/bread|golden_carrot|apple|steak|totem|_(helmet|chestplate|leggings|boots|sword)$|elytra|shield|firework/.test(i.name);
    if (settings().alone) await putAway(extra); else if (items().some(extra) && shared().homeDump?.run) { set("fetching", "putting dug out blocks away"); try { await shared().homeDump.run(id, bot, "building", { dump: extra, travel: false }); } catch (e) { check(); log("warn", `couldn't put things away: ${e.message}`); } }
    for (const x of [...tl.map(n => ({ item: n, count: 1, tool: true })), ...shopping().filter(x => supplies.stock(x.item) > 0)]) {
      check(); if (slots() <= 2) break;
      const need = Math.min(x.count, Math.max(1, supplies.stock(x.item, x.tool)));
      if (!x.tool && st.unpack && st.sources(x.item, { plain: true }).reduce((n, r) => n + r.count, 0) < need) { set("fetching", `waiting for ${words(x.item)} to be unpacked`); try { const u = st.unpack(x.item, need, { requester: "building" }); if (u?.task) await Promise.race([u.wait(), nap(120000)]); } catch {} check(); }
      set("fetching", `taking ${need} ${words(x.item)} from storage`);
      const r = await T.takeFromNetwork(bot, { api: st, item: x.item, need, pick: x.tool ? () => true : null, exact: true, goals, walk: plainWalk, check, by: "building", keepFree: 2, say: () => {} });
      got += r.got || 0; tellTeam(); if (!r.got) { supplies.miss(x.item); log("warn", `no ${x.item} from storage: ${(r.problems || []).join("; ") || "none loose"}`); }
    }
    if (settings().alone) { if (!got) dryUntil = now() + 120000; empty.clear(); tpTries = 0; return; }
    shopAfter = got ? 0 : now() + 60000; empty.clear(); tpTries = 0; supplies.order(project, team); const first = supplies.jobFor(id, bot, project, team, true); if (first) await gather(first);
  }
  async function goHome(st, item) {
    if (settings().alone) { if (gap(bot.entity.position) > 60 && !await getThere()) throw new Error("couldn't get back to its storage"); return; }
    const near = () => { try { if (settings().dimension && travel.worldOf(bot) !== travel.storageWorld()) return false; const me = bot.entity.position; return st.sources(item, { plain: false }).some(r => r.chest && Math.hypot(r.chest.x - me.x, r.chest.y - me.y, r.chest.z - me.z) <= settings().walkMax); } catch { return false; } };
    if (near() && gap(bot.entity.position) > 60) return; if (near() && settings().storageNear) return;
    // No home at storage: over to a bot of ours that stands there. /home brings it back afterwards.
    if (home?.has()) { if (near()) return; set("fetching", "teleporting to a bot at the chests"); if (!await travel.toStorage(bot, id, settings(), tripIo())) { check(); throw new Error("couldn't get to the chests: no bot there let it in"); } return; }
    const cmd = settings().homeCommand || "/home"; set("fetching", `${cmd}`); if (!await teleport(cmd)) { if (lib("teleport").missing(bot, cmd) && await lib("teleport").walkHome(bot, { ...tripIo(), limit: hikeMax() || 1 })) return; check(); if (!near()) throw new Error(`${cmd} didn't go through`); }
  }
  let buyAfter = 0;
  async function waitForSupplies(list) {
    state.missing = list.map(x => x.item);
    const r = supplies.order(project, team), far = gap(bot.entity.position) > 24;
    // Somebody at the build waits to be relieved: standing around here helps nobody.
    if (far && [...relief()].some(b => b !== id && team.sites.has(b)) && await getThere()) { team.sites.set(id, { bot, name }); return; }
    const near = !!home?.has() && !canReturn() && hikeMax() > 0 && travel.worldOf(bot) === "overworld";   // it can mine around here, on foot
    if (shop_.on() && now() >= buyAfter) {   // only what nobody makes or brings already
      const l = [...r.stuck || [], ...(r.under || []).filter(x => x.self)].map(x => list.find(y => y.item === x.item)).filter(Boolean), earn = await askShop(l); if (earn === true) return;
      if (earn && mayLeave() && leave()) { state.trips++; set("gathering", "getting something to sell, for what the shop has", "info"); try { await own_.trip([], [], { earn }); } catch (e) { check(); buyAfter = now() + 60000; throw e; } buyAfter = now() + 5000; return; }
    }
    const mine = mayLeave() || near ? supplies.jobFor(id, bot, project, team) : (relief().add(id), null);
    if (mine) return gather(mine);
    idle = now(); set("waiting", `waiting for materials: ${r.text}`, "info"); await holdSafely(); await nap(8000);
  }
  let deaths = 0; const onDeath = () => { deaths++; };
  // A crew on its own: out for raw materials, crafted there, and back (alone.js).
  const own_ = createAlone({ bot, id, settings, team, travel, lib, goals, shared, handmade, box, carried, needs: () => new Set(project.needs().map(n => n.item)), canReturn, log, pace: rates, scale: napScale, deaths: () => deaths, plain, needCount: item => project.needs().reduce((n, x) => n + (x.item === item ? x.count : 0), 0), io: () => ({ check, ...tripIo() }) });
  // What must not be sold: all that is still to be placed, whatever it is made of, and helper blocks.
  let wants = { at: 0, set: null };
  function needed(n) {
    if (!wants.set || now() - wants.at > 60000) { const set = wanted(), l = project.needs().map(x => ({ item: x.item, count: x.count })); if (handmade && l.length) try { const p = handmade.plan(project.registry, l, new Map()); for (const k of p.raw.keys()) set.add(k); for (const s of p.steps) { set.add(s.item); if (s.from) set.add(s.from); for (const k of s.recipe?.uses?.keys() || []) set.add(k); } } catch {} wants = { at: now(), set }; }
    return wants.set.has(n) || kit.isGear(n) || /_log$/.test(n) || Object.values(TOOLS).some(r => r.test(n));
  }
  // How many of an item the whole build still lacks that no other bot has with it. Helper blocks: everybody needs its own.
  const stillOpen = item => { let n = 0, listed = false; for (const x of project.needs()) if (x.item === item) { n += x.count; listed = true; } if (!listed) return Infinity; for (const [b, m] of team.carrying) if (b !== id) n -= m.get(item) || 0; return Math.max(0, n); };
  const shop_ = createBuyer({ bot, id, settings, team, open: stillOpen, tellTeam, purpose: `building:${project.id}`, shared, handmade, own: own_, carried, plain, keeps: needed, notForMoney: n => n === "diamond" && lacks().length > 0, pace: rates || { one: () => 5, trip: () => 180, buying: () => 2, note() {} }, log, io: () => ({ check, ...tripIo() }) });
  // The shop first. true: it bought something or got moved, so look again what is missing. Else what to gather and sell first, or null.
  async function askShop(list) {
    if (!shop_.on() || !list.length) return null; await holdSafely(); set("shopping", "looking at what the shop has"); const r = await shop_.before(list, { mayGo: canReturn() && mayLeave() }); tellTeam();
    if (r?.away) { team.sites.delete(id); log("info", "the shop command took it away from the build, so it isn't used any more"); } if (r?.got || r?.away) { empty.clear(); tpTries = 0; return true; } return r?.earn ? io => shop_.earn(r.earn, list, io) : null;
  }
  let hungry = false;   // Auto eat has nothing left to eat: time to hunt
  const tooHard = () => team.hard ||= new Map();   // item -> when to try again: nobody of the crew could get it
  async function onItsOwn(list, tools, food = false) {
    let earn = null;
    if (handmade && !food && shop_.on() && (list.length || tools.length)) {
      earn = await askShop(list); if (earn === true) return; list = list.filter(x => own_.possible(x.item) || shop_.open(x) > 0);   // another bot has it already, or is buying it
      list = list.map(x => { const n = own_.possible(x.item) ? x.count : own_.makeable(x.item, x.count); return n ? { ...x, count: n } : x; });   // with parts from the shop it can make more
    }
    if (handmade && !food) {
      const cant = list.filter(x => !own_.possible(x.item) && !own_.makeable(x.item, x.count) && !(earn && shop_.sells(x.item))), dear = list.filter(x => !cant.includes(x) && !own_.possible(x.item) && !own_.makeable(x.item, x.count)); list = list.filter(x => !dear.includes(x)); const later = list.filter(x => tooHard().get(x.item) > now()); list = list.filter(x => !cant.includes(x) && !later.includes(x)); state.missing = [...cant, ...later].map(x => x.item); state.cannot = cant.map(x => x.item);
      if (!list.length && !earn && !tools.includes("pickaxe") && (cant.length || later.length)) { set("waiting", cant.length ? `only you can bring ${cant.slice(0, 5).map(x => `${x.count} ${words(x.item)}`).join(", ")}` : `it couldn't get ${later.slice(0, 5).map(x => words(x.item)).join(", ")}, and tries again later`, "alert"); await holdSafely(); await nap(15000); return; }
    }
    if (!food && !earn && !list.length && !tools.length) { set("waiting", "the others get what is missing"); await nap(5000); return; }
    if (now() < shopAfter) { set("waiting", "a while before it tries again to get materials"); await holdSafely(); await nap(5000); return; }
    if (!leave()) return stay();
    state.trips++; set("gathering", food ? "looking for something to eat" : earn && !list.length ? "getting something to sell, for what the shop has" : `getting ${list.slice(0, 3).map(x => `${x.count} ${words(x.item)}`).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""} by itself`, "info");
    try { const r = await own_.trip(list, tools.filter(t => t !== "pickaxe"), { earn }); tellTeam(); shopAfter = r.problems.length && !r.made ? now() + 60000 : 0; state.missing = r.short.map(x => x.item); for (const x of r.short) if (!r.made && carried(x.item) === 0) tooHard().set(x.item, now() + 20 * 60000); }
    catch (e) { check(); shopAfter = now() + (e.gone ? 15000 : 60000); tellTeam(); if (e.gone) log("info", `trip over: ${e.message}`); throw e; }
    empty.clear(); tpTries = 0;
  }
  let kitAfter = 0, resting = false, bad = null, lost = []; const lacks = () => { if (!bot.inventory) return state.gear || []; const l = settings().alone && settings().gear && handmade ? kit.missing(bot) : []; state.gear = l; return l; };
  // A bot of a crew on its own makes itself a full set of diamond gear before it goes out for the build at all.
  // Until then it only places what it carries. Only one that gets nowhere for an hour, or keeps dying over
  // it, works for the build for a while. anyway: also with a full bag, when nothing of it can be placed.
  async function gearUp(anyway = false) {
    const l = lacks(), st = store_(); if (!l.length) { bad = null; resting = false; return false; }
    if (now() < kitAfter && !(resting && kit.ready(bot).length && now() > kitAfter - 80 * 60000)) return false;
    if (slots() < 8 && !anyway && gap(bot.entity.position) <= 24) { if (await tossJunk()) return true; if (slots() < 8) return false; }   // first it places what it carries
    if (!leave()) return false; resting = false;
    if (st?.stock && gap(bot.entity.position) <= 24) for (const [item, need] of [...l.map(n => [n, 1]), ["diamond", kit.cost(l) - carried("diamond")]]) if (need > 0 && st.stock(item, { plain: false }) > 0) { set("fetching", `taking ${words(item)} from storage`); try { await lib("trade").chests.takeFromNetwork(bot, { api: st, item, need, pick: () => true, exact: true, goals, walk: plainWalk, check, by: "building", keepFree: 2, say: () => {} }); } catch (e) { check(); log("info", `no ${words(item)} from storage: ${e.message}`); } }
    // Diamonds from the shop, or the pieces when it has only those.
    const less = kit.cost(kit.missing(bot)) - carried("diamond"); let earn = null;
    if (less > 0 && shop_.on()) { const some = shop_.sells("diamond") === false ? kit.missing(bot).filter(n => shop_.sells(n)).map(item => ({ item, count: 1 })) : []; earn = await askShop(some.length ? some : [{ item: "diamond", count: less }]); if (earn === true) return true; }
    state.trips++; set("gearing up", `making its own gear, ${l.length} pieces to go`, "info");
    const from = kit.todo(bot), died = deaths, t0 = now(); let left = l, err = null;
    try { left = await own_.kitUp({ check, ...tripIo() }, 60, { earn }); } catch (e) { check(); err = e; log(e.gone ? "info" : "warn", `couldn't make its gear: ${e.message}`); }
    lost = lost.filter(t => t > now() - 4 * 3600000); if (deaths > died) lost.push(now());
    if (!err && !left.length) { log("info", "has its full diamond gear"); kitAfter = 0; bad = null; }
    else {
      if (deaths === died && kit.todo(bot) < from) bad = null; else { bad ||= { n: 0, since: t0 }; bad.n++; }
      if (lost.length >= 3 || bad && bad.n >= 3 && now() - bad.since >= 60 * 60000) { resting = true; bad = null; lost = []; kitAfter = now() + 90 * 60000; log("info", `goes on without ${lacks().map(words).join(", ")} for now`); }
      else kitAfter = now() + (err?.gone ? 15000 : err?.stayed ? 60000 : bad ? (items().some(i => TOOLS.pickaxe.test(i.name)) ? Math.min(10, 2 * bad.n) : 1) * 60000 : err ? 15000 : 0);
    }
    lacks(); tellTeam(); empty.clear(); tpTries = 0; return true;
  }
  // What the build has no use for goes to the drop-off chest of the crew's own storage.
  async function putAway(extra) {
    const c = store_()?.dropoffChest?.(bot); if (!c || !items().some(extra)) return false; set("fetching", "putting things away");
    try { return await lib("trade").chests.useChest(bot, c, { goals, walk: plainWalk, say: () => {}, label: "the drop-off chest" }, async w => await lib("trade").inventory.putIntoChest(bot, w, extra, { check }) > 0); } catch (e) { check(); log("warn", `couldn't put things away: ${e.message}`); return false; }
  }
  // What the crew is short of, for whoever picks the next thing to build.
  function tellShort() {
    if (!settings().alone) return; const all = team.shortOf ||= new Map(), t = now(); all.set(id, { t, food: own_.points(), pick: items().some(i => TOOLS.pickaxe.test(i.name)), full: tossed > t - 10 * 60000, cannot: state.cannot || [] });
    for (const [k, v] of all) if (v.t < t - 5 * 60000) all.delete(k); const l = [...all.values()], hard = [...tooHard()].filter(([, u]) => u > t).map(([i]) => i);
    team.short = { food: Math.round(l.reduce((n, x) => n + x.food, 0) / l.length), noFood: l.filter(x => !x.food).length, tools: l.filter(x => !x.pick).length, chests: l.some(x => x.full), hard, cannot: [...new Set(l.flatMap(x => x.cannot))],
      smelting: !handmade ? [] : [...new Set(project.needs().map(n => n.item))].filter(n => { try { return handmade.plan(project.registry, [{ item: n, count: 1 }], new Map(), { bench: false }).steps.some(s => s.kind === "smelt"); } catch { return false; } }) };
  }
  let tossed = 0, toldAt = 0;
  async function tossJunk() {
    const spareFood = i => bot.registry.foodsByName?.[i.name] && carried(i.name) > 128, useful = wanted(); if (await putAway(i => plain(i) && !isTool(i) && !/^(crafting_table|furnace|coal|charcoal)$/.test(i.name) && (spareFood(i) || !useful.has(i.name) && !bot.registry.foodsByName?.[i.name]))) return true;
    if (shop_.on() && await shop_.sellSpare() > 0 && slots() > 1) return true;
    tossed = now();
    if (settings().alone) { set("tidying up", "throwing away what it can't use"); return await bag.empty(bot, own_.junk(8), { check, plain }) > 0; }
    const w = wanted(), need = new Set(project.needs().map(n => n.item)); let n = 0; check();
    for (const i of items()) if (plain(i) && !isTool(i) && !bot.registry.foodsByName?.[i.name] && i.name !== "crafting_table" && i.name !== "furnace" && (!w.has(i.name) || FILLER.includes(i.name) && !need.has(i.name) && carried(i.name) > 192)) { try { await bot.tossStack(i); n++; } catch {} await nap(250); check(); if (slots() >= 8) break; }
    return n > 0;
  }
  let idle = 0;   // when it last had nothing to do but wait for materials
  async function gather(mine) {
    const s = settings(), keep = !!home?.has(), had = carried(mine.item), what = words(mine.item), where = native(mine.item);
    set("gathering", `getting ${mine.count} ${what} itself`, "info"); team.sites.delete(id);
    try {
      let there = false;
      if (travel.worldOf(bot) !== where) {
        if (where !== "overworld") throw new Error(`${what} is only found in the ${where === "the_end" ? "End" : "Nether"}`);
        const out = await travel.toOverworld(bot, id, s, { ...tripIo(), memo: team.exits ||= {}, home: keep ? null : s.homeCommand || "/home" }); check();
        if (!out.ok) throw new Error(`couldn't get out of here for it. ${out.why}`); there = out.landed; set("gathering", `getting ${mine.count} ${what} itself`);
      } else if (keep && !canReturn() || !usable(s.rtpCommand)) { await own_.goOut(where, { check, ...tripIo() }); const n = carried(mine.item); await own_.get(mine.item, mine.count, { check, ...tripIo() }); supplies.done(mine, { got: carried(mine.item) - n, kept: keep }); shopAfter = 0; return; }
      const g = await shared().gathering.collect(id, { item: mine.item, count: mine.count, reason: "base building", where: "rtp", timeoutMs: 45 * 60000, keep, there, hold: true });
      const got = keep && active && bot.entity ? Math.max(0, carried(mine.item) - had) : g?.got || 0; tellTeam();
      log("info", `gathering ${mine.item}: ${got} (${g?.message || ""})`); supplies.done(mine, { ...g, got, kept: keep });
    } catch (e) { supplies.done(mine, { got: 0, message: e.message }); check(); log("warn", `couldn't gather ${mine.item}: ${e.message}`); }
    shopAfter = 0;
  }
  const holdSafely = async () => { try { bot.clearControlStates?.(); } catch {} };

  async function pass() {
    check(); at = project.viewOf(bot); tellTeam(); if (gap(bot.entity.position) <= 24) team.sites.set(id, { bot, name });   // also with nothing to build with: it can let others in
    if (trip && settings().alone) { const t = trip; trip = null; for (const f of t.done) f({ ok: false, error: "this build's bots are on their own, they don't use storage" }); }
    if (trip && !leave()) { const t = trip; trip = null; relief().delete(id); for (const f of t.done) f({ ok: false, error: "it is the last bot at the build and couldn't get back there" }); }
    if (trip) { const t = trip; trip = null; let r = null; try { set("delivering", t.reason || "taking things home"); const w = wanted(); r = await shared().homeDump.run(id, bot, t.reason || "building", { dump: i => plain(i) && !isTool(i) && !w.has(i.name), travel: true }); } finally { for (const f of t.done) f(r); } return; }
    if (home?.homeless() && !project.finished()) { if (!await getThere()) return; team.sites.set(id, { bot, name }); set("settling in", "saving its home here"); await home.settleIn(tripIo()); check(); ways().delete(id); return; }
    if (project.finished()) { const b = project.bp; set("done", `${project.name} is finished`); onDone(); return; }
    if (await gearUp()) return;
    // Before going out for things: a part of it may stand already. A big build can't be seen whole from one spot, so not over and over.
    if (!project.seen() && gap(bot.entity.position) <= 24 && now() >= lookAt) { lookAt = now() + 60000; set("looking", "comparing the plan with what is there"); await project.survey(at); check(); }
    if (toolsWanted().includes("pickaxe") || (!items().some(i => wanted().has(i.name)) && project.needs().length)) if (!(now() < shopAfter)) return fetch();
    if (now() - toldAt > 20000) { toldAt = now(); tellShort(); }
    if (hungry && store_() && shared().autoeat?.restock) { set("fetching", "something to eat from the crew's storage"); try { const r = await shared().autoeat.restock(bot, { travel: false, check, say: t => set("fetching", t) }); if (r?.took) { hungry = false; return; } } catch (e) { check(); log("info", `no food from storage: ${e.message}`); } }
    if (hungry) { hungry = false; if (own_.points() < 6 && now() >= shopAfter && mayLeave()) { await onItsOwn([], [], true); return; } }
    if (!await getThere()) return;
    team.sites.set(id, { bot, name });
    if (!project.seen()) { set("looking", "comparing the plan with what is there"); await project.survey(at); check(); }
    if (slots() <= 1 && settings().alone && await tossJunk()) return;
    if (slots() <= 1 && !settings().alone && mayLeave() && (!home?.has() || travel.depots(id).length)) { const w = wanted(), junk = items().filter(i => !w.has(i.name) && !isTool(i) && plain(i)); if (junk.length && shared().homeDump?.run) { trip = { reason: "full of dug out blocks", done: [] }; return; } }
    const noHelp = () => helperCount() < 4 && !settings().noHelpers && now() >= shopAfter && mayLeave() && (settings().alone ? fillerFor() : fillerNames().some(n => supplies.stock(n) > 0));
    if (!settings().alone && noHelp()) return fetch();
    if (toolsWanted().includes("hoe") && now() >= shopAfter && mayLeave() && project.frontier().some(i => project.want(i).name === "farmland") && !project.frontier().some(i => canDo(i) && !project.claimed(i, id))) return fetch();
    if (await makeWay()) return;
    if (await buildSome()) return;
    if (settings().alone && noHelp()) return fetch();   // a trip of its own takes long: first whatever can be built without helper blocks
    if (await tidyUp()) return;
    if (!project.frontier().length) { await project.survey(at); if (project.finished()) return; set("waiting", project.waits() ? "the rest needs things only you can bring" : "the other bots finish their part"); await nap(2000); return; }
    // Work is left, but not with what it carries.
    const missing = project.frontier().some(i => !project.claimed(i, id) && !canDo(i));
    if (missing) {
      // Another bot has just that with it: leave it to that bot for a minute.
      const hoe = toolsWanted().length > 0, lack = new Set(project.frontier().filter(i => !canDo(i)).map(i => itemsOf(project.want(i), project.registry)[0]?.[0]));
      if (!hoe && [...lack].every(n => others(n) > 0) && !shopping().some(x => lack.has(x.item))) { patience = patience || now(); if (now() - patience < 25000) { set("waiting", "the others have what is left to place"); await nap(2500); return; } alone = true; }
      patience = 0; try { return await fetch(); } finally { alone = false; }
    }
    patience = 0;
    set("waiting", "for a spot to work on"); await nap(1500);
  }
  async function loop() {
    let errors = 0;
    while (active) {
      if (!online() || held()) { set("waiting", !bot.entity ? "for the bot to connect" : "Combat & safety has the bot"); await nap(1000); continue; }
      const t0 = now(); try { await pass(); errors = 0; await nap(now() - t0 < 10 ? 50 : 1); }
      catch (e) {
        if (!active || e.cancelled) break; if (e.hold) { await nap(1000); continue; }
        errors++; project.release(id); set("retrying", e.message); log(errors > 3 ? "warn" : "info", e.message); await nap(Math.min(60000, 1500 * errors * errors));
      }
    }
  }
  let unwatch = () => {};
  const onUpdate = (_, b) => { if (!b?.position) return; const p = b.position, i = project.cellAt(p.x, p.y, p.z); if (at && i >= 0 && project.bp.cells[i]) project.look(i, project.facts.describe(b.stateId), at); if (project.isTemp(p.x, p.y, p.z) && b.boundingBox === "empty" && !b.name.endsWith("snow")) { const x = p.clone(); setTimeout(() => { if (at?.(x.x, x.y, x.z)?.air) project.dropTemp(x.x, x.y, x.z); }, 1500).unref?.(); } };
  return {
    start() { if (active) return; active = true; at = project.viewOf(bot); bot.on("blockUpdate", onUpdate); bot.on("death", onDeath); unwatch = ender.watch(bot, { at: (...p) => at(...p), box, back: backCommand, say: t => log("warn", t) }); loop().catch(e => log("error", `base building stopped: ${e.message}`)); },
    stop() { active = false; unguard(); unwatch(); for (const a of [...aborts]) a(); for (const n of [...naps]) n(); bot.removeListener?.("blockUpdate", onUpdate); bot.removeListener?.("death", onDeath); project.release(id); team.sites.delete(id); team.relief?.delete(id); team.paths.delete(id); team.carrying.delete(id); try { bot.pathfinder?.setGoal(null); bot.clearControlStates?.(); bot.stopDigging?.(); } catch {} try { shared().gathering?.cancelCollect?.(id); } catch {} },
    mayLeave, hungry() { if (!settings().alone) return false; hungry = true; return true; }, idle: () => active && now() - idle < 12000,
    requestTrip(reason) { return new Promise(done => { if (trip) trip.done.push(done); else trip = { reason: reason || "taking things home", done: [done] }; }); },
    keeps: i => wanted().has(i.name), view: () => { lacks(); return { ...state }; }
  };
}
module.exports = { createRunner };
