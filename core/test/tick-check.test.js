"use strict";
// rc.108: the physics tick asks whether the chunk under the bot is loaded without building a block
// (tick-check.js), and dashboard API calls skip the file lookup (web/public-files.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const os = require("node:os");
const vm = require("node:vm");
const Module = require("node:module");
const { fork, execFileSync } = require("node:child_process");

// First, before anything loads Mineflayer: the change has to be in place when Mineflayer's loader
// reads its physics plugin.
const tickCheck = require("../src/bot/tick-check");
const installedFirst = tickCheck.install();
const switches = require("../src/utils/core-switches");

const VERSIONS = ["1.21.4", "26.1"];
const physicsFile = path.join(path.dirname(require.resolve("mineflayer")), "lib", "plugins", "physics.js");
const pristine = fs.readFileSync(physicsFile, "utf8");
const lineCount = s => s.split("\n").length;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) assert.fail("timed out waiting: " + what); await sleep(20); }
}

test("rc.108: the physics plugin's check is changed in one place, every line where it was", () => {
  const out = tickCheck.patchSource(pristine);
  assert.ok(out, "the check is in the plugin");
  assert.equal(lineCount(out), lineCount(pristine), "same number of lines");
  const a = pristine.split("\n"), b = out.split("\n");
  const at = a.findIndex(l => l.includes(tickCheck.OLD));
  const changed = a.map((l, i) => (l === b[i] ? -1 : i)).filter(i => i >= 0);
  assert.deepEqual(changed, [0, at], "only the first line (the require goes there) and the check's own line");
  assert.ok(b[0].startsWith("const torikTickCheck = require(") && b[0].endsWith(a[0]), "first line: the require, then the line as it was");
  assert.equal(b[at], a[at].replace(tickCheck.OLD, tickCheck.NEW));
  assert.doesNotThrow(() => new vm.Script(Module.wrap(out), { filename: physicsFile }), "it compiles");
  // A "use strict" stays first.
  const s = tickCheck.patchSource("'use strict'\n" + pristine);
  assert.ok(s.startsWith("'use strict'; const torikTickCheck = require("), "after the directive: " + s.slice(0, 60));
  assert.equal(lineCount(s), lineCount(pristine) + 1);
  assert.doesNotThrow(() => new vm.Script(Module.wrap(s)));
  assert.ok(tickCheck.patchSource('"use strict";\nfoo()\n' + tickCheck.OLD + "}\n").startsWith('"use strict";; const torikTickCheck = require('));
  // Not there, or there twice: no change.
  assert.equal(tickCheck.patchSource(pristine.replace(tickCheck.OLD, "if (true) {")), null);
  assert.equal(tickCheck.patchSource(pristine + "\n" + tickCheck.OLD + "}\n"), null);
  assert.equal(tickCheck.patchSource(undefined), null);
});

test("rc.108: installed before Mineflayer loads, Mineflayer gets the changed physics plugin", () => {
  assert.equal(installedFirst, true, "install: " + tickCheck.stats.reason);
  assert.equal(tickCheck.stats.installed, true);
  assert.equal(tickCheck.stats.reason, "");
  assert.equal(tickCheck.install(), false, "only once");
  assert.equal(require("../src/bot/path-budget").stats.tickCheck, tickCheck.stats, "the probe shows the counts");
  const mineflayer = require("mineflayer");
  assert.equal(typeof mineflayer.createBot, "function");
  const m = require.cache[physicsFile];
  assert.ok(m && m.loaded, "the changed plugin is in the module cache");
  const text = Function.prototype.toString.call(m.exports);
  assert.ok(text.includes(tickCheck.NEW) && !text.includes(tickCheck.OLD), "the plugin asks tick-check");
});

test("rc.108: with Mineflayer already loaded, nothing changes and the reason is kept", () => {
  const self = path.join(__dirname, "..", "src", "bot", "tick-check.js");
  const script = `require("mineflayer"); const t = require(${JSON.stringify(self)}); const r = t.install();
    const m = require.cache[${JSON.stringify(physicsFile)}];
    process.stdout.write(JSON.stringify({ r, reason: t.stats.reason, installed: t.stats.installed, plain: !Function.prototype.toString.call(m.exports).includes("torikTickCheck") }));`;
  const out = JSON.parse(execFileSync(process.execPath, ["-e", script], { env: process.env, encoding: "utf8", timeout: 60000 }));
  assert.deepEqual(out, { r: false, reason: "Mineflayer was loaded before this", installed: false, plain: true });
});

