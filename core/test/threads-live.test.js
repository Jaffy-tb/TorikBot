// The real program with a group of bots in a thread of its own: real connections to a small server, the
// dashboard's requests, a thread that crashes, and shutting down.
const { test, before, after } = require("node:test"); const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net"), { spawn } = require("child_process"), Database = require("better-sqlite3");
process.env.TEST_VERSION = "26.1";
const mc = require("minecraft-protocol"), made = mc.createServer; let port = 0; mc.createServer = o => { port = o.port; return made({ ...o, keepAlive: false, maxPlayers: 50 }); };
const { createWorld } = require("../../plugins/building/test/support/world.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "threads-live-")), wait = ms => new Promise(r => setTimeout(r, ms)), ids = {}; let app, url, w, out = "", exit = null, env;
const probe = path.join(dir, "probe"); fs.mkdirSync(probe);
fs.writeFileSync(path.join(probe, "package.json"), JSON.stringify({ name: "probe", version: "1.0.0", main: "index.js", torikbot: { apiVersion: 1 } }));
fs.writeFileSync(path.join(probe, "index.js"), `const T = require("worker_threads"); module.exports = { name: "probe", apiVersion: 1, description: "test", init(ctx) {
  const db = ctx.db, live = new Map(); ctx.bots.onConnect((bot, b) => { live.set(b.id, bot); });
  ctx.http.get("/probe", (q, r) => r.json({ bots: ctx.bots.list().map(b => ({ id: b.id, main: T.isMainThread, here: !!live.get(b.id)?.entity })) }));
  ctx.http.get("/probe/:id", (q, r) => r.json({ main: T.isMainThread, here: !!live.get(Number(q.params.id))?.entity, fields: !!globalThis.TorikBotShared.farming?.tends(), harvests: typeof globalThis.TorikBotShared.jobs?.farming?.has, value: db.prepare("SELECT value FROM settings WHERE key='probe'").get()?.value ?? null }));
  ctx.http.put("/probe/:id", (q, r) => { db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('probe',?)").run(JSON.stringify(q.body)); ctx.log("info", "probe wrote " + q.params.id); r.json({ ok: true }); });
  ctx.http.post("/probe/:id/bring", (q, r) => { globalThis.TorikBotShared.otherThreads.bring(q.body.id, 7); r.json({ ok: true }); });
  ctx.http.post("/probe/:id/crash", (q, r) => { r.json({ ok: true }); if (!T.isMainThread) setTimeout(() => q.body.hang ? (() => { for (;;); })() : process.exit(3), 50); });
}, shutdown() {} };`);
const api = async (m, p, body) => { const r = await fetch(url + p, { method: m, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } if (!r.ok) throw Object.assign(new Error(`${m} ${p}: ${r.status} ${t.slice(0, 200)}`), { status: r.status }); return j; };
const until = async (f, ms, what) => { let last; for (const end = Date.now() + ms; Date.now() < end;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } await wait(200); } throw new Error(`timed out: ${what} ${last?.message || ""}\n${out.split("\n").slice(-25).join("\n")}`); };
const start = async () => { exit = null; app = spawn(process.execPath, [path.resolve(__dirname, "../src/server.js")], { cwd: path.resolve(__dirname, "../.."), env, stdio: ["ignore", "pipe", "pipe"] }); for (const s of [app.stdout, app.stderr]) s.on("data", d => { out += d; }); app.on("exit", (c, by) => { exit = c ?? (process.platform === "win32" && by ? 0 : c); }); await until(() => api("GET", "/bots"), 40000, "the program"); };
const stop = async () => { const t = Date.now(); app.kill("SIGTERM"); await until(() => exit !== null || app.signalCode, 40000, "the end"); return Date.now() - t; };
const states = async () => Object.fromEntries((await api("GET", "/bots")).bots.map(b => [b.name, b.state])), online = async (...names) => { const s = await states(); return names.every(n => s[n].status === "online"); };
const where = async n => (await api("GET", `/probe/${ids[n]}`)).main ? "main" : "thread", names = ["one", "two", "three", "four"];
before(async () => {
  w = await createWorld({ ground: 64, size: 3 }); const web = await new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); }); url = `http://127.0.0.1:${web}/api`;
  env = { ...process.env, NODE_ENV: "production", DB_PATH: path.join(dir, "storage.db"), TORIKBOT_DATA_DIR: dir, MC_AUTH_FOLDER: path.join(dir, "auth"), WEB_PORT: String(web), WEB_HOST: "127.0.0.1", MC_HOST: "127.0.0.1", MC_PORT: String(port), MC_VERSION: "26.1", TORIKBOT_REPORTS: "off", PLUGIN_PATHS: probe, BOT_STAGGER_MIN_SECONDS: "0", BOT_STAGGER_MAX_SECONDS: "0", TORIKBOT_THREAD_LOST_SECONDS: "8" };
  delete env.NODE_TEST_CONTEXT; await start();
  for (const name of names) ids[name] = (await api("POST", "/bots", { name, username: name, auth: "offline", autoStart: true, start: false })).bots.find(b => b.name === name).id;
  await stop(); const db = new Database(env.DB_PATH), put = db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)");
  put.run("storages", JSON.stringify({ last: 2, list: [{ id: 2, name: "Second", dimension: null, at: null, build: 7, botId: ids.three, helpers: [], members: [ids.three, ids.four], ready: true, createdAt: new Date().toISOString() }] })); db.close();
});
after(async () => { if (exit === null && app) app.kill("SIGKILL"); w?.server?.close?.(); await wait(200); fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(), 500).unref(); });

