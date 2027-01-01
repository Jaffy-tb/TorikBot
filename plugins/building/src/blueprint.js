// A blueprint: a box of blocks. Cell 0 = "any" (nothing is built or checked there), cell 1 = "air"
// (must end up open). The rest are palette entries { name, props }.
const { stateKey, CW, itemFor, SKIP, strictProps } = require("./blocks");
const MAX_CELLS = 6000000;

class Blueprint {
  constructor(sx, sy, sz) {
    if (![sx, sy, sz].every(n => Number.isInteger(n) && n > 0) || sx * sy * sz > MAX_CELLS) throw Object.assign(new Error(`A build can hold at most ${MAX_CELLS.toLocaleString("en-US")} cells (this one is ${sx} x ${sy} x ${sz})`), { status: 400 });
    this.sx = sx; this.sy = sy; this.sz = sz;
    this.cells = new Uint16Array(sx * sy * sz);
    this.palette = [null, { name: "air", props: {} }]; this.index = new Map([["air", 1]]);
    this.reserved = new Set();    // cells that must stay free: no torch, no slab
    this.bright = new Map();      // cell -> light it needs (crops)
    this.late = new Map();        // cell -> 8: closes off a part, built after what is inside it; 9: the way in, built last of all
    this.sealed = [];             // boxes nobody can get into once their late cells are built
    this.dark = [];               // boxes where mobs are meant to appear (a mob tower)
    this.areas = [];              // { name, kind, box, notes }
    this.openings = [];           // cells of a wall the bots built earlier, which a room added later needs open
    this.things = [];             // { name, x, y, z }: what a file has besides blocks. Bots leave it to the user
    this.after = new Map();       // cell -> the cells that have to stand first
    this.carts = [];              // { name, x, y, z, box, rails }: minecarts the bots put on a rail once everything else stands
    this.layers = false;          // built layer by layer, everything in one before the next
    this.floors = 0;              // a base on several floors: how many. middle: the cell in its storage room that goes where the user wants the base. frame: see planner.js, never turned
    this.group = null;            // Uint8Array: which part of the base a cell belongs to
  }
  at(x, y, z) { return x + this.sx * (z + this.sz * y); }
  inside(x, y, z) { return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz; }
  xyz(i) { const y = Math.floor(i / (this.sx * this.sz)), r = i - y * this.sx * this.sz; return { x: r % this.sx, y, z: Math.floor(r / this.sx) }; }
  code(name, props = {}) {
    if (name === "any") return 0;
    if (name === "air" || name === "cave_air" || name === "void_air") return 1;
    const k = stateKey(name, props); let c = this.index.get(k);
    if (c === undefined) { if (this.palette.length > 65000) throw new Error("too many different blocks"); c = this.palette.length; this.palette.push({ name, props: { ...props } }); this.index.set(k, c); }
    return c;
  }
  set(x, y, z, name, props) { if (!this.inside(x, y, z)) throw new Error(`outside the blueprint: ${x} ${y} ${z}`); this.cells[this.at(x, y, z)] = this.code(name, props); return this; }
  get(x, y, z) { return this.inside(x, y, z) ? this.palette[this.cells[this.at(x, y, z)]] : null; }
  isAny(x, y, z) { return !this.inside(x, y, z) || this.cells[this.at(x, y, z)] === 0; }
  isAir(x, y, z) { return this.inside(x, y, z) && this.cells[this.at(x, y, z)] === 1; }
  fill(x1, y1, z1, x2, y2, z2, name, props) { const c = this.code(name, props); for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) { if (!this.inside(x, y, z)) throw new Error(`outside the blueprint: ${x} ${y} ${z}`); this.cells[this.at(x, y, z)] = c; } return this; }
  lateFill(x1, y1, z1, x2, y2, z2, when) { for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) this.late.set(this.at(x, y, z), when); return this; }
  follow(p, ...first) { const i = this.at(...p); this.after.set(i, [...(this.after.get(i) || []), ...first.map(q => this.at(...q))]); return this; }
  reserve(x, y, z) { this.reserved.add(this.at(x, y, z)); return this; }

  // Copy of this blueprint into another at an offset. onlyAny: leave what is there already.
  into(bp, ox, oy, oz, { onlyAny = false, group = null } = {}) {
    const map = this.palette.map(p => p ? bp.code(p.name, p.props) : 0);
    for (let y = 0; y < this.sy; y++) for (let z = 0; z < this.sz; z++) for (let x = 0; x < this.sx; x++) {
      const c = this.cells[this.at(x, y, z)]; if (!c) continue;
      const j = bp.at(x + ox, y + oy, z + oz); if (!bp.inside(x + ox, y + oy, z + oz)) throw new Error("a part of the base sticks out of its box");
      if (onlyAny && bp.cells[j]) continue;
      bp.cells[j] = map[c]; if (group !== null && bp.group) bp.group[j] = group;
    }
    const move = i => { const p = this.xyz(i); return bp.at(p.x + ox, p.y + oy, p.z + oz); };
    for (const i of this.reserved) bp.reserved.add(move(i));
    for (const [i, v] of this.bright) bp.bright.set(move(i), v);
    for (const [i, v] of this.late) bp.late.set(move(i), v);
    for (const [i, j] of this.after) bp.after.set(move(i), j.map(move));
    for (const c of this.carts) bp.carts.push({ ...c, x: c.x + ox, y: c.y + oy, z: c.z + oz, box: { x1: c.box.x1 + ox, x2: c.box.x2 + ox, y1: c.box.y1 + oy, y2: c.box.y2 + oy, z1: c.box.z1 + oz, z2: c.box.z2 + oz }, rails: c.rails.map(([x, y, z]) => [x + ox, y + oy, z + oz]) });
    const shift = b => ({ x1: b.x1 + ox, x2: b.x2 + ox, y1: b.y1 + oy, y2: b.y2 + oy, z1: b.z1 + oz, z2: b.z2 + oz });
    for (const d of this.dark) bp.dark.push(shift(d));
    for (const d of this.sealed) bp.sealed.push(shift(d));
    for (const a of this.areas) bp.areas.push({ ...a, box: shift(a.box), ...(a.chests ? { chests: a.chests.map(c => ({ ...c, x: c.x + ox, y: c.y + oy, z: c.z + oz })) } : {}), ...spots(a, p => ({ ...p, x: p.x + ox, y: p.y + oy, z: p.z + oz })) });
    for (const p of this.openings) bp.openings.push([p[0] + ox, p[1] + oy, p[2] + oz]);
    return bp;
  }

  // Turned clockwise (seen from above) by a number of quarter turns.
  rotated(turns) {
    turns = ((turns % 4) + 4) % 4; if (!turns) return this;
    const out = new Blueprint(this.sz, this.sy, this.sx);
    const spot = (x, z) => [this.sz - 1 - z, x];
    const map = this.palette.map(p => p ? out.code(p.name, turnProps(p.props)) : 0);
    if (this.group) out.group = new Uint8Array(out.cells.length);
    const move = i => { const p = this.xyz(i), [x, z] = spot(p.x, p.z); return out.at(x, p.y, z); };
    for (let i = 0; i < this.cells.length; i++) if (this.cells[i]) { const j = move(i); out.cells[j] = map[this.cells[i]]; if (this.group) out.group[j] = this.group[i]; }
    for (const i of this.reserved) out.reserved.add(move(i));
    for (const [i, v] of this.bright) out.bright.set(move(i), v);
    for (const [i, v] of this.late) out.late.set(move(i), v);
    for (const [i, j] of this.after) out.after.set(move(i), j.map(move));
    const box = b => { const [x1, z1] = spot(b.x1, b.z1), [x2, z2] = spot(b.x2, b.z2); return { x1: Math.min(x1, x2), x2: Math.max(x1, x2), y1: b.y1, y2: b.y2, z1: Math.min(z1, z2), z2: Math.max(z1, z2) }; };
    const turned = c => { const [x, z] = spot(c.x, c.z); return { ...c, x, z }; };
    out.dark = this.dark.map(box); out.sealed = this.sealed.map(box); if (this.entrance) { const [x, z] = spot(this.entrance.x, this.entrance.z); out.entrance = { x, y: this.entrance.y, z }; } if (this.doors) out.doors = this.doors.map(d => { const [x, z] = spot(d.x, d.z); return { x, y: d.y, z }; }); out.areas = this.areas.map(a => ({ ...a, box: box(a.box), ...(a.chests ? { chests: a.chests.map(turned) } : {}), ...spots(a, turned) })); Object.assign(out, spots(this, turned)); if (this.middle) out.middle = turned(this.middle); out.openings = this.openings.map(([x, y, z]) => { const [a, c] = spot(x, z); return [a, y, c]; }); if (this.chests) out.chests = this.chests.map(turned);
    out.carts = this.carts.map(c => { const [x, z] = spot(c.x, c.z); return { ...c, x, z, box: box(c.box), rails: c.rails.map(([a, y, b]) => { const [e, g] = spot(a, b); return [e, y, g]; }) }; });
    out.things = this.things.map(t => { const [x, z] = spot(t.x, t.z); return { ...t, x, z }; }); out.layers = this.layers;
    if (this.door) { const [x, z] = spot(this.door.x, this.door.z); out.door = { x, y: this.door.y, z }; }
    for (const k of ["notes", "label", "groups", "report", "way", "top", "floors", "frame"]) if (this[k]) out[k] = this[k];
    return out.rotated(turns - 1);
  }

  // Cells that hold a block, and what they take to build: { item: count }.
  *blocks() { for (let i = 0; i < this.cells.length; i++) if (this.cells[i] > 1) yield [i, this.palette[this.cells[i]]]; }
  materials(registry) {
    const n = new Array(this.palette.length).fill(0); for (const c of this.cells) n[c]++;
    const out = {};
    for (let c = 2; c < n.length; c++) if (n[c]) for (const [item, k] of itemsOf(this.palette[c], registry)) out[item] = (out[item] || 0) + k * n[c];
    for (const c of this.carts) out[c.name] = (out[c.name] || 0) + 1;
    return out;
  }
  count() { let n = 0; for (const c of this.cells) if (c > 1) n++; return n; }
}

