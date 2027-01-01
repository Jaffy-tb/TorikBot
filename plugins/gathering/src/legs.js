// Walking, with the pathfinder library. A few fixed sets of rules, built once per connection
// (building them is slow), and a shared thinking budget: the more bots plan at once, the
// less each may think per game tick.
const { Vec3 } = require("vec3");
const { Interrupt, across, between, ask } = require("./util");
const { HARMFUL, LEAVE_ALONE, LOOSE, isTreeBlock } = require("./terrain");
const { BUILDING } = require("./pack");
const { heldByOther } = require("./hold");
const { createTable, LAVA, TREE } = require("./cells");

const planning = new Set();
const TICK_BUDGET_MS = 18;
function shareThinking() {
  const each = Math.max(2, Math.floor(TICK_BUDGET_MS / Math.max(1, planning.size)));
  for (const pf of planning) pf.tickTimeout = each;
}
const NOT_HOSTILE = new Set(["enderman", "piglin", "zombified_piglin"]);   // a piglin only while the bot wears gold, see createFoes
const isHostile = e => !!e && !NOT_HOSTILE.has(e.name) && (e.type === "hostile" || e.kind === "Hostile mobs");
const CROWDED = 30, FORBIDDEN = 1000;   // the library drops moves that cost more than 100

// Route planning asks the same few questions about the same places over and over.
const stepTable = createTable(), breakTable = createTable();

