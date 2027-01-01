const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http"), zlib = require("node:zlib"), crypto = require("node:crypto");
const assets = require("../src/storage/mojang-assets");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCioAAAAASUVORK5CYII=", "base64");
const sha1 = b => crypto.createHash("sha1").update(b).digest("hex");

function zip(files) {
  const parts = [], dir = []; let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(body), data = zlib.deflateRawSync(raw);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(l, n, data); dir.push(c, n); at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(dir.length / 2, 8); e.writeUInt16LE(dir.length / 2, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
const A = "assets/minecraft/", model = (parent, textures) => JSON.stringify({ parent, textures });
const jar = zip({
  [A + "textures/item/diamond.png"]: png, [A + "textures/block/oak_planks.png"]: png, [A + "textures/block/furnace_front.png"]: png, [A + "textures/block/furnace_side.png"]: png,
  [A + "textures/gui/title.png"]: png, "net/minecraft/Main.class": "x",
  [A + "items/diamond.json"]: JSON.stringify({ model: { type: "minecraft:model", model: "minecraft:item/diamond" } }), [A + "models/item/diamond.json"]: model("minecraft:item/generated", { layer0: "minecraft:item/diamond" }),
  [A + "items/oak_stairs.json"]: JSON.stringify({ model: { type: "minecraft:model", model: "minecraft:block/oak_stairs" } }), [A + "models/block/oak_stairs.json"]: model("minecraft:block/stairs", { bottom: "minecraft:block/oak_planks", side: "minecraft:block/oak_planks" }),
  [A + "items/furnace.json"]: JSON.stringify({ model: { type: "minecraft:model", model: "minecraft:block/furnace" } }), [A + "models/block/furnace.json"]: model("minecraft:block/orientable", { front: "#f", f: "minecraft:block/furnace_front", side: "minecraft:block/furnace_side" }),
});
async function mojang(t, { jarSha = sha1(jar) } = {}) {
  const hits = []; let base;
  const server = http.createServer((q, r) => { hits.push(q.url);
    const v = JSON.stringify({ downloads: { client: { url: `${base}/client.jar`, sha1: jarSha } } });
    if (q.url === "/manifest") return r.end(JSON.stringify({ latest: { release: "26.1" }, versions: [{ id: "26.1", url: `${base}/v.json`, sha1: sha1(v) }] }));
    if (q.url === "/v.json") return r.end(v);
    if (q.url === "/client.jar") return r.end(jar);
    r.statusCode = 404; r.end(); }).listen(0, "127.0.0.1");
  await new Promise(r => server.once("listening", r)); base = `http://127.0.0.1:${server.address().port}`;
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "pics-")); process.env.TORIKBOT_DATA_DIR = data;
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(data, { recursive: true, force: true }); delete process.env.TORIKBOT_DATA_DIR; });
  return { manifest: `${base}/manifest`, root: path.join(data, "minecraft-pictures"), hits };
}
test("downloads once, keeps only the pictures, and shows stairs and furnaces by their models", async t => {
  const m = await mojang(t); let ready = 0;
  assert.equal(assets.load(), null);
  const r = await assets.ensure({ ...m, onReady: () => ready++ });
  assert.deepEqual([r.version, r.pictures, ready], ["26.1", 4, 1]);
  const c = assets.load(), { createResolver } = require("../src/storage/item-icons");
  assert.equal(c.items.oak_stairs.texture, "block/oak_planks"); assert.equal(c.items.furnace.texture, "block/furnace_front"); assert.equal(c.items.diamond.texture, "item/diamond");
  const icons = createResolver({ load: assets.load });
  assert.match(icons.resolve("oak_stairs").file, /oak_planks\.png$/);
  assert.ok(!fs.existsSync(path.join(c.directory, "gui")));
  assert.equal(await assets.ensure(m), null); assert.equal(m.hits.length, 3, "nothing more is downloaded");
});
test("a file that doesn't match Mojang's checksum is refused and nothing is kept", async t => {
  const m = await mojang(t, { jarSha: "0".repeat(40) }), logs = [];
  await assets.ensure({ ...m, log: (l, s) => logs.push(l + " " + s) });
  assert.equal(assets.load(), null); assert.match(logs.at(-1), /^warn .*checksum/);
});
test("an item newer than the pictures fetches the current ones, at most once a day", async t => {
  const m = await mojang(t); let ready = 0;
  await assets.ensure(m);
  const cur = path.join(m.root, "current.json"), info = JSON.parse(fs.readFileSync(cur, "utf8"));
  assert.equal(await assets.newer({ ...m, now: 1e12 }), null); assert.equal(m.hits.length, 4, "already the current version: only the list is read");
  fs.writeFileSync(cur, JSON.stringify({ ...info, version: "25.4", folder: "25.4" }));
  fs.mkdirSync(path.join(m.root, "25.4"));
  assert.equal(await assets.newer({ ...m, now: 1e12 + 1000 }), null); assert.equal(m.hits.length, 4, "asked today already");
  assert.equal((await assets.newer({ ...m, now: 1e12 + 25 * 3600000, onReady: () => ready++ })).version, "26.1"); assert.equal(ready, 1);
  assert.ok(!fs.existsSync(path.join(m.root, "25.4"))); assert.equal(assets.load().version, "26.1");
});
