// A crew on its own from bare hands to a finished building: the real Gathering plugin mines, handmade.js
// crafts and smelts, and the bots carry it to the End and build.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), { addBenches } = require("./support/benches"), hand = require("../src/handmade"), gathering = require("../../gathering");
const LOOT = { stone: "cobblestone", grass_block: "dirt", coal_ore: "coal", iron_ore: "raw_iron", oak_leaves: null, spruce_leaves: null };
// lost: out there all its pickaxes are gone, twice. It makes a new one and goes on, without asking Gathering over and over.
for (const lost of [false, true]) test(lost ? "loses its pickaxes on the way, makes new ones and finishes the building" : "bare hands to a finished building in the End, with real mining and crafting", { timeout: 580000 }, async () => {
  const t = await setup({ rtp: { at: new Vec3(-60.5, 65, 60.5), world: "overworld" }, build: ({ set }) => {
    // What is to be copied, and a place with wood, sand, coal and iron.
    for (let x = 20; x <= 23; x++) for (let z = 20; z <= 23; z++) { set(x, 65, z, "cobblestone"); if (x === 20 || z === 20) for (let y = 66; y < 68; y++) set(x, y, z, x === 20 && z > 20 ? "glass" : "cobblestone"); } set(23, 65, 20, "dirt"); set(-60, 65, 50, "dirt"); set(-60, 65, 51, "dirt"); set(22, 66, 22, "chest", { facing: "south", type: "single" }); set(23, 66, 23, "torch"); for (let x = 21; x <= 23; x++) set(x, 68, 20, "cobblestone_slab", { type: "bottom" });
    for (const [x, z] of [[-70, 50], [-75, 56], [-52, 52], [-66, 72], [-80, 66], [-48, 70]]) { for (let y = 65; y < 70; y++) set(x, y, z, "spruce_log", { axis: "y" }); for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let y = 68; y < 71; y++) set(x + a, y, z + b, "spruce_leaves", { persistent: "false", distance: "1" }); set(x, 70, z, "spruce_leaves", { persistent: "false", distance: "1" }); }
    for (let x = -60; x < -52; x++) for (let z = 74; z < 80; z++) for (let y = 62; y <= 64; y++) set(x, y, z, "sand");
    for (let x = -84; x < -40; x++) for (let z = 46; z < 90; z++) { const k = (x * 3 + z * 5 + 900) % 13; set(x, 63, z, "andesite"); if (k === 0) set(x, 62, z, "coal_ore"); else if (k === 6) set(x, 61, z, "iron_ore"); }
    for (let x = -84; x < -76; x++) for (let z = 74; z < 84; z++) for (let y = 65; y < 68; y++) set(x, y, z, (x + y + z) % 5 === 0 ? "coal_ore" : (x + 2 * y + z) % 6 === 0 ? "iron_ore" : "stone");
  } });
  const b = addBenches(t.w, null, { ms: 60 }); hand._test.fast(60); t.w.loot = n => n in LOOT ? LOOT[n] : /leaves/.test(n) ? null : t.w.registry.itemsByName[n] ? n : null;
  gathering.init({ ...t.ctx, bot: t.ctx.bot }); const told = [], G = globalThis.TorikBotShared.gathering, ask = G.collect; let gone = 0, soon = false;
  G.collect = async (id, q) => {
    const x = t.live.get(id), picks = () => x?.inventory?.items().filter(i => /_pickaxe$/.test(i.name)) || [], take = () => { gone++; for (const i of picks()) t.w.take(x.username, i.name, 9); };
    if (lost && gone === 0 && q.item === "raw_iron" && picks().length) take(); else if (lost && !soon && gone === 1 && /coal|raw_iron|cobblestone/.test(q.item) && picks().some(i => i.name === "stone_pickaxe")) { soon = true; setTimeout(take, 1500); }
    const r = await ask(id, q); if (/needs a/.test(r?.message || "")) told.push(`${q.item}: ${r.message}`); return r;
  };
  try {
    const lead = t.add(); await t.enter(lead.id, new Vec3(-1.5, 65, 0.5), "the_end"); const r0 = await t.call("post", "/building/copy", {}, { bot: lead.id, corner1: "20 65 20", corner2: "23 68 23", mode: "copy", name: "Hut" }); assert.equal(r0.code, 200, r0.out.error); const bid = r0.out.result.id;
    const put = await t.call("put", "/building/builds/:bid", { bid }, { at: "3 65 -3", returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false }); assert.equal(put.code, 200, put.out.error);
    const before = await t.call("get", "/building/builds/:bid/before", { bid }); assert.deepEqual(before.out.uses.you, []); assert.ok(before.out.uses.get.some(x => x.item === "sand"));
    const fed = setInterval(() => { for (const x of t.live.values()) if (t.w.players.has(x.username) && !x.inventory.items().some(i => i.name === "bread")) t.w.give(x.username, "bread", 32); }, 500); fed.unref();
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, count: 1, homeHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const done = await t.until(async () => (await t.view()).builds.find(x => x.id === bid).done, 560000); assert.ok(done, JSON.stringify((await t.view()).bots.map(x => x.work)));
    for (const [x, y, z, n] of [[3, 65, -3, "cobblestone"], [3, 66, -1, "glass"], [5, 66, -1, "chest"], [6, 66, 0, "torch"], [5, 68, -3, "cobblestone_slab"]]) assert.equal(t.w.at(x, y, z).name, n); assert.equal(b.left, 0, "something was left in a furnace");
    if (process.env.VERBOSE) console.log(gone, told); if (lost) { assert.equal(gone, 2); assert.ok(told.length >= 1 && told.length <= 6, told.join("; ")); }
  } finally { clearInterval(); await gathering.shutdown(); await t.close(); }
});
