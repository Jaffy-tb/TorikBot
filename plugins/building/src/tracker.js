// What every bot of a build works on, what it did before and why it stopped, for the page. It only takes notes:
// nothing here looks at the world, and every note costs a few comparisons.
// A task is one piece of work: a part of a room, a group of helper blocks, a trip. The runner says so with begin()
// and end(). While it hasn't, the task is worked out from its status (say) and the cells it works on (cell).
// key: the same for the same piece of work. Never shown, so it may hold a place; texts never do.
const { PHASE } = require("./project");
const WHY = ["done", "others", "stopped", "missing", "called", "noway", "died", "danger", "hungry", "gear", "bag", "error", "left"];
const FINE = new Set(["done", "others", "stopped"]);   // anything else is work left lying there
const SHORT = 5000, LONG_WAIT = 60000, BACK = 30 * 60000, SLOT = 10 * 60000, KEEP = 40;
const OUT = new Set(["fetch", "gather", "food", "gear", "deliver", "shop"]);   // work away from the build: going there and back is part of it
const WORK = { [PHASE.clear]: "digging out the space for", [PHASE.parts]: "placing furniture and machines in", [PHASE.fittings]: "placing lights and small parts in", [PHASE.fluid]: "putting water into", [PHASE.soil]: "making farmland in", [PHASE.plant]: "planting in", [PHASE.close]: "closing off", [PHASE.last]: "finishing the way into" };
const REST = { [PHASE.clear]: "digging out the space", [PHASE.frame]: "walls, floors and roof", [PHASE.parts]: "furniture and machines", [PHASE.fittings]: "lights and small parts", [PHASE.fluid]: "water", [PHASE.soil]: "farmland", [PHASE.plant]: "planting", [PHASE.close]: "closing it off", [PHASE.last]: "the way in" };
const clean = t => String(t ?? "").replace(/\s*(\(|\bat |\bnear )?-?\d+(\.\d+)?[ ,]+-?\d+(\.\d+)?[ ,]+-?\d+(\.\d+)?\)?/g, "").slice(0, 160).trim();

