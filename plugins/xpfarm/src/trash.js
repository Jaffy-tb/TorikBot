// Mob grinder drops (the owner, 2026-12-14): run the server's /trash, which opens a trash window,
// and shift-click ONLY the listed mob drops (default rotten flesh) into it. Only plain items
// (no name, lore or custom data: a test server has reskinned custom items) that drops.js calls a
// mob drop ever move; the bot's own gear, food and everything else stay. Closing the window empties it.
const lib = require("./core-lib");
const drops = require("./drops");
// `d` = { own, making }: what the bot brought along (drops.tracker) and pieces of a kit order.
const picked = (bot, c, d, items = bot.inventory.items()) => drops.pick(bot, c, items, d?.own, d?.making);
const sum = items => items.reduce((n, it) => n + it.count, 0);
// When (the owner): once one drop is close to a full stack (trashAt, default 60 of 64), so each
// /trash clears a whole stack; or earlier if the inventory is nearly full anyway, or when
// several pieces of mob gear have piled up (each takes a slot).
// unsold: item names the server wouldn't trash or buy lately; they wait until it gets crowded.
const free = bot => bot.inventory.emptySlotCount?.() ?? 36;
const crowded = (bot, c) => free(bot) <= Math.max(c.trashWhenFree, 4);
function due(bot, c, d, { unsold = new Set() } = {}) {
  if (!c.trash) return false;
  const all = picked(bot, c, d), list = all.filter(it => !unsold.has(it.name)), per = {};
  for (const it of list) if (!drops.isGear(it)) per[it.name] = (per[it.name] || 0) + it.count;
  if (Math.max(0, ...Object.values(per)) >= c.trashAt || list.filter(drops.isGear).length >= drops.GEAR_PIECES) return true;
  // Crowded with things nobody takes: only once they fill a few slots, or the trip clears nothing.
  return (list.length > 0 && free(bot) <= c.trashWhenFree) || (all.length >= 3 && all.length > list.length && crowded(bot, c));
}
// A test for one item, in any window: is it one of the drops to get rid of right now?
function matcher(bot, c, d) {
  const out = picked(bot, c, d), keep = bot.inventory.items().filter(it => !out.includes(it));
  const key = it => drops.isGear(it) ? drops.sign(it, bot.registry) + (drops.junkGear(it, d?.own || drops.nothing(), bot.registry) ? "|junk" : "") : it.name + (lib("clicks").plain(it) ? "" : "|custom");
  const stay = new Set(keep.map(key)), go = new Set(out.map(key).filter(k => !stay.has(k)));
  return it => !!it && go.has(key(it));
}

