// Bots build one ready-made room on the test world: node test/support/room.js <type> [options as JSON] [sky|underground|end] [bots] [seconds] [quarter turns]
const { createWorld } = require("./world"), { runBuild } = require("./build"), { Vec3 } = require("vec3");
const { build } = require("../../src/planner"), { crooked } = require("../../src/carts");
async function buildRoom({ type, options = {}, site = "sky", bots = 4, ms = 300000, turns = 0, ...more }) {
  const open = site !== "underground"; let bp, o, p;
  const w = await createWorld({ ground: open ? null : 64, size: 6, build: ({ set }) => {
    bp = build({ site, rooms: [{ type, options }], proof: "both" }, require("prismarine-registry")(process.env.TEST_VERSION || "26.1")).rotated(turns); const e = bp.entrance;
    const side = [[e.x, -1, 0], [bp.sx - 1 - e.x, 1, 0], [e.z, 0, -1], [bp.sz - 1 - e.z, 0, 1]].sort((a, b) => a[0] - b[0])[0];
    // The way in ends up at 5.x, not at 2 or 32, where a rounding error lets a bot walk into a block.
    o = { x: 5 - e.x, y: 64 - (e.y - 1), z: 5 - e.z }; p = [5 + side[1] * (side[0] + 3), 5 + side[2] * (side[0] + 3)];
    if (open) for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) set(p[0] + a, 64, p[1] + b, "cobblestone"); else o.y = 64 - e.y + 1;
  } });
  try {
    const list = []; for (let k = 0; k < bots; k++) list.push(await w.join(`bot${k}`, new Vec3(p[0] - 0.5 + (k % 3), 65, p[1] - 0.5 + Math.floor(k / 3))));
    const r = await runBuild(w, { bp, origin: o, bots: list, ms, ...more });
    return { ...r, log: w.log, carts: w.carts.length, crooked: r.project.cartsLeft().length ? [] : (bp.carts || []).flatMap((c, k) => crooked({ rails: c.rails.map(([x, y, z]) => [x + o.x, y + o.y, z + o.z]) }, r.project, w.at)), bp, origin: o, seen: (...t) => w.at(...t)?.name, where: list.map(b => b.entity.position.offset(-o.x, -o.y, -o.z).toString()) };
  } finally { w.close(); }
}
module.exports = { buildRoom };
if (require.main === module) (async () => {
  const [type, options = "{}", site = "sky", bots = 4, seconds = 300, turns = 0] = process.argv.slice(2);
  const r = await buildRoom({ type, options: JSON.parse(options), site, bots: Number(bots), ms: seconds * 1000, stall: 100000, turns: Number(turns) });
  console.log(JSON.stringify({ took: Math.round(r.took / 1000), finished: r.project.finished(), wrong: r.wrong.length, first: r.wrong.slice(0, 20), carts: r.carts, crooked: r.crooked, progress: r.project.progress(), helpers: r.project.tempCount(), log: { ...r.log, broken: undefined, chat: undefined } }, null, 1)); 
  // Not finished: what is next, and where it is in the plan.
  if (!r.project.finished()) for (const i of r.project.frontier().slice(0, 25)) { const p = r.project.bp.xyz(i), t = r.project.pos(i), k = r.bp.after.get(i); console.log(`${p.x},${p.y},${p.z} ${r.project.want(i).name} phase ${r.project.phase(i)} there: ${r.seen(...t)}${k ? ` after ${k.map(j => Object.values(r.bp.xyz(j)).join())}` : ""}`); }
  if (!r.project.finished() && !r.project.frontier().length) { const P = r.project, left = P.cells.filter(i => P.status[i] !== 1), at = i => Object.values(r.bp.xyz(i)).join(); for (const i of left.sort((a, b) => P.phase(a) - P.phase(b)).slice(0, 25)) { const k = r.bp.after.get(i); console.log(`left ${at(i)} ${P.want(i).name} phase ${P.phase(i)} status ${P.status[i]} there: ${r.seen(...P.pos(i))}${k ? ` after ${k.map(j => `${at(j)} status ${P.status[j]}`).join(" and ")}` : ""}`); } }
  if (!r.project.finished()) console.log("bots", r.where.join(" | "), "helpers", r.project.tempList().map(t => [t[0] - r.origin.x, t[1] - r.origin.y, t[2] - r.origin.z].join()).join(" "));
  setTimeout(() => process.exit(0), 300);
})().catch(e => { console.error(e); process.exit(1); });