// Why it stopped, out of the text of an error or of what it waited for.
function reason(text) {
  const t = String(text || "");
  if (/\bdied\b|\bdead\b/.test(t)) return "died";
  if (/starv|hungry|to eat/.test(t)) return "hungry";
  if (/Combat & safety/.test(t)) return "danger";
  if (/\bconnect\b|not in the game/.test(t)) return "stopped";
  if (/materials|only you can|couldn't (get|gather) (?!to|back|out|through|close)|others get what|its own gear|found too (few|little)|no helper block|ender pearl/.test(t)) return "missing";
  if (/the others|the other bots|closer to|somebody|another bot (stands|is)/.test(t)) return "others";
  if (/no way|\bway (there|back|out)\b|reach|couldn't (get|walk|open)|get (back|here)|didn't go through|let it in|no room/.test(t)) return "noway";
  return null;
}
// The status texts of the runner as tasks. null: a step of whatever it is doing.
function taskOf(status, detail) {
  const eat = /to eat|food/.test(detail);
  switch (status) {
    case "tidying": return { key: "tidy", kind: "tidy", text: "taking helper blocks away" };
    case "gathering": return eat ? { key: "food", kind: "food", text: "looking for food" } : { key: `trip:${detail.replace(/[\d,]+ ?/g, "")}`, kind: "gather", text: detail };
    case "fetching": return eat ? { key: "food", kind: "food", text: "getting food" } : /^putting/.test(detail) ? { key: "bag", kind: "bag", text: detail } : { key: "fetch", kind: "fetch", text: /^going for/.test(detail) ? detail.replace(/^going for/, "fetching") : "fetching materials", loose: !/^going for/.test(detail) };
    case "gearing up": return { key: "gear", kind: "gear", text: "making its own gear" };
    case "shopping": return { key: "shop", kind: "shop", text: "looking at the shop", step: true };
    case "delivering": return { key: "deliver", kind: "deliver", text: detail };
    case "settling in": return { key: "home", kind: "home", text: detail };
    case "looking": return { key: "look", kind: "look", text: detail };
    case "tidying up": return { key: "bag", kind: "bag", text: detail };
    case "going there": return { key: "travel", kind: "travel", text: "getting to the build", step: true };
    default: return null;
  }
}

// project() -> the build's project, or null. saved: what dump() gave earlier. version: of the plugin, to compare one with the next.
function createTracker({ project = () => null, saved = null, version = "", now = Date.now, log = () => {} } = {}) {
  const bots = new Map(), versions = { ...(saved?.versions || {}) }; let dirty = false, ticked = 0;
  for (const [id, b] of Object.entries(saved?.bots || {})) bots.set(Number(id), { ...blank(), last: b.last || [], counts: b.counts || [] });
  function blank() { return { cur: null, side: null, away: 0, prev: null, last: [], counts: [], hint: null, wait: null, step: "", next: "" }; }
  const of = id => { let b = bots.get(id); if (!b) bots.set(id, b = blank()); return b; };
  // ---- Counting: ten minutes at a time for a day, and all in all for each version. c: changes, u: left unfinished, b: taken up again, d: done, m: ms at work
  function count(b, k, n = 1, at = now(), ver = version) {
    const t = Math.floor(at / SLOT); let s = b.counts.at(-1)?.t === t ? b.counts.at(-1) : b.counts.find(x => x.t === t);
    if (!s) { b.counts.push(s = { t, c: 0, u: 0, b: 0, d: 0, m: 0 }); if (b.counts.length > 1 && b.counts.at(-2).t > t) b.counts.sort((x, y) => x.t - y.t); while (b.counts.length > 144) b.counts.shift(); }
    s[k] += n; const v = versions[ver] ||= { c: 0, u: 0, b: 0, d: 0, m: 0, at: now() }; v[k] += n; dirty = true;
  }
  const partLeft = x => { const p = project(); return x.g === undefined || !p?.openWork ? null : p.openWork().find(o => o.g === x.g && o.phase === x.phase)?.left ?? 0; };

  function close(b, at, why, note = "") {
    const x = b.cur; if (!x) return; b.cur = null; if (x.kind === "look") return; b.prev = x.key;   // a look at the plan is over in a moment
    const e = { key: x.key, kind: x.kind, text: x.text, n: x.n, at: x.at, end: Math.max(at, x.at), why: WHY.includes(why) ? why : "left", note: clean(note), v: version };
    b.last.push(e); while (b.last.length > KEEP) b.last.shift();
    if (e.why === "done") count(b, "d", 1, e.end); else if (!FINE.has(e.why)) count(b, "u", 1, e.end); b.hint = null; dirty = true;
  }
  function open(b, task, at) {
    if (b.prev && b.prev !== task.key) count(b, "c", 1, at);
    const old = b.last.findLast(e => e.key === task.key); if (old && old.why !== "done" && !old.back && at - old.end < BACK) { old.back = true; if (!FINE.has(old.why)) { count(b, "u", -1, old.end, old.v); count(b, "b", 1, old.end, old.v); } }
    b.cur = { n: 0, ...task, at, waited: 0 }; b.side = null; b.step = ""; if (!task.own) b.next = "";
  }
  // Why the task it had ends when another one begins, when nobody said.
  function whyEnds(b, next) {
    const x = b.cur, h = b.hint; if (h && h.why === "died") return [h.why];
    if (partLeft(x) === 0) return ["done"]; if (x.kind === "tidy" && project()?.tempCount?.() === 0) return ["done"];
    if (x.kind !== "build" && x.kind !== "tidy") return h ? [h.why || "error", h.note] : ["done"];
    switch (next?.kind) { case "food": return ["hungry"]; case "gather": case "fetch": case "shop": return ["missing", next.text]; case "gear": return ["gear"]; case "bag": return ["bag"]; case "deliver": return ["called", next.text]; default: }
    return h ? [h.why || "error", h.note] : ["left"];
  }
  // Something else for a few seconds, such as a block of the next room in passing, is no new task. A real one counts from its first moment.
  function settle(b, t) {
    const s = b.side; if (!s) return; const until = s.kind === "build" ? s.last : t; if (until - b.away < SHORT) return;
    close(b, b.away, ...whyEnds(b, s)); open(b, s, s.at);
  }
  function endWait(b, t) {
    const w = b.wait; if (!w) return; b.wait = null; const ms = t - w.at; if (b.side) b.away += ms;
    if (!b.cur) return; if (ms < LONG_WAIT || b.cur.own) { b.cur.waited += ms; return; }
    settle(b, w.at); const left = partLeft(b.cur); b.cur && close(b, w.at, left === 0 ? "done" : reason(w.text) || "others", w.text); b.side = null;
  }
  function touch(b, task, t) {
    endWait(b, t); if (b.cur?.own) return b.cur; settle(b, t);
    if (!b.cur) { open(b, { ...task, last: t }, t); return b.cur; }
    if (b.cur.key === task.key) { b.side = null; b.cur.last = t; if (!task.loose) b.cur.text = task.text; return b.cur; }
    if (b.side?.key === task.key) { b.side.last = t; if (!task.loose) b.side.text = task.text; return b.side; }
    if (!b.side) b.away = t; b.side = { ...task, n: 0, at: t, last: t }; return b.side;
  }

  // ---- From the runner
  function say(id, status, detail = "") {
    const b = of(id), t = now(); detail = clean(detail); if (status === "building" && /\([^()]*\)$/.test(detail)) return;   // "walls, floors and roofs (Workshop)": cell() knows that better
    if (status === "waiting" || status === "can't get there" || status === "starting") { if (b.wait) b.wait.text = detail; else b.wait = { at: t, text: detail }; return; }
    if (status === "retrying") { if (!(b.hint?.why === "died" && t - b.hint.at < 120000)) b.hint = { why: reason(detail), note: detail, at: t }; endWait(b, t); settle(b, t); if (b.cur && !b.cur.own && OUT.has(b.cur.kind)) close(b, t, b.hint.why || "error", b.hint.why === "died" ? "" : detail); return; }
    if (status === "done") { endWait(b, t); settle(b, t); close(b, t, "done"); b.side = null; b.step = detail; return; }
    const task = taskOf(status, detail); if (!task || b.cur && (b.cur.own || task.step && OUT.has((b.side || b.cur).kind))) { endWait(b, t); b.step = detail; return; }
    touch(b, task, t); b.step = detail === task.text ? "" : detail;
  }
  const boxes = new Map(); let boxesOf = null;
  function cell(id, i) {   // it starts on this cell of the plan
    const b = of(id), p = project(); if (!p) return; if (b.cur?.own) { if (b.wait) endWait(b, now()); return; }
    const g = p.group(i), phase = p.phase(i), key = `${g}:${phase}`, same = b.cur?.key === key && !b.side && b.cur; let part = "";
    if (phase === PHASE.frame) { if (boxesOf !== p) { boxesOf = p; boxes.clear(); } let q = boxes.get(g); if (!q) { const a = g && p.bp.areas?.[g - 1]?.box; q = a ? [a.y1, a.y2] : g || p.bp.groups?.length ? [Infinity, Infinity] : [0, p.bp.sy - 1]; boxes.set(g, q); } const y = Math.floor(i / (p.bp.sx * p.bp.sz)); part = q[0] === Infinity ? "building" : p.bp.layers ? "building" : y <= q[0] ? "laying the floor of" : y >= q[1] ? "placing the roof of" : "building the walls of"; } else part = WORK[phase];
    const t = now(); if (same && same.part === part && !b.wait) { same.last = t; b.step = ""; return; }
    const x = touch(b, { key, kind: "build", g, phase, part, text: `${part} ${roomName(p, g)}` }, t); x.part = part; b.step = "";
  }
  const roomName = (p, g) => { const n = p.bp.groups?.[g]?.name; return n ? `the ${n}` : p.name || "the build"; };
  function did(id, n = 1) { const b = of(id), x = b.side || b.cur; if (x) x.n += n; }
  function died(id) { of(id).hint = { why: "died", note: "", at: now() }; }
  // The runner's own word for it: from begin() to end() nothing else is worked out.
  function begin(id, { key, text, room = "", total = null, next = "", kind = "own" }) {
    const b = of(id), t = now(); endWait(b, t); text = clean(text); if (next) b.next = clean(next);
    if (b.cur?.key === key) { Object.assign(b.cur, { own: true, text }); if (total !== null) b.cur.total = total; b.side = null; return; }
    settle(b, t); if (b.cur) close(b, t, ...(b.cur.own ? [b.hint?.why || "left", b.hint?.note] : whyEnds(b, { kind, text }))); open(b, { key, kind, text, room: clean(room), total, own: true }, t);
  }
  function end(id, why = "done", note = "") { const b = of(id), t = now(); endWait(b, t); if (!b.cur?.own) return; close(b, t, why, note); b.side = null; }
  const next = (id, text) => { of(id).next = clean(text); };
  function stop(id) { const b = bots.get(id); if (!b) return; const t = now(); endWait(b, t); settle(b, t); close(b, t, b.hint?.why === "died" ? "died" : "stopped"); Object.assign(b, { side: null, wait: null, step: "", next: "", hint: null }); }
  // Every few seconds, with the bots that are at work: how long they have been, for the numbers per hour.
  function tick(ids) { const t = now(), ms = Math.min(t - ticked, 15000); if (ticked && ms > 0) for (const id of ids) count(of(id), "m", ms, t); ticked = t; }

  // ---- For the page
  const HOUR = 3600000, sum = l => l.reduce((o, s) => { for (const k of ["c", "u", "b", "d", "m"]) o[k] += s[k]; return o; }, { c: 0, u: 0, b: 0, d: 0, m: 0 });
  // perHour: only once there is enough to go by.
  const shown = s => ({ changes: s.c, unfinished: Math.max(0, s.u), back: s.b, done: s.d, hours: Math.round(s.m / HOUR * 100) / 100, perHour: s.m >= SLOT ? Math.round(s.c / s.m * HOUR * 10) / 10 : null });
  const since = (b, ms) => { const from = Math.floor((now() - ms) / SLOT); return b.counts.filter(s => s.t > from); };
  const roomIn = x => { const m = x.g ?? /^room:(\d+)/.exec(x.key)?.[1]; return m === undefined ? null : Number(m); };   // "room:3:roof": in the runner's own words
  function viewBot(id, detail) {
    const b = bots.get(id); if (!b) return null; const t = now(); if (!b.wait) settle(b, t); const x = b.cur, left = x && partLeft(x), step = clean(detail ?? "") || b.step;
    return { now: x ? { text: x.text, since: x.at, n: x.n, total: x.total ?? null, left, g: roomIn(x), phase: x.phase ?? null, room: roomIn(x) !== null, step: step && step !== x.text && !b.wait ? step : "" } : null, wait: b.wait ? { text: b.wait.text, since: b.wait.at } : null, next: b.next,
      before: b.last.slice(-15).reverse().map(({ text, n, at, end, why, note, back }) => ({ text, n, at, end, why, note, back: !!back })), hour: shown(sum(since(b, HOUR))), day: shown(sum(since(b, 24 * HOUR))) };
  }
  const stats = (ids = [...bots.keys()]) => ({ bots: ids.filter(id => bots.has(id)).map(id => ({ id, hour: shown(sum(since(bots.get(id), HOUR))), day: shown(sum(since(bots.get(id), 24 * HOUR))) })), hour: shown(sum(ids.flatMap(id => bots.has(id) ? since(bots.get(id), HOUR) : []))), day: shown(sum(ids.flatMap(id => bots.has(id) ? since(bots.get(id), 24 * HOUR) : []))),
    versions: Object.entries(versions).filter(([, v]) => v.m >= SLOT).sort((a, c) => c[1].at - a[1].at).slice(0, 5).map(([v, s]) => ({ version: v, ...shown(s) })) });
  const dump = () => { dirty = false; return { bots: Object.fromEntries([...bots].map(([id, b]) => [id, { last: b.last, counts: b.counts }])), versions: Object.fromEntries(Object.entries(versions).sort((a, c) => c[1].at - a[1].at).slice(0, 8)) }; };
  // A mistake in the notes must never stop a bot.
  let told = false; const safe = fn => (...a) => { try { return fn(...a); } catch (e) { if (!told) { told = true; log(e); } } };
  return { ...Object.fromEntries(Object.entries({ say, cell, did, died, begin, end, pause: end, next, stop, tick }).map(([k, fn]) => [k, safe(fn)])), viewBot, stats, dump, changed: () => dirty };
}
module.exports = { createTracker, reason, clean, REST, WORK };
