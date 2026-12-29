// Walking with retries, holding something harmless before opening a block, and keeping the hand
// still before a command that acts on what it holds. Shared by several plugins (core/src/shared, via ctx.lib).
const speed = require("../bot/speed");
const { plain } = require("./clicks");
const { walkLimit } = require("./walk-limit");
const answers = require("./answers");
const wait = ms => new Promise(r => setTimeout(r, ms));
// Tools, armour and the like: holding them while clicking a chest does nothing.
const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots)$|^(shears|flint_and_steel|bow|crossbow|trident|mace|shield|elytra|totem_of_undying|fishing_rod|turtle_helmet|brush|enchanted_book)$/;
const isPlainFood = (bot, it) => !!it && !!bot.registry?.foodsByName?.[it.name] && plain(it);

// Walk with the pathfinder; a path something else stopped is retried twice.
// walker(bot)(goal, description, ms = 60000)
function walker(bot) {
  return async (goal, description, ms = 60000) => {
    if (!bot.pathfinder) throw new Error("no pathfinder");
    const limit = walkLimit(bot, ms);
    for (let attempt = 1; ; attempt++) {
      try { await limit.race(bot.pathfinder.goto(goal)); return; }
      catch (e) { if (attempt >= 3 || limit.left() <= 0 || !/stopped|goal was changed/i.test(e.message)) throw e; await wait(1000); }
      finally { try { bot.pathfinder.setGoal(null); bot.clearControlStates(); } catch {} }
    }
  };
}

// Before opening anything: hold plain food, an empty hand or a tool (the owner's custom items run
// actions when used on blocks). Else any plain item. isFood(bot, item) can replace the check.
async function holdSafe(bot, { isFood = isPlainFood } = {}) {
  const slots = bot.inventory?.slots; if (!slots || typeof bot.setQuickBarSlot !== "function") return;
  const ok = i => !i || isFood(bot, i) || GEAR.test(i.name);
  if (ok(slots[36 + bot.quickBarSlot])) return;
  const q = [...Array(9).keys()].find(q => !slots[36 + q]) ?? [...Array(9).keys()].find(q => ok(slots[36 + q])) ?? [...Array(9).keys()].find(q => plain(slots[36 + q]));
  if (q === undefined) throw new Error("nothing safe to hold while opening a chest (every hotbar item has a custom name or lore)");
  bot.setQuickBarSlot(q); await speed.wait(bot, "click", 150);
}

// For commands such as /sell hand. A server can handle a command before a slot change sent just ahead of
// it, and then it takes what was in the hand before: food, a sword. So the hand stays on hotbar slot q for
// STEADY.ms without a break first, also when something else (Kill Aura taking the sword) turns it meanwhile.
// A server also stands still at times, for longer than that: then it has to say that it has done everything
// sent before (answers.js). No answer within STEADY.answerMs: false, no command. Send the command in the same
// tick this resolves, after checking what is in the slot. false: the hand never stayed still, or no answer.
// check() may throw to stop. The times are a must, so the speed setting doesn't shorten them.
const STEADY = { ms: 1000, maxMs: 8000, answerMs: 15000, tries: 3 };
async function steady(bot, q, { check = () => {} } = {}) {
  let slot = bot.quickBarSlot, since = Date.now(), turns = 0;
  const turned = () => { if (bot.quickBarSlot !== slot) { slot = bot.quickBarSlot; since = Date.now(); turns++; } };
  const still = async () => {
    for (const until = Date.now() + STEADY.maxMs; Date.now() < until; await wait(25)) {
      check(); turned();
      if (slot !== q) { bot.setQuickBarSlot(q); turned(); }
      else if (Date.now() - since >= STEADY.ms) return true;
    }
    return false;
  };
  bot.on?.("heldItemChanged", turned);
  try {
    for (let n = 0; n < STEADY.tries; n++) {
      if (!await still()) return false;
      const before = turns; let done = null;
      caughtUp(bot).then(ok => { done = ok; });
      do { await wait(10); check(); turned(); } while (done === null && turns === before && !bot._client?.ended);
      if (done === false || bot._client?.ended) return false;
      if (turns === before) return true;   // else the hand turned while waiting: once more
    }
    return false;
  } finally { bot.removeListener?.("heldItemChanged", turned); }
}
// Whether the server has done everything this bot sent before. true also on a server that has never
// answered such a question although it goes on sending other things: there the still hand has to do.
const silent = new WeakMap();   // connection -> questions unanswered by a server that wasn't standing still
async function caughtUp(bot) {
  if (!answers.can(bot)) return true;
  const c = bot._client, unasked = () => !answers.of(c).replies && (silent.get(c) || 0) >= 2;
  if (unasked()) return true;
  let heard = 0; const hear = () => { heard = Date.now(); };
  c.on("packet", hear);
  try {
    const ok = await answers.ask(bot, STEADY.answerMs);
    if (!ok && Date.now() - heard < STEADY.answerMs / 2) silent.set(c, (silent.get(c) || 0) + 1);
    return ok;
  } finally { c.removeListener("packet", hear); }
}
// After a command that seems to have done nothing: a server that stands still does it later, with whatever
// is in the hand by then. So leave the hand alone until this resolves, then look again what is in it.
async function commandDone(bot) { const ok = await caughtUp(bot); await wait(STEADY.ms / 2); return ok; }
// The server's answer to a sale that took nothing of the stack meant: it sold or saw something else.
const wrongHand = text => /\byou(?:'ve| have)? sold\b|hold an item/i.test(String(text || ""));
module.exports = { walker, holdSafe, GEAR, isPlainFood, steady, commandDone, STEADY, wrongHand };
