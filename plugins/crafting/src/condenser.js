// Making red matter in the server's Matter Condenser (the owner, 2026-12-27: put diamond blocks in,
// take red matter out, one shulker box of blocks at a time so it never overfills or jams).
//
// The condenser is a note block the resource pack draws as one (looked up live, 2026-12-27):
// a right-click opens a 54-slot window titled with its EMC ("0 EMC"). It turns what's in it into
// the most valuable thing its worth reaches (the server's wiki, the server's wiki and /emc): a diamond block is worth
// 73,728 and red matter 466,944, so 19 diamond blocks make exactly 3 red matter. Batches are a
// multiple of 19 whenever there are enough blocks, so nothing smaller is left over.
//
// One batch:
//  1. Nothing goes in while diamond blocks are still inside, whoever put them there.
//  2. Take out finished red matter (and smaller leftovers the condenser made).
//  3. Fetch at most one shulker box of blocks (1,728) from storage, never touching the kept ones.
//  4. Put them in, close it, and look again (less and less often) until they are used up.
//  5. Count the red matter that came out. The first batch in a condenser is only 19 blocks; a
//     batch that gives less than it should stops the job until someone presses Resume.
//
// Dark matter (1.11.0) is worth 139,264: less than red matter, so it is what a small batch ends as.
// The condenser always builds the most valuable thing everything inside can pay for together, so what
// is inside has to stay below one red matter: 6 blocks (442,368) make 3 dark matter and leave 3
// diamonds' worth, 7 would become red matter. So a batch is 2 blocks for each dark matter and 6 at
// most, and it is taken out (leftovers too) before the next one goes in. What is inside already counts:
// the items plus the EMC in the title (added up since 1.11.2: with 4 netherite scrap inside, the title
// still said "0 EMC"). With too much there the batch is smaller, or none goes in. The first batch ever is 2 blocks. A batch that gives less than it
// should stops dark matter only; red matter goes on.
const KEY = "projecte:red_matter";
const DARK = "projecte:dark_matter";
const BLOCK = "diamond_block";
const SHULKER = 27 * 64;
const PER = 19, MAKES = 3;           // 19 blocks (1,400,832) = 3 red matter (1,400,832)
const VALUE = { [KEY]: 466944, [DARK]: 139264, diamond_block: 73728, netherite_ingot: 73728, netherite_scrap: 16384, diamond: 8192, gold_ingot: 2048, iron_ingot: 256, coal: 128 };
const BELOW_RED = VALUE[KEY] - VALUE.diamond;   // a dark matter batch stays under this, with a diamond's worth to spare
// per blocks make `makes`; max and test: blocks in one batch, and in the first one ever.
const PRODUCTS = {
  [KEY]: { key: KEY, label: "red matter", per: PER, makes: MAKES, max: SHULKER, test: PER, proven: "proven", stopped: "stopped" },
  [DARK]: { key: DARK, label: "dark matter", per: 2, makes: 1, max: 2 * Math.floor(BELOW_RED / VALUE[BLOCK] / 2), test: 2, proven: "provenDark", stopped: "stoppedDark" }
};
const ROOM_FOR_OUTPUT = 8;           // free condenser slots kept beside the batch
const STALL_MS = 10 * 60000;
const SHORT_MS = 60000;
const LONGEST_MS = 60 * 60000;        // one that keeps changing for an hour isn't converting
const OPENS = /^(note_block|chest|trapped_chest|barrel)$/;
// What else the condenser builds on the way up. It converts these again by itself, so they are only
// taken out once it has stopped changing.
const RUNGS = new Set(["coal", "iron_ingot", "gold_ingot", "diamond", "netherite_scrap", "netherite_ingot"]);

