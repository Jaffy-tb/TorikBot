const { createWorld: world, item, wait, goals, Vec3, HOME } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const LINE = "▲ §cSomeone is following your connection.", MIN = 60000;
const createWorld = (o = {}) => world({ ...o, settings: { ...o.settings, combat_bots: { 7: { traceHideText: "someone is following your connection", ...o.settings?.combat_bots?.[7] } } } });
test("no chat text set: never hides; a text set later counts, whatever its case", async () => {
  const w = world(), bot = w.connect({ at: [5000.5, 64, 0.5] });
  bot.say(LINE); await wait(3000); assert.ok(!w.combat.isHiding(7)); assert.deepStrictEqual(bot.chats, []);
  w.put("combat_bots", { 7: { traceHideText: "Watch out (bot)" } }); await wait(3000);
  bot.say("watch out bot"); assert.ok(!w.combat.isHiding(7)); bot.say("! WATCH OUT  (BOT) !"); assert.ok(w.combat.isHiding(7)); w.close();
});
function job(more = {}) {
  const j = { kind: "ongoing", label: "Fishing", calls: [], has: id => id === 7, pause: async () => { j.calls.push("pause"); }, resume: async (id, o) => { j.calls.push(["resume", o]); }, ...more };
  return j;
}
const commands = bot => bot.chats.filter(c => c[0] === "/");

