// three times in one day): a bot stood at one step for good until somebody stopped and started its work.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), { addBenches } = require("./support/benches"), plugin = require("../index"), hand = require("../src/handmade"), { LIMITS } = require("../src/runner"), HOME = new Vec3(3.5, 65, 3.5), OUT = new Vec3(-70.5, 65, 60.5);
async function start(t, over = {}) {
  const lead = t.add(), mate = t.add(); for (const x of [lead, mate]) { await t.enter(x.id, HOME, "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; }
  const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
  assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end", ...over })).code, 200);
  return { lead, go: async () => { const c = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(c.code, 200, c.out.error); await t.call("post", "/building/bots/:id/stop", { id: mate.id }); } };
}
test("a step that never ends: the bot's work starts again by itself", { timeout: 120000 }, async () => {
  const was = { ...LIMITS }; let calls = 0, lead; plugin._handmade({ tools: () => null, raw: (reg, list) => list.map(x => ({ item: "cobblestone", count: x.count || 1 })), isRaw: n => n === "cobblestone", make: async () => { throw new Error("nothing here"); }, plan: () => ({ steps: [], raw: new Map() }) });
  const t = await setup({ rtp: { at: OUT, world: "overworld" }, others: { gathering: { canGather: () => true, cancelCollect() {}, collect: id => id === lead?.id && ++calls === 1 ? new Promise(() => {}) : t.wait(500).then(() => ({ ok: false, got: 0, message: "" })) } } });
  try {
    const s = await start(t); lead = s.lead; t.w.give(lead.name, "bread", 32); t.w.give(lead.name, "diamond_pickaxe", 1); await s.go();
    assert.ok(await t.until(() => calls === 1, 50000), t.logs.slice(-10).join("\n")); Object.assign(LIMITS, { hangs: 6000 }); assert.ok(await t.until(() => calls > 1, 50000), `still there\n${t.logs.slice(-10).join("\n")}`); assert.ok(t.logs.some(l => /nothing moved for minutes at "gathering/.test(l)), t.logs.slice(-10).join("\n"));
  } finally { Object.assign(LIMITS, was); plugin._handmade(null); await t.close(); }
});
test("no pickaxe left and shut in by deepslate: it doesn't dig a quarter of an hour by hand, it goes somewhere else and makes one", { timeout: 150000 }, async () => {
  const rtp = { at: OUT, world: "overworld" }, t = await setup({ rtp, build: ({ set }) => { for (let x = -74; x <= -68; x++) for (let z = 57; z <= 63; z++) for (let y = 65; y <= 68; y++) if (x !== -71 || z !== 60 || y > 66) set(x, y, z, "deepslate", { axis: "y" }); }, others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async () => { await t.wait(1000); return { ok: false, got: 0, message: "" }; } } } });
  plugin._handmade(hand); addBenches(t.w, null, { ms: 30 }); hand._test.fast(30);
  try {
    const { lead, go } = await start(t); for (const [n, c] of [["bread", 32], ["oak_planks", 20], ["stick", 8], ["crafting_table", 1]]) t.w.give(lead.name, n, c); await go(); const bot = t.live.get(lead.id), out = () => t.said.filter(x => x.startsWith(lead.name) && /\/rtp/.test(x)).length;
    assert.ok(await t.until(() => out() > 0, 40000)); await t.wait(1500); rtp.at = new Vec3(60.5, 65, -60.5);
    assert.ok(await t.until(() => bot.inventory.items().some(i => i.name === "wooden_pickaxe"), 60000), `${out()} ${JSON.stringify((await t.view()).bots.map(x => x.work?.detail))}\n${t.logs.slice(-10).join("\n")}`);
  } finally { plugin._handmade(null); await t.close(); }
});
