const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { installZip } = require("../src/plugins/install");
const { readZip } = require("../src/plugins/zip");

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
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "torik-plugins-"));
const plugin = (dir, version = "1.0.0", extra = {}) => ({
  [`${dir}index.js`]: "module.exports={name:'demo',apiVersion:1,init(){}}",
  [`${dir}package.json`]: JSON.stringify({ name: "torikbot-demo", version, ...extra }),
  [`${dir}public/ui.js`]: "// ui"
});

test("installs a plugin folder zip and replaces an older copy", () => {
  const dir = tmp();
  let r = installZip(makeZip(plugin("demo/")), dir);
  assert.equal(r.name, "demo"); assert.equal(r.replaced, false);
  assert.ok(fs.existsSync(path.join(dir, "demo/public/ui.js")));
  fs.mkdirSync(path.join(dir, "demo/node_modules/x"), { recursive: true });
  fs.writeFileSync(path.join(dir, "demo/stale.js"), "old");
  r = installZip(makeZip(plugin("demo/", "1.1.0"), { stored: true }), dir);
  assert.equal(r.replaced, true); assert.equal(r.previousVersion, "1.0.0"); assert.equal(r.version, "1.1.0");
  assert.ok(!fs.existsSync(path.join(dir, "demo/stale.js")), "old files are removed");
  assert.ok(fs.existsSync(path.join(dir, "demo/node_modules/x")), "installed packages are kept");
  assert.deepEqual(fs.readdirSync(dir), ["demo"], "no leftover temp folders");
});

test("files at the top of the zip use the package name", () => {
  const dir = tmp();
  assert.equal(installZip(makeZip(plugin("")), dir).name, "demo");
});

test("refuses unsafe or wrong zips and leaves the old plugin alone", () => {
  const dir = tmp();
  installZip(makeZip(plugin("demo/")), dir);
  assert.throws(() => installZip(makeZip({ ...plugin("demo/"), "demo/../../evil.js": "x" }), dir), /Unsafe path/);
  assert.throws(() => installZip(makeZip({ ...plugin("demo/"), "demo/link": "/etc/passwd" }, { symlink: "demo/link" }), dir), /Links are not allowed/);
  assert.throws(() => installZip(makeZip({ "demo/readme.txt": "hi" }), dir), /not a TorikBot plugin/);
  assert.throws(() => installZip(makeZip(plugin("core/")), dir), /can't be used/);
  assert.throws(() => installZip(Buffer.from("not a zip"), dir), /not a zip/);
  assert.deepEqual(fs.readdirSync(dir), ["demo"]);
  assert.ok(fs.existsSync(path.join(dir, "demo/index.js")));
});

test("reports packages the plugin needs that are not installed", () => {
  const dir = tmp();
  const r = installZip(makeZip(plugin("demo/", "1.0.0", { dependencies: { express: "^4", "no-such-package-xyz": "1" } })), dir, { requireFrom: __dirname });
  assert.deepEqual(r.missingPackages, ["no-such-package-xyz"]);
});

test("zip reader handles deflated and stored entries", () => {
  for (const stored of [false, true]) {
    const e = readZip(makeZip({ "a/b.txt": "hello" }, { stored }));
    assert.equal(e[0].data().toString(), "hello");
  }
});

test("dashboard password: login, cookie and lockout", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const db = { prepare: s => d.prepare(s) };
  const express = require("express");
  const auth = require("../src/web/auth").create({ password: "hunter2", db, log: () => {} });
  const app = express(); app.use(express.json()); app.use(auth.middleware); auth.routes(app, __filename);
  app.get("/api/secret", (req, res) => res.json({ ok: true })); app.get("/", (req, res) => res.send("home"));
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(base + "/api/secret")).status, 401);
    const page = await fetch(base + "/", { redirect: "manual" });
    assert.equal(page.status, 302); assert.match(page.headers.get("location"), /^\/login/);
    const bad = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "nope" }) });
    assert.equal(bad.status, 401);
    const good = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "hunter2" }) });
    const cookie = good.headers.get("set-cookie").split(";")[0];
    assert.equal((await fetch(base + "/api/secret", { headers: { cookie } })).status, 200);
    assert.equal((await fetch(base + "/api/secret", { headers: { cookie: cookie.slice(0, -2) + "xx" } })).status, 401);
    // A second instance with another password rejects the old cookie.
    const other = require("../src/web/auth").create({ password: "changed", db, log: () => {} });
    assert.equal(other.authed({ headers: { cookie } }), false);
    for (let i = 0; i < 10; i++) await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: "{\"password\":\"x\"}" });
    assert.equal((await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "hunter2" }) })).status, 429);
  } finally { server.close(); }
});
