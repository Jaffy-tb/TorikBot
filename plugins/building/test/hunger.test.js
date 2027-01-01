// out on a trip with nothing to eat, a bot of a crew stood there with half a heart. Gathering waited
// for its health, and Base building only looked at Auto eat's call between two trips.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), plugin = require("../index"), HOME = new Vec3(3.5, 65, 3.5), OUT = new Vec3(-70.5, 65, 60.5);
for (const gear of [false, true]) test(`starving on a trip${gear ? " for its own gear" : ""}: it stops mining, gets food first, and then goes on`, { timeout: 150000 }, async () => {
  const asked = []; let stopped = null, end = null, tools = 0;
  plugin._handmade({ tools: () => { tools++; return null; }, raw: (reg, list) => list.map(x => ({ item: "cobblestone", count: x.count || 1 })), isRaw: n => n === "cobblestone", make: async () => { throw new Error("nothing here"); }, plan: () => ({ steps: [], raw: new Map() }) });
  const rtp = { at: OUT, world: "overworld" }, t = await setup({ rtp, others: { gathering: { canGather: () => true, cancelCollect(id, why) { stopped = why; end?.({ ok: false, got: 0, message: why }); }, collect: (id, q) => { asked.push({ food: t.live.get(id).food, item: q.item }); return new Promise(done => { end = done; }); } } } });
  try {
    const lead = t.add(), mate = t.add(); for (const x of [lead, mate]) { await t.enter(x.id, HOME, "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; }
    const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
    assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear, at: "-1 65 -1", dimension: "the_end" })).code, 200);
    const bot = t.live.get(lead.id), feed = food => t.w.players.get(lead.name).c.write("update_health", { health: food > 6 ? 20 : 1, food, foodSaturation: 0 }), food = () => bot.inventory.items().filter(i => i.name === "beef").reduce((n, i) => n + i.count, 0); t.w.give(lead.name, "bread", 32);
    const c = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(c.code, 200, c.out.error); await t.wait(500); await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    assert.ok(await t.until(() => asked.length, 40000), "it never went out"); assert.equal(stopped, null);
    t.w.take(lead.name, "bread", 64); for (let i = 0; i < 6; i++) t.w.spawnMob(lead.name, "cow", OUT.offset(6 + i * 2, 0, i - 3), "beef", 8); feed(2); const before = asked.length, hungry = setInterval(() => { if (food() < 1 && bot.food > 2) feed(2); }, 100);
    try { assert.ok(await t.until(() => stopped, 6000), "it went on mining"); assert.match(stopped, /nothing left to eat/); assert.ok(await t.until(() => food() >= 8, 60000), JSON.stringify((await t.view()).bots.map(x => x.work))); assert.equal(asked.length, before, "mining came before the food"); } finally { clearInterval(hungry); }
    rtp.at = new Vec3(60.5, 65, -60.5); feed(20); assert.ok(await t.until(() => asked.length > before, 60000), `it never went back to work: ${JSON.stringify((await t.view()).bots.map(x => x.work))}`); assert.ok(asked.at(-1).food > 6);
  } finally { plugin._handmade(null); await t.close(); }
});

// at 0 food a bot got one sheep, and was mining again nine seconds later.
test("at 0 food one chop doesn't send it back to mining: it eats, hunts at another place, heals, and only then mines", { timeout: 320000 }, async () => {
  const asked = []; plugin._handmade({ tools: () => null, raw: (reg, list) => list.map(x => ({ item: "cobblestone", count: x.count || 1 })), isRaw: n => n === "cobblestone", make: async () => { throw new Error("nothing here"); }, plan: () => ({ steps: [], raw: new Map() }) });
  const FAR = new Vec3(60.5, 65, -60.5), rtp = { at: OUT, world: "overworld" }; let bar = 20, hp = 20, t, heal; const say = name => t.w.players.get(name).c.write("update_health", { health: hp, food: bar, foodSaturation: 0 }), meat = b => b.inventory.items().filter(i => i.name === "beef").reduce((n, i) => n + i.count, 0);
  t = await setup({ size: 10, rtp, others: { autoeat: { switchOn() {}, eatNow: async b => { if (!meat(b) || bar >= 20) return null; t.w.take(b.username, "beef", 1); bar = Math.min(20, bar + 3); say(b.username); await t.wait(200); return "beef"; } }, gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); asked.push({ who: b.username, food: b.food, health: b.health, meat: meat(b) }); await t.wait(1000); return { ok: false, got: 0, message: "" }; } } } });
  try {
    const lead = t.add(), mate = t.add(); for (const x of [lead, mate]) { await t.enter(x.id, HOME, "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; } const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
    assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end" })).code, 200); bar = 0; hp = 1; say(lead.name);
    t.w.spawnMob(lead.name, "sheep", OUT.offset(5, 0, 0), "beef", 1); const bot = t.live.get(lead.id); heal = setInterval(() => { if (bar >= 18 && hp < 20) { hp++; say(lead.name); } if (meat(bot) || bar) rtp.at = FAR; if (rtp.at === FAR && !rtp.set && bot.entity?.position.distanceTo(FAR) < 40) { rtp.set = true; for (let i = 0; i < 6; i++) t.w.spawnMob(lead.name, "cow", FAR.offset(5 + i, 0, i - 3), "beef", 6); } }, 300);
    const c = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(c.code, 200, c.out.error);
    await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    assert.ok(await t.until(() => asked.length, 260000), `${JSON.stringify([bar, hp, meat(bot), rtp, (await t.view()).bots.map(x => x.work)])}\n${t.logs.slice(-15).join("\n")}`); assert.ok(rtp.set, `it never looked at another place ${JSON.stringify(asked)}\n${t.logs.slice(-15).join("\n")}`); assert.ok(asked[0].food >= 15 && asked[0].health >= 12 && asked[0].meat >= 5, JSON.stringify(asked[0]));
  } finally { clearInterval(heal); plugin._handmade(null); await t.close(); }
});

