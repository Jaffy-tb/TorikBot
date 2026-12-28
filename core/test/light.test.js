"use strict";
// rc.107: chunk light read from packets as bytes (light-buffers.js) and a column's light unpacked
// when first used (lazy-light.js). The values a bot reads must stay exactly what they were.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fork } = require("node:child_process");
const { Vec3 } = require("vec3");
const mcData = require("minecraft-data");
const world = require("./support/light-world");

const VERSIONS = ["1.21.4", "26.1"];
// The game data's protocols as they were before anything here changed them.
const pristine = Object.fromEntries(VERSIONS.map(v => [v, structuredClone(mcData(v).protocol)]));

const switches = require("../src/utils/core-switches");
const lightBuffers = require("../src/bot/light-buffers");
const lazyLight = require("../src/bot/lazy-light");

const BUFFER_SECTIONS = ["array", { countType: "varint", type: ["buffer", { countType: "varint" }] }];
const U8_SECTIONS = ["array", { countType: "varint", type: ["array", { countType: "varint", type: "u8" }] }];

function compile(protocol) {
  const { ProtoDefCompiler } = require("protodef").Compiler;
  const compiler = new ProtoDefCompiler();
  compiler.addTypes(require("minecraft-protocol/src/datatypes/compiler-minecraft"));
  compiler.addProtocol(protocol, ["play", "toClient"]);
  require("prismarine-nbt").addTypesToCompiler("big", compiler);
  return compiler.compileProtoDefSync();
}

function columnClasses(version) {
  const registry = require("prismarine-registry")(version);
  const Block = require("prismarine-block")(registry);
  const file = require.resolve("prismarine-chunk/src/pc/1.18/ChunkColumn", { paths: [path.dirname(require.resolve("mineflayer"))] });
  const factory = require(file), original = factory.original || factory;
  const Eager = original(Block, registry), Lazy = original(Block, registry);
  assert.equal(lazyLight.patchColumn(Lazy), true);
  return { registry, Eager, Lazy };
}

function rng(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; }
const bytes = r => Buffer.from(Array.from({ length: 2048 }, () => Math.floor(r() * 256)));

// A random light update for a 384-high column: some sections with data, some sent as empty.
function randomUpdate(r) {
  const side = () => {
    let light = 0, empty = 0; const data = [];
    for (let s = 0; s < world.SECTIONS; s++) {
      const p = r();
      if (p < 0.3) { light = (light | (1 << s)) >>> 0; data.push(r() < 0.5 ? bytes(r) : Array.from(bytes(r))); }
      else if (p < 0.4) empty = (empty | (1 << s)) >>> 0;
    }
    return { data, light: [[0, light]], empty: [[0, empty]] };
  };
  const sky = side(), block = side();
  return [sky.data, block.data, sky.light, block.light, sky.empty, block.empty];
}

const randomPos = r => new Vec3(Math.floor(r() * 16), world.MIN_Y - 16 + Math.floor(r() * (world.HEIGHT + 32)), Math.floor(r() * 16));

function sameLight(a, b, label) {
  assert.deepEqual(JSON.parse(a.toJson()), JSON.parse(b.toJson()), label + ": whole column state");
  assert.deepEqual(a.dumpLight(), b.dumpLight(), label + ": dumped light");
  const p = new Vec3(0, 0, 0);
  for (let y = world.MIN_Y - 16; y < world.MIN_Y + world.HEIGHT + 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    p.x = x; p.y = y; p.z = z;
    if (a.getSkyLight(p) !== b.getSkyLight(p) || a.getBlockLight(p) !== b.getBlockLight(p)) assert.fail(`${label}: light differs at ${x} ${y} ${z}`);
  }
}

test("rc.107: the light lists of both light packets become byte buffers, once", () => {
  for (const v of VERSIONS) {
    const types = structuredClone(pristine[v].play.toClient.types);
    assert.equal(lightBuffers.patchTypes(types), 4, v);
    for (const name of ["packet_map_chunk", "packet_update_light"]) for (const f of types[name][1].filter(f => /Light$/.test(f.name))) assert.deepEqual(f.type, BUFFER_SECTIONS, `${v} ${name} ${f.name}`);
    assert.equal(lightBuffers.patchTypes(types), 0, v + " again");
    const before = pristine[v].play.toClient.types;
    for (const name of ["packet_map_chunk", "packet_update_light"]) for (const f of before[name][1].filter(f => /Light$/.test(f.name))) assert.deepEqual(f.type, U8_SECTIONS, `${v} ${name} ${f.name} as the game data has it`);
  }
  assert.equal(lightBuffers.patchTypes(null), 0);
  assert.equal(lightBuffers.patchTypes({ packet_map_chunk: ["container", [{ name: "skyLight", type: "varint" }]] }), 0);
});