function createLegs({ bot, run, cfg, goals, Movements, terrain, foes, noEdits }) {
  const pf = bot.pathfinder;
  const before = pf ? { movements: pf.movements, think: pf.thinkTimeout, tick: pf.tickTimeout } : null;
  const own = new WeakSet();     // rules made here, as opposed to those added by others
  const rules = new Map(), look = terrain.look;
  let used = false;

  // How close mobs and spawners are to a place: 0 is far enough from all of them.
  function mobsAt(x, y, z) {
    const near = foes.near; let cost = 0;
    for (let i = 0; i < near.length; i++) {
      const f = near[i], dx = f.position.x - x, dy = f.position.y - y, dz = f.position.z - z, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < f.keep * f.keep) cost += (f.keep - Math.sqrt(d2)) * 3;
    }
    return cost;
  }

  // plain: just walks · work: may dig through and bridge · home: plain, but gentler falls
  // tree: only breaks leaves and logs, to get down
  function build(kind) {
    const m = new Movements(bot), reg = bot.registry;
    m.canDig = kind === "work" || kind === "tree";
    m.allow1by1towers = kind === "work";
    m.allowParkour = false;
    m.allowSprinting = true;
    m.canOpenDoors = false;
    m.maxDropDown = kind === "home" ? 2 : 3;
    m.infiniteLiquidDropdownDistance = false;
    m.digCost = 3; m.placeCost = 4; m.liquidCost = 3; m.entityCost = 1;
    m.scafoldingBlocks = kind === "work" ? [...BUILDING].map(n => reg.itemsByName[n]?.id).filter(x => x !== undefined) : [];
    for (const b of reg.blocksArray || Object.values(reg.blocksByName)) {
      if (b.name === "nether_portal" || (HARMFUL.test(b.name) && cfg.avoidDanger)) m.blocksToAvoid.add(b.id);
      if (LEAVE_ALONE.test(b.name) || b.name === "obsidian") m.blocksCantBreak.add(b.id);   // obsidian takes longer than any way round, and may be a portal
      if (LOOSE.test(b.name)) m.gravityBlocks.add(b.id);
      if (kind === "tree" && !isTreeBlock(b.name)) m.blocksCantBreak.add(b.id);
    }
    if (m.canDig) {
      const breaking = breakTable(b => noEdits(b.position) || !terrain.safeToOpen(b) ? FORBIDDEN : 0);
      m.exclusionAreasBreak.push(b => b?.position ? breaking(b) : 0);
    }
    if (kind === "work") m.exclusionAreasPlace.push(b => b?.position && noEdits(b.position) ? FORBIDDEN : 0);
    const stepping = stepTable(b => {
      const { x, y, z } = b.position;
      let cost = 0;
      if (cfg.avoidDanger) {
        // Beside or above lava is out of the question.
        if ((look(x + 1, y, z) | look(x - 1, y, z) | look(x, y, z + 1) | look(x, y, z - 1) | look(x, y - 1, z) | look(x, y - 2, z)) & LAVA) return FORBIDDEN;
        // Many mobs together make a place worse, but never so bad that no way is left at all.
        cost += Math.min(CROWDED, mobsAt(x, y, z));
      }
      if (kind !== "tree" && look(x, y - 1, z) & TREE) cost += 6;
      return cost;
    }, foes.follow);
    m.exclusionAreasStep.push(b => b?.position ? stepping(b) : 0);
    for (const list of [m.exclusionAreasBreak, m.exclusionAreasStep, m.exclusionAreasPlace]) for (const rule of list) own.add(rule);
    return m;
  }
  function rulesFor(kind) {
    if (!rules.has(kind)) rules.set(kind, build(kind));
    return rules.get(kind);
  }

  // Zones adds its rules when a rules object is handed to the pathfinder: do that once.
  let shown = false;
  function withOthersRules() {
    const m = rulesFor("work");
    if (!shown && pf) { shown = true; const now = pf.movements; pf.setMovements(m); if (now) pf.setMovements(now); }
    return m;
  }

  // Stops the bot, but leaves it alone when it is on its way for another plugin, unless told
  // to clear that up as well.
  let going = null;
  const taken = () => !!pf?.goal && pf.goal !== going || (heldByOther(bot) && pf?.goal !== going);
  const halt = (everything = false) => {
    if (heldByOther(bot)) return;   // whoever holds it has stopped all of this already, and may be digging or swimming now
    if (!everything && taken()) return;
    try { pf?.setGoal(null); } catch {}
    try { bot.stopDigging?.(); } catch {}
    try { bot.clearControlStates?.(); } catch {}
  };

  // Going straight up, the route planner places the block under the bot as soon as it has left the
  // ground. That is too low still: the server finds the bot in the way and refuses, over and over.
  // So wait until the bot is above the new block and the server has heard so. Only during a walk of its own.
  function placeInTime() {
    const had = Object.prototype.hasOwnProperty.call(bot, "placeBlock"), place = bot.placeBlock;
    if (typeof place !== "function") return null;
    const mine = async (under, face, ...rest) => {
      const me = bot.entity.position, below = face.y === 1 && Math.abs(under.position.x + 0.5 - me.x) < 0.8 && Math.abs(under.position.z + 0.5 - me.z) < 0.8;
      if (!below) return place.call(bot, under, face, ...rest);
      const tick = () => new Promise(done => { const t = setTimeout(done, 150); bot.once("physicsTick", () => { clearTimeout(t); done(); }); });
      const high = () => bot.entity.position.y >= under.position.y + 2;
      for (let i = 0; i < 12 && !high(); i++) await tick();
      if (!high()) throw new Error("no room to jump");
      await tick();   // a height reaches the server at the end of its tick
      return place.call(bot, under, face, ...rest);
    };
    bot.placeBlock = mine;
    return () => { if (bot.placeBlock !== mine) return; if (had) bot.placeBlock = place; else delete bot.placeBlock; };
  }

  // Walk to a goal. Throws Interrupt when the job is interrupted, else an Error when it can't.
  async function walk(goal, { kind = "plain", ms = 60000, think = 3000, maxDrop } = {}) {
    run.check();
    if (!pf) throw new Error("no pathfinder");
    if (heldByOther(bot)) throw new Interrupt("held", "Combat & safety has the bot");
    const m = rulesFor(kind);
    m.maxDropDown = maxDrop ?? (kind === "home" ? 2 : 3);
    foes.refresh();
    m.allowSprinting = !terrain.onTree();   // up there a run easily ends beyond the edge
    if (pf.movements !== m) pf.setMovements(m);
    used = true;
    pf.thinkTimeout = think;
    planning.add(pf); shareThinking();
    let timer;
    const undo = kind === "work" ? placeInTime() : null;
    ms = Math.max(ms, think * 4);   // planning may share its time with other bots
    // The planner also calls it arrived when the place one block above the bot would do, so it
    // stops one block below a log it still can't reach. (Places on a route carry `toBreak`, that one doesn't.) Only half a block (a slab, snow) is fine.
    // And a route found in several goes has its places moved to the middle of their blocks in between
    // (7 becomes 7.5), which can put one within range that isn't. The bot then arrives, but never
    // counts as arrived, and stands there until the time is up. So ask about whole blocks.
    if (typeof goal.isEnd === "function") {
      const isEnd = goal.isEnd;
      goal.isEnd = n => (!n.toBreak && n.y > bot.entity.position.y + 0.6 ? false : isEnd.call(goal, Number.isInteger(n.x) && Number.isInteger(n.z) ? n : new Vec3(Math.floor(n.x), Math.floor(n.y), Math.floor(n.z))));
    }
    try {
      going = goal;
      const walking = pf.goto(goal);
      walking.catch(() => {});
      await run.race(Promise.race([walking, new Promise((_, no) => { timer = setTimeout(() => no(new Error("walking took too long")), ms); })]));
    } finally {
      clearTimeout(timer); undo?.(); planning.delete(pf); shareThinking(); halt(); going = null;
    }
  }
  const timeFor = p => 60000 + Math.round(across(bot.entity.position, p) * 1500);

  // A few tries for long walks: a path is often found only in stretches.
  async function walkFar(p, { range = 1, tries = 4, kind = "plain" } = {}) {
    let problem;
    for (let i = 0; i < tries; i++) {
      const from = bot.entity.position.clone();
      try {
        // A long way in the open: with an elytra, if Settings lets it glide (core rc.192), and the rest on foot.
        if (kind !== "work" && await bot.torikElytra?.trip?.(p, { interrupted: run.interrupted })) i = 0;
        await walk(p.y === null || p.y === undefined ? new goals.GoalNearXZ(p.x, p.z, range) : new goals.GoalNear(p.x, p.y, p.z, range), { kind, ms: timeFor(p), think: 5000 });
        return;
      } catch (e) {
        if (e instanceof Interrupt) throw e;
        problem = e;
        if (between(from, bot.entity.position) < 2 && i > 0) break;
        await run.pause(1000);
      }
    }
    throw problem;
  }

  return {
    walk, walkFar, halt, timeFor,
    // Zones and other plugins add their keep-out rules to the rules object; self-made tunnels ask here.
    // A rule that fails gives no answer, and without an answer the bot keeps out.
    // Lava and what others forbid always count. A few mobs around the bot don't lock it in: it may
    // go wherever they are no closer than where it stands now, and digging on is a way out as well.
    forbidden(p) {
      if (!(ask(() => withOthersRules().exclusionStep(terrain.at(p) || { position: p }), 100) < 40)) return true;
      if (!cfg.avoidDanger) return false;
      const mobs = mobsAt(p.x, p.y, p.z); if (mobs < 40) return false;
      const me = bot.entity.position.floored();
      return mobs > mobsAt(me.x, me.y, me.z) + 3;
    },
    // Blocks others say must stay (a farm, a protected area), whatever this plugin thinks of them.
    guarded(p) {
      const m = withOthersRules(), b = terrain.at(p) || { position: p };
      return m.exclusionAreasBreak.some(rule => !own.has(rule) && !(ask(() => rule(b), 100) < 100));
    },
    mayPlace(p) { return !noEdits(p) && !this.guarded(p) && ask(() => withOthersRules().exclusionPlace(terrain.at(p) || { position: p }), 100) < 100; },
    mayEdit: p => !noEdits(p) && ask(() => withOthersRules().exclusionBreak(terrain.at(p)), 100) < 100,
    // Straight at a point with the movement keys, jumping or swimming up: for lava, water and
    // other places the pathfinder won't start from. Stops when arrived() or after ms.
    async push(p, arrived, { ms = 4000, jump = true, sprint = false } = {}) {
      const end = Date.now() + ms;
      try {
        while (Date.now() < end && !arrived()) {
          run.check();
          if (heldByOther(bot)) throw new Interrupt("held", "Combat & safety has the bot");
          await bot.lookAt(new Vec3(p.x + 0.5, p.y + 1.2, p.z + 0.5), true);
          const flat = Math.hypot(p.x + 0.5 - bot.entity.position.x, p.z + 0.5 - bot.entity.position.z);
          bot.setControlState("forward", flat > 0.25); bot.setControlState("jump", typeof jump === "function" ? jump() : jump); bot.setControlState("sprint", sprint);
          await run.pause(100);
        }
      } finally { if (!pf?.goal && !heldByOther(bot)) try { bot.clearControlStates(); } catch {} }
      return arrived();
    },
    // Walk straight along [x, z] with the movement keys, only as far as the caller has said
    // is fine, while the caller digs on. upTo(cell) moves that limit; stop() lets go of the keys.
    stride(from, [x, z]) {
      let limit = 0, timer = null;
      const along = () => (bot.entity.position.x - from.x - 0.5) * x + (bot.entity.position.z - from.z - 0.5) * z;
      const aside = () => (bot.entity.position.x - from.x - 0.5) * z + (bot.entity.position.z - from.z - 0.5) * x;
      const yaw = Math.atan2(-x, -z);
      const release = () => { if (heldByOther(bot)) return; bot.setControlState("forward", false); bot.setControlState("sneak", false); };
      const tick = () => {
        if (run.interrupted() || heldByOther(bot) || pf?.goal) return stop();
        // Lava may have run in since the way ahead was checked.
        const a = bot.entity.position.floored();
        if ((look(a.x + x, a.y, a.z + z) | look(a.x + x, a.y - 1, a.z + z)) & LAVA) return stop();
        const left = limit - along();
        // Digging turns the head to the block ahead, which is the way to go too. Otherwise look there,
        // a little to the middle of the tunnel.
        if (!bot.targetDigBlock) { const off = Math.max(-0.4, Math.min(0.4, aside())); bot.look(yaw + off * (x ? 1 : -1), 0, true).catch(() => {}); }
        bot.setControlState("sneak", left < 0.25);           // can't slip over an edge at the end
        bot.setControlState("forward", left > 0.15);
      };
      const stop = () => { if (!timer) return; clearInterval(timer); timer = null; if (!pf?.goal) try { release(); } catch {} };
      timer = setInterval(tick, 50);
      return {
        upTo(cell) { limit = (cell.x - from.x) * x + (cell.z - from.z) * z; tick(); },
        // Until it is this close to the limit. Gives up when it doesn't get there.
        async near(gap) { for (let i = 0; i < 40 && timer && limit - along() > gap; i++) await run.pause(40); run.check(); },
        stop
      };
    },
    // To the middle of the block the bot stands on, sneaking so it can't slip off an edge.
    async centre(cell, ms = 1500) {
      const off = () => Math.max(Math.abs(cell.x + 0.5 - bot.entity.position.x), Math.abs(cell.z + 0.5 - bot.entity.position.z));
      if (off() < 0.18) return true;
      const end = Date.now() + ms;
      try {
        while (Date.now() < end && off() >= 0.12) {
          run.check();
          if (heldByOther(bot)) throw new Interrupt("held", "Combat & safety has the bot");
          await bot.lookAt(new Vec3(cell.x + 0.5, bot.entity.position.y + 1, cell.z + 0.5), true);
          bot.setControlState("sneak", true); bot.setControlState("forward", true);
          await run.pause(30);
        }
      } finally { if (!pf?.goal && !heldByOther(bot)) try { bot.clearControlStates(); } catch {} }
      await run.pause(100);   // until it has come to rest
      return off() < 0.2;
    },
    restore() {
      halt(); planning.delete(pf); shareThinking();
      if (!pf || !used) return;
      try { if (before.movements) pf.setMovements(before.movements); } catch {}
      pf.thinkTimeout = before.think; pf.tickTimeout = before.tick;
    }
  };
}