// three bots carried about thirty cooked pieces each, and a fourth went from 0 food to half a heart hunting at night.
test("a hungry bot gets food from one at the build that has plenty, from bag to bag", { timeout: 120000 }, async () => {
  const t = await setup({ others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async () => { await t.wait(1000); return { ok: false, got: 0, message: "" }; } } } });
  try {
    const poor = t.add(), rich = t.add(), low = { food: 4, health: 6 }; for (const [x, dx] of [[poor, 0], [rich, 6]]) { await t.enter(x.id, HOME.offset(dx, 0, 0), "the_end"); t.homes[x.name] = { at: HOME.offset(dx, 0, 0), world: "the_end" }; } for (const [n, c] of [["cooked_beef", 33], ["cobbled_deepslate", 256], ["cobbled_deepslate_slab", 192], ["glass", 64], ["dirt", 128], ["diamond_pickaxe", 1]]) t.w.give(rich.name, n, c); await t.wait(300);
    const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
    assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end" })).code, 200);
    t.w.players.get(poor.name).c.write("update_health", { health: low.health, food: low.food, foodSaturation: 0 }); await t.wait(300);
    assert.equal((await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: rich.id, bots: [poor.id], count: 0, homesHere: true, agreed: true })).code, 200);
    const has = (x, n) => t.live.get(x.id).inventory.items().filter(i => i.name === n).reduce((c, i) => c + i.count, 0), said = async () => JSON.stringify([t.w.log.thrown, t.logs.slice(-6), (await t.view()).bots.map(b => b.work)]);
    assert.ok(await t.until(() => has(poor, "cooked_beef") > 0, 60000), await said()); assert.equal(has(poor, "cooked_beef"), 6, await said()); assert.equal(has(rich, "cooked_beef"), 27, "it keeps most of it");
  } finally { await t.close(); }
});

test("a bot with nothing to lay gets blocks from one that has stacks of them, and both build", { timeout: 160000 }, async () => {
  const t = await setup({ others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async () => { await t.wait(1000); return { ok: false, got: 0, message: "" }; } } } });
  try {
    const poor = t.add(), rich = t.add(); for (const [x, dx] of [[poor, 0], [rich, 6]]) { await t.enter(x.id, HOME.offset(dx, 0, 0), "the_end"); t.homes[x.name] = { at: HOME.offset(dx, 0, 0), world: "the_end" }; } for (const [n, c] of [["bread", 32], ["cobbled_deepslate", 512], ["cobbled_deepslate_slab", 192], ["glass", 64], ["dirt", 128], ["diamond_pickaxe", 1]]) t.w.give(rich.name, n, c); await t.wait(300);
    const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
    assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end" })).code, 200);
    for (const [n, c] of [["bread", 32], ["diamond_pickaxe", 1], ["dirt", 128]]) t.w.give(poor.name, n, c); await t.wait(300);
    assert.equal((await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: rich.id, bots: [poor.id], count: 0, homesHere: true, agreed: true })).code, 200);
    const has = (x, n) => t.live.get(x.id).inventory.items().filter(i => i.name === n).reduce((c, i) => c + i.count, 0), said = async () => JSON.stringify([t.w.log.thrown, t.logs.slice(-6), (await t.view()).bots.map(b => b.work)]);
    const work = async () => (await t.view()).bots.find(b => b.id === poor.id).work;
    assert.ok(await t.until(async () => (await work())?.placed >= 10, 120000), await said()); assert.ok(t.w.log.thrown.some(x => x[0] === rich.name && /deepslate/.test(x[1]) && x[3] === poor.name), await said()); assert.ok(!t.said.some(x => x === `${poor.name} /rtp`), "it went out all the same");
  } finally { await t.close(); }
});
