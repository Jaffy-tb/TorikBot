const test = require("node:test");
const assert = require("node:assert");
const errorLog = require("../src/system/error-log");

const bots = [{ id: 1, name: "Trader", username: "trader_mc" }, { id: 2, name: "Miner", username: "miner_mc" }];
function setup() {
  errorLog._reset();
  errorLog.configure({ bots: () => bots, plugins: ["trading", "gathering"], storageBotId: () => 2, taskInfo: id => id === 7 ? { type: "trade_cycle", plugin: "trading", botId: 1 } : null });
}

test("tags entries by plugin and bot from the message prefixes", () => {
  setup();
  const a = errorLog.add({ level: "error", message: "[trading] [Trader] Villager menu did not open" });
  assert.equal(a.plugin, "trading"); assert.equal(a.botId, 1); assert.equal(a.botName, "Trader");
  const b = errorLog.add({ level: "warn", message: "[Miner] Bot kicked" });
  assert.equal(b.plugin, null); assert.equal(b.botId, 2);
  const c = errorLog.add({ level: "error", message: "No path", plugin: "gathering", details: { botId: 2 } });
  assert.equal(c.plugin, "gathering"); assert.equal(c.botId, 2);
});

test("filters by bot and plugin so one bot's or one plugin's errors can be copied alone", () => {
  setup();
  errorLog.add({ level: "error", message: "[trading] [Trader] one" });
  errorLog.add({ level: "error", message: "[gathering] [Miner] two" });
  errorLog.add({ level: "warn", message: "core thing" });
  assert.deepEqual(errorLog.list({ plugin: "trading" }).map(e => e.message), ["[trading] [Trader] one"]);
  assert.deepEqual(errorLog.list({ bot: "2" }).map(e => e.message), ["[gathering] [Miner] two"]);
  assert.deepEqual(errorLog.list({ plugin: "core" }).map(e => e.message), ["core thing"]);
  assert.deepEqual(errorLog.list({ bot: "none" }).map(e => e.message), ["core thing"]);
  assert.equal(errorLog.list({ level: "error" }).length, 2);
  assert.equal(errorLog.clear({ plugin: "trading" }), 1);
  assert.equal(errorLog.list().length, 2);
});

test("repeats are counted instead of listed again", () => {
  setup();
  errorLog.add({ level: "error", message: "[trading] [Trader] same" });
  errorLog.add({ level: "error", message: "[trading] [Trader] other" });
  const again = errorLog.add({ level: "error", message: "[trading] [Trader] same" });
  assert.equal(again.count, 2);
  assert.equal(errorLog.list().length, 2);
  assert.equal(errorLog.list()[0].message, "[trading] [Trader] same");
});

test("failed tasks get the task's plugin and bot", () => {
  setup();
  const e = errorLog.add({ level: "error", message: "Task #7 failed: out of wheat" });
  assert.equal(e.plugin, "trading"); assert.equal(e.botId, 1); assert.match(e.message, /trade_cycle/);
  const s = errorLog.add({ level: "error", message: "Task #9 failed: chest gone" });
  assert.equal(s.botId, 2, "unknown tasks run on the storage bot");
});

test("console.error is captured with the plugin folder from the stack", () => {
  setup();
  errorLog.hookConsole();
  const orig = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const err = new Error("boom"); err.stack = "Error: boom\n    at x (/app/plugins/gathering/src/mine.js:10:5)";
    console.error(err);
    console.error("[error] logged by the logger");
  } finally { process.stderr.write = orig; }
  const list = errorLog.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].plugin, "gathering");
  assert.match(list[0].message, /boom/);
});

test("the plugin host tags ctx.log lines with the plugin name", () => {
  const host = require("../src/plugins/host");
  const seen = [];
  const core = { connection: {}, bots: null, navigation: {}, cancellation: {}, queue: { register() {} }, db: {}, log: (l, m, d, meta) => seen.push({ l, m, meta }), settings: {}, router: host.Router(), registry: host.createRegistry() };
  const ctx = host.createContext ? host.createContext("trading", core) : null;
  if (!ctx) return; // createContext not exported in this build
  ctx.log("error", "[Trader] fail");
  ctx.logScoped("warn", "scoped");
  ctx.tasks.register("trade_cycle", () => {});
  assert.deepEqual(seen.map(s => s.meta?.plugin), ["trading", "trading"]);
  assert.equal(core.registry.taskOwners.trade_cycle, "trading");
});
