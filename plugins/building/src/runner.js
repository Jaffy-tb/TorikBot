// One bot on a build: gets there, does whatever the shared project says comes next, fetches what it
// needs from storage, and takes its helper blocks away again. It digs and places only inside the
// box of the build (and right beside it), never breaks blocks somebody else placed, and stops at
// once for Combat & safety, trips home and other jobs.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const place = require("./place"), carts = require("./carts");
const { DIRS } = require("./blocks");
const { itemsOf, matches } = require("./blueprint");
const kit = require("./kit"), { PHASE, FILLER } = require("./project"), ender = require("./ender");
const { REACH } = place;
const HANGS = /wall_torch|ladder|lever|hook|redstone_wire|hopper/;   // what drops when the block it hangs on goes, or leads somewhere
const TAKE = 5;   // taking helper blocks away: the game allows 5.5 from the eyes to the nearest side of a block
const TOOLS = { pickaxe: /_pickaxe$/, shovel: /_shovel$/, axe: /_axe$/, hoe: /_hoe$/ }, BEST = ["netherite", "diamond", "iron", "copper", "stone", "golden", "wooden"];
const plain = i => { try { return lib("clicks").plain(i); } catch { return !i?.customName; } };
const words = n => String(n).replace(/_/g, " ");
const { createTravel, native } = require("./travel"), { createTough } = require("./tough");
const { digBlock } = require("./dig"), { middle, hopOut } = require("./climb"), { createAlone, LIMITS: TIMES } = require("./alone"), { createHandover } = require("./handover"), { createBoard } = require("./board"), bag = require("./bag"), { createBuyer } = require("./shop"), starts = require("./starts"), landing = require("./landing");
const { createShaft } = require("./shaft"), { MARGIN } = require("./zones");   // how far around the box it may put helper blocks

