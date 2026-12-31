// The real program with the gathering bots of the main base in a thread (the second switch): what they
// leave in a chest is entered in the main program, the anvil's line and the kits' orders are kept there, and
// a bot whose job changes comes back.
const { test, before, after } = require("node:test"); const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net"), { spawn } = require("child_process"), Database = require("better-sqlite3");
process.env.TEST_VERSION = "26.1";
const mc = require("minecraft-protocol"), made = mc.createServer; let port = 0; mc.createServer = o => { port = o.port; return made({ ...o, keepAlive: false, maxPlayers: 50 }); };
const { createWorld } = require("../../plugins/building/test/support/world.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "threads-jobs-")), wait = ms => new Promise(r => setTimeout(r, ms)), ids = {}, HAS = { several: os.availableParallelism() >= 3 }; let app, url, w, out = "", exit = null, env;
const probe = path.join(dir, "probe"); fs.mkdirSync(probe);
fs.writeFileSync(path.join(probe, "package.json"), JSON.stringify({ name: "probe", version: "1.0.0", main: "index.js", torikbot: { apiVersion: 1 } }));
fs.writeFileSync(path.join(probe, "index.js"), `const T = require("worker_threads"), root = ${JSON.stringify(path.resolve(__dirname, "../.."))}; module.exports = { name: "probe", apiVersion: 1, description: "test", init(ctx) {
  const live = new Map(), S = () => globalThis.TorikBotShared, closed = []; ctx.bots.onConnect((bot, b) => { live.set(b.id, bot); });
  const lib = globalThis.TorikBotLib; lib.containers.on("closed", e => closed.push({ botId: e.botId, pos: e.pos, far: !!e.far, bot: !!e.bot, names: e.items.map(i => i.name) }));
  const make = (bot, list) => { const Item = require(root + "/node_modules/prismarine-item")(bot.registry); return list.map(([slot, name, count]) => Object.assign(new Item(bot.registry.itemsByName[name].id, count), { slot })); };
  const route = (m, p, f) => ctx.http[m](p, async (q, r) => { try { r.json(await f(q, live.get(Number(q.params.id))) ?? null); } catch (e) { r.status(400).json({ error: e.message }); } });
  route("get", "/probe-closed", () => closed);
  route("post", "/probe-lend", q => { const a = S().anvil; if (q.body.back) { S().lentNow.release(); return true; } S().lentNow = a.borrow("a test"); return !!S().lentNow; });
  route("get", "/probe/:id", () => ({ main: T.isMainThread, storage: S().storage?.version, far: !!S().storage?.fromAfar, anvil: S().anvil?.busyAtAnvil?.(null) ?? null, orders: S().jobs?.kits?.openOrders?.() ?? null, jobs: Object.keys(S().jobs || {}) }));
  route("post", "/probe/:id/leave", (q, bot) => S().storage.reportContents(q.body.chest, make(bot, q.body.items), { by: "a test" }));
  route("get", "/probe/:id/stock/:name", q => S().storage.stock(q.params.name));
  route("post", "/probe/:id/claims", (q, bot) => S().jobs.kits.claims(make(bot, [[0, q.body.item, 1]])[0]));
  route("post", "/probe/:id/anvil", async (q, bot) => { const j = S().anvil.makeOn(bot, Number(q.params.id), { name: "Fortune", level: 4 }); return await j.promise; });
  route("post", "/probe/:id/close", (q, bot) => { const E = require("events"), fake = Object.assign(new E(), { openBlock: async () => ({ inventoryStart: 27, slots: make(bot, [[0, "diamond", 5]]), title: "Chest" }) });
    lib.containers.install(fake, Number(q.params.id)); return fake.openBlock({ name: "chest", position: { x: 1, y: 2, z: 3 } }).then(w => { fake.emit("windowClose", w); return true; }); });
  route("post", "/probe/:id/crash", () => { if (!T.isMainThread) setTimeout(() => process.exit(3), 50); return true; });
}, shutdown() {} };`);
const api = async (m, p, body) => { const r = await fetch(url + p, { method: m, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${t.slice(0, 300)}`); return j; };
const until = async (f, ms, what) => { let last; for (const end = Date.now() + ms; Date.now() < end;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } await wait(200); } throw new Error(`timed out: ${what} ${last?.message || ""}\n${out.slice(-2500)}`); };
// Windows ends a program at once on SIGTERM, so it is asked by message, as its window does (packaging/windows/window/stop-hook.js).
const hook = path.join(dir, "stop-hook.js"); fs.writeFileSync(hook, 'process.on("message", m => { if (m === "stop") process.emit("SIGTERM", "SIGTERM"); }); process.channel?.unref();');
const start = async () => { exit = null; app = spawn(process.execPath, ["--require", hook, path.resolve(__dirname, "../src/server.js")], { cwd: path.resolve(__dirname, "../.."), env, stdio: ["ignore", "pipe", "pipe", "ipc"] }); for (const s of [app.stdout, app.stderr]) s.on("data", d => { out += d; }); app.on("exit", c => { exit = c; }); await until(() => api("GET", "/bots"), 40000, "the program"); };
const stop = async () => { app.send("stop"); await until(() => exit !== null || app.signalCode, 40000, "the end"); };
const states = async () => Object.fromEntries((await api("GET", "/bots")).bots.map(b => [b.name, b.state])), online = async (...names) => { const s = await states(); return names.every(n => s[n].status === "online"); };
const look = n => api("GET", `/probe/${ids[n]}`), where = async n => (await look(n)).main ? "main" : "thread", names = ["keeper", "idle", "auto", "digger", "miner"];
const setting = (key, v) => { const db = new Database(env.DB_PATH); db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, typeof v === "string" ? v : JSON.stringify(v)); db.close(); };
const saved = key => { const db = new Database(env.DB_PATH, { readonly: true }), v = db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value; db.close(); return v == null ? null : JSON.parse(v); };
before(async () => {
  w = await createWorld({ ground: 64, size: 3 }); const web = await new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); }); url = `http://127.0.0.1:${web}/api`;
  env = { ...process.env, NODE_ENV: "production", DB_PATH: path.join(dir, "storage.db"), TORIKBOT_DATA_DIR: dir, MC_AUTH_FOLDER: path.join(dir, "auth"), WEB_PORT: String(web), WEB_HOST: "127.0.0.1", MC_HOST: "127.0.0.1", MC_PORT: String(port), MC_VERSION: "26.1", TORIKBOT_REPORTS: "off", PLUGIN_PATHS: probe, BOT_STAGGER_MIN_SECONDS: "0", BOT_STAGGER_MAX_SECONDS: "0", TORIKBOT_THREAD_LOST_SECONDS: "8" };
  delete env.NODE_TEST_CONTEXT; await start();
  for (const name of names) ids[name] = (await api("POST", "/bots", { name, username: name, auth: "offline", autoStart: true, start: false })).bots.find(b => b.name === name).id;
  ids.chest = (await api("POST", "/chests", { name: "Chest", x: 5, y: 70, z: 5, role: "storage" })).id ?? (await api("GET", "/chests"))[0].id;
  await stop(); setting("gathering_running", { [ids.auto]: true, [ids.digger]: true, [ids.miner]: true });
});
after(async () => { if (exit === null && app) app.kill("SIGKILL"); w?.server?.close?.(); await wait(200); fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(), 500).unref(); });

const T = { timeout: 90000, skip: !HAS.several && "needs 3 cores" };
test("switched on, the bots that only gather are written down; they move at the next start", T, async () => {
  await start(); await until(() => online(...names), 40000, "all online"); for (const n of names) assert.equal(await where(n), "main");
  await api("PUT", `/controller/bots/${ids.auto}`, { mode: "auto" });
  const v = await api("PUT", "/settings/threads", { jobs: true }); assert.deepEqual([v.on, v.jobs, v.running, v.restartNeeded], [false, true, false, true]);
  assert.deepEqual(saved("core_threads_bots").sort(), [ids.digger, ids.miner].sort()); await stop(); assert.equal(exit, 0);
  await start(); await until(() => online(...names), 40000, "all online"); assert.deepEqual(await Promise.all(names.map(where)), ["main", "main", "main", "thread", "thread"]);
  const t = await until(async () => { const t = (await api("GET", "/system/health")).threads; return t[0]?.ready && t; }, 10000, "ready"); assert.deepEqual([t.length, t[0].name, t[0].work], [1, "Gathering", true]);
  // Only the program that runs a bot knows its pickaxes. (Whether it still gathers says nothing: with nothing set to gather it stops by itself within a second or so.)
  assert.deepEqual((await api("GET", "/gathering")).bots.filter(b => !Array.isArray(b.pickaxes)).map(b => b.name), [], "one page for all of them");
  for (const page of ["controller", "crafting", "smelting"]) assert.deepEqual((await api("GET", `/${page}`)).bots.filter(b => !b.online).map(b => b.name), [], `${page}: the ones in the thread are in the game too`);
});
test("what a bot in the thread leaves in a chest is in the storage's list, as if a bot of the main program had left it", T, async () => {
  const items = [[0, "diamond", 40], [3, "diamond", 24], [5, "iron_pickaxe", 1]], c = ids.chest, rows = () => { const db = new Database(env.DB_PATH, { readonly: true }), r = db.prepare("SELECT slot,fingerprint,item_name,display_name,item_json,count FROM chest_contents WHERE chest_id=? ORDER BY slot").all(c); db.close(); return r; };
  assert.deepEqual([(await look("digger")).far, (await look("idle")).far], [true, false]);
  await api("POST", `/probe/${ids.digger}/leave`, { chest: c, items }); const theirs = await until(() => { const r = rows(); return r.length === 3 && r; }, 5000, "entered");
  assert.deepEqual(await api("GET", `/probe/${ids.digger}/stock/diamond`), await api("GET", `/probe/${ids.idle}/stock/diamond`), "both count the same"); assert.match(JSON.stringify(await api("GET", `/probe/${ids.idle}/stock/diamond`)), /64/);
  await api("POST", `/probe/${ids.idle}/leave`, { chest: c, items: [] }); await until(() => rows().length === 0, 5000, "emptied"); assert.doesNotMatch(JSON.stringify(await api("GET", `/probe/${ids.digger}/stock/diamond`)), /64/);
  await api("POST", `/probe/${ids.idle}/leave`, { chest: c, items }); assert.deepEqual(rows(), theirs);
  await assert.rejects(api("POST", `/probe/${ids.digger}/leave`, { chest: 999, items }), /not registered/);
  await api("POST", `/probe/${ids.digger}/close`, {}); await until(async () => (await api("GET", "/probe-closed")).some(e => e.far && e.botId === ids.digger && !e.bot && e.names[0] === "diamond"), 5000, "the main program sees the chest close");
});
test("the anvil: its line is kept in the main program", T, async () => {
  await until(async () => (await look("digger")).anvil === null, 8000, "free"); assert.equal(await api("POST", "/probe-lend", {}), true);
  await until(async () => /lent to a test/.test((await look("digger")).anvil), 5000, "it is told"); const no = await api("POST", `/probe/${ids.digger}/anvil`); assert.deepEqual([no.status, no.message], ["waiting", "lent to a test"]);
  await api("POST", "/probe-lend", { back: true }); await until(async () => (await look("digger")).anvil === null, 5000, "free again");
  const yes = await api("POST", `/probe/${ids.digger}/anvil`); assert.doesNotMatch(yes.message, /lent|main program/); await until(async () => (await look("idle")).anvil === null, 5000, "given back");
});
test("kits: pieces an open order waits for are left alone", T, async () => {
  assert.equal((await look("digger")).orders, false); await api("POST", "/kits/gear", { name: "Pick", item: "diamond_pickaxe", enchants: [] }); const g = (await api("GET", "/kits")).gear?.[0] || saved("kits_gear")[0];
  await api("POST", "/kits/orders", { type: "gear", ref: g.id, count: 1 }); assert.equal((await look("digger")).orders, true);
  for (const item of ["diamond_pickaxe", "iron_pickaxe"]) assert.equal(await api("POST", `/probe/${ids.digger}/claims`, { item }), await api("POST", `/probe/${ids.idle}/claims`, { item }), item);
});
test("a thread that stops starts again with its bots", T, async () => {
  const idle = w.players.get("idle"); await api("POST", `/probe/${ids.digger}/crash`, {}); await until(async () => (await states()).digger.status === "offline", 8000, "it shows as gone");
  await until(() => online("digger", "miner"), 40000, "they are back"); assert.equal(await where("digger"), "thread"); assert.equal(w.players.get("idle"), idle, "the others stayed in");
});
test("a bot that turns Auto, or gets another job, comes back into the main program; one that stops gathering stays", T, async () => {
  await api("PUT", `/controller/bots/${ids.miner}`, { mode: "auto" }); await until(async () => await where("miner") === "main" && await online("miner"), 40000, "miner in the main program"); assert.equal(await where("digger"), "thread");
  await api("POST", `/gathering/${ids.digger}/stop`); await wait(7000); assert.equal(await where("digger"), "thread");
  await api("PUT", "/kits/config", { helpers: [ids.digger] }); setting("kits_running", "true"); await api("PUT", "/kits/config", {}); await until(async () => await where("digger") === "main" && await online("digger"), 40000, "digger in the main program");
  assert.equal(w.players.size, 5, "everybody is in once");
});
test("shutting down and switching off", T, async () => {
  await stop(); assert.equal(exit, 0); assert.deepEqual(saved("core_threads_bots"), []); await start(); await until(() => online(...names), 40000, "all online"); await api("PUT", "/settings/threads", { jobs: false }); assert.equal((await api("GET", "/settings/threads")).running, false);
  await stop(); assert.equal(exit, 0); assert.doesNotMatch(out, /would have crashed|Notice from another thread|Question from a thread|FATAL|can't be asked/);
});
