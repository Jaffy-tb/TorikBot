// A crew for a build: new accounts are made one after another, join, and are put on the build. The
// build's own way of getting there (/tpa to a bot that stands there) brings them in. The build is
// the only home such a bot ever gets, so it saves it there and comes back with a plain /home. A bot
// with a home somewhere else never gets a second one here: that breaks plain /home on many servers.
const { Vec3 } = require("vec3");
const bad = (msg, status = 409) => Object.assign(new Error(msg), { status });
const SAVED = /^(?!.*(\bnot\b|n'?t\b|cannot|unable|unknown|fail|already|too many|limit|reached|maximum)).*(\bhomes?\b.*\b(set|saved|created|updated|changed)\b|\b(set|saved|created|updated)\b.*\bhomes?\b)/i;
const NOT_SAVED = /unknown (or incomplete )?command|(no|don'?t have|lack|insufficient).{0,20}permission|((can'?t|cannot|can not|couldn'?t|not allowed|unable|disabled|failed|too many|max(imum)?|limit|reached).*\bhomes?\b)|(\bhomes?\b.*(can'?t|cannot|not allowed|disabled|limit|max(imum)?|too many))/i;
const AGAIN = /\b(confirm|again|overwrite|already (exists|set|have))\b/i;
const JOIN_MS = 5 * 60000, MOST = 20;

// o: { store, ctx, live, travel, lib, goals, siteOf(build), box(build), way(build): the spot by the way in or null,
//      near(build, bot): stands at it, settings(bot id), start(build, ids, agreed), landed(build): the others may come, ready(build, agreed): throws when it can't start }
function createCrews(o) {
  const { store, ctx, live, travel } = o, now = o.now || Date.now, wait = o.wait || (ms => new Promise(r => setTimeout(r, ms)));
  const info = id => ctx.bots.list().find(b => b.id === id), log = (l, t) => ctx.log(l, `Base building: ${t}`);

  // ---- Homes at a build
  const homeOf = id => store.homes()[id] || null;
  const sameWorld = (b, h) => !b.dimension || !h.dimension || b.dimension === h.dimension;
  const atBuild = (b, h) => { const box = h?.at && o.box(b); return !!box && sameWorld(b, h) && Math.hypot(Math.max(box.x1 - h.at.x, 0, h.at.x - box.x2), Math.max(box.y1 - h.at.y, 0, h.at.y - box.y2), Math.max(box.z1 - h.at.z, 0, h.at.z - box.z2)) <= 24; };
  // Whose home on their own is at this build: true, false when it is somewhere else, null when nobody noted where (not saved yet, or the server refused).
  const livesAt = (id, b) => { const h = homeOf(id); return !h?.alone ? false : h.at ? atBuild(b, h) : null; };
  const NONE = new Set();
  // Other plugins ask the bot itself: where it belongs, how it gets to the chests, and what it keeps for planting (torikPlants).
  function dress(id, bot = live.get(id)) {
    if (!bot) return; const h = homeOf(id);
    // On its own: helpers in core keep such a bot away from storage and everybody else's chests.
    bot.torikAlone = () => alone(id); bot.torikPlants = () => alone(id) && o.toPlant?.() || NONE; bot.torikStorage = () => o.storageOf?.(id) || null; if (!h) { delete bot.torikHome; delete bot.torikToStorage; return; }
    bot.torikHome = () => { const n = homeOf(id); return n?.at ? { ...n.at, dimension: n.dimension } : null; };
    bot.torikToStorage = io => travel.toStorage(bot, id, o.settings(id), io);
  }
  const keepAlone = id => { const h = homeOf(id); store.setHome(id, { ...(h || { refused: "no home noted" }), alone: true }); dress(id); };   // also once it has left the build
  const alone = id => !!(store.build(store.bots()[id])?.alone || homeOf(id)?.alone);
  const mark = (id, v) => { store.setHome(id, v); dress(id); };
  const rest = new Map(), poor = new Map(), lostAt = new Map();   // no good spot for a home: it builds meanwhile and tries later
  // What the runner wants to know about its bot's home. has() is false when that is at storage, as usual.
  function homeFor(id, bid) {
    const b = () => store.build(bid);
    return { has: () => !!homeOf(id), own: () => atBuild(b(), homeOf(id)), homeless: () => { const h = homeOf(id); return !!h && !h.refused && !(rest.get(id) > now()) && (!atBuild(b(), h) || outside(id, b(), h)); },
      settleIn: io => settleIn(id, bid, io), lost: here => { const h = homeOf(id), n = here ? 2 : (lostAt.get(id) || 0) + 1; if (here && !(h?.at && Math.hypot(h.at.x + 0.5 - here.x, h.at.y - here.y, h.at.z + 0.5 - here.z) < 3)) return false; lostAt.set(id, n); if (h?.at && n >= 2) { lostAt.delete(id); log("warn", `${info(id)?.name}: its home at the build is gone, it saves a new one`); mark(id, { pending: true, alone: h.alone }); } return true; } };
  }
  // Is this a place to come back to at any time? Not a helper block, nor where a wall will stand.
  function lasting(site, x, y, z) {
    const w = site?.project.wantAt(x, y, z), up = site?.project.wantAt(x, y + 1, z), free = c => !c || c.name === "air" || /_door$|_carpet$|_pressure_plate$/.test(c.name);
    return !site?.project.isTemp(x, y - 1, z) && free(w) && free(up) && !site?.project.roomFor([x, y, z]);   // never in a room for villagers
  }
  // A few blocks in from the way in, once there is ground: a door in the way in doesn't matter there.
  function inside(b, bot, site) {
    const at = o.way(b), here = bot?.entity?.position; if (!at || !here) return null; let best = null;
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) {
      const far = Math.abs(dx) + Math.abs(dz), x = at.x + dx, z = at.z + dz; if (far < 2 || far > 5 || !site?.project.wantAt(x, at.y - 1, z) || !site.project.wantAt(x, at.y, z) || !lasting(site, x, at.y, z)) continue;
      if (bot.blockAt(new Vec3(x, at.y - 1, z))?.boundingBox !== "block" || [0, 1].some(d => bot.blockAt(new Vec3(x, at.y + d, z))?.boundingBox !== "empty")) continue;
      if (!best || Math.abs(far - 3) < best.off) best = { x, y: at.y, z, off: Math.abs(far - 3) };
    }
    return best;
  }
  // A home saved early on is in the open: whoever comes back with it stands there with every mob around, and outside the
  // door later on. As soon as there is a spot under a roof near the way in, with walls around it, the home moves in there.
  const cellOf = bot => { const p = bot.entity.position; return new Vec3(Math.floor(p.x), Math.ceil(p.y - 0.2), Math.floor(p.z)); };   // on a slab: the cell over it
  const solid = (bot, x, y, z) => bot.blockAt(new Vec3(x, y, z))?.boundingBox === "block", open = (bot, x, y, z) => bot.blockAt(new Vec3(x, y, z))?.boundingBox === "empty";
  const roofed = (bot, x, y, z) => [2, 3, 4].some(d => solid(bot, x, y + d, z));
  // Walls: seen from there nothing but built floor and roof within three steps, or a wall.
  const closed = (bot, x, y, z) => roofed(bot, x, y, z) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => { for (let n = 1; n <= 3; n++) { const X = x + a * n, Z = z + b * n; if (!open(bot, X, y, Z) || !open(bot, X, y + 1, Z)) return !open(bot, X, y, Z) && !open(bot, X, y + 1, Z); if (!solid(bot, X, y - 1, Z) || !roofed(bot, X, y, Z)) return false; } return true; });
  function indoors(b, bot, site) {
    const at = o.way(b); if (!at || !site) return null; let best = null;
    for (let dx = -16; dx <= 16; dx++) for (let dz = -16; dz <= 16; dz++) {
      const x = at.x + dx, z = at.z + dz, far = Math.abs(dx) + Math.abs(dz); if (far < 4 || best && far >= best.off) continue;
      if (!site.project.wantAt(x, at.y - 1, z) || site.project.wantAt(x, at.y, z)?.name !== "air" || site.project.wantAt(x, at.y + 1, z)?.name !== "air" || !lasting(site, x, at.y, z)) continue;
      if (solid(bot, x, at.y - 1, z) && open(bot, x, at.y, z) && open(bot, x, at.y + 1, z) && closed(bot, x, at.y, z)) best = { x, y: at.y, z, off: far };
    }
    return best;
  }
  const looked = new Map();
  function outside(id, b, h) {
    const bot = live.get(id), p = bot?.entity?.position, site = o.siteOf(b); if (!p || !h.at || Math.hypot(p.x - h.at.x, p.y - h.at.y, p.z - h.at.z) > 24 || looked.get(id) > now()) return false;
    looked.set(id, now() + 60000); if (!bot.blockAt(new Vec3(h.at.x, h.at.y, h.at.z)) || roofed(bot, h.at.x, h.at.y, h.at.z) && !site?.project.roomFor([h.at.x, h.at.y, h.at.z])) return false;
    if (!indoors(b, bot, site)) return false; looked.delete(id); return true;
  }
  const moving = new Set();
  async function moveIn(id, b, bot, site, { interrupted, say }) {
    const spot = indoors(b, bot, site), later = ms => { rest.set(id, now() + ms); }; if (!spot) return later(60000);
    say("moving its home indoors"); try { await travel.walk(bot, new o.goals.GoalNear(spot.x, spot.y, spot.z, 0.8), "its new home", 60000, interrupted); } catch (e) { if (interrupted()) return; }
    const p = bot.entity ? cellOf(bot) : null; if (!p || Math.abs(p.x - spot.x) + Math.abs(p.z - spot.z) > 2 || p.y !== spot.y || !roofed(bot, p.x, p.y, p.z) || !lasting(site, p.x, p.y, p.z)) return later(5 * 60000);
    await o.lib("teleport").standStill(bot, { interrupted }); if (interrupted() || !bot.entity) return;
    moving.add(id); try {
      const said = await tell(bot, b.setHomeCommand); if (said.no) { later(60 * 60000); log("info", `${info(id)?.name} keeps its home outside. The server says: ${said.no}`); return; }
      mark(id, { ...homeOf(id), at: { x: p.x, y: p.y, z: p.z }, dimension: travel.worldOf(bot) }); log("info", `${info(id)?.name} has its home indoors now`);
    } finally { moving.delete(id); }
  }
  async function settleIn(id, bid, { interrupted, say = () => {} }) {
    if (homeOf(id)?.at && atBuild(store.build(bid), homeOf(id)) && live.get(id)?.entity) return moveIn(id, store.build(bid), live.get(id), o.siteOf(store.build(bid)), { interrupted, say });
    const b = store.build(bid), bot = live.get(id), site = o.siteOf(b), spot = b && (inside(b, bot, site) || o.way(b) || crewOf(bid)?.spot); if (!b || !bot?.entity) return;
    if (spot && bot.entity.position.distanceTo(new Vec3(spot.x + 0.5, spot.y, spot.z + 0.5)) > 1.2) {
      say("walking to the way in"); try { await travel.walk(bot, new o.goals.GoalBlock(spot.x, spot.y, spot.z), "the way in", 60000, interrupted); } catch (e) { if (interrupted()) return; log("info", `${info(id)?.name} couldn't walk to the way in (${e.message})`); }
    }
    const p = cellOf(bot), under = bot.blockAt(p.offset(0, -1, 0));
    if (under?.boundingBox !== "block" || !lasting(site, p.x, p.y, p.z)) {
      const n = (poor.get(id) || 0) + 1; poor.set(id, n); say("waiting for a safe spot for its home");
      if (n >= 4) { poor.delete(id); rest.set(id, now() + 5 * 60000); } else await wait(5000); return;
    }
    poor.delete(id);
    await o.lib("teleport").standStill(bot, { interrupted }); if (interrupted()) return;
    moving.add(id); try {   // from here on its home may be here already, whatever happens before the answer
    const said = await tell(bot, b.setHomeCommand);
    if (said.no) { log("warn", `${info(id)?.name} couldn't save a home at the build. The server says: ${said.no}`); ctx.bots.notify(id, `Base building: the server didn't let it save a home here ("${said.no}"). Another bot at the build lets it in instead.`, "alert"); mark(id, { refused: said.no, alone: !!b.alone }); return; }
    mark(id, { at: { x: p.x, y: p.y, z: p.z }, dimension: travel.worldOf(bot), alone: !!b.alone }); log("info", `${info(id)?.name} has its home at the build now`);
    } finally { moving.delete(id); }
  }
  // Sends the command and listens to the answer for a few seconds. No answer counts as a yes: the first
  // trip back shows whether it's true.
  async function tell(bot, command) {
    let no = null, yes = false, again = false; const hear = (t, position) => { if (String(position) === "chat") return; const s = String(t).replace(/§./g, "").trim().slice(0, 160); if (SAVED.test(s)) yes = true; else if (NOT_SAVED.test(s)) no = s; else if (AGAIN.test(s)) again = s; };
    bot.on("messagestr", hear);
    try { for (let n = 0; n < 2; n++) { again = false; bot.chat(command); for (let i = 0; i < 12 && !no && !yes && !again; i++) await wait(250); if (!again) break; await wait(500); } } finally { bot.removeListener("messagestr", hear); }
    return { yes, no: yes ? null : no || again || null };
  }

  // ---- The crew itself: build id -> { lead, want, on, limit, note, members: [{ id, name, step: joining | building | out, since }] }
  const crewOf = bid => store.crews()[bid] || null, save = (bid, c) => store.setCrew(bid, c);
  const comers = c => c.members.filter(m => m.step !== "out");
  // Somebody has to stay at the build while others are still on their way to it.
  const coming = bid => { const c = crewOf(bid); if (!c || c.stopped) return false; const slow = comers(c).filter(m => m.step === "joining" && now() - m.since > JOIN_MS).length;
    return c.on && !c.limit && c.make > 0 && slow < 2 || comers(c).some(m => homeOf(m.id)?.pending && now() - m.since < 2 * JOIN_MS && info(m.id)?.state?.enabled !== false); };
  // count: new accounts to make. bots: ones the user has already. With move they save their home at the
  // build, which replaces the one they have, so their own job waits until their home is somewhere else again.
  // here: their home is at the build already (saved by hand). If /home turns out to lead elsewhere, they save a new one.
  function begin(b, { lead, count = 0, bots = [], move = false, here = false, home = false, agreed = false }) {
    lead = Number(lead); count = Number(count); const bot = live.get(lead), old = crewOf(b.id); bots = [...new Set((Array.isArray(bots) ? bots : []).map(Number))].filter(id => id !== lead);
    if (!Number.isInteger(count) || count < 0 || count > MOST) throw bad(`Choose 0 to ${MOST} new bots`, 400);
    if (!count && !bots.length) throw bad("Choose how many new bots, or tick bots you have already", 400);
    for (const id of bots) { const no = o.whyNot(id, b); if (no) throw bad(`${info(id)?.name || id}: ${no}`); }
    if (b.alone && bots.some(id => !homeOf(id)) && !move && !here) throw bad("A crew on its own has its home at the build. Allow that for the bots you ticked, or take new ones.", 400);
    if (!bot?.entity) throw bad("Choose the bot that stands at the build. It has to be in the game.");
    if (!o.near(b, bot)) throw bad(`${info(lead).name} isn't at the build. Take it there first: the new bots teleport to it.`);
    if (!b.bringBots) throw bad(`Switch on "Bring the other bots in" first. That is how the new bots get to the build.`);
    if (count && !ctx.bots.newAccount) throw bad("This needs a newer TorikBot core.");
    if (count && !ctx.bots.canMakeAccounts()) throw bad("Save a default password for new accounts first (All bots, Generate new cracked account).");
    o.ready(b, agreed); const settled = id => { const x = live.get(id), p = x?.entity?.position?.floored(); return p && o.near(b, x) && lasting(o.siteOf(b), p.x, p.y, p.z) ? { at: { x: p.x, y: p.y, z: p.z }, dimension: travel.worldOf(x), alone: !!b.alone } : { pending: true, alone: !!b.alone }; };
    if ((home || here) && !homeOf(lead)) mark(lead, here ? settled(lead) : { pending: true, alone: !!b.alone });
    if (store.bots()[lead] !== b.id) o.start(b, [lead], agreed);
    const members = old ? old.members.filter(m => info(m.id) && m.step !== "out") : [], p = bot.entity.position.floored(), good = lasting(o.siteOf(b), p.x, p.y, p.z);
    for (const id of bots) { if ((move || here) && !homeOf(id)) mark(id, here ? settled(id) : { pending: true, alone: !!b.alone }); if (!members.some(m => m.id === id)) members.push({ id, name: info(id).name, step: "joining", since: now(), had: true }); else Object.assign(members.find(m => m.id === id), { step: "joining", since: now() }); if (info(id).state?.status !== "online") ctx.bots.join?.(id); }
    save(b.id, { lead, want: members.length + count, make: count, on: true, limit: null, note: "", members, spot: good ? { x: p.x, y: p.y, z: p.z } : null });
    log("info", `${[count && `${count} new bots`, bots.length && `${bots.length} of yours`].filter(Boolean).join(" and ")} for ${b.name}, brought in by ${info(lead).name}`);
  }
  function stop(bid) { const c = crewOf(bid); if (c?.on) save(bid, { ...c, on: false, stopped: true, note: "stopped" }); }
  // Somebody stopped this bot while it was still on its way in: without this it would start all the same once it is there.
  function leave(id) {
    for (const [bid, c] of Object.entries(store.crews())) {
      if (!c.members.some(m => m.id === id && m.step === "joining")) continue; const members = c.members.filter(m => m.id !== id), rest = members.some(m => m.step === "joining") || c.make > 0;
      save(bid, { ...c, members, want: Math.max(0, c.want - 1), ...(!rest && { on: false, note: members.length ? c.note : "stopped" }) });
    }
  }
  function step(b, c) {
    let dirty = false, wait_ = false; const t = now(), set = (m, step) => { m.step = step; m.since = t; dirty = true; }, state = m => info(m.id)?.state || {};
    for (const m of c.members) {
      if (m.step === "out") continue; if (!info(m.id)) { set(m, "out"); m.why = "removed"; continue; }
      const s = state(m);
      if (s.refused) { set(m, "out"); m.why = s.refused; c.limit = s.refused; log("warn", `the server takes no more accounts from here, so ${b.name} goes on with the bots it has. The server says: ${s.refused}`); continue; }
      if (m.step === "joining" && s.status === "online" && live.get(m.id)?.entity) {
        if (o.landed && !o.landed(b)) { wait_ = true; m.since = t; continue; }   // over the void there is nothing yet to teleport to
        try { o.start(b, [m.id]); set(m, "building"); } catch (e) { if (c.note !== e.message) { c.note = e.message; dirty = true; } }
      }
    }
    const joining = c.members.filter(m => m.step === "joining"), slow = joining.filter(m => t - m.since > JOIN_MS), here = Object.entries(store.bots()).some(([id, bid]) => bid === b.id && live.get(Number(id))?.entity && o.near(b, live.get(Number(id))));
    let note = "";
    if (!c.limit && c.make > 0) {
      if (!here) note = "waiting for a bot at the build, to let the new ones in";
      else if (joining.length > slow.length) note = `${joining.at(-1).name} is joining`;
      else if (slow.length >= 2) note = `${slow.length} new bots don't get into the server. Look at their chat on the All bots page.`;
      else try {
        const a = ctx.bots.newAccount(); c.members.push({ id: a.id, name: a.name, step: "joining", since: t }); c.make--; mark(a.id, { pending: true, alone: !!b.alone }); save(b.id, c); ctx.bots.join(a.id); note = `${a.name} is joining`; dirty = true;
      } catch (e) { c.on = false; note = `couldn't make another account: ${e.message}`; log("warn", note); dirty = true; }
    } else if (wait_) note = "waiting for a floor to land on"; else if (joining.length) note = `${joining.map(m => m.name).join(", ")} still joining`;
    else { c.on = false; dirty = true; note = c.limit ? `${comers(c).length} of ${c.want} bots got in. The server takes no more new accounts: ${c.limit}` : comers(c).length < c.want ? `${comers(c).length} of ${c.want} bots are in` : `all ${c.want} bots are in`; log("info", `${b.name}: ${note}`); }
    if (note && note !== c.note) { c.note = note; dirty = true; }
    if (dirty) save(b.id, c);
  }
  function tick() {
    for (const [bid, c] of Object.entries(store.crews())) {
      if (!c.on || o.elsewhere?.(bid)) continue; const b = store.build(bid);
      if (!b) { store.setCrew(bid, null); continue; } if (b.done) { stop(bid); continue; }
      step(b, c);
    }
  }
  const view = bid => { const c = crewOf(bid); return c && { lead: c.lead, want: c.want, in: c.members.filter(m => m.step === "building").length, on: c.on, limit: c.limit, note: c.note, members: c.members.map(m => ({ id: m.id, name: m.name, step: m.step, why: m.why || null })) }; };
  // For a crew bot whose work place is somewhere else in the build, such as its storage bot: its home moves
  // to where it stands. Never for a bot that has its home elsewhere, that would be a second one.
  async function saveHome(id, { interrupted = () => false } = {}) {
    const bot = live.get(id), h = homeOf(id); if (!bot?.entity || !h) return false;
    const p = bot.entity.position.floored(); if (bot.blockAt(p.offset(0, -1, 0))?.boundingBox !== "block") return false;
    await o.lib("teleport").standStill(bot, { interrupted }); if (interrupted() || !bot.entity) return false;
    const now_ = bot.entity.position.floored(), said = await tell(bot, o.settings(id).setHomeCommand);
    if (said.no) { log("warn", `${info(id)?.name} couldn't move its home to its work place. The server says: ${said.no}`); return false; }
    mark(id, { at: { x: now_.x, y: now_.y, z: now_.z }, dimension: travel.worldOf(bot), alone: !!(h.alone || alone(id)) }); return true;
  }
  const waiting = bid => { const c = crewOf(bid); return c?.on ? [c.lead, ...comers(c).map(m => m.id)].filter(id => id != null).map(Number) : []; };
  // The crew's storage bot works in the storage room, but /home brought it to the way in, and from a roof it finds no way
  // down to its chests. The Storage plugin asks this before each of its tasks: it goes in there and has its home there.
  const within = (r, p) => p.x > r.x1 && p.x < r.x2 + 1 && p.z > r.z1 && p.z < r.z2 + 1 && p.y >= r.y1 && p.y <= r.y2, roomAt = new Map(), restRoom = new Map();
  function spotIn(b, bot, r, door) {
    const site = o.siteOf(b); let best = null; const c = door || { x: (r.x1 + r.x2) / 2, z: (r.z1 + r.z2) / 2 };
    for (let y = r.y1; y <= r.y2; y++) for (let x = r.x1 + 1; x < r.x2; x++) for (let z = r.z1 + 1; z < r.z2; z++) {
      const off = Math.abs(Math.hypot(x - c.x, z - c.z) - 3) + (y - r.y1) * 4; if (best && off >= best.off) continue;
      if (solid(bot, x, y - 1, z) && open(bot, x, y, z) && open(bot, x, y + 1, z) && roofed(bot, x, y, z) && lasting(site, x, y, z)) best = { x, y, z, off };
    }
    return best;
  }
  // true: it stands in the room.
  async function toRoom(id, { interrupted = () => false, say = () => {} } = {}) {
    const bot = live.get(id), h = homeOf(id); if (!bot?.entity || !h?.at) return false; const b = store.builds().find(x => atBuild(x, h)); if (!b || !sameWorld(b, { dimension: travel.worldOf(bot) })) return false;
    let k = roomAt.get(b.id); if (!k || k.until < now()) roomAt.set(b.id, k = { until: now() + 60000, l: o.rooms(b).filter(r => r.type === "storage" && r.done && r.box) }); if (!k.l.length) return false;
    const in_ = p => k.l.find(r => within(r.box, p)), home = in_({ x: h.at.x + 0.5, y: h.at.y, z: h.at.z + 0.5 }), here = () => bot.entity && in_(bot.entity.position), save = async () => { if (!home && await saveHome(id, { interrupted })) restRoom.delete(id), log("info", `${info(id)?.name} has its home in the storage room now`); };
    if (here()) { if (!home && !(restRoom.get(id) > now())) { restRoom.set(id, now() + 5 * 60000); await save(); } return true; }
    const p = cellOf(bot), top = !roofed(bot, p.x, p.y, p.z); if (home && !top || restRoom.get(id) > now()) return false; restRoom.set(id, now() + 5 * 60000);   // on its way between chests under a roof: nothing to do
    if (top) { say("going home, it stands outside"); await o.lib("teleport").homeStill(bot, { own: true, homeCommand: b.homeCommand || "/home", waitMs: 25000, interrupted, say, arrived: () => home ? !!here() : false }); if (interrupted() || !bot.entity) return false; if (here()) { restRoom.delete(id); return true; } }
    const r = k.l[0], t = spotIn(b, bot, r.box, r.door); if (!t) return false; say("walking into the storage room");
    try { await travel.walk(bot, new o.goals.GoalNear(t.x, t.y, t.z, 0.8), "the storage room", 180000, interrupted); } catch (e) { if (!interrupted()) log("info", `${info(id)?.name} couldn't get into the storage room: ${e.message}`); }
    if (interrupted() || !here()) return false; await save(); return true;
  }
  return { alone, livesAt, toRoom, waiting, stays: id => !!homeOf(id)?.at || moving.has(id), keepAlone, saveHome, begin, stop, leave, tick, view, coming, homeFor, homeOf, mark, dress, tell, forget: bid => { if (crewOf(bid)) store.setCrew(bid, null); } };
}
module.exports = { createCrews, SAVED, NOT_SAVED, AGAIN };
