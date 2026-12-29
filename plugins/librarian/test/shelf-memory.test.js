// Bookshelves it placed are all remembered until they are gone, and a shelf never goes where it makes a
// step up or where bots are kept out (1.4.33).
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { shelfBooks, clearPlaced, clearSpot, remembered } = require("../src/shelves");

const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
const key = p => `${p.x},${p.y},${p.z}`;
// A flat floor at level 63, the bot at 0,64,0. solid: extra blocks by key; takes(spot, try) says
// whether the server takes that placement; far: keys it can't see.
function world({ takes = () => true, solid = new Set(), far = new Set(), shelves = 1 } = {}) {
  const placed = new Set(), tries = [], notes = [], problems = [], items = [{ name: "bookshelf", count: shelves, slot: 36 }], note = { v: null };
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), height: 1.62 }, entities: {}, heldItem: null, registry: {},
    inventory: { items: () => items.filter(i => i.count > 0), slots: [] },
    blockAt: p => far.has(key(p)) ? null : placed.has(key(p)) ? { name: "bookshelf", boundingBox: "block", position: p }
      : p.y < 64 || solid.has(key(p)) ? { name: "stone", boundingBox: "block", position: p } : { name: "air", boundingBox: "empty", position: p },
    equip: async i => { bot.heldItem = i; }, unequip: async () => { bot.heldItem = null; }, lookAt: async () => {},
    placeBlock: async (ref, face) => {
      const p = ref.position.plus(face); tries.push(key(p));
      if (!takes(key(p), tries.length)) throw new Error("Server did not answer the placement");
      placed.add(key(p)); items[0].count--;
    },
    dig: async b => { placed.delete(key(b.position)); items.push({ name: "book", count: 3, slot: 37 }); }
  };
  const store = { shelfPlaced: () => note.v, setShelfPlaced: v => { note.v = v; } };
  const o = { bot, goals, cfg: { shelfMax: 1 }, walk: async () => {}, say: m => notes.push(m), problem: m => problems.push(m), check: () => {}, store, storage: null, fetch: async () => {}, remember: () => {} };
  return { o, run: () => shelfBooks(o), clear: () => clearPlaced(o), placed, tries, note, notes, problems, bot, store };
}
const ago = min => Date.now() - min * 60000;

test("every spot it tried stays remembered until the shelf there is gone, also one that turns up late", async () => {
  let first = null;
  const w = world({ takes: spot => { first = first || spot; return spot !== first; } });
  assert.equal(await w.run(), 3);
  assert.equal(new Set(w.tries).size, 2);
  assert.deepEqual(w.note.v.map(key), [first], "the spot the server didn't take is still remembered");
  w.placed.add(first);   // the server put it down after all
  assert.equal(await w.clear(), 3, "the next run at the hall breaks it");
  assert.equal(w.note.v, null); assert.equal(w.placed.size, 0);
});
test("an empty spot is forgotten once the placement is old, anything else at once", async () => {
  const w = world({ solid: new Set(["3,64,0"]) });
  w.note.v = [{ x: 2, y: 64, z: 0, at: ago(11) }, { x: -2, y: 64, z: 0, at: ago(1) }, { x: 3, y: 64, z: 0, at: ago(1) }];
  assert.equal(await w.clear(), 0);
  assert.deepEqual(w.note.v.map(key), ["-2,64,0"], "only the young empty spot is kept");
});
test("the one spot that 1.4.32 remembered, without a time, is still looked at", async () => {
  const w = world(); w.placed.add("2,64,0"); w.note.v = { x: 2, y: 64, z: 0 };
  assert.equal(await w.clear(), 3); assert.equal(w.note.v, null);
  const empty = world(); empty.note.v = { x: 2, y: 64, z: 0 };
  assert.equal(await empty.clear(), 0); assert.equal(empty.note.v, null, "empty: forgotten");
});
test("a shelf it can't see, or one far away, is kept for a run that comes near", async () => {
  const w = world({ far: new Set(["2,64,0"]) }); w.note.v = [{ x: 2, y: 64, z: 0, at: ago(30) }, { x: 60, y: 64, z: 0, at: ago(30) }];
  w.placed.add("60,64,0");
  assert.equal(await w.clear(), 0); assert.equal(w.note.v.length, 2); assert.ok(w.placed.has("60,64,0"));
});
test("a shelf that is still there after digging stays remembered", async () => {
  const w = world(); w.placed.add("2,64,0"); w.note.v = [{ x: 2, y: 64, z: 0, at: ago(30) }];
  w.bot.dig = async () => {};   // the server didn't let it break
  await w.clear(); assert.deepEqual(w.note.v.map(key), ["2,64,0"]);
});
test("no spot where the shelf makes a step up onto a wall two blocks high", () => {
  const low = world({ solid: new Set(["3,64,0", "3,65,0"]) }), high = world({ solid: new Set(["3,64,0", "3,65,0", "3,66,0"]) });
  assert.equal(clearSpot(low.bot, new Vec3(2, 64, 0)), false, "beside a wall two high: a step onto it");
  assert.equal(clearSpot(low.bot, new Vec3(2, 64, 3)), true, "away from it");
  assert.equal(clearSpot(high.bot, new Vec3(2, 64, 0)), true, "beside a wall three high: no way up");
});
test("no spot inside an area bots are kept out of", () => {
  const w = world();
  w.bot.pathfinder = { movements: { exclusionAreasStep: [b => b.position.x >= 5 ? 60 : 0], exclusionAreasPlace: [] } };
  assert.equal(clearSpot(w.bot, new Vec3(6, 64, 0)), false);
  assert.equal(clearSpot(w.bot, new Vec3(-3, 64, 0)), true);
  w.bot.pathfinder.movements.exclusionAreasPlace = [() => { throw new Error("broken rule"); }];
  assert.equal(clearSpot(w.bot, new Vec3(-3, 64, 0)), true, "a rule that throws counts as no rule");
});
test("at most 12 spots, the newest", () => {
  const list = [...Array(15).keys()].map(i => ({ x: i, y: 64, z: 9, at: ago(1) }));
  const w = world(); w.note.v = list;
  assert.deepEqual(remembered(w.store).map(s => s.x), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  w.note.v = [{ x: 1, y: 64, z: 9, at: ago(25 * 60) }]; assert.deepEqual(remembered(w.store), [], "a day old: forgotten");
});
