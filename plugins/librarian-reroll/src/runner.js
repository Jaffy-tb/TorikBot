// One bot in one hall, for as long as it is switched on: looks at new villagers, rerolls, locks what
// was found, gets supplies, and waits for more villagers. Several bots share the hall (hall.js).
const { createRun, ask, sleep, Interrupt } = require("./util");
const { createWork } = require("./work"), targets = require("./targets");
const { createSupplies, options, affordable } = require("./supplies");
const { createStock, SHELF, PER_SHELF } = require("./stock");
const farmers = require("./farmers"), { plural } = require("./work");
const ROUND = 12, SPARE = 64;   // books bought in one round, and the emeralds that stay for the reroll while it still goes on
const AWAY = 96, SELL_MS = 10 * 60000, STACKS = 12;   // crops are sold every ten minutes: that is how long farmers need until they buy again

function createRunner({ bot, id, name, hall, store, db, lib, goals, shared, storage = () => null, online, namer, say, log, finish = () => {}, keeper = () => true, waits = {}, now = Date.now }) {
  const idleMs = waits.idle ?? 4000; let status = "starting", detail = "", tries = 0, dead = false, homeAt = 0, homeWait = 5 * 60000, finished = null;
  const show = (s, d = "") => { status = s; detail = d; };
  const why = () => !online() ? { kind: "stop", detail: "the bot left" } : dead || !(bot.health > 0) ? { kind: "dead" }
    : bot.torikHold || ask(() => shared().combat?.isEscaping?.(id), false) || ask(() => shared().combat?.isFighting?.(id), false) ? { kind: "hold" } : null;
  const run = createRun(why), fences = lib("trade").fence, pf = bot.pathfinder;

  // ---- Walking: only between the hall's spots and its chests
  let fence = null;
  function area() {
    const h = hall.info(), spots = [...hall.spots.values()], near = (h.chests || []).concat(store.named()[store.config().chestName.toLowerCase()] || [], ask(() => supplies.places(), []));
    const f = fences.makeFence([{ x: h.x, y: h.y, z: h.z }, ...spots.flatMap(s => [s.villager, ...s.stands]), ...near.filter(p => Math.hypot(p.x - h.x, p.z - h.z) <= 160)], { margin: 20, vMargin: 8 });
    if (store.config().useStorage) f.grow(ask(() => (storage()?.db || db).prepare("SELECT x,y,z FROM chests WHERE enabled=1").all(), []).filter(p => Math.hypot(p.x - h.x, p.y - h.y, p.z - h.z) <= 128), 16);
    return f;
  }
  const walkGoal = (goal, label, ms = 45000) => run.race(fences.walk(bot, goal, { ms, label, fence, cancelled: () => run.interrupted(), alive: online }));
  const walk = (p, label) => walkGoal(new goals.GoalBlock(p.x, p.y, p.z), label);
  const hold = () => { try { pf?.setGoal(null); } catch {} try { bot.stopDigging?.(); } catch {} try { bot.clearControlStates?.(); } catch {} };

  const tell = (t, kind) => { detail = t; say(t, kind); };
  const work = createWork({ bot, by: id, hall, store, lib, run, walk, say: tell, log, namer, now, waits });
  const supplies = createSupplies({ bot, id, hall, store, db, lib, shared, storage, goals, run, walk: walkGoal, say: tell, log, now, stowing: () => ask(() => stock.stowing()) });

  const stock = createStock({ hall, store, storage, db, namer, bag: () => bot.inventory.items().filter(i => i.name === "enchanted_book"), now });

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
    const me = bot.entity.position, all = held().sort((a, b) => Math.hypot(me.x - a.villager.x, me.z - a.villager.z) - Math.hypot(me.x - b.villager.x, me.z - b.villager.z)), list = all.filter(s => !s.farmer); if (!all.length) return false;
    const again = all.find(s => hall.toCheck(s) && hall.claim(s, id));
    if (again) { show("looking at a found villager again", again.book || "farmer"); try { await work.check(again); } finally { hall.release(id); } return true; }
    if (!list.length) return false;
    for (const s of list) { const pay = affordable(s.offers, supplies.have); if (pay && hall.claim(s, id)) { show("locking", s.book); await work.lock(s, pay); hall.release(id); return true; } }
    if (supplies.mayFetch()) { show("getting supplies", "to lock what was found"); const got = await supplies.fetch(); if (Object.keys(got).length) return true; }
    const papers = list.filter(s => options(s.offers).some(o => o.pay === "paper")).length; if (papers && await supplies.make("paper", 24 * Math.min(4, papers + 1))) return true;
    // Emeralds are short, but there is paper: librarians that are locked already buy it.
    const dear = Math.min(...list.map(s => options(s.offers).find(o => o.pay === "emerald" && (!o.also || supplies.have(o.also) >= o.alsoCount))?.price ?? Infinity)), need = dear - supplies.have("emerald");
    if (need > 0 && need < Infinity) for (const s of hall.spots.values()) {
      const o = s.state === "locked" && !(s.sellAgain && now() < s.sellAgain) && (s.offers || []).find(o => o.pay === "paper" && !o.also && o.gives === "emerald"); if (!o || supplies.have("paper") < o.price || !hall.claim(s, id)) continue;
      show("selling paper", `for ${need} emeralds`); const n = await work.sellPaper(s, need); hall.release(id); if (n) return true;
    }
    for (const s of list) if (!s.why) hall.set(s, { why: `waits for ${options(s.offers).map(o => `${o.price} ${o.pay}`).slice(0, 2).join(" or ") || "something to trade"}` });
    return false;
  }
  // Every villager that waits gets a plain block in front of it, so that it reserves nobody else's job block.
  async function plugging() {
    // First the job blocks nobody may have taken. While another bot has a cell open they would draw its villager, or this one's the other bot's block.
    for (const s of hall.strays(bot, id)) { if (work.took(s)) continue; if (!hall.claim(s, id)) continue; show("closing the cells", `spot ${number(s)}`); try { await work.close(s); if (s.state === "stuck") hall.set(s, { state: "open", why: null, retryAt: null }); } catch (e) { run.rethrow(e); s.known = true; log("info", `spot ${number(s)}: ${e.message}`); } hall.release(id); }
    const bare = hall.unplugged(id); if (!bare.length || !await supplies.getPlugs(Math.min(64, bare.length + 2))) return;
    show("closing the cells", `${bare.length} ${bare.length === 1 ? "villager waits" : "villagers wait"} for their turn`);
    for (const s of bare) { if (!supplies.plugs() || !hall.claim(s, id)) continue; try { await work.plug(s); } catch (e) { run.rethrow(e); log("info", `spot ${s.id}: ${e.message}`); } hall.release(id); }
  }
  let nothing = { text: "", at: 0 };
  // Crops to the farmers, one bot at a time. The first sale to a farmer locks its trades.
  async function selling() {
    const sale = hall.sale, cfg = store.config(), list = hall.farmerSpots().filter(s => s.state === "found" || s.state === "locked"); if (!list.length || sale.by || now() < sale.at) return false;
    sale.by = id; sale.at = now() + SELL_MS; let sum = 0; const sold = {}, seen = new Set(), missed = [];
    try {
      if (list.some(s => farmers.buys(s.offers, cfg.crops).some(c => !(s.rests?.[c] > now())))) await supplies.clearBag(8);
      for (const item of cfg.crops) {
        const offer = s => (s.offers || []).find(o => farmers.buys([o], [item]).length), who = list.filter(s => offer(s) && !(s.rests?.[item] > now())); if (!who.length) continue;
        const all = Math.min(STACKS * 64, who.reduce((n, s) => n + Math.max(1, offer(s).left) * offer(s).price, 0)); show("selling crops", `getting ${plural(item)}`);
        let n = await supplies.getCrop(item, all); const me = bot.entity.position; who.sort((a, b) => Math.hypot(me.x - a.villager.x, me.z - a.villager.z) - Math.hypot(me.x - b.villager.x, me.z - b.villager.z));
        // With little to sell, every farmer that isn't locked yet comes first, with a single sale.
        // And farmers that are still to be found each get theirs set aside.
        // Not when the storage has enough for them anyway.
        const others = 26 * hall.farmerSpots().filter(s => s.state !== "locked" && s.state !== "found").length, later = ["pumpkin", "melon"].includes(item) || supplies.spare(item) >= others ? 0 : Math.min(n >> 1, others);   // in a hall of fifty not all of them
        const first = who.filter(s => s.state === "found"); for (const [s, once] of [...first.map(s => [s, 1]), ...who.map(s => [s])]) {
          if (s.rests?.[item] > now()) continue;
          const most = once || Math.floor((n - later) / offer(s).price); if (most < 1 && !once) { missed.push(`spot ${number(s)}: ${n} ${plural(item)} in the bag, ${offer(s).price} for an emerald${later ? `, ${later} kept for farmers still to be found` : ""}`); continue; }
          if (n < offer(s).price || !hall.claim(s, id)) { if (s.state === "found") hall.set(s, { why: `waits for ${farmers.buys(s.offers, cfg.crops).map(plural).join(" or ") || "crops"} to be locked${supplies.planting(item) ? "; the field is planted first" : ""}` }); continue; }
          show("selling crops", `${plural(item)} to the farmer at spot ${number(s)}`); const got = await work.sellCrop(s, item, most); hall.release(id); n = supplies.have(item); if (got) { sum += got; sold[item] = (sold[item] || 0) + got; seen.add(s); } else if (s.no) missed.push(`spot ${number(s)}: ${s.no}`);
        }
      }
      // A farmer that grew a level has new offers: seen now, sold to next time.
      if (seen.size) { await run.pause(waits.level ?? 2500); for (const s of seen) if (hall.claim(s, id)) { if (await work.again(s)) sale.at = 0; hall.release(id); } }
      // Farmers that wait for their first sale are served soon after a harvest: looking at the storage's list costs nothing.
      if (!sum && list.some(s => s.state === "found")) sale.at = now() + 60000;
    } finally { sale.by = null; }
    // A round that sold nothing says why, once an hour while it stays the same.
    if (!sum && missed.length) { const t = `sold nothing: ${missed.slice(0, 4).join("; ")}${missed.length > 4 ? `; and ${missed.length - 4} more` : ""} (${supplies.free()} free slots)`; if (t !== nothing.text || now() - nothing.at > 60 * 60000) { nothing = { text: t, at: now() }; log("info", t); } }
    if (sum) { hall.sold(sold); say(`sold ${Object.keys(sold).map(plural).join(", ")} for ${sum} emeralds`, "info"); log("info", `sold ${Object.entries(sold).map(([i, n]) => `${plural(i)} for ${n}`).join(", ")} emeralds`); await supplies.bank(); }
    return sum > 0;
  }
  const nearest = list => { const me = bot.entity.position; return list.sort((a, b) => Math.hypot(me.x - a.villager.x, me.z - a.villager.z) - Math.hypot(me.x - b.villager.x, me.z - b.villager.z)); };
  const shelf = s => (s.offers || []).find(o => o.gives === "bookshelf" && o.pay === "emerald" && !o.also), sellsNow = s => s.state === "locked" && !!shelf(s) && !(s.shelvesAgain > now()), sellsShelf = () => [...hall.spots.values()].some(sellsNow);
  // Lecterns for librarians that wait or lent theirs, out of bookshelves that locked ones sell.
  async function shelves(short) {
    if (hall.sale.shelves && hall.sale.shelves !== id) return false; hall.sale.shelves = id; try { return await buyThem(short); } finally { hall.sale.shelves = null; }
  }
  async function buyThem(short) { await getShelves(short); return supplies.have("bookshelf") > 0 && supplies.make("lectern", Math.min(short, supplies.have("bookshelf"))); }
  async function getShelves(short, why = "for lecterns") {
    const reserve = held().reduce((n, s) => n + (options(s.offers).find(o => o.pay === "emerald")?.price || 0), 0);
    for (const s of nearest([...hall.spots.values()].filter(sellsNow))) {
      const n = Math.min(short - supplies.have("bookshelf"), 8, Math.floor((supplies.have("emerald") - reserve) / shelf(s).price)); if (n < 1) break; if (!hall.claim(s, id)) continue;
      show("buying bookshelves", why); await work.buyShelves(s, n); hall.release(id);
    }
  }
  // Finished books for the storage of the hall's base, one bot at a time: a few copies of each, for emeralds the hall can spare.
  async function buying() {
    const buy = hall.buy; if (!hall.copies() || buy.by || now() < buy.at || supplies.have("enchanted_book") > ROUND) return false;
    buy.by = id; buy.at = now() + SELL_MS; let got = 0;
    try {
      const missing = hall.missing().length, open = missing + hall.lent().length > 0, spots = [...hall.spots.values()].filter(s => !s.farmer && !s.farm), found = spots.filter(s => s.state === "found");
      // Librarians that still get a book come first: what those found already cost stays, and one copy of each is enough until then.
      const first = found.length > 0 || missing > 0 && spots.some(s => ["look", "open", "stuck"].includes(s.state)), locks = found.reduce((n, s) => n + (s.price > 0 ? s.price : 0), 0);
      const purse = supplies.have("emerald") + supplies.inStock("emerald") - (open || first ? Math.max(SPARE, locks) : 0);
      for (const { x, n } of stock.gone()) if (!buy.told?.has(x.k)) { (buy.told ||= new Set()).add(x.k); log("info", `bought ${n === 1 ? "copy" : "copies"} of ${targets.label(x.e.name, x.e.level, x.e.max)} ${n === 1 ? "isn't" : "aren't"} in storage's list: the storage bot hasn't put ${n === 1 ? "it" : "them"} away yet, or somebody took ${n === 1 ? "it" : "them"}. No more than planned are bought today.`); }
      const list = stock.plan(purse, Math.min(ROUND, supplies.room()), supplies.have("book") + supplies.inStock("book"), first); if (!list.length) return false;
      const books = list.reduce((n, x) => n + (x.o.also ? x.n * x.o.alsoCount : 0), 0), cost = list.reduce((n, x) => n + x.n * x.o.price, 0), lack = Math.max(0, books - supplies.have("book") - supplies.inStock("book"));
      show("buying books", "getting emeralds and books");
      // The plain books first: without them the emeralds stay where they are.
      if (books) { await supplies.carry({ book: books, ...(lack && sellsShelf() ? { emerald: Math.ceil(lack / PER_SHELF) * SHELF } : {}) }); if (supplies.have("book") < books) await getBooks(books); }
      if (books && !supplies.have("book") && list.every(x => x.o.also)) { if (!buy.none) log("info", "no plain books to buy enchanted ones with: no librarian sells bookshelves now, and there is nothing to make books from"); buy.none = true; return false; }
      buy.none = false;
      await supplies.carry({ emerald: cost });
      for (const x of nearest(list.map(x => ({ ...x, villager: x.s.villager })))) {
        const n = x.o.also ? Math.min(x.n, Math.floor(supplies.have("book") / x.o.alsoCount)) : x.n; if (n < 1 || supplies.have("emerald") < x.o.price || !hall.claim(x.s, id)) continue;
        show("buying books", `${x.s.book || targets.label(x.e.name, x.e.level, x.e.max)} at spot ${number(x.s)}`); const k = await work.buyBook(x.s, x.o, n); hall.release(id); if (k) { got += k; stock.note(x, k); }
      }
      if (got) { log("info", `bought ${got} ${got === 1 ? "book" : "books"} for storage`); await supplies.bank(true); }
      return got > 0;
    } finally { buy.by = null; hall.release(id); const all = ask(() => stock.list()); if (all) buy.seen = Object.fromEntries(all.map(x => [x.s.id, x.have])); }
  }
  // Plain books to trade with: bookshelves from locked librarians, else made from sugar cane and leather.
  async function getBooks(n) {
    const lack = () => n - supplies.have("book"), shelves = () => Math.ceil(lack() / PER_SHELF);
    const at = s => s.state === "empty" && !s.hasLectern ? 0 : s.state === "locked" && s.hasLectern && !s.farmer ? 1 : null;
    const s = nearest([...hall.spots.values()].filter(s => at(s) !== null && !s.open && s.stands.length)).sort((a, b) => at(a) - at(b))[0];
    if (s) { await getShelves(shelves(), "for books"); const have = Math.min(shelves(), supplies.have("bookshelf")); if (have && hall.claim(s, id)) { show("breaking bookshelves", "for books"); await work.breakShelves(s, have); hall.release(id); } }
    if (lack() > 0) await supplies.make("book", lack());
  }
  const bare = () => [...hall.spots.values()].filter(s => ["look", "open"].includes(s.state) && s.hasLectern === false && !(s.open && !store.config().openCells));
  // Job blocks for the villagers that have none. True when it got one. What it can't get must not keep the others waiting.
  async function composters() {
    const n = bare().concat(hall.lent()).filter(s => s.farmer).length; if (!n || supplies.have("composter")) return false;
    await supplies.clearBag(4);   // seven slabs, a table and what is left over need room
    if (supplies.mayFetch()) { show("getting supplies", "a composter"); if ((await supplies.fetch()).composter) return true; }
    return await supplies.make("composter", n) || !!store.config().shop && !supplies.canMake("composter") && supplies.buyFirst("composter");
  }
  async function lecterns() {
    const n = hall.missing().length ? bare().filter(s => !s.farmer).length : 0; if (!n || supplies.have("lectern")) return false;
    if (supplies.mayFetch()) { show("getting supplies", "lecterns"); if ((await supplies.fetch()).lectern) return true; }
    if (await shelves(n) || await supplies.make("lectern", Math.min(8, n))) return true;
    // One is enough to go on with: it moves from a librarian that is locked to the next one.
    if (supplies.plugs() || await supplies.getPlugs(2)) for (const s of nearest(hall.lenders())) { if (!hall.claim(s, id)) continue; show("moving a lectern", `from spot ${number(s)}, which is locked`); const got = await work.borrow(s); hall.release(id); if (got) return true; }
    return ![...hall.spots.values()].some(s => !s.farmer && s.hasLectern) && supplies.buyFirst("lectern");
  }
  // Nothing left to reroll: the lecterns that moved on come back, so every librarian can restock.
  async function returning() {
    const lent = hall.lent(), books = lent.filter(s => !s.farmer); if (!lent.length) return false; let did = false;
    if (books.length > supplies.have("lectern") && !await shelves(books.length - supplies.have("lectern")) && !supplies.have("lectern") && supplies.mayFetch()) await supplies.fetch();
    for (const s of nearest(lent)) { if (!supplies.have(hall.blockOf(s)) || !hall.claim(s, id)) continue; show("giving lecterns back", `spot ${number(s)}`); did = await work.giveBack(s) || did; hall.release(id); }
    return did;
  }
  async function step() {
    run.check(); hall.release(id);
    if (!atHall()) return goBack();
    while (hall.scan(bot)) await run.pause(50);   // a big hall in small pieces
    fence = area();
    await fences.fenced(bot, fence, async () => {
      await supplies.unload();
      hall.assign(bot); await plugging();
      if (await locking() || await selling() || await composters() || await buying()) return;
      const s = hall.next(bot, id, { canPlace: s => supplies.have(hall.blockOf(s)) > 0 });
      if (s) {
        const before = s.tries || 0; show(s.state === "look" ? "looking at a villager" : "rerolling", `spot ${number(s)}`);
        try { await work.work(s); } catch (e) { run.rethrow(e); hall.set(s, { why: e.message, retryAt: now() + 2 * 60000 }); log("warn", `spot ${s.id}: ${e.message}`); await run.pause(500); }
        tries += Math.max(0, (s.tries || 0) - before); if (s.farmer && s.state === "found") hall.sale.at = 0; hall.release(id); return;
      }
      if (await lecterns()) return;
      const missing = hall.missing().length, n = missing ? bare().filter(s => !s.farmer).length : 0;
      if (n && !supplies.have("lectern")) { show("waiting", `${n} ${n === 1 ? "spot needs a lectern" : "spots need a lectern"}: put some into the supply chest`); return idle(); }
      if (await returning()) return; await supplies.bank();
      const sellers = hall.farmerSpots().length, buys = hall.copies() > 0, stays = sellers || buys, lent = hall.lent().filter(s => !s.farmer).length;
      if (!missing && hall.spots.size && !held().some(s => !s.farmer) && ![...hall.spots.values()].some(s => s.state === "found" && !s.farmer) && (!stays && !lent || !keeper())) { finished = "every wanted book is in the hall"; return; }
      if (!missing && !held().some(s => !s.farmer)) { show("waiting", lent ? `every wanted book is in the hall; ${lent} ${lent === 1 ? "librarian needs its lectern" : "librarians need their lectern"} back to restock` : `every wanted book is in the hall; ${[sellers && "sells crops", buys && "buys books for storage"].filter(Boolean).join(" and ")} every ten minutes`); return idle(stays && !lent ? 2.5 : 1); }
      const waiting = held().filter(s => !s.farmer).length, rests = [...hall.spots.values()].filter(s => s.state === "open" && s.rest && s.retryAt > now()).length;
      show("waiting", waiting ? `${waiting} found, needs paper or emeralds to lock ${waiting === 1 ? "it" : "them"}` : `${missing} ${missing === 1 ? "book" : "books"} still missing: ${rests ? `${rests} ${rests === 1 ? "villager rests" : "villagers rest"} before the next lectern` : "waiting for more villagers"}`);
      return idle();
    });
  }
  const number = s => [...hall.spots.keys()].indexOf(s.id) + 1;
  // Nothing to do here: look at the part of the hall it hasn't seen for longest.
  async function idle(times = 1) {
    const old = [...hall.spots.values()].filter(s => now() - (s.seenAt || 0) > 60000 && s.stands.length).sort((a, b) => (a.seenAt || 0) - (b.seenAt || 0))[0];
    if (old) { try { await walk(old.stands[0], "another part of the hall"); } catch (e) { run.rethrow(e); old.seenAt = now(); } }
    await run.pause(idleMs * times);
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
    bot, start() { bot.on("death", onDeath); bot.on("spawn", onSpawn); work.listen(true); const h = hall.info(); bot.torikHome = () => ({ x: h.x, y: h.y, z: h.z }); run.begin(); going = loop(); going.catch(e => log("error", e.message)); },
    async stop() { run.stop(); hold(); await Promise.race([going, sleep(15000)]); bot.removeListener("death", onDeath); bot.removeListener("spawn", onSpawn); work.listen(false); delete bot.torikHome; hall.release(id); },
    view: () => ({ status, detail, tries, lecterns: supplies.have("lectern"), paper: supplies.have("paper"), emeralds: supplies.have("emerald") }), lacking: supplies.lacking
  };
}
module.exports = { createRunner };
