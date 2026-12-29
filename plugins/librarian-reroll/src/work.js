// What a bot does at one villager spot: look at the offers, swap the lectern until a wanted book comes
// up, and lock it by trading once. The rule everything here follows: a lectern is only taken away
// right after the villager's own window said that nobody ever traded with it.
const { Vec3 } = require("vec3");
const targets = require("./targets");
const { looker, spotOf, SIDES } = require("./place");
const { sleep } = require("./util");
const at3 = p => new Vec3(p.x, p.y, p.z);
const AXES = ["netherite_axe", "diamond_axe", "iron_axe", "copper_axe", "stone_axe", "golden_axe", "wooden_axe"];
const LATER = 10 * 60000;

function createWork({ bot, by, hall, store, lib, run, walk, say, log, namer, now = Date.now, waits = {} }) {
  const T = { loss: 5000, job: 45000, pickup: 1500, shy: 400, ...waits };
  const { villagers, inventory: inv, professions } = lib("trade"), speed = lib("speed");
  const count = n => inv.countInInventory(bot, n), blockAt = p => bot.blockAt(at3(p)), isLectern = p => blockAt(p)?.name === "lectern";
  const job = e => e?.name === "villager" ? professions.villagerProfession(e) : null;   // null: this villager doesn't show it
  const stuck = (s, why, ms = LATER) => { hall.set(s, { state: "stuck", why, retryAt: ms ? now() + ms : null }); return "stuck"; };
  let shy = T.shy;    // how long a villager that doesn't show its job is given to lose it

  // The villager's window: { offers, traded, sign } or null when it has nothing to trade.
  async function read(e, timeoutMs = 4000) {
    let packet = null; const c = bot._client, hear = p => { packet = p; }; c.on("trade_list", hear);
    try {
      const r = await run.race(villagers.openMerchant(bot, e, { timeoutMs })); inv.closeWin(bot, r.window); await run.race(speed.wait(bot, "window", 150));
      if (!r.offers.length) return null;
      const offers = targets.readOffers(r.offers, namer(), hall.books().all.map(t => t.name)), fresh = offers.filter(targets.isBook).flatMap(o => o.book).filter(e => !hall.books().all.some(t => t.key === e.key && t.sold && t.max >= e.level));
      if (fresh.length) store.addSeen(fresh);
      return { offers, traded: (packet?.villagerLevel ?? 1) > 1 || (packet?.experience ?? 0) > 0 || offers.some(o => o.used > 0), sign: JSON.stringify(offers.map(o => [o.pay, o.price, o.also, o.gives, o.count, o.book])) };
    } catch (e) { run.rethrow(e); if (e.code === "NO_TRADES" || /didn't open its trades/.test(e.message)) return null; throw e; }
    finally { c.removeListener("trade_list", hear); if (bot.currentWindow) inv.closeWin(bot, bot.currentWindow); }
  }
  async function goTo(s) {
    const cell = bot.entity.position.floored(), there = p => cell.x === p.x && cell.y === p.y && cell.z === p.z; if (s.stands.some(there)) return;
    let err = null; for (const p of s.stands) { try { await walk(p, "the villager's spot"); return; } catch (e) { run.rethrow(e); err = e; } }
    throw err || new Error("no place to stand");
  }
  const until = async (test, ms, every = 100) => { const end = Date.now() + ms; for (;;) { const v = test(); if (v) return v; if (Date.now() >= end) return null; await run.pause(every); } };

  // A villager somebody just moved in: the trapdoor above the lectern may still be open.
  async function shut(s) {
    const p = at3(s.lectern).offset(0, 1, 0), b = bot.blockAt(p); if (!b || !/_trapdoor$/.test(b.name) || /^iron/.test(b.name) || String(b.getProperties().open) !== "true" || !hall.villagerAt(bot, s)) return;
    await inv.holdSafeItem(bot); await run.race(bot.activateBlock(b));
    await until(() => String(bot.blockAt(p)?.getProperties().open) === "false", 2000); recheck(s);
  }
  const recheck = s => { const r = spotOf(looker(bot), s.villager).spot; if (r && r.lectern.x === s.lectern.x && r.lectern.z === s.lectern.z) hall.set(s, { open: r.open }); };

  // ---- The lectern
  async function takeAway(s) {
    const axe = AXES.map(n => bot.inventory.items().find(i => i.name === n)).find(Boolean); if (axe) await run.race(bot.equip(axe, "hand"));
    for (let i = 0; i < 3 && isLectern(s.lectern); i++) {
      try { await run.race(bot.dig(blockAt(s.lectern), true)); } catch (e) { run.rethrow(e); if (i === 2) throw e; }
      if (!await until(() => !isLectern(s.lectern), 1500)) speed.report(bot, "dig-failed"); else speed.report(bot, "dig-ok");
    }
    if (isLectern(s.lectern)) throw new Error("the lectern doesn't break (is the place protected?)");
  }
  const dropAt = s => Object.values(bot.entities).find(e => e?.name === "item" && e.position && e.position.distanceTo(at3(s.lectern).offset(0.5, 0.2, 0.5)) < 1.6);
  // Picks the lectern up again: it mostly comes by itself, else the bot steps up to it.
  async function pickUp(s, had) {
    if (await until(() => count("lectern") > had, T.pickup)) return true;
    const d = dropAt(s); if (!d || isLectern(s.lectern)) return false;
    const back = bot.entity.position.clone(), l = at3(s.lectern), in3 = (v, lo) => Math.min(lo + 0.65, Math.max(lo + 0.35, v));
    await run.race(lib("open").straightWalk(bot, { x: in3(d.position.x, l.x), y: back.y, z: in3(d.position.z, l.z) }, 1500)); const got = await until(() => count("lectern") > had, 800);
    await run.race(lib("open").straightWalk(bot, back, 2500)); return !!got;
  }
  async function putBack(s) {
    let err = null;
    for (let i = 0; i < 6 && !isLectern(s.lectern); i++) {
      if (!count("lectern")) return false;
      const item = bot.inventory.items().find(i => i.name === "lectern"), floor = blockAt({ ...s.lectern, y: s.lectern.y - 1 });
      try { await bot.equip(item, "hand"); await bot.placeBlock(floor, new Vec3(0, 1, 0)); } catch (e) { err = e; }
      if (await waitFor(() => isLectern(s.lectern), 700)) break;
      await sleep(speed.delay(bot, "wait", 600));   // the villager or a dropped item may be in the way for a moment
    }
    if (!isLectern(s.lectern)) throw new Error(`the lectern can't be placed (${err?.message || "the server refused it"})`);
    s.hasLectern = true; return true;
  }
  // Not broken off by anything: a lectern must not stay away because the bot was called off just then.
  const waitFor = async (test, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return true; await sleep(50); } return !!test(); };

  // One swap: lectern away, the villager loses its job, lectern back, it becomes a new librarian.
  // The new offers, or null when that didn't work (the spot's state then says why).
  async function swap(s, before) {
    const started = Date.now(); let e = hall.villagerAt(bot, s), sure = true; if (!e) return null;
    if (isLectern(s.lectern)) {
      const others = SIDES.map(([x, z]) => ({ x: s.lectern.x + x, y: s.lectern.y, z: s.lectern.z + z })).filter(c => c.x !== s.villager.x || c.z !== s.villager.z);
      if (Object.values(bot.entities).some(o => o !== e && o?.position && (o.name === "villager" || villagers.isRealisticVillager(bot, o)) && others.some(c => hall.inCell(o, c)))) { stuck(s, "another villager stands beside its lectern"); return null; }
      const had = count("lectern");
      if (s.open && !had) { hall.set(s, { why: "needs a spare lectern first, because the villager could walk out", retryAt: now() + 60000 }); return null; }
      out = s; await takeAway(s);
      const shown = job(e), slow = s.slow || 0; sure = shown !== null;
      if (shown !== null) {
        // It holds on to its job for as long as it has some other lectern: then this one stays away until it gives up.
        if (!await until(() => job(e = hall.villagerAt(bot, s) || e) === "none", slow ? 90000 : T.loss)) { s.slow = slow + 1; await pickUp(s, had); await putBack(s); out = null; if (slow) stuck(s, "it works at a lectern somewhere else"); return null; }
      } else await run.pause(Math.max(shy, slow ? [0, 3000, 20000, 90000][Math.min(slow, 3)] : 0));
      if (!s.open) await pickUp(s, had);
    }
    if (!count("lectern")) { out = null; s.hasLectern = false; hall.set(s, { state: "open", why: "waits for a lectern", retryAt: null }); return null; }
    out = s; await putBack(s); out = null;
    if (s.open && dropAt(s)) await until(() => !dropAt(s), T.pickup);
    e = hall.villagerAt(bot, s);
    if (!e) {
      await run.pause(1000); e = hall.villagerAt(bot, s);
      if (!e) { if (s.open) { hall.escaped(s); say("a villager walked out while its lectern was gone. Spots with a way out are left alone from now on", "alert"); } return null; }
    }
    // It takes the lectern after a moment.
    const end = Date.now() + T.job; let info = null;
    while (Date.now() < end && !info) {
      e = hall.villagerAt(bot, s) || e; const shown = job(e);
      if (shown === "nitwit") { stuck(s, "a nitwit, it never takes a job. Swap it for another villager", 0); return null; }
      if (shown !== null && shown !== "librarian") { await run.pause(150); continue; }
      info = await read(e, 2500); if (!info) await run.pause(shown === null ? 700 : 300);
    }
    if (!info) { stuck(s, "it doesn't take the lectern (a nitwit, or there is another job block nearby?)"); return null; }
    if (!sure && info.sign === before) {   // the same offers: it never lost its job
      s.slow = (s.slow || 0) + 1; shy = Math.min(3000, shy * 1.5); if (s.slow > 3) stuck(s, "it keeps its offers (does it work at a lectern somewhere else?)"); return s.slow > 3 ? null : info;
    }
    s.slow = 0; hall.tried((Date.now() - started) / 1000); return info;
  }

  // Works on a spot until its state changes for good, or `turns` tries are done.
  async function work(s, turns = 40) {
    await goTo(s); await run.pause(100);
    let e = hall.villagerAt(bot, s); if (!e) return "gone";
    await shut(s);
    if (job(e) === "nitwit") return stuck(s, "a nitwit, it never takes a job. Swap it for another villager", 0);
    let info = job(e) === "none" ? null : await read(e);
    if (info && !note(s, info)) return s.state;
    for (let i = 0; i < turns; i++) {
      run.check();
      if (info) { const hit = hall.hold(s); if (hit) { say(`found ${s.book} for ${s.price} emeralds`, "info"); log("info", `found ${s.book} for ${s.price} emeralds at ${s.id} after ${s.tries} tries`); return "found"; } }
      if (!hall.missing().length) { hall.set(s, { state: "open", why: null }); return "done"; }
      if (s.state !== "open") hall.set(s, { state: "open", why: null, retryAt: null });
      if (s.open && (!store.config().openCells || hall.counts().escaped)) { hall.set(s, { why: "the villager could walk out while its lectern is gone" }); return "open"; }
      const next = await swap(s, info?.sign); if (!next) { if (s.state !== "open" || s.why) return s.state; continue; }
      info = next; s.tries = (s.tries || 0) + 1; if (!note(s, info)) return s.state;
    }
    return "open";
  }
  // Writes down what a villager offers. False when it isn't one to reroll.
  function note(s, info) {
    if (info.traded) { hall.set(s, { state: "locked", offers: info.offers, target: null, book: null, price: null, why: null, retryAt: null }); return false; }
    const shown = job(hall.villagerAt(bot, s));
    if (shown && shown !== "librarian" && shown !== "none") { stuck(s, `works as a ${shown}. Take its job block away`); return false; }
    hall.set(s, { offers: info.offers, why: null }); return true;
  }

  // A found villager may have been traded with already: by this bot just before the program stopped, or by
  // somebody else. Looks at it again, so it isn't kept waiting for paper it no longer needs.
  async function check(s) {
    hall.checked(s); await goTo(s); const e = hall.villagerAt(bot, s), info = e && await read(e); if (!info) return;
    const still = targets.match(info.offers, hall.books().wanted.filter(t => t.key === s.target), { ...store.config(), price: "any" });
    if (!still) hall.set(s, { state: "look", target: null, book: null, price: null, offers: null, why: null, retryAt: null });
    else if (info.traded) { hall.set(s, { state: "locked", offers: info.offers, why: null, retryAt: null, lockedAt: now() }); say(`${s.book} was locked already`, "info"); log("info", `${s.book} at ${s.id} was locked already`); }
  }

  // Trades once, so that the offers stay for good. pay: one of payments.options(s).
  async function lock(s, pay) {
    await goTo(s); const e = hall.villagerAt(bot, s); if (!e) return false;
    const info = await read(e); if (!info) { hall.set(s, { state: "look", target: null, book: null }); return false; }
    if (!info.traded && !targets.match(info.offers, hall.books().wanted.filter(t => t.key === s.target), { ...store.config(), price: "any" })) { hall.set(s, { state: "look", target: null, book: null, offers: null }); return false; }
    if (!info.traded) {
      hall.doubt(s);   // until the outcome is written down
      const r = await run.race(villagers.tradeVillager(bot, e, { match: o => o.index === pay.index && o.in1?.name === pay.pay && o.out?.name === pay.gives, maxTrades: 1, check: run.check, alsoHold: i => ["emerald", "paper", "book"].includes(i.name) }));
      if (r.trades < 1) { log("warn", `couldn't lock ${s.book} at ${s.id}: ${r.message || r.status}`); hall.set(s, { retryAt: now() + 60000 }); return false; }
    }
    hall.set(s, { state: "locked", offers: info.offers, why: null, retryAt: null, lockedAt: now() });
    say(`locked ${s.book} (${pay.price} ${pay.pay}${pay.price === 1 ? "" : "s"} for ${pay.gives.replace(/_/g, " ")})`, "info"); log("info", `locked ${s.book} at ${s.id}`); return true;
  }
  // Sells paper to a locked librarian that buys it, for the emeralds other locks need.
  async function sellPaper(s, emeralds) {
    await goTo(s); const e = hall.villagerAt(bot, s); if (!e) return 0;
    const r = await run.race(villagers.tradeVillager(bot, e, { match: o => o.in1?.name === "paper" && !o.in2 && o.out?.name === "emerald", maxTrades: Math.max(1, emeralds), check: run.check, alsoHold: i => i.name === "paper" }));
    if (r.status !== "no-input" || !r.trades) s.sellAgain = now() + LATER;
    return r.gained;
  }
  // Called when the bot is stopped: a lectern it just took away goes back.
  let out = null;
  async function tidy() { const s = out; out = null; if (!s || !bot.entity || isLectern(s.lectern) || bot.entity.position.distanceTo(at3(s.lectern)) > 4.5) return; try { if (bot.currentWindow) inv.closeWin(bot, bot.currentWindow); await waitFor(() => count("lectern"), 1200); await putBack(s); } catch {} }
  return { work, check, lock, sellPaper, tidy, read };
}
module.exports = { createWork, AXES };