// opts: { bot, id, name, project, settings() -> build settings, team, supplies, online(), notify, log, goals }
// team: { carrying: Map bot id -> Map item -> count, sites: Map bot id -> Mineflayer bot at the site }
const LOG = /_log$/;
const LIMITS = { hangs: 4 * 60000, slow: 12 * 60000, waits: 15 * 60000 };   // when a bot that shows no sign of life is started again (stuck)
function createRunner({ bot, id, name, project, settings, team, supplies, online, notify = () => {}, log = () => {}, goals, onDone = () => {}, onStart,
  storageClose = () => true, storageWalk = () => false, handmade = null, rates = null, orders = null, travel = createTravel({ lib, goals }), home = null, afresh = false, lookedOver = () => false, isBot = () => false, shared = () => globalThis.TorikBotShared || {}, now = Date.now, napScale = 1 }) {
  const goesOver = () => !!shared().gathering?.netherTrips?.(id); if (handmade?.forBot) handmade = handmade.forBot(goesOver);   // the Nether, for what is only found there
  let lookAt = 0, active = false, trip = null, moves = null, lastNote = "", at = null, building = false, empty = new Map(), undo = null, shopAfter = 0, tpTries = 0, patience = 0, alone = false;
  const aborts = new Set(), naps = new Set(), waiters = [], unreachable = new Map();
  const state = { status: "starting", detail: "", placed: 0, dug: 0, trips: 0, failed: 0, since: now(), missing: [] };
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); naps.delete(done); res(); } naps.add(done); });
  const ticks = async (n = 1) => { for (let i = 0; i < n; i++) await new Promise(done => { const t = setTimeout(fin, 200); function fin() { clearTimeout(t); bot.removeListener("physicsTick", fin); done(); } bot.once("physicsTick", fin); }); };
  const pace = (kind, ms) => nap((() => { try { return lib.delay(bot, kind, ms); } catch { return ms; } })());
  const fail = (why, extra) => Object.assign(new Error(why), extra);
  const combatBusy = () => { const c = shared().combat; try { return !!bot.torikHold || !!(c?.isHiding?.(id) || c?.isFleeing?.(id) || c?.isEscaping?.(id) || c?.isRegearing?.(id)); } catch { return false; } };
  // Core gets the bot out of a fall or lava: nothing else then. When that took a teleport somewhere far off, core sends it
  // home as soon as it stands, but not a bot that walks already: so it waits a moment for that, and only then goes on by itself.
  let savedFrom = null, savedBy = 0;
  const saving = () => {
    const p = bot.entity?.position, w = travel.worldOf(bot); if (bot.torikSaving) { if (p) savedFrom ||= { p: p.clone(), w }; savedBy = now() + 20000; return true; } if (!savedFrom) return false;
    if (p && now() < savedBy && (w !== savedFrom.w || Math.hypot(p.x - savedFrom.p.x, p.z - savedFrom.p.z) > 64) && gap(p) > 24) return true; savedFrom = null; return false;
  };
  const held = () => !active || !bot.entity || combatBusy() || saving();
  const check = () => { if (!active) throw fail("stopped", { cancelled: true }); if (!bot.entity) throw fail("not in the game", { hold: true }); if (combatBusy()) throw fail("Combat & safety has the bot", { hold: true }); if (saving()) throw fail("getting out of a fall", { hold: true }); };
  function set(status, detail = "", kind) { state.status = status; state.detail = detail; team.track?.say(id, status, detail); const note = `${status}: ${detail}`; if (kind && note !== lastNote) { lastNote = note; notify(`Base building: ${detail || status}`, kind); } }

  // ---- What it carries
  const items = () => bot.inventory?.items() || [];   // no inventory yet while it logs in
  const carried = n => items().reduce((t, i) => t + (i.name === n && plain(i) ? i.count : 0), 0);
  const slots = () => bot.inventory?.emptySlotCount?.() ?? 9;
  // What it has with it. On a trip of a crew on its own only what it went for counts, as the rest may be a long time
  // coming: two bots with bags full of cobblestone out there kept everybody from getting any.
  // Unless nobody waits for it: slabs for floors whose walls don't stand yet went uncounted, and the others got more of them.
  const heldBack = n => !!settings().alone && inPlan.has(n) && !standstill()(n);
  let bound = null; const bought = new Set();   // bought: what it paid for counts as the crew's until it has left the bag
  const tellTeam = () => { const m = new Map(), out = settings().alone && bot.entity && gap(bot.entity.position) > 24; for (const i of items()) if (plain(i) && (!out || bound?.has(i.name) || bought.has(i.name) || heldBack(i.name))) m.set(i.name, (m.get(i.name) || 0) + i.count); for (const n of bought) if (!m.has(n)) bought.delete(n); team.carrying.set(id, m); if (!out) project.here?.(m.keys()); };
  // near: only bots at the build. What one brings that is far away is no reason to leave in the storage what can be laid now.
  const others = (n, near = false) => { let t = 0; if (alone) return 0; for (const l of [team.carrying, team.making || []]) for (const [b, m] of l) if (b !== id && (!near || team.sites.has(b))) t += m.get(n) || 0; return t; };
  // Helper blocks: a kind the plan itself doesn't use, so building never eats the bot's way up.
  const inPlan = new Set(); for (const w of project.bp.palette) if (w) for (const [n] of itemsOf(w, project.registry)) inPlan.add(n);
  const spare = FILLER.filter(n => !inPlan.has(n)), fillerNames = () => spare.length ? spare : FILLER;
  const isHelper = n => fillerNames().includes(n), HELP = 128;   // so many helper blocks each bot has with it, and never gives away
  const helpers = () => items().filter(i => fillerNames().includes(i.name) && plain(i)), helperCount = () => helpers().reduce((t, i) => t + i.count, 0);
  // Not the last of what a block needs that it opened and has to put back: the soil of a field went into the way back up, and the hole stayed (test, 2026-12-31).
  const owedFor = n => openedUp.reduce((c, k) => c + (project.want(k) ? itemsOf(project.want(k), project.registry).reduce((m, [x, y]) => m + (x === n ? y : 0), 0) : 0), 0);
  const filler = () => helpers().filter(i => !openedUp.length || carried(i.name) > owedFor(i.name)).sort((a, b) => b.count - a.count)[0] || null;
  const wanted = () => { const s = new Set(FILLER); for (const w of project.bp.palette) if (w) for (const [n] of itemsOf(w, project.registry)) s.add(n); for (const c of project.bp.carts || []) s.add(c.name); return s; };
  const isTool = i => Object.values(TOOLS).some(r => r.test(i.name)) || /bucket$|^flint_and_steel$/.test(i.name) || (!!settings().alone && kit.isGear(i.name));
  async function hold(item) {
    const have = bot.heldItem; if (have && have.name === item && plain(have)) return true;
    const it = items().filter(i => i.name === item && plain(i)).sort((a, b) => a.count - b.count)[0]; if (!it) return false;
    await bot.equip(it, "hand"); return bot.heldItem?.name === item;
  }

  // ---- The box, and what may be changed in it
  const box = project.box, inBox = (p, m = 0) => p.x >= box.x1 - m && p.x < box.x2 + 1 + m && p.y >= box.y1 - m && p.y <= box.y2 + 1 + m && p.z >= box.z1 - m && p.z < box.z2 + 1 + m;
  let breakOut = 0, shutIn = 0, rescue = 0, dugOut = 0, dropIn = false;
  const gap = (p, who = bot) => settings().dimension && travel.worldOf(who) !== settings().dimension ? Infinity : Math.hypot(Math.max(box.x1 - p.x, 0, p.x - box.x2 - 1), Math.max(box.y1 - p.y, 0, p.y - box.y2 - 1), Math.max(box.z1 - p.z, 0, p.z - box.z2 - 1));
  // May the bot dig this cell on its way? Helper blocks, and ground that has to go anyway.
  const works = (x, y, z) => project.sealedAt([x, y, z]) || project.sealedAt([x, y + 1, z]);   // inside a closed part or right under it, such as a farm and its rails: nobody digs into that from outside
  function mayDig(x, y, z) {
    if (project.isTemp(x, y, z)) return true;
    if (now() < rescue && (project.ours.has(x, y, z) || project.wantAt(x, y, z)?.name === at(x, y, z)?.name) && !/chest|barrel|hopper|shulker|water|lava|iron_door/.test(at(x, y, z)?.name) && !someoneOn([x, y, z]) && (!works(x, y, z) || works(...footCell()))) return true;   // not the way in either: the wall beside it is as good
    if (now() < breakOut && (project.ours.has(x, y, z) || project.wantAt(x, y, z)?.name === at(x, y, z)?.name) && project.phase(project.cellAt(x, y, z)) === PHASE.frame && !project.carries(x, y, z) && at(x, y - 1, z)?.empty === false && !/farmland|dirt/.test(at(x, y, z)?.name) && !Object.values(DIRS).some(([a, b, c]) => HANGS.test(at(x + a, y + b, z + c)?.name) || HANGS.test(project.wantAt(x + a, y + b, z + c)?.name))) return true;   // never the floor over nothing, nor what something hangs on or will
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
  // Helper blocks on their way out. The timers that take a helper block off the list when nothing is there may just catch
  // one of these: when it does show up, it goes back on the list, or nobody would ever take it away.
  const sent = new Map();
  // Scaffolding put against scaffolding goes on from there, past what stands already. When another bot was quicker, that is
  // a cell nobody meant: known as the build's own from here on, or it would be left alone as somebody else's.
  // The same goes for a second slab put on one that somebody else just doubled, it lands on top, and for a click on a block
  // that is gone by then, it takes that one's place.
  const further = new Map(), mayLand = (p, item) => further.set(p.join(","), { until: now() + 3000, item });
  function goesOn(from) { for (const [a, b, c] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) for (let n = 1; n < (b ? 24 : 9); n++) mayLand([from[0] + a * n, from[1] + b * n, from[2] + c * n], "scaffolding"); }
  // Any other block of a kind this bot put down a moment ago, that shows up near it where the plan has none, with nobody else around: its own, gone
  // astray. On the list of helper blocks it also outlasts a restart. Two slabs and some cobblestone stayed at a finished base.
  const recent = new Map(), justPut = n => { if (n) recent.set(n, now() + 5000); };
  function astray(a, b) {
    const p = b.position, w = project.wantAt(p.x, p.y, p.z); if (!(recent.get(b.name) > now()) || a?.boundingBox !== "empty" || b.boundingBox === "empty" || w && w.name !== "air" || !project.near(p.x, p.y, p.z) || project.isTemp(p.x, p.y, p.z) || project.spoken(p.x, p.y, p.z) || project.HOLDS.test(b.name)) return;
    const o = settings().dimension; if (bot.entity.position.distanceTo(p) > REACH + 2 || outsider(p) || o && travel?.worldOf && travel.worldOf(bot) !== o) return; project.addTemp(p.x, p.y, p.z);
  }
  function arrived(p, name) {
    const l = further.size && further.get(`${p.x},${p.y},${p.z}`); if (l && l.item === name && l.until > now() && !project.ours.has(p.x, p.y, p.z)) { if (project.wantAt(p.x, p.y, p.z)) project.ours.add(p.x, p.y, p.z); else project.addTemp(p.x, p.y, p.z); return; }
    const k = `${p.x},${p.y},${p.z}`; if (!sent.size || !(sent.get(k) > now()) || !FILLER.includes(name) || project.isTemp(p.x, p.y, p.z)) return;
    const w = project.wantAt(p.x, p.y, p.z); if (!w || w.name !== name) project.addTemp(p.x, p.y, p.z);
  }
  function watchPlacing() {
    const had = Object.prototype.hasOwnProperty.call(bot, "placeBlock"), orig = bot.placeBlock;
    const mine = async (ref, face, ...rest) => {
      const p = ref.position.plus(face), me = bot.entity.position; let up = false;
      if (!inBox(p, MARGIN + 1)) throw new Error("outside the build");
      if (mateIn(p.x, p.y, p.z)) { team.away.set(`${p.x},${p.y},${p.z}`, { t: [p.x, p.y, p.z], until: now() + 6000 }); await nap(400); throw new Error("another bot stands there"); }
      if (face.y === 1 && Math.abs(p.x + 0.5 - me.x) < 0.8 && Math.abs(p.z + 0.5 - me.z) < 0.8) {
        const rise = async () => { for (let i = 0; i < 12 && bot.entity.position.y < p.y + 1; i++) await ticks(); return bot.entity.position.y >= p.y + 1; };
        if (!await rise() && await middle(bot, p.x + 0.5, p.z + 0.5, { ticks })) await rise();   // its shoulder may catch a block beside the one over its head
        if (bot.entity.position.y < p.y + 1) throw new Error(`no room to jump (at ${bot.entity.position.toString()}, up to ${p.y + 1}, ${bot.entity.onGround ? "on the ground" : "in the air"}, sneak ${bot.getControlState("sneak")})`);
        if (!overIt && !goingUp) await ticks(); else up = true;
      }
      justPut(bot.heldItem?.name); project.note(at, p.x, p.z); const before = at(p.x, p.y, p.z); project.addTemp(p.x, p.y, p.z); sent.set(`${p.x},${p.y},${p.z}`, now() + 10000); onTrail([p.x, p.y, p.z]); owe([p.x, p.y, p.z], 0); steps?.push([p.x, p.y, p.z]);
      try {
        if (!up) return await orig.call(bot, ref, face, ...rest);
        // It looks down already and is just high enough now: the click goes out at once, before it comes down again.
        bot._genericPlace(ref, face, { forceLook: "ignore", swingArm: "right" }).catch(() => {}); if (!await waitFor(() => at(p.x, p.y, p.z)?.sid !== before?.sid)) throw new Error("the server didn't take the block");
      }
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
  let inShaft = false;   // at work in a shaft with walls all round (shaft.js), which it means to step into
  function edgeGuard() {
    let low = false;
    const solid = (x, y, z) => { const d = at(Math.floor(x), Math.floor(y), Math.floor(z)); return !d || d.boxes.length > 0 || d.fluid; }, R = [[-0.12, -0.12], [-0.12, 0.12], [0.12, -0.12], [0.12, 0.12]];
    // Does it stand on something after the next step, or land at most four blocks down with the speed it has now? A ledge below is no help to a bot that runs past it.
    const safe = (p, v) => {
      let x = p.x + v.x, y = p.y, z = p.z + v.z, vx = v.x * 1.8, vz = v.z * 1.8, vy = 0; if (R.some(([a, c]) => solid(x + a, y - 0.01, z + c))) return true;
      while (y > p.y - 4) { vy = (vy - 0.08) * 0.98; vx *= 0.93; vz *= 0.93; if (!solid(x + vx, y + 0.1, z + vz)) { x += vx; z += vz; } y += vy; if (R.some(([a, c]) => solid(x + a, y, z + c))) return true; }
      return false;
    };
    const edge = () => { if (inShaft) return false; const e = bot.entity, p = e?.position, v = e?.velocity; return !!(p && v && at && e.onGround && inBox(p, 8)) && !safe(p, v); };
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
  const plainWalk = async (goal, label, ms) => { await letIn(goal); const go = g => walk(g, { ms: ms || 60000, think: 5000, edits: false }), far = lib("hike")?.stages; return far ? far(bot, goal, go, { goals }) : go(goal); };   // in stages where the server doesn't show it from here
  // To the storage and the furnaces of its own base. From a roof, or a part nothing leads to yet, there is no way on foot
  // without building one, and its /home stands inside. A bot tried thirteen times in a minute instead.
  let homeBy = 0;
  const baseWalk = async (goal, label, ms) => {
    try { return await plainWalk(goal, label, ms); } catch (e) {
      check(); const p = bot.entity?.position; if (e.cancelled || e.hold || !p || !settings().alone || !own() || home.homeless() || goal.x === undefined || now() < homeBy || !usable(backCommand()) || Math.hypot(goal.x - p.x, goal.y - p.y, goal.z - p.z) < 16) throw e;
      homeBy = now() + 60000; log("info", `${e.message}: goes by ${backCommand()} instead`); if (!await teleport(backCommand())) { check(); throw e; } check(); return plainWalk(goal, label, ms);
    }
  };
  // The pathfinder knows nothing about the button of the way in: a bot on the other side of that door goes through it first.
  async function letIn({ x, y, z, rangeSq = 1 }) {
    const door = doorAt(), me = bot.entity?.position; if (overIt || !door || !at || y === undefined || at(...door)?.name !== "iron_door" || gap(me) > 8 || gap({ x, y, z }) > 8) return;
    const room = project.areaOf([x, y, z].map(Math.floor)), r = Math.max(1, Math.sqrt(rangeSq)) + 0.5, there = (_, g) => room ? within(room.box, ...g.map(Math.floor)) : Math.hypot(g[0] - x - 0.5, g[1] - y, g[2] - z - 0.5) <= r;
    if (there(0, [me.x, me.y, me.z])) return; const way = await route([{ p: null, i: 0 }], there, 1, false), n = way ? way.findLastIndex(w => w[0].startsWith("door")) : -1; if (n < 0) return;
    try { await take(way.slice(0, n + 1)); } catch (e) { if (e.cancelled || e.hold) throw e; log("debug", `through the way in: ${e.message}`); }
  }

  // ---- Getting there
  // home (null: this bot's /home is at storage): a bot whose only home is at a build. See crew.js.
  //   own(): that home is at this build · homeless(): it still has to save one here · settleIn(io): does that · lost(): /home didn't lead here
  const own = () => !!home?.own(), backCommand = () => own() ? settings().homeCommand || "/home" : settings().returnCommand;
  const tripIo = () => ({ interrupted: () => !active || !bot.entity, say: t => { state.detail = t; } });
  // Out of air: no more standing still, whatever it waits for.
  const gasping = () => { const a = bot.oxygenLevel; return bot.entity?.isInWater === true && typeof a === "number" && a <= 6 && /water|kelp|seagrass|bubble/.test(bot.blockAt(bot.entity.position.offset(0, 1.62, 0))?.name || ""); };
  // Where its home took it last, and is that worth trying again when it finds no way on foot?
  let homeAt = null, triedHome = 0;
  const homeWay = () => own() && now() > triedHome && !!usable(backCommand()) && ways().get(id) !== false && !(homeAt && homeAt.distanceTo(bot.entity.position) < 8);
  async function teleport(cmd, minDistance = 8, stop = () => false) {
    if (settings().alone) await own_.ashore({ check, ...tripIo() });
    const ok = await lib("teleport").teleportStill(bot, cmd, { minDistance, waitMs: (settings().returnWaitSeconds + 15) * 1000, interrupted: () => !active || gasping() || stop(), say: (t, k) => notify(`Base building: ${t}`, k) });
    if (ok) try { await Promise.race([bot.waitForChunksToLoad?.(), nap(8000)]); } catch {}
    if (ok && own() && cmd === backCommand()) homeAt = bot.entity.position.clone();
    return ok;
  }
  // Leaving a build far from storage: only a bot that stays there can let the others back in. So the last
  // one waits for another to come back, unless a command brings it there. While new bots are still on
  // their way (team.coming), somebody stays in any case.
  // Whether a bot's command to the build works. "Doesn't" is forgotten after a few minutes and with every new
  // connection: remembered for good, one bad moment kept a bot at the build with a full bag, waiting for
  // somebody to let it back in.
  const FORGET = 5 * 60000, known = team.ways ||= new Map(), refused = team.refused ||= new Map();
  if (known.get(id) === false) { known.delete(id); refused.delete(id); }
  const ways = () => { if (known.get(id) === false && now() - (refused.get(id) || 0) > FORGET * napScale) known.delete(id); return known; };
  const wayFailed = () => { known.set(id, false); refused.set(id, now()); };
  const relief = () => team.relief ||= new Set();   // bots that want to leave but are the last one there
  const letting = () => travel.letting;   // bots that let another one in right now, one at a time
  // Servers without /home or /tpa: it goes for materials on foot and walks back. Only where walking gets
  // it there and back: in the overworld, or with the chests in the same world and near enough.
  const usable = cmd => cmd && !lib("teleport").missing(bot, cmd) ? cmd : null;
  const hikeMax = () => settings().hikeMax ?? 5000;
  const onFoot = () => hikeMax() > 0 && (team.size() < 2 || !settings().bringBots || !usable(settings().tpaCommand)) && (settings().alone ? travel.worldOf(bot) === "overworld" : storageWalk());
  const canReturn = () => !!usable(backCommand()) && ways().get(id) !== false || (settings().bringBots && !!usable(settings().tpaCommand) && hosts().length > 0);
  const isAt = o => !!o.bot.entity && gap(o.bot.entity.position, o.bot) <= 24, hosts = () => [...team.sites].filter(([b, o]) => b !== id && o.name && isAt(o) && !(team.shutIn?.get(b)?.distanceTo(o.bot.entity.position) < 1.5)).map(([b, o]) => ({ ...o, id: b, there: () => isAt(o) }));
  function mayLeave() {
    if (!bot.entity || gap(bot.entity.position) > 24) return true;
    if (team.coming?.() && !hosts().length) return false;
    if (letting().has(id)) return false;
    if (storageClose()) return true;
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
  const TRIES = 3;
  // What the server says meanwhile, for the log. Without its numbers, they could be a place.
  function listen() { let l = ""; const on = (t, where) => { if (where !== "chat" && String(t).trim()) l = String(t).trim().replace(/-?\d[\d.,]*/g, "#").slice(0, 120); }; bot.on("messagestr", on); return { last: () => l, stop: () => bot.removeListener("messagestr", on) }; }
  async function getThere() {
    if (gap(bot.entity.position) <= 24) { tpTries = 0; return true; }
    const s = settings(), far = () => Math.round(gap(bot.entity.position)), knows = ways(), cmd = backCommand();
    if (far() > s.walkMax) {
      if (usable(cmd) && (knows.get(id) !== false || tpTries % 4 === 3 || !hosts().length)) {
        // A teleport that didn't go through (hit, pushed, a slow server) says nothing about the command: tried again, the last time from
        // somewhere else. One miss used to be enough to ask the others from then on, trip after trip.
        const there = () => far() <= s.walkMax; let went = false;
        for (let n = 0; n < TRIES && !went && !there() && usable(cmd); n++) {
          if (n === TRIES - 1 && s.alone && usable(s.rtpCommand) && travel.worldOf(bot) === "overworld") { set("going there", `${s.rtpCommand}, and ${cmd} from there`); await teleport(s.rtpCommand, 32); check(); }
          set("going there", n ? `${cmd}, try ${n + 1}` : cmd); const heard = listen(); const off = () => /cancel/i.test(heard.last()); try { went = await teleport(cmd, 8, off); if (!went) for (let k = 0; k < (off() ? 4 : 16) && !there() && active; k++) await nap(500); } finally { heard.stop(); } check();   // a slow server may still do it
          if (!went && !there()) log("info", `${cmd} didn't bring it back${heard.last() ? `, the server said: ${heard.last()}` : ""}${n < TRIES - 1 ? ", trying again" : ""}`);
        }
        if (there()) knows.set(id, true); else if (went || !own() || !usable(cmd)) wayFailed(); if (went && own() && !there()) home.lost();
      }
      // A bot already at the build lets it in. It saves no home there: with a second home, many servers
      // answer a plain /home with a list, and then no trip home works any more.
      if (far() > s.walkMax && s.bringBots && usable(s.tpaCommand)) {
        const free = () => hosts().find(h => !letting().has(h.id)), until = now() + 90000 * napScale;
        while (active && !free() && hosts().length && now() < until) { set("going there", "waiting for its turn to teleport over"); await nap(500); }
        check(); const host = free();
        if (host) { set("going there", `asking ${host.name} to let it teleport over`); if (s.alone) await own_.ashore({ check, ...tripIo() }); await travel.visit(bot, id, host, s, { ...tripIo(), interrupted: () => !active || !bot.entity || gasping() }); check(); }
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
    justPut(item); project.note(at, t[0], t[2]); project.ours.add(...t);   // before it goes out: the other bots may see the block first
    if (item === "scaffolding" && ref.name === item) goesOn(plan.ref); else { const [a, b, c] = plan.ref, [e, g, h] = DIRS[plan.face]; mayLand([a, b, c], item); mayLand([a + e, b + g, c + h], item); }
    if (plan.sneak) { bot.setControlState("sneak", true); await ticks(1); }
    try {
      await aim(plan.point, plan.look);
      check();   // stopped while it turned its head: started again, it may hold something else by now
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
  async function digOut(t, inside = false) {
    const hole = at(t[0], t[1] - 1, t[2])?.empty && t.join(","), reserve = ms => hole && team.holes.set(hole, now() + ms); reserve(5000);   // nobody sets out over it from now on until it is closed again
    if (crossing(t)) team.away.set(t.join(","), { t, r: 2.4, until: now() + 6000 });   // whoever is there steps aside
    for (let n = 0; n < 10 && crossing(t); n++) await nap(250); if (crossing(t)) { team.holes.delete(hole); return false; } reserve(2500);
    // A wall that is opened may be what somebody is about to step down onto. Somebody as high as the wall only counts where it
    // would fall through: bots shut in together would otherwise wait for each other for ever.
    if (!project.isTemp(...t) && now() < breakOut && now() >= rescue && [...team.sites].some(([b, o]) => { const p = b !== id && o.bot.entity?.position; return p && Math.abs(p.x - t[0] - 0.5) < 3 && Math.abs(p.z - t[2] - 0.5) < 3 && p.y > t[1] + (hole ? -1 : 0.5) && p.y < t[1] + 6; })) { team.holes.delete(hole); return false; }
    const d = at(...t), b = blockAt(t); if (!d || d.air) { if (d) project.dropTemp(...t); return true; }
    if (!b?.diggable) return false;   // how far: place.sight, from the eyes to the side of the block, as the game does it
    const s = inside ? { face: "down" } : place.sight(at, feet(), t, { reach: project.isTemp(...t) ? TAKE : REACH }); if (!s) return false;
    let tool = null; try { tool = bot.pathfinder.bestHarvestTool(b); } catch {}
    if (tool && tool !== bot.heldItem && (tool.type !== bot.heldItem?.type)) await bot.equip(tool, "hand");
    const limit = setTimeout(() => { try { bot.stopDigging?.(); } catch {} }, 20000);
    // By hand this takes seconds: it stays closed off for as long as it takes, and whoever steps onto it all the same comes first.
    let gaveWay = false; const keep = hole ? setInterval(() => { reserve(2500); if (!gaveWay && crossing(t)) { gaveWay = true; try { bot.stopDigging?.(); } catch {} } }, 50) : null;
    try { await digBlock(bot, b, true, new Vec3(...DIRS[s.face])); }
    catch (e) { if (gaveWay) { team.holes.delete(hole); await nap(300); return at(...t)?.sid !== d.sid; } log("debug", `digging: ${e.message}`); lib.report(bot, "dig-failed"); return at(...t)?.sid !== d.sid; } finally { clearTimeout(limit); clearInterval(keep); }
    const ok = await waitFor(() => at(...t)?.sid !== d.sid); if (ok && now() < breakOut && now() >= rescue && !project.isTemp(...t)) { project.openUp(...t); if (!overIt) tough.walls.opened(project.cellAt(...t), deep); } if (ok && now() < rescue) { const k = project.cellAt(...t); if (k >= 0 && project.want(k)) { project.claim(k, id, dropIn ? 120000 : trailing ? 40000 : 8000); if (trailing) openedUp.push(k); } } if (ok) { state.dug++; lib.report(bot, "dig-ok"); }
    if (ok && project.isTemp(...t)) project.dropTemp(...t);
    return ok;
  }
  const cartIo = { get bot() { return bot; }, id, project, claims: team.carts ||= new Map(), at: (...p) => at(...p), feet, carried, hold, aim, approach: (...a) => approach(...a), check, set, nap, waitFor, log, now, click: (t, s) => bot.activateBlock(blockAt(t), new Vec3(...DIRS[s.face]), new Vec3(...s.cursor)) };
  const maxTier = () => team.blind.bad < 3 || team.blind.ok > team.blind.bad * 4 ? 3 : 1;

  // What the block at cell i needs next, from where the feet are: { do, ... }, or null when it can't be
  // done from here. from: feet position; dry: only ask whether it can be done.
  const inSealed = (p, m) => project.sealedAt(p.map(v => Math.floor(v + 0.01)), m);
  function nextStep(i, from, reach = REACH) {
    const t = project.pos(i), w = project.want(i), d = at(...t); if (!d) return null;
    const top = project.topOf(i), rail = top && project.isTemp(...top) && /rail$/.test(at(...top)?.name);
    if (project.look(i, d, at) === 1) { if (!rail) return { do: "done" }; const s = canDigFrom(from, top, reach); return s ? { do: "dig", t: top } : { do: "done" }; }
    // A helper block it stands on itself: it would drop into the very spot, climb out on a new one, and so on (closing a ceiling it had opened,
    // for a minute and more: test, 2026-12-31).
    if ((overIt || w.name !== "air") && !d.empty && project.isTemp(...t) && Math.floor(from[0]) === t[0] && Math.floor(from[2]) === t[2] && Math.abs(from[1] - t[1] - 1) < 0.1) return null;
    // What closes a part off goes in from outside, once everybody is out of there.
    if (project.phase(i) === PHASE.close && inSealed(from)) return null;
    if (project.phase(i) === PHASE.close) for (const [b, o] of team.sites) if (b !== id && o.bot.entity && inSealed([o.bot.entity.position.x, o.bot.entity.position.y, o.bot.entity.position.z])) return null;
    const f = project.facts, digIt = () => { const s = canDigFrom(from, t, reach); return s ? { do: "dig", t } : null; };
    const weed = project.wrongPlant(t, d), crop = !project.ours.has(...t) && !weed && project.guarded(at, t);   // somebody's crop: left alone unless the build may dig it
    // Water or lava beside a cell that gets opened is shut off first, else it runs in.
    if (w.name === "air") {
      if (d.fluid) { if (w.props.flow) return { do: "done" }; const fl = filler(); if (!fl) return { do: "need", item: fillerFor() || fillerNames()[0] }; const p = fill(from, t, fl.name, true); return p && { ...p, dries: true }; }
      if ((crop || !d.natural) && !weed && !project.ours.has(...t) && (crop || !project.ownWall(t, d) && !project.ownStray(t, at))) return { do: "blocked", d: crop || d };
      const wet = Object.values(DIRS).map(([a, b, c]) => [t[0] + a, t[1] + b, t[2] + c]).find(n => { const x = at(...n), q = project.wantAt(...n); return x?.fluid && !(q && (q.name === "water" || q.name === "lava")); });
      if (wet) { const fl = filler(); if (!fl) return { do: "need", item: fillerFor() || fillerNames()[0] }; const o = project.wantAt(...wet); const p = fill(from, wet, fl.name, !!o); if (p) return p; }
      return digIt();
    }
    const [[item] = []] = itemsOf(w, project.registry); if (crop && !d.replaceable && d.name !== w.name) return { do: "blocked", d: crop };
    if (w.name === "farmland" || w.name === "dirt_path") {
      if (/^(dirt|grass_block|coarse_dirt|dirt_path)$/.test(d.name)) {
        const above = at(t[0], t[1] + 1, t[2]); if (above && !above.air) { const u = [t[0], t[1] + 1, t[2]], s = above.empty && !above.fluid && (project.ours.has(...u) || project.wantAt(...u)?.name === above.name) && canDigFrom(from, u, reach); return s ? { do: "dig", t: u } : null; }   // trampled under its plant
        const re = w.name === "farmland" ? TOOLS.hoe : TOOLS.shovel; if (!items().some(x => re.test(x.name))) return { do: "need", tool: w.name === "farmland" ? "hoe" : "shovel" };
        return place.sight(at, from, t, { faces: ["up"], reach }) ? { do: "till", t, re } : null;
      }
    }
    if (w.name === "water" || w.name === "lava") {
      if (!d.replaceable) return d.natural || project.ours.has(...t) || project.ownStray(t, at) ? digIt() : { do: "blocked", d };
      if (!carried(item)) return { do: "need", item };
      return pourFrom(from, t, reach) ? { do: "pour", t, item } : null;
    }
    if (d.name === w.name && !d.replaceable) {        // the right block, not finished or turned wrong
      if (/_slab$/.test(w.name) && w.props.type === "double" && d.props.type !== "double") { if (!carried(item)) return { do: "need", item }; const s = place.sight(at, from, t, { faces: [d.props.type === "bottom" ? "up" : "down"] }); return s ? { do: "put", t, item, plan: { ref: t, face: s.face, cursor: s.cursor, point: s.point, tier: 0, sneak: false, look: null } } : null; }
      if (/candle$/.test(w.name) && Number(d.props.candles) < Number(w.props.candles)) { if (!carried(item)) return { do: "need", item }; const s = place.sight(at, from, t); return s ? { do: "put", t, item, plan: { ref: t, face: s.face, cursor: s.cursor, point: s.point, tier: 0, sneak: false, look: null } } : null; }
      const click = w.name === "repeater" ? d.props.facing === w.props.facing && d.props.delay !== w.props.delay : w.name === "comparator" ? d.props.facing === w.props.facing && d.props.mode !== w.props.mode
        : /_trapdoor$|_fence_gate$/.test(w.name) && !/^iron_/.test(w.name) ? (!/_trapdoor$/.test(w.name) || (d.props.facing === w.props.facing && d.props.half === w.props.half)) && d.props.open !== w.props.open : false;
      if (click) return place.sight(at, from, t) ? { do: "click", t } : null;
      if (w.props.waterlogged === "true" && d.props.waterlogged === "false" && matches({ ...d, props: { ...d.props, waterlogged: "true" } }, w)) { if (!carried("water_bucket")) return { do: "need", item: "water_bucket" }; return place.sight(at, from, t, { reach }) ? { do: "pour", t, into: true, item: "water_bucket" } : null; }
      return digIt();
    }
    if (!d.replaceable || (d.name === "snow" && d.props.layers !== "1")) {
      if (project.tinted(i) && !carried(item)) return { do: "need", item };   // a storage in use: its floor stays whole until the new block is here
      if (weed || project.ours.has(...t) || project.ownWall(t, d) || project.ownStray(t, at) || (d.natural && project.clear) || (w.name === "farmland" && d.name === "dirt")) return digIt();
      return { do: "blocked", d };
    }
    const put_ = w.name === "farmland" || w.name === "dirt_path" ? "dirt" : item; if (!put_) return { do: "blocked", d: { name: w.name } };
    if (!carried(put_)) return { do: "need", item: put_ };
    // A slope: first a rail at its upper end, which goes again once the slope is there. Should the slope have come off
    // since, what the build has put at that end comes out for a moment.
    if (top && !/rail$/.test(at(...top)?.name)) { if (!at(...top)?.replaceable) { const s = (project.isTemp(...top) || overIt && (project.ours.has(...top) || project.wantAt(...top)?.name === at(...top)?.name)) && canDigFrom(from, top, reach); return s ? { do: "dig", t: top } : null; } const p = place.plan(at, from, top, { name: "rail", props: {} }, f.of("rail"), { maxTier: maxTier(), reach }); return p ? { do: "put", t: top, item: put_, plan: p, helper: true } : null; }
    const o = place.partnerOf(w, t), other = o && at(...o), pair = other && other.name === w.name && other.props.type === "single" && other.props.facing === w.props.facing ? o : null;
    // The second half of a bed, door or tall plant needs its place too: a helper block there goes first.
    const h = /_bed$/.test(w.name) ? DIRS[w.props.facing] : w.props.half === "lower" ? [0, 1, 0] : null, u = h && [t[0] + h[0], t[1] + h[1], t[2] + h[2]];
    if (u && project.isTemp(...u) && !at(...u)?.empty) { const s = canDigFrom(from, u, reach); return s ? { do: "dig", t: u } : null; }
    const wf = f.of(w.name === "farmland" ? "dirt" : w.name, w.props) || { boxes: [[0, 0, 0, 1, 1, 1]] };
    // Rails, plates and the like drop when what is under them is swapped: not on a helper block that still has to make way.
    const under = [t[0], t[1] - 1, t[2]]; if (overIt && !wf.boxes.length && project.isTemp(...under) && at(...under)?.empty === false && project.wantAt(...under) && project.wantAt(...under).name !== "air") return null;
    const plan = place.plan(at, from, t, w.name === "farmland" ? { name: "dirt", props: {} } : w, wf, { maxTier: maxTier(), partner: pair, reach });
    return plan ? { do: "put", t, item: put_, plan } : null;
  }
  // A cell nobody gets at any more in the finished build: no helper block goes in there, unless nothing got further for a while.
  function shutOff([x, y, z]) { if (!project.bp.layers) return false; const o = project.origin; return (team.shut ||= require("./shut").create(project.bp, project.facts, TAKE - 1))(x - o.x, y - o.y, z - o.z); }
  const inEntry = ([x, y, z]) => { const e = project.bp.entrance, o = project.origin; return !!e && !overIt && Math.abs(x - e.x - o.x) < 2 && z === e.z + o.z && y >= e.y + o.y && y < e.y + o.y + 2; };
  function barred([x, y, z]) {
    if (trailing && team.ended && inEntry([x, y, z])) return true;   // the doorway and right before it: at the end a pillar there keeps everybody in or out
    if (!shutOff([x, y, z]) || at(x, y, z)?.fluid) return false;
    const t = now(), g = team.got ||= { n: -1, at: t, seen: 0 }; if (t - g.seen > 1000) { const n = project.progress().done; if (n !== g.n || team.ended && !project.frontier().length) { g.n = n; g.at = t; } g.seen = t; } return t - g.at < 12000;
  }
  // One that had to go in there all the same, to climb out of it or to put a slab against, comes away again right after.
  // For a few seconds nobody closes the floor around it.
  const owed = team.owed ||= new Map(), owe = (t, ms) => { if (overIt && shutOff(t)) owed.set(t.join(","), { id, t: [...t], from: now() + ms, tries: 0 }); };
  const held_ = p => { for (const { t, from } of owed.values()) if (p[1] === t[1] + 1 && Math.abs(p[0] - t[0]) <= 1 && Math.abs(p[2] - t[2]) <= 1 && (p[0] !== t[0] || p[2] !== t[2]) && now() < from + 9000) return true; return false; };
  async function payBack(go) {
    for (const [k, o] of owed) {
      const { t, from } = o, may = () => !someoneOn(t) && !crossing(t) && stood().join(",") !== k && canDigFrom(feet(), t, TAKE);
      if (now() < from) continue; if (!project.isTemp(...t) || at(...t)?.empty) { if (now() > from + 3000) owed.delete(k); continue; }
      if (go && o.id === id && o.tries < 2 && !may()) { o.tries++; try { await approach([{ p: t, i: 0 }], (_, f) => stood().join(",") !== k && !!canDigFrom(f, t, TAKE - 0.3)); } catch (e) { if (e.cancelled || e.hold) throw e; } }
      if (may() && await digOut(t) || now() > from + 30000) owed.delete(k);
    }
  }
  function fill(from, t, item, helper, reach = REACH) { if (helper && barred(t)) return null; const p = place.plan(at, from, t, { name: item, props: {} }, { boxes: [[0, 0, 0, 1, 1, 1]] }, { maxTier: maxTier(), reach }); return p ? { do: "put", t, item, plan: p, helper, filler: true } : null; }
  // Digging a block it stands on is fine only when there is something right below to land on.
  function canDigFrom(from, t, reach = REACH) {
    if (reach > REACH && Math.hypot(t[0] + 0.5 - from[0], t[1] + 0.5 - from[1] - place.EYE, t[2] + 0.5 - from[2]) > 5.05) return null;   // Mineflayer's own limit
    const fy = Math.floor(from[1] - 0.01), over = () => { for (let y = fy; y > t[1]; y--) if (!at(t[0], y, t[2])?.empty) return false; return true; };   // also while it is still dropping onto it
    const under = fy >= t[1] && fy < t[1] + 5 && over() && Math.abs(from[0] - t[0] - 0.5) < 0.8 && Math.abs(from[2] - t[2] - 0.5) < 0.8;
    if (under) { const b = at(t[0], t[1] - 1, t[2]); if (!b || b.empty || b.fluid || !(Math.abs(from[0] - t[0] - 0.5) < 0.3 && Math.abs(from[2] - t[2] - 0.5) < 0.3)) return null; }
    return someoneOn(t) ? null : place.sight(at, from, t, { reach });
  }
  // A bucket goes where the server sees the bot looking: at a side of a block beside the cell.
  // Down in the same pit, where the water would run to: nobody gets out of there on foot any more.
  const inPit = (f, t) => f[1] < t[1] + 0.8 && f[1] > t[1] - 3 && Math.abs(f[0] - t[0] - 0.5) + Math.abs(f[2] - t[2] - 0.5) < 3.5;
  function pourFrom(from, t, reach = REACH) {
    if (place.overlaps(from, t) || overIt && inPit(from, t)) return null;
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
      // A helper block goes on the list before it goes out: stopped right after the click, the bot would take it for somebody else's block next time.
      const early = s.helper && !project.isTemp(...s.t) && project.wantAt(...s.t)?.name !== s.item; if (early) { project.addTemp(...s.t); sent.set(s.t.join(","), now() + 10000); }
      let ok = false; try { ok = await put(s.t, s.item, s.plan); } finally { if (early && !ok) setTimeout(() => { if (at?.(...s.t)?.empty) project.dropTemp(...s.t); }, 3000).unref?.(); }
      if (ok) { state.placed++; globalThis.TorikBotShared?.tally?.(id, "placed", s.item); if (s.dries) project.dry(...s.t); if (s.helper) { const k = project.cellAt(...s.t); if (k < 0 || !project.bp.cells[k] || project.want(k).name === "air" || project.want(k).props.flow || project.look(k, at(...s.t), at) !== 1) { onTrail(s.t); owe(s.t, 2500); project.addTemp(...s.t); steps?.push([...s.t]); } } } return ok;
    }
    if (s.do === "till") { const tool = items().find(x => s.re.test(x.name)); await bot.equip(tool, "hand"); const was = at(...s.t).sid; return await useOn(s.t, ["up"]) && waitFor(() => at(...s.t)?.sid !== was); }
    if (s.do === "click") { const was = at(...s.t).sid; await holdNothing(); return await useOn(s.t) && waitFor(() => at(...s.t)?.sid !== was); }
    if (s.do === "pour" && !s.into && overIt && [...team.sites].some(([b, o]) => b !== id && o.bot.entity && inPit(o.bot.entity.position.toArray(), s.t))) { team.away.set(s.t.join(","), { t: [s.t[0], s.t[1], s.t[2]], r: 3, until: now() + 6000 }); return null; }
    if (s.do === "pour") { const p = s.into ? place.sight(at, feet(), s.t) : pourFrom(feet(), s.t); if (!p || !await hold(s.item)) return false; await aim(p.point); await ticks(1); const was = at(...s.t).sid; bot.activateItem(); return waitFor(() => at(...s.t)?.sid !== was); }
    return false;
  }
  const holdNothing = async () => { try { if (bot.heldItem) await lib("hands").holdSafe(bot, {}); } catch {} };
  // Work on one cell until it's right. "ok" | "fail" | "need" | "far" | "wait"
  // A helper block that hangs right under the cell it is about to close, with nothing below: from on top nobody
  // gets at it any more, and from below only with a whole way of new ones. So it goes first, as long as the cell has something else to hold on to.
  const under_ = new Set();
  async function clearUnder(i, s) {
    if (s.do !== "put" || s.helper) return false; const [x, y, z] = project.pos(i), q = [x, y - 1, z], k = q.join(",");
    if (under_.has(k) || !project.isTemp(...q) || !at(x, y - 2, z)?.empty || s.t && s.t.join() !== [x, y, z].join()) return false;
    if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, c]) => { const d = at(x + a, y, z + c); return d && !d.empty && !d.fluid && !project.isTemp(x + a, y, z + c); })) return false;
    under_.add(k); return !!canDigFrom(feet(), q, TAKE) && !crossing(q) && !crossing([x, y, z]) && await digOut(q);
  }
  async function work(i) { team.track?.cell(id, i); const had = state.placed + state.dug, r = await workOn(i); if (state.placed + state.dug > had) team.track?.did(id); return r; }
  async function workOn(i) {
    project.claim(i, id); const part = project.phase(i);
    for (let n = 0; n < 8; n++) {
      check(); if (project.status[i] === 3 || project.phase(i) !== part) return "ok";   // the rock is out, the rest comes later
      const s = nextStep(i, feet());
      if (!s) return n ? "ok" : "far";
      if (s.do === "done") return "ok";
      if (s.do === "need") { empty.set(s.item || s.tool, now()); project.claim(i, id, 0); return "need"; }   // another bot may have one with it
      if (s.do === "blocked") { project.blocked(i, s.d); return "ok"; }
      if (await clearUnder(i, s)) continue;
      const r = await doStep(i, s); if (r === null) return "wait";
      if (!r) { state.failed++; project.failed(i, `the server didn't take ${s.do === "put" ? words(s.item) : s.do === "dig" ? "digging" : "a click"}`); return "fail"; }
      await pace("click", 50);
    }
    project.failed(i, "it kept coming out wrong"); return "fail";
  }

  // ---- Which cell next
  const canDo = (i, has = carried) => { const w = project.want(i); if (w.name === "air") return true; const [[item] = []] = itemsOf(w, project.registry); const soil = w.name === "farmland" || w.name === "dirt_path", x = soil ? "dirt" : item;
    if (soil && /^(dirt|grass_block)$/.test(at(...project.pos(i))?.name)) return items().some(t => (w.name === "farmland" ? TOOLS.hoe : TOOLS.shovel).test(t.name));
    if (has(x)) return true; if (project.tinted(i)) return false; const d = at(...project.pos(i)); return !d || !d.replaceable && !d.fluid && d.name !== w.name || d.name === w.name && !/_slab$|candle$/.test(w.name); };
  const skip = new Map(); let furtherAt = 0;   // cells it couldn't get to itself just now
  function choices() {
    const t = now(), me = feet(), list = [], have = new Map(), has = n => { if (!have.has(n)) have.set(n, carried(n)); return have.get(n); };
    const inside = [...team.sites.values()].some(o => o.bot.entity && inSealed([o.bot.entity.position.x, o.bot.entity.position.y, o.bot.entity.position.z]));
    const look = (l, near) => { for (const i of l) {
      if (inside && project.phase(i) === PHASE.close) continue;   // somebody is still in there
      if (project.claimed(i, id) || project.resting(i) || (skip.get(i) || 0) > t) continue;
      if (!overIt && tough.is(i)) { if (tough.over(i)) { leaveOut(i); continue; } if (!tough.may(i, id)) { const p = project.pos(i); if (Math.hypot(p[0] + 0.5 - me[0], p[1] - me[1] - 1, p[2] + 0.5 - me[2]) > REACH + 1 || !nextStep(i, me)) continue; } }   // what it can do from right here it does, whoever's turn it is
      if (!canDo(i, has)) continue;
      const p = project.pos(i); if (owed.size && held_(p) || near && !open(i, p)) continue; list.push({ i, p, dist: Math.hypot(p[0] + 0.5 - me[0], (p[1] + 0.5 - me[1] - 1) * 1.2, p[2] + 0.5 - me[2]), crowd: project.ahead(i) * 4 - (project.byDoor(i) ? 40 : 0) });
    } };
    look(project.frontier());   // the chests by the storage room's door (dump, food, output) come before its other ones: the whole crew uses them
    // Nothing there for what it has with it: then what the rooms after those can take of it already, but nothing that needs a bridge first.
    if (!list.length && !overIt && settings().alone && t > furtherAt) { look(project.further(), true); if (!list.length) furtherAt = t + 3000; }
    // Bots spread out: cells close to another bot of this build count as further away.
    for (const [b, o] of team.sites) if (b !== id && o.bot.entity) { const q = o.bot.entity.position; for (const x of list) if (Math.hypot(x.p[0] - q.x, x.p[1] - q.y, x.p[2] - q.z) < 6) x.crowd += 5; }
    const sort = l => l.sort((a, b) => a.dist + (a.crowd || 0) - b.dist - (b.crowd || 0)); if (overIt) return sort(leaveNear(list));
    return sort(onePiece(list));
  }
  function leaveOut(i) { tough.done(i); if (!project.giveUp(i, "no bot found a way to it")) { log("info", `no bot found a way to a block in the shaft of ${project.nameOf(project.zone(i))} yet, so they try once more`); return; } log("warn", `left out one ${project.want(i).name === "air" ? "spot to clear" : words(project.want(i).name)} of ${project.nameOf(project.zone(i))}: no bot found a way to it`); }
  // A bot takes one piece of the build, a room or a part of a big one, and stays with it until nothing is left there that it can
  // do now. It goes back to it after a trip, a meal or a fight. A piece nobody has comes before one another bot works at.
  // For the page: where one piece of work begins and ends. Whoever keeps that record sets team.track.
  const begins = (key, text, total, room) => { try { team.track?.begin?.(id, { key, text, total, room }); } catch {} }, ends = (why, note) => { try { team.track?.end?.(id, why, note); } catch {} }, pauses = (why, note) => { try { team.track?.pause?.(id, why, note); } catch {} };
  let piece = null, pieceAt = 0, asked = 0, told = null; const restful = new Map(), PIECE = 4000;
  // The storage beside the build has what its piece is short of: it gets that and goes on, instead of starting somewhere else.
  let gotOwn = 0;
  function lacksOwn() {
    if (now() - gotOwn < 60000 || !(settings().alone ? store_() && now() >= dryUntil : storageClose()) || now() < shopAfter || slots() < 4) return false;
    let n = 0; for (const x of project.needsOf(piece)) { const short = x.count - carried(x.item); if (short > 0 && supplies.stock(x.item) > 0) n += Math.min(short, supplies.stock(x.item)); }
    if (n < 6) return false; gotOwn = now(); return true;
  }
  function onePiece(list) {
    const t = now(); if (t - asked > 10000) pieceAt = t; asked = t; left_ = 0;   // it was away
    const by = new Map(); for (const x of list) { const z = project.zone(x.i); let l = by.get(z); if (!l) by.set(z, l = []); l.push(x); }
    const own = piece !== null && by.get(piece), others_ = () => { const s = new Set(); for (const [b, z] of team.pieces || []) if (b !== id && team.sites.has(b)) s.add(z); return s; }, rush = l => l.some(x => project.ahead(x.i) <= project.FIRST);
    // A chest that can't be opened goes before the piece it is at, when nobody else sees to it.
    if (own && !(!rush(own) && (() => { const o = others_(); return [...by].some(([z, l]) => z !== piece && !o.has(z) && rush(l)); })())) { pieceAt = t; tellPiece(own); return own; }
    if (piece !== null && t - pieceAt < PIECE && project.frontier().some(i => project.zone(i) === piece && canDo(i))) { left_ = -1; return []; }   // a moment for what it couldn't get at
    if (piece !== null && lacksOwn()) { pauses("missing"); left_ = -2; return []; }
    const free = new Set(leaveNear(list)), taken = new Map(); for (const [b, o] of team.sites) if (b !== id && !o.away?.() && team.pieces?.has(b)) { const z = team.pieces.get(b); taken.set(z, (taken.get(z) || 0) + 1); }
    let best = null, score = Infinity; for (const [z, l] of by) {
      let d = Infinity, n = 0; for (const x of l) if (free.has(x)) { n++; d = Math.min(d, x.dist + project.ahead(x.i) * 4); } if (!n) continue;
      const s = d + (taken.get(z) || 0) * Math.max(16, 40 / Math.max(1, n / 60)) - Math.min(8, n / 4) - (piece !== null && z >> 12 === piece >> 12 ? 6 : 0) + ((restful.get(z) || 0) > t ? 500 : 0); if (s < score) { score = s; best = z; }
    }
    if (best === null) return []; if (piece !== null && project.frontier().some(i => project.zone(i) === piece && canDo(i))) restful.set(piece, t + 45000);
    if (piece !== null && piece !== best) { const l = project.frontier().filter(i => project.zone(i) === piece); if (!l.length) ends("done"); else pauses(l.some(i => canDo(i)) ? "noway" : "missing"); }
    piece = best; pieceAt = t; (team.pieces ||= new Map()).set(id, piece); tellPiece(by.get(best)); return by.get(best);
  }
  function tellPiece(l) { if (!team.track || overIt) return; begins(`room:${piece >> 12}:${piece & 4095}`, `${project.partOf(project.phase(l[0].i))} of ${project.nameOf(piece)}`, told === piece ? undefined : l.length, project.nameOf(piece)); told = piece; }
  // Near the end single blocks are missing all over a big base, and every bot ran across it for each of them. What
  // another bot is a good deal closer to is that one's, as long as it has only a few of those: anybody else goes when
  // it still isn't done after a while.
  let left_ = 0;
  function leaveNear(list) {
    left_ = 0; if (overIt || !list.length) return list; const t = now(), spare = team.spare ||= new Map(), mates_ = [...team.sites].filter(([b, o]) => b !== id && o.bot.entity && !o.away?.()).map(([, o]) => ({ q: o.bot.entity.position, l: [] })); if (!mates_.length) return list;
    for (const x of list) { if (x.dist < 20) continue; let best = null, d = x.dist - 12; for (const m of mates_) { const g = Math.hypot(x.p[0] + 0.5 - m.q.x, (x.p[1] - m.q.y) * 1.2, x.p[2] + 0.5 - m.q.z); if (g < d) { d = g; best = m; } } if (best) best.l.push(x); }
    const gone = new Set(); for (const m of mates_) if (m.l.length <= 8) for (const x of m.l) { const since = spare.get(x.i); if (since === undefined || t - since > 90000) spare.set(x.i, t); if (t - (spare.get(x.i)) < 25000) gone.add(x); }
    if (spare.size > 500) for (const [i, u] of spare) if (t - u > 90000) spare.delete(i); left_ = gone.size; return gone.size ? list.filter(x => !gone.has(x)) : list;
  }
  const near6 = p => Object.values(DIRS).map(([a, b, c]) => [p[0] + a, p[1] + b, p[2] + c]);
  // Can anything be done at this cell yet: is there a side to click, or an open side to dig from?
  function open(i, p) { const d = at(...p); if (!d) return false; const w = project.want(i); return d.replaceable || d.air ? (w.name === "scaffolding" || /_(slab|stairs)$/.test(w.name) ? place.ready(at, p, w) : near6(p).some(q => { const x = at(...q); return x && !x.empty && !x.fluid && !x.replaceable; })) : near6(p).some(q => { const x = at(...q); return x && x.empty; }); }
  // Nothing to build against: the way through the air from the cells wanted to the nearest block, and
  // of that way the first cell that can be filled. -> { p, i } | null
  function bridge(list) {
    // A top slab over something is no use without a block beside it: those cells start from the sides that would help.
    const picky = list.filter(c => /_(slab|stairs)$/.test(project.want(c.i)?.name) && near6(c.p).some(n => at(...n)?.empty === false) && !place.ready(at, c.p, project.want(c.i)));
    if (picky.length) { const p = bridgeTo(picky.slice(0, 10).flatMap(c => place.against(project.want(c.i)).map(([a, b, e]) => ({ i: -1, p: [c.p[0] + a, c.p[1] + b, c.p[2] + e] }))).filter(c => at(...c.p)?.replaceable && !(project.wantAt(...c.p) && project.cellAt(...c.p) >= 0 && project.wantAt(...c.p).name === "scaffolding")), new Set(picky.slice(0, 10).map(c => c.p.join(",")))); if (p || !overIt) return p; list = list.filter(c => !picky.includes(c)); if (!list.length) return null; }
    // Scaffolding hangs on other scaffolding or stands on something, so for that the rest goes first: it often is what carries it.
    // With nothing else left, and nobody at it either, it gets a block to stand on.
    const poles = list.filter(c => project.want(c.i)?.name === "scaffolding"), rest = list.filter(c => !poles.includes(c)); if (rest.length || !poles.length) return bridgeTo(rest);
    if (project.frontier().some(i => project.claimed(i, id))) return null;
    return bridgeTo(poles.slice(0, 10).map(c => ({ i: -1, p: [c.p[0], c.p[1] - 1, c.p[2]] })).filter(c => at(...c.p)?.replaceable), new Set(poles.map(c => c.p.join(","))));
  }
  function bridgeTo(list, any) {   // any: only these sides will do, and the way there can't go through the cells themselves
    const from = new Map(), q = []; for (const c of list.slice(0, 40)) { const k = c.p.join(","); if (!from.has(k)) { from.set(k, null); q.push(c.p); } }
    for (let k = 0; k < q.length && k < 6000; k++) { const p = q[k]; for (const n of near6(p)) { const d = at(...n); if (!d) continue; if (!d.empty && !d.fluid && !d.replaceable) return !any && k < list.length && from.get(p.join(",")) === null ? null : p; const x = n.join(","); if (from.has(x) || any?.has(x) || !inBox({ x: n[0], y: n[1], z: n[2] }, MARGIN) || !d.replaceable || barred(n)) continue; from.set(x, p); q.push(n); } }
    return null;
  }
  let noBridge = 0;   // it couldn't get there: somebody else's turn
  async function bridgeOver(list) {
    if (noBridge > now()) return false; const p = bridge(list), b = team.bridge; if (!p) return false; const fl = filler(); if (!fl) { empty.set("filler", now()); return false; }
    if (b && b.id !== id && b.until > now() && Math.hypot(b.p[0] - p[0], b.p[1] - p[1], b.p[2] - p[2]) < 6) return false;   // one bot at a time bridges to the same spot
    team.bridge = { id, p, until: now() + 15000 };
    set("building", "putting helper blocks out to build from");
    // A cell the plan fills anyway gets its own block, not a helper.
    const real = project.cellAt(...p), own = real >= 0 && project.want(real)?.name !== "air" && project.bp.cells[real] ? () => { const s = nextStep(real, feet()); return s?.do === "put" ? s : null; } : () => null;
    const go = () => own() || fill(feet(), p, fl.name, true);
    if (!go()) try { await approach([{ p, i: 0 }], (_, f) => !!fill(f, p, fl.name, true, REACH - 0.3)); } catch (e) { if (e.cancelled || e.hold) throw e; log("debug", `helper block at ${p}: ${e.message}`); if (team.bridge?.id === id) team.bridge = null; noBridge = now() + 6000; await nap(1000); return false; }
    const s = go(); return !!s && await doStep(0, s) === true;
  }
  // The cell it stands in: the one whose floor carries it, also when it hangs over an edge a little.
  function footCell() {
    const p = bot.entity.position, x = Math.floor(p.x), z = Math.floor(p.z), y = Math.floor(p.y) + (p.y - Math.floor(p.y) > 0.3 ? 1 : 0); if (place.stand(at, x, y, z)) return [x, y, z];
    const near = Object.values(DIRS).concat([[1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1]]).filter(d => !d[1]).map(([a, , c]) => [x + a, y, z + c]).filter(q => Math.abs(p.x - q[0] - 0.5) < 0.85 && Math.abs(p.z - q[2] - 0.5) < 0.85 && place.stand(at, ...q));
    return near.sort((a, b) => Math.hypot(p.x - a[0] - 0.5, p.z - a[2] - 0.5) - Math.hypot(p.x - b[0] - 0.5, p.z - b[2] - 0.5))[0] || [x, y, z];
  }
  const footing = () => footCell().join(",");
  const settle = async () => { if (!bot.entity.onGround) await waitFor(() => bot.entity.onGround, 800); await hopOut(bot, at, { ticks, stand: place.stand }); const p = bot.entity.position, [a, , c] = footCell(), x = a + 0.5, z = c + 0.5; if (Math.hypot(p.x - x, p.z - z) > 0.12) try { await lib("open").straightWalk(bot, new Vec3(x, p.y, z), 1200); } catch {} };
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
      mayLand([x, y, z], d.name); up = project.raise(...t); bot._genericPlace(ref, new Vec3(0, 1, 0), { forceLook: "ignore", delta: new Vec3(0.5, 0.5, 0.5), swingArm: "right" }).catch(() => {});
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
      if (project.tooSoon(t)) throw new Error("something else goes in before that");   // the soil in front of the way in, for one: it would shut in whoever is under there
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
    // Its own way up may stand right in the column it steps out into: away with that first.
    if (overIt) for (let h = footCell()[1] + 1; h >= y; h--) if (project.isTemp(x, h, z) && !at(x, h, z)?.empty) await digOut([x, h, z]);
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
    if (!steps?.length || !trailing && [...team.sites].some(([b, o]) => b !== id && o.bot.entity && steps.some(p => Math.hypot(o.bot.entity.position.x - p[0] - 0.5, o.bot.entity.position.z - p[2] - 0.5) < 2.5 && o.bot.entity.position.y > p[1] - 3))) return;
    const f = footCell(); steps = steps.filter(p => project.isTemp(...p) && !at(...p)?.air);
    for (const p of [...steps].sort((a, b) => a[1] - b[1])) { if (p[0] === f[0] && p[1] === f[1] - 1 && p[2] === f[2] || trailing && (someoneOn(p) || crossing(p))) continue; try { if (canDigFrom(feet(), p, TAKE)) await digOut(p); else if (leanTo(feet(), p)) await leanDig(p); } catch (e) { if (e.cancelled || e.hold) throw e; } }
  }
  // The cheapest way to a place from which able(i, feet, p) says one of the cells can be worked on. It
  // knows only what builders do: walk, go up on helper blocks, bridge a gap with them and dig them
  // out again. That makes it far quicker than the pathfinder, which is then only asked to walk each
  // short stretch. -> [[how, x, y, z], ...] with how = walk | up | edit, or null
  const ROOM = 8, badEnds = new Map(), badSteps = new Map();   // places it couldn't work from or get past, left alone for a while
  // Looks everywhere around first. In the open that is a lot of air, so when it isn't there yet after a good
  // part of it, it looks for a way over what stands there already, and then straight toward the work.
  let halfway = false, climb = false;   // climb: a big heap high up is worth a way of its own
  let through = false, kept = false;   // kept: a way was left out because it goes through a part that is being closed off
  async function route(list, able, dear = 1, build = true) {
    kept = false; const way = await route_(list, able, dear, build); if (way?.length || !kept || through) return way;
    try { through = true; return await route_(list, able, dear, build); } finally { through = false; }
  }
  async function route_(list, able, dear, build) {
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
  // Finding out that there is no way takes looking everywhere, and bots with nothing else to do asked for it over and
  // over. So what was found out is remembered: as long as no block around changes shape the answer stays the same, for
  // up to 40 seconds, as other bots move too. Where a bot looked at everything it can get to, that answers for other
  // work as well, and for the other bots that stand somewhere in there.
  const shape = d => !d ? "" : d.fluid ? "~" : d.boxes.join(), changed = (a, b) => { if (b?.position && inBox(b.position, ROOM) && (!a || shape(project.facts.describe(a.stateId)) !== shape(project.facts.describe(b.stateId)))) team.changes = (team.changes || 0) + 1; };
  const nowhere = new Map(), looked = team.looked ||= [];
  async function search(list, able, dear, build, pull) {
    const t = now(), foot = footing(), shut = inSealed(feet()) || !project.closing() ? "no" : through || list.some(({ p }) => p && project.isTemp(...p) && project.sealedAt(p)) ? "dear" : "yes", mode = [boxedIn, shut, build, build && !settings().noHelpers ? filler()?.name : "", t < breakOut, sides, t < rescue, dropIn, t < rescue && overIt && /door$/.test(at(...footCell())?.name)].join("|"), key = `${foot}|${mode}|${dear}|${pull}|${list.map(c => `${c.p}:${typeof c.i === "object" ? c.i?.key ?? c.i?.p ?? c.i : c.i}`).join(";")}`;
    const fresh = e => e.changes === (team.changes || 0) && t < e.until, old = nowhere.get(key); if (shut === "yes") kept = true; if (old && fresh(old)) { reached = old.reached; return null; }
    const all = looked.find(e => e.mode === mode && fresh(e) && e.keys.has(foot));
    if (all && !all.cells.some(([x, y, z, h]) => list.some(({ p, i }) => (!p || Math.hypot(p[0] - x, p[1] - y - 1, p[2] - z) < REACH + 1.2) && !badEnds.has(`${x},${y},${z}`) && able(i, [x + 0.5, h, z + 0.5], p)))) { reached = all.cells.length; return null; }
    const cells = [], before = team.changes || 0, out = await search_(list, able, dear, build, pull, cells, shut); if (out !== null || cells.length < 1500) return out;
    const wait = Math.min(40000, old && t - old.until < 60000 ? old.wait * 2 : 5000); for (const [k, x] of nowhere) if (x.until < t - 60000) nowhere.delete(k);
    nowhere.set(key, { changes: before, until: now() + wait, wait, reached });
    if (cells.all && cells.length < 20000) { for (let n = looked.length; n--;) if (!fresh(looked[n])) looked.splice(n, 1); looked.unshift({ mode, changes: before, until: now() + 20000, cells, keys: new Set(cells.map(c => `${c[0]},${c[1]},${c[2]}`)) }); looked.length = Math.min(looked.length, 6); }
    return null;
  }
  async function search_(list, able, dear, build, pull, cells, shut) {
    const est = (x, y, z) => { if (!pull) return 0; let m = Infinity; for (const { p } of list) m = Math.min(m, Math.abs(p[0] - x) + Math.abs(p[1] - y - 1) + Math.abs(p[2] - z)); return pull * Math.max(0, m - 4); };
    const b = project.box, x0 = b.x1 - ROOM, y0 = b.y1 - ROOM, z0 = b.z1 - ROOM, nx = b.x2 - b.x1 + 1 + ROOM * 2, ny = b.y2 - b.y1 + 1 + ROOM * 2, nz = b.z2 - b.z1 + 1 + ROOM * 2;
    const id_ = (x, y, z) => x < x0 || y < y0 || z < z0 || x >= x0 + nx || y >= y0 + ny || z >= z0 + nz ? -1 : (x - x0) + nx * ((z - z0) + nz * (y - y0));
    const [sx, sy, sz] = footing().split(",").map(Number), first = id_(sx, sy, sz); if (first < 0) return undefined;
    const o_ = project.origin, bx = project.bp, wide = overIt ? (x, z) => x >= o_.x && x < o_.x + bx.sx && z >= o_.z && z < o_.z + bx.sz ? 2 : 1 : () => 1;   // layer by layer: pillars rather beside the build, where they are easy to take away
    const help = build && !settings().noHelpers, put = help && build === true, drop = put || (help && build === "down"), down = filler()?.name, cost = new Map([[first, 0]]), from = new Map(), done = new Set(), queue = [[[sx, sy, sz, bot.entity.position.y]]], t = now(); let turn = 0;
    for (const m of [badEnds, badSteps]) for (const [k, u] of m) if (u < t) m.delete(k);
    const theirs_ = project.theirs(), keepOut = theirs_.filter(b => !within(b, sx, sy, sz) && !project.fetchIn(b)), softly = theirs_.filter(b => !keepOut.includes(b) && project.fetchIn(b));   // rooms villagers live in: nobody walks in, whoever is in there may walk out. For a block of the bots in there one walks in, and opens or builds nothing
    const tills = dropIn && items().some(i => TOOLS.hoe.test(i.name));   // soil goes back in at once, or it stays bare in a farm that is closed
    const shaft = overIt && now() < rescue && /door$/.test(at(sx, sy, sz)?.name);   // in a cell with a trapdoor there is no other way out than down
    // Scaffolding, or what scaffolding stands on: more of it may come down, and putting it back between two floors takes long.
    const props = (d, x, y, z) => !overIt ? 0 : (d?.name === "scaffolding" ? 40 : 0) + (at(x, y + 1, z)?.name === "scaffolding" && !project.isTemp(x, y + 1, z) ? 40 : 0);
    const clearAt = (x, y, z) => { const d = at(x, y, z); return !d ? 99 : project.isTemp(x, y, z) && !d.empty ? (help && !foreign([x, y, z]) ? 4 : 99) : d.fluid ? 99 : d.empty ? 0 : now() < breakOut && mayDig(x, y, z) ? 15 + props(d, x, y, z) : 99; };
    // A helper block right over a spot that still needs water would cover it: it went out, came away again, and so on.
    const overWater = (x, y, z) => { if (overIt) for (let n = 1; n < 5; n++) { const d = at(x, y - n, z); if (project.wantAt(x, y - n, z)?.name === "water" && d?.name !== "water") return true; if (!d?.empty) return false; } return false; };
    // Nothing is closed off while somebody is inside, so once that has begun nobody takes the short way through there: only
    // for a helper block that is in there, or when there is no other way at all (route).
    const inThere = (x, y, z) => project.sealedAt([x, y, z]); let outside = false;
    const step = (n, k, c, how, x, y, z, h) => { const q = id_(x, y, z); if (q < 0 || done.has(q) || keepOut.length && keepOut.some(b => within(b, x, y, z)) || softly.length && how !== "walk" && !/^(door|gate) /.test(how) && softly.some(b => within(b, x, y, z) || within(b, ...cells.at(-1))) || (badSteps.size && badSteps.has(`${x},${y},${z}`)) || (overIt && project.wantAt(x, y, z)?.name === "water")) return; if (outside && inThere(x, y, z)) { if (shut === "yes") return; n += 80; } c += n + (mateIn(x, y, z) ? 6 : 0); if (c >= (cost.get(q) ?? Infinity)) return; cost.set(q, c); from.set(q, [k, how, x, y, z]); const o = c + est(x, y, z); (queue[o] ||= []).push([x, y, z, h]); if (o < turn) turn = o; };
    for (const next = []; ;) {
      while (turn < queue.length && (next[turn] || 0) >= (queue[turn]?.length || 0)) turn++;
      if (turn >= queue.length) break; const m = next[turn] || 0; next[turn] = m + 1;
      const [x, y, z, h] = queue[turn][m], k = id_(x, y, z), c = cost.get(k); if (done.has(k) || c >= 900) continue; done.add(k); cells.push([x, y, z, h]); outside = shut !== "no" && !inThere(x, y, z);
      if (done.size % 1500 === 0) { await new Promise(setImmediate); check(); if (done.size > (put ? SEARCH : SEARCH * 2)) { reached = done.size; return null; } }
      const f = [x + 0.5, h, z + 0.5];
      if (!badEnds.has(`${x},${y},${z}`) && !(k !== first && (mateIn(x, y, z) || taken(x, y, z)))) for (const { p, i } of list) if ((!p || Math.hypot(p[0] - x, p[1] - y - 1, p[2] - z) < REACH + 1.2) && able(i, f, p)) {
        shutIn = 0; const out = []; for (let q = k; q !== first;) { const [o, how, a, e, g] = from.get(q); out.push([how, a, e, g]); q = o; } return out.reverse();
      }
      const roof = clearAt(x, y + 2, z);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = x + dx, g = z + dz, body = clearAt(a, y + 1, g), low = at(a, y, g); if (!low) continue;
        // Through a fence gate of the build: a fence can't be climbed under a low ceiling.
        // The way in, once its door hangs: a button beside it opens an iron door for a second.
        const dy = [0, 1].find(n => { const d = at(a, y + n, g); return d?.name === "iron_door" && d.props.half === "lower"; }), dh = y + dy;   // one up: the floor inside is of slabs
        if (dy !== undefined && project.wantAt(a, dh, g)?.name === "iron_door") { const s = buttonAt(x, dh, z) && buttonAt(a + dx, dh, g + dz) && [dh, dh - 1].map(n => [n, place.stand(at, a + dx, n, g + dz)]).find(([, s]) => s && Math.abs(s[1] - dh) < 0.7); if (s && Math.abs(h - dh) < 0.7) step(c, k, 12, `door ${a} ${dh} ${g}`, a + dx, s[0], g + dz, s[1][1]); continue; }
        if (/_fence_gate$/.test(low.name) && project.wantAt(a, y, g)?.name === low.name && !body) { const s = place.stand(at, a + dx, y, g + dz); if (s && Math.abs(s[1] - h) < 0.7) step(c, k, 8, `gate ${a} ${g}`, a + dx, y, g + dz, s[1]); continue; }
        if (!roof || (help && roof < 99)) { const s = place.stand(at, a, y + 1, g); if (s && s[1] - h < 1.2) step(c, k, 2 + roof, roof ? "edit" : "walk", a, y + 1, g, s[1]);
          else if (!s && help && body && body < 99 && !low.empty && !low.fluid && low.top >= 0.5) { const t = y + Math.min(1, low.top), head = clearAt(a, y + 2, g); if (head < 99 && t - h < 1.2) step(c, k, 2 + roof + body + head, "edit", a, y + 1, g, t); } }   // up a step with a helper block on it: that goes first
        if (body >= 99) continue;
        const s = !body && place.stand(at, a, y, g);
        if (s) { if (s[1] - h < 1.2) step(c, k, 1 + (/farmland/.test(at(a, y - 1, g).name) ? 6 : 0), "walk", a, y, g, s[1]); continue; }
        const feetIn = clearAt(a, y, g); if (feetIn >= 99) continue; const under = at(a, y - 1, g); if (!under) continue;
        if (body || feetIn) { if (!under.empty && !under.fluid && under.top >= 0.5) step(c, k, 1 + body + feetIn, "edit", a, y, g, y - 1 + Math.min(1, under.top)); else if (overIt && put && now() < rescue && under.air && !barred([a, y - 1, g]) && !project.tooSoon([a, y - 1, g]) && inBox({ x: a, y: y - 1, z: g }, MARGIN)) step(c, k, 8 * dear + body + feetIn, `bridge ${dx} ${dz}`, a, y, g, y); continue; }   // over nothing, with something at the height of its head
        if (!under.empty) continue;
        let land = false; for (let d = 1; d <= 3; d++) { const s = place.stand(at, a, y - d, g); if (s) { step(c, k, 1 + d + (at(a, y - d - 1, g)?.name === "farmland" ? 20 : 0), "walk", a, y - d, g, s[1]); land = true; break; } if (clearAt(a, y - d, g)) { land = true; break; } }
        // A long way down: a helper block against the wall below, two down, to drop onto.
        if (drop && !land && down && !overWater(a, y - 3, g) && inBox({ x: a, y: y - 3, z: g }, MARGIN) && Object.values(DIRS).some(([i, j, l]) => { const d = !j && at(a + i, y - 3, g + l); return d && !d.empty && !d.fluid && !d.replaceable; }) && fill([x + 0.5 + dx * 0.62, h, z + 0.5 + dz * 0.62], [a, y - 3, g], down, true)) step(c, k, 14 * dear, `down ${dx} ${dz}`, a, y - 2, g, y - 2);
        if (put && (under.air || under.replaceable) && !barred([a, y - 1, g]) && !project.tooSoon([a, y - 1, g]) && !overWater(a, y - 1, g) && inBox({ x: a, y: y - 1, z: g }, MARGIN) && (h >= y - 0.2 || c > 0 || carried(at(x, y - 1, z)?.name) > 0)) { const w = project.wantAt(a, y - 1, g); step(c, k, (w && w.name !== "air" ? 12 : 8 * wide(a, g)) * dear, `bridge ${dx} ${dz}`, a, y, g, h < y - 0.2 ? y - 0.5 : y); }
      }
      if (h < y - 0.2 && put && !roof && !barred([x, y, z]) && !(overIt && (team.left?.length || k === first && mateIn(x, y - 1, z))) && at(x, y, z)?.air && inBox({ x, y, z }, MARGIN)) { const d = at(x, y - 1, z); if (d && slabs.has(d.name) && d.props.type === "bottom" && carried(d.name) > 0) step(c, k, 16 * dear, "lift", x, y + 1, z, y + 1); }
      if (put && h >= y - 0.2 && !roof && !barred([x, y, z]) && !(overIt && k === first && mateIn(x, y, z)) && !overWater(x, y, z) && at(x, y, z)?.air && inBox({ x, y, z }, MARGIN)) step(c, k, project.wantAt(x, y, z)?.name === "water" ? 40 : 6 * dear * wide(x, z), "up", x, y + 1, z, y + 1);
      if (help && project.isTemp(x, y - 1, z) && !foreign([x, y - 1, z])) { const u = at(x, y - 2, z); if (u && !u.empty && !u.fluid) step(c, k, 4, "edit", x, y - 1, z, y - 2 + u.top); }
      else if (now() < rescue && (at(x, y, z)?.empty || shaft && (k === first || from.get(k)[1] === "edit" && from.get(k)[0] === id_(x, y + 1, z))) && !at(x, y - 1, z)?.empty && mayDig(x, y - 1, z)) { const u = at(x, y - 2, z), v = at(x, y - 3, z), more = props(at(x, y - 1, z), x, y - 1, z); if (u && !u.empty && !u.fluid && u.top <= 1) step(c, k, 19 + more, "edit", x, y - 1, z, y - 2 + u.top); else if (overIt && u?.empty && v && !v.empty && !v.fluid && v.top <= 1) step(c, k, 23 + more, "edit", x, y - 2, z, y - 3 + v.top);
        // Down onto what lies up to three under a floor: a fall of that height does no harm. Not beside water, which would come along, nor what something stands on.
        else if (dropIn && u?.empty && !u.fluid && (at(x, y - 1, z)?.name === "farmland" ? tills : at(x, y, z)?.air) && ![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, g]) => at(x + a, y - 1, z + g)?.fluid || HANGS.test(at(x + a, y - 1, z + g)?.name))) {
          const e = v?.empty && !v.fluid ? 4 : 3, w = e === 3 ? v : at(x, y - 4, z); if (w && !w.empty && !w.fluid && w.top <= 1 && w.top >= 0.5) step(c, k, 26 + e + more, "edit", x, y - e + 1, z, y - e + w.top); } }   // shut in from all sides: down through what the bots built, also into the room under a floor, and on down a shaft it fell into
    }
    cells.all = true; reached = done.size; return null;
  }
  let reached = 0;
  // The button for a door from that cell: right beside it, at the height of the hands or the head.
  function buttonAt(x, y, z) { for (const e of [y + 1, y]) for (const [a, c] of [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) if (/_button$/.test(at(x + a, e, z + c)?.name)) return [x + a, e, z + c]; return null; }
  // Through an iron door: it stays open for a second only, so the bot walks on at once. When it falls shut first, once more.
  async function doorway(x, y, z, ...door) {
    const open = () => at(...door)?.props.open === "true", through = () => { const q = bot.entity.position; return Math.hypot(q.x - x - 0.5, q.z - z - 0.5) < 0.6; }; await centre();
    for (let n = 0; n < 4 && !through(); n++) {
      check(); const [q, , e] = footCell(), b = buttonAt(q, door[1], e); if (open()) await waitFor(() => !open(), 1500);   // somebody else's: too late to follow
      if (!b) break; await holdNothing(); if (!await useOn(b) || !await waitFor(open, 1000)) { await nap(500); continue; } await stepTo(x, y, z);
    }
    if (!through()) throw new Error("couldn't get through the door");
  }
  const gapTo = p => { const q = bot.entity.position; return Math.hypot(p[0] + 0.5 - q.x, p[1] + 0.5 - q.y, p[2] + 0.5 - q.z); };
  // Exactly in the middle of its cell, a sneaking step at a time: a jump beside something overhead bumps into it when the bot is off by a fifth of a block.
  async function centre() {
    const [a, , c] = footCell(), off = () => Math.hypot(bot.entity.position.x - a - 0.5, bot.entity.position.z - c - 0.5); if (off() <= 0.17) return;
    bot.setControlState("sneak", true);
    try { for (let n = 0; n < 16 && off() > 0.1; n++) { const p = bot.entity.position; await bot.look(Math.atan2(p.x - a - 0.5, p.z - c - 0.5), 0, true); bot.setControlState("forward", true); await ticks(1); } }
    finally { bot.setControlState("forward", false); bot.setControlState("sneak", false); } await ticks(3);
  }
  // A block the bots put there that isn't part of the design, in the very cell the bot stands in.
  const strayIn = (x, y, z) => at(x, y, z)?.empty === false && (project.isTemp(x, y, z) || project.ours.has(x, y, z) && !(project.wantAt(x, y, z)?.name !== "air" && project.wantAt(x, y, z)));
  // Its head or its legs are inside a block: it dropped into a gap just as that was closed. It can't move like that,
  // and from inside it sees nothing else to dig.
  async function unstick() {
    if (!overIt) return false; const [x, y, z] = feet();
    for (const up of [1.62, 0.9, 0.3]) {
      const t = [Math.floor(x), Math.floor(y + up), Math.floor(z)], d = at(...t), h = y + up - t[1]; if (!d || d.name === "scaffolding" || !d.boxes.some(b => x - t[0] > b[0] && x - t[0] < b[3] && h > b[1] && h < b[4] && z - t[2] > b[2] && z - t[2] < b[5]) || !project.ours.has(...t) && !project.isTemp(...t) && project.wantAt(...t)?.name !== d.name) continue;
      set("building", "getting out of a block"); return digOut(t, true);
    }
    return false;
  }
  // Straight up from where it stands, a helper block under the feet for every step.
  let goingUp = false;
  async function pillar(top) {
    await settle(); const restore = watchPlacing(); let missed = 0; goingUp = true;
    try {
      for (let n = 0; n < 60; n++) {
        await centre();
        const q = bot.entity.position.floored(); if (bot.entity.position.y - q.y > 0.3) q.y++; if (q.y >= top) return;
        // The block came after all, when it was on its way down again: it stands in it now. Out with it, and once more.
        if (strayIn(q.x, q.y, q.z) && missed++ < 8 && await digOut([q.x, q.y, q.z])) { await waitFor(() => bot.entity.onGround, 1000); continue; }
        const roof = at(q.x, q.y + 2, q.z), under = blockAt([q.x, Math.ceil(bot.entity.position.y - 0.01) - 1, q.z]), fl = filler(), y0 = bot.entity.position.y; check();
        if (!roof || !roof.empty || !under || !fl || at(q.x, q.y, q.z)?.air === false) throw new Error(`no room to go up at ${q.x} ${q.y} ${q.z} (${at(q.x, q.y, q.z)?.name}, ${roof?.name} above, ${under ? fl ? "" : "no helper block" : "nothing"} under it)`);
        if (!await hold(fl.name)) throw new Error("no helper block in hand");
        const click = at(under.position.x, under.position.y, under.position.z)?.interactive; if (click) { bot.setControlState("sneak", true); await ticks(2); }   // else the click opens it
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);   // looking down already: turning the head in the air takes as long as the jump
        bot.setControlState("jump", true);
        try { await bot.placeBlock(under, new Vec3(0, 1, 0)); } catch (e) { log("debug", `going up: ${e.message}`); await waitFor(() => bot.entity.onGround, 1000); if ((n > 0 && !(++missed < 8) || /another bot/.test(e.message)) && bot.entity.position.y <= y0 + 0.1) throw e; } finally { bot.setControlState("jump", false); if (click) bot.setControlState("sneak", false); }
        await waitFor(() => bot.entity.onGround, 1000); await pace("click", 50);
      }
    } finally { goingUp = false; restore(); }
  }
  // Standing in water that came in: nobody can jump out of that onto a block of its own, but onto one beside it.
  // From there it finds its way like anywhere else.
  async function climbOut() {
    const [x, y, z] = feet().map(Math.floor); let low = y; while (low > y - 3 && at(x, low - 1, z)?.fluid) low--;
    if (!at(x, y, z)?.fluid) return; set("building", "climbing out of the water"); const restore = watchPlacing();
    try {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [a, b] = [x + dx, z + dz], d = at(a, low, b), under = at(a, low - 1, b), fl = filler(); if (!d || ![1, 2].every(n => at(a, low + n, b)?.boxes.length === 0)) continue;
        if (d.fluid) { if (!under || under.empty || under.fluid || !fl || !await hold(fl.name)) continue; await bot.placeBlock(blockAt([a, low - 1, b]), new Vec3(0, 1, 0)); } else if (d.top !== 1) continue;
        await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState("forward", true); bot.setControlState("jump", true);
        const out = await waitFor(() => bot.entity.position.y >= low + 0.95 && Math.floor(bot.entity.position.x) === a && Math.floor(bot.entity.position.z) === b, 3000);
        bot.setControlState("forward", false); bot.setControlState("jump", false); await waitFor(() => bot.entity.onGround, 1000); if (out) return;
      }
    } catch (e) { if (e.cancelled || e.hold) throw e; log("debug", `climbing out: ${e.message}`); } finally { bot.setControlState("forward", false); bot.setControlState("jump", false); restore(); }
  }
  // Go to where the work can be done. Throws when there is no such place or no way to it.
  const noWay = team.noWay ||= new Map();
  // Blocks nobody finds a way to have one bot at a time (tough.js). Not layer by layer: there it works from on top, and has its own ways.
  const tough = team.tough ||= createTough({ now, left: () => project.left(), alone: () => team.sites.size < 2 }), cellsOf = l => l.filter(c => c.p && c.i >= 0 && project.cellAt(...c.p) === c.i).map(c => c.i); let sides = 0, deep = 0;
  // Layer by layer it works from on top, not from underneath: a floor that closes over the bots shuts them out from the rest.
  // Only what can't be done from up there is done from wherever it goes.
  const below = new Map(), overIt = !!project.bp.layers && !settings().noHelpers;
  // Where the others are on their way to. Two in the same small hole couldn't get out of it any more.
  const taken = (x, y, z) => { if (overIt && team.ends) for (const [b, e] of team.ends) if (b !== id && e.until > now() && e.x === x && e.z === z && Math.abs(e.y - y) < 2) return true; return false; };
  async function getOut() {
    // Out is where it can walk on from: the other end of the same hole isn't.
    const known = new Map(), free = (x, y, z) => at(x, y, z)?.boxes.length === 0 && at(x, y + 1, z)?.boxes.length === 0, stands = (x, y, z) => free(x, y, z) && at(x, y - 1, z)?.boxes.length > 0 ? place.stand(at, x, y, z)?.[1] ?? null : null;   // how high it stands there, null: not at all, as over a wither rose
    const out = (_, g) => {
      const q = [[Math.floor(g[0]), Math.ceil(g[1] - 0.01), Math.floor(g[2])]], k = q[0].join(","), seen = new Set([k]); q[0].push(g[1]); if (known.has(k)) return known.get(k);
      for (let n = 0; n < q.length && q.length < 80; n++) { const [x, y, z, from] = q[n]; for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [1, 0, -1, -2, -3]) { const c = [x + dx, y + dy, z + dz], h = c.join(","), s = stands(...c); if (s === null || s - from > 1.2 || dy < 0 && !free(x + dx, y, z + dz) || dy > 0 && !free(x, y + 1, z)) continue; if (!seen.has(h)) { seen.add(h); q.push([...c, s]); } break; } }
      const ok = q.length >= 80; for (const h of seen) if (!ok || h === k) known.set(h, ok); return ok;
    };
    dugOut = now() + 10000;
    if (await route([{ p: null, i: 0 }], out) !== null || reached >= 80) return false;
    breakOut = rescue = now() + 30000; shutIn = 0; log("debug", "shut in, so it digs itself out"); set("building", "digging itself out of a hole");
    // Two in one cell keep each other from climbing out of it: all but one make room for themselves beside it first.
    const [x, y, z] = footCell(), packed = [...team.sites].some(([b, o]) => b < id && o.bot.entity && place.overlaps(o.bot.entity.position.toArray(), [x, y, z]));
    try { const way = await route([{ p: null, i: 0 }], out) || packed && await route([{ p: null, i: 0 }], (_, g) => !mateIn(Math.floor(g[0]), Math.ceil(g[1] - 0.01), Math.floor(g[2]))); if (!way?.length) return false; await take(way); return true; } finally { breakOut = rescue = 0; }
  }
  // Shut in where it stands, not even through a wall: its /home was saved where a chest went later, say. No block it looks for is
  // to blame. It tried one piece after another from there, each with "opens a wall", for minutes (test, 2026-12-31).
  // So another bot lets it over to where that one stands, or it goes out first and comes back in. Then it saves a new home.
  const STUCK = 12; let wentOut = 0;
  async function letOver() {
    (team.shutIn ||= new Map()).set(id, bot.entity.position.clone()); breakOut = 0;   // and nobody else is let in to where it stands
    const s = settings(), host = hosts().find(h => !letting().has(h.id)); if (now() < wentOut || !s.bringBots || !host || !usable(s.tpaCommand)) { set("waiting", "It is shut in where it stands and finds no way out. Free it, or take it to another spot.", "alert"); await nap(1500); return false; }
    wentOut = now() + 120000; log("info", `is shut in where it stands, so ${host.name} lets it over`); set("building", `asking ${host.name} to let it over, out of where it is shut in`);
    if (own() && home.lost(bot.entity.position)) wayFailed();   // its home is right here: it saves a new one
    if (await travel.visit(bot, id, host, s, { ...tripIo(), close: true })) return true; check(); if (!s.alone) return false;
    try { await own_.goOut("overworld", { check, ...tripIo() }); } catch (e) { check(); if (e.cancelled || e.hold) throw e; log("info", `couldn't get out: ${e.message}`); return false; } return true;
  }
  const wentTo = new Map();   // where it walked to, far off, or tried to -> until when it doesn't again
  async function approach(list, able, dear) {
    const l = overIt ? [] : cellsOf(list).filter(tough.is), n = l.reduce((k, i) => k + tough.sides(i).length, 0); if (!n) { sides = 0; return approach_(list, able, dear); }
    sides = n; try { return await approach_(list, (i, f, p) => able(i, f, p) && !tough.tried(i, f), dear); } finally { sides = 0; }   // from another side than those who tried before
  }
  async function approach_(list, able, dear) {
    if (overIt && bot.entity.isInWater) await climbOut();
    await settle();
    // Not in sight at all: that isn't "no way", and no wall here is in the way of it. A crew at one end of a long base took
    // /home, further away still, and opened walls there, nineteen in two minutes.
    if (list.length && list.every(c => c.p && !at(...c.p))) {
      const q = bot.entity.position, p = list.map(c => c.p).sort((a, b) => Math.hypot(a[0] - q.x, a[2] - q.z) - Math.hypot(b[0] - q.x, b[2] - q.z))[0]; set("building", "walking to what comes next, at the other end");
      try { await plainWalk(new goals.GoalNear(...p, 6), "its next work", 90000); return true; } catch (e) {
        check(); if (e.cancelled || e.hold) throw e; if (at(...p)) return true; if (homeWay()) { triedHome = now() + 180000; log("info", `no way on foot to what comes next, so it takes ${backCommand()}`); if (await teleport(backCommand(), 3)) return true; check(); }
        throw new Error("no way on foot to what comes next");
      }
    }
    const shut = !overIt && list.some(c => noWay.get(c.i) >= (dear > 2 ? 5 : 2)); let way = null;   // shut: looking for an open way once more only takes time
    const high = !shut && overIt && !(dear > 1) ? list.filter(c => c.p && (below.get(c.p.join(",")) || 0) < now()) : [];
    if (high.length) { way = await route(high, (i, f, p) => { const y = p ? p[1] : project.pos(i)[1]; return f[1] >= y - 0.6 && able(i, f, p); }, dear); if (way === null) for (const c of high) below.set(c.p.join(","), now() + 20000); }
    if (way === null && !shut) way = await route(list, able, dear);
    if (way === undefined) { const p = list[0].p; await walk(new goals.GoalNear(...p, 6), { ms: 40000, think: 4000 }); return true; }   // still outside
    if (way !== null) { if (!halfway) for (const c of list) noWay.delete(c.i); }
    // Nobody finds a way to it any more: two tries by any of the bots are enough to know. A bot that can't even leave its own spot knows nothing about it.
    else if (overIt || shut || reached >= STUCK) for (const c of list) noWay.set(c.i, (noWay.get(c.i) || 0) + 1);
    // Layer by layer a bot can end up in a small hole that closes over it. Then it digs itself out through whatever
    // the bots built there. That counts as missing again and gets put back from on top.
    if (way === null && !calm && overIt && reached < 80 && now() > dugOut && ++shutIn >= 2) { if (!await getOut()) throw new Error("no way out of a hole"); return true; }
    const above = dear > 2 && reached >= 1200 && list.every(c => c.p[1] > project.box.y2 + 1);   // helper blocks up in the open: no wall is in the way of those
    if (way === null && calm) throw new Error("no way to get to it");
    const hard = overIt || calm ? [] : cellsOf(list), noTurn = why => { tough.end(hard, id); throw new Error(why); };
    if (way === null && !above && (shut || ++shutIn >= (reached < 1200 ? 3 : 4) || overIt && list.some(c => c.p && noWay.get(c.i) >= 8 && project.cellAt(...c.p) === c.i))) {   // walled in by the others, or the work is inside and no way in is left: through a wall the bots built, which gets put back
      if (overIt && team.opening?.until > now() && team.opening.id !== id) throw new Error("another bot is making a way in");
      if (hard.length && !hard.some(i => tough.may(i, id))) throw new Error("another bot sees to it"); tough.begin(hard, id);
      // It may just be on the wrong side, up on a roof or outside: its home is in the build, and that costs no wall.
      if (homeWay()) { shutIn = 0; triedHome = now() + 180000; log("info", `no way through from here, so it takes ${backCommand()} back in`); set("building", backCommand()); if (reached >= STUCK) tough.no(hard); if (await teleport(backCommand(), 3)) { if (!hard.length) for (const c of list) noWay.delete(c.i); return true; } check(); }   // from there it looks afresh
      // Far from it no wall right here is what's in the way. On foot first, as near as it gets.
      const q = bot.entity.position, to = !overIt && list.every(c => c.p) && list.map(c => c.p).sort((a, b) => Math.hypot(a[0] - q.x, a[2] - q.z) - Math.hypot(b[0] - q.x, b[2] - q.z))[0];
      if (to && Math.hypot(to[0] - q.x, to[2] - q.z) > 40 && !(wentTo.get(to.join(",")) > now())) { wentTo.set(to.join(","), now() + 60000); set("building", "walking to what comes next, further off"); try { await plainWalk(new goals.GoalNear(...to, 6), "its next work", 90000); shutIn = 0; for (const c of list) noWay.delete(c.i); return true; } catch (e) { check(); if (e.cancelled || e.hold) throw e; } }
      const holes = team.noHole ||= new Map(), cell = c => String(c.p ?? c.i), tried_ = c => hard.length ? `${id}:${cell(c)}` : cell(c);   // one who stands somewhere else may well find a way
      if (list.every(c => holes.get(tried_(c))?.until > now())) noTurn("no way to get to it, not through a wall either");
      deep = tough.walls.deep(hard) + 1; if (deep > tough.walls.most) noTurn("no way to get to it, and no more walls are opened for that");
      // One hole is enough for everybody who wants to get to the same work: the others look again once it is there.
      const mine = new Set(list.map(cell)), by = !overIt && team.hole; if (by && by.until > now() && by.id !== id && [...mine].some(k => by.cells.has(k))) throw new Error("another bot is making a way in"); if (!overIt) team.hole = { id, cells: mine, until: now() + 20000 };
      shutIn = 0; breakOut = now() + 60000; if (overIt) { rescue = breakOut; team.opening = { id, until: now() + 30000 }; }   // one at a time: what is missing further down is worth a small hole from above
      log("info", "no way through, so it opens a wall for a moment"); set("building", "opening a wall to get through");
      // On its own way, not the pathfinder's: that one climbs and bridges in the open, and falls.
      let ok = false; try { const out = await route(list, able, dear); for (const c of list) { if (out) { holes.delete(tried_(c)); continue; } const old = holes.get(tried_(c)), wait = hard.length ? 12000 : Math.min(300000, old ? old.wait * 2 : 20000); holes.set(tried_(c), { until: now() + wait, wait }); } if (!out && team.hole?.id === id) team.hole = null; if (!out && reached < STUCK && !overIt) { for (const c of list) holes.delete(tried_(c)); tough.only([], id); if (await letOver()) return true; throw new Error("it is shut in where it stands"); } if (!out) noTurn("no way to get to it"); try { await take(out); } catch (e) { if (!e.cancelled && !e.hold) { tough.no(hard); if (out.length) tough.side(hard, endOf(out)); } throw e; } ok = true; } finally { breakOut = rescue = 0; if (!ok && team.opening?.id === id) team.opening = null; } return true;
    }
    if (way === null) {   // shut in rock: dig up to it
      const c = list.find(c => { const d = at(...c.p); return d && !d.empty && !d.fluid && !project.isTemp(...c.p) && !/^(farmland|dirt|dirt_path)$/.test(project.wantAt(...c.p)?.name) && mayDig(...c.p); }); if (!c || gapTo(c.p) < 2.5) throw new Error("no way to get to it");
      await walk(new goals.GoalNear(...c.p, 2), { ms: 25000, think: 2500 }); await settle(); return true;
    }
    if (overIt && way.length) { const [, x, y, z] = way.at(-1); (team.ends ||= new Map()).set(id, { x, y, z, until: now() + 8000 }); }
    const half = halfway; try { await take(way); } catch (e) { if (!half && way.length && !e.cancelled && !e.hold) { const l = hard.filter(tough.is); tough.no(l); tough.side(l, endOf(way)); } throw e; } return half;   // half: down from high up, the rest of the way comes next
  }
  const endOf = way => { const [, x, y, z] = way.at(-1); return [x + 0.5, y, z + 0.5]; };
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
        if (how === "up") await pillar(y); else if (how === "lift") { await lift(); await pillar(y); } else if (how.startsWith("bridge")) { if (now() < rescue) for (const t of [[x, y + 1, z], [x, y, z]]) if (!at(...t)?.empty && mayDig(...t) && !await digOut(t)) throw new Error("couldn't open the way"); await bridgeStep(x, y, z, ...how.split(" ").slice(1).map(Number)); }
        else if (how.startsWith("down")) await downStep(x, y, z, ...how.split(" ").slice(1).map(Number));
        else if (how.startsWith("door")) await doorway(x, y, z, ...how.split(" ").slice(1).map(Number));
        else if (how.startsWith("gate")) {
          const [a, c] = how.split(" ").slice(1).map(Number), gate = [a, y, c], shut = () => at(...gate)?.props.open === "false", click = async () => { await holdNothing(); const was = shut(); return await useOn(gate) && waitFor(() => shut() !== was); };
          if (shut() && !await click()) throw new Error("couldn't open the gate");
          try { await stepTo(x, y, z); } finally { if (!shut() && Math.hypot(bot.entity.position.x - a - 0.5, bot.entity.position.z - c - 0.5) > 0.8) await click(); }
        }
        else if (how === "edit") {   // through helper blocks, or down by digging out the one it stands on
          const [a, b, c] = cells[k].split(",").map(Number), down = a === x && c === z && y < b;
          if (down && at(x, y - 1, z)?.empty !== false) throw new Error("nothing left to land on");
          if (down) await centre();   // off the middle it stays hanging on the block beside it
          const was = bot.entity.position.y;
          for (const t of down ? [[x, b - 1, z]] : [[a, b + 2, c], [x, y + 1, z], [x, y, z]]) if ((down || y > b || t[1] !== b + 2) && (project.isTemp(...t) || now() < (down ? rescue : breakOut) && mayDig(...t)) && !at(...t)?.empty && !await digOut(t)) throw new Error("couldn't dig the helper block out");
          if (down) await waitFor(() => bot.entity.onGround && bot.entity.position.y < Math.min(b, was) - 0.4, 1500); else await stepTo(x, y, z);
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
        if (!there()) throw new Error(`ended up somewhere else (${cells.slice(from, k + 2).join(" > ")}, at ${footing()})`); await settle(); if (steps) await pickUp(); if (owed.size) await payBack();
      } catch (e) {
        if (!e.cancelled && !e.hold) { badEnds.set(cells[cells.length - 1], now() + 15000); if (how !== "walk") badSteps.set(cells[from + 1], now() + (now() < rescue ? 90000 : 15000)); }
        e.message = `${how} ${way[k]}: ${e.message}`; throw e;
      } finally { team.paths.delete(id); }
    }
  }

  const within = (b, x, y, z) => x > b.x1 && x < b.x2 && z > b.z1 && z < b.z2 && y >= b.y1 && y < b.y2;
  // The villagers' room is finished: out of it.
  let outAt = 0;
  async function leaveTheirs() {
    const l = project.theirs(), f = footCell(); if (!l.some(b => within(b, ...f) && !project.fetchIn(b)) || now() < outAt) return false;
    set("building", "leaving the villagers' room"); outAt = now() + 10000;
    // Right out of it, as a bot that stops in the doorway keeps the door open. If that doesn't go, as far as the doorway.
    const past = (b, x, y, z) => x >= b.x1 && x <= b.x2 && z >= b.z1 && z <= b.z2 && y >= b.y1 && y < b.y2, to = test => route([{ p: null, i: 0 }], (_, g) => !l.some(b => test(b, Math.floor(g[0]), Math.floor(g[1] + 0.01), Math.floor(g[2]))));
    const out = team.goingOut ||= new Set(); out.add(id); try { const way = await to(past) || await to(within); if (!way?.length) return false; await aside(way); } finally { out.delete(id); } outAt = 0; return true;
  }

  // The end of a build stops every bot where it is, so not while one of them is still in there. For a minute at most.
  function stillInside() {
    const l = project.theirs(), some = l.length > 0 && (team.goingOut?.size > 0 || [...team.sites.values()].some(o => { const p = o.bot.entity?.position; return p && l.some(b => within(b, Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z))); }));
    return some && now() - (team.leaving ||= now()) < 60000 * napScale;
  }

  // Standing where another bot wants to put something: step aside.
  let shutUp = 0;
  async function makeWay() {
    for (const [k, a] of team.away) if (a.until < now()) team.away.delete(k);
    if (inSealed(feet()) && !project.tidy().some(p => project.sealedAt(p)) && project.frontier().some(i => project.phase(i) === PHASE.close)) {
      set("building", "getting out before this part is closed off");
      const out = (_, g) => !inSealed(g, 1); let way = await route([{ p: null, i: 0 }], out, 1, false) || await route([{ p: null, i: 0 }], out);
      // What is still open can be too low to get through, and everybody else waits for it to leave: then through what is closed already, which is mended after.
      if (!way?.length && ++shutUp > 2) { shutUp = 0; set("building", "digging itself out of a part that is being closed off"); breakOut = rescue = now() + 15000; try { way = await route([{ p: null, i: 0 }], out); if (way?.length) { await aside(way); return true; } } finally { breakOut = rescue = 0; } }
      if (way?.length) { shutUp = 0; await aside(way); return true; }   // on foot if it can: helper blocks left behind in there bring the next one in
    }
    const f = feet(), list = [...team.away.values()], inWay = (a, g) => a.r ? Math.abs(g[0] - a.t[0] - 0.5) < a.r && Math.abs(g[2] - a.t[2] - 0.5) < a.r && Math.abs(g[1] - a.t[1] - 1) < 1.5 : place.overlaps(g, a.t), t = list.find(a => inWay(a, f))?.t; if (!t) return false;
    const clearOf = (_, g) => !list.some(a => inWay(a, g)) && Math.hypot(g[0] - t[0] - 0.5, g[2] - t[2] - 0.5) > 1.4; let way = await route([{ p: t, i: 0 }], clearOf);
    // Its own cell is far enough off, it only stands at the edge of it: into the middle. That counted as "nowhere to go", and eleven bots waited
    // for good for the chest one of them stood 4 hundredths of a block in.
    if (way && !way.length) { await centre(); if (!inWay(list.find(a => a.t === t), feet())) return true; way = await route([{ p: t, i: 0 }], (_, g) => clearOf(_, g) && Math.hypot(g[0] - f[0], g[2] - f[2]) > 0.9); }
    if (!way?.length) try { boxedIn = true; way = await route([{ p: t, i: 0 }], clearOf); } finally { boxedIn = false; }
    if (!way?.length) { set("building", "digging itself out of a hole"); breakOut = rescue = now() + 15000; way = await route([{ p: t, i: 0 }], clearOf); }   // in a niche of a wall that was opened: through the wall, which is mended after
    if (!way?.length) return false;
    await aside(way); return true;
  }
  const aside = way => take(way).catch(e => { if (e.cancelled || e.hold) throw e; log("debug", `stepping aside: ${e.message}`); return nap(300); });
  // Layer by layer there is often little to do at once. Bots climbing up for it one by one would leave a pillar each, so
  // the ones closest do it, as long as they get on with it.
  function enough(p, open) {
    if (!overIt) return false; const t = now(), gone = q => Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2]), done = project.progress().done; if (!(team.pace?.done >= done)) team.pace = { done, at: t };   // digging a way out and closing it again is no progress
    const me = gone(bot.entity.position); if (me < 8 || t - team.pace.at > 25000) return false;
    return [...team.sites].filter(([b, o]) => b !== id && o.bot.entity && gone(o.bot.entity.position) < me).length >= Math.ceil(open / 12);
  }
  // What it stands on has to be made anew, such as a slab that was doubled to climb from: that only goes from beside it.
  async function offSpot() {
    const [x, y, z] = footCell(), i = project.cellAt(x, y - 1, z), q = bot.entity.position.clone();
    // Held up by the edge of the one beside it: to the middle of its own cell, or nobody can work on that one.
    for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) for (const h of [y - 1, y]) { const t = [x + a, h, z + c], k = project.cellAt(...t); if (k >= 0 && project.status[k] === 2 && !at(...t)?.empty && place.overlaps([q.x, q.y - 0.5, q.z], t) && project.frontier().includes(k)) { await centre(); await settle(); return Math.hypot(q.x - bot.entity.position.x, q.z - bot.entity.position.z) > 0.05; } }
    if (!overIt || i < 0 || project.status[i] !== 2 || !project.frontier().includes(i)) return false;
    const way = await route([{ p: null, i: 0 }], (_, g) => Math.floor(g[0]) !== x || Math.floor(g[2]) !== z, 1, false); if (!way?.length) return false; await aside(way); return true;
  }
  async function buildSome() {
    let list = choices(); if (!list.length) { if (!left_ || trip) return false; if (left_ === -2) { await fetch(); return true; } if (left_ < 0) { await inPassing(); await nap(400); return true; } if (await meanwhile()) return true; set("waiting", "the others are closer to what comes next"); await nap(1000); return true; }
    // Everything in reach first.
    let did = false;
    for (const c of list.filter(c => c.dist < REACH + 3).slice(0, 80)) {
      check(); if (trip || settings().alone && hands.called()) return true;
      const st = project.status[c.i]; if ((st !== 2 && st !== 0) || project.claimed(c.i, id) || !nextStep(c.i, feet())) continue;
      const r = await work(c.i); if (r === "wait" && overIt) project.claim(c.i, id, 0);
      if (r === "ok" || r === "fail") { did = true; set("building", `${project.phaseName()} (${project.bp.groups?.[project.group(c.i)]?.name || project.name})`); }
    }
    if (did) return true;
    await inPassing();
    // Then the nearest it can walk to.
    const unloaded = list.filter(c => !at(...c.p));
    const near = []; for (const c of list) if (near.length < 6 && open(c.i, c.p)) near.push(c);
    if (!near.length) for (const c of list) { const d = at(...c.p); if (near.length < 10 && d && !d.replaceable && !d.air) near.push(c); }   // shut in rock: dig a way there
    if (!near.length && !settings().noHelpers && list.length > unloaded.length && await bridgeOver(list.filter(c => at(...c.p)))) return true;
    // Somebody else's block in the way, however far off. Out of reach nobody looked at it, and yet it counted as something to do right here:
    // a bot came round to it twenty times a second and did nothing else, for 34 minutes.
    const shut_ = near.map(c => [c.i, nextStep(c.i, feet())]).filter(([, s]) => s?.do === "blocked"); if (shut_.length) { for (const [i, s] of shut_) project.blocked(i, s.d); return true; }
    if (near.length && enough(near[0].p, list.length)) { set("waiting", "the others are closer to what comes next"); await nap(1000); return true; }
    if (near.length) {
      for (const c of near) project.claim(c.i, id, 12000);
      const cells = near.map(c => c.i); if (!overIt) { tough.only(cells, id); if (tough.few()) tough.begin(cells, id); }
      try { if (await approach(near, (i, f) => { const s = nextStep(i, f, REACH - 0.3); return !!s && s.do !== "need"; }) || near.some(c => nextStep(c.i, feet()))) return true;
        // From the middle of this block there is something to do, but it stands at the edge and a corner is in its way.
        if (at(...footing()) && await middle(bot, footing()[0] + 0.5, footing()[2] + 0.5, { ticks, near: 0.02 }) && near.some(c => nextStep(c.i, feet()))) return true; tough.no(cells); tough.side(cells, feet()); tough.end(cells, id); throw new Error("nothing to reach from there"); }
      catch (e) {
        if (e.cancelled || e.hold) throw e;
        // Is it a helper block that is in the way? And rock that can't be got at any more behind what stands in front of it can stay.
        const hide = near.flatMap(c => overIt && project.want(c.i)?.name === "water" ? [...near6(c.p), ...[2, 3, 4].map(n => [c.p[0], c.p[1] + n, c.p[2]])] : near6(c.p)).find(q => project.isTemp(...q) && !at(...q)?.empty);
        if (hide) try { await approach([{ p: hide, i: 0 }], (_, f) => !!canDigFrom(f, hide, REACH - 0.3)); if (canDigFrom(feet(), hide) && await digOut(hide)) { await nap(50); return true; } } catch (x) { if (x.cancelled || x.hold) throw x; }
        for (const c of near) if ((unreachable.get(-c.i) || 0) >= 3 && project.leaveRock(c.i, at)) unreachable.delete(-c.i);
        log("debug", `no way to work at ${near.length} spots (${near[0].p} ${project.want(near[0].i).name}): ${e.message}`);
        // It leaves these alone for a while itself. Only when no bot here got to them do they stop holding up the rest.
        for (const c of near) {
          if (overIt && !project.claimed(c.i, id)) project.claim(c.i, id, 0);   // it rests from this one: somebody better placed may go right away
          const n = (unreachable.get(-c.i) || 0) + 1, t = now(), who = team.tried.get(c.i) || new Map(); unreachable.set(-c.i, n); skip.set(c.i, t + Math.min(8000, 1500 * n)); who.set(id, t); team.tried.set(c.i, who);
          if ([...team.sites.keys()].every(b => t - (who.get(b) || 0) < 45000)) { project.defer(c.i, Math.min(60000, 3000 * n)); if (n >= 8) { unreachable.delete(-c.i); project.failed(c.i, "couldn't get close enough"); } }
        }
        if (!overIt) set("waiting", "for a way to what is left");   // two bots stood there for ten minutes and the page said "starting"
        await nap(200); return true;
      } finally { for (const c of near) if (project.claimed(c.i, -1)) project.claim(c.i, id, 0); }
    }
    if (unloaded.length) { const p = unloaded[0].p; set("building", "walking to the next part"); await plainWalk(new goals.GoalNearXZ(p[0], p[2], 8), "the next part", 90000).catch(e => { if (e.cancelled || e.hold) throw e; if (at(...p)) return; return walk(new goals.GoalNearXZ(p[0], p[2], 8), { ms: 60000, think: 5000 }); }).catch(e => { if (e.cancelled || e.hold) throw e; for (const c of unloaded.slice(0, 200)) project.defer(c.i, 10000); }); return true; }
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
  function pillars() {
    const by = new Map(), out = []; for (const [x, y, z] of project.tempList()) { const k = `${x},${z}`; if (!by.has(k)) by.set(k, []); by.get(k).push(y); }
    for (const [k, l] of by) { l.sort((a, b) => a - b); const [x, z] = k.split(",").map(Number); for (let n = 0, from = 0; n < l.length; n++) if (l[n + 1] !== l[n] + 1) { if (n - from >= 5) out.push({ key: `${k},${l[from]}`, x, z, low: l[from], top: l[n] }); from = n + 1; } }
    return out;
  }
  const mates = () => [...team.sites].filter(([b, o]) => b !== id && o.bot.entity).map(([, o]) => o.bot.entity.position);
  // Whoever stands on that very column of helper blocks. Not somebody on a floor of the build above it.
  const restsOn = (q, [x, y, z]) => { if (q.y < y - 0.5 || Math.abs(q.x - x - 0.5) >= 0.82 || Math.abs(q.z - z - 0.5) >= 0.82) return false; for (let b = y + 1; b < Math.round(q.y); b++) if (!project.isTemp(x, b, z)) return false; return true; };
  async function rideDown(until = -Infinity) {
    let waited = 0; for (let n = 0; n < 120; n++) {
      check(); await settle(); const [x, y, z] = footCell(), under = [x, y - 1, z], others = mates();
      const free = p => !foreign(p) && !others.some(q => restsOn(q, p));
      for (const p of project.tempList().sort((a, b) => b[1] - a[1])) if ((p[0] !== x || p[2] !== z) && Math.abs(p[0] - x) < 6 && Math.abs(p[2] - z) < 6 && Math.abs(p[1] - y) < 7 && !at(...p)?.air && free(p) && canDigFrom(feet(), p, TAKE)) { check(); await digOut(p); }
      if (strayIn(x, y, z)) await digOut([x, y, z]);   // it came down into one that it was only just putting under itself
      if (!project.isTemp(...under) || under[1] <= until) return; if (!free(under)) {
        // One that waits on the same block for the pillars to go would wait forever: it comes down along, a block at a time.
        const along = others.every(q => q.y <= y - 1.5 || Math.abs(q.x - x - 0.5) >= 0.82 || Math.abs(q.z - z - 0.5) >= 0.82 || Math.abs(q.y - bot.entity.position.y) < 0.6);
        if (!along || waited < 3) { if (++waited > 8) throw new Error("another bot stands on it too"); await nap(500); continue; }
      } else waited = 0;
      if (![1, 2, 3].some(d => { const b = at(x, y - 1 - d, z); return b && !b.empty && !b.fluid; }) || !await digOut(under)) return;
      await waitFor(() => bot.entity.onGround && bot.entity.position.y < y - 0.4, 2500);
    }
  }
  // Layer by layer: whoever has nothing to place takes helper blocks away in the layers that are done. From on top they
  // are a few steps away now; once the rest stands over them each would need a new way there.
  let lowerAt = 0;
  async function clearLower() {
    if (!overIt || now() < lowerAt) return false; const front = project.frontier(); if (!front.length) return false;
    const y = Math.min(...front.map(i => project.pos(i)[1])), all = pillars(), low = project.tempList().filter(p => p[1] < y - 1 && !floorHeld().has(p.join(",")) && !all.some(c => c.x === p[0] && c.z === p[2] && p[1] >= c.low && p[1] <= c.top) && !at(...p)?.air && (unreachable.get(p.join(",")) || 0) < now());
    const near = low.filter(p => Math.hypot(p[0] - bot.entity.position.x, p[1] - bot.entity.position.y, p[2] - bot.entity.position.z) < 24 && !someoneOn(p)), free = near.length ? removable(near, project.tempList()).filter(p => { const c = team.tidy.get(p.join(",")); return !c || c.id === id || c.until < now(); }) : [];
    if (!free.length) { lowerAt = now() + 3000; return false; }
    set("tidying", "taking helper blocks away in the layers that are done");
    const dig = async () => { let n = 0; for (const p of free) if (canDigFrom(feet(), p, TAKE) && !crossing(p)) { team.tidy.set(p.join(","), { id, until: now() + 8000 }); if (await digOut(p)) n++; } return n; };
    if (await dig()) return true;
    await settle(); const way = await route(free.map(p => ({ p, i: p.join(",") })), (i, f, p) => !!canDigFrom(f, p, TAKE - 0.3), 1, false);
    if (!way?.length) { lowerAt = now() + 5000; return false; }
    await aside(way); if (await dig()) return true; lowerAt = now() + 5000; return false;
  }
  // A helper block in a hollow of the design, with something above it and below it, is within easy reach only until the
  // next layers close over it. So it goes as soon as nothing beside it needs it any more and a bot has it in reach.
  const hollow = new Map(), solid = (x, y, z) => { const w = project.wantAt(x, y, z); return !!w && w.name !== "air" && project.facts.of(w.name, w.props)?.boxes.length > 0; };
  function closedIn([x, y, z]) {
    const k = `${x},${y},${z}`; if (hollow.has(k)) return hollow.get(k); const { y1, y2 } = project.box; let low = false, high = false;
    for (let b = y - 1; b >= y1 && !low; b--) low = solid(x, b, z); for (let b = y + 1; b <= y2 && !high; b++) high = solid(x, b, z);
    hollow.set(k, low && high); return low && high;
  }
  const served = p => near6(p).concat([p]).every(q => { const i = project.cellAt(...q); return i < 0 || !project.bp.cells[i] || ![0, 2].includes(project.status[i]) || project.want(i).name === "air"; });
  const old = team.old ||= new Map();   // since when each has been there
  async function beforeCover() {
    if (!overIt || team.ended) return false; const front = project.frontier(); if (!front.length) return false;
    const t = now(), key = p => p.join(","), list = project.tempList().filter(p => !at(...p)?.air && closedIn(p) && !floorHeld().has(p.join(","))), here = new Set(list.map(key));
    for (const [k, u] of sent) if (u < t) sent.delete(k); for (const [k, u] of further) if (u.until < t) further.delete(k); for (const k of old.keys()) if (!here.has(k)) old.delete(k); for (const k of here) if (!old.has(k)) old.set(k, t);
    const can = list.filter(p => { const o = team.tidy.get(key(p)); return t - old.get(key(p)) > 5000 && (!o || o.id === id || o.until < t) && canDigFrom(feet(), p, TAKE) && !someoneOn(p) && served(p); }); if (!can.length) return false;
    let n = 0; for (const p of removable(can, project.tempList())) if (canDigFrom(feet(), p, TAKE) && !crossing(p)) { team.tidy.set(key(p), { id, until: now() + 8000 }); if (await digOut(p)) n++; }
    return n > 0;
  }
  // Slabs doubled to climb from are made single again as soon as nothing stands on them. Left for the very end, each needs a new way there.
  async function flatten() {
    const foot = footCell();
    for (const i of project.doubled()) {
      const p = project.pos(i); if (!at(p[0], p[1] + 1, p[2])?.air || someoneOn(p) || (foot[0] === p[0] && foot[2] === p[2]) || !canDo(i) || !canDigFrom(feet(), p, REACH - 0.3)) continue;
      set("tidying", "making slabs single again"); project.single(i); await work(i); return true;
    }
    // A bot that is still up there does the ones it can walk to: later somebody has to climb up again, over new helper blocks.
    const door = doorAt(); if (!overIt && door && foot[1] > door[1] + 1) {
      const list = project.doubled().map(i => ({ p: project.pos(i), i })).filter(c => at(c.p[0], c.p[1] + 1, c.p[2])?.air && canDo(c.i) && !someoneOn(c.p)), way = list.length ? await route(list, (i, f, p) => !!canDigFrom(f, p, REACH - 0.3) && !(Math.floor(f[0]) === p[0] && Math.floor(f[2]) === p[2]), 1, false) : null;
      if (way?.length) { set("tidying", "making slabs single again"); await aside(way); return true; }
    }
    return false;
  }
  // ---- The last helper blocks of a layered build
  // Every bot takes one group of them and keeps clear of the groups of the others. What it puts out to get there is its
  // trail: nobody else touches that, and on the way back it goes again, the last one first. So every trip leaves fewer.
  let trailing = false, slip = null; const openedUp = [], mayGo = new Map(), tries = team.tries ||= new Map(); team.trails ||= new Map(); team.groups ||= new Map();
  const onTrail = t => { if (!trailing) return; const k = t.join(","); let s = team.trails.get(id); if (!s) team.trails.set(id, s = new Set()); s.delete(k); s.add(k); };
  let boxedIn = false;   // it stands in the way and nothing else lets it out: then it may take a helper block of somebody else's too
  // The floor to land on stays whole until the real one lies there, also when nobody has a thing to put down yet: the homes of
  // the others are on it (seen in a test, 2026-12-30: a bot that waited had it gone in half a minute).
  function floorHeld() {
    const h = team.floorHeld ||= { at: -1e9, set: new Set() }, t = now(); if (!project.bp.middle || trailing) return new Set(); if (t - h.at < 2000) return h.set; h.at = t;
    const l = landing.cells(project.bp, project.origin), hold = l.some(({ p, rim }) => { const w = project.wantAt(...p); return !rim && project.isTemp(...p) && at(...p)?.empty === false && w && w.name !== "air" && !project.keeps(p, at); });
    return h.set = new Set(hold ? l.map(c => c.p.join(",")) : []);
  }
  function foreign(p) { if (boxedIn) return false; const k = p.join(","); if (floorHeld().has(k)) return true; for (const [b, s] of team.trails) if (b !== id && team.sites.has(b) && s.has(k)) return true; for (const [b, g] of team.groups) if (b !== id && g.until > now() && g.keys.has(k)) return true; return false; }
  const stood = () => { const [x, y, z] = footCell(); return [x, y - 1, z]; };
  // How far can it go down here by digging out what it stands on, block after block? To something that stays below, or to
  // the lowest one from which it can step off to the side. -> that height, null: not at all.
  function ridable([x, y, z]) {
    let b = y; while (project.isTemp(x, b, z) && !at(x, b, z)?.empty) b--; if (b === y) return null; if ([0, 1, 2].some(d => { const c = at(x, b - d, z); return c && !c.empty && !c.fluid; })) return -Infinity;
    for (let s = b + 1; s < y; s++) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (at(x + dx, s + 2, z + dz)?.boxes.length === 0) for (const dy of [2, 1, 0, -1, -2]) { if (place.stand(at, x + dx, s + dy, z + dz)) return s; if (dy < 2 && at(x + dx, s + dy, z + dz)?.boxes.length) break; }
    return null;
  }
  function groups(only = null) {   // only: a set of keys, for a part of them
    const by = new Map(), out = [], loose = new Map(), t = now();
    for (const p of project.tempList()) { if (only && !only.has(p.join(",")) || at(...p)?.air !== false || foreign(p)) continue; const k = `${p[0]},${p[2]}`; if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
    for (const l of by.values()) { l.sort((a, b) => a[1] - b[1]); for (let n = 0, from = 0; n < l.length; n++) if (l[n + 1]?.[1] !== l[n][1] + 1) { const run = l.slice(from, n + 1); if (run.length >= 6) out.push({ run: true, cells: run, aim: [run.at(-1)] }); else for (const p of run) loose.set(p.join(","), p); from = n + 1; } }
    for (const [k0, p0] of [...loose]) { if (!loose.delete(k0)) continue; const cells = [p0]; for (let n = 0; n < cells.length && cells.length < 16; n++) for (const [k, q] of loose) if (Math.max(...q.map((v, i) => Math.abs(v - cells[n][i]))) <= 2) { loose.delete(k); cells.push(q); } out.push({ cells, aim: cells }); }
    for (const g of out) { g.key = g.cells[0].join(","); g.keys = new Set(g.cells.map(p => p.join(","))); }
    const taken = [...team.groups].filter(([b, g]) => b !== id && g.until > t && team.sites.has(b));
    const ways = [...team.trails].filter(([b]) => b !== id && team.sites.has(b)).flatMap(([, s]) => [...s].map(k => k.split(",").map(Number)));
    return out.filter(g => !g.cells.some(p => ways.some(q => Math.abs(p[0] - q[0]) < 2 && Math.abs(p[2] - q[2]) < 2 && Math.abs(p[1] - q[1]) < 6)) && !taken.some(([, o]) => g.cells.some(p => o.cells.some(q => Math.abs(p[0] - q[0]) < 3 && Math.abs(p[2] - q[2]) < 3 && Math.abs(p[1] - q[1]) < 8))));
  }
  const digAll = async list => {
    let n = 0; await centre();
    for (const p of list) if (project.isTemp(...p) && at(...p)?.air === false && !someoneOn(p) && canDigFrom(feet(), p, TAKE)) { check(); if (crossing(p)) team.away.set(p.join(","), { t: p, r: 2.4, until: now() + 6000 }); else if (await digOut(p)) n++; }   // whoever is close by steps aside, for the next try
    return n;
  };
  // In reach from the middle of that cell and from a bit beside it: nobody stands exactly in the middle, and some lines of sight are narrow.
  const sure = (f, p) => !!canDigFrom(f, p, TAKE - 0.3) && [[0.15, 0.15], [0.15, -0.15], [-0.15, 0.15], [-0.15, -0.15]].every(([a, b]) => canDigFrom([f[0] + a, f[1], f[2] + b], p, TAKE - 0.1));
  const free_ = g => !mates().some(q => g.cells.some(p => restsOn(q, p)));
  let stranded = 0;
  async function wayBack() {
    const walk = able => route([{ p: null, i: 0 }], able, 1, false);
    const firm = (_, g) => { const c = [Math.floor(g[0]), Math.ceil(g[1] - 0.01) - 1, Math.floor(g[2])]; return !project.isTemp(...c) && at(...c)?.empty === false && !inSealed(g); }, go = async way => { if (!way?.length) return false; const was = footing(); await take(way); return footing() !== was; };
    let held = 0;
    for (let n = 0; n < 120; n++) {
      check(); await settle(); const mine = team.trails.get(id) || new Set(); for (const k of mine) { const p = k.split(",").map(Number); if (!project.isTemp(...p) || at(...p)?.air) mine.delete(k); }
      const under = stood(), on = project.isTemp(...under), last = [...mine].at(-1)?.split(",").map(Number);
      if (!last && !on) return true;
      // Two on the same column would wait for each other: whoever can walk off does, and of two that can't one makes a way.
      const shared_ = on && [...team.sites].filter(([b, o]) => b !== id && o.bot.entity && restsOn(o.bot.entity.position, under)).map(([b, o]) => [b, o.bot.entity.position.y]);
      if (shared_?.length) { if (await go(await walk(firm))) continue; if (shared_.some(([b, y]) => y < bot.entity.position.y - 0.5 || b < id && y < bot.entity.position.y + 0.5) || !await go(await route([{ p: null, i: 0 }], firm))) await nap(1000); continue; }
      const low = on ? ridable(under) : null; if (low !== null) { const y = under[1]; await rideDown(low); if (stood()[1] < y) continue; await nap(400); continue; }
      const goal = last || under, here = goal.join(",") === under.join(",");
      // Some of its way is further off: back onto it first, or it would cut itself off from the rest.
      if (last && !on && held < 12 && [...mine].some(k => { const [a, h, c] = k.split(",").map(Number); return !canDigFrom(feet(), [a, h, c], TAKE) && !leanTo(feet(), [a, h, c]) && !(a !== under[0] || c !== under[2] ? mine.has(`${a},${h + 1},${c}`) : false); }) && await go(await walk((_, g) => Math.floor(g[0]) === goal[0] && Math.floor(g[2]) === goal[2] && Math.ceil(g[1] - 0.01) - 1 === goal[1]))) { held++; continue; }
      if (!here && !on && goal[1] < under[1] && Math.abs(goal[0] - under[0]) + Math.abs(goal[2] - under[2]) === 1) await centre();   // just out of the hole it may hang over its edge, where it sees neither way
      if (!here && canDigFrom(feet(), goal, TAKE) && !crossing(goal)) { if (await digOut(goal)) continue; }
      // What it climbed out of a hole in the floor on, it only sees from over the edge. Else it stepped back onto that and up again, over and over.
      if (!here && !on && !crossing(goal) && leanTo(feet(), goal) && await leanDig(goal)) continue;
      const off = (_, g) => !(Math.floor(g[0]) === goal[0] && Math.floor(g[2]) === goal[2]) && (!!canDigFrom(g, goal, TAKE - 0.3) || !on && !!leanTo(g, goal));
      const back = last && (here && mine.size > 1 && await walk((_, g) => off(_, g) && mine.has([Math.floor(g[0]), Math.ceil(g[1] - 0.01) - 1, Math.floor(g[2])].join(","))) || await walk(off)); if (back && !back.length && held++ < 12) { await centre(); await nap(300); continue; }   // in reach, only not this moment: somebody is about to step on it
      if (await go(back || (last && await walk((_, g) => ridable([Math.floor(g[0]), Math.ceil(g[1] - 0.01) - 1, Math.floor(g[2])]) !== null)) || (on && await walk(firm)))) continue;
      // On one that hangs in the air by itself: on from there, taking each away behind it, so that only the last one is left.
      if (on) { steps = [...new Set([...mine, under.join(",")])].map(k => k.split(",").map(Number)); try {
          if (await go(await route([{ p: null, i: 0 }], firm))) { stranded = 0; continue; }
          // Shut in there by the build, with scaffolding at the height of its head for one: out through that. What it opens it puts back in afterwards.
          if (++stranded > 2 && overIt) { breakOut = rescue = now() + 30000; try { if (await go(await route([{ p: null, i: 0 }], firm, 2))) { stranded = 0; continue; } } finally { breakOut = rescue = 0; } }
        } finally { steps = null; } return false; }
      mine.delete(last.join(","));   // no way back to that one any more: it counts as one of the rest
    }
    return false;
  }
  // What it opened at the end it closes again itself, from outside: others would first need a pillar of their own to get there.
  async function closeUp() {
    const l = openedUp.splice(0).reverse();
    try {
      for (const k of l) for (let n = 0; n < 4 && project.status[k] !== 1 && feet()[1] >= project.pos(k)[1] - 0.1; n++) {
        if (nextStep(k, feet())) { await work(k); continue; } const way = await route([{ p: project.pos(k), i: k }], (i, f) => !!nextStep(i, f), 1, false); if (!way || way.length > 12) break; if (way.length) await take(way); else await centre();
      }
    } finally { for (const k of l) if (project.claimed(k, -1)) project.claim(k, id, 0); }
  }
  // Sneaking towards the block beside the one it stands on, as far as it stands safely once that is gone.
  async function lean(n) {
    await centre(); const off = () => Math.abs(bot.entity.position.x - n[0] - 0.5) + Math.abs(bot.entity.position.z - n[2] - 0.5); bot.setControlState("sneak", true);
    try { for (let k = 0; k < 16 && off() > 0.68; k++) { const p = bot.entity.position; await bot.look(Math.atan2(p.x - n[0] - 0.5, p.z - n[2] - 0.5), 0, true); bot.setControlState("forward", true); await ticks(1); } }
    finally { bot.setControlState("forward", false); bot.setControlState("sneak", false); } await ticks(3); return off() > 0.52 && off() < 0.78;
  }
  // A helper block closed in on all sides, but in sight once one block of the build is gone that can be got at: that one comes out,
  // the helper block too, and it goes back in. Much less than a way through floors and scaffolding.
  async function hatch(gs, far = true) {
    const none = project.facts.of("air"), of = new Map(gs.flatMap(g => g.cells.map(p => [p.join(","), g]))), spots = gs.flatMap(g => g.cells).flatMap(p => [...new Map([...near6(p), ...near6(p).filter(c => at(...c)?.empty).flatMap(near6)].map(n => [n.join(","), { p: n, i: p }])).values()]).concat(!overIt ? gs.flatMap(g => g.cells).filter(([x, y, z]) => at(x, y + 1, z)?.air && at(x, y + 2, z)?.air).map(p => ({ p: [p[0], p[1] + 3, p[2]], i: p })) : []).filter(({ p: n }) => {
      const k = project.cellAt(...n), w = k >= 0 && project.wantAt(...n), d = at(...n); if (!w || project.status[k] !== 1 || d?.name !== w.name || d.empty || project.isTemp(...n) || project.carries(...n) || /chest|barrel|hopper|shulker|dropper|observer|soul_sand/.test(d.name) || someoneOn(n)) return false;
      const up = at(n[0], n[1] + 1, n[2]); return (up?.air || project.isTemp(n[0], n[1] + 1, n[2])) && !Object.values(DIRS).some(([a, b, c]) => { const x = at(n[0] + a, n[1] + b, n[2] + c); return x?.fluid || HANGS.test(x?.name); });
    });
    if (!spots.length) return false; let hit = null;
    // Three below the floor: only from the edge of the hole right above it, leaning over. Dropping in from there ends on top of the very
    // block it came for, and every way back up left another one: the floor was opened and closed for it without end (test, 2026-12-31).
    const deep = (n, t) => n[1] - t[1] === 3, brink = (f, n) => Math.abs(f[1] - n[1] - 1) < 0.1 && Math.abs(Math.abs(f[0] - n[0] - 0.5) + Math.abs(f[2] - n[2] - 0.5) - 1) < 0.1;
    const able = (t, f, n) => { if (deep(n, t)) { if (!brink(f, n)) return false; hit = [n, t]; return true; } if (!canDigFrom(f, n, REACH - 0.4) || Math.abs(f[0] - n[0] - 0.5) < 0.8 && Math.abs(f[2] - n[2] - 0.5) < 0.8 && f[1] > n[1]) return false; const o = (x, y, z) => x === n[0] && y === n[1] && z === n[2] ? none : at(x, y, z); if (!place.sight(o, f, t, { reach: TAKE - 0.4 })) return false; hit = [n, t]; return true; };
    const way = await route(spots, able, 1, false) || far && await route(spots, able, 2); if (!way || halfway || !hit) return false; const [n, t] = hit, g = of.get(t.join(",")); if (foreign(t)) return false;
    team.groups.set(id, { ...g, until: now() + 60000 }); set("tidying", "taking a block out for a moment to get to helper blocks");
    log("info", `a helper block at ${t.join(" ")} is closed in, so it takes out ${n.join(" ")} for a moment`); if (way.length) await take(way);
    if (deep(n, t) && !await lean(n)) return false;
    rescue = now() + 8000; try { if (!await digOut(n)) return false; } finally { rescue = 0; }
    if (deep(n, t)) { const ok = !foreign(t) && !crossing(t) && await digOut(t); await closeUp(); if (!ok) tries.set(g.key, (tries.get(g.key) || 0) + 1); return true; }
    // What hangs below that one comes along, as far down as it reaches.
    const more = g.cells.filter(p => p.join(",") !== t.join(",")).sort((a, b) => b[1] - a[1]); await digAll([t]);
    for (let k = 0; k < 6 && more.some(p => project.isTemp(...p)); k++) { if (await digAll(more)) continue; const near = await route(more.filter(p => project.isTemp(...p)).map(p => ({ p, i: g })), (_, f, p) => sure(f, p) && !(Math.floor(f[0]) === n[0] && Math.floor(f[2]) === n[2]), 1, false); if (!near?.length) break; await take(near); }
    await closeUp(); return true;
  }
  // Leaning over the edge of a helper block beside its own block, it keeps the others from taking that one: two bots like that
  // would wait for each other for ever.
  async function offEdge() { const q = bot.entity.position, own = stood().join(","); if (project.tempList().some(p => p.join(",") !== own && Math.abs(p[1] + 1 - q.y) < 0.6 && restsOn(q, p))) await centre(); }
  // Three bots, or one for every two groups when there are fewer: the ones that are at it already, then those closest by.
  const duty = team.duty ||= new Map(); team.offDuty ||= new Map();   // offDuty: found no way from where it stood, so the others go
  function onDuty(can) {
    const t = now(), off = b => team.offDuty.get(b) > t, most = Math.min(3, Math.ceil(can.length / 2)), near = q => q ? Math.min(...can.map(g => Math.hypot(q.x - g.cells[0][0] - 0.5, q.y - g.cells[0][1], q.z - g.cells[0][2] - 0.5))) : Infinity;
    for (const [b, u] of duty) if (u < t || !team.sites.has(b)) duty.delete(b);
    if (!duty.has(id)) { const me = near(bot.entity.position), free = most - duty.size; if (free < 1 || [...team.sites].filter(([b, o]) => b !== id && !duty.has(b) && !off(b) && o.bot.entity && near(o.bot.entity.position) < me - 1).length >= free) return false; }
    duty.set(id, t + 30000); return true;
  }
  // Many that nobody gets to: that is more often where the bots are than where the blocks are. 106 were left behind, and 66 of them found
  // and taken after the next start. So once it all begins anew, from its home, before any are given up.
  async function secondLook(n) {
    if (n <= 12 || team.second) return false; team.second = true; tries.clear(); mayGo.clear(); unreachable.clear(); team.rest?.clear(); log("info", `can't get to the last ${n} helper blocks from here, so it starts on them once more from its home`);
    const cmd = backCommand(); if (own() && usable(cmd)) { set("tidying", `${cmd}, to get at the helper blocks from there`); await teleport(cmd); check(); } return true;
  }
  // idle: the build isn't over, it only waits for plants to grow. Nothing is given up then, and
  // whoever isn't needed for it goes on waiting where it is (false).
  async function errand(idle = false) {
    const all = project.tempList().filter(p => at(...p)?.air === false), own = new Set([...team.trails].flatMap(([b, s]) => team.sites.has(b) ? [...s] : [])), left = all.filter(p => !own.has(p.join(","))), t = now();
    const behind = l => { const n = l.length; l = l.filter(p => project.isTemp(...p) && project.leave(...p)); if (l.length < n) tries.clear(); if (!l.length) return; log("warn", `left ${l.length} helper blocks behind (${l.slice(0, 3).map(p => p.join(" ")).join(", ")}): no way to get at them`); for (const p of l) { team.leftover++; (team.left ||= []).push(p); } };
    if (idle) {} else if (!team.low || left.length < team.low.n || left.length > team.low.n * 3 + 20) team.low = { n: left.length, at: t };
    else if (t - team.low.at > (left.length > 12 ? 480000 : 240000) * napScale) { team.low = null; if (await secondLook(left.length)) return true; behind(left.filter(p => !someoneOn(p))); return true; }
    trailing = true; if (!idle) team.ended = true; steps = null; let g = null;
    // A step that went wrong on the way there is no reason to go all the way back: on from where it stands, a few times.
    const goOn = slip && slip.n < 5 && t - slip.at < 5000 && slip.cells.some(p => project.isTemp(...p) && at(...p)?.air === false); if (!goOn) slip = null;
    try {
      if (goOn) {} else if (project.isTemp(...stood()) || team.trails.get(id)?.size) { set("tidying", "taking the helper blocks of its own way along"); if (!await wayBack() && !(stranded > 5)) { await nap(1000); return true; } }   // no way off it at all: then it does what it can from there
      const list = groups(), can = list.filter(g => !(mayGo.get(g.key) > t || team.rest?.get(g.key) > t) && free_(g)), rest = async () => { set("waiting", "the others take the last helper blocks away"); if (idle) return false; await offEdge(); await nap(1500); return true; }; if (!can.length) return rest();
      const me = feet(), aims = can.flatMap(g => g.aim.map(p => ({ p, i: g }))).sort((a, b) => Math.hypot(...a.p.map((v, i) => v - me[i])) - Math.hypot(...b.p.map((v, i) => v - me[i]))).slice(0, 80);
      let hit = null;
      // Not from on top of a short column that hangs in the air: from there it can only dig what it stands on.
      const perch = (g, f) => { const c = [Math.floor(f[0]), Math.ceil(f[1] - 0.01) - 1, Math.floor(f[2])]; return !g.run && g.cells.length > 1 && !(tries.get(g.key) > 2) && g.keys.has(c.join(",")) && ridable(c) === null; };
      const able = (g, f, p) => { const ok = sure(f, p) && !perch(g, f) && (!g.run || (f[1] >= p[1] - 2 && Math.hypot(f[0] - p[0] - 0.5, f[2] - p[2] - 0.5) < 2.5)); if (ok) hit = g; return ok; };
      for (let n = 0; n < 4; n++) {
        await settle(); hit = null; let way = await route(aims, able, 1, false);
        // Everybody takes what it can walk to. For the rest something has to be put out or opened: that is for a few, the ones
        // closest by. More of them only get into each other's way, and every block they change makes all of them look for a way again.
        if (!way) {
          if (!onDuty(can)) { for (const x of can) mayGo.set(x.key, now() + 8000); return rest(); }
          const small = can.filter(x => x.cells.length < 4 && (tries.get(x.key) || 0) < 4); if (small.length && await hatch(small, false)) return true;
          hit = null; way = await route(aims, able, 2);
          // What lies under a floor: a block of that floor taken out and down through there, instead of a way of twenty new ones around the
          // outside. The way back up is the same, and the block goes back in. Twelve under a field took minutes each time and were given up
          // in the end.
          if (!overIt && (!way || builds(way) > 12)) {
            // Twice at most in the same place, so that a floor isn't opened and closed for good.
            const was = [hit, halfway], drops = team.drops ||= [], been = p => drops.filter(q => Math.abs(q[0] - p[0]) + Math.abs(q[2] - p[2]) < 4 && Math.abs(q[1] - p[1]) < 4).length, left = aims.filter(a => been(a.p) < 2); hit = null; dropIn = true; rescue = now() + 60000; const short = left.length ? await route(left, able, 2) : null;
            if (short?.length && !halfway && (!way || builds(short) + 6 < builds(way))) { drops.push((hit?.cells || left.map(a => a.p))[0]); log("info", `goes down through the floor to the helper blocks at ${aims[0].p.join(" ")}`); way = short; } else { dropIn = false; rescue = 0; [hit, halfway] = was; }
          }
        }
        if (!way) {
          for (const x of can) mayGo.set(x.key, now() + 5000);
          if (team.opening?.until > now() && team.opening.id !== id) return rest();
          const x = can.sort((a, b) => (tries.get(a.key) || 0) - (tries.get(b.key) || 0))[0], many = (tries.get(x.key) || 0) + 1;
          if (many > 6) { if (idle) { tries.delete(x.key); mayGo.set(x.key, now() + 15 * 60000); return false; } behind(x.cells); return true; } tries.set(x.key, many);
          if (many < 4 && x.cells.length < 4) { team.groups.set(id, { ...x, until: now() + 60000 }); if (await hatch([x])) return true; }
          // Shut in by the build: through a wall for a moment. It is missing then, and gets put back.
          g = x; team.groups.set(id, { ...g, until: now() + 60000 }); log("info", `no way through to the helper blocks at ${x.cells[0].join(" ")}, so it opens a wall for a moment`); set("tidying", "opening a wall to get to helper blocks"); team.opening = { id, until: now() + 30000 }; breakOut = rescue = now() + 60000; let stuck_ = false;
          try {
            for (let m = 0; m < 4; m++) { const out = await route(aims.filter(a => a.i === g), able, 2); if (!out) { if (!m) { tries.set(g.key, many - 1); for (const y of can) mayGo.set(y.key, now() + 30000); team.opening = null; duty.delete(id); team.offDuty.set(id, now() + 60000); stuck_ = reached < STUCK && !overIt; } break; }   // not even so: somebody else's turn at once, and no try of anybody's. One with no way from where it stood kept the others waiting, half a minute for each group (test, 2026-12-31).
              const more = halfway;
              // A few blocks high up on a roof, thirty new ones and an opened wall to get at them: with three bots at it there were soon ninety-nine (test, 2026-12-31). Those stay.
              if (!m && !more && !overIt && !idle && !g.cells.some(c => project.vital(...c)) && builds(out) > g.cells.length * 2 + 6) { behind(g.cells); break; } await take(out); if (!more) { await digAll(g.cells); break; } }
            await closeUp();
          } finally { breakOut = rescue = 0; } if (stuck_) { team.groups.delete(id); await letOver(); } return true;   // shut in where it stands
        }
        const part = halfway && n < 3; g = part || !hit ? aims[0].i : hit;
        if (!groups().some(x => x.key === g.key)) return true;   // somebody else was quicker
        team.groups.set(id, { ...g, until: now() + 60000 }); set("tidying", g.run ? "going to a pillar of helper blocks" : `taking ${left.length} helper blocks away`);
        if (way.length) await take(way); if (dropIn) { dropIn = false; rescue = 0; } if (!part) break;
      }
      for (let n = 0; n < 12; n++) {
        check(); const rest = g.cells.filter(p => project.isTemp(...p) && !at(...p)?.air); if (!rest.length) break; team.groups.set(id, { ...g, until: now() + 60000 });
        if (g.run && rest.length > 3) {
          const top = rest.at(-1), way = !(team.trails.get(id)?.size > 3) && ridable(top) !== null && await route([{ p: null, i: 0 }], (_, f) => Math.floor(f[0]) === top[0] && Math.floor(f[2]) === top[2] && Math.round(f[1]) === top[1] + 1, 1, false);
          if (way) { set("tidying", "taking a pillar of helper blocks down"); await take(way); await digAll([...team.trails.get(id) || []].map(k => k.split(",").map(Number)).filter(p => p.join(",") !== stood().join(","))); }
          else if (ridable(stood()) === null) {
            if (await digAll(rest.filter(p => p.join(",") !== stood().join(",")).reverse())) continue;
            // It hangs in the air: down to its lowest one all the same, and from there back up, taking each away behind it.
            const [a, h, c] = stood(); let b = h; while (rest.some(p => p[0] === a && p[2] === c && p[1] === b - 1)) b--;
            if (b < h && rest.some(p => p.join(",") === `${a},${h},${c}`)) { set("tidying", "taking a pillar of helper blocks down"); await rideDown(b); }
          }
          break;   // from its own pillar beside it the rest comes along on the way down
        }
        const own = stood().join(","); if (await digAll(rest.filter(p => p.join(",") !== own).sort((a, b) => b[1] - a[1]))) continue;
        const aim = rest.map(p => ({ p, i: g })), way = await route(aim, able, 1, false) || await route(aim, able, 2); if (!way?.length || halfway || way.filter(w => /^(up|bridge|down|lift)/.test(w[0])).length > rest.length + 2) break;
        await take(way);
      }
      set("tidying", "taking the helper blocks of its own way along"); await wayBack(); slip = null;
      if (g.cells.every(p => project.isTemp(...p))) { const n = (tries.get(g.key) || 0) + 1; tries.set(g.key, n); (team.rest ||= new Map()).set(g.key, now() + Math.min(30000, 4000 * n * n)); }   // somebody stands on it, or it is out of reach after all
    } catch (e) { if (e.cancelled || e.hold) throw e; log("debug", `helper blocks at ${g?.key}: ${e.message}`); if (g) { slip = { n: (slip?.n || 0) + 1, at: now(), cells: g.cells }; if (slip.n > 4) mayGo.set(g.key, now() + 3000); } await nap(300); }
    finally { trailing = false; if (dropIn) { dropIn = false; rescue = 0; } if (openedUp.length && !slip) await closeUp().catch(() => {}); team.groups.delete(id); }
    return true;
  }
  // Blocks on no list (project.js): the bots' own come down like helper blocks, the rest is for the page.
  async function comb() { const n = await project.strays(at); check(); if (n) log("info", `found ${n} blocks the bots had left lying about, and takes them away`); return n; }
  // While the build goes on: helper blocks nothing is left to build near of. One group at a time, and all of it: half a pillar
  // or bridge is harder to get at than a whole one. So a bot starts on a group only when the way there takes far fewer
  // blocks than the group has, takes those along again on its way back, and isn't called away in between. Any other group stays whole for now.
  const notNow = new Map(), builds = way => way.filter(w => /^(up|bridge|down|lift)/.test(w[0])).length;
  const spareOnes = () => project.spare(n => { for (const m of team.carrying.values()) if (m.get(n) > 0) return true; return supplies.stock(n) > 0; }).filter(p => at(...p)?.air === false && !floorHeld().has(p.join(",")));
  // Before it goes out for things, which takes long: whole groups nobody needs, and their blocks are the next ones to climb on.
  // At most four minutes in one go: what the build is short of matters more.
  let sweeping = 0, swept = 0;
  const sweep = async () => { if (overIt || !project.tempCount() || !project.seen() || gap(bot.entity.position) > 24 || !project.frontier().length) return false; if (now() - swept > 60000) sweeping = now(); if (now() - sweeping > 240000) return false; const r = await clearGroup(spareOnes()); if (r) swept = now(); return r; };
  // While others get what is missing: it stands around at the build anyway.
  const meanwhile = async () => { if (overIt || !project.tempCount() || !project.seen() || gap(bot.entity.position) > 24) return false; const l = new Map(); for (const p of [...spareOnes(), ...project.tidy()]) if (!floorHeld().has(p.join(","))) l.set(p.join(","), p); if (await clearGroup([...l.values()])) return true; return onlyPlants() && await errand(true); };
  // Nothing left but plants that nobody has yet. That can take hours or days, so what stands about is dealt with as at the end:
  // blocks high up and by themselves on the outside had stayed there.
  const PLANT = /^(potatoes|carrots|wheat|beetroots|sugar_cane|cactus|melon_stem|pumpkin_stem|attached_(melon|pumpkin)_stem|nether_wart|sweet_berry_bush|cocoa|bamboo)$/;
  const onlyPlants = () => { const f = project.frontier(); return f.length > 0 && f.every(i => PLANT.test(project.want(i)?.name)); };
  // What stands within reach goes in passing, when that is the whole group.
  async function inPassing() {
    if (overIt || !project.tempCount()) return false; const f = feet(), l = spareOnes().filter(p => Math.hypot(p[0] + 0.5 - f[0], p[1] + 0.5 - f[1], p[2] + 0.5 - f[2]) < TAKE + 8); if (!l.some(p => canDigFrom(f, p, TAKE))) return false;
    let n = 0; const own = stood().join(","); for (const g of groups(new Set(l.map(p => p.join(","))))) if (!g.keys.has(own) && g.cells.every(p => canDigFrom(f, p, TAKE)) && !spreads(g, l)) n += await digAll([...g.cells].sort((a, b) => b[1] - a[1])); return n > 0;
  }
  // Goes on beyond the ones that were looked at.
  const spreads = (g, l) => { const known = new Set(l.map(p => p.join(","))); return g.cells.some(p => near6(p).some(q => project.isTemp(...q) && !known.has(q.join(",")))); };
  let groupAt = 0; const failed = new Map();
  async function clearGroup(list) {
    if (overIt || now() < groupAt || !list.length) return false; const me = feet(), t = now(), dist = p => Math.hypot(p[0] - me[0], p[1] - me[1], p[2] - me[2]); for (const [k, u] of notNow) if (u < t) notNow.delete(k);
    let l = list.filter(p => at(...p)?.air === false && dist(p) < 40); if (!l.length) l = list.filter(p => at(...p)?.air === false); if (!l.length) return false;
    const can = groups(new Set(l.map(p => p.join(",")))).filter(g => !notNow.has(g.key) && free_(g)).sort((a, b) => dist(a.aim[0]) - dist(b.aim[0])).slice(0, 12); if (!can.length) { groupAt = t + 3000; return false; }
    const aims = can.flatMap(g => g.aim.map(p => ({ p, i: g }))).slice(0, 80); let hit = null, g = null, dug = 0; const late = (x, ms) => notNow.set(x.key, now() + ms), was = project.tempCount();
    const perch = (g, f) => { const c = [Math.floor(f[0]), Math.ceil(f[1] - 0.01) - 1, Math.floor(f[2])]; return !g.run && g.cells.length > 1 && g.keys.has(c.join(",")) && ridable(c) === null; };
    const able = (g, f, p) => { const ok = sure(f, p) && !perch(g, f) && (!g.run || (f[1] >= p[1] - 2 && Math.hypot(f[0] - p[0] - 0.5, f[2] - p[2] - 0.5) < 2.5)); if (ok) hit = g; return ok; };
    trailing = true; steps = null; try {
      await settle(); let way = await route(aims, able, 1, false);
      if (!way || halfway) { hit = null; way = await route(aims.filter(a => a.i.cells.length >= 4), able, 2); if (!way || halfway || !hit || builds(way) * 2 > hit.cells.length) { for (const x of can) late(x, 60000); groupAt = now() + 3000; return false; } }
      g = hit || aims[0].i; team.groups.set(id, { ...g, until: now() + 60000 }); pauses("missing"); begins(`heap:${g.key}`, "taking a group of helper blocks away", g.cells.length); set("tidying", g.run ? "going to a pillar of helper blocks" : `taking ${g.cells.length} helper blocks away, ${was} stand`); if (way.length) await take(way);
      for (let n = 0; n < 12; n++) {
        check(); const rest = g.cells.filter(p => project.isTemp(...p) && !at(...p)?.air); if (!rest.length) break; team.groups.set(id, { ...g, until: now() + 60000 });
        if (g.run && rest.length > 3) {
          const top = rest.at(-1), up = ridable(top) !== null && await route([{ p: null, i: 0 }], (_, f) => Math.floor(f[0]) === top[0] && Math.floor(f[2]) === top[2] && Math.round(f[1]) === top[1] + 1, 1, false);
          if (up) { set("tidying", "taking a pillar of helper blocks down"); await take(up); break; }   // on the way back it rides it down
          if (ridable(stood()) === null && await digAll(rest.filter(p => p.join(",") !== stood().join(",")).reverse())) continue; break;
        }
        const own = stood().join(","), k = await digAll(rest.filter(p => p.join(",") !== own).sort((a, b) => b[1] - a[1])); dug += k; if (k) continue;
        const aim = rest.map(p => ({ p, i: g })), on = await route(aim, able, 1, false) || await route(aim, able, 2); if (!on?.length || halfway || builds(on) > rest.length + 2) break; await take(on);
      }
      await wayBack(); if (g.cells.some(p => project.isTemp(...p) && !at(...p)?.air)) { late(g, 120000); ends("noway"); } else ends("done");
    } catch (e) { if (e.cancelled || e.hold) throw e; log("debug", `helper blocks at ${g?.key}: ${e.message}`); if (g) { const n = (failed.get(g.key) || 0) + 1; failed.set(g.key, n); late(g, n < 2 ? 15000 : n < 3 ? 120000 : 600000); } else groupAt = now() + 3000; if (team.trails.get(id)?.size) try { await wayBack(); } catch (x) { check(); if (x.cancelled || x.hold) throw x; } }
    finally { trailing = false; team.groups.delete(id); } return true;
  }
  async function tidyUp() {
    if (overIt && !project.frontier().length && await flatten()) return true;
    // A helper block that isn't there (any more) comes off the list, once it has been gone for a moment.
    for (const p of [...project.tidy()]) if (project.keeps(p, at)) project.dropTemp(...p);   // a slab to step on, right where the plan wants one: that stays
    for (const p of project.tidy()) { const k = p.join(","); if (!at(...p)?.air) gone.delete(k); else if (!gone.has(k)) gone.set(k, now()); else if (now() - gone.get(k) > 2000) { gone.delete(k); project.dropTemp(...p); } }
    let list = project.tidy().filter(p => !at(...p)?.air); if (!list.length) { if (project.tidy().length) { await nap(500); return true; } return false; }
    // Not the last ones yet: whole groups. Else only what may be in the way of something it could put there.
    if (!overIt && project.frontier().some(i => project.phase(i) < PHASE.last)) {
      if (await clearGroup(list)) return true; if (now() - (team.got?.at ?? 0) < 20000) return false;
      list = list.filter(p => near6(p).some(q => { const k = project.cellAt(...q); return k >= 0 && project.bp.cells[k] > 0 && project.status[k] !== 1 && itemsOf(project.want(k), project.registry).some(([n]) => carried(n) > 0); })); if (!list.length) return false;
    }
    set("tidying", `taking ${project.tempCount()} helper blocks away`);
    const key = p => p.join(","), left = new Map(list.map(p => [key(p), p])), far = new Map(); let ring = [];
    for (const p of left.values()) if (Object.values(DIRS).some(([a, b, c]) => { const q = [p[0] + a, p[1] + b, p[2] + c], d = at(...q); return d && !d.empty && !project.isTemp(...q); })) { far.set(key(p), 1); ring.push(p); }
    while (ring.length) { const next = []; for (const p of ring) for (const [a, b, c] of Object.values(DIRS)) { const q = [p[0] + a, p[1] + b, p[2] + c], k = key(q); if (left.has(k) && !far.has(k)) { far.set(k, far.get(key(p)) + 1); next.push(q); } } ring = next; }
    const open = overIt ? project.frontier().length : project.frontier().filter(i => project.phase(i) < PHASE.last).length; if (!open || overIt && team.ended && open < 40) return errand();   // a slab doubled to climb from, or a wall opened for a moment, doesn't stop the rest
    let order = [...left.values()].filter(p => at(...p)).sort((a, b) => (far.get(key(b)) ?? 999) - (far.get(key(a)) ?? 999) || b[1] - a[1]).filter(p => (unreachable.get(key(p)) || 0) < now());
    // The last few blocks can take long to get at: most bots clear up meanwhile the way they do at the end.
    const ending = !open || (!overIt && open < 15 && left.size > 150);
    if (!ending) { const y = bot.entity.position.y; order = order.filter(p => p[1] < y + 6); }   // what is high up is for whoever works up there, or for the end
    // At the very end from the outside in: never a block that somebody, or the way to another helper block, still needs to get back.
    if (ending) steps ||= []; else steps = null;
    if (ending && order.length) { const free = removable(order, [...left.values()]); if (free.length) stairs = 0; else stairs = stairs || now(); if (free.length || stairs + 6000 > now()) order = free; }
    if (!order.length) { if (list.some(p => !at(...p))) { const p = list.find(p => !at(...p)); await walk(new goals.GoalNearXZ(p[0], p[2], 8), { ms: 60000 }); return true; } if (!ending) { await nap(1500); return true; } }
    // The last few can go round in circles: each needs a new helper block to get at. After two minutes
    // (eight, when there are many) without getting any further those stay, and the page says where.
    if (!ending) team.low = null;
    else if (!team.low || left.size < team.low.n || left.size > team.low.n * 3 + 20) team.low = { n: left.size, at: now() };
    else if (now() - team.low.at > (left.size > 12 ? 480000 : 120000) * napScale) { if (await secondLook(left.size)) { team.low = null; return true; } const l = [...left.values()].filter(p => !someoneOn(p)).filter(p => project.leave(...p)); if (l.length) { log("warn", `left ${l.length} helper blocks behind: no way to take them without putting out others`); for (const p of l) { team.leftover++; (team.left ||= []).push(p); } team.low = null; return true; } }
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
    if (!mine.length || alone || (busy >= Math.max(1, Math.ceil(left.size / (overIt ? 8 : 6))) && !(ending && project.isTemp(foot[0], foot[1] - 1, foot[2])))) {
      for (const [k, c] of team.tidy) if (c.id === id) team.tidy.delete(k);
      const f = footCell();
      const door = doorAt(), up = ending && project.tempCount() === left.size && !list.some(p => p[1] > f[1] - 3) && door && f[1] > door[1] + (project.isTemp(f[0], f[1] - 1, f[2]) ? 0 : 1);   // halfway down on its own steps it goes on down: the roof it came from is nearer, and from there it would begin all over
      if (project.isTemp(f[0], f[1] - 1, f[2]) || up) {
        set("tidying", "stepping off the helper blocks"); const off = build => route([{ p: null, i: 0 }], (_, g) => { const y = Math.ceil(g[1] - 0.01) - 1, x = Math.floor(g[0]), z = Math.floor(g[2]); return !project.isTemp(x, y, z) && !inSealed(g) && (!up || y < door[1] + 1); }, 1, build), way = await off(!!up || alone) || (ending && !up && !alone && !overIt ? await off(true) : null); if (way?.length) { await aside(way); return true; } }
      set("waiting", "the others take the last helper blocks away"); await offEdge(); await nap(1500); return true;
    }
    if (ending) for (const [k, c] of team.tidy) if (c.id === id) team.tidy.delete(k);
    for (const p of mine) { team.tidy.set(key(p), { id, until: now() + (ending ? 40000 : 15000) }); if (someoneOn(p)) { const u = [p[0], p[1] + 1, p[2]]; team.away.set(key(u), { t: u, until: now() + 6000 }); } }   // whoever stands on it steps off
    let dug = 0; for (const p of mine) if (canDigFrom(feet(), p, TAKE) && !crossing(p)) { if (await digOut(p)) dug++; } if (dug) return true;   // everything in reach that nobody is walking over
    for (const p of mine) if (canDigFrom(feet(), p, TAKE)) { if (await digOut(p)) return true; unreachable.set(key(p), now() + 5000); team.tidy.delete(key(p)); }
    const inReach = (i, f, p) => !!canDigFrom(f, p, TAKE - 0.3) || !!leanTo(f, p);
    // What it can simply walk to goes before anything it has to build a way to.
    if (ending) { await settle(); const way = await route(rest.map(p => ({ p, i: key(p) })), inReach, 1, false); if (way) { await aside(way); const p = rest.find(p => canDigFrom(feet(), p, TAKE)) || rest.find(p => leanTo(feet(), p)); if (p && (canDigFrom(feet(), p, TAKE) ? await digOut(p) : await leanDig(p))) return true; } }
    try { climb = ending && heap.get(key(mine[0]))?.length >= 6; try { await approach(mine.slice(0, 4).map(p => ({ p, i: key(p) })), inReach, 4); } finally { climb = false; } if (mine.some(p => canDigFrom(feet(), p, TAKE))) return true; const p = mine.find(p => leanTo(feet(), p)); if (!p || !await leanDig(p)) throw new Error("not in reach"); }
    catch (e) { for (const p of mine) team.tidy.delete(key(p)); if (e.cancelled || e.hold) throw e; for (const p of mine.slice(0, 4)) { const n = (unreachable.get("n" + key(p)) || 0) + 1; unreachable.set("n" + key(p), n); unreachable.set(key(p), now() + 4000 * n); if (n > 5 && !ending) { unreachable.set("n" + key(p), 0); unreachable.set(key(p), now() + 120000); } else if (n > 5) { if (!project.leave(...p)) { unreachable.set("n" + key(p), 0); continue; } log("warn", `left a helper block behind: ${e.message}`); team.leftover++; (team.left ||= []).push(p); } } }
    return true;
  }

  // ---- Fetching things
  function toolsWanted() {
    const out = [], has = re => items().some(i => re.test(i.name)), need = project.needs(), soil = need.some(n => n.phase === PHASE.soil) || project.bp.palette.some(w => w?.name === "farmland");
    if (!has(TOOLS.pickaxe)) out.push("pickaxe"); if (!has(TOOLS.shovel) && project.clear) out.push("shovel"); if (soil && !has(TOOLS.hoe) && project.frontier().some(i => project.phase(i) >= PHASE.fittings || project.bp.layers)) out.push("hoe");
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
  // How many stacks of materials it can come back with: not what its tools, food and a server's own things take up.
  function tripRoom() {
    const need = new Set(project.needs().map(n => n.item)), fixed = items().filter(i => !plain(i) || isTool(i) || bot.registry.foodsByName?.[i.name] || /^(crafting_table|furnace|coal|charcoal|stick)$/.test(i.name) || need.has(i.name) && !handmade?.isRaw?.(i.name)).length;
    return Math.max(4, Math.min(26, 36 - fixed - 5));
  }
  // Slabs to climb from floors of slabs with. A crew on its own fetches those together with the plan's own (board.js): a trip for a
  // few of them, which then went into the plan, was a trip for nothing, over and over.
  let slabsAt = 0;
  const slabsWanted = () => !!slabName && carried(slabName) < 6 && !settings().noHelpers && !(settings().alone && (now() < slabsAt || project.needs().some(n => n.item === slabName)));
  // What the bot in the loading room brings for that itself.
  // When that one finds nothing any more, everybody looks for it.
  const roomRests = () => [...team.loads?.values() || []].some(o => o.rest > now());
  const forRoom = () => { const m = new Map(); if (roomRests()) return m; project.loading.forEach((_, k) => { const z = project.loadingZone(k); if (project.usual.has(k) || piece === z) return; for (const n of project.needsOf(z)) m.set(n.item, (m.get(n.item) || 0) + n.count); }); return m; };
  const lacksAny = () => { const m = project.loading.length ? forRoom() : null; if (!m?.size) return project.needs().length > 0; for (const n of project.needs()) { const c = Math.min(n.count, m.get(n.item) || 0); if (c < n.count) return true; m.set(n.item, m.get(n.item) - c); } return false; };
  function shopping(room = settings().alone ? tripRoom() : 26) {
    const list = [], taken = new Map(), soon = new Set(); let left = room;   // soon: for walls and the like that come next. What closes a part or goes in last waits for the rest
    if (helperCount() < 64 && !settings().noHelpers) { const n = fillerFor(); if (n) { list.push({ item: n, count: HELP, filler: true }); left -= 2; } }
    if (slabsWanted()) { list.push({ item: slabName, count: settings().alone ? 64 : 24, filler: true }); left--; }
    const own = piece === null || overIt ? [] : project.needsOf(piece), rest = forRoom(); for (const n of own) rest.set(n.item, (rest.get(n.item) || 0) + n.count);   // its own piece of work first, so it can go on with that
    // The ladder and the rails of the loading room have no open spot from outside, and are laid all the same (shaft.js).
    const inRoom = new Set(project.loading.some((_, k) => !project.usual.has(k) && (piece === project.loadingZone(k) || roomRests())) ? project.loading.flatMap((_, k) => project.needsOf(project.loadingZone(k)).map(n => n.item)) : []);
    for (const n0 of [...own, ...project.needs(!!settings().alone)]) {
      if (left <= 0) break; let n = n0; if (!n.own && rest.get(n.item) > 0) { const c = Math.min(n.count, rest.get(n.item)); rest.set(n.item, rest.get(n.item) - c); if (c === n.count) continue; n = { ...n, count: n.count - c }; }
      if (settings().alone && !inRoom.has(n.item) && idle_().get(n.item) > now() && !(openNow().get(n.item) > 0)) continue;
      const used = taken.get(n.item) || 0, mine = Math.max(0, carried(n.item) - used), theirs = n.own ? 0 : Math.max(0, others(n.item, settings().alone) - Math.max(0, used - carried(n.item))); taken.set(n.item, used + n.count);
      let c = Math.max(0, n.count - mine - theirs); if (!c) continue;
      const stack = project.registry.itemsByName[n.item]?.stackSize || 64; c = Math.min(c, stack === 1 ? Math.min(3, left) : left * stack);
      const share = n.own ? c : Math.max(stack, Math.ceil(c / Math.max(1, team.size()))); c = Math.min(c, Math.ceil(share / stack) * stack);
      if (!(n.phase >= PHASE.tidy)) soon.add(n.item); const old = list.find(x => x.item === n.item && !x.filler); if (old) old.count += c; else list.push({ item: n.item, count: c }); left -= Math.ceil(c / stack);
    }
    // Nothing of it has an open spot: then it stays in the chest. Bots fetched 70 cobbled deepslate for closing a farm that wasn't ready
    // for it, waited and put it back, over and over.
    if (settings().alone && project.seen()) return list.filter(x => x.filler || inRoom.has(x.item) || fits_(x.item) || soon.has(x.item) && list.some(y => !y.filler && fits_(y.item)));
    return list;
  }
  // What bots that had nothing to do put back, as it has no open spot now: nobody takes it out again before there is one.
  const idle_ = () => team.idle ||= new Map(); let open_ = { at: -Infinity, m: new Map() }, asideAt = 0;
  const fits_ = n => project.cartsDue().some(c => c.name === n) || openNow().get(n) > 0;   // a minecart is no block of the plan
  function openNow() {
    if (now() - open_.at < 3000) return open_.m; const m = new Map(); for (const i of [...project.frontier(), ...project.further()]) for (const [n, c] of project.takes(i)) m.set(n, (m.get(n) || 0) + c); open_ = { at: now(), m }; return m;
  }
  // Before it only waits: what it can't lay goes into the crew's storage. Five waiting bots had 900 dirt and what a sixth
  // was looking for in their bags. list: it goes out for these, so what goes into them stays with it, and only
  // what helps the others now is worth the walk.
  async function putAside(list = null) {
    if (!settings().alone || !list && now() < asideAt || gap(bot.entity.position) > 24 || !store_()?.dropoffChest?.(bot)) return false; if (!list) asideAt = now() + 20000;
    const use = openNow(), mine = new Set([...wanted(), ...items().filter(i => LOG.test(i.name)).map(i => i.name)]), keep = new Map(), own = new Set((list || []).flatMap(x => [x.item, ...partsOf(x.item)]));
    for (const i of items()) if (plain(i) && mine.has(i.name) && i.name !== slabName && !own.has(i.name) && (!list || use.get(i.name) > 0) && !isTool(i) && !kit.isGear(i.name) && !bot.registry.foodsByName?.[i.name] && carried(i.name) >= 8) keep.set(i.name, isHelper(i.name) ? HELP : list ? 0 : Math.min(64, use.get(i.name) || 0));
    const gave = await share(keep); if (!gave.length) return false; for (const [n, c, lay] of gave) { board.brought(n, c, lay); if (!(use.get(n) > 0)) idle_().set(n, now() + 10 * 60000); } tellTeam(); log("info", `${list ? "goes out" : "has nothing to do with it now"}, so it put ${gave.slice(0, 6).map(([n, c]) => `${c} ${words(n)}`).join(", ")} into the crew's storage`); return true;
  }
  const store_ = () => settings().alone ? bot.torikStorage?.() || null : shared().storage;
  // A crew counts what lies in its Drop-Off chests too, and takes it from there when the other chests don't have enough (drops.js).
  const drops = () => settings().alone ? supplies.drops || null : null, inDrops = (st, n, opt) => drops()?.rows(st, n, opt) || [], lies = (st, n, opt = { plain: true }) => drops() && st?.stock ? drops().stock(st, n, opt) : st?.stock?.(n, opt) || 0;
  async function takeOut(q) {
    const C = lib("trade").chests; drops()?.forget(); let r = await C.takeFromNetwork(bot, q); drops()?.forget(); const more = q.need - (r?.got || 0), l = more > 0 ? [...new Map(inDrops(q.api, q.item, { plain: !q.pick }).map(x => [x.chest.id, x.chest])).values()] : []; if (!l.length) return r;
    const d = await C.takeFromNetwork(bot, { ...q, need: more, chests: l }); drops()?.forget(); return { got: (r?.got || 0) + (d?.got || 0), problems: [...r?.problems || [], ...d?.problems || []] };
  }
  let dryUntil = 0;   // its own storage had nothing after all
  // No trip with a full bag: it can't bring anything, and one went out and came straight back for half an hour.
  // At the build it gets rid of what can't be laid right now: into the crew's storage, junk away, or to somebody who can lay it.
  // Only when no chest stands and nothing moves for five minutes, building material goes after all, from the biggest heap.
  let fullSince = 0, unloadAt = 0, outFullAt = 0;
  const packed = () => !!settings().alone && slots() < 4;
  async function unload() {
    if (!packed() || now() < unloadAt || gap(bot.entity.position) > 24 || !store_()?.dropoffChest?.(bot)) return false;
    const use = new Map(); for (const i of project.frontier()) if (!project.claimed(i, id)) for (const [n, c] of project.takes(i)) use.set(n, (use.get(n) || 0) + c);
    const keep = new Map(); for (const i of items()) if (plain(i) && !isTool(i) && !kit.isGear(i.name) && !bot.registry.foodsByName?.[i.name] && !/^(crafting_table|water_bucket)$/.test(i.name)) keep.set(i.name, isHelper(i.name) ? HELP : Math.min(128, use.get(i.name) || 0));
    const gave = await share(keep); if (!gave.length) { unloadAt = now() + 30000; return false; }
    for (const [n, c, lay] of gave) board.brought(n, c, lay); tellTeam(); log("info", `had a full bag, so it put ${gave.slice(0, 6).map(([n, c]) => `${c} ${words(n)}`).join(", ")} into the crew's storage`); return true;
  }
  function makesFrom() {
    if (!handmade) return false; const had = carriedAll();
    return project.needs().some(x => !rawItem(x.item) && (() => { try { return handmade.raw(project.registry, [{ item: x.item, count: Math.min(x.count, 16) }], had).every(r => /^(char)?coal$/.test(r.item)); } catch { return false; } })());
  }
  async function emptied() {
    if (!packed()) { fullSince = 0; return false; }
    if (gap(bot.entity.position) > 24 && canReturn()) { set("going there", "home with a full bag"); await getThere(); return true; }
    if (await unload() || await tossJunk() && !packed()) return true;
    // Two things are worth a trip all the same: a pickaxe, and what it can make out there from what fills its bag, such as glass from sand.
    if (mayLeave() && now() >= shopAfter && (toolsWanted().includes("pickaxe") || now() > outFullAt && makesFrom() && (outFullAt = now() + 5 * 60000))) { fullSince = 0; return false; }
    fullSince ||= now(); if (now() - fullSince > 5 * 60000 * napScale && (!store_()?.dropoffChest?.(bot) || noDrop + 60000 > now())) {
      const n = new Map(), l = []; for (const i of items()) if (plain(i) && !isTool(i) && !kit.isGear(i.name) && !bot.registry.foodsByName?.[i.name]) n.set(i.name, [...n.get(i.name) || [], i]);
      while (l.length < 6) { const [, big] = [...n].sort((a, b) => b[1].length - a[1].length)[0] || []; if (!big || big.length < 3) break; l.push(big.pop()); }
      const gone = []; if (l.length && await bag.empty(bot, l, { check, plain, gone }) > 0) { fullSince = 0; log("info", `had a full bag for five minutes and no chest that opens, so ${gone.length} stacks went: ${gone.map(g => `${g.count} ${words(g.name)}`).join(", ")}`); return true; }
    }
    if (await meanwhile()) return true; set("waiting", "has a full bag and nothing in it can be laid yet"); await holdSafely(); await nap(4000); return true;
  }
  async function fetch() {
    const st = store_(); tellTeam(); if (await emptied() || await spareGear()) return;
    if (settings().alone) {   // out of its own base's storage first, once that stands
      const l = shopping(), some = st && now() >= dryUntil && (l.some(x => supplies.stock(x.item) > 0) || toolsWanted().some(t => BEST.some(m => lies(st, `${m}_${t}`, { plain: false }) > 0)));
      if (!some && await lend()) return;
      if (!some && lacks().length && !(resting && now() < kitAfter) && mayLeave()) { if (!await gearUp(true)) { set("waiting", "makes its own gear first, and tries that again in a moment"); await nap(2000); } return; }
      if (!some) { const l = plans(), c = claimsOf(l); if (c.size && now() >= shopAfter) (team.making ||= new Map()).set(id, c);   // told before it asks around and looks at the shop: four bots went for the same meanwhile
        if (await fromStock(l) || await fromBags(l)) return; return onItsOwn(l, toolsWanted()); }
    }
    const list = shopping(), tools = toolsWanted();
    if (!st?.sources) { set("waiting", "Needs a storage network or chests on the Your chests page to take materials from", "alert"); await nap(20000); return; }
    const there = list.filter(x => supplies.stock(x.item) > 0), bestTool = t => BEST.map(m => `${m}_${t}`).find(n => lies(st, n, { plain: false }) > 0), tl = tools.map(bestTool).filter(Boolean);
    if (!there.length && !tl.length) { await waitForSupplies(list); return; }
    if (now() < shopAfter || (home?.has() && !travel.byStorage(bot) && !storageClose() && !travel.depots(id).length && !(hikeMax() > 0 && storageWalk()))) { await waitForSupplies(list); return; }
    if (!leave()) return stay();
    state.trips++; set("fetching", `going for ${there.slice(0, 3).map(x => `${x.count} ${words(x.item)}`).join(", ") || tl.map(words).join(", ")}${there.length > 3 ? ` and ${there.length - 3} more` : ""}`);
    const T = lib("trade").chests; let got = 0;
    await goHome(st, there[0]?.item || tl[0]);
    await st.refresh?.(bot, { goals, walk: baseWalk, say: () => {}, check });
    // Rock dug out and other things this build has no use for go to storage on the way.
    const own_help = settings().alone ? new Set(helpers().map(i => i.name)) : null, useful = wanted(), later = new Set((toMake || []).flatMap(x => partsOf(x.item))), extra = i => plain(i) && !isTool(i) && !own_help?.has(i.name) && !later.has(i.name) && (!useful.has(i.name) || FILLER.includes(i.name) && !project.needs().some(n => n.item === i.name) && carried(i.name) > 192) && !shared().autoeat?.isFood?.(i) && !i.name.startsWith("cooked_") && !/bread|golden_carrot|apple|steak|totem|_(helmet|chestplate|leggings|boots|sword)$|elytra|shield|firework/.test(i.name);
    if (settings().alone) { await putAway(extra); if (helperCount() > HELP + 64) await share(new Map([...own_help].map(n => [n, HELP]))); } else if (items().some(extra) && shared().homeDump?.run) { set("fetching", "putting dug out blocks away"); try { await shared().homeDump.run(id, bot, "building", { dump: extra, travel: false }); } catch (e) { check(); log("warn", `couldn't put things away: ${e.message}`); } }
    for (const x of [...tl.map(n => ({ item: n, count: 1, tool: true })), ...shopping().filter(x => supplies.stock(x.item) > 0)]) {
      check(); if (slots() <= 2) break;
      const need = Math.min(x.count, Math.max(1, supplies.stock(x.item, x.tool)));
      if (!x.tool && st.unpack && st.sources(x.item, { plain: true }).reduce((n, r) => n + r.count, 0) + inDrops(st, x.item).reduce((n, r) => n + r.count, 0) < need) { set("fetching", `waiting for ${words(x.item)} to be unpacked`); try { const u = st.unpack(x.item, need, { requester: "building" }); if (u?.task) await Promise.race([u.wait(), nap(120000)]); } catch {} check(); }
      set("fetching", `taking ${need} ${words(x.item)} from storage`);
      const over = board.taking(x.item, need); let r; try { r = await takeOut({ api: st, item: x.item, need, pick: x.tool ? () => true : null, exact: true, goals, walk: baseWalk, check, by: "building", keepFree: 2, say: () => {} }); } finally { over(); tellTeam(); }
      got += r.got || 0; board.took(x.item, r.got || 0); tellTeam(); if (!r.got) { supplies.miss(x.item); log("warn", `no ${x.item} from storage: ${(r.problems || []).join("; ") || "none loose"}`); }
    }
    if (settings().alone) { if (!got) dryUntil = now() + 120000; else spareAt = now() + 10 * 60000; empty.clear(); tpTries = 0; return; }   // spareAt: not straight back in with it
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
    if (await meanwhile()) return; idle = now(); set("waiting", `waiting for materials: ${r.text}`, "info"); await holdSafely(); await nap(8000);
  }
  let deaths = 0; const onDeath = () => { deaths++; team.track?.died(id); };
  // A crew on its own: out for raw materials, crafted there, and back (alone.js).
  let asksFood = false;   // Auto eat asked for food and it hasn't eaten since
  const own_ = createAlone({ sold: n => sold_(n), starts: () => { if (!tended()) return []; const m = new Map(); for (const x of project.needs()) if (starts.isStart(x.item)) m.set(x.item, (m.get(x.item) || 0) + x.count); return startsOnly([...m].map(([item, count]) => ({ item, count }))); }, cooksAtBase: () => !!shared().autoeat?.cook && places().furnaces.length > 0, bot, id, settings, team, travel, lib, goals, shared, handmade, box, carried, needs: () => new Set(project.needs().map(n => n.item)), crewFood: () => crewFood(), canReturn, log, pace: rates, scale: napScale, deaths: () => deaths, plain, wantsFood: () => asksFood, needCount: item => stillTakes(item), io: () => ({ check, ...tripIo() }) });
  // What must not be sold: all that is still to be placed, whatever it is made of, and helper blocks.
  let wants = { at: 0, set: null };
  function needed(n) {
    if (!wants.set || now() - wants.at > 60000) { const set = wanted(), l = project.needs().map(x => ({ item: x.item, count: x.count })); if (handmade && l.length) try { const p = handmade.plan(project.registry, l, new Map()); for (const k of [...p.raw.keys(), ...p.cannot.keys(), ...handmade.parts?.(project.registry, p.cannot.keys()) || []]) set.add(k); for (const s of p.steps) { set.add(s.item); if (s.from) set.add(s.from); for (const k of s.recipe?.uses?.keys() || []) set.add(k); } } catch {} wants = { at: now(), set }; }
    return wants.set.has(n) || kit.isGear(n) || /_log$/.test(n) || Object.values(TOOLS).some(r => r.test(n));
  }
  // How many of an item the whole build still lacks that no other bot has with it. Helper blocks: everybody needs its own.
  const stillOpen = item => { let n = 0, listed = false; for (const x of project.needs()) if (x.item === item) { n += x.count; listed = true; } if (!listed) return Infinity; for (const [b, m] of team.carrying) if (b !== id) n -= m.get(item) || 0; return Math.max(0, n); };
  const shop_ = createBuyer({ bot, id, settings, team, open: stillOpen, tellTeam, bought: (n, whole) => { bought.add(n); wasBought(n, whole); }, purpose: `building:${project.id}`, shared, handmade, buying: (n, c) => { if (c && settings().alone && starts.isStart(n)) onStart?.(n, c, priceNow(n)); }, own: { ...own_, possible: n => !starts.isStart(n) && own_.possible(n) }, gets: own_.possible, carried, plain, keeps: needed, notForMoney: n => n === "diamond" && lacks().length > 0, pace: rates || { one: () => 5, trip: () => 180, buying: () => 2, note() {} }, log, io: () => ({ check, ...tripIo() }) });
  // For the page's list of what had to be bought, and why.
  function wasBought(n, whole = null) {
    try { const start = settings().alone && starts.isStart(n), can = own_.possible(n); team.unmet?.bought(n, { for: whole, must: !can, why: start ? "to plant the crop farm, which you allowed" : can ? team.shopNotes?.get(n)?.why : own_.whyNot(n)?.why }); } catch {}
  }
  // The shop first. true: it bought something or got moved, so look again what is missing. Else what to gather and sell first, or null.
  async function askShop(list) {
    // Nor what lies in the crew's own storage, also when it just couldn't get at it, and no helper blocks while that has some or before it is almost out of them.
    const st = settings().alone ? store_() : null, there = n => { try { return st ? lies(st, n) : 0; } catch { return 0; } }, help = helperCount() < 16 && fillerNames().reduce((n, x) => n + there(x), 0) < HELP;
    list = list.filter(x => !(settings().shopOnly && own_.possible(x.item)) && (!x.filler || !isHelper(x.item) || help)).map(x => ({ ...x, count: Math.min(x.count - there(x.item), mayBuy(x.item), settings().alone && starts.isStart(x.item) ? starts.START : Infinity) })).filter(x => x.count > 0); if (!shop_.on() || !list.length) return null; await holdSafely(); set("shopping", "looking at what the shop has"); const r = await shop_.before(list, { mayGo: canReturn() && mayLeave() }); tellTeam();
    if (r?.away) { team.sites.delete(id); log("info", "the shop command took it away from the build, so it isn't used any more"); } if (r?.got || r?.away) { empty.clear(); tpTries = 0; return true; } return r?.earn ? io => shop_.earn(r.earn, list, io) : null;
  }
  let mateAfter = 0, mateTries = 0, carriedAt = 0, darkSince = 0; const bornAt = now(), SETTLE = 40000;   // so long after the start the others are still coming in, and nobody knows yet what they carry
  let hungry = false, foodAfter = 0;   // hungry: Auto eat has nothing left to eat: time to hunt
  // Food points the crew's storage is short of, at 40 for each bot. Without a storage every bot brings its own only.
  const EDIBLE = n => !/rotten|spider_eye|poison|puffer|suspicious|chorus|golden|stew|soup|ominous|potion|honey/.test(n), foods = () => Object.values(bot.registry.foodsByName || {}).filter(f => f.foodPoints > 0 && EDIBLE(f.name));
  const crewFood = () => { if (!settings().alone || !store_()?.dropoffChest?.(bot)) return 0; const has = foods().reduce((n, f) => n + supplies.stock(f.name) * f.foodPoints, 0); return Math.max(0, Math.min(160, team.size() * 40 - has)); };
  // What it leaves of its food for itself when it puts the rest away: the best first, for about five full bars.
  function foodToKeep() { let left = 120; const m = new Map(), plants = bot.torikPlants?.(); for (const f of foods().filter(f => carried(f.name) && !plants?.has(f.name) && !project.needs().some(x => x.item === f.name)).sort((a, b) => b.foodPoints - a.foodPoints)) { const n = Math.min(carried(f.name), Math.ceil(Math.max(0, left) / f.foodPoints)); left -= n * f.foodPoints; if (n < carried(f.name)) m.set(f.name, n); } return m; }
  // Of what nobody can find a part of, only as many as the parts it carries are enough for. One bot with four quartz in its bag
  // went out for 32 observers.
  const enoughFor = list => list.map(x => { const n = own_.possible(x.item) || shop_.on() && shop_.sells(x.item) ? 0 : own_.makeable(x.item, x.count); return n && n < x.count ? { ...x, count: n } : x; });
  // The parts nobody can find lie in the crew's storage and only the rest is missing: it takes those along, and gets the rest.
  async function rareParts(list) {
    if (!settings().alone || !store_() || gap(bot.entity.position) > 24) return;
    for (const x of list) {
      if (x.filler || rawItem(x.item) || own_.possible(x.item) || own_.makeable(x.item, 1)) continue; const n = canMake(x.item, x.count); if (!n) continue;
      const has = carriedAll(), used = handmade.plan(project.registry, [{ item: x.item, count: n }], partsHere(x.item), { bench: false }).used;
      for (const [k, all] of used) { const c = own_.possible(k) ? 0 : Math.min(all - (has.get(k) || 0), supplies.stock(k)); if (c > 0) { set("fetching", `taking ${c} ${words(k)} from storage`); await takeSome(k, c); } }
    }
  }
  const tooHard = () => team.hard ||= new Map();   // item -> when to try again: nobody of the crew could get it
  // What this base's own field gives (Farming) is neither bought nor looked for: it comes with the next harvest. Unless so
  // little of it stands there that this would take many harvests (starts.js).
  const grown = () => { if (!settings().alone) return []; try { return (shared().farming?.grows?.(project.id) || []).filter(n => !(starts.isStart(n) && tended() && (starts.few(planted(n), project.plantsIn(n)) || noHarvest(n)))); } catch { return []; } };
  async function onItsOwn(list, tools, food = false) {
    let earn = null;
    const own = food ? [] : grown(); list = list.filter(x => !own.includes(x.item));
    if (own.length && !list.length && !tools.length) { const l = shopping().filter(x => own.includes(x.item)); if (l.length) { state.missing = l.map(x => x.item); if (await meanwhile()) return; set("waiting", `the crop farm here grows the ${[...new Set(l.map(x => words(x.item)))].join(" and ")} it still plants`); await holdSafely(); await nap(5000); return; } }
    if (handmade && !food && shop_.on() && (list.length || tools.length)) {
      earn = await askShop(list); if (earn === true) return; list = list.filter(x => own_.possible(x.item) || shop_.open(x) > 0);   // another bot has it already, or is buying it
      list = list.map(x => { const n = own_.possible(x.item) ? x.count : own_.makeable(x.item, x.count); return n ? { ...x, count: n } : x; });   // with parts from the shop it can make more
    }
    if (handmade && !food && !earn) await rareParts(list);
    if (handmade && !food) {
      if (!earn) list = enoughFor(list);
      const cant = list.filter(x => !own_.possible(x.item) && !own_.makeable(x.item, x.count) && !(earn && shop_.sells(x.item))), dear = list.filter(x => !cant.includes(x) && !own_.possible(x.item) && !own_.makeable(x.item, x.count)); list = list.filter(x => !dear.includes(x)); const later = list.filter(x => tooHard().get(x.item) > now()); list = list.filter(x => !cant.includes(x) && !later.includes(x)); state.missing = [...cant, ...later].map(x => x.item); state.cannot = cant.map(x => x.item);
      if (!list.length && !earn && !tools.includes("pickaxe") && (cant.length || later.length)) { team.making?.delete(id); if (await putAside() || await meanwhile()) return; set("waiting", cant.length ? `only you can bring ${cant.slice(0, 5).map(x => `${x.count} ${words(x.item)}`).join(", ")}` : `it couldn't get ${later.slice(0, 5).map(x => words(x.item)).join(", ")}, and tries again later`, "alert"); await holdSafely(); await nap(15000); return; }
    }
    if (!food && !earn && !list.length && !tools.length) { if (await putAside() || await meanwhile()) return; set("waiting", "the others get what is missing"); await nap(5000); return; }
    if (!food && now() < shopAfter) { if (await meanwhile()) return; set("waiting", "a while before it tries again to get materials"); await holdSafely(); await nap(5000); return; }
    // For potatoes and carrots a trip is the same work whether it brings ten or a stack: when it goes at all, it brings what the field has room for.
    if (!food) list = list.map(x => starts.isStart(x.item) ? { ...x, count: Math.max(x.count, Math.min(starts.START, stillOpen(x.item) - supplies.stock(x.item))) } : x);
    // What can be finished at the base isn't made out there only because something else on the list can't: that is another trip.
    if (!food && !earn && handmade && !worksAtHome(list)) { const l = list.filter(x => worksAtHome([x])); if (l.length) list = list.filter(x => x.filler || rawItem(x.item) || l.includes(x)); if (l.length && !worksAtHome(list)) list = l; }
    if (!food) await putAside(list);
    if (!leave()) { team.making?.delete(id); return stay(); }
    pauses(food ? "hungry" : "missing"); begins(food ? "food" : earn && !list.length ? "trip:sell" : `trip:${list[0]?.item || "tools"}`, food ? "getting something to eat" : earn && !list.length ? "getting something to sell" : `getting ${list.slice(0, 3).map(x => words(x.item)).join(", ") || "tools"}`);
    state.trips++; set("gathering", food ? "looking for something to eat" : earn && !list.length ? "getting something to sell, for what the shop has" : `getting ${list.slice(0, 3).map(x => `${x.count} ${words(x.item)}`).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""} by itself`, "info");
    const home_ = !food && worksAtHome(list); bound = new Set(list.map(x => x.item)); if (!food) tripWood = bag.woodOut(items().filter(plain), { before: tripWood, asked: woodFor(list) }); if (list.some(x => x.filler && x.item === slabName)) slabsAt = now() + 10 * 60000;
    try { const r = await own_.trip(list, tools.filter(t => t !== "pickaxe"), { earn, home: home_ }); if (home_) making_(list.filter(x => !rawItem(x.item))); tellTeam(); ends(r.problems.length && !r.made ? "missing" : "done"); shopAfter = r.problems.length && !r.made ? now() + 60000 : 0; state.missing = r.short.map(x => x.item); for (const x of r.short) if (!r.made && !x.untried && carried(x.item) === 0) { const again = now() + (!starts.isStart(x.item) ? 20 * 60000 : sold_(x.item) ? starts.AGAIN_MS : starts.SOON_MS); tooHard().set(x.item, again); team.unmet?.tried(x.item, false, { why: r.problems.at(-1), retry: again, left: x.count }); } for (const x of list) if (carried(x.item) > 0) team.unmet?.tried(x.item, true); }
    catch (e) { ends(e.starving ? "hungry" : e.gone ? "died" : "called"); check(); shopAfter = now() + (e.starving ? 0 : e.gone ? 15000 : 60000); tellTeam(); if (e.gone) log("info", `trip over: ${e.message}`); throw e; }
    empty.clear(); tpTries = 0; if (!food) haul = new Set(list.map(x => x.item));   // helper blocks among them stay with it: see deliver()
  }
  // ---- One goes for everybody (board.js)
  const paces = new Map(), pace_ = n => { try { const l = handmade?.raw(project.registry, [{ item: n, count: 16 }], new Map()) || []; return l.reduce((t, r) => t + r.count * ((rates?.work || rates?.one)?.(r.item) || 5), 0) / 16; } catch { return 5; } };
  const board = createBoard({ project, team, stock: n => supplies.stock(n), pace: n => { const p = paces.get(n); if (p?.until > now()) return p.s; const s = pace_(n); paces.set(n, { s, until: now() + 10 * 60000 }); return s; } });
  let haul = null, aheadAt = 0, onPiece = 0, wasOut = false, spareAt = 0;
  // Its next trip: what the build needs and nobody has, and helper blocks and slabs for itself.
  function plans() {
    let own = shopping(14).filter(x => x.filler); const home = grown(), can = n => !home.includes(n) && !ovenLater(n) && (!(tooHard().get(n) > now()) || starts.isStart(n) && sold_(n)); const rest = startsOnly(board.next(id, { waits: standstill(), holds: n => !!project.holds?.(n), bought: n => shop_.on() && !own_.possible(n) && shop_.sells(n) !== false, room: Math.min(14, tripRoom()) - 3 * own.length, can: n => can(n) && (own_.possible(n) || canMake(n) > 0 || shop_.on() && shop_.sells(n) !== false), stack: n => project.registry.itemsByName[n]?.stackSize || 64 }));
    if (!rest.length && helperCount() >= 16) own = own.filter(x => !isHelper(x.item)); return own.concat(enoughFor(rest));   // nobody goes out only to top up its helper blocks
  }
  // Of potatoes and carrots only as many as it takes for the field to fill itself (starts.js), if there is somebody to harvest them (Farming).
  const tended = () => { try { return !!settings().alone && !!shared().farming?.tends?.(); } catch { return false; } };
  const planted = n => { let c = project.plantsOf(n) + supplies.stock(n) + board.coming(n); for (const m of team.carrying.values()) c += m.get(n) || 0; const out = [...team.making || []].filter(([b, m]) => b !== id && m.get(n)); if (starts.isStart(n) && starts.goal(project.plantsIn(n)) > 64 && out.length < starts.SEEKERS && !sold_(n)) return c; for (const [, m] of out) c += m.get(n); return c; };   // or stored, carried and on the way
  // One farm of 720 plants stood and its harvest was to fill two more, but for hours none came.
  const noHarvest = n => { let c = project.plantsOf(n) + supplies.stock(n); for (const m of team.carrying.values()) c += m.get(n) || 0; return starts.still(team.grew ||= new Map(), n, c, now()); };
  const startsOnly = l => !tended() ? l : starts.trim(l, planted, project.plantsIn, noHarvest);
  // How many of an item may come from the shop: of those, over the whole build, only what fills the field with one harvest.
  const mayBuy = n => !settings().alone || !starts.isStart(n) ? Infinity : settings().shopStart && !settings().shopOnly ? starts.mayBuy({ total: project.plantsIn(n), bought: settings().startBought?.[n], low: settings().startPrice?.[n], price: priceNow(n) }) : 0;
  const sold_ = n => shop_.on() && mayBuy(n) > 0;
  const priceNow = n => { try { return shared().shop?.price?.(n)?.buyEach || null; } catch { return null; } };
  // What the work at the base stands still for: open spots there, and neither the storage nor anybody at the build has the blocks.
  let still = { at: 0, is: () => false };
  function standstill() {
    if (now() - still.at < 5000) return still.is;
    const open = new Map(); for (const i of project.frontier()) for (const [n, c] of project.takes(i)) open.set(n, (open.get(n) || 0) + c);
    for (const [n, c] of open) { let has = supplies.stock(n); for (const [b, m] of team.carrying) if (team.sites.has(b)) has += m.get(n) || 0; if (c - has < (project.holds?.(n) ? 1 : 16)) open.delete(n); } still = { at: now(), is: n => open.has(n) }; return still.is;
  }
  // How many logs go into one of these: chests, doors, beds and signs are wood too. The plan names none of it, and a bot sent for
  // logs threw all but two stacks away again.
  const logsIn = n => { const m = team.logsIn ||= new Map(); if (!m.has(n)) m.set(n, handmade?.plan ? bag.logsIn(project.registry, n, handmade.plan) : 0); return m.get(n); };
  let wood = { at: -Infinity, n: 0 };
  function woodToCome() {   // logs the plan still takes, whatever their kind, beyond what lies in the crew's storage
    if (now() - wood.at < 20000) return wood.n; let n = 0; if (handmade?.plan) for (const x of project.needs()) if (!LOG.test(x.item)) n += x.count * logsIn(x.item);
    if (n) for (const k of new Set(items().filter(i => LOG.test(i.name)).map(i => i.name).concat("oak_log"))) try { n -= supplies.stock(k) || 0; } catch {} return (wood = { at: now(), n: Math.max(0, Math.ceil(n)) }).n;
  }
  const stillTakes = n => { const own = project.needs().reduce((t, x) => t + (x.item === n ? x.count : 0), 0); if (!LOG.test(n) || !settings().alone) return own;
    return Math.max(own, bag.woodKept(n, items(), { build: woodToCome(), trip: tripWood })); };
  // The logs it was sent out for, until it is home (bag.js).
  let tripWood = 0; const woodFor = l => Math.min(640, Math.ceil(l.reduce((n, x) => n + x.count * (LOG.test(x.item) ? 1 : logsIn(x.item)), 0)));
  // Blocks in its bag that the next steps take and the crew's storage doesn't have. With LOAD of them it goes home first, before
  // its own gear or a hunt: a bot was out for those with 426 blocks the whole crew waited for.
  const LOAD = 128, SOON = 3000; let homeLater = 0;
  function soonUsed() {
    const need = new Map(); let n = 0, load = 0; for (const x of project.steps()) { need.set(x.item, (need.get(x.item) || 0) + x.count); if ((n += x.count) >= SOON) break; }
    for (const [item, c] of need) load += Math.min(carried(item), Math.max(0, c - supplies.stock(item)));
    // Wood that becomes chests and doors is for the build too: a bot went off for something else with 389 logs in its bag.
    const logs = items().reduce((n, i) => n + (LOG.test(i.name) && plain(i) && !need.has(i.name) ? i.count : 0), 0); return load + Math.min(logs, logs ? Math.max(woodToCome(), tripWood) : 0);   // also when enough came in meanwhile: what it was sent out for goes home, and it doesn't start on something else with it
  }
  async function bringHome() {
    if (!settings().alone || project.finished() || now() < homeLater || own_.starving(false) || soonUsed() < LOAD && !(slots() < 4 && gap(bot.entity.position) > 24 && bag.planned(bot, items().filter(plain), stillTakes).size > 8)) return false;
    if (gap(bot.entity.position) <= 24) return deliver();
    set("going there", "brings home what the others wait for"); if (await getThere()) return true;
    homeLater = now() + 5 * 60000; return false;
  }
  // How many of the blocks it has with it have an open spot in what gets built now.
  function layable() {
    const left = new Map(); let n = 0; for (const i of project.frontier()) { if (project.claimed(i, id) || project.resting(i)) continue; const w = project.want(i); if (w.name === "air") continue;
      const [[item] = []] = itemsOf(w, project.registry); if (!left.has(item)) left.set(item, carried(item)); const c = left.get(item); if (c > 0) { left.set(item, c - 1); n++; } } return n;
  }
  // Before things run out one bot goes ahead, while the others build on. Only with a storage of the crew's own, or
  // everything it brings would stay with that one bot.
  async function ahead() {
    if (!settings().alone || !store_() || !handmade || now() < aheadAt || now() < shopAfter || overIt) return false; aheadAt = now() + 5000;
    // Not out of the middle of its piece of work, nor with a load it can lay here: that comes first. But the others don't wait for it forever.
    const most = layable(); if (most >= 32 || piece !== null && project.frontier().some(i => project.zone(i) === piece && canDo(i) && !project.claimed(i, id) && !project.resting(i))) { onPiece ||= now(); if (now() - onPiece < (most >= 32 ? 10 : 5) * 60000) return false; } onPiece = 0;
    if (slots() < 10 || !mayLeave() || lacks().length && !(now() < kitAfter)) return false; const l = plans().filter(x => !x.filler); if (!l.length) return false;
    const need = new Set(project.needs().map(n => n.item)); if (!board.turn(id, items().reduce((n, i) => n + (need.has(i.name) ? i.count : 0), 0), team.size())) return false;
    if (await fromStock(l) || await fromBags(l)) return true;
    log("info", `goes for ${l.map(x => `${x.count} ${words(x.item)}`).join(", ")}, for the whole crew`); await onItsOwn(l, toolsWanted()); return true;
  }
  // Once furnaces and a table stand at the base, raw things are brought home and made into something there.
  // ovenAt: another bot has every furnace. It keeps what it brought, still counts as the one who makes it, and tries again then. Before,
  // it went out once more, to do it there with a table and a furnace of its own.
  let ovenAt = 0; const ovenLater = n => now() < ovenAt + 5000 && !!toMake?.some(x => x.item === n);
  let toMake = null; const claimsOf = l => new Map(l.filter(x => !x.filler).map(x => [x.item, x.count])), making_ = l => { toMake = l.length ? l : null; if (toMake) (team.making ||= new Map()).set(id, claimsOf(l)); };   // told at once, or the next bot leaves for the same
  const places = () => ({ tables: project.stations("crafting_table"), furnaces: project.stations("furnace"), walk: (x, y, z) => baseWalk(new goals.GoalNear(x, y, z, 2), "the furnaces", 30000) });
  const carriedAll = () => { const m = new Map(); for (const i of items()) if (plain(i)) m.set(i.name, (m.get(i.name) || 0) + i.count); return m; };
  const outOf_ = (item, count, have, opt) => { if (handmade.outOf) return handmade.outOf(project.registry, item, count, have, opt); return handmade.raw(project.registry, [{ item, count }], have, { home: true }).length ? null : { count, used: new Map() }; };
  const openHere = () => board.open(id, b => !team.sites.has(b));
  // Everything that can go into it on some way, and what a furnace burns.
  const partsOf = item => { const m = team.partsOf ||= new Map(); if (!m.has(item)) { const s = new Set(["coal", "charcoal"]), go = (n, deep) => { for (const w of handmade.ways?.(project.registry, n) || []) for (const k of w) if (!s.has(k)) { s.add(k); if (deep < 5 && !rawItem(k)) go(k, deep + 1); } }; go(item, 1); m.set(item, [...s]); } return m.get(item); };
  // Is there enough in its bag and in the crew's storage to make something the build lacks? Then nobody has to go out for that.
  async function fromStock(list) {
    const st = store_(); if (gap(bot.entity.position) > 24) return false; const l = [...list];
    // A bot that is out for wood for all chests doesn't keep the others from making some of what lies here.
    if (st && project.seen()) for (const x of openHere()) if (!x.fresh && !l.some(y => y.item === x.item)) l.push(x);
    for (const x of l) {
      if (rawItem(x.item) || ovenLater(x.item) || !worksAtHome([x])) continue; const has = carriedAll(), all = new Map(has); if (st) for (const i of partsOf(x.item)) { const c = supplies.stock(i); if (c > 0) all.set(i, (all.get(i) || 0) + c); }
      const way = outOf_(x.item, x.count, all, { room: Math.max(1, slots() - 2), held: has }); if (!way) continue; const n = way.count, need = [...way.used].map(([item, c]) => ({ item, count: c - (has.get(item) || 0) })).filter(r => r.count > 0);
      if (need.length) { (team.making ||= new Map()).set(id, new Map([[x.item, n]])); for (const r of need) { set("fetching", `taking ${r.count} ${words(r.item)} from storage`); if (!await takeSome(r.item, r.count)) break; } }
      tellTeam(); toMake = [{ ...x, count: n }, ...(toMake || []).filter(y => ovenLater(y.item))]; ovenAt = 0; haul = new Set(x.filler ? [] : [x.item]); return makeAtHome();
    }
    return false;
  }
  // Nothing to lay itself, while another bot at the build has stacks of what is open here: it gets some of that, and both lay it.
  async function lend() {
    if (store_()?.dropoffChest?.(bot) || gap(bot.entity.position) > 24 || team.size() < 2 || slots() < 3) return false; const open = new Map();
    for (const i of project.frontier()) if (!project.claimed(i, id) && !project.resting(i)) for (const [n, c] of project.takes(i)) open.set(n, (open.get(n) || 0) + c);
    const best = [...open].filter(([n, c]) => c >= 32 && !isHelper(n) && carried(n) < 8 && hands.hasItem(n, 128) && !(askedFor.get(n) > now())).sort((a, b) => b[1] - a[1])[0]; if (!best) return false;
    askedFor.set(best[0], now() + 60000); return hands.ask({ item: best[0], count: Math.min(128, Math.ceil(best[1] / 2)) });
  }
  // Before it goes out for something: do others at the build have just that in their bags, more than they need right now? They
  // put it into the storage then, and it takes it from there. Asked for a thing once in a few minutes.
  // Of helper blocks everybody needs its own: a bot that gave them away bought new ones, and the next bot asked again.
  const askedFor = new Map(), tooMany = n => isHelper(n) ? HELP + 64 : 32;
  async function fromBags(list) {
    if (gap(bot.entity.position) > 24 || team.size() < 2) return false;
    if (!store_()?.dropoffChest?.(bot)) { for (const x of list) if (hands.hasItem(x.item, 128) && !(askedFor.get(x.item) > now())) { askedFor.set(x.item, now() + 60000); if (await hands.ask({ item: x.item, count: Math.min(x.count, 256) })) return true; } return false; }
    let need = []; try { need = handmade.raw(project.registry, list.map(({ item, count }) => ({ item, count })), carriedAll(), { home: true }).filter(r => !r.cannot && !(askedFor.get(r.item) > now())); } catch { return false; }
    need = need.filter(r => { let n = 0; for (const b of team.sites.keys()) if (b !== id) { const c = team.carrying.get(b)?.get(r.item) || 0; if (c >= tooMany(r.item)) n += c; } return n >= Math.min(r.count, 64); }); if (!need.length) return false;
    for (const r of need) { (team.asks ||= new Map()).set(r.item, now() + 30000); askedFor.set(r.item, now() + 4 * 60000); } const had = need.map(r => supplies.stock(r.item));
    set("waiting", `for ${need.map(r => words(r.item)).join(", ")} another bot has in its bag`); await holdSafely(); for (const end = now() + 30000; now() < end && !need.some((r, k) => supplies.stock(r.item) > had[k]);) { await nap(500); check(); }
    return need.some((r, k) => supplies.stock(r.item) > had[k]);
  }
  // One furnace for every eight pieces (handmade.js). Two bots with a handful of glass had all sixteen, and the third got none for the one comparator a
  // whole farm waited for.
  const ovensFor = (item, n, used) => { try { return Math.max(1, Math.min(8, ...[Math.max(...handmade.plan(project.registry, [{ item, count: n }], new Map(used), { bench: false, fuel: true }).steps.filter(s => s.kind === "smelt").map(s => Math.ceil(s.count / 8)))])); } catch { return 8; } };
  const rawItem = n => !handmade?.isRaw || handmade.isRaw(n);
  const notHere = new Map();   // item -> until when: making it at the base went wrong, so for a while it does without
  function worksAtHome(list) {
    if (!settings().alone || !handmade || overIt || !project.seen()) return false; const l = list.filter(x => !rawItem(x.item)); if (!l.length || l.some(x => notHere.get(x.item) > now())) return false;
    const how = l.map(x => takes(x.item)); if (how.some(h => !h)) return false; const at_ = places();
    return (!how.some(h => h.table) || at_.tables.length > 0) && (!how.some(h => h.oven) || at_.furnaces.length > 0);
  }
  // What making it takes: a table, a furnace? null when it can't be made there. That never changes, so each is worked out once.
  // Parts nobody can find count as there: or a comparator, for its quartz, seemed to take neither table nor furnace, and then "no furnace
  // stands at the base" among sixteen of them.
  const takes_ = new Map(), takes = item => { if (!takes_.has(item)) { let h = null; try { const l = handmade.plan(project.registry, [{ item, count: 1 }], new Map(), { bench: false, bring: new Set(handmade.parts?.(project.registry, [item]) || []) }).steps; if (!l.some(s => s.kind === "fill")) h = { table: l.some(s => s.kind === "craft" && !s.recipe.small), oven: l.some(s => s.kind === "smelt") }; } catch {} takes_.set(item, h); } return takes_.get(item); };
  // Furnaces of the base another bot has: one that makes things, and one Auto eat cooks for.
  const theirOvens = () => [...team.ovens || []].filter(([, u]) => u.id !== id && u.until > now()).map(([k]) => k.split(",").map(Number)), cookedIn = () => { try { return shared().autoeat?.ovens?.() || []; } catch { return []; } };
  async function makeAtHome() {
    if (!toMake || now() < ovenAt || gap(bot.entity.position) > 24) return false; const list = toMake, wait = []; let did = false; toMake = null; (team.making ||= new Map()).set(id, claimsOf(list)); team.sites.set(id, { bot, name });   // back at the base: what it makes is no longer far away
    try {
      for (const [k, x] of list.entries()) {
        check(); const left = x.filler ? x.count : Math.max(0, Math.min(x.count, openHere().find(o => o.item === x.item)?.count || 0)), had = carriedAll();
        // As many at once as its bag has room for: 1,544 planks for 193 chests filled one, and then nothing came of it.
        const way = left > 0 ? outOf_(x.item, left, had, { room: Math.max(1, slots() - 1), held: had }) : null, n = way?.count || 0; if (!n) { const l = left > 0 ? handmade.raw(project.registry, [{ item: x.item, count: 1 }], had, { home: true }) : []; if (l.length) log("info", `can't make ${words(x.item)} at the base yet, it lacks ${l.slice(0, 4).map(r => `${r.count} ${words(r.item)}`).join(", ")}`); continue; }
        const free_ = () => { for (const [k, u] of team.ovens ||= new Map()) if (u.until < now() || !team.sites.has(u.id)) team.ovens.delete(k); const p = places(), no = new Set([...theirOvens(), ...cookedIn()].map(String)); return { ...p, furnaces: p.furnaces.filter(q => !no.has(String(q))) }; }, at_ = free_();
        if (takes(x.item)?.oven && !at_.furnaces.length && places().furnaces.length) { if (!x.waits) log("info", `has to wait with the ${words(x.item)}, every furnace is in use`); wait.push({ ...x, count: left, waits: true }); continue; }
        did = true; if (x.waits && !x.filler) haul = new Set([...haul || [], x.item]);   // it has been to the storage in between, and the others want some of this too
        at_.furnaces = takes(x.item)?.oven ? at_.furnaces.slice(0, ovensFor(x.item, n, way.used)) : []; for (const q of at_.furnaces) team.ovens.set(q.join(","), { id, until: now() + 10 * 60000 });
        pauses("called"); begins(`craft:${x.item}`, `making ${words(x.item)} at the base`); set("making", `making ${n} ${words(x.item)} at the base`); let made = false;
        try { await handmade.make(bot, x.item, n, { say: t => set("making", `${t}, at the base`), check, log, at: at_, from: handmade.outOf ? way.used : null }); made = true; if (left > n) (toMake ||= []).push({ ...x, count: left - n }); log("info", `made ${n} ${words(x.item)} at the base`); } catch (e) { check(); if (e.cancelled || e.hold) throw e; notHere.set(x.item, now() + (slots() < 2 ? 1 : 10) * 60000); log("info", `couldn't make ${words(x.item)} at the base: ${e.message}`); }
        finally { ends(made ? "done" : "missing"); for (const q of at_.furnaces) if (team.ovens.get(q.join(","))?.id === id) team.ovens.delete(q.join(",")); }
        // What the build waits for goes in first, the rest gets made after that: a comparator stayed in the bag of a bot that went on to smelt iron.
        if (made && k < list.length - 1 && openNow().get(x.item) > 0) { wait.push(...list.slice(k + 1).map(y => ({ ...y, waits: true }))); ovenAt = now() + 15000; break; }
      }
    } finally { if (wait.length) { toMake = [...toMake || [], ...wait]; if (!did) ovenAt = now() + 15000; } if (toMake) team.making.set(id, claimsOf(toMake)); else team.making.delete(id); tellTeam(); } return did || !wait.length;   // the next batch stays its own, or somebody goes out for that
  }
  // Raw meat and fish, from a hunt or out of the crew's storage, are cooked at the base's furnaces (Auto eat does it), as
  // raw they feed little. What it doesn't need itself goes into the storage, where every bot finds it.
  const RAW = ["beef", "porkchop", "mutton", "chicken", "rabbit", "cod", "salmon"], MEAL = 8; let cookAt = 0;
  async function takeSome(item, need) { let got = 0; const over = board.taking(item, need); try { got = (await takeOut({ api: store_(), item, need, exact: true, goals, walk: baseWalk, check, by: "building", keepFree: 2, say: () => {} })).got || 0; } catch (e) { check(); if (e.cancelled || e.hold) throw e; } finally { over(); tellTeam(); } if (!got) supplies.miss(item); board.took(item, got); return got; }
  async function cookRaw() {
    const f = shared().autoeat?.cook; if (!f || !settings().alone || now() < cookAt || gap(bot.entity.position) > 24) return false; cookAt = now() + 30000;
    const raw = () => RAW.reduce((n, r) => n + carried(r), 0), coal = () => carried("coal") + carried("charcoal"), stock = n => store_() ? supplies.stock(n) : 0, had = raw(), most = had < MEAL && !(team.cookAt > now()) && slots() > 6 ? RAW.map(r => [r, stock(r)]).sort((a, b) => b[1] - a[1])[0] : null;
    if (had < MEAL && !(most?.[1] >= MEAL)) return false; if (!coal() && !stock("coal")) return false;
    const busy = new Set([...theirOvens(), ...cookedIn()].map(String)), oven = places().furnaces.filter(q => !busy.has(q.join(","))).sort((a, b) => gapTo(a) - gapTo(b))[0]; if (!oven) return false;
    cookAt = now() + 5 * 60000; set("cooking", "getting raw meat cooked"); pauses("called"); begins("cook", "cooking raw meat at the base");
    if (most) { team.cookAt = now() + 10 * 60000; await takeSome(most[0], Math.min(64, most[1])); }
    const lack = Math.ceil(Math.min(64, raw()) / 8) - coal(); if (lack > 0 && stock("coal")) await takeSome("coal", Math.min(lack, stock("coal"))); if (!raw() || !coal()) { ends("missing"); return true; }
    try { await places().walk(...oven); check(); await lib("teleport").standStill(bot, { interrupted: () => !active }); check(); const r = await f(bot, { check, say: t => set("cooking", t), skip: theirOvens, range: 24, max: 64 }); if (r?.cooked) log("info", `cooked ${r.cooked} at the base`); else if (r?.message) log("info", `nothing cooked: ${r.message}`); }
    catch (e) { check(); if (e.cancelled || e.hold) throw e; log("info", `couldn't cook: ${e.message}`); }
    ends("done"); tellTeam(); if (store_()?.dropoffChest?.(bot)) await share(new Map(Object.values(handmade?.COOKED || {}).map(n => [n, 32]))); return true;
  }
  // Puts all of these into the crew's storage but for so many of each: whole stacks, as many as leave enough for itself.
  // Each slot is asked about more than once. -> [[item, how many, how many lay there before]]
  async function share(keep, gear = false) {   // gear: also diamonds and the like
    const had = new Map([...keep].map(([n]) => [n, carried(n)])), extra = i => plain(i) && keep.has(i.name) && (gear || !isTool(i)) && had.get(i.name) > keep.get(i.name);
    const some = () => { const left = new Map([...had].map(([n, c]) => [n, c - keep.get(n)])), said = new Map(); return i => { if (!extra(i)) return false; const k = `${i.slot} ${i.name}`; if (!said.has(k)) { const ok = i.count <= left.get(i.name); if (ok) left.set(i.name, left.get(i.name) - i.count); said.set(k, ok); } return said.get(k); }; };
    if (!items().some(extra)) return []; const lay = new Map([...keep.keys()].map(n => [n, supplies.stock(n)])); if (!await putAway(extra, some)) return []; return [...keep.keys()].map(n => [n, had.get(n) - carried(n), lay.get(n)]).filter(([, n]) => n > 0);
  }
  // Back with it: into the crew's storage, but for what it can place itself right away.
  // Good gear it has twice goes into the crew's storage, where a bot that lost its own takes it from (gearUp).
  let gearAt = 0, gearFrom = 0;
  // The other way round: a piece it lacks lies there. That doesn't have to wait until it tries again to make its own.
  async function sparesFor(l) {
    const st = store_(), some = now() < gearFrom || !st?.stock || slots() < 1 ? [] : l.filter(n => lies(st, n, { plain: false }) > 0); if (!some.length) return false;
    if (gap(bot.entity.position) > 24) { if (!canReturn()) return false; set("going there", `for ${some.map(words).join(", ")} from the crew's storage`); if (!await getThere()) { gearFrom = now() + 60000; return false; } } gearFrom = now() + 60000;
    for (const item of some) { set("fetching", `taking ${words(item)} from storage`); try { await takeOut({ api: st, item, need: 1, pick: () => true, exact: true, goals, walk: baseWalk, check, by: "building", keepFree: 0, say: () => {} }); } catch (e) { check(); log("info", `no ${words(item)} from storage: ${e.message}`); } }
    try { await kit.wear(bot); } catch { check(); } const got = l.filter(n => !lacks().includes(n)); if (got.length) log("info", `took ${got.map(words).join(", ")} from the crew's storage`); return got.length > 0;
  }
  async function spareGear() {
    if (!settings().alone || now() < gearAt || gap(bot.entity.position) > 24 || !store_()?.dropoffChest?.(bot)) return false;
    const key = i => `${i.name} ${i.durabilityUsed || 0}`, l = kit.spares(bot, items().filter(plain)); if (!l.length) return false; gearAt = now() + 60000;
    const some = () => { const left = new Map(), said = new Map(); for (const i of l) left.set(key(i), (left.get(key(i)) || 0) + 1); return i => { const k = key(i); if (!plain(i) || !left.has(k)) return false; const at = `${i.slot} ${k}`; if (!said.has(at)) { said.set(at, left.get(k) > 0); if (left.get(k) > 0) left.set(k, left.get(k) - 1); } return said.get(at); }; };
    const count = () => { const m = new Map(); for (const i of items()) m.set(i.name, (m.get(i.name) || 0) + 1); return m; }, had = count(), names = [...new Set(l.map(i => i.name))]; if (!await putAway(i => some()(i), some)) return false;
    const has = count(), gave = names.map(n => [n, had.get(n) - (has.get(n) || 0)]).filter(([, n]) => n > 0); if (gave.length) log("info", `put spare gear into the crew's storage: ${gave.map(([n, c]) => `${c} ${words(n)}`).join(", ")}`); return gave.length > 0;
  }
  // Until it has tried to put them away, the logs of its trip stay with it.
  async function deliver() {
    if (gap(bot.entity.position) > 24) return false; if (await spareGear()) return true; const gave = await putHome(); tripWood = 0; return gave;
  }
  async function putHome() {
    bound = null; const back = wasOut; wasOut = false; const asked = [...team.asks || []].filter(([n, u]) => u > now() && carried(n) >= tooMany(n)).map(([n]) => n); if (!haul && !back && !asked.length && now() < spareAt) return false; if (team.size() > 1) spareAt = now() + 60000; if (!store_()?.dropoffChest?.(bot)) { haul = null; return false; }
    const kinds = new Set([...haul || [], ...asked]), came = !!haul || back; haul = null; if (settings().alone && (back || team.size() > 1)) for (const n of new Set(project.needs().map(x => x.item))) if (carried(n) >= (back ? 1 : 192)) kinds.add(n); if (settings().alone && back && !toMake) for (const i of items()) if (LOG.test(i.name) && plain(i)) kinds.add(i.name);   // also what came along from out there, and too much for one bot
    const eat = back ? foodToKeep() : new Map(); if (!kinds.size && !eat.size) return false;
    const use = new Map(); for (const i of project.frontier()) if (!project.claimed(i, id)) for (const [n, c] of project.takes(i)) use.set(n, (use.get(n) || 0) + c);
    const gave = await share(new Map([...eat, ...[...kinds].filter(n => !eat.has(n)).map(n => [n, isHelper(n) ? HELP : Math.min(asked.includes(n) ? 32 : came ? 64 : 128, use.get(n) || 0)])])); if (!gave.length) return false; for (const [n, c, lay] of gave) board.brought(n, c, lay); tellTeam(); log("info", `put ${gave.map(([n, c]) => `${c} ${words(n)}`).join(", ")} into the crew's storage`); return true;
  }
  let kitAfter = 0, resting = false, bad = null, lost = []; const lacks = () => { if (!bot.inventory) return state.gear || []; const l = settings().alone && settings().gear && handmade ? kit.missing(bot) : []; state.gear = l; return l; };
  // A bot of a crew on its own makes itself a full set of diamond gear before it goes out for the build at all.
  // Until then it only places what it carries. Only one that gets nowhere for an hour, or keeps dying over
  // it, works for the build for a while. anyway: also with a full bag, when nothing of it can be placed.
  async function gearUp(anyway = false) {
    const l = lacks(), st = store_(); if (!l.length) { bad = null; resting = false; return false; }
    if (!own_.starving(false) && await sparesFor(l)) return true;
    if (now() < kitAfter && !(resting && kit.ready(bot).length && now() > kitAfter - 80 * 60000)) return false;
    if (slots() < 8 && !anyway && gap(bot.entity.position) <= 24) { if (await tossJunk()) return true; if (slots() < 8) return false; }   // first it places what it carries
    if (slots() < 4 && !(await tossJunk() && slots() >= 4) && items().some(i => TOOLS.pickaxe.test(i.name))) return false;   // full of what the build needs: that has to go in first
    if (!leave()) return false; resting = false;
    if (st?.stock && gap(bot.entity.position) <= 24) for (const [item, need] of [...l.map(n => [n, 1]), ...kit.bare(bot).filter(k => !lies(st, `diamond_${k}`, { plain: false })).map(k => [`iron_${k}`, 1]), ["diamond", kit.cost(l) - carried("diamond")]]) if (need > 0 && lies(st, item, { plain: false }) > 0) { set("fetching", `taking ${words(item)} from storage`); try { await takeOut({ api: st, item, need, pick: () => true, exact: true, goals, walk: baseWalk, check, by: "building", keepFree: 2, say: () => {} }); } catch (e) { check(); log("info", `no ${words(item)} from storage: ${e.message}`); } }
    // Diamonds from the shop, or the pieces when it has only those.
    const less = kit.cost(kit.missing(bot)) - carried("diamond"); let earn = null;
    if (less > 0 && shop_.on()) { const some = shop_.sells("diamond") === false ? kit.missing(bot).filter(n => shop_.sells(n)).map(item => ({ item, count: 1 })) : []; earn = await askShop(some.length ? some : [{ item: "diamond", count: less }]); if (earn === true) return true; }
    pauses("missing"); begins("gear", "making its own gear", l.length); state.trips++; set("gearing up", `making its own gear, ${l.length} pieces to go`, "info");
    const from = kit.todo(bot), died = deaths, t0 = now(); let left = l, err = null;
    try { left = await own_.kitUp({ check, ...tripIo() }, 60, { earn }); } catch (e) { check(); err = e; log(e.gone ? "info" : "warn", `couldn't make its gear: ${e.message}`); }
    lost = lost.filter(t => t > now() - 4 * 3600000); if (deaths > died) lost.push(now());
    if (!err && !left.length) { log("info", "has its full diamond gear"); kitAfter = 0; bad = null; }
    else {
      if (err?.starving || deaths === died && kit.todo(bot) < from) bad = null; else { bad ||= { n: 0, since: t0 }; bad.n++; }
      if (lost.length >= 3 || bad && bad.n >= 3 && now() - bad.since >= 60 * 60000) { resting = true; bad = null; lost = []; kitAfter = now() + 90 * 60000; log("info", `goes on without ${lacks().map(words).join(", ")} for now`); }
      else kitAfter = now() + (err?.gone ? 15000 : err?.stayed ? 60000 : bad ? (items().some(i => TOOLS.pickaxe.test(i.name)) ? Math.min(10, 2 * bad.n) : 1) * 60000 : err ? 15000 : 0);
    }
    ends(!lacks().length ? "done" : deaths > died ? "died" : "missing"); lacks(); tellTeam(); empty.clear(); tpTries = 0; return true;
  }
  // First out of what lies in the crew's storage: nobody mines iron for 278 rails while there is enough of it.
  async function kitAtHome(e, list) {
    if (now() < (e.homeAt || 0) || gap(bot.entity.position) > 24 || !project.seen()) return false; const st = store_();
    for (const x of list) {
      const more = x.count - carried(x.item); if (more <= 0 || rawItem(x.item) || !worksAtHome([x])) continue; const has = carriedAll(), all = new Map(has); for (const i of partsOf(x.item)) { const c = supplies.stock(i); if (c > 0) all.set(i, (all.get(i) || 0) + c); }
      const way = outOf_(x.item, more, all, { room: Math.max(1, slots() - 3), held: has }); if (!way?.count) continue; e.by = id; e.at = now(); e.homeAt = now() + 10 * 60000; const beat = setInterval(() => { if (e.by === id) e.at = now(); }, 20000); beat.unref?.();
      pauses("called"); begins(`craft:${x.item}`, `making ${words(x.item)} for the kit at the base`); let made = false, at_ = null;
      try {
        for (const [item, c] of way.used) { const n = c - (has.get(item) || 0); if (n > 0) { set("fetching", `taking ${n} ${words(item)} from storage`); if (!await takeSome(item, n)) return false; } }
        const p = places(), no = new Set([...theirOvens(), ...cookedIn()].map(String)); for (const [k, u] of team.ovens ||= new Map()) if (u.until < now()) team.ovens.delete(k); at_ = { ...p, furnaces: p.furnaces.filter(q => !no.has(String(q)) && !team.ovens.has(q.join(","))).slice(0, ovensFor(x.item, way.count, way.used)) }; for (const q of at_.furnaces) team.ovens.set(q.join(","), { id, until: now() + 10 * 60000 });
        set("making", `making ${way.count} ${words(x.item)} for the kit, at the base`); await handmade.make(bot, x.item, way.count, { say: t => set("making", `${t}, at the base`), check, log, at: at_, from: handmade.outOf ? way.used : null });
        made = true; e.homeAt = 0; e.back = true; log("info", `made ${way.count} ${words(x.item)} at the base, for the kit`); tellTeam(); return true;
      } catch (err) { check(); if (err.cancelled || err.hold) throw err; log("info", `couldn't make ${words(x.item)} for the kit at the base: ${err.message}`); return false; }
      finally { clearInterval(beat); ends(made ? "done" : "missing"); for (const q of at_?.furnaces || []) if (team.ovens.get(q.join(","))?.id === id) team.ovens.delete(q.join(",")); }
    }
    return false;
  }
  // Things that aren't for the build but for something else at this base, such as the diamonds for a kit (orders()). One bot of
  // the crew gets them like anything else, and puts them into the crew's storage. A crew of one builds first.
  // Whoever was out for them without bringing any lets half an hour pass, so that the build still gets finished.
  async function forKit() {
    if (!orders || !settings().alone || !handmade || !bot.entity) return false;
    const e = team.errand ||= { by: null, at: 0, came: [], rest: 0, tries: 0 }, t = now(), mine = e.by === id; if (e.by !== null && !mine && t - e.at < 60000 && team.carrying.has(e.by)) return false;
    if (mine) e.at = t; const drop = () => { if (mine) e.by = null; return false; };
    if ([...team.loads?.values() || []].some(o => o.id === id) && team.size() > 1) return drop();   // it has the loading room's things with it, and nobody else goes on with that
    if (lacks().length && !(now() < kitAfter) || !store_()?.dropoffChest?.(bot) || !mine && (t < e.rest || team.size() < 2 && !project.finished() && project.seen())) return drop();
    e.came = e.came.filter(x => x.until > t); const list = orders().map(x => ({ item: x.item, count: x.count - e.came.reduce((n, c) => n + (c.item === x.item ? c.n : 0), 0) })).filter(x => x.count > 0); if (!list.length) return drop();
    const has = () => list.filter(x => carried(x.item) > 0), all = () => list.every(x => carried(x.item) >= x.count);
    if (!all() && !(mine && e.back)) {
      if (!(t < e.rest) && slots() >= 6) { if (await kitAtHome(e, list)) return true; } if (t < e.rest || slots() < 6 || !leave()) return drop(); e.by = id; e.at = t; pauses("missing"); const what = list.map(x => `${x.count} ${words(x.item)}`).join(", ");
      log("info", `goes for ${what}, for the crew's kit`); begins(`trip:${list[0].item}`, `getting ${what} for the kit`); state.trips++; set("gathering", `getting ${what} for the kit`, "info");
      const beat = setInterval(() => { if (e.by === id) e.at = now(); }, 20000); beat.unref?.(); let err = null;
      try { await own_.trip(list.map(x => ({ item: x.item, count: x.count - carried(x.item) })).filter(x => x.count > 0), []); } catch (x) { err = x; } finally { clearInterval(beat); }
      tellTeam(); e.back = has().length > 0; ends(all() ? "done" : err?.gone ? "died" : err ? "called" : "missing");
      if (e.back) e.tries = 0; else { e.tries = err?.gone || err?.cancelled || err?.hold ? e.tries : e.tries + 1; e.rest = now() + (err?.gone ? 15000 : Math.min(30, 5 * Math.max(1, e.tries)) * 60000 * napScale); e.by = null; }
      check(); if (err?.hold) throw err; if (err) log("info", `trip for the kit over: ${err.message}`); empty.clear(); tpTries = 0; return true;
    }
    e.by = id; e.at = t; if (!await getThere()) return true; set("fetching", "putting what it got for the kit into the crew's storage");
    const gave = await share(new Map(has().map(x => [x.item, 0])), true); for (const [item, n] of gave) e.came.push({ item, n, until: now() + 5 * 60000 });
    if (gave.length) { log("info", `put ${gave.map(([n, c]) => `${c} ${words(n)}`).join(", ")} into the crew's storage, for the kit`); e.back = false; e.by = null; tellTeam(); return true; }
    if (!has().length) { e.back = false; e.by = null; return true; }
    await nap(3000); return true;   // the chest is busy or full: again in a moment
  }
  // What the build has no use for goes to the drop-off chest of the crew's own storage.
  let awayAt = 0;
  const SHUT_MS = 5 * 60000; let noDrop = 0;   // until when there is no chest to use: none of them opens
  async function putAway(extra, inChest = () => extra) {   // inChest(): a fresh one for the opened chest, where slots have other numbers
    const st = store_(); if (now() < awayAt || !items().some(extra)) return false;
    // One that doesn't open is left alone for a few minutes, by the whole crew, and the next one gets it. The same when one is full.
    const shut = team.shut ||= new Map(), spot = c => `${c.x},${c.y},${c.z}`, skip = new Set(), been = new Set(); let full = false; for (const [k, u] of shut) if (u < now()) shut.delete(k);
    for (let n = 0; n < 6; n++) {
      const c = st?.dropoffChest?.(bot, undefined, { skip }); if (!c || been.has(spot(c))) break; been.add(spot(c)); if (c.id != null) skip.add(c.id); if (shut.has(spot(c))) continue;
      set("fetching", "putting things away");
      try {
        const r = await lib("trade").chests.useChest(bot, c, { goals, walk: baseWalk, say: () => {}, label: "the drop-off chest" }, async w => {
          const pick = inChest(), any = !w.slots || w.slots.some((i, k) => i && k >= (w.inventoryStart ?? 0) && pick(i)); return { any, put: await (async () => { try { return await lib("trade").inventory.putIntoChest(bot, w, inChest(), { check }) > 0; } finally { if (settings().alone) drops()?.told(st, c, w, bot.registry); } })() }; });
        try { st.opened?.(c); } catch {} if (r?.value?.put) { noDrop = 0; return true; } if (!r?.value?.any || !items().some(extra)) return false; full = true;
      } catch (e) { check(); shut.set(spot(c), now() + SHUT_MS); try { st.didntOpen?.(c, e.message); } catch {} log("warn", `couldn't put things away: ${e.message}. That chest is left alone for ${SHUT_MS / 60000} minutes`); if (gap(bot.entity.position) > 24) break; }
    }
    if (been.size) { awayAt = now() + 60000; noDrop = full ? 0 : awayAt; } return false;   // full ones get emptied: worth the wait
  }
  // What the plan still takes and nobody of the crew can find, make or buy. The list a bot goes out with doesn't have these any more, so
  // nobody told the build, and it waited for observers as if somebody brought them.
  // What somebody can only get with parts that are there already (a comparator, with the last quartz in a chest) is in nobody's way: any of
  // the crew who could make it speaks for all.
  const partsHere = n => { const m = carriedAll(); for (const k of partsOf(n)) { const c = supplies.stock(k); if (c > 0) m.set(k, (m.get(k) || 0) + c); } return m; };
  const canMake = (n, count = 1) => { try { return own_.makeable(n, count, partsHere(n)); } catch { return 0; } };
  const outOfReach = () => !handmade || !shared().gathering?.canGather ? [] : [...new Set(project.needs().map(x => x.item))].filter(n => { try { return !own_.possible(n) && !supplies.stock(n) && !others(n) && !carried(n) && !canMake(n) && !(shop_.on() && shop_.sells(n)); } catch { return false; } });
  // What the crew is short of, for whoever picks the next thing to build.
  function tellShort() {
    if (!settings().alone) return; const all = team.shortOf ||= new Map(), t = now(); all.set(id, { t, food: own_.points(), pick: items().some(i => TOOLS.pickaxe.test(i.name)), full: tossed > t - 10 * 60000, cannot: [...new Set([...(state.cannot || []).filter(n => !supplies.stock(n) && !carried(n) && !canMake(n)), ...outOfReach()])], makes: !handmade ? [] : [...new Set(project.needs().map(x => x.item))].filter(n => !own_.possible(n) && canMake(n) > 0) });
    for (const [k, v] of all) if (v.t < t - 5 * 60000) all.delete(k); const l = [...all.values()], hard = [...tooHard()].filter(([, u]) => u > t).map(([i]) => i);
    team.short = { food: Math.round(l.reduce((n, x) => n + x.food, 0) / l.length), noFood: l.filter(x => !x.food).length, tools: l.filter(x => !x.pick).length, chests: l.some(x => x.full), hard, cannot: [...new Set(l.flatMap(x => x.cannot))].filter(n => !l.some(x => x.makes.includes(n))),
      smelting: !handmade ? [] : [...new Set(project.needs().map(n => n.item))].filter(n => { try { return handmade.plan(project.registry, [{ item: n, count: 1 }], new Map(), { bench: false }).steps.some(s => s.kind === "smelt"); } catch { return false; } }) };
  }
  // What has a name or data of its own (a server's keys, its starter gear) is never thrown away, but with a dozen of
  // them there is little room left for materials. With the setting "keepsakes" (off by default:
  // other players might get at that chest) they go into a chest of the storage room as soon as one stands.
  // What it wears, elytras, totems, food and good gear stay with the bot.
  let keepsakesAt = 0;
  const keepsake = i => !plain(i) && !/^(elytra|totem_of_undying|bow|crossbow|firework_rocket|bundle)$|^(diamond|netherite)_|shulker_box$|potion$/.test(i.name) && !bot.registry.foodsByName?.[i.name];
  async function putKeepsakes() {
    if (!settings().alone || !settings().keepsakes || !project.seen() || now() < keepsakesAt || gap(bot.entity.position) > 24) return false; const l = items().filter(keepsake); if (l.length < 3) { keepsakesAt = now() + 60000; return false; }
    const p = bot.entity.position, up = project.chestsUp().sort((a, b) => Math.hypot(a[0] - p.x, a[1] - p.y, a[2] - p.z) - Math.hypot(b[0] - p.x, b[1] - p.y, b[2] - p.z)).slice(0, 3); keepsakesAt = now() + (up.length ? 10 : 2) * 60000; if (!up.length) return false;
    set("tidying up", "putting its keys and other special things into a chest"); let n = 0;
    for (const [x, y, z] of up) {
      try { const r = await lib("trade").chests.useChest(bot, { x, y, z }, { goals, walk: baseWalk, say: () => {}, label: "a chest of the storage room" }, async w => await lib("trade").inventory.putIntoChest(bot, w, keepsake, { check })); n += r?.value || 0; } catch (e) { check(); log("info", `couldn't put its special things into a chest: ${e.message}`); }
      if (!items().some(keepsake)) break;
    }
    if (n) log("info", `put ${n} special things (${[...new Set(l.map(i => words(i.name)))].slice(0, 6).join(", ")}) into a chest of the storage room`); return n > 0;
  }
  let tossed = 0, toldAt = 0;
  async function tossJunk() {
    if (await spareGear()) return true;
    const spareFood = i => bot.registry.foodsByName?.[i.name] && carried(i.name) > 128, useful = wanted(); if (await putAway(i => plain(i) && !isTool(i) && !/^(crafting_table|furnace|coal|charcoal)$/.test(i.name) && (spareFood(i) || !useful.has(i.name) && !bot.registry.foodsByName?.[i.name]))) return true;
    if (shop_.on() && await shop_.sellSpare() > 0 && slots() > 1) return true;
    tossed = now();
    if (settings().alone) { set("tidying up", "throwing away what it can't use"); const gone = [], n = await bag.empty(bot, own_.junk(8), { check, plain, gone }); if (n) log("info", `threw ${n} stacks away at the build: ${own_.told(gone)}`); return n > 0; }
    const w = wanted(), need = new Set(project.needs().map(n => n.item)); let n = 0; check();
    for (const i of items()) if (plain(i) && !isTool(i) && !bot.registry.foodsByName?.[i.name] && i.name !== "crafting_table" && i.name !== "furnace" && (!w.has(i.name) || FILLER.includes(i.name) && !need.has(i.name) && carried(i.name) > 192)) { try { if (await bag.toss(bot, i, plain)) n++; } catch {} await nap(250); check(); if (slots() >= 8) break; }
    return n > 0;
  }
  let idle = 0;   // when it last had nothing to do but wait for materials
  async function gather(mine) {
    const s = settings(), keep = !!home?.has(), had = carried(mine.item), what = words(mine.item), far = native(mine.item) === "the_nether" && goesOver(), where = far && travel.worldOf(bot) !== "the_nether" ? "overworld" : native(mine.item), ms = far ? TIMES.nether : TIMES.trip;   // to the Nether it starts from the overworld
    set("gathering", `getting ${mine.count} ${what} itself`, "info"); team.sites.delete(id); if (s.alone && LOG.test(mine.item)) tripWood = bag.woodOut(items().filter(plain), { before: tripWood, asked: woodFor([mine]) });
    try {
      if (far && handmade?.madeOnly?.(project.registry, mine.item)) throw new Error(`${what} has to be made`);   // nobody finds a block of quartz lying about
      // Whoever keeps what it finds makes what is missing for a portal itself. The others take that from the storage.
      const same = travel.worldOf(bot) === where, byRtp = !!usable(s.rtpCommand); let there = false;
      if (far ? keep || !byRtp : same && (keep && !canReturn() || !byRtp)) { await own_.goOut(where, { check, ...tripIo() }); const n = carried(mine.item); await own_.get(mine.item, mine.count, { check, ...tripIo() }, now() + ms); supplies.done(mine, { got: carried(mine.item) - n, kept: keep }); shopAfter = 0; return; }
      if (!same) {
        if (where !== "overworld") throw new Error(`${what} is only found in the ${where === "the_end" ? "End" : "Nether"}`);
        const out = await travel.toOverworld(bot, id, s, { ...tripIo(), memo: team.exits ||= {}, home: keep ? null : s.homeCommand || "/home" }); check();
        if (!out.ok) throw new Error(`couldn't get out of here for it. ${out.why}`); there = out.landed; set("gathering", `getting ${mine.count} ${what} itself`);
      }
      const g = await shared().gathering.collect(id, { item: mine.item, count: mine.count, reason: "base building", where: "rtp", timeoutMs: ms, keep, there, hold: true });
      const got = keep && active && bot.entity ? Math.max(0, carried(mine.item) - had) : g?.got || 0; tellTeam();
      log("info", `gathering ${mine.item}: ${got} (${g?.message || ""})`); supplies.done(mine, { ...g, got, kept: keep });
    } catch (e) { supplies.done(mine, { got: 0, message: e.message }); check(); log("warn", `couldn't gather ${mine.item}: ${e.message}`); }
    shopAfter = 0;
  }
  const goodFood = () => { const plants = bot.torikPlants?.(); return foods().filter(f => !plants?.has(f.name) && !inPlan.has(f.name)).sort((a, b) => b.foodPoints - a.foodPoints); };
  const hands = createHandover({ id, bot, team, now, nap, check, carried, edible: goodFood, plain, goals, set, log, words, walk: (...a) => baseWalk(...a), near: b => !!team.sites.get(b) && isAt(team.sites.get(b)),
    spare: n => { let use = 0; for (const i of project.frontier()) if (!project.claimed(i, id)) for (const [k, c] of project.takes(i)) if (k === n) use += c; return Math.max(0, carried(n) - (isHelper(n) ? HELP : Math.min(64, use))); } });
  const holdSafely = async () => { try { bot.clearControlStates?.(); } catch {} };

  // At the end of a layered build only a hole or two opens up again. All bots going there means a pillar for each of
  // them, to take away afterwards: the two that are closest do it. When nothing comes of that in half a minute, anybody may.
  function mends() {
    const l = overIt && team.ended ? project.frontier() : []; if (!l.length || l.length > 40) { team.mend = null; return true; }
    if (!team.mend || team.mend.n !== l.length) team.mend = { n: l.length, at: now() }; if (now() - team.mend.at > 30000 * napScale) return true;
    const p = project.pos(l[0]), cost = o => { const q = o.bot.entity?.position; return q ? Math.hypot(q.x - p[0] - 0.5, q.z - p[2] - 0.5) + (q.y < p[1] ? (p[1] - q.y) * 3 : q.y - p[1]) : Infinity; };
    return [...team.sites].map(([b, o]) => [b, cost(o)]).sort((a, b) => a[1] - b[1]).slice(0, 2).some(([b]) => b === id) || !team.sites.has(id);
  }
  // A base over the void: first a floor with a rim to land on (landing.js), made by one bot. team.landed: it stands, so the others may come.
  async function landingFloor() {
    if (!project.bp.middle || team.landed || gap(bot.entity.position) > 24) return false;
    const m = project.bp.middle, o = project.origin, l = landing.missing(project.bp, o, at, team.landed === false || landing.half(project, at)); if (!l) return false;
    if (!l.length) { team.landed = true; return false; }
    if (team.landed !== false) log("info", "makes a floor to land on first, so that nobody falls"); team.landed = false;
    if (team.lander && team.lander.id !== id && team.lander.until > now()) { set("waiting", "for a floor to stand on"); await nap(1500); return true; }
    // Also with dirt or stone that the plan uses itself: nothing goes on before there is a floor, and it comes back when the real one is laid.
    const fl = filler() || items().filter(i => FILLER.includes(i.name) && plain(i)).sort((a, b) => b.count - a.count)[0]; if (!fl || Math.abs(bot.entity.position.y - o.y - m.y) > 3) return false; team.lander = { id, until: now() + 30000 }; set("building", `a floor to land on, ${l.length} blocks left`);
    const t0 = team.landing ||= { n: l.length, at: now() }; if (l.length < t0.n) Object.assign(t0, { n: l.length, at: now() });
    if (now() - t0.at > 180000 * napScale && landing.missing(project.bp, o, at)?.length === 0) { log("warn", `the floor to land on lacks ${l.length} blocks it can't get at, and is good enough without them`); team.landed = true; return false; }
    calm = true; try { return await layFloor(l, fl, o); } finally { calm = false; }
  }
  // calm: what stands there is a few blocks of its own, so no wall gets opened and nobody takes /home.
  let calm = false; const near8 = p => Math.max(Math.abs(p[0] + 0.5 - feet()[0]), Math.abs(p[2] + 0.5 - feet()[2]));
  async function layFloor(l, fl, o) {
    const quiet = async (p, act) => { try { return await act(); } catch (e) { if (e.cancelled || e.hold) throw e; landTried.set(p.join(","), now() + 8000); log("debug", `landing floor at ${p}: ${e.message}`); return true; } };
    for (const p of landing.over(project.bp, o, at)) {
      if (!project.isTemp(...p) || landTried.get(p.join(",")) > now()) continue;
      return quiet(p, async () => { if (!canDigFrom(feet(), p)) await approach([{ p, i: 0 }], (_, f) => !!canDigFrom(f, p, REACH - 0.3)); if (!await digOut(p)) throw new Error("couldn't take the rim away"); return true; });
    }
    // Only what has something to go against. The floor grows from where the bot stands on it: up to the edge, lean out, put
    // the next block against that one. That needs no block the bot can't see, which some servers turn down.
    const from = c => [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => { const [x, y, z] = c.p, d = at(x - a, y, z - b); return d && !d.empty && !d.fluid && !!place.stand(at, x - a, y + 1, z - b); });
    const good = landing.next(l).filter(c => !(landTried.get(c.p.join(",")) > now()) && (c.rim || from(c).length) && !someoneIn(c.p)).sort((a, b) => a.far - b.far || near8(a.p) - near8(b.p)); if (!good.length) { await nap(1000); return true; }
    const seen = c => { const s = fill(feet(), c.p, fl.name, true); return s?.plan.tier < 2 ? s : null; }, c = good.find(seen) || good[0], [x, y, z] = c.p;
    return quiet(c.p, async () => {
      let s = seen(c); if (s) { if (await doStep(0, s) !== true && at(...c.p)?.empty) throw new Error("couldn't put it there"); return true; }
      if (c.rim) { await approach([{ p: c.p, i: 0 }], (_, f) => !place.overlaps(f, c.p) && fill(f, c.p, fl.name, true, REACH - 0.3)?.plan.tier < 2); s = seen(c); if (at(...c.p)?.empty && (!s || await doStep(0, s) !== true)) throw new Error("couldn't put it there"); return true; }
      const side = () => { const [a, b, d] = footCell(); return b === y + 1 && from(c).find(([i, j]) => a === x - i && d === z - j); }; if (!side()) await approach([{ p: c.p, i: 0 }], (_, f) => Math.floor(f[1] + 0.01) === y + 1 && from(c).some(([i, j]) => Math.floor(f[0]) === x - i && Math.floor(f[2]) === z - j));
      const d = side(); if (!at(...c.p)?.empty) return true; if (!d) throw new Error("couldn't get beside it"); await bridgeStep(x, y + 1, z, ...d); return true;
    });
  }
  const landTried = new Map(); let doorAfter = 0, homeFirst = 0;
  // ---- The loading room over an Enderman grinder that stands already: one bot builds it from inside (shaft.js)
  const shafts = []; let roomTries = 0, roomShort = Infinity;
  const shaft = k => shafts[k] ||= createShaft({ bot, project, at: (...p) => at(...p), feet, nextStep, dig: (from, t) => canDigFrom(from, t) && { do: "dig", t }, doStep, ticks, check, goals, now, log, walk: g => baseWalk(g, "the ladder of the Enderman grinder", 45000), busy: on => { inShaft = on; const w = team.climbing ||= new Set(); if (on) w.add(id); else w.delete(id); } }, project.loading[k]);
  // In there no walk leads anywhere: whatever it wants to do next, it goes on with the room or climbs down first.
  async function stillIn() {
    const k = project.loading.findIndex((_, k) => !project.usual.has(k) && shaft(k).inside()); if (k < 0) return false; const o = team.loads?.get(k);
    if (o?.id === id && !trip && roomTries === 0 && project.loadingLeft(k).length && !own_.starving(false)) return inside_(k, o);
    set("building", "climbing down out of the loading room"); return shaft(k).down();
  }
  async function inside_(k, o) {
    const n = project.loadingLeft(k).length; begins(`loading:${k}`, "the loading room over the Enderman grinder, from inside", n, project.nameOf(project.loadingZone(k)));
    let r; try { r = await shaft(k).run(left => { o.until = now() + 15 * 60000; set("building", `the loading room over the Enderman grinder, from inside, ${left} blocks left`); }); } catch (e) { if (e.cancelled || e.hold) throw e; r = { left: project.loadingLeft(k).length, why: e.message }; await nap(1500); }
    const some = project.loadingLeft(k).length < n;
    if (r.done) { log("info", "built the loading room over the Enderman grinder"); ends("done"); team.loads.delete(k); piece = null; return true; }
    if (some) o.fails = 0;
    if (r.need) { pauses("missing", r.need); if (!some) { o.rest = now() + 120000; o.id = null; piece = null; } return true; }
    log("info", `the loading room doesn't go on from inside: ${r.left} blocks left, ${r.why || `the next at ${r.at}`}`); pauses("noway");
    if (!some && (o.fails += r.why ? 0.5 : 1) >= 3) { o.fails = 0; o.off = now() + 10 * 60000; o.id = null; piece = null; project.usual.add(k); log("warn", "couldn't build the loading room from inside, so the crew tries it from outside for a while"); }
    return true;
  }
  async function loadingRoom() {
    if (project.bp.layers || !project.loading.length || !project.seen()) return false; const loads = team.loads ||= new Map();
    for (const [k] of project.loading.entries()) {
      if (!project.loadingLeft(k).length) { loads.delete(k); continue; } let o = loads.get(k); if (!o) loads.set(k, o = { id: null, until: 0, rest: 0, off: 0, fails: 0 });
      if (o.off > now()) continue; if (o.off) { o.off = 0; project.usual.delete(k); } if (o.rest > now() || o.id !== null && o.id !== id && o.until > now() || [...loads].some(([j, x]) => j !== k && x.id === id)) continue;
      const z = project.loadingZone(k); if (o.id !== id) { roomTries = 0; roomShort = Infinity; } o.id = id; o.until = now() + 15 * 60000; piece = z; (team.pieces ||= new Map()).set(id, z);
      // All of it at once, as far as there is any: every trip means climbing down and up again.
      const short = project.needsOf(z).reduce((n, x) => n + Math.max(0, x.count - carried(x.item)), 0); if (short < roomShort) { roomShort = short; roomTries = 0; }
      if (short && roomTries++ < 4) { await fetch(); return true; } roomTries = 0; roomShort = Infinity;
      return inside_(k, o);
    }
    return false;
  }
  async function pass() {
    check(); if (afresh) { afresh = false; const cmd = backCommand(); if (own() && usable(cmd)) { log("info", `begins again from its home: ${cmd}`); set("building", cmd); await teleport(cmd, 3); check(); } } if (settings().alone && !await own_.ashore({ check, ...tripIo() })) { await nap(250); check(); } at = project.viewOf(bot); tellTeam(); if (gap(bot.entity.position) <= 24) team.sites.set(id, { bot, name }); else if (settings().alone) wasOut = true;   // also with nothing to build with: it can let others in
    if (project.loading.length && await stillIn()) return;
    if (trip && settings().alone) { const t = trip; trip = null; for (const f of t.done) f({ ok: false, error: "this build's bots are on their own, they don't use storage" }); }
    if (trip && !leave()) { const t = trip; trip = null; relief().delete(id); for (const f of t.done) f({ ok: false, error: "it is the last bot at the build and couldn't get back there" }); }
    if (trip) { const t = trip; trip = null; let r = null; try { set("delivering", t.reason || "taking things home"); const w = wanted(); r = await shared().homeDump.run(id, bot, t.reason || "building", { dump: i => plain(i) && !isTool(i) && !w.has(i.name), travel: true }); } finally { for (const f of t.done) f(r); } return; }
    if (await landingFloor()) return;
    if (home?.homeless() && !project.finished()) { if (!await getThere()) return; team.sites.set(id, { bot, name }); set("settling in", "saving its home here"); await home.settleIn(tripIo()); check(); ways().delete(id); return; }
    if (project.finished() && !(now() - team.combed < 120000)) { team.combed = now(); if (await comb()) return; }
    if (gap(bot.entity.position) <= 24 && await leaveTheirs()) return;
    if (!project.finished()) team.leaving = null; else if ([...team.climbing || []].some(b => b !== id && team.sites.has(b))) { set("building", "everything stands, one bot still climbs down out of the loading room"); await nap(500); return; } else if (stillInside()) { set("building", "everything stands, one bot still has to come out of the villagers' room"); await nap(500); return; }
    if (settings().alone && now() - carriedAt > 8000) { carriedAt = now(); tellTeam(); }   // so that a hungry one knows who has food, also while everybody lays blocks
    if (settings().alone && gap(bot.entity.position) <= 24 && await hands.serve()) return;
    if (await bringHome()) return;
    if (await forKit()) return;
    if (project.finished()) { const b = project.bp; set("done", `${project.name} is finished`); onDone(); return; }
    if (bot.food > 10) asksFood = false;
    // Nothing goes on without food, not even its own gear.
    // Starving with a full bag: its spare stacks go into the storage first, or there is no room for food.
    if (packed() && own_.starving() && gap(bot.entity.position) <= 24) { if (await unload()) return; if (slots() < 1 && hands.hasFood()) await own_.roomToEat({ check, say: t => set("tidying up", t) }, 1, true); }
    if (settings().alone && own_.starving() && (now() >= mateAfter && hands.hasFood() || own_.weakAtNight()) && (gap(bot.entity.position) <= 24 || canReturn())) {
      if (gap(bot.entity.position) > 24) { set("going there", "to eat what the others have"); if (!await getThere()) return; }
      if (now() >= mateAfter && hands.hasFood()) { mateAfter = now() + (++mateTries % 3 ? 5000 : 2 * 60000); if (await hands.ask({ food: true })) { hungry = false; mateAfter = mateTries = 0; for (let k = 0; k < 8 && shared().autoeat?.eatNow && bot.food < 18; k++) if (!await shared().autoeat.eatNow(bot)) break; return; } }
      if (own_.weakAtNight()) { darkSince ||= now(); if (now() - darkSince < 12 * 60000) { set("waiting", "for daylight before it hunts, badly hurt and without food", "info"); await holdSafely(); await nap(4000); return; } }
    } else if (!own_.weakAtNight()) darkSince = 0;
    if (settings().alone && now() >= foodAfter && own_.starving()) {
      if (store_() && gap(bot.entity.position) <= 24 && shared().autoeat?.restock) { set("fetching", "something to eat from the crew's storage"); try { const r = await shared().autoeat.restock(bot, { travel: false, check, skip: theirOvens, say: t => set("fetching", t) }); if (r?.took) { hungry = false; return; } } catch (e) { check(); log("info", `no food from storage: ${e.message}`); } }
      if (gap(bot.entity.position) <= 24 && team.size() > 1 && (now() - bornAt < SETTLE * napScale || hands.hasFood() && mateAfter < now() + 10000)) { set("waiting", "to see whether the others have food with them"); await nap(1500); return; }
      if (mayLeave()) { hungry = false; log("info", "has nothing left to eat, so it gets food first"); try { await onItsOwn([], [], true); } finally { foodAfter = now() + 30000; } return; }
    }
    // Before going out for things: a part of it may stand already. A big build can't be seen whole from one spot, so not over and over.
    if (!project.seen() && gap(bot.entity.position) <= 24 && now() >= lookAt) { lookAt = now() + 60000; set("looking", "comparing the plan with what is there"); await project.survey(at); check(); }
    // From far off nobody knows what stands there. It waits while another bot there looks, or goes home first and looks itself: else it
    // goes out for things the base has had for long (live, 2026-12-31, after a restart).
    if (!project.seen() && settings().alone && gap(bot.entity.position) > 24) {
      if (lookedOver()) { set("waiting", "until another bot has looked over what stands there"); await nap(500); return; }
      const cmd = backCommand(); if (homeFirst < 2 && own() && usable(cmd) && ways().get(id) !== false) { homeFirst++; log("info", `nobody has looked over what stands there yet, so it takes ${cmd} first`); set("going there", `${cmd}, to look what stands there`); if (await teleport(cmd, 3)) return; check(); }
    }
    if (!(gap(bot.entity.position) <= 24 && soonUsed() >= LOAD / 2 && layable() > 0) && await gearUp()) return;   // a load it can lay here comes first
    if (await putKeepsakes()) return;
    const bare = toolsWanted().includes("pickaxe"); if (bare || (!items().some(i => wanted().has(i.name)) && lacksAny())) if (!(now() < shopAfter)) { if (!bare && await sweep()) return; return fetch(); }
    if (now() - toldAt > 20000) { toldAt = now(); tellShort(); }
    if (hungry && store_() && shared().autoeat?.restock) { set("fetching", "something to eat from the crew's storage"); try { const r = await shared().autoeat.restock(bot, { travel: false, check, skip: theirOvens, say: t => set("fetching", t) }); if (r?.took) { hungry = false; return; } } catch (e) { check(); log("info", `no food from storage: ${e.message}`); } }
    if (hungry) { hungry = false; if (own_.points() < 6 && now() >= shopAfter && mayLeave()) { await onItsOwn([], [], true); return; } }
    if (!await getThere()) return;
    if (toMake && await makeAtHome()) return; if (!toMake) team.making?.delete(id);
    if (await deliver()) return;
    if (await cookRaw()) return;
    team.sites.set(id, { bot, name });
    if (!project.seen()) { set("looking", "comparing the plan with what is there"); await project.survey(at); check(); }
    if (slots() <= 1 && settings().alone && await tossJunk()) return;
    if (slots() <= 1 && !settings().alone && mayLeave() && (!home?.has() || travel.depots(id).length)) { const w = wanted(), junk = items().filter(i => !w.has(i.name) && !isTool(i) && plain(i)); if (junk.length && shared().homeDump?.run) { trip = { reason: "full of dug out blocks", done: [] }; return; } }
    const noHelp = () => helperCount() < 4 && !settings().noHelpers && now() >= shopAfter && mayLeave() && (settings().alone ? fillerFor() : fillerNames().some(n => supplies.stock(n) > 0));
    if (!settings().alone && noHelp()) return fetch();
    if (toolsWanted().includes("hoe") && now() >= shopAfter && mayLeave() && project.frontier().some(i => project.want(i).name === "farmland") && !project.frontier().some(i => canDo(i) && !project.claimed(i, id))) return fetch();
    if (await loadingRoom()) return;
    if (await makeWay() || await unstick()) return;
    if (owed.size) await payBack(true); if ((overIt ? !team.ended : !project.frontier().some(i => project.phase(i) <= PHASE.frame)) && await flatten() || await beforeCover() || await offSpot()) return;
    if (await ahead()) return;
    const rush = !mends(); if (!rush && await buildSome()) return;
    if (settings().alone && noHelp()) { if (await sweep()) return; return fetch(); }   // a trip of its own takes long: first whatever can be built without helper blocks
    // The way in comes before the last helper blocks: one bot sees to the door, and only then helps with those. All of them took blocks away
    // for half an hour while the door was the one thing missing.
    if (!overIt && now() >= doorAfter) {
      const l = project.frontier(), way = l.length && l.length < 6 && l.every(i => project.phase(i) === PHASE.last) ? l.filter(i => !project.claimed(i, id) && !canDo(i)) : [];
      if (way.length && !itemsOf(project.want(way[0]), project.registry).some(([n]) => others(n) > 0)) { doorAfter = now() + 180000 * napScale; for (const i of way) project.claim(i, id, 60000); return fetch(); }
    }
    if (await clearLower()) return;
    if (!(now() - team.combed < 10 * 60000) && gap(bot.entity.position) <= 24) { team.combed = now(); await comb(); }
    if (await sweep()) return;
    if (project.cartsLeft().length && await carts.step(cartIo)) return;   // a room's minecart, once all else in it stands
    if (await tidyUp()) return;
    if (rush) { set("waiting", "the others have what is left to place"); await nap(1500); return; }
    if (!project.frontier().length && project.cartsDue().some(c => !carried(c.name) && !others(c.name))) return fetch();
    if (!project.frontier().length) { await project.survey(at); if (project.finished()) return; set("waiting", project.waits() ? "the rest needs things only you can bring" : "the other bots finish their part"); await nap(2000); return; }
    const l = project.frontier(); if (l.every(i => project.apart(i))) {
      idle = now(); if (roomRests() && now() >= shopAfter && shopping().some(x => !x.filler)) return fetch();
      set("waiting", roomRests() ? "for materials for the loading room over the Enderman grinder" : `another bot builds the loading room over the Enderman grinder, ${project.loading.reduce((n, _, k) => n + project.loadingLeft(k).length, 0)} blocks left`); await nap(3000); return;
    }
    // Work is left, but not with what it carries.
    const missing = project.frontier().some(i => !project.claimed(i, id) && !canDo(i));
    if (missing) {
      // Another bot has just that with it: leave it to that bot for a minute.
      const hoe = toolsWanted().length > 0, lack = new Set(project.frontier().filter(i => !canDo(i)).map(i => itemsOf(project.want(i), project.registry)[0]?.[0]));
      if (!hoe && [...lack].every(n => others(n) > 0) && !shopping().some(x => lack.has(x.item))) { patience = patience || now(); if (now() - patience < 25000) { for (const i of project.frontier()) if (!project.claimed(i, id) && !canDo(i)) project.claim(i, id, 0); set("waiting", "the others have what is left to place"); await nap(2500); return; } alone = true; }
      patience = 0; try { return await fetch(); } finally { alone = false; }
    }
    patience = 0;
    if (overIt && now() > dugOut && await getOut()) return;   // it may be the one in the way
    set("waiting", "for a spot to work on"); await nap(1500);
  }
  // A step that never ends: something it waits for doesn't come, whatever that is. Stopping and starting such a bot by hand
  // helped every time, so that is what happens then (index.js asks every few seconds). Any sign of life counts: a step, another
  // text, a block, its bag, its health. Gives back what it hung at, or null.
  let passAt = now(), sign = "", signAt = now(), textAt = now(), text = "";
  function stuck() {
    const t = now(); if (!active || !online() || held() || !bot.entity) { passAt = signAt = textAt = t; return null; }
    const p = bot.entity.position, s = [state.status, state.detail, state.placed, state.dug, Math.round(p.x / 2), Math.round(p.y / 2), Math.round(p.z / 2), Math.round(bot.health ?? 0), bot.food, items().map(i => `${i.type}x${i.count}`).join()].join("|"), what = `${state.status}: ${state.detail}`;
    if (s !== sign) { sign = s; signAt = t; } if (what !== text) { text = what; textAt = t; }
    if (t - Math.max(passAt, signAt) > (/^(cooking|making)$/.test(state.status) ? LIMITS.slow : LIMITS.hangs)) return what;
    // It comes round and round and does nothing: no step, no block, no other text. Waiting is something else.
    if (!/^(waiting|cooking|making|done)$/.test(state.status) && t - signAt > LIMITS.hangs) return what;
    // It does come round, but waits for the same thing all the time: what it remembers may be out of date. Not when only the user can help.
    return state.status === "waiting" && !project.finished() && t - Math.max(textAt, signAt) > LIMITS.waits && !/^(only you|Needs a storage|the crop farm|the rest needs|for daylight)/.test(state.detail) ? what : null;
  }
  async function loop() {
    let errors = 0;
    while (active) {
      if (!online() || held()) { set("waiting", !bot.entity ? "for the bot to connect" : combatBusy() ? "Combat & safety has the bot" : "until it is out of a fall and back"); await nap(1000); continue; }
      const t0 = now(); try { await pass(); passAt = now(); errors = 0; await nap(now() - t0 < 10 ? 50 : 1); }
      catch (e) {
        if (!active || e.cancelled) break; if (e.hold) { await nap(1000); continue; }
        passAt = now(); errors++; project.release(id); set("retrying", e.message); log(errors > 3 ? "warn" : "info", e.message); await nap(Math.min(60000, 1500 * errors * errors));
      }
    }
  }
  let unwatch = () => {};
  // Somebody else puts a block down around the build, so it is theirs and stays: no builder was anywhere near, or somebody who isn't one of
  // the bots was and no bot says it is its own. Only what is seen in the world of the build: its place means nothing in another one.
  const outsider = p => Object.values(bot.players || {}).some(q => q.username && q.username !== bot.username && !isBot(q.username) && q.entity?.position?.distanceTo(p) < 7);
  function putDown(a, b) {
    const p = b.position, away = () => [...team.sites.values()].every(o => !o.bot.entity || o.bot.entity.position.distanceTo(p) > 9); if (a?.boundingBox !== "empty" || b.boundingBox === "empty" || !project.near(p.x, p.y, p.z)) return;
    const w = settings().dimension; if (w && travel?.worldOf && travel.worldOf(bot) !== w || project.isTemp(p.x, p.y, p.z) || project.wantAt(p.x, p.y, p.z)?.name === b.name) return;
    if (FILLER.includes(b.name) && away()) return project.others(p.x, p.y, p.z); if (!outsider(p)) return; const q = p.clone(); setTimeout(() => { if (at?.(q.x, q.y, q.z)?.empty === false && !project.ours.has(q.x, q.y, q.z)) project.others(q.x, q.y, q.z); }, 1500).unref?.();
  }
  const onUpdate = (a, b) => {
    if (!b?.position) return; changed(a, b); arrived(b.position, b.name); astray(a, b); putDown(a, b); const p = b.position, i = project.cellAt(p.x, p.y, p.z); if (at && i >= 0 && project.bp.cells[i]) project.look(i, project.facts.describe(b.stateId), at);
    // A helper block that is gone, for good: what somebody puts there later isn't the bots'.
    if (b.boundingBox !== "empty" || b.name.endsWith("snow")) return; const temp = project.isTemp(p.x, p.y, p.z); if (!temp && (project.wantAt(p.x, p.y, p.z) || !project.ours.has(p.x, p.y, p.z))) return;
    const x = p.clone(); setTimeout(() => { if (!at?.(x.x, x.y, x.z)?.air) return; if (temp) project.dropTemp(x.x, x.y, x.z); if (!project.wantAt(x.x, x.y, x.z)) project.ours.drop(x.x, x.y, x.z); }, 1500).unref?.();
  };
  return {
    start() { if (active) return; active = true; at = project.viewOf(bot); bot.on("blockUpdate", onUpdate); bot.on("death", onDeath); unwatch = ender.watch(bot, { at: (...p) => at(...p), box, back: backCommand, say: t => log("warn", t) }); loop().catch(e => log("error", `base building stopped: ${e.message}`)); },
    stop() { if (active) team.track?.stop(id); active = false; unguard(); unwatch(); for (const a of [...aborts]) a(); for (const n of [...naps]) n(); bot.removeListener?.("blockUpdate", onUpdate); bot.removeListener?.("death", onDeath); project.release(id); for (const o of team.loads?.values() || []) if (o.id === id) o.id = null; inShaft = false; team.climbing?.delete(id); team.sites.delete(id); team.shutIn?.delete(id); team.relief?.delete(id); team.paths.delete(id); team.carrying.delete(id); team.making?.delete(id); try { bot.pathfinder?.setGoal(null); bot.clearControlStates?.(); bot.stopDigging?.(); } catch {} try { shared().gathering?.cancelCollect?.(id); } catch {} },
    stuck, mayLeave, hungry() { if (!settings().alone) return false; hungry = asksFood = true; return true; }, idle: () => active && now() - idle < 12000,
    requestTrip(reason) { return new Promise(done => { if (trip) trip.done.push(done); else trip = { reason: reason || "taking things home", done: [done] }; }); },
    keeps: i => wanted().has(i.name), view: () => { lacks(); return { ...state }; }, whyNot: n => settings().alone ? own_.whyNot(n) : null
  };
}
module.exports = { LIMITS, createRunner };
