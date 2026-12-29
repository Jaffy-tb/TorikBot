const test = require("node:test"), assert = require("node:assert/strict"), crypto = require("node:crypto"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { Readable } = require("node:stream"), { EventEmitter } = require("node:events");
const LINUX = path.join(__dirname, "../../packaging/linux"), linux = require(path.join(LINUX, "window/linux")), { create, check } = require("../../packaging/windows/window/updates");
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tb-linux-")), skip = process.platform === "win32" && "Linux only";

const k = crypto.generateKeyPairSync("ed25519"), program = crypto.randomBytes(5000), edition = { app: "torikbot", name: "TorikBot", updateKeys: [k.publicKey.export({ type: "spki", format: "der" }).toString("base64")] };
const describe = change => { const body = Buffer.from(JSON.stringify({ app: "torikbot-linux", version: "2.0.0", file: "torikbot_2.0.0_amd64.deb", size: program.length, sha256: crypto.createHash("sha256").update(program).digest("hex"), notes: "", ...change })); return { update: body.toString("base64"), signature: crypto.sign(null, body, k.privateKey).toString("base64") }; };
function setup(described, code) {
  const started = [], installed = [], folder = path.join(temp(), "update");
  const run = (file, args) => { started.push([file, ...args]); const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => { c.emit("spawn"); setImmediate(() => c.emit("exit", code)); }); return c; };
  const saved = {}, u = create({ edition, version: "1.0.0", folder, saved, save: c => Object.assign(saved, c), run, system: linux.updates(edition), onInstalled: () => installed.push(1), source: { describe: async () => described, download: async () => Readable.from([program]) } });
  return { u, started, installed, folder };
}
test("Linux takes only a .deb made for it, and Windows never takes that one", async () => {
  const { u } = setup(describe({ app: "torikbot", file: "TorikBot-Setup-2.0.0.exe" })); assert.equal(await u.look(), null); assert.match(u.state.error, /another program/);
  const exe = setup(describe({ file: "TorikBot-Setup-2.0.0.exe" })); await exe.u.look(); assert.match(exe.u.state.error, /damaged/);
  assert.throws(() => check(describe(), { app: "torikbot", name: "TorikBot", keys: edition.updateKeys }), /another program/);
});
test("the system's package manager installs the checked file, then TorikBot starts again", async () => {
  const { u, started, installed, folder } = setup(describe(), 0); await u.look(); await u.install(); await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(started, [["pkexec", "/usr/bin/apt-get", "install", "-y", "-o", "DPkg::Lock::Timeout=60", path.join(folder, "torikbot_2.0.0_amd64.deb")]]); assert.equal(installed.length, 1);
  const no = setup(describe(), 126); await no.u.look(); await no.u.install(); await new Promise(r => setTimeout(r, 20)); assert.equal(no.installed.length, 0);   // password refused
});
test("each person gets a copy of the program; an update renews it and keeps plugins and data", { skip }, () => {
  const from = temp(), home = temp(), put = (base, f, text) => { fs.mkdirSync(path.dirname(path.join(base, f)), { recursive: true }); fs.writeFileSync(path.join(base, f), text); }, read = f => fs.readFileSync(path.join(home, f), "utf8");
  for (const [f, text] of [["app/.build", "1"], ["app/package.json", "{}"], ["app/core/a.js", "old"], ["app/core/gone.js", "x"], ["app/node_modules/m/i.js", "m"], ["app/plugin-library/index.json", "{}"], ["runtime/node", ""]]) put(from, f, text);
  assert.equal(linux.prepare(from, home), true); assert.equal(read("app/core/a.js"), "old"); assert.equal(read("app/node_modules/m/i.js"), "m");
  put(home, "app/plugins/mine/index.js", "p"); put(home, "data/storage.db", "d"); put(home, "app/core/a.js", "a core update");
  assert.equal(linux.prepare(from, home), false); assert.equal(read("app/core/a.js"), "a core update");
  put(from, "app/.build", "2"); put(from, "app/core/a.js", "new"); fs.rmSync(path.join(from, "app/core/gone.js"));
  assert.equal(linux.prepare(from, home), true); assert.equal(read("app/core/a.js"), "new"); assert.ok(!fs.existsSync(path.join(home, "app/core/gone.js")));
  assert.equal(read("app/plugins/mine/index.js"), "p"); assert.equal(read("data/storage.db"), "d"); assert.equal(read("app/node_modules/m/i.js"), "m");
});
test("a number that now belongs to another program doesn't count as a running TorikBot", { skip }, () => {
  const home = temp(), file = path.join(home, "running.json");
  assert.equal(linux.running(home), null);
  fs.writeFileSync(file, JSON.stringify({ pid: 1, port: 3000 })); assert.equal(linux.running(home), null);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid })); assert.equal(linux.running(home), null);
});
test("the scripts in the package are valid shell", { skip }, () => {
  for (const f of ["start.sh", "prerm"]) require("node:child_process").execFileSync("sh", ["-n", path.join(LINUX, "files", f)]);
});
