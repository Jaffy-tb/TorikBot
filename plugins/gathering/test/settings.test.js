const { test } = require("node:test");
const assert = require("node:assert/strict");
const { apply, complete, defaults, createStore } = require("../src/settings");

const base = () => complete({});
test("defaults are the documented ones", () => {
  const { junkItems, ...rest } = defaults();
  assert.ok(junkItems.length > 40 && !junkItems.some(n => /ore|raw_|diamond|coal|log/.test(n)));
  assert.deepEqual(rest, {
    resources: [], where: "here", location: null, rtpCommand: "/rtp", teleportWaitSeconds: 10, quantity: 0, searchRadius: 64, mineMode: "xray", onlyExposed: false, explore: true,
    branchY: null, minY: null, maxY: null, healthThreshold: 8, emergencyCommand: "", healthyAt: 16, regainSeconds: 45, eatAt: 14, homeMethod: "command", homeCommand: "/home", homePosition: null,
    chestRadius: 8, dumpChests: [], foodChests: [], foodToCarry: 32, keepBlocks: 64, keepItems: ["totem_of_undying"], onlyWanted: true, dropUnwanted: "full", whenFull: "home", noGhostBlocks: true, avoidDanger: true,
    healSeconds: 120, afterHome: "start", biomes: [], rtpIfNoneMinutes: 0, homeAfter: 0, fortuneCombine: true, fortuneMinLevel: 0, fortuneMaxLevel: 15, fortuneCombinesPerTrip: 4, nether: true, netherCommand: ""
  });
});
test("lists, points and numbers are read in every accepted form", () => {
  const c = apply(base(), { resources: "Minecraft:Diamond, oak log\n\ndiamond", location: "10 -20", homePosition: { x: 1.9, y: 64, z: "-3" }, dumpChests: "1 2 3; 4,5,6", quantity: "", minY: "", searchRadius: "32.7" });
  assert.deepEqual(c.resources, ["diamond", "oak_log"]);
  assert.deepEqual(c.location, { x: 10, y: null, z: -20 });
  assert.deepEqual(c.homePosition, { x: 1, y: 64, z: -3 });
  assert.deepEqual(c.dumpChests, [{ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 }]);
  assert.equal(c.quantity, 0); assert.equal(c.minY, null); assert.equal(c.searchRadius, 32);
});
test("bad input is refused with status 400 and the field's name", () => {
  for (const [input, word] of [[{ searchRadius: 7 }, /searchRadius/], [{ where: "moon" }, /where/], [{ rtpCommand: "rtp" }, /rtpCommand/], [{ minY: 10, maxY: 5 }, /minY/], [{ healthyAt: 5 }, /healthyAt/], [{ homePosition: "1 2" }, /homePosition/], [{ dumpChests: "1 2" }, /dumpChests/]])
    assert.throws(() => apply(base(), input), e => e.status === 400 && word.test(e.message));
});
test("a blank teleport command becomes /rtp, a blank home command stays blank", () => {
  const c = apply(base(), { rtpCommand: " ", homeCommand: "" });
  assert.equal(c.rtpCommand, "/rtp"); assert.equal(c.homeCommand, "");
});
test("older stored values are understood", () => {
  assert.equal(complete({ tossUnwanted: false }).dropUnwanted, "off");
  assert.equal(complete({ tossUnwanted: true }).dropUnwanted, "full");
  assert.equal(complete({ onlyExposed: true }).mineMode, "legit");
  assert.ok(!("tossUnwanted" in complete({ tossUnwanted: false })));
  assert.equal(apply(base(), { tossUnwanted: false }).dropUnwanted, "off");
});
test("other resources protect the old haul; the same set in another order doesn't", () => {
  const a = apply(base(), { resources: ["iron", "coal"] });
  assert.equal(a.protect, undefined);
  assert.equal(apply(a, { resources: ["coal", "iron"] }).protect, undefined);
  const b = apply(a, { resources: ["diamond", "coal"] });
  assert.deepEqual(b.protect, ["iron"]); assert.equal(b.dumpBeforeSwitch, true);
  const back = apply(b, { resources: ["iron", "coal"] });
  assert.deepEqual(back.protect, ["diamond"]);
});
test("the store keeps extra keys, survives damaged JSON and sees outside changes", () => {
  const Database = require("better-sqlite3"), db = new Database(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  let clock = 1000; const store = createStore(db, () => clock);
  assert.deepEqual(store.config(1), base());
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(k, v);
  put("gathering_jobs", JSON.stringify({ 1: { resources: ["iron"], keepFoodSlots: 2 } })); clock += 1100;
  assert.equal(store.config(1).keepFoodSlots, 2);
  store.update(1, { quantity: 5 });
  assert.equal(store.config(1).keepFoodSlots, 2); assert.equal(store.config(1).quantity, 5);
  store.setOn(1, true); assert.equal(store.isOn(1), true); store.setOn(1, false);
  assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='gathering_running'").get().value), {});
  assert.equal(store.setLanding(1, { x: 5e7, y: 70, z: 0 }), false); assert.equal(store.setLanding(1, { x: 5e6, y: 70.4, z: 0 }), true);
  put("gathering_jobs", "{oops"); clock += 1100; assert.deepEqual(store.config(1), base());
  Object.defineProperty(db, "settingsVersion", { value: 1, writable: true });
  store.config(1); put("gathering_jobs", JSON.stringify({ 1: { quantity: 9 } }));
  clock += 100; assert.equal(store.config(1).quantity, 0); db.settingsVersion = 2; assert.equal(store.config(1).quantity, 9);
});
test("an old hidden limit on the haul is cleared once; one set later stays", async () => {
  const { loadPlugin } = require("./support/plugin");
  const p = loadPlugin({ oldSettings: true, jobs: { 1: { resources: ["diamond"], homeAfter: 256 }, 2: { resources: ["coal"] } } });
  assert.equal(p.stored("gathering_jobs")[1].homeAfter, 0); assert.deepEqual(p.stored("gathering_jobs")[2], { resources: ["coal"] });
  assert.ok(p.logs.some(l => /switched off for 1 bot:/.test(l.text)));
  await p.call("PUT", "/gathering/1/config", { homeAfter: 500 }); await p.plugin.shutdown(); p.plugin.init(p.ctx);
  assert.equal(p.stored("gathering_jobs")[1].homeAfter, 500); await p.close();
});
