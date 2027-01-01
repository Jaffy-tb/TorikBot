// Putting split stacks together, on a bag that behaves like the server's.
const test = require("node:test"), assert = require("node:assert");
const { mergeStacks } = require("../src/shared/trade").inventory;
const item = (name, count, data = null) => ({ name, count, stackSize: 64, components: data ? [{ type: "custom_data", data }] : [], data });
// refuses: the server tells these apart, and says so only at the sync.
function bag(list, refuses = false) {
  const w = { slots: Array(46).fill(null), selectedItem: null, inventoryStart: 9, inventoryEnd: 45 }; list.forEach((i, k) => { w.slots[9 + k] = i; }); const first = [...w.slots]; let clicks = 0;
  return { inventory: w, clicks: () => clicks, supportFeature: () => true, async _syncWindow() { if (refuses) { w.slots = [...first]; w.selectedItem = null; } },
    async clickWindow(s) { clicks++; const c = w.selectedItem, i = w.slots[s]; if (c && i && c.name === i.name && c.data === i.data) { const n = Math.min(c.count, 64 - i.count); w.slots[s] = { ...i, count: i.count + n }; w.selectedItem = c.count > n ? { ...c, count: c.count - n } : null; } else { w.slots[s] = c; w.selectedItem = i; } } };
}
const seen = b => b.inventory.slots.filter(Boolean).map(i => `${i.count} ${i.name}`).sort();
test("24 slots with an emerald each become one", async () => { const b = bag([...Array(23).fill(0).map(() => item("emerald", 1)), item("emerald", 2), item("potato", 36)]); assert.equal(await mergeStacks(b, { gapMs: 0 }), 23); assert.deepEqual(seen(b), ["25 emerald", "36 potato"]); });
test("what frees no slot, or has data of its own, stays as it is", async () => { const b = bag([item("potato", 60), item("potato", 50), item("paper", 1, "vote"), item("paper", 1)]); assert.equal(await mergeStacks(b, { gapMs: 0 }), 0); assert.equal(b.clicks(), 0); });
test("a server that doesn't put them together is asked once", async () => { const b = bag([item("emerald", 1), item("emerald", 1), item("emerald", 1)], true); assert.equal(await mergeStacks(b, { gapMs: 0 }), 0); assert.ok(b.clicks() <= 3); assert.equal(seen(b).length, 3); });
