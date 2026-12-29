// Digging a way through rock, one step at a time. There is no path search: from where the bot
// stands there are at most twelve next places (four directions: level, one up, one down).
// Each step takes the one that is safe and brings it nearest, and remembers where it has
// been so it works its way around obstacles. That keeps the cost of a step tiny, however far
// away the ore is.
const { Vec3 } = require("vec3");
const { Interrupt, keyOf } = require("./util");
const { HEADINGS } = require("./terrain");

const STUCK_AFTER = 10;      // steps without getting any nearer
// tooHard: a block that needs a better tool than the bot has, to go round.
// mayDrop: whether shafts straight down are fine (they are quicker, but there is no walking back up).
function createBurrow({ bot, run, legs, digger, terrain, goals, log = () => {}, pileCost = () => 0, mayDrop = () => false, tooHard = () => false }) {
  const footing = () => { const p = bot.entity.position; return new Vec3(Math.floor(p.x), Math.floor(p.y + 0.2), Math.floor(p.z)); };

  // What moving from `from` to `to` takes, or null when it isn't possible or safe.
  // The reason goes to no(), for the log.
  function survey(from, to, no = () => {}) {
    if (legs.forbidden(to)) return no("lava, mobs or a protected area there"), null;
    const rise = to.y - from.y, cells = [to.offset(0, 1, 0), to];
    if (rise > 0) cells.unshift(from.offset(0, 2, 0));       // room to jump
    if (rise < 0) cells.unshift(to.offset(0, 2, 0));         // room to step off
    const floor = terrain.at(to.offset(0, -1, 0));
    if (!floor || !terrain.isSolid(floor)) return no("nothing to stand on"), null;
    const open = []; let effort = 0;
    for (const c of cells) {
      const b = terrain.at(c); if (!b || terrain.isWater(b) || terrain.isLava(b)) return no(b ? b.name : "not loaded"), null;
      if (terrain.isOpen(b)) { if (terrain.harmful(b)) return no(b.name), null; continue; }
      if (!terrain.safeToOpen(b)) return no(terrain.mayBreak(b) ? `water or lava behind ${b.name}` : `${b.name} can't be dug`), null;
      if (!legs.mayEdit(c)) return no("not allowed to dig"), null;
      if (tooHard(b)) return no(`no tool for ${b.name}`), null;
      const loose = terrain.isLoose(terrain.at(c.offset(0, 1, 0)));
      if (loose && c.x === from.x && c.z === from.z) return no("loose blocks overhead"), null;
      open.push(c); effort += loose ? 3 : 1;
    }
    return { to, open, effort };
  }

  // Straight down: only the block the bot stands on goes, onto solid ground right below it.
  function surveyDown(from) {
    const to = from.offset(0, -1, 0), b = terrain.at(to), floor = terrain.at(from.offset(0, -2, 0));
    if (!terrain.isSolid(b) || !terrain.isSolid(floor) || terrain.isLoose(floor) || legs.forbidden(to)) return null;
    return terrain.safeToOpen(b) && legs.mayEdit(to) && !tooHard(b) ? { to, open: [to], effort: 1, down: true } : null;
  }
  // The bot is wider than a gap it only half stands over, so it goes to the middle first.
  async function sink(from) {
    if (!(await legs.centre(from)) || !surveyDown(from) || !(await clear(from.offset(0, -1, 0)))) return false;
    for (let i = 0; i < 30 && !(footing().y < from.y && bot.entity.onGround); i++) await run.pause(50);
    return footing().y < from.y;
  }

  // Has everything above this gap come down? False when the gap was filled again. What still hangs
  // there after a while without moving won't come (some servers don't let blocks fall).
  async function settled(cell) {
    const open = () => terrain.isOpen(terrain.at(cell)), end = Date.now() + 2500;
    for (let quiet = 0, hung = 0; quiet < 4 && hung < 20 && Date.now() < end;) {
      await run.pause(60);
      if (!open()) return false;
      if (terrain.falling(cell)) quiet = hung = 0;
      else if (terrain.isLoose(terrain.at(cell.offset(0, 1, 0)))) { quiet = 0; hung++; }
      else quiet++;
    }
    return open();
  }
  async function clear(cell) {
    // Sand and gravel can keep falling into the gap.
    let loose = false;
    for (let i = 0; i < 12; i++) {
      const b = terrain.at(cell);
      if (!b) return false;
      loose ||= terrain.isLoose(terrain.at(cell.offset(0, 1, 0)));
      if (terrain.isOpen(b)) { if (!loose || await settled(cell)) return true; continue; }
      const r = await digger.breakAt(cell);
      if (r === "notool") throw Object.assign(new Error("no tool for the rock in the way"), { needsTool: b });
      if (r === "far" || (r === "failed" && i >= 3)) return false;
    }
    return false;
  }

  // Straight on, on the level, for as long as that brings it nearer: the bot walks on while it
  // digs the next place. It can't get ahead of the digging, because each place is checked before
  // it is opened, and the bot only walks as far as the last one that was. Returns "stopped" when
  // onStep says so, else whether it got anywhere.
  async function straightOn(from, to, aim, onStep, most) {
    const x = to.x - from.x, z = to.z - from.z; let last = from, steps = 0;
    const strides = legs.stride(from, [x, z]);
    try {
      for (let next = to; steps < most; next = last.offset(x, 0, z)) {
        const s = survey(last, next);
        if (steps && pileCost(next) > pileCost(last)) break;
        if (!s || (steps && aim.left(next) > aim.left(last) - 0.9)) break;
        let open = true;
        for (const c of s.open) if (!survey(last, next) || !(await clear(c))) { open = false; break; }
        if (!open || !survey(last, next)) break;
        last = next; steps++; strides.upTo(last);
        await strides.near(1.6);            // not too far ahead: the next blocks must stay within reach
        if (aim.done()) break;
        if (await onStep()) return "stopped";
      }
      if (steps) await strides.near(0.35);
    } finally { strides.stop(); }
    return steps > 0 && footing().distanceTo(from) >= 1;
  }

  // aim: { left(cell) -> how far that place still is, done() }. Digs until done.
  // onStep() runs after each step and may return true to stop early.
  // Returns "done", "stopped" or "blocked".
  async function go(aim, opts) {
    let ending = "interrupted";
    try { return ending = await steps(aim, opts); }
    catch (e) { ending = e.kind ? `${e.kind}${e.message && e.message !== e.kind ? ` (${e.message})` : ""}` : e.message; throw e; }
    finally { shaftEnds(ending); }
  }
  // One line in the log for each shaft: from which level to which, and why it ended there.
  let shaft = null;
  function shaftEnds(why) {
    if (shaft && shaft.from - shaft.to >= 3) log("info", `shaft from level ${shaft.from} down to ${shaft.to}, ended: ${why}`);
    shaft = null;
  }
  const whyNoFurther = from => {
    const names = [1, 2, 3, 4].map(d => terrain.at(from.offset(0, -d, 0))?.name || "not loaded");
    return names.some(n => /lava/.test(n)) ? "lava below" : !terrain.isSolid(terrain.at(from.offset(0, -2, 0))) ? `no solid ground below (${names[1]})` : "can't be opened safely";
  };
  async function steps(aim, { onStep = () => false, maxSteps = 400 } = {}) {
    const visits = new Map(); let best = Infinity, since = 0;
    for (let step = 0; step < maxSteps; step++) {
      run.check();
      if (aim.done()) return "done";
      for (let i = 0; i < 20 && bot.entity.onGround === false && !bot.entity.isInWater; i++) await run.pause(30);   // land first
      const from = footing();
      visits.set(keyOf(from), (visits.get(keyOf(from)) || 0) + 1);
      const here = aim.left(from);
      if (here < best - 0.01) { best = here; since = 0; } else if (++since > STUCK_AFTER) return "blocked";
      const options = [];
      for (const [x, z] of HEADINGS) for (const y of [0, -1, 1]) {
        const s = survey(from, from.offset(x, y, z)); if (!s) continue;
        s.score = aim.left(s.to) + s.effort * 0.15 + pileCost(s.to) + (visits.get(keyOf(s.to)) || 0) * 5;
        options.push(s);
      }
      const straight = mayDrop() && bot.entity.onGround ? surveyDown(from) : null;
      if (straight) { straight.score = aim.left(straight.to) + 0.15 + pileCost(straight.to); options.push(straight); }
      options.sort((a, b) => a.score - b.score);
      let moved = false;
      for (const o of options.slice(0, 3)) {
        if (o.down) {
          shaft ||= { from: from.y, to: from.y };
          moved = await sink(from); if (moved) { shaft.to = footing().y; break; }
          shaftEnds("the ground couldn't be broken or the bot didn't fall"); visits.set(keyOf(o.to), (visits.get(keyOf(o.to)) || 0) + 2); continue;
        }
        if (shaft) shaftEnds(straight ? "sideways from here" : whyNoFurther(from));
        if (o.to.y === from.y && bot.entity.onGround) {
          moved = await straightOn(from, o.to, aim, onStep, maxSteps - step);
          if (moved === "stopped") return "stopped";
          if (moved) break;
          visits.set(keyOf(o.to), (visits.get(keyOf(o.to)) || 0) + 2); continue;
        }
        let ready = true;
        for (const c of o.open) if (!(await clear(c))) { ready = false; break; }
        // Opening it may have shown lava or water behind: look once more before stepping in.
        if (ready && survey(from, o.to)) {
          try { await legs.walk(new goals.GoalBlock(o.to.x, o.to.y, o.to.z), { ms: 6000, think: 500 }); moved = true; }
          catch (e) { if (e instanceof Interrupt) throw e; }
        }
        if (moved) break;
        visits.set(keyOf(o.to), (visits.get(keyOf(o.to)) || 0) + 2);
      }
      if (!moved && !options.length) return "blocked";
      if (await onStep()) return "stopped";
    }
    return "blocked";
  }

  // Room to throw things into, where rock stands close on every side: a gap three blocks long
  // and two high, on the side that takes the least digging, but not the one it goes to next if there
  // is another. False when no side can be opened.
  async function niche(next = null) {
    const from = footing(), sides = [];
    for (const [x, z] of HEADINGS) {
      const shut = []; let fine = true;
      for (let d = 1; d <= 3 && fine; d++) for (const y of [1, 0]) {
        const c = from.offset(x * d, y, z * d), b = terrain.at(c);
        if (!b || terrain.isWater(b) || terrain.isLava(b)) { fine = false; break; }
        if (terrain.isOpen(b)) continue;
        if (!terrain.safeToOpen(b) || !legs.mayEdit(c)) { fine = false; break; }
        shut.push(c);
      }
      const dx = next ? next.x - from.x : 0, dz = next ? next.z - from.z : 0;
      if (fine) sides.push({ shut, worth: shut.length + ((dx * x + dz * z) / (Math.hypot(dx, dz) || 1) > 0.6 ? 7 : 0) });
    }
    const least = sides.sort((a, b) => a.worth - b.worth)[0]?.shut; if (!least) return false;
    // Opening one block can show what is behind the next, so look again each time.
    for (const c of least) { const b = terrain.at(c); if (!b || (!terrain.isOpen(b) && !terrain.safeToOpen(b)) || !(await clear(c))) return false; }
    return true;
  }

  // What stands around the bot, in block names, for the log.
  function surroundings() {
    const f = footing(), name = (x, y, z) => terrain.at(f.offset(x, y, z))?.name || "not loaded";
    const sides = [...new Set(HEADINGS.flatMap(([x, z]) => [1, 0, -1].map(y => name(x, y, z))))];
    const reasons = new Map(), no = why => reasons.set(why, (reasons.get(why) || 0) + 1); let ways = 0;
    for (const [x, z] of HEADINGS) for (const y of [0, -1, 1]) if (survey(f, f.offset(x, y, z), no)) ways++;
    const stops = [...reasons].map(([why, n]) => `${why} (${n})`).join(", ");
    return `in ${name(0, 0, 0)}, on ${name(0, -1, 0)} and ${name(0, -2, 0)}, beside ${sides.join(", ")}${bot.entity.onGround ? "" : ", not on the ground"}${legs.mayEdit(f.offset(0, -1, 0)) ? "" : ", in a place where it may not dig"}; ${ways} of 12 ways open${stops ? `, the others: ${stops}` : ""}`;
  }

  return {
    go, footing, niche, surroundings,
    toBlock: (p, done, opts) => go({ left: c => Math.abs(c.x - p.x) + Math.abs(c.z - p.z) + (c.y > p.y ? (c.y - p.y) * 1.05 : Math.max(0, p.y - c.y - 1) * 1.05), done }, opts),
    toLevel: (y, [hx, hz], opts) => {
      const s = footing();
      // Keep moving along the heading on the way, so the stairs don't fold back on themselves.
      return go({ left: c => Math.abs(c.y - y) * 3 - ((c.x - s.x) * hx + (c.z - s.z) * hz) * 0.2, done: () => footing().y === y }, opts);
    },
    along: ([hx, hz], blocks, opts) => {
      const s = footing();
      const ahead = c => (c.x - s.x) * hx + (c.z - s.z) * hz, aside = c => Math.abs((c.x - s.x) * hz) + Math.abs((c.z - s.z) * hx) + Math.abs(c.y - s.y);
      return go({ left: c => Math.max(0, blocks - ahead(c)) + aside(c) * 0.6, done: () => ahead(footing()) >= blocks }, { maxSteps: blocks * 4, ...opts });
    }
  };
}
module.exports = { createBurrow };
