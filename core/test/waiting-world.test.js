"use strict";
// rc.157: a proxy parks a bot in an empty world near 0, 0 for a moment. Its jobs wait until it is back.
// With a real bot on a made-up server.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const { createFlightServer } = require("./support/flight-server");
const waiting = require("../src/bot/waiting-world");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms, what) => { for (const t = Date.now(); !fn();) { if (Date.now() - t > ms) assert.fail("waited too long: " + what); await sleep(20); } };
const flat = () => [[60, 64, "stone"]];

async function on(options, run) {
  const { join = true, ...rest } = options, lines = [];
  const server = await createFlightServer({ version: "1.21.4", blocks: flat, ...rest });
  const bot = mineflayer.createBot({ host: "127.0.0.1", port: server.port, username: "waittest", version: server.version, auth: "offline", hideErrors: true });
  bot.loadPlugin(pathfinder); waiting._away.clear();
  const place = waiting.install(bot, { id: 12, names: ["Waiter", "waittest"], log: (l, t) => lines.push(t) });
  let here = 0; bot.once("spawn", () => { const m = new Movements(bot); m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; bot.pathfinder.setMovements(m); place.whenHere(() => { here++; }); });
  try {
    await new Promise((ok, no) => { bot.once("spawn", ok); bot.once("error", no); bot.once("end", r => no(new Error("ended " + r))); });
    if (join) await until(() => here, 15000, "it is there");
    await run({ server, bot, lines, place, get here() { return here; } });
  } finally { try { bot.end(); } catch {} server.close(); await sleep(50); }
}
test("a walk goes on after the server had the bot in its waiting world, and the bot is held meanwhile", { timeout: 60000 }, () => on({}, async ({ server, bot, lines }) => {
  assert.equal(bot.torikHold, null); assert.equal(bot.torikWaiting, false); assert.ok(bot.torikArrivedAt > 0); assert.deepEqual(lines, []);
  let end = null; bot.pathfinder.goto(new goals.GoalNear(-24, 65, 8, 1)).then(() => { end = "there"; }, e => { end = e.message; });
  await sleep(1500); server.park();
  await until(() => bot.torikWaiting, 1000, "it is noticed at once");
  assert.ok(bot.torikHold); assert.match(waiting.why(bot), /waiting world/); assert.equal(waiting.about({ message: "[Waiter] Something: not there" }), true); assert.equal(waiting.about({ message: "[Other] x" }), false);
  await sleep(3000); assert.equal(end, null, "the walk waits"); assert.ok(bot.torikWaiting);
  let opened = false; bot.activateEntity({ id: 1, position: bot.entity.position }).catch(() => {}).then(() => { opened = true; }); await sleep(200); assert.equal(opened, false);
  server.bringBack(); await until(() => !bot.torikHold, 10000, "let go"); assert.equal(bot.torikWaiting, false);
  assert.ok(bot.blockAt(bot.entity.position.offset(16, -2, 0)), "the blocks around it are loaded");
  await until(() => end, 25000, "the walk ends"); assert.equal(end, "there"); assert.equal(opened, true);
  assert.equal(lines.length, 2); assert.match(lines[0], /waiting world/); assert.match(lines[1], /back .* after \d+ s/); assert.equal(waiting.about({ bot: 12 }), true, "just back");
}));
test("a stop while it is away ends the walk", { timeout: 60000 }, () => on({}, async ({ server, bot }) => {
  let end = null; bot.pathfinder.goto(new goals.GoalNear(-24, 65, 8, 1)).then(() => { end = "there"; }, e => { end = e.name; });
  await sleep(500); server.park(); await until(() => bot.torikWaiting, 1000, "away"); await sleep(200); bot.pathfinder.setGoal(null);
  server.bringBack(); await until(() => end, 10000, "it ends"); assert.equal(end, "GoalChanged"); assert.equal(bot.pathfinder.goal, null);
}));
test("a hold of another plugin and this one don't undo each other", { timeout: 60000 }, () => on({}, async ({ server, bot }) => {
  const theirs = Promise.resolve(); bot.torikHold = theirs; assert.equal(bot.torikHold, theirs); assert.match(waiting.why(bot), /hiding/);
  server.park(); await until(() => bot.torikWaiting, 1000, "away"); assert.equal(bot.torikHold, theirs);
  bot.torikHold = null; assert.ok(bot.torikHold, "still away"); bot.torikHold = theirs; server.bringBack(); await until(() => !bot.torikWaiting, 5000, "back"); await sleep(4500);
  assert.equal(bot.torikHold, theirs); bot.torikHold = null; assert.equal(bot.torikHold, null);
}));
test("moved to an empty place near 0, 0 without a new login: a waiting world too; a base near 0, 0 isn't", { timeout: 60000 }, () => on({ blocks: (x, z) => Math.abs(x - 8) < 40 && z > -20 ? flat() : null, size: 6 }, async ({ server, bot, lines }) => {
  server.teleport({ x: 0.5, y: 65, z: 0.5 }); await sleep(1500); assert.equal(bot.torikHold, null); assert.deepEqual(lines, []);
  // Everything around it away: nothing is there any more.
  server.player.sendWorld(true); server.teleport({ x: 0.5, y: 120, z: 0.5 }); await until(() => bot.torikWaiting, 3000, "noticed");
  server.player.sendWorld(false); server.teleport({ x: 8.5, y: 65, z: 8.5 }); await until(() => !bot.torikHold, 10000, "back");
}));
test("logging in through an empty lobby: it is there only once the real world is", { timeout: 60000 }, () => on({ join: false, rules: { lobby: 4000 } }, async o => {
  await sleep(2500); assert.equal(o.here, 0); assert.ok(o.bot.torikHold); await until(() => o.here, 15000, "there"); assert.ok(o.server.arrived); assert.equal(o.here, 1); assert.equal(o.bot.torikHold, null);
}));
test("the connection ends while it is away: whoever waits hears that", { timeout: 60000 }, () => on({}, async ({ server, bot }) => {
  server.park(); await until(() => bot.torikWaiting, 1000, "away"); const p = bot.pathfinder.goto(new goals.GoalNear(8, 65, 8, 1)); bot.end();
  await assert.rejects(p, /disconnected/); assert.equal(bot.torikHold, null);
}));
test("a bot without a world of its own (tests, stand-ins) is there at once", () => {
  const { EventEmitter } = require("node:events"), bot = new EventEmitter(); let n = 0;
  const place = waiting.install(bot); bot.emit("login"); place.whenHere(() => n++); assert.equal(n, 1); bot.emit("end");
});
test("errors of a bot that is away are shown but not reported, whichever way they name it", () => {
  const errorLog = require("../src/system/error-log"), context = require("../src/tasks/context"); waiting._away.clear();
  errorLog.configure({ bots: () => [{ id: 12, name: "Waiter", username: "waittest" }, { id: 13, name: "Other", username: "other" }] });
  const { create } = require("../src/system/reporter"), fs = require("node:fs"), dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "ww-"));
  const reporter = create({ dataDir: dir, core: "1.0.0", settings: {}, log() {}, env: { TORIKBOT_REPORTS: "on" } });
  const tell = o => { const e = errorLog.add({ level: "error", ...o }); reporter.onEntry(e); return e; }, sent = () => reporter._entries.size;
  waiting._away.set("waiter", Infinity); waiting._away.set("12", Infinity);
  assert.equal(tell({ message: "[Waiter] Librarian: no librarians" }).away, true); tell({ message: "chest is gone", bot: 12 }); tell({ message: "no path", details: { bot: "Waiter" } }); context.run(12, () => tell({ message: "walk failed" }));
  tell({ message: "failed somewhere", away: true });
  const before = sent(); tell({ message: "[Other] Librarian: no librarians" }); assert.equal(sent(), before + 1); assert.equal(before, 0);
  waiting._away.set("waiter", Date.now() - 1); tell({ message: "[Waiter] Fishing: rod is gone" }); assert.equal(sent(), 2);
  errorLog.clear(); waiting._away.clear(); reporter.stop?.(); fs.rmSync(dir, { recursive: true, force: true });
});
