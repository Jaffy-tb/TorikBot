// rc.127: setting the server address lets the bots join that were waiting for one, and no other.
const { test } = require("node:test"), assert = require("node:assert/strict"), { DatabaseSync } = require("node:sqlite");
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
stub("../src/database/database", { prepare: s => d.prepare(s), exec: s => d.exec(s), settingsVersion: 0 }); stub("../src/utils/logger", { log() {} });
stub("../src/config/settings", { username: "Torik", auth: "offline", autoStart: false, host: "", port: 25565, version: "auto", authFolder: "/tmp/torik-auth-server-set-test", storageMinY: -64 });
const bots = require("../src/bot/bots"), wait = ms => new Promise(r => setTimeout(r, ms));
const [a, b, c] = [bots.list()[0].id, ...["Second", "Third"].map(n => bots.add({ name: n, username: n, auth: "offline" }).id)].map(id => bots.get(id));
let address = false; const joined = [];
// The real sessions; only the connecting is made up.
for (const s of [a, b, c]) { const start = s.start, get = s.getState; let on = false; s.start = () => { if (!address) return start(); on = true; joined.push(s.id); return s.getState(); };
  const stop = s.stop; s.stop = () => { on = false; return stop(); }; s.getState = () => on ? { ...get(), enabled: true, status: "online" } : get(); }
const reset = () => { joined.length = 0; address = false; for (const s of [a, b, c]) s.stop(); };

test("only the bots that were waiting join, whatever their Log in switch says", async () => {
  reset(); bots.setStaggerRange({ min: 0, max: 0 }); bots.update(a.id, { autoStart: false }); bots.update(b.id, { autoStart: true }); bots.update(c.id, { autoStart: true });
  a.start(); c.start(); assert.equal(a.getState().status, "needs_configuration"); assert.equal(b.getState().enabled, false, "was stopped by somebody");
  address = true; await bots.serverSet(); assert.deepEqual(joined.sort(), [a.id, c.id].sort());
});
test("a bot that is stopped while it waits its turn stays off", async () => {
  reset(); a.start(); b.start(); c.start(); bots.setStaggerRange({ min: 1, max: 1 }); address = true;
  const round = bots.serverSet(); await wait(200); assert.equal(joined.length, 1);
  const next = [a, b, c].filter(s => !joined.includes(s.id)); next[0].stop(); await round;
  assert.deepEqual([...joined].sort(), [a, b, c].map(s => s.id).filter(id => id !== next[0].id).sort());
});
test("logging everybody off ends every round of joins under way, not only the last one", async () => {
  reset(); a.start(); b.start(); address = true; for (const s of [a, b, c]) bots.update(s.id, { autoStart: true }); bots.setStaggerRange({ min: 1, max: 1 });
  const rounds = [bots.serverSet(), bots.autoStart()]; await wait(200); const n = joined.length;
  await bots.stopAll(); await Promise.all(rounds); assert.equal(joined.length, n); assert.ok([a, b, c].every(s => !s.getState().enabled));
});
