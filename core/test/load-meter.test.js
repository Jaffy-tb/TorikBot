"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const net = require("node:net");
const meter = require("../src/system/load/meter");
const context = require("../src/tasks/context");
before(() => meter.start()); after(() => meter.stop());

const wait = ms => new Promise(r => setTimeout(r, ms));
function work(ms) { const end = performance.now() + ms; while (performance.now() < end); }
const buf = new Float64Array(meter.MAX);
// What fn used, as { "bot/part": ms }.
async function measure(fn) {
  const base = new Float64Array(meter.MAX); meter.read(base);
  await fn();
  const n = meter.read(buf), out = {};
  for (let i = 0; i < n; i++) { const ms = buf[i] - base[i]; if (ms > 2) { const o = meter.owners[i], k = `${o.bot}/${o.part}`; out[k] = (out[k] || 0) + ms; } }
  return out;
}
// A crowded computer adds some time; the work itself is never missing.
const near = (got, want) => assert.ok(got >= want - 1 && got < want + 60, `${got} should be about ${want}`);

test("work goes to the bot whose connection set it off, through timers and awaits", async () => {
  const r = await measure(async () => {
    const jobs = [];
    for (const [id, ms] of [[1, 20], [2, 40]]) jobs.push(meter.forBot(id, async () => { work(ms / 2); await wait(5); await null; work(ms / 2); }));
    await Promise.all(jobs);
  });
  near(r["1/server"], 20); near(r["2/server"], 40);
});
test("waiting costs nothing", async () => {
  const r = await measure(() => meter.forBot(3, () => wait(300)));
  assert.ok((r["3/server"] || 0) < 100, JSON.stringify(r));
});
test("what a plugin sets up is the plugin's, also after awaits that another part of the program ends", async () => {
  const bot = new EventEmitter(); meter.listen(bot, { bot: 5 });
  const r = await measure(async () => {
    const job = meter.forPart("plugin:a", async () => { await once(bot, "arrived"); work(20); await wait(1); work(10); });
    meter.forBot(5, () => setTimeout(() => { work(15); bot.emit("arrived"); }, 5));
    await job;
  });
  near(r["5/server"], 15); near(r["null/plugin:a"], 30);
});
test("a plugin's listeners on a bot count for that bot and that plugin, and can be removed as usual", async () => {
  const bot = new EventEmitter(); assert.equal(meter.listen(bot, { bot: 6, skip: ["end"] }), true); assert.equal(meter.listen(bot, { bot: 6 }), false);
  const calls = [], f = function (x) { calls.push(x); assert.equal(this, bot); work(10); };
  meter.forPart("plugin:b", () => { bot.on("tick", f); bot.once("tick", f); bot.prependListener("tick", f); bot.prependOnceListener("tick", f); });
  const r = await measure(() => meter.forBot(6, () => { bot.emit("tick", 1); }));
  assert.equal(calls.length, 4); near(r["6/plugin:b"], 40); assert.ok((r["6/server"] || 0) < 30, JSON.stringify(r));
  assert.deepEqual(bot.listeners("tick"), [f, f]);
  bot.removeListener("tick", f); bot.off("tick", f); assert.equal(bot.listenerCount("tick"), 0);
  meter.forPart("plugin:b", () => bot.once("tick", f)); bot.off("tick", f); assert.equal(bot.listenerCount("tick"), 0);
  meter.forPart("plugin:b", () => { bot.on("end", f); }); assert.equal(bot.rawListeners("end")[0], f, "events another module keeps are passed on as they are");
  bot.on("core", f); assert.equal(bot.rawListeners("core")[0], f, "the core's own listeners stay as they are");
});
test("one check for several bots is split over the bots it works for", async () => {
  const r = await measure(() => meter.forPart("plugin:c", async () => { for (const id of [7, 8]) { meter.touch(id); work(id === 7 ? 10 : 25); await wait(1); work(5); } }));
  near(r["7/plugin:c"], 15); near(r["8/plugin:c"], 30);
});
test("a bot's own work isn't handed to a bot it only looks at", async () => {
  const r = await measure(() => meter.forBot(9, () => { meter.touch(10); work(10); }));
  near(r["9/server"], 10); assert.ok(!r["10/server"]);
});
test("a task counts for the bot that runs it", async () => {
  const run = meter.wrap("plugin:d", async () => { work(10); await wait(1); work(10); });
  const r = await measure(() => context.run(11, () => run()));
  near(r["11/plugin:d"], 20);
});
test("the physics timer of a bot becomes its moving, and a search for a way its own part unless a plugin asks", async () => {
  const r = await measure(() => meter.forBot(12, () => new Promise(done => {
    let n = 0; const t = setInterval(() => { meter.claim("walking"); work(5); meter.forCore("routes", () => work(5)); if (++n === 4) { clearInterval(t); done(); } }, 2);
  })));
  near(r["12/walking"], 20); near(r["12/routes"], 20);
  const p = await measure(() => meter.forPart("plugin:e", () => meter.forCore("routes", () => work(10))));
  near(p["null/plugin:e"], 10);
});
test("what arrives on a connection Node opened belongs to the part it was marked with", async () => {
  const server = net.createServer(); server.on("connection", s => { meter.tag(s._handle, "dashboard"); s.on("data", () => { work(20); s.end(); }); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const r = await measure(() => new Promise(done => { const c = net.connect(server.address().port, "127.0.0.1", () => c.write("x")); c.on("close", done); c.resume(); }));
  server.close(); near(r["null/dashboard"], 20);
});
test("errors leave the counting intact", async () => {
  const seen = [], had = process.listeners("uncaughtException"); process.removeAllListeners("uncaughtException"); process.on("uncaughtException", e => seen.push(e.message));
  const r = await measure(async () => {
    assert.throws(() => meter.forBot(13, () => { work(10); throw new Error("a"); }), /a/);
    meter.forBot(13, () => setTimeout(() => { work(10); throw new Error("b"); }, 1));
    await wait(30);
    await meter.forBot(14, async () => { await wait(1); work(10); });
  });
  process.removeAllListeners("uncaughtException"); for (const f of had) process.on("uncaughtException", f);
  assert.deepEqual(seen, ["b"]); near(r["13/server"], 20); near(r["14/server"], 10);
});
test("switched off it only passes calls on, and work under way goes on", async () => {
  let done = false; const job = meter.forBot(15, async () => { await wait(10); done = true; });
  meter.stop();
  assert.equal(meter.forBot(1, () => 5), 5); assert.equal(meter.wrap("plugin:f", (a, b) => a + b)(1, 2), 3);
  await job; assert.equal(done, true);
  meter.start();
  near((await measure(() => meter.forBot(16, () => work(10))))["16/server"], 10);
});
