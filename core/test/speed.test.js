const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const speed = require("../src/bot/speed");
const store = new Map();
speed.useDb({ prepare: sql => ({ get: k => store.has(k) ? { value: store.get(k) } : undefined, run: (k, v) => { if (/INSERT/.test(sql)) store.set(k, v); } }) });
beforeEach(() => { store.clear(); speed._reset(); });

test("vanilla mode never goes below the written delay or a person's click pace", () => {
  speed.useMode("vanilla");
  for (let i = 0; i < 50; i++) {
    assert.ok(speed.delay("a", "click", 50) >= 130 * 0.9 - 1);
    assert.ok(speed.delay("a", "wait", 1000) >= 900 - 1);
    assert.ok(speed.delay("a", "dig", 0) >= 225 - 1, "vanilla 5-tick pause between blocks");
  }
  assert.equal(speed.delay("a", "chat", 1200), 1200);
});

test("fast mode starts quicker than written and backs off when the server ignores clicks", () => {
  speed.useMode("fast");
  const first = speed.delay("b", "click", 250);
  assert.ok(first < 250 && first >= 50, `fast click ${first}`);
  speed.report("b", "click-ignored");
  const after = speed.delay("b", "click", 250);
  assert.ok(after > first, `slowed down: ${first} -> ${after}`);
  speed.report("b", "click-ignored"); speed.report("b", "click-ignored");
  assert.ok(speed.delay("b", "click", 250) >= 250, "three in a row: back to written speed or slower");
  assert.equal(speed.status("b").recent[0].signal, "click-ignored");
});

test("clean clicks speed it back up, but not past the pace that caused trouble", () => {
  speed.useMode("fast");
  speed.report("c", "click-ignored");
  const slowed = speed.status("c").factors.click;
  const real = Date.now; let now = real() + 60000; Date.now = () => now;
  try {
    for (let i = 0; i < 400; i++) { speed.report("c", "click-ok"); now += 100; }
    const f = speed.status("c").factors.click;
    assert.ok(f < slowed, "sped up again");
    assert.ok(f >= 0.5 * 1.15 - 1e-9, `stays at or above the remembered limit (${f})`);
    now += 11 * 60000;
    for (let i = 0; i < 400; i++) { speed.report("c", "click-ok"); now += 100; }
    assert.ok(speed.status("c").factors.click < 0.5, "limit forgotten after 10 minutes");
  } finally { Date.now = real; }
});

test("setbacks turn off parkour, then sprinting; an anticheat kick makes it careful", () => {
  speed.useMode("fast");
  const m = () => ({ allowParkour: true, allowSprinting: true });
  assert.deepEqual(speed.tuneMovements("d", m()), { allowParkour: true, allowSprinting: true });
  speed.report("d", "setback");
  assert.deepEqual(speed.tuneMovements("d", m()), { allowParkour: false, allowSprinting: true });
  speed.report("d", "setback");
  assert.deepEqual(speed.tuneMovements("d", m()), { allowParkour: false, allowSprinting: false });
  assert.equal(speed.kicked("e", "You are sending too many packets"), true);
  assert.equal(speed.kicked("e", "Server restarting"), false);
  assert.equal(speed.status("e").careful, true);
  assert.ok(speed.delay("e", "click", 250) >= 250);
});

test("vanilla movements never get parkour from the speed setting", () => {
  speed.useMode("vanilla");
  assert.equal(speed.tuneMovements("f", { allowParkour: false, allowSprinting: true }, { parkour: true }).allowParkour, false);
  speed.useMode("fast");
  assert.equal(speed.tuneMovements("f", { allowParkour: false, allowSprinting: true }, { parkour: true }).allowParkour, true);
});

test("install: setbacks while walking count, teleports do not; ghost blocks are reported", async () => {
  speed.useMode("fast");
  const bot = new EventEmitter();
  const pos = (x) => ({ x, y: 64, z: 0, clone() { return pos(x); }, distanceTo(o) { return Math.abs(o.x - x); } });
  bot.entity = { position: pos(0) }; bot.controlState = { forward: true };
  let block = { name: "stone", position: { clone: () => ({}) } };
  bot.blockAt = () => block;
  bot.dig = async () => {}; bot.clickWindow = async () => {}; bot.chat = () => {};
  speed.install(bot, 7);
  bot.emit("physicsTick"); bot.entity.position = pos(2); bot.emit("forcedMove");
  assert.equal(speed.status(7).counts.setback, 1);
  bot.emit("physicsTick"); bot.entity.position = pos(500); bot.emit("forcedMove");
  assert.equal(speed.status(7).counts.setback, 1, "a long jump is a teleport");
  await bot.dig(block);
  await new Promise(r => setTimeout(r, 700));
  assert.equal(speed.status(7).counts.ghost, 1, "the block came back");
  bot.blockAt = () => ({ name: "air" });
  await bot.dig(block);
  await new Promise(r => setTimeout(r, 700));
  assert.equal(speed.status(7).counts["dig-ok"], 1);
});
