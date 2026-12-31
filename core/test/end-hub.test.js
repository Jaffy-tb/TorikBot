const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const hub = require("../src/bot/end-hub");

test("many plugins' end cleanups: one real listener, no MaxListeners warning", async () => {
  const bot = new EventEmitter();
  bot.on("end", () => {}); // mineflayer's own (physics) listener, added before install
  hub.install(bot);
  const warnings = [];
  const onWarn = w => warnings.push(w);
  process.on("warning", onWarn);
  const calls = [];
  for (let i = 0; i < 30; i++) bot.once("end", r => calls.push([i, r]));
  bot.on("end", () => calls.push(["on"]));
  await new Promise(r => setImmediate(r));
  process.off("warning", onWarn);
  assert.strictEqual(warnings.filter(w => w.name === "MaxListenersExceededWarning").length, 0);
  assert.strictEqual(EventEmitter.prototype.listenerCount.call(bot, "end"), 2);
  assert.strictEqual(bot.listenerCount("end"), 32);
  bot.emit("end", "bye");
  assert.strictEqual(calls.length, 31);
  assert.deepStrictEqual(calls[0], [0, "bye"]);
  assert.deepStrictEqual(calls[30], ["on"]);
  assert.strictEqual(bot.listenerCount("end"), 2); // once ones are gone
});

test("removeListener/off, prepend, throwing listener and other events still work", () => {
  const bot = new EventEmitter();
  const logs = [];
  hub.install(bot, (lvl, msg) => logs.push(msg));
  const order = [];
  const a = () => order.push("a");
  bot.once("end", a);
  bot.on("end", () => { throw new Error("boom"); });
  bot.on("end", () => order.push("b"));
  bot.prependListener("end", () => order.push("first"));
  bot.removeListener("end", a);
  let spawned = 0; bot.on("spawn", () => spawned++); bot.emit("spawn");
  bot.emit("end");
  assert.deepStrictEqual(order, ["first", "b"]);
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(spawned, 1);
  assert.strictEqual(hub.install(bot), bot.__torikEndHub); // idempotent
  bot.removeAllListeners("end");
  assert.strictEqual(bot.listenerCount("end"), 0);
});

test("a connection that is replaced ends for everybody at once, and its late end tells nobody twice", () => {
  const bot = new EventEmitter(), said = [], logs = []; hub.install(bot, (l, m) => logs.push(m));
  bot.once("end", () => { throw new Error("boom"); }); bot.once("end", r => said.push(["once", r])); bot.on("end", r => said.push(["on", r]));
  bot.__torikEndHub.finish("replaced"); assert.deepStrictEqual(said, [["once", "replaced"], ["on", "replaced"]]); assert.strictEqual(logs.length, 1);
  bot.once("end", r => said.push(["later", r])); bot.emit("end", "closed"); assert.deepStrictEqual(said.slice(2), [["later", "closed"]]);
  const other = new EventEmitter(); let n = 0; hub.install(other); other.on("end", () => n++); other.emit("end"); other.__torikEndHub.finish("replaced"); assert.strictEqual(n, 1);
});