// The window's title: "0 EMC", "1,234.5 EMC", "3.2M EMC".
const EMC = /^\s*\d[\d.,\s\u00a0']*[kmbt]?\s*emc\b/i;
// The number in it, or null. Read as the bigger one when unclear ("1.234" is 1,234).
function emcOf(t) {
  const m = /^\s*(\d[\d.,\s\u00a0']*)([kmbt]?)\s*emc\b/i.exec(t || ""); if (!m) return null;
  const s = m[1].replace(/[\s\u00a0']/g, "").replace(/[.,]$/, "");
  const g = /^(\d{1,3}(?:[.,]\d{3})+)([.,]\d{1,2})?$/.exec(s);
  const n = g ? Number(g[1].replace(/[.,]/g, "") + (g[2] || "").replace(",", ".")) : Number(s.replace(",", "."));
  return Number.isFinite(n) ? n * ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[m[2].toLowerCase()] || 1) : Infinity;
}
const isTitle = t => EMC.test(t || "") || /condenser/i.test(t || "");

// Open it. Core's openChest only takes containers, so this walks to where a face of the note block
// is in reach, right-clicks it and waits for the window. opts: { goals, walk, say }.
async function openCondenser(bot, pos, { goals, walk, say = () => {}, timeoutMs = 8000 } = {}) {
  const { Vec3 } = require("vec3");
  const { openChest, visibleHit, reachHit, standingSpots } = require("./open");
  const p = new Vec3(pos.x, pos.y, pos.z);
  if (!bot.blockAt(p) && walk && goals) await walk(new goals.GoalNear(p.x, p.y, p.z, 4), "Matter Condenser");
  const block = bot.blockAt(p);
  if (!block) throw new Error("the Matter Condenser's position isn't loaded");
  if (!OPENS.test(block.name)) throw new Error(`there's no Matter Condenser at the position on the Crafting page (found ${block.name})`);
  if (block.name !== "note_block") return openChest(bot, p, { goals, walk, say, label: "Matter Condenser" });
  const hitNow = () => visibleHit(bot, bot.entity.position, [block]) || reachHit(bot, bot.entity.position, [block]);
  let hit = hitNow(), why = "";
  if (!hit && walk && goals) {
    const tries = [...standingSpots(bot, [block]).slice(0, 4).map(s => new goals.GoalNear(s.x, s.y, s.z, 0)), new goals.GoalNear(p.x, p.y, p.z, 3), new goals.GoalNear(p.x, p.y, p.z, 4)];
    for (const g of tries) { try { await walk(g, "Matter Condenser"); } catch (e) { why = e.message; } hit = hitNow(); if (hit) break; }
  }
  if (!hit) throw new Error(`couldn't get within reach of the Matter Condenser${why ? ` (${why})` : ""}`);
  try { bot.setControlState?.("sneak", false); } catch {}   // sneaking builds against it instead
  for (let attempt = 1; ; attempt++) {
    let timer, onOpen;
    const opened = new Promise((resolve, reject) => { onOpen = resolve; bot.once("windowOpen", onOpen); timer = setTimeout(() => reject(new Error("the server didn't open it")), timeoutMs); });
    opened.catch(() => {});
    try {
      await bot.lookAt?.(p.offset(hit.cursor.x, hit.cursor.y, hit.cursor.z));
      await bot.activateBlock(block, hit.direction, hit.cursor);
      return await opened;
    } catch (e) {
      if (attempt >= 2) throw new Error(`the Matter Condenser didn't open: ${e.message}`);
      say(`the Matter Condenser didn't open (${e.message}); trying once more`, "alert");
      hit = hitNow() || hit;
    } finally { clearTimeout(timer); bot.removeListener("windowOpen", onOpen); }
  }
}

const isProduct = item => Object.hasOwn(PRODUCTS, item);
const madeFrom = (key, blocks) => Math.floor(blocks * VALUE[BLOCK] / VALUE[key]);   // all of it from the blocks alone
const blocksFor = (key, n) => Math.ceil(n / PRODUCTS[key].makes) * PRODUCTS[key].per;
const redFor = blocks => madeFrom(KEY, blocks);
// What an interrupted batch still in the condenser is turning into.
const pendingKey = state => isProduct(state?.making) ? state.making : KEY;
const stoppedFor = (key, state) => state?.stopped || state?.[PRODUCTS[key].stopped] || null;

// Blocks for the next batch: enough for `want`, at most one shulker box (dark matter: 6), what storage
// can spare and what the bot can carry; a whole number of sets (19, or 2). 0 = not enough for one set.
function batchSize({ key = KEY, want, spare, freeSlots, proven }) {
  const p = PRODUCTS[key];
  const cap = Math.min(blocksFor(key, want), spare, Math.max(0, freeSlots) * 64, p.max, proven ? Infinity : p.test);
  return Math.max(0, Math.floor(cap / p.per) * p.per);
}

// The keep-in-stock rule for red or dark matter: { count, reserve, note }, like rules.evaluate.
function evaluate(rule, cfg, state, { stock, totals, max = 2000 }) {
  const none = note => ({ count: 0, reserve: {}, note });
  if (!rule.enabled) return none("Off");
  if (!cfg.condenser) return none("Set the Matter Condenser's position in Settings below");
  const key = rule.output || KEY, p = PRODUCTS[key], stopped = stoppedFor(key, state);
  if (stopped) return none(`Condenser stopped: ${stopped}`);
  const have = totals(key), short = Math.max(0, (rule.target || 0) - have);
  if (!short) return none(`Has ${have} of ${rule.target}`);
  const spare = Math.max(0, stock(BLOCK) - cfg.condenserKeepBlocks);
  // Blocks still in the condenser from an earlier order are finished first, even with none to spare.
  const can = Math.max(Math.floor(spare / p.per) * p.makes, state.pending && pendingKey(state) === key ? madeFrom(key, state.pending) : 0);
  if (!can) return none(`Has ${have} of ${rule.target}; waiting for diamond blocks (keeping ${cfg.condenserKeepBlocks})`);
  const count = Math.min(short, can, max);
  return { count, reserve: {}, note: `Has ${have} of ${rule.target}; making ${count}` };
}

// deps: what the crafting worker already has (open/close, clicks, pullFromNetwork, dump...).
function create({ store, clicks, titleText, customItems, open, stepAway = async () => {}, relog = () => {}, report = () => {}, invSlots, emptySlots, keepSet, pull, unpack, dump, pace, setStage, now = Date.now, log = () => {} }) {
  const state = () => store.condenserState();
  const save = s => store.setCondenserState({ ...state(), ...s });
  const isRed = it => !!it && customItems().keyOf(it) === KEY;
  const isDark = it => !!it && customItems().keyOf(it) === DARK;
  const isBlock = it => !!it && it.name === BLOCK && clicks.plain(it);
  const isRung = it => isDark(it) || (!!it && RUNGS.has(it.name) && clicks.plain(it));
  const sum = (list, f) => list.reduce((n, it) => n + (f(it) ? it.count : 0), 0);

  class Stop extends Error {}
  function stop(why, field = "stopped") { save({ [field]: why }); return new Stop(`${why}. Look at the condenser, then press Resume on the Crafting page`); }

  // ---- The condenser's window ----
  // The server opens this window again by itself, after a close and possibly on a timer (live,
  // 2026-12-27: 1.7.1 stopped with "the window closed" at the first look). So a session (x) always
  // works on the newest window: before every read or click it switches to that one, whose contents
  // the server has just sent, and counts again from there. A click never relies on an older count.
  const tracked = new WeakMap();   // bot -> { ready: windows whose contents arrived, session, guardUntil, closes }
  const titleOf = w => titleText(w?.title) ?? String(w?.title ?? "");
  const isOurs = w => !!w && w.inventoryStart === 54 && isTitle(titleOf(w));
  function track(bot) {
    let t = tracked.get(bot);
    if (!t) {
      tracked.set(bot, t = { ready: new WeakSet(), session: false, guardUntil: 0, closes: 0 });
      bot.on?.("windowOpen", w => {
        t.ready.add(w);
        // One that turns up after the bot has left: close it, so it can't get in the way of eating,
        // fighting or the next chest. Limited, in case the server never gives up.
        if (!t.session && now() < t.guardUntil && isOurs(w) && t.closes++ < 20) setTimeout(() => { if (!t.session && bot.currentWindow === w) closeNow(bot, w); }, 50);
      });
    }
    return t;
  }
  // Closing copies the window's half of the inventory back to the bot. When the server closed
  // it first, do that copy here.
  function copyBack(bot, w) {
    if (!w || !bot.inventory) return;
    for (let i = w.inventoryStart; i < w.inventoryEnd; i++) {
      const to = 9 + i - w.inventoryStart, it = w.slots[i] || null;
      if (bot.inventory.slots[to] === it) continue;
      if (it) it.slot = to;
      if (typeof bot.inventory.updateSlot === "function") bot.inventory.updateSlot(to, it); else bot.inventory.slots[to] = it;
    }
  }
  const closeNow = (bot, w) => { try { const p = bot.closeWindow(w); p?.catch?.(() => {}); } catch {} };

  async function withWindow(bot, cfg, io, fn) {
    const t = track(bot);
    t.session = true;
    let reopened = 0, unanswered = 0;
    const x = { w: null, title: "" };
    const tick = ms => pace(bot, "wait", ms);
    const lost = () => bot.currentWindow !== x.w;
    // Switch to the newest window; open the condenser again if there is none.
    async function fresh() {
      for (const until = now() + 30000; ;) {
        io.check();
        const w = bot.currentWindow;
        if (w && w === x.w) return;
        if (now() > until) throw new Error("the condenser's window keeps closing");
        if (!w) {
          if (x.w) { copyBack(bot, x.w); x.w = null; for (let i = 0; i < 10 && !bot.currentWindow; i++) await tick(100); if (bot.currentWindow) continue; }
          if (++reopened > 6) throw new Error("the condenser's window keeps closing");
          const opened = await open(bot, cfg.condenser, io);
          if (opened) t.ready.add(opened);
          continue;
        }
        const title = titleOf(w);
        if (!isTitle(title)) throw stop(`the block at the condenser's position opened as "${title}", not a condenser`);
        if (w.inventoryStart !== 54) throw stop(`the condenser's window has ${w.inventoryStart} slots instead of 54`);
        // Its contents may come a moment after the window itself.
        for (let i = 0; i < 30 && bot.currentWindow === w && !t.ready.has(w); i++) await tick(100);
        if (bot.currentWindow !== w) continue;
        x.w = w; x.title = title;
        if (!t.ready.has(w)) { t.ready.add(w); await ask(); }
      }
    }
    // Ask the server for the window's real contents. A window that replaces it meanwhile is an
    // answer too. Not clicks.sync: that would count the replaced windows as a dead connection.
    async function ask() {
      if (typeof bot._syncWindow !== "function" || !bot.supportFeature?.("stateIdUsed")) return;
      const w = x.w; let done = false;
      Promise.resolve(bot._syncWindow(w)).then(() => { done = true; }, () => { done = true; });
      await null; await null;
      for (let i = 0; i < 100 && !done && !lost(); i++) await tick(50);
      if (done || lost()) { unanswered = 0; return; }
      if (++unanswered >= 3) throw new Error("the server stopped answering in the condenser's window");
    }
    x.refresh = async () => { await fresh(); await ask(); await fresh(); };
    x.inside = () => x.w.slots.slice(0, x.w.inventoryStart).filter(Boolean);
    x.mine = f => sum(x.w.slots.slice(x.w.inventoryStart, x.w.inventoryEnd), f);
    x.free = () => { let n = 0; for (let i = x.w.inventoryStart; i < x.w.inventoryEnd; i++) if (!x.w.slots[i]) n++; return n; };
    // Shift-click every wanted item from slot `from` up to `to`, one click at a time.
    x.shiftAll = async (from, to, want, room = () => true) => {
      const tries = new Map();
      for (let guard = 0; guard < 400; guard++) {
        await pace(bot, "click", cfg.clickDelayMs);
        await fresh();
        let s = from(); while (s < to() && ((tries.get(s) || 0) >= 5 || !want(x.w.slots[s]))) s++;
        if (s >= to() || !room()) return;
        const was = x.w.slots[s].count; let clicked = false;
        Promise.resolve(bot.clickWindow(s, 0, 1)).then(() => { clicked = true; }, () => { clicked = true; });
        await null; await null;
        for (let i = 0; i < 100 && !clicked && !lost(); i++) await tick(50);
        await x.refresh();
        const ignored = want(x.w.slots[s]) && x.w.slots[s].count >= was;
        if (ignored) tries.set(s, (tries.get(s) || 0) + 1); else tries.delete(s);
        report(bot, ignored ? "click-ignored" : "click-ok", "condenser");
      }
    };
    try { await x.refresh(); return await fn(x); }
    finally { try { await leave(bot, cfg, x.w, t); } finally { t.session = false; } }
  }

  // Close the window and make sure it stays closed: the bot must never walk off with it open.
  // If the server keeps bringing it back, step away from the condenser; as a last resort log in again.
  async function leave(bot, cfg, last, t) {
    t.guardUntil = now() + 120000; t.closes = 0;
    const quiet = async tries => {
      for (let i = 0; i < tries; i++) {
        const w = bot.currentWindow;
        if (w) { last = null; closeNow(bot, w); } else if (last) { copyBack(bot, last); last = null; }
        let back = false;
        for (let k = 0; k < 15 && !back; k++) { await pace(bot, "wait", 100); back = !!bot.currentWindow; }
        if (!back) return true;
      }
      return false;
    };
    if (await quiet(4)) return;
    for (const far of [4, 10]) {
      if (!bot.entity) return;
      try { await stepAway(bot, cfg.condenser, far); } catch {}
      if (await quiet(3)) return;
    }
    const why = stop("the server keeps opening the condenser's window after the bot closes it, even from a distance");
    try { relog(bot, "the condenser's window wouldn't close"); } catch {}
    throw why;
  }
  const look = x => { const l = x.inside(); return { emc: EMC.test(x.title) ? x.title.trim() : null, blocks: sum(l, isBlock), red: sum(l, isRed), dark: sum(l, isDark), rungs: sum(l, isRung), used: l.length, other: l.filter(it => !isBlock(it) && !isRed(it) && !isRung(it)), sig: JSON.stringify(l.map(it => [it.name, it.count, isRed(it)])) }; };

  // What the condenser holds: the items' value plus the title's number, which leaves the items out
  // (seen live, 2026-12-31). Should it ever include them, the sum is only too high, so a batch gets
  // smaller. Without a number, or with an item whose value the bot doesn't know, there's no telling.
  const valueOf = it => isRed(it) ? VALUE[KEY] : isDark(it) ? VALUE[DARK] : isBlock(it) || isRung(it) ? VALUE[it.name] : Infinity;
  const worth = x => x.inside().reduce((n, it) => n + it.count * valueOf(it), emcOf(x.title) ?? Infinity);
  const outOf = (s, p) => p.key === DARK ? s.dark : s.red;

  // Wait until no diamond blocks are left and two looks in a row are the same. When a known batch
  // is inside, less matter than it should give gets another minute without a change first.
  async function settle(bot, cfg, io, p, expected = 0, idle = () => {}) {
    const startedAt = now(); let last = null, changedAt = now(), itemsAt = now(), pause = 2000;
    for (;;) {
      io.check();
      // Usually it's done within seconds: look a few times in the open window, then from outside.
      const s = await withWindow(bot, cfg, io, async x => {
        let a = look(x);
        for (let i = 0; i < 5; i++) {
          await pace(bot, "wait", 1000); await x.refresh();
          const b = look(x);
          if (b.sig === a.sig && b.emc === a.emc && !b.blocks && outOf(b, p) >= expected) return { ...b, done: true };
          a = b;
        }
        return a;
      });
      if (s.done) return s;
      idle();
      if (!last || s.sig !== last.sig) { itemsAt = changedAt = now(); if (last) pause = 2000; }
      else {
        if (s.emc !== last.emc) changedAt = now();   // the EMC number counts as progress too
        // No blocks left and the items stay the same: done, at once when the number is still as well,
        // else (or with less matter than expected) after a minute.
        if (!s.blocks && ((outOf(s, p) >= expected && s.emc === last.emc) || now() - itemsAt >= SHORT_MS)) return s;
      }
      if (now() - changedAt > STALL_MS) throw stop(`the condenser hasn't changed for ${Math.round(STALL_MS / 60000)} minutes with ${s.blocks} diamond blocks still in it`);
      if (now() - startedAt > LONGEST_MS) throw stop("the condenser was still changing after an hour");
      setStage(s.blocks ? `waiting for the condenser (${s.blocks} diamond blocks left, ${outOf(s, p)} ${p.label} so far${s.emc ? `, ${s.emc}` : ""})` : "checking that the condenser is finished");
      last = s;
      await pace(bot, "wait", pause);
      pause = Math.min(30000, Math.round(pause * 1.5));
    }
  }

  // Take the finished matter out. Returns how much of the product arrived in the bot's inventory.
  async function takeOut(bot, cfg, io, p) {
    const isIt = p.key === DARK ? isDark : isRed;
    return withWindow(bot, cfg, io, async x => {
      const before = x.mine(isIt);
      for (const want of p.key === DARK ? [isDark, isRed, isRung] : [isRed, isRung]) await x.shiftAll(() => 0, () => x.w.inventoryStart, want, () => x.free() > 0);
      await x.refresh();
      return { got: Math.max(0, x.mine(isIt) - before), left: look(x) };
    });
  }

  // Finish whatever is inside and take it out.
  async function collect(bot, cfg, io, p, expected = 0, idle = () => {}) {
    await settle(bot, cfg, io, p, expected, idle);
    setStage(`taking ${p.label} out of the condenser`);
    let got = 0, left;
    for (let i = 0; i < 3; i++) { const r = await takeOut(bot, cfg, io, p); got += r.got; left = r.left; if (!outOf(left, p)) break; io.check(); }
    return { got, left };
  }

  // Make `count - made` red matter, or dark matter (order.item). onMade(n) is called as soon as n more is in the bot's hands.
  // collectOnly: just empty it (blocks an interrupted order left there). hold(): why no new batch
  // may start now (a restart is coming, crafting is paused), or null; the order then waits.
  // loaded(): a batch went in. between() and idle() throw when something else goes first: before a new
  // batch, and while the condenser works (its window is closed then; what's inside is collected later).
  async function run({ bot, cfg, api, io, order, onMade, message, collectOnly = false, hold = () => null, loaded = () => {}, between = () => {}, idle = () => {} }) {
    const holding = () => { const why = hold(); if (why) throw Object.assign(new Error(why), { requeue: true }); };
    if (!cfg.condenser) throw new Error("set the Matter Condenser's position on the Crafting page first");
    const p = PRODUCTS[order.item] || PRODUCTS[KEY];
    const stopped = collectOnly ? state().stopped : stoppedFor(p.key, state());
    if (stopped) throw new Error(`the condenser is stopped: ${stopped}. Press Resume on the Crafting page`);
    const role = store.chestRoleAt(cfg.condenser);
    if (role && role !== "ignore") throw new Error(`the Matter Condenser is registered as a ${role} chest, so the storage bot would put items in it. Set it to Ignore in Chest Manager`);
    let made = order.made || 0;
    const count = n => { if (n > 0) { made += n; onMade(n); } };
    const handIn = async () => { const keep = keepSet(bot); await dump(bot, cfg, api, io, i => keep.has(i)); };

    let value = 0;   // what kept a dark matter batch out last time
    for (let round = 1, notEmpty = 0; ; round++) {
      io.check();
      // Anything already inside first: an earlier batch (a restart, a death) or blocks someone put in.
      const st = state();
      const first = await collect(bot, cfg, io, p, 0, idle);
      count(first.got);
      if (st.phase === "loaded" && round === 1 && pendingKey(st) === p.key && first.got < madeFrom(p.key, st.pending)) log("warn", `[crafting] The condenser held ${first.got} ${p.label} from the ${st.pending} blocks put in earlier; someone may have taken the rest`);
      save({ pending: 0, phase: null });
      if (invSlots(bot).some(([i]) => !keepSet(bot).has(i))) await handIn();
      if (collectOnly || made >= order.count) return made;
      holding();
      between();

      const room = Math.max(0, 54 - first.left.used - ROOM_FOR_OUTPUT);
      if (room < 1) throw stop(`the condenser is full of items it can't use (${[...new Set(first.left.other.map(it => it.name))].slice(0, 5).join(", ")})`);
      const spare = Math.max(0, api.stock(BLOCK, { plain: true }) - cfg.condenserKeepBlocks);
      let n = batchSize({ key: p.key, want: order.count - made, spare, freeSlots: Math.min(room, emptySlots(bot) - 2), proven: state()[p.proven] });
      if (!n) throw Object.assign(new Error(`not enough diamond blocks to spare: ${spare} above the ${cfg.condenserKeepBlocks} kept, and it takes ${p.per} for ${p.makes} ${p.label}`), { short: true });

      // Something of value stayed inside last time: only what still fits beside it (it's checked again there).
      if (value) n = Math.min(n, Math.max(p.per, p.per * Math.floor((BELOW_RED - value) / VALUE[BLOCK] / p.per)));

      message(`Batch ${round}: taking ${n} diamond blocks from storage`);
      const take = new Map([[BLOCK, n]]);
      await unpack(api, take, {}, order, io);
      await pull(bot, cfg, api, take, io);
      const carried = sum(invSlots(bot).map(([, it]) => it), isBlock);
      const load = carried;
      if (load > SHULKER) throw new Error(`took ${load} diamond blocks, more than one shulker box`);
      // One block too many would turn the whole batch into red matter.
      if (p.key === DARK && load > n) throw new Error(`took ${load} diamond blocks instead of ${n}, too many for dark matter`);
      if (load < p.per) throw Object.assign(new Error(`only found ${carried} loose diamond blocks in storage`), { short: true });

      holding();
      setStage(`putting ${load} diamond blocks into the condenser`);
      message(`Batch ${round}: ${load} diamond blocks into the condenser`);
      save({ pending: load, phase: "loading", making: p.key });
      // Someone put blocks in meanwhile: don't add to them.
      let inUse = false, strange = []; value = 0;
      const inBox = await withWindow(bot, cfg, io, async x => {
        if (look(x).blocks) { inUse = true; return 0; }
        // Right before every click: with what the bot still holds it has to stay below one red matter.
        const fits = () => { if (p.key !== DARK) return true; const v = worth(x); if (v + x.mine(isBlock) * VALUE[BLOCK] <= BELOW_RED) return true; value = v; strange = [...new Set(look(x).other.map(it => it.name))]; return false; };
        await x.shiftAll(() => x.w.inventoryStart, () => x.w.inventoryEnd, isBlock, fits);
        await x.refresh();
        const went = load - x.mine(isBlock);
        if (value && went <= 0) { inUse = true; notEmpty++; } else value = 0;
        return went;
      });
      if (!inUse && inBox <= 0) { save({ pending: 0, phase: null }); throw stop("the condenser didn't take any diamond blocks"); }
      if (inUse) { save({ pending: 0, phase: null }); await handIn();
        if (notEmpty >= 3) throw new Error(Number.isFinite(value) ? `the condenser isn't empty (${Math.round(value).toLocaleString("en-US")} EMC inside), so dark matter would become red matter. Empty it first` : strange.length ? `the condenser holds items whose EMC the bot doesn't know (${strange.slice(0, 5).join(", ")}), so it can't tell whether dark matter would become red matter. Take them out first` : "the condenser's title doesn't show its EMC, so the bot can't tell whether dark matter would become red matter");
        if (round > 20) throw new Error("the condenser is always in use"); continue; }
      save({ pending: inBox, phase: "loaded" });
      loaded();
      log("info", `[crafting] Order #${order.id}: put ${inBox} diamond blocks into the condenser`);

      // Whole sets of 19 come out exact; an odd amount may leave its last bit as something smaller.
      const expected = p.key === DARK ? madeFrom(DARK, inBox) : Math.max(1, redFor(inBox) - (inBox % PER ? 1 : 0));
      const out = await collect(bot, cfg, io, p, expected, idle);
      count(out.got);
      save({ pending: 0, phase: null });
      log("info", `[crafting] Order #${order.id}: the condenser made ${out.got} ${p.label} from ${inBox} diamond blocks (expected ${expected})`);
      if (out.got < expected) throw stop(`${inBox} diamond blocks gave ${out.got} ${p.label} instead of ${expected}`, p.stopped);
      save({ [p.proven]: true, lastBatch: { blocks: inBox, [p.key === DARK ? "dark" : "red"]: out.got, at: new Date().toISOString() } });
      message(`Batch ${round}: made ${out.got} ${p.label}; putting it in the ${cfg.dumpChestName}`);
      await handIn();
      if (made >= order.count) return made;
    }
  }
  return { run };
}

module.exports = { create, openCondenser, isTitle, emcOf, evaluate, batchSize, isProduct, blocksFor, madeFrom, redFor, pendingKey, stoppedFor, KEY, DARK, PRODUCTS, BLOCK, SHULKER };
