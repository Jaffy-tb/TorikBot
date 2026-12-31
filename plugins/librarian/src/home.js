// Getting the bot back to its walking area before a run (1.4.38).
// Combat & safety can have the bot away for a while (it ran from a strong mob, hides, fetches its gear):
// it brings it home by itself, so the run waits. A run that didn't wait reported "outside its walking area".
const AGAIN_MS = 15 * 60000;   // the home command: at most this often while the bot is away
const ask = fn => { try { return !!fn(); } catch { return false; } };
const heldBy = (bot, id, combat) => !!bot.torikHold || ["isHiding", "isFleeing", "isEscaping", "isRegearing"].some(k => ask(() => combat?.[k]?.(id)));

// Resolves once nothing else has the bot. check() throws when the run was stopped or the bot left.
async function whenFree({ bot, held, check = () => {}, say = () => {}, step = 250 }) {
  for (let told = false; held(); told = true) {
    check();
    if (!told && !bot.torikParked) say("waiting: Combat & safety has the bot");
    await new Promise(r => setTimeout(r, step));
  }
}

// The home command, also when it goes through late; on foot where the server has none. No /rtp: it isn't
// lost, and that would take it further away. x.homeTried: when it was last tried. When Combat & safety takes
// the bot over meanwhile, that ends the try and it doesn't count: the bot may be home once it is free.
// Resolves to true when it tried: look again where the bot is.
async function comeHome({ bot, x, command, homeStill, arrived, interrupted, held = () => false, say = () => {}, now = Date.now }) {
  if (x.homeTried && now() - x.homeTried < AGAIN_MS) return false;
  x.homeTried = now();
  let taken = false; const stop = () => { if (held()) taken = true; return taken || interrupted(); };
  try { await homeStill(bot, { homeCommand: command, waitMs: 25000, interrupted: stop, say, arrived }); } catch {}
  if (taken || held()) x.homeTried = 0;
  return true;
}
module.exports = { heldBy, whenFree, comeHome, AGAIN_MS };