const several = os.availableParallelism() >= 3;
test("switched off, every bot runs in the main program", { timeout: 90000 }, async () => {
  await start(); await until(() => online(...names), 40000, "all online"); for (const n of names) assert.equal(await where(n), "main"); assert.deepEqual((await api("GET", "/system/health")).threads, []);
  const v = await api("PUT", "/settings/threads", { on: true }); assert.deepEqual([v.on, v.running, v.restartNeeded], [true, false, true]); await stop(); assert.equal(exit, 0);
});
test("switched on, the bots of the base with its own storage run in a thread", { timeout: 90000, skip: !several && "needs 3 cores" }, async () => {
  await start(); await until(() => online(...names), 40000, "all online"); assert.deepEqual(await Promise.all(names.map(where)), ["main", "main", "thread", "thread"]);
  for (const n of ["one", "three"]) { const p = await api("GET", `/probe/${ids[n]}`); assert.deepEqual([p.fields, p.harvests], [true, "function"], `somebody harvests the fields of a crew where ${n} runs`); }
  const h = await until(async () => { const t = (await api("GET", "/system/health")).threads; return t[0]?.ready && t; }, 10000, "ready"); assert.deepEqual([h.length, h[0].name, h[0].bots], [1, "Second", [ids.three, ids.four]]);
  assert.deepEqual((await api("GET", "/probe")).bots.map(b => [b.main, b.here]), [[true, true], [true, true], [false, true], [false, true]], "one list of all bots");
  const kinds = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? "null" : typeof v])); await until(async () => { const s = await states(); return require("util").isDeepStrictEqual(kinds(s.three), kinds(s.one)); }, 6000, "its state on the Bots page like the others'"); assert.equal(w.players.size, 4, "nobody is in twice");
});
test("chat, settings, starting and stopping work as before", { timeout: 90000, skip: !several && "needs 3 cores" }, async () => {
  const said = []; w.onChat((n, m) => said.push([n, m])); await api("POST", `/bots/${ids.three}/chat`, { message: "/hello there" }); await until(() => said.some(([n, m]) => n === "three" && m === "/hello there"), 5000, "the message on the server");
  assert.ok(JSON.stringify(await api("GET", `/bots/${ids.three}/chat`)).includes("/hello there")); await api("POST", `/bots/${ids.four}/command`, { command: "help" });
  // A setting saved here counts there at once, and the other way round; both at once keep both.
  await api("PUT", `/probe/${ids.one}`, { a: 1 }); assert.equal((await api("GET", `/probe/${ids.three}`)).value, '{"a":1}'); await api("PUT", `/probe/${ids.three}`, { a: 2 }); assert.equal((await api("GET", `/probe/${ids.one}`)).value, '{"a":2}');
  assert.ok((await api("GET", "/logs")).some(l => l.message.includes(`probe wrote ${ids.three}`)), "its log lines are in the one activity log");
  await api("POST", `/bots/${ids.three}/stop`); await until(() => !w.players.has("three"), 8000, "it left"); assert.equal((await states()).three.enabled, false); await api("POST", `/bots/${ids.three}/start`); await until(() => online("three"), 20000, "it is back"); assert.equal(await where("three"), "thread");
  const st = await api("GET", "/storages"); assert.equal(st.storages.length, 1);
  // Flying: the choice counts in the thread at once, and the list has the bots of both.
  const tryIt = async n => { try { return await api("POST", "/settings/flight/test", { id: ids[n] }); } catch (e) { return e.message; } };
  assert.match(JSON.stringify(await tryIt("three")), /Also try it/); await api("PUT", "/settings/flight", { choice: "try", bots: [] }); for (const n of ["one", "three"]) assert.match(JSON.stringify(await tryIt(n)), /only switched on for other bots/);
  assert.deepEqual((await api("GET", "/settings/flight")).bots.map(b => b.name).sort(), [...names].sort()); await api("PUT", "/settings/flight", { choice: "off" });
  assert.equal((await api("GET", "/settings/elytra")).on, false); await api("PUT", "/settings/elytra", { on: true }); const glides = await api("GET", "/settings/elytra"); assert.equal(glides.on, true); assert.deepEqual(glides.bots.map(b => b.name).sort(), [...names].sort()); assert.ok(glides.bots.every(b => /no elytra/.test(b.why)), JSON.stringify(glides.bots)); await api("PUT", "/settings/elytra", { on: false });
  await until(async () => { const part = (await api("GET", "/system/load")).threads.find(t => t.name === "Second"); return part && !part.silent && part.bots.some(b => b.id === ids.three && b.name === "three"); }, 40000, "its share on the Performance page");
});
test("a bot that joins the other base moves into its thread, and back again", { timeout: 90000, skip: !several && "needs 3 cores" }, async () => {
  await api("POST", `/probe/${ids.three}/bring`, { id: ids.two }); await until(async () => await where("two") === "thread" && await online("two"), 30000, "two in the thread"); assert.equal(await where("one"), "main");
  assert.equal((await api("GET", "/system/health")).threads[0].bots.length, 3); assert.equal(w.players.size, 4, "it is in once");
  await api("PUT", `/bots/${ids.two}/storage-of`, { storage: "main" }); await until(async () => await where("two") === "main" && await online("two"), 30000, "two back in the main program");
});
test("a thread that stops starts again and its bots come back; the others don't notice", { timeout: 90000, skip: !several && "needs 3 cores" }, async () => {
  const one = w.players.get("one"); await api("POST", `/probe/${ids.three}/crash`, {}); await until(async () => (await states()).three.status === "offline", 8000, "it shows as gone");
  await until(() => online("three", "four"), 40000, "they are back"); assert.equal(await where("three"), "thread"); assert.equal(w.players.get("one"), one, "a bot of the main program stayed in"); assert.match(out, /The thread with the bots of Second stopped/);
});
test("a thread that hangs is ended; one that keeps failing gives its bots to the main program", { timeout: 150000, skip: !several && "needs 3 cores" }, async () => {
  await api("POST", `/probe/${ids.three}/crash`, { hang: true }); assert.equal(await where("one"), "main", "the dashboard goes on"); await until(() => /it was stuck/.test(out), 30000, "it is noticed"); await until(() => online("three", "four"), 60000, "they are back");
  await api("POST", `/probe/${ids.three}/crash`, {}); await until(() => /go on in the main program/.test(out), 10000, "enough"); await until(() => online("three", "four"), 40000, "they are back"); assert.deepEqual(await Promise.all(names.map(where)), ["main", "main", "main", "main"]);
  assert.match((await api("GET", "/settings/threads")).why || "", /^$|kept stopping/); assert.equal(w.players.size, 4);
});
test("shutting down lets every bot leave", { timeout: 90000, skip: !several && "needs 3 cores" }, async () => {
  await stop(); assert.equal(exit, 0); await api("GET", "/bots").then(() => assert.fail("still there"), () => {}); const db = new Database(env.DB_PATH); db.prepare("UPDATE settings SET value='0' WHERE key='core_threads_failed'").run(); db.close();
  await start(); await until(() => online(...names), 40000, "all online"); assert.equal(await where("four"), "thread"); const ms = await stop(); assert.equal(exit, 0); assert.ok(ms < 20000, `${ms} ms`); await until(() => w.players.size === 0, 5000, "all left");
  assert.doesNotMatch(out, /would have crashed|Notice from another thread|FATAL/);
});
