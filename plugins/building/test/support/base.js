// Bots build a base on several floors in the open air: node test/support/base.js '<rooms as JSON>' [bots] [seconds] [site] [floors]
// The first one starts alone on four glass blocks with dirt in its bag, the others join it once there is a floor to land on.
const { createWorld } = require("./world"), { runBuild } = require("./build"), { Vec3 } = require("vec3"), planner = require("../../src/planner"), landing = require("../../src/landing");
const M = { x: 8, y: 80, z: 8 };
async function buildBase({ rooms, bots = 4, ms = 600000, site = "end", floors = 4, chunks = 8, size = 6, only = false, dirt = 128, glass = [0, 0], stands = [], deny = null, strict = false, ...more }) {
  let bp, o; const w = await createWorld({ ground: null, size, strictFaces: strict, build: ({ set }) => {
    bp = planner.build(planner.validate({ site, rooms, floors, chunks }, planner.DEFAULTS, require("prismarine-registry")(process.env.TEST_VERSION || "26.1")), require("prismarine-registry")(process.env.TEST_VERSION || "26.1")); const m = bp.middle; o = { x: M.x - m.x, y: M.y - m.y, z: M.z - m.z };
    for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) set(M.x + glass[0] + a, M.y - 1, M.z + glass[1] + b, "glass");
    for (const [a, h, b] of stands) set(M.x + a, M.y + h, M.z + b, "dirt");
  } });
  landing.adopt(bp); if (deny) { const t0 = Date.now(); w.deny = t => deny([t[0] - M.x, t[1] - M.y, t[2] - M.z], Date.now() - t0); }
  const low = new Map(), watch = b => b.on("physicsTick", () => low.set(b.username, Math.min(low.get(b.username) ?? Infinity, b.entity?.position.y ?? Infinity)));
  try {
    const first = await w.join("bot0", new Vec3(M.x + 0.5, M.y, M.z + 0.5)); watch(first); const has = () => first.inventory?.items().some(i => i.name === "dirt"); for (let n = 0; n < 40 && !has(); n++) { if (n % 10 === 0) w.give("bot0", "dirt", dirt); await new Promise(r => setTimeout(r, 200)); } if (!has()) throw new Error("the test server didn't get the dirt to the bot");
    const stood = () => !landing.cells(bp, o).some(c => w.at(...c.p).empty);
    const a = await runBuild(w, { bp, origin: o, bots: [first], ms: only ? ms : Math.min(ms, 120000), temps: stands.map(([a, h, b]) => [M.x + a, M.y + h, M.z + b]), stockOf: () => 0, settings: { noTrips: true }, until: stood, home: true, chest: { ...M }, ...more });
    const pad = { stands: stood(), took: a.took, dirt }; if (only || !pad.stands) return { ...a, pad, broken: w.log.dug.length, low, bp, origin: o, log: w.log, at: w.at };
    const list = [first]; for (let k = 1; k < bots; k++) { const b = await w.join(`bot${k}`, new Vec3(M.x + 0.5 + (k % 3) - 1, M.y, M.z + 0.5 + Math.floor(k / 3))); watch(b); list.push(b); }
    const r = await runBuild(w, { bp, origin: o, bots: list, ms: ms - a.took, temps: a.project.tempList(), chest: { ...M }, ...more });
    return { ...r, pad, low, bp, origin: o, log: w.log, at: w.at, where: list.map(b => b.entity.position.offset(-o.x, -o.y, -o.z).toString()) };
  } finally { w.close(); }
}
module.exports = { buildBase };
if (require.main === module) (async () => {
  const [rooms = '[{"type":"storage"},{"type":"furnace"},{"type":"breeder"},{"type":"anvil"}]', bots = 4, seconds = 600, site = "end", floors = 3] = process.argv.slice(2);
  const r = await buildBase({ rooms: JSON.parse(rooms), bots: Number(bots), ms: seconds * 1000, site, floors: Number(floors), stall: 100000 });
  console.log(JSON.stringify({ pad: r.pad, low: [...r.low], took: Math.round(r.took / 1000), finished: r.project.finished(), wrong: r.wrong.length, first: r.wrong.slice(0, 12), progress: r.project.progress(), helpers: r.project.tempCount(), log: { ...r.log, broken: undefined, chat: undefined, placed: undefined } }, null, 1));
  if (!r.project.finished()) for (const i of r.project.frontier().slice(0, 25)) { const p = r.project.bp.xyz(i), t = r.project.pos(i); console.log(`${p.x},${p.y},${p.z} ${r.project.want(i).name} phase ${r.project.phase(i)} there: ${r.at(...t)?.name}`); }
  if (!r.project.finished()) console.log("bots", (r.where || []).join(" | "), "helpers", r.project.tempList().slice(0, 60).map(t => [t[0] - r.origin.x, t[1] - r.origin.y, t[2] - r.origin.z].join()).join(" "));
  setTimeout(() => process.exit(0), 300);
})().catch(e => { console.error(e); process.exit(1); });
