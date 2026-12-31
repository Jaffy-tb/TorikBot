// One trading run: fill up with the trade item at the supply chests, visit each villager
// of the chosen type and do the emerald trade until it's sold out or the bot runs out of
// the item (then refill and carry on), put the emeralds away, and return what's left of
// the trade item to the supply chests.
const { Vec3 } = require("vec3");
const inv = require("./inventory");
const chests = require("./chests");
const villagers = require("./villagers");
const openLib = require("./chest-open");
const { spareSlots, describe, isWood } = require("./leftovers");
const { pace } = require("./core-lib");
const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;

// opts: { bot, cfg, goals, walk(goal, label, ms), say(text, kind), check(), store, output = "emerald" }
const lastArmor = new Map();
// 1.4.18 (a bot, 2026-12-23): after a server-side drop the bot saw the hall's villagers only as
// 85 nameless fake players, run after run ("No fletcher villagers"); a fresh login fixed it.
const noVillagers = new Map();
async function runCycle(opts) {
  const { bot, cfg, goals, walk, say = () => {}, check = () => {}, store } = opts;
  const OUT = opts.output || "emerald", item = cfg.inputItem;
  if (!bot?.entity) throw new Error("The bot is not in the world");
  // No supply chests is fine when it can take the item from storage or have it crafted (the owner 2026-12-17: the stick trade pulls from the storage network only).
  if (!cfg.supplyChests.length && !inv.countInInventory(bot, item) && cfg.useStorage === false && (cfg.whenOut || "off") === "off") throw new Error("No supply chests set. Add the chests that hold the trade item on the Trading page, or tick \"take it from the storage network\".");
  const result = { started: Date.now(), emeralds: 0, trades: 0, villagers: 0, visited: 0, soldOut: 0, noTrade: 0, failed: 0, taken: 0, returned: 0, stored: 0, problems: [] };
  const problem = t => { if (!result.problems.includes(t)) result.problems.push(t); say(t, "alert"); };
  const hold = i => i.name === item;
  const base = { goals, walk, say, check, alsoHold: hold };

  // The owner (2026-12-14): hoppers refill the supply chests slowly, so a chest the bot emptied
  // isn't checked again for recheckMinutes. A chest counts as emptied when the bot still had
  // room after taking everything it had (both halves of a double chest).
  const key = p => `${p.x},${p.y},${p.z}`;
  const halvesOf = p => { try { const h = openLib.halves(bot, new Vec3(p.x, p.y, p.z)); return h.length ? h.map(b => b.position) : [p]; } catch { return [p]; } };
  // The owner (2026-12-14, "fill its inventory up more before going to trade"): when the chests
  // it may check don't fill the bot to fillPercent, it also checks the ones on the cooldown
  // (longest ago first): the hoppers may have put more in since.
  const slotsOf = pred => { let n = 0; for (let s = 9; s <= 44; s++) { const it = bot.inventory?.slots?.[s]; if (it && pred(it)) n++; } return n; };
  const filled = () => { const mine = slotsOf(i => i.name === item), room = mine + inv.emptyInventorySlots(bot) - cfg.freeSlots; return room <= 0 ? 1 : mine / room; };
  const enough = () => inv.emptyInventorySlots(bot) <= cfg.freeSlots || filled() * 100 >= (cfg.fillPercent ?? 95);
  async function refill() {
    if (!cfg.supplyChests.length) {   // storage network (and crafting) only
      let got = 0;
      await moreSupply(n => { got += n; });
      result.taken += got;
      say(`took ${got} ${item} from storage; carrying ${inv.countInInventory(bot, item)}`, got ? "info" : "alert");
      return got;
    }
    const drained = store.drained?.() || {}, waitMs = (cfg.recheckMinutes ?? 10) * 60000, now = Date.now();
    const fresh = p => !(waitMs > 0 && now - (drained[key(p)] || 0) < waitMs);
    const list = chests.targets(bot, cfg.supplyChests, 100000), open = list.filter(fresh), cooled = list.filter(p => !fresh(p)).sort((a, b) => (drained[key(a)] || 0) - (drained[key(b)] || 0));
    let taken = 0; const empty = [], done = new Set();
    const visit = async p => {
      check();
      if (done.has(key(p))) return;
      const r = await chests.takeFromSupply(bot, { ...base, chests: [p], item, keepFree: cfg.freeSlots });
      r.problems.forEach(problem);
      taken += r.taken;
      const halves = halvesOf(p);
      halves.forEach(h => done.add(key(h)));
      // Still room afterwards: this chest ran out.
      if (!r.problems.length && inv.emptyInventorySlots(bot) > cfg.freeSlots) { for (const h of halves) store.markDrained?.(key(h)); if (!r.taken) empty.push(chests.fmt(p)); }
    };
    if (open.length) {
      say(`getting ${item} from ${open.length} supply chest${open.length > 1 ? "s" : ""}${cooled.length ? ` (${cooled.length} emptied in the last ${cfg.recheckMinutes} minutes are checked only if these don't fill it)` : ""}`, "info");
      for (const p of open) { if (inv.emptyInventorySlots(bot) <= cfg.freeSlots) break; await visit(p); }
    }
    if (!enough() && cfg.autoFindSupply !== false) await discover(list, n => { taken += n; });
    if (!enough() && cooled.length) {
      say(`only ${Math.round(filled() * 100)}% full; checking ${cooled.length} recently emptied supply chest${cooled.length > 1 ? "s" : ""} in case the hoppers refilled them`, "info");
      for (const p of cooled) { if (enough()) break; await visit(p); }
    }
    if (!enough()) await moreSupply(n => { taken += n; });
    result.taken += taken;
    const other = bot.inventory?.items?.().filter(i => i.name !== item && i.name !== OUT) || [];
    const otherSlots = slotsOf(i => i.name !== item);
    say(`took ${taken} ${item}; carrying ${inv.countInInventory(bot, item)} in ${slotsOf(i => i.name === item)} slots (${Math.round(filled() * 100)}% of the room it may fill)${otherSlots ? `; ${otherSlots} slots hold other things${other.length ? ` (${[...new Set(other.map(i => i.name))].slice(0, 5).join(", ")})` : ""}` : ""}${empty.length ? ` (no ${item} left in ${empty.join("; ")})` : ""}`, taken ? "info" : "alert");
    return taken;
  }
  // The owner (2026-12-14): "missing a whole lot of chests of pumpkins next to the chunk with the
  // chests he has already emptied". Chests within findRadius of the supply chests that aren't
  // on the list (nor the emerald chest, the dumpchest or a storage chest) are opened; one that
  // holds the trade item joins the supply list, one that doesn't is skipped for a day
  // (an empty one only for the cooldown: its hopper may not have filled it yet).
  async function discover(list, addTaken) {
    const finder = require("./core-lib")("finder");
    const ids = chests.CONTAINERS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(v => v != null);
    if (!ids.length) return;
    const skip = new Set();
    const skipAt = p => { for (const h of halvesOf(p)) skip.add(key(h)); skip.add(key(p)); };
    list.forEach(skipAt);
    (cfg.otherSupply || []).forEach(skipAt);   // another trade's supply chests (sticks next to pumpkins)
    const named = [...(cfg.emeraldChest ? [cfg.emeraldChest] : []), ...store.chestsNamed(cfg.emeraldChestName), ...store.chestsNamed(store.dumpChestName()), ...(store.storageChests?.() || [])];
    named.forEach(p => skip.add(key(p)));
    const no = store.notSupply?.() || {}, now = Date.now(), recheck = Math.max(1, cfg.recheckMinutes ?? 10) * 60000;
    const fresh = k => { const e = no[`${item}@${k}`]; return !e || now - e.at > (e.empty ? recheck : 24 * 3600000); };
    const found = new Map();
    for (const c of list) {
      let ps = [];
      try { ps = finder.findBlocks(bot, { matching: ids, point: new Vec3(c.x, c.y, c.z), maxDistance: cfg.findRadius ?? 8, count: 128 }); } catch {}
      for (const q of ps) {
        const k = key(q);
        if (skip.has(k) || found.has(k)) continue;
        const hs = halvesOf(q);
        if (hs.some(h => skip.has(key(h)))) continue;
        if (!hs.every(h => fresh(key(h)))) { hs.forEach(h => skip.add(key(h))); continue; }
        hs.forEach(h => skip.add(key(h)));
        found.set(k, q);
      }
    }
    if (!found.size) return;
    const me = bot.entity.position;
    const todo = [...found.values()].sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
    say(`only ${Math.round(filled() * 100)}% full; looking in ${todo.length} other chest${todo.length > 1 ? "s" : ""} near the supply chests for ${item}`, "info");
    const added = [];
    for (const q of todo) {
      if (enough()) break;
      check();
      let r;
      try {
        r = (await chests.useChest(bot, q, { ...base, label: `chest at ${chests.fmt(q)}` }, async w => {
          const top = [...Array(w.inventoryStart)].map((_, i) => w.slots[i]).filter(Boolean);
          const n = top.filter(it => it.name === item).reduce((m, it) => m + it.count, 0);
          if (!n) return { n: 0, other: top.length > 0 };
          return { n, got: await inv.takeFromChest(bot, w, item, { keepFree: cfg.freeSlots, check }) };
        })).value;
      } catch (e) { say(`couldn't look in the chest at ${chests.fmt(q)}: ${e.message}`, "info"); continue; }
      if (!r?.n) { for (const h of halvesOf(q)) store.markNotSupply?.(`${item}@${key(h)}`, !r?.other); continue; }
      added.push({ x: q.x, y: q.y, z: q.z }); addTaken(r.got || 0);
      if (inv.emptyInventorySlots(bot) > cfg.freeSlots) for (const h of halvesOf(q)) store.markDrained?.(key(h));
    }
    if (added.length) {
      const n = store.addSupply ? store.addSupply(added, cfg.tradeId || "main") : 0;
      say(`found ${added.length} more supply chest${added.length > 1 ? "s" : ""} with ${item} (${added.map(chests.fmt).join("; ")}); ${n === added.length ? "added to the supply list" : `${n} added to the supply list (it holds at most ${store.MAX_SUPPLY})`}`, "info");
    }
  }
  // Supply chests empty (the owner 2026-12-17): take the trade item from the storage network; none
  // there either -> ask the crafting bot for a shulker box worth (whenOut "request") or craft
  // it in the bot's own 2x2 grid (whenOut "craft": sticks, from planks or logs in storage).
  const stackSize = () => bot.registry?.itemsByName?.[item]?.stackSize || 64;
  const roomItems = () => Math.max(0, inv.emptyInventorySlots(bot) - cfg.freeSlots) * stackSize() + (bot.inventory?.items?.() || []).filter(i => i.name === item).reduce((n, i) => n + Math.max(0, stackSize() - i.count), 0);
  const api = () => opts.storage && typeof opts.storage.sources === "function" && typeof opts.storage.reportContents === "function" ? opts.storage : null;
  // 1.4.8: loose items only. storage's stock() also counts what's packed in compacted shulker
  // boxes, which only the storage bot can unpack: it said "8640 sticks there", took 0 and
  // stopped the run instead of crafting.
  // 1.4.19: counts remembered for up to 2 s (src/memo.js); forgotten after every take and unpack.
  const counts = require("./memo").memoFor(2000);
  // 1.4.22: what was bought or made for something else (a build, books) stays there: sold to
  // villagers, it would only be bought again (Crafting 1.9.0).
  const held = name => { try { return opts.crafting?.heldBack?.(name) || 0; } catch { return 0; } };
  const spare = name => { try { const a = api(); return a ? Math.max(0, (typeof a.stock === "function" ? a.stock(name) || 0 : loose(name)) - held(name)) : 0; } catch { return 0; } };
  const stock = name => held(name) ? Math.min(loose(name), Math.max(spare(name), 0)) : loose(name);
  const loose = name => counts.get(`s:${name}`, () => {
    try {
      const a = api(); if (!a) return 0;
      if (typeof a.sources === "function") return a.sources(name, { plain: true }).reduce((n, r) => n + (r.count || 0), 0);
      return a.stock(name) || 0;
    } catch { return 0; }
  });
  const boxed = name => counts.get(`b:${name}`, () => { return Math.max(0, spare(name) - stock(name)); });
  async function fromNetwork(name, need) {
    if (!api() || need <= 0 || stock(name) <= 0) return 0;
    let r;
    try { r = await chests.takeFromNetwork(bot, { api: api(), item: name, need: Math.min(need, stock(name)), exact: held(name) > 0, goals, walk, say, check, by: "trading", alsoHold: i => i.name === name || hold(i), keepFree: cfg.freeSlots }); }
    finally { counts.forget(); }
    r.problems.forEach(problem);
    return r.got || 0;
  }
  // 1.4.12: items packed in compacted shulker boxes: ask the storage bot to unpack them
  // (storage api.unpack, a storage-bot task) and wait for it. 36288 sticks/logs sat packed
  // while every run stopped "out of stick".
  async function unpackFor(name, need) {
    const a = api();
    if (!a || typeof a.unpack !== "function" || need <= 0 || stock(name) >= need || boxed(name) <= 0) return false;
    let u;
    try { u = a.unpack(name, loose(name) + Math.min(need, boxed(name)), { plain: true, requester: "trading" }); }
    catch (e) { problem(`couldn't ask the storage bot to unpack ${name}: ${e.message}`); return false; }
    if (!u?.task) return false;
    say(`asked the storage bot to unpack shulker boxes of ${name} (${boxed(name)} packed); waiting`, "info");
    let done = null; u.wait().then(r => { done = r || { status: "completed" }; }, e => { done = { status: "failed", error: e.message }; });
    const end = Date.now() + (cfg.unpackWaitMinutes ?? 10) * 60000;
    while (!done && Date.now() < end) { check(); await new Promise(r => setTimeout(r, 2000)); }
    counts.forget();
    if (!done) { problem(`the storage bot hasn't unpacked ${name} after ${cfg.unpackWaitMinutes ?? 10} minutes; carrying on`); return stock(name) > 0; }
    if (done.status !== "completed") problem(`unpacking ${name} ${done.status}${done.error ? `: ${done.error}` : ""}`);
    else say(`${stock(name)} ${name} loose in storage now`, "info");
    return stock(name) > 0;
  }
  async function moreSupply(add) {
    if (cfg.useStorage !== false) {
      if (api()?.refresh) { await api().refresh(bot, { goals, walk, say, check }); counts.forget(); }   // no storage plugin: look into the picked chests
      if (api()) await unpackFor(item, roomItems());
      if (!api()) { if (opts.storage !== undefined) problem(`the supply chests are out of ${item}, and the storage plugin isn't running to take some from storage`); }
      else if (stock(item) > 0) {
        say(`${cfg.supplyChests.length ? `supply chests are out of ${item}; ` : ""}taking ${item} from the storage network (${stock(item)} there)`, "info");
        // 1.4.2: one storage chest at a time, until it's full or storage is out (it took 387
        // from one chest and crafted sticks while 9000 more sat in storage).
        let total = 0;
        for (let i = 0; i < 8 && !enough() && stock(item) > 0; i++) { const got = await fromNetwork(item, roomItems()); total += got; add(got); if (!got) break; }
        if (total) say(`took ${total} ${item} from storage`, "info");
      }
    }
    if (enough()) return;
    if (cfg.whenOut === "craft") await selfCraft(add);
    else if (cfg.whenOut === "request") await requestMore(add);
  }
  async function requestMore(add) {
    const c = opts.crafting;
    if (!c?.request) { problem(`no ${item} anywhere, and the crafting plugin isn't running to make some`); return; }
    const n = 27 * stackSize();   // a shulker box worth
    let o;
    try { o = c.request(item, n, { requester: `trading ${cfg.label || item}`.slice(0, 40), purpose: "trade" }); }
    catch (e) { problem(`couldn't ask crafting for ${item}: ${e.message}`); return; }
    result.crafting = `${o.count} ${item} (order #${o.id})`;
    say(`no ${item} in the supply chests or storage; crafting order #${o.id} for ${o.count} ${item} is ${o.status}`, "info");
    if (inv.countInInventory(bot, item) > 0) return;   // trade what it has; the next round takes the rest from storage
    // Nothing to trade at all: wait for the order, then take from storage.
    const end = Date.now() + (cfg.craftWaitMinutes ?? 30) * 60000; let lastSay = Date.now();
    while (Date.now() < end) {
      check();
      const st = c.orderStatus?.(o.id);
      if (!st || ["failed", "cancelled"].includes(st.status)) { problem(`crafting order #${o.id} for ${item} ${st ? `${st.status}${st.message ? `: ${st.message}` : ""}` : "is gone"}`); return; }
      if (stock(item) >= Math.min(n, roomItems()) || (st.status === "done" && stock(item) > 0)) { const got = await fromNetwork(item, roomItems()); add(got); if (got) say(`crafting made them; took ${got} ${item} from storage`, "info"); return; }
      if (Date.now() - lastSay > 60000) { lastSay = Date.now(); say(`waiting for crafting order #${o.id}: ${st.made || 0}/${st.count} ${item} (${st.status})`, "info"); }
      await new Promise(r => setTimeout(r, 5000));
    }
    problem(`waited ${cfg.craftWaitMinutes ?? 30} minutes for crafting order #${o.id}; it carries on next round`);
  }
  // Sticks in the bot's own 2x2 grid: 2 planks (one above the other) -> 4 sticks; planks
  // from storage, else logs from storage -> 4 planks each.
  const names = re => Object.keys(bot.registry?.itemsByName || {}).filter(n => re.test(n));
  const plankOf = log => log.replace(/^stripped_/, "").replace(/_(log|wood|stem|hyphae)$/, "_planks");
  async function selfCraft(add) {
    if (item !== "stick") { problem(`the bot can only craft sticks itself; set "When none are left" to ask the crafting bot for ${item}`); return; }
    if (!api()) { problem("crafting sticks needs planks or logs from the storage network, and the storage plugin isn't running"); return; }
    const clicks = require("./core-lib")("clicks");
    const PLANKS = names(/_planks$/), LOGS = names(/^(stripped_)?[a-z_]+_(log|stem)$/).filter(l => PLANKS.includes(plankOf(l)));
    const plain = i => clicks.plain(i);
    const have = list => (bot.inventory?.items?.() || []).filter(i => list.includes(i.name) && plain(i)).reduce((n, i) => n + i.count, 0);
    if (bot.currentWindow) { try { bot.closeWindow(bot.currentWindow); } catch {} await inv.wait(300); }
    for (let round = 0; round < 10 && !enough(); round++) {
      check();
      const free = Math.max(0, inv.emptyInventorySlots(bot) - cfg.freeSlots);
      // Each stack of planks turns into two of sticks: take at most half the free slots.
      const wantPlanks = Math.min(Math.ceil(roomItems() / 4) * 2, Math.max(1, Math.floor(free / 2)) * 64);
      if (have(PLANKS) < 2) {
        for (const p of PLANKS.filter(p => stock(p) > 0).sort((a, b) => stock(b) - stock(a))) { if (have(PLANKS) >= wantPlanks) break; await fromNetwork(p, wantPlanks - have(PLANKS)); }
      }
      if (have(PLANKS) < 2) {
        // Logs it already carries (left over from an earlier round) go first.
        let log = LOGS.find(l => have([l]) > 0);
        if (!log) {
          log = LOGS.filter(l => stock(l) > 0).sort((a, b) => stock(b) - stock(a))[0];
          if (!log) {
            const packedLog = LOGS.filter(l => boxed(l) > 0).sort((a, b) => boxed(b) - boxed(a))[0];
            if (packedLog && await unpackFor(packedLog, Math.ceil(wantPlanks / 4))) log = packedLog;
          }
          if (!log) {
            const packed = [...LOGS, ...PLANKS, "stick"].reduce((n, l) => n + boxed(l), 0);
            problem(`no loose sticks, planks or logs in the storage network to craft sticks from${packed ? ` (${packed} are packed in shulker boxes the storage bot hasn't unpacked)` : ""}`);
            return;
          }
          const got = await fromNetwork(log, Math.ceil(wantPlanks / 4));
          if (!got) { problem(`couldn't take any ${log} from storage (it lists ${stock(log)})`); return; }
        }
        // 1.4.10: storage can hand over more than asked (whole stacks: 711 acacia logs for 192);
        // craft only what the free slots hold as planks (16 logs make a stack of 64).
        const logRoom = Math.max(1, inv.emptyInventorySlots(bot) - cfg.freeSlots) * 16;
        const n = Math.min(have([log]), logRoom);
        say(`crafting planks from ${n} ${log}`, "info");
        try { await clicks.craftStep(bot, bot.inventory, { cells: [{ slot: 1, names: [log] }], count: 4, result: plankOf(log) }, n, { gridSlots: [1, 2, 3, 4], check, say: () => {} }); }
        catch (e) { problem(`couldn't craft planks: ${e.message}`); return; }
      }
      // 1.4.7: only as many as the free slots hold (16 pairs make a stack of 64); the rest
      // of the planks wait for the next round. It made 1536 for 1216 slots' worth and warned
      // "taking Stick out of the table did nothing (is the inventory full?)".
      const room = Math.max(0, inv.emptyInventorySlots(bot) - cfg.freeSlots) * 16;
      const pairs = Math.min(Math.floor(have(PLANKS) / 2), room);
      if (!pairs) return;
      const before = inv.countInInventory(bot, "stick");
      say(`crafting ${pairs * 4} sticks from ${pairs * 2} planks`, "info");
      try { await clicks.craftStep(bot, bot.inventory, { cells: [{ slot: 1, names: PLANKS }, { slot: 3, names: PLANKS }], count: 4, result: "stick" }, pairs, { gridSlots: [1, 2, 3, 4], check, say: () => {} }); }
      catch (e) { problem(`couldn't craft sticks: ${e.message}`); }
      const made = inv.countInInventory(bot, "stick") - before;
      add(Math.max(0, made));
      if (made <= 0) return;
      say(`crafted ${made} sticks; carrying ${inv.countInInventory(bot, "stick")}`, "info");
    }
  }
  async function putAway(final) {
    if (!inv.countInInventory(bot, OUT)) return;
    const storage = cfg.emeraldTarget === "storage";
    const name = storage ? store.dumpChestName() : cfg.emeraldChestName;
    const known = [...(!storage && cfg.emeraldChest ? [{ ...cfg.emeraldChest, pri: -1 }] : []), ...store.chestsNamed(name)];
    say(`putting ${inv.countInInventory(bot, OUT)} ${OUT} into ${storage && api()?.basic ? "your chest" : `"${name}"`}${storage && !api()?.basic ? " (the storage network's drop-off; the storage bot sorts it)" : ""}`, "info");
    const r = await chests.depositNamed(bot, { ...base, name, known, pick: i => i.name === OUT, remember: store.remember, forget: store.forget });
    result.stored += r.stored;
    if (r.left) problem(`${r.left} ${OUT} didn't go into "${name}"${r.problems.length ? `: ${r.problems.slice(0, 2).join("; ")}` : " (it's full)"}`);
    else if (!final) say(`emeralds stored; back to trading`, "info");
    return r;
  }

  // 1.4.4: the slots kept free for emeralds must really be free. Stacks of the trade item over
  // that go into the drop-off chest (storage sorts them back). the owner's stick bot ended a run
  // with every slot full of sticks (crafting fills any slot) and then got "inventory full"
  // from all 47 fletchers.
  // 1.4.11: crafting leftovers count as spare too (logs first, then planks): the bot was left
  // with 21 stacks of acacia planks and 5 of logs, no free slot, and every run stopped with
  // "No stick in the storage network". Keeps up to 4 stacks of planks or logs to craft from.
  // 1.4.23: first of all what it neither trades nor needs goes there (src/leftovers.js), and a bag
  // that stays too full says so, and with what.
  const crafts = opts.crafts ?? (cfg.whenOut === "craft" && item === "stick");   // logs and planks are for crafting sticks
  const rules = { needs: i => i.name === item || i.name === OUT || i.name === "emerald" || (crafts && (i.name === "stick" || isWood(i.name))) || !!opts.keep?.(i), foods: bot.registry?.foodsByName };
  const BAG = [...Array(36)].map((_, k) => 9 + k), inBag = s => bot.inventory?.slots?.[s];
  // The slots the trade can use: all but the ones kept free for emeralds and the ones that hold other things.
  const others = () => BAG.map(inBag).filter(i => i && !(i.name === item && inv.plain(i)) && !(cfg.whenOut === "craft" && item === "stick" && isWood(i.name)));
  const usable = () => 36 - cfg.freeSlots - others().length;
  // Crafting needs a slot for the planks and one for the sticks.
  const tooFull = () => usable() < (cfg.whenOut === "craft" ? 2 : 1);
  const fullText = () => `the bag is too full to take ${item}: ${describe(others())}`;
  async function makeRoom(why, need = Math.max(1, cfg.freeSlots), want = 1) {
    const its = bot.inventory?.items?.() || [];
    const woodStacks = its.filter(i => isWood(i.name)).length;
    const short = need - inv.emptyInventorySlots(bot);
    const clear = short > 0 || usable() < want ? spareSlots(BAG, inBag, rules).length : 0;
    const own = short > clear && (inv.countInInventory(bot, item) > 0 || woodStacks > 4);
    if (!clear && !own) return 0;
    const dump = store.dumpChestName();
    // The dumpchest may stand just outside the walking area when the emeralds go somewhere else.
    const spots = store.chestsNamed(dump), me = bot.entity.position;
    opts.fence?.grow(spots.filter(p => Math.hypot(p.x - me.x, p.z - me.z) <= 64));
    const what = [clear ? describe(spareSlots(BAG, inBag, rules).map(inBag)) : "", own ? `spare ${item}${woodStacks > 4 ? ", logs or planks" : ""}` : ""].filter(Boolean).join(", and ");
    say(`${why}: putting ${what} into "${dump}" to make room`, "info");
    let moved = 0;
    const r = await chests.withNamedChest(bot, { ...base, name: dump, known: spots, remember: store.remember, forget: store.forget }, async w => {
      const slots = inv.playerSlots(w), at = s => w.slots[s], free = () => inv.emptyInWindow(w);
      const put = async list => {
        const before = free();
        for (const s of list) { check(); await bot.clickWindow(s, 0, 1); await pace(bot, "click", 100); }
        if (list.length) await inv.sync(bot, w);
        moved += Math.max(0, free() - before);
      };
      await put(spareSlots(slots, at, rules));
      if (own) {
        await put(slots.filter(s => at(s)?.name === item && inv.plain(at(s))).slice(0, Math.max(0, need - free())));
        const wood = [/_(log|stem)$/, /_planks$/].flatMap(re => slots.filter(s => re.test(at(s)?.name || "") && inv.plain(at(s))));
        await put(wood.slice(0, Math.max(0, Math.min(need - free(), wood.length - 4))));
      }
      return { done: !spareSlots(slots, at, rules).length && (!own || free() >= need) };
    });
    if (!moved) problem(`couldn't make room: ${r.problems.length ? r.problems.slice(0, 2).join("; ") : `nothing more fits into "${dump}"`}`);
    return moved;
  }

  // 1. Supplies.
  // Room to fill up or craft in (the slots for emeralds plus 8), not only the emerald slots.
  await makeRoom("inventory full before the run", inv.countInInventory(bot, item) ? Math.max(1, cfg.freeSlots) : cfg.freeSlots + 8, 8);
  if (usable() < 8 && inv.countInInventory(bot, OUT)) await putAway(false);   // left over from a run that broke off
  if (tooFull()) problem(fullText());
  if (inv.emptyInventorySlots(bot) > cfg.freeSlots) await refill();
  await makeRoom("inventory full after filling up");
  if (!inv.countInInventory(bot, item) && tooFull()) throw new Error(`No room for ${item}: ${[...new Set([fullText(), ...result.problems])].slice(0, 3).join("; ")}`);
  if (!inv.countInInventory(bot, item)) throw new Error(`No ${item} in the ${cfg.supplyChests.length ? "supply chests" : "storage network"}${result.problems.length ? ` (${result.problems.slice(0, 2).join("; ")})` : ""}`);

  // 2. Villagers.
  const hall = cfg.hallSpot ? new Vec3(cfg.hallSpot.x, cfg.hallSpot.y, cfg.hallSpot.z) : null;
  // 1.4.16: now and then the bot's position reads as the world origin for a few seconds
  // (then every villager looked thousands of blocks away): the whole run
  // failed. Far from the hall and next to 0,0: wait up to 15 s for the real position.
  async function realPosition() {
    const bogus = () => hall && Math.abs(bot.entity.position.x) < 16 && Math.abs(bot.entity.position.z) < 16 && bot.entity.position.distanceTo(hall) > 100000;
    for (let i = 0; i < 30 && bogus(); i++) await new Promise(r => setTimeout(r, 500));
    if (bogus()) problem(`the bot's position still reads ${fmt(bot.entity.position)} (near the world origin) after 15 s`);
  }
  // 1.4.17: a custom "Custom Boss" mob spawns in the villager hall and killed both traders
  // (no armor, Kill Aura off). Before each run, every empty armor slot gets the best piece the
  // storage network has (netherite, diamond, iron; never Curse of Binding). At most every 10 min.
  async function wearArmor() {
    if (cfg.wearArmor === false || Date.now() - (lastArmor.get(bot.username) || 0) < 600000) return;
    lastArmor.set(bot.username, Date.now());
    const a = api(); if (!a?.stock) return;
    for (const [part, slot, dest] of [["helmet", 5, "head"], ["chestplate", 6, "torso"], ["leggings", 7, "legs"], ["boots", 8, "feet"]]) {
      if (bot.inventory?.slots?.[slot]) continue;
      let have = bot.inventory.items().find(i => i.name.endsWith(`_${part}`));
      if (!have) for (const mat of ["netherite", "diamond", "iron"]) {
        const name = `${mat}_${part}`; let n = 0; try { n = a.stock(name, { plain: false }); } catch {}
        if (n <= 0) continue;
        try {
          const r = await chests.takeFromNetwork(bot, { api: a, item: name, need: 1, pick: it => !JSON.stringify(it.enchants || it.nbt || it.components || "").includes("binding_curse"), goals, walk, say: (t, k) => say(`armor: ${t}`, k === "alert" ? "info" : k), check, by: "trading", keepFree: cfg.freeSlots });
          if (r?.got) { have = bot.inventory.items().find(i => i.name === name); break; }
        } catch (e) { if (e && e.name === "CancelledError") throw e; say(`armor: ${e.message}`, "info"); break; }
      }
      if (have) { try { await bot.equip(have, dest); say(`wearing ${have.name.replace(/_/g, " ")}`, "info"); } catch (e) { say(`couldn't wear the ${have.name}: ${e.message}`, "info"); } }
    }
  }
  async function toHall() {
    await wearArmor();
    await realPosition();
    if (!hall || bot.entity.position.distanceTo(hall) <= 6) return;
    say(`walking to the villager hall at ${fmt(hall)}`, "info");
    try { await walk(new goals.GoalNear(hall.x, hall.y, hall.z, 2), "the villager hall", Math.max(60000, bot.entity.position.distanceTo(hall) * 1500)); }
    catch (e) { problem(`couldn't walk to the villager hall: ${e.message}`); }
  }
  await toHall();
  const center = hall || (cfg.supplyChests[0] ? new Vec3(cfg.supplyChests[0].x, cfg.supplyChests[0].y, cfg.supplyChests[0].z) : bot.entity.position);
  const traded = new Set();
  const done = new Set();   // villagers finished this run (sold out, no such trade, failed)
  const match = o => o.in1.name === item && !o.in2 && o.out.name === OUT;
  const roomFor = (w, o) => inv.emptyInWindow(w) * 64 + inv.playerSlots(w).reduce((n, s) => n + (w.slots[s]?.name === o.out.name ? Math.max(0, (w.slots[s].stackSize || 64) - w.slots[s].count) : 0), 0) - o.out.count + 1;
  let list = villagers.findVillagers(bot, { center, radius: cfg.searchRadius, profession: cfg.profession });
  opts.fence?.grow(list.map(v => v.entity.position));   // the villagers it found are inside the walking area
  // What the bot sees (a test server: RealisticVillagers shows villagers as fake players).
  say(`around ${fmt(center)} (${cfg.searchRadius} blocks): ${villagers.describeNearby(bot, { center, radius: cfg.searchRadius })}`, "info");
  if (list.length) noVillagers.delete(bot.username);
  else if (hall && bot.entity.position.distanceTo(hall) <= 8) {
    const n = (noVillagers.get(bot.username) || 0) + 1; noVillagers.set(bot.username, n);
    if (n >= 2) {
      noVillagers.delete(bot.username);
      try {
        const path = require("path");
        require(path.join(process.env.TORIKBOT_CORE || path.resolve(__dirname, "../../../core"), "src/bot/connection")).resetSession(bot, "no villagers seen at the hall twice in a row; logging in again");
        say("no villagers seen at the hall twice in a row; logging in again", "alert");
      } catch {}
    }
  }
  if (!list.length) throw new Error(`No ${cfg.profession} villagers within ${cfg.searchRadius} blocks of ${fmt(center)} (the bot sees: ${villagers.describeNearby(bot, { center, radius: cfg.searchRadius })})${hall ? "" : ". Set the villager hall spot if the hall is somewhere else"}`);
  // Finish the last round first (the owner 2026-12-17): the villagers it hadn't reached when it ran
  // out come first, starting with the one it stopped at.
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 2;
  const last = cfg.tradeId && store.resume ? store.resume(cfg.tradeId) : null;
  if (last && Date.now() - last.at < 24 * 3600000 && last.pending?.length) {
    const pend = v => last.pending.some(p => near(p, v.entity.position));
    const from = last.stoppedAt || last.pending[0];
    const d = v => v.entity.position.distanceTo(new Vec3(from.x, from.y, from.z));
    list = [...list.filter(pend).sort((a, b) => d(a) - d(b)), ...list.filter(v => !pend(v))];
    say(`finishing the last round first: ${list.filter(pend).length} villager${list.filter(pend).length === 1 ? "" : "s"} left, starting at ${fmt(from)} where it ran out of ${item}`, "info");
  }
  // 1.4.3: villagers that didn't buy the item in the last day are skipped (RealisticVillagers
  // hide their job: the stick bot spent a whole run asking 40 pumpkin-hall farmers).
  const spot = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const nb = cfg.tradeId && store.notBuyers ? store.notBuyers(cfg.tradeId) : {};
  const isNot = v => !!nb[spot(v.entity.position)];
  const skippedNot = list.filter(isNot).length;
  if (skippedNot && skippedNot < list.length) { list = list.filter(v => !isNot(v)); say(`skipping ${skippedNot} villager${skippedNot === 1 ? "" : "s"} that didn't buy ${item} in the last day`, "info"); }
  const noBuy = new Set();   // keys of villagers without the trade this run
  const handled = () => done.size - noBuy.size;   // villagers it traded with or that failed: what maxVillagers counts
  const rv = list.filter(v => v.kind === "realistic").length;
  say(`${list.length} villager${list.length > 1 ? "s" : ""} to try${rv ? ` (${rv} RealisticVillagers ones: their type can't be seen, so each one's trades are checked)` : ` (${cfg.profession})`}; trading ${item} for ${OUT}`, "info");
  let refills = 0, minPrice = 0, ranOut = false, ranOutAt = null;
  let lastSafe = 0;
  for (;;) {
    ranOut = false;
    for (const v of list) {
      check();
      // 1.4.13 (live 2026-12-21: a bot and a bot hit food 0 mid-run): Auto eat only
      // takes food at a quiet moment, and a trade run opens a villager window every few seconds.
      // Between villagers, no window open: let Auto eat top up (eat, or take food close by).
      { const ae = globalThis.TorikBotShared?.autoeat;
        if (ae?.safePoint && bot.food < 15 && Date.now() - lastSafe > 45000) {
          lastSafe = Date.now();
          const before = bot.entity.position.clone();
          try { await ae.safePoint(bot, { say }); } catch (e) { if (e && e.name === "CancelledError") throw e; }
          check();
          // 1.4.15: taking food can be a walk to a food chest in the storage. Back to the hall
          // after it, or every villager is out of sight (a bot, 00:20: 40 of 40 "gone").
          if (bot.entity.position.distanceTo(before) > 6) await toHall();
        } }
      const key = v.key ?? (v.key = v.entity.uuid || v.entity.id);   // fixed: the entity may be sent again
      if (done.has(key) || result.visited >= cfg.maxVillagers * 3) continue;
      if (inv.countInInventory(bot, item) < (minPrice || 1)) { ranOut = true; ranOutAt = v.entity.position.clone?.() || v.entity.position; break; }
      // 1.4.5: putting emeralds away may be a trip to storage (the dumpchest); walk back to the
      // hall after it, or every villager is out of sight ("the villager is gone" for all).
      if (inv.emptyInventorySlots(bot) < 1) { await putAway(false); await toHall(); }
      result.visited++;
      try {
        v.entity = (await villagers.approach(bot, v.entity, { goals, walk })) || v.entity;   // the villager may have been sent again (new entity)
        const r = await villagers.tradeVillager(bot, v.entity, { match, check, alsoHold: hold, roomFor });
        if (r.trades) { traded.add(key); result.villagers = traded.size; }
        result.trades += r.trades; result.emeralds += r.gained;
        if (r.offer) minPrice = minPrice ? Math.min(minPrice, r.offer.price) : r.offer.price;
        const label = `villager at ${fmt(v.entity.position)}`;
        if (r.status === "no-trade") {
          result.noTrade++; done.add(key); noBuy.add(key);
          if (cfg.tradeId && store.setNotBuyers && !r.offers?.some(o => o.in1?.name === item)) store.setNotBuyers(cfg.tradeId, { [spot(v.entity.position)]: Date.now() });
          say(`${label} doesn't buy ${item}${r.offers.length ? ` (its emerald trades: ${r.offers.filter(o => o.out?.name === OUT).map(o => `${o.price} ${o.in1?.name}`).join(", ") || "none"})` : ""}`, "info");
        } else {
          say(`${label}: ${r.trades} trade${r.trades === 1 ? "" : "s"}, +${r.gained} ${OUT}${r.offer ? ` at ${r.offer.price} ${item} each` : ""}; ${r.message}`, r.status === "ignored" ? "alert" : "info");
          if (["done", "sold-out"].includes(r.status)) { result.soldOut++; done.add(key); }
          if (r.status === "ignored") { result.failed++; done.add(key); }
          if (r.status === "no-input") { ranOut = true; ranOutAt = v.entity.position.clone?.() || v.entity.position; break; }
          if (r.status === "full") { await putAway(false); if (inv.emptyInventorySlots(bot) < 1 && !(await makeRoom("no room for emeralds"))) { problem(`no room for ${OUT}s in the bag (${describe(BAG.map(inBag).filter(Boolean))}); stopping this run`); break; } await toHall(); }
        }
      } catch (e) {
        if (e && e.name === "CancelledError") throw e;
        if (/stopped|disconnected/i.test(e.message) && !bot.entity) throw e;
        result.failed++; done.add(key);
        problem(`villager at ${fmt(v.entity.position)}: ${e.message}`);
      }
      if (handled() >= cfg.maxVillagers) break;
    }
    if (!ranOut || refills >= cfg.maxRefills || done.size >= list.length || handled() >= cfg.maxVillagers) break;
    // Out of the trade item with villagers still in stock: put the emeralds away when the
    // inventory is tight, refill, and carry on.
    refills++;
    if (inv.emptyInventorySlots(bot) <= cfg.freeSlots + 2) await putAway(false);
    if (!(await refill())) { if (tooFull()) problem(`${fullText()}; stopping this run`); else say(`${cfg.supplyChests.length ? "the supply chests are" : "the storage network is"} out of ${item}; stopping this run`, "alert"); break; }
    await makeRoom("inventory full after filling up");   // still at storage: cheap now
    if (inv.emptyInventorySlots(bot) < 1) await putAway(false);
    // 1.4.2: the refill may have taken it to storage, out of sight of the villagers (the
    // hall can be far from storage: it found none there and ended the run early). Walk back to the hall first; if it still sees none, keep the list it had.
    await toHall();
    // Back to where it stopped: the same order, so the villager it ran out on is next.
    let fresh = villagers.findVillagers(bot, { center, radius: cfg.searchRadius, profession: cfg.profession });
    fresh = fresh.filter(v => !isNot(v));
    if (!fresh.length) fresh = list;
    const at = ranOutAt;
    list = at ? [...fresh].sort((a, b) => a.entity.position.distanceTo(at) - b.entity.position.distanceTo(at)) : fresh;
    if (at) say(`back to the villager at ${fmt(at)} where it ran out`, "info");
  }
  // Remember an unfinished round for next time; a finished one clears it.
  const keyOf = v => v.key ?? (v.key = v.entity.uuid || v.entity.id);
  const pending = ranOut && handled() < cfg.maxVillagers ? list.filter(v => !done.has(keyOf(v))) : [];
  if (cfg.tradeId && store.setResume) store.setResume(cfg.tradeId, pending.length ? { stoppedAt: ranOutAt ? { x: Math.floor(ranOutAt.x), y: Math.floor(ranOutAt.y), z: Math.floor(ranOutAt.z) } : null, pending: pending.map(v => ({ x: Math.floor(v.entity.position.x), y: Math.floor(v.entity.position.y), z: Math.floor(v.entity.position.z) })) } : null);
  result.unfinished = pending.length;
  if (pending.length) say(`ran out of ${item} with ${pending.length} villager${pending.length === 1 ? "" : "s"} left; the next run starts at ${ranOutAt ? fmt(ranOutAt) : "them"}`, "alert");

  // 3. Emeralds away, leftovers back.
  await putAway(true);
  if (cfg.returnLeftovers !== false && cfg.supplyChests.length && inv.countInInventory(bot, item)) {
    const before = inv.countInInventory(bot, item);
    for (const p of chests.targets(bot, cfg.supplyChests, 100000)) {
      if (!inv.countInInventory(bot, item)) break;
      try { const r = await chests.useChest(bot, p, { ...base, label: `supply chest at ${chests.fmt(p)}` }, w => inv.putIntoChest(bot, w, hold, { check })); if (r.value) for (const h of halvesOf(p)) store.markDrained?.(key(h), 0); }
      catch (e) { problem(`couldn't put the leftover ${item} back: ${e.message}`); break; }
    }
    result.returned = before - inv.countInInventory(bot, item);
  }
  result.finished = Date.now();
  result.message = summary(result, cfg, OUT);
  return result;
}
function summary(r, cfg, out = "emerald") {
  const parts = [`+${r.emeralds} ${out}s from ${r.trades} trades with ${r.villagers} villager${r.villagers === 1 ? "" : "s"}`];
  if (r.soldOut) parts.push(`${r.soldOut} sold out`);
  if (r.noTrade) parts.push(`${r.noTrade} without the ${cfg.inputItem} trade`);
  if (r.failed) parts.push(`${r.failed} failed`);
  if (r.unfinished) parts.push(`ran out with ${r.unfinished} villager${r.unfinished === 1 ? "" : "s"} left (next run finishes them)`);
  if (r.crafting) parts.push(`crafting asked for ${r.crafting}`);
  parts.push(`${r.stored} stored in ${cfg.emeraldTarget === "storage" ? "the storage network" : `"${cfg.emeraldChestName}"`}`);
  return parts.join("; ");
}
module.exports = { runCycle, summary };
