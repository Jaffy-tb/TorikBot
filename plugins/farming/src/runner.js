// Runs one farm on one bot connection:
//   scan the farm area, break what's ripe (only crops under their stock target), plant the
//   seed back, pick up the drops, and plant any empty soil; deliver the harvest to the
//   storage network's dumpchest (Drop inventory) or to the farm chests when the inventory
//   is full, when nothing is ripe and it carries enough, at night (if it doesn't farm at
//   night) and when asked; then come back. Seeds it needs for replanting stay with it.
const { Vec3 } = require("vec3");
const crops = require("./crops");
const lib = require("./core-lib");
const { CROPS } = crops;
const speedDelay = (bot, kind, ms) => { try { return lib.delay(bot, kind, ms); } catch { return ms; } };
const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;
const TILLABLE = /^(dirt|grass_block|dirt_path|coarse_dirt|rooted_dirt)$/;
const plainItem = i => { try { return lib("clicks").plain(i); } catch { return !i?.customName; } };

// opts: { bot, id, farm() -> farm settings, slice() -> { index, count }, online(), notify, log, goals,
//         saveChestCount(key, counts), chestCounts() -> { key: { item: n } },
//         once({ ok, message }): a short shift. It harvests and replants what is ripe, delivers it all and
//         ends there (guard: it only stays at the farm, until it is stopped) (farm().keep = { item: count } of its own it doesn't deliver), memory: what grew where }
function createRunner({ bot, id, farm: farmOf, slice = () => null, online, notify, log = () => {}, goals,
  saveChestCount = () => {}, chestCounts = () => ({}), shared = () => globalThis.TorikBotShared || {}, napScale = 1,
  clock = null, watchMs = 2000, once = null, guard = false, memory = new Map() }) {
  let active = false, tripWanted = null, waiters = [], lastNote = "";
  const naps = new Set(), rests = new Set();
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); naps.delete(done); rests.delete(done); res(); } naps.add(done); });
  // The main loop's waits: a delivery request ends these early.
  const rest = ms => { const p = nap(ms); rests.add([...naps].pop()); return p; };
  const state = { status: "starting", detail: "", harvested: 0, planted: 0, picked: 0, delivered: 0, trips: 0, since: Date.now(),
    stock: {}, seen: {}, noSeeds: [], lastDelivery: null };
  // memory: soil "x,y,z" -> crop that grew there
  const settle = r => { const w = waiters; waiters = []; for (const done of w) done(r); };
  const check = () => { if (!active) throw Object.assign(new Error("farming stopped"), { cancelled: true }); };

  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}: ${detail}`;
    if (kind && note !== lastNote) { lastNote = note; notify(`Farming: ${detail || status}`, kind); }
  }

  // ---- Walking: never digs or places blocks (it must not wreck the farm); pace follows the bot speed.
  let moves = null;
  // 1.1.3: the night watch rejects every walk in progress (except the walk to the safe spot).
  const aborts = new Set();
  // A field at the end of a long base is further from its chests than the server shows, so in stages.
  async function walk(goal, ms = 30000, o = {}) {
    const far = lib("hike")?.stages, p = bot.entity?.position, d = p && Number.isFinite(goal?.x) && Number.isFinite(goal?.z) ? Math.hypot(goal.x - p.x, goal.z - p.z) : 0, time = Math.max(ms, d > 48 ? d * 700 : 0), go = g => walkOnce(g, time, o);
    return far && d > 48 ? far(bot, goal, go, { goals }) : go(goal);
  }
  async function walkOnce(goal, ms, { safe = false } = {}) {
    if (!bot.pathfinder) throw new Error("pathfinder is not loaded on this bot");
    const before = bot.pathfinder.movements;
    try {
      try {
        if (!moves) {
          const { Movements } = require("mineflayer-pathfinder");
          moves = new Movements(bot);
          moves.canDig = false; moves.allow1by1towers = false; moves.allowParkour = false; moves.scafoldingBlocks = [];
        }
        bot.pathfinder.setMovements(moves);
        exemptOwnFarm(moves);
      } catch {}
      let t, abort;
      const racers = [bot.pathfinder.goto(goal),
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error("walking took too long")), ms); })];
      if (!safe) racers.push(new Promise((_, rej) => { abort = () => rej(Object.assign(new Error("leaving the farm for the night"), { night: true })); aborts.add(abort); }));
      await Promise.race(racers).finally(() => { clearTimeout(t); if (abort) aborts.delete(abort); });
    } finally {
      try { bot.pathfinder.setGoal(null); bot.clearControlStates?.(); } catch {}
      if (before && before !== moves) try { bot.pathfinder.setMovements(before); } catch {}
    }
  }
  // 1.1.0: the zones plugin makes every step inside a keep-out box cost extra. A farm bot may
  // walk freely in and around its own farm (zones only exempts it from the farm's own box, and
  // a hand-made box may cover the same ground).
  function exemptOwnFarm(m) {
    if (!m || m.__farmExempt || !Array.isArray(m.exclusionAreasStep)) return;
    // 1.1.5: the pathfinder asks this for every block it considers, so the padded farm box is
    // worked out at most once a second (reading the farm settings each time cost ~2% of all CPU).
    let cached = { at: -Infinity, b: null };
    const bounds = () => {
      const now = Date.now();
      if (now - cached.at < 1000) return cached.b;
      const f = farmOf(), a = f?.corner1 && f?.corner2 ? crops.box(f.corner1, f.corner2) : null;
      cached = { at: now, b: a && { x0: a.lo.x - 3, x1: a.hi.x + 3, z0: a.lo.z - 3, z1: a.hi.z + 3, y0: a.lo.y - 4, y1: a.hi.y + 7 } };
      return cached.b;
    };
    const mine = p => { const b = bounds(); return !!b && p.x >= b.x0 && p.x <= b.x1 && p.z >= b.z0 && p.z <= b.z1 && p.y >= b.y0 && p.y <= b.y1; };
    m.__farmBounds = bounds;   // for the tests
    m.exclusionAreasStep = m.exclusionAreasStep.map(fn => block => (block?.position && mine(block.position) ? 0 : fn(block)));
    m.__farmExempt = true;
  }
  const eye = () => bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  const reach = p => eye().distanceTo(new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5)) <= 4.2;
  async function near(p) {
    if (reach(p)) return true;
    try { await walk(new goals.GoalNear(p.x, p.y, p.z, 2), Math.max(15000, bot.entity.position.distanceTo(p) * 1500)); } catch (e) { if (!active) throw e; }
    return reach(p);
  }

  let last = false, misses = 0;
  // ---- Inventory: farm items to deliver (seeds for replanting stay, up to keepSeeds of each).
  function plan(f) {
    const on = Object.entries(f.crops).filter(([, c]) => c.on).map(([n]) => n);
    const deliverable = crops.allItems();
    const neededSeeds = new Set(on.map(n => CROPS[n].seed).filter(Boolean));
    const keepSlots = new Set(), leaving = !!once && last;   // the end of a shift: only what was its own stays with it
    const quota = new Map([...neededSeeds].map(s => [s, leaving ? 0 : f.keepSeeds])); for (const [n, c] of Object.entries(f.keep || {})) quota.set(n, Math.max(c, quota.get(n) || 0));
    // Only whole stacks stay or go. With something else to eat it doesn't hold a full stack back for the few it had.
    const foods = bot.registry?.foodsByName || {}, fed = bot.inventory.items().reduce((n, i) => n + (foods[i.name] && !deliverable.has(i.name) ? i.count : 0), 0) >= 8;
    if (leaving) for (const [n, c] of quota) if (c && (fed || !foods[n]) && bot.inventory.items().some(i => i.name === n && i.count > c + 16)) quota.set(n, 0);
    for (const [s, most] of quota) {
      let kept = 0; if (!most) continue;
      for (const it of bot.inventory.items().filter(i => i.name === s && plainItem(i)).sort((a, b) => b.count - a.count)) {
        if (kept >= most || leaving && kept + it.count > most && kept) break;
        keepSlots.add(it.slot); kept += it.count;
      }
    }
    return (i, slot = i.slot) => deliverable.has(i.name) && plainItem(i) && !keepSlots.has(slot);
  }
  const carried = dump => bot.inventory.items().reduce((n, i) => n + (dump(i, i.slot) ? i.count : 0), 0);
  const full = f => (bot.inventory.emptySlotCount?.() ?? 36) <= f.freeSlots;
  const carrying = name => bot.inventory.items().reduce((n, i) => n + (i.name === name ? i.count : 0), 0);

  // How much of a crop "the system" holds: the storage network (any chest storage knows,
  // Drop-Off too), or the farm chests as last seen; plus what this bot carries.
  function stockOf(f, crop) {
    const item = CROPS[crop].item;
    let n = 0, known = true;
    if (f.destination === "storage") {
      const st = shared().storage;
      if (st?.totals) { try { n = st.totals(item); } catch { known = false; } } else known = false;
    } else {
      const counts = chestCounts();
      for (const c of f.chests) n += counts[crops.key(c)]?.[item] || 0;
    }
    return { n: n + carrying(item), known };
  }

  // ---- Delivery
  async function deliver(f, reason) {
    const dump = plan(f);
    if (!carried(dump)) return { stored: 0, left: 0, message: "nothing to deliver" };
    set("delivering", `${reason}: taking ${carried(dump)} crops to ${f.destination === "chests" ? "the farm chests" : "storage"}`, "info");
    const r = f.destination === "chests" ? await toChests(f, dump) : await toStorage(f, dump, reason);
    state.delivered += r.stored || 0; state.lastDelivery = { at: Date.now(), message: r.message };
    notify(`Farming: ${r.message}`, r.left ? "alert" : "info");
    log("info", `Farming: ${r.message}`);
    return r;
  }
  async function toStorage(f, dump, reason) {
    const h = shared().homeDump;
    if (!h?.run) throw new Error("sending crops to storage needs the Drop inventory plugin");
    const say = (text, kind) => notify(`Farming: ${text}`, kind);
    // Already by the dumpchest (a farm at the base): put them in from here.
    let close = []; try { close = h.chestsNear?.(bot, 48) || []; } catch {}
    // 1.1.2: only when it is on the same floor (with a farm well below the dumpchest the
    // walk up "took too long to decide"); a failed walk falls back to the home trip below.
    const me = bot.entity.position;
    const level = close.filter(c => Math.abs(c.y - me.y) <= 3);
    if (level.length && h.dumpHere) {
      try { return await h.dumpHere(bot, { dump, say, check, walk: (goal, d, ms) => walk(goal, Math.min(ms || 30000, 30000)) }); }
      catch (e) { if (!active) throw e; log("warn", `Farming: the dumpchest close by didn't work (${e.message}); going home to drop off instead`); }
    }
    if (!h.supportsDump) throw new Error("home trips with crops need Drop inventory 1.6.2 or newer (older ones keep food, and crops are food)");
    const r = await h.run(id, bot, reason, { dump });
    state.trips++;
    return r;
  }
  async function toChests(f, dump) {
    const open = lib("open"), clicks = lib("clicks"), hands = lib("hands");
    const start = carried(dump), problems = [];
    const list = f.chests.map(c => new Vec3(c.x, c.y, c.z)).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
    for (const p of list) {
      check();
      if (!carried(dump)) break;
      let w = null;
      try {
        await hands.holdSafe(bot);
        w = await open.openChest(bot, p, { goals, walk: (goal, d, ms) => walk(goal, ms), label: `farm chest at ${fmt(p)}`,
          say: (t, kind) => { if (kind === "alert") notify(`Farming: ${t}`, kind); } });
        const c = clicks.create(bot, w, { check, log: (lvl, t) => log(lvl, `Farming: ${t}`) });
        for (let s = w.inventoryStart; s < w.inventoryEnd; s++) {
          const it = w.slots[s];
          if (!it || !dump(it, s - w.inventoryStart + 9)) continue;
          const before = it.count;
          await c.shift(s);
          if (w.slots[s] && w.slots[s].name === it.name && w.slots[s].count >= before) { problems.push(`the chest at ${fmt(p)} is full`); break; }
        }
        const counts = {};
        for (let s = 0; s < w.inventoryStart; s++) { const it = w.slots[s]; if (it) counts[it.name] = (counts[it.name] || 0) + it.count; }
        saveChestCount(crops.key(p), counts);
      } catch (e) { if (!active) throw e; problems.push(e.message); }
      finally { try { if (w) bot.closeWindow(w); } catch {} await nap(speedDelay(bot, "window", 250)); }
    }
    const left = carried(dump), stored = start - left;
    if (!stored && problems.length) throw new Error(problems.slice(0, 2).join("; "));
    return { stored, left, message: `put ${stored} crops in the farm chests${left ? `; ${left} didn't fit (${problems.slice(0, 2).join("; ") || "the chests are full"})` : ""}` };
  }

  // ---- Getting to the farm
  async function goToFarm(f, area) {
    const me = bot.entity.position, d = crops.flatDistance(area, me);
    if (d <= 1 && me.y >= area.lo.y - 3 && me.y <= area.hi.y + 4) return;
    if (d > f.walkMax) {
      if (!f.returnCommand) throw new Error(`${Math.round(d)} blocks from the farm, further than it walks (${f.walkMax}); set a return command like /home farm`);
      set("returning", `${Math.round(d)} blocks from the farm: ${f.returnCommand}`, "info");
      const moved = await lib("teleport").teleportStill(bot, f.returnCommand, { waitMs: (f.returnWaitSeconds + 15) * 1000, interrupted: () => !active,
        say: (t, kind) => notify(`Farming: ${t}`, kind) });
      if (!active) return;
      if (!moved) throw new Error(`${f.returnCommand} didn't move the bot (cooldown, combat, or it moved during the warm-up)`);
      try { await Promise.race([bot.waitForChunksToLoad?.(), nap(8000)]); } catch {}
      await nap(1000);
      if (crops.flatDistance(area, bot.entity.position) > f.walkMax) throw new Error(`${f.returnCommand} landed ${Math.round(crops.flatDistance(area, bot.entity.position))} blocks from the farm`);
    }
    const p = bot.entity.position;
    const tx = Math.max(area.lo.x, Math.min(area.hi.x, Math.floor(p.x))), tz = Math.max(area.lo.z, Math.min(area.hi.z, Math.floor(p.z)));
    const dist = crops.flatDistance(area, p);
    set("returning", `walking to the farm (${Math.round(dist)} blocks)`, dist > 8 ? "info" : undefined);
    const goal = goals.GoalNearXZ ? new goals.GoalNearXZ(tx, tz, 2) : new goals.GoalNear(tx, area.lo.y + 2, tz, 2);
    await walk(goal, Math.max(20000, dist * 1500));
  }

  // ---- The work
  async function harvest(job, f) {
    const c = CROPS[job.crop];
    const blk = bot.blockAt(job.pos);
    if (!blk || !c.blocks.includes(blk.name)) return false;
    if (c.age && Number(blk.getProperties?.().age ?? 0) < c.age) return false;
    // Melons, pumpkins, bamboo and cocoa break faster with the right tool; the rest by hand.
    const tool = ["fruit", "cocoa"].includes(c.kind) || job.crop === "bamboo" ? bot.pathfinder?.bestHarvestTool?.(blk) : null;
    if (tool && plainItem(tool)) { try { await bot.equip(tool, "hand"); } catch {} } else await lib("hands").holdSafe(bot);
    await bot.dig(blk, true);
    state.harvested++;
    await nap(speedDelay(bot, "click", 80));
    // Replant: the crop the row layout wants here when the bot has its seed, else the same crop.
    if (c.kind === "age") {
      const next = job.replant && job.replant !== job.crop && (job.planned || seedOf(CROPS[job.replant].seed)) ? job.replant : job.crop;
      // Where a building plan says what grows, nothing else is sown: it stays empty until there is some of it (potatoes and carrots changed places, and the build dug them out again).
      await plant({ pos: job.pos, soil: job.pos.offset(0, -1, 0), crop: next });
    }
    else if (c.kind === "cocoa" && job.log) await plantCocoa(job);
    return true;
  }
  const seedOf = name => bot.inventory.items().find(i => i.name === name && plainItem(i));
  function noSeed(crop) { if (!state.noSeeds.includes(crop)) state.noSeeds.push(crop); }
  async function plant(job) {
    const c = CROPS[job.crop];
    if (!isAirAt(job.pos)) return false;
    let soil = bot.blockAt(job.soil);
    // Trampled farmland turns to dirt: till it again when the bot has a hoe.
    if (soil && TILLABLE.test(soil.name) && c.soil.includes("farmland")) {
      const hoe = bot.inventory.items().find(i => /_hoe$/.test(i.name) && plainItem(i));
      if (hoe) { try { await bot.equip(hoe, "hand"); await bot.activateBlock(soil); await nap(speedDelay(bot, "click", 250)); soil = bot.blockAt(job.soil); } catch {} }
    }
    if (!soil || !c.soil.includes(soil.name)) return false;
    const seed = seedOf(c.seed);
    if (!seed) { noSeed(job.crop); return false; }
    await bot.equip(seed, "hand");
    try { await bot.placeBlock(soil, new Vec3(0, 1, 0)); } catch {}
    await nap(speedDelay(bot, "click", 60));
    const ok = c.blocks.includes(bot.blockAt(job.pos)?.name);
    if (ok) { state.planted++; memory.set(crops.key(job.soil), job.crop); state.noSeeds = state.noSeeds.filter(n => n !== job.crop); }
    return ok;
  }
  async function plantCocoa(job) {
    const log = bot.blockAt(job.log), seed = seedOf("cocoa_beans");
    if (!log || !isAirAt(job.pos)) return false;
    if (!seed) { noSeed("cocoa"); return false; }
    await bot.equip(seed, "hand");
    try { await bot.placeBlock(log, job.pos.minus(job.log)); } catch {}
    await nap(speedDelay(bot, "click", 60));
    const ok = bot.blockAt(job.pos)?.name === "cocoa";
    if (ok) state.planted++;
    return ok;
  }
  async function pick(job) {
    const blk = bot.blockAt(job.pos);
    if (!blk || !CROPS[job.crop].blocks.includes(blk.name)) return false;
    await lib("hands").holdSafe(bot);
    await bot.activateBlock(blk);
    state.picked++;
    return true;
  }
  // Combat is in charge: hiding from a trace, running from mobs (bots don't fight at the base,
  // The owner 2026-12-24), escaping a player or putting gear back on. It also pauses this job itself.
  const combatBusy = () => { const c = shared().combat; try { return !!(c?.isHiding?.(id) || c?.isFleeing?.(id) || c?.isEscaping?.(id) || c?.isRegearing?.(id)); } catch { return false; } };
  const isAirAt = p => { const b = bot.blockAt(p); return !!b && /^(air|cave_air|void_air)$/.test(b.name); };

  // Walk over the drops lying in the farm (nearest first, a few at a time).
  async function collect(area) {
    const tried = new Set();
    for (let n = 0; n < 12 && active; n++) {
      const me = bot.entity.position;
      const drops = Object.values(bot.entities || {}).filter(e => e && e !== bot.entity && e.name === "item" && e.position && !tried.has(e.id)
        && area.insideFlat(e.position) && e.position.y >= area.lo.y - 1 && e.position.y <= area.hi.y + 2 && e.position.distanceTo(me) < 24)
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
      if (!drops.length) return false;
      if (isNight()) return;
      const e = drops[0]; tried.add(e.id);
      if (full(farmOf())) return;
      const p = e.position.floored();
      try { await walk(new goals.GoalNear(p.x, p.y, p.z, 0), 8000); } catch (err) { if (!active) return; }
      await nap(speedDelay(bot, "wait", 150));
    }
    return active;   // there may be more
  }

  // A shift at a base that finds no way from where the bot stands: on a roof, behind a wall that was closed meanwhile. The field itself is
  // fine to walk in, so it starts afresh from its home ("couldn't reach 64 spots", "No path to the goal!").
  let afresh = false;
  async function fromHome(f) {
    if (!f) return false;
    const T = lib("teleport"); if (!once || afresh || !f.returnCommand || T.missing?.(bot, f.returnCommand)) return false; afresh = true;
    set("returning", `no way to the field from here: ${f.returnCommand}`); const moved = await T.teleportStill(bot, f.returnCommand, { minDistance: 2, waitMs: ((f.returnWaitSeconds || 0) + 15) * 1000, interrupted: () => !active, say: (t, kind) => notify(`Farming: ${t}`, kind) });
    if (moved && active) { try { await Promise.race([bot.waitForChunksToLoad?.(), nap(8000)]); } catch {} await nap(1000); } return moved && active;
  }
  async function work(jobs, f, area) {
    let done = 0, missed = 0;
    for (const job of jobs) {
      if (!active || tripWanted || full(f)) break;
      if (isNight() && !f.farmAtNight) break;   // 1.0.1: stop mid-harvest at nightfall
      if (combatBusy()) break;   // Combat runs away (the owner 2026-12-24: no fighting at the base), hides or re-gears: give way
      if (job.type === "plant" && !seedOf(CROPS[job.crop].seed)) {
        const alt = (job.alts || []).find(n => seedOf(CROPS[n].seed));
        if (!alt) { noSeed(job.crop); continue; }
        job.crop = alt;
      }
      try {
        if (!await near(job.pos)) { if (once && !done && ++missed >= 8) break; continue; }   // eight in a row, all over the field: it isn't the plants
        const ok = job.type === "harvest" ? await harvest(job, f) : job.type === "plant" ? await plant(job) : await pick(job);
        if (ok) done++;
      } catch (e) {
        if (!active) return done;
        log("warn", `Farming: ${job.type} ${job.crop} at ${fmt(job.pos)}: ${e.message}`);
      }
      await nap(speedDelay(bot, "click", 120));   // a real pause between blocks
      if (done && done % 10 === 0) await collect(area);
    }
    await collect(area);
    return done;
  }

  // 1.0.1 (the owner, 2026-12-26: out of the farm before night, back in the morning). Night here
  // starts at the farm's leaveAt (11500: sunset is 12000, mobs spawn from about 13000) and ends
  // at 0 (sunrise), so it is out before anything spawns and only goes back in daylight.
  // 1.1.3 (the owner: "its night and its still farming"): the time comes from the clock module (the
  // server's packets plus real time, checked against the other bots), not mineflayer's count,
  // which fell behind. A clock it can't trust counts as night. Hostile mobs in or next to the
  // farm count too: something spawned, so it is dark there whatever the clock says.
  const HOSTILE = /^(zombie|zombie_villager|husk|drowned|skeleton|stray|bogged|spider|cave_spider|creeper|witch|enderman|slime|phantom|pillager|vindicator|silverfish|parched|zombie_horse|camel_husk)$/;
  const hostileNear = f => { if (!f?.corner1 || !f?.corner2) return null; const a = crops.box(f.corner1, f.corner2);
    return Object.values(bot.entities || {}).find(e => e && e !== bot.entity && HOSTILE.test(e.name || "") && e.position
      && e.position.x >= a.lo.x - 6 && e.position.x <= a.hi.x + 7 && e.position.z >= a.lo.z - 6 && e.position.z <= a.hi.z + 7
      && e.position.y >= a.lo.y - 4 && e.position.y <= a.hi.y + 4) || null; };
  const timeNow = () => { if (clock) return clock(); const t = bot.time?.timeOfDay; return { time: typeof t === "number" ? t : null, ok: typeof t === "number", why: "no game time yet" }; };
  let nightWhy = "";
  const isNight = () => {
    const f = farmOf();
    if (f?.farmAtNight) { nightWhy = ""; return false; }
    const c = timeNow();
    if (!c.ok) { nightWhy = `the game clock can't be trusted (${c.why})`; return true; }
    if (c.time >= (f?.leaveAt ?? 11500) || c.time < 0) { nightWhy = `night time (game time ${c.time})`; return true; }
    const mob = hostileNear(f);
    if (mob) { nightWhy = `a ${mob.name} is at the farm (game time ${c.time})`; return true; }
    nightWhy = ""; return false;
  };
  const inFarm = f => { const e = bot.entity?.position; if (!e || !f?.corner1 || !f?.corner2) return false; const a = crops.box(f.corner1, f.corner2), p = e.floored();
    return p.x >= a.lo.x - 2 && p.x <= a.hi.x + 2 && p.z >= a.lo.z - 2 && p.z <= a.hi.z + 2 && p.y >= a.lo.y - 3 && p.y <= a.hi.y + 6; };
  let safeTries = 0;
  // /home standing still for the warm-up (core's shared teleport), like the other jobs.
  async function home() {
    let ok = false;
    try { ok = await lib("teleport").teleportStill(bot, "/home", { waitMs: 25000, interrupted: () => !active, say: (t, kind) => notify(`Farming: ${t}`, kind) }); }
    catch (e) { log("warn", `Farming: /home: ${e.message}`); }
    if (!ok && active) { try { bot.chat("/home"); } catch {} await rest(8000); }
  }
  async function toSafety(f) {
    if (!inFarm(f) && (!f.safeSpot || bot.entity.position.distanceTo(new Vec3(f.safeSpot.x, f.safeSpot.y, f.safeSpot.z)) < 6)) return true;
    set("night", f.safeSpot ? `${nightWhy || "night time"}: going to the safe spot at ${fmt(f.safeSpot)}` : `${nightWhy || "night time"}: going /home (no night safe spot set)`, "info");
    try {
      if (f.safeSpot) await walk(new goals.GoalNear(f.safeSpot.x, f.safeSpot.y, f.safeSpot.z, 2), Math.max(20000, bot.entity.position.distanceTo(new Vec3(f.safeSpot.x, f.safeSpot.y, f.safeSpot.z)) * 1500), { safe: true });
      else await home();
    } catch (e) { if (!active) return false; log("warn", `Farming: couldn't reach the night safe spot: ${e.message}`); }
    if (inFarm(f) && ++safeTries >= 2) { log("warn", "Farming: still in the farm at night after two tries; using /home"); await home(); safeTries = 0; }
    return !inFarm(f);
  }
  const label = n => CROPS[n]?.label || n;

  let nightTried = false;
  async function loop() {
    while (active) {
      try {
        const f = farmOf();
        if (!f) { set("paused", "this farm was removed", "alert"); await rest(10000); continue; }
        const why = require("./store").missing(f);
        if (why) { set("paused", why, "alert"); await rest(10000); continue; }
        if (!online()) { set("waiting", "waiting for the bot to be in game"); await rest(2000); continue; }
        if (combatBusy()) { set("waiting", "Combat is hiding, running away or gearing up"); await rest(3000); continue; }
        const area = crops.box(f.corner1, f.corner2), dump = plan(f);
        if (tripWanted) {
          const reason = tripWanted; tripWanted = null;
          let r;
          try { r = await deliver(f, reason); settle({ ok: true, message: r.message, left: r.left || 0 }); }
          catch (e) { settle({ ok: false, message: e.message }); throw e; }
          continue;
        }
        if (isNight() && !f.farmAtNight) {
          // Drop the harvest off on the way out, but a failed drop-off never keeps it in the farm.
          if (carried(dump) && !nightTried) { nightTried = true; try { await deliver(f, "night time"); } catch (e) { if (!active) break; log("warn", `Farming: night drop-off failed: ${e.message}`); } continue; }
          if (!await toSafety(f)) { await rest(5000); continue; }
          set("night", `${nightWhy || "night time"}: waiting out of the farm (farming at night is off)`, state.status !== "night" ? "info" : undefined);
          await rest(20000); continue;
        }
        nightTried = false;
        if (guard) { await goToFarm(f, area); if (!active) break; misses = 0; set("waiting", "stays at the field: crops only grow while somebody is near"); await rest(20000); continue; }
        if (full(f)) { await deliver(f, "inventory is full"); if (full(f)) { set("paused", "inventory is still full (no room for crops)", "alert"); await rest(30000); } continue; }

        const enabled = new Set(Object.entries(f.crops).filter(([, c]) => c.on).map(([n]) => n));
        const stock = {};
        for (const n of enabled) stock[n] = stockOf(f, n);
        state.stock = Object.fromEntries([...enabled].map(n => [n, { ...stock[n], target: f.crops[n].target || 0, item: CROPS[n].item }]));
        const want = n => !f.crops[n].target || stock[n].n < f.crops[n].target;
        if (![...enabled].some(want)) {
          if (carried(dump)) { await deliver(f, "stock targets reached"); continue; }
          set("stocked", `every crop is at its stock target (${[...enabled].map(n => `${label(n)} ${stock[n].n}/${f.crops[n].target}`).join(", ")}); checking again in a minute`, state.status !== "stocked" ? "info" : undefined);
          await rest(60000); continue;
        }

        await goToFarm(f, area);
        if (!active) break;
        const F = lib("finder");
        const finder = Object.assign(o => F.findBlocks(bot, o), { get lastTruncated() { return F.findBlocks.lastTruncated; } });
        const scanned = crops.scan(bot, { area, enabled, want, memory, slice: slice(), finder, layout: f.layout, rowAxis: f.rowAxis, plan: f.plan });
        state.seen = scanned.seen;
        // 1.1.0 (the owner: "no seeds" while crops stood ripe): ripe crops first, they give the seeds;
        // empty soil only where it has a seed for (the row's crop, else another crop that fits).
        const ripe = scanned.jobs.filter(j => j.type !== "plant");
        const sow = [];
        for (const j of scanned.jobs) {
          if (j.type !== "plant") continue;
          const crop = [j.crop, ...(j.alts || [])].find(n => seedOf(CROPS[n].seed));
          if (crop) sow.push({ ...j, crop }); else noSeed(j.crop);
        }
        const jobs = [...ripe, ...sow];
        if (!jobs.length && once) { for (let n = 0; n < 4 && active && !full(f) && await collect(area); n++); if (!active) break; last = true; const left = plan(f); if (carried(left)) await deliver(f, "the field is done"); return finish({ ok: true, message: `harvested ${state.harvested}, planted ${state.planted}, delivered ${state.delivered}` }); }
        if (!jobs.length) {
          if (carried(dump) >= f.deliverIdleAt) { await deliver(f, "nothing ripe right now"); continue; }
          const capped = [...enabled].filter(n => !want(n)).map(label);
          set("waiting", `nothing ripe: waiting for crops to grow${capped.length ? ` (${capped.join(", ")} at the stock target)` : ""}${state.noSeeds.length ? `; no seeds for ${state.noSeeds.map(label).join(", ")}` : ""}`);
          await rest(f.idleSeconds * 1000); continue;
        }
        const harvests = jobs.filter(j => j.type !== "plant").length, plants = jobs.length - harvests;
        set("farming", `${harvests ? `${harvests} ripe` : ""}${harvests && plants ? ", " : ""}${plants ? `${plants} to plant` : ""}`, state.status !== "farming" ? "info" : undefined);
        const done = await work(ripe.length ? ripe.slice(0, 64) : sow.slice(0, 64), f, area);
        if (!done && once && !tripWanted && !full(f) && await fromHome(f)) continue;
        if (!done && once && ++misses > 2) { last = true; if (carried(plan(f))) await deliver(f, "nothing more to reach"); return finish({ ok: false, message: `couldn't reach ${jobs.length} spots` }); }
        if (!done) { set("waiting", `couldn't reach or work any of the ${jobs.length} spots; trying again in ${f.idleSeconds}s${state.noSeeds.length ? ` (no seeds for ${state.noSeeds.map(label).join(", ")})` : ""}`); await rest(f.idleSeconds * 1000); }
      } catch (e) {
        if (!active) break;
        if (e.night) { await nap(200); continue; }   // the night watch stopped a walk: the night branch takes over
        if (await fromHome(farmOf()).catch(() => false)) continue; if (!active) break;
        if (once && ++misses > 2) return finish({ ok: false, message: e.message });
        set("paused", `${e.message}; trying again in 30s`, "alert");
        log("warn", `Farming: ${e.message}`);
        await rest(30000);
      }
    }
  }

  function finish(r) { stop(); once(r); }

  // 1.1.3: the night watch runs on its own timer, so no harvest pass, walk or wait holds it up.
  // At nightfall (or an untrusted clock, or a mob at the farm) it stops the walk and the digging
  // in progress and wakes the loop, whose night branch takes the bot out. It also logs the game
  // time whenever the bot goes into or out of the farm.
  let watchTimer = null, wasIn = null, leaving = false;
  function watchTick() {
    if (!active) return;
    try {
      const f = farmOf(); if (!f || !bot.entity) return;
      const c = timeNow(), here = inFarm(f), night = isNight();
      if (wasIn !== null && here !== wasIn) log("info", `Farming: ${here ? "went into" : "left"} the farm at game time ${c.time ?? "?"}${c.ok ? "" : ` (clock not trusted: ${c.why})`}${night ? `; ${nightWhy}` : ""}`);
      wasIn = here;
      if (night && here && !leaving) {
        leaving = true;
        log("info", `Farming: ${nightWhy}: stopping work and leaving the farm`);
        for (const a of [...aborts]) a();
        try { bot.stopDigging?.(); } catch {}
        try { bot.pathfinder?.setGoal(null); } catch {}
        for (const done of [...rests]) done();
      }
      if (!night || !here) leaving = false;
    } catch (e) { log("warn", `Farming: night watch: ${e.message}`); }
  }
  function start() { if (active) return; active = true; wasIn = null; leaving = false; watchTimer = setInterval(watchTick, watchMs); loop(); }
  function stop() {
    active = false;
    clearInterval(watchTimer); watchTimer = null;
    for (const done of [...naps]) done();
    try { bot.pathfinder?.setGoal(null); } catch {}
    try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
    set("stopped");
    settle({ ok: false, message: "farming stopped (or the bot left)" });
  }
  // Deliver now (button, Dump all bots). Resolves with { ok, message, left } when it's done.
  function requestTrip(reason = "you asked it to") {
    const p = new Promise(res => waiters.push(res));
    tripWanted = reason;
    for (const done of [...rests]) done();
    return p;
  }
  const view = () => ({ ...state, empty: bot.inventory?.emptySlotCount?.() ?? null, time: timeNow().time ?? null, clock: timeNow(), night: isNight(), nightWhy });
  return { start, stop, requestTrip, state, view, _memory: memory, _exempt: exemptOwnFarm };
}
module.exports = { createRunner };
