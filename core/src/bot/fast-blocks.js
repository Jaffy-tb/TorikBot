"use strict";
// rc.83 (2026-12-26): Mineflayer's blockAt looks up a painting for every block it returns, which
// turns the block's position into an "(x, y, z)" string each time. On 26.1 servers that painting
// map is never filled (paintings arrived in spawn_entity_painting, gone since 1.19), so the
// lookup is skipped (block.painting stays undefined, as before) until such a packet arrives.
//
// (Measured and rejected the same day: caching whole Block objects per state and copying them
// was 2-6 times slower than building them, so blocks are still built the normal way.)
//
// rc.86: for the same reason, Mineflayer's block_change and multi_block_change handlers built the
// block before and after every change from the server (two full blockAt calls, with light, biome
// and block entity) only to find a painting to remove: 2.6% of all CPU in the 12-26 profile, most
// of it from the farms. While no painting packet has arrived, a change now goes straight to the
// world, which still builds the before and after blocks for the blockUpdate event that Mineflayer,
// the pathfinder and the plugins listen to. The handlers are swapped only when Mineflayer's are
// exactly the code copied here (a fingerprint of their source); otherwise its own run as before.
//
// rc.103 (2026-12-27): most block changes keep the block's type: a crop growing, redstone power,
// a door or trapdoor moving. The world still built the block before and after each one (state,
// biome, light and block entity) for blockUpdate events whose listeners then do nothing:
// Mineflayer's container counter acts only when a block's name changes, the pathfinder only when
// its type changes. Block changes were 7.7% of the busy time in the 12-27 08:24 profile, about
// half of it building those blocks. Such a change now goes into the chunk only, and the route
// memo forgets that spot (path-budget forgetAt), which is all its own blockUpdate listener did.
// A change to the state the block already has is dropped. Blocks and events exactly as before
// when the type changes, when something waits on that very spot (digging, placing), when any
// blockUpdate listener is not one of the known ones (checked by the fingerprint of its source,
// like the handlers), or while the setting core_lite_block_changes is off.
const crypto = require("crypto");
const switches = require("../utils/core-switches");
const meter = require("../system/load/meter");

const HANDLER_SHA1 = { block_change: "80ce4e573b29a1a180745f08fdf43a0b0c170f42", multi_block_change: "c8b8b662e8de93434455fb7606ab62d5518da285" };
// rc.103: blockUpdate listeners that act only when a block's type or name changes.
const KNOWN_LISTENERS = Object.freeze({
  "ce61809448150f1a430fe0492a7f3696279ef7fb": "mineflayer-pathfinder 2.4.5: resets the route when a block on it changes type",
  "bb6e319b990bee66fcc98e0e5e38a3839a5180f6": "Mineflayer 4.39.0 block_actions: forgets a container's open count when the block's name changes"
});
// Mineflayer's forwarder of the world's blockUpdate to the bot (blocks.js).
const FORWARDER_SHA1 = "0b18decc380ec2ced696674b7bb845560e4d73d8";
const fingerprint = fn => crypto.createHash("sha1").update(Function.prototype.toString.call(fn).replace(/\s+/g, " ").trim()).digest("hex");
// rc.103: what happened to the block changes that came in (also in path-budget's stats, which the
// probe's /probe-caches shows): full = blocks built and events sent as before, lite = into the
// chunk only, same = the block already had that state.
const stats = { full: 0, lite: 0, same: 0 };

// Per bot: has a painting packet arrived? Then Mineflayer's own code runs again.
const states = new WeakMap();
function paintingState(bot) {
  let st = states.get(bot);
  if (!st) {
    st = { paintings: false, listenersOk: null };
    states.set(bot, st);
    try { bot._client.once("spawn_entity_painting", () => { st.paintings = true; }); } catch {}
  }
  return st;
}

