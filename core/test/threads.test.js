// Groups of bots in threads (src/threads): the parts that can be tested alone. threads-live.test.js runs the real program.
const { test } = require("node:test"); const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), Database = require("better-sqlite3");
const cache = require("../src/database/statement-cache"), { merge, mergeText } = require("../src/threads/merge"), planner = require("../src/threads/plan");
const { createFar } = require("../src/threads/far-bot"), place = require("../src/threads/place"), bus = require("../src/threads/bus");
const PUT = "INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", GET = "SELECT value FROM settings WHERE key=?";

test("two writes of one list at the same moment are both kept", () => {
  assert.deepEqual(merge({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 3, c: 4 }), { a: 2, b: 3, c: 4 });
  assert.deepEqual(merge({ a: 1, b: 1 }, { b: 1 }, { a: 1, b: 2 }), { b: 2 }, "taken away stays away");
  assert.deepEqual(merge({ 1: { on: true, n: 1 } }, { 1: { on: false, n: 1 } }, { 1: { on: true, n: 2 } }), { 1: { on: false, n: 2 } });
  assert.deepEqual(merge([{ id: 1, n: 1 }, { id: 2, n: 1 }], [{ id: 1, n: 5 }, { id: 2, n: 1 }], [{ id: 1, n: 1 }, { id: 2, n: 7 }, { id: 3, n: 1 }]), [{ id: 1, n: 5 }, { id: 2, n: 7 }, { id: 3, n: 1 }]);
  assert.deepEqual(merge([1, 2], [1, 2, 3], [1]), [1, 2, 3], "a plain list: the writer wins");
  assert.equal(mergeText(undefined, '{"a":1}', '{"b":1}'), '{"a":1}', "a writer that never read it replaces it"); assert.equal(mergeText("x", "y", "z"), "y"); assert.equal(mergeText('{"a":1}', '{"a":1,"b":2}', '{"a":3}'), '{"a":3,"b":2}');
});

test("which bots go into which thread, and how many cores stay free", () => {
  assert.deepEqual([1, 2, 3, 4, 8].map(planner.room), [0, 0, 1, 2, 3]);
  const list = [{ id: 2, name: "End", members: [5, 6, 7] }, { id: 3, name: "Sky", members: [8] }, { id: 4, name: "Empty", members: [] }, { id: 5, name: "Sea", members: [9, 10] }];
  assert.deepEqual(planner.plan(list, 3).map(g => g.storages), [[2], [5], [3]]);
  assert.deepEqual(planner.plan(list, 2).map(g => [g.name, g.bots]), [["End", [5, 6, 7]], ["Sea, Sky", [9, 10, 8]]]); assert.deepEqual(planner.plan([], 2), []);
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)"); const put = (k, v) => db.prepare(PUT).run(k, v), look = o => planner.look(db, { count: 4, ...o });
  put("storages", JSON.stringify({ list })); assert.deepEqual([look().on, look().groups.length], [false, 0], "off unless switched on");
  put(planner.KEY, "on"); assert.equal(look().groups.length, 2); assert.equal(look({ count: 2 }).groups.length, 0); assert.match(look({ count: 2 }).why, /at least 3/);
  put(planner.FAILED, String(Date.now())); assert.match(look().why, /kept stopping/); assert.equal(look({ now: Date.now() + 25 * 3600000 }).groups.length, 2);
  put(planner.FAILED, "0"); put("storages", "{broken"); assert.match(look().why, /nothing to split/); db.close();
});

