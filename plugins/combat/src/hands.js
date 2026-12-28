// Moving items without the cursor. This server often ignores the usual pick-up and put-down
// clicks, so a number-key swap brings an item to the hotbar, using a piece of armor puts it on,
// and the swap-hands key fills the off hand. Every move is checked afterwards.
const { Vec3 } = require("vec3");
const { pace, report } = require("./core-lib");
const items = require("./items");
const HOTBAR = 36, OFF_HAND = 45, CHECK_MS = 1500;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const print = it => it ? `${it.name}|${it.count}|${it.durabilityUsed || 0}|${JSON.stringify(it.components || it.nbt || null)}` : "";

async function until(test, ms, step = 50) {
  for (const end = Date.now() + ms; ;) { if (test()) return true; if (Date.now() >= end) return false; await sleep(step); }
}
// run(fn): how a move is started, so that it passes the gates of a hold.
function createHands(bot, run = fn => fn()) {
  let line = Promise.resolve(), waiting = 0;
  const slots = () => bot.inventory?.slots || [];
  // One item move at a time. fn runs when the moves before it are done.
  function exclusive(fn) {
    waiting++;
    const move = line.then(() => run(fn)).finally(() => { waiting--; });
    line = move.catch(() => {});
    return move;
  }
  async function select(index) {
    if (bot.quickBarSlot === index) return;
    bot.setQuickBarSlot(index);
    await pace(bot, "click", 60);
  }
  function placeFor() {
    const s = slots();
    for (let i = 0; i < 9; i++) if (!s[HOTBAR + i]) return i;
    const free = [...Array(9).keys()].filter(i => i !== bot.quickBarSlot);
    // Rather move something that isn't a tool or a weapon.
    return free.find(i => !items.kindOf(s[HOTBAR + i].name)) ?? free[0];
  }
  async function toHotbar(item) {
    if (item.slot >= HOTBAR && item.slot < HOTBAR + 9) return item.slot - HOTBAR;
    if (bot.currentWindow) throw new Error("a container is open");
    const index = placeFor(), from = item.slot, want = print(item);
    await bot.clickWindow(item.slot, index, 2);
    await pace(bot, "verify", 350);   // a refused click is answered with the real slots
    const moved = await until(() => { const now = slots()[HOTBAR + index]; return print(now) === want || (now?.name === item.name && print(slots()[from]) !== want); }, CHECK_MS);
    report(bot, moved ? "click-ok" : "click-ignored", `${item.name} to the hotbar`);
    if (!moved) throw new Error(`the server didn't move ${item.name} to the hotbar`);
    return index;
  }
  // Hold an item. Resolves to the hotbar index that was selected before.
  async function hold(item) {
    const before = bot.quickBarSlot;
    await select(await toHotbar(item));
    return before;
  }
  const back = async index => { if (!bot.currentWindow && Number.isInteger(index)) await select(index); };
  async function resync() {
    if (typeof bot._syncWindow !== "function" || !bot.supportFeature?.("stateIdUsed")) return;
    try { await Promise.race([bot._syncWindow(bot.inventory), sleep(2000)]); } catch {}
  }
  // Put a piece of armor on. Resolves to how it went on.
  async function wear(item) {
    const place = items.WORN_AT[items.kindOf(item.name)], want = item.name, was = print(slots()[place]);
    const on = () => slots()[place]?.name === want && (print(slots()[place]) !== was || !slots()[item.slot]);
    const before = await hold(item);
    try {
      bot.activateItem();
      const worn = await until(on, CHECK_MS);
      try { bot.deactivateItem?.(); } catch {}
      if (worn) return "using it";
    } finally { await back(before); }
    const again = slots().find((it, i) => it && i >= 9 && i < OFF_HAND && it.name === want);
    if (!slots()[place] && again && !bot.currentWindow) {
      await bot.clickWindow(again.slot, 0, 1);
      await pace(bot, "verify", 350);
      await resync();
      if (await until(on, CHECK_MS)) return "shift-click";
    }
    throw new Error(`the server didn't put ${want} on (tried right-click and shift-click)`);
  }
  async function toOffHand(item) {
    const want = item.name, before = await hold(item);
    try {
      bot._client.write("block_dig", { status: 6, location: new Vec3(0, 0, 0), face: 0, sequence: 0 });
      if (!await until(() => slots()[OFF_HAND]?.name === want, CHECK_MS)) throw new Error(`the server didn't move ${want} to the off hand`);
    } finally { await back(before); }
  }
  const carried = () => { const s = slots(), out = []; for (let i = 9; i < OFF_HAND; i++) if (s[i]) out.push(s[i]); return out; };
  return { exclusive, hold, back, wear, toOffHand, carried, slots, get busy() { return waiting > 0; } };
}
module.exports = { createHands, until, sleep, print, OFF_HAND };
