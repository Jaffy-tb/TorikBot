const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { createCleaner, fingerprint } = require("../src/system/report-clean");
const spool = require("../src/system/report-spool");
const reporter = require("../src/system/reporter");

const known = { bots: ["Digger_99", "Main Bot"], players: ["Steve_X"], hosts: ["play.example.org"], vpns: ["ws-us-east-2"] };
const clean = createCleaner(known);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "torik-rep-"));
const entry = (message, details, extra = {}) => ({ level: "error", message, details: typeof details === "string" ? details : details ? JSON.stringify(details) : "", plugin: "storage", ...extra });

test("names, places, addresses and logins are removed", () => {
  const cases = {
    "[Digger_99] near it: steve_x and Main Bot": "[<bot>] near it: <player> and <bot>",
    "chest -3141592,70,2718281 full": "chest <pos> full",
    "goal (-3141592.5, 70, 2718281.5)": "goal (<pos>)",
    'pos {"x":12,"y":64,"z":-9} bad': "pos {<pos>} bad",
    "Stuck at 5000, -900: water": "Stuck at <pos>: water",
    "The bot is 3141592 blocks away": "The bot is <n> blocks away",
    "getaddrinfo ENOTFOUND mc.example.com": "getaddrinfo ENOTFOUND <host>",
    "joined PLAY.example.org:25565 and example.org": "joined <server>:25565 and <server>",
    "connect 10.1.2.3:8888 failed": "connect <ip> failed",
    "mail a.b@c.co now": "mail <email> now",
    "see https://x.test/a?token=1 ok": "see <url> ok",
    'password: "hunter2", next': "password: <hidden>, next",
    "sent /login hunter2": "sent /login <hidden>",
    "open C:\\Users\\Alice One\\a.txt": "open <home>\\a.txt",
    "moved to hub.example.net and lobby.cool.network": "moved to <host> and <host>",
    "transfer mc1.example.com:25570 failed": "transfer <host> failed",
    "to odd.name.zzz now, or odd.zzz:25565.": "to <host> now, or <host>.",
    "ENOENT: no such file, open 'D:\\Alice One\\TorikBot\\data\\storage.db'": "ENOENT: no such file, open '<path>/storage.db'",
    "mkdir E:\\Someone\\stuff failed": "mkdir <path> failed",
    "read \\\\someones-pc\\share\\x failed": "read <path> failed",
    "open /mnt/someone/torik/data/storage.db": "open <path>/storage.db",
    "VPN ws-us-east-2 refused": "VPN <vpn> refused"
  };
  for (const [from, to] of Object.entries(cases)) assert.equal(clean.text(from), to);
});
test("storage's chest errors leave without the chest's place, the bot's place or the lowest height", () => {
  const far = "Bring-To at -3141592,70,2718281 is too far away to load (the bot is at -3141592,71,2718281)", sent = "Bring-To at <pos> is too far away to load (the bot is at <pos>)";
  const cases = {
    [far]: sent,
    [`${far}; last walk: No path to the goal!`]: `${sent}; last walk: No path to the goal!`,
    [`${far}; last walk: Bot descended below Y 12`]: `${sent}; last walk: Bot descended below Y <n>`,
    "dumpchest at 12,64,-7 is too far away to load (the bot is at 0,-12,9)": "dumpchest at <pos> is too far away to load (the bot is at <pos>)",
    "Bot not grounded on loaded terrain at Y >= -12; check": "Bot not grounded on loaded terrain at Y >= <n>; check",
    "Cannot access Stone (#7, storage, -3141592,70,2718281): Pathfinder ended outside goal; the bot ended at -3141592,71,2718281 (in the spot -3141592,71,2718281)":
      "Cannot access Stone (#7, storage, <pos>): Pathfinder ended outside goal; the bot ended at <pos> (in the spot <pos>)"
  };
  for (const [from, to] of Object.entries(cases)) {
    assert.equal(clean.text(from), to);
    // As it really leaves: a failed task, through the reporter.
    const [r] = make().preview([entry(`Task #5 failed: ${from} (scan_chest)`, { error: from })]);
    assert.equal(r.message, to); assert.ok(!/3141|2718/.test(JSON.stringify(r)));
  }
});
test("useful text survives", () => {
  for (const s of ["not enough in storage: missing 9 Diamond", "core 1.0.0-rc.97 raw_iron x64", "Cannot read properties of undefined (reading 'slots')", "timed out at 12:30:45", "bot.players.get is not a function", "Cannot find module 'socket.io'", "index.js failed", "server-address.js: bad", "ctx.db.prepare(...) failed", "0/1 Drop-Off chests", "used /home then /rtp", "GET /api/settings/reports 500", "e.g. raw_iron", "order #2349 failed"]) assert.equal(clean.text(s), s);
});
test("stacks keep frames without private folders", () => {
  const c = createCleaner({ players: ["Object", "run"] });
  assert.equal(c.stack("Error: bad\n    at Object.run (/app/plugins/kits/src/a.js:3:4)\n    at x (C:\\Users\\Alice One\\Torik\\core\\src\\b.js:1:2)\n    at y (/home/alice/z.js:5:6)\n    at w (C:\\Users\\Alice One\\q.js:5:6)"),
    "Error: bad\n    at Object.run (plugins/kits/src/a.js:3:4)\n    at x (core/src/b.js:1:2)\n    at y (z.js:5:6)\n    at w (q.js:5:6)");
  assert.equal(c.stack("Error: a |     at f (/app/core/src/q.js:1:1) |     at g (/app/core/src/q.js:2:1)").split("\n").length, 3);
});
test("fingerprints ignore amounts, names and line numbers but not the place", () => {
  const f = (message, stack) => fingerprint({ kind: "error", component: "kits", message, stack });
  assert.equal(f("chest 12 full"), f("chest 9 full"));
  assert.notEqual(f("chest full"), f("chest empty"));
  const s = (fn, l) => `Error: x\n    at ${fn} (plugins/kits/src/a.js:${l}:1)`;
  assert.equal(f("not enough in storage: 9 Diamond", s("a", 1)), f("not enough in storage: 2 Coal", s("a", 7)));
  assert.notEqual(f("not enough in storage: 9", s("a", 1)), f("not enough in storage: 9", s("b", 1)));
});