test("rc.107: the same bytes on the wire, read either way (map_chunk and update_light)", () => {
  for (const v of VERSIONS) {
    const P = compile(structuredClone(pristine[v]));
    const patched = structuredClone(pristine[v]);
    assert.equal(lightBuffers.patchTypes(patched.play.toClient.types), 4);
    const Q = compile(patched);
    const registry = require("prismarine-registry")(v);
    const chunk = world.build(registry, 1, -1);
    const light = chunk.dumpLight();
    assert.ok(light.skyLight.length > 5 && light.blockLight.length > 5);
    const packets = [
      { name: "map_chunk", params: { x: 1, z: -1, heightmaps: registry.version[">="]("1.21.5") ? [] : { type: "compound", name: "", value: {} }, chunkData: chunk.dump(), blockEntities: [], ...light } },
      ...world.updates(registry).map(params => ({ name: "update_light", params }))
    ];
    for (const packet of packets) {
      const wire = P.createPacketBuffer("packet", packet);
      const stock = P.parsePacketBuffer("packet", wire).data.params, read = Q.parsePacketBuffer("packet", wire).data.params;
      for (const key of ["skyLight", "blockLight"]) {
        assert.equal(read[key].length, packet.params[key].length, `${v} ${packet.name} ${key} count`);
        read[key].forEach((b, i) => {
          assert.ok(Buffer.isBuffer(b), `${v} ${packet.name} ${key}[${i}] is a buffer`);
          assert.ok(b.equals(Buffer.from(packet.params[key][i])), `${v} ${packet.name} ${key}[${i}] bytes`);
          assert.deepEqual(Array.from(b), stock[key][i], `${v} ${packet.name} ${key}[${i}] as the stock reader reads it`);
        });
      }
      const rest = p => Object.fromEntries(Object.entries(p).filter(([k]) => k !== "skyLight" && k !== "blockLight"));
      assert.deepEqual(rest(read), rest(stock), `${v} ${packet.name}: every other field`);
      assert.ok(Q.createPacketBuffer("packet", { name: packet.name, params: read }).equals(wire), `${v} ${packet.name}: written back, the same bytes`);
    }
  }
});

test("rc.107: lazy light reads exactly what eager light reads, through random updates, reads and writes", () => {
  for (const v of VERSIONS) {
    const { Eager, Lazy } = columnClasses(v);
    for (let seed = 1; seed <= 12; seed++) {
      const r = rng(seed * 7919 + v.length), eager = new Eager({ minY: world.MIN_Y, worldHeight: world.HEIGHT }), lazy = new Lazy({ minY: world.MIN_Y, worldHeight: world.HEIGHT });
      const steps = 10 + Math.floor(r() * 20);
      for (let i = 0; i < steps; i++) {
        const p = r();
        if (p < 0.55) { const u = randomUpdate(r); eager.loadParsedLight(...u); lazy.loadParsedLight(...u); }
        else if (p < 0.65) { const pos = randomPos(r), l = Math.floor(r() * 16); eager.setSkyLight(pos, l); lazy.setSkyLight(pos, l); }
        else if (p < 0.75) { const pos = randomPos(r), l = Math.floor(r() * 16); eager.setBlockLight(pos, l); lazy.setBlockLight(pos, l); }
        else if (p < 0.92) { const pos = randomPos(r); assert.equal(lazy.getSkyLight(pos), eager.getSkyLight(pos), `${v} seed ${seed} step ${i} sky`); assert.equal(lazy.getBlockLight(pos), eager.getBlockLight(pos), `${v} seed ${seed} step ${i} block`); }
        else { const pos = randomPos(r); pos.y = Math.max(world.MIN_Y, Math.min(world.MIN_Y + world.HEIGHT - 1, pos.y)); const a = lazy.getBlock(pos), b = eager.getBlock(pos); assert.equal(a.light, b.light); assert.equal(a.skyLight, b.skyLight); assert.equal(a.stateId, b.stateId); }
        assert.ok(!lazy.torikLightLater || lazy.torikLightLater.length <= lazyLight.MAX_KEPT, "never more than MAX_KEPT updates kept");
      }
      sameLight(lazy, eager, `${v} seed ${seed}`);
    }
  }
});

