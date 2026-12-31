const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const coreUpdate = require("../src/system/core-update");
const { spawnSync } = require("child_process");
const guard = require("../src/system/core-guard");

// Tiny zip writer for the tests (deflate, or stored when stored=true).
function makeZip(files, { stored = false, symlink } = {}) {
  const locals = [], centrals = []; let offset = 0;
  const crc = buf => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), comp = stored ? data : zlib.deflateRawSync(data), nameBuf = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(stored ? 0 : 8, 8);
    lh.writeUInt32LE(crc(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(stored ? 0 : 8, 10);
    ch.writeUInt32LE(crc(data), 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(((name === symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, comp); centrals.push(ch, nameBuf); offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "torik-core-"));
const pkg = (version, deps = {}) => JSON.stringify({ name: "torikbot-core", version, dependencies: deps });
const GUARD = fs.readFileSync(path.join(__dirname, "../src/system/core-guard.js"), "utf8");
const ENTRY = 'require("./system/core-guard").start(() => require("./app"), { trialTime: 300 });';
// Files of a core: the real guard and entry point, and a fake app.js.
const coreFiles = (version, appJs, prefix = "core/") => ({
  [`${prefix}package.json`]: pkg(version), [`${prefix}src/server.js`]: ENTRY,
  [`${prefix}src/system/core-guard.js`]: GUARD, [`${prefix}src/app.js`]: appJs });
// A fake project folder: root/core (the running core) and root/data.
function project(appJs = "", version = "1.0.0") {
  const root = tmp();
  for (const [rel, body] of Object.entries(coreFiles(version, appJs))) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); }
  fs.mkdirSync(path.join(root, "core/node_modules/keep"), { recursive: true });
  fs.writeFileSync(path.join(root, "core/src/old-only.js"), "// removed by updates");
  return { root, dataDir: path.join(root, "data") };
}
const opts = p => ({ root: p.root, dataDir: p.dataDir });
// Start the core the way Docker does; returns its exit code and output.
const run = p => { const r = spawnSync(process.execPath, [path.join(p.root, "core/src/server.js")], { encoding: "utf8", timeout: 20000, env: { ...process.env, TORIKBOT_DATA_DIR: p.dataDir } }); return { code: r.status, out: r.stdout + r.stderr }; };
// App that reports ready, then exits with `code` after `ms`.
const READY = (code, ms = 800) => `require("./system/core-guard").ready();setTimeout(()=>process.exit(${code}),${ms})`;

test("stages a core.zip with a core/ folder and reports version, build and packages", async () => {
  const p = project();
  const files = { ...coreFiles("2.0.0", "1"), "core/package.json": pkg("2.0.0", { "left-pad-not-installed": "1" }), "core/node_modules/x/i.js": "x" };
  const info = await coreUpdate.stageZip(makeZip(files), opts(p));
  assert.equal(info.version, "2.0.0"); assert.equal(info.previousVersion, "1.0.0");
  assert.match(info.build, /^[0-9a-f]{8}$/);
  assert.deepEqual(info.missingPackages, ["left-pad-not-installed"]); assert.equal(info.dependenciesChanged, true);
  const staged = coreUpdate.paths(p.root, p.dataDir).staged;
  assert.ok(fs.existsSync(path.join(staged, "src/server.js")));
  assert.ok(!fs.existsSync(path.join(staged, "node_modules")), "node_modules in a zip is ignored");
  assert.equal(coreUpdate.status(opts(p)).staged.version, "2.0.0");
  assert.equal(coreUpdate.discardStaged(opts(p)), true);
  assert.equal(coreUpdate.status(opts(p)).staged, null);
});

test("refuses plugin zips, cores without the update guard, broken JavaScript and unsafe paths", async () => {
  const p = project();
  await assert.rejects(coreUpdate.stageZip(makeZip({ "demo/index.js": "x", "demo/package.json": "{}" }), opts(p)), /isn't a TorikBot core zip/);
  await assert.rejects(coreUpdate.stageZip(makeZip({ "core/package.json": pkg("1"), "core/src/server.js": "" }), opts(p)), /older than dashboard core updates/);
  await assert.rejects(coreUpdate.stageZip(makeZip({ ...coreFiles("2", "", ""), "package.json": JSON.stringify({ name: "torikbot-demo" }) }), opts(p)), /not torikbot-core/);
  await assert.rejects(coreUpdate.stageZip(makeZip({ ...coreFiles("2", "ok()"), "core/src/bad.js": "function (" }), opts(p)), /has errors.*src\/bad\.js line 1: SyntaxError/);
  await assert.rejects(coreUpdate.stageZip(makeZip({ ...coreFiles("2", "", ""), "../evil.js": "x" }), opts(p)), /Unsafe path/);
  assert.equal(coreUpdate.status(opts(p)).staged, null, "nothing staged after a refusal");
  assert.deepEqual(fs.readdirSync(coreUpdate.paths(p.root, p.dataDir).dir).filter(n => n.startsWith(".incoming")), []);
});

test("install keeps node_modules, removes old files, and the build id matches", async () => {
  const p = project();
  const info = await coreUpdate.stageZip(makeZip(coreFiles("2.0.0", "1")), opts(p));
  guard.applyStaged(guard.paths(path.join(p.root, "core"), p.dataDir));
  assert.equal(coreUpdate.buildId(path.join(p.root, "core")), info.build);
  assert.ok(fs.existsSync(path.join(p.root, "core/node_modules/keep")));
  assert.ok(!fs.existsSync(path.join(p.root, "core/src/old-only.js")));
});

test("a good core is installed on start, kept after its trial, and the old one backed up", async () => {
  const p = project(READY(3), "1.0.0");
  await coreUpdate.stageZip(makeZip(coreFiles("2.0.0", READY(4))), opts(p));
  const r = run(p);
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /Installed core 2\.0\.0/); assert.match(r.out, /started fine/);
  const st = coreUpdate.status(opts(p));
  assert.equal(st.version, "2.0.0"); assert.equal(st.last.ok, true); assert.equal(st.last.previousVersion, "1.0.0");
  assert.equal(st.backups.length, 1); assert.equal(st.backups[0].version, "1.0.0");
  assert.equal(coreUpdate.takeUnseenResult(opts(p)).ok, true);
  assert.equal(coreUpdate.takeUnseenResult(opts(p)), null, "reported once");
  // Going back to the previous core.
  const back = coreUpdate.stageBackup(opts(p));
  assert.equal(back.version, "1.0.0");
  assert.equal(run(p).code, 3);
  assert.equal(coreUpdate.status(opts(p)).version, "1.0.0");
});

test("a core that throws while loading is replaced by the old one at once", async () => {
  const p = project(READY(7), "1.0.0");
  await coreUpdate.stageZip(makeZip(coreFiles("2.0.0", "require('./missing-module')")), opts(p));
  const r = run(p);
  assert.equal(r.code, 1);
  let st = coreUpdate.status(opts(p));
  assert.equal(st.version, "1.0.0");
  assert.equal(st.last.ok, false); assert.equal(st.last.rolledBack, true);
  assert.match(st.last.error, /failed to start: Error: Cannot find module '\.\/missing-module'/);
  assert.ok(fs.existsSync(path.join(p.root, "core/src/old-only.js")));
  assert.ok(fs.existsSync(path.join(p.root, "core/node_modules/keep")));
  assert.ok(!fs.existsSync(path.join(p.root, "core/.backup.json")));
  assert.equal(st.backups.length, 0, "the restored backup is the live core again");
  assert.equal(run(p).code, 7, "next start (Docker restarting it) runs the old core");
});

test("a core that keeps dying after it loads is rolled back after 3 starts", async () => {
  const p = project(READY(7), "1.0.0");
  await coreUpdate.stageZip(makeZip(coreFiles("2.0.0", "setTimeout(()=>{throw new Error('boom later')},50)")), opts(p));
  for (let i = 0; i < 3; i++) { const r = run(p); assert.equal(r.code, 1); assert.equal(coreUpdate.status(opts(p)).version, "2.0.0"); }
  const r = run(p);
  assert.equal(r.code, 1); assert.match(r.out, /Putting back the previous core/);
  const st = coreUpdate.status(opts(p));
  assert.equal(st.version, "1.0.0"); assert.equal(st.last.rolledBack, true);
  assert.match(st.last.error, /didn't stay up in 3 starts; last error: Error: boom later/);
  assert.equal(run(p).code, 7);
});

test("a core that is restarted before its trial ends still passes later", async () => {
  const p = project(READY(3), "1.0.0");
  await coreUpdate.stageZip(makeZip(coreFiles("2.0.0", READY(0, 100))), opts(p));
  assert.equal(run(p).code, 0);                       // exits before the 300 ms trial
  assert.equal(coreUpdate.status(opts(p)).version, "2.0.0");
  fs.writeFileSync(path.join(p.root, "core/src/app.js"), READY(5));
  assert.equal(run(p).code, 5);
  assert.equal(coreUpdate.status(opts(p)).last.ok, true);
});
// rc.163: the main program stood still while every file was checked.
test("the program goes on while an uploaded core is checked", async () => {
  const p = project(), files = coreFiles("2.0.0", "1"); for (let i = 0; i < 40; i++) files[`core/src/more${i}.js`] = "1";
  let worst = 0, last = Date.now(); const t = setInterval(() => { worst = Math.max(worst, Date.now() - last); last = Date.now(); }, 10);
  try { await coreUpdate.stageZip(makeZip(files), opts(p)); worst = Math.max(worst, Date.now() - last); } finally { clearInterval(t); }
  assert.ok(worst < 400, `stood still for ${worst} ms`);
});
