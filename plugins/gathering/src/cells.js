// Quick answers about single places in the world, for route planning, which asks for tens of
// thousands of them. Two things make them cheap: each block state is judged only once, ever,
// and what was worked out for a place is kept for the rest of the turn.
//
// A turn is one uninterrupted stretch of JavaScript (one slice of a route search). Packets are
// handled between turns, so the world can't change during one, and nothing is remembered past
// its end. That way no answer can be older than a block change.
const { Vec3 } = require("vec3");
const { WATER, LAVA, TREE, UNLOADED, judge } = require("./blockkinds");

const judged = new WeakMap();      // registry -> what each block state number is, shared by all bots
let turnCount = 0;

// Tells when a new turn has begun: number() stays the same within one turn.
function createTurn(onBegin = () => {}) {
  let current = 0;
  const over = () => { current = 0; };
  return () => {
    if (!current) { current = turnCount = turnCount % 4294967295 + 1; queueMicrotask(over); onBegin(); }
    return current;
  };
}

function createCells(bot) {
  const world = bot.world, reg = bot.registry, direct = typeof world?.getColumn === "function";
  if (!judged.has(reg)) judged.set(reg, []);
  const kinds = judged.get(reg), at = { x: 0, y: 0, z: 0 };
  let column = null, cx = 0, cz = 0, known = 0;
  const turn = createTurn();
  // What is at x, y, z (whole numbers): WATER, LAVA, TREE and UNLOADED bits.
  return function look(x, y, z) {
    if (!direct) { const b = bot.blockAt(new Vec3(x, y, z), false); return b ? judge(b) : UNLOADED; }
    const now = turn();
    if (known !== now || cx !== x >> 4 || cz !== z >> 4) { known = now; cx = x >> 4; cz = z >> 4; column = world.getColumn(cx, cz); }
    if (!column) return UNLOADED;
    at.x = x & 15; at.y = y; at.z = z & 15;
    const state = column.getBlockStateId(at), kind = kinds[state];
    if (kind !== undefined) return kind;
    const b = bot.blockAt(new Vec3(x, y, z), false);
    return b ? kinds[state] = judge(b) : UNLOADED;
  };
}

// A table for one number per place, valid for one turn. All bots share it: a place takes a fixed
// slot, and an entry only counts if both the place and the turn are the asker's.
function createTable() {
  const SLOTS = 32 * 32 * 16, xs = new Int32Array(SLOTS), ys = new Int32Array(SLOTS), zs = new Int32Array(SLOTS), turns = new Uint32Array(SLOTS), values = new Float64Array(SLOTS);
  return (compute, onBegin) => {
    const turn = createTurn(onBegin);
    return block => {
      const p = block.position, x = p.x, y = p.y, z = p.z, now = turn();
      if ((x | 0) !== x || (y | 0) !== y || (z | 0) !== z) return compute(block);
      const i = (x & 31) | (z & 31) << 5 | (y & 15) << 10;
      if (turns[i] === now && xs[i] === x && ys[i] === y && zs[i] === z) return values[i];
      const v = compute(block);
      xs[i] = x; ys[i] = y; zs[i] = z; turns[i] = now;
      return values[i] = v;
    };
  };
}
module.exports = { createCells, createTable, WATER, LAVA, TREE, UNLOADED };
