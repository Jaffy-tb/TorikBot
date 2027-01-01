// The loading room of an Enderman grinder that stands already, built by one bot from inside.
const { test } = require("node:test"), assert = require("node:assert/strict"), registry = require("prismarine-registry")("26.1");
const { added } = require("./support/loading"), planner = require("../src/planner"), loader = require("../src/loader");
const conf = o => planner.validate({ site: "end", floors: 4, rooms: [{ type: "storage" }, { type: "endgrinder", options: o }] }, planner.DEFAULTS, registry);

test("every block of an added room is on the list, and an older plan gets the blocks that hold its roof", () => {
  for (let turn = 0; turn < 4; turn++) {
    const c = conf({ loader: false }), old = planner.build(c, registry).rotated(turn), bp = loader.addTo(old, planner.styleOf(c, registry)), [room, ...more] = loader.inside(bp); assert.equal(more.length, 0);
    const on = new Set(room.cells.map(x => bp.at(...x.p))); for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i] > 1 && bp.cells[i] !== (old.cells[i] || 0)) assert.ok(on.has(i), JSON.stringify(bp.xyz(i)));
    const cells = bp.cells.slice(), l = room, at = room.frame; let n = 0; for (const p of [[2, 0, -1], [0, 1, -1], [-1, 0, 2], [0, 2, 1], [0, 3, 1]]) { bp.cells[bp.at(...at(p))] = 0; n++; }
    loader.adopt(bp); assert.deepEqual(bp.cells, cells); loader.adopt(bp); assert.deepEqual(bp.cells, cells); assert.ok(l.foot.y < l.top.y && n === 5);
  }
  assert.equal(loader.inside(planner.build(conf({}), registry)).length, 0, "one that is planned with its grinder goes up with it");
});
test("one bot builds it from inside, without a helper block, also after Combat had it for a while", async () => {
  let most = 0, held = 0, wrong = null;
  const r = await added({ bots: 3, floors: 4, turns: 1, ms: 240000, rooms: [{ type: "storage" }], during: ({ bots, project, line, origin }) => {
    most = Math.max(most, project.tempCount()); if (held > 1) return;
    const b = bots.find(b => b.entity && b.entity.position.y - origin.y > line.foot.y + (held ? line.top.y - line.foot.y - 0.3 : 9) && Math.hypot(b.entity.position.x - origin.x - line.pit.x - 0.5, b.entity.position.z - origin.z - line.pit.z - 0.5) < 3);
    if (b && !b.torikHold) { held++; b.torikHold = true; setTimeout(() => { b.torikHold = false; }, 1500); }
  } });
  assert.ok(r.project.finished(), JSON.stringify(r.project.progress())); assert.deepEqual(r.wrong, []); assert.equal(most, 0, "helper blocks"); assert.equal(held, 2); assert.equal(r.log.deaths || 0, 0); assert.equal(wrong, null);
});
test("what a try from outside left behind in there is taken out of the way", async () => {
  const r = await added({ bots: 2, floors: 4, turns: 2, ms: 300000, rooms: [{ type: "storage" }], before: ({ line: l, set }) => {
    const side = [-l.way[0], -l.way[1]], T = l.top, f = l.foot.y, out = []; const t = (x, y, z) => { set(x, y, z, "cobblestone"); out.push([x, y, z]); };
    for (let y = f + 5; y < f + 7; y++) set(T.x + side[0], y, T.z + side[1], "cobbled_deepslate"); t(T.x + side[0], f + 8, T.z + side[1]); t(T.x, f + 8, T.z); t(l.step.x, l.step.y + 1, l.step.z); return out;
  } });
  assert.ok(r.project.finished(), JSON.stringify(r.project.progress())); assert.deepEqual(r.wrong, []); assert.equal(r.project.tempCount(), 0);
});
