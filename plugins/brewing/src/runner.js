// The auto brewing job on one bot. It works down the order list (a potion, its strength
// and bottle kind, how many). For each round (one load of up to 3 bottles per stand):
//   1. plans the brewing steps (recipes.js): water -> nether wart -> base ingredient ->
//      fermented spider eye -> redstone / glowstone -> gunpowder -> dragon's breath,
//   2. takes what it lacks out of the storage network itself (it opens the storage chests and
//      reports their contents, like crafting and the librarian), and asks the crafting plugin
//      (glass bottles, blaze powder, fermented spider eyes ...), the smelting plugin or the
//      controller for what storage doesn't have; it brews what it can meanwhile,
//   3. fills glass bottles at the water,
//   4. loads every stand (blaze powder fuel, bottles, first ingredient), then adds each next
//      ingredient once the stand has finished (checking every bottle changed as it should),
//   5. takes the finished potions out and puts them into the chest the owner picked or storage.
// Only plain vanilla items are used (core rc.41 plain rule; potions: plain potion_contents).
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const R = require("./recipes");
const P = require("./potion");
const Stand = require("./stand");
const inv = () => lib("trade").inventory;
const tradeChests = () => lib("trade").chests;
const fmt = p => `${p.x}, ${p.y}, ${p.z}`;
const cancelled = () => Object.assign(new Error("Stopped"), { name: "CancelledError" });
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const OPEN = new Set(["queued", "running", "waiting", "active", "in_progress", "pending"]);
const BREWING_ITEMS = new Set([...R.INGREDIENTS, R.FUEL, "glass_bottle"]);
const WATER = Object.freeze({ item: "potion", potion: "water" });

