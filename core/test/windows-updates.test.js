const test = require("node:test"), assert = require("node:assert/strict"), crypto = require("node:crypto"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { Readable } = require("node:stream"), { EventEmitter } = require("node:events");
const { create, check, compare, automatic, moment } = require("../../packaging/windows/window/updates");

const pair = () => { const k = crypto.generateKeyPairSync("ed25519"); return { key: k.privateKey, pub: k.publicKey.export({ type: "spki", format: "der" }).toString("base64") }; };
const mine = pair(), other = pair(), program = crypto.randomBytes(300000);
const describe = (change = {}, key = mine.key) => {
  const body = Buffer.from(JSON.stringify({ app: "torikbot", version: "2.0.0", file: `TorikBot-Setup-${change.version || "2.0.0"}.exe`, size: program.length, sha256: crypto.createHash("sha256").update(program).digest("hex"), notes: "New", ...change }));
  return { update: body.toString("base64"), signature: crypto.sign(null, body, key).toString("base64"), download: "/x" };
};
const only = { app: "torikbot", name: "TorikBot", keys: [mine.pub] };
function setup({ described = describe(), version = "1.1.0", bytes = program, saved = {}, exitAtOnce = false, source, log = [] } = {}) {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tb-update-")), "update"), started = [];
  const run = (file, args) => { started.push({ file, args, same: fs.readFileSync(file).equals(program) }); const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit(exitAtOnce ? "error" : "spawn", Error("blocked"))); return c; };
  const u = create({ edition: { app: "torikbot", name: "TorikBot", updateKeys: [mine.pub] }, version, folder, saved, save: c => Object.assign(saved, c), log: l => log.push(l), run, source: source || { describe: async () => described, download: async () => Readable.from([bytes.subarray(0, 1000), bytes.subarray(1000)]) } });
  return { u, started, folder, saved, log };
}