// 1.5.1: the server's answer when the bot may not use the command ("Opening the trash bin anywhere
// comes with a rank or as its own perk at ..."). Remembered on the connection, so every farm turn
// of this bot knows, and it is asked again only after a reconnect.
const REFUSED = /trash.*\b(rank|perk|permission)\b|(don't|do not) have (permission|access)/i;
const refused = (bot, c) => bot.torikNoTrash === c.trashCommand;
// Resolves the number of items trashed, or throws with the reason.
async function trash(bot, c, d, { nap = ms => new Promise(r => setTimeout(r, ms)), say = () => {} } = {}) {
  try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
  const before = left(bot, c, d);
  if (!before) return 0;
  let w, t, onOpen, onChat;
  try {
    w = await new Promise((resolve, reject) => {
      onOpen = win => resolve(win);
      bot.once("windowOpen", onOpen);
      onChat = text => { if (REFUSED.test(String(text))) { bot.torikNoTrash = c.trashCommand; reject(new Error(`this bot isn't allowed to use ${c.trashCommand}`)); } };
      bot.on?.("messagestr", onChat);
      t = setTimeout(() => reject(new Error(`${c.trashCommand} didn't open a window within 6 s`)), 6000);
      bot.chat(c.trashCommand);
    });
  } finally { clearTimeout(t); bot.removeListener?.("windowOpen", onOpen); bot.removeListener?.("messagestr", onChat); }
  try {
    await lib.pace(bot, "window", 300);
    const start = w.inventoryStart ?? (w.slots.length - 36), end = w.inventoryEnd ?? w.slots.length;
    for (let round = 0; round < 3; round++) {
      // Worked out again every round, from the window's own copies of the stacks.
      const out = new Set(picked(bot, c, d, w.slots.slice(start, end)));
      const slots = [];
      for (let i = start; i < end; i++) if (w.slots[i] && out.has(w.slots[i])) slots.push(i);
      if (!slots.length) break;
      for (const i of slots) { await bot.clickWindow(i, 0, 1); await lib.pace(bot, "click", 120); }
      await lib.pace(bot, "verify", 500);
      const still = slots.filter(i => w.slots[i]).length;
      lib.report(bot, still < slots.length ? "click-ok" : "click-ignored");
      if (still >= slots.length) { say(`the trash window ignored the clicks (${still} stacks left)`); break; }
    }
  } finally {
    try { bot.closeWindow(w); } catch {}
    await lib.pace(bot, "window", 400);
  }
  return Math.max(0, before - left(bot, c, d));
}
// Fallback 1 (the owner, 2026-12-15): hold each listed drop and run /sell hand. An item the
// server doesn't take is skipped and the others still go; after two different ones it stops
// (the command isn't there). Resolves { sold, refused } (refused = the first one's reason, or null).
async function sellHand(bot, c, d, { say = () => {} } = {}) {
  try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
  const slots = () => bot.inventory.slots;
  let sold = 0, refused = null, changed = 0;
  const skip = new Set();
  for (let guard = 0; guard < 40; guard++) {
    const it = picked(bot, c, d).find(i => !skip.has(i.name));
    if (!it) return { sold, refused };
    // Into the hand: a hotbar slot already holding it, else an empty one, else one without gear.
    let hb = it.slot >= 36 && it.slot <= 44 ? it.slot - 36 : -1;
    if (hb < 0) {
      for (let i = 0; i < 9 && hb < 0; i++) if (!slots()[36 + i]) hb = i;
      for (let i = 8; i >= 0 && hb < 0; i--) if (!/(_sword|_axe|_pickaxe|_shovel|_hoe)$|^(mace|trident|totem_of_undying)$/.test(slots()[36 + i]?.name || "")) hb = i;
      if (hb < 0) hb = 8;
      await bot.clickWindow(it.slot, hb, 2);   // number-key swap, no cursor
      await lib.pace(bot, "click", 250);
    }
    const still = await lib("hands").steady(bot, hb);   // 1.5.9: or the server sells what was in the hand before
    const held = bot.inventory.slots[36 + hb];
    if (held?.name !== it.name) return { sold, refused: "couldn't get the drop into the hand" };
    // 1.5.2 (2026-12-27, after a Red Matter Pickaxe was found on the ground): checked in the same
    // tick as the command, so nothing else can change the hand in between: the selected slot is
    // still the one chosen, and its stack is a plain one that pick() lists. Red Matter and other
    // custom items are never plain, so /sell hand can never take them, whatever another plugin
    // did to the hand meanwhile.
    if (!still || bot.quickBarSlot !== hb || bot.inventory.slots[36 + bot.quickBarSlot] !== held || !lib("clicks").plain(held)
      || !picked(bot, c, d).some(p => p.slot === 36 + hb && p.name === held.name)) if (++changed < 3) continue; else return { sold, refused: refused || `the hand changed before ${c.sellHandCommand}, or the server didn't answer; nothing sold` };
    const before = held.count;
    bot.chat(c.sellHandCommand);
    await lib.pace(bot, "chat", 1500);
    // 1.5.7: a slow server gets a little longer before the item counts as not bought.
    for (let k = 0; k < 10 && bot.inventory.slots[36 + hb]?.name === held.name && bot.inventory.slots[36 + hb].count >= before; k++) await new Promise(r => setTimeout(r, 200));
    const taken = () => { const now = bot.inventory.slots[36 + hb]; return now && now.name === held.name ? before - now.count : before; };
    // 1.5.11: a server that stands still sells later, with whatever is in the hand by then.
    if (taken() <= 0) await lib("hands").commandDone(bot);
    const gone = taken();
    if (gone <= 0) {
      refused = refused || `${c.sellHandCommand} didn't take the ${held.name}`;
      skip.add(held.name);
      if (skip.size >= 2 && !sold) return { sold, refused };
      continue;
    }
    sold += gone;
    say(`${c.sellHandCommand}: sold ${gone} ${held.name}`);
  }
  return { sold, refused };
}
// 1.4.3 (2026-12-26): on a test server /trash stopped opening a window, so every trash round
// waited 6 s for nothing before selling. After it fails that way twice in a row it is skipped
// for 30 minutes (the bot sells first meanwhile), then tried again.
function trashSkipper({ now = Date.now, after = 2, forMs = 30 * 60000 } = {}) {
  let fails = 0, until = 0;
  return {
    skipping: () => now() < until,
    ok: () => { fails = 0; },
    failed: e => {
      if (!/didn't open a window/.test(String(e?.message || ""))) return false;
      if (++fails < after) return false;
      fails = 0; until = now() + forMs;
      return true;
    }
  };
}
const left = (bot, c, d) => sum(picked(bot, c, d));
module.exports = { trash, sellHand, due, left, picked, matcher, crowded, refused, trashSkipper };
