const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), planner = require("../src/planner");
// The whole plugin: a base that stands but for a few things in the bedroom.
test("the plugin hands a finished breeding room over by itself and says so", { timeout: 100000 }, async () => {
  const reg = require("prismarine-registry")("26.1"), plan = { rooms: [{ type: "breeder", options: {} }, { type: "bedroom", options: {} }], site: "ground" }, bp = planner.build(planner.validate(plan, planner.DEFAULTS, reg), reg), e = bp.entrance, o = { x: -e.x, y: 65 - e.y, z: -e.z };
  const t = await setup({ chest: { x: 8, y: 65, z: 20 }, build: ({ set }) => { for (const [i, b] of bp.blocks()) { const p = bp.xyz(i); if (b.name === "air") set(p.x + o.x, p.y + o.y, p.z + o.z, "air"); else if (!/bed$/.test(b.name) || bp.group[i] === 1) set(p.x + o.x, p.y + o.y, p.z + o.z, b.name, b.props); } } });
  try {
    const x = t.add(); await t.enter(x.id, new Vec3(6.5, 65, 14.5), "overworld"); const r = await t.call("post", "/building/builds", {}, { name: "B", plan }), bid = r.out.result.id; let q = await t.call("put", "/building/builds/:bid", { bid }, { at: "0 65 0", dimension: "overworld", returnWaitSeconds: 0 }); assert.equal(q.code, 200, q.out.error);
    q = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [x.id], agreed: true }); assert.equal(q.code, 200, q.out.error);
    const view = async () => (await t.view()).builds.find(b => b.id === bid); assert.ok(await t.until(async () => (await view()).villagers.length, 60000), JSON.stringify((await t.view()).bots.map(b => b.work))); assert.deepEqual((await view()).villagers, ["Villager breeding room"]); assert.ok(t.logs.some(l => /villagers can move in/.test(l)));
    q = await t.call("put", "/building/builds/:bid", { bid }, { later: ["pumpkin"] }); assert.equal((await view()).villagers.length, 1);
  } finally { await t.close(); }
});
test("villagers that moved in before that, and harvested: the room is theirs as well, but not an empty one with things missing", { timeout: 100000 }, async () => {
  const reg = require("prismarine-registry")("26.1"), plan = { rooms: [{ type: "breeder", options: { crop: "wheat" } }, { type: "bedroom", options: {} }], site: "ground" }, bp = planner.build(planner.validate(plan, planner.DEFAULTS, reg), reg), e = bp.entrance, o = { x: -e.x, y: 65 - e.y, z: -e.z }, q = bp.areas.find(a => a.kind === "breeder").box; let gone = 0;
  const t = await setup({ chest: { x: 8, y: 65, z: 20 }, stockOf: n => /bed$/.test(n) ? 0 : 1000, build: ({ set }) => { for (const [i, b] of bp.blocks()) { const p = bp.xyz(i); set(p.x + o.x, p.y + o.y, p.z + o.z, b.name === "wheat" && gone++ < 9 || /bed$/.test(b.name) && bp.group[i] !== 1 ? "air" : b.name, b.props); } } });
  try {
    const x = t.add(); await t.enter(x.id, new Vec3(6.5, 65, 14.5), "overworld"); const r = await t.call("post", "/building/builds", {}, { name: "B", plan }), bid = r.out.result.id; let a = await t.call("put", "/building/builds/:bid", { bid }, { at: "0 65 0", dimension: "overworld", returnWaitSeconds: 0, later: ["breeder"] }); assert.equal(a.code, 200, a.out.error);
    a = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [x.id], agreed: true }); assert.equal(a.code, 200, a.out.error);
    const view = async () => (await t.view()).builds.find(b => b.id === bid); assert.ok(await t.until(async () => (await view()).progress?.percent > 90, 30000)); await t.wait(5000); assert.equal((await view()).villagers.length, 0);
    t.w.spawnMob(x.name, "villager", new Vec3((q.x1 + q.x2 + 1) / 2 + o.x, q.y1 + 1 + o.y, (q.z1 + q.z2 + 1) / 2 + o.z), "bread", 1);
    assert.ok(await t.until(async () => (await view()).villagers.length, 20000), "not handed over");
  } finally { await t.close(); }
});
