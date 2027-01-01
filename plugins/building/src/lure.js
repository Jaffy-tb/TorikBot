// Keeps an endermite at its place over the Enderman grinder of a base. A named one stays in the game by itself, but a server may
// clear mobs, so whoever of our bots is near looks whether it is still there, and every half hour one goes and looks. When it is gone, a
// bot with nothing else to do makes a new one (endermite.js). Grinders from before there were loading rooms get theirs added (loader.js).
const { Vec3 } = require("vec3"), loader = require("./loader"), E = require("./endermite");
const MIN = 60000, NEAR = 40, GONE = 30000, LOOK = 30 * MIN, DRY = 120, WAIT_BUY = 45 * MIN, BORROW = 20 * MIN, HALL = "librarian-reroll";
const EMPTY = { there: null, name: null, at: null, seen: 0, made: 0, dry: 0, fails: 0, rest: 0, why: null, wants: [], asked: 0, last: null };
const ask = (fn, none = null) => { try { return fn() ?? none; } catch { return none; } };

// o: { ctx, store, live, shared(), info(id), botsOf(b), planOf(b), originOf(b, bp), rooms(bid), whyNot(id, b), elsewhere(b), busy(bid): a plan is being changed, near(b, bot),
//   ending(bid), left(b): its crew has moved away, running(id), halt(id), go(id), replan(b, had, bp, change), style(b), worldOf(bot), waits }
function createLures(o) {
  const { ctx, store: s, live, info, botsOf, planOf, originOf } = o, waits = o.waits || {}, T = (k, v) => waits[k] ?? v;
  const working = new Map(), paused = new Set(), gone = new Map(), lines = new WeakMap(), idle = new Map(), tried = new Map(); let closing = false;
  const log = (level, text) => ctx.log(level, `Base building: ${text}`), stateOf = bid => ({ ...EMPTY, ...s.lure(bid) }), save = (bid, v) => { const n = { ...stateOf(bid), ...v }; s.setLure(bid, n); return n; };
  // The rails of its loading room, in the world's own numbers.
  function lineOf(b) {
    const bp = planOf(b); if (!bp || !b.at) return null; if (!lines.has(bp)) lines.set(bp, loader.lines(bp)[0] || null); const l = lines.get(bp); if (!l) return null;
    const q = originOf(b, bp), put = p => ({ x: p.x + q.x, y: p.y + q.y, z: p.z + q.z }); return { ...l, pit: put(l.pit), end: put(l.end), step: put(l.step), top: put(l.top), foot: put(l.foot) };
  }
  const grinder = b => (planOf(b)?.areas || []).some(a => a.kind === "endgrinder"), roomOf = (b, l) => o.rooms(b.id).find(r => r.type === "endgrinder" && l.pit.x >= r.box.x1 && l.pit.x <= r.box.x2 && l.pit.z >= r.box.z1 && l.pit.z <= r.box.z2) || null;

  // ---- The room, for a grinder that was planned before there was one
  const older = b => b.kind === "rooms" && grinder(b) && !loader.lines(planOf(b)).length;
  // Nobody of a crew on its own lives there any more: the base stays as it is, without a trip there or material for it.
  const left = b => b.alone && !b.endermiteBot && !botsOf(b.id).length && o.left(b);
  // An older version planned a room for such a base as well, and it stood there as unfinished: finished again, and the room
  // waits in the plan until somebody lives there. b.crew is only noted when a base is finished, and gone once bots are started on it.
  function putOff(b) {
    if (b.done || b.loaderAsked || !Array.isArray(b.crew) || b.sooner?.length || !(b.plan.rooms || []).some(r => r.options?.loader === true)) return;
    s.set(b.id, { ...b, done: true, loaderLater: true, result: { at: Date.now(), done: null, stuck: 0, shaft: [], problems: [], unsafe: null, dim: [], leftover: 0, leftAt: [], strays: [], tidied: true } });
    log("info", `nobody lives at ${b.name} any more, so it gets no loading room over its Enderman grinder`);
  }
  const takeUp = b => { s.set(b.id, { ...b, done: false, result: null, loaderLater: undefined }); log("info", `bots live at ${b.name} again, so it gets its loading room`); };
  // asked: by the person, on the page
  async function addRoom(b, asked = false) {
    if (asked) { s.set(b.id, { ...b, loaderAsked: true }); b = s.build(b.id); if (b.loaderLater) return takeUp(b); }
    const had = planOf(b); if (!had || !b.at) throw Object.assign(new Error("Set the place first"), { status: 400 }); const bp = loader.addTo(had, o.style(b)); if (!bp) throw Object.assign(new Error("There is no Enderman grinder a loading room could be added to"), { status: 409 });
    await o.replan(b, had, bp, now => ({ plan: { ...now.plan, rooms: (now.plan.rooms || []).map(r => r.type === "endgrinder" ? { ...r, options: { ...r.options, loader: true } } : r) } }));
    log("info", `${b.name} gets a loading room over its Enderman grinder (${bp.count() - had.count()} blocks), so that a bot can put an endermite in place`);
  }
  // By itself only for a crew on its own, and only where nobody has decided about it.
  const wanted = b => b.alone && (b.plan.rooms || []).some(r => r.type === "endgrinder" && r.options?.loader === undefined) && older(b);

  // ---- What it needs that the crew has to bring: goes on the list of the crew's next trip (index.js, ordered)
  const apiOf = b => { for (const id of new Set([...botsOf(b.id), ...(b.crew || [])])) { const a = ask(() => live.get(id)?.torikStorage?.()); if (a) return a; } return b.alone ? null : ask(() => o.shared().storage); };
  const stock = (api, n) => ask(() => api.stock ? api.stock(n) : api.sources(n, { plain: true }).reduce((t, r) => t + r.count, 0), 0) || 0;
  function wants(bid) { const b = s.build(bid); if (!b?.endermite || !b.alone) return []; const l = stateOf(bid).wants || []; if (!l.length) return []; const api = apiOf(b); return l.map(w => ({ item: w.item, count: w.count - (api ? stock(api, w.item) : 0) })).filter(w => w.count > 0); }

  // ---- Who does it
  const others = (id, ...but) => Object.entries(o.shared().jobs || {}).filter(([k, j]) => k !== "enderman-lure" && !but.includes(k) && ask(() => j?.has?.(id), false)).map(([k]) => k);
  function pick(b, l) {
    const own = Number(b.endermiteBot) || null, homes = b.alone ? Object.keys(s.homes()).map(Number).filter(id => s.homes()[id]?.alone) : [];
    const all = own ? [own] : b.alone ? [...new Set([...botsOf(b.id), ...(b.crew || []), ...homes])] : [];
    const can = all.filter(id => { const bot = live.get(id); return bot?.entity?.position && info(id)?.state?.status === "online" && !working.has(id) && !paused.has(id) && !bot.torikHold && !o.whyNot(id, b) && o.near(b, bot) && !ask(() => o.shared().controller?.pausedJob?.(id)); });
    const far = id => { const p = live.get(id).entity.position; return Math.hypot(p.x - l.foot.x, p.y - l.foot.y, p.z - l.foot.z); }, best = list => list.sort((x, y) => far(x) - far(y))[0] ?? null;
    let id = best(can.filter(id => !others(id).length)); if (id !== null) { idle.delete(b.id); return { id }; }
    // While they build, one of them does it once hardly anything is left, or whenever there are two others.
    const here = can.filter(id => s.bots()[id] === b.id && !others(id, "building").length); if (here.length && (own || o.ending(b.id) || botsOf(b.id).length > 2)) { id = best(here); if (id !== null) return { id, builder: true }; }
    // Everybody has a job of its own for a while already: the bot of the librarian hall can leave that for some minutes.
    if (!idle.has(b.id)) idle.set(b.id, Date.now()); if (Date.now() - idle.get(b.id) > T("borrow", BORROW)) { id = best(can.filter(id => others(id).join() === HALL)); if (id !== null) return { id, hall: true }; }
    return null;
  }

  // ---- One bot's work
  async function work(b, l, who, look) {
    const { id } = who, bot = live.get(id), name = b.endermiteName || E.joke(stateOf(b.id).name), jobs = o.shared().jobs || {}, me = { bid: b.id, text: "starting", look, builder: !!who.builder, stop: () => {} }; working.set(id, me);
    const money = () => { const c = s.build(b.id) || b; if (!c.shop) return { on: false }; const u = ask(() => o.shared().shop.ledger(`building:${b.id}`), {}) || {}; return { on: true, now: !b.alone || Date.now() - (stateOf(b.id).asked || Date.now()) > T("buy", WAIT_BUY), most: c.shopLimit === null || c.shopLimit === undefined ? Infinity : Math.max(0, c.shopLimit + (u.earned || 0) - (u.spent || 0)), keep: c.shopKeep || 0, purpose: `building:${b.id}` }; };
    const home = bot.torikHome; let r = { ok: false, gone: true };
    try {
      if (who.builder) { o.halt(id); await new Promise(res => setTimeout(res, T("settle", 1000))); } if (who.hall) { await jobs[HALL]?.pause?.(id); if (home && !bot.torikHome) bot.torikHome = home; }
      const w = E.createWorker({ bot, id, line: l, name, goals: ctx.bot.goals, waits: waits.worker, room: () => roomOf(s.build(b.id) || b, l), anvils: () => o.rooms(b.id).flatMap(x => x.done || x.stands ? x.anvils || [] : []), storage: () => ask(() => bot.torikStorage?.()) || (b.alone ? null : o.shared().storage),
        buy: money, shared: o.shared, online: () => !closing && live.get(id) === bot && info(id)?.state?.status === "online", show: t => { me.text = t; }, log: (level, t) => ctx.log(level, `[${info(id)?.name || id}] Base building: ${t}`) });
      me.stop = w.stop; if (!me.over) r = await w.run({ look });
    } catch (e) { r = { ok: false, error: e.message, used: 0 }; log("warn", `the endermite of ${b.name}: ${e.message}`); }
    finally {
      working.delete(id); gone.delete(b.id); if (who.hall) { if (bot.torikHome === home) delete bot.torikHome; if (!closing) ask(() => jobs[HALL]?.resume?.(id)); } if (who.builder && !closing && s.bots()[id] === b.id && !paused.has(id)) o.go(id);
      if (s.build(b.id)) told(s.build(b.id), r, look, id);
    }
  }
  function told(b, r, look, id) {
    const st = stateOf(b.id), now = Date.now(), soon = m => now + T("rest", m * MIN);
    if (r.ok) {
      save(b.id, { there: true, seen: now, fails: 0, rest: 0, why: null, wants: [], asked: 0, dry: 0, ...(r.was ? {} : { name: r.name, at: now, made: st.made + 1, last: r.used }) });
      if (!r.was) { const t = `${r.name} the endermite sits over the Enderman grinder of ${b.name} now, after ${r.used} ender pearl${r.used === 1 ? "" : "s"}`; log("info", t); ctx.bots.notify(id, t, "info"); } return;
    }
    if (r.gone) return void save(b.id, { dry: st.dry + (r.used || 0), rest: soon(0.5), ...(r.error === "the bot died" ? { why: r.error } : {}) });
    if (look && !r.error) return void save(b.id, { there: false, rest: 0 });
    const dry = r.used ? st.dry + r.used : st.dry; if (r.error && r.error !== st.why) log("info", `the endermite of ${b.name}: ${r.error}`);
    if (dry >= DRY) return void save(b.id, { there: false, dry: 0, fails: 0, rest: soon(24 * 60), wants: [], why: `${dry} ender pearls and not one endermite, when it takes about 20. Maybe this server doesn't let them appear. They try again in a day` });
    if (r.short) return void save(b.id, { there: false, dry, why: r.error, wants: (r.wants || []).filter(w => !w.build).map(({ item, count }) => ({ item, count })), asked: st.asked || now, fails: st.fails + 1, rest: soon(Math.min(120, 10 * 2 ** Math.min(st.fails, 4))) });   // sooner when it has come (tick)
    save(b.id, { there: false, dry, fails: st.fails + 1, why: r.error || null, rest: soon(Math.min(60, 5 * (st.fails + 1))) });
  }

  // ---- Every few seconds
  function watch(b, l) {   // null: nobody is near enough to tell
    const bots = [...live.values()].filter(x => { const p = x.entity?.position; return p && (!b.dimension || o.worldOf(x) === b.dimension) && Math.hypot(p.x - l.end.x, p.z - l.end.z) < NEAR && Math.abs(p.y - l.end.y) < 48; }); if (!bots.length) { gone.delete(b.id); return null; }
    if (bots.some(x => E.sits(x, l))) { gone.delete(b.id); return true; } if (!gone.has(b.id)) gone.set(b.id, Date.now()); return Date.now() - gone.get(b.id) > T("gone", GONE) ? false : null;
  }
  function tick(b) {
    if (!b.endermite || b.kind !== "rooms" || !b.at || o.elsewhere(b) || o.busy(b.id) || !(b.done || b.agreed)) return; if (left(b)) return putOff(b); if (b.loaderLater) { if (b.done) return takeUp(b); s.set(b.id, { ...b, loaderLater: undefined }); } const l = lineOf(b);
    if (!l) { if (wanted(b) && Date.now() > (tried.get(b.id) || 0)) { tried.set(b.id, Date.now() + 10 * MIN); addRoom(b).catch(e => log("warn", `no loading room for ${b.name}: ${e.message}`)); } return; }
    if ([...working.values()].some(w => w.bid === b.id)) return; let st = stateOf(b.id); const is = watch(b, l), now = Date.now();
    if (is === true) { if (!st.there || now - st.seen > 10 * MIN) save(b.id, { there: true, seen: now, why: null, wants: [], asked: 0 }); return; }
    if (is === false && st.there) { log("info", `the endermite over the grinder of ${b.name} is gone, so a bot makes a new one`); st = save(b.id, { there: false, rest: 0 }); }
    const look = !!st.there; if (look && now - st.seen < T("look", LOOK)) return;
    if (now < st.rest) { if (!st.wants.length || wants(b.id).length || !apiOf(b)) return; save(b.id, { rest: 0 }); }   // what was missing has come
    const room = roomOf(b, l); if (!room || !(room.done || room.stands) || !b.done && !o.ending(b.id) && !stands(b, l)) return;
    const who = pick(b, l); if (who) work(b, l, who, look).catch(e => log("error", e.message)); else if (look) save(b.id, { seen: now - T("look", LOOK) + 5 * MIN });
  }
  // The loading room of a base they still build on: seen by a bot near it.
  const stands = (b, l) => [...live.values()].some(x => x.entity && (!b.dimension || o.worldOf(x) === b.dimension) && [[l.pit, "powered_rail"], [l.end, "powered_rail"], [l.top, "ladder"], [l.foot, "ladder"]].every(([p, n]) => ask(() => x.blockAt(new Vec3(p.x, p.y, p.z)).name) === n));
  function round() { if (!closing) for (const b of s.builds()) try { tick(b); } catch (e) { log("warn", `the endermite of ${b.name}: ${e.message}`); } }

  // For the page. on: false when it is switched off
  function view(b) {
    if (b.kind !== "rooms" || !grinder(b)) return null; const st = stateOf(b.id), [id, w] = [...working].find(([, w]) => w.bid === b.id) || [], room = !older(b) && !b.loaderLater;
    return { on: !!b.endermite, room, there: st.there, name: st.name, at: st.at, seen: st.seen || null, made: st.made, pearls: st.last, now: w ? `${info(id)?.name || id}: ${w.text}` : null, why: st.there || w ? null : st.why, wants: wants(b.id), next: st.rest > Date.now() ? st.rest : null, noBot: !b.alone && !b.endermiteBot, left: !!left(b) };
  }
  const job = {
    label: "Enderman grinder", kind: "ongoing", has: id => working.has(id) && !working.get(id).builder, requestTrip: id => working.has(id), dumpTrip: id => working.has(id) ? Promise.resolve({ ok: true, message: "at work on the endermite" }) : null, keep: (item, id) => working.has(id) && /^(ender_pearl|minecart|name_tag|paper|iron_ingot|(iron|gold|copper)_nugget)$/.test(item),
    pause: async id => { paused.add(id); stopOne(id); for (let k = 0; k < 60 && working.has(id); k++) await new Promise(r => setTimeout(r, 250)); }, resume: id => { paused.delete(id); }
  };
  const stopOne = id => { const w = working.get(id); if (w) { w.over = true; w.stop(); } };
  return {
    round, view, wants, addRoom, job, has: id => working.has(id), stop: bid => { for (const [id, w] of working) if (bid === undefined || w.bid === bid) stopOne(id); },
    again: bid => { save(bid, { rest: 0, fails: 0, asked: stateOf(bid).asked }); tried.delete(bid); },
    forget: id => { paused.delete(id); stopOne(id); },
    async close() { closing = true; for (const id of working.keys()) stopOne(id); for (let k = 0; k < 40 && working.size; k++) await new Promise(r => setTimeout(r, 250)); }
  };
}
module.exports = { createLures, EMPTY };
