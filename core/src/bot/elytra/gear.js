"use strict";
// What a flight needs from the bag: the elytra on, a rocket in the hotbar, and afterwards the chestplate back on.
// The clicks are number-key swaps: some servers ignore picking up and putting down.
const CHEST = 6, BAR = 36, SPARE = 12;   // SPARE: seconds of wear an elytra keeps
const wait = ms => new Promise(r => setTimeout(r, ms));

const plain = v => v && typeof v === "object" && "type" in v && "value" in v ? plain(v.value) : v;
const component = (i, type) => (Array.isArray(i?.components) ? i.components : []).find(c => String(c.type).replace("minecraft:", "") === type)?.data;
const wear = i => i ? Math.max(0, (plain(component(i, "max_damage")) || i.maxDurability || 432) - (i.durabilityUsed || 0)) : 0;   // seconds in the air it's still good for, at least
const isElytra = i => i?.name === "elytra";
const usable = i => isElytra(i) && wear(i) > SPARE * 3;
// A rocket with a star in it blows up beside whoever it pulls.
function harmless(i) {
  if (i?.name !== "firework_rocket" && i?.name !== "fireworks") return false;
  const now = component(i, "fireworks"); if (now) return !(plain(now.explosions)?.length);
  const old = plain(plain(plain(i.nbt)?.Fireworks)?.Explosions); return !(plain(old?.value ?? old)?.length);
}

function createGear(bot, { settings, id = () => bot.torikId ?? bot.username, pace = ms => wait(ms) }) {
  const slots = () => bot.inventory?.slots || [], list = ok => { const out = []; for (let n = 9; n <= 44; n++) if (slots()[n] && ok(slots()[n])) out.push(slots()[n]); return out; };
  const worn = () => slots()[CHEST] || null, wings = () => usable(worn()) ? worn() : list(usable).sort((a, b) => wear(b) - wear(a))[0] || null;
  const rockets = () => list(harmless).reduce((n, i) => n + i.count, 0);
  const until = async (ok, ms) => { for (const end = Date.now() + ms; ;) { if (ok()) return true; if (Date.now() >= end) return false; await wait(50); } };
  const swap = async (slot, bar) => { await bot.clickWindow(slot, bar, 2); await pace(350); };
  // A place in the hotbar: a free one, else one that holds no tool.
  const place = keep => { const s = slots(), all = [...Array(9).keys()].filter(n => n !== keep); return all.find(n => !s[BAR + n]) ?? all.find(n => n !== bot.quickBarSlot && !/_(sword|axe|pickaxe|shovel|hoe)$|^(shield|bow|water_bucket)$/.test(s[BAR + n].name)) ?? all[0]; };
  async function toBar(item, keep = -1) {
    if (item.slot >= BAR) return item.slot - BAR;
    const n = place(keep); await swap(item.slot, n);
    return await until(() => slots()[BAR + n]?.name === item.name, 1500) ? n : null;
  }
  // Swaps what is worn on the chest with this item. true when the server has done it.
  async function putOn(item) {
    if (bot.currentWindow) return false;
    const n = await toBar(item); if (n === null || !slots()[BAR + n]) return false;
    const name = item.name; await swap(CHEST, n);
    if (await until(() => worn()?.name === name, 1200)) { await wait(150); if (worn()?.name === name) return true; }   // a refused click is answered with the real slots
    const before = bot.quickBarSlot; bot.setQuickBarSlot(n); await pace(100); bot.activateItem(); const ok = await until(() => worn()?.name === name, 1200); bot.usingHeldItem = false; bot.setQuickBarSlot(before); return ok;
  }
  async function ready() {
    if (!isElytra(worn()) || !usable(worn())) {
      const e = wings(), plate = worn()?.name; if (!e) return false;
      if (!isElytra(worn())) settings.tookOff(id(), plate || "");   // before the click: it may be the last thing it does here
      if (!await putOn(e)) { if (!isElytra(worn())) settings.tookOff(id(), null); return false; }
    }
    const r = list(harmless).sort((a, b) => b.slot - a.slot)[0]; return !r || await toBar(r) !== null;
  }
  // The chestplate it wore before.
  async function back() {
    const name = settings.plate(id()); if (!name) return true;
    if (!isElytra(worn())) { settings.tookOff(id(), null); return true; }
    const it = list(i => i.name === name)[0]; if (!it) { settings.tookOff(id(), null); return false; }
    if (!await putOn(it)) return false;
    settings.tookOff(id(), null); return true;
  }
  // Into the hand, at once when it's in the hotbar. The next stack comes from the bag meanwhile.
  let moving = false;
  function holdRocket() {
    const it = list(harmless).sort((a, b) => b.slot - a.slot)[0]; if (!it) return false;
    if (it.slot >= BAR) { if (bot.quickBarSlot !== it.slot - BAR) bot.setQuickBarSlot(it.slot - BAR); return true; }
    if (!moving && !bot.currentWindow) { moving = true; toBar(it).catch(() => {}).finally(() => { moving = false; }); }
    return false;
  }
  return { worn, wings, rockets, ready, back, holdRocket, wearLeft: () => isElytra(worn()) ? wear(worn()) : 0, open: () => usable(worn()) };
}
module.exports = { createGear, harmless, usable, wear, SPARE };
