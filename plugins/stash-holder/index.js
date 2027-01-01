// TorikBot Stash holder: a bot waits, logged off, in each of your stashes. It lists what is in the
// chests, logs on when you want something out of them, and looks now and then whether somebody found
// the place. See README.md.
const stores = require("./src/store"), chestsOf = require("./src/chests");
const { attach } = require("./src/guard"), { createTrip } = require("./src/trip");
const { ask, fail, sleep } = require("./src/util");
const NAME = "stash-holder", TARGETS = ["me", "chest", "bring", "storage"];
let shutdown = async () => {};

module.exports = {
  name: NAME,
  description: "Bots that wait logged off in your stashes: they list what is in the chests, bring you what you ask for, and check whether a stash was found.",
  apiVersion: 1,
  init(ctx) {
    const visit = ctx.bots.visit, leave = ctx.bots.leave;
    if (!visit || !leave || !ctx.lib?.items) throw new Error("needs TorikBot core rc.125 or newer");
    const store = stores.create(ctx.db), live = new Map(), trips = new Map();   // bot id -> { bot, guard, chests }, stash id -> trip
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {}; shared.jobs = shared.jobs || {};
    const info = id => ctx.bots.list().find(b => b.id === id), nameOf = id => info(id)?.name || `bot ${id}`;
    const log = (level, text) => ctx.log(level, text);
    const tripOf = botId => { const s = store.ofBot(botId); return (s && trips.get(s.id)) || null; };
    let trustedAt = 0, trustedNow = new Set(), sweep = null, closing = false;
    function trusted() { if (Date.now() - trustedAt > 10000) { trustedAt = Date.now(); trustedNow = new Set(ask(() => ctx.db.prepare("SELECT name FROM trusted_players").all().map(r => r.name.toLowerCase()), [])); } return trustedNow; }
    const ours = () => new Set([...live.values()].map(c => String(c.bot.username || "").toLowerCase()).concat(ctx.bots.list().map(b => String(b.username).toLowerCase())));

    ctx.bots.onConnect((bot, { id }) => {
      const c = { bot, guard: null, chests: null };
      // Once Mineflayer has put its functions on the bot, and before it is in the world.
      const ready = () => { if (c.guard) return; c.guard = attach(bot, { id, store, info: () => info(id), trip: () => tripOf(id), trusted, bots: ours, log: (level, text) => log(level, `[${nameOf(id)}] Stash holder: ${text}`) });
        c.chests = chestsOf.create(bot, { goals: ctx.bot.goals, check: () => { if (live.get(id) !== c) throw new Error("the connection was lost"); c.check?.(); } }); live.set(id, c); };
      if (typeof bot.chat === "function" && bot.inventory) ready(); else bot.once("login", ready);
      bot.once("end", () => { if (live.get(id) === c) live.delete(id); });
    });
    // A stash's bot stays out of the game until its next trip, and out of every other job.
    ctx.bots.stayOut?.(id => !!store.ofBot(id));
    ctx.bots.secretPlaces?.(() => [...store.stashes().map(s => s.place), ...[...trips.values()].map(t => live.get(t.botId)?.bot.entity?.position)].filter(Boolean).map(p => ({ x: p.x, z: p.z, r: 160 })));   // also where a bot is just being brought
    shared.jobs[NAME] = { label: "Stash holder", kind: "ongoing", has: id => !!store.ofBot(id), busy: id => !!tripOf(id), progress: id => ({ fine: true, doing: tripOf(id) ? "on a trip" : "waits in its stash" }) };
    ctx.bots.addRole?.(b => store.ofBot(b.id) ? NAME : null);
    ctx.bots.addStorageBotVeto?.((from, to) => store.ofBot(to) ? "That bot waits in a stash. Take it off the Stashes page first." : null);
    ctx.bots.addStorageHelperVeto?.((id, on) => on && store.ofBot(id) ? "That bot waits in a stash. Take it off the Stashes page first." : null);
    const otherJob = id => {
      const c = shared.controller, no = c?.allows && ask(() => c.allows(id, NAME)); if (no) return no;
      for (const [name, j] of Object.entries(shared.jobs)) if (name !== NAME && ask(() => j.has(id), false)) return `That bot is busy with ${j.label || name}. Stop that first.`;
      return null;
    };
    const refuses = (id, stashId = null) => {
      if (!info(id)) return "No such bot";
      if (ctx.bots.isStorageBot?.(id)) return "A storage bot can't wait in a stash. Use another bot.";
      const s = store.ofBot(id); if (s && s.id !== stashId) return `That bot waits in ${s.name} already`;
      if (s) return null;
      return ask(() => { ctx.bots.mainStorageOnly?.(id); return null; }, "That bot belongs to another storage") || otherJob(id);
    };
    // Our bots that stand at chests that take items, the storage bots first.
    const hosts = not => [...live].filter(([id, c]) => id !== not && !store.ofBot(id) && c.bot.entity && !c.bot.torikAlone?.() && !c.bot.torikHold && ask(() => shared.homeDump?.chestsNear?.(c.bot, 48).length > 0, false))
      .sort(([a], [b]) => (ctx.bots.isStorageBot?.(b) ? 1 : 0) - (ctx.bots.isStorageBot?.(a) ? 1 : 0)).map(([id, c]) => ({ id, bot: c.bot }));

    const need = id => { const s = store.stash(id); if (!s) throw fail(404, "No such stash"); return s; };
    function start(stashId, kind, extra = {}) {
      const s = need(stashId); if (closing) throw fail(409, "TorikBot is stopping");
      if (trips.has(s.id)) throw fail(409, `The bot of ${s.name} is on a trip already`);
      if (s.botId == null || !info(s.botId)) throw fail(409, `${s.name} has no bot. Pick one`);
      if (!store.config().owners.length && kind === "call") throw fail(409, "Enter your player name first (Settings on this page)");
      const t = createTrip({ kind, stashId: s.id, store, bots: { list: ctx.bots.list, visit, leave }, live, goals: ctx.bot.goals, hosts, shared: () => shared, changed: () => {}, scale: ctx.stashScale, ...extra });
      trips.set(s.id, t);
      log("info", `[${nameOf(s.botId)}] Stash holder: ${{ call: "logging on to be brought to a stash", check: "logging on to check its stash", fetch: "logging on to get items", back: "logging on to put things back" }[kind]}`);
      t.done = t.run().then(r => { log(r.ok ? "info" : "warn", `[${nameOf(s.botId)}] Stash holder: ${r.message}`); return r; }, e => { log("error", `[${nameOf(s.botId)}] Stash holder: ${require("./src/util").reasonOf(e)}`); return { ok: false, message: "It failed" }; })
        .finally(() => { if (trips.get(s.id) === t) trips.delete(s.id); nextRequest(s.id); });
      return t;
    }
    // ---- Requests: one trip after the other for each stash.
    function nextRequest(stashId) {
      if (closing || trips.has(stashId) || (sweep && sweep.list.some(x => x.id === stashId && x.status === "waiting"))) return;
      const r = store.requests().reverse().find(r => r.stashId === stashId && r.status === "waiting"); if (!r) return;
      store.setRequest(r.id, { status: "running" });
      try { start(stashId, "fetch", { request: r }); } catch (e) { store.setRequest(r.id, { status: "failed", message: e.message }); nextRequest(stashId); }
    }
    function targetOf(s, input) {
      const to = input?.to ?? "me"; if (!TARGETS.includes(to)) throw fail(400, "Pick where the items go");
      if ((to === "me" || to === "bring") && !store.config().owners.length) throw fail(400, "Enter your player name first (Settings on this page)");
      if ((to === "bring" || to === "storage") && !s.options.returnCommand) throw fail(400, `${s.name} needs a command that brings its bot back (Edit) before the bot can leave the stash`);
      if (to === "storage" && !s.options.connected) throw fail(400, `${s.name} isn't connected to your storage`);
      if (to !== "chest") return { to };
      const c = input.chestId != null ? store.chest(Number(input.chestId)) : s.options.output && store.chests(s.id).find(c => ["x", "y", "z"].every(k => c[k] === s.options.output[k]));
      if (c && c.stash_id === s.id) return { to, chest: { x: c.x, y: c.y, z: c.z } };
      if (input.chestId == null && s.options.output) return { to, chest: s.options.output };
      throw fail(400, "Pick the output chest");
    }
    function request({ items, stashId, to, chestId }) {
      const wanted = (Array.isArray(items) ? items : []).slice(0, 30).map(i => ({ fingerprint: String(i.fingerprint || ""), quantity: Math.floor(Number(i.quantity)) }));
      if (!wanted.length || wanted.some(i => !/^[a-f0-9]{64}$/.test(i.fingerprint) || !(i.quantity > 0) || i.quantity > 1e6)) throw fail(400, "Pick an item and how many");
      const s = need(stashId), target = targetOf(s, { to, chestId }), out = target.chest, list = [];
      for (const i of wanted) {
        const there = store.where(s.id, i.fingerprint).filter(r => !out || r.x !== out.x || r.y !== out.y || r.z !== out.z).reduce((n, r) => n + r.count, 0);
        if (!there) throw fail(409, `${store.label(i.fingerprint)} isn't in ${s.name} any more`);
        list.push({ ...i, quantity: Math.min(i.quantity, there), name: store.label(i.fingerprint) });
      }
      const id = store.addRequest(s.id, list, target); nextRequest(s.id); return id;
    }
    // ---- Check stashes: one bot after the other, with the usual gaps between log-ins.
    async function runSweep(w) {
      const gap = () => ctx.sweepGap ?? 5000 + Math.random() * 10000;
      for (const e of w.list) {
        if (w.stopped) { e.status = "stopped"; continue; }
        if (w.list[0] !== e) await sleep(gap());
        if (w.stopped) { e.status = "stopped"; continue; }
        const running = trips.get(e.id); if (running) await running.done;
        try { e.status = "running"; const r = await start(e.id, "check").done; e.status = r.ok ? r.report?.signs?.length ? "changed" : "fine" : "failed"; e.message = r.message; }
        catch (err) { e.status = "failed"; e.message = err.message; }
      }
      w.finished = Date.now(); for (const e of w.list) nextRequest(e.id);
    }
    function checkAll() {
      if (sweep && !sweep.finished) throw fail(409, "The stashes are being checked already");
      const list = store.stashes().filter(s => s.place && s.botId != null).sort((a, b) => String(a.checkedAt || "") < String(b.checkedAt || "") ? -1 : 1).map(s => ({ id: s.id, name: s.name, status: "waiting", message: "" }));
      if (!list.length) throw fail(409, "There is no stash to check yet");
      sweep = { started: Date.now(), finished: null, stopped: false, list }; sweep.done = runSweep(sweep).catch(e => log("warn", `Stash holder: ${e.message}`));
    }

    // ---- What the page sees. Places only through /place, so that nothing else hands them out.
    const phaseOf = t => t && ({ kind: t.kind, phase: t.phase, detail: t.detail, note: t.note || "", needsYou: t.needsYou, read: t.read, total: t.total, requestId: t.requestId, startedAt: t.startedAt });
    const stashView = s => { const carrying = Object.values(s.state.carrying || {}).reduce((a, b) => a + b, 0), b = info(s.botId);
      return { id: s.id, name: s.name, botId: s.botId, bot: b?.name || null, online: b?.state?.status === "online", connected: !!s.options.connected, returnCommand: s.options.returnCommand || "", hasOutput: !!s.options.output, placed: !!s.place, away: !!s.state.away,
        signs: s.state.signs || [], carrying, checkedAt: s.checkedAt, ...store.stats(s.id), trip: phaseOf(trips.get(s.id)), last: store.visits(s.id, 1)[0] || null }; };
    const requestView = r => ({ ...r, target: r.target.to, stash: store.stash(r.stashId)?.name || "", items: r.items.map(i => ({ fingerprint: i.fingerprint, name: i.name, quantity: i.quantity, got: i.got || 0, given: i.given || 0 })) });
    const view = () => ({ settings: store.config(), stashes: store.stashes().map(stashView), requests: store.requests().slice(0, 20).map(requestView),
      sweep: sweep && { finished: sweep.finished, stopped: sweep.stopped, list: sweep.list }, bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, username: b.username, refused: refuses(b.id) })), storage: hosts(null).length > 0 });
    const options = (body, old = {}) => {
      const out = {};
      if (body.connected !== undefined) out.connected = !!body.connected;
      if (body.returnCommand !== undefined) out.returnCommand = store.command(body.returnCommand, "The command back to the stash", { empty: true });
      if (body.outputChestId !== undefined) { const c = body.outputChestId ? store.chest(Number(body.outputChestId)) : null; if (body.outputChestId && (!c || c.stash_id !== old.id)) throw fail(400, "No such chest"); out.output = c ? { x: c.x, y: c.y, z: c.z } : null; }
      return out;
    };
    // "/home stash" goes with "/sethome stash".
    const setHome = (s, on) => { if (!on) return null; if (!s.options.returnCommand) throw fail(400, "Enter the command that brings the bot back, like /home"); return `${store.config().setHomeCommand}${s.options.returnCommand.replace(/^\S+/, "")}`.trim(); };
    const handle = (fn, body = view) => async (req, res) => { try { const out = await fn(req.params?.id, req.body || {}, req); res.json(out === undefined ? body() : out); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const running = id => { const t = trips.get(need(id).id); if (!t) throw fail(409, "That bot isn't on a trip"); return t; };
    const idle = id => { const s = need(id); if (trips.has(s.id)) throw fail(409, "Stop its trip first"); return s; };

    const h = ctx.http, at = "/stash-holder";
    h.get(at, handle(() => {}));
    h.get(`${at}/items`, handle((_, __, req) => {
      const q = req.query || {}, connected = String(q.connected || "") === "1", one = q.stash ? [Number(q.stash)] : null;
      const r = store.search({ q: String(q.q || "").slice(0, 200), stashIds: connected ? store.stashes().filter(s => s.options.connected).map(s => s.id) : one, page: q.page, size: Math.min(250, Number(q.size) || 100) });
      const names = new Map(store.stashes().map(s => [s.id, s.name])); for (const i of r.items) for (const s of i.stashes) s.name = names.get(s.id) || ""; return r;
    }));
    h.put(`${at}/settings`, handle((_, body) => { store.setConfig(body); }));
    h.post(`${at}/check-all`, handle(() => checkAll()));
    h.post(`${at}/stop-all`, handle(() => { if (sweep) { sweep.stopped = true; for (const e of sweep.list) if (e.status === "running") trips.get(e.id)?.stop(); } }));
    h.post(`${at}/requests`, handle((_, body) => { request(body); }));
    h.post(`${at}/requests/:id/stop`, handle(id => { const r = store.request(Number(id)); if (!r) throw fail(404, "No such request"); if (r.status === "waiting") store.setRequest(r.id, { status: "stopped", message: "Stopped" }); else if (r.status === "running") trips.get(r.stashId)?.stop(); }));
    h.post(`${at}/stashes`, handle((_, body) => {
      const botId = Number(body.botId), no = refuses(botId); if (no) throw fail(409, no);
      if (!store.config().owners.length) throw fail(400, "Enter your player name first (Settings on this page)");
      const opt = options(body); if (body.setHome) setHome({ options: opt }, true);
      const id = store.addStash({ name: body.name, botId, options: opt }); ctx.bots.rolesChanged?.();
      start(id, "call", { setHome: setHome(store.stash(id), body.setHome) });
    }));
    h.get(`${at}/stashes/:id`, handle(id => { const s = need(id), out = s.options.output; return { ...stashView(s), visits: store.visits(s.id),
      list: store.chests(s.id).map((c, n) => ({ id: c.id, number: n + 1, title: c.title, block: c.block, slots: c.slots, used: c.used, readAt: c.read_at, problem: c.problem, output: !!out && c.x === out.x && c.y === out.y && c.z === out.z, away: s.place ? Math.round(Math.hypot(c.x - s.place.x, c.y - s.place.y, c.z - s.place.z)) : null })) }; }));
    h.get(`${at}/stashes/:id/place`, handle(id => { const s = need(id); return { place: s.place, chests: store.chests(s.id).map(c => ({ id: c.id, x: c.x, y: c.y, z: c.z })) }; }));
    h.put(`${at}/stashes/:id`, handle((id, body) => {
      const s = need(id), patch = { options: options(body, s) }; if (body.name !== undefined) patch.name = body.name;
      if (body.botId !== undefined && Number(body.botId) !== s.botId) {
        idle(id); const no = refuses(Number(body.botId), s.id); if (no) throw fail(409, no);
        if (Object.keys(s.state.carrying || {}).length) throw fail(409, "Its bot still carries things from the stash. Put them back first");
        patch.botId = Number(body.botId); patch.state = { away: true };
      }
      store.update(s.id, patch); ctx.bots.rolesChanged?.();
    }));
    h.delete(`${at}/stashes/:id`, handle(id => { store.removeStash(idle(id).id); ctx.bots.rolesChanged?.(); }));
    h.post(`${at}/stashes/:id/call`, handle((id, body) => { const s = need(id), no = refuses(s.botId, s.id); if (no) throw fail(409, no); start(s.id, "call", { setHome: setHome(s, body.setHome) }); }));
    h.post(`${at}/stashes/:id/check`, handle(id => { const s = need(id); if (!s.place) throw fail(409, "Bring the bot to this stash first"); start(s.id, "check"); }));
    h.post(`${at}/stashes/:id/back`, handle(id => { start(need(id).id, "back"); }));
    h.post(`${at}/stashes/:id/here`, handle(id => { running(id).here(); }));
    h.post(`${at}/stashes/:id/ask`, handle(id => { running(id).ask(); }));
    h.post(`${at}/stashes/:id/stop`, handle(id => { running(id).stop(); }));
    h.post(`${at}/stashes/:id/ok`, handle(id => { store.update(need(id).id, { state: { signs: [] } }); }));

    shutdown = async () => { closing = true; if (sweep) sweep.stopped = true; const all = [...trips.values()]; for (const t of all) t.stop("TorikBot stopped"); await Promise.race([Promise.all(all.map(t => t.done)), sleep(8000)]); };
  },
  shutdown: () => shutdown()
};