test("rc.108: a real bot's physics runs where its chunk is loaded and stops where it isn't; blockAt only when switched off", { timeout: 180000 }, async t => {
  const mineflayer = require("mineflayer");
  for (const version of VERSIONS) {
    await t.test(version, async () => {
      const child = fork(path.join(__dirname, "support", "tick-server.js"), [version], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
      let bot = null;
      try {
        const msg = await new Promise((res, rej) => { child.once("message", res); child.once("exit", c => rej(new Error("server exited " + c))); setTimeout(() => rej(new Error("server didn't start")), 30000); });
        assert.ok(msg.port, "server port: " + JSON.stringify(msg));
        bot = mineflayer.createBot({ host: "127.0.0.1", port: msg.port, username: "ticktest", version, auth: "offline", hideErrors: true });
        await new Promise((res, rej) => { bot.once("spawn", res); bot.once("error", rej); bot.once("kicked", k => rej(new Error("kicked " + k))); bot.once("end", e => rej(new Error("ended " + e))); setTimeout(() => rej(new Error("no spawn")), 30000); });
        let ticks = 0, own = 0;
        bot.on("physicsTick", () => { ticks++; });
        const blockAt = bot.blockAt;
        bot.blockAt = function (point) { if (point === bot.entity.position) own++; return blockAt.apply(this, arguments); };
        const watch = async ms => {
          const t0 = ticks, o0 = own, s0 = { ...tickCheck.stats };
          await sleep(ms);
          return { ticks: ticks - t0, own: own - o0, columns: tickCheck.stats.columns - s0.columns, blocks: tickCheck.stats.blocks - s0.blocks, unloaded: tickCheck.stats.unloaded - s0.unloaded };
        };
        // On the floor, its chunk loaded: physics every tick, no block built for the check.
        await waitFor(() => bot.entity.onGround, 5000, "the bot stands on the floor");
        let w = await watch(1000);
        assert.ok(w.ticks >= 5, "physics ran: " + JSON.stringify(w));
        assert.equal(w.own, 0, "the tick asked for the column, not a block: " + JSON.stringify(w));
        assert.ok(w.columns >= w.ticks && w.blocks === 0 && w.unloaded === 0, JSON.stringify(w));
        assert.ok(Math.abs(bot.entity.position.y - 64) < 1e-9, "stands on the floor at y 64: " + bot.entity.position.y);
        // Switched off: blockAt every tick, as before, and physics the same.
        switches.on.tickCheck = false;
        try { w = await watch(800); } finally { switches.on.tickCheck = true; }
        assert.ok(w.ticks >= 4 && w.own >= w.ticks && w.blocks >= w.ticks && w.columns === 0, "switched off: blockAt every tick: " + JSON.stringify(w));
        // Moved to a spot with no chunk: no physics (it doesn't fall), switched on or off.
        child.send("far");
        await waitFor(() => Math.abs(bot.entity.position.x - 1000.5) < 1e-9, 5000, "moved to the spot with no chunk");
        await sleep(100);
        w = await watch(800);
        assert.equal(w.ticks, 0, "no physics without a chunk: " + JSON.stringify(w));
        assert.ok(w.unloaded >= 4 && w.own === 0, JSON.stringify(w));
        assert.equal(bot.entity.position.y, 70, "it didn't fall");
        switches.on.tickCheck = false;
        try { w = await watch(800); } finally { switches.on.tickCheck = true; }
        assert.equal(w.ticks, 0, "switched off, no physics either: " + JSON.stringify(w));
        assert.ok(w.own >= 4 && w.blocks >= 4, JSON.stringify(w));
        assert.equal(bot.entity.position.y, 70);
        // Back over the floor, two blocks up: it falls and lands.
        child.send("near");
        await waitFor(() => Math.abs(bot.entity.position.x - 8.5) < 1e-9, 5000, "moved back");
        await waitFor(() => bot.entity.onGround && Math.abs(bot.entity.position.y - 64) < 1e-9, 5000, "fell onto the floor");
      } finally {
        switches.on.tickCheck = true;
        try { bot && bot.end(); } catch {}
        try { child.send("stop"); } catch {}
        await sleep(100);
        try { child.kill(); } catch {}
      }
    });
  }
});

test("rc.108: session.js installs it above its require of mineflayer", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "bot", "session.js"), "utf8");
  const a = src.indexOf('require("./tick-check").install();'), b = src.indexOf('require("mineflayer")');
  assert.ok(a >= 0 && b > a, "tick-check first");
  assert.equal(src.slice(0, a).includes("require("), false, "nothing is required before it");
});

test("rc.108: dashboard API calls skip the file lookup; pages and files are served as before", async () => {
  const { skipApi } = require("../src/web/public-files");
  const seen = [];
  let nexts = 0;
  const mw = skipApi((req, res, next) => { seen.push(req.path); next(); });
  const paths = ["/api/bots", "/api/gathering/3/start", "/", "/index.html", "/js/app.js", "/api", "/apis/x", "/plugins/anvil/ui.js"];
  for (const p of paths) mw({ path: p }, {}, () => { nexts++; });
  assert.deepEqual(seen, ["/", "/index.html", "/js/app.js", "/api", "/apis/x", "/plugins/anvil/ui.js"]);
  assert.equal(nexts, paths.length, "every request goes on");
  // With express.static itself: a page is served, and an API path never reaches the disk.
  const express = require("express");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc108-"));
  fs.writeFileSync(path.join(dir, "index.html"), "page");
  fs.mkdirSync(path.join(dir, "api"));
  fs.writeFileSync(path.join(dir, "api", "x"), "file");
  const app = express();
  app.use(skipApi(express.static(dir, { index: "index.html" })));
  app.get("/api/x", (req, res) => res.send("route"));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const get = p => new Promise((res, rej) => http.get({ host: "127.0.0.1", port: server.address().port, path: p }, r => { let s = ""; r.on("data", d => { s += d; }); r.on("end", () => res([r.statusCode, s])); }).on("error", rej));
  try {
    assert.deepEqual(await get("/"), [200, "page"]);
    assert.deepEqual(await get("/index.html"), [200, "page"]);
    assert.deepEqual(await get("/api/x"), [200, "route"], "the API route answers, not the file");
    assert.equal((await get("/nothing.css"))[0], 404);
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  const appSrc = fs.readFileSync(path.join(__dirname, "..", "src", "app.js"), "utf8");
  assert.ok(appSrc.includes('app.use(require("./web/public-files").skipApi(express.static(path.join(__dirname, "../public"), { index: "index.html" })));'), "app.js serves public/ through skipApi");
  assert.ok(!appSrc.includes('app.use(express.static(path.join(__dirname, "../public")'), "and not straight through express.static");
});
