// A base that was begun with a plan that had whole blocks over its chests: bots swap them for what lets the chests open.
// node test/support/begun.js [bots] [seconds] [part: how much of the plan stands, 0 to 1] [site]
const { createWorld } = require("./world"), { runBuild } = require("./build"), { Vec3 } = require("vec3"), planner = require("../../src/planner"), lids = require("../../src/lids"), { facts } = require("../../src/blocks");
const REG = () => require("prismarine-registry")(process.env.TEST_VERSION || "26.1"), M = { x: 8, y: 80, z: 8 };
// The plan as it was made before: on every chest without another one on top stands the wall block, but for those the room's own slabs lie on.
function before(conf) {
  const reg = REG(), free = lids.free; lids.free = () => {}; try { return planner.build(planner.validate(conf, planner.DEFAULTS, reg), reg); } finally { lids.free = free; }
}
async function begun({ rooms, bots = 4, ms = 60000, part = 1, site = "end", floors = 4, stop = false, ...more }) {
  const old = before({ site, rooms, floors }), f0 = facts(REG()), m = old.middle, o = { x: M.x - m.x, y: M.y - m.y, z: M.z - m.z }, up = Math.round(old.sy * part); let bp = before({ site, rooms, floors });
  const w = await createWorld({ ground: null, size: 6, build: ({ set }) => { for (const [i, b] of old.blocks()) { const p = old.xyz(i); if (p.y < up && b.name !== "air") set(p.x + o.x, p.y + o.y, p.z + o.z, b.name, b.props); } } });
  const was = lids.shut(old, f0), swapped = lids.adopt(bp, f0, "cobbled_deepslate");
  try {
    const list = []; for (let k = 0; k < bots; k++) list.push(await w.join(`bot${k}`, new Vec3(M.x + 0.5, M.y, M.z + 0.5)));
    const left = () => was.filter(p => lids.shuts(f0, w.at(p.x + o.x, p.y + o.y, p.z + o.z)) || w.at(p.x + o.x, p.y + o.y, p.z + o.z).air).length, t0 = Date.now(); let freed = null;
    const r = await runBuild(w, { bp, origin: o, bots: list, ms, opened: bp.openings, chest: { ...M }, until: () => { if (freed === null && !left()) freed = Date.now() - t0; return stop && freed !== null; }, ...more });
    return { ...r, was: was.length, swapped, left: left(), freed, at: w.at, origin: o, bp, log: w.log };
  } finally { w.close(); }
}
module.exports = { begun, before };
if (require.main === module) (async () => {
  const [bots = 4, seconds = 60, part = 1, site = "end"] = process.argv.slice(2);
  const r = await begun({ rooms: [{ type: "storage" }, { type: "furnace" }, { type: "workshop" }, { type: "bedroom" }, { type: "anvil" }, { type: "breeder" }], bots: Number(bots), ms: seconds * 1000, part: Number(part), site, stop: true, order: process.env.LAST ? p => { const l = p.rooms(); return [...l.filter(r => r.type !== "storage"), ...l.filter(r => r.type === "storage")].map(r => r.g); } : null });   // LAST=1: the storage room comes last
  console.log(JSON.stringify({ was: r.was, swapped: r.swapped, left: r.left, freed: r.freed, took: r.took, finished: r.project.finished(), wrong: r.wrong.slice(0, 12), progress: r.project.progress(), views: r.views.map(v => `${v.status}: ${v.detail}`) })); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
