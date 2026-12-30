"use strict";
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const load = require("../src/system/load");
const host = require("../src/plugins/host");
const { meter } = load;
after(() => load.stop());
function work(ms) { const end = performance.now() + ms; while (performance.now() < end); }
const wait = ms => new Promise(r => setTimeout(r, ms));

test("the page's numbers: names, plugin titles, groups in threads of their own", { timeout: 20000 }, async t => {
  load.start();
  const app = express(), router = host.Router(), registry = host.createRegistry();
  const core = { connection: {}, bots: { onConnect() {} }, queue: { register() {} }, navigation: {}, settings: {}, router, registry, log() {} };
  const ctx = host.createContext("heavy", core);
  ctx.http.get("/heavy", (req, res) => { work(400); res.json({ ok: true }); }).get("/other", (req, res) => res.json({ ok: 2 }));
  ctx.http.get("/broken", () => { throw new Error("no"); });
  ctx.http.use((err, req, res, next) => res.status(418).json({ error: err.message }));
  let ticked = 0; ctx.schedule.tick(() => { ticked++; work(60); });
  app.use("/api", router);
  require("../src/web/load-routes").register(app, { load, dataDir: __dirname, plugins: [{ name: "heavy", torikbot: { title: "Heavy work" } }], bots: { list: () => [{ id: 1, name: "Alpha", state: { status: "online" } }, { id: 7, name: "Beta", state: { status: "offline" } }] } });
  const server = app.listen(0, "127.0.0.1"); load.watchServer(server); await new Promise(r => server.once("listening", r)); t.after(() => server.close());
  const get = async p => { const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`); return { status: r.status, body: await r.json() }; };
  assert.deepEqual((await get("/api/heavy")).body, { ok: true }); assert.deepEqual((await get("/api/other")).body, { ok: 2 });
  registry.ticks[0].fn(); assert.equal(ticked, 1);
  meter.forBot(1, () => work(200));
  const gone = load.addThread("Crew", async m => ({ ...load.report(m), bots: [{ id: 7, share: 0.5, parts: [{ part: "routes", share: 0.5 }] }], shared: [], freezes: [] }));
  load.addThread("Stuck", async () => { throw new Error("gone"); });
  await wait(5300);
  const { body } = await get("/api/system/load?minutes=1");
  const [main, crew, stuck] = body.threads;
  assert.equal(main.bots[0].name, "Alpha"); assert.equal(main.bots[0].online, true); assert.equal(main.bots[0].parts[0].title, "Reading what the server sends");
  const heavy = main.plugins.find(p => p.plugin === "heavy"); assert.equal(heavy.title, "Heavy work"); assert.ok(heavy.share > 0.06 && heavy.share < 0.25, String(heavy.share));
  // On a crowded computer a stand-still can really be the computer's, so it may take more than one try.
  let seen = main.freezes;
  for (let i = 0; i < 6 && !seen.some(f => /the Heavy work plugin/.test(f.by)); i++) { await get("/api/heavy"); await wait(2100); seen = (await get("/api/system/load?minutes=1")).body.threads[0].freezes; }
  assert.ok(seen.some(f => /the Heavy work plugin/.test(f.by)), JSON.stringify(seen));
  assert.ok(main.findings.length && main.disk.freeMb >= 0);
  assert.equal(crew.name, "Crew"); assert.equal(crew.bots[0].name, "Beta"); assert.match(crew.findings.map(f => f.text).join(" "), /Beta uses the most, 50%/);
  assert.deepEqual(stuck, { name: "Stuck", silent: true });
  gone();
  assert.deepEqual(await get("/api/broken"), { status: 418, body: { error: "no" } }, "a plugin's error handler works as before");
});
