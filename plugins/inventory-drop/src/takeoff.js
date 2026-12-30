// Take off what a bot wears and put it in the dump chest: for one bot picked by hand, never by
// itself. One piece at a time: a number-key swap into an empty hotbar place (this server often
// ignores pick-up and put-down clicks), a check that it arrived, then straight into the chest.
const { pace, report } = require("./core-lib");
const PLACES = { 5: "helmet", 6: "chestplate", 7: "leggings", 8: "boots" }, HOTBAR = 36, CHECK_MS = 1500, BACK_MS = 1200;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const print = i => i ? `${i.name}|${i.count}|${i.durabilityUsed || 0}|${JSON.stringify(i.components || i.nbt || null)}` : "";
const refuse = message => Object.assign(new Error(message), { status: 409 });
const cursed = i => /binding_curse/.test(JSON.stringify([i.components || null, i.nbt || null])) || (() => { try { return (i.enchants || []).some(e => /binding_curse/.test(e.name)); } catch { return false; } })();
const label = i => { try { return i.displayName || i.name; } catch { return i.name; } };

async function toBag(bot, place) {
  const slots = bot.inventory.slots, item = slots[place], want = print(item);
  if (bot.currentWindow) throw refuse("a container is open");
  const free = [...Array(9).keys()].find(i => !slots[HOTBAR + i]);
  if (free === undefined) throw refuse("no empty place in its hotbar");
  await bot.clickWindow(place, free, 2);
  await pace(bot, "verify", 350);   // a refused click is answered with the real slots
  const moved = () => !slots[place] && print(slots[HOTBAR + free]) === want;
  for (const end = Date.now() + CHECK_MS; !moved() && Date.now() < end;) await sleep(50);
  report(bot, moved() ? "click-ok" : "click-ignored", `${item.name} off`);
  if (!moved()) throw new Error(`the server didn't let it take off the ${PLACES[place]}`);
  return { slot: HOTBAR + free, want };
}

// { places: [5..8], put(slot test) -> { stored, message }, near() -> chests close by, combat, id, say, check }
async function takeOff(bot, { places, put, near, combat, id, say = () => {}, check = () => {} }) {
  const wanted = [...new Set(places)].filter(p => PLACES[p]);
  if (!wanted.length || wanted.length !== new Set(places).size) throw Object.assign(new Error("Give slots: 5 helmet, 6 chestplate, 7 leggings, 8 boots"), { status: 400 });
  const slots = bot.inventory.slots;
  if (!wanted.some(p => slots[p])) return { stored: 0, pieces: [], message: "It wears nothing there" };
  const bound = wanted.find(p => slots[p] && cursed(slots[p]));
  if (bound) throw refuse(`the ${PLACES[bound]} has Curse of Binding and can't come off`);
  if (!near().length) throw refuse("no dump chest close by: send the bot home first");
  if (combat?.isFighting?.(id) || combat?.isRescuing?.(id) || combat?.isRegearing?.(id)) throw refuse("Combat & safety is busy with this bot; try again in a moment");
  // Auto Armor, Regear and Armor from storage (Combat & safety) can't be paused from here: with one of
  // them on, the bot may dress itself again. So switch them off for this bot first; what it wears
  // at the end is looked at and said.
  const pieces = [], done = [];
  for (const place of wanted) {
    check();
    if (!slots[place]) continue;
    const same = print(slots[place]), others = new Set(slots.keys().filter(at => at >= 9 && at <= 45 && print(slots[at]) === same));   // pieces just like it that were there already
    const name = label(slots[place]), { slot, want } = await toBag(bot, place);
    say(`took off the ${PLACES[place]} (${name})`);
    check();
    // The server sometimes takes a click back a moment later: the piece is in the bag again, maybe in
    // another place. So look once more before saying it is put away.
    const inBag = () => slots.findIndex((i, at) => at >= 9 && at <= 45 && !others.has(at) && print(i) === want);
    let r = null;
    for (let i = 0; i < 2; i++) {
      const at = i ? inBag() : slot;
      if (at < 0) break;
      r = await put((it, a) => (a ?? it.slot) === at && print(it) === want);
      await sleep(BACK_MS); check();
    }
    if (print(slots[place]) === want) throw new Error(`the ${PLACES[place]} (${name}) went straight back on: switch Auto Armor off for this bot`);
    if (inBag() >= 0 || !r?.stored) throw new Error(`took off the ${PLACES[place]} (${name}), but it didn't go into the chest: ${r?.message || "no answer"}. It is still in the bag`);
    pieces.push(name); done.push(place);
  }
  const again = done.filter(p => slots[p]).map(p => PLACES[p]);
  return { stored: pieces.length, pieces, wearsAgain: again, message: `Took off and put away: ${pieces.join(", ")}${again.length ? `. It already wears another ${again.join(", ")}` : ""}` };
}
module.exports = { takeOff, PLACES };
