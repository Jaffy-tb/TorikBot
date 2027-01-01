// Drops on the ground: which are ours, going to get them, and counting what was picked up.
const { Interrupt, between, ask } = require("./util");
const { stacks } = require("./pack");

function itemOf(bot, entity) {
  const item = ask(() => entity.getDroppedItem?.());
  if (item?.name) return { name: item.name, count: item.count || 1 };
  // Newer servers send the stack in a form the library doesn't always read.
  for (const m of Object.values(entity.metadata || {})) {
    if (!m || typeof m !== "object") continue;
    const id = m.itemId ?? m.blockId ?? m.id, name = bot.registry?.items?.[id]?.name;
    if (name) return { name, count: m.itemCount ?? m.count ?? 1 };
  }
  return null;
}
const isDrop = e => !!e && (e.name === "item" || e.name === "Item" || e.displayName === "Item");

// tunnel(aim, options): dig a short way to a drop, step by step (see burrow.js).
function createLoot({ bot, run, cfg, goals, legs, tunnel, safe = () => true, theirs = () => false, isWanted, onPickup }) {
  const seen = new Map();          // entity id -> { entity, since, tries }
  const piles = [];                // where thrown junk landed
  const digs = [], throws = [];    // where this bot broke blocks and threw things lately
  let pickups = 0, counts = new Map(), timer = null;
  const tally = () => { const c = new Map(); for (const i of stacks(bot)) c.set(i.name, (c.get(i.name) || 0) + i.count); return c; };
  const recent = (list, ms) => { while (list.length && Date.now() - list[0].at > ms) list.shift(); return list; };

  const appeared = e => { if (isDrop(e) && !seen.has(e.id)) seen.set(e.id, { entity: e, since: Date.now(), tries: 0 }); };
  const gone = e => seen.delete(e.id);
  const collected = (who, e) => {
    if (who !== bot.entity && who?.id !== bot.entity?.id) return;
    pickups++; seen.delete(e.id);
    const item = itemOf(bot, e);
    if (item) { counts.set(item.name, (counts.get(item.name) || 0) + item.count); onPickup(item.name, item.count); return; }
    // Unreadable: see what the inventory gained since the last look.
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const before = counts; counts = tally();
      for (const [n, c] of counts) if (c > (before.get(n) || 0)) onPickup(n, c - (before.get(n) || 0));
    }, 300);
    timer.unref?.();
  };
  counts = tally();
  for (const e of Object.values(bot.entities || {})) appeared(e);
  bot.on("itemDrop", appeared); bot.on("entityGone", gone); bot.on("playerCollect", collected);

  function ours(entry) {
    const e = entry.entity; if (!e.position || entry.tries >= 2 || !safe(e.position) || bot.entities && bot.entities[e.id] !== e) return false;
    if (between(e.position, bot.entity.position) > cfg.searchRadius || theirs(e.position, entry.since)) return false;
    const item = itemOf(bot, e);
    if (item) return isWanted(item.name);
    return recent(digs, 60000).some(d => between(d.p, e.position) <= 4) && !recent(throws, 300000).some(t => between(t.p, e.position) <= 6);
  }
  const waiting = () => { const out = []; for (const entry of seen.values()) if (ours(entry)) out.push(entry); return out; };

  return {
    pickups: () => pickups,
    remember() { if (!timer) counts = tally(); },
    dug: p => { digs.push({ p, at: Date.now() }); if (digs.length > 200) digs.shift(); },
    threw(side) {
      const p = bot.entity.position.clone(), far = side ? Math.min(3.3, side.room + 0.3) : 0; throws.push({ p, at: Date.now() });
      if (side) piles.push({ p: p.offset(-Math.sin(side.yaw) * far, 0, -Math.cos(side.yaw) * far), at: Date.now() });
    },
    // Extra cost of stepping somewhere: walking over thrown junk picks it all up again. It lies there for five minutes.
    pileCost(c) {
      if (!piles.length) return 0;
      for (const { p } of recent(piles, 300000)) if (Math.abs(c.x + 0.5 - p.x) < 2.3 && Math.abs(c.z + 0.5 - p.z) < 2.3 && c.y - p.y < 2 && p.y - c.y < 2.5) return 6;
      return 0;
    },
    // Would unwanted things on the ground jump into every slot that gets free here?
    onPile() {
      const me = bot.entity.position; let n = 0;
      for (const { entity: e, since } of seen.values()) {
        if (!e.position || Date.now() - since < 2500 || Math.abs(e.position.x - me.x) > 1.6 || Math.abs(e.position.z - me.z) > 1.6 || Math.abs(e.position.y - me.y) > 1.6) continue;
        const item = itemOf(bot, e); if (item && !isWanted(item.name)) n += item.count;
      }
      return n >= 32;
    },
    // Worth going now: nothing else in reach, or one has been lying there for a while. A vein is
    // finished first: most of its drops are then picked up in one go.
    due(idle, room = () => true, ms = 15000) { const w = waiting().filter(x => room(itemOf(bot, x.entity)?.name)); return w.length > 0 && (idle || w.some(x => Date.now() - x.since > ms)); },
    async collect({ room, mayDig, fallFrom = () => 0 }) {
      for (let i = 0; i < 24; i++) {
        run.check();
        const me = bot.entity.position;
        const next = waiting().filter(x => room(itemOf(bot, x.entity)?.name)).sort((a, b) => between(a.entity.position, me) - between(b.entity.position, me))[0];
        if (!next) return;
        next.tries++;
        const p = next.entity.position.floored(), before = pickups;
        const goal = new goals.GoalNear(p.x, p.y, p.z, 1), there = () => next.entity.position, lying = () => pickups === before && seen.has(next.entity.id);
        const close = () => { const e = there(), at = bot.entity.position, up = e.y - at.y; return Math.abs(e.x - at.x) < 1.2 && Math.abs(e.z - at.z) < 1.2 && up > -0.4 && up < 1.9; };
        if (!close() && mayDig() && between(p, me) < 8) {
          try { await tunnel({ left: c => { const e = there().floored(); return Math.abs(c.x - e.x) + Math.abs(c.y - e.y) + Math.abs(c.z - e.z); }, done: () => !lying() || close() }, { maxSteps: 10 }); }
          catch (e) { if (!e.needsTool) throw e; }   // there may be a way to walk
        }
        // It can be picked up half a second after it dropped.
        for (let w = 0; w < 12 && close() && lying(); w++) await run.pause(50);
        if (!lying()) continue;
        if (!close()) try { await legs.walk(goal, { ms: 15000, think: 800 }); }
        catch (e) {
          if (e instanceof Interrupt) throw e;
          if (mayDig() && between(p, bot.entity.position) < 24) { try { await legs.walk(goal, { kind: "work", ms: 15000, think: 1000 }); } catch (e2) { if (e2 instanceof Interrupt) throw e2; } }
        }
        // Close by now: step right onto it if it hasn't come along yet. Not over an edge.
        const edge = () => { const at = bot.entity.position, e = there(); return [0.4, 0.7, 1].some(f => fallFrom(at.offset((e.x - at.x) * f, 0.2, (e.z - at.z) * f)) > 3); };
        for (let w = 0; w < 4 && pickups === before && seen.has(next.entity.id); w++) {
          if (between(next.entity.position, bot.entity.position) < 2.5 && !edge()) await legs.push(next.entity.position.offset(-0.5, 0, -0.5), () => pickups > before, { ms: 300, jump: false });
          else break;
        }
      }
    },
    stop() { clearTimeout(timer); bot.removeListener("itemDrop", appeared); bot.removeListener("entityGone", gone); bot.removeListener("playerCollect", collected); seen.clear(); }
  };
}
module.exports = { createLoot, itemOf };