test("rc.107: nothing is unpacked until the light is used, and the kept bytes don't hang on the packet", () => {
  const { Eager, Lazy } = columnClasses("26.1");
  const r = rng(42), updates = [randomUpdate(r), randomUpdate(r), randomUpdate(r)];
  // As the packet reader delivers them: views into one big packet buffer.
  const asViews = u => {
    const all = [...u[0], ...u[1]].map(x => Buffer.from(x)), big = Buffer.concat(all);
    let at = 0; const view = () => { const b = big.subarray(at, at + 2048); at += 2048; return b; };
    return { big, u: [u[0].map(view), u[1].map(view), u[2], u[3], u[4], u[5]] };
  };
  const eager = new Eager({ minY: world.MIN_Y, worldHeight: world.HEIGHT }), lazy = new Lazy({ minY: world.MIN_Y, worldHeight: world.HEIGHT });
  const before = { ...lazyLight.stats };
  for (const u of updates) {
    eager.loadParsedLight(...u);
    const { big, u: views } = asViews(u);
    lazy.loadParsedLight(...views);
    big.fill(0xab);   // the packet's buffer is reused or changed: the kept light must not change
  }
  assert.equal(lazy.torikLightLater.length, 3);
  assert.ok(lazy.skyLightSections.every(s => s === null) && lazy.blockLightSections.every(s => s === null), "no section unpacked yet");
  assert.equal(lazyLight.stats.kept - before.kept, 3);
  assert.equal(lazyLight.stats.unpacked, before.unpacked);
  const p = new Vec3(3, 70, 9);
  assert.equal(lazy.getSkyLight(p), eager.getSkyLight(p));
  assert.ok(lazy.torikLightLater === null, "unpacked on the first read");   // (no big objects in assertion messages)
  assert.equal(lazyLight.stats.unpacked - before.unpacked, 1);
  assert.equal(lazyLight.stats.replayed - before.replayed, 3);
  sameLight(lazy, eager, "views");
});

test("rc.107: a column keeps at most MAX_KEPT updates; the next replays them first", () => {
  const { Eager, Lazy } = columnClasses("1.21.4");
  const r = rng(7), eager = new Eager({ minY: world.MIN_Y, worldHeight: world.HEIGHT }), lazy = new Lazy({ minY: world.MIN_Y, worldHeight: world.HEIGHT });
  const capped = lazyLight.stats.capped;
  for (let i = 0; i < lazyLight.MAX_KEPT * 2 + 1; i++) { const u = randomUpdate(r); eager.loadParsedLight(...u); lazy.loadParsedLight(...u); }
  assert.equal(lazyLight.stats.capped - capped, 2);
  assert.equal(lazy.torikLightLater.length, 1);
  sameLight(lazy, eager, "capped");
});

test("rc.107: switched off, light is unpacked at once (kept updates first); odd sizes and missing masks too, failing as before", () => {
  const { Eager, Lazy } = columnClasses("26.1");
  const r = rng(99), eager = new Eager({ minY: world.MIN_Y, worldHeight: world.HEIGHT }), lazy = new Lazy({ minY: world.MIN_Y, worldHeight: world.HEIGHT });
  const u1 = randomUpdate(r), u2 = randomUpdate(r);
  eager.loadParsedLight(...u1); lazy.loadParsedLight(...u1);
  assert.equal(lazy.torikLightLater.length, 1);
  switches.on.lazyLight = false;
  try {
    eager.loadParsedLight(...u2); lazy.loadParsedLight(...u2);
    assert.ok(lazy.torikLightLater === null, "switched off: nothing kept");
    assert.ok(lazy.skyLightSections.some(s => s !== null) || lazy.blockLightSections.some(s => s !== null));
  } finally { switches.on.lazyLight = true; }
  sameLight(lazy, eager, "switched off");
  // A section that isn't 2048 bytes: applied at once, and it fails at once, exactly as it always did.
  const bad = [[Buffer.alloc(2047)], [], [[0, 1 << 5]], [[0, 0]], [[0, 0]], [[0, 0]]];
  const atOnce = lazyLight.stats.atOnce;
  const e1 = (() => { try { new Eager({}).loadParsedLight(...bad); return null; } catch (e) { return e.constructor.name; } })();
  const e2 = (() => { try { new Lazy({}).loadParsedLight(...bad); return null; } catch (e) { return e.constructor.name; } })();
  assert.equal(e2, e1);
  assert.ok(e1, "the stock code fails on a short section");
  assert.equal(lazyLight.stats.atOnce - atOnce, 1);
  // A missing mask: applied at once as well.
  const col = new Lazy({});
  try { col.loadParsedLight([bytes(r)], [], undefined, [[0, 0]], [[0, 0]], [[0, 0]]); } catch {}
  assert.ok(col.torikLightLater === undefined, "a missing mask: nothing kept");
});