test("a full round near home: held, chest closed, job paused, /spawn, then /home and back to its place", async () => {
  const fishing = job(), onDemand = job({ kind: "request" }), others = job({ has: () => false });
  const w = createWorld({ jobs: { fishing, onDemand, others }, settings: { combat_bots: { 7: { homeSpot: HOME } } } }), bot = w.connect({ at: [30.5, 64, 20.5] });
  w.chest(32, 64, 20, [item("bread")]);
  bot.openBlock(w.blockAt(new Vec3(32, 64, 20))); await wait(200); assert.ok(bot.currentWindow);
  bot.say(LINE); assert.ok(bot.torikHold); assert.strictEqual(bot.currentWindow, null);
  await assert.rejects(bot.clickWindow(0, 0, 1), /hiding at spawn/);
  await wait(8000); assert.deepStrictEqual(commands(bot), ["/spawn"]); assert.ok(bot.entity.position.x > 2000); assert.deepStrictEqual(fishing.calls, ["pause"]); assert.ok(w.combat.isHiding(7));
  for (const c of ["/home", "/home base", "/back", "/warp shop", "/tpa Bob", "/h"]) { bot.chat(c); assert.ok(!bot.chats.includes(c), c); }
  bot.chat("/sell all"); assert.ok(bot.chats.includes("/sell all"));
  let walked = false; bot.pathfinder.goto(new goals.GoalNear(3010, 64, 3000, 1)).then(() => { walked = true; }); bot.pathfinder.setGoal(new goals.GoalNear(1, 1, 1, 1));
  await wait(5000); assert.strictEqual(walked, false); assert.strictEqual(bot.pathfinder.goal, null);
  await wait(5 * MIN - 13500); assert.ok(w.combat.isHiding(7)); assert.ok(!bot.chats.includes("/home"));
  await wait(60000); assert.strictEqual(w.combat.isHiding(7), false); assert.strictEqual(commands(bot).at(-1), "/home"); assert.strictEqual(bot.torikHold, null);
  const [, [, o]] = fishing.calls; assert.ok(o.back instanceof Vec3, "a real Vec3"); assert.strictEqual(o.back.x, 30.5);
  assert.deepStrictEqual(onDemand.calls, []); assert.deepStrictEqual(others.calls, []); assert.deepStrictEqual(w.read("combat_hiding"), {});
  assert.strictEqual(fishing.calls.length, 2); w.close();
});
test("which lines count", async () => {
  const w = createWorld(), bot = w.connect({ at: [5000.5, 64, 0.5] });
  bot.say("someone is tracing"); bot.say(LINE, "chat"); bot.say("<Prankster> someone is following your connection"); assert.strictEqual(w.combat.isHiding(7), false);
  bot.say("SOMEONE IS FOLLOWING YOUR CONNECTION!"); assert.strictEqual(w.combat.isHiding(7), true); w.close();
});
test("a second trace starts the wait again without a second /spawn; away from home it ends with /rtp", async () => {
  const w = createWorld(), bot = w.connect({ at: [5000.5, 64, 0.5] });
  bot.say(LINE); await wait(4 * MIN); bot.say(LINE); await wait(4 * MIN); assert.deepStrictEqual(bot.chats, ["/spawn"]); await wait(2 * MIN);
  assert.deepStrictEqual(bot.chats, ["/spawn", "/rtp"]); assert.strictEqual(w.combat.isHiding(7), false); assert.ok(w.told(/Traced again/).length); w.close();
});
test("a trace on the way back hides it again", async () => {
  const w = createWorld({ settings: { combat_bots: { 7: { homeSpot: HOME } } } }), bot = w.connect(); bot.say(LINE);
  await wait(6 * MIN, () => bot.chats.includes("/home")); bot.say(LINE); await wait(20000); assert.ok(w.combat.isHiding(7)); assert.strictEqual(bot.chats.at(-1), "/spawn");
  await wait(6 * MIN); assert.strictEqual(w.combat.isHiding(7), false); assert.strictEqual(bot.chats.at(-1), "/home"); w.close();
});
test("a job the Controller paused stays the Controller's; switched off nothing happens", async () => {
  const fishing = job(), w = createWorld({ jobs: { fishing } }), bot = w.connect({ at: [5000.5, 64, 0.5] }); w.shared.controller = { pausedJob: () => "fishing" };
  bot.say(LINE); await wait(7 * MIN); assert.deepStrictEqual(fishing.calls, []); w.close();
  const v = createWorld({ settings: { combat_bots: { 7: { traceHide: false } } } }), b = v.connect(); b.say(LINE); await wait(5000); assert.deepStrictEqual(b.chats, []); assert.ok(!b.torikHold); v.close();
});
test("a reconnect while hiding: /spawn again, /home in the end, and the job goes on", async () => {
  const fishing = job(), w = createWorld({ jobs: { fishing }, settings: { combat_bots: { 7: { homeSpot: HOME } } } }), bot = w.connect(); bot.say(LINE); await wait(MIN); bot.leave(); assert.ok(w.combat.isHiding(7));
  await wait(10000); const again = w.connect({ keep: true }); await wait(20000); assert.deepStrictEqual(again.chats, ["/spawn"]); again.leave();
  await wait(5 * MIN); const third = w.connect({ keep: true, at: [3000.5, 64, 3000.5] }); await wait(MIN); assert.strictEqual(third.chats.at(-1), "/home"); assert.strictEqual(w.combat.isHiding(7), false);
  assert.strictEqual(fishing.calls.filter(c => c[0] === "resume").length, 1); w.close();
});
test("/spawn that never works: it says so and stays paused; a death while hiding sends /spawn again", async () => {
  const w = createWorld(), bot = w.connect({ at: [5000.5, 64, 0.5] }); bot.teleportsWork = c => c !== "/spawn"; bot.say(LINE); await wait(2 * MIN);
  assert.strictEqual(bot.chats.length, 3); assert.ok(w.told(/didn't go through 3 times/).length); assert.ok(bot.torikHold);
  bot.teleportsWork = () => true; bot.die({ respawnAt: new Vec3(12, 64, 12) }); await wait(30000); assert.strictEqual(bot.chats.at(-1), "/spawn"); assert.ok(!bot.chats.includes("/home")); w.close();
});
test("a dashboard command that would show the way home is refused, and the person hears it", async () => {
  const w = createWorld(), bot = w.connect({ at: [5000.5, 64, 0.5] }); bot.say(LINE); await wait(10000);
  bot.torikManualChat = true; bot.chat("/home"); bot.chat("/rtp"); bot.torikManualChat = false; assert.ok(!bot.chats.includes("/home")); assert.ok(bot.chats.includes("/rtp")); assert.ok(w.told(/wasn't sent/).length); w.close();
});

// ---- the hold itself ----
const { createHold } = require("../src/hold");
function held() { const w = createWorld(), bot = w.connect({ at: [5000.5, 64, 0.5], bare: true }), log = [];  const hold = createHold({ bot, log: (l, t) => log.push(t), tell: () => {}, stopMoving: () => bot.pathfinder.setGoal(null) }); hold.gate(); return { w, bot, hold, log }; }
test("a dig broken off by a hold goes on afterwards, unless the block changed", async () => {
  const { w, bot, hold } = held(); w.setBlock(5002, 64, 0, "oak_log"); const p = new Vec3(5002, 64, 0);
  let done = false; bot.dig(w.blockAt(p)).then(() => { done = true; }); await wait(100); hold.take("hide"); await wait(5000); assert.strictEqual(done, false); assert.strictEqual(w.blockAt(p).name, "oak_log");
  hold.drop("hide"); await wait(2000); assert.ok(done); assert.strictEqual(w.blockAt(p).name, "air");
  w.setBlock(5002, 64, 0, "oak_log"); let error; hold.take("flee"); bot.dig(w.blockAt(p)).catch(e => { error = e; }); w.setBlock(5002, 64, 0, "dirt"); hold.drop("flee"); await wait(1000); assert.match(error.message, /changed/); w.close();
});
test("teleports, chat and goals during a hold: only the holder's", async () => {
  const { w, bot, hold, log } = held(), g = new goals.GoalNear(1, 2, 3, 1); hold.take("regear");
  bot.chat("/rtp"); bot.chat("/home base"); bot.chat("hello"); assert.deepStrictEqual(bot.chats, ["hello"]); assert.ok(log.some(t => /held back \/rtp/.test(t)));
  hold.asHolder("regear", () => { bot.pathfinder.setGoal(g); bot.chat("/home"); }); bot.pathfinder.setGoal(null); assert.strictEqual(bot.pathfinder.goal, g); assert.strictEqual(bot.chats.at(-1), "/home");
  hold.drop("regear"); bot.chat("/rtp"); assert.strictEqual(bot.chats.at(-1), "/rtp"); w.close();
});
test("two holders: a job waits for both, the more urgent one stops the other", async () => {
  const { w, bot, hold } = held(); w.chest(5002, 64, 0); const block = w.blockAt(new Vec3(5002, 64, 0)); hold.take("regear"); hold.take("flee");
  let job = null, stopped = null, mine = null; bot.openBlock(block).then(x => { job = x; }); hold.asHolder("regear", () => bot.openBlock(block)).catch(e => { stopped = e; }); hold.asHolder("flee", () => bot.openBlock(block)).then(x => { mine = x; });
  await wait(1000); assert.strictEqual(job, null); assert.strictEqual(stopped?.name, "Preempted"); assert.ok(mine);
  await assert.rejects(bot.clickWindow(0, 0, 1), /window closed/); bot.closeWindow(mine);
  hold.drop("flee"); await wait(500); assert.strictEqual(job, null); hold.drop("regear"); await wait(500); assert.ok(job); w.close();
});