test("versions compare the usual way", () => {
  const rising = ["1.0.1", "1.1.0-alpha", "1.1.0-beta.4", "1.1.0-beta.5", "1.1.0-beta.10", "1.1.0", "1.1.1", "1.10.0", "2.0.0"];
  for (let i = 0; i < rising.length; i++) for (let j = 0; j < rising.length; j++) assert.equal(compare(rising[i], rising[j]), Math.sign(i - j), `${rising[i]} ${rising[j]}`);
  for (const bad of ["", "1.0", "1.0.0; x", "v1.0.0", "../1.0.0"]) assert.equal(compare(bad, "1.0.0"), null);
});
test("only a description signed with this edition's key, for this edition, counts", () => {
  assert.equal(check(describe(), only).version, "2.0.0");
  assert.throws(() => check(describe({}, other.key), only), /signature/);
  assert.throws(() => check({ ...describe(), update: describe({ version: "9.0.0" }).update }, only), /signature/);
  assert.throws(() => check(describe(), { ...only, keys: [] }), /signature/);
  for (const junk of [null, {}, { update: 5, signature: "x" }]) assert.throws(() => check(junk, only), /signature/);
  assert.throws(() => check(describe({ app: "somethingelse" }), only), /another program/);
  for (const c of [{ version: "..\\..\\x" }, { size: -1 }, { size: "5" }, { sha256: "abc" }, { file: "../x.exe" }]) assert.throws(() => check(describe(c), only), /damaged/);
});
test("the same or an older version is never offered", async () => {
  for (const version of ["2.0.0", "2.0.1", "3.0.0"]) { const { u } = setup({ version }); assert.equal(await u.look(), null); assert.equal(u.state.latest, null); await assert.rejects(u.install(), /no update/); }
  const none = setup({ described: null }); assert.equal(await none.u.look(), null); assert.equal(none.u.state.error, "");
});
test("a checked installer is started once, quietly, and told how to come back", async () => {
  const { u, started, saved } = setup(); await u.look(); assert.equal(u.state.latest, "2.0.0"); assert.ok(u.due());
  await Promise.all([u.install({ how: "minimized" }), u.install({ how: "minimized" })]);
  assert.equal(started.length, 1); assert.ok(started[0].same); assert.ok(started[0].args.includes("/relaunch=minimized")); assert.match(started[0].file, /TorikBot-Setup-2\.0\.0\.exe$/); assert.equal(saved.installing.version, "2.0.0");
});
test("one installer at a time, also when the button is pressed while it is at work", async () => {
  const { u, started } = setup(); await u.look(); await u.fetch("automatic"); await u.install({ by: "automatic" }); await u.look(); await u.install(); assert.equal(started.length, 1);
  const setupFile = fs.readFileSync(path.join(__dirname, "..", "..", "packaging", "windows", "installer.iss"), "utf8"); assert.match(setupFile, /^SetupMutex=\S/m);
});
test("a changed, longer or cut-off download is never started and leaves nothing behind", async () => {
  const changed = Buffer.from(program); changed[5] ^= 1;
  for (const bytes of [changed, Buffer.concat([program, Buffer.from("x")]), program.subarray(0, 200000)]) {
    const { u, started, folder } = setup({ bytes }); await u.look(); await assert.rejects(u.install()); assert.equal(started.length, 0); assert.deepEqual(fs.readdirSync(folder), []); assert.ok(u.state.error); assert.equal(u.state.step, "idle");
  }
});
test("an update that did not install is tried again at the next start and once a day, and told once", async () => {
  const { u, saved, log } = setup(); await u.look(); await u.install({ by: "automatic" }); assert.ok(!u.due());
  const again = setup({ saved }); assert.equal(again.u.outcome(), "failed"); assert.equal(again.u.outcome(), null); assert.deepEqual(again.log, ["Update 1.1.0 -> 2.0.0, automatic: not installed, still 1.1.0"]);
  await again.u.look(); assert.ok(!again.u.due()); assert.ok(again.u.due({ atStart: true }));
  const real = Date.now; try { Date.now = () => real() + 23 * 3600000; assert.ok(!again.u.due()); Date.now = () => real() + 25 * 3600000; assert.ok(again.u.due()); } finally { Date.now = real; }
  const newer = setup({ saved, described: describe({ version: "2.0.1" }) }); await newer.u.look(); assert.ok(newer.u.due());
  const now = setup({ version: "2.0.0", saved }); assert.equal(now.u.outcome(), "installed"); assert.equal(saved.installing, null); assert.deepEqual(now.log, ["Update 1.1.0 -> 2.0.0, automatic: installed"]); assert.equal(log.length, 0);
});
test("another program was in the way: said why, tried again after 1, 2, 4 hours, at most a day", async () => {
  const why = "Another program is using runtime\\node.exe: other.exe (process 12). Nothing was changed.", hour = 3600000, real = Date.now;
  let { u, saved, folder } = setup(); await u.look(); await u.install({ by: "automatic" });
  try {
    for (const hours of [1, 2, 4, 8, 16, 24, 24]) {
      const next = setup({ saved }); fs.writeFileSync(path.join(path.dirname(next.folder), "update-problem.txt"), "\uFEFF" + why);
      assert.equal(next.u.outcome(), "failed"); assert.equal(next.u.state.blocked, why); assert.match(next.log[0], /not installed, still 1\.1\.0 \(Another program/);
      await next.u.look(); assert.equal(next.u.state.blocked, why, "still told after the next look"); assert.ok(!fs.existsSync(path.join(path.dirname(next.folder), "update-problem.txt")));
      const at = saved.installing.at; Date.now = () => at + (hours - 0.1) * hour; assert.ok(!next.u.due(), `${hours} h`); Date.now = () => at + hours * hour; assert.ok(next.u.due(), `${hours} h`);
      await next.u.install({ by: "automatic" }); assert.equal(next.u.state.blocked, "");
    }
  } finally { Date.now = real; }
});
test("the installer shows itself only when somebody is using the window", async () => {
  for (const [how, silent] of [["shown", "/SILENT"], ["behind", "/VERYSILENT"], ["minimized", "/VERYSILENT"], ["hidden", "/VERYSILENT"]]) { const { u, started } = setup(); await u.look(); await u.install({ how }); assert.equal(started[0].args[0], silent); assert.ok(started[0].args.includes(`/relaunch=${how}`)); }
});
test("an update waits for a window in use, but not longer than half an hour, and says so first", () => {
  const m = 60000, at = (now, o) => moment({ now: now * m, since: 0, used: 0, inView: true, told: null, ...o });
  assert.equal(at(1, { inView: false, used: m }), "install");
  assert.equal(at(4), "wait"); assert.equal(at(5), "notice"); assert.equal(at(5.5, { told: 5 * m }), "notice"); assert.equal(at(6, { told: 5 * m }), "install");
  assert.equal(at(5.6, { told: 5 * m, used: 5.5 * m }), "wait");   // used again after the notice
  for (let t = 0; t < 29; t++) assert.equal(at(t, { used: t * m }), "wait");
  assert.equal(at(29, { used: 29 * m }), "notice"); assert.equal(at(30, { used: 30 * m, told: 29 * m }), "install");
});
test("downloading ahead: Update pressed meanwhile installs once it's there; a newer version is downloaded anew", async () => {
  let offered = describe(); const { u, started } = setup({ source: { describe: async () => offered, download: async () => Readable.from([program]) } });
  await u.look(); const ahead = u.fetch("automatic"); await u.install(); await ahead; assert.equal(started.length, 1);
  const b = setup({ source: { describe: async () => offered, download: async () => Readable.from([program]) } }); await b.u.look(); await b.u.fetch(); assert.equal(b.u.state.ready, "2.0.0");
  offered = describe({ version: "2.0.1" }); await b.u.look(); assert.equal(b.u.state.ready, null); assert.equal(b.u.state.latest, "2.0.1");
});
test("installing right after the download doesn't ask the website once more, later it does", async () => {
  let asked = 0; const { u, started, folder } = setup({ source: { describe: async () => { asked++; return describe(); }, download: async () => Readable.from([program]) } }), real = Date.now;
  await u.look(); await u.fetch("automatic"); assert.equal(asked, 2); await u.install(); assert.equal(asked, 2); assert.equal(started.length, 1);
  const b = setup({ source: { describe: async () => { asked++; return describe(); }, download: async () => Readable.from([program]) } }); await b.u.look(); await b.u.fetch("automatic"); asked = 0;
  fs.writeFileSync(path.join(b.folder, "TorikBot-Setup-2.0.0.exe"), "x"); try { Date.now = () => real() + 61000; await b.u.install(); } finally { Date.now = real; } assert.equal(asked, 1); assert.ok(b.started[0].same, "a file that was changed meanwhile is downloaded again");
});
test("a website that can't be reached is asked again within minutes, less often the longer it lasts", async () => {
  let down = true; const { u } = setup({ source: { describe: async () => { if (down) throw Error("no answer"); return null; } } }), hour = 3600000, next = [];
  for (let i = 0; i < 6; i++) { await u.look(); next.push(u.nextLook(hour) / 60000); } assert.deepEqual(next, [5, 10, 20, 40, 60, 60]); assert.equal(u.nextLook(720000), 720000);
  down = false; await u.look(); assert.equal(u.nextLook(hour), hour);
});
test("an installer that Windows or an antivirus blocks leaves TorikBot running with a reason", async () => {
  const { u } = setup({ exitAtOnce: true }); await u.look(); await assert.rejects(u.install(), /blocked/); assert.equal(u.state.step, "idle"); assert.match(u.state.error, /blocked/);
});
test("the website is asked again right before a download, so a replaced version is not a dead end", async () => {
  let offered = describe(); const asked = [];
  const source = { describe: async () => offered, download: async d => { asked.push(d.download); if (d.download !== "/new") throw Error("The website answered 404"); return Readable.from([program]); } };
  const { u, started } = setup({ source }); await u.look(); offered = { ...describe({ version: "2.0.1" }), download: "/new" };
  await u.install(); assert.deepEqual(asked, ["/new"]); assert.match(started[0].file, /2\.0\.1\.exe$/);
  offered = null; const gone = setup({ source }); offered = describe(); await gone.u.look(); offered = null; await assert.rejects(gone.u.install(), /no update/); assert.equal(gone.u.state.latest, null);
});
test("after a failed download automatic installing waits, but the button works at once", async () => {
  let busy = true;
  const source = { describe: async () => describe(), download: async () => { if (busy) throw Object.assign(Error("Try again in 90 minutes"), { retryAfterMs: 90 * 60000 }); return Readable.from([program]); } };
  const { u, started } = setup({ source }), real = Date.now; await u.look(); assert.ok(u.due()); await assert.rejects(u.install(), /90 minutes/);
  assert.equal(u.state.step, "idle"); assert.equal(u.state.latest, "2.0.0"); assert.ok(!u.due());
  try { Date.now = () => real() + 89 * 60000; assert.ok(!u.due()); Date.now = () => real() + 91 * 60000; assert.ok(u.due()); } finally { Date.now = real; }
  busy = false; await u.install(); assert.equal(started.length, 1);
});
test("updates are automatic unless someone switched that off", () => {
  assert.equal(automatic({}), true); assert.equal(automatic({ autoUpdate: true }), true); assert.equal(automatic({ autoUpdate: false }), false);
});
test("bots wait for the window's word at the start, once, and not without a window", async () => {
  const { fork } = require("node:child_process"), hook = path.join(__dirname, "../../packaging/windows/window/stop-hook.js"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-join-")), file = path.join(dir, "a.js");
  fs.writeFileSync(file, 'process.send(process.torikbotMayJoin ? "waits" : "free"); Promise.resolve(process.torikbotMayJoin).then(() => process.send("joins")); setInterval(() => {}, 1000);');
  const run = async hold => {
    const said = []; const child = fork(file, { execArgv: ["--require", hook], env: { ...process.env, TORIKBOT_HOLD_JOIN: hold } });
    child.on("message", m => said.push(m)); const next = async () => { const n = said.length; while (said.length === n) await new Promise(ok => setTimeout(ok, 10)); };
    while (!said.length) await new Promise(ok => setTimeout(ok, 10)); if (hold) { await new Promise(ok => setTimeout(ok, 200)); assert.deepEqual(said, ["waits"]); child.send("join"); }
    if (said.length < 2) await next(); child.kill(); return said;
  };
  assert.deepEqual(await run("1"), ["waits", "joins"]); assert.equal((await run(""))[0], "free");
});
