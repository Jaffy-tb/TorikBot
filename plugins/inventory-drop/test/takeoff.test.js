const test = require("node:test");
const assert = require("node:assert");
const { takeOff } = require("../src/takeoff");
const piece = (name, extra = {}) => ({ name, displayName: name, count: 1, components: [], ...extra });
function world({ worn = {}, bag = {}, refuse = false, full = false, dress = null, chests = 1, combat = {}, back = 0 } = {}) {
  const slots = Array(46).fill(null), chest = [], log = [];
  const set = (at, it) => { slots[at] = it ? Object.assign(it, { slot: at }) : null; };
  for (const [at, it] of Object.entries({ ...worn, ...bag })) set(Number(at), it);
  const bot = { inventory: { slots }, currentWindow: null, clicks: [],
    clickWindow: async (slot, button, mode) => { bot.clicks.push([slot, button, mode]); if (refuse) return; const a = slots[slot], b = slots[36 + button]; set(slot, b); set(36 + button, a); } };
  const put = async dump => {
    log.push("put");
    if (dress) dress(slots, set);
    let stored = 0;
    for (let i = 9; i < 45; i++) if (slots[i] && dump(slots[i], i) && !full) {
      const it = slots[i]; chest.push(it.name); set(i, null); stored++;
      if (back-- > 0) setTimeout(() => { chest.pop(); set(i, it); }, 300);   // the server takes it back
    }
    return { stored, message: full ? "the chest is full" : `Put ${stored}` };
  };
  const guard = { isFighting: () => false, ...combat };
  return { bot, slots, chest, log, go: places => takeOff(bot, { id: 10, places, put, near: () => Array(chests).fill({}), combat: guard }) };
}
const FULL = () => ({ 5: piece("netherite_helmet"), 6: piece("netherite_chestplate"), 7: piece("netherite_leggings"), 8: piece("netherite_boots") });

test("every worn piece goes into the chest, one at a time, and nothing else does", async () => {
  const w = world({ worn: FULL(), bag: { 20: piece("netherite_chestplate"), 36: piece("anvil") } });
  const r = await w.go([5, 6, 7, 8]);
  assert.equal(r.stored, 4);
  assert.deepEqual(w.chest, ["netherite_helmet", "netherite_chestplate", "netherite_leggings", "netherite_boots"]);
  assert.equal(w.slots[20].name, "netherite_chestplate"); assert.equal(w.slots[36].name, "anvil");
  assert.ok(w.bot.clicks.every(c => c[2] === 2 && c[1] !== 0), "number keys only, never onto a taken place");
  assert.deepEqual(r.wearsAgain, []);
  assert.equal(w.log.filter(x => x === "put").length, 4);
});
test("only the pieces that were picked", async () => {
  const w = world({ worn: FULL() });
  await w.go([7]);
  assert.deepEqual(w.chest, ["netherite_leggings"]); assert.ok(w.slots[5] && w.slots[6] && w.slots[8]);
});
test("a refused click: said so, the armor stays on", async () => {
  const w = world({ worn: FULL(), refuse: true });
  await assert.rejects(w.go([5, 6]), /didn't let it take off the helmet/);
  assert.equal(w.slots[5].name, "netherite_helmet"); assert.equal(w.chest.length, 0);
});
test("a full chest: stops after the first piece, which stays in the bag", async () => {
  const w = world({ worn: FULL(), full: true });
  await assert.rejects(w.go([5, 6]), /still in the bag/);
  assert.equal(w.slots[36].name, "netherite_helmet"); assert.ok(w.slots[6]);
});
test("the server takes a piece back into the bag a moment later: put away once more", async () => {
  const w = world({ worn: FULL(), bag: { 20: piece("netherite_chestplate") }, back: 1 });
  assert.equal((await w.go([6, 7])).stored, 2);
  assert.deepEqual(w.chest, ["netherite_chestplate", "netherite_leggings"]); assert.ok(w.slots[20]); assert.ok(!w.slots[36] && !w.slots[37]);
});
test("taken back twice: said so", async () => {
  const w = world({ worn: FULL(), back: 9 });
  await assert.rejects(w.go([6, 7]), /still in the bag/); assert.equal(w.slots[36].name, "netherite_chestplate"); assert.ok(w.slots[7]);
});
test("nothing comes off: no chest close by, a full hotbar, a fight, Curse of Binding, a wrong slot", async () => {
  const bar = Object.fromEntries([...Array(9).keys()].map(i => [36 + i, piece("dirt")]));
  for (const [opts, places, why] of [[{ chests: 0 }, [5], /no dump chest/], [{ bag: bar }, [5], /hotbar/], [{ combat: { isFighting: () => true } }, [5], /busy/],
    [{ worn: { 5: piece("iron_helmet", { components: [{ type: "enchantments", data: { enchantments: [{ name: "binding_curse" }] } }] }) } }, [5], /Binding/], [{}, [36], /Give slots/], [{}, [], /Give slots/]]) {
    const w = world({ worn: FULL(), ...opts });
    await assert.rejects(w.go(places), why); assert.equal(w.bot.clicks.length, 0);
  }
});
test("wearing nothing there is no fault", async () => { assert.equal((await world().go([5])).stored, 0); });
test("Auto Armor puts the piece back on: said so, and nothing more comes off", async () => {
  const w = world({ worn: FULL(), dress: (slots, set) => { const it = slots[36]; set(36, null); set(5, it); } });
  await assert.rejects(w.go([5, 6]), /straight back on/);
  assert.ok(w.slots[5] && w.slots[6]); assert.equal(w.chest.length, 0);
});
test("another piece on in the meantime is told", async () => {
  const w = world({ worn: FULL(), dress: (slots, set) => set(5, piece("iron_helmet")) });
  const r = await w.go([5]);
  assert.deepEqual(r.wearsAgain, ["helmet"]); assert.match(r.message, /already wears another helmet/);
});
