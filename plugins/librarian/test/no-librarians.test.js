// Nobody to trade with: the error names the real reason and is the same text every time (1.4.32).
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { noLibrarians, walkToHall } = require("../src/runner");
const hall = new Vec3(12, 64, 12);

test("a hall the bot couldn't walk to is reported as that, not as missing librarians", () => {
  const e = noLibrarians({ hall, center: hall, radius: 32, away: 12, walkError: "No path to the goal!" });
  assert.match(e.message, /^Couldn't get to the villager hall at .*: No path to the goal!$/);
});
test("at the hall without librarians: no list of what stands around, so reports stay one problem", () => {
  for (const walkError of [null, "stopped"]) {
    const e = noLibrarians({ hall, center: hall, radius: 32, away: 2, walkError });
    assert.match(e.message, /^No librarians within 32 blocks of /); assert.doesNotMatch(e.message, /sees|Set hall spot/);
  }
});
test("no hall spot set: says how to set one", () => {
  assert.match(noLibrarians({ hall: null, center: hall, radius: 32 }).message, /Set hall spot here/);
});

// 1.4.36: another plugin steering the bot for a while ended the whole run.
const goals = { GoalNear: class { constructor(...a) { this.at = a; } } };
const walker = (errors, over = {}) => {
  const w = { calls: 0, bot: { entity: { position: new Vec3(0, 64, 0) } }, hall, goals, again: { tries: 4, ms: 1 }, walk: async () => { const m = errors[w.calls++]; if (m) throw new Error(m); }, ...over };
  return w;
};
const CHANGED = "The goal was changed before it could be completed!";
test("a walk to the hall that something else interrupts is started again", async () => {
  const w = walker([CHANGED, "Path was stopped before it could be completed! Thus, the desired goal was not reached.", null]);
  await walkToHall(w); assert.strictEqual(w.calls, 3);
});
test("it gives up after four tries, and at once when there is no way", async () => {
  const w = walker(Array(9).fill(CHANGED)); await assert.rejects(walkToHall(w), /goal was changed/); assert.strictEqual(w.calls, 4);
  const n = walker(["No path to the goal!"]); await assert.rejects(walkToHall(n), /No path/); assert.strictEqual(n.calls, 1);
});
test("a stopped run doesn't wait for the next try", async () => {
  const w = walker([CHANGED, null], { check: () => { throw Object.assign(new Error("stopped"), { name: "CancelledError" }); } });
  await assert.rejects(walkToHall(w), { name: "CancelledError" }); assert.strictEqual(w.calls, 1);
});

// 1.4.37: right after the bot came back from the server's waiting world the villagers aren't there yet.
test("nobody there: it keeps looking while the bot is away and until a while after it is back", async () => {
  const { lookAgain } = require("../src/runner"), look = (bot, at) => { let n = 0; return lookAgain({ bot, step: 5, tries: 2, fresh: 60, around: () => ++n >= at ? ["villager"] : [] }).then(seen => ({ seen, n })); };
  assert.deepStrictEqual(await look({}, 5), { seen: [], n: 2 });
  assert.deepStrictEqual(await look({ torikArrivedAt: Date.now() }, 5), { seen: ["villager"], n: 5 });
  const bot = { torikWaiting: true }; setTimeout(() => { bot.torikWaiting = false; bot.torikArrivedAt = Date.now(); }, 60);
  assert.deepStrictEqual(await look(bot, 3), { seen: ["villager"], n: 3 });
  const late = await look({ torikArrivedAt: Date.now() }, 1e9); assert.deepStrictEqual(late.seen, []);
});
