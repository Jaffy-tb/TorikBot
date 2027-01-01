// What a bot does at one villager spot: look at the offers, swap the lectern until a wanted book comes
// up, and lock it by trading once. The rule everything here follows: a lectern is only taken away
// right after the villager's own window said that nobody ever traded with it.
const { Vec3 } = require("vec3");
const targets = require("./targets");
const farmers = require("./farmers");
const { PLUG } = require("./hall");
const { SIDES } = require("./place");
const { sleep, ask } = require("./util");
const words = n => String(n).replace(/_/g, " "), plural = n => n === "wheat" ? n : /o$/.test(n) ? `${n}es` : `${n}s`;
const at3 = p => new Vec3(p.x, p.y, p.z);
const AXES = ["netherite_axe", "diamond_axe", "iron_axe", "copper_axe", "stone_axe", "golden_axe", "wooden_axe"];
const LATER = 10 * 60000;

function createWork({ bot, by, hall, store, lib, run, walk, say, log, namer, now = Date.now, waits = {} }) {
  const T = { loss: 5000, busy: 15000, job: [12000, 25000, 45000], take: [8000, 12000, 25000], part: 1500, fresh: 300, shunned: [60000, 3 * 60000, 5 * 60000, LATER], rest: [30000, 75000], pickup: 1500, shy: 400, settle: 2500, drop: 1800, refused: [35000, 60000, 2 * 60000, 5 * 60000], quiet: [3000, 4000, 6000, 10000, 15000, 20000, 30000], ...waits };
  const { villagers, inventory: inv } = lib("trade"), speed = lib("speed");
  const count = n => inv.countInInventory(bot, n), blockAt = p => bot.blockAt(at3(p)), jobBlock = p => (n => n === "lectern" || n === "composter" ? n : null)(blockAt(p)?.name), free = p => blockAt(p)?.boundingBox === "empty";
  const { blockOf } = hall, trade = s => s.farmer ? "farmer" : "librarian";
  const job = hall.jobOf;   // null: this villager doesn't show it
  const stuck = (s, why, ms = LATER) => { hall.set(s, { state: "stuck", why, retryAt: ms ? now() + ms : null }); return "stuck"; };
  // Some villagers take no new job block for a while after they lost theirs. Measured live on 2026-12-31: 14 to 16 of one hall never
  // did when it was back after 1 to 10 seconds, and always after 75, while their neighbour did at once. Why is open, so each one is
  // tried right away first, and what it does decides. s.rest: the break it gets by now, s.low: the longest one that was too short,
  // s.wins: how often in a row the break was enough. s.freed: since when it has had no job block.
  const NEAR = 1.25, longer = ms => T.rest.find(v => v > ms * 1.1);
  function tooShort(s, had) { s.low = Math.max(s.low || 0, had); s.rest = longer(had); s.wins = 0; }
  // Enough three times in a row: half the way back to what was too short, as long as that saves something.
  function enough(s, had) { if (!s.rest || had > s.rest * NEAR || (s.wins = (s.wins || 0) + 1) < 3) return; const less = Math.round((s.rest + (s.low || 0)) / 2); s.wins = 0; if (s.rest - less > T.rest[0] / 4) s.rest = less; }
  const resting = (s, ms) => { hall.set(s, { state: "open", why: `rests ${Math.max(1, Math.round(ms / 1000))} seconds, it takes no new ${blockOf(s)} before that`, retryAt: now() + ms }); return null; };
  const nth = (list, n) => Array.isArray(list) ? list[Math.min(n, list.length - 1)] : list;
  // What the server tells about a villager besides its job. joy: the happy sparks of one that just took a job block, every server sends
  // that. born: when its figure was sent, and one shown as a player is sent anew whenever its job changes. Measured live on
  // 2026-12-31: both come 0.2 to 1.5 s after the block stands, or not at all, also not within two minutes.
  const joy = new Map(), born = new Map(), placed = new Map(), news = e => Math.max(joy.get(e?.id) || 0, born.get(e?.id) || 0), heard = { entity_status: p => { if (p.entityStatus === 14) joy.set(p.entityId, Date.now()); }, spawn_entity: p => { born.set(p.entityId, Date.now()); if (born.size > 5000) born.clear(); } };
  const listen = on => { for (const [n, f] of Object.entries(heard)) bot._client?.[on ? "on" : "removeListener"]?.(n, f); };
  // It most likely took the job block this bot gave it, whatever kept the bot from looking.
  const took = s => news(hall.villagerAt(bot, s)) > (placed.get(s.id) ?? Infinity);
  // More than ten clicks in half a minute annoy a villager of RealisticVillagers: it says nothing then, and its prices go up.
  const clicks = new Map(), recent = e => (clicks.get(e.id) || []).filter(t => Date.now() - t < 30000), clicked = (e, n) => clicks.set(e.id, [...recent(e), ...Array(n).fill(Date.now())]);
  const calm = async e => { while (e.type === "player" && recent(e).length > 6) await run.pause(200); };
  let shy = T.shy;    // how long a villager that doesn't show its job is given to lose it

  // The villager's window: { offers, traded, sign } or null when it has nothing to trade.
  // said: what the last look told besides. empty: it surely has no trades. job, baby: from RealisticVillagers' menu.
  let said = {};
  // Always the villager of this very cell: when its job changes the server takes its figure away for a moment, and the one next door is close.
  const who = s => until(() => hall.villagerAt(bot, s), 2000, 50);
  // What the server writes while a villager is asked, without the lines about somebody coming or going and without anybody's name.
  const COMES = /^\W*[+-]\W*\w+\W*$|^\W*[[(][+-][\])]|\b(joined|left the|disconnected|logged (in|out))\b/i;
  function reason(text, names) {
    const t = String(text).replace(/\s+/g, " ").trim(); if (!t || COMES.test(t)) return null;
    const out = t.replace(/\w{3,16}/g, w => names.has(w) ? "somebody" : w).slice(0, 120); return /^\W*somebody\W*$/.test(out) ? null : out;
  }
  async function read(s, timeoutMs = 4000) {
    said = {}; const e = await who(s); if (!e) return null; if (bot.currentWindow) inv.closeWin(bot, bot.currentWindow);   // a menu that came too late last time: as long as it is open the villager answers nobody
    clicked(e, 1); let packet = null; const c = bot._client, hear = p => { packet = p; }, heard = new Set(), names = new Set([bot.username, ...Object.keys(bot.players || {})]), listen = (t, where) => { if (where === "chat") return; for (const n of Object.keys(bot.players || {})) names.add(n); const why = reason(t, names); if (why) heard.add(why); }; c.on("trade_list", hear); bot.on("messagestr", listen);
    try {
      const r = await run.race(villagers.openMerchant(bot, e, { timeoutMs })); said = { ...r.about }; hall.silent(e, false); inv.closeWin(bot, r.window); await run.race(speed.wait(bot, "window", 150));
      if (!r.offers.length) { said.empty = true; return null; }
      const offers = targets.readOffers(r.offers, namer(), hall.books().all.map(t => t.name)), fresh = offers.filter(targets.isBook).flatMap(o => o.book).filter(e => !hall.books().all.some(t => t.key === e.key && t.sold && t.max >= e.level));
      if (fresh.length) store.addSeen(fresh);
      const level = packet?.villagerLevel ?? 1, xp = packet?.experience ?? 0, used = offers.reduce((n, o) => n + o.used, 0);
      return { offers, traded: level > 1 || xp > 0 || used > 0, proof: `level ${level}, ${xp} experience, ${used} trades used`, sign: JSON.stringify(offers.map(o => [o.pay, o.price, o.also, o.gives, o.count, o.book])) };
    } catch (err) {
      run.rethrow(err); if (err.code === "NO_TRADES") { hall.silent(e, false); said = { ...err.about, empty: true }; return null; }
      // A villager shown as a player is sent anew when its job changes, and is away for a moment then.
      if (/didn't open its trades/.test(err.message)) { clicked(e, 1); said = { heard }; hall.silent(e, true); return null; }
      if (/villager is gone/.test(err.message) && (job(e) === null || e.type === "player")) return null; throw err;
    }
    finally { c.removeListener("trade_list", hear); bot.removeListener("messagestr", listen); if (bot.currentWindow) inv.closeWin(bot, bot.currentWindow); }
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
    await until(() => String(bot.blockAt(p)?.getProperties().open) === "false", 2000); hall.look(bot, s);
  }

  // ---- The job block (a lectern, or a farmer's composter), and the plug that stands there meanwhile
  async function takeAway(s) {
    const name = blockAt(s.lectern)?.name, wood = !PLUG.test(name) || /_planks$/.test(name), axe = wood ? AXES.map(n => bot.inventory.items().find(i => i.name === n)).find(Boolean) : ask(() => bot.pathfinder.bestHarvestTool(blockAt(s.lectern))); if (axe) await run.race(bot.equip(axe, "hand"));
    for (let i = 0; i < 3 && !free(s.lectern); i++) {
      try { await run.race(bot.dig(blockAt(s.lectern), true)); } catch (e) { run.rethrow(e); if (i === 2) throw e; }
      if (!await until(() => free(s.lectern), 1500)) speed.report(bot, "dig-failed"); else speed.report(bot, "dig-ok");
    }
    if (!free(s.lectern)) throw new Error(`the ${words(name)} doesn't break (is the place protected?)`);
  }
  // The plug goes, and comes along for the next cell.
  async function unplug(s) { const name = blockAt(s.lectern)?.name; if (!PLUG.test(name || "") && name !== "bookshelf") return; const had = count(name); await takeAway(s); await pickUp(s, had, name); }
  const plugItem = () => bot.inventory.items().filter(i => PLUG.test(i.name) && inv.plain(i)).sort((a, b) => /_planks$/.test(a.name) - /_planks$/.test(b.name))[0];   // planks are for lecterns
  // A plain block in front of a villager that has to wait, so it doesn't reserve somebody else's job block.
  async function plug(s) {
    if (!free(s.lectern)) return true; if (!plugItem()) return false; await goTo(s); await shut(s);
    const floor = blockAt({ ...s.lectern, y: s.lectern.y - 1 });
    for (let i = 0; i < 3 && free(s.lectern) && plugItem(); i++) { try { await bot.equip(plugItem(), "hand"); await bot.placeBlock(floor, new Vec3(0, 1, 0)); } catch {} if (!await waitFor(() => !free(s.lectern), 700)) await sleep(speed.delay(bot, "wait", 400)); }
    s.bare = free(s.lectern); const front = blockAt(s.lectern)?.name || ""; s.plug = PLUG.test(front) ? front : null; return !s.bare;
  }
  // The job block goes and the plug comes back: this villager waits again.
  async function close(s) {
    const name = jobBlock(s.lectern); if (s.open || !name) return; await goTo(s);
    const had = count(name); await takeAway(s); await pickUp(s, had, name); s.hasLectern = false; s.bare = true; s.freed = Date.now(); hall.set(s, {}); await plug(s);
  }
  const dropAt = s => Object.values(bot.entities).find(e => e?.name === "item" && e.position && e.position.distanceTo(at3(s.lectern).offset(0.5, 0.2, 0.5)) < 1.6);
  // Picks the lectern up again: it mostly comes by itself, else the bot steps up to it.
  async function pickUp(s, had, item = blockOf(s)) {
    if (await until(() => count(item) > had, T.pickup)) return true;
    const d = dropAt(s); if (!d || !free(s.lectern)) return false;
    const back = bot.entity.position.clone(), l = at3(s.lectern), in3 = (v, lo) => Math.min(lo + 0.65, Math.max(lo + 0.35, v));
    await run.race(lib("open").straightWalk(bot, { x: in3(d.position.x, l.x), y: back.y, z: in3(d.position.z, l.z) }, 1500)); const got = await until(() => count(item) > had, 800);
    await run.race(lib("open").straightWalk(bot, back, 2500)); return !!got;
  }
  async function putBack(s) {
    let err = null; const name = blockOf(s), there = () => jobBlock(s.lectern) === name;
    for (let i = 0; i < 6 && !there(); i++) {
      if (!count(name)) return false;
      const item = bot.inventory.items().find(i => i.name === name), floor = blockAt({ ...s.lectern, y: s.lectern.y - 1 });
      try { await bot.equip(item, "hand"); await bot.placeBlock(floor, new Vec3(0, 1, 0)); } catch (e) { err = e; }
      if (await waitFor(there, 700)) break;
      await sleep(speed.delay(bot, "wait", 600));   // the villager or a dropped item may be in the way for a moment
    }
    if (!there()) throw new Error(`the ${name} can't be placed (${err?.message || "the server refused it"})`);
    s.hasLectern = true; s.known = s.bare = false; s.plug = null; return true;
  }
  // Not broken off by anything: a lectern must not stay away because the bot was called off just then.
  const waitFor = async (test, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return true; await sleep(50); } return !!test(); };

  const NITWIT = "a nitwit, it never takes a job. Swap it for another villager";
  // What the menu said about a villager without trades: some never get any, whatever stands in front of them.
  function unfit(s) {
    if (said.job === "nitwit") { stuck(s, NITWIT, 0); return true; }
    if (said.baby) { stuck(s, "a baby, waiting until it is grown", 5 * 60000); return true; }
    return false;
  }

  // One swap: job block away, the villager loses its job, block back, it becomes a new librarian (or farmer).
  // The new offers, or null when that didn't work (the spot's state then says why).
  // The cell stays the only open one for as long as that takes. A villager that hides its job needs up to a minute and a
  // half, and with a second cell open by then both reserved each other's lectern: 12 tries in an hour.
  async function swap(s, before) { const beat = setInterval(() => hall.stay(by), 500); try { return await swapIt(s, before); } finally { clearInterval(beat); hall.shut(by); } }
  const myTurn = async () => { while (!hall.open(by)) await run.pause(100); };
  async function swapIt(s, before) {
    const started = Date.now(); let e = hall.villagerAt(bot, s), sure = true; if (!e) return null;
    const name = blockOf(s), stands = jobBlock(s.lectern);
    if (stands) {
      await calm(e); const others = SIDES.map(([x, z]) => ({ x: s.lectern.x + x, y: s.lectern.y, z: s.lectern.z + z })).filter(c => c.x !== s.villager.x || c.z !== s.villager.z);
      if (Object.values(bot.entities).some(o => o !== e && o?.position && (o.name === "villager" || villagers.isRealisticVillager(bot, o)) && others.some(c => hall.inCell(o, c)))) { stuck(s, `another villager stands beside its ${name}`); return null; }
      const had = count(stands);
      if (s.open && !count(name)) { hall.set(s, { why: `needs a spare ${name} first, because the villager could walk out`, retryAt: now() + 60000 }); return null; }
      await myTurn(); out = s; const gone = Date.now(); await takeAway(s);
      const shown = job(e), slow = s.slow || 0; sure = shown !== null;
      if (shown !== null) {
        // It holds on to its job for as long as it has some other job block: then this one stays away until it gives up.
        let lost = await until(() => job(e = hall.villagerAt(bot, s) || e) === "none", slow ? 90000 : T.loss);
        if (!lost && e.type === "player") { await read(s); if (said.empty) { hall.distrust(); lost = true; sure = false; } }   // the sign over it doesn't follow
        if (!lost) { s.slow = slow + 1; await pickUp(s, had, stands); await putBack(s); out = null; if (slow) stuck(s, "it still works somewhere else (does it reach another job block?)"); return null; }
      } else if (e.type === "player" && hall.tells() && await until(() => (born.get(e.id) || 0) > gone, T.part, 50)) sure = true;   // sent anew: it has lost its job
      else await run.pause(Math.max(shy, slow ? [0, 3000, 20000, 90000][Math.min(slow, 3)] : 0));
      s.freed = gone;
      if (!s.open) {
        await pickUp(s, had, stands);
        if (s.rest) { s.hasLectern = false; s.bare = true; await plug(s); out = null; return resting(s, Math.max(1000, s.rest - (Date.now() - gone))); }   // the bot does others meanwhile
      }
    }
    if (!count(name)) { out = null; s.hasLectern = false; hall.set(s, { state: "open", why: `waits for a ${name}`, retryAt: null }); return null; }
    await myTurn(); out = s; await unplug(s); const had = s.freed ? Date.now() - s.freed : Infinity; placed.set(s.id, Date.now()); await putBack(s); out = null;
    if (s.open && dropAt(s)) await until(() => !dropAt(s), T.pickup);
    e = hall.villagerAt(bot, s);
    if (!e) {
      await run.pause(1000); e = hall.villagerAt(bot, s);
      if (!e) { if (s.open) { hall.escaped(s); say("a villager walked out while its lectern was gone. Spots with a way out are left alone from now on", "alert"); } return null; }
    }
    // It takes the lectern after a moment.
    // One that is going to take it does so within two seconds. One that doesn't (it may have its eyes on another job block, or be busy)
    // held up the whole hall for two minutes each time, so it gets some seconds, and more of them when its turn comes again.
    const nth1 = Math.max(0, (s.shunned || 0) - (s.rest ? 1 : 0)); let end = Date.now() + nth(T.job, nth1), info = null, looks = 0, signAt = Date.now(), told = null, seen = placed.get(s.id), over = false; const last = Date.now() + nth(T.take, nth1);
    while (Date.now() < end && !info && !over) {
      e = hall.villagerAt(bot, s) || e; const shown = job(e);
      if (shown === "nitwit") { stuck(s, NITWIT, 0); return null; }
      // Its job is hidden, so only its menu tells. But with the menu open such a villager doesn't go for a job
      // block, and more than ten clicks in half a minute annoy it, which makes its prices dearer. So it is left
      // alone, longer each time.
      if (shown !== null) signAt = Date.now(); else if (hall.signed() && Date.now() - signAt < 4000) { await run.pause(150); continue; }   // the sign comes half a second after the figure
      if (shown === null) {
        // Told by the server it is looked at right then. Where the server was never heard to tell, it is looked at now and then as before.
        const quiet = hall.tells(), at = await until(() => { const n = news(hall.villagerAt(bot, s) || e); return n > seen && n; }, quiet ? last - Date.now() : T.quiet[looks++], 50);
        if (at) { seen = at; await run.pause(T.fresh); } else over = quiet || looks >= T.quiet.length;
        for (let i = 0; i < (at ? 2 : 1) && !info; i++) { if (i) await run.pause(1200); info = await read(s, 2500); if (said.heard) told = both(told, said.heard); if (!info && unfit(s)) return null; }
        if (at && info) hall.tells(true); end = Math.max(end, Date.now() + 1000); continue;
      }
      if (shown !== trade(s)) { await run.pause(150); continue; }
      hall.shut(by, T.drop);   // it has its job: the next cell may be opened once it surely keeps it
      info = await read(s, 2500); if (!info) await run.pause(300);
      // Now and then it drops a job it took a moment ago and takes it again, with other offers.
      else if (job(hall.villagerAt(bot, s) || e) !== shown) info = null;
    }
    // It may have set its eyes on a job block it can't get to. It forgets that one after a minute.
    // Meanwhile it waits behind a plug again: its free job block would draw the others, and it would go for theirs.
    if (!info && e.type === "player" && job(e) === "none") { info = await read(s); if (info) { await run.pause(1500); if (job(hall.villagerAt(bot, s) || e) === "none") hall.distrust(); } }   // took it, only the sign didn't say so
    if (!info) {
      if (job(e) !== trade(s)) await close(s);
      if (!s.open && !s.hasLectern && longer(had)) { tooShort(s, had); log("info", `the villager at ${s.id} took no ${name} ${Math.round(had / 1000)} s after its last one, so it gets ${Math.round(s.rest / 1000)} s from now on${quote(told)}`); return resting(s, s.rest); }
      s.shunned = (s.shunned || 0) + 1; stuck(s, note1(s, `it doesn't take the ${name} (a nitwit, or there is another job block nearby?)${quote(told)}`), Math.max(s.rest || 0, nth(T.shunned, s.shunned - 1))); return null;
    }
    if (!sure && info.sign === before) {   // the same offers: it never lost its job
      s.slow = (s.slow || 0) + 1; shy = Math.min(3000, shy * 1.5); if (s.slow > 3) stuck(s, "it keeps its offers (does it work somewhere else?)"); return s.slow > 3 ? null : info;
    }
    enough(s, had); s.slow = s.shunned = 0; if (!s.farmer) hall.tried((Date.now() - started) / 1000); return info;
  }

  // It doesn't answer: tried again after half a minute, then later and later. What the server says about it each time it was
  // asked is most likely the reason (it is fighting, somebody else talks to it), so that goes on the page and into the log.
  // Its job block doesn't stay either, unless it was seen with that job: it may not have taken it, and draws the others.
  const both = (a, b) => a ? new Set([...a].filter(t => b.has(t))) : b, quote = told => told?.size ? ` (the server says: ${[...told][0]})` : "";
  const note1 = (s, why) => { if (s.logged !== why) log("info", `the villager at ${s.id}: ${why}`); return s.logged = why; };   // into the log only when it is something new
  const BUSY = /trading with|interacting with|procreating|right now/i, busy = told => [...told || []].some(t => BUSY.test(t));   // over in a moment, and asking again at once doesn't help
  async function refused(s, told) {
    const n = s.refused = (s.refused || 0) + 1, why = `it doesn't open its trades${quote(told)}`;
    note1(s, why); hall.set(s, { why, retryAt: now() + (busy(told) && n < 6 ? T.busy : T.refused[Math.min(n, T.refused.length) - 1]) });
    if (s.tries && !s.known && job(hall.villagerAt(bot, s)) !== trade(s) && hall.spots.size > 1) await close(s); return s.state;
  }

  // Works on a spot until its state changes for good, or `turns` tries are done.
  async function work(s, turns = 40) {
    hall.look(bot, s); await goTo(s); await run.pause(100);
    let e = hall.villagerAt(bot, s); if (!e) return "gone";
    await shut(s);
    if (job(e) === "nitwit") return stuck(s, NITWIT, 0);
    // Behind its plug it has no trades, as this bot knows from before: nothing to look at, and no job block to take away either.
    const idle = job(e) === null && e.type === "player" && hall.tells() && !jobBlock(s.lectern) && (s.tries || s.shunned || s.freed);
    said = {}; let info = job(e) === "none" || idle ? null : await read(s); if (!info && unfit(s)) return s.state;
    // It has a job but shows no offers: another bot may have its window open. Without a look at them its lectern stays.
    let told = said.heard;
    for (let i = 0; !info && !busy(told) && job(e = hall.villagerAt(bot, s) || e) !== "none" && (job(e) || jobBlock(s.lectern)); i++) {
      // A villager that hides its job gets annoyed by many clicks and is silent for half a minute then: that one is left alone sooner.
      if (i === (job(e) === null && said.heard ? 1 : 2)) { if (!job(e) && said.empty) break; return refused(s, told); }
      await run.pause(1500); info = await read(s); if (said.heard) told = both(told, said.heard);
    }
    if (!info && busy(told)) return refused(s, told);
    if (info && !note(s, info)) return s.state;
    for (let i = 0; i < turns; i++) {
      run.check();
      if (info && good(s)) { await run.pause(T.settle); const now = await read(s); if (now && now.sign !== info.sign) { info = now; if (!note(s, info)) return s.state; continue; } }   // a job taken a moment ago is sometimes dropped once more: what is still the same now stays
      if (info && s.farmer) { if (hall.holdFarmer(s)) { const t = `found a farmer that buys ${farmers.buys(s.offers).map(plural).join(" and ")}`; say(t, "info"); log("info", `${t} at ${s.id} after ${s.tries} tries`); return "found"; } }
      else if (info) { const hit = hall.hold(s); if (hit) { say(`found ${s.book} for ${s.price} emeralds`, "info"); log("info", `found ${s.book} for ${s.price} emeralds at ${s.id} after ${s.tries} tries`); return "found"; } }
      if (!s.farmer && !hall.missing().length) { hall.set(s, { state: "open", why: null }); return "done"; }
      if (s.state !== "open" || s.why) hall.set(s, { state: "open", why: null, retryAt: null });
      if (s.open && (!store.config().openCells || hall.counts().escaped)) { hall.set(s, { why: `the villager could walk out while its ${blockOf(s)} is gone` }); return "open"; }
      const next = await swap(s, info?.sign); if (!next) { if (s.state !== "open" || s.why) return s.state; continue; }
      info = next; s.tries = (s.tries || 0) + 1; if (!note(s, info)) return s.state;
    }
    return "open";
  }
  const good = s => s.farmer ? farmers.fits(s.offers, store.config().crops, s.tries || 0) : !!targets.match(s.offers || [], hall.first(), store.config(), hall.counts().dry);
  // Writes down what a villager offers. False when it isn't one to reroll.
  function note(s, info) {
    s.own = true;   // read from the villager of this cell, see hall.twins()
    const shown = job(hall.villagerAt(bot, s)); s.refused = 0; s.known = true; s.logged = null;
    // Traded with as something else: it stays that for good, and another villager has to become the farmer. A farmer of any kind is one to sell to.
    const was = info.traded && hall.known(s, info.offers); s.was = null;
    if (was) { hall.set(s, { ...was, state: "locked", offers: info.offers, why: null, retryAt: null }); return false; }   // locked by this plugin, and away for a moment
    if (info.traded) { if (shown === "farmer" || s.farmer) s.farmer = (shown || "farmer") === "farmer" && farmers.buys(info.offers, s.farm ? undefined : store.config().crops).length > 0; if (s.state !== "locked") log("info", `the villager at ${s.id} was traded with before (${info.proof}), so it keeps its trades${farmers.buys(info.offers).length ? `: it buys ${farmers.buys(info.offers).map(plural).join(" and ")}` : ""}`); hall.set(s, { state: "locked", offers: info.offers, target: null, book: null, price: null, why: null, retryAt: null }); return false; }
    if (shown && shown !== trade(s) && shown !== "none" && !(s.farmer && shown === "librarian")) { stuck(s, `still works as a ${shown}. It gives that up by itself when it can't reach its job block any more`, 2 * 60000); return false; }
    hall.set(s, { offers: info.offers, why: null }); return true;
  }

  // A found villager may have been traded with already: by this bot just before the program stopped, or by
  // somebody else. Looks at it again, so it isn't kept waiting for paper it no longer needs.
  async function check(s) {
    hall.checked(s); await goTo(s); const e = hall.villagerAt(bot, s), info = e && await read(s); if (!info) return;
    if (s.farmer) { if (info.traded) hall.set(s, { state: "locked", offers: info.offers, why: null, retryAt: null, lockedAt: now() }); else if (!farmers.buys(info.offers, store.config().crops).length && farmers.buys(s.offers, store.config().crops).length) hall.set(s, { state: "look", offers: null, why: null, retryAt: null }); return; }
    const still = targets.match(info.offers, hall.books().wanted.filter(t => t.key === s.target), { ...store.config(), price: "any" });
    if (!still) hall.set(s, { state: "look", target: null, book: null, price: null, offers: null, why: null, retryAt: null });
    else if (info.traded) { hall.set(s, { state: "locked", offers: info.offers, why: null, retryAt: null, lockedAt: now() }); say(`${s.book} was locked already`, "info"); log("info", `${s.book} at ${s.id} was locked already`); }
  }

  // Trades once, so that the offers stay for good. pay: one of payments.options(s).
  async function lock(s, pay) {
    await goTo(s); const e = hall.villagerAt(bot, s); if (!e) return false;
    const info = await read(s); if (!info) { hall.set(s, job(e) === "none" ? { state: "look", target: null, book: null } : { retryAt: now() + 15000 }); return false; }
    if (!info.traded && !targets.match(info.offers, hall.books().wanted.filter(t => t.key === s.target), { ...store.config(), price: "any" })) { hall.set(s, { state: "look", target: null, book: null, offers: null }); return false; }
    if (!info.traded) {
      hall.doubt(s);   // until the outcome is written down
      const it = await who(s); if (!it) return false; const r = await run.race(villagers.tradeVillager(bot, it, { match: o => o.index === pay.index && o.in1?.name === pay.pay && o.out?.name === pay.gives, maxTrades: 1, check: run.check, alsoHold: i => ["emerald", "paper", "book"].includes(i.name) }));
      if (r.trades < 1) { log("warn", `couldn't lock ${s.book} at ${s.id}: ${r.message || r.status}`); hall.set(s, { retryAt: now() + 60000 }); return false; }
    }
    hall.set(s, { state: "locked", offers: info.offers, why: null, retryAt: null, lockedAt: now() });
    say(`locked ${s.book} (${pay.price} ${pay.pay}${pay.price === 1 ? "" : "s"} for ${pay.gives.replace(/_/g, " ")})`, "info"); log("info", `locked ${s.book} at ${s.id}`); return true;
  }
  // Sells one crop to a farmer, as long as the price is a normal one. The first sale locks its trades.
  // Returns the emeralds. s.rests: { crop: when to try again }.
  async function sellCrop(s, crop, most = Infinity) {
    await goTo(s); const e = await who(s); if (!e) return 0; const first = s.state !== "locked"; if (first) hall.doubt(s);
    const r = await run.race(villagers.tradeVillager(bot, e, { match: o => o.in1?.name === crop && !o.in2 && o.out?.name === "emerald" && o.price <= Math.ceil(o.in1.count * farmers.DEAR), maxTrades: most, check: run.check, alsoHold: i => i.name === crop }));
    const offers = r.offers?.length ? targets.readOffers(r.offers, namer()) : s.offers; if (r.trades < most && r.status !== "no-input" && r.status !== "full") s.rests = { ...s.rests, [crop]: now() + LATER };
    const o = offers?.find(o => o.pay === crop && o.gives === "emerald"); s.no = r.trades ? null : r.status === "no-trade" && o ? `${o.price} ${plural(crop)} for an emerald is too dear` : `${plural(crop)}: ${r.message || r.status}`;
    if (r.trades && first) { say(`locked a farmer that buys ${farmers.buys(offers).map(plural).join(" and ")}`, "info"); log("info", `locked a farmer at ${s.id}`); }
    // Found, but it offers something else by now: it lost its job in between, so it is one to reroll again.
    const lost = first && !r.trades && r.offers?.length && !farmers.buys(offers, store.config().crops).length;
    hall.set(s, lost ? { state: "look", offers: null, why: null, retryAt: null } : { offers, ...(r.trades && first ? { state: "locked", why: null, retryAt: null, lockedAt: now() } : {}) }); return r.gained;
  }
  // What a farmer offers now. True when it buys something that it didn't before.
  async function again(s) {
    await goTo(s); const e = hall.villagerAt(bot, s), info = e && await read(s); if (!info) return false;
    const had = farmers.buys(s.offers); hall.set(s, { offers: info.offers }); return farmers.buys(info.offers, store.config().crops).some(c => !had.includes(c));
  }
  // Bookshelves from locked librarians: with some slabs each one becomes a lectern.
  async function buyShelves(s, most) {
    await goTo(s); const e = await who(s); if (!e) return 0;
    const r = await run.race(villagers.tradeVillager(bot, e, { match: o => o.in1?.name === "emerald" && !o.in2 && o.out?.name === "bookshelf" && o.price <= Math.ceil(o.in1.count * farmers.DEAR), maxTrades: most, check: run.check, alsoHold: i => i.name === "emerald" }));
    if (r.trades < most && !["no-input", "full"].includes(r.status)) s.shelvesAgain = now() + LATER; return r.gained;
  }
  // Up to n of the book this librarian is locked on. Returns how many it got.
  async function buyBook(s, offer, n) {
    await goTo(s); const e = await who(s); if (!e) return 0;
    const r = await run.race(villagers.tradeVillager(bot, e, { match: o => o.index === offer.index && o.out?.name === "enchanted_book" && o.in1?.name === "emerald" && o.price <= Math.min(64, Math.ceil(o.in1.count * farmers.DEAR)), maxTrades: n, check: run.check, alsoHold: i => ["emerald", "book"].includes(i.name) }));
    if (r.trades < n && !["no-input", "full"].includes(r.status)) s.rests = { ...s.rests, book: now() + LATER };
    if (r.offers?.length) hall.set(s, { offers: targets.readOffers(r.offers, namer(), hall.books().all.map(t => t.name)) }); return r.gained;
  }
  // Bookshelves broken into three books each. The place of a job block has a floor to put them on, which the slabs of
  // a hall's aisles aren't: that of an empty cell, else a locked librarian's, whose lectern stands beside for that long in the bag.
  async function breakShelves(s, n) {
    await goTo(s); const start = count("book"), stands = jobBlock(s.lectern), had = stands && count(stands);
    try {
      if (stands) { await myTurn(); out = s; await takeAway(s); await pickUp(s, had, stands); } else if (blockAt(s.lectern)?.name !== "bookshelf" && !free(s.lectern)) return 0;
      const floor = blockAt({ ...s.lectern, y: s.lectern.y - 1 });
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < 3 && free(s.lectern) && count("bookshelf"); k++) { try { await bot.equip(bot.inventory.items().find(i => i.name === "bookshelf"), "hand"); await bot.placeBlock(floor, new Vec3(0, 1, 0)); } catch {} if (!await waitFor(() => !free(s.lectern), 700)) await sleep(speed.delay(bot, "wait", 400)); }
        if (blockAt(s.lectern)?.name !== "bookshelf") break; const before = count("book");
        // By hand: with Silk Touch on the tool it would stay a bookshelf.
        if (bot.heldItem) await run.race(bot.unequip("hand")); await run.race(bot.dig(blockAt(s.lectern), true)); if (!await until(() => free(s.lectern), 1500)) { speed.report(bot, "dig-failed"); break; }
        if (!await until(() => count("book") >= before + 3, T.pickup) && dropAt(s)) await pickUp(s, count("book"), "book");
      }
    } finally { if (stands) { try { if (count(stands)) { await putBack(s); out = null; } } finally { hall.shut(by); } } }
    return count("book") - start;
  }
  // The lectern of a librarian that is locked for good goes on to the next one. A plug takes its place.
  async function borrow(s) {
    await goTo(s); const e = hall.villagerAt(bot, s), info = e && await read(s); if (!info?.traded) { s.keeps = true; return false; }   // only after its own window said so
    const had = count("lectern"); try { await myTurn(); await takeAway(s); const got = await pickUp(s, had, "lectern"); s.hasLectern = false; s.bare = true; hall.set(s, {}); await plug(s); return got; } finally { hall.shut(by); }
  }
  // And comes back when there is one to spare.
  async function giveBack(s) { await goTo(s); if (!count("lectern")) return false; try { await myTurn(); out = s; await unplug(s); await putBack(s); out = null; } finally { hall.shut(by); } hall.set(s, {}); return true; }
  // Sells paper to a locked librarian that buys it, for the emeralds other locks need.
  async function sellPaper(s, emeralds) {
    await goTo(s); const e = await who(s); if (!e) return 0;
    const r = await run.race(villagers.tradeVillager(bot, e, { match: o => o.in1?.name === "paper" && !o.in2 && o.out?.name === "emerald", maxTrades: Math.max(1, emeralds), check: run.check, alsoHold: i => i.name === "paper" }));
    if (r.status !== "no-input" || !r.trades) s.sellAgain = now() + LATER;
    return r.gained;
  }
  // Called when the bot is stopped: a lectern it just took away goes back.
  let out = null;
  async function tidy() { const s = out; out = null; if (!s || !bot.entity || jobBlock(s.lectern) || bot.entity.position.distanceTo(at3(s.lectern)) > 4.5) return; try { if (bot.currentWindow) inv.closeWin(bot, bot.currentWindow); await waitFor(() => count(blockOf(s)), 1200); await putBack(s); } catch {} }
  return { listen, took, work, check, lock, sellPaper, sellCrop, again, buyShelves, buyBook, breakShelves, borrow, giveBack, close, plug, plugItem, tidy, read };
}
module.exports = { createWork, AXES, plural };
