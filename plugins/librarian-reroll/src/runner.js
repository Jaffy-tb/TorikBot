// One bot in one hall, for as long as it is switched on: looks at new villagers, rerolls, locks what
// was found, gets supplies, and waits for more villagers. Several bots share the hall (hall.js).
const { createRun, ask, sleep, Interrupt } = require("./util");
const { createWork } = require("./work");
const { createSupplies, options, affordable } = require("./supplies");
const AWAY = 96;

function createRunner({ bot, id, name, hall, store, db, lib, goals, shared, storage = () => null, online, namer, say, log, finish = () => {}, waits = {}, now = Date.now }) {
  const idleMs = waits.idle ?? 4000; let status = "starting", detail = "", tries = 0, dead = false, homeAt = 0, homeWait = 5 * 60000, finished = null;
  const show = (s, d = "") => { status = s; detail = d; };
  const why = () => !online() ? { kind: "stop", detail: "the bot left" } : dead || !(bot.health > 0) ? { kind: "dead" }
    : bot.torikHold || ask(() => shared().combat?.isEscaping?.(id), false) || ask(() => shared().combat?.isFighting?.(id), false) ? { kind: "hold" } : null;
  const run = createRun(why), fences = lib("trade").fence, pf = bot.pathfinder;

  // ---- Walking: only between the hall's spots and its chests
  let fence = null;
  function area() {
    const h = hall.info(), spots = [...hall.spots.values()], near = (h.chests || []).concat(store.named()[store.config().chestName.toLowerCase()] || []);
    const f = fences.makeFence([{ x: h.x, y: h.y, z: h.z }, ...spots.flatMap(s => [s.villager, ...s.stands]), ...near.filter(p => Math.hypot(p.x - h.x, p.z - h.z) <= 160)], { margin: 20, vMargin: 8 });
    if (store.config().useStorage) f.grow(ask(() => db.prepare("SELECT x,y,z FROM chests WHERE enabled=1").all(), []).filter(p => Math.hypot(p.x - h.x, p.y - h.y, p.z - h.z) <= 128), 16);
    return f;
  }
  const walkGoal = (goal, label, ms = 45000) => run.race(fences.walk(bot, goal, { ms, label, fence, cancelled: () => run.interrupted(), alive: online }));
  const walk = (p, label) => walkGoal(new goals.GoalBlock(p.x, p.y, p.z), label);
  const hold = () => { try { pf?.setGoal(null); } catch {} try { bot.stopDigging?.(); } catch {} try { bot.clearControlStates?.(); } catch {} };

  const tell = (t, kind) => { detail = t; say(t, kind); };
  const work = createWork({ bot, by: id, hall, store, lib, run, walk, say: tell, log, namer, now, waits });
  const supplies = createSupplies({ bot, hall, store, db, lib, shared, storage, goals, run, walk: walkGoal, say: tell, log, now });

  const distance = () => { const me = bot.entity.position, h = hall.info(); return Math.min(Math.hypot(me.x - h.x, me.y - h.y, me.z - h.z), ...[...hall.spots.values()].map(s => Math.hypot(me.x - s.villager.x, me.y - s.villager.y, me.z - s.villager.z))); };
  const atHall = () => hall.here(bot) && distance() <= AWAY;
  const homeCommand = () => { const get = k => ask(() => JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "{}"), {}) || {}; return store.config().homeCommand || get("inventory_drop_config").homeCommand || get("your_chests").homeCommand || "/home"; };
  async function goBack() {
    if (now() - homeAt < homeWait) { show("away", `not at the hall; tries ${homeCommand()} again in ${Math.ceil((homeWait - now() + homeAt) / 60000)} min`); return run.pause(Math.min(idleMs, 5000)); }
    homeAt = now(); show("going back", `to the hall with ${homeCommand()}`);
    await run.race(lib("teleport").teleportStill(bot, homeCommand(), { interrupted: () => run.interrupted(), say: tell, waitMs: waits.home ?? 25000 }));
    if (atHall()) { homeWait = 5 * 60000; homeAt = 0; return; }
    homeWait = Math.min(60 * 60000, homeWait * 2); tell(`${homeCommand()} didn't bring the bot to the hall. Bring it there, or set another command`, "alert"); log("warn", `not at the hall, and ${homeCommand()} doesn't lead there`);
  }

  // ---- What to do now
  const held = () => [...hall.spots.values()].filter(s => s.state === "found" && !(s.retryAt && now() < s.retryAt));
  // Locks what can be paid for. True when it did something.
  async function locking() {
    const me = bot.entity.position, list = held().sort((a, b) => Math.hypot(me.x - a.villager.x, me.z - a.villager.z) - Math.hypot(me.x - b.villager.x, me.z - b.villager.z)); if (!list.length) return false;
    const again = list.find(s => hall.toCheck(s) && hall.claim(s, id));
    if (again) { show("looking at a found book again", again.book); try { await work.check(again); } finally { hall.release(id); } return true; }
    for (const s of list) { const pay = affordable(s.offers, supplies.have); if (pay && hall.claim(s, id)) { show("locking", s.book); await work.lock(s, pay); hall.release(id); return true; } }
    if (supplies.mayFetch()) { show("getting supplies", "to lock what was found"); const got = await supplies.fetch(); if (Object.keys(got).length) return true; if (list.some(s => options(s.offers).some(o => o.pay === "paper")) && await supplies.make("paper", 48)) return true; }
    // Emeralds are short, but there is paper: librarians that are locked already buy it.
    const dear = Math.min(...list.map(s => options(s.offers).find(o => o.pay === "emerald" && (!o.also || supplies.have(o.also) >= o.alsoCount))?.price ?? Infinity)), need = dear - supplies.have("emerald");
    if (need > 0 && need < Infinity) for (const s of hall.spots.values()) {
      const o = s.state === "locked" && !(s.sellAgain && now() < s.sellAgain) && (s.offers || []).find(o => o.pay === "paper" && !o.also && o.gives === "emerald"); if (!o || supplies.have("paper") < o.price || !hall.claim(s, id)) continue;
      show("selling paper", `for ${need} emeralds`); const n = await work.sellPaper(s, need); hall.release(id); if (n) return true;
    }
    for (const s of list) if (!s.why) hall.set(s, { why: `waits for ${options(s.offers).map(o => `${o.price} ${o.pay}`).slice(0, 2).join(" or ") || "something to trade"}` });
    return false;
  }
  async function step() {
    run.check(); hall.release(id);
    if (!atHall()) return goBack();
    hall.scan(bot); fence = area();
    await fences.fenced(bot, fence, async () => {
      await supplies.unload();
      if (await locking()) return;
      const can = supplies.have("lectern") > 0, s = hall.next(bot, id, { canPlace: can });
      if (s) {
        const before = s.tries || 0; show(s.state === "look" ? "looking at a villager" : "rerolling", `spot ${number(s)}`);
        try { await work.work(s); } catch (e) { run.rethrow(e); hall.set(s, { why: e.message, retryAt: now() + 2 * 60000 }); log("warn", `spot ${s.id}: ${e.message}`); await run.pause(500); }
        tries += Math.max(0, (s.tries || 0) - before); hall.release(id); return;
      }
      const bare = [...hall.spots.values()].filter(s => ["look", "open"].includes(s.state) && s.hasLectern === false).length;
      if (bare && !can && hall.missing().length) {
        if (supplies.mayFetch()) { show("getting supplies", "lecterns"); const got = await supplies.fetch(); if (got.lectern || await supplies.make("lectern", Math.min(8, bare))) return; }
        show("waiting", `${bare} ${bare === 1 ? "spot needs a lectern" : "spots need a lectern"}: put some into the supply chest`); return idle();
      }
      const missing = hall.missing().length;
      if (!missing && hall.spots.size && ![...hall.spots.values()].some(s => s.state === "found")) { finished = "every wanted book is in the hall"; return; }
      const waiting = held().length; show("waiting", waiting ? `${waiting} found, needs paper or emeralds to lock ${waiting === 1 ? "it" : "them"}` : `${missing} ${missing === 1 ? "book" : "books"} still missing: waiting for more villagers`);
      return idle();
    });
  }
  const number = s => [...hall.spots.keys()].indexOf(s.id) + 1;
  // Nothing to do here: look at the part of the hall it hasn't seen for longest.
  async function idle() {
    const old = [...hall.spots.values()].filter(s => now() - (s.seenAt || 0) > 60000 && s.stands.length).sort((a, b) => (a.seenAt || 0) - (b.seenAt || 0))[0];
    if (old) { try { await walk(old.stands[0], "another part of the hall"); } catch (e) { run.rethrow(e); old.seenAt = now(); } }
    await run.pause(idleMs);
  }

  const onDeath = () => { dead = true; }, onSpawn = () => { dead = false; };
  async function loop() {
    let errors = 0;
    while (!run.stopped && !finished) {
      try { await step(); errors = 0; }
      catch (e) {
        hold(); await work.tidy(); hall.release(id);
        if (e instanceof Interrupt) {
          if (e.kind === "stop") break;
          show(e.kind === "dead" ? "waiting to respawn" : "waiting", e.kind === "dead" ? "" : "Combat & safety has the bot"); if (e.kind === "dead" && bot.health > 0) dead = false;
          while (!run.stopped && why() && why().kind !== "stop") { await sleep(250); if (dead && bot.health > 0) { await sleep(1000); dead = false; } } continue;
        }
        errors++; log(errors > 3 ? "error" : "warn", e.message); show("waiting", e.message); await sleep(Math.min(60000, 2000 * errors)); if (!online()) break;
      }
    }
    hall.release(id); if (finished && !run.stopped) { show("finished", finished); finish(finished); }
  }
  let going = null;
  return {
    bot, start() { bot.on("death", onDeath); bot.on("spawn", onSpawn); const h = hall.info(); bot.torikHome = () => ({ x: h.x, y: h.y, z: h.z }); run.begin(); going = loop(); going.catch(e => log("error", e.message)); },
    async stop() { run.stop(); hold(); await Promise.race([going, sleep(15000)]); bot.removeListener("death", onDeath); bot.removeListener("spawn", onSpawn); delete bot.torikHome; hall.release(id); },
    view: () => ({ status, detail, tries, lecterns: supplies.have("lectern"), paper: supplies.have("paper"), emeralds: supplies.have("emerald") }), lacking: supplies.lacking
  };
}
module.exports = { createRunner };