test("rc.107: a real bot reads every block's light right, sent as lists by a stock server", { timeout: 120000 }, async t => {
  const mineflayer = require("mineflayer");
  assert.equal(lightBuffers.install(), true);
  assert.equal(lightBuffers.install(), false, "only once");
  assert.equal(lazyLight.install(), true);
  assert.equal(lazyLight.install(), false, "only once");
  for (const version of VERSIONS) {
    await t.test(version, async () => {
      const child = fork(path.join(__dirname, "support", "light-server.js"), [version], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
      let bot = null;
      try {
        const msg = await new Promise((res, rej) => { child.once("message", res); child.once("exit", c => rej(new Error("server exited " + c))); setTimeout(() => rej(new Error("server didn't start")), 30000); });
        assert.ok(msg.port, "server port: " + JSON.stringify(msg));
        bot = mineflayer.createBot({ host: "127.0.0.1", port: msg.port, username: "lighttest", version, auth: "offline", hideErrors: true });
        const seen = { chunks: 0, buffers: 0, updates: 0 };
        bot._client.on("map_chunk", p => { seen.chunks++; if (p.skyLight.length && p.skyLight.every(Buffer.isBuffer)) seen.buffers++; });
        bot._client.on("update_light", () => { seen.updates++; });
        await new Promise((res, rej) => { bot.once("spawn", res); bot.once("error", rej); bot.once("kicked", k => rej(new Error("kicked " + k))); bot.once("end", e => rej(new Error("ended " + e))); setTimeout(() => rej(new Error("no spawn")), 30000); });
        const start = Date.now();
        while (seen.updates < 2 && Date.now() - start < 10000) await new Promise(r => setTimeout(r, 20));
        await new Promise(r => setTimeout(r, 50));
        assert.equal(seen.chunks, 9); assert.equal(seen.buffers, 9, "light came in as buffers"); assert.equal(seen.updates, 2);
        assert.ok(lightBuffers.stats.versions.includes(version), "the protocol for " + version + " reads light as bytes");
        const [ux, uz] = world.UPDATED, far = bot.world.getColumn(ux, uz);
        assert.equal(far.torikLightLater.length, 3, "the updated column keeps the chunk's light and both updates, none unpacked");
        assert.ok(far.skyLightSections.every(s => s === null));
        const p = new Vec3(0, 0, 0);
        for (const [cx, cz] of world.COLUMNS) {
          const col = bot.world.getColumn(cx, cz);
          assert.ok(col, `column ${cx} ${cz} loaded`);
          for (let y = world.MIN_Y - 16; y < world.MIN_Y + world.HEIGHT + 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
            p.x = x; p.y = y; p.z = z;
            const sky = col.getSkyLight(p), block = col.getBlockLight(p);
            if (sky !== world.expected(cx, cz, x, y, z, "sky") || block !== world.expected(cx, cz, x, y, z, "block")) assert.fail(`${version} column ${cx} ${cz}: light at ${x} ${y} ${z} is ${sky}/${block}, expected ${world.expected(cx, cz, x, y, z, "sky")}/${world.expected(cx, cz, x, y, z, "block")}`);
          }
        }
        assert.ok(far.torikLightLater === null, "the updated column was unpacked when read");
        // Whole blocks carry it too (Gathering's tree check reads skyLight from bot.blockAt).
        for (const [x, y, z] of [[ux * 16 + 3, world.yOf(world.A, 5), uz * 16 + 4], [ux * 16 + 9, world.yOf(world.B, 2), uz * 16 + 1], [ux * 16, world.yOf(world.C, 15), uz * 16 + 15], [5, 64, 5], [-7, 120, -9]]) {
          const b = bot.blockAt(new Vec3(x, y, z));
          const cx = Math.floor(x / 16), cz = Math.floor(z / 16), lx = ((x % 16) + 16) % 16, lz = ((z % 16) + 16) % 16;
          assert.equal(b.skyLight, world.expected(cx, cz, lx, y, lz, "sky"), `skyLight of the block at ${x} ${y} ${z}`);
          assert.equal(b.light, world.expected(cx, cz, lx, y, lz, "block"), `light of the block at ${x} ${y} ${z}`);
        }
      } finally {
        try { bot && bot.end(); } catch {}
        try { child.send("stop"); } catch {}
        await new Promise(r => setTimeout(r, 100));
        try { child.kill(); } catch {}
      }
    });
  }
});

test("rc.107: session.js installs both before any bot is made", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "bot", "session.js"), "utf8");
  const a = src.indexOf('require("./light-buffers").install();'), b = src.indexOf('require("./lazy-light").install();'), c = src.indexOf("mineflayer.createBot(");
  assert.ok(a > 0 && b > 0, "both installed");
  assert.ok(c < 0 || (a < c && b < c), "before createBot");
  assert.ok(src.indexOf('require("./fluid-memo").install();') < b, "after the fluid memo, so both wrappers stack");
});
