const { createWorld, item, wait, HOME, Vec3 } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const MIN = 60000, DAEMON = { tag: "Custom Boss" };
function start(config = {}, bot = {}) {
  const j = { kind: "ongoing", label: "XP farm", calls: [], has: () => true, pause: async () => { j.calls.push("pause"); }, resume: async (id, o) => { j.calls.push("resume"); j.back = o.back; } };
  const w = createWorld({ jobs: { xpfarm: j }, settings: { combat_bots: { 7: { homeSpot: HOME, fleeMobs: ["warden", "Custom Boss"], traceHideText: "is following your connection", storageArmor: false, ...config } } } });
  return { w, j, bot: w.connect({ at: [20.5, 64, 10.5], ...bot }) };
}
const near = (bot, name = "zombie", far = 4, more) => bot.spawnMob(name, bot.entity.position.x + far, 64, bot.entity.position.z, more);
const commands = bot => bot.chats.filter(c => c[0] === "/");

test("hurt at home: /rtp, heal to 18, /home, back to its job", async () => {
  const { w, bot, j } = start({ auraDefend: true }, { items: [item("diamond_sword")] }); const z = near(bot); bot.hurt(14, z); await wait(6000); bot.hurt(10, z); await wait(3000); assert.deepStrictEqual(bot.chats, []);
  await wait(4000); bot.hurt(9, z); assert.ok(bot.torikHold); assert.ok(w.combat.isFleeing(7)); bot.remove(z);
  await wait(20000); assert.deepStrictEqual(commands(bot), ["/rtp"]); assert.deepStrictEqual(j.calls, ["pause"]); assert.ok((await w.overview(7)).forced.killAura);
  bot.heal(17); await wait(2 * MIN); assert.deepStrictEqual(commands(bot), ["/rtp"]); bot.heal(18); await wait(15000);
  assert.deepStrictEqual(commands(bot), ["/rtp", "/home"]); assert.deepStrictEqual(j.calls, ["pause", "resume"]); assert.ok(j.back instanceof Vec3); assert.strictEqual(bot.torikHold, null); assert.strictEqual(w.combat.forced(7).killAura, false); assert.deepStrictEqual(w.read("combat_flee"), {}); w.close();
});
test("hit during the warm-up: it moves away and sends the command again", async () => {
  const { w, bot } = start(); const z = near(bot, "zombie", 3); bot.hurt(9, z); await wait(20000, () => bot.chats.length === 1); await wait(1000); bot.hurt(8, z); await wait(20000, () => bot.chats.length === 2);
  assert.deepStrictEqual(bot.chats, ["/rtp", "/rtp"]); assert.ok(bot.entity.position.distanceTo(z.position) > 8); w.close();
});
test("when it doesn't run", async () => {
  for (const [config, at, food] of [[{}, [5000.5, 64, 0.5], 20], [{ fleeLow: false }, null, 20], [{}, null, 0]]) {
    const { w, bot } = start(config, at ? { at } : {}); bot.food = food; if (food) near(bot); bot.hurt(5); await wait(3000); assert.ok(!bot.torikHold); w.close();
  }
});
test("listed mobs: a Warden from afar, others when close or coming closer", async () => {
  for (const [name, far, more, runs] of [["warden", 8, {}, true], ["zombie", 5, DAEMON, true], ["warden", 40, {}, false], ["zombie", 3, {}, false], ["zombie", 10, DAEMON, false]]) {
    const { w, bot } = start(); near(bot, name, far, more); await wait(2500); assert.strictEqual(w.combat.isFleeing(7), runs, `${name} at ${far}`); w.close();
  }
  const { w, bot } = start(), d = near(bot, "zombie", 10.5, DAEMON);
  for (let i = 0; i < 6; i++) { d.position.x += i % 2 ? 1.2 : -1.2; await wait(1000); } assert.ok(!w.combat.isFleeing(7), "only wandering");
  bot.entity.position.x += 2.5; await wait(1500); assert.ok(!w.combat.isFleeing(7), "the bot walked toward it"); bot.entity.position.x -= 2.5; await wait(3000);
  d.position.x -= 2.5; await wait(700); assert.ok(w.combat.isFleeing(7)); assert.match(w.told(/Running away/)[0].text, /Custom Boss is 8 blocks away \(coming closer/); w.close();
});
test("hard hits: 8 of 20 at once from a mob, not from a fall or spread out", async () => {
  let { w, bot } = start(); const z = near(bot); await wait(600); bot.heal(20); bot.hurt(12, z); assert.ok(w.combat.isFleeing(7)); w.close();
  ({ w, bot } = start()); await wait(600); bot.heal(20); bot.hurt(12); await wait(1000); assert.ok(!w.combat.isFleeing(7)); w.close();
  ({ w, bot } = start()); const y = near(bot); bot.heal(20); for (const h of [18, 16, 14, 12]) { bot.hurt(h, y); await wait(2600); } assert.ok(!w.combat.isFleeing(7)); w.close();
});
test("the log names who hit it; a spider and a far skeleton count too", async () => {
  for (const [name, far] of [["spider", 3], ["skeleton", 15]]) { const { w, bot } = start(), e = near(bot, name, far); bot.hurt(8, e); await wait(15000, () => bot.chats.length > 0); assert.ok(w.logged(new RegExp(`last hit by ${name}, ${far} blocks`)).length, name); assert.ok(bot.pathfinder.walks > 0); w.close(); }
  const { w, bot } = start(); bot.hurt(8); await wait(3000); assert.ok(w.logged(/no attacker/).length); assert.strictEqual(bot.pathfinder.walks, 0); w.close();
});
test("away because of a listed mob: 45 s, the next time 90 s", async () => {
  const { w, bot } = start({ fleeWatch: false }); const stay = [];
  for (let i = 0; i < 2; i++) { const d = near(bot, "zombie", 5, DAEMON); await wait(5000); bot.remove(d); await wait(5 * MIN, () => !w.combat.isFleeing(7)); const s = bot.sent.slice(-2); stay.push(s[1].t - s[0].t); await wait(10000); }
  assert.ok(stay[0] >= 45000 && stay[0] < 80000, String(stay)); assert.ok(stay[1] >= 90000, String(stay)); w.close();
});
test("no food to heal with: home at once, and food is fetched there", async () => {
  const { w, bot } = start(); let fetched = 0; w.shared.autoeat = { isEating: () => false, foodCount: () => 0, eatNow: async () => {}, safePoint: async () => { fetched++; assert.ok(bot.torikHoldMine()); } };
  bot.food = 10; near(bot); bot.hurt(8, null); await wait(MIN); assert.deepStrictEqual(commands(bot), ["/rtp", "/home"]); assert.strictEqual(fetched, 1); assert.strictEqual(bot.torikHold, null); w.close();
});
test("traced while away: no /home until the trace is over", async () => {
  const { w, bot, j } = start(); near(bot); bot.hurt(8); await wait(15000); bot.say("▲ someone is following your connection."); bot.heal(20); await wait(4 * MIN);
  assert.deepStrictEqual(commands(bot), ["/rtp", "/spawn"]); await wait(4 * MIN); assert.strictEqual(commands(bot).at(-1), "/home"); assert.ok(!bot.torikHold); assert.deepStrictEqual(j.calls, ["pause", "resume"]); w.close();
});
test("a reconnect while away: home, and the paused job goes on", async () => {
  const { w, bot, j } = start(); near(bot); bot.hurt(8); await wait(20000); const at = bot.entity.position; bot.leave(); await wait(5000);
  const again = w.connect({ keep: true, at: [at.x, at.y, at.z] }); await wait(MIN); assert.deepStrictEqual(commands(again), ["/home"]); assert.strictEqual(j.calls.filter(c => c === "resume").length, 1); assert.strictEqual(j.calls.at(-1), "resume"); assert.ok(!again.torikHold); w.close();
});
test("the shared watch keeps it away while another bot still sees the mob", async () => {
  const { w, bot, j } = start(), other = w.connect({ id: 8, name: "Watcher", at: [20.5, 64, 40.5] }); w.put("combat_bots", { ...w.read("combat_bots"), 8: { homeSpot: HOME, fleeMobs: ["Custom Boss"] } });
  const d = near(bot, "zombie", 5, DAEMON), seen = other.spawnMob("zombie", 25.5, 64, 12.5, DAEMON), t = Date.now(); await wait(20000); bot.remove(d); await wait(160000); other.remove(seen);
  await wait(3 * MIN); assert.deepStrictEqual(commands(bot), ["/rtp", "/home"]); assert.ok(bot.sent[1].t - t >= 180000); assert.match(w.logged(/staying away/)[0].text, /a Custom Boss was seen \d+ blocks from where it left \d+ s ago \(by Watcher\)/); assert.strictEqual(w.logged(/staying away/).length, 1);
  assert.deepStrictEqual(j.calls, ["pause", "resume"]); w.close();
});
test("still there every time it comes back: 4 trips, then back to work", async () => {
  const { w, bot, j } = start(), d = near(bot, "zombie", 5, DAEMON), jump = bot.jump; bot.jump = to => { if (to.x < 1000) bot.entities[d.id] = d; else delete bot.entities[d.id]; jump(to); };
  await wait(20 * MIN, () => j.calls.includes("resume")); assert.deepStrictEqual(commands(bot), Array(4).fill(["/rtp", "/home"]).flat()); assert.strictEqual(w.logged(/back home, but/).length, 3); assert.ok(w.logged(/after 3 more trips out; back to work anyway/).length); assert.deepStrictEqual(j.calls, ["pause", "resume"]); w.close();
});
test("a bot that left for low health doesn't wait for a sighting", async () => {
  const { w, bot } = start(), other = w.connect({ id: 8, at: [20.5, 64, 40.5] }); w.put("combat_bots", { ...w.read("combat_bots"), 8: { homeSpot: HOME, fleeMobs: ["Custom Boss"] } }); other.spawnMob("zombie", 20.5, 64, 25.5, DAEMON);
  near(bot, "zombie"); bot.hurt(8); await wait(12000); bot.heal(20); await wait(40000); assert.deepStrictEqual(commands(bot), ["/rtp", "/home"]); w.close();
});
test("a way home that never works lets go of the job in the end", async () => {
  const { w, bot, j } = start(); bot.teleportsWork = c => c !== "/home"; near(bot); bot.hurt(8); await wait(15000); bot.heal(20); await wait(15 * MIN);
  assert.strictEqual(commands(bot).filter(c => c === "/home").length, 10); assert.ok(!bot.torikHold); assert.deepStrictEqual(j.calls, ["pause", "resume"]); assert.match((await w.overview(7)).flee.problem, /couldn't get back home/); w.close();
});
