// Any other bot as the smelting bot (not the storage bot). It walks to the storage chests
// itself, takes the input and fuel, and hands each chest's live contents to the storage
// plugin (reportContents, storage 1.18.0+) before closing it, so the storage counts stay
// right. Clicks are checked against the server after every move (src/clicks.js, from the
// crafting plugin), since the storage plugin's own click code only works for the storage bot.
const { Vec3 } = require("vec3");
const clicks = require("./clicks");
const { openChest } = require("./chest-open");
const { openFurnace } = require("./furnace-open");
const wait = ms => new Promise(r => setTimeout(r, ms));
const { pace } = require("./core-lib");   // bot speed (Settings → General)
// Gear a smelting bot keeps (never dumped).
const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots)$|^(shears|flint_and_steel|bow|crossbow|trident|mace|shield|elytra|totem_of_undying|fishing_rod|turtle_helmet|brush)$/;
class Cancelled extends Error { constructor(m = "Cancelled") { super(m); this.cancelled = true; } }

function botOps({ ctx, S, cfg, bot, botId, log, isCancelled = () => false, isLive = () => true, delayMs = 250, open = null }) {
  if (!bot?.entity) throw new Error("The smelting bot is not in the world");
  if (typeof S.reportContents !== "function") throw new Error("A smelting bot that isn't the storage bot needs the storage plugin 1.18.0 or newer (it reports what it takes from each chest)");
  if (S.hasHold()) throw new Error("The storage bot has an unresolved transfer (Task Queue page); waiting");
  const check = () => { if (!isLive()) throw new Cancelled("The smelting bot disconnected"); if (isCancelled()) throw new Cancelled(); };
  const isFood = it => !!bot.registry?.foodsByName?.[it.name] && clicks.plain(it);

  // Walking with retries and holding something harmless: shared helpers in core (rc.27).
  const hands = require("./core-lib")("hands");
  const holdSafe = () => hands.holdSafe(bot, { isFood: (b, it) => isFood(it) });
  const walk = hands.walker(bot);
  const navigate = (b, goal, { description } = {}) => walk(goal, description);
  async function openBox(chest, label, force = false) {
    await holdSafe(); if (!force) check();
    if (open) return open(bot, chest, label);   // tests
    return openChest(bot, new Vec3(chest.x, chest.y, chest.z), { goals: ctx.bot.goals, walk, label: `${label} at ${chest.x}, ${chest.y}, ${chest.z}`,
      say: (t, kind) => { if (kind === "alert") ctx.bots.notify(botId, `Smelting: ${t}`, "alert"); } });
  }
  async function close(w) { try { if (bot.currentWindow === w) bot.closeWindow(w); } catch {} await pace(bot, "window", 300); }
  const report = (chest, w) => {
    try { if (bot.currentWindow === w) S.reportContents(chest.id, w.slots.slice(0, w.inventoryStart).filter(Boolean), { by: "smelting", registry: bot.registry }); }
    catch (e) { log("warn", `Couldn't update the storage counts for ${chest.detected_name || chest.name}: ${e.message}`); }
  };

  return {
    bot, botId, kind: "bot", S,
    check, sleep: async ms => { check(); await wait(ms); check(); }, isCancel: e => !!e?.cancelled,
    fp: i => i ? `${i.name}|${clicks.plain(i) ? "plain" : "custom"}` : null,
    async prepare() { check(); },
    // Take `count` plain `name` from storage chests (or the chosen chests), nearest first.
    async withdraw(name, count, { chestIds = null } = {}) {
      let taken = 0; const seen = new Set(), chests = [];
      for (let visits = 0; taken < count && visits < 40; visits++) {
        check();
        if (S.hasHold()) throw new Error("the storage bot has an unresolved transfer (Task Queue page)");
        const pool = new Map();
        for (const r of S.sources(name, { plain: true, chestIds })) if (!seen.has(r.chest.id)) pool.set(r.chest.id, r.chest);
        if (!pool.size) break;
        const me = bot.entity.position;
        const chest = [...pool.values()].sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z) - Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z))[0];
        seen.add(chest.id);
        const label = chest.detected_name || chest.name;
        let w;
        try { w = await openBox(chest, label); }
        catch (e) { if (e.cancelled) throw e; log("warn", `Couldn't open ${label}: ${e.message}`); continue; }
        let got = 0;
        try {
          const c = clicks.create(bot, w, { delayMs, log, check });
          await c.sync();
          for (let s = 0; s < w.inventoryStart && taken + got < count; s++) {
            for (let tries = 0; tries < 6 && taken + got < count; tries++) {
              const it = w.slots[s];
              if (!it || it.name !== name || !clicks.plain(it)) break;
              if (!c.emptyInv().length && !c.inv().some(x => w.slots[x]?.name === name && w.slots[x].count < (it.stackSize || 64))) break;
              const left = count - taken - got;
              const moved = it.count > left ? await c.takeExact(s, left) : await c.shift(s);
              got += moved;
              if (!moved) break;
            }
          }
        } finally { report(chest, w); await close(w); }
        taken += got;
        if (got) chests.push({ id: chest.id, name: label, taken: got });
      }
      return { taken, short: count - taken, chests };
    },
    async openFurnace(f) {
      const w = await openFurnace(bot, f, { navigate, goals: ctx.bot.goals, selectSafeHand: holdSafe, check, log });
      await pace(bot, "window", 300);
      const c = clicks.create(bot, w, { delayMs, log, check });
      await c.sync();
      return {
        w,
        async takeOutput() {
          const got = {};
          for (let tries = 0; tries < 4 && w.slots[2]; tries++) { const name = w.slots[2].name; const n = await c.shift(2); if (n) got[name] = (got[name] || 0) + n; else break; }
          return got;
        },
        async put(slot, name, n) {
          const before = w.slots[slot]?.name === name ? w.slots[slot].count : 0;
          if (w.slots[slot] && w.slots[slot].name !== name) return 0;
          // Count what left the bot's own slots too: fuel put into a furnace with input waiting
          // lights straight away, so the fuel slot can read empty right after the put.
          const mine = () => w.slots.slice(w.inventoryStart ?? 3).reduce((t, i) => t + (i?.name === name ? i.count : 0), 0);
          const had = mine();
          const holds = await c.fill(slot, [name], before + n);
          const inSlot = Math.max(0, (w.slots[slot]?.name === name ? holds : 0) - before);
          return Math.max(inSlot, Math.min(n, Math.max(0, had - mine())));
        },
        stuck: () => !!w.selectedItem,
        async close() { await close(w); }
      };
    },
    // Everything but keep(item, slot) into the dumpchest, then tell storage what it holds.
    async deposit(keep, { force = false } = {}) {
      const chest = S.dropoffChest(bot, cfg.dumpChestName);
      if (!chest) throw new Error(S.basic ? "no chest to put things into. Pick one on the Your chests page" : `no Drop-Off chest named "${cfg.dumpChestName}"`);
      const label = chest.detected_name || chest.name;
      const w = await openBox(chest, label, force);
      let stored = 0, left = 0;
      try {
        const c = clicks.create(bot, w, { delayMs, log, check: () => {} });
        await c.sync();
        for (let i = 9; i <= 44; i++) {
          const s = w.inventoryStart + (i - 9);
          const it = w.slots[s];
          if (!it || keep(it, i) || GEAR.test(it.name)) continue;
          const n = it.count;
          const got = await c.shift(s);
          if (w.slots[s]?.name === it.name && w.slots[s].count >= n) left += n; else stored += n;
          void got;
        }
      } finally { report(chest, w); await close(w); }
      return { stored, left, chest: label };
    },
    async fallback() {},
    live: () => isLive(),
    windowOpen: () => false
  };
}
module.exports = { botOps, GEAR, Cancelled };
