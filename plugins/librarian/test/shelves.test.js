// Bookshelves for books: a placement the server doesn't answer (1.4.29).
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { shelfBooks } = require("../src/shelves");

const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
// A flat floor at level 63; takes(spot, try) says whether the server takes that placement.
function world(takes) {
  const placed = new Set(), tries = [], notes = [], problems = [], items = [{ name: "bookshelf", count: 1, slot: 36 }];
  const key = p => `${p.x},${p.y},${p.z}`, note = { v: null };
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), height: 1.62 }, entities: {}, heldItem: null, registry: {},
    inventory: { items: () => items.filter(i => i.count > 0), slots: [] },
    blockAt: p => placed.has(key(p)) ? { name: "bookshelf", boundingBox: "block", position: p } : p.y < 64 ? { name: "stone", boundingBox: "block", position: p } : { name: "air", boundingBox: "empty", position: p },
    equip: async i => { bot.heldItem = i; }, unequip: async () => { bot.heldItem = null; }, lookAt: async () => {},
    placeBlock: async (ref, face) => {
      const p = ref.position.plus(face); tries.push(key(p));
      if (!takes(key(p), tries.length)) throw new Error("Server did not answer the placement");
      placed.add(key(p)); items[0].count--;
    },
    dig: async b => { placed.delete(key(b.position)); items.push({ name: "book", count: 3, slot: 37 }); }
  };
  const run = () => shelfBooks({ bot, goals, cfg: { shelfMax: 1 }, walk: async () => {}, say: m => notes.push(m), problem: m => problems.push(m), check: () => {},
    store: { shelfPlaced: () => note.v, setShelfPlaced: v => { note.v = v; } }, storage: null, fetch: async () => {}, remember: () => {} });
  return { run, placed, tries, note, problems, bot };
}
test("a placement the server ignores once is tried again on the same spot", async () => {
  const w = world((spot, n) => n > 1);
  assert.equal(await w.run(), 3);
  assert.equal(w.tries.length, 2); assert.equal(new Set(w.tries).size, 1);
  assert.equal(w.note.v, null); assert.equal(w.placed.size, 0);
});
test("a spot the server never takes is given up for another one", async () => {
  let first = null;
  const w = world(spot => { first = first || spot; return spot !== first; });
  assert.equal(await w.run(), 3);
  assert.equal(w.tries.length, 4); assert.equal(new Set(w.tries).size, 2);
});
test("no spot works: it stops after three, keeps the bookshelf and remembers the last spot", async () => {
  const w = world(() => false);
  await assert.rejects(w.run(), /couldn't place the bookshelf on 3 spots/);
  assert.equal(new Set(w.tries).size, 3); assert.equal(w.bot.inventory.items()[0].name, "bookshelf");
  assert.ok(w.note.v, "the next run looks whether it turned up after all");
});
test("too few emeralds for a bookshelf: the reason is a problem, so the failed run names it", async () => {
  const w = world(() => true); w.bot.inventory.items = () => [];
  assert.equal(await w.run(), 0);
  assert.ok(w.problems.some(p => /not buying/.test(p)));
});