// Places a room tells others about: feed (where to throw food, and to where), send (a breeder's cart: its rail, its button
// and so on). move: what happens to each point. -> { feed, send }, as far as there are any
const spots = (a, move) => { const out = {}; for (const k of ["feed", "send"]) if (a[k]) out[k] = points(a[k], move); return out; };
const points = (o, move) => { const p = Number.isFinite(o.x) ? move(o) : { ...o }; for (const [k, v] of Object.entries(o)) if (v && typeof v === "object") p[k] = points(v, move); return p; };
// The items one block takes: [[item, count]]. Second halves (doors, beds, tall plants) take none.
function itemsOf({ name, props }, registry) {
  if (SKIP.test(name) || isSecondHalf(name, props)) return [];
  if (name === "water" && (props.flow || (props.level && props.level !== "0"))) return [];
  const item = itemFor(name, registry); if (!item) return [];
  let n = 1;
  if (/_slab$/.test(name) && props.type === "double") n = 2;
  if (/candle$/.test(name) && props.candles) n = Number(props.candles);
  if (name === "sea_pickle" && props.pickles) n = Number(props.pickles);
  if (name === "turtle_egg" && props.eggs) n = Number(props.eggs);
  if (name === "snow" && props.layers) n = Number(props.layers);
  if (props.flower_amount) n = Number(props.flower_amount);
  if (props.segment_amount) n = Number(props.segment_amount);
  const out = [[item, n]];
  if (/^potted_/.test(name)) { const p = name.slice(7).replace(/_bush$/, "").replace(/^azalea$|^flowering_azalea$/, x => x); if (registry.itemsByName[p]) out.push([p, 1]); }
  if (props.waterlogged === "true") out.push(["water_bucket", 1]);
  return out;
}
const isSecondHalf = (name, props) => (props.half === "upper") || (/_bed$/.test(name) && props.part === "head");

