// The loading room over an Enderman grinder: in a new plan, and added to one that stands already.
const { test } = require("node:test"), assert = require("node:assert/strict"), registry = require("prismarine-registry")("26.1");
const planner = require("../src/planner"), loader = require("../src/loader"), store = require("../src/store"), spawn = require("../src/spawn"), { matches } = require("../src/blueprint"), f = require("../src/blocks").facts(registry);
const conf = (o, floors = 0) => planner.validate({ site: "end", floors, rooms: [{ type: "storage" }, { type: "endgrinder", options: o }, { type: "furnace" }] }, planner.DEFAULTS, registry);
// What a bot in there needs: the way up, a closed room no enderman fits in, and rails to the middle of the hole.
function whole(bp, l) {
  const a = bp.areas[l.area].box, name = (x, y, z) => bp.get(x, y, z)?.name, mid = [a.x1 + 9, a.z1 + 9];
  assert.deepEqual([l.end.x, l.end.z], mid); assert.equal(name(l.end.x, l.end.y, l.end.z), "powered_rail"); assert.equal(name(l.end.x, l.end.y - 1, l.end.z) === "redstone_block", false);
  assert.equal(name(l.pit.x - l.way[0], l.pit.y, l.pit.z - l.way[1]), "cobbled_deepslate", "a wall at the back of the pit, or the cart doesn't leave by itself");
  let pad = l.end.y; while (!/_trapdoor$/.test(name(mid[0] + 1, pad, mid[1]))) pad--; assert.equal(l.end.y - pad, loader.UP); assert.equal(name(mid[0], pad, mid[1]), "air");
  assert.equal(l.foot.y, bp.doors[l.area].y);
  // Closed all round: from the pit and the ladder nothing leads out but the corridor at the bottom and the gap over the rails.
  const open = ([x, y, z]) => /^(air|ladder|powered_rail|rail)$/.test(name(x, y, z)), seen = new Set(), todo = [[l.pit.x, l.pit.y + 1, l.pit.z]];
  while (todo.length) { const p = todo.pop(); if (seen.has(p.join()) || !open(p) || p[1] < l.foot.y + 3) continue; seen.add(p.join()); for (const d of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const q = p.map((v, i) => v + d[i]); if (q[0] === l.pit.x + l.way[0] && q[2] === l.pit.z + l.way[1]) { if (q[1] !== l.pit.y) assert.ok(!open(q), "only the rail's own cell is open"); continue; } todo.push(q); } }
  assert.ok(seen.size > 20 && seen.size < 70, `${seen.size} cells`);
  for (const [x, z] of [[l.pit.x, l.pit.z], [l.step.x, l.step.z]]) { assert.ok(open([x, l.pit.y + 1, z])); assert.ok(!open([x, l.pit.y + 2, z]), "two high"); }
}
test("a new grinder has the loading room, whichever way it is turned, and nothing new appears in it", () => {
  for (const [lure, turn, floors] of [["no endermite", 0, 0], ["endermite", 1, 0], ["no endermite", 2, 4], ["no endermite", 3, 4]]) {
    const bp = store.unpack(store.pack(planner.build(conf({ lure }, floors), registry).rotated(turn))), l = loader.lines(bp); assert.equal(l.length, 1); whole(bp, l[0]); assert.equal(spawn.check(bp, f, bp.way || { blocks: true, light: true }).unsafe.length, 0);
  }
  assert.equal(loader.lines(planner.build(conf({ loader: false }), registry)).length, 0);
});
test("a base that stands gets it too: nothing else changes, and only once", () => {
  for (const [lure, turn, floors] of [["no endermite", 0, 0], ["endermite", 1, 0], ["no endermite", 2, 4], ["no endermite", 3, 4]]) {
    const c = conf({ lure, loader: false }, floors), old = store.unpack(store.pack(planner.build(c, registry).rotated(turn))), was = old.cells.slice(), made = loader.addTo(old, planner.styleOf(c, registry)), bp = store.unpack(store.pack(made)); assert.deepEqual(old.cells, was, "the old plan stays as it was");
    const l = loader.lines(bp); assert.equal(l.length, 1); whole(bp, l[0]); assert.equal(loader.addTo(bp, planner.styleOf(c, registry)), null);
    const opened = new Set(bp.openings.map(String)); let moved = 0; for (const [i, w] of old.blocks()) { const p = old.xyz(i), n = bp.get(p.x, p.y, p.z); if (!matches({ ...n, props: n.props || {} }, w)) { assert.ok(opened.has([p.x, p.y, p.z].join()), `${w.name} at ${p.x} ${p.y} ${p.z}`); moved++; } }
    assert.ok(moved > 0 && moved < 12, `${moved} blocks give way`);
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i] !== (old.cells[i] || 0) && bp.cells[i] > 1) assert.equal(bp.group[i], 0);
    assert.equal(spawn.check(bp, f, bp.way || { blocks: true, light: true }).unsafe.length, 0); assert.ok(bp.areas.every((a, k) => JSON.stringify(a.box) === JSON.stringify(old.areas[k].box)));
  }
  assert.equal(loader.addTo(planner.build(planner.validate({ rooms: [{ type: "furnace" }] }, planner.DEFAULTS, registry), registry), planner.styleOf(conf({}), registry)), null);
});
