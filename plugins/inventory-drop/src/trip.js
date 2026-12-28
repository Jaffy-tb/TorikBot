// "Go home and dump": get to the base (the home command, or walk to a chosen spot), find
// the chest to dump into there and put the inventory in with shift-clicks. What stays:
// food (setting), the keep list, and what the caller says to keep (a fisherman's rod and
// junk; a gatherer's tools).
// Which chest: with "only the named chest" on (default), ONLY a chest whose name is
// cfg.dumpChestName ("dumpchest"); the bot reads each chest's title when it opens it and
// never puts anything in a chest with another name. Otherwise the storage network's
// Drop-Off chests.
const { Vec3 } = require("vec3");
const { shiftAll, holdSafeItem, CONTAINERS } = require("./dropper");
const { titleMatches, titleText } = require("./chest-title");
const { openChest } = require("./chest-open");
const { homeStill } = require("./teleport");
const wait = ms => new Promise(r => setTimeout(r, ms));
const { pace, delay } = require("./core-lib");   // bot speed (Settings → General)
const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;
const SEARCH = 64;   // how far from home the dump chest may be

// Wait until the bot has been moved at least minDistance blocks (a teleport), up to maxMs.
async function waitTeleport(bot, from, maxMs, minDistance = 8, check = () => {}) {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    check();
    if (bot.entity && bot.entity.position.distanceTo(from) >= minDistance) { await wait(Math.max(600, delay(bot, "teleport", 1500))); return true; }
    await wait(250);
  }
  return false;
}
// Without the storage plugin, the chests the owner picked on the Your chests page are used, whatever their name.
const yourChests = () => !!globalThis.TorikBotShared?.storage?.basic;
const named = cfg => !yourChests() && cfg.onlyNamedChest !== false && cfg.dumpChestName ? cfg.dumpChestName : null;

// opts: { cfg, keep(item)->bool, walk(goal, description, timeoutMs), goals, dropoffs()->[{x,y,z}],
//         namedChests(name)->[{x,y,z}], remember(name, pos), say(text, kind), check() }
async function homeDump(bot, opts) {
  const { cfg, keep, walk, goals, say = () => {}, check = () => {} } = opts;
  if (!bot?.entity) throw new Error("Bot is not in the world");
  const toDump = () => bot.inventory.items().filter(i => !keep(i, i.slot));
  // travel: go home even with nothing to dump (crafting sends its bot home this way before an
  // order; the owner 2026-12-14: an empty crafting bot never left, "still more than 128 blocks").
  if (!toDump().length && !opts.travel) return { stored: 0, left: 0, message: "Nothing to dump (only kept items in the inventory)" };
  const spot = cfg.homeSpot ? new Vec3(cfg.homeSpot.x, cfg.homeSpot.y, cfg.homeSpot.z) : null;

  // 1. Get home.
  let moved = false;
  if (cfg.tripMethod !== "walk" && cfg.homeCommand) {
    const from = bot.entity.position.clone();
    // Stand still for the warm-up (moving, water or a hit cancels it); if it fails, /rtp
    // (when set), settle, /home again.
    const interrupted = () => { try { check(); return false; } catch { return true; } };
    moved = await homeStill(bot, { homeCommand: cfg.homeCommand, rtpCommand: cfg.rtpCommand, waitMs: (cfg.tripWaitSeconds + 15) * 1000, interrupted, say });
    check();
    if (!moved && bot.entity.position.distanceTo(from) > 100) throw new Error(`${cfg.homeCommand} didn't go through, even after ${cfg.rtpCommand}`);
    if (!moved && !spot) throw new Error(`${cfg.homeCommand} didn't move the bot (cooldown or combat?) and no home spot is set to walk to`);
    if (!moved) say(`${cfg.homeCommand} didn't move the bot; walking to ${fmt(spot)} instead`, "alert");
    if (moved) await settleAfterTeleport(bot, say);
  }
  if (cfg.tripMethod === "walk" || (spot && !knownTargets(bot, opts).length)) {
    if (!spot) throw new Error("No home spot set to walk to. Set one on the Drop inventory page.");
    const d = bot.entity.position.distanceTo(spot);
    if (d > 3) {
      say(`Walking home to ${fmt(spot)} (${Math.round(d)} blocks)`, "info");
      try { await walk(new goals.GoalNear(spot.x, spot.y, spot.z, 2), `home at ${fmt(spot)}`, Math.max(60000, Math.min(30 * 60000, d * 1500))); }
      catch (e) { if (!moved) throw e; say(`couldn't walk from where ${cfg.homeCommand} landed to the home spot (${e.message}); looking for the dump chest from here`, "alert"); }
    }
  }
  check();
  if (!toDump().length) return { stored: 0, left: 0, message: "Home; nothing to dump" };
  // From here it's exactly the manual "Drop inventory" path (which works for the owner).
  return dumpNear(bot, { ...opts, search: Math.max(opts.search || 0, 128) });
}
// After /home: drop any old path and keys, wait for the ground and chunks, then a short
// quiet moment so nothing acts on the pre-teleport position.
async function settleAfterTeleport(bot, say = () => {}) {
  try { bot.pathfinder?.setGoal(null); } catch {}
  // Not pathfinder.stop(): with no path running, its stop flag stays set and kills the NEXT
  // walk ("Path was stopped before it could be completed", the owner's Dump all bots errors).
  try { bot.clearControlStates?.(); } catch {}
  try { await Promise.race([bot.waitForChunksToLoad?.(), wait(10000)]); } catch {}
  const end = Date.now() + 5000;
  while (Date.now() < end && bot.entity && !bot.entity.onGround) await wait(200);
  await pace(bot, "teleport", 1000);
  try { bot.clearControlStates?.(); } catch {}
  const p = bot.entity?.position;
  if (p) say(`landed at ${fmt(p)}`, "info");
}