test("the second switch: gathering bots of the main base in one more thread", () => {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE bots(id INTEGER); INSERT INTO bots VALUES(1),(2),(5),(6)"); const put = (k, v) => db.prepare(PUT).run(k, v), look = o => planner.look(db, { count: 4, ...o }), names = l => l.groups.map(g => [g.name, !!g.work, g.bots]);
  put(planner.BOTS, "[1,2,5,99]"); assert.deepEqual([look().jobs, look().groups], [false, []], "off unless switched on"); put(planner.JOBS_KEY, "on");
  put("storages", JSON.stringify({ list: [{ id: 2, name: "End", members: [5, 6] }] })); assert.deepEqual(names(look()), [["Gathering", true, [1, 2]]], "not a member of another storage, not a bot that is gone");
  put(planner.KEY, "on"); assert.deepEqual(names(look()), [["End", false, [5, 6]], ["Gathering", true, [1, 2]]]);
  assert.deepEqual(names(look({ count: 3 })), [["End", false, [5, 6]]], "room for one thread"); assert.match(look({ count: 3 }).why, /stay in the main program/); assert.deepEqual(look({ count: 2 }).groups, []);
  put(planner.JOBS_FAILED, String(Date.now())); assert.deepEqual(names(look()), [["End", false, [5, 6]]]); assert.match(look().why, /kept stopping/); assert.equal(look({ now: Date.now() + 25 * 3600000 }).groups.length, 2);
  put(planner.JOBS_FAILED, "0"); put(planner.BOTS, "{broken"); assert.equal(look().groups.length, 1); db.close();
});
test("a question from a plugin's copy in a thread: answered, not known, too late", async () => {
  // One bus is the main program here; the thread's side is played by hand.
  const said = [], me = bus.forPlugin("anvil"); assert.equal(me.several, false); assert.equal(await me.ask("turn", {}), null, "without threads there is nobody to ask");
  bus.start((kind, data) => said.push([kind, data])); assert.deepEqual([me.several, me.inThread], [true, false]);
  me.answer("turn", async ({ id }) => ({ why: id === 1 ? "taken" : null })); bus.hear("ask", { by: "x", up: true, n: 7, kind: "anvil/turn", data: { id: 1 } }); await new Promise(r => setTimeout(r, 5)); assert.deepEqual(said.pop(), ["answer", { by: "x", n: 7, value: { why: "taken" } }]);
  bus.hear("ask", { by: "x", up: true, n: 8, kind: "anvil/unknown", data: {} }); await new Promise(r => setTimeout(r, 5)); assert.deepEqual(said.pop(), ["answer", { by: "x", n: 8, value: null }]);
  const box = me.ask("box", { a: 1 }, 500), q = said.pop()[1]; bus.hear("answer", { by: "somebody", n: q.n, value: 3 }); bus.hear("answer", { by: q.by, n: q.n, value: { id: 4 } }); assert.deepEqual(await box, { id: 4 });
  assert.equal(await me.ask("box", {}, 20), null, "no answer in time"); bus.start(null);
});

// Two connections to one file, as two threads have them.
function two() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "threads-")), file = path.join(dir, "a.db"), counter = new Int32Array(new SharedArrayBuffer(4)), dbs = [];
  for (let i = 0; i < 2; i++) { const db = new Database(file); db.pragma("journal_mode = WAL"); db.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)"); cache.install(db, { ttlMs: 60000 }); dbs.push(db); }
  dbs.forEach((db, i) => db.share({ counter, tell: key => dbs[1 - i].otherWrite(key) }));
  return { a: dbs[0], b: dbs[1], end: () => { dbs.forEach(d => d.close()); fs.rmSync(dir, { recursive: true, force: true }); } };
}
test("a setting written in one thread is read in the other at once, and nothing written there is lost", () => {
  const { a, b, end } = two(), get = (db, k) => db.prepare(GET).get(k)?.value, put = (db, k, v) => db.prepare(PUT).run(k, v);
  put(a, "jobs", '{"1":{"on":true}}'); assert.equal(get(b, "jobs"), '{"1":{"on":true}}'); const v = b.settingsVersion;
  put(a, "jobs", '{"1":{"on":false}}'); assert.equal(get(b, "jobs"), '{"1":{"on":false}}', "not the kept answer"); assert.ok(b.settingsVersion > v); assert.equal(a.settingsVersion, b.settingsVersion);
  // Both know the same list; each adds its own.
  get(a, "jobs"); put(b, "jobs", '{"1":{"on":false},"2":{"on":true}}'); put(a, "jobs", '{"1":{"on":true}}');
  assert.deepEqual(JSON.parse(get(b, "jobs")), { 1: { on: true }, 2: { on: true } });
  // Knows and takes one away.
  get(a, "jobs"); put(a, "jobs", '{"1":{"on":true}}'); assert.equal(get(b, "jobs"), '{"1":{"on":true}}'); end();
});
test("a plugin that keeps its settings in memory hears about writes of the other thread only", () => {
  const { a, b, end } = two(); let n = 0, any = 0; b.onOtherWrite("x", () => n++); b.onOtherWrite("y", () => any++);
  a.prepare(PUT).run("x", "1"); assert.deepEqual([n, any], [1, 0]); b.prepare(PUT).run("x", "2"); assert.equal(n, 1);
  a.exec("UPDATE settings SET value='3'"); assert.deepEqual([n, any], [2, 1], "a write that doesn't say which: all of them"); end();
});
test("two threads can begin a transaction with a read without failing each other", () => {
  const { a, b, end } = two(); a.prepare(PUT).run("n", "0"); const add = db => db.transaction(() => { const v = Number(db.prepare(GET).get("n").value); db.prepare(PUT).run("n", String(v + 1)); });
  for (let i = 0; i < 20; i++) { add(a)(); add(b)(); } assert.equal(a.prepare(GET).get("n").value, "40");
  assert.throws(() => a.transaction(() => { a.prepare(PUT).run("n", "99"); throw new Error("no"); })(), /no/); assert.equal(b.prepare(GET).get("n").value, "40"); end();
});
test("without threads the database works as before", () => {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)"); cache.install(db); db.prepare(GET).get("a"); db.prepare(PUT).run("a", '{"x":1}'); assert.equal(db.settingsVersion, 1); assert.equal(db.prepare(GET).get("a").value, '{"x":1}'); db.close();
});

