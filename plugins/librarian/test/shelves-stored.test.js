// Bookshelves already in storage go first (1.4.30): taken before any are bought, whatever the emerald floor.
// 1.4.31: why none were bought is a problem only when there are none to break.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { shelfBooks } = require("../src/shelves");

const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
// A flat floor (stone below 64); storage holds `stored` bookshelves and `emeralds` emeralds.
function world({ stored = 0, emeralds = 50000, carried = 0, shelfMax = 2, floor = 20000, takeFails = false }) {
  const placed = new Set(), notes = [], problems = [], asked = [], bought = [];
  const items = carried ? [{ name: "bookshelf", count: carried, slot: 36 }] : [];
  const key = p => `${p.x},${p.y},${p.z}`, note = { v: null };
  const shelfStack = () => items.find(i => i.name === "bookshelf" && i.count > 0);
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), height: 1.62 }, entities: {}, heldItem: null, registry: {},
    inventory: { items: () => items.filter(i => i.count > 0), slots: [] },
    blockAt: p => placed.has(key(p)) ? { name: "bookshelf", boundingBox: "block", position: p } : p.y < 64 ? { name: "stone", boundingBox: "block", position: p } : { name: "air", boundingBox: "empty", position: p },
    equip: async i => { bot.heldItem = i; }, unequip: async () => { bot.heldItem = null; }, lookAt: async () => {},
    placeBlock: async (ref, face) => { const p = ref.position.plus(face); placed.add(key(p)); shelfStack().count--; },
    dig: async b => { placed.delete(key(b.position)); items.push({ name: "book", count: 3, slot: 37 }); }
  };
  const storage = { stock: n => n === "bookshelf" ? stored : n === "emerald" ? emeralds : 0 };
  const run = () => shelfBooks({ bot, goals, cfg: { shelfMax, shelfEmeraldFloor: floor, shelfMaxPrice: 20 }, walk: async () => {}, say: m => notes.push(m), problem: m => problems.push(m), check: () => {},
    store: { shelfPlaced: () => note.v, setShelfPlaced: v => { note.v = v; }, offerCache: () => ({}) }, storage,
    fetch: async (item, n) => { bought.push([item, n]); },
    fetchStored: async (item, total) => {
      asked.push([item, total]);
      if (takeFails) throw new Error("the chest didn't open");
      const have = items.filter(i => i.name === item).reduce((a, i) => a + i.count, 0);
      const take = Math.min(stored, total - have);
      if (take > 0) { items.push({ name: item, count: take, slot: 38 }); stored -= take; }
    },
    remember: () => {} });
  return { run, notes, problems, asked, bought, items, placed };
}
test("bookshelves in storage are taken and broken; none are bought, even under the emerald floor", async () => {
  const w = world({ stored: 21, emeralds: 40, shelfMax: 2 });
  assert.equal(await w.run(), 6, "two stored bookshelves, three books each");
  assert.deepEqual(w.asked, [["bookshelf", 2]]);
  assert.deepEqual(w.bought, [], "no emeralds fetched for buying");
  assert.ok(w.notes.some(n => /took 2 from storage/.test(n)), w.notes.join(" | "));
  assert.ok(!w.notes.some(n => /not buying/.test(n)), "the floor isn't even asked about");
  assert.deepEqual(w.problems, [], w.problems.join(" | "));
  assert.equal(w.placed.size, 0, "every placed bookshelf was broken again");
});
test("no bookshelves in storage: storage isn't asked, and the emerald floor still decides about buying", async () => {
  const w = world({ stored: 0, emeralds: 40, shelfMax: 2 });
  assert.equal(await w.run(), 0);
  assert.deepEqual(w.asked, []);
  assert.ok(w.problems.some(n => /not buying \(40 emeralds; keeps at least 20000/.test(n)), w.problems.join(" | "));
});
test("fewer in storage than wanted: it takes what is there, and carried ones count toward shelfMax", async () => {
  const w = world({ stored: 1, carried: 1, emeralds: 40, shelfMax: 3 });
  assert.equal(await w.run(), 6, "one carried and one from storage");
  assert.deepEqual(w.asked, [["bookshelf", 2]], "asks for carried + what storage has, up to shelfMax");
  assert.ok(w.notes.some(n => /not buying/.test(n)), "the third would have to be bought, and 40 emeralds is under the floor");
  assert.ok(!w.problems.some(n => /not buying/.test(n)), "with bookshelves in hand it is no problem: the run still gets its books");
});
test("taking from storage fails: it says so and carries on with buying as before", async () => {
  const w = world({ stored: 5, emeralds: 40, shelfMax: 2, takeFails: true });
  assert.equal(await w.run(), 0);
  assert.ok(w.notes.some(n => /couldn't take the stored ones: the chest didn't open/.test(n)), w.notes.join(" | "));
  assert.ok(w.problems.some(n => /not buying/.test(n)), "nothing to break, so the run without books names the reason");
});
