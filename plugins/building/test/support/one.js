// Builds one design file on the test world and says how far it got: node test/support/one.js <folder> <file> [bots] [seconds] [quarter turns] [layers that stand already] [stop when this many stand] [low: bots start on the ground]
const { createWorld } = require("./world"), { runBuild } = require("./build"), { Vec3 } = require("vec3");
const [dir, file, bots = 6, seconds = 600, turn = 0, from = 0, to = 999, low = ""] = process.argv.slice(2);
(async () => {
  const bp = require("../../src/designs").create(dir).load(file).bp.rotated(Number(turn)), list = [], o = { x: 3, y: 64, z: -11 };
  for (let i = bp.sx * bp.sz * Number(to); i < bp.cells.length; i++) bp.cells[i] = 0;
  const w = await createWorld({ ground: 64, size: 4, build: ({ set, raw }) => {
    for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); if (p.y < from) raw(p.x + o.x, p.y + o.y, p.z + o.z, c.name, c.props.flow ? { level: "1" } : c.props); }
    if (from > 0 && !low) for (let x = -4; x <= -1; x++) for (let z = -4; z <= 4; z++) set(x, 64 + Number(from) - 1, z, "cobblestone");
  } });
  for (let k = 0; k < bots; k++) list.push(await w.join(`bot${k}`, new Vec3(-1.5 - (k % 2), from > 0 && !low ? 64 + Number(from) : 65, 0.5 + (k >> 1))));
  const r = await runBuild(w, { bp, origin: o, bots: list, ms: seconds * 1000 });
  // Every helper block that stands anywhere, also one the bots lost track of.
  const { FILLER } = require("../../src/project"), stray = []; for (let y = 65; y < o.y + bp.sy + 20; y++) for (let x = o.x - 20; x < o.x + bp.sx + 20; x++) for (let z = o.z - 20; z < o.z + bp.sz + 20; z++) { const n = w.at(x, y, z)?.name; if ((FILLER.includes(n) || n === "scaffolding") && r.project.wantAt(x, y, z)?.name !== n) stray.push(`${x} ${y} ${z}`); }
  console.log(JSON.stringify({ took: Math.round(r.took / 1000), finished: r.project.finished(), wrong: r.wrong.length, first: r.wrong.slice(0, 40), progress: r.project.progress(), left: r.team.left, helpers: r.project.tempCount(), standing: stray.length, where: stray.slice(0, 20), log: { ...w.log, broken: undefined, chat: undefined } }, null, 1));
  // Not finished: the three layers around what is missing, as they stand. A letter is the design's block, * a helper block, ? something that isn't in the plan, - what is missing.
  if (!r.project.finished()) {
    for (const i of r.project.cells.filter(i => r.project.status[i] !== 1 && r.project.pos(i)[1] <= Math.min(...r.project.cells.filter(i => r.project.status[i] !== 1).map(i => r.project.pos(i)[1])) + 3).slice(0, 30)) console.log(`${r.project.pos(i).map((v, k) => v - [o.x, o.y, o.z][k])} ${r.project.want(i).name} status ${r.project.status[i]} frontier ${r.project.frontier().includes(i)} claimed ${r.project.claimed(i, -1)} resting ${r.project.resting(i)}`);
    const low = Math.min(...r.project.frontier().map(i => r.project.pos(i)[1]), o.y + bp.sy), dots = { air: ".", scaffolding: "#", smooth_stone_slab: "s", rail: "r", stone_brick_stairs: "t" };
    for (let y = low - 2; y <= low + 3; y++) { console.log(`height ${y - o.y}, bots ${list.filter(b => Math.floor(b.entity.position.y) === y).map(b => b.entity.position.offset(-o.x, -o.y, -o.z).toString()).join(" ")}`); if (y < low) console.log(r.views.map(v => `${v.status}: ${v.detail}`).join(" | ")); for (let z = o.z - 2; z < o.z + bp.sz + 2; z++) { let s = ""; for (let x = o.x - 2; x < o.x + bp.sx + 2; x++) { const n = w.at(x, y, z).name, want = r.project.wantAt(x, y, z)?.name; s += r.project.isTemp(x, y, z) ? "*" : n === "air" ? (want && want !== "air" ? "-" : ".") : n !== want ? "?" : dots[n] || n[0].toUpperCase(); } console.log(s); } }
  }
  w.close(); setTimeout(() => process.exit(0), 300);
})().catch(e => { console.error(e); process.exit(1); });
