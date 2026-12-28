"use strict";
// rc.107 tests: chunk columns whose light differs from block to block, built the same way in the
// test and in the test server's own process, so both know what every block's light should be.
const { Vec3 } = require("vec3");

const MIN_Y = -64, HEIGHT = 384;
const SECTIONS = HEIGHT / 16 + 2;   // light sections: one below the world, 24, one above
const COLUMNS = [];
for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) COLUMNS.push([cx, cz]);
// The two light updates for column (1, 1): sky section A gets new light twice (the second wins),
// sky section B is sent as empty (all dark), block section C gets light it didn't have.
const UPDATED = [1, 1], A = 10, B = 12, C = 8;

const sectionOf = y => Math.floor((y - MIN_Y) / 16) + 1;
const yOf = (s, dy) => MIN_Y + (s - 1) * 16 + dy;
// Whether a column's light section holds data when the column is first sent.
const lit = (cx, cz, s, kind) => ((cx * 7 + cz * 13 + s * 5 + (kind === "sky" ? 3 : 0)) % 3 + 3) % 3 !== 0;
// A block's light, from its world position.
const value = (wx, y, wz, kind, salt = 0) => (((wx * 3 + y * 7 + wz * 11 + (kind === "sky" ? 5 : 0) + salt * 9) % 16) + 16) % 16;

function emptyColumn(registry) {
  const Chunk = require("prismarine-chunk")(registry);
  return new Chunk({ minY: MIN_Y, worldHeight: HEIGHT });
}

function fillSection(chunk, cx, cz, s, kind, salt) {
  const set = kind === "sky" ? "setSkyLight" : "setBlockLight", p = new Vec3(0, 0, 0);
  for (let dy = 0; dy < 16; dy++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    p.x = x; p.y = yOf(s, dy); p.z = z;
    chunk[set](p, value(cx * 16 + x, p.y, cz * 16 + z, kind, salt));
  }
}

// The column as the server sends it first: a stone floor at y 63 and its light.
function build(registry, cx, cz) {
  const chunk = emptyColumn(registry), stone = registry.blocksByName.stone.defaultState;
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) chunk.setBlockStateId(new Vec3(x, 63, z), stone);
  for (let s = 0; s < SECTIONS; s++) for (const kind of ["sky", "block"]) if (lit(cx, cz, s, kind)) fillSection(chunk, cx, cz, s, kind, 0);
  return chunk;
}

const maskOf = (...sections) => [[0, sections.reduce((m, s) => (m | (1 << s)) >>> 0, 0)]];
const none = () => [[0, 0]];

// The update_light packets for the updated column, in the order they are sent.
function updates(registry) {
  const [cx, cz] = UPDATED;
  const one = (kind, s, salt) => { const c = emptyColumn(registry); fillSection(c, cx, cz, s, kind, salt); const d = c.dumpLight(); return kind === "sky" ? d.skyLight[0] : d.blockLight[0]; };
  return [
    { chunkX: cx, chunkZ: cz, skyLightMask: maskOf(A), blockLightMask: maskOf(C), emptySkyLightMask: maskOf(B), emptyBlockLightMask: none(), skyLight: [one("sky", A, 1)], blockLight: [one("block", C, 1)] },
    { chunkX: cx, chunkZ: cz, skyLightMask: maskOf(A), blockLightMask: none(), emptySkyLightMask: none(), emptyBlockLightMask: none(), skyLight: [one("sky", A, 2)], blockLight: [] }
  ];
}

// What a block's light should read once everything was sent.
function expected(cx, cz, x, y, z, kind) {
  const s = sectionOf(y), wx = cx * 16 + x, wz = cz * 16 + z;
  if (cx === UPDATED[0] && cz === UPDATED[1]) {
    if (kind === "sky" && s === A) return value(wx, y, wz, kind, 2);
    if (kind === "sky" && s === B) return 0;
    if (kind === "block" && s === C) return value(wx, y, wz, kind, 1);
  }
  return lit(cx, cz, s, kind) ? value(wx, y, wz, kind, 0) : 0;
}

module.exports = { MIN_Y, HEIGHT, SECTIONS, COLUMNS, UPDATED, A, B, C, sectionOf, yOf, lit, value, build, updates, expected, maskOf };
