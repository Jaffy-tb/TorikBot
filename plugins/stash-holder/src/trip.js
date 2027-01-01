// One trip of a stash's bot: it logs on, does what it came for and logs off again where it stands.
//   call   you bring it to the stash, it lists the chests
//   check  it reads the chests again and says what changed
//   fetch  it takes what you asked for and hands it over
//   back   it puts back what it still carries from a trip that was cut short
// A lost connection doesn't end a trip: the bot comes back by itself and goes on. Anything else does.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const { createRun, Interrupt, ask, reasonOf, count, sleep, fail } = require("./util");
const chestsOf = require("./chests"), around = require("./around"), { fill } = require("./guard");
const HOUR = 60 * 60000, HURT = 10, LOGIN_MS = 5 * 60000, SIGN_IN_MS = 15 * 60000, LOST_TIMES = 5;
const worldOf = b => lib("teleport").worldOf(b) || "overworld";
const sum = m => [...m.values()].reduce((a, b) => a + b, 0);

// o: { kind, stashId, store, bots: ctx.bots, live: id -> { bot, guard }, goals, request, hosts(): our bots at the storage, shared, log, changed(), setHome, scale }
function createTrip(o) {
  const { store, kind } = o, id = o.stashId, botId = store.stash(id).botId, S = () => store.stash(id) || {}, cfg = () => store.config(), scale = o.scale ?? 1;
  const started = Date.now(), min = m => m * 60000 * scale;
  const t = { id, botId, kind, requestId: o.request?.id || null, phase: "login", detail: "", read: 0, total: 0, atStorage: false, startedAt: started, needsYou: null };
  let conn = null, inStash = false, leavingTeleport = 0, here = false, openForOwner = false, fatal = null;
  const seen = new Set(), done = new Map();   // players nobody knows; chest id -> read in this trip
  let cargo = new Map(Object.entries(S().state.carrying || {}));   // what it holds for somebody: fingerprint -> count
  const info = () => o.bots.list().find(b => b.id === botId), bot = () => conn?.bot;
  const set = (phase, detail = "", needsYou = null) => { t.phase = phase; t.detail = detail; t.needsYou = needsYou; o.changed(); };
  t.say = text => { t.note = text; o.changed(); };
  t.letsIn = () => openForOwner; t.accepted = () => { leavingTeleport = Date.now(); };
  t.stop = why => run.stop(why); t.here = () => { if (t.phase !== "waiting") throw fail(409, "The bot isn't waiting to be told that right now"); here = true; };
  t.ask = () => { if (!openForOwner || !conn) throw fail(409, "The bot isn't waiting for you right now"); const n = conn.guard.ownerOnline(); if (!n) throw fail(409, "None of the players on your list is on the server"); leavingTeleport = Date.now(); conn.guard.send(fill(cfg().askCommand, n)); t.say(`Asked ${n} to let it teleport over. Accept it in the game.`); };

  const run = createRun(() => {
    if (fatal) return fatal;
    if (Date.now() - started > (kind === "fetch" ? 2 : 1.5) * HOUR) return { kind: "time", detail: "it took too long" };
    if (!conn) return null;   // not in the game yet: login() watches that itself
    if (o.live.get(botId) !== conn || !conn.bot.entity) return info()?.state?.enabled === false ? { kind: "stop", detail: "the bot was logged off" } : { kind: "gone", detail: "the connection was lost" };
    if (t.phase === "waiting") return null;
    if (conn.bot.health > 0 && conn.bot.health <= HURT && conn.bot.health < conn.health - 0.5) return { kind: "hurt", detail: "the bot got hurt" };
    const trouble = conn.guard.inTrouble(); if (trouble) return trouble;
    if (inStash) { const who = conn.guard.strangers(); for (const n of who) seen.add(n); if (who.length && cfg().leaveOnStranger) return { kind: "stranger", detail: "a player it doesn't know was near" }; }
    return null;
  });
  const wait = ms => run.race(sleep(ms * scale));
  const saveCargo = () => { for (const [f, n] of cargo) if (n <= 0) cargo.delete(f); store.update(id, { state: { carrying: cargo.size ? Object.fromEntries(cargo) : null } }); };
  const addCargo = (m, sign = 1) => { for (const [f, n] of m) cargo.set(f, (cargo.get(f) || 0) + sign * n); saveCargo(); };
  const C = () => conn.chests;
  // Before things move between the bot and a chest or a player: what it has on it now, so that a broken connection or a restart in the middle loses count of nothing.
  let backing = false;
  function bookMark() {
    const mark = S().state?.mark; if (!mark) return; const has = C().carried(), more = new Map(), less = new Map();
    for (const f of new Set([...has.keys(), ...Object.keys(mark)])) { const d = (has.get(f) || 0) - (mark[f] || 0); if (d > 0) more.set(f, d); else if (d < 0 && cargo.has(f)) less.set(f, Math.min(-d, cargo.get(f))); }
    store.update(id, { state: { mark: null } });
    if (more.size) took(more); if (less.size) { if (backing) addCargo(less, -1); else handed(less); }
  }
  async function moving(fn) {
    store.update(id, { state: { mark: Object.fromEntries(C().carried()) } });
    let work = null;
    try { work = fn(); const r = await run.race(work); store.update(id, { state: { mark: null } }); return r; }
    catch (e) {
      if (!(e instanceof Interrupt)) bookMark();
      else if (e.kind !== "gone" && e.kind !== "died") await Promise.race([Promise.resolve(work).catch(() => {}), sleep(1500)]);   // the chest closes first; booked before it logs off
      throw e;
    }
  }
  const place = () => S().place, dist = p => { const m = bot().entity.position; return Math.hypot(m.x - p.x, m.y - p.y, m.z - p.z); };
  const atPlace = () => { const p = place(); return !!p && !!bot()?.entity && worldOf(bot()) === p.dimension && dist(p) <= cfg().radius + 24; };

  async function login() {
    conn = null; inStash = false; set("login", info()?.state?.status === "online" ? "" : "Logging on");
    o.bots.visit(botId);
    const from = Date.now(); let offline = 0;
    for (;;) {
      await run.race(sleep(250));
      const b = info(), c = o.live.get(botId), st = b?.state || {};
      if (!b) throw new Error("The bot was removed");
      if (st.refused) throw new Error("The server turned the bot away. Its card on the Bots page says why.");
      if (st.enabled === false && Date.now() - from > 1000) throw new Interrupt("stop", "the bot was logged off");
      if (st.status === "needs_configuration") throw new Error("The bot can't log on: see its card on the Bots page");
      if (st.status === "online" && c?.bot.entity) { conn = c; c.check = run.check; break; }
      const signIn = st.status === "awaiting_sign_in"; if (signIn && !t.needsYou) set("login", "Sign this bot in to Microsoft on the Bots page", "signin");
      if (st.status === "offline") offline++;
      if (Date.now() - from > (signIn ? SIGN_IN_MS : LOGIN_MS)) throw new Error("The bot didn't get into the server");
    }
    set("login", "Looking around"); await settle();
    conn.bot.once("death", () => { if (!fatal) fatal = { kind: "died", detail: "the bot died" }; });
    ask(() => o.shared().combat?.setOverride?.(botId, "stash-holder", { escapePlayers: false, auraNeverNames: cfg().owners }));
    conn.health = conn.bot.health > 0 ? conn.bot.health : 20;
    // What moved while the connection broke, then: only what is really there counts as carried.
    bookMark(); const has = C().carried();
    for (const [f, n] of cargo) cargo.set(f, Math.min(n, has.get(f) || 0)); saveCargo();
  }
  async function settle() {
    const b = bot(); try { await run.race(Promise.race([Promise.resolve(b.waitForChunksToLoad?.()).catch(() => {}), sleep(10000 * scale)])); } catch (e) { if (e instanceof Interrupt) throw e; }
    for (let i = 0; i < 20 && b.entity?.onGround === false; i++) await wait(250);
    await wait(800);
  }
  // Where the bot should be: at its stash, or back there with the command you gave for it.
  async function toStash() {
    if (!place()) throw Object.assign(new Error("This stash has no place yet: bring the bot to it first"), { away: true });
    if (!atPlace() && S().options.returnCommand) { set("travel", "Going back to the stash"); await teleport(S().options.returnCommand); }
    if (!atPlace()) throw Object.assign(new Error("The bot isn't at this stash any more. Press \"Bring the bot here\" and teleport it back"), { away: true });
    if (S().state.away) store.update(id, { state: { away: false } });
    inStash = true; run.check();
  }
  // Sends a command standing still, and waits for the jump. True when it moved.
  async function teleport(cmd, ms = 30000) {
    const b = bot(); await run.race(lib("teleport").standStill(b, { interrupted: run.interrupted }));
    const from = b.entity.position.clone(), world = worldOf(b); conn.guard.send(cmd);
    for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
      if (lib("teleport").missing(b, cmd)) return false;
      if (b.entity.position.distanceTo(from) >= 8 || worldOf(b) !== world) { await settle(); return true; }
    }
    return false;
  }

  // ---- call: you bring it
  async function arrive() {
    let last = bot().entity.position.clone(), world = worldOf(bot()), jumped = 0; const end = Date.now() + min(cfg().waitMinutes);
    openForOwner = true; here = false;
    set("waiting", `Stand in the stash and send ${bot().username} a request to teleport to you (/tpahere ${bot().username}), or press "Ask to teleport to me"`, "bring");
    while (!here) {
      if (Date.now() > end) throw new Error("Nobody brought the bot to the stash in time");
      await wait(250);
      const me = bot().entity.position;
      if (me.distanceTo(last) >= 8 || worldOf(bot()) !== world) jumped = Date.now();
      last = me.clone(); world = worldOf(bot());
      if (jumped && Date.now() - jumped < 20000 && (jumped - leavingTeleport < 90000 || (conn.guard.owner()?.distance ?? 99) < 16)) break;
    }
    openForOwner = false; set("arrived", "Looking around"); await settle();
    const p = bot().entity.position, was = place(), now = { x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z), dimension: worldOf(bot()) };
    // Somewhere else than before: the old list is of no use there.
    if (was && (was.dimension !== now.dimension || Math.hypot(was.x - now.x, was.z - now.z) > cfg().radius * 2)) store.forget(id);
    store.update(id, { place: now, state: { away: false } }); inStash = true;
    if (o.setHome && cfg().setHomeCommand) { await run.race(lib("teleport").standStill(bot(), { interrupted: run.interrupted })); conn.guard.send(o.setHome); await wait(1500); }
  }

  // ---- reading every chest, and what changed since last time
  let before = null;
  async function countAll() {
    set("reading", "Looking for chests"); const p = place(), radius = cfg().radius;
    const found = C().find(p, radius), known = store.chests(id);
    before ||= { chests: known.filter(c => c.read_at).map(c => ({ id: c.id, x: c.x, y: c.y, z: c.z })), totals: new Map(known.filter(c => c.read_at).map(c => [c.id, store.totals([c.id])])), around: store.around(id), first: !known.some(c => c.read_at), known: new Set(known.map(c => c.id)) };
    const at = new Map(known.map(c => [`${c.x},${c.y},${c.z}`, c])), list = [], used = new Set();
    for (const f of found) {
      const row = f.halves.map(h => at.get(h)).find(r => r && !used.has(r.id)) || store.addChest(id, f, f.block); if (!row) continue;
      used.add(row.id); list.push({ ...f, id: row.id, fresh: !!row.read_at && !row.problem });
      for (const h of f.halves) { const other = at.get(h); if (other && other.id !== row.id && !used.has(other.id)) { store.dropChest(other.id); used.add(other.id); } }
    }
    t.gone = known.filter(c => !used.has(c.id) && C().loaded(c) && !C().isChest(c)).map(c => c.id);
    t.total = list.length;
    // Chests it hasn't seen inside go first, so a stash too big for one trip is done in the next; else the nearest.
    const left = list.filter(c => !done.has(c.id)), problems = [];
    while (left.length) {
      left.sort((a, b) => (a.fresh ? 1 : 0) - (b.fresh ? 1 : 0) || dist(a) - dist(b)); const c = left.shift();
      t.read = done.size; set("reading", `Chest ${done.size + 1} of ${t.total}`); run.check();
      try { store.write(c.id, await run.race(C().read(c))); done.set(c.id, true); }
      catch (e) { const why = C().why(e); store.problem(c.id, why); done.set(c.id, false); problems.push(why); }
    }
    t.read = [...done.values()].filter(Boolean).length;
    return report(list, problems.length);
  }
  function report(list, unread) {
    const ok = new Set([...done].filter(([, v]) => v).map(([k]) => k)), was = new Map(), is = new Map(), into = (m, x) => { for (const [f, n] of x) m.set(f, (m.get(f) || 0) + n); };
    const seenBefore = new Set(before.chests.map(c => c.id));
    for (const c of before.chests) if (ok.has(c.id) || t.gone.includes(c.id)) into(was, before.totals.get(c.id));
    for (const c of list) if (ok.has(c.id) && seenBefore.has(c.id)) into(is, store.totals([c.id]));
    const missing = [], added = [];
    for (const f of new Set([...was.keys(), ...is.keys()])) { const d = (is.get(f) || 0) - (was.get(f) || 0); if (d) (d < 0 ? missing : added).push({ name: store.label(f), count: Math.abs(d) }); }
    const by = (a, b) => b.count - a.count; missing.sort(by); added.sort(by);
    const cells = [...list, ...before.chests.filter(c => t.gone.includes(c.id))], view = around.look(bot(), cells, n => chestsOf.KINDS.test(n)), blocks = around.compare(before.around, view);
    const names = Object.entries(blocks.kinds).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => ({ what: k.split(":")[0], name: k.split(":")[1].replace(/_/g, " "), count: n }));
    const r = { read: ok.size, total: list.length, unread, first: before.first, chestsGone: t.gone.length, chestsNew: before.first ? 0 : list.filter(c => !before.known.has(c.id) && ok.has(c.id)).length,
      missing: missing.slice(0, 40), missingItems: missing.reduce((n, x) => n + x.count, 0), added: added.slice(0, 40), addedItems: added.reduce((n, x) => n + x.count, 0),
      blocks: { broken: blocks.broken, placed: blocks.placed, changed: blocks.changed, kinds: names } };
    for (const c of t.gone) store.dropChest(c);
    store.setAround(id, view); store.tidy();
    return r;
  }

  // ---- fetch
  const items = o.request ? o.request.items.map(i => ({ ...i, got: 0, given: 0 })) : [], blocked = new Map(), sources = [];
  const target = o.request?.target || {}, saveItems = () => { if (o.request) store.setRequest(o.request.id, { items }); o.changed(); };
  const outAt = () => target.to === "chest" ? target.chest : null, isOut = c => { const p = outAt(); return !!p && c.x === p.x && c.y === p.y && c.z === p.z; };
  // Where the next of what is missing lies: the nearest chest, loose stacks before shulker boxes.
  function next() {
    let best = null;
    for (const i of items) {
      if (i.got >= i.quantity) continue;
      const rows = store.where(id, i.fingerprint).filter(r => !blocked.has(r.chest_id) && !isOut(r)), loose = rows.filter(r => !r.boxed), use = loose.length ? loose : rows;
      for (const r of use) { const d = dist(r) + (r.boxed ? 1000 : 0); if (!best || d < best.d) best = { d, id: r.chest_id, x: r.x, y: r.y, z: r.z }; }
    }
    return best;
  }
  async function takeFrom(c) {
    const want = new Map(), boxes = [];
    for (const i of items) {
      let need = i.quantity - i.got; if (need <= 0) continue;
      const all = store.where(id, i.fingerprint).filter(r => !isOut(r) && !blocked.has(r.chest_id)), rows = all.filter(r => r.chest_id === c.id), loose = rows.filter(r => !r.boxed).reduce((n, r) => n + r.count, 0);
      if (loose) { const n = Math.min(need, loose); want.set(i.fingerprint, (want.get(i.fingerprint) || 0) + n); need -= n; }
      if (need > 0 && !all.some(r => !r.boxed && r.chest_id !== c.id)) {
        // Whole boxes: the smallest one that is enough, else the fullest first.
        const inBoxes = rows.filter(r => r.boxed && !boxes.some(b => b.slot === r.slot)).sort((a, b) => a.count - b.count);
        while (need > 0 && inBoxes.length) { const k = inBoxes.findIndex(r => r.count >= need), r = inBoxes.splice(k < 0 ? inBoxes.length - 1 : k, 1)[0]; boxes.push({ slot: r.slot, fingerprint: store.boxAt(c.id, r.slot), of: i, count: r.count }); need -= r.count; }
      }
    }
    boxesHere = boxes; store.problem(c.id, "the connection broke while it was open");   // reading it afterwards clears this
    let r; try { r = await moving(() => C().take(c, want, boxes)); }
    catch (e) { const why = C().why(e); blocked.set(c.id, why); store.problem(c.id, why); return 0; }
    store.write(c.id, r.after); sources.unshift(c); took(r.got, boxes); return sum(r.got);
  }
  // Books what came to the bot under what was asked for.
  let boxesHere = [];
  function took(m, boxes = boxesHere) {
    addCargo(m); const got = new Map(m);
    for (const b of boxes) { const n = got.get(b.fingerprint) || 0; if (n > 0) { got.set(b.fingerprint, n - 1); b.of.got += b.count; b.of.boxes = [...(b.of.boxes || []), b.fingerprint]; b.of.boxCounts = { ...b.of.boxCounts, [b.fingerprint]: b.count }; } }
    for (const i of items) { const n = Math.min(got.get(i.fingerprint) || 0, i.quantity - i.got); if (n > 0) { i.got += n; got.set(i.fingerprint, got.get(i.fingerprint) - n); } }
    saveItems();
  }
  // Books what left the bot as handed over.
  function handed(m) {
    addCargo(m, -1); const left = new Map(m);
    for (const i of items) {
      for (const f of [...(i.boxes || [])]) if ((left.get(f) || 0) > 0) { left.set(f, left.get(f) - 1); i.boxes.splice(i.boxes.indexOf(f), 1); i.given += i.boxCounts[f]; }
      const n = Math.min(left.get(i.fingerprint) || 0, i.got - i.given); if (n > 0) { i.given += n; left.set(i.fingerprint, left.get(i.fingerprint) - n); }
    }
    saveItems();
  }
  async function toOwner({ bring = false } = {}) {
    const end = Date.now() + min(cfg().waitMinutes); let tried = 0, walked = 0;
    openForOwner = true;
    try {
      while (cargo.size) {
        const who = conn.guard.owner();
        if (!who || who.distance > 5) {
          if (Date.now() > end) throw new Error(who ? "It couldn't get to you" : "You didn't come in time");
          set("handover", bring ? "Waiting for you to accept its teleport request" : `Ready. Teleport to it: /tpa ${bot().username}`, bring ? "accept" : "come");
          if (who && who.distance <= 40 && Date.now() - walked > 5000) { walked = Date.now(); const p = who.entity.position; try { await run.race(lib("hands").walker(bot())(new o.goals.GoalNear(p.x, p.y, p.z, 2), "you", 20000)); } catch (e) { C().why(e); } }
          await wait(400); continue;
        }
        set("handover", `Giving it to ${who.name}`); await wait(700);
        const out = await moving(() => C().toss(cargo, () => who.entity.position?.offset(0, 1.4, 0))); handed(out);
        if (cargo.size && ++tried >= 6) throw new Error("The items kept coming back to the bot: make room and stand a little away from it");
        if (cargo.size) await wait(2500);
      }
      // What was thrown can land back on the bot when nobody has room for it.
      await wait(2500);
    } finally { openForOwner = false; }
  }
  async function toChest() {
    set("handover", "Putting it into the output chest"); const c = outAt(), row = store.chests(id).find(isOut);
    let r; try { r = await moving(() => C().put(c, cargo)); } catch (e) { throw new Error(`The output chest didn't open: ${C().why(e)}`); }
    if (row) store.write(row.id, r.after); handed(r.put);
    if (cargo.size) throw new Error("The output chest is full");
  }
  async function over(cmd, answer, near) {   // away with a teleport request, and what to do there
    if (!S().options.returnCommand) throw new Error("Give this stash a command that brings the bot back first");
    const b = bot(); await run.race(lib("teleport").standStill(b, { interrupted: run.interrupted }));
    inStash = false; const from = b.entity.position.clone(), world = worldOf(b); conn.guard.send(cmd); await answer?.();
    for (const end = Date.now() + (near ? min(cfg().waitMinutes) : 40000); ; await wait(250)) {
      if (b.entity.position.distanceTo(from) >= 8 || worldOf(b) !== world) break;
      if (Date.now() > end || lib("teleport").missing(b, cmd)) { inStash = true; throw new Error(near ? "You didn't accept its teleport request in time" : "It couldn't teleport to your storage"); }
    }
    store.update(id, { state: { away: true } }); await settle();
  }
  async function home() {
    if (atPlace()) { inStash = true; return; }
    for (let i = 0; i < 3; i++) { set("travel", "Going back to the stash"); if (i) await wait(5000); await teleport(S().options.returnCommand); if (atPlace()) { store.update(id, { state: { away: false } }); inStash = true; return; } }
    throw Object.assign(new Error(`${S().options.returnCommand} didn't bring the bot back to the stash. Teleport it there`), { away: true });
  }
  async function toMe() {
    const n = conn.guard.ownerOnline(); if (!n) throw new Error("None of the players on your list is on the server");
    set("handover", `Waiting for ${n} to accept its teleport request`, "accept"); let bad = null;
    await over(fill(cfg().askCommand, n), null, true);
    try { await toOwner({ bring: true }); } catch (e) { if (e instanceof Interrupt) throw e; bad = e; }
    await home(); if (bad) throw bad;
  }
  async function toStorage() {
    const host = o.hosts(botId)[0]; if (!host) throw new Error("None of your bots is online at the storage chests, so there is nobody to let it in");
    set("handover", "Teleporting to your storage"); let bad = null;
    await over(fill(cfg().askCommand, host.bot.username), async () => { await wait(1500); if (host.bot.entity) lib("teleport").send(host.bot, fill(cfg().acceptCommand, bot().username)); });
    t.atStorage = true;
    try {
      set("handover", "Putting it into your storage"); const had = C().carried();
      await run.race(o.shared().homeDump.dumpHere(bot(), { dump: i => cargo.has(C().fp(i)), say: () => {}, check: run.check }));
      const now = C().carried(), out = new Map(); for (const [f, n] of cargo) { const d = Math.min(n, (had.get(f) || 0) - (now.get(f) || 0)); if (d > 0) out.set(f, d); }
      handed(out); if (cargo.size) bad = new Error("Your storage took only part of it");
    } catch (e) { if (e instanceof Interrupt) throw e; bad = new Error(`Your storage chests didn't take it: ${reasonOf(e)}`); }
    finally { t.atStorage = false; }
    await home(); if (bad) throw bad;
  }
  const deliver = () => ({ me: toOwner, chest: toChest, bring: toMe, storage: toStorage })[target.to]();
  async function fetch() {
    for (;;) {
      run.check(); const c = next(); if (!c) break;
      if (C().room() < 1) { if (!cargo.size) throw new Error("The bot's inventory is full of its own things. Empty it first"); await deliver(); if (C().room() < 1) throw new Error("The bot's inventory stayed full"); continue; }
      set("taking", items.filter(i => i.got < i.quantity).map(i => `${(i.quantity - i.got).toLocaleString("en-US")} ${i.name}`).slice(0, 3).join(", "));
      const n = await takeFrom(c);
      // Opened but nothing came: the list was behind (it's right now), or the bot has no room for a new kind.
      if (!n && !blocked.has(c.id)) { t.dry = (t.dry || 0) + 1; if (t.dry > 25 || (t.dryAt === c.id && ++t.drySame > 2)) blocked.set(c.id, "nothing came out of it"); else if (t.dryAt !== c.id) { t.dryAt = c.id; t.drySame = 0; } }
      else t.dryAt = null;
    }
    if (cargo.size) await deliver();
  }
  // Back into the chests it came from, or any with room.
  async function putBack() {
    if (!cargo.size) return true;
    backing = true; try { return await putBackNow(); } finally { if (!run.interrupted()) backing = false; }
  }
  async function putBackNow() {
    set("back", "Putting back what nobody took"); const tried = new Set(), all = store.chests(id).filter(c => c.read_at && !c.problem && !isOut(c));
    const order = [...sources.map(s => all.find(c => c.id === s.id)), ...all.filter(c => (c.used || 0) < (c.slots || 27)).sort((a, b) => dist(a) - dist(b)), ...all].filter(Boolean);
    for (const c of order) {
      if (!cargo.size || tried.size >= 15) break; if (tried.has(c.id)) continue; tried.add(c.id);
      try { const r = await moving(() => C().put(c, cargo)); store.write(c.id, r.after); addCargo(r.put, -1); } catch (e) { C().why(e); }
    }
    return !cargo.size;
  }

  async function work() {
    await login();
    if (kind === "call") { if (!t.arrived) { await arrive(); t.arrived = true; } else await toStash(); return { report: await countAll() }; }
    await toStash();
    if (cargo.size && !t.begun) { await putBack(); }
    t.begun = true;
    if (kind === "check") return { report: await countAll() };
    if (kind === "fetch") { let bad = null; try { await fetch(); } catch (e) { if (e instanceof Interrupt || e.away) throw e; bad = e; } if (cargo.size) await putBack(); return { bad }; }
    return { bad: cargo.size ? new Error("There was no room to put everything back") : null };
  }
  // Runs to the end and never throws: -> { ok, message, report }
  t.run = async () => {
    run.begin(); let out = null, err = null, lost = 0;
    try {
      for (;;) {
        try { out = await work(); break; }
        catch (e) { if (!(e instanceof Interrupt) || e.kind !== "gone" || ++lost > LOST_TIMES) { err = e; break; } openForOwner = false; t.atStorage = false; set("login", "The connection was lost; it comes back by itself"); }
      }
      // Calmly done: it logs off from the spot you put it on.
      if (!err && conn && place() && atPlace() && dist(place()) > 2) { set("leaving", "Going back to its spot"); try { const p = place(); await run.race(lib("hands").walker(bot())(new o.goals.GoalNear(p.x, p.y, p.z, 1), "its spot", 20000)); } catch {} }
    } catch (e) { err ||= e; }
    finally {
      run.end(); set("leaving", "Logging off"); openForOwner = false;
      ask(() => o.shared().combat?.clearOverride?.(botId, "stash-holder"));
      if (conn && o.live.get(botId) === conn) { conn.check = null; if (!fatal) ask(() => bookMark()); }
      try { o.bots.leave(botId); } catch {}
    }
    return finish(out, err);
  };
  function finish(out, err) {
    const r = out?.report || {}, state = {}, players = [...seen]; if (players.length) r.players = players.slice(0, 20);
    if (err?.kind === "died") { cargo = new Map(); saveCargo(); state.mark = null; state.away = true; r.died = true; }
    if (err?.away) state.away = true;
    if (err?.kind === "traced") r.traced = true;
    const b = r.blocks || {}, signs = [];
    if (!r.first) {
      if (r.chestsGone) signs.push(`${count(r.chestsGone, "chest")} gone`);
      if (r.missingItems) signs.push(`${count(r.missingItems, "item")} missing`);
      if (b.broken) signs.push(`${count(b.broken, "block")} broken`); if (b.placed) signs.push(`${count(b.placed, "block")} placed`); if (b.changed) signs.push(`${count(b.changed, "block")} changed`);
    }
    if (players.length) signs.push(`${count(players.length, "unknown player")} near`);
    if (r.traced) signs.push("somebody traced the bot"); if (r.died) signs.push("the bot died");
    r.signs = signs;
    const s = store.stash(id); if (!s) return { ok: false, message: "The stash was removed", report: r };
    if (signs.length) state.signs = [...(s.state.signs || []).filter(x => !signs.includes(x.text)), ...signs.map(text => ({ text, at: new Date().toISOString() }))].slice(-12);
    const counted = !!out?.report; store.update(id, { state, ...(counted ? { checkedAt: new Date().toISOString() } : {}) });
    let message;
    if (err) message = err instanceof Interrupt ? { stop: "Stopped", stranger: "Logged off: a player it doesn't know was near", hurt: "Logged off: the bot got hurt", traced: "Logged off: somebody traced the bot's connection", died: "The bot died. What it carried lies there", gone: "The connection was lost too often", time: "Logged off: it took too long" }[err.kind] || err.message : err.message;
    else if (counted) message = `Read ${r.read} of ${count(r.total, "chest")}${r.unread ? `, ${r.unread} it couldn't open` : ""}${r.first ? "" : signs.length ? `. Changed: ${signs.join(", ")}` : ". Nothing was touched"}`;
    else if (kind === "fetch") { const got = items.reduce((n, i) => n + i.given, 0), all = items.reduce((n, i) => n + i.quantity, 0); message = out.bad ? out.bad.message : got >= all ? "Handed over" : got ? `Handed over ${got.toLocaleString("en-US")} of ${all.toLocaleString("en-US")}: the rest isn't there or couldn't be reached` : "Nothing was there any more"; }
    else message = out.bad ? out.bad.message : "Everything is back in the chests";
    if (cargo.size) message += `. The bot still carries ${count(sum(cargo), "item")}`;
    const ok = !err && !out.bad && (kind !== "fetch" || items.every(i => i.given >= i.quantity));
    if (o.request) store.setRequest(o.request.id, { items, status: ok ? "done" : items.some(i => i.given > 0) ? "part" : err?.kind === "stop" ? "stopped" : "failed", message });
    store.addVisit(id, kind, ok, message, r);
    return { ok, message, report: r };
  }
  return t;
}
module.exports = { createTrip };
