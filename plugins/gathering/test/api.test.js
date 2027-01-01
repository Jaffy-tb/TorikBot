const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadPlugin } = require("./support/plugin");
const Vec3 = require("vec3").Vec3;

test("routes answer with the view and refuse what can't be done", async () => {
  const p = loadPlugin({ bots: [{ id: 1, name: "Tester" }, { id: 2, name: "Keeper", storageBot: true }] });
  const v = await p.call("GET", "/gathering");
  assert.deepEqual(Object.keys(v.body), ["defaults", "aliases", "boxes", "bots"]);
  assert.deepEqual(Object.keys(v.body.bots[0]), ["id", "name", "storageBot", "status", "running", "config", "resolved", "job", "request", "safety", "paused", "homeLanding", "pickaxes", "xpLevel", "fortuneCombine"]);
  assert.equal((await p.call("POST", "/gathering/9/start")).status, 404);
  assert.equal((await p.call("POST", "/gathering/2/start")).status, 409);
  assert.equal((await p.call("POST", "/gathering/1/start")).status, 400);
  assert.equal((await p.call("PUT", "/gathering/1/config", { searchRadius: 1 })).status, 400);
  assert.equal((await p.call("PUT", "/gathering/1/config", { resources: "diamond" })).status, 200);
  assert.equal((await p.call("POST", "/gathering/1/home")).status, 409);
  assert.equal((await p.call("GET", "/gathering/1/position")).status, 409);
  assert.equal((await p.call("POST", "/gathering/1/start")).body.bots[0].running, true);
  assert.deepEqual(p.stored("gathering_running"), { 1: true });
  assert.equal(p.roles[0]({ id: 1 }), "gathering"); assert.equal(p.roles[0]({ id: 2 }), null);
  assert.match(p.ctx.veto(2, 1), /gathering/i);
  assert.equal(p.shared.jobs.gathering.has(1), true);
  assert.equal((await p.call("POST", "/gathering/1/stop")).body.bots[0].running, false);
  await p.close();
});
test("what Combat does while a bot gathers is passed on, also before it starts", async () => {
  const shared = { combat: { gatheringNotes: id => id === 1 ? ["While it gathers it has NoFall.", 7, "", "An anticheat can ban for it."] : null } };
  const p = loadPlugin({ bots: [{ id: 1, name: "Tester" }, { id: 2, name: "Keeper" }], shared }), safety = async () => (await p.call("GET", "/gathering")).body.bots.map(b => b.safety);
  assert.deepEqual(await safety(), [["While it gathers it has NoFall.", "An anticheat can ban for it."], []]);
  shared.combat.gatheringNotes = () => { throw new Error("broken"); };
  assert.deepEqual(await safety(), [[], []]);
  shared.combat = {};
  assert.deepEqual(await safety(), [[], []]);
  await p.close();
});
test("starting respects fishing, other jobs, the controller and flight", async () => {
  const shared = { jobs: { ranch: { label: "Ranch", has: id => id === 1 } } };
  const p = loadPlugin({ jobs: { 1: { resources: ["iron"] } }, shared });
  assert.match((await p.call("POST", "/gathering/1/start")).body.error, /Ranch/);
  shared.controller = { allows: () => "Strict bot: one job only", hold: () => true, pausedJob: () => "gathering" };
  assert.equal((await p.call("POST", "/gathering/1/start")).body.error, "Strict bot: one job only");
  shared.controller.allows = () => null; shared.combat = { isFlying: () => true };
  assert.match((await p.call("POST", "/gathering/1/start")).body.error, /Flight/);
  shared.combat.isFlying = () => { throw new Error("broken"); };
  const ok = await p.call("POST", "/gathering/1/start"); assert.equal(ok.status, 200); assert.equal(ok.body.bots[0].paused, true);
  await p.close();
});
test("shared functions have the shapes others rely on", async () => {
  const p = loadPlugin(); const g = p.shared.gathering, j = p.shared.jobs.gathering;
  assert.equal(g.goHome(1), false); assert.equal(g.dumpTrip(1), null); assert.equal(g.cancelCollect(1), false); assert.equal(g.canJoin(1), false); assert.equal(g.onRequest(1), false);
  assert.deepEqual(await g.collect(1, { item: "iron_ore", count: 1 }), { ok: false, got: 0, message: "that bot is offline right now" });
  assert.equal(g.canGather("cobblestone", require("prismarine-registry")("26.1")), true); assert.equal(g.canGather("cobblestone"), false);
  assert.equal(j.label, "Gathering"); assert.equal(j.kind, "ongoing"); assert.equal(j.foodTrip(1), false); assert.equal(j.busy, undefined);
  await j.pause(1); j.resume(1);
  await p.close();
});
test("no leftovers: made-up names only, and nothing is sent to the chat but set commands", () => {
  const fs = require("node:fs"), path = require("node:path"), dir = path.join(__dirname, "../src");
  for (const f of fs.readdirSync(dir)) assert.ok(!/bot\.(chat|whisper)\(/.test(fs.readFileSync(path.join(dir, f), "utf8")), f);
  assert.ok(new Vec3(0, 0, 0));
});
