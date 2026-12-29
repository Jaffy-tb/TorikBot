const test = require("node:test"), assert = require("node:assert/strict"), crypto = require("node:crypto"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { Readable } = require("node:stream"), { EventEmitter } = require("node:events");
const { create, check, compare, automatic } = require("../../packaging/windows/window/updates");

const pair = () => { const k = crypto.generateKeyPairSync("ed25519"); return { key: k.privateKey, pub: k.publicKey.export({ type: "spki", format: "der" }).toString("base64") }; };
const mine = pair(), other = pair(), program = crypto.randomBytes(300000);
const describe = (change = {}, key = mine.key) => {
  const body = Buffer.from(JSON.stringify({ app: "torikbot", version: "2.0.0", file: `TorikBot-Setup-${change.version || "2.0.0"}.exe`, size: program.length, sha256: crypto.createHash("sha256").update(program).digest("hex"), notes: "New", ...change }));
  return { update: body.toString("base64"), signature: crypto.sign(null, body, key).toString("base64"), download: "/x" };
};
const only = { app: "torikbot", name: "TorikBot", keys: [mine.pub] };
function setup({ described = describe(), version = "1.1.0", bytes = program, saved = {}, exitAtOnce = false, source } = {}) {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tb-update-")), "update"), started = [];
  const run = (file, args) => { started.push({ file, args, same: fs.readFileSync(file).equals(program) }); const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit(exitAtOnce ? "error" : "spawn", Error("blocked"))); return c; };
  const u = create({ edition: { app: "torikbot", name: "TorikBot", updateKeys: [mine.pub] }, version, folder, saved, save: c => Object.assign(saved, c), run, source: source || { describe: async () => described, download: async () => Readable.from([bytes.subarray(0, 1000), bytes.subarray(1000)]) } });
  return { u, started, folder, saved };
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
  const { u, started, saved } = setup(); await u.look(); assert.equal(u.state.latest, "2.0.0"); assert.ok(u.mayInstall);
  await Promise.all([u.install({ hidden: true }), u.install({ hidden: true })]);
  assert.equal(started.length, 1); assert.ok(started[0].same); assert.ok(started[0].args.includes("/relaunch=hidden")); assert.match(started[0].file, /TorikBot-Setup-2\.0\.0\.exe$/); assert.equal(saved.installing.version, "2.0.0");
});
test("a changed, longer or cut-off download is never started and leaves nothing behind", async () => {
  const changed = Buffer.from(program); changed[5] ^= 1;
  for (const bytes of [changed, Buffer.concat([program, Buffer.from("x")]), program.subarray(0, 200000)]) {
    const { u, started, folder } = setup({ bytes }); await u.look(); await assert.rejects(u.install()); assert.equal(started.length, 0); assert.deepEqual(fs.readdirSync(folder), []); assert.ok(u.state.error); assert.equal(u.state.step, "idle");
  }
});
test("automatic installing stops after a version failed twice; what happened is told once", async () => {
  const { u, saved } = setup({ saved: { installing: { version: "2.0.0", tries: 1 } } }); assert.equal(u.outcome(), "failed"); assert.equal(u.outcome(), null);
  await u.look(); assert.ok(u.mayInstall); assert.ok(!u.gaveUp); await u.install(); assert.equal(saved.installing.tries, 2); assert.ok(!u.mayInstall); assert.ok(u.gaveUp);
  assert.equal(setup({ version: "2.0.0", saved }).u.outcome(), "installed"); assert.equal(saved.installing, null);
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
  const { u, started } = setup({ source }), real = Date.now; await u.look(); assert.ok(u.mayInstall); await assert.rejects(u.install(), /90 minutes/);
  assert.equal(u.state.step, "idle"); assert.equal(u.state.latest, "2.0.0"); assert.ok(!u.mayInstall);
  try { Date.now = () => real() + 89 * 60000; assert.ok(!u.mayInstall); Date.now = () => real() + 91 * 60000; assert.ok(u.mayInstall); } finally { Date.now = real; }
  busy = false; await u.install(); assert.equal(started.length, 1);
});
test("updates are automatic unless someone switched that off", () => {
  assert.equal(automatic({}), true); assert.equal(automatic({ autoUpdate: true }), true); assert.equal(automatic({ autoUpdate: false }), false);
});
