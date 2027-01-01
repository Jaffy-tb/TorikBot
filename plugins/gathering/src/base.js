// Everything about home: is the bot there, unloading, and taking along what the job needs.
const { Vec3 } = require("vec3");
const { Interrupt, between, showPos, ask, askAsync, pretty } = require("./util");
const { stacks, freeSlots, countOf, describe, sortOut, pickFood, GOLDEN, RISKY_FOOD } = require("./pack");

const NEAR_HOME = 96, NEAR_LANDING = 48;
const CONTAINER = ["chest", "trapped_chest", "barrel"];
const vec = p => new Vec3(p.x, p.y, p.z);

function createBase(o) {
  const { bot, id, run, cfg, store, chestList, others, lib, goals, legs, tools, speed, say, log } = o;
  let homes = { at: 0, list: [] };
  let knownChests = { at: 0, list: [] };
  const dropoffs = () => chestList("dropoff");
  // Known dump chests anywhere near the bot (a few seconds old at most).
  function chestsAround() {
    if (Date.now() - knownChests.at < 3000 && between(knownChests.from, bot.entity.position) < 8) return knownChests.list;
    const fromDump = ask(() => others.homeDump()?.chestsNear?.(bot, NEAR_HOME), null) || [];
    const list = [...fromDump, ...cfg.dumpChests, ...dropoffs()].filter(p => between(p, bot.entity.position) <= NEAR_HOME);
    knownChests = { at: Date.now(), from: bot.entity.position.clone(), list };
    return list;
  }
  // The places are only numbers, and another world has the same ones. For a bot that went over to the Nether they
  // mean the overworld, unless its home was seen there, or one of the known chests really stands where it should.
  const inNether = () => String(bot.game?.dimension || "").replace("minecraft:", "") === "the_nether";
  const elsewhere = () => inNether() && store.isOver(id) && store.landing(id)?.world !== "the_nether" && !chestsAround().some(p => /chest|barrel|shulker/.test(bot.blockAt(vec(p))?.name || ""));
  const anythingKnown = () => !!cfg.homePosition || !!store.landing(id) || cfg.dumpChests.length > 0 || dropoffs().length > 0;

  // true, false, or null when there is nothing to compare with
  function isHome() {
    if (!bot.entity || elsewhere()) return false;
    const me = bot.entity.position, landing = store.landing(id);
    // Down in a box that is being dug at the base, the chests are close and still out of reach.
    if (o.away?.() && ![landing, cfg.homePosition].some(p => p && between(me, p) <= 4)) return anythingKnown() ? false : null;
    if (cfg.homePosition && between(me, cfg.homePosition) <= Math.max(16, cfg.chestRadius)) return true;
    if (landing && between(me, landing) <= NEAR_LANDING) return true;
    if (chestsAround().length) return true;
    return anythingKnown() ? false : null;
  }
  // The wide circle in which nothing is dropped, dug or placed.
  function nearHome(p = bot.entity?.position) {
    if (!p) return false;
    // Route planning asks this for every block it might break, so the places are kept for a moment.
    if (Date.now() - homes.at > 2000) homes = { at: Date.now(), list: [cfg.homePosition, store.landing(id), base.landed, ...cfg.dumpChests, ...dropoffs(), ...(bot.entity ? chestsAround() : [])].filter(Boolean), away: elsewhere() };
    if (homes.away) return false;
    for (const h of homes.list) if (between(p, h) <= NEAR_HOME) return true;
    return false;
  }

  const walk = async (goal, _what, ms = 60000) => { await legs.walk(goal, { kind: "home", ms }); };
  const chestTools = by => ({ goals, walk, say, check: run.check, by });

  // ---- Unloading ----
  // Junk that couldn't be thrown away at the mine doesn't go into the chest: it stays on the bot
  // and is thrown away as soon as it is out again. When only the job's items may go home, that is
  // always so; else not when it leaves too little room for the road.
  function plan() {
    const classes = sortOut(bot, o.rules()); const hold = o.holdBack(); if (!hold) return classes;
    let free = freeSlots(bot); const junk = [];
    for (const [slot, c] of classes) if (c === "junk") junk.push(slot); else if (c !== "keep") free++;
    if (free >= 12 || hold === "always") for (const slot of junk) classes.set(slot, "keep");
    return classes;
  }
  const leaves = classes => new Set([...classes].filter(([, c]) => c !== "keep").map(([slot]) => slot));
  async function waitForChests(places) {
    const end = Date.now() + (cfg.chunkWaitMs ?? 30000);
    while (places.length && !places.some(p => bot.blockAt(vec(p)))) {
      if (Date.now() > end) return false;
      await run.pause(500);
    }
    return true;
  }
  function ownChests() {
    const me = bot.entity.position, byDistance = (a, b) => between(a, me) - between(b, me);
    if (cfg.dumpChests.length) return [...cfg.dumpChests].sort(byDistance);
    const labelled = dropoffs().filter(p => between(p, me) <= Math.max(cfg.chestRadius, 32)).sort(byDistance);
    if (labelled.length) return labelled;
    return nearbyChests();
  }
  function nearbyChests() {
    const ids = CONTAINER.map(n => bot.registry.blocksByName[n]?.id).filter(x => x !== undefined);
    const find = opts => lib.finder ? lib.finder.findBlocks(bot, opts) : bot.findBlocks(opts);
    return find({ matching: ids, point: bot.entity.position, maxDistance: cfg.chestRadius, count: 24 });
  }
  const open = async (p, label) => {
    await lib.hands?.holdSafe?.(bot);
    return lib.open.openChest(bot, vec(p), { goals, walk, say: () => {}, label: `${label} at ${showPos(p)}` });
  };
  const close = async w => { try { bot.closeWindow(w); } catch {} await speed.wait(bot, "window", 200); };
  const carried = () => { let n = 0; const go = leaves(plan()); for (const i of stacks(bot)) if (go.has(i.slot)) n += i.count; return n; };

  async function intoOwnChests(problems) {
    for (const p of ownChests()) {
      run.check();
      const slots = leaves(plan()); if (!slots.size) return;
      let w;
      try {
        w = await open(p, "chest");
        // Window slots of the bot's part line up with its inventory slots from 9 on.
        for (const slot of slots) {
          run.check();
          const s = w.inventoryStart + slot - 9; if (!w.slots[s]) continue;
          await bot.clickWindow(s, 0, 1); await speed.wait(bot, "click", 120);
        }
        await speed.wait(bot, "verify", 500);
        if (lib.trade?.inventory?.sync) await lib.trade.inventory.sync(bot, w);
      } catch (e) { run.rethrow(e); problems.push(e.message); }
      finally { if (w) await close(w); }
    }
  }

  // Put everything that isn't kept into the chest(s). { stored, left, failed, problem }
  async function unload() {
    const start = carried();
    if (!start) return { stored: 0, left: 0, nothing: true, problem: `nothing to put away; it carries ${describe(bot)}` };
    const problems = [], drop = others.homeDump(), name = ask(() => drop?.namedChest?.());
    const loaded = await waitForChests(name ? chestsAround() : ownChests());
    if (!loaded) problems.push("the chest's part of the world isn't loading");
    else if (name) {
      for (let pass = 0; pass < 6; pass++) {
        const before = carried(); if (!before) break;
        const slots = leaves(plan());
        try { await drop.dumpHere(bot, { dump: (item, slot) => slots.has(slot ?? item.slot), say: () => {}, walk, check: run.check }); }
        catch (e) { run.rethrow(e); problems.push(e.message); }
        run.check();
        if (carried() >= before) break;
      }
    } else {
      await intoOwnChests(problems);
      if (!problems.length && carried() >= start) problems.push(`no chest with room within ${cfg.chestRadius} blocks`);
    }
    const left = carried(), stored = Math.max(0, start - left);
    if (stored > 0) {
      const spot = base.landed || bot.entity.position, old = store.landing(id), world = inNether() ? "the_nether" : null;
      if (!old || between(old, spot) > 8 || (old.world || null) !== world) store.setLanding(id, spot, world);
    }
    return { stored, left, failed: stored === 0, unusable: !loaded || problems.some(p => /open|reach|load|get to|walk|place to stand/i.test(p)), problem: problems.join("; ") };
  }

  // ---- Restocking ----
  const storage = () => { const s = others.storage(); return s && typeof s.sources === "function" ? s : null; };
  const rows = item => ask(() => storage()?.sources(item, { plain: false }), []) || [];
  const enchantsOf = desc => ask(() => {
    const raw = desc?.enchants?.length || desc?.enchants?.enchantments ? desc.enchants : (desc?.components || []).find(c => /enchantments$/.test(String(c.type)))?.data;
    return lib.enchants.list(bot, raw || []);
  }, []);
  const lvl = (list, name) => list.find(e => e.name === name)?.lvl || 0;
  const claimed = item => !!ask(() => others.kits()?.claims?.(item), false);
  // Take one exact stored stack: that chest only, the stack with the same enchantments.
  async function fetch(item, row, ok) {
    const api = storage(); if (!api || !lib.trade?.chests?.takeFromNetwork) return 0;
    const r = await lib.trade.chests.takeFromNetwork(bot, { api, item, need: 1, pick: it => it.name === item && ok(tools.level, it), chests: [row.chest], keepFree: 0, ...chestTools("gathering") });
    run.check();
    return r.got;
  }

  async function armour() {
    if (!storage()) return;
    const wear = { helmet: 5, chestplate: 6, leggings: 7, boots: 8 };
    for (const [piece, slot] of Object.entries(wear)) {
      const worn = bot.inventory.slots[slot];
      if (worn || stacks(bot).some(i => i.name.endsWith(`_${piece}`)) || freeSlots(bot) < 1) continue;
      for (const material of ["netherite", "diamond", "iron"]) {
        const item = `${material}_${piece}`; if (claimed(item)) continue;
        const row = rows(item).find(r => !lvl(enchantsOf(r.desc), "binding_curse"));
        if (row && await fetch(item, row, (level, it) => !level(it, "binding_curse"))) { say(`took a ${pretty(item)} from storage`, "info"); break; }
      }
    }
  }

  async function tool(need) {
    const names = ["netherite", "diamond", "iron", "stone"].map(m => `${m}_${need.kind}`).filter(need.fits);
    const own = tools.carried(need.kind).filter(i => need.fits(i.name));
    let best = null;
    for (const item of names) {
      if (claimed(item)) continue;
      for (const r of rows(item)) {
        const e = enchantsOf(r.desc);
        if (lvl(e, "vanishing_curse") || (need.kind === "pickaxe" && lvl(e, "silk_touch"))) continue;
        const f = need.ore && /^(netherite|diamond)/.test(item) ? lvl(e, "fortune") : 0;
        if (!best || f > best.fortune) best = { item, row: r, fortune: f };
      }
    }
    const mine = own.length ? Math.max(...own.map(tools.fortune)) : -1;
    if (!best || (own.length && !(need.ore && best.fortune > mine))) return own.length > 0;
    if (await fetch(best.item, best.row, (level, it) => level(it, "fortune") >= best.fortune && !level(it, "vanishing_curse") && !(need.kind === "pickaxe" && level(it, "silk_touch")))) {
      say(`took a ${pretty(best.item)}${best.fortune ? ` with Fortune ${best.fortune}` : ""} from storage`, "info");
      // The weaker ones go back, so other bots can use them.
      if (need.ore && best.fortune) for (const old of own.filter(i => tools.fortune(i) < best.fortune)) {
        await lib.trade.chests.putIntoNetwork?.(bot, { api: storage(), item: old.name, pick: it => it.name === old.name && tools.fortune(it) < best.fortune, ...chestTools("gathering") }).catch(e => run.rethrow(e));
        run.check();
      }
      return true;
    }
    return own.length > 0;
  }
  // Without storage: a fitting tool out of the chests at hand.
  async function toolFromChests(need) {
    const places = [...cfg.foodChests, ...ownChests(), ...nearbyChests()].slice(0, 8), seen = new Set();
    for (const p of places) {
      if (seen.has(showPos(p))) continue; seen.add(showPos(p));
      const got = await takeWhere(p, i => i.name.endsWith(`_${need.kind}`) && need.fits(i.name) && !tools.level(i, "vanishing_curse"), 1);
      if (got) return true;
    }
    return false;
  }
  async function takeWhere(p, pick, max) {
    let w; const before = countOf(bot, pick);
    try {
      w = await open(p, "chest");
      let planned = 0;
      for (let s = 0; s < w.inventoryStart && planned < max && freeSlots(bot) > 0; s++) {
        run.check();
        const it = w.slots[s]; if (!it || !pick(it)) continue;
        planned += it.count; await bot.clickWindow(s, 0, 1); await speed.wait(bot, "click", 120);
      }
      await speed.wait(bot, "verify", 400);
    } catch (e) { run.rethrow(e); log("info", `couldn't take from the chest at home: ${e.message}`); }
    finally { if (w) await close(w); }
    return Math.max(0, countOf(bot, pick) - before);
  }

  // So many of an item, from storage or else the chests at hand. True when the bot has that many more, or as many as there were.
  async function take(item, count) {
    if (freeSlots(bot) < 2 && !stacks(bot).some(i => i.name === item)) return false;
    let got = 0;
    if (storage() && lib.trade?.chests?.takeFromNetwork) {
      if (rows(item).length && !claimed(item)) { got = (await lib.trade.chests.takeFromNetwork(bot, { api: storage(), item, need: count, keepFree: 0, exact: true, ...chestTools("gathering") })).got; run.check(); }
    } else for (const p of ownChests().slice(0, 4)) { if (got >= count) break; got += await takeWhere(p, i => i.name === item, count - got); }
    if (got) say(`took ${got} ${pretty(item)} from storage`, "info");
    return got > 0;
  }
  async function restockTools(target) {
    const lacking = [];
    if (storage()?.refresh) { await askAsync(() => storage().refresh(bot, chestTools("gathering"))); run.check(); }   // no storage plugin: look into the picked chests
    for (const need of tools.needs(target)) {
      let ok = false;
      if (storage()) ok = await tool(need);
      if (!ok) ok = tools.carried(need.kind).some(i => need.fits(i.name)) || await toolFromChests(need);
      if (!ok) lacking.push(need);
    }
    return lacking;
  }

  async function food() {
    const eat = others.autoeat();
    if (eat?.restock) {
      const r = await askAsync(() => eat.restock(bot, { say, check: run.check })); run.check();
      if (r?.message && r.took) say(r.message, "info");
      return;
    }
    const foods = bot.registry.foodsByName || {}, good = i => !!foods[i.name] && !RISKY_FOOD.has(i.name) && !GOLDEN.has(i.name);
    let short = cfg.foodToCarry - countOf(bot, good); if (short <= 0) return;
    const me = bot.entity.position, listed = cfg.foodChests.length ? cfg.foodChests : chestList("food").filter(p => between(p, me) <= NEAR_LANDING);
    for (const p of listed.length ? listed : nearbyChests()) {
      if (short <= 0) break;
      short -= await takeWhere(p, good, short);
    }
  }

  async function eatOne(lowHealth) {
    const eat = others.autoeat();
    if (eat?.eatNow) { const r = await run.race(askAsync(() => eat.eatNow(bot, { lowHealth }))); return !!r; }
    const item = pickFood(bot, { lowHealth });
    if (!item || (bot.food >= 20 && !GOLDEN.has(item.name))) return false;
    if (!(await run.race(o.handling.hold(item)))) return false;
    try { await run.race(bot.consume()); return true; } catch (e) { run.rethrow(e); return false; }
  }
  // Eat and wait for health. True when there is enough of it.
  async function recover(seconds) {
    const end = Date.now() + seconds * 1000;
    while ((bot.health ?? 20) < cfg.healthyAt) {
      if (Date.now() > end) return false;
      if (!(await eatOne((bot.health ?? 20) <= cfg.healthThreshold))) await run.pause(1000);
      else await run.pause(250);
    }
    return true;
  }

  // ---- Fortune books at the anvil ----
  const level = () => bot.experience?.level ?? 0;
  function combineState() {
    if (!cfg.fortuneCombine) return "switched off";
    const anvil = others.anvil();
    if (!anvil?.makeOn || !ask(() => anvil.running?.(), false)) return "no Auto anvil bot is at work";
    if (o.combining.id !== null && o.combining.id !== id) return "the anvil is taken by another bot that gathers";
    const busy = ask(() => anvil.busyAtAnvil?.(id)); if (busy) return String(busy);
    const pair = ask(() => anvil.combineReady?.("Fortune", { max: cfg.fortuneMaxLevel }));
    if (!pair) return `storage has no pair of equal Fortune books that gives ${cfg.fortuneMaxLevel} or less`;
    const need = Math.max(cfg.fortuneMinLevel, pair.cost || 0);
    if (!enoughBooks(pair.level)) return `fewer than two Fortune ${pair.level} books are left`;
    if (level() < need) return `waiting for more XP: the bot is at level ${level()} and the anvil wants ${need}`;
    return pair;
  }
  // The anvil goes by what it last saw in the Fortune chest, and that still holds the books it
  // took out right after. So count along: two books of a level are gone for every combining since
  // that look. And when the anvil itself came up short, it isn't asked again for half an hour.
  function enoughBooks(level) {
    const short = o.combining.short;
    if (short && short.level === level && Date.now() < short.until) return false;
    const books = lib.trade?.books, seen = store.anvilSeen?.("fortune"); if (!books || !seen || !Array.isArray(seen.books)) return true;
    const used = (o.combining.done || []).filter(d => d.level === level && d.at > (seen.at || 0)).length * 2;
    if (!used) return true;
    const inStorage = ask(() => { const names = books.enchantNamer(store.enchantments()); return lib.trade.chests.indexRows(o.db, "enchanted_book").reduce((n, r) => {
      const has = books.storedEnchants(r.item, names, ["Fortune"]);
      return n + (has.length === 1 && has[0].level === level && books.key(has[0].name) === "fortune" ? r.count || 1 : 0);
    }, 0); }, 0);
    return inStorage >= 2 || seen.books.filter(b => b.level === level).length - used + inStorage >= 2;
  }
  async function combineBooks() {
    let made = 0;
    try {
      while (made < cfg.fortuneCombinesPerTrip) {
        run.check();
        const pair = combineState(); if (typeof pair === "string") break;
        o.combining.id = id;
        o.setStatus("combining", `Fortune ${pair.level} books into Fortune ${pair.target}`);
        const work = others.anvil().makeOn(bot, id, { name: "Fortune", level: pair.target, count: 1, notify: say,
          config: { botId: id, noFarm: true, whenShort: "stop", spareAnvils: 0, waitFarmLevel: 0, output: "storage", anvilReturnCommand: "" } });
        let result;
        try { result = await run.race(work.promise); }
        catch (e) { try { work.stop(); } catch {} await Promise.race([Promise.resolve(work.promise).catch(() => {}), new Promise(r => setTimeout(r, 5000))]); throw e; }
        if (result?.status !== "done") { if (/not enough/i.test(result?.message || "")) o.combining.short = { level: pair.level, until: Date.now() + 30 * 60000 }; log("info", `combining Fortune books ended: ${result?.message || "no reason given"}`); break; }
        made++;
        o.combining.done = [...(o.combining.done || []).filter(d => Date.now() - d.at < 6 * 3600000), { level: pair.level, at: Date.now() }];
      }
    } catch (e) { run.rethrow(e); log("info", `combining Fortune books failed: ${e.message}`); }
    finally { if (o.combining.id === id) o.combining.id = null; }
    if (storage() && lib.trade?.chests?.putIntoNetwork && stacks(bot).some(i => i.name === "enchanted_book")) {
      await lib.trade.chests.putIntoNetwork(bot, { api: storage(), item: "enchanted_book", pick: i => i.name === "enchanted_book", ...chestTools("gathering") }).catch(e => run.rethrow(e));
      run.check();
    }
  }

  const base = {
    landed: null, isHome, nearHome, unload, armour, take, restockTools, food, eatOne, recover, combineState, combineBooks, carried,
    hasStorage: () => !!storage(), usual: () => store.landing(id)
  };
  return base;
}
module.exports = { createBase, Interrupt };
