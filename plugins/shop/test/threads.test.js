// The real program with a bot in a thread of its own (core src/threads): the answer about a purchase comes back
// through the dashboard's address, also when another plugin takes the bot right after the click, and a thread that
// ends in the middle of a purchase doesn't lead to a second one.
const { test, before, after } = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), os = require("os"), path = require("path"), net = require("net"), { spawn } = require("child_process");
const root = path.resolve(__dirname, "../../.."), skip = !fs.existsSync(path.join(root, "core/src/threads")) ? "needs core rc.149" : os.availableParallelism() < 3 && "needs 3 cores";
const wait = ms => new Promise(r => setTimeout(r, ms)), dir = fs.mkdtempSync(path.join(os.tmpdir(), "shop-threads-")); let app, url, w, shop, id, out = "", exit = null, env;
const api = async (m, p, body) => { const r = await fetch(url + p, { method: m, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), j = await r.json(); return r.ok ? j : { ...j, status: r.status }; };
const until = async (f, ms, what) => { for (const end = Date.now() + ms; Date.now() < end;) { try { const v = await f(); if (v) return v; } catch {} await wait(5); } throw new Error(`timed out: ${what}\n${out.split("\n").slice(-25).join("\n")}`); };
const start = async () => { exit = null; app = spawn(process.execPath, [path.join(root, "core/src/server.js")], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] }); for (const s of [app.stdout, app.stderr]) s.on("data", d => { out += d; }); app.on("exit", (c, by) => { exit = c ?? (process.platform === "win32" && by ? 0 : c); }); await until(async () => (await api("GET", "/bots")).bots, 40000, "the program"); };
const ready = () => until(async () => { const p = await api("GET", `/probe/${id}`); return p.here && !p.main; }, 60000, "the bot in its thread");
const buy = n => api("POST", `/shop/${id}/buy`, { item: "coal", count: n, maxCost: 600 });
before(async () => {
  if (skip) return; process.env.TEST_VERSION = "26.1"; const mc = require("minecraft-protocol"), made = mc.createServer; let port = 0; mc.createServer = o => { port = o.port; return made({ ...o, keepAlive: false, maxPlayers: 50 }); };
  w = await require("../../building/test/support/world").createWorld({ ground: 64, size: 3 }); shop = require("./support/shop").addShop(w, { unsaid: true, screen: "setter", money: 5000 });
  const probe = path.join(dir, "probe"); fs.mkdirSync(probe); fs.writeFileSync(path.join(probe, "package.json"), JSON.stringify({ name: "probe", version: "1.0.0", main: "index.js", torikbot: { apiVersion: 1 } }));
  fs.writeFileSync(path.join(probe, "index.js"), `const T = require("worker_threads"); module.exports = { name: "probe", apiVersion: 1, description: "test", init(ctx) { const live = new Map(); ctx.bots.onConnect((bot, b) => { live.set(b.id, bot); });
    ctx.http.get("/probe/:id", (q, r) => r.json({ main: T.isMainThread, here: !!live.get(Number(q.params.id))?.entity && !live.get(Number(q.params.id)).torikHold }));
    ctx.http.post("/probe/:id/hold", (q, r) => { live.get(Number(q.params.id)).torikHold = q.body.on ? new Promise(() => {}) : null; r.json({ ok: true }); });
    ctx.http.post("/probe/:id/crash", (q, r) => { if (!T.isMainThread) process.exit(3); r.json({ ok: true }); }); }, shutdown() {} };`);
  const web = await new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); }); url = `http://127.0.0.1:${web}/api`;
  env = { ...process.env, NODE_ENV: "production", DB_PATH: path.join(dir, "storage.db"), TORIKBOT_DATA_DIR: dir, MC_AUTH_FOLDER: path.join(dir, "auth"), WEB_PORT: String(web), WEB_HOST: "127.0.0.1", MC_HOST: "127.0.0.1", MC_PORT: String(port), MC_VERSION: "26.1", TORIKBOT_REPORTS: "off", PLUGIN_PATHS: probe, BOT_STAGGER_MIN_SECONDS: "0", BOT_STAGGER_MAX_SECONDS: "0", TORIKBOT_THREAD_LOST_SECONDS: "8" }; delete env.NODE_TEST_CONTEXT;
  await start(); id = (await api("POST", "/bots", { name: "buyer", username: "buyer", auth: "offline", autoStart: true, start: false })).bots.find(b => b.name === "buyer").id; await api("PUT", "/settings/threads", { on: true });
  app.kill("SIGTERM"); await until(() => exit !== null, 40000, "the end"); const db = new (require("better-sqlite3"))(env.DB_PATH);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("storages", JSON.stringify({ last: 2, list: [{ id: 2, name: "Second", dimension: null, at: null, build: 7, botId: id, helpers: [], members: [id], ready: true, createdAt: new Date().toISOString() }] })); db.close(); await start(); await ready();
});
after(async () => { if (exit === null && app) app.kill("SIGKILL"); shop?.close?.(); w?.server?.close?.(); await wait(200); fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(), 500).unref(); });

test("bought in a thread, taken right after the click: the answer says bought, with amount and price", { timeout: 90000, skip }, async () => {
  shop.options.slow = 1000; const asked = buy(23); asked.then(r => { out += `\nanswer: ${JSON.stringify(r)}\n`; }); await until(() => shop.paid, 40000, "the click"); await api("POST", `/probe/${id}/hold`, { on: true }); const r = await asked; assert.deepEqual([r.got, r.spent, r.code], [23, 184, null], JSON.stringify(r)); assert.equal(shop.paid, 184);
  await api("POST", `/probe/${id}/hold`, { on: false }); const p = (await api("GET", "/shop")).purposes.find(x => x.name === "by hand"); assert.equal(p.spent, 184, "the main program's page counts it too");
});
test("the thread ends right after the click: trying again finds out first and buys nothing twice", { timeout: 120000, skip }, async () => {
  shop.options.slow = 0; const before = shop.paid; const asked = buy(10); await until(() => shop.paid > before, 40000, "the click"); await api("POST", `/probe/${id}/crash`, {}); const r = await asked; assert.ok(r.status === 503 || r.got === 10, JSON.stringify(r)); assert.equal(shop.paid, before + 80);
  await wait(1000); await ready(); await wait(1500); const again = await buy(10); assert.ok(["settled", "unclear"].includes(again.code), JSON.stringify(again)); assert.equal(shop.paid, before + 80);
});