function createRunner({ bot, id, store, goals, walk, notify = () => {}, log = () => {}, online = () => true,
  shared = () => globalThis.TorikBotShared || {}, napScale = 1, brewMs = 20000, now = Date.now, onIdle = () => {}, onBusy = async () => {} }) {
  let active = false, alive = false, wake = null, props = null, tidy = false;
  const state = { status: "starting", detail: "", order: null, round: null, made: 0, brewed: 0, since: now(), problems: [] };
  let lastNote = "";
  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}: ${detail}`;
    if (kind && note !== lastNote) { lastNote = note; notify(`Auto brewing: ${detail || status}`, kind); }
    if (kind === "alert") log("warn", `Auto brewing: ${detail}`);
    else if (kind) log("info", `Auto brewing: ${detail}`);
  }
  const say = (text, kind) => set(state.status, text, kind);
  function problem(text) { if (!state.problems.includes(text)) state.problems.push(text); say(text, "alert"); }
  const check = () => {
    if (!active) throw cancelled();
    if (!online() || !bot.entity) throw new Error("the bot left the game");
    if (shared().combat?.isEscaping?.(id)) throw new Error("Combat & safety is escaping from a player");
  };
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); if (wake === done) wake = null; res(); } wake = done; });
  const learned = () => store.potionIds();
  const cfg = () => store.config();

  // ---- What it carries ----
  const carried = item => bot.inventory.items().filter(P.plainOf(item)).reduce((n, i) => n + i.count, 0);
  const isState = st => it => { const r = P.read(it, learned()); return !!r && r.item === st.item && r.potion === st.potion; };
  const countState = st => bot.inventory.items().filter(isState(st)).length;
  const freeSlots = () => inv().emptyInventorySlots(bot);
  const storageStock = item => { try { return shared().storage?.stock?.(item) || 0; } catch { return 0; } };
  const safeHold = () => inv().holdSafeItem(bot, { alsoOk: i => BREWING_ITEMS.has(i.name) || P.isBottle(i) });

  // ---- Storage ----
  async function fetch(item, n) {
    const api = shared().storage;
    let got = 0;
    // A few tries: the server sometimes ignores the clicks of a whole visit.
    for (let t = 0; t < 3 && got < n; t++) {
      if (!api?.reportContents || storageStock(item) <= 0) break;
      const r = await tradeChests().takeFromNetwork(bot, { api, item, need: n - got, goals, walk, say, check, by: "brewing", keepFree: cfg().keepFree, alsoHold: i => BREWING_ITEMS.has(i.name) });
      for (const p of r.problems) problem(p);
      got += r.got;
      if (!r.got && r.problems.length) break;
    }
    return got;
  }

  // ---- Part-made potions (carried or in storage) ----
  function partWay(order, pl, useStorage) {
    const groups = new Map();
    const add = (it, where, chest) => {
      const st = P.read(it, learned()); if (!st || st.potion === "water") return;
      const steps = R.stepsFrom(order, st, pl); if (!steps) return;
      const k = `${st.item}:${st.potion}`;
      const g = groups.get(k) || { state: st, steps, carried: 0, stored: 0, chests: new Map() };
      if (where === "carried") g.carried += it.count || 1; else { g.stored += it.count || 1; g.chests.set(chest.id, chest); }
      groups.set(k, g);
    };
    for (const it of bot.inventory.items()) if (P.isBottle(it)) add(it, "carried");
    if (useStorage && shared().storage?.reportContents) for (const r of store.storagePotions()) add(r.item, "stored", r.chest);
    return [...groups.values()].sort((a, b) => a.steps.length - b.steps.length);
  }
  // Take n potions of a group's kind out of the storage chests that hold them.
  async function takePotions(g, n) {
    const api = shared().storage;
    if (!api?.reportContents || n <= 0 || !g.chests.size) return 0;
    let quota = n;
    const pick = it => { if (quota <= 0 || !isState(g.state)(it)) return false; quota--; return true; };
    const r = await tradeChests().takeFromNetwork(bot, { api, item: g.state.item, need: n, pick, chests: [...g.chests.values()], goals, walk, say, check, by: "brewing", keepFree: cfg().keepFree, alsoHold: i => BREWING_ITEMS.has(i.name) || P.isBottle(i) });
    for (const p of r.problems) problem(p);
    return r.got;
  }

  // ---- Asking other plugins ----
  function askStatus(a) {
    const s = shared();
    try {
      if (a.kind === "craft") return s.crafting?.orderStatus?.(a.id) || null;
      if (a.kind === "smelt") { const o = s.smelting?.orderStatus?.(a.id); return o && { ...o, made: o.collected, count: o.amount }; }
      if (a.kind === "controller") return { status: now() - a.at < 30 * 60000 ? "queued" : "done" };
    } catch {}
    return null;
  }
  const isOpen = st => !!st && OPEN.has(String(st.status));
  // Ask for `count` more of `item` for this order. Returns a short text for the order line.
  function ask(order, item, count) {
    const c = cfg(), s = shared(), asks = { ...(order.asks || {}) };
    const prev = asks[item], st = prev && askStatus(prev);
    if (prev && isOpen(st)) return describeAsk(item, prev, st);
    if (prev && st?.status === "failed" && now() - prev.at < 10 * 60000) return `${R.itemLabel(item)}: the last request failed${st.message ? ` (${st.message})` : ""}; asking again after 10 min`;
    const save = a => { asks[item] = a; order.asks = asks; store.updateOrder(order.id, { asks }); return describeAsk(item, a, askStatus(a)); };
    const ref = `brewing:${order.id}`;
    if (c.askCrafting && s.crafting?.request) {
      try {
        const r = s.crafting.request(item, count, { requester: "brewing" });
        // Glass for the bottles: the controller makes crafting ask smelting; without it, ask smelting here.
        if (item === "glass_bottle" && c.askSmelting && !s.controller?.supply && s.smelting?.order && storageStock("glass") < count) {
          try { const g = s.smelting.order("glass", Math.ceil(count / 3) * 3 - storageStock("glass"), { ref }); asks.glass = { kind: "smelt", id: g.id, at: now(), count }; }
          catch (e) { problem(`couldn't ask smelting for glass: ${e.message}`); }
        }
        log("info", `Auto brewing: asked crafting for ${count} ${item} (order #${r.id})`);
        return save({ kind: "craft", id: r.id, at: now(), count });
      } catch (e) { if (!/no crafting recipe/i.test(e.message)) { problem(`couldn't ask crafting for ${R.itemLabel(item)}: ${e.message}`); return `${R.itemLabel(item)}: crafting refused (${e.message})`; } }
    }
    if (c.askSmelting && s.smelting?.order && s.smelting.inputFor?.(item)) {
      try { const r = s.smelting.order(item, count, { ref }); log("info", `Auto brewing: asked smelting for ${count} ${item}`); return save({ kind: "smelt", id: r.id, at: now(), count }); }
      catch (e) { problem(`couldn't ask smelting for ${R.itemLabel(item)}: ${e.message}`); }
    }
    if (s.controller?.supply) {
      try {
        const r = s.controller.supply({ from: "brewing", ref, items: [[item, count]], fresh: true });
        if (r?.requests?.length) return save({ kind: "controller", at: now(), count });
        if (r?.refused?.length) return `${R.itemLabel(item)}: ${r.refused[0].reason}`;
      } catch (e) { problem(`the controller couldn't take a request for ${R.itemLabel(item)}: ${e.message}`); }
    }
    return `${R.itemLabel(item)}: nothing can make it here; put some into ${shared().storage?.basic ? "a chest it takes from" : "storage"}`;
  }
  function describeAsk(item, a, st) {
    const who = { craft: `crafting order #${a.id}`, smelt: `smelting order #${a.id}`, controller: "a controller request" }[a.kind];
    if (!st) return `${R.itemLabel(item)}: asked ${who}`;
    if (st.status === "done") return `${R.itemLabel(item)}: ${who} is done, waiting for ${shared().storage?.basic ? "it to reach a chest the bot takes from" : "the storage bot to sort it"}`;
    return `${R.itemLabel(item)}: waiting for ${who}${st.count ? ` (${st.made || 0}/${st.count}, ${st.status})` : ` (${st.status})`}`;
  }

  // ---- Stands ----
  // Look for brewing stands around the water and the bot (when allowed), and take stands that
  // are gone (broken, a different block) off the list.
  function lookForStands() {
    const c = cfg();
    for (const p of c.stands) { const b = bot.blockAt(new Vec3(p.x, p.y, p.z)); if (b && !Stand.isStand(b)) { store.dropStand(p); problem(`the brewing stand at ${fmt(p)} is gone (found ${b.name}); taken off the list`); } }
    if (!c.findStands) return;
    const me = bot.entity?.position;
    const added = store.addStands(Stand.findStands(bot, [c.water, me && { x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) }], c.findRadius));
    if (added.length) say(`found ${plural(added.length, "brewing stand")} nearby: ${added.map(fmt).join("; ")}`, "info");
  }
  async function openStand(p) {
    const open = lib("open");
    if (!open.canOpen?.("brewing_stand")) throw new Error("this plugin needs TorikBot core rc.48 or newer to open brewing stands");
    const pos = new Vec3(p.x, p.y, p.z);
    const b = bot.blockAt(pos);
    if (b && !Stand.isStand(b)) throw new Error(`there's no brewing stand at ${fmt(p)} (found ${b.name})`);
    await safeHold();
    return open.openChest(bot, pos, { goals, walk, say, label: `brewing stand at ${fmt(p)}` });
  }
  async function withStand(p, fn) {
    const w = await openStand(p);
    try { return await fn(Stand.create(bot, w, { check, log, learned, props }), w); }
    finally { inv().closeWin(bot, w); await lib.pace(bot, "window", 250); }
  }
  // First bottle in the stand: { name, raw } (to see that a brew changed it).
  const firstBottle = w => { for (const s of Stand.BOTTLES) if (w.slots[s]) return { name: w.slots[s].name, raw: P.rawId(w.slots[s]) }; return null; };
  // Check every bottle turned into `to`; learn the potion id the server uses for it.
  function verify(st, s, w, to) {
    const list = s.bottles().filter(Boolean);
    if (!list.length) throw new Error("it is empty (someone took the bottles?)");
    const now2 = firstBottle(w);
    if (st.prev && now2.name === st.prev.name && now2.raw === st.prev.raw)
      throw new Error(`it didn't brew: the bottles are still ${R.label({ item: st.prev.name, potion: P.nameOf(st.prev.raw, learned()) })}`);
    const raws = [...new Set(list.map(b => P.rawId(w.slots[b.slot])))];
    const items = list.map(b => w.slots[b.slot]);
    // The bottles changed and are all alike, but carry a server-given name (Infestation came
    // back as a renamed "potion #1"): remember that signature as this potion and carry on.
    if (list.every(b => b.name === to.item) && items.every(it => !P.plainPotion(it) && P.onlyNamed(it)) && new Set(items.map(P.signature)).size === 1) {
      store.learnId(P.sigKey(to.item, to.potion), P.signature(items[0]));
      log("info", `Auto brewing: the server names ${R.label(to)} itself (${P.describe(items[0])}); learned it`);
      return;
    }
    if (list.some(b => b.name !== to.item || !b.plain) || raws.length !== 1) throw new Error(`it made something else than ${R.label(to)}: ${list.map(b => P.describe(w.slots[b.slot])).join("; ")}`);
    if (typeof raws[0] === "number" && P.nameOf(raws[0], learned()) !== to.potion) { store.learnId(to.potion, raws[0]); log("info", `Auto brewing: learned that the server numbers ${to.potion} as ${raws[0]}`); }
  }

  // Brew one round: up to 3 potions in each stand. Each stand goes through every step on its
  // own clock: the bot visits whichever stand is ready next (a new stand at once, a brewing one
  // when its 20 s are up), checks the bottles changed, and adds the next ingredient.
  // Returns how many finished potions it took out.
  // loads: [{ state, steps, n }] one per stand (fresh water bottles, or part-made potions with
  // only their remaining steps).
  async function brewRound(order, pl, loads) {
    const stands = loads.map((l, i) => ({ pos: cfg().stands[i], n: l.n, from: l.state, steps: l.steps, step: 0, readyAt: 0, prev: null, done: false, ok: true, stuck: 0 }));
    let got = 0;
    for (let guard = 0; guard < 400; guard++) {
      const todo = stands.filter(st => st.ok && !st.done);
      if (!todo.length) break;
      check();
      const st = todo.sort((a, b) => a.readyAt - b.readyAt)[0];
      const wait = st.readyAt - now();
      if (wait > 0) { set("brewing", `brewing ${state.round?.label || ""}: next stand ready in ${Math.ceil(wait / 1000)} s`); await nap(wait); }
      try {
        await withStand(st.pos, async (s, w) => {
          if (st.step > 0 && s.ingredient()) {
            // Not finished yet (a lagging server brews slower than 20 s). The brew time
            // arrives AFTER the window's items, so wait for it before judging (the owner, 1.1.1:
            // it gave up on a stand that was still brewing, before the gunpowder step).
            for (let t = 0; t < 8 && props?.of(w)[0] == null; t++) await lib.pace(bot, "verify", 250);
            const left = props?.of(w)[0];
            if (left > 0) { st.stuck = 0; st.readyAt = now() + Math.min(left * 50, brewMs) + 1000; return; }
            // No brew time: look a few more times before calling it stuck (out of fuel, or recipes differ).
            if (++st.stuck >= 4) throw new Error(`it isn't brewing and the ${R.itemLabel(s.ingredient().name)} is still in it (out of fuel, or the server's recipes differ)`);
            st.readyAt = now() + 5000;
            return;
          }
          st.stuck = 0;
          if (st.step > 0) verify(st, s, w, st.steps[st.step - 1].to);
          if (st.step === st.steps.length) {
            await s.collect(); await s.sync();
            const took = st.n - s.filled();
            got += took; st.done = true;
            if (s.filled()) problem(`brewing stand at ${fmt(st.pos)}: ${s.filled()} potions stayed in it (inventory full?)`);
            return;
          }
          if (st.step === 0) {
            // Whatever an earlier run left in the stand comes out first (it is put away later).
            if (s.filled()) await s.collect();
            await s.takeIngredient();
            if (s.filled()) throw new Error("couldn't empty its bottle slots");
            const loaded = await s.loadBottles(isState(st.from), st.n);
            if (!loaded) throw new Error(`no ${R.label(st.from)} went into it`);
            st.n = loaded;
          }
          if (!(await s.ensureFuel())) throw new Error("it has no fuel and the bot has no blaze powder");
          st.prev = firstBottle(w);
          const step = st.steps[st.step];
          if (!(await s.putIngredient(step.ingredient))) throw new Error(`the ${R.itemLabel(step.ingredient)} didn't go in (the bot has ${carried(step.ingredient)})`);
          // A stand starts at once when the ingredient fits the bottles and it has fuel.
          let started = false;
          for (let t = 0; t < 6 && !started; t++) { await lib.pace(bot, "verify", 300); started = s.brewing() || !s.ingredient(); }
          if (!started) { await s.takeIngredient(); throw new Error(`it won't brew ${R.label(step.from)} with ${R.itemLabel(step.ingredient)} (no fuel, or the server's recipes differ)`); }
          st.readyAt = now() + brewMs; st.step++;
          say(`stand at ${fmt(st.pos)}: ${R.itemLabel(step.ingredient)} in (step ${st.step} of ${st.steps.length}, ${plural(st.n, "bottle")})`);
        });
      } catch (e) {
        if (e?.name === "CancelledError" || !online() || !bot.entity) throw e;
        st.ok = false;
        problem(`brewing stand at ${fmt(st.pos)}: ${e.message}`);
      }
    }
    if (!got && !stands.some(st => st.done)) throw new Error("no brewing stand could brew this round");
    state.brewed += got;
    return got;
  }

  // After a break: let brews that are still going finish, then take every bottle and
  // ingredient out of the stands. The next round finishes those potions (they are part-made
  // potions it carries) with only the steps they still need.
  async function sweepStands() {
    let pending = cfg().stands.map(pos => ({ pos, readyAt: 0 }));
    for (let pass = 0; pass < 6 && pending.length; pass++) {
      const next = [];
      for (const st of pending.sort((a, b) => a.readyAt - b.readyAt)) {
        check();
        const wait = st.readyAt - now(); if (wait > 0) await nap(wait);
        try {
          await withStand(st.pos, async (s, w) => {
            if (!s.filled() && !s.ingredient()) return;
            if (s.ingredient() && s.filled()) {
              for (let t = 0; t < 8 && props?.of(w)[0] == null; t++) await lib.pace(bot, "verify", 250);
              const left = props?.of(w)[0];
              if (left > 0) { next.push({ pos: st.pos, readyAt: now() + Math.min(left * 50, brewMs) + 1000 }); return; }
            }
            const n = s.filled();
            await s.collect(); await s.takeIngredient();
            if (n) say(`took ${plural(n, "potion")} out of the stand at ${fmt(st.pos)} to finish them`, "info");
          });
        } catch (e) { if (e?.name === "CancelledError" || !online() || !bot.entity) throw e; problem(`couldn't empty the stand at ${fmt(st.pos)}: ${e.message}`); }
      }
      pending = next;
    }
  }

  // ---- Output ----
  const playerHas = (w, pick) => { for (let s = w.inventoryStart; s < w.inventoryEnd; s++) if (w.slots[s] && pick(w.slots[s])) return true; return false; };
  async function deliver(target, order = null) {
    const c = { ...cfg() }, pick = isState(target), n = countState(target);
    if (!n) return 0;
    if (order?.chest) { c.output = "chest"; c.outputChest = order.chest; }
    if (c.output === "chest") {
      say(`putting ${n} ${R.label(target)} into the output chest at ${fmt(c.outputChest)}`);
      let stored = 0;
      // Up to three visits: the server sometimes ignores a whole round of shift-clicks.
      for (let t = 0; t < 3 && countState(target); t++) {
        const r = await tradeChests().useChest(bot, c.outputChest, { goals, walk, say, label: `output chest at ${fmt(c.outputChest)}`, alsoHold: i => BREWING_ITEMS.has(i.name) || P.isBottle(i) }, async w => {
          let moved = 0;
          for (let k = 0; k < 3 && playerHas(w, pick); k++) { const m = await inv().putIntoChest(bot, w, pick, { check }); moved += m; if (!m) break; }
          return moved;
        });
        stored += r.value || 0;
        if (!r.value) break;
      }
      if (!stored) throw new Error(`the output chest at ${fmt(c.outputChest)} didn't take the potions (full?)`);
      return stored;
    }
    const dump = tradeChests().dumpChestName(store.db);
    say(`putting ${n} ${R.label(target)} into ${shared().storage?.basic ? "your chest" : `"${dump}" (the storage bot sorts them)`}`);
    let stored = 0, r = null;
    for (let t = 0; t < 3 && countState(target); t++) {
      r = await tradeChests().depositNamed(bot, { goals, walk, say, check, name: dump, known: tradeChests().namedSpots(store.db, dump), pick, probeRadius: 24, probeMax: 32, alsoHold: i => BREWING_ITEMS.has(i.name) || P.isBottle(i) });
      stored += r.stored;
      if (!r.stored) break;
    }
    if (!stored) throw new Error(`the potions didn't go into "${dump}"${r?.problems.length ? `: ${r.problems.slice(0, 2).join("; ")}` : " (full?)"}`);
    return stored;
  }
  // Leftover ingredients, bottles and stray potions go into the dumpchest (storage).
  async function putAway(why = "putting leftover brewing items") {
    const pick = i => BREWING_ITEMS.has(i.name) || P.isBottle(i);
    if (!bot.inventory.items().some(pick)) return;
    const dump = tradeChests().dumpChestName(store.db);
    say(`${why} into "${dump}"`);
    const r = await tradeChests().depositNamed(bot, { goals, walk, say, check, name: dump, known: tradeChests().namedSpots(store.db, dump), pick, probeRadius: 24, probeMax: 32, alsoHold: pick });
    if (r.left) problem(`${r.left} brewing items stay in the inventory (${r.problems[0] || `"${dump}" is full?`})`);
  }

  // Combat's Kill Aura stays off while it works at the stands and chests.
  let calmed = false;
  function calm(on) {
    const c = shared().combat;
    if (!c?.setOverride) return;
    if (on && !calmed) { c.setOverride(id, "brewing", { killAura: false, auraDefend: false }); calmed = true; }
    else if (!on && calmed) { c.clearOverride?.(id, "brewing"); calmed = false; }
  }

  // ---- One order ----
  async function runOrder(order) {
    state.order = order.id; state.problems = [];
    calm(true); tidy = true;
    // Picking up after the bot left (or a restart mid-order): what's in the stands first.
    const resuming = order.resumed || order.status === "running";
    store.updateOrder(order.id, { status: "running", retryAt: null, resumed: false, message: resuming ? "carrying on where it left off" : "starting" });
    if (resuming) await sweepStands();
    let made = order.made || 0;
    for (let round = 1; made < order.count; round++) {
      check();
      if (round > 500) throw new Error("too many rounds");
      // An order earlier on the list came due again: go back to it first.
      const first = store.nextOrder(now());
      if (first && first.id !== order.id) { store.updateOrder(order.id, { status: "queued", message: `paused for order #${first.id}` }); return "paused"; }
      lookForStands();
      const c = cfg();
      if (!c.stands.length) throw new Error(`no brewing stands: none set and none found within ${c.findRadius} blocks of the water or the bot`);
      // Without the storage plugin: look into the picked chests nobody opened lately (core's Your chests).
      await shared().storage?.refresh?.(bot, { goals, walk, say, check });
      const pl = R.plan(order, item => carried(item) + storageStock(item));
      // Finished potions it already carries (a delivery the server half ignored) count first.
      if (countState(pl.target)) {
        const out = await deliver(pl.target, order);
        made = Math.min(order.count, made + out); state.made += out;
        store.updateOrder(order.id, { made, message: `${made}/${order.count} done` });
        if (made >= order.count) break;
      }
      const left = order.count - made;
      const water = WATER;
      // Potions part-way to this order (carried, or in storage when reusePotions is on):
      // [{ state, steps, carried, stored, chests }], closest to done first.
      const groups = partWay(order, pl, c.reusePotions);
      // Finished ones in storage: take them, the top of the next round delivers them.
      const done = groups.find(g => !g.steps.length);
      // Only when they go into a chest: into storage they'd just go back where they came from.
      if (done?.stored && c.reusePotions && (order.chest || c.output === "chest")) {
        const got = await takePotions(done, Math.min(left, Math.max(1, freeSlots() - c.keepFree)));
        if (got) { say(`took ${plural(got, "finished potion")} (${R.label(pl.target)}) from storage`, "info"); continue; }
      }
      // Room: every potion takes a slot (they don't stack), each kind of ingredient one more.
      const kinds = new Set([...pl.steps.map(s => s.ingredient), "glass_bottle", R.FUEL]);
      const newKinds = [...kinds].filter(k => !carried(k)).length;
      const carriedPotions = countState(water) + groups.reduce((n, g) => n + (g.steps.length ? g.carried : 0), 0);
      const room = freeSlots() + carriedPotions - c.keepFree - newKinds;
      let cap = Math.min(left, c.stands.length * 3, room);
      if (cap < 1) throw new Error(`no room in the inventory for bottles (${freeSlots()} free slots): make room in the bot's inventory`);
      // One load per stand (3 bottles of one kind): part-way potions first, then fresh water bottles.
      let loads = [];
      for (const g of groups.filter(g => g.steps.length)) {
        let avail = g.carried + (c.reusePotions ? g.stored : 0);
        while (cap > 0 && avail > 0 && loads.length < c.stands.length) { const n = Math.min(3, avail, cap); loads.push({ state: g.state, steps: g.steps, n, group: g }); avail -= n; cap -= n; }
      }
      while (cap > 0 && loads.length < c.stands.length) { const n = Math.min(3, cap); loads.push({ state: water, steps: pl.steps, n }); cap -= n; }
      // Fetch: part-way potions, ingredients for every load's steps, glass bottles, fuel.
      for (const g of new Set(loads.filter(l => l.group).map(l => l.group))) {
        const want = loads.filter(l => l.group === g).reduce((n, l) => n + l.n, 0) - countState(g.state);
        if (want > 0) await takePotions(g, want);
      }
      const need = {};
      for (const l of loads) for (const st of l.steps) need[st.ingredient] = (need[st.ingredient] || 0) + 1;
      need.glass_bottle = Math.max(0, loads.filter(l => l.state === water).reduce((n, l) => n + l.n, 0) - countState(water));
      need[R.FUEL] = (need[R.FUEL] || 0) + loads.length;     // at most one blaze powder per stand (most still have fuel)
      set("fetching", `round ${round}: getting ingredients for ${plural(loads.reduce((n, l) => n + l.n, 0), "potion")} (${pl.steps.map(s => R.itemLabel(s.ingredient)).join(" → ")})`);
      for (const [item, n] of Object.entries(need)) { const short = n - carried(item); if (short > 0) await fetch(item, short); }
      // Keep the loads it can do with what it carries; ask for the rest and brew this much meanwhile.
      const budget = {}; for (const k of Object.keys(need)) budget[k] = carried(k);
      let bottlesLeft = carried("glass_bottle") + countState(water);
      const potLeft = new Map();
      loads = loads.filter(l => {
        const pool = l.state === water ? bottlesLeft : (potLeft.has(l.group) ? potLeft.get(l.group) : countState(l.state));
        const n = Math.min(l.n, pool);
        const ings = {}; for (const st of l.steps) ings[st.ingredient] = (ings[st.ingredient] || 0) + 1;
        if (n < 1 || Object.entries(ings).some(([k, q]) => (budget[k] || 0) < q)) return false;
        for (const [k, q] of Object.entries(ings)) budget[k] -= q;
        if (l.state === water) bottlesLeft -= n; else potLeft.set(l.group, pool - n);
        l.n = n; return true;
      });
      const per = {}; for (const st of pl.steps) per[st.ingredient] = (per[st.ingredient] || 0) + 1;
      const asked = [];
      for (const item of Object.keys(need)) {
        if (item === R.FUEL && !per[R.FUEL]) continue;
        const short = (item === "glass_bottle" ? Math.max(0, left - countState(water)) : (per[item] || 0) * Math.ceil(left / 3)) - carried(item);
        if (short > 0 && storageStock(item) < short) asked.push(ask(order, item, short));
      }
      if (!carried(R.FUEL) && !storageStock(R.FUEL) && !per[R.FUEL]) asked.push(ask(order, R.FUEL, Math.max(1, Math.ceil(left / 60))));
      if (!loads.length) {
        const mins = c.shortCheckMinutes;
        const text = `short of ingredients: ${asked.join("; ") || "nothing to brew with"}`;
        store.updateOrder(order.id, { status: "waiting", retryAt: now() + mins * 60000, message: `${text}; looking again in ${mins} min` });
        set("waiting", `${R.label(pl.target)}: ${text}`, "info");
        return "waiting";
      }
      let potions = loads.reduce((n, l) => n + l.n, 0);
      const reused = loads.filter(l => l.state !== water).reduce((n, l) => n + l.n, 0);
      state.round = { n: round, potions, label: `${plural(potions, "potion")} of ${R.label(pl.target)}${reused ? ` (${reused} from part-made potions)` : ""}` };
      store.updateOrder(order.id, { message: `round ${round}: brewing ${potions}${reused ? ` (${reused} upgraded from storage)` : ""} (${made}/${order.count} done)${asked.length ? `; ${asked.join("; ")}` : ""}` });
      // Water.
      const toFill = loads.filter(l => l.state === water).reduce((n, l) => n + l.n, 0) - countState(water);
      if (toFill > 0) {
        set("water", `filling ${plural(toFill, "bottle")} with water at ${fmt(c.water)}`);
        await safeHold();
        await Stand.fillBottles(bot, c.water, toFill, { goals, walk, say, check, learned, onLearn: (n, raw) => store.learnId(n, raw) });
        let have = countState(water);
        for (const l of loads.filter(l => l.state === water)) { l.n = Math.min(l.n, have); have -= l.n; }
        loads = loads.filter(l => l.n > 0);
        if (!loads.length) throw new Error("couldn't fill any water bottles");
      }
      set("brewing", `round ${round}: brewing ${state.round.label}`);
      await brewRound(order, pl, loads);
      const out = await deliver(pl.target, order);
      made = Math.min(order.count, made + out);
      state.made += out;
      store.updateOrder(order.id, { made, message: `${made}/${order.count} done` });
      log("info", `Auto brewing: round ${round} gave ${out} ${R.label(pl.target)} (${made}/${order.count})`);
      if (!out) throw new Error("the round made no potions");
    }
    store.updateOrder(order.id, { status: "done", made, message: `done: ${made} ${R.label(R.plan(order).target)}` });
    set("working", `order #${order.id} done: ${made} ${R.label(R.plan(order).target)}`, "info");
    return "done";
  }

  // ---- Keep rules: keep a chest stocked ----
  // Open the rule's chest, count its potions and empty slots, and order what's missing.
  async function checkRule(rule) {
    const target = R.plan(rule).target, label = R.label(target);
    const open = store.orders().find(o => o.rule === rule.id && ["queued", "running", "waiting"].includes(o.status));
    if (open) { store.updateRule(rule.id, { lastCheck: now(), note: `order #${open.id} still running` }); return; }
    set("checking", `checking the chest at ${fmt(rule.chest)} for ${label}`);
    let seen = null;
    try {
      const r = await tradeChests().useChest(bot, rule.chest, { goals, walk, say, label: `chest at ${fmt(rule.chest)}`, alsoHold: i => BREWING_ITEMS.has(i.name) || P.isBottle(i) }, w => {
        let have = 0, empty = 0;
        for (let s = 0; s < w.inventoryStart; s++) { const it = w.slots[s]; if (!it) empty++; else if (isState(target)(it)) have++; }
        return { have, empty };
      });
      seen = r.value;
    } catch (e) {
      if (e?.name === "CancelledError") throw e;
      store.updateRule(rule.id, { lastCheck: now(), note: `couldn't look in the chest: ${e.message}` });
      problem(`keep rule #${rule.id}: couldn't look in the chest at ${fmt(rule.chest)}: ${e.message}`);
      return;
    }
    // Potions don't stack: "full" = every empty slot gets one.
    const goal = rule.full ? seen.have + seen.empty : Math.min(rule.keep, seen.have + seen.empty);
    const short = goal - seen.have;
    let note = `${seen.have} in the chest${rule.full ? `, ${seen.empty} empty slots` : ` of ${rule.keep}`}`;
    if (short > 0) {
      // A failed order for this rule is reused rather than piling up.
      const old = store.orders().find(o => o.rule === rule.id && o.status === "failed");
      const o = old ? store.updateOrder(old.id, { count: short, made: 0, status: "queued", retryAt: null, message: "queued again by its keep rule", chest: rule.chest })
        : store.addOrder({ potion: rule.potion, variant: rule.variant, form: rule.form, count: short, chest: rule.chest, rule: rule.id });
      note += `; ordered ${short} (order #${o.id})`;
      say(`keep rule: the chest at ${fmt(rule.chest)} has ${seen.have} ${label}; brewing ${short} more`, "info");
    }
    store.updateRule(rule.id, { lastCheck: now(), lastSeen: { ...seen, at: now() }, note });
  }
  async function checkRules() {
    for (const rule of store.dueRules(now())) {
      check();
      try { await checkRule(rule); }
      catch (e) { if (e?.name === "CancelledError") throw e; store.updateRule(rule.id, { lastCheck: now(), note: e.message }); problem(`keep rule #${rule.id}: ${e.message}`); }
    }
  }

  async function loop() {
    props = Stand.watchProps(bot);
    while (active) {
      // Not in the game yet (auto-login holds "online" until /login is done) or for a moment:
      // wait. The loop only ends on stop (the owner, 2026-12-16: it quit at login and never came
      // back, so keep rules were never checked and the bot just stood there).
      if (!online() || !bot.entity) { set("waiting", "waiting for the bot to be in the game"); await nap(5000); continue; }
      try {
        check();
        // 1.3.3: hold the controller lease while checking keep-rule chests too. The check walked
        // off and opened a chest every ~10 min while the crafting job on the same bot had its
        // crafting table open ("the window closed"; a 774 diamond-block order died at 760).
        if (store.dueRules(now()).length) { calm(true); await onBusy(); await checkRules(); }
        const o = store.nextOrder(now());
        if (!o) {
          if (tidy) { tidy = false; await putAway().catch(e => { if (e?.name === "CancelledError") throw e; problem(`putting leftovers away: ${e.message}`); }); }
          calm(false); onIdle();
          const nd = Math.min(store.nextDue(), store.nextRuleAt());
          set("idle", Number.isFinite(nd) ? `no orders to run; next check in ${Math.max(1, Math.round((nd - now()) / 60000))} min` : "no orders");
          await nap(Number.isFinite(nd) ? Math.min(30000, Math.max(1000, nd - now())) : 10000);
          continue;
        }
        await onBusy();
        await runOrder(o);
      } catch (e) {
        const o = state.order != null ? store.orders().find(x => x.id === state.order) : null;
        // The bot left the game, Combat is escaping, or Stop was pressed: the order pauses and
        // carries on where it left off (the owner, 2026-12-14), finishing what's in the stands first.
        const away = e?.name === "CancelledError" || !active || !online() || !bot.entity || /escaping from a player/.test(e?.message || "");
        if (away) {
          if (o && o.status === "running") store.updateOrder(o.id, { status: "queued", resumed: true, message: `paused (${e?.name === "CancelledError" || !active ? "stopped" : e.message}); carries on where it left off` });
          if (e?.name === "CancelledError" || !active) break;
          if (!online() || !bot.entity) continue;
          set("paused", `order #${o?.id ?? "?"} paused: ${e.message}; carrying on in 30 s`, "info");
          await nap(30000);
          continue;
        }
        if (o && o.status === "running") store.updateOrder(o.id, { status: "failed", message: e.message });
        set("stopped", `order #${state.order ?? "?"} failed: ${e.message}`, "alert");
        store.setLast({ at: now(), error: e.message, order: state.order });
        if (!online() || !bot.entity) continue;
        await putAway("after the failed order, putting brewing items").catch(() => {});
        await nap(10000);
      }
    }
    props?.stop(); props = null;
    calm(false);
  }

  return {
    start() {
      if (active) return; active = true; alive = true; state.since = now();
      loop().catch(e => log("warn", `Auto brewing loop: ${e.message}`)).finally(() => { alive = false; });
    },
    alive: () => alive,
    stop() { active = false; if (wake) wake(); try { bot.pathfinder?.setGoal(null); } catch {} },
    poke() { if (wake) wake(); },
    view: () => ({ ...state, problems: state.problems.slice(-6) }),
    _test: { brewRound, deliver, ask, putAway }
  };
}

module.exports = { createRunner, BREWING_ITEMS };