// Hostile mobs around the bot, kept up to date by spawn and despawn events, so nothing has to
// walk through every entity several times a second.
function createFoes(bot, findSpawners = () => []) {
  const known = new Set();
  const calm = e => e.name === "piglin" && [5, 6, 7, 8].some(s => /^golden_/.test(bot.inventory?.slots?.[s]?.name || ""));
  const add = e => { if (isHostile(e) || e?.name === "piglin") known.add(e); }, drop = e => known.delete(e);
  for (const e of Object.values(bot.entities || {})) add(e);
  bot.on("entitySpawn", add); bot.on("entityGone", drop);
  const near = r => { const me = bot.entity?.position, out = []; if (me) for (const e of known) if (e.position && between(e.position, me) <= r && !calm(e)) out.push(e); return out; };
  let spawners = [], lookedAt = 0, followedAt = 0;
  const FOLLOW_MS = 250;
  const foes = {
    near: [], within: near,
    // Mobs and spawners a route keeps away from, and how far from each.
    refresh() {
      if (Date.now() - lookedAt > 20000) { lookedAt = Date.now(); spawners = ask(findSpawners, []); }
      foes.locate();
    },
    // Mobs move while a long search goes on: look again where they are now and then.
    follow() { if (Date.now() - followedAt >= FOLLOW_MS) foes.locate(); },
    locate() {
      followedAt = Date.now();
      foes.near = near(48).slice(0, 12).map(e => ({ position: e.position.clone(), keep: e.name === "warden" ? 16 : e.name === "creeper" ? 7 : 5 }));
      for (const p of spawners) foes.near.push({ position: p, keep: 9 });
    },
    stop() { bot.removeListener("entitySpawn", add); bot.removeListener("entityGone", drop); known.clear(); }
  };
  return foes;
}
module.exports = { createLegs, createFoes, isHostile };
