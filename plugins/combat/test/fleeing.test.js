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
test("hit during the warm-up: once more at once, then it moves away and sends the command again", async () => {
  const { w, bot } = start(); const z = near(bot, "zombie", 3); bot.hurt(9, z); await wait(20000, () => bot.chats.length === 1); assert.strictEqual(bot.pathfinder.walks, 0, "the first one goes out at once");
  await wait(1000); bot.hurt(8, z); await wait(20000, () => bot.chats.length === 2); assert.ok(bot.entity.position.distanceTo(z.position) < 5, "the second one too, where it stands");
  await wait(1000); bot.hurt(7, z); await wait(20000, () => bot.chats.length === 3);
  assert.deepStrictEqual(bot.chats, ["/rtp", "/rtp", "/rtp"]); assert.ok(bot.entity.position.distanceTo(z.position) > 8); w.close();
});
// 2.0.2: where /rtp is instant, a strong mob took a bot from 20 to 0 in four seconds while it ran and
// then waited to stand still before sending /rtp.
const instant = bot => { bot.warmup = c => c !== "/rtp"; bot.teleportMs = c => c === "/rtp" ? 150 : 3000; };
// A fast mob that stays next to the bot and hits it every `every` ms while it is near.
function chaser(bot, mob, every = 500, damage = 6) {
  const t = setInterval(() => {
    if (!(bot.health > 0) || bot.entity.position.distanceTo(mob.position) > 16) return;
    mob.position = bot.entity.position.offset(1.5, 0, 0); bot.hurt(Math.max(0, bot.health - damage), mob);
  }, every);
  return () => clearInterval(t);
}
test("an instant /rtp goes out at once: a fast mob that hits hard can't stop it (2.0.2)", async () => {
  const { w, bot } = start(); instant(bot); let walks = null; const chat = bot.chat;
  bot.chat = text => { if (walks === null && text === "/rtp") walks = bot.pathfinder.walks; return chat(text); };
  const d = near(bot, "zombie", 6, DAEMON), from = bot.entity.position.clone(), stop = chaser(bot, d);
  await wait(10000, () => bot.entity.position.distanceTo(from) > 1000 || !(bot.health > 0)); stop();
  assert.ok(bot.health > 0, `died: health ${bot.health}`); assert.ok(bot.entity.position.distanceTo(from) > 1000, "jumped away");
  assert.strictEqual(commands(bot)[0], "/rtp"); assert.strictEqual(walks, 0, "sent before any running"); w.close();
});
test("not hit and no jump (a cooldown): it gets away first instead of sending again where it stands (2.0.2)", async () => {
  const { w, bot } = start(); let refuse = 1; bot.teleportsWork = c => !(c === "/rtp" && refuse-- > 0);
  const d = near(bot, "zombie", 5, DAEMON); await wait(30000, () => commands(bot).length === 2);
  assert.deepStrictEqual(commands(bot), ["/rtp", "/rtp"]); assert.ok(bot.sent[1].t - bot.sent[0].t >= 4500, "waited for the first one");
  assert.ok(bot.entity.position.distanceTo(d.position) > 8, "moved away before the second one"); assert.ok(w.logged(/sent at once didn't move the bot within 4.5 s/).length);
  await wait(10000); assert.ok(bot.entity.position.x > 1000, "the second one went through"); w.close();
});
test("hurt again out in the wild by a mob that keeps hitting: /rtp at once there too (2.0.2)", async () => {
  const { w, bot } = start(); instant(bot); near(bot); bot.hurt(8);
  await wait(10000, () => bot.entity.position.x > 1000); const out = bot.entity.position.clone(); await wait(3000);
  const m = bot.spawnMob("zombie", out.x + 2, out.y, out.z), stop = chaser(bot, m, 500, 2);
  await wait(10000, () => bot.entity.position.distanceTo(out) > 500 || !(bot.health > 0)); stop();
  assert.ok(bot.health > 0, `died: health ${bot.health}`); assert.ok(bot.entity.position.distanceTo(out) > 500, "jumped again");
  assert.strictEqual(commands(bot).filter(c => c === "/rtp").length, 2); w.close();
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
  for (const [name, far] of [["spider", 3], ["skeleton", 15]]) { const { w, bot } = start(), e = near(bot, name, far); bot.hurt(8, e); await wait(15000, () => bot.chats.length > 0); assert.ok(w.logged(new RegExp(`last hit by ${name}, ${far} blocks`)).length, name); assert.strictEqual(bot.pathfinder.walks, 0, `${name}: the command goes out before any running (2.0.2)`); w.close(); }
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
test("starving in the middle of a job: the job waits while Auto eat gets food, and running away goes first", async () => {
  const { w, bot } = start(); const seen = []; let inside = null; assert.strictEqual(await w.combat.holdFor(99, async () => {}), null, "no such bot");
  // The walk of a job that was under way starts again afterwards.
  const { goals } = require("mineflayer-pathfinder"), job = bot.pathfinder.goto(new goals.GoalNear(60, 64, 10, 1)).then(() => seen.push("job there"), e => seen.push(`job: ${e.message}`));
  await wait(1000); const at = bot.entity.position.clone();
  const r = w.combat.holdFor(7, async () => { inside = !!bot.torikHold && bot.torikHoldMine(); await bot.pathfinder.goto(new goals.GoalNear(at.x, 64, at.z - 8, 1)); seen.push("food"); return "ate"; });
  await wait(20000, () => seen.length >= 1); assert.deepStrictEqual(seen, ["food"]); assert.strictEqual(inside, true); assert.strictEqual(await r, "ate"); await wait(100); assert.ok(!bot.torikHold);
  await wait(40000, () => seen.length >= 2); assert.deepStrictEqual(seen, ["food", "job there"]); await job;
  // A mob comes while it is at it.
  let why = null; const long = w.combat.holdFor(7, async () => { for (;;) { await bot.pathfinder.goto(new goals.GoalNear(20 + Math.random() * 9, 64, 10, 1)); await new Promise(r => setTimeout(r, 500)); } }).catch(e => { why = e.message; });
  await wait(2000); bot.food = 10; const z = near(bot); bot.hurt(8, z); await wait(3000); assert.ok(w.combat.isFleeing(7)); assert.strictEqual(await w.combat.holdFor(7, async () => "no"), null, "not now"); bot.remove(z);
  await wait(30000, () => why); assert.match(why, /more urgent|goal was changed/); await long; w.close();
});
test("others can ask how NoFall looks after a bot's falls right now", async () => {
  const how = async (c, more) => { const { w } = start({ homeSpot: null, ...c, ...more }); await wait(1000); const r = w.combat.noFall(7); w.close(); return r; };
  assert.strictEqual(await how({ noFall: true, noFallMode: "packet" }), "packet"); assert.strictEqual(await how({ noFall: true, noFallMode: "both" }), "both");
  assert.strictEqual(await how({ noFall: true, noFallMode: "both" }, { homeSpot: HOME }), "packet", "no water near home");
  assert.strictEqual(await how({ noFall: false }), null); assert.strictEqual(await how({ noFall: true, flight: true }), null, "flying looks after it then");
  const { w } = start(); assert.strictEqual(w.combat.noFall(99), null, "no such bot"); w.close();
});