function turnProps(props) {
  const out = {}, side = {};
  for (const [k, v] of Object.entries(props)) {
    if ((k === "facing" || k === "horizontal_facing") && CW[v]) out[k] = CW[v];
    else if (k === "axis") out[k] = v === "x" ? "z" : v === "z" ? "x" : v;
    else if (k === "rotation") out[k] = String((Number(v) + 4) % 16);
    else if (CW[k]) side[CW[k]] = v;
    else if (k === "orientation") out[k] = v.split("_").map(d => CW[d] || d).join("_");
    else if (k === "shape" && /north|south|east|west/.test(v)) out[k] = turnRail(v);
    else out[k] = v;
  }
  return Object.assign(out, side);
}
function turnRail(v) {
  if (/^ascending_/.test(v)) return `ascending_${CW[v.slice(10)]}`;
  const p = v.split("_").map(d => CW[d]), has = d => p.includes(d);
  if (has("north") && has("south")) return "north_south";
  if (has("east") && has("west")) return "east_west";
  return `${has("north") ? "north" : "south"}_${has("east") ? "east" : "west"}`;
}

// Is the block in the world (d, from blocks.facts) what the blueprint wants?
function matches(d, want) {
  if (!want) return true;
  if (want.name === "air") return d.air || d.fluid && d.props.level !== "0";
  if (want.name === "water") return want.props.flow ? d.empty && !(d.name === "lava") : d.name === "water" && d.props.level === "0";
  if (d.name !== want.name) {
    // Things that turn into each other by themselves.
    if (/(pumpkin|melon)_stem$/.test(want.name)) return d.name.replace("attached_", "") === want.name.replace("attached_", "");
    if (/anvil$/.test(want.name)) return /anvil$/.test(d.name);
    if (want.name === "grass_block" || want.name === "dirt") return d.name === "grass_block" || d.name === "dirt";
    if (want.name === "bamboo_sapling") return d.name === "bamboo";
    if (/cauldron$/.test(want.name)) return /cauldron$/.test(d.name);
    if (/copper/.test(want.name)) return bare(d.name) === bare(want.name);
    return false;
  }
  if (want.props.waterlogged === "true" && d.props.waterlogged !== "true") return false;
  if (slope(want) && d.props.shape !== want.props.shape) return false;
  for (const k of strictProps(want.name)) if (want.props[k] !== undefined && d.props[k] !== undefined && String(d.props[k]) !== String(want.props[k])) return false;
  return true;
}
const bare = n => n.replace(/^waxed_/, "").replace(/^(exposed|weathered|oxidized)_/, "");
// A rail that goes up: the side it goes up to, or null.
const slope = w => /rail$/.test(w?.name) && /^ascending_/.test(w.props.shape || "") ? w.props.shape.slice(10) : null;
module.exports = { Blueprint, spots, slope, itemsOf, matches, isSecondHalf, turnProps, MAX_CELLS };
