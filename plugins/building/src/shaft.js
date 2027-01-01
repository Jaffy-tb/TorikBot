// Builds the loading room over an Enderman grinder that stands already: from inside, from the bottom up. The bot hangs the ladder, climbs it,
// and puts the walls around itself. At the top it goes out onto the floor it lays, leaning over its edge, and closes the room over its head.
// Nobody has to go out there and no helper block is needed. The rest of the crew goes on with what else there is to do.
const { Vec3 } = require("vec3");
const FALL = 0.12, STEP = 4000, DRY = 40000;   // DRY: this long without a block done, and something else has to happen

// o: { bot, project, at(x, y, z), feet(), nextStep(i, from), dig(from, t), doStep(i, step), ticks, check, carried, itemOf(i), walk(goal), goals, now, log, busy(on): it is at work in there }
// room: one of project.loading. All places as the plan has them, moved to where the build stands.
function createShaft(o, room) {
  const { bot, project, at, ticks, check } = o, q = project.origin, now = o.now || Date.now, put = p => [p[0] + q.x, p[1] + q.y, p[2] + q.z], world = p => put([p.x, p.y, p.z]);
  const top = world(room.top), foot = world(room.foot), W = room.wall, front = [foot[0] - W[0], foot[1], foot[2] - W[1]], floor = put(room.frame([0, 0, 0]))[1];
  const cell = ([u, v]) => put(room.frame([u, v, 0])), me = () => bot.entity.position, off = (p, s = me()) => Math.hypot(s.x - p[0] - 0.5, s.z - p[2] - 0.5), over = p => off(p) < 0.75;
  const inShaft = () => off(top) < 0.72 && me().y > foot[1] + 0.05 && me().y < floor + 1.6, inRoom = () => Math.abs(me().y - floor) < 0.7 && !inShaft() && !!spot();
  const SPOTS = [[0, 0], [1, 0], [1, 1], [1, 2], [1, 3], [1, 4]], spot = () => SPOTS.find(s => Math.abs(me().x - cell(s)[0] - 0.5) < 0.82 && Math.abs(me().z - cell(s)[2] - 0.5) < 0.82 && off(cell(s)) === Math.min(...SPOTS.map(x => off(cell(x)))));
  const inside = () => !!bot.entity && (inShaft() || inRoom());
  const keys = l => { for (const k of ["forward", "back", "left", "right", "jump", "sneak", "sprint"]) if (bot.getControlState(k) !== l.includes(k)) bot.setControlState(k, l.includes(k)); };
  const hangs = y => at(top[0], y, top[2])?.name === "ladder", free = (x, y, z) => { const d = at(x, y, z); return !!d && (d.empty || d.name === "ladder"); };
  const turn = (dx, dz) => bot.look(Math.atan2(-dx, -dz), 0, true);

  // ---- Where it can be: a height on the ladder, the floor before it, or a spot in the room, leaning over its edge or not
  const canHang = y => { const h = Math.floor(y + 0.01); if (y > foot[1] + 0.3 && !hangs(h)) return false; if (y < foot[1]) return false; for (let k = h; k <= Math.floor(y + 1.79); k++) if (!free(top[0], k, top[2])) return false; for (let k = foot[1]; k < h; k++) if (!hangs(k)) return false; return true; };
  const stands = ([u, v]) => { const [x, y, z] = cell([u, v]), f = at(x, y - 1, z); return !!f && !f.empty && free(x, y, z) && free(x, y + 1, z); };
  const reached = ([u, v]) => { if (!canHang(floor - 1) || !hangs(floor) && !inRoom()) return false; for (const s of SPOTS) { if (!stands(s)) return false; if (s[0] === u && s[1] === v) return true; } return false; };
  function spotOf(f) {
    if (f.front) return { feet: [front[0] + 0.5, front[1], front[2] + 0.5], ok: true };
    if (f.shaft !== undefined) { const y = Math.max(f.shaft + q.y, foot[1]); return { feet: [top[0] + 0.5, y, top[2] + 0.5], ok: canHang(y), y }; }
    const c = cell(f.at), l = f.lean ? (([a, , c2]) => [a - cell([0, 0])[0], c2 - cell([0, 0])[2]])(cell(f.lean)) : [0, 0];
    return { feet: [c[0] + 0.5 + l[0] * 0.68, c[1], c[2] + 0.5 + l[1] * 0.68], ok: reached(f.at) && (!f.lean || !!at(c[0] + l[0], c[1], c[2] + l[1])?.empty), lean: f.lean && l };
  }

  // ---- Getting there, by hand: the ways are one block wide
  async function go(p, { near = 0.12, more = [], ms = 3000 } = {}) {
    const end = now() + ms; try { while (off(p) > near) { check(); if (now() > end) return false; await turn(p[0] + 0.5 - me().x, p[2] + 0.5 - me().z); keys(["forward", ...more]); await ticks(1); } return true; } finally { keys(more.includes("sneak") ? ["sneak"] : []); }
  }
  async function hang(y) {   // on the ladder, with the feet at this height
    if (me().y < y - FALL) {
      await turn(W[0], W[1]); let best = me().y, since = now(); keys(["forward", "jump"]);
      try { while (me().y < y - 0.02 && now() - since < 700) { check(); await ticks(1); if (me().y > best + 0.02) { best = me().y; since = now(); } } } finally { keys(["sneak"]); }
    } else if (me().y > y + FALL) { const end = now() + 60000; keys([]); try { while (me().y > y + FALL && now() < end) { check(); await ticks(1); if (bot.entity.onGround && me().y < foot[1] + 0.1) break; } } finally { keys(["sneak"]); } }
    else keys(["sneak"]);
    await ticks(2); return Math.abs(me().y - y) < 0.45;
  }
  async function enter() {
    if (inside()) return true; keys([]);
    if (off(front) > 0.6 || Math.abs(me().y - front[1]) > 0.6) await o.walk(new o.goals.GoalBlock(...front));
    return off(front) < 1.2;
  }
  async function toShaft() {
    if (off(top) < 0.3 && me().y > foot[1] - 0.5) return true;
    if (inRoom()) { if (!await along([0, 0])) return false; o.busy(true); const r = await go(top, { near: 0.25 }); keys(["sneak"]); return r; }
    return await enter() && await go(foot, { near: 0.2 });
  }
  async function along(s) {   // from where it is in the room, spot by spot
    const here = spot(); if (!here) return false; let a = SPOTS.indexOf(here); const b = SPOTS.findIndex(x => x[0] === s[0] && x[1] === s[1]);
    for (let n = 0; n < 8; n++) { if (!await go(cell(SPOTS[a]), { near: 0.14, more: ["sneak"] })) return false; if (a === b) return true; a += Math.sign(b - a); }
    return false;
  }
  async function toRoom(s) {
    if (!inRoom()) {
      if (!await toShaft()) return false; if (me().y < floor) { await hang(floor + 0.08); if (me().y < floor) return false; }
      if (!await go(cell([0, 0]), { near: 0.3, more: ["sneak"] })) return false;
    }
    return along(s);
  }
  async function lean(d) {
    const from = me().clone(), out = () => (me().x - from.x) * d[0] + (me().z - from.z) * d[1]; await turn(d[0], d[1]); keys(["sneak", "forward"]); let last = out(), still = 0;
    try { for (let n = 0; n < 60 && out() < 0.7 && still < 6; n++) { check(); await ticks(1); still = out() > last + 0.002 ? 0 : still + 1; last = out(); } } finally { keys(["sneak"]); } await ticks(2);
  }
  async function to(f, s) {
    if (f.front) { if (inside()) await down(); return await enter() && go(front, { near: 0.25 }); }
    if (f.shaft !== undefined) return await toShaft() && hang(s.y);
    if (!await toRoom(f.at)) return false; if (s.lean) await lean(s.lean); return true;
  }
  async function down() {
    if (!inside()) return true; o.busy(true);
    try {
      if (inRoom() && !await toShaft()) return false; const end = now() + 60000; keys([]); while (me().y > foot[1] + 0.08 && now() < end) { check(); await ticks(2); }
      return await go(front, { near: 0.3 });
    } finally { o.busy(false); }
  }

  // ---- What comes next
  // A helper block counts as right where nothing belongs, until the end. In here it is in the way.
  const stray = c => project.want(c.i).name === "air" && at(...c.w)?.empty === false && project.isTemp(...c.w), step = (c, from) => stray(c) ? o.dig(from, c.w) : o.nextStep(c.i, from);
  const left = () => room.cells.map(c => ({ ...c, w: put(c.p), i: project.bp.at(...c.p) })).filter(c => { const d = at(...c.w); return project.want(c.i) && d && (project.look(c.i, d, at) !== 1 || stray(c)); });
  function choose(list, bad) {
    // Whatever stands in the way of the ladder goes first, or the bot can't get up to where it sees the walls beside it from.
    const way = list.filter(c => { const d = at(...c.w); return project.want(c.i).name === "ladder" && !d.empty && d.name !== "ladder"; }), seq = [];
    for (const c of list) { while (way.length && way[0].w[1] <= c.w[1]) seq.push(way.shift()); if (!seq.includes(c)) seq.push(c); }
    for (const blind of [false, true]) for (const c of seq) {
      const all = [...c.from, ...(blind ? SPOTS.map(s => ({ at: s })) : [])]; let best = null;
      for (const f of all) {
        const key = `${c.i}:${JSON.stringify(f)}`; if ((bad.get(key) || 0) > now()) continue; const s = spotOf(f); if (!s.ok) continue; const n = step(c, s.feet); if (!n) continue;
        if (n.do === "need") return { need: n.item || n.tool }; if (n.do === "blocked") { bad.set(key, now() + 60000); continue; } if (n.do === "put" && n.plan.tier > 1 && !blind) continue;
        best = { c, f, s, key, blind }; break;
      }
      if (best) return best; if (!blind && c.w[1] < floor) break;   // in the shaft nothing goes on over a gap
    }
    return null;
  }

  // -> { done } | { need: item } | { stuck: true }. Interrupted (Combat, stopped) it throws, and goes on from where it is next time.
  async function run(show) {
    const bad = new Map(); let since = now(), n0 = Infinity; o.busy(true);
    try {
      while (true) {
        check(); const l = left(); if (!l.length) { await down(); return { done: true }; }
        if (l.length < n0) { n0 = l.length; since = now(); show(l.length); } else if (now() - since > DRY) { await down(); return { stuck: true, left: l.length, at: l[0].p }; }
        const x = choose(l, bad); if (!x) { if (bad.size) { bad.clear(); await ticks(10); continue; } await down(); return { stuck: true, left: l.length, at: l[0].p }; }
        if (x.need) { await down(); return { need: x.need, left: l.length }; }
        let ok = await to(x.f, x.s); if (ok) { const s = step(x.c, o.feet()); ok = !!s && !/need|blocked/.test(s.do) && (s.do === "done" || (x.blind || !(s.plan?.tier > 1)) && await o.doStep(x.c.i, s) === true); if (inShaft() || x.s.lean) keys(["sneak"]); }
        if (!ok) { o.log("debug", `loading room: ${project.want(x.c.i).name} at ${x.c.p} from ${JSON.stringify(x.f)}, feet at ${o.feet().map((v, k) => (v - [q.x, q.y, q.z][k]).toFixed(2))}, didn't work`); bad.set(x.key, now() + 4000); await ticks(4); }
      }
    } finally { o.busy(false); if (bot.entity && !inRoom()) keys([]); }
  }
  return { run, down, inside, left };
}
module.exports = { createShaft };
