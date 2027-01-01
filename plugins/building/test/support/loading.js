// A base with an Enderman grinder that stands, and gets its loading room: node test/support/loading.js [bots] [seconds] [quarter turns] [endermite]
const { createWorld } = require("./world"), { runBuild } = require("./build"), { Vec3 } = require("vec3"), planner = require("../../src/planner"), loader = require("../../src/loader");
async function added({ bots = 4, ms = 300000, turns = 0, lure = "no endermite", rooms = [], floors = 0, before = null, during = null, ...more } = {}) {
  const reg = require("prismarine-registry")(process.env.TEST_VERSION || "26.1"), conf = planner.validate({ site: "end", floors, rooms: [...rooms, { type: "endgrinder", options: { lure, loader: false } }] }, planner.DEFAULTS, reg), old = planner.build(conf, reg).rotated(turns), bp = loader.addTo(old, planner.styleOf(conf, reg)), e = old.entrance, o = { x: 5 - e.x, y: 64 - (e.y - 1), z: 5 - e.z };
  const w = await createWorld({ ground: null, size: 8, build: ({ set }) => { for (const [i, b] of old.blocks()) { const p = old.xyz(i); set(p.x + o.x, p.y + o.y, p.z + o.z, b.name, b.props); } } }), l = loader.lines(bp)[0], d = old.doors[l.area];
  try {
    const list = []; for (let k = 0; k < bots; k++) list.push(await w.join(`bot${k}`, new Vec3(d.x + o.x + 0.5, d.y + o.y, d.z + o.z + 0.5)));
    // before: what an earlier try left there, gives back its helper blocks. during: looks on, every tenth of a second.
    const temps = (before?.({ line: l, set: (x, y, z, name) => w.set(x + o.x, y + o.y, z + o.z, name, {}) }) || []).map(([x, y, z]) => [x + o.x, y + o.y, z + o.z]);
    const r = await runBuild(w, { bp, origin: o, bots: list, ms, opened: bp.openings, temps, ...(during ? { until: p => { during({ bots: list, project: p, line: l, origin: o, world: w }); return false; } } : {}), ...more }); return { ...r, bp, origin: o, log: w.log, line: l, seen: (...t) => w.at(...t)?.name, where: list.map(b => b.entity.position.toString()) };
  } finally { w.close(); }
}
module.exports = { added };
if (require.main === module) (async () => {
  const [bots = 4, seconds = 300, turns = 0, lure = "no endermite"] = process.argv.slice(2), r = await added({ bots: Number(bots), ms: seconds * 1000, turns: Number(turns), lure, stall: 100000 }), P = r.project;
  console.log(JSON.stringify({ took: Math.round(r.took / 1000), finished: P.finished(), wrong: r.wrong.slice(0, 12), progress: P.progress(), helpers: P.tempCount(), where: r.where, deaths: r.log.deaths }));
  if (!P.finished()) for (const i of P.cells.filter(i => P.status[i] !== 1).slice(0, 25)) { const p = r.bp.xyz(i); console.log(`left ${p.x},${p.y},${p.z} ${P.want(i).name} there: ${r.seen(...P.pos(i))}`); }
  setTimeout(() => process.exit(0), 300);
})().catch(e => { console.error(e); process.exit(1); });
