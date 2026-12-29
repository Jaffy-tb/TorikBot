// Selling wood with a server's command, one stack in the hand at a time. A stack counts as sold
// when it is gone, and as refused only when the server says so.
const { items, isWood, count } = require("./pack");
const lib = require("./core-lib");
const REFUSED = /(can'?t|cannot|can not|not|unable to|won'?t)( be)? (sell|sold|buy)|unsellable|not (sellable|for sale)|no (price|value|worth)|worthless/i;
const NOTHING = /unknown (or incomplete )?command|no permission|don'?t have (access|permission)|not allowed/i;
const clean = t => String(t ?? "").replace(/§./g, "").replace(/[’‘`]/g, "'").trim();
// refused(): wood the server doesn't buy. Returns { sold, problem }.
async function sellWood(bot, { command, run, refused, refuse, say }) {
  let sold = 0, wrong = 0;
  for (let n = 0; n < 72; n++) {
    run.check();
    const no = new Set(refused()), it = items(bot).filter(i => isWood(i) && !no.has(i.name)).sort((a, b) => b.count - a.count)[0];
    if (!it) return { sold, problem: null };
    const name = it.name, mine = i => isWood(i) && i.name === name, had = count(bot, mine); let answer = null, other = false;
    await run.race(bot.equip(it, "hand"));
    await run.pause(lib.delay(bot, "click", 300));
    // Still first, or the server may sell what was in the hand before, such as the axe.
    const still = await lib("hands").steady(bot, bot.quickBarSlot, { check: run.check });
    if (!still || !bot.heldItem || !mine(bot.heldItem)) return { sold, problem: "the wood didn't get into the hand, or the server didn't answer" };
    // Only messages from the server itself: players can write anything.
    const hear = (msg, position, sender) => { if (position === "game_info" || (sender && !/^[0-]+$/.test(String(sender?.uuid ?? sender)))) return; const t = clean(msg?.toString?.()); if (/^</.test(t) || Object.keys(bot.players || {}).some(n => t.includes(n))) return; if (REFUSED.test(t)) answer = "refused"; else if (NOTHING.test(t)) answer = "nothing"; else if (lib("hands").wrongHand(t)) other = true; };
    bot.on("message", hear);
    try { bot.chat(command); for (let i = 0; i < 40 && !answer && count(bot, mine) >= had; i++) await run.pause(200); await run.pause(400);
      // Nothing at all: the server may be standing still and sell later, so the hand waits for it.
      if (!answer && !other && count(bot, mine) >= had) await lib("hands").commandDone(bot); }
    finally { bot.removeListener("message", hear); }
    const gone = had - count(bot, mine);
    if (gone > 0) { sold += gone; wrong = 0; await run.pause(lib.delay(bot, "chat", 600)); continue; }
    if (other && !answer && ++wrong < 2) { say("the server still had something else in the hand; asking once more", "info"); continue; }
    if (answer === "refused") { refuse(name); say(`the server doesn't buy ${name.replace(/_/g, " ")}`, "info"); continue; }
    return { sold, problem: answer === "nothing" ? `the server doesn't know ${command}, or this bot may not use it` : other ? `the server took something else than the wood with ${command}` : `no answer to ${command}` };
  }
  return { sold, problem: null };
}
module.exports = { sellWood, REFUSED, NOTHING };
