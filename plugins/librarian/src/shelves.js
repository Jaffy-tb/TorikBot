// librarian 1.4.21 (books ran out: storage had no leather, 2026-12-25). 1.4.30: bookshelves in
// storage are used before any are bought. A novice librarian may
// sell a bookshelf for about 9 emeralds, and a bookshelf broken without Silk Touch drops 3 books.
// When a run has no books, it buys up to shelfMax bookshelves from librarians known (or not yet
// known) to sell them, places each on a clear spot near the hall (away from villagers and
// containers), breaks it by hand and picks up the books.
//   - Only while storage keeps shelfEmeraldFloor emeralds or more (the book trades need them too).
//   - The bookshelf offer is a trade of its own: buying it uses none of the book offers' uses.
//   - A bookshelf it placed and didn't break (restart, escape) is broken on the next run, and
//     bookshelves it carries are placed first, before buying more.
const { Vec3 } = require("vec3");
const inv = require("./inventory");
const villagers = require("./villagers");
const lib = require("./core-lib");
const wait = ms => new Promise(r => setTimeout(r, ms));
const AIR = new Set(["air", "cave_air", "void_air"]);
const KEEP_AWAY = /(chest|barrel|shulker_box|hopper|lectern|bookshelf|furnace|smoker|crafting_table|anvil|bed|door|trapdoor|gate|sign|dropper|dispenser|composter|cauldron|farmland|bell)$/;

function clearSpot(bot, p, { avoidEntities = true } = {}) {
  const at = q => bot.blockAt(q, false);
  const b = at(p), up = at(p.offset(0, 1, 0)), down = at(p.offset(0, -1, 0));
  if (!b || !up || !down || !AIR.has(b.name) || !AIR.has(up.name)) return false;
  if (down.boundingBox !== "block" || KEEP_AWAY.test(down.name) || /leaves|ice/.test(down.name)) return false;
  // 1.4.23: only the blocks right next to it (the hall had no spot 2 blocks clear within 10).
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 2; dy++) for (let dz = -1; dz <= 1; dz++) {
    const q = at(p.offset(dx, dy, dz)); if (q && KEEP_AWAY.test(q.name)) return false;
  }
  if (avoidEntities) for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity) continue;
    if ((e.name === "villager" || e.type === "player" || e.name === "zombie_villager") && e.position.distanceTo(p.offset(0.5, 0, 0.5)) < 2.5) return false;
  }
  const me = bot.entity.position;
  if (Math.floor(me.x) === p.x && Math.floor(me.z) === p.z && Math.abs(Math.floor(me.y) - p.y) <= 1) return false;   // not where it stands
  return true;
}
// 1.4.22: up to 10 blocks around the bot (a villager hall can be full of lecterns), 2 blocks from containers and workstations, 3.5 from villagers.
function findSpot(bot, maxR = 10, skip = []) {
  const me = bot.entity.position.floored(), out = [];
  for (let r = 2; r <= maxR && !out.length; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -2; dy <= 2; dy++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    const p = me.offset(dx, dy, dz);
    if (!skip.some(s => s.x === p.x && s.y === p.y && s.z === p.z) && clearSpot(bot, p)) out.push(p);
  }
  return out.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0] || null;
}
const reach = (bot, p) => bot.entity.position.offset(0, bot.entity.height ?? 1.62, 0).distanceTo(p.offset(0.5, 0.5, 0.5)) <= 4.2;
const onIt = (bot, p) => Math.floor(bot.entity.position.x) === p.x && Math.floor(bot.entity.position.z) === p.z && Math.abs(Math.floor(bot.entity.position.y) - p.y) <= 1;
async function goNextTo(o, p, label) {
  const { bot, goals, walk } = o;
  if (reach(bot, p) && !onIt(bot, p)) return;
  const g = typeof goals.GoalPlaceBlock === "function" ? new goals.GoalPlaceBlock(p, bot.world, { range: 4 }) : new goals.GoalNear(p.x, p.y, p.z, 3);
  try { await walk(g, label, 30000); } catch {}
}

