"use strict";
// rc.157: the same with a whole bot: online, its queue and core's own walking (waiting-world.js).
const { test } = require("node:test"), assert = require("node:assert/strict"), { DatabaseSync } = require("node:sqlite");
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
stub("../src/database/database", { prepare: s => d.prepare(s), exec: s => d.exec(s) });
const settings = { username: "", auth: "offline", autoStart: false, host: "127.0.0.1", port: 1, version: "1.21.4", authFolder: "/tmp/x", storageMinY: -64 }; stub("../src/config/settings", settings);
const lines = []; stub("../src/utils/logger", { log: (l, t) => lines.push(`${l} ${t}`), events: { on() {} } }); process.env.TORIKBOT_VPNS = "";
const sleep = ms => new Promise(r => setTimeout(r, ms)), until = async (fn, ms, what) => { for (const t = Date.now(); !fn();) { if (Date.now() - t > ms) assert.fail("waited too long: " + what + "\n" + lines.join("\n")); await sleep(20); } };
test("online only in the real world; a walk by core that begins or goes on in the waiting world waits", { timeout: 90000 }, async () => {
  const server = await require("./support/flight-server").createFlightServer({ version: "1.21.4", blocks: () => [[60, 64, "stone"]], rules: { lobby: 3000 } });
  settings.port = server.port;
  const bots = require("../src/bot/bots"), nav = require("../src/bot/navigation"), { goals } = require("mineflayer-pathfinder");
  const { id } = bots.add({ name: "Waiter", username: "waittest", auth: "offline" }), session = bots.get(id), as = fn => require("../src/tasks/context").run(id, fn);
  try {
    session.start(); await until(() => server.player, 10000, "it joins"); await sleep(2000); assert.notEqual(session.getState().status, "online");
    await until(() => session.getState().status === "online", 20000, "online"); assert.ok(server.arrived);
    const bot = session.getBot(); server.park(); await until(() => bot.torikWaiting, 1000, "away");
    let end = null; as(() => nav.ready(bot)).then(() => { end = "ready"; }, e => { end = e.message; });
    await sleep(6500); assert.equal(end, null, "not 'Bot not grounded'"); server.bringBack(); await until(() => end, 15000, "ready"); assert.equal(end, "ready");
    const walk = as(() => nav.navigate(bot, new goals.GoalNear(24, 65, 8, 1))); await sleep(700); server.park(); await sleep(9000); server.bringBack(); await walk;
    assert.ok(bot.entity.position.x > 22); assert.deepEqual(lines.filter(l => /^error|failed/.test(l)), []);
  } finally { session.stop(); server.close(); await sleep(100); }
});
require("node:test").after(() => setTimeout(() => process.exit(), 200).unref());