async function site(answers = []) {
  const got = [];
  const srv = http.createServer((req, res) => { let b = ""; req.on("data", d => b += d); req.on("end", () => { got.push(JSON.parse(b)); const a = answers.shift() || { status: 202 }; res.writeHead(a.status, { "Content-Type": "application/json", ...a.headers }); res.end(JSON.stringify({ accepted: got.at(-1).reports.length })); }); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  return { got, url: `http://127.0.0.1:${srv.address().port}/api/v1/reports`, close: () => new Promise(r => { srv.closeAllConnections(); srv.close(r); }) };
}
const make = (o = {}) => reporter.create({ dataDir: o.dataDir || tmp(), core: "1.0.0-rc.1", env: {}, bots: () => [{ name: "Main Bot", username: "Digger_99" }], plugins: () => [{ name: "storage", version: "1.2.3" }], settings: { reportUrl: o.url }, ...o });

test("on by default, but nothing goes out before the notice was shown and five minutes went by", async () => {
  let t = 1e12; const s = await site(), dataDir = tmp();
  const o = { url: s.url, dataDir, now: () => t, server: () => ({ host: "play.example.org", port: 25570 }), hosts: () => ["play.example.org"] };
  let r = make(o); r.onEntry(entry("boom"));
  assert.equal(r.status().enabled, true); assert.equal(r.status().server, true); assert.equal(r.status().notice, "all"); assert.equal(r.status().waitsForNotice, true);
  t += 86400000; assert.equal((await r.send()).sent, 0); assert.equal(s.got.length, 0, "never shown: never sent");
  const lines = []; const st = make({ ...o, log: (l, m) => lines.push(m) }).start(); st.stop(); assert.match(lines.join("\n"), /TORIKBOT_REPORTS=off/); assert.equal(st.status().waitsForNotice, true, "the line in the log isn't the notice"); r = make(o); r.onEntry(entry("boom"));
  r.setTold(); t += 4 * 60000; r.setTold(); assert.equal((await r.send()).sent, 0); assert.equal(s.got.length, 0);
  t += 60000; assert.equal((await r.send()).sent, 1, "seeing it twice doesn't start the time again");
  assert.equal(s.got[0].reports[0].context.server, "play.example.org:25570");
  assert.equal(r.status().notice, "all", "it stays until someone answers"); assert.equal(make(o).status().waitsForNotice, false, "remembered");
  await s.close();
});
test("a no from before stays a no, for the reports and for the address", async () => {
  const s = await site(), dataDir = tmp(), dir = spool.dirFor(dataDir); fs.mkdirSync(dir, { recursive: true });
  spool.writeJson(path.join(dir, "config.json"), { enabled: false });
  let r = make({ url: s.url, dataDir }); r.setTold(); r.onEntry(entry("boom"));
  assert.equal(r.status().enabled, false); assert.equal(r.status().notice, null); assert.equal(r._entries.size, 0);
  assert.equal(spool.note(dir, { kind: "startup", message: "no" }, {}), false); assert.equal((await r.send()).sent, 0);
  assert.equal(r.preview([entry("[Digger_99] boom")])[0].message, "[<bot>] boom");
  fs.writeFileSync(path.join(dir, "config.json"), "{ half"); assert.equal(spool.enabled(dir, {}), false, "a choice that can't be read");
  spool.writeJson(path.join(dir, "config.json"), { enabled: true, server: false });
  r = make({ url: s.url, dataDir, server: () => ({ host: "play.example.org" }) }); r.onEntry(entry("boom")); await r.send();
  assert.equal(r.status().notice, null); assert.equal(s.got.length, 1); assert.ok(!JSON.stringify(s.got[0]).includes("example.org"));
  await s.close();
});
test("who chose reports before the address was part of them is told first", async () => {
  let t = 1e12; const s = await site(), dataDir = tmp();
  const o = { url: s.url, dataDir, now: () => t, server: () => ({ host: "play.example.org", port: 25570 }), hosts: () => ["play.example.org"] };
  const r = make(o); r.setEnabled(true); assert.equal(r.status().notice, "server");
  r.onEntry(entry("lost play.example.org one")); await r.send();
  assert.equal(s.got.length, 1); assert.ok(!JSON.stringify(s.got[0]).includes("example.org"));
  r.setTold(); t += 5 * 60000; r.onEntry(entry("lost play.example.org two")); await r.send();
  assert.equal(s.got[1].reports[0].context.server, "play.example.org:25570");
  assert.equal(s.got[1].reports[0].message, "lost <server> two");
  assert.equal(JSON.stringify(s.got[1]).split("example.org").length, 2, "only in its own field");
  r.setServer(true); assert.equal(make(o).status().notice, null, "answered");
  r.onEntry(entry("three things")); r.setServer(false); await r.send();
  assert.ok(!JSON.stringify(s.got[2]).includes("example.org")); assert.equal(r.previewServer(), null);
  await s.close();
});
test("a no takes the address off a report that is being retried", async () => {
  let t = 1e12; const s = await site([{ status: 503 }]);
  const r = make({ url: s.url, now: () => t, server: () => ({ host: "play.example.org" }) }); r.setEnabled(true); r.setServer(true);
  r.onEntry(entry("boom")); await r.send(); assert.equal(s.got[0].reports[0].context.server, "play.example.org:25565");
  r.setServer(false); t += 3600000; await r.send();
  assert.equal(s.got[1].reports[0].reportId, s.got[0].reports[0].reportId); assert.equal(s.got[1].reports[0].context.server, undefined);
  await s.close();
});
test("home network addresses are left out", () => {
  for (const host of ["localhost", "", "minecraft", "192.168.1.5", "10.0.0.2", "172.20.0.3", "127.0.0.1", "100.100.1.1", "mc.lan", null]) assert.equal(make({ server: () => ({ host, port: 25565 }) }).previewServer(), null, String(host));
  for (const host of ["203.0.113.7", "mc.example.org", "10.example.org", "198.51.100.7"]) assert.equal(make({ server: () => ({ host, port: 1234 }) }).previewServer(), host + ":1234");
});
test("a refused chat line is not quoted", () => {
  const m = make().preview([entry('[Digger_99] Chat guard: refused coordinates in public chat; not sent ("my secret base", via chat, from console)')])[0].message;
  assert.equal(m, "[<bot>] Chat guard: refused coordinates in public chat");
});
test("sends the agreed format, counts repeats, keeps details private", async () => {
  let t = Date.parse("2026-01-01T00:00:00Z"); const s = await site(), r = make({ url: s.url, now: () => t });
  r.setEnabled(true);
  for (let i = 0; i < 3; i++) r.onEntry(entry(`Task #${i} failed: Lost ${i} items (sort)`, { error: "x", stack: "Error: Lost\n    at go (/app/plugins/storage/src/a.js:1:1)", chest: "secret chest" }));
  r.onEntry({ ...entry("just a warning"), level: "warn" });
  r.onEntry(entry("Minecraft bot error", { error: "write EPIPE" }));
  r.onEntry(entry("Caught an error that would have crashed TorikBot (uncaughtException): x", {}));
  assert.equal((await r.send()).sent, 1);
  const b = s.got[0], p = b.reports[0];
  assert.equal(b.schema, 1); assert.match(b.installId, /^[0-9a-f-]{36}$/); assert.equal(b.app.core, "1.0.0-rc.1");
  assert.equal(p.kind, "task_failed"); assert.equal(p.component, "storage"); assert.equal(p.componentVersion, "1.2.3"); assert.equal(p.context.taskType, "sort");
  assert.equal(p.count, 3); assert.match(p.fingerprint, /^[0-9a-f]{64}$/); assert.ok(!JSON.stringify(b).includes("secret chest"));
  r.onEntry(entry("Task #9 failed: Lost 9 items (sort)", { stack: "Error: Lost\n    at go (/app/plugins/storage/src/a.js:1:1)" }));
  assert.equal((await r.send()).sent, 0, "a repeat waits an hour");
  t += 3600001; assert.equal((await r.send()).sent, 1); assert.equal(s.got[1].reports[0].count, 1);
  await s.close();
});
test("a retry keeps its reportId and count, also over a restart", async () => {
  let t = 1e12; const dataDir = tmp(), s = await site([{ status: 503 }, { status: 429, headers: { "Retry-After": "600" } }]);
  let r = make({ url: s.url, dataDir, now: () => t }); r.setEnabled(true);
  r.onEntry(entry("boom one")); await r.send(); r.onEntry(entry("boom one"));
  await r.send(); assert.equal(s.got.length, 1, "backs off");
  r.stop(); r = make({ url: s.url, dataDir, now: () => t }); r.start(); r.stop();
  await r.send(); assert.equal(s.got.length, 2);
  t += 599000; await r.send(); assert.equal(s.got.length, 2, "Retry-After is kept");
  t += 2000; await r.send(); assert.equal(s.got.length, 3);
  assert.equal(new Set(s.got.map(g => g.reports[0].reportId)).size, 1); assert.equal(s.got[2].reports[0].count, 1);
  t += 3600001; await r.send(); assert.equal(s.got[3].reports[0].count, 1); assert.notEqual(s.got[3].reports[0].reportId, s.got[2].reports[0].reportId);
  await s.close();
});
test("400 drops the batch and 410 stops for good", async () => {
  const s = await site([{ status: 400 }, { status: 410 }]), r = make({ url: s.url }); r.setEnabled(true);
  r.onEntry(entry("bad one")); await r.send(); assert.equal(r.status().waiting, 0);
  r.onEntry(entry("bad two")); await r.send(); r.onEntry(entry("bad three")); await r.send();
  assert.equal(s.got.length, 2); assert.equal(r.status().stopped, true); await s.close();
});
test("batches stay within 20 reports and 64 KB", async () => {
  const s = await site(), r = make({ url: s.url }); r.setEnabled(true);
  const stack = n => "Error: é\n" + Array.from({ length: 25 }, (_, i) => `    at fn${"x".repeat(200)}${n}_${i} (/app/core/src/a.js:1:1)`).join("\n");
  for (let i = 0; i < 45; i++) r.onEntry(entry(`problem ${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${i > 25 ? "z" : ""}`, stack("q" + "w".repeat(i))));
  for (let i = 0; i < 20; i++) await r.send();
  assert.equal(s.got.flatMap(g => g.reports).length, 45);
  for (const g of s.got) { assert.ok(g.reports.length <= 20); assert.ok(Buffer.byteLength(JSON.stringify(g)) <= 65536); }
  await s.close();
});
test("only https, or this machine", async () => {
  let calls = 0; const r = make({ url: "http://example.org/api", fetch: () => { calls++; } }); r.setEnabled(true); r.onEntry(entry("x y")); await r.send();
  assert.equal(calls, 0); assert.equal(r.status().ready, false);
});
test("notes from a failed start and a killed run are sent by the next run", async () => {
  const dataDir = tmp(), dir = spool.dirFor(dataDir), s = await site();
  let r = make({ url: s.url, dataDir }); r.setEnabled(true);
  spool.writeJson(path.join(dir, "running.json"), { core: "1.0.0-rc.0", at: "2026-01-01T00:00:00.000Z", uptimeSec: 9, rssMb: 7 });
  assert.equal(spool.note(dir, { kind: "startup", component: "core", version: "1.0.0-rc.0", message: "failed at 1, 2, 3", stack: "Error: x\n    at a (/app/core/src/app.js:1:1)" }, {}), true);
  r = make({ url: s.url, dataDir }).start(); await r.send();
  assert.ok(fs.existsSync(path.join(dir, "running.json"))); r.stop(); assert.ok(!fs.existsSync(path.join(dir, "running.json")));
  const got = s.got[0].reports; assert.deepEqual(got.map(g => g.kind).sort(), ["crash", "startup"]);
  assert.equal(got.find(g => g.kind === "crash").context.uptimeSec, 9); assert.equal(got.find(g => g.kind === "startup").message, "failed at <pos>");
  await s.close();
});
test(".env wins over the switch, and a no clears what was waiting", () => {
  const on = make({ env: { TORIKBOT_REPORTS: "on" } }); assert.equal(on.status().enabled, true); assert.throws(() => on.setEnabled(false), /\.env/);
  const r = make(); r.setEnabled(true); r.onEntry(entry("boom")); assert.equal(r.status().waiting, 1); r.setEnabled(false); assert.equal(r.status().waiting, 0); assert.equal(r.status().notice, null);
  const off = make({ env: { TORIKBOT_REPORTS: "off" } }); assert.equal(off.status().enabled, false); assert.equal(off.status().notice, null);
});
test("a dropped connection and a console word kept out of the chat are not reported", () => {
  const seen = m => make().preview([entry(m)]).length;
  assert.equal(seen("Task #5 failed: Sorting stopped after 0/1 Drop-Off chests; Bot disconnected (sort_dropoffs)"), 0);
  assert.equal(seen("Task #5 failed: Bot disconnected during batch (sort_dropoffs)"), 0);
  assert.equal(seen("[Alt] Minecraft bot error: Proxy 203.0.113.7:1080 did not answer within 15s"), 0);
  assert.equal(seen('[Digger_99] Chat guard: refused plain chat that starts like the TorikBot console command "status" (meant for the console, not the game chat)'), 0);
  assert.equal(seen("[Digger_99] Chat guard: refused coordinates in public chat; not sent"), 1, "coordinates are still reported");
  assert.equal(seen("Task #5 failed: Sorting stopped after 0/1 Drop-Off chests; the bot lost 64 and the chest gained 0 (sort_dropoffs)"), 1);
});
test("a server that hangs up at once, and a chest with a block on its lid, are not reported", () => {
  const seen = m => make().preview([entry(m)]).length, chest = "[New base] Task #5 failed: Container Dump chest 2 (#12) did not open";
  assert.equal(seen("[Alt] Minecraft bot error: Connection closed before the server sent a status response"), 0);
  assert.equal(seen(`${chest}: cobbled_deepslate stands on its lid at 12,12,12. Take it away, or put a slab or glass there`), 0);
  assert.equal(seen(`${chest} (clicked 3 times; the server never answered)`), 1, "one that doesn't open for another reason still is");
});
test("killed while running is reported at the next start, killed during an asked-for stop is not", () => {
  const crashes = r => [...r._entries.values()].filter(e => /without shutting down/.test(e.message)).length;
  // make() without stop() stands for a process that was killed.
  const killed = tmp(); let r = make({ dataDir: killed }); r.setEnabled(true); r.start();
  r = make({ dataDir: killed }); r.start(); assert.equal(crashes(r), 1); r.stop();
  const asked = tmp(); r = make({ dataDir: asked }); r.setEnabled(true); r.start(); r.stopAsked();
  r = make({ dataDir: asked }); r.start(); assert.equal(crashes(r), 0); r.stop();
});