async function breakAt(o, pos) {
  const { bot, goals, walk, check, store, say } = o;
  const b = bot.blockAt(pos, false);
  if (!b || b.name !== "bookshelf") { store.setShelfPlaced(null); return 0; }
  check();
  if (!reach(bot, pos)) await goNextTo(o, pos, "the bookshelf it placed");
  // By hand: whatever it holds may have Silk Touch (the bookshelf would drop itself).
  try { if (bot.heldItem) await bot.unequip("hand"); } catch {}
  const before = inv.countInInventory(bot, "book");
  await bot.dig(bot.blockAt(pos, false), true);
  store.setShelfPlaced(null);
  try { await walk(new goals.GoalBlock(pos.x, pos.y, pos.z), "the books it dropped", 10000); } catch {}
  for (let i = 0; i < 10 && inv.countInInventory(bot, "book") - before < 3; i++) await wait(300);
  const n = inv.countInInventory(bot, "book") - before;
  say(`bookshelves: broke one at ${pos.x}, ${pos.y}, ${pos.z}: ${n} book${n === 1 ? "" : "s"}`, "info");
  return n;
}
// 1.4.29: a placement the server doesn't answer is tried again (three times, looking at the spot),
// then on another spot. It was tried once, and that run went without books (site report, 2026-12-28).
const SPOTS = 3;
async function placeAndBreak(o) {
  const { bot, store, goals, walk, say, check } = o, failed = [];
  for (;;) {
    const spot = await pickSpot(o, failed); if (!spot) return null;
    if (!bot.inventory.items().some(i => i.name === "bookshelf")) return null;
    // Noted before placing and kept when it fails: if it turns up late after all, the next run breaks it.
    store.setShelfPlaced({ x: spot.x, y: spot.y, z: spot.z });
    try { await lib("anvil").placeItemAt(bot, spot, { names: ["bookshelf"], isPlaced: b => b?.name === "bookshelf", what: "bookshelf", goals, walk, say, check }); }
    catch (e) {
      if (e && e.name === "CancelledError" || !bot.entity) throw e;
      failed.push(spot);
      if (failed.length >= SPOTS) throw new Error(`couldn't place the bookshelf on ${SPOTS} spots: ${e.message}`);
      say(`${e.message}; trying another spot`, "info");
      continue;
    }
    await wait(250);
    return breakAt(o, spot);
  }
}
async function pickSpot(o, failed) {
  const { bot, goals, walk, cfg, problem } = o;
  const fixed = cfg.shelfSpot ? new Vec3(cfg.shelfSpot.x, cfg.shelfSpot.y, cfg.shelfSpot.z) : null;
  if (fixed && !clearSpot(bot, fixed, { avoidEntities: false }) && bot.entity.position.distanceTo(fixed) > 16) { try { await walk(new goals.GoalNear(fixed.x, fixed.y, fixed.z, 3), "the bookshelf spot", 60000); } catch {} }
  let spot = fixed && !failed.length && clearSpot(bot, fixed) ? fixed : findSpot(bot, 10, failed);
  if (!spot && cfg.hallSpot) {
    const h = cfg.hallSpot;
    try { await walk(new goals.GoalNear(h.x, h.y, h.z, 2), "the villager hall", 60000); } catch {}
    spot = findSpot(bot, 10, failed);
  }
  if (!spot && failed.length) { problem("bookshelves: the server didn't take the bookshelf, and there is no other clear spot within 10 blocks"); return null; }
  if (!spot) { problem("bookshelves: no clear spot within 10 blocks (nothing like a chest or workstation right next to it, 2.5 blocks from villagers; set shelfSpot on the Librarian settings) to place one"); return null; }
  await goNextTo(o, spot, "the spot for the bookshelf");
  if (!reach(bot, spot) || onIt(bot, spot) || !clearSpot(bot, spot)) { problem(`bookshelves: couldn't get next to the spot at ${spot.x}, ${spot.y}, ${spot.z}`); return null; }
  return spot;
}

