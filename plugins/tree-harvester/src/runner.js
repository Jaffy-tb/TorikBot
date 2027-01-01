// One bot cutting trees: find a natural tree, cut it from the bottom up, pick up the wood, go on
// to the next one. The forest is left only when nothing is found in it any more. With a full
// inventory the wood goes home or is sold.
const { key, flat, pretty, ask, Interrupt, createRun } = require("./util");
const T = require("./trees"), P = require("./pack");
const lib = require("./core-lib");
const { createWalking } = require("./walking");
const { sellWood } = require("./selling");
const REACH = 4.4, HOME_RADIUS = 96, MINUTE = 60000;

// opts: { bot, id, config(), store, goals, Movements, shared(), online(), paused(), claims (Map "dimension|tree" -> bot id),
//   kept: { tree, tries, dimension, steps } that outlives this runner, so a tree it was called away from is finished later; keep() saves it,
//   fresh: started by the owner, say(text, kind), log(level, text), finish(message), wait: factor on waiting times }
function createRunner(o) {
  const { bot, id, store, goals, claims, say, log } = o, shared = o.shared || (() => globalThis.TorikBotShared || {}), slow = o.wait ?? 1, kept = o.kept || { steps: new Map() }, keep = o.keep || (() => {});   // steps: blocks it placed and hasn't taken away yet
  const state = { status: "starting", detail: "", logs: 0, trees: 0, delivered: 0, sold: 0, forests: 0, fells: false, since: Date.now() };
  const set = (status, detail = "") => { state.status = status; state.detail = detail; };
  const told = new Map(), tell = (text, kind = "info", every = 5 * MINUTE) => { if (Date.now() - (told.get(text) || 0) < every) return; told.set(text, Date.now()); say(text, kind); };
  const dimension = () => String(bot.game?.dimension || "");
  const pace = (kind, ms) => run.pause(lib.delay(bot, kind, ms));
  const find = (...a) => lib("finder").findBlocks(...a);

  // ---- What gets in the way ----
  let trips = [], wetSince = 0, resting = false, waitingTill = 0;
  const combat = () => shared().combat, eating = () => !!ask(() => shared().autoeat?.isEating?.(id), false);
  const held = () => (bot.torikHold && !ask(() => bot.torikHoldMine?.(), false)) || ["isHiding", "isFleeing", "isEscaping", "isRegearing"].some(f => ask(() => combat()?.[f]?.(id), false));
  const wet = () => { const e = bot.entity; return !!e && (e.isInWater || e.isInLava); };
  function why() {
    if (!bot.entity || !o.online()) return { kind: "away", detail: "the bot isn't in the game" };
    if ((bot.health ?? 20) <= 0) return { kind: "dead", detail: "the bot died" };
    if (held()) return { kind: "hold", detail: "Combat & safety has the bot" };
    if (resting) return null;
    if (bot.entity.isInLava) return { kind: "water", detail: "in lava" };
    if (wet()) { wetSince ||= Date.now(); if (Date.now() - wetSince > 20000) return { kind: "water", detail: "stuck in water" }; } else wetSince = 0;
    if ((bot.health ?? 20) < 8) return { kind: "health", detail: "low health" };
    return null;
  }
  const run = createRun(why), legs = createWalking({ bot, run, goals, Movements: o.Movements, steps: kept.steps, keep, mayEdit: () => o.config().climb && !nearHome() });
  const quietly = async fn => { resting = true; try { return await fn(); } finally { resting = false; wetSince = 0; } };

  // ---- Where the bot is ----
  let homeAsked = { at: 0, near: false };
  function nearHome() {
    if (!bot.entity) return false;
    if (Date.now() - homeAsked.at < 2000) return homeAsked.near;
    const me = bot.entity.position, h = store.places(id).home;
    const near = (!!h && h.dimension === dimension() && me.distanceTo(h) <= HOME_RADIUS) || (ask(() => shared().homeDump?.chestsNear?.(bot, HOME_RADIUS), []) || []).length > 0;
    homeAsked = { at: Date.now(), near };
    return near;
  }
  const spot = () => { const p = bot.entity.position.floored(); return { x: p.x, y: p.y, z: p.z, dimension: dimension() }; };
  let forestSaved = 0;
  function rememberForest(force) { if (!force && Date.now() - forestSaved < 30000) return; forestSaved = Date.now(); store.setPlace(id, "forest", spot()); }
  const inForest = () => { const f = store.places(id).forest; return !!f && f.dimension === dimension() && flat(f, bot.entity.position) <= 160; };

  // To where the trees are. fresh: a new place is wanted, not the old one.
  let lastRtp = 0, leave = !!o.fresh;
  async function toForest() {
    const c = o.config(), me = bot.entity.position;
    if (!leave && inForest() && (!c.rtpCommand || !nearHome())) return true;
    if (c.rtpCommand) {
      const left = c.rtpCooldown * 1000 * slow - (Date.now() - lastRtp);
      if (left > 0) { set("travelling", `waiting to use ${c.rtpCommand} again`); await run.pause(left); }
      set("travelling", c.rtpCommand); lastRtp = Date.now();
      const moved = await quietly(() => lib("teleport").teleportStill(bot, c.rtpCommand, { waitMs: 35000 * Math.max(slow, 0.2), minDistance: 32, interrupted: () => run.stopped || held(), say: tell }));
      run.check();
      if (!moved) { tell(`${c.rtpCommand} didn't move the bot; trying again`, "alert"); set("waiting", `${c.rtpCommand} didn't work`); await rest(30000); return false; }
      await landed();
      homeAsked.at = 0;
    } else {
      const f = store.places(id).forest, d = f && f.dimension === dimension() ? flat(f, me) : Infinity;
      if (f && !leave && d > 160) {
        if (c.returnCommand) {
          set("travelling", c.returnCommand);
          const moved = await quietly(() => lib("teleport").teleportStill(bot, c.returnCommand, { waitMs: 35000 * Math.max(slow, 0.2), interrupted: () => run.stopped || held(), say: tell }));
          run.check(); if (!moved) { tell(`${c.returnCommand} didn't move the bot; trying again`, "alert"); set("waiting", `${c.returnCommand} didn't work`); await rest(30000); return false; }
          await landed();
        } else if (d <= 300) { set("travelling", "back to the forest"); await legs.walk(new goals.GoalNearXZ(f.x, f.z, 8), { ms: 60000 + d * 1000, think: 5000 }); }
        else { tell("the forest is too far to walk back to. Set a return command, or a random teleport command", "alert"); set("waiting", "too far from the forest"); await rest(MINUTE); return false; }
      }
    }
    leave = false; state.forests++; given.clear(); explored = 0; misses = 0; rememberForest(true);
    return true;
  }
  async function landed() { for (let i = 0; i < 40; i++) { if (bot.entity.onGround && bot.blockAt(bot.entity.position.offset(0, -0.5, 0))) return; await run.pause(250); } }
  // Longer waits: a request to go home ends them.
  async function rest(ms) { waitingTill = Date.now() + ms * slow; while (Date.now() < waitingTill && !trips.length) await run.pause(Math.min(500, Math.max(1, waitingTill - Date.now()))); }

  // ---- Looking for trees ----
  const given = new Map();   // tree -> when it was given up
  let explored = 0, misses = 0, heading = Math.floor(Math.random() * 4);
  const claimOf = t => `${dimension()}|${t.key}`, taken = t => claims.has(claimOf(t)) && claims.get(claimOf(t)) !== id;
  const names = () => { const w = o.config().wood; return w.length ? new Set(w.map(s => `${s}_log`)) : T.LOGS; };
  async function nextTree() {
    for (const [k, at] of given) if (Date.now() - at > 15 * MINUTE) given.delete(k);
    const look = () => T.scan(bot, find, { radius: o.config().radius, names: names(), check: run.check, max: 8,
      skip: t => given.has(t.key) || taken(t) || !legs.allowed(t.root) });
    let r = await look();
    // The world around a fresh landing comes in bit by bit, so once more before it counts as empty.
    if (!r.trees.length) { await run.pause(2000 * slow); r = await look(); }
    state.found = r.trees.length;
    // The nearest root, but one far above or below counts as further away.
    const me = bot.entity.position, far = t => flat(t.root, me) + 2 * Math.abs(t.root.y - me.y);
    // Another bot may have picked one while this one was still looking. Taken here, in the same moment as the choice.
    const t = r.trees.filter(t => !taken(t)).sort((a, b) => far(a) - far(b))[0] || null;
    if (t) claims.set(claimOf(t), id);
    return t;
  }
  // The tree it was called away from. With its lower logs gone it no longer looks like a tree.
  function halfDone() {
    const t = kept.tree; if (!t) return null;
    if (kept.tries < 5 && kept.dimension === dimension() && flat(t.root, bot.entity.position) <= 64 && !taken(t) && (t.logs.some(p => still(t, p)) || legs.steps.size)) return t;
    kept.tree = null; legs.steps.clear(); keep(); return null;
  }
  async function nothingHere() {
    const c = o.config();
    set("searching", "no tree in sight, looking a bit further");
    if (explored >= 3 && c.rtpCommand) { log("info", "nothing left to cut here, on to another forest"); leave = true; return; }
    explored++;
    const step = Math.min(40, c.radius), from = bot.entity.position.clone();
    for (let i = 0; i < 4; i++) {
      const [x, z] = [[1, 0], [0, 1], [-1, 0], [0, -1]][(heading + i) % 4], me = bot.entity.position;
      try { await legs.walk(new goals.GoalNearXZ(Math.floor(me.x + x * step), Math.floor(me.z + z * step), 4), { ms: 40000 }); }
      catch (e) { run.rethrow(e); }
      if (flat(from, bot.entity.position) > step / 3) { heading = (heading + i) % 4; return; }
    }
    if (c.rtpCommand) { leave = true; return; }
    set("waiting", "no trees around here, and no way on from here"); await rest(MINUTE);
  }

  // ---- Cutting ----
  const eye = () => bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  const inReach = p => eye().distanceTo(p.offset(0.5, 0.5, 0.5)) <= REACH;
  const underFeet = p => { const f = bot.entity.position; return p.y === Math.floor(f.y - 0.1) && Math.abs(p.x + 0.5 - f.x) < 0.8 && Math.abs(p.z + 0.5 - f.z) < 0.8; };
  const still = (t, p) => T.nameAt(bot, p) === t.name && !legs.steps.has(key(p));
  async function hold(item) {
    for (let i = 0; eating() && i < 60; i++) await run.pause(250);
    if (!item) return true;
    if (bot.heldItem && bot.heldItem.slot === item.slot) return true;
    try { await run.race(bot.equip(item, "hand")); await pace("click", 150); } catch (e) { run.rethrow(e); return false; }
    return bot.heldItem?.name === item.name;
  }
  let axeNote = 0;
  // Something to cut with. By hand works too, unless only one axe will do. False: not now.
  async function takeAxe() {
    const a = P.chooseAxe(bot, o.config());
    if (a) return hold(a.item);
    if (o.config().axeOnly) return false;
    if (Date.now() - axeNote > 30 * MINUTE) { axeNote = Date.now(); say("no axe, so it cuts by hand, which is slow", "info"); }
    return true;
  }
  // Breaks one block, and believes it only when it is still gone a moment later.
  async function breakBlock(b) {
    const p = b.position, ms = (Number(ask(() => bot.digTime(b), 3000)) || 3000) + 5000; let timer;
    for (let i = 0; i < 10 && !bot.entity.onGround && !bot.entity.isInWater; i++) await run.pause(50);
    try { await run.race(Promise.race([bot.dig(b, true), new Promise((_, no) => { timer = setTimeout(() => no(new Error("the dig never ended")), ms); })])); }
    catch (e) { try { bot.stopDigging(); } catch {} run.rethrow(e); lib.report(bot, "dig-failed", e.message); return false; }
    finally { clearTimeout(timer); }
    await pace("verify", 200);
    return T.nameAt(bot, p) !== b.name;
  }
  // The block a look at p ends at.
  function sight(p) {
    const from = eye(), to = p.offset(0.5, 0.5, 0.5), dir = to.minus(from), d = dir.norm();
    return ask(() => bot.world.raycast(from, dir.scaled(1 / d), d + 0.5)) || null;
  }
  // Leaves in front of a log are cleared, never anything else. True when the log can be seen.
  async function clearView(t, p) {
    for (let i = 0; i < 8; i++) {
      const hit = sight(p); if (!hit || hit.position.equals(p)) return true;
      if (!T.isLeaf(hit.name) || !T.grown(hit) || !o.config().climb || nearHome() || !legs.allowed(hit.position) || !inReach(hit.position)) return false;
      set("cutting", "clearing leaves");
      if (!(await breakBlock(hit))) return false;
    }
    return false;
  }
  const standBy = p => Object.assign(new goals.GoalNear(p.x, p.y, p.z, 2), {
    isEnd: n => Math.hypot(n.x - p.x, n.y + 1.12 - p.y, n.z - p.z) <= REACH - 0.5 && !(n.x === p.x && n.z === p.z && n.y > p.y) });
  async function approach(p) {
    let problem = "no way to it";
    for (const climb of o.config().climb && !nearHome() ? [false, true] : [false]) {
      try { await legs.walk(standBy(p), { climb, ms: climb ? 60000 : 15000 + bot.entity.position.distanceTo(p) * 1200, think: climb ? 3000 : 1500 }); }
      catch (e) { run.rethrow(e); problem = e.message; }
      if (inReach(p)) return true;
    }
    state.lastProblem = problem;
    return false;
  }
  let feller = { axe: "", tests: 0 };
  async function harvest(t) {
    const claim = claimOf(t), bad = new Map(), startLogs = t.logs.length; let cut = 0;
    claims.set(claim, id); kept.tries = kept.tree === t ? kept.tries + 1 : 0; kept.tree = t; kept.dimension = dimension(); keep();
    try {
      set("cutting", `${pretty(t.name.replace("_log", ""))} with ${startLogs} logs`);
      for (let turns = 0; turns < startLogs * 3; turns++) {
        run.check(); if (trips.length) break;
        const left = t.logs.filter(p => still(t, p)), open = left.filter(p => (bad.get(key(p)) || 0) < 2);
        const limit = o.config().logLimit; if (!open.length || (limit && state.logs >= limit)) break;
        if (full()) { if (!(await makeRoom())) break; if (!inForest() || nearHome()) break; continue; }
        if (T.danger(bot, open)) { log("info", "leaving a tree alone: fire, lava or water got to it"); break; }
        const me = bot.entity.position, close = open.filter(p => inReach(p) && !underFeet(p)).sort((a, b) => a.y - b.y || a.distanceTo(me) - b.distanceTo(me));
        const p = close[0] || open.sort((a, b) => a.y - b.y || a.distanceTo(me) - b.distanceTo(me))[0];
        const miss = (all = false) => { bad.set(key(p), (bad.get(key(p)) || 0) + (all ? 2 : 1)); if (all) for (const q of open) if (q.y > p.y && q.y > me.y + 3) bad.set(key(q), 2); };
        if (!close.length) {
          // Wood lying around is building material for the way up.
          if (cut && p.y > me.y + 3) await collect(t);
          set("cutting", "going to the next log");
          if (!(await approach(p)) || underFeet(p)) { miss(true); continue; }
        }
        if (!(await takeAxe())) { if (o.config().axeOnly) break; await run.pause(500); miss(); continue; }
        if (!(await clearView(t, p))) {
          const hit = sight(p);
          // Another log of the same tree is in front: that one first.
          if (hit && t.logs.some(q => q.equals(hit.position)) && still(t, hit.position) && !underFeet(hit.position) && inReach(hit.position)) { if (await cutLog(t, hit.position)) { cut++; continue; } }
          miss(); if (close.length && (bad.get(key(p)) || 0) === 1) { try { await legs.walk(new goals.GoalGetToBlock(p.x, p.y, p.z), { climb: o.config().climb && !nearHome(), ms: 15000 }); } catch (e) { run.rethrow(e); } }
          continue;
        }
        if (await cutLog(t, p)) cut++; else miss();
      }
      const left = t.logs.filter(p => still(t, p)).length;
      if (!left) { state.trees++; given.delete(t.key); } else if (!trips.length) given.set(t.key, Date.now());
      if (cut || legs.steps.size) { misses = 0; explored = 0; rememberForest(); await getDown(t); await clearSteps(t); await collect(t); }
      else if (left && !trips.length && ++misses >= 5) { misses = 0; log("info", `none of the trees here can be reached (${state.lastProblem || "no way to them"})`); if (o.config().rtpCommand) leave = true; else { set("waiting", "can't reach the trees here"); await rest(MINUTE); } }
      if (!trips.length) { kept.tree = null; keep(); }
    } finally { if (claims.get(claim) === id) claims.delete(claim); }
  }
  async function cutLog(t, p) {
    const b = bot.blockAt(p, false); if (!b || b.name !== t.name || !legs.allowed(p)) return false;
    // The bot must have the axe in its hand, not what another plugin put there meanwhile.
    if (!(await takeAxe())) return false;
    set("cutting", pretty(t.name));
    const before = t.logs.filter(q => still(t, q)).length;
    if (!(await breakBlock(b))) return false;
    state.logs++;
    // Some servers have axes that fell the whole tree. Look for that with the first cuts of an axe,
    // and with such an axe give the rest time to fall.
    const axe = bot.heldItem ? `${bot.heldItem.name}|${bot.heldItem.slot}` : "";
    if (feller.axe !== axe) { feller = { axe, tests: 0 }; state.fells = false; }
    if (before > 1 && (state.fells || feller.tests < 3)) {
      feller.tests++;
      let last = before - 1, quiet = Date.now(); const began = Date.now(), patience = 1200;
      while (last && Date.now() - quiet < patience && Date.now() - began < 5000) {
        await run.pause(150);
        const now = t.logs.filter(q => still(t, q)).length;
        if (now < last) { state.logs += last - now; globalThis.TorikBotShared?.tally?.(o.id, "mined", t.name, last - now); last = now; quiet = Date.now(); if (!state.fells) { state.fells = true; log("info", "this axe fells whole trees"); } }
      }
    }
    return true;
  }
  // Back to the ground, taking its own steps along.
  async function getDown(t) {
    legs.forgetGone();
    for (let i = 0; i < 48; i++) {
      const at = bot.entity.position.offset(0, -0.5, 0).floored(); if (!legs.steps.has(key(at))) break;
      const b = bot.blockAt(at, false); if (!b || b.boundingBox !== "block") break;
      set("cutting", "climbing down");
      if (T.LOGS.has(b.name)) { if (!(await takeAxe())) break; }
      const y = bot.entity.position.y; if (!(await breakBlock(b))) break;
      legs.steps.delete(key(at)); for (let k = 0; k < 20 && (bot.entity.position.y > y - 0.5 || !bot.entity.onGround); k++) await run.pause(50);
    }
    if (bot.entity.position.y > t.root.y + 2.5) { try { await legs.walk(new goals.GoalNear(t.root.x, t.root.y, t.root.z, 3), { climb: o.config().climb && !nearHome(), ms: 30000, think: 3000 }); } catch (e) { run.rethrow(e); } }
  }
  // Steps left standing beside the way down, the highest first.
  async function clearSteps(t) {
    for (let i = 0; i < 40 && legs.steps.size && !trips.length; i++) {
      legs.forgetGone();
      const [k, p] = [...legs.steps].sort((a, b) => b[1].y - a[1].y)[0] || []; if (!k) break;
      const b = bot.blockAt(p, false); set("cutting", "taking its steps away");
      if (!b || flat(p, bot.entity.position) > 48 || nearHome()) { legs.steps.delete(k); continue; }
      if ((!inReach(p) || underFeet(p)) && !(await approach(p))) { legs.steps.delete(k); continue; }
      if (underFeet(p)) { await getDown(t); continue; }
      if (T.LOGS.has(b.name)) await takeAxe();
      if (!(await breakBlock(b)) && T.nameAt(bot, p) === b.name) legs.steps.delete(k);
    }
    keep();
  }

  // ---- Picking up ----
  const itemOf = e => { const i = ask(() => e.getDroppedItem()); if (i?.name) return i.name; for (const m of Object.values(e.metadata || {})) { const n = m && typeof m === "object" ? bot.registry.items[m.itemId ?? m.id]?.name : null; if (n) return n; } return null; };
  async function collect(t) {
    const tried = new Set(); await pace("wait", 300);
    for (let i = 0; i < 16 && P.free(bot) > 0; i++) {
      const me = bot.entity.position;
      const e = Object.values(bot.entities).filter(e => e.name === "item" && e.position && !tried.has(e.id) && T.LOGS.has(itemOf(e)) && e.position.y < me.y + 2 && e.position.distanceTo(me) < 20
        && t.logs.some(p => flat(p, e.position) < 6) && !T.WET.test(T.nameAt(bot, e.position.floored()))).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
      if (!e) return;
      tried.add(e.id); set("cutting", "picking up the wood");
      const p = e.position.floored();
      if (me.distanceTo(e.position) > 1) try { await legs.walk(new goals.GoalNear(p.x, p.y, p.z, 0), { ms: 8000, think: 800 }); } catch (err) { run.rethrow(err); }
      await pace("wait", 200);
    }
  }

  // ---- A full inventory ----
  const wood = () => P.count(bot, P.isWood);
  // Logs that still fit into a started stack don't count as room: the next tree may be another kind.
  const full = () => P.free(bot) <= o.config().freeSlots;
  async function tossJunk() {
    const list = P.junk(bot, o.config()); if (!list.length || nearHome()) return 0;
    let n = 0; set("cutting", "throwing away what isn't wood");
    for (const i of list) { try { await run.race(bot.clickWindow(i.slot, 1, 4)); n++; await pace("click", 150); } catch (e) { run.rethrow(e); break; } }
    return n;
  }
  let sellAgain = 0, homeAgain = 0;
  // True when there is room again.
  async function makeRoom() {
    await tossJunk(); if (!full()) return true;
    const c = o.config();
    if (c.output === "sell" && Date.now() >= sellAgain) {
      set("selling", c.sellCommand);
      const r = await sellWood(bot, { command: c.sellCommand, run, refused: store.refused, refuse: store.refuse, say: tell });
      state.sold += r.sold; if (r.sold) log("info", `sold ${r.sold} logs`);
      if (r.problem) { sellAgain = Date.now() + 10 * MINUTE; tell(`${r.problem}. Trying again in 10 minutes; until then the wood goes home`, "alert"); }
      if (!full()) return true;
    }
    if (Date.now() < homeAgain) { set("waiting", state.homeProblem || "the wood couldn't be put away"); await rest(homeAgain - Date.now()); if (trips.length) return false; }
    await goHome("the inventory is full");
    if (full()) { tell("it still has no room after unloading. What it keeps fills the inventory", "alert"); homeAgain = Date.now() + 5 * MINUTE; return false; }
    return true;
  }
  async function goHome(reason) {
    const h = shared().homeDump; if (!h?.run) throw new Error("bringing wood home needs TorikBot 1.1 or newer");
    await tossJunk();
    set("going home", reason);
    try {
      // While Drop inventory walks the bot, only a stop, a disconnect or Combat ends it.
      const r = await quietly(() => run.race(h.run(id, bot, reason, { dump: i => P.isWood(i), travel: !P.chooseAxe(bot, o.config()) })));
      state.delivered += r.stored || 0; homeAgain = 0; state.homeProblem = null;
      store.setPlace(id, "home", spot()); homeAsked.at = 0;
      await fetchAxe();
      return r;
    } catch (e) { run.rethrow(e); state.homeProblem = `couldn't put the wood away: ${e.message}`; homeAgain = Date.now() + 2 * MINUTE; tell(state.homeProblem, "alert"); throw Object.assign(new Error(state.homeProblem), { told: true }); }
  }
  // An axe without anything special about it, the best there is. The others are somebody's gear.
  async function fetchAxe() {
    if (P.chooseAxe(bot, o.config()) || o.config().axeOnly) return;
    const api = shared().storage; if (!api?.sources) return;
    const by = { goals, walk: (goal, _what, ms) => legs.walk(goal, { ms: ms || 60000 }), check: run.check, say: () => {}, by: "tree harvester" };
    try {
      await quietly(async () => {
        if (api.refresh) await api.refresh(bot, by);
        for (const m of ["netherite", "diamond", "iron", "stone"]) {
          const item = `${m}_axe`; if (ask(() => shared().jobs?.kits?.claims?.(item), false) || !(ask(() => api.sources(item), []) || []).length) continue;
          const r = await run.race(lib("trade").chests.takeFromNetwork(bot, { api, item, need: 1, keepFree: 0, ...by }));
          if (r.got) { say(`took a ${pretty(item)} along`, "info"); return; }
        }
      });
    } catch (e) { run.rethrow(e); log("info", `no axe from the chests: ${e.message}`); }
  }

  // ---- Health ----
  async function eat() {
    if (eating()) { await run.pause(1000); return false; }
    if (shared().autoeat?.eatNow) return !!(await run.race(shared().autoeat.eatNow(bot, { lowHealth: true })).catch(e => { run.rethrow(e); return false; }));
    const f = bot.food < 20 ? P.food(bot) : null; if (!f || !(await hold(f))) return false;
    try { await run.race(bot.consume()); return true; } catch (e) { run.rethrow(e); return false; }
  }
  async function recover() {
    set("resting", "getting its health back");
    await quietly(async () => { for (let i = 0; i < 90 && (bot.health ?? 20) < 16; i++) { run.check(); if (!(await eat())) await run.pause(1000); } });
  }
  async function getOut(detail) {
    set("travelling", `${detail}: getting out`);
    await quietly(async () => {
      const c = o.config();
      if (!bot.entity.isInLava) { try { const f = store.places(id).forest; await legs.walk(f && f.dimension === dimension() && flat(f, bot.entity.position) < 100 && flat(f, bot.entity.position) > 6 ? new goals.GoalNear(f.x, f.y, f.z, 4) : dryGoal(), { ms: 20000, think: 3000 }); } catch (e) { run.rethrow(e); } }
      if (wet() && c.rtpCommand) { lastRtp = Date.now(); if (await lib("teleport").teleportStill(bot, c.rtpCommand, { waitMs: 35000 * Math.max(slow, 0.2), minDistance: 32, interrupted: () => run.stopped || held() })) { await landed(); leave = false; given.clear(); rememberForest(true); } }
      else if (wet()) await run.pause(5000 * slow);
    });
  }
  const dryGoal = () => { const me = bot.entity.position.clone(); return Object.assign(new goals.GoalNear(me.x, me.y, me.z, 1), { heuristic: () => 0, isEnd: n => !T.WET.test(T.nameAt(bot, me.offset(n.x - me.x, n.y - me.y, n.z - me.z).floored())) && !T.WET.test(T.nameAt(bot, me.offset(n.x - me.x, n.y - 1 - me.y, n.z - me.z).floored())) }); };

  // ---- The work ----
  function answer(result) { for (const t of trips.splice(0)) t(result); }
  async function round() {
    const c = o.config();
    if (trips.length) {
      try { const r = await goHome(tripReason); answer({ ok: true, message: r.message, left: r.left || 0 }); }
      catch (e) { if (e instanceof Interrupt && e.kind !== "stop") throw e; answer({ ok: false, message: e.message }); throw e; }
      return;
    }
    if (c.logLimit && state.logs >= c.logLimit) {
      if (wood() && c.output === "home") await goHome("the log limit is reached"); else if (wood()) { const r = await sellWood(bot, { command: c.sellCommand, run, refused: store.refused, refuse: store.refuse, say: tell }); state.sold += r.sold; }
      finished = true; o.finish(`cut ${state.logs} logs`); return;
    }
    if (c.axeOnly && !P.chooseAxe(bot, c)) { tell(`waiting for "${c.axeName}": give it to the bot`, "alert", 30 * MINUTE); set("waiting", `for the axe "${c.axeName}"`); await rest(10000); return; }
    if (bot.food < 14 && !shared().autoeat) await eat();
    if (full() && !(await makeRoom())) return;
    if (!(await toForest())) return;
    set("searching", "looking for trees");
    const t = halfDone() || await nextTree();
    if (t) await harvest(t); else await nothingHere();
    if (P.junk(bot, c).length > 3) await tossJunk();
  }
  let active = false, finished = false, tripReason = "", done = Promise.resolve();
  async function loop() {
    while (active && !finished) {
      try { const r = why(); if (r) throw new Interrupt(r.kind, r.detail); await round(); }
      catch (e) {
        if (run.stopped) break;
        legs.halt();
        const wait = ms => new Promise(res => setTimeout(res, ms * slow));
        try {
          if (e.kind === "health") await recover();
          else if (e.kind === "water") await getOut(e.message);
          else if (e instanceof Interrupt) { set("waiting", e.message); await wait(1000); }
          else { set("waiting", e.message); if (!e.told) { log("warn", `${e.message}; going on in 15 seconds`); tell(e.message, "alert"); } await wait(15000); }
        } catch (again) { if (run.stopped) break; if (!(again instanceof Interrupt)) log("warn", again.message); await wait(1000); }
      }
    }
  }
  return {
    state, bot,
    start() { active = true; run.begin(); done = loop(); },
    async stop(message = "stopped") { active = false; run.stop(); legs.restore(); set("stopped"); answer({ ok: false, message }); await done; legs.restore(); for (const [k, v] of claims) if (v === id) claims.delete(k); },
    // Bring the wood home now. Resolves with { ok, message, left }.
    requestTrip(reason = "you asked it to") { tripReason = reason; return new Promise(res => trips.push(res)); },
    view: () => ({ ...state, wood: bot.entity ? wood() : 0, empty: bot.inventory ? P.free(bot) : null, axe: ask(() => { const a = P.chooseAxe(bot, o.config()); return a && { name: a.item.customName ? pretty(a.item.name) : pretty(a.item.name), named: a.named }; }) })
  };
}
module.exports = { createRunner };
