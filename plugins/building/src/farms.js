// The automatic farms. Drawn like the other rooms (rooms.js): x across, z away from the door, y = 1 the floor.
// To add one: write a function(style, options) that returns a blueprint, and an entry in FARMS at the end.
//   grows: the items it gives. A base only gets it by itself when its bots have a use for one of them (wants.js).
const FL = 1, WATCHED = [6, 10];   // WATCHED: the canes of a row (z = 4 to 11) with an observer
module.exports = ({ shell, roof, num, chestPairX, Blueprint, SEED_BLOCK, N }) => {
  // The aisle in front of a farm: from the door to z = depth - 1, two high in the End and three elsewhere, with
  // the farm's own box behind it. inner: free blocks of the farm above its floor.
  function hall(style, w, d, depth, inner) {
    const low = style.low ? FL + 3 : FL + 4, top = FL + 1 + inner, bp = new Blueprint(w, top + 1, d);
    bp.fill(0, FL, 0, w - 1, low - 1, depth - 1, "air");
    style.blocks ? bp.fill(1, FL, 1, w - 2, FL, depth - 1, style.slab, { type: "bottom" }) : bp.fill(1, FL, 1, w - 2, FL, depth - 1, style.wall);
    bp.fill(0, FL, 0, w - 1, low - 1, 0, style.wall).fill(0, FL, 0, 0, low - 1, depth - 1, style.wall).fill(w - 1, FL, 0, w - 1, low - 1, depth - 1, style.wall);
    roof(bp, style, 0, low, 0, w - 1, depth - 1);
    bp.fill(0, FL, depth, w - 1, top - 1, d - 1, style.wall); roof(bp, style, 0, top, depth, w - 1, d - 1);
    bp.door = { x: Math.floor(w / 2), y: FL, z: 0 }; bp.top = top; bp.pad = (x, z) => bp.set(x, FL, z, style.wall); bp.on = (x, y, z, name, props) => { if (y === FL + 1) bp.pad(x, z); return bp.set(x, y, z, name, props); };
    return bp;
  }

  // A chest and the hoppers behind it, which are part of the floor: they go in with it, each against the one before.
  const early = (bp, l) => l.forEach((p, k) => { bp.late.set(bp.at(...p), 1); if (k) bp.follow(p, l[k - 1]); });

  // ---- Pumpkins and melons: 9 x 9 plots, stems and bare soil in turn like a chessboard, so each stem has up to
  // four places for its fruit. An observer over every stem fires the pistons around it. A hopper minecart runs
  // under the whole plot, picks up through the soil, and empties itself at the front. It only leaves when it is empty.
  const STATION = 4, FIRST = 7, LAST = 15, WAY = 2;
  function track(X) {   // from the station at the front through every column to the far corner of the last one
    // The rail after the slope is open above: a cart that comes down needs one level rail before it fits under the soil.
    const s = X + 9, l = [[s, FL + 2, STATION], [s, FL + 1, STATION + 1], [s, FL + 1, FIRST - 1]];
    for (let k = 0; k < 9; k++) for (let j = 0; j < 9; j++) l.push([s - k, FL + 1, k % 2 ? LAST - j : FIRST + j]);
    return l;
  }
  function shapeOf(l, i) {
    if (i === 1) return "ascending_north";
    const side = o => o && (o[0] > l[i][0] ? "east" : o[0] < l[i][0] ? "west" : o[2] > l[i][2] ? "south" : "north"), a = [side(l[i - 1]), side(l[i + 1])].filter(Boolean);
    if (a.every(k => /north|south/.test(k))) return "north_south"; if (a.every(k => /east|west/.test(k))) return "east_west";
    return `${a.find(k => /north|south/.test(k))}_${a.find(k => /east|west/.test(k))}`;
  }
  function fruit(style, kind, o) {
    const n = num(o.plots, 1, 3, 1), w = n * 10 + 1, bp = hall(style, w, LAST + 2, FIRST - 1, 5), S = FL + 2, mid = (FIRST + LAST) / 2;
    for (let u = 0; u < n; u++) {
      const X = u * 10, s = X + 9, put = (x, y, z, name, props, after) => { bp.set(x, y, z, name, props); if (after) bp.follow([x, y, z], after); };
      // The station: the cart stands on a rail over a hopper. While that hopper holds something the comparator keeps the rail off.
      for (let x = s - 2; x <= s; x++) for (let z = 3; z <= STATION; z++) bp.pad(x, z); bp.set(s - 2, FL, 1, style.glass);   // glass: nothing spawns on it, and from up there the rail of the station is in sight
      put(s, FL + 1, STATION, "hopper", { facing: "north" }); put(s, FL + 1, 3, "hopper", { facing: "north" }); chestPairX(bp, s - 1, FL + 1, 2, "north");
      early(bp, [[s - 1, FL + 1, 2], [s, FL + 1, 2], [s, FL + 1, 3], [s, FL + 1, STATION]]);
      put(s - 1, FL + 1, STATION, "comparator", { facing: "east", mode: "compare" }); put(s - 2, FL + 1, STATION, style.wall);
      put(s - 2, FL + 1, 3, "redstone_wall_torch", { facing: "north" }); put(s - 2, S, 3, style.wall); put(s - 1, FL + 1, 3, style.wall);
      put(s - 1, S, 3, "repeater", { facing: "west", delay: "1" }); put(s, S, 3, style.wall);
      for (const [x, y, z] of [[s - 1, S, 2], [s, S, 2], [s - 1, S, STATION], [s - 2, FL + 1, 2], [s - 2, S, 2], [s, S, STATION + 1], [s, S, FIRST - 1]]) bp.reserve(x, y, z);   // the lid, the way to see the rail, and room for the cart
      // The rails go down one after the other, so each one joins the right neighbour.
      const l = track(X); bp.set(s, S, FIRST - 1, "air"); bp.pad(s, STATION + 1);
      l.forEach(([x, y, z], i) => {
        const strong = !i || i === l.length - 1 || (i > 1 && z === mid); put(x, y, z, strong ? "powered_rail" : "rail", { shape: shapeOf(l, i) }, i ? l[i - 1] : [s, FL + 1, STATION]); bp.late.set(bp.at(x, y, z), 1);
        if (strong && i) bp.set(x, FL, z, "redstone_block");
      });
      bp.carts.push({ name: "hopper_minecart", x: s, y: S, z: STATION, box: { x1: X + 1, x2: s, y1: FL + 1, y2: S, z1: STATION, z2: LAST }, rails: l.map(p => p.slice()) });
      for (let a = 0; a < 9; a++) for (let j = 0; j < 9; j++) {
        const x = X + 1 + a, z = FIRST + j, under = [x, FL + 1, z], stem = (a + j) % 2 === 0, water = a === 4 && j === 4, lamp = (a === 2 || a === 6) && (j === 2 || j === 6), cell = bp.at(x, S + 1, z);
        // Soil goes in from the back to the front and then towards the way in, so that nobody ends up in a hole two deep.
        const last = j === 8 ? [l.at(-1)] : [[x, S, z + 1], ...(j ? [] : [a <= WAY && [x - 1, S, z], a >= WAY && [x + 1, S, z]].filter(p => p && p[0] > X && p[0] <= s))]; bp.follow([x, S, z], ...last);
        if (water) { put(x, S, z, style.slab, { type: "bottom", waterlogged: "true" }, under); put(x, S + 1, z, style.wall); bp.late.set(bp.at(x, S, z), 4).set(bp.at(x, S + 1, z), 6); }   // the water comes when there is soil all around
        else if (lamp) { put(x, S, z, "dirt", {}, under); put(x, S + 1, z, "lantern", { hanging: "false" }); }
        else if (stem) { put(x, S, z, "farmland", { moisture: "0" }, under); put(x, S + 1, z, ...SEED_BLOCK[kind]); bp.bright.set(cell, 9); }
        else { put(x, S, z, "dirt", {}, under); bp.set(x, S + 1, z, "air"); bp.reserve(x, S + 1, z); bp.bright.set(cell, 9); }
        const works = stem && !water && !lamp && (a % 4 || j % 4);   // eight stems at the rim do without an observer: those around them fire the same pistons
        put(x, S + 2, z, ...(works ? ["observer", { facing: "down", powered: "false" }] : stem ? [style.wall] : ["piston", { facing: "down", extended: "false" }]));
        put(x, S + 3, z, works ? "redstone_wire" : style.wall, {}, [x, S + 2, z]); bp.follow([x, S + 4, z], [x, S + 3, z]);
      }
      // The way in, closed when everything inside stands. Its lowest block is a step that stands from the start, and there
      // is no slab before it: everybody walks in and out without helper blocks, which would never all be gone otherwise.
      for (let y = S; y <= S + 2; y++) bp.late.set(bp.at(X + 1 + WAY, y, FIRST - 1), 8);
      if (style.blocks) bp.set(X + 1 + WAY, FL, FIRST - 2, style.glass);
      if (style.low) bp.late.set(bp.at(X + 1 + WAY, FL + 3, FIRST - 2), 8);   // room for the head on the step up to the soil
      bp.lateFill(X + 1, S + 2, FIRST, s, S + 3, LAST, 8); bp.sealed.push({ x1: X + 1, x2: s, y1: S, y2: S + 3, z1: FIRST, z2: LAST });   // from the soil up: tilled soil is a bit lower than a block
    }
    bp.lateFill(0, bp.top, FIRST - 1, w - 1, bp.top, LAST + 1, 8);
    bp.label = kind === "pumpkin" ? "Pumpkin farm" : "Melon farm";
    bp.notes = [`${n} plot${n > 1 ? "s" : ""} of 9 x 9 with 36 stems and 40 places for fruit each. Pistons harvest, a hopper minecart collects, and it all ends up in the chest at the front`, "The cart waits at the front while the chest is full."];
    return bp;
  }

  // ---- Cactus: 9 x 9 pools, 16 cactus over each. They grow against a fence and break, and the water takes the
  // pieces to a hopper in the middle of the pool. A line of hoppers in the floor goes to the chest at the front.
  function cactus(style, o) {
    const nx = num(o.across, 1, 4, 1), nz = num(o.deep, 1, 4, 1), first = 4, w = nx * 10 + 1, bp = hall(style, w, first + nz * 10, first - 1, 5), WATER = FL + 1;
    for (let u = 0; u < nx; u++) {
      const X = u * 10, c = X + 5;
      for (let k = 0; k < nz; k++) {
        const Z = first - 1 + k * 10; bp.fill(X + 1, WATER, Z + 1, X + 9, bp.top - 1, Z + 9, "air");
        for (let a = 1; a <= 9; a++) for (let j = 1; j <= 9; j++) {
          if (a !== 5 || j !== 5) bp.set(X + a, WATER, Z + j, "water", { flow: "true" });
          if (a % 2 || j % 2) continue;
          bp.set(X + a, WATER + 1, Z + j, style.wall).set(X + a, WATER + 2, Z + j, "sand").set(X + a, WATER + 3, Z + j, "cactus", { age: "0" }); bp.reserve(X + a, WATER + 4, Z + j);
        }
        // The way in and out while it is built. It closes before the water comes, which falls from the top corners:
        // those can be reached from the edge of the open roof.
        for (const y of [WATER, WATER + 1]) bp.late.set(bp.at(X + 3, y, Z), 8);
        for (const [a, da] of [[1, 1], [9, -1]]) for (const [j, dj] of [[1, 1], [9, -1]]) { for (let y = WATER + 1; y < bp.top; y++) for (const [q, r] of [[a, j], [a + da, j], [a, j + dj]]) bp.set(X + q, y, Z + r, "water", { flow: "true" }); bp.set(X + a, bp.top - 1, Z + j, "water", { level: "0" }); bp.late.set(bp.at(X + a, bp.top - 1, Z + j), 8); }
        const taps = [[1, 1], [1, 9], [9, 1], [9, 9]].map(([a, j]) => [X + a, bp.top - 1, Z + j]); for (let a = 1; a <= 9; a++) for (let j = 1; j <= 9; j++) bp.follow([X + a, bp.top, Z + j], ...taps);   // the roof comes after the water
        for (const a of [3, 7]) bp.fill(X + a, WATER + 4, Z + 1, X + a, WATER + 4, Z + 9, style.fence);   // one line of fence for two rows of cactus
        bp.sealed.push({ x1: X + 1, x2: X + 9, y1: FL, y2: bp.top - 1, z1: Z + 1, z2: Z + 9 });   // with the floor: in the hopper a bot stands a bit lower
      }
      const line = []; for (let z = first - 1; z <= first - 1 + (nz - 1) * 10 + 5; z++) { bp.set(c, FL, z, "hopper", { facing: "north" }); line.push([c, FL, z]); }
      chest(bp, c, first - 2); early(bp, [[c + 1, FL, first - 2], [c, FL, first - 2], ...line]);
    }
    bp.lateFill(0, bp.top, first - 1, w - 1, bp.top, bp.sz - 1, 8);
    bp.label = "Cactus farm"; bp.notes = [`${nx * nz * 16} cactus plants. It works by itself while somebody is close enough to keep the area loaded`, "Some pieces fall back onto a cactus and are lost. That is normal for this kind of farm."];
    return bp;
  }
  // A double chest in the floor of the aisle, with a hopper behind its left half.
  function chest(bp, x, z) { bp.set(x, FL, z, "chest", { facing: "north", type: "left" }).set(x + 1, FL, z, "chest", { facing: "north", type: "right" }); for (const a of [x, x + 1]) bp.reserve(a, FL + 1, z).reserve(a, FL + 2, z); }

  // ---- Sugar cane: two rows on either side of a stream. One cane in every four is watched: when it is three
  // high, all pistons of its row cut at once, since a line of redstone joins them.
  function cane(style, o) {
    const units = num(o.rows, 1, 3, 1), w = units * 7 + 2, FIRST = 4, LAST = 11, bp = shell(style, w, 8, 13), P = FL + 4;
    bp.fill(1, FL + 2, 3, w - 2, bp.top - 1, 3, style.glass); bp.lateFill(1, FL + 3, 3, w - 2, bp.top - 1, 3, 8);
    // In the End the front gets a low ceiling, and the window above it could be reached no more once that is in: the
    // window goes in from the top down, through the open ceiling, and the ceiling after it.
    if (style.low) {
      bp.fill(1, FL + 3, 1, w - 2, FL + 3, 2, style.glass).lateFill(1, FL + 3, 1, w - 2, FL + 3, 2, 8); bp.sealed.push({ x1: 1, x2: w - 2, y1: FL + 4, y2: bp.top - 1, z1: 1, z2: 2 });
      const window = []; for (let x = 1; x < w - 1; x++) for (let y = FL + 3; y < bp.top; y++) { window.push([x, y, 3]); if (y < bp.top - 1) bp.follow([x, y, 3], [x, y + 1, 3]); }
      for (let x = 1; x < w - 1; x++) for (const z of [1, 2]) bp.follow([x, FL + 3, z], ...window);
    }
    bp.sealed.push({ x1: 1, x2: w - 2, y1: FL + 1, y2: bp.top - 1, z1: 4, z2: 11 });
    bp.fill(1, FL + 1, 3, w - 2, FL + 1, 3, style.wall); for (let x = 1; x < w - 1; x++) bp.pad(x, 3);
    for (let u = 0; u < units; u++) {
      const c = 4 + u * 7;
      for (let z = FIRST + 1; z <= LAST; z++) bp.set(c, FL + 1, z, style.wall);
      bp.set(c, FL + 1, FIRST, "hopper", { facing: "north" }); for (let z = FIRST; z < LAST; z++) bp.set(c, FL + 2, z, "water", { flow: "true" }); bp.set(c, FL + 2, LAST, "water", { level: "0" });
      bp.set(c, FL + 1, 3, "chest", { facing: "north", type: "single" });
      for (const side of [-1, 1]) {
        const a = c + side * 3, b = c + side * 2, p = c + side, facing = side < 0 ? "east" : "west";
        for (let z = FIRST; z <= LAST; z++) {
          bp.set(p, FL + 1, z, style.wall).set(p, FL + 2, z, "dirt").set(p, FL + 3, z, "sugar_cane", { age: "0" }); bp.reserve(p, FL + 4, z).reserve(p, FL + 5, z); bp.bright.set(bp.at(p, FL + 3, z), 9);
          bp.set(b, FL + 3, z, style.wall).set(b, P, z, "piston", { facing, extended: "false" }); WATCHED.includes(z) ? bp.set(b, P + 1, z, "observer", { facing, powered: "false" }) : bp.set(b, P + 1, z, style.wall);
          bp.set(a, P, z, style.wall).set(a, P + 1, z, "redstone_wire");
          for (const x of [a, b]) for (let y = FL + 1; y < P; y++) if (bp.isAir(x, y, z)) bp.set(x, y, z, style.wall);   // closed in underneath, so nothing can stand in there
          bp.reserve(c, FL + 3, z);
        }
      }
    }
    // Its own light: with the low ceiling none gets in from the front. On a whole block, as a torch doesn't hold on to the side of a slab.
    if (style.low) for (let u = 0; u < units; u++) for (const side of [-1, 1]) for (const z of [FIRST + 1, LAST - 2]) { const c = 4 + u * 7; bp.set(c + side * 2, bp.top - 1, z, style.wall); bp.set(c + side, bp.top - 1, z, "wall_torch", { facing: side < 0 ? "east" : "west" }); }
    bp.label = "Sugar cane farm"; bp.notes = [`${units * 16} canes, cut by pistons into the chest at the front`]; return bp;
  }

  // Plans made before this file existed watch every cane of a row. Two a row are enough: the others become wall
  // blocks, and one that stands already may stay (bp.either).
  function lean(bp, wall) {
    let n = 0; for (const area of bp.areas || []) if (area.kind === "sugarcane") {
      const rows = new Map(), b = area.box;
      for (let y = b.y1; y <= b.y2; y++) for (let z = b.z1; z <= b.z2; z++) for (let x = b.x1; x <= b.x2; x++) {
        const g = bp.get(x, y, z); if (g?.name !== "observer") continue; const side = /east|west/.test(g.props.facing), k = `${y}:${side ? x : z}:${g.props.facing}`;
        if (!rows.has(k)) rows.set(k, []); rows.get(k).push([side ? z : x, bp.at(x, y, z)]);
      }
      for (const l of rows.values()) if (l.length > 2) { l.sort((p, q) => p[0] - q[0]); const keep = [l[Math.floor(l.length / 4)], l[Math.floor(l.length * 3 / 4)]]; for (const o of l) if (!keep.includes(o)) { bp.cells[o[1]] = bp.code(wall); (bp.either ||= new Map()).set(o[1], "observer"); n++; } }
    }
    return n;
  }

  const FARMS = {
    cactus: { label: "Cactus farm (automatic)", make: cactus, grows: ["cactus", "green_dye"], options: [N("across", "Pools of 9 x 9 side by side", 1, 1, 4), N("deep", "Pools behind each other", 1, 1, 4)] },
    pumpkin: { label: "Pumpkin farm (automatic)", make: (s, o) => fruit(s, "pumpkin", o), grows: ["pumpkin"], options: [N("plots", "Plots of 9 x 9", 1, 1, 3)] },
    melon: { label: "Melon farm (automatic)", make: (s, o) => fruit(s, "melon", o), grows: ["melon", "melon_slice"], options: [N("plots", "Plots of 9 x 9", 1, 1, 3)] },
    sugarcane: { label: "Sugar cane farm (automatic)", make: cane, options: [N("rows", "Double rows", 1, 1, 3)] }
  };
  return { FARMS, lean };
};
