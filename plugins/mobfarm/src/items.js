// What the mob farm bot keeps, selling, and getting rid of the rest at the AFK spot so it
// isn't picked up again: thrown in a direction / at a block (lava, void, cactus, a hopper),
// or shift-clicked into a container (hopper, chest, dropper, trash block).
const wait = ms => new Promise(r => setTimeout(r, ms));
const { pace } = require("./core-lib");   // bot speed (Settings → General)

// Tools, weapons, armour and gear always stay (the same rule as Drop inventory's home dumps).
const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots)$|^(shears|flint_and_steel|bow|crossbow|trident|mace|shield|elytra|totem_of_undying|fishing_rod|turtle_helmet|brush)$/;
const normId = s => String(s || "").trim().toLowerCase().replace(/^minecraft:/, "");
function keepMatcher(list) {
  const res = (list || []).map(normId).filter(Boolean)
    .map(p => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
  return name => res.some(re => re.test(normId(name)));
}
// keep(item) -> true for what never leaves the inventory.
function keeper(bot, cfg) {
  const kept = keepMatcher(cfg.keepItems), foods = bot.registry?.foodsByName || {};
  return item => GEAR.test(item.name) || kept(item.name) || (cfg.keepFood !== false && !!foods[item.name]);
}
const leftovers = (bot, keep) => bot.inventory.items().filter(i => !keep(i));
const count = items => items.reduce((n, i) => n + i.count, 0);
const isFull = (bot, freeSlots = 0) => (bot.inventory.emptySlotCount?.() ?? 1) <= freeSlots;

function closeAny(bot) { try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {} }

// Run the sell command and wait. A sell GUI that opens is closed again (many sell plugins
// sell on close). Returns { sold, before, after } counted in items that aren't kept.
async function sell(bot, cfg, keep, { nap = wait } = {}) {
  closeAny(bot);
  const before = count(leftovers(bot, keep));
  bot.chat(cfg.sellCommand);
  await nap(Math.max(500, cfg.sellWaitSeconds * 1000));
  if (bot.currentWindow) { closeAny(bot); await nap(800); }
  const after = count(leftovers(bot, keep));
  return { before, after, sold: Math.max(0, before - after) };
}

// Mineflayer yaw: 0 = north (-z), pi/2 = west (-x), pi = south (+z), -pi/2 = east (+x).
const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 };

// Drop one stack with the "Q" drop-key click (mode 4, button 1 = whole stack): no cursor.
// Mineflayer's toss (pick up, click outside) was unreliable on a test server (gathering).
async function dropStack(bot, item) {
  const amount = () => bot.inventory.items().filter(i => i.type === item.type).reduce((a, i) => a + i.count, 0);
  const before = amount();
  if (item.slot != null && typeof bot.clickWindow === "function") {
    try { await bot.clickWindow(item.slot, 1, 4); await pace(bot, "verify", 350); if (amount() < before) return before - amount(); } catch {}
  }
  try { await bot.tossStack(item); await pace(bot, "verify", 350); } catch {}
  return Math.max(0, before - amount());
}

// Throw the leftovers away from the bot: in a direction (aimed a little up, so they land
// a few blocks off) or at a block. Returns how many items went.
async function toss(bot, cfg, keep) {
  closeAny(bot);
  const yaw = bot.entity.yaw, pitch = bot.entity.pitch;
  if (cfg.discardDirection === "spot" && cfg.discardSpot) {
    const s = cfg.discardSpot, p = bot.entity.position;
    const target = { x: s.x + 0.5, y: s.y + 0.5, z: s.z + 0.5 };
    // Aim above a block that's further away so the throw reaches it.
    const flat = Math.hypot(target.x - p.x, target.z - p.z);
    await bot.lookAt(new (p.constructor)(target.x, target.y + Math.max(0, flat - 2) * 0.35, target.z), true);
  } else await bot.look(YAW[cfg.discardDirection] ?? 0, 0.35, true);
  let n = 0;
  for (const item of leftovers(bot, keep)) { n += await dropStack(bot, item); await pace(bot, "click", 120); }
  try { await bot.look(yaw, pitch, true); } catch {}
  return n;
}

// Shift-click the leftovers into the container at discardSpot (it must be in reach of the
// AFK spot). Returns how many items went.
async function intoContainer(bot, cfg, keep) {
  closeAny(bot);
  const s = cfg.discardSpot;
  const block = s && bot.blockAt(new (bot.entity.position.constructor)(s.x, s.y, s.z));
  if (!block || /^(air|cave_air|void_air)$/.test(block.name)) throw new Error(`no block at the discard spot ${s ? `${s.x}, ${s.y}, ${s.z}` : "(not set)"}`);
  const d = bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5));
  if (d > 5) throw new Error(`the discard ${block.name} is ${d.toFixed(1)} blocks away; it must be within reach of the AFK spot`);
  const before = count(leftovers(bot, keep));
  await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true);
  let w;
  const open = bot.openBlock ? bot.openBlock.bind(bot) : bot.openContainer.bind(bot);
  let t;
  try { w = await Promise.race([open(block), new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`the ${block.name} didn't open`)), 8000); })]); }
  finally { clearTimeout(t); }
  try {
    for (let round = 0; round < 3; round++) {
      const slots = [];
      for (let i = w.inventoryStart; i < w.inventoryEnd; i++) { const it = w.slots[i]; if (it && !keep(it)) slots.push(i); }
      if (!slots.length) break;
      const had = slots.reduce((a, i) => a + w.slots[i].count, 0);
      for (const i of slots) { await bot.clickWindow(i, 0, 1); await pace(bot, "click", 80); }
      await pace(bot, "verify", 600);
      let now = 0; for (let i = w.inventoryStart; i < w.inventoryEnd; i++) { const it = w.slots[i]; if (it && !keep(it)) now += it.count; }
      if (now >= had) break;   // full (a hopper fills fast) or the server ignored the clicks
    }
  } finally { try { bot.closeWindow(w); } catch {} await pace(bot, "window", 250); }
  return Math.max(0, before - count(leftovers(bot, keep)));
}

async function discard(bot, cfg, keep) {
  return cfg.discardMethod === "container" ? intoContainer(bot, cfg, keep) : toss(bot, cfg, keep);
}

module.exports = { keeper, keepMatcher, leftovers, count, isFull, sell, toss, intoContainer, discard, dropStack, YAW, GEAR };