// -> books gained.
async function shelfBooks(o) {
  const { bot, cfg, goals, walk, check, store, storage, fetch, remember } = o;
  // 1.4.24: info lines never reached the log, so a quiet run (nothing bought) left no trace.
  const say0 = o.say, problem0 = o.problem;   // 1.4.26: the originals (o is replaced below; 1.4.24 recursed)
  const say = (m, lvl) => { try { console.log(`[librarian] bookshelves: ${String(m).replace(/^bookshelves: /, "")}`); } catch {} return say0(m, lvl); };
  const problem = m => { try { console.log(`[librarian] ${m}`); } catch {} return problem0(m); };
  o = { ...o, say, problem };
  // 1.4.31: why no bookshelf was bought is a problem (so a run without books names it) only when the
  // bot has none to break; with stored ones in hand the run still gets its books, so it is only said.
  const shortOf = m => inv.countInInventory(bot, "bookshelf") ? say(m, "info") : problem(m);
  try { console.log(`[librarian] bookshelves: run with no books (carrying ${inv.countInInventory(bot, "bookshelf")} bookshelves, ${inv.countInInventory(bot, "emerald")} emeralds)`); } catch {}
  const start = inv.countInInventory(bot, "book");
  const placed = store.shelfPlaced();
  if (placed) await breakAt(o, new Vec3(placed.x, placed.y, placed.z));
  let want = Math.max(0, (cfg.shelfMax ?? 1) - inv.countInInventory(bot, "bookshelf"));
  // 1.4.30: bookshelves already in storage go first (2026-12-28: 21 sat in storage while it paid
  // 9 emeralds a shelf). They cost nothing, so the emerald floor below doesn't hold them back.
  if (want > 0 && typeof o.fetchStored === "function") {
    let stored = 0; try { stored = storage?.stock?.("bookshelf") || 0; } catch {}
    if (stored > 0) {
      const before = inv.countInInventory(bot, "bookshelf");
      try { await o.fetchStored("bookshelf", before + Math.min(want, stored)); }
      catch (e) { if (e && e.name === "CancelledError") throw e; if (!bot.entity) throw e; say(`bookshelves: couldn't take the stored ones: ${e?.message || e}`, "info"); }
      const got = inv.countInInventory(bot, "bookshelf") - before;
      if (got > 0) say(`bookshelves: took ${got} from storage`, "info");
      want = Math.max(0, (cfg.shelfMax ?? 1) - inv.countInInventory(bot, "bookshelf"));
    }
  }
  if (want > 0) {
    let stock = 0; try { stock = storage?.stock?.("emerald") || 0; } catch {}
    stock += inv.countInInventory(bot, "emerald");
    const floor = cfg.shelfEmeraldFloor ?? 20000;
    if (stock < floor + (cfg.shelfMaxPrice ?? 20) * want) { shortOf(`bookshelves: not buying (${stock} emeralds; keeps at least ${floor} for the book trades)`); want = 0; }
  }
  if (want > 0) {
    await fetch("emerald", (cfg.shelfMaxPrice ?? 20) * want);
    const center = cfg.hallSpot ? new Vec3(cfg.hallSpot.x, cfg.hallSpot.y, cfg.hallSpot.z) : bot.entity.position;
    const cache = Object.entries(store.offerCache?.() || {}).map(([p, c]) => { const [x, y, z] = p.split(",").map(Number); return { p: new Vec3(x, y, z), c }; });
    const cached = v => cache.filter(e => e.p.distanceTo(v.entity.position) <= 1.5).sort((a, b) => b.c.at - a.c.at)[0]?.c || null;
    const sellsShelf = c => (c?.other || []).some(x => x.out?.name === "bookshelf");
    // 1.4.25: the run starts wherever the bot is (storage, after fetching emeralds), where the
    // hall's villagers aren't loaded: it found 0 librarians all night. Go to the hall first.
    const find = () => villagers.findVillagers(bot, { center, radius: cfg.searchRadius, profession: "librarian" });
    if (cfg.hallSpot && (bot.entity.position.distanceTo(center) > 24 || !find().length)) {
      try { await walk(new goals.GoalNear(center.x, center.y, center.z, 2), "the villager hall", 90000); } catch {}
      await new Promise(r => setTimeout(r, 1500));
    }
    const list = find().slice(0, cfg.maxVillagers)
      .filter(v => { const c = cached(v); return !c?.other || sellsShelf(c); })   // skip the ones seen without it (a day)
      .sort((a, b) => (sellsShelf(cached(b)) - sellsShelf(cached(a))) || a.entity.position.distanceTo(bot.entity.position) - b.entity.position.distanceTo(bot.entity.position));
    let bought = 0, looked = 0;
    for (const v of list) {
      if (bought >= want || !inv.countInInventory(bot, "emerald")) break;
      check(); looked++;
      try {
        v.entity = (await villagers.approach(bot, v.entity, { goals, walk })) || v.entity;
        const before = inv.countInInventory(bot, "bookshelf");
        const r = await villagers.tradeVillager(bot, v.entity, { check, maxTrades: want - bought,
          match: x => x.out?.name === "bookshelf" && x.in1?.name === "emerald" && !(x.in2?.count > 0) && x.in1.count <= (cfg.shelfMaxPrice ?? 20),
          alsoHold: i => ["emerald", "book", "bookshelf"].includes(i.name), roomFor: w => inv.emptyInWindow(w) - 1 });
        remember(v, r.offers || []);
        const got = inv.countInInventory(bot, "bookshelf") - before;
        bought += got;
        const shelfOffer = (r.offers || []).find(x => x.out?.name === "bookshelf");
        if (got) say(`bookshelves: bought ${got} from the librarian at ${Math.round(v.entity.position.x)}, ${Math.round(v.entity.position.z)} for ${shelfOffer?.in1?.count ?? "?"} emeralds each`, "info");
      } catch (e) { if (e && e.name === "CancelledError") throw e; if (!bot.entity) throw e; say(`trade failed at ${Math.round(v.entity.position.x)}, ${Math.round(v.entity.position.z)}: ${e?.message || e}`, "info"); }
    }
    if (!bought) shortOf(`bookshelves: none bought (looked at ${looked} of ${list.length} librarians that may sell them)`);
  }
  const n = inv.countInInventory(bot, "bookshelf");
  for (let i = 0; i < n; i++) { check(); const got = await placeAndBreak(o); if (got == null) break; }
  return inv.countInInventory(bot, "book") - start;
}
module.exports = { shelfBooks, findSpot, clearSpot };
