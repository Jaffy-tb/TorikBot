// Runs the XP farm on one bot connection:
//   stand at the stand spot (inside the kill area, so the XP orbs fly to it) with Combat's
//   Kill Aura forced on for silverfish ONLY (never the armadillos, players or villagers)
//   and no sword sweeps; press the button that makes the dispenser splash the armadillos
//   with Potion of Infestation; press again once the silverfish are dead (or on a timer).
const spotLib = require("./core-lib")("spot");
const { press, inReach } = require("./button");
const trashLib = require("./trash");
const dropsLib = require("./drops");
const swordLib = require("./sword");
const boostLib = require("./boost");
const fmt = spotLib.fmt;
const OWNER = "xpfarm";
const TARGETS = ["silverfish"];

// 1.5.3: the 10-minute sword and armor checks are kept per bot (its Mineflayer bot object), not
// per runner. Every farmTo for the Auto anvil or kits makes a new runner, so each one searched
// storage's 236 netherite swords (1.8 MB of item data) again: about 75 times an hour, 0.3 to
// 0.8 s each on the thread every bot shares.
const CHECKED = new WeakMap();
function createRunner({ bot, id, config, db = null, online, notify, log = () => {}, goals, walk, onStop = () => {},
  shared = () => globalThis.TorikBotShared || {}, napScale = 1, now = Date.now }) {
  let active = false, tripWanted = null, pressWanted = false, trashWanted = false, waiters = [], lastNote = "";
  const naps = new Set(), rests = new Set();
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); naps.delete(done); rests.delete(done); res(); } naps.add(done); });
  const rest = ms => { const p = nap(ms); rests.add([...naps].pop()); return p; };
  const state = { status: "starting", detail: "", presses: 0, waves: 0, emptyPresses: 0, homeTrips: 0, since: now(),
    lastPress: 0, clearSince: null, silverfish: 0, sawSince: false, startLevel: null };
  const settle = r => { const w = waiters; waiters = []; for (const done of w) done(r); };
  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}: ${detail}`;
    if (kind && note !== lastNote) { lastNote = note; notify(`XP farm: ${detail || status}`, kind); }
  }

  // Combat's Kill Aura: on at the spot for silverfish only, no Defend chases off the spot,
  // no sword sweeps (a sweep would hit the armadillos next to the silverfish).
  let auraOn = false;
  // What Kill Aura may hit. Infestation: silverfish only, no sweeps. Mob grinder: the list or
  // the ticked groups on the bot's Y level. Never a Defend chase, never a protected name.
  function killRules(c) {
    const base = { killAura: true, auraDefend: false, auraAutoSwitch: true, auraWeapon: "sword", auraRange: c.auraRange };   // the sword: the owner's XP Boost enchant
    const names = { auraNeverNames: c.protectNames || [] };
    if (c.type !== "grinder") return { ...base, ...names, auraOnly: TARGETS, auraNoSweep: true, auraHostile: true };
    // Mob grinder (the owner): Kill Aura, but only mobs on the bot's own Y level. Server-given
    // names don't protect a mob (the server names them all); the protected names do.
    const grind = { ...base, ...names, auraNoSweep: !c.sweep, auraIgnoreNamed: false, auraYRange: c.yTolerance };
    if (c.targets?.length) return { ...grind, auraOnly: c.targets };
    return { ...grind, auraOnly: [], auraHostile: !!c.hostile, auraNeutral: !!c.neutral, auraAnimals: !!c.animals };
  }
  function aura(on) {
    const c = shared().combat;
    if (!c?.setOverride) return false;
    if (on) { c.setOverride(id, OWNER, killRules(config())); auraOn = true; }
    // Not killing (walking to the spot or the button, waiting): Kill Aura OFF, not just our
    // override gone. Clearing it let Combat's own Kill Aura (animals on) swing at the
    // armadillos while the bot walked around the farm. Cleared only when the runner stops.
    else { c.setOverride(id, OWNER, { killAura: false, auraDefend: false }); auraOn = false; }
    return true;
  }
  const auraRelease = () => { try { shared().combat?.clearOverride?.(id, OWNER); } catch {} auraOn = false; };
  // Armadillos near the stand spot: none = nothing for the potion to infest.
  function armadillos(c) {
    const s = c.spot, cx = s.x + 0.5, cz = s.z + 0.5; let n = 0;
    for (const e of Object.values(bot.entities || {})) if (e?.name === "armadillo" && e.position && Math.hypot(e.position.x - cx, e.position.y - s.y, e.position.z - cz) <= c.watchRadius + 8) n++;
    return n;
  }

  const keeper = spotLib.keeper(bot, { goals, nap, interrupted: () => !active,
    status: (st, detail, kind) => set(st, detail, kind), tell: (text, kind) => notify(`XP farm: ${text}`, kind) });
  const named = c => ({ ...c, spotName: "the stand spot" });

  // Silverfish near the stand spot.
  function silverfish(c) {
    const s = c.spot, cx = s.x + 0.5, cz = s.z + 0.5; let n = 0;
    for (const e of Object.values(bot.entities || {})) {
      if (e?.name !== "silverfish" || !e.position) continue;
      if (Math.hypot(e.position.x - cx, e.position.y - s.y, e.position.z - cz) <= c.watchRadius) n++;
    }
    return n;
  }

  // Silverfish the Kill Aura can hit from where the bot stands (the owner: never press while
  // there are still silverfish to kill, in any mode, the first press included).
  function killable(c) {
    const p = bot.entity?.position; if (!p) return 0; let n = 0;
    for (const e of Object.values(bot.entities || {})) if (e?.name === "silverfish" && e.position && e.position.distanceTo(p) <= c.auraRange + 0.5) n++;
    return n;
  }

  // When to press: timer = every pressEverySeconds; clear = no silverfish for clearSeconds
  // (and at least pressEverySeconds since the last press), or maxWaitSeconds have passed.
  function pressDue(c, t) {
    if (pressWanted) return "you asked it to";
    if (killable(c)) return null;   // kill what's here first
    if (!state.lastPress) return "first press";
    const since = (t - state.lastPress) / 1000;
    if (since < c.pressEverySeconds) return null;
    if (c.pressMode === "timer") return "timer";
    if (state.clearSince != null && (t - state.clearSince) / 1000 >= c.clearSeconds) return "silverfish all dead";
    if (since >= c.maxWaitSeconds) return `${c.maxWaitSeconds}s without the area clearing`;
    return null;
  }

  // "next press in 12s" (or why it isn't pressing yet), for the status line.
  function nextPress(c, t) {
    if (!state.lastPress) return "about to press";
    const gap = state.lastPress + c.pressEverySeconds * 1000;
    let at = gap;
    if (c.pressMode !== "timer") {
      const clear = state.clearSince != null ? state.clearSince + c.clearSeconds * 1000 : Infinity;
      at = Math.max(gap, Math.min(clear, state.lastPress + c.maxWaitSeconds * 1000));
    }
    return `next press in ${Math.max(0, Math.ceil((at - t) / 1000))}s`;
  }

  async function pressButton(c, why) {
    pressWanted = false;
    // A window left open (an anvil, a chest) makes the server ignore block clicks.
    if (bot.currentWindow) { try { bot.closeWindow(bot.currentWindow); } catch {} await nap(300); }
    log("info", `XP farm: pressing the button (${why})`);
    // The silverfish of the last wave: none seen since that press means the dispenser didn't fire or ran out.
    if (state.lastPress && !state.lastFailed) {
      if (state.sawSince) { state.emptyPresses = 0; state.waves++; }
      else if (++state.emptyPresses >= c.noSpawnPresses && state.emptyPresses % c.noSpawnPresses === 0)
        notify(`XP farm: no silverfish after ${state.emptyPresses} presses in a row. Is the dispenser out of Infestation potions, or are the armadillos gone?`, "alert");
    }
    const far = !inReach(bot, c.button);
    if (far) aura(false);   // walking off the spot: no fighting on the way
    set("pressing", `pressing the button at ${fmt(c.button)} (${why})`);
    const steps = [];
    // Out of reach: walk to the press spot (or next to the button) with no digging or
    // block placing, press, and the main loop walks back to the stand spot.
    const approach = async d => {
      if (c.pressSpot) { set("pressing", `walking to the press spot ${fmt(c.pressSpot)} (button ${d} blocks from here)`); await keeper.walk({ ...c, spot: c.pressSpot }, 30000); return; }
      set("pressing", `walking toward the button (${d} blocks from here)`);
      try { await walkNoDig(new goals.GoalNear(c.button.x, c.button.y, c.button.z, 3), 30000); }
      catch (e) { throw new Error(`the button is ${d} blocks from the stand spot, out of reach, and walking to it failed (${e.message}). Set a "press from" spot the bot can walk to, or a stand spot within 5 blocks of the button`); }
    };
    const r = await press(bot, c.button, { approach, nap, say: text => { steps.push(text); log("info", `XP farm: ${text}`); } });
    state.lastPressInfo = `${r.how}; ${steps.join("; ")}`;
    state.presses++; state.lastFailed = false; state.lastPress = now(); state.clearSince = null; state.sawSince = false;
    log("info", `XP farm: pressed the button: ${r.how}${r.walked ? " (walked to it)" : ""}`);
  }

  // Pathfinder walk that never digs or places blocks (it must never break the farm).
  async function walkNoDig(goal, ms) {
    if (!bot.pathfinder) throw new Error("pathfinder is not loaded on this bot");
    const before = bot.pathfinder.movements;
    try {
      try { const { Movements } = require("mineflayer-pathfinder"); const m = new Movements(bot); m.canDig = false; m.allow1by1towers = false; m.allowParkour = false; m.scafoldingBlocks = []; bot.pathfinder.setMovements(m); } catch {}
      await (walk ? walk(goal, "the button", ms) : bot.pathfinder.goto(goal));
    } finally { if (before) try { bot.pathfinder.setMovements(before); } catch {} }
  }

  async function homeTrip(reason) {
    const h = shared().homeDump;
    if (!h?.run) return { ok: false, message: "the Drop inventory plugin isn't on" };
    aura(false);
    set("going home", `${reason}: going home to dump`, "info");
    try { const r = await h.run(id, bot, reason); state.homeTrips++; return { ok: true, message: r?.message || "dumped", left: r?.left || 0 }; }
    catch (e) { set("paused", `home trip failed: ${e.message}`, "alert"); return { ok: false, message: e.message }; }
  }

  // 1.3.6: carry the best XP Boost sword the storage network has (Combat's Kill Aura then
  // swings it: combat 1.8.3 ranks swords by XP Boost, then Sharpness). Checked every 10 min.
  const checked = (() => { let c = bot && CHECKED.get(bot); if (!c) { c = { sword: 0, armor: 0 }; if (bot && typeof bot === "object") CHECKED.set(bot, c); } return c; })();
  async function ensureSword(c) {
    if (c.fetchSword === false || shared().combat?.regearOn?.(id) === false || now() - checked.sword < 600000) return false;
    checked.sword = now();
    const api = shared().storage;
    if (!api?.sources) return false;
    const reg = bot.registry;
    const mine = swordLib.best(bot.inventory.items(), reg);   // null = no sword at all
    const say = (t, k) => log(k === "alert" ? "warn" : "info", `XP farm: ${t}`);
    const check = () => { if (!active) throw new Error("the XP farm stopped"); };
    // 1.4.0: a sword ordered on its own on the Kits page is put into the finished kits chest,
    // which storage doesn't index. A bot with no XP Boost sword takes it from there.
    if (!mine?.xp && shared().combat?.takeFinishedSword) {
      let got = false;
      try { got = await shared().combat.takeFinishedSword(id, { better: r => r.xp > 0 && r.sharp >= (mine?.sharp || 0), walk, say, check }); }
      catch (e) { if (!active) return true; log("warn", `XP farm: looking for a sword in the finished kits chest: ${e.message}`); }
      if (got) { log("info", "XP farm: took a finished XP Boost sword from the kits chest"); aura(false); return true; }
    }
    // Pieces an open kit order waits for stay where they are (kits 1.1.29 says which; before that,
    // 1.3.10: no storage sword while any order was open, unless this bot had none, then no XP Boost one).
    const kits = shared().jobs?.kits;
    const kitsOpen = (() => { try { return !!kits?.openOrders?.(); } catch { return false; } })();
    if (!mine && api.needsLook?.(bot)) { aura(false); await api.refresh(bot, { goals, walk, say, check, maxAgeMs: 3600000 }); }   // no storage plugin: look into the picked chests
    if (kitsOpen && !kits.claims && mine) return false;
    const claimed = (d, sc) => { try { return kits?.claims ? !!kits.claims(d) : kitsOpen && sc.xp > 0; } catch { return true; } };
    let best = null;
    for (const n of swordLib.SWORDS) {
      let rows = []; try { rows = api.sources(n, { plain: false }) || []; } catch {}
      for (const r of rows) {
        if (!r.desc) continue;
        const sc = swordLib.rate({ ...r.desc, name: r.desc.name || n }, reg);
        if (!swordLib.wants(mine, sc) || (best && swordLib.order(sc, best.sc) <= 0) || claimed(r.desc, sc)) continue;
        best = { r, sc, n };
      }
    }
    if (!best) { if (!mine) log("warn", `XP farm: no sword carried and none in storage it may take${kitsOpen ? " (the ones open kit orders wait for are left alone)" : ""}; fighting with a fist`); return false; }
    aura(false);
    const what = `${swordLib.label(best.r.desc)} (XP Boost ${best.sc.xp}, Sharpness ${best.sc.sharp})`;
    set("getting a sword", `fetching ${what} from storage for the farm`, "info");
    try {
      const r = await require("./core-lib")("trade").chests.takeFromNetwork(bot, { api, item: best.n, need: 1, exact: true,
        pick: it => swordLib.order(swordLib.rate(it, reg), best.sc) >= 0 && !claimed(it, swordLib.rate(it, reg)), chests: [best.r.chest], goals, walk, say,
        check, by: "xpfarm", keepFree: 1 });
      if (r.got) log("info", `XP farm: now carrying ${what}`);
      else log("warn", `XP farm: couldn't get ${what}: ${r.problems.slice(0, 2).join("; ") || "not found"}`);
    } catch (e) { log("warn", `XP farm: getting the sword failed: ${e.message}`); }
    return true;
  }

  const booster = boostLib.create({ bot, id, goals, walk, shared, log, now, db, sharpBooks: () => !!config().sharpBooks, active: () => active, busy: text => { aura(false); set("adding XP Boost", text, "info"); } });

  // 1.3.11: armor for the stand spot. a bot (no armor, no sword) was killed twice in a
  // minute by the grinder's zombies and lost what it carried for a kit. Every empty armor slot
  // gets the best piece storage has (netherite, diamond, iron; never Curse of Binding). Every 10 min.
  async function ensureArmor(c) {
    if (c.fetchArmor === false || now() - checked.armor < 600000) return false;
    checked.armor = now();
    const api = shared().storage;
    if (!api?.stock) return false;
    const chests = require("./core-lib")("trade").chests, say = (t, k) => log(k === "alert" ? "warn" : "info", `XP farm: armor: ${t}`);
    const SLOTS = [["helmet", 5, "head"], ["chestplate", 6, "torso"], ["leggings", 7, "legs"], ["boots", 8, "feet"]];
    let did = false;
    if (api.needsLook?.(bot) && SLOTS.some(([part, slot]) => !bot.inventory?.slots?.[slot])) { aura(false); await api.refresh(bot, { goals, walk, say, maxAgeMs: 3600000, check: () => { if (!active) throw new Error("the XP farm stopped"); } }); }
    for (const [part, slot, dest] of SLOTS) {
      if (!active) break;
      if (bot.inventory?.slots?.[slot]) continue;
      let have = bot.inventory.items().find(i => i.name.endsWith(`_${part}`));
      if (!have) for (const mat of ["netherite", "diamond", "iron"]) {
        const item = `${mat}_${part}`;
        let n = 0; try { n = api.stock(item, { plain: false }); } catch {}
        if (n <= 0) continue;
        if (!did) { aura(false); set("getting armor", "taking armor from storage for the stand spot", "info"); }
        did = true;
        try {
          const r = await chests.takeFromNetwork(bot, { api, item, need: 1, pick: it => !JSON.stringify(it.enchants || it.nbt || it.components || "").includes("binding_curse"), goals, walk, say,
            check: () => { if (!active) throw new Error("the XP farm stopped"); }, by: "xpfarm", keepFree: 1 });
          if (r?.got) { have = bot.inventory.items().find(i => i.name === item); break; }
        } catch (e) { say(e.message, "alert"); break; }
      }
      if (have) { try { await bot.equip(have, dest); log("info", `XP farm: wearing ${have.customName || have.name}`); } catch (e) { log("warn", `XP farm: couldn't wear the ${have.name}: ${e.message}`); } }
    }
    return did;
  }

  let lastFood = 0;
  // Mob drops (src/drops.js): what the bot brought along isn't one, nor is a piece of a kit order.
  // 1.5.6: the bot's own tracker, kept from stint to stint; each stint begins as a new arrival. Its first
  // look counts at most a stack of an item as the bot's own, or Auto eat's food to carry if that is more.
  const ownCap = () => { let n = 0; try { n = Number(shared().autoeat?.config?.()?.carry) || 0; } catch {} return Math.max(dropsLib.OWN_CAP, n); };
  const track = dropsLib.trackerFor(bot, () => bot.registry, ownCap); track.away();
  const mine = { get own() { return track.own(); }, making: it => { try { return !!shared().jobs?.kits?.making?.(id, it); } catch { return true; } } };
  // Drops /sell hand won't take (1.5.0): they don't start a round of their own for 30 minutes,
  // only a nearly full inventory does, so the bot isn't walking home for every stack of bones.
  let unsold = { names: new Set(), until: 0 };
  const unsoldNow = () => now() < unsold.until ? unsold.names : new Set();
  const trashSkip = trashLib.trashSkipper({ now });   // 1.4.3

  // Get rid of the mob drops: 1) /trash, 2) /sell hand, 3) the storage network's dumpchest (the owner's
  // order). 3 only when the inventory is nearly full, or with `store`: when what is left takes
  // at least that many slots.
  async function dispose(c, { store = 0 } = {}) {
    aura(false);
    set("trashing", `${c.trashCommand}: trashing the mob drops`);
    const say = text => log("info", `XP farm: ${text}`), left = () => trashLib.left(bot, c, mine);
    let why = "";
    if (trashLib.refused(bot, c)) why = `no permission for ${c.trashCommand}`;
    else if (trashSkip.skipping()) why = `${c.trashCommand} skipped (it didn't open a window lately)`;
    else try {
      const n = await trashLib.trash(bot, c, mine, { nap, say }); trashSkip.ok();
      state.trashed = (state.trashed || 0) + n; say(`trashed ${n} items with ${c.trashCommand}`);
      if (left()) why = `${c.trashCommand} left ${left()}`;
    } catch (e) {
      if (!active) return; why = e.message;
      if (trashLib.refused(bot, c)) log("info", `XP farm: ${e.message}; selling first until it reconnects`);
      else if (trashSkip.failed(e)) log("info", `XP farm: ${c.trashCommand} didn't open a window twice in a row; selling first for the next 30 minutes`);
      else log("warn", `XP farm: trash failed: ${e.message}`);
    }
    if (!active) return;
    if (why && c.sellHand) {
      set("selling", `${why}; selling them with ${c.sellHandCommand}`);
      try {
        const r = await trashLib.sellHand(bot, c, mine, { say });
        state.sold = (state.sold || 0) + r.sold;
        why = r.refused || (left() ? `${left()} left after selling` : "");
      } catch (e) { why = `${c.sellHandCommand} failed: ${e.message}`; }
      if (!active) return;
    }
    if (!why || !left()) return;
    unsold = { names: new Set(trashLib.picked(bot, c, mine).map(i => i.name)), until: now() + 1800000 };
    const slots = trashLib.picked(bot, c, mine).length;
    if (!trashLib.crowded(bot, c) && !(store && slots >= store)) { say(`keeping ${left()} drops for now (${why}); they go to the dumpchest when the inventory fills up`); return; }
    if (!c.storeFallback) { notify(`XP farm: couldn't get rid of the drops: ${why}`, "alert"); await rest(30000); return; }
    track.away();
    // Only the drops, straight into the dumpchest: a home dump would empty out what the bot
    // carries for another job too, and never puts bows and armor away.
    set("storing", `${why}; taking the drops to the dumpchest`, "info");
    let problem = "";
    try {
      let known = null; try { known = shared().storage?.dropoffChest?.(bot); } catch {}
      const r = await require("./core-lib")("trade").chests.depositNamed(bot, { goals, walk, say, name: "dumpchest", known: [known].filter(Boolean),
        check: () => { if (!active) throw new Error("the XP farm stopped"); }, pick: trashLib.matcher(bot, c, mine) });
      state.stored = (state.stored || 0) + r.stored;
      if (r.stored) say(`put ${r.stored} drops into the dumpchest`);
      if (r.left) problem = r.problems[0] || `${r.left} didn't fit`;
    } catch (e) { problem = e.message; }
    if (!active || !problem) return;
    log("warn", `XP farm: couldn't put the drops into the dumpchest: ${problem}`);
    const h = await homeTrip(`couldn't trash or sell the drops (${why})`);
    if (active && !h.ok) { notify(`XP farm: couldn't get rid of the drops: ${why}; the home trip failed too: ${h.message}`, "alert"); await rest(60000); }
  }
  // 1.3.7: a bot that stands at the grinder and gets no XP (a bot sat at level 9 for 27 min
  // after the server dropped every bot, while two bots waited their turn) steps off and back
  // after 5 min, and after 10 min ends a borrowed turn (farmTo) so the next bot gets the spot.
  let gainAt = 0, lastPts = null, nudged = false, hitsAt0 = null, stale = {};   // stale: a window nobody uses (1.5.5)
  const xpPts = () => bot.experience ? (bot.experience.level || 0) * 100000 + (bot.experience.points || 0) + (bot.experience.progress || 0) : null;
  async function loop() {
    while (active) {
      try {
        const c = config();
        if (!online()) { aura(false); set("waiting", "waiting for the bot to be in game"); await rest(2000); continue; }
        const grinder = c.type === "grinder";
        if (!c.spot || (!grinder && !c.button)) { aura(false); set("paused", c.spot ? "no button set" : "no stand spot set", "alert"); await rest(5000); continue; }
        if (shared().combat?.isEscaping?.(id)) { aura(false); set("waiting", "Combat is escaping from a player"); await rest(2000); continue; }
        if (state.startLevel == null && bot.experience) state.startLevel = bot.experience.level;
        // 1.4.0: a sword still without XP Boost: farm on to the level the anvil asks for it first.
        const stopAt = c.stopAtLevel ? Math.max(c.stopAtLevel, booster.wantsLevel()) : 0;
        if (stopAt && bot.experience?.level >= stopAt && !booster.due()) {
          // Not off with the drops in its pockets: another job needs the room.
          if (c.trash && track.ready() && trashLib.left(bot, c, mine)) { await dispose(c, { store: 3 }); if (!active) break; }
          set("done", `reached XP level ${bot.experience.level}`, "info");
          auraRelease(); active = false; onStop(`reached XP level ${bot.experience.level}`); break;
        }
        if (tripWanted) {
          const why = tripWanted; tripWanted = null;
          const r = await homeTrip(why);
          settle(r);
          if (!active) break;
          if (!r.ok) { await rest(60000); continue; }
          continue;   // the next round walks back to the spot
        }
        if (await ensureSword(c)) { if (!active) break; continue; }
        if (await ensureArmor(c)) { if (!active) break; continue; }
        if (await booster.step()) { if (!active) break; continue; }
        if (!keeper.atSpot(c)) {
          gainAt = 0;
          track.away();
          aura(false);
          try { await keeper.goTo(named(c), "away from the stand spot"); }
          catch (e) { if (!active) break; set("paused", `couldn't get to the stand spot: ${e.message}; trying again in 30s`, "alert"); await rest(30000); }
          continue;
        }
        // 1.3.5: out of food at the stand spot, health never comes back and the mobs wear it
        // down (a bot died twice at the grinder, 2026-12-20: Auto eat waits for "between
        // steps" and a farming stint is one long step). Carrying no food and below 18: get some
        // (may /home to the storage network), then the next round walks back.
        { const ae = shared().autoeat;
          if (ae?.safePoint && ae.foodCount && Date.now() - lastFood > 60000 && bot.food < 18 && ae.foodCount(bot) === 0 && ae.enabled?.(id) !== false) {
            lastFood = Date.now();
            track.away();
            aura(false);
            set("getting food", `food ${bot.food}/20, health ${Math.round(bot.health ?? 20)}/20 and no food carried: getting some`, "alert");
            try { await ae.safePoint(bot, { travel: true, say: (t, k) => log(k === "alert" ? "warn" : "info", `XP farm: ${t}`) }); }
            catch (e) { if (!active) break; log("warn", `XP farm: getting food failed: ${e.message}`); }
            continue;
          } }
        // 1.5.5: a chest window the server opened late (it answered a click after the bot
        // had moved on) stays open, and Kill Aura waits while a window is open: the anvil bot
        // stood at the grinder 40 min without a hit (2026-12-28). Nothing in this loop keeps a
        // window open from one round to the next, so one still open after 20 s is left over.
        if (bot.currentWindow) {
          if (stale.window !== bot.currentWindow) stale = { window: bot.currentWindow, at: now() };
          else if (now() - stale.at >= 20000) {
            log("warn", `XP farm: closing a ${String(bot.currentWindow.type || "chest").replace(/^minecraft:/, "")} window nobody is using (the server opened it late; Kill Aura waits while one is open)`);
            try { bot.closeWindow(bot.currentWindow); } catch {}
            stale = {}; await nap(300); continue;
          }
        } else if (stale.window) stale = {};
        aura(true);
        if (grinder) track.at(bot.inventory.items());
        if (grinder && (trashWanted || trashLib.due(bot, c, mine, { unsold: unsoldNow() }))) {   // mob drops into /trash
          const forced = trashWanted; trashWanted = false;
          await dispose(c, { store: forced ? 1 : 0 });
          continue;
        }
        if (grinder) {   // stand here: Kill Aura does the killing, the XP flies in
          { const p = xpPts();
            const hitsNow = shared().combat?.stats?.(id)?.hits ?? null;
            if (!gainAt || p !== lastPts) { gainAt = now(); lastPts = p; nudged = false; hitsAt0 = hitsNow; }
            const idle = now() - gainAt;
            // 1.3.8: swinging away (hits keep rising) with no XP and no kills means the server
            // connection went bad (a bot: 1200 hits, kills stuck at 27, level 0 for 8 min);
            // a reconnect fixed it every time, so drop the connection and let core log back in.
            if (idle > 480000 && hitsNow != null && hitsAt0 != null && hitsNow - hitsAt0 >= 50) {
              log("warn", `XP farm: ${hitsNow - hitsAt0} hits but no XP for ${Math.round(idle / 60000)} min at the stand spot; reconnecting the bot (the server stopped counting its hits)`);
              auraRelease(); gainAt = 0;
              try { bot.end("XP farm: hits without kills; reconnecting"); } catch {}
              await rest(5000); continue;
            }
            if (idle > 600000 && c.stopAtLevel) {
              log("warn", `XP farm: no XP for ${Math.round(idle / 60000)} min at the stand spot (level ${bot.experience?.level ?? "?"}); giving up this turn so the next bot can farm`);
              auraRelease(); active = false; onStop(`no XP gained for ${Math.round(idle / 60000)} minutes at the grinder`); break;
            }
            if (idle > 300000 && !nudged) {
              nudged = true;
              log("warn", `XP farm: no XP for 5 min at the stand spot (level ${bot.experience?.level ?? "?"}); stepping off and back (the server may have lost track of the bot)`);
              aura(false);
              try {
                const sp = c.spot, { GoalNear } = goals;
                await Promise.race([bot.pathfinder.goto(new GoalNear(sp.x + 3, sp.y, sp.z, 1)), nap(8000)]).catch(() => {});
                try { bot.pathfinder.setGoal(null); } catch {}
              } catch {}
              continue;   // the next round walks back to the spot
            } }
          const st = shared().combat?.stats?.(id);
          set("farming", `mob grinder at ${fmt(c.spot)}${st?.fighting ? `, fighting ${st.lastTarget || "a mob"}` : ", waiting for mobs"}${st?.kills ? `, ${st.kills} kills` : ""}${state.trashed ? `, ${state.trashed} drops trashed` : ""}${state.sold ? `, ${state.sold} sold` : ""}${state.stored ? `, ${state.stored} stored` : ""}${shared().combat?.setOverride ? "" : " (the Combat plugin is off: nothing gets killed)"}`,
            state.status !== "farming" ? "info" : undefined);
          await rest(1000);
          continue;
        }
        const t = now(), n = silverfish(c);
        state.silverfish = n;
        if (n) { state.sawSince = true; state.clearSince = null; } else if (state.clearSince == null) state.clearSince = t;
        const why = pressDue(c, t);
        if (why) {
          try { await pressButton(c, why); }
          catch (e) { if (!active) break; state.lastPress = now(); state.lastFailed = true; state.lastPressInfo = `failed: ${e.message}`; log("warn", `XP farm: couldn't press the button: ${e.message}`); set("paused", `couldn't press the button: ${e.message}; trying again in ${c.pressEverySeconds}s`, "alert"); }
          continue;
        }
        const st = shared().combat?.stats?.(id);
        const k = killable(c);
        state.armadillos = armadillos(c);
        set("farming", `at ${fmt(c.spot)}, ${n ? `${n} silverfish to kill${k ? "" : " (none in reach)"}` : nextPress(c, t)}${state.armadillos ? `, ${state.armadillos} armadillos` : ", NO armadillos in sight"}${state.emptyPresses >= c.noSpawnPresses ? `; no silverfish after the last ${state.emptyPresses} presses` : ""}${state.lastFailed ? `; last press failed: ${state.lastPressInfo.replace(/^failed: /, "")}` : ""}${st?.fighting ? ", fighting" : ""}${shared().combat?.setOverride ? "" : " (the Combat plugin is off: nothing gets killed)"}`,
          state.status !== "farming" ? "info" : undefined);
        await rest(250);
      } catch (e) {
        if (!active) break;
        set("retrying", e.message, "alert");
        await rest(5000);
      }
    }
  }

  const onDeath = () => { aura(false); checked.sword = 0; checked.armor = 0; };   // it may have lost its sword and armor: look at once
  function start() { if (active) return; active = true; bot.on("death", onDeath); loop(); }
  function stop() {
    active = false;
    for (const done of [...naps]) done();
    bot.removeListener("death", onDeath);
    auraRelease();
    try { bot.pathfinder?.setGoal(null); } catch {}
    if (state.status !== "done") set("stopped");
    settle({ ok: false, message: "XP farm stopped (or the bot left)" });
  }
  function requestTrip(reason = "you asked it to") {
    const p = new Promise(res => waiters.push(res));
    tripWanted = reason;
    for (const done of [...rests]) done();
    return p;
  }
  function trashNow() { trashWanted = true; for (const done of [...rests]) done(); }
  function pressNow() { pressWanted = true; for (const done of [...rests]) done(); }
  const view = () => ({ ...state, xp: bot.experience ? { level: bot.experience.level, points: bot.experience.points, gained: state.startLevel == null ? 0 : bot.experience.level - state.startLevel } : null });
  return { start, stop, requestTrip, pressNow, trashNow, state, view, _pressDue: (c, t) => pressDue(c, t) };
}
module.exports = { createRunner, OWNER, TARGETS };
