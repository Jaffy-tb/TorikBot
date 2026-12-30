// Gear: what a bot does after a death (home, its dropped items, a finished kit, storage), a
// gear-up on request, and armor for a bot that has nothing to do.
const lib = require("./core-lib");
const items = require("./items");
const creatures = require("./creatures");
const { createKits, spotOf } = require("./kitbox");
const { print } = require("./hands");
const { distSq } = require("./nearby");
const { at, plainPos } = require("./text");
const { Preempted } = require("./hold");
const OWNER = "regear";
const LYING_MS = 285000, RUN_MS = 12 * 60000, MANY_MS = 10 * 60000, IDLE_MS = 30 * 60000;
const CARGO_KEEP = /shulker_box$|_bucket$|^(bucket|totem_of_undying|torch|soul_torch|crafting_table|elytra|firework_rocket|flint_and_steel|shears|bow|crossbow|arrow|spectral_arrow|tipped_arrow|shield|fishing_rod|enchanted_book|ender_pearl|trident|mace)$/;
const GEAR_KINDS = [...items.TOOLS, ...items.ARMOR];

module.exports = function createGear(guard, claims) {
  const { bot, id, hold, jobs, hands, saved, armor } = guard;
  const kits = createKits(guard, claims);
  let state = saved.gear.get(id), run = null, travelling = false, status = null;
  let snap = null, snapMoves = -1, deaths = [], chat = [], calm = 0, idleAt = 0;
  const self = { recovered: null, kits: 0, fetched: 0, problem: null, kits_: kits, snapshot, onDeath, onSpawn, onLine, resume, tick, gearUp, view, finishedSword: kits.finishedSword,
    active: () => !!run };
  const save = () => { if (state) saved.gear.set(id, state); else saved.gear.set(id, null); };
  const o = () => guard.options;
  const log = (level, text) => guard.log(level, text);

  // ---- what it has and what it needs ----
  const carried = () => hands.carried();
  const worn = () => items.ARMOR.map(k => hands.slots()[items.WORN_AT[k]]).filter(Boolean);
  function roleTools() {
    if (saved.table("gathering_running")[id]) return items.TOOLS;
    return guard.isStorageBot() ? [] : ["sword"];
  }
  function bestOf(kind) {
    const list = [...carried(), ...(items.ARMOR.includes(kind) ? worn() : [])].filter(i => items.kindOf(i.name) === kind);
    return list.reduce((a, b) => !a || items.compare(items.rank(b, bot.registry), items.rank(a, bot.registry)) > 0 ? b : a, null);
  }
  const missingTools = () => (state?.need || []).filter(k => items.TOOLS.includes(k) && !bestOf(k));
  const emptySlots = () => items.ARMOR.filter(k => !hands.slots()[items.WORN_AT[k]]);
  const count = names => carried().filter(i => names.has(i.name)).reduce((n, i) => n + (i.count || 1), 0) + worn().filter(i => names.has(i.name)).length;

  // Every 2 seconds: what it would lose. Only when something moved.
  function snapshot() {
    if (!(bot.health > 0) || bot.currentWindow || snapMoves === guard.moves) return;
    snapMoves = guard.moves;
    snap = [...carried().map(i => ({ name: i.name, count: i.count || 1 })), ...worn().map(i => ({ name: i.name, count: 1, worn: true }))];
  }

  // ---- a death ----
  const byName = () => String(bot.username || guard.name || "").toLowerCase();
  function onLine(text, t = Date.now()) {
    const who = byName(); text = String(text).trim();
    if (!who || text.startsWith("<") || !text.toLowerCase().includes(who)) return;
    chat.push({ t, text }); if (chat.length > 6) chat.shift();
  }
  function onDeath(endFlee) {
    const pos = bot.entity?.position, near = guard.nearHome(), t = Date.now();
    const hits = guard.rescue?.lastHits();
    log("warn", `Combat: the bot died at ${at(pos)}; it goes home after respawning${hits ? ` (hurt by ${hits})` : ""}`);
    guard.tell(`Combat: the bot died at ${at(pos)}; going home after respawning`);
    setTimeout(() => {
      const lines = chat.filter(l => Date.now() - l.t <= 8000).slice(-2).map(l => l.text);
      log("warn", `Combat: death message: ${lines.join(" | ") || "(none seen in chat)"}`);
    }, 3000).unref?.();
    deaths = deaths.filter(d => t - d < MANY_MS); deaths.push(t);
    stopRun();
    const lost = snap || []; snap = null; snapMoves = -1;
    const want = new Set(roleTools()), need = new Set(state?.need || []);
    for (const i of lost) { const k = items.kindOf(i.name); if (items.ARMOR.includes(k) || want.has(k)) need.add(k); }
    jobs.handOver("flee", OWNER);
    const wants = o().recoverItems || o().useKits || o().regear || o().storageArmor, paused = [...new Set([...(state?.paused || []), ...jobs.names(OWNER)])];
    // Died again on the way with nothing on it: what lies at home is still worth the walk.
    const first = !lost.length && state?.near && state.lost.length && t - state.at < LYING_MS ? state : null;
    state = wants || paused.length ? { at: first?.at ?? t, pos: first?.pos || plainPos(pos), near: first ? true : near, lost: first?.lost || lost, need: [...need], tries: 0, box: state?.box || null, paused } : null;
    save(); self.recovered = null; self.problem = null; travelling = true;
    if (state) hold.take(OWNER);
    endFlee?.();
  }
  function stopRun() { if (run) { run.over = true; run = null; } status = null; }
  function begin(job, then) {
    stopRun();
    const token = run = { over: false };
    hold.asHolder(OWNER, async () => {
      try { await job(); } catch (e) { if (!token.over && !guard.closed) then?.(e); }
      finally { if (run === token) { run = null; status = null; } }
    }, token);
  }
  // After the respawn.
  function onSpawn() {
    if (!travelling) return;
    travelling = false;
    begin(goHomeAfterDeath, e => { log("warn", `Combat: going home after dying: ${e.message}`); hold.drop(OWNER); });
  }
  async function goHomeAfterDeath() {
    status = "going home";
    for (let i = 0; i < 20 && guard.nowhere(); i++) await guard.nap(250);
    await guard.nap(1500);
    if (hold.ended() || !bot.entity) return;
    if (guard.hide.active()) { log("info", "Combat: respawned while hiding from a trace; no /home now"); hold.drop(OWNER); return; }
    const home = guard.home(), cmd = o().traceReturnCommand || "/home";
    if (!guard.nearHome()) {
      if (deaths.filter(d => Date.now() - d < MANY_MS).length >= 3) {
        const text = "Combat: died 3 times in 10 minutes; waiting 3 minutes before going home";
        log("warn", text); guard.tell(text);
        await guard.nap(180000);
      }
      log("info", `Combat: respawned at ${at(bot.entity?.position)}; going home with ${cmd}`);
      let there = false;
      for (let i = 0; i < 3 && !there; i++) {
        if (i) await guard.nap(5000);
        if (hold.ended() || !bot.entity) return;
        if (guard.hide.active()) { hold.drop(OWNER); return; }
        const moved = await lib("teleport").teleportStill(bot, cmd, { waitMs: 25000, interrupted: () => hold.ended() || !bot.entity || guard.hide.active() });
        if (!moved && lib("teleport").missing?.(bot, cmd)) {   // no /home on this server: on foot, if it isn't too far
          await lib("teleport").walkHome(bot, { interrupted: () => hold.ended() || !bot.entity || guard.hide.active(), arrived: guard.nearHome }); there = home ? guard.nearHome() : false; break;
        }
        there = home ? guard.nearHome() : moved;
      }
      if (hold.ended()) return;
      if (!there) {
        if (guard.hide.active()) { hold.drop(OWNER); return; }
        log("warn", `Combat: ${cmd} after dying didn't get the bot home (it's at ${at(bot.entity?.position)})`);
        guard.tell(`Combat: ${cmd} after dying didn't get the bot home`);
        hold.drop(OWNER); return;
      }
      log("info", `Combat: ${cmd} took the bot home (${at(bot.entity.position)})`);
      guard.tell(`Combat: back home with ${cmd} after dying`, "info");
    }
    if (!home) { finish(); return; }     // nothing known to fetch gear from
    if (state) await wholeRun(); else hold.drop(OWNER);
  }

  // ---- one run at home ----
  const trouble = [];
  const problem = text => { self.problem = text; trouble.push(text); log("warn", `Gear: ${text}`); };
  async function step(name, fn) {
    for (let i = 0; i < 3; i++) {
      await myTurn();
      status = name;
      try { await fn(); if (hold.top() === OWNER || hold.ended()) return; }
      catch (e) {
        if (hold.ended()) throw e;
        if (!(e instanceof Preempted) && hold.top() === OWNER) { problem(`${name}: ${e.message}`); return; }
      }
      // A trace or a flee took the bot: this step again afterwards.
    }
  }
  async function myTurn() { while (!hold.ended() && !guard.closed && hold.top() !== OWNER) { if (!hold.has(OWNER)) hold.take(OWNER); else await guard.nap(500); } if (hold.ended() || guard.closed) throw new Preempted(); }
  function wholeRun() {
    hold.take(OWNER);
    state.tries = (state.tries || 0) + 1; save();
    trouble.length = 0;
    const token = run, asked = !!state.asked, late = setTimeout(() => { if (run !== token || !token) return; stopRun(); problem("took over 12 minutes"); finishRun(asked, true); }, RUN_MS);
    late.unref?.();
    return (asked ? gearUpSteps() : deathSteps()).then(ok => { if (!hold.ended()) finishRun(asked, !ok); }).finally(() => clearTimeout(late));
  }
  async function deathSteps() {
    const opt = o();
    if (opt.recoverItems && state.near && state.pos) await step("getting its dropped items", recover);
    await step("putting armor on", () => armor.wearBest(guard.check));
    if (state.box || state.carry || (opt.useKits && missingTools().length)) await step("using a finished kit", async () => { if (await kits.use(state, save, problem)) self.kits++; });
    if (opt.regear) for (const kind of missingTools()) await step(`getting a ${kind} from storage`, () => fetch(kind));
    if (opt.regear || opt.storageArmor) await step("getting armor from storage", fillArmor);
    return true;
  }
  function finishRun(asked, failed) {
    if (!state) return;
    if (!state.asked) {
      const without = [...missingTools(), ...emptySlots().filter(k => (state.need || []).includes(k))];
      const again = state.box ? 3 : failed || (without.some(k => items.TOOLS.includes(k)) && o().useKits && kits.mayHave() && trouble.length) ? 2 : 0;
      if (state.tries < again && guard.nearHome()) { log("info", "Gear: trying again in a minute"); hold.drop(OWNER); return; }
      finish(without.length ? `Back at work after dying, still without: ${without.join(", ")}` : "Back at work after dying, with its gear", without.length ? "alert" : "info");
      return;
    }
    const tools = roleTools().filter(k => !bestOf(k)), missing = [...tools, ...emptySlots()], home = guard.nearHome();
    const low = [...roleTools(), ...items.ARMOR].map(k => [k, bestOf(k)]).filter(([, i]) => i && i.name !== "elytra" && items.tierOf(i.name) < 4).map(([k, i]) => `${k} (${items.materialOf(i.name) || i.name})`);
    const most = state.box ? 3 : !home || failed || (tools.length && !state.noKit && o().useKits && kits.mayHave()) ? 2 : 0;
    if (state.tries < most) { log("info", `Gear: ${home ? "not finished" : "not home"}; trying again in a minute`); guard.tell("Gear-up: not finished yet; trying again in a minute", "info"); hold.drop(OWNER); return; }
    const bits = [missing.length && `still without: ${missing.join(", ")}`, low.length && `below netherite: ${low.join(", ")}`, state.box && `the kit box still stands at ${at(state.box)}`, !home && "the bot isn't at home"].filter(Boolean);
    finish(bits.length ? `Gear-up incomplete, ${bits.join("; ")}` : "Geared up", missing.length || state.box || !home ? "alert" : "info");
  }
  function finish(text = null, kind = "info") {
    state = null; save(); status = null;
    hold.drop(OWNER);
    jobs.resume(OWNER, "Gear");
    if (text) { guard.tell(text, kind); log("info", `Gear: ${text}`); }
  }

  // ---- the steps ----
  async function recover() {
    if (deaths.filter(d => Date.now() - d < MANY_MS).length >= 3) { log("info", "Gear: died there 3 times in 10 minutes; leaving the dropped items"); return; }
    const total = state.lost.reduce((n, i) => n + i.count, 0), until = state.at + LYING_MS, names = new Set(state.lost.map(i => i.name));
    if (!total || until - Date.now() < 10000 || (self.recovered?.at !== state.at && count(names) >= total * 0.8)) return;
    const before = self.recovered?.at === state.at ? self.recovered.before : count(names);
    const mark = () => { self.recovered = { at: state.at, before, got: Math.max(0, Math.min(total, count(names) - before)), total }; };
    mark();
    const spot = state.pos, far = () => Math.sqrt(distSq(spot, bot.entity.position));
    const danger = () => far() > 12 && guard.mobs.within(Math.min(96, far() + 8), e => creatures.kindOf(e) === "hostile" && distSq(e.position, spot) <= 64).length > 0;
    for (let i = 0; i < 45 && danger(); i++) { guard.check(); await guard.nap(1000); }
    const goals = guard.goals, p = spotOf(spot);
    for (let i = 1; far() > 4; i++) {
      guard.check();
      try { await guard.walk(new goals.GoalNear(p.x, p.y, p.z, 2), "where it died", 90000); break; }
      catch (e) { guard.check(); if (i >= 3) throw new Error(`couldn't walk to where it died: ${e.message}`); await guard.nap(1000); }
    }
    const failed = new Map();
    const nameOf = e => { try { return e.getDroppedItem()?.name ?? null; } catch { return null; } };
    const lying = () => Object.values(bot.entities).filter(e => e?.name === "item" && e.position && e.isValid !== false && (failed.get(e.id) || 0) < 2 && Math.min(distSq(e.position, spot), distSq(e.position, bot.entity.position)) <= 144)
      .filter(e => { const n = nameOf(e); return n === null || names.has(n); }).sort((a, b) => distSq(a.position, bot.entity.position) - distSq(b.position, bot.entity.position));
    for (let empty = 0; empty < 2 && Date.now() < until;) {
      guard.check();
      const e = lying()[0];
      if (!e) { empty++; await guard.nap(500); continue; }
      empty = 0;
      const q = e.position.floored();
      try { await guard.walk(new goals.GoalBlock(q.x, q.y, q.z), "a dropped item", 15000); } catch { guard.check(); }
      await guard.nap(400);
      if (bot.entities[e.id] === e && e.isValid !== false) failed.set(e.id, (failed.get(e.id) || 0) + 1);
      mark();
    }
    mark();
    guard.tell(`Got back ${self.recovered.got} of ${total} items it dropped when it died`, "info");
    log("info", `Gear: got back ${self.recovered.got} of ${total} dropped items`);
  }

  // The pieces of a kind that storage holds and this bot may take, the best first.
  function onOffer(kind) {
    const api = bot.torikAlone?.() ? bot.torikStorage?.() : guard.shared().storage; if (typeof api?.sources !== "function") return [];   // a crew on its own only has what its own storage holds
    const out = [];
    for (const name of items.namesOf(kind)) {
      let rows = []; try { rows = api.sources(name, { plain: false }) || []; } catch {}
      for (const r of rows) if (r?.chest && mayTake(r.desc || { name })) out.push({ name, chest: r.chest, rank: items.rank({ ...r.desc, name }, bot.registry), desc: { ...r.desc, name } });
    }
    return out.sort((a, b) => items.compare(b.rank, a.rank));
  }
  function mayTake(item) {
    if (items.cursed(item, bot.registry)) return false;
    const kitsJob = guard.shared().jobs?.kits;
    try {
      if (typeof kitsJob?.claims === "function") return !kitsJob.claims(item);
      if (kitsJob?.openOrders?.()) return !lib("customItems").keyOf(item) && !item.customName;
    } catch { return false; }
    return true;
  }
  // Take the best piece of a kind out of storage, if it beats `than` (an item) .
  async function fetch(kind, than = null) {
    for (let i = 0; i < 2; i++) {
      guard.check();
      const best = onOffer(kind)[0];
      if (!best || (than && items.compare(best.rank, items.rank(than, bot.registry)) <= 0)) return false;
      const f = items.swordFacts(best.desc, bot.registry), good = it => items.compare(items.rank(it, bot.registry), best.rank) >= 0 && mayTake(it);
      log("info", `Gear: taking ${items.words(best.name)}${kind === "sword" ? ` (Sharpness ${f.sharp}, XP Boost ${f.xp})` : ""} from storage`);
      const r = await lib("trade").chests.takeFromNetwork(bot, { api: guard.shared().storage, item: best.name, need: 1, exact: true, pick: good, chests: [best.chest], goals: guard.goals, walk: guard.walk, say: t => log("info", `Gear: ${t}`), check: guard.check, by: "combat" });
      if (r.got > 0) { self.fetched++; return true; }
      if (r.problems.length) { guard.check(); if (i) throw new Error(r.problems[r.problems.length - 1]); }
    }
    return false;
  }
  async function fillArmor() {
    await armor.wearBest(guard.check);
    if (emptySlots().length) await guard.shared().storage?.refresh?.(bot, { goals: guard.goals, walk: guard.walk, check: guard.check });   // no storage plugin: look into the picked chests
    let got = false;
    for (const kind of emptySlots()) got = await fetch(kind) || got;
    if (got) await armor.wearBest(guard.check);
  }

  // ---- gear-up on request ----
  function gearUp({ force = false, box = null, kit = true } = {}) {
    const no = why => { throw Object.assign(new Error(`Can't gear up: ${why}`), { status: 409 }); };
    if (!bot.entity || !(bot.health > 0)) no("the bot isn't in game");
    if (state || run || travelling) no("it is already getting gear");
    if (guard.hide.active() || guard.flee.active()) no("it is hiding or running away right now");
    let p = null;
    if (box) {
      p = [box.x, box.y, box.z].every(v => v !== null && v !== "" && Number.isFinite(Number(v))) ? spotOf({ x: Number(box.x), y: Number(box.y), z: Number(box.z) }) : no("box must be { x, y, z }");
      const c = kits.chest();
      if (!c || c.distanceTo(p) > 32) no("that box isn't within 32 blocks of the finished kits chest");
    }
    state = { at: Date.now(), pos: null, near: false, lost: [], need: [...roleTools()], tries: 0, box: plainPos(p), asked: true, force: !!force, noKit: kit === false, paused: [] };
    save(); self.problem = null;
    hold.take(OWNER);
    pauseJobs();
    begin(wholeRun, failedRun);
  }
  const failedRun = e => { if (e instanceof Preempted && !state) return; problem(e.message); finishRun(!!state?.asked, true); };
  const pauseJobs = () => { jobs.pause(OWNER, "Gear", state.paused); state.paused = jobs.names(OWNER); save(); };
  const netherite = kind => { const b = bestOf(kind); return !!b && items.tierOf(b.name) === 4; };
  const weak = () => [...roleTools(), ...items.ARMOR].filter(k => !netherite(k) && hands.slots()[items.WORN_AT[k]]?.name !== "elytra");
  async function gearUpSteps() {
    let home = false;
    await step("going home", async () => { home = await guard.goHome(4); });
    if (!home) { problem("couldn't get home"); return false; }
    await step("putting armor on", () => armor.wearBest(guard.check));
    const standing = !!state.box || !!state.carry;
    if (standing || (!state.noKit && o().useKits && (state.force || weak().length))) await step("using a finished kit", async () => {
      if (hands.carried().length > 36 - 12) await kits.toDump(i => !items.kindOf(i.name) && !CARGO_KEEP.test(i.name) && !bot.registry?.foodsByName?.[i.name]);
      if (await kits.use(state, save, problem)) { self.kits++; state.force = false; save(); }
    });
    else if (!weak().length) log("info", "Gear: already has netherite gear in every slot it uses; no kit needed");
    for (const kind of weak()) await step(`getting a better ${kind} from storage`, () => fetch(kind, bestOf(kind)));
    await step("getting armor from storage", fillArmor);
    await step("putting the old gear away", putAwaySpares);
    return guard.nearHome();
  }
  // Gear the bot has something better for.
  function spares() {
    const out = [], reg = bot.registry, bag = carried(), gatherer = !!saved.table("gathering_running")[id];
    const silk = i => (items.enchOf(i, reg).silk_touch || 0) > 0;
    for (const i of bag) {
      const kind = items.kindOf(i.name);
      if (!GEAR_KINDS.includes(kind)) continue;
      if (items.ARMOR.includes(kind)) { const on = hands.slots()[items.WORN_AT[kind]]; if (on && on.name !== "elytra" && items.armorScore(i, reg) <= items.armorScore(on, reg)) out.push(i); continue; }
      const best = bestOf(kind);
      if (i === best || items.tierOf(best.name) < 4) continue;
      if (gatherer ? !silk(i) || silk(best) : items.tierOf(i.name) < 4 && !items.enchOf(i, reg).xp && !silk(i)) out.push(i);
    }
    return out;
  }
  // The chest window shows copies of the bot's items under other slot numbers, so a spare is
  // found again by what it is, and no more of them go in than were counted here.
  async function putAwaySpares() {
    const left = new Map(); for (const i of spares()) left.set(print(i), (left.get(print(i)) || 0) + 1);
    if (!left.size) return;
    const trade = lib("trade"), name = trade.chests.dumpChestName(guard.db), open = () => [...left.values()].reduce((a, b) => a + b, 0);
    const r = await trade.chests.withNamedChest(bot, { name, known: trade.chests.namedSpots(guard.db, name), probeRadius: 24, probeMax: 32, goals: guard.goals, walk: guard.walk, say: t => log("info", `Gear: ${t}`), check: guard.check }, async w => {
      const have = key => trade.inventory.playerSlots(w).filter(s => w.slots[s] && print(w.slots[s]) === key);
      for (const [key, n] of [...left]) for (let i = 0; i < n; i++) {
        const slots = have(key); if (!slots.length) { left.delete(key); break; }
        await bot.clickWindow(slots[0], 0, 1); await trade.inventory.sync(bot, w);
        if (have(key).length < slots.length) { if (left.get(key) > 1) left.set(key, left.get(key) - 1); else left.delete(key); } else break;
      }
      return { done: !left.size };
    });
    if (open()) throw new Error(`${open()} old pieces didn't go into the "${name}" chest${r.problems.length ? `: ${r.problems[r.problems.length - 1]}` : ""}`);
  }

  // ---- every 15 seconds ----
  function tick() {
    if (guard.closed || run || travelling || !bot.entity || !(bot.health > 0) || !(guard.nearHome() || state?.asked) || guard.hide.active() || guard.flee.active()) { calm = 0; return; }
    if (state) { hold.take(OWNER); if (state.asked) pauseJobs(); begin(wholeRun, failedRun); return; }
    if (!o().storageArmor || Date.now() - idleAt < IDLE_MS || !emptySlots().length || !idle()) { calm = 0; return; }
    if (++calm < 2) return;
    calm = 0; idleAt = Date.now();
    const kindsHere = emptySlots();
    if (!kindsHere.some(k => carried().some(i => items.kindOf(i.name) === k && !items.cursed(i, bot.registry)) || onOffer(k).length)) return;
    hold.take(OWNER);
    begin(async () => { await step("getting armor from storage", fillArmor); if (!hold.ended()) hold.drop(OWNER); }, () => hold.drop(OWNER));
  }
  function idle() {
    if (bot.torikHold || bot.currentWindow || bot.targetDigBlock || bot.usingHeldItem || bot.pathfinder?.isMoving?.() || bot.pathfinder?.goal || guard.eating() || hands.busy) return false;
    try { if (guard.shared().xpfarm?.isFarming?.(id) || guard.taskRunning()) return false; } catch { return false; }
    return !jobs.busy();
  }
  // After a reconnect or a restart: the next tick at home goes on; a bot that never got home
  // after its death still has to go there.
  function resume() {
    if (!state || run || travelling) return;
    jobs.adopt(OWNER, state.paused || []);
    if (!state.asked && !state.tries && !guard.nearHome() && !guard.hide.active() && !guard.flee.active()) { travelling = true; hold.take(OWNER); onSpawn(); }
    else if (state.asked) { hold.take(OWNER); pauseJobs(); begin(wholeRun, failedRun); }
  }
  function view() {
    return { active: !!run, pending: !!state && !run, status: run ? status : state ? "waiting until it's home" : null, recovered: self.recovered ? { got: self.recovered.got, total: self.recovered.total } : null, kits: self.kits, fetched: self.fetched, problem: self.problem };
  }
  self.stop = stopRun;
  return self;
};