function wrapBlockAt(bot) {
  const blockAt = bot.blockAt;
  if (typeof blockAt !== "function" || blockAt.torikFast) return false;
  const st = paintingState(bot);
  const id = bot.torikId;   // rc.148: a plugin's check that reads blocks around this bot is work for this bot
  const fast = function blockAtNoPainting(point, extraInfos = true) {
    if (id !== undefined) meter.touch(id);
    if (!extraInfos || st.paintings) return blockAt(point, extraInfos);
    const b = blockAt(point, false);
    if (b) b.painting = undefined;
    return b;
  };
  fast.torikFast = true;
  bot.blockAt = fast;
  return true;
}

// ---- rc.103: the light path ----
const prints = new WeakMap();
function printOf(fn) {
  let p = prints.get(fn);
  if (p === undefined) { try { p = fingerprint(fn); } catch { p = ""; } prints.set(fn, p); }
  return p;
}
const isSpotEvent = ev => typeof ev === "string" && ev.startsWith("blockUpdate:");
// Per world (Mineflayer makes a new one on a dimension change): how many listeners wait on single
// spots ("blockUpdate:(x, y, z)", digging and placing), and whether its blockUpdate listeners are
// only Mineflayer's forwarder (null: look again).
const worlds = new WeakMap();
function worldState(world) {
  let ws = worlds.get(world);
  if (ws) return ws;
  ws = { spots: 0, ok: null };
  worlds.set(world, ws);
  if (typeof world.eventNames === "function") for (const ev of world.eventNames()) if (isSpotEvent(ev)) ws.spots += world.listenerCount(ev);
  if (typeof world.on === "function") {
    world.on("newListener", ev => { if (ev === "blockUpdate") ws.ok = null; else if (isSpotEvent(ev)) ws.spots++; });
    world.on("removeListener", ev => { if (ev === "blockUpdate") ws.ok = null; else if (isSpotEvent(ev) && ws.spots > 0) ws.spots--; });
  }
  return ws;
}
function watchBotListeners(bot, st) {
  if (typeof bot.on !== "function") return;
  bot.on("newListener", ev => { if (ev === "blockUpdate") st.listenersOk = null; });
  bot.on("removeListener", ev => { if (ev === "blockUpdate") st.listenersOk = null; });
}
function liteAllowed(bot, world, ws, st) {
  // rc.104: route-resets.js's wrapper of the pathfinder's listener (torikRouteFilter) acts only when the type changes too.
  if (st.listenersOk === null) st.listenersOk = bot.listeners("blockUpdate").every(fn => fn.torikMemoForget === true || fn.torikRouteFilter === true || Object.prototype.hasOwnProperty.call(KNOWN_LISTENERS, printOf(fn)));
  if (ws.ok === null) ws.ok = typeof world.listeners === "function" && world.listeners("blockUpdate").every(fn => printOf(fn) === FORWARDER_SHA1);
  return st.listenersOk && ws.ok;
}
let budget = null;
const pathBudget = () => budget || (budget = require("./path-budget"));
function count(kind) {
  stats[kind]++;
  const s = pathBudget().stats;
  if (s) s[kind === "full" ? "blockChangesFull" : kind === "lite" ? "blockChangesLite" : "blockChangesSame"]++;
}

// One block change (whole-number x, y, z) into the bot's world. `column` may be given when the
// caller already has it (a multi_block_change is always inside one chunk section).
function putChange(bot, st, Vec3, x, y, z, stateId, column) {
  const world = bot.world;
  const full = () => { count("full"); world.setBlockStateId(new Vec3(x, y, z), stateId); };
  if (!switches.on.liteBlockChanges || typeof world.getColumnAt !== "function") return full();
  const ws = worldState(world);
  if (!liteAllowed(bot, world, ws, st)) return full();
  if (ws.spots > 0 && world.listenerCount(`blockUpdate:(${x}, ${y}, ${z})`) > 0) return full();
  const col = column !== undefined ? column : world.getColumnAt(new Vec3(x, y, z));
  if (!col || typeof col.getBlockStateId !== "function") return full();
  const inChunk = new Vec3(x & 15, y, z & 15);
  const before = col.getBlockStateId(inChunk);
  if (before === stateId) { count("same"); return; }
  const byState = bot.registry && bot.registry.blocksByStateId;
  const was = byState && byState[before], now = byState && byState[stateId];
  if (!was || !now || was.id !== now.id) return full();
  col.setBlockStateId(inChunk, stateId);
  if (world.async && typeof world.async.saveAt === "function") world.async.saveAt(new Vec3(x, y, z));
  pathBudget().forgetAt(bot, x, y, z);
  count("lite");
}

