// Runs one pen on one bot connection: count the animals, feed pairs up to the pen's limit, shear,
// kill the adults over the breeding stock, pick up the drops, and take the products home. Feed,
// shears and the sword come out of storage on the same trip.
// It kills only with a Fire Aspect sword, the one with the highest Looting it can get (the owner,
// 2026-12-27). Without one it keeps breeding and says so.
// The bot goes in through the pen's gate (opened and closed behind it) and leaves with /home, so
// the gate is only open while it walks in. A pit pen needs no gate: it drops in. It never digs or places blocks.
const { Vec3 } = require("vec3");
const A = require("./animals");
const lib = require("./core-lib");
const { ANIMALS } = A;
const fmt = p => `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}`;
const REACH = 2.8;                 // from the eyes to the animal's hitbox (a player reaches 3)
const COOLDOWN = 5 * 60000 + 5000; // an animal that bred can breed again after 5 minutes
const HOSTILE = /^(zombie|zombie_villager|husk|drowned|skeleton|stray|bogged|spider|cave_spider|creeper|witch|slime|phantom|pillager|vindicator|parched)$/;
const DIRS = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const plain = i => { try { return lib("clicks").plain(i); } catch { return !i?.customName; } };

// opts: { bot, id, pen() -> settings, desk = { claims, fed, love } shared by the bots of one pen, online(), notify, log, goals }
function createRunner({ bot, id, pen: penOf, desk = { claims: new Map(), fed: new Map(), love: [] }, online, notify, log = () => {}, goals,
  foodNeed = () => 0, onFood = () => {}, kitsChest = () => null,
  shared = () => globalThis.TorikBotShared || {}, napScale = 1, watchMs = 2000, now = Date.now }) {
  let active = false, tripWanted = null, waiters = [], lastNote = "", outNow = false, watchTimer = null, outWhy = "", moves = null;
  const naps = new Set(), aborts = new Set(), firstSeen = new Map(), noStock = new Map();
  const state = { status: "starting", detail: "", bred: 0, killed: 0, sheared: 0, delivered: 0, trips: 0, since: now(), counts: {}, notes: [] };
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); naps.delete(done); res(); } naps.add(done); });
  const pace = (kind, ms) => nap((() => { try { return lib.delay(bot, kind, ms); } catch { return ms; } })());
  const settle = r => { const w = waiters; waiters = []; for (const done of w) done(r); };
  const left = why => Object.assign(new Error(why), { leaving: true });
  const check = () => { if (!active) throw Object.assign(new Error("animal farming stopped"), { cancelled: true }); };
  // Work in the pen stops for these; the main loop then decides what comes next.
  const combatBusy = () => { const c = shared().combat; try { return !!(c?.isHiding?.(id) || c?.isFleeing?.(id) || c?.isEscaping?.(id) || c?.isRegearing?.(id)); } catch { return false; } };
  const mustStop = () => !active || outNow || !!tripWanted || combatBusy() || !bot.entity;

  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}: ${detail}`;
    if (kind && note !== lastNote) { lastNote = note; notify(`Animal farming: ${detail || status}`, kind); }
  }

  // ---- Walking: never digs, places or opens anything. `free` walks go on when it's time to leave the pen.
  async function walk(goal, ms = 20000, { free = false } = {}) {
    if (!bot.pathfinder) throw new Error("pathfinder is not loaded on this bot");
    const before = bot.pathfinder.movements;
    let t, abort;
    try {
      if (!moves) { try {
        const { Movements } = require("mineflayer-pathfinder");
        moves = new Movements(bot);
        moves.canDig = false; moves.allow1by1towers = false; moves.allowParkour = false; moves.canOpenDoors = false; moves.scafoldingBlocks = [];
      } catch {} }
      if (moves) bot.pathfinder.setMovements(moves);
      const goto = Promise.resolve(bot.pathfinder.goto(goal));
      goto.catch(() => {});
      await Promise.race([goto, new Promise((_, rej) => { t = setTimeout(() => rej(new Error("walking took too long")), ms); }),
        new Promise((_, rej) => { abort = all => { if (all || !free) rej(left("leaving the pen")); }; aborts.add(abort); })]);
    } finally {
      clearTimeout(t); aborts.delete(abort);
      try { bot.pathfinder.setGoal(null); bot.clearControlStates?.(); } catch {}
      if (before && before !== moves) try { bot.pathfinder.setMovements(before); } catch {}
    }
  }
  const freeWalk = (goal, d, ms) => walk(goal, ms || 60000, { free: true });

  // ---- The pen
  const areaOf = p => A.box(p.corner1, p.corner2);
  const inPen = p => !!bot.entity && areaOf(p).inside(bot.entity.position);
  const look = p => {
    const c = shared().combat, t = now();
    for (const k of firstSeen.keys()) if (!bot.entities[k]) firstSeen.delete(k);
    for (const e of Object.values(bot.entities || {})) if (ANIMALS[e?.name] && !firstSeen.has(e.id)) firstSeen.set(e.id, t);
    // An animal's data can arrive just after the animal: a baby must not pass for an adult.
    return A.census(bot, areaOf(p), { protect: p.protectNames, nameOf: c?.nameOf || null, settled: e => t - firstSeen.get(e.id) >= 3000 * napScale });
  };
  const claimedByOther = e => { const c = desk.claims.get(e.id); return !!c && c.bot !== id && c.until > now(); };
  // Still one of the pen's grown animals, checked again right before every feed, shear and hit.
  const fresh = (p, e) => { const s = look(p)[e.name]; return s?.adults.find(x => x.id === e.id) || null; };

  // Something that doesn't make animals follow the bot, and does nothing when used on a gate.
  const holdNeutral = () => { const h = lib("hands"); return h.holdSafe(bot, { isFood: (b, i) => h.isPlainFood(b, i) && !A.FEED.has(i.name) }); };
  const gateOpen = g => { const b = bot.blockAt(g); if (!b || !/_fence_gate$/.test(b.name)) return null; const o = b.getProperties?.().open; return o === true || o === "true"; };
  async function setGate(g, open) {
    for (let i = 0; i < 4; i++) {
      const s = gateOpen(g);
      if (s === null) throw new Error(`there's no fence gate at ${fmt(g)}`);
      if (s === open) return true;
      try { await bot.lookAt(g.offset(0.5, 0.5, 0.5), true); await bot.activateBlock(bot.blockAt(g)); } catch {}
      for (let k = 0; k < 10 && gateOpen(g) !== open; k++) await nap(100);
      if (gateOpen(g) !== open) lib.report(bot, "click-ignored", "gate");
    }
    return gateOpen(g) === open;
  }
  async function enter(p) {
    const area = areaOf(p), me = bot.entity.position;
    if (inPen(p)) {
      // A gate left open (the bot dropped out while going through): shut it first.
      if (p.gate) { const g = new Vec3(p.gate.x, p.gate.y, p.gate.z); if (gateOpen(g)) { await walk(new goals.GoalNear(g.x, g.y, g.z, 2)); await holdNeutral(); await setGate(g, false); } }
      return;
    }
    let d = A.flatDistance(area, me);
    if (d > p.walkMax) {
      if (!p.returnCommand) throw new Error(`${Math.round(d)} blocks from the pen, further than it walks (${p.walkMax}); set a return command like /home pen`);
      set("returning", `${Math.round(d)} blocks from the pen: ${p.returnCommand}`, "info");
      if (!await teleport(p.returnCommand, p.returnWaitSeconds)) { check(); throw new Error(`${p.returnCommand} didn't move the bot (cooldown, combat, or it moved during the warm-up)`); }
      d = A.flatDistance(area, bot.entity.position);
      if (d > p.walkMax) throw new Error(`${p.returnCommand} landed ${Math.round(d)} blocks from the pen`);
      if (inPen(p)) return;
    }
    set("returning", `walking to the pen (${Math.round(d)} blocks)`, d > 8 ? "info" : undefined);
    const ms = Math.max(20000, d * 1500);
    if (!p.gate) {
      await walk(new goals.GoalNear(Math.floor(area.center.x), area.floor, Math.floor(area.center.z), 2), ms);
      if (!inPen(p)) throw new Error("couldn't get into the pen (set its gate on the Animal farming page)");
      return;
    }
    const g = new Vec3(p.gate.x, p.gate.y, p.gate.z), mid = g.offset(0.5, 0, 0.5);
    // Both sides of the gate; the one nearer the pen's middle is the inside.
    if (bot.entity.position.distanceTo(mid) > 24) await walk(new goals.GoalNear(g.x, g.y, g.z, 3), ms);
    const face = DIRS[bot.blockAt(g)?.getProperties?.().facing];
    if (gateOpen(g) === null || !face) throw new Error(`there's no fence gate at ${fmt(g)}`);
    const sides = [1, -1].map(k => g.offset(face[0] * k, 0, face[1] * k)).sort((a, b) => Math.hypot(a.x + .5 - area.center.x, a.z + .5 - area.center.z) - Math.hypot(b.x + .5 - area.center.x, b.z + .5 - area.center.z));
    const [inner, outer] = sides;
    await walk(new goals.GoalBlock(outer.x, outer.y, outer.z), ms);
    await holdNeutral();
    // Wait a moment for animals to move away from the gate, so none slips out.
    const crowd = () => Object.values(bot.entities).some(e => ANIMALS[e?.name] && e.position && e.position.distanceTo(inner.offset(0.5, 0, 0.5)) < 1.8);
    for (let i = 0; i < 30 && crowd() && !mustStop(); i++) await nap(500);
    if (mustStop()) throw left("leaving the pen");
    if (crowd()) throw new Error("animals keep standing at the gate, so it stays shut for now");
    let through = false;
    try {
      if (!await setGate(g, true)) throw new Error(`the gate at ${fmt(g)} didn't open (protected, or out of reach)`);
      const to = inner.offset(0.5, 0, 0.5);
      through = !!(await lib("open").straightWalk(bot, new Vec3(to.x, bot.entity.position.y, to.z), 6000)).arrived;
    } finally {
      if (!await setGate(g, false).catch(() => false)) { log("warn", `Animal farming: the gate at ${fmt(g)} is still open`); notify(`Animal farming: couldn't close the gate at ${fmt(g)}. Please check it.`, "alert"); }
    }
    if (!through || !inPen(p)) throw new Error("couldn't walk in through the gate (are the pen's corners inside the fence?)");
  }

  // ---- Home, storage
  async function teleport(cmd, warm = 10) {
    const ok = await lib("teleport").teleportStill(bot, cmd, { waitMs: (warm + 15) * 1000, interrupted: () => !active, say: (t, kind) => notify(`Animal farming: ${t}`, kind) });
    if (ok) { try { await Promise.race([bot.waitForChunksToLoad?.(), nap(8000)]); } catch {} }
    return ok;
  }
  const items = () => bot.inventory.items();
  const carried = name => items().reduce((n, i) => n + (i.name === name && plain(i) ? i.count : 0), 0);
  // What goes to storage: the products of every ranch animal (never tools or feed).
  const dump = i => A.PRODUCTS.has(i.name) && plain(i);
  const load = () => items().reduce((n, i) => n + (dump(i) ? i.count : 0), 0);
  const full = p => (bot.inventory.emptySlotCount?.() ?? 36) <= p.freeSlots;
  const meat = () => items().reduce((n, i) => n + (A.MEAT.has(i.name) && plain(i) ? i.count : 0), 0);
  // Meat still to get for food requests, on top of what it carries.
  const asked = p => (p.foodRequests ? Math.max(0, foodNeed()) : 0);
  const foodLeft = p => Math.max(0, asked(p) - meat());
  const planFor = (p, n, a, c) => A.plan(n, a, c, stock, foodLeft(p), A.roomIn(bot, areaOf(p), p.chunkMax));
  const stock = names => { const st = shared().storage; return names.reduce((n, x) => n + (st?.totals ? st.totals(x) : 0) + carried(x), 0); };

  async function deliver(p, reason) {
    const h = shared().homeDump;
    if (!h?.run || !h.supportsDump) throw new Error("taking products home needs the Drop inventory plugin 1.6.2 or newer");
    const n = load(), fed = meat();
    set("delivering", `${reason}: taking ${n} items to storage`, "info");
    const r = await h.run(id, bot, reason, { dump });
    state.trips++; state.delivered += Math.max(0, n - load()); onFood(Math.max(0, fed - meat()));
    log("info", `Animal farming: ${r.message}`);
    check();
    await restock(p);
    return r;
  }
  // ---- The sword: Fire Aspect always, then the most Looting, then the most Sharpness.
  function rate(it) {
    if (!/_sword$/.test(it?.name || "") || (it.maxDurability && it.maxDurability - (it.durabilityUsed || 0) < 20)) return -1;
    const E = lib("enchants");
    let list = []; try { list = E.of(bot, it); } catch {}
    // A storage index row keeps the enchantments in its components.
    if (!list.length && Array.isArray(it.components)) list = E.list(bot, it.components.find(c => /^(minecraft:)?enchantments$/.test(c?.type || ""))?.data);
    const lvl = n => list.find(e => e.name === n)?.lvl || 0;
    return lvl("fire_aspect") ? 1 + lvl("looting") * 1000 + Math.min(999, lvl("sharpness")) : -1;
  }
  const sword = () => items().filter(i => rate(i) > 0).sort((a, b) => rate(b) - rate(a))[0] || null;
  function storageSword() {
    const st = shared().storage, kits = shared().jobs?.kits;
    let best = null;
    for (const m of ["netherite", "diamond", "iron", "copper", "golden", "stone", "wooden"]) for (const row of st.sources(`${m}_sword`, { plain: false }) || []) {
      const d = { ...row.desc, name: `${m}_sword` }, s = rate(d);
      if (s <= 0 || (best && s <= best.rate)) continue;
      let taken = false; try { taken = !!kits?.claims?.(d); } catch {}   // an open kit order is waiting for it
      if (!taken) best = { item: d.name, rate: s, chest: row.chest };
    }
    return best;
  }
  // What to fetch from storage: [{ item, need, pick, chests }]. home: it's there anyway, so top
  // up feed early and take a better sword than the one it has.
  function shopping(p, home = false) {
    const out = [], st = shared().storage;
    if (!st?.sources || !st.reportContents) return out;
    const open = x => (noStock.get(x) || 0) <= now(), has = (x, o) => open(x) && st.stock(x, o) > 0;
    let killing = false;
    for (const [n, a] of Object.entries(p.animals)) {
      if (!a.on) continue;
      const c = state.counts[n], pl = c && planFor(p, n, a, c), feeds = ANIMALS[n].feed;
      if (pl?.kill) killing = true;
      if (pl?.breed && feeds.reduce((s, x) => s + carried(x), 0) < (home ? Math.ceil(p.feedCarry / 2) : 2) && !out.some(o => feeds.includes(o.item))) {
        const best = feeds.filter(x => has(x)).sort((x, y) => st.stock(y) - st.stock(x))[0];
        if (best) out.push({ item: best, need: p.feedCarry });
      }
      if (n === "sheep" && pl?.shear && !items().some(i => i.name === "shears") && has("shears", { plain: false })) out.push({ item: "shears", need: 1, pick: () => true });
    }
    const mine = sword();
    if (killing && (!mine || home)) {
      const s = storageSword();
      if (s && s.rate > (mine ? rate(mine) : 0) && open(s.item)) out.push({ item: s.item, need: 1, pick: it => rate(it) >= s.rate, chests: [s.chest] });
      else if (!mine && kitsChest() && open("kits chest")) out.push({ kits: kitsChest() });
    }
    return out;
  }
  let lookedInside = false;
  async function restock(p) {
    const T = lib("trade"), say = (t, kind) => { if (kind === "alert") notify(`Animal farming: ${t}`, kind); };
    await shared().storage?.refresh?.(bot, { goals, walk: freeWalk, say, check });   // no storage plugin: look into the picked chests
    for (const s of shopping(p, true)) {
      check();
      const st = shared().storage, o = { plain: !s.pick };
      if (s.kits) {
        noStock.set("kits chest", now() + 15 * 60000);   // looked in: not again for a while
        set("restocking", "looking for a Fire Aspect sword in the finished kits chest", "info");
        try {
          await T.chests.useChest(bot, s.kits, { goals, walk: freeWalk, say, label: "finished kits chest" }, async w => {
            let slot = -1, top = 0;
            for (let i = 0; i < w.inventoryStart; i++) { const v = rate(w.slots[i]); if (v > top) { top = v; slot = i; } }
            if (slot >= 0) { await bot.clickWindow(slot, 0, 1); await T.inventory.sync(bot, w); }
          });
        } catch (e) { check(); log("warn", `Animal farming: finished kits chest: ${e.message}`); }
        continue;
      }
      set("restocking", `taking ${s.need} ${s.item.replace(/_/g, " ")} from storage`, "info");
      // Packed in shulker boxes: the storage bot unpacks them first.
      if (!s.chests && st.unpack && st.sources(s.item, o).reduce((n, r) => n + r.count, 0) < Math.min(s.need, st.stock(s.item, o))) {
        const u = st.unpack(s.item, s.need, { ...o, requester: "ranch" });
        if (u?.task) await Promise.race([u.wait(), nap(180000)]);
      }
      const r = await T.chests.takeFromNetwork(bot, { api: st, item: s.item, need: s.need, pick: s.pick || null, chests: s.chests || null, exact: !!s.pick, goals, walk: freeWalk, check, by: "ranch", keepFree: 1, say });
      if (!r.got) { noStock.set(s.item, now() + 5 * 60000); log("warn", `Animal farming: no ${s.item} from storage: ${r.problems.join("; ") || "none loose"}`); }
    }
  }
  async function goHome(why) {
    set("returning", `${why}: going /home`, "info");
    if (!await teleport("/home")) { check(); throw new Error("/home didn't go through"); }
  }

  // ---- Work on one animal
  const boxDistance = e => lib("trade").villagers.boxDistance(bot, e);
  // Walk up to the animal; null when it's gone, no longer a grown animal of this pen, or can't be reached.
  async function approach(p, e, ms = 12000) {
    const end = now() + ms;
    while (!mustStop() && now() < end) {
      const cur = fresh(p, e); if (!cur) return null;
      if (boxDistance(cur) <= REACH) return cur;
      const q = cur.position;
      try { await walk(new goals.GoalNear(Math.floor(q.x), Math.floor(q.y + 0.01), Math.floor(q.z), 1), 5000); }
      catch (err) { if (err.leaving) return null; await nap(300); }
    }
    return null;
  }
  const aim = async e => { try { await bot.lookAt(e.position.offset(0, (e.height || 1) * 0.6, 0), true); } catch {} };
  // Right-click with the held item; worked() says whether the server took it.
  async function use(e, worked) {
    for (const go of [() => bot.activateEntity(e), () => bot.activateEntityAt?.(e, e.position.offset(0, (e.height || 1) * 0.6, 0))]) {
      await aim(e);
      try { await go(); } catch {}
      for (let i = 0; i < 10; i++) { if (worked()) return true; await nap(80); }
    }
    return false;
  }
  // Room for one more calf in this animal's chunk? Animals fed in the last 35 seconds may still
  // make theirs, so those count as if they weren't born yet.
  const LOVE = 35000;
  function roomToBreed(p, e) {
    desk.love = desk.love.filter(t => now() - t < LOVE);
    return A.inChunk(bot, A.chunkOf(e.position)) + Math.ceil((desk.love.length + 1) / 2) <= p.chunkMax;
  }
  async function breed(p, species, adults, babies) {
    let pairs = Math.min(babies, Math.floor(adults.length / 2)), made = 0, waiting = 0;
    const ready = adults.filter(e => (desk.fed.get(e.id) || 0) <= now() && !claimedByOther(e)).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    if (ready.length < 2) return 0;
    for (const e of ready) {
      if (made >= pairs || mustStop()) break;
      const feed = items().filter(i => ANIMALS[species].feed.includes(i.name) && plain(i)).sort((a, b) => b.count - a.count)[0];
      if (!feed) break;
      const cur = await approach(p, e); if (!cur) continue;
      if (!roomToBreed(p, cur)) { if (waiting) continue; break; }
      const before = carried(feed.name);
      try { await bot.equip(feed, "hand"); } catch { continue; }
      const ok = await use(cur, () => carried(feed.name) < before);
      // Not eaten: it's still on its breeding cooldown (or was fed just now). Try it again in a minute.
      desk.fed.set(e.id, now() + (ok ? COOLDOWN : 60000));
      if (ok) desk.love.push(now());
      if (ok && ++waiting === 2) { waiting = 0; made++; state.bred++; }
      await pace("click", 150);
    }
    return made;
  }
  async function shear(p, sheep) {
    let n = 0;
    for (const e of sheep) {
      if (mustStop() || full(p)) break;
      const tool = items().find(i => i.name === "shears"); if (!tool) break;
      const cur = await approach(p, e); if (!cur || !A.hasWool(bot, cur)) continue;
      try { await bot.equip(tool, "hand"); } catch { break; }
      if (await use(cur, () => !A.hasWool(bot, bot.entities[e.id] || cur))) { n++; state.sheared++; }
      await pace("click", 150);
    }
    return n;
  }
  const skip = new Map();   // animals it couldn't get to, left alone for a minute
  // true = killed one, null = couldn't get this one (try another), false = nothing to kill.
  async function kill(p, species, keep) {
    // Count again for every animal: never below the breeding stock, whatever changed meanwhile.
    const w = sword(); if (!w) return false;
    const adults = (look(p)[species]?.adults || []).filter(e => !claimedByOther(e));
    if (adults.length <= keep) return false;
    const me = bot.entity.position, e = adults.filter(x => (skip.get(x.id) || 0) <= now()).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
    if (!e) return false;
    desk.claims.set(e.id, { bot: id, until: now() + 30000 });
    try {
      const end = now() + 25000;
      const gone = () => { const x = bot.entities[e.id]; return !x || x.isValid === false || A.isDead(bot, x); };
      const ended = () => { if (hits) { state.killed++; return true; } return null; };
      let hits = 0;
      while (!mustStop() && now() < end) {
        if (gone()) return ended();
        const cur = await approach(p, e, 8000);
        if (!cur) { if (gone()) return ended(); break; }
        if (bot.heldItem?.name !== w.name || rate(bot.heldItem) !== rate(w)) { const x = sword(); if (!x) return false; try { await bot.equip(x, "hand"); } catch { continue; } }
        // A swing first keeps the charge at about two thirds: a fully charged sword sweeps, and
        // that would hurt (and burn) the breeding stock and the calves standing around.
        bot.swingArm("right"); await nap(400);
        if (mustStop() || boxDistance(cur) > 3) continue;
        await aim(cur);
        bot.attack(cur); hits++;
        await nap(200);   // 600 ms between hits: never faster than the game allows
      }
      if (gone()) return ended();
      skip.set(e.id, now() + 60000);
      return null;
    } finally { desk.claims.delete(e.id); }
  }
  async function collect(p) {
    const area = areaOf(p), tried = new Set();
    while (!mustStop() && !full(p) && tried.size < 24) {
      const me = bot.entity.position;
      const drop = Object.values(bot.entities || {}).filter(e => {
        if (e?.name !== "item" || !e.position || tried.has(e.id) || !area.inside(e.position)) return false;
        let it = null; try { it = e.getDroppedItem?.(); } catch {}
        return !it?.name || A.PRODUCTS.has(it.name);
      }).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
      if (!drop) return;
      tried.add(drop.id);
      const q = drop.position.floored();
      try { await walk(new goals.GoalNear(q.x, q.y, q.z, 0), 6000); } catch { }
      await pace("wait", 150);
    }
  }
  // One round over the pen. Returns how much it got done.
  async function work(p, on) {
    let done = 0;
    for (const [n, a] of on) {
      if (mustStop() || full(p)) break;
      const s = look(p)[n]; if (!s) continue;
      const c = { adults: s.adults.length, babies: s.babies.length, unknown: s.unknown.length }, pl = planFor(p, n, a, c);
      if (pl.shear) { const woolly = s.adults.filter(e => A.hasWool(bot, e)); if (woolly.length) done += await shear(p, woolly); }
      if (pl.breed && !mustStop()) done += await breed(p, n, s.adults, pl.breed);
      for (let k = 0; k < Math.min(pl.kill, 16) && !mustStop() && !full(p); k++) {
        if (!A.wanted(n, a, "kill", stock, foodLeft(p))) break;
        const r = await kill(p, n, pl.keep);
        if (r === false) break;
        // Picked up right away: the targets count what it carries, and the server clears loose items.
        if (r) { done++; await collect(p); }
      }
      await collect(p);
    }
    if (!mustStop()) await holdNeutral().catch(() => {});
    return done;
  }

  // ---- Night, like the crop farm: out before mobs spawn, and a clock it can't trust counts as night.
  function nightWhy(p) {
    if (!p || p.workAtNight) return "";
    const t = bot.time || {};
    if (typeof t.timeOfDay !== "number" || t.serverSynced === false || (typeof t.syncedAt === "number" && Date.now() - t.syncedAt > 5000)) return "the game clock can't be trusted right now";
    if (t.timeOfDay >= p.leaveAt) return `night time (game time ${Math.round(t.timeOfDay)})`;
    const area = p.corner1 && p.corner2 ? areaOf(p) : null;
    const mob = area && Object.values(bot.entities || {}).find(e => HOSTILE.test(e?.name || "") && e.position && A.flatDistance(area, e.position) <= 6 && e.position.y >= area.lo.y - 3 && e.position.y <= area.hi.y + 3);
    return mob ? `a ${mob.name} is at the pen` : "";
  }
  function watch() {
    if (!active) return;
    try {
      const p = penOf(), was = outNow; outWhy = nightWhy(p); outNow = !!outWhy;
      if (outNow && !was && p?.corner1 && p.corner2 && inPen(p)) { for (const a of [...aborts]) a(false); for (const d of [...naps]) d(); }
    } catch (e) { log("warn", `Animal farming: night watch: ${e.message}`); }
  }
  // Combat's own Kill Aura must never touch the animals, and its sword must not sweep them.
  const guard = on => { const c = shared().combat; try { if (on) c?.setOverride?.(id, "ranch", { auraAnimals: false, auraNeutral: false, auraNoSweep: true }); else c?.clearOverride?.(id, "ranch"); } catch {} };

  let nightTrip = false;
  async function step() {
    const p = penOf();
    if (!p) { set("paused", "this pen was removed", "alert"); return nap(10000); }
    const why = require("./store").missing(p);
    if (why) { set("paused", why, "alert"); return nap(10000); }
    if (!online()) { set("waiting", "waiting for the bot to be in game"); return nap(2000); }
    guard(true); watch();
    if (combatBusy()) { set("waiting", "Combat is hiding, running away or gearing up"); return nap(3000); }
    if (tripWanted) {
      const reason = tripWanted; tripWanted = null;
      try { const r = load() ? await deliver(p, reason) : { message: "nothing to deliver", left: 0 }; settle({ ok: true, message: r.message, left: r.left || 0 }); }
      catch (e) { settle({ ok: false, message: e.message }); throw e; }
      return;
    }
    if (outNow) {
      const text = outWhy;
      if (load() && !nightTrip) { nightTrip = true; try { await deliver(p, text); } catch (e) { check(); log("warn", `Animal farming: drop-off failed: ${e.message}`); } }
      if (inPen(p)) await goHome(text);
      set("night", `${text}: waiting outside the pen`, state.status !== "night" ? "info" : undefined);
      return nap(20000);
    }
    nightTrip = false;
    if (full(p)) {
      if (load()) await deliver(p, "inventory is full");
      if (full(p)) { set("paused", "inventory is still full (no room for products)", "alert"); await nap(30000); }
      return;
    }
    await enter(p);
    const on = Object.entries(p.animals).filter(([, a]) => a.on);
    look(p);           // starts the clock for animals it hasn't seen before
    await nap(3500);   // let the animals' data arrive before counting or touching any
    const seen = look(p);
    const stats = () => Object.fromEntries(Object.entries(look(p)).map(([n, s]) => [n, { adults: s.adults.length, babies: s.babies.length, unknown: s.unknown.length }]));
    state.counts = Object.fromEntries(on.map(([n]) => [n, { adults: 0, babies: 0, unknown: 0, ...stats()[n] }]));
    if (asked(p) && meat() && !foodLeft(p)) return void await deliver(p, "food request");
    // No storage plugin: chests nobody looked into yet may hold feed, so go and see once.
    const unseen = !lookedInside && !!shared().storage?.unseen?.();
    if (unseen || shopping(p).length) {
      lookedInside = true;
      if (load()) await deliver(p, "supplies needed"); else { await goHome("supplies needed"); await restock(p); }
      return;
    }
    set("working", on.map(([n]) => `${state.counts[n].adults} ${ANIMALS[n].label.toLowerCase()} + ${state.counts[n].babies} babies`).join(", "), state.status !== "working" && state.status !== "waiting" ? "info" : undefined);
    state.food = asked(p);
    const done = await work(p, on);
    state.counts = Object.fromEntries(on.map(([n]) => [n, { adults: 0, babies: 0, unknown: 0, ...stats()[n] }]));
    if (mustStop() || done) return nap(1000);
    if (load() >= (asked(p) ? 1 : p.deliverIdleAt)) return void await deliver(p, "nothing else to do right now");
    state.notes = on.map(([n, a]) => {
      const c = state.counts[n], L = ANIMALS[n].label.toLowerCase(), pl = planFor(p, n, a, c), feed = ANIMALS[n].feed;
      if (!seen[n]) return `no ${L} in the pen`;
      if (pl.kill && !sword()) return "no sword with Fire Aspect: put one in storage, or order one on the Kits page (Fire Aspect and the highest Looting)";
      if (a.breed && feed.length && c.adults < 2) return `needs two grown ${L} to breed`;
      if (pl.breed && !feed.some(x => carried(x))) return `no feed for ${L} (${feed.join(" or ").replace(/_/g, " ")})`;
      if (pl.shear && !items().some(i => i.name === "shears")) return "no shears";
      if (a.breed && pl.wantKill && !pl.kill && !A.roomIn(bot, areaOf(p), p.chunkMax)) return `the chunk is full (${p.chunkMax} animals), waiting for the young ones to grow`;
      if (a.kill && !pl.wantKill) return `${L} at the stock target`;
      return null;
    }).filter(Boolean);
    set("waiting", state.notes.join("; ") || "waiting for the animals to grow and breed again", state.notes.some(n => /no sword|no feed|no shears/.test(n)) ? "alert" : undefined);
    await nap(p.idleSeconds * 1000);
  }
  async function loop() {
    while (active) {
      try { await step(); }
      catch (e) {
        if (!active) break;
        if (e.leaving) { await nap(300); continue; }
        set("paused", `${e.message}; trying again in 30s`, "alert"); log("warn", `Animal farming: ${e.message}`);
        await nap(30000);
      }
    }
  }
  function start() { if (active) return; active = true; guard(true); watchTimer = setInterval(watch, watchMs); loop(); }
  function stop() {
    if (!active) return;
    active = false; clearInterval(watchTimer);
    for (const a of [...aborts]) a(true);
    for (const d of [...naps]) d();
    try { bot.pathfinder?.setGoal(null); } catch {}
    guard(false); set("stopped");
    settle({ ok: false, message: "animal farming stopped (or the bot left)" });
  }
  function requestTrip(reason = "you asked it to") {
    const p = new Promise(res => waiters.push(res));
    tripWanted = reason; for (const d of [...naps]) d();
    return p;
  }
  return { start, stop, requestTrip, state, view: () => ({ ...state, empty: bot.inventory?.emptySlotCount?.() ?? null }), _: { enter, kill, breed, look, step, shopping, sword, rate } };
}
module.exports = { createRunner };
