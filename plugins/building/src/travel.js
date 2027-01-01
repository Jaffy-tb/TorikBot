// Trips between a build and the rest of the world: over to another of our own bots with /tpa, to the
// storage chests, and out of the End (or the Nether) for raw materials. A bot with its home at the
// build comes back with /home, so everything here is about getting away from it.
// /tpa is only ever sent to our own bots, and an accept only goes out for one of ours, by name.
const { Vec3 } = require("vec3");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BLOCKS = /^(cobblestone|cobbled_deepslate|dirt|stone|deepslate|netherrack|end_stone|end_stone_bricks|blackstone|tuff|andesite|diorite|granite)$/;
// What is only found in one world. Anything else is looked for in the overworld.
const NATIVE = { the_end: /^end_stone$|^chorus_|^dragon_/, the_nether: /nether|quartz|glowstone|^soul_|basalt|blackstone|magma|crimson|warped|shroomlight|ancient_debris/ };
const native = item => Object.keys(NATIVE).find(w => NATIVE[w].test(item)) || "overworld";
const fill = (cmd, name) => cmd.replace(/\{name\}/g, name);

// live: Map bot id -> Mineflayer bot, chests(): enabled storage chests, first: ids to ask first (storage bots)
const CROWD = 3;
function createTravel({ live = new Map(), chests = () => [], first = () => [], lib, log = () => {}, goals = null, scale = 1 }) {
  const letting = new Set();   // bots that let another one in right now, one at a time
  const nap = ms => sleep(ms * scale);
  const worldOf = b => lib("teleport").worldOf(b) || "overworld", away = (b, p) => Math.hypot(p.x - b.entity.position.x, p.y - b.entity.position.y, p.z - b.entity.position.z);
  const chestAt = (b, c) => /chest|barrel|shulker_box/.test(b.blockAt?.(new Vec3(c.x, c.y, c.z))?.name || "");
  // Does this bot really stand by the chests? Coordinates alone don't tell: another world has the same ones.
  const byStorage = (b, r = 64) => !!b?.entity && chests().some(c => away(b, c) <= r && chestAt(b, c));
  // Which world the chests are in, once a bot of ours has been seen beside them.
  const seenAt = { at: 0, world: null };
  function storageWorld() {
    if (Date.now() - seenAt.at > 10000) { seenAt.at = Date.now(); const b = [...live.values()].find(b => byStorage(b)); if (b) seenAt.world = worldOf(b); }
    return seenAt.world || "overworld";
  }
  const calm = b => !!b?.entity && !b.torikHold && b.health !== 0;
  const cutOff = id => { const b = live.get(id); return !!(b && b.torikAlone?.()); };
  function depots(id) {
    if (cutOff(id)) return [];   // a crew on its own asks nobody outside it
    const order = first(); return [...live].filter(([k, b]) => k !== id && !b.torikToStorage && !b.torikAlone?.() && calm(b) && b.username && byStorage(b))
      .sort(([a], [b]) => (order.includes(a) ? 0 : 1) - (order.includes(b) ? 0 : 1)).map(([k, b]) => ({ id: k, bot: b, name: b.username }));
  }
  // The ground under a fresh landing has to be there before anything else makes sense.
  async function settle(bot) {
    try { await Promise.race([bot.waitForChunksToLoad?.(), nap(8000)]); } catch {}
    for (let i = 0; i < 20 && bot.entity && bot.entity.onGround === false; i++) await nap(250);
  }

  // Over to another of our bots. True when it stands beside it.
  // host.there(): whether it still is where it is wanted. A bot that left meanwhile takes the visitor along to wherever it is.
  async function visit(bot, id, host, s, { interrupted = () => false, say = () => {}, close = false } = {}) {   // close: also to one that is right there
    const here = () => calm(host.bot) && (!live.has(host.id) || live.get(host.id) === host.bot) && host.there?.() !== false;
    const near = () => !!bot.entity && !!host.bot.entity && worldOf(bot) === worldOf(host.bot) && bot.entity.position.distanceTo(host.bot.entity.position) <= 24;
    if (near() && !close) return true;
    for (let i = 0; letting.has(host.id); i++) { if (interrupted() || i > 360) return false; await nap(250); }
    letting.add(host.id);
    try {
      await lib("teleport").standStill(bot, { interrupted }); if (interrupted() || !bot.entity || !here()) return false;
      const from = bot.entity.position.clone(), world = worldOf(bot), T = lib("teleport"), cmd = fill(s.tpaCommand, host.name), ok = fill(s.acceptCommand, bot.username);
      say(`asking ${host.name} to let it teleport over`);
      T.send(bot, cmd); await nap(1500);
      if (!here() || interrupted() || T.missing(bot, cmd)) return false;
      T.send(host.bot, ok);
      for (let i = 0; i < (s.returnWaitSeconds + 10) * 4; i++) {
        if (interrupted() || !bot.entity || T.missing(bot, cmd) || T.missing(host.bot, ok)) return false;
        if (bot.entity.position.distanceTo(from) >= (close ? 1.5 : 8) || worldOf(bot) !== world) break;
        await nap(250);
      }
      await nap(1000); await settle(bot); return near() && !(close && bot.entity.position.distanceTo(from) < 1.5);
    } finally { letting.delete(host.id); }
  }
  async function toStorage(bot, id, s, io = {}) {
    if (cutOff(id)) return false; if (byStorage(bot)) return true;
    for (const h of depots(id).slice(0, 3)) { if (io.interrupted?.()) return false; if (await visit(bot, id, h, s, io) && byStorage(bot, 96)) return true; }
    // Nobody there to let it in: on foot, when the chests are in this world and near enough.
    const max = s.hikeMax ?? 5000, near = worldOf(bot) === storageWorld() && chests().slice().sort((a, b) => away(bot, a) - away(bot, b))[0];
    if (near && away(bot, near) <= max) { io.say?.("walking to the chests"); await lib("hike").hike(bot, near, { within: 24, limit: max + 200, interrupted: io.interrupted, goals }); return !!bot.entity && byStorage(bot, 96); }
    return false;
  }

  // ---- Out of the End
  const blocks = (bot, name, dist) => { const t = bot.registry.blocksByName[name]?.id; if (t === undefined) return []; const o = { matching: [t], point: bot.entity.position, maxDistance: dist, count: 64 }; return (lib("finder").findBlocks(bot, o) || []).sort((a, b) => away(bot, a) - away(bot, b)); };
  const open = (bot, p) => { const b = bot.blockAt(p); return !!b && b.boundingBox === "empty" && !/lava|fire/.test(b.name); }, solid = (bot, p) => bot.blockAt(p)?.boundingBox === "block";
  function walker(bot, interrupted) {
    const { Movements } = require("mineflayer-pathfinder"), go = lib("hands").walker(bot);
    return async (goal, what, ms) => {
      const m = new Movements(bot), before = bot.pathfinder.movements; m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; m.allowParkour = false; m.maxDropDown = 3;
      let t; bot.pathfinder.setMovements(m);
      try { await Promise.race([go(goal, what, ms), new Promise((_, no) => { t = setInterval(() => { if (interrupted()) { bot.pathfinder.setGoal(null); no(new Error("interrupted")); } }, 250); })]); } finally { clearInterval(t); try { bot.pathfinder.setMovements(before); } catch {} }
    };
  }
  const ticks = async (bot, n) => { for (let i = 0; i < n; i++) await new Promise(done => { const t = setTimeout(fin, 200); function fin() { clearTimeout(t); bot.removeListener("physicsTick", fin); done(); } bot.once("physicsTick", fin); }); };
  // Straight up on blocks it carries, until the feet are at height y.
  async function climb(bot, y, interrupted) {
    for (let n = 0; n < 40 && bot.entity.position.y < y - 0.01; n++) {
      if (interrupted()) throw new Error("interrupted");
      const p = bot.entity.position, under = bot.blockAt(new Vec3(Math.floor(p.x), Math.ceil(p.y - 0.01) - 1, Math.floor(p.z))), it = bot.inventory.items().find(i => BLOCKS.test(i.name));
      if (!it) throw new Error("no blocks left to climb on"); if (!solid(bot, under.position)) throw new Error("nothing to stand on");
      if (bot.heldItem?.name !== it.name) await bot.equip(it, "hand");
      const top = under.position.y + 1, was = bot.blockAt(under.position.offset(0, 1, 0))?.stateId; await bot.look(bot.entity.yaw, -Math.PI / 2, true); await ticks(bot, 1);
      bot.setControlState("jump", true);
      try { for (let i = 0; i < 12 && bot.entity.position.y < top + 1; i++) await ticks(bot, 1); if (bot.entity.position.y < top + 1) throw new Error("no room to jump"); bot._genericPlace(under, new Vec3(0, 1, 0), { forceLook: "ignore", swingArm: "right" }).catch(() => {}); }
      finally { bot.setControlState("jump", false); }
      for (let i = 0; i < 20 && !(bot.entity.onGround && bot.blockAt(under.position.offset(0, 1, 0))?.stateId !== was); i++) await ticks(bot, 1);
    }
  }
  // The gateway's opening is one block high, so nobody can walk in: an ender pearl has to fly in.
  async function throughGateway(bot, { interrupted }) {
    const gate = blocks(bot, "end_gateway", 128)[0]; if (!gate) throw new Error("no gateway in sight");
    if (!bot.inventory.items().some(i => i.name === "ender_pearl")) throw new Error("going through a gateway takes an ender pearl, and it has none");
    const feet = gate.y - 1, spots = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const d of [4, 3, 5]) {
      const x = gate.x + dx * d, z = gate.z + dz * d; let y = feet; while (y > feet - 30 && open(bot, new Vec3(x, y - 1, z))) y--;
      if (!solid(bot, new Vec3(x, y - 1, z)) || !open(bot, new Vec3(x, feet + 1, z)) || !open(bot, new Vec3(x, feet, z))) continue;
      let clear = true; for (let k = 2; k < d; k++) if (!open(bot, new Vec3(gate.x + dx * k, gate.y, gate.z + dz * k))) clear = false;
      if (clear) spots.push({ x, y, z, up: feet - y });
    }
    spots.sort((a, b) => a.up - b.up); let last = "no place to throw from";
    for (const s of spots.slice(0, 4)) try {
      await walker(bot, interrupted)(new goals.GoalBlock(s.x, s.y, s.z), "the gateway", 90000); await climb(bot, feet, interrupted);
      const from = bot.entity.position.clone();
      for (let n = 0; n < 3; n++) {
        const pearl = bot.inventory.items().find(i => i.name === "ender_pearl"); if (!pearl) throw new Error("out of ender pearls");
        await bot.equip(pearl, "hand"); await bot.lookAt(new Vec3(gate.x + 0.5, gate.y + 0.6, gate.z + 0.5), true); await ticks(bot, 2); bot.activateItem();
        for (let i = 0; i < 40 && !interrupted(); i++) { await nap(250); if (!bot.entity) return; if (bot.entity.position.distanceTo(from) > 64) { await settle(bot); return; } if (n < 2 && i > 12 && bot.entity.position.distanceTo(from) < 0.5) break; }
      }
      throw new Error("the pearl didn't get it through");
    } catch (e) { last = e.message; if (interrupted()) break; }
    throw new Error(`couldn't get through the gateway: ${last}`);
  }
  // On the middle island: the way out opens once the dragon has been beaten.
  async function throughPortal(bot, { interrupted }) {
    const go = walker(bot, interrupted);
    if (Math.hypot(bot.entity.position.x, bot.entity.position.z) > 24) await go(new goals.GoalNearXZ(0, 0, 12), "the middle island", 180000);
    const p = blocks(bot, "end_portal", 48)[0]; if (!p) throw new Error("the way out in the middle isn't open, the dragon still has to be beaten");
    try { await go(new goals.GoalNear(p.x, p.y, p.z, 0), "the way out", 60000); } catch (e) { if (worldOf(bot) === "the_end") throw e; }
    for (let i = 0; i < 60 && bot.entity && worldOf(bot) === "the_end" && !interrupted(); i++) await nap(250);
  }

  // From the End or the Nether to the overworld. The way that worked last time goes first. memo is kept by the
  // build, so its bots learn from each other. One that failed rests for that bot alone, for a minute first, then twice
  // as long each time: most servers make a player wait between two teleports, and any of them goes wrong now and then
  // (one bad /rtp kept seven bots waiting for half an hour). It rests for all only after CROWD
  // different bots in a row were taken somewhere else by it, five minutes and then longer, or when the server lacks the command.
  // -> { ok, how, landed: at a random place, ready to gather, why }
  async function toOverworld(bot, id, s, { interrupted = () => false, say = () => {}, memo = {}, home = null } = {}) {
    const out = () => !!bot.entity && worldOf(bot) === "overworld"; if (out()) return { ok: true, how: null, landed: false };
    const cmd = (command, waitMs) => async () => { if (!command) throw new Error("not set"); if (!await lib("teleport").teleportStill(bot, command, { waitMs, minDistance: 32, interrupted })) throw Object.assign(new Error("it didn't go through"), { lacks: !!lib("teleport").missing?.(bot, command) }); await settle(bot); for (let i = 0; i < 20 && !out() && !interrupted(); i++) await nap(250); if (!out()) throw Object.assign(new Error("it doesn't lead out of there"), { nowhere: true }); };   // the new world can come a moment after the jump
    const wait = (s.returnWaitSeconds + 15) * 1000 * scale, ways = [
      { name: s.rtpCommand, landed: true, go: cmd(s.rtpCommand, wait) },
      ...(home ? [{ name: home, go: cmd(home, wait) }] : []),
      { name: "teleporting to a bot at the chests", go: async () => { const hosts = depots(id); if (!hosts.length) throw new Error("no bot of yours stands at the chests"); for (const h of hosts.slice(0, 2)) if (await visit(bot, id, h, s, { interrupted, say }) && out()) return; throw new Error("it didn't go through"); } },
      { name: "the gateway", go: async () => {
        if (worldOf(bot) !== "the_end") throw new Error("there is none here");
        if (Math.hypot(bot.entity.position.x, bot.entity.position.z) > 400) await throughGateway(bot, { interrupted });
        await throughPortal(bot, { interrupted }); await settle(bot); if (!out()) throw new Error("it didn't come out in the overworld");
      } },
      { name: s.spawnCommand, go: cmd(s.spawnCommand, wait) }
    ].filter(w => w.name);
    const bad = memo.bad ||= new Map(), row = memo.row ||= new Map(), idle = (memo.idle ||= new Map()).get(id) || memo.idle.set(id, new Map()).get(id), t = Date.now(), ready = ways.filter(w => (bad.get(w.name)?.until || 0) < t && (idle.get(w.name)?.until || 0) < t), why = [];
    for (const w of ready.sort((a, b) => (b.name === memo.good) - (a.name === memo.good))) {
      if (interrupted() || !bot.entity) return { ok: false, why: "interrupted" };
      say(`leaving with ${w.name}`);
      try { await w.go(); if (!out()) throw new Error("still there"); memo.good = w.name; idle.delete(w.name); bad.delete(w.name); row.delete(w.name); log("info", `out with ${w.name}`); return { ok: true, how: w.name, landed: !!w.landed }; }
      catch (e) { if (interrupted() || !bot.entity) return { ok: false, why: "interrupted" }; if (out()) return { ok: true, how: w.name, landed: !!(w.landed && e.nowhere) }; why.push(`${w.name}: ${e.message}`);
        const n = (idle.get(w.name)?.n || 0) + 1; idle.set(w.name, { n, until: Date.now() + Math.min(30, 2 ** (n - 1)) * 60000 * scale, why: e.message });
        const who = row.get(w.name) || row.set(w.name, new Set()).get(w.name); if (e.nowhere) who.add(id);
        if (e.lacks || who.size >= CROWD) { const times = (bad.get(w.name)?.times || 0) + 1; bad.set(w.name, { times, until: Date.now() + (e.lacks ? 30 : Math.min(30, 5 * 2 ** (times - 1))) * 60000 * scale, why: e.message }); row.delete(w.name); if (memo.good === w.name) memo.good = null; }
        log("info", `couldn't get out with ${w.name}: ${e.message}`); }
    }
    return { ok: false, why: (why.length ? why : [...bad, ...idle].map(([n, b]) => `${n}: ${b.why}`)).join("; ") || "no way out" };
  }
  const walk = (bot, goal, what, ms, interrupted = () => false) => walker(bot, interrupted)(goal, what, ms);
  return { visit, depots, byStorage, storageWorld, toStorage, toOverworld, settle, letting, worldOf, walk };
}
module.exports = { createTravel, native };