function wrapBlockChanges(bot, Vec3 = require("vec3").Vec3) {
  const c = bot && bot._client;
  if (!c || typeof c.listeners !== "function" || c.torikFastChanges) return false;
  const theirs = ev => c.listeners(ev).filter(fn => /updateBlockState\s*\(/.test(Function.prototype.toString.call(fn)));
  const bcs = theirs("block_change"), mbcs = theirs("multi_block_change");
  if (bcs.length !== 1 || mbcs.length !== 1) return false;
  const [bc] = bcs, [mbc] = mbcs;
  if (fingerprint(bc) !== HANDLER_SHA1.block_change || fingerprint(mbc) !== HANDLER_SHA1.multi_block_change) return false;
  const st = paintingState(bot);
  watchBotListeners(bot, st);
  let single, threeD;
  function onBlockChange(packet) {
    if (st.paintings || !switches.on.fastBlockChanges) return bc.call(this, packet);   // rc.90: core_fast_block_changes = off
    const l = packet.location;
    putChange(bot, st, Vec3, l.x, l.y, l.z, packet.type);
  }
  // Mineflayer 4.39.0's multi_block_change handler, with each change going straight to the world.
  function onMultiBlockChange(packet) {
    if (st.paintings || !switches.on.fastBlockChanges) return mbc.call(this, packet);
    if (single === undefined) { single = !!bot.supportFeature("usesMultiblockSingleLong"); threeD = !!bot.supportFeature("usesMultiblock3DChunkCoords"); }
    const baseX = (threeD ? packet.chunkCoordinates.x : packet.chunkX) * 16, baseY = threeD ? packet.chunkCoordinates.y * 16 : 0, baseZ = (threeD ? packet.chunkCoordinates.z : packet.chunkZ) * 16;
    // rc.103: every record of one packet is in the same chunk column: look it up once.
    let column;
    for (let i = 0; i < packet.records.length; ++i) {
      const record = packet.records[i];
      let blockX, blockY, blockZ;
      if (single) { blockZ = (record >> 4) & 0x0f; blockX = (record >> 8) & 0x0f; blockY = record & 0x0f; }
      else { blockZ = record.horizontalPos & 0x0f; blockX = (record.horizontalPos >> 4) & 0x0f; blockY = record.y; }
      const x = baseX + blockX, y = baseY + blockY, z = baseZ + blockZ;
      if (column === undefined) column = typeof bot.world.getColumnAt === "function" ? bot.world.getColumnAt(new Vec3(x, y, z)) || null : null;
      putChange(bot, st, Vec3, x, y, z, single ? record >> 12 : record.blockId, column || undefined);
    }
  }
  c.removeListener("block_change", bc); c.on("block_change", onBlockChange);
  c.removeListener("multi_block_change", mbc); c.on("multi_block_change", onMultiBlockChange);
  c.torikFastChanges = true;
  return true;
}

function install(bot) {
  if (!bot || typeof bot.once !== "function") return;
  const wrap = () => { try { wrapBlockAt(bot); } catch {} try { wrapBlockChanges(bot); } catch {} };
  if (typeof bot.blockAt === "function") wrap(); else bot.once("inject_allowed", () => setImmediate(wrap));
}

module.exports = { install, wrapBlockAt, wrapBlockChanges, fingerprint, HANDLER_SHA1, KNOWN_LISTENERS, FORWARDER_SHA1, stats };