// Positions to try, nearest first: the named chest's known spots, or the Drop-Off chests.
// With the name rule on, the storage network's Drop-Off chests are tried too (the storage
// bot's dumpchest is one), but their name is still checked when they open.
function knownTargets(bot, { cfg, dropoffs = () => [], namedChests = () => [], search = SEARCH }) {
  const name = named(cfg), me = bot.entity.position;
  // Named rule: the chests known by that name only (storage scan / found before). Drop-Off
  // chests are only a fallback when no chest of that name is known at all.
  const byName = name ? (namedChests(name) || []) : [];
  const list = byName.length ? byName : (dropoffs() || []);
  const seen = new Set();
  return list.map(c => Object.assign(new Vec3(c.x, c.y, c.z), { pri: c.pri ?? 1 })).filter(p => { const k = p.toString(); if (seen.has(k)) return false; seen.add(k); return p.distanceTo(me) <= search; })
    .filter(p => { const b = bot.blockAt?.(p); return !b || CONTAINERS.includes(b.name); })   // loaded and not a chest any more: skip
    .sort((a, b) => a.pri - b.pri || a.distanceTo(me) - b.distanceTo(me));
}

// Dump into the chest(s) near the bot (no travel home). Also used by the gathering plugin
// when it is already home. Returns { stored, left, message }.
async function dumpNear(bot, opts) {
  const { cfg, keep, walk, goals, remember = () => {}, say = () => {}, check = () => {} } = opts;
  const name = named(cfg);
  const toDump = () => bot.inventory.items().filter(i => !keep(i, i.slot));
  const total = () => toDump().reduce((n, i) => n + i.count, 0);
  const start = total();
  if (!start) return { stored: 0, left: 0, message: "Nothing to dump (only kept items in the inventory)" };
  const problems = [];
  const tried = new Set();

  async function tryChest(pos, { probing = false } = {}) {
    tried.add(pos.toString());
    if (!probing) say(`heading to the ${name ? `"${name}" ` : "Drop-Off "}chest at ${fmt(pos)} (${Math.round(bot.entity.position.distanceTo(pos))} blocks away)`, "info");
    if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4) {
      try { await walk(new goals.GoalGetToBlock(pos.x, pos.y, pos.z), `${name || "Drop-Off"} chest at ${fmt(pos)}`, Math.max(60000, bot.entity.position.distanceTo(pos) * 1500)); }
      catch (e) {
        // Close enough: the chest opener finds a spot that can see it from here.
        if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 8) { if (!probing) problems.push(`couldn't reach the chest at ${fmt(pos)}: ${e.message}`); return false; }
        if (!probing) say(`walk to the chest ended early (${e.message}); ${Math.round(bot.entity.position.distanceTo(pos))} blocks away, trying to open it from here`, "info");
      }
    }
    const block = bot.blockAt(pos);
    if (!block || !CONTAINERS.includes(block.name)) { if (!probing) problems.push(`no chest at ${fmt(pos)}${block ? ` (found ${block.name})` : " (not loaded)"}`); return false; }
    let w, matched = !name;
    try {
      await holdSafeItem(bot, { relaxed: true });   // only dumping bots come here, never the storage bot
      // Same way the storage bot opens it: stand where a face is in sight, click that face.
      w = await openChest(bot, pos, { goals, walk, say: probing ? () => {} : say, label: `${name ? `"${name}" ` : ""}chest at ${fmt(pos)}` });
      if (name) {
        // Only ever the named chest: read the title the server sent for this window.
        matched = titleMatches(w.title, name);
        if (!matched) {
          if (!probing) problems.push(`the chest at ${fmt(pos)} is ${titleText(w.title) ? `named "${titleText(w.title)}"` : "not named"}, not "${name}", so nothing went in`);
          return false;
        }
        remember(name, pos);
      }
      await shiftAll(bot, w, (i, slot) => !keep(i, slot), check);
    } catch (e) { problems.push(e.message); }
    finally { try { if (w) { if (bot.closeWindow) bot.closeWindow(w); else w.close(); } } catch {} await pace(bot, "window", 200); }
    return matched;
  }

  // Known chests first (the storage bot's Drop-Off "dumpchest" first, then nearest).
  const targets = knownTargets(bot, opts);
  say(targets.length ? `dump chest${targets.length > 1 ? "s" : ""} to use: ${targets.slice(0, 4).map(p => fmt(p)).join("; ")}` : `no known ${name ? `"${name}"` : "Drop-Off"} chest within ${opts.search || SEARCH} blocks of ${fmt(bot.entity.position)}`, "info");
  for (const pos of targets) {
    check();
    if (!toDump().length) break;
    await tryChest(pos);
  }
  // The named chest isn't known yet (or moved): open the containers close by and read
  // their names, nearest first. The one called dumpchest is remembered for next time.
  // Only when no chest of that name is known: never walk off to other chests because the
  // real dumpchest was full or didn't open (the owner saw bots walk past it).
  const namedKnown = name && (opts.namedChests?.(name) || []).some(c => new Vec3(c.x, c.y, c.z).distanceTo(bot.entity.position) <= (opts.search || SEARCH));
  if (name && toDump().length && !namedKnown) {
    const ids = CONTAINERS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(id => id != null);
    const me = bot.entity.position;
    const near = ids.length ? bot.findBlocks({ matching: ids, maxDistance: cfg.probeRadius || 16, count: 64 }) : [];
    const candidates = near.filter(p => !tried.has(p.toString())).sort((a, b) => a.distanceTo(me) - b.distanceTo(me)).slice(0, cfg.probeMax || 16);
    if (candidates.length) say(`looking for the chest named "${name}" among ${candidates.length} chests nearby`, "info");
    let found = false;
    for (const pos of candidates) {
      check();
      if (!toDump().length) break;
      if (await tryChest(pos, { probing: true })) found = true;
    }
    if (!found && !knownTargets(bot, opts).length) problems.push(`no chest named "${name}" within ${cfg.probeRadius || 16} blocks of ${fmt(bot.entity.position)}`);
  }
  if (!name && !knownTargets(bot, opts).length) problems.push(yourChests() ? `no chest to put things into within ${SEARCH} blocks of ${fmt(bot.entity.position)}. Pick one on the Your chests page` : `no Drop-Off chest of the storage network within ${SEARCH} blocks of ${fmt(bot.entity.position)}. Set a chest's role to Drop-Off on the storage bot's Chest Manager.`);

  const left = total(), stored = start - left;
  const where = name ? `"${name}"` : yourChests() ? "your chest" : "the Drop-Off chest";
  if (!stored && problems.length) throw new Error(problems.slice(0, 2).join("; "));
  const message = `Put ${stored} items in ${where}${left ? `; ${left} didn't fit${problems.length ? ` (${problems.slice(0, 2).join("; ")})` : ` (${where} is full)`}` : ""}`;
  return { stored, left, message };
}
module.exports = { homeDump, dumpNear, waitTeleport, knownTargets, named, yourChests };