test("the stand-in of a bot that runs elsewhere passes on what is asked and shows what comes back", () => {
  const sent = [], seen = [], s = createFar({ id: 7, name: "A", username: "a" }, (...x) => sent.push(x)); s.events.on("state", x => seen.push(x.status));
  assert.equal(s.getBot(), null); assert.throws(() => s.sendChat("hi"), /not connected/); s.start(); assert.equal(s.wanted(), true); assert.equal(s.getState().enabled, true);
  s.hear({ id: 7, name: "A", status: "online", enabled: true, username: "a", health: 20 }); assert.equal(s.getState().health, 20); s.sendChat("/home");
  s.lost("gone"); assert.deepEqual([s.getState().status, s.getState().error, s.wanted()], ["offline", "gone", true]); s.stop(); assert.equal(s.wanted(), false); assert.equal(s.stops(), 1);
  assert.deepEqual(sent, [["start"], ["sendChat", "/home"], ["stop"]]); assert.deepEqual(seen, ["connecting", "online", "offline", "offline"]);
});
test("which bots run here, and notices between threads", () => {
  assert.equal(place.here(3), true); const sent = []; place.use({ isHere: id => id !== 3, send: (id, what, args) => sent.push([id, what, args]) }); assert.equal(place.here("3"), false); place.far({ id: 3, name: "x", username: "x" }).stop(); assert.deepEqual(sent, [[3, "stop", []]]); place.reset(); assert.equal(place.here(3), true);
  const out = [], got = []; bus.tell("k", 1); bus.on("k", d => got.push(d)); bus.on("k", () => { throw new Error("one bad listener"); }); const err = console.error; console.error = () => {}; bus.hear("k", 2); console.error = err; assert.deepEqual(got, [2]); bus.start((k, d) => out.push([k, d])); bus.tell("k", 3); assert.deepEqual(out, [["k", 3]]); bus.start(null);
});

test("dashboard requests go to the thread that has the bot; lists of all bots are put together", () => {
  const t = { name: "End", storages: new Set([2]), bots: new Set([5, 6]), plugins: new Set(["combat", "building"]) };
  const hub = { threads: [t], ofBot: id => t.bots.has(Number(id)) ? t : null, ofStorage: id => t.storages.has(Number(id)) ? t : null };
  const web = require("../src/threads/web").create({ hub, storages: { idOf: id => id === 5 ? 2 : null, forBuild: b => b === 9 ? 2 : null }, log() {} });
  const to = (method, p, body, head) => web.target({ method, path: p, body, get: () => head });
  for (const [m, p, b, h] of [["GET", "/bots/5/chat"], ["POST", "/bots/6/command", {}], ["PUT", "/combat/5", {}], ["PUT", "/combat/bots/5", {}], ["GET", "/building/builds/9"], ["GET", "/items", null, "2"], ["PUT", "/storages/2", {}], ["POST", "/combat/test", { bot: 5 }], ["POST", "/settings/flight/test", { id: 6 }]]) assert.equal(to(m, p, b, h), t, `${m} ${p}`);
  for (const [m, p, b, h] of [["GET", "/bots"], ["GET", "/bots/1/chat"], ["POST", "/bots/5/start"], ["PUT", "/bots/5/login", {}], ["PUT", "/bots/5"], ["GET", "/building/builds/8"], ["GET", "/items", null, "main"], ["GET", "/items"], ["PUT", "/crafting/5", {}], ["GET", "/combat"], ["DELETE", "/tasks/5"]]) assert.equal(to(m, p, b, h), null, `${m} ${p}`);
  const main = { on: true, bots: [{ id: 1, hp: 20 }, { id: 5, hp: null }], builds: [{ id: 8, n: 1 }, { id: 9, n: 0 }] }, theirs = { on: false, bots: [{ id: 1, hp: 0 }, { id: 5, hp: 12 }], builds: [{ id: 8, n: 0 }, { id: 9, n: 4 }] };
  assert.deepEqual(web.together(main, [{ t, d: theirs }]), { on: true, bots: [{ id: 1, hp: 20 }, { id: 5, hp: 12 }], builds: [{ id: 8, n: 1 }, { id: 9, n: 4 }] }); assert.equal(web.together(main, [{ t, d: null }]).bots[1].hp, null);
});
