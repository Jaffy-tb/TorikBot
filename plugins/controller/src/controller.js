// The controller: which job drives a bot right now, and jobs asking each other for items.
//
// Bots are Strict (one job, exactly what you gave it, never pulled away) or Auto (any number
// of on-demand jobs like Crafting and Smelting, plus at most one ongoing job like Fishing;
// requests pause the ongoing job, run Drop inventory's home dump, do the work, then resume).
//
// Job plugins register in TorikBotShared.jobs[name] = { label, has(id), kind?, pause?(id), resume?(id, {back}) }.
// kind is "ongoing" (runs all the time) or "on-demand" (runs when there's work). An ongoing job
// can share an Auto bot only if it has pause/resume.
//
// Requests: crafting short of an ingredient asks for it (gather it, or smelt it); smelting short
// of fuel asks a gathering bot for coal. Loop guards: a request never asks for an item already
// in its own chain, the chain is at most maxDepth long, an item that just failed isn't asked
// for again during the cooldown, and an open request for the same item is shared. Smelting's
// own keep/all rules only ever ask for fuel, never for their inputs; a smelting order that a
// crafting request started may ask for its input (e.g. raw iron for iron ingots).
const ON_DEMAND = new Set(["crafting", "smelting"]);
const FUELS = ["coal", "charcoal"];

function createController({ store, shared = () => globalThis.TorikBotShared || {}, bots = () => [], botOf = () => null,
  storageBotId = () => null, notify = () => {}, log = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const jobs = () => shared().jobs || {};
  // Cooldowns only count failures since the last restart (the owner: a restart while bug fixing
  // starts clean), or since the item's cooldown was cleared by a manual resend.
  const startedAt = now();
  const cleared = new Map();   // "kind:item" -> time the cooldown was cleared
  const failedAt = r => Date.parse(String(r.updated_at).replace(" ", "T") + (/Z|[+-]\d\d:?\d\d$/.test(r.updated_at) ? "" : "Z"));
  function clearCooldown(kind, item) { for (const k of kind ? [kind] : ["gather", "smelt", "buy"]) cleared.set(`${k}:${item}`, now()); }
  // Every item that requests with this ref asked for (a crafting order's resend).
  function clearCooldownsFor(ref) { for (const r of store.requests(500)) if (r.refs.includes(ref)) clearCooldown(r.kind, r.item); }
  const nameOf = id => bots().find(b => b.id === id)?.name || `bot ${id}`;
  const online = id => !!botOf(id)?.entity;
  // 1.2.1: a bot that another thread runs (core, "Several cores") is in the game too, though this program can't steer it.
  const inGame = b => online(b.id) || b.state?.status === "online";
  const say = (id, text, kind = "info") => { try { notify(id, `Controller: ${text}`, kind); } catch {} };
  const kindOf = (name, j) => j?.kind || (ON_DEMAND.has(name) ? "on-demand" : "ongoing");
  const canPause = j => typeof j?.pause === "function" && typeof j?.resume === "function";

  // Jobs this bot holds right now: [{ name, label, kind, canPause }].
  function jobsOf(id) {
    const out = [];
    for (const [name, j] of Object.entries(jobs())) {
      let has = false; try { has = !!j?.has?.(id); } catch {}
      if (has) out.push({ name, label: j.label || name, kind: kindOf(name, j), canPause: canPause(j) });
    }
    if (store.bot(id).gatherRequests && store.bot(id).mode === "auto") out.push({ name: "gather-requests", label: "Gathering requests", kind: "on-demand", canPause: true });
    return out;
  }
  const mode = id => store.bot(id).mode;

  // null when the bot may take this job too, else the reason it can't.
  function allows(id, job) {
    const j = jobs()[job];
    const label = j?.label || job;
    const others = jobsOf(id).filter(x => x.name !== job);
    if (!others.length) return null;
    if (mode(id) !== "auto") return `That bot is a Strict bot with the ${others[0].label} job. Stop that job first, or switch the bot to Auto on the Controller page to give it more jobs.`;
    const k = job === "gather-requests" ? "on-demand" : kindOf(job, j);
    const ongoing = others.filter(x => x.kind === "ongoing");
    if (k === "ongoing" && ongoing.length) return `That bot already has the ${ongoing[0].label} job, and a bot runs one ongoing job at a time. It can add on-demand jobs (Crafting, Smelting, Gathering requests).`;
    if (k === "ongoing" && !canPause(j)) return `${label} can't be paused for other jobs yet, so it can't share a bot with ${others[0].label}.`;
    if (k === "on-demand") { const stuck = ongoing.find(x => !x.canPause); if (stuck) return `${stuck.label} can't be paused for other jobs yet, so that bot can't take ${label} too.`; }
    return null;
  }

  // ---- Leases: one request drives a bot at a time; the bot's ongoing job waits. ----
  const slots = new Map();   // id -> { lease, queue: [], paused: { name, label, back } | null, resumeTimer }
  const slot = id => { if (!slots.has(id)) slots.set(id, { lease: null, queue: [], paused: null, resumeTimer: null }); return slots.get(id); };
  const within = (p, ms) => { let t; return Promise.race([Promise.resolve(p), new Promise(res => { t = setTimer(res, ms); })]).finally(() => clearTimer(t)); };

  async function acquire(id, owner, { reason = owner, dump = null, from = null } = {}) {
    const s = slot(id);
    if (s.lease) { say(id, `${reason} waits for ${s.lease.reason} to finish`); await new Promise(res => s.queue.push(res)); }
    s.lease = { owner, reason, since: now(), stage: "starting" };
    if (s.resumeTimer) { clearTimer(s.resumeTimer); s.resumeTimer = null; }
    let released = false;
    const lease = { id, owner, reason, release() { if (released) return; released = true; releaseSlot(id); } };
    try {
      if (mode(id) === "auto" || from) {   // from: the job that offered this bot (helper())
        if (!s.paused) {
          const og = jobsOf(id).find(x => x.canPause && (from ? x.name === from : x.kind === "ongoing" && x.name !== owner));
          if (og) {
            const bot = botOf(id);
            const back = bot?.entity?.position?.clone ? bot.entity.position.clone() : null;
            s.lease.stage = `pausing ${og.label}`;
            say(id, `pausing ${og.label} for ${reason}`);
            log("info", `[controller] ${nameOf(id)}: pausing ${og.label} for ${reason}`);
            try { await within(jobs()[og.name].pause(id), 30000); } catch (e) { log("warn", `[controller] pausing ${og.label} failed: ${e.message}`); }
            s.paused = { name: og.name, label: og.label, back };
          }
        }
        const wantDump = dump ?? store.config().dumpFirst;
        const h = shared().homeDump, bot = botOf(id);
        if (wantDump && h?.run && bot?.entity) {
          s.lease.stage = "home dump";
          say(id, `going home to dump before ${reason}`);
          try { await h.run(id, bot, reason); } catch (e) { say(id, `home dump didn't finish (${e.message}); carrying on with ${reason}`, "alert"); }
        }
      }
      s.lease.stage = "working";
      return lease;
    } catch (e) { lease.release(); throw e; }
  }
  function releaseSlot(id) {
    const s = slot(id);
    s.lease = null;
    const next = s.queue.shift();
    if (next) return next();
    if (!s.paused) return;
    const delay = store.config().resumeDelaySeconds * 1000;
    s.resumeTimer = setTimer(() => { s.resumeTimer = null; if (!s.lease) resume(id); }, delay);
  }
  function resume(id) {
    const s = slot(id), p = s.paused; s.paused = null;
    if (!p) return;
    const j = jobs()[p.name];
    let still = false; try { still = !!j?.has?.(id); } catch {}
    if (!still) return;   // the job was stopped meanwhile
    say(id, `back to ${p.label}`);
    log("info", `[controller] ${nameOf(id)}: back to ${p.label}`);
    try { j.resume(id, { back: p.back }); } catch (e) { log("warn", `[controller] resuming ${p.label} failed: ${e.message}`); }
  }
  // A job started while a request drives the bot: it waits and starts when the request ends.
  function hold(id, name) {
    const s = slots.get(id);
    if (!s || !(s.lease || s.queue.length)) return false;
    if (!s.paused) s.paused = { name, label: jobs()[name]?.label || name, back: null };
    return true;
  }
  const busy = id => { const s = slots.get(id); return !!(s && (s.lease || s.queue.length)); };
  const pausedJob = id => slots.get(id)?.paused?.name || null;

  // ---- Requests ----
  const registry = () => { for (const b of bots()) { const r = botOf(b.id)?.registry; if (r) return r; } try { return require("minecraft-data")(process.env.MC_VERSION || "26.1"); } catch { return null; } };
  const gatherable = item => { try { return !!shared().gathering?.canGather?.(item, registry()); } catch { return false; } };
  const smeltable = item => { try { return !!shared().smelting?.inputFor?.(item); } catch { return false; } };
  // How an item is got: blocks that drop it are mined, anything else smelted, else nothing.
  // Crafted building blocks drop themselves, but mining them means breaking someone's build:
  // never send a gathering bot for them.
  const BUILT = /(_planks|_wool|_bricks?|_concrete|_terracotta|_glass|_carpet|_slab|_stairs|_wall|_fence|_door)$|^(glass|bookshelf|crafting_table|furnace|chest|redstone_wire|torch)$/;
  const gets = item => gatherable(item) && !BUILT.test(item) ? "gather" : smeltable(item) ? "smelt" : null;
  // 1.1.0: what bots can't get themselves is bought by the crafting bot, when the Crafting plugin
  // (1.8.0) says it may be: it keeps the limits and does the buying.
  // purpose (1.2.0): "trade" for what villagers get for emeralds, which is never bought; else what it goes into.
  const buys = (item, base, purpose) => { try { return purpose !== "trade" && !!shared().crafting?.wants?.(item, base, purpose); } catch { return false; } };
  const routeFor = (item, purpose) => { const base = gets(item); return buys(item, base, purpose) ? "buy" : base; };
  const whyNotBuy = (item, purpose) => { try { return shared().crafting?.whyNotBuy?.(item, purpose) || ""; } catch { return ""; } };

  const roundUp = n => store.config().roundToStack ? Math.ceil(n / 64) * 64 : n;

  // { ok: true, request } or { ok: false, reason }.
  function request({ kind, item, count, from, ref = null, chain = [], credit = true, purpose }) {
    count = Math.max(1, Math.floor(Number(count) || 0));
    const cfg = store.config();
    const key = `${kind}:${item}`;
    if (!["gather", "smelt", "buy"].includes(kind)) return { ok: false, reason: `unknown request kind ${kind}` };
    if (chain.includes(key)) return { ok: false, reason: `${item} is already being asked for further up this chain (${chain.join(" → ")}); not asking again` };
    if (chain.length >= cfg.maxDepth) return { ok: false, reason: `the request chain is already ${chain.length} long (${chain.join(" → ")}); the limit is ${cfg.maxDepth}` };
    if (kind === "gather" && !shared().gathering?.collect) return { ok: false, reason: "gathering requests need the Gathering plugin 1.6.0 or newer" };
    if (kind === "gather" && !gatherable(item)) return { ok: false, reason: `no block drops ${item}, so a gathering bot can't get it` };
    if (kind === "smelt" && !shared().smelting?.order) return { ok: false, reason: "smelting requests need the Smelting plugin 1.3.0 or newer" };
    if (kind === "smelt" && !smeltable(item)) return { ok: false, reason: `nothing smelts into ${item}` };
    if (kind === "buy" && !buys(item, gets(item), purpose)) return { ok: false, reason: `${item} isn't bought${whyNotBuy(item, purpose) ? `: ${whyNotBuy(item, purpose)}` : ""}` };
    const open = store.openFor(kind, item, kind === "smelt" ? purpose || null : undefined);   // what's smelted may need its input bought
    // A purchase that is under way can't grow: one more request for the rest.
    if (open && !(kind === "buy" && open.ext?.orderId && !shared().crafting.growBuy?.(open.ext.orderId, 0))) {
      const refs = open.refs.includes(ref) || !ref ? open.refs : [...open.refs, ref];
      let n = !ref || open.refs.includes(ref) ? Math.max(open.count, count) : open.count + count;
      if (kind === "gather") n = roundUp(n);
      // A bigger smelting request: the smelting order behind it grows too.
      if (kind === "smelt" && n > open.count && open.ext?.ruleId) { try { shared().smelting?.setOrderAmount?.(open.ext.ruleId, n); } catch {} }
      if (kind === "buy" && n > open.count && open.ext?.orderId) shared().crafting.growBuy(open.ext.orderId, n - open.count);
      return { ok: true, request: store.update(open.id, { count: n, refs }), shared: true };
    }
    // Already delivered for this same ref a little while ago: those items are on their way into
    // storage (dumpchest -> storage bot), so only ask for what's still short (the owner: raw iron was
    // gathered, then the bot was sent for raw iron again before it was smelted).
    if (credit && ref && cfg.deliveredGraceMinutes) {
      const since = new Date(now() - cfg.deliveredGraceMinutes * 60000).toISOString().replace("T", " ").slice(0, 19);
      const done = store.recentDone(kind, item, ref, since);
      const delivered = done.reduce((a, r) => a + (r.got || r.count), 0);
      if (delivered >= count) return { ok: true, request: done[0], already: true };
      count -= delivered;
    }
    const failed = store.lastFailed(kind, item);
    if (failed && cfg.cooldownMinutes && failedAt(failed) >= Math.floor(Math.max(startedAt, cleared.get(key) || 0) / 1000) * 1000 + (cleared.has(key) ? 1000 : 0)) {
      const age = now() - failedAt(failed);
      if (age < cfg.cooldownMinutes * 60000) return { ok: false, cooldown: true, retryInMs: cfg.cooldownMinutes * 60000 - age, reason: `asking for ${item} failed ${Math.max(1, Math.round(age / 60000))} min ago (${failed.message}); asking again in ${Math.max(1, Math.round((cfg.cooldownMinutes * 60000 - age) / 60000))} min` };
    }
    // Gathering only: round up to whole 64s (the owner: don't waste the gathering bot's time on 1 item):
    // 1 -> 64, 70 -> 128. Smelting and crafting keep their exact amounts.
    if (kind === "gather") count = roundUp(count);
    const r = store.add({ kind, item, count, origin: from, ref, chain, purpose });
    log("info", `[controller] Request #${r.id}: ${kind} ${count} ${item} for ${from}${chain.length ? ` (${chain.join(" → ")})` : ""}`);
    return { ok: true, request: r };
  }

  // Crafting: get these missing items. { requests: [request], refused: [{ item, count, reason }] }.
  // All or nothing: if one item can't be got at all, the requests this call just made are
  // cancelled again, so a half-supplied order never sends bots off for the other half.
  // Items only held back by the cooldown come back with cooldown: true (ask again later).
  function supply({ from, ref, items, chain = [], fresh = false, purpose = from }) {
    const out = { requests: [], refused: [] }, made = [];
    for (const [item, count] of items) {
      const kind = routeFor(item, purpose), why = kind ? "" : whyNotBuy(item, purpose);
      if (!kind) { out.refused.push({ item, count, reason: `nothing can gather or smelt ${item}${why ? `, and ${why}` : ""}` }); continue; }
      const r = request({ kind, item, count, from, ref, chain, credit: !fresh, purpose });
      if (r.ok) { out.requests.push(r.request); if (!r.shared && !r.already) made.push(r.request.id); }
      else out.refused.push({ item, count, reason: r.reason, cooldown: !!r.cooldown, retryInMs: r.retryInMs || 0 });
    }
    if (out.refused.some(x => !x.cooldown)) {
      for (const id of made) store.update(id, { status: "cancelled", message: `Cancelled: ${out.refused.filter(x => !x.cooldown).map(x => x.reason).join("; ")}` });
      out.requests = out.requests.filter(r => !made.includes(r.id));
    }
    log("info", `[controller] ${from} asked for ${items.map(([n, c]) => `${c} ${n}`).join(", ")}: ${out.requests.map(r => `#${r.id} ${r.kind} ${r.item}`).join(", ") || "nothing requested"}${out.refused.length ? `; refused ${out.refused.map(x => `${x.item} (${x.reason})`).join(", ")}` : ""}`);
    return out;
  }

  // Smelting reports a shortage. Fuel is always worth asking for. An input only when the
  // smelting order is one of ours (a crafting request asked for it): smelting's own rules
  // never send a gathering bot after their input.
  function need({ from = "smelting", item, count, kind, ref = null, fresh = false }) {
    if (kind === "fuel") {
      if (FUELS.some(f => store.openFor("gather", f))) return { ok: true, already: true };
      return request({ kind: "gather", item: item && gatherable(item) ? item : "coal", count: count || 64, from, ref: "fuel", chain: ["smelt:fuel"] });
    }
    const m = /^controller:(\d+)$/.exec(String(ref || ""));
    const parent = m && store.request(Number(m[1]));
    if (!parent || !store.OPEN.includes(parent.status)) return { ok: false, reason: "only smelting orders that a request started may ask for their input" };
    const purpose = parent.purpose || parent.item;
    return request({ kind: routeFor(item, purpose) === "buy" ? "buy" : "gather", item, count, from, ref: `controller:${parent.id}`, chain: [...parent.chain, `smelt:${parent.item}`], credit: !fresh, purpose });
  }
  // A smelting order of ours that isn't moving: the controller looks after its input itself
  // instead of relying on the smelting plugin to ask (the owner: "Waiting for Iron Ingot 0/51" with
  // nothing smelting and nobody gathering). Input in storage -> nudge the smelting bot; input
  // missing -> a gathering request for it. Returns a note for the request's message.
  const STALL_MS = 3 * 60000;
  function feedSmelt(r, st, sm) {
    const ext = r.ext || {};
    const left = Math.max(0, (st.amount || r.count) - (st.loaded || 0));
    const note = String(st.note || "");
    const stalled = now() - (ext.progressAt || ext.startedAt || now()) > STALL_MS;
    if (/no fuel/i.test(note)) { const f = need({ kind: "fuel", count: 64 }); if (!f.ok) return `no fuel: ${f.reason}`; }
    if (!left || !(stalled || /nothing to smelt|ran out/i.test(note))) return "";
    const input = sm.inputFor?.(r.item);
    if (!input) return "";
    const S = shared().storage;
    let inStock = 0, inDropoff = 0;
    try { inStock = S?.stock ? S.stock(input, { plain: true }) : 0; inDropoff = S?.totals ? Math.max(0, S.totals(input) - inStock) : 0; } catch {}
    if (inStock >= left) {
      if (now() - (ext.kickedAt || 0) > 120000) { try { sm.kick?.(`request #${r.id}`); } catch {} store.update(r.id, { ext: { ...ext, kickedAt: now() } }); }
      return `${input} is in storage; waiting for the smelting bot to load it`;
    }
    const child = store.openFor("gather", input) || store.openFor("buy", input);
    if (child) return `waiting for ${input} (request #${child.id}: ${child.got}/${child.count})`;
    if (inDropoff >= left - inStock) return `${input} is in the dumpchest; waiting for the storage bot to sort it`;
    const res = need({ kind: "input", item: input, count: left - inStock - inDropoff, ref: `controller:${r.id}`, fresh: !inDropoff });
    if (res.ok && res.request && !res.already) return `asked for ${res.request.count} ${input} (request #${res.request.id})`;
    if (res.ok) return `${input} was just delivered; waiting for it to reach storage`;
    return `short of ${input}: ${res.reason}`;
  }

  const status = ids => ids.map(id => store.request(id)).filter(Boolean).map(r => ({ id: r.id, kind: r.kind, item: r.item, count: r.count, got: r.got, status: r.status, message: r.message, bot: r.bot_id != null ? nameOf(r.bot_id) : null, resting: !!r.ext?.resting }));

  // Bots that may take a gathering request: Auto, online, not the storage bot, and either
  // gathering is their job or "Gathering requests" is ticked. Free ones first.
  // Requests are for the main storage, so bots of another one (core rc.121) never get them.
  const elsewhere = id => shared().storages?.idOf(id) != null;
  function gatherer() {
    const g = jobs().gathering;
    const list = bots().filter(b => b.id !== storageBotId() && !elsewhere(b.id) && mode(b.id) === "auto" && online(b.id)
      && (store.bot(b.id).gatherRequests || (() => { try { return !!g?.has?.(b.id); } catch { return false; } })())
      && !running.has(`bot:${b.id}`));
    return list.find(b => !busy(b.id)) || list[0] || null;
  }

  // 1.0.12: a job can offer bots that have nothing to do right now (gatherHelper(id) in its shared.jobs entry):
  // bots of a base build that wait for materials get what was asked for, Strict or not.
  function helper() {
    for (const [job, j] of Object.entries(jobs())) if (typeof j?.gatherHelper === "function" && canPause(j))
      for (const b of bots()) { let ok = false; if (b.id !== storageBotId() && !elsewhere(b.id) && online(b.id) && !busy(b.id) && !running.has(`bot:${b.id}`)) try { ok = !!j.gatherHelper(b.id); } catch {} if (ok) return { id: b.id, job }; }
    return null;
  }

  const running = new Map();   // "req:<id>" -> { cancel() }, "bot:<id>" -> request id
  // Gathering batches (gathering 1.6.3+, canJoin): a gather request that comes while a bot is
  // already on one joins that bot's run under the same lease, so the bot gathers both together
  // (the owner: cobblestone and iron for one crafting order). The lease ends with the last request.
  const batches = new Map();   // bot id -> { lease: Promise, n }
  async function runGather(r) {
    const g = shared().gathering;
    const joinable = typeof g?.canJoin === "function";
    const help = helper(), joinId = help ? undefined : joinable ? [...batches.keys()].find(id => online(id) && mode(id) === "auto") : undefined;
    const b = joinId !== undefined ? { id: joinId } : help || gatherer();
    if (!b) { if (r.message !== "Waiting for an Auto bot that takes gathering requests") store.update(r.id, { message: "Waiting for an Auto bot that takes gathering requests" }); return; }
    const cfg = store.config(), id = b.id;
    running.set(`req:${r.id}`, { cancel: () => { try { shared().gathering?.cancelCollect?.(id); } catch {} } });
    running.set(`bot:${id}`, r.id);
    store.update(r.id, { status: "running", bot_id: id, message: joinId !== undefined ? `${nameOf(id)} adds it to what it's gathering` : `${nameOf(id)} is getting ready` });
    let batch = joinable ? batches.get(id) : null;
    if (joinable && !batch) {
      const bot = botOf(id);
      const full = bot?.inventory?.emptySlotCount ? bot.inventory.emptySlotCount() < 9 : true;
      batch = { n: 0, lease: acquire(id, "gather-requests", { reason: `gathering ${r.count} ${r.item} (request #${r.id})`, dump: full ? null : false, from: b.job }) };
      batches.set(id, batch);
    }
    if (batch) batch.n++;
    let lease = null;
    try {
      if (batch) lease = await batch.lease;
      else {
        const bot = botOf(id);
        const full = bot?.inventory?.emptySlotCount ? bot.inventory.emptySlotCount() < 9 : true;
        lease = await acquire(id, "gather-requests", { reason: `gathering ${r.count} ${r.item} (request #${r.id})`, dump: full ? null : false, from: b.job });
      }
      if (store.request(r.id)?.status !== "running") return;
      store.update(r.id, { message: `${nameOf(id)} is gathering ${r.count} ${r.item}` });
      const res = await g.collect(id, { item: r.item, count: r.count, reason: `request #${r.id}`, where: cfg.gatherWhere, timeoutMs: cfg.gatherTimeoutMinutes * 60000 });
      if (store.request(r.id)?.status !== "running") return;
      store.update(r.id, res.ok
        ? { status: "done", got: res.got || r.count, message: `${nameOf(id)} gathered ${res.got} ${r.item}; they're in the dumpchest` }
        : { status: "failed", got: res.got || 0, message: `${nameOf(id)}: ${res.message || "gathering stopped"}` });
    } catch (e) {
      store.update(r.id, { status: "failed", message: e.message });
    } finally {
      running.delete(`req:${r.id}`);
      if (batch) {
        if (--batch.n <= 0) { if (batches.get(id) === batch) batches.delete(id); running.delete(`bot:${id}`); lease?.release(); }
        else if (running.get(`bot:${id}`) === r.id) running.set(`bot:${id}`, "batch");
      } else { lease?.release(); running.delete(`bot:${id}`); }
    }
  }
  function startSmelt(r) {
    const sm = shared().smelting;
    if (!sm?.order) return store.update(r.id, { status: "failed", message: "the Smelting plugin (1.3.0 or newer) isn't on" });
    try {
      const o = sm.order(r.item, r.count, { ref: `controller:${r.id}` });
      store.update(r.id, { status: "running", ext: { ruleId: o.id, startedAt: now() }, message: `Smelting order for ${r.count} ${r.item} queued` });
    } catch (e) { store.update(r.id, { status: "failed", message: `couldn't queue the smelting order: ${e.message}` }); }
  }
  function watchSmelt(r) {
    const sm = shared().smelting;
    if (!sm?.orderStatus) return store.update(r.id, { status: "failed", message: "the Smelting plugin (1.3.0 or newer) isn't on" });
    const st = sm.orderStatus(r.ext.ruleId);
    if (!st) return store.update(r.id, { status: "failed", message: "the smelting order was removed" });
    const got = st.collected || 0;
    if (st.status === "done") return store.update(r.id, { status: "done", got, message: `Smelted ${got} ${r.item}; they're in the dumpchest` });
    if (now() - (r.ext.startedAt || now()) > store.config().smeltTimeoutMinutes * 60000) { try { sm.cancelOrder?.(r.ext.ruleId); } catch {} return store.update(r.id, { status: "failed", got, message: `the smelting order took more than ${store.config().smeltTimeoutMinutes} min` }); }
    // Progress = more loaded or collected than last time.
    const mark = `${st.loaded || 0}/${got}`;
    if (r.ext.mark !== mark) { r.ext = { ...r.ext, mark, progressAt: now() }; store.update(r.id, { ext: r.ext }); }
    let extra = "";
    try { extra = feedSmelt(r, st, sm); } catch (e) { extra = e.message; }
    const msg = `Smelting: ${got} / ${r.count} ${r.item}${extra ? ` · ${extra}` : st.note ? ` (${st.note})` : ""}`;
    if (msg !== r.message || got !== r.got) store.update(r.id, { got, message: msg });
  }

  // Purchases are orders in the crafting bot's own queue; this follows them.
  function startBuy(r) {
    try {
      const o = shared().crafting.buy(r.item, r.count, { requester: r.origin || `request #${r.id}`, purpose: r.purpose });
      store.update(r.id, { status: "running", ext: { orderId: o.id }, message: `Order #${o.id} on the Crafting page buys them` });
    } catch (e) { store.update(r.id, { status: "failed", message: `couldn't buy them: ${e.message}` }); }
  }
  function watchBuy(r) {
    const st = shared().crafting?.orderStatus?.(r.ext.orderId);
    if (!st) return store.update(r.id, { status: "failed", message: "the order to buy them is gone" });
    if (["failed", "cancelled"].includes(st.status)) return store.update(r.id, { status: st.status, got: st.made, message: st.message || st.status });
    // Fewer were bought when some already waited in a Drop-Off chest: the request is still met.
    if (st.status === "done") return store.update(r.id, { status: "done", got: r.count, message: st.message });
    if (st.made !== r.got || st.message !== r.message || !!st.resting !== !!r.ext.resting) store.update(r.id, { got: st.made, message: st.message, ext: { ...r.ext, resting: !!st.resting } });
  }
  // The order this was bought for is cancelled: stop what isn't bought yet, unless others need it too.
  function dropBuys(ref) {
    for (const r of store.open()) if (r.kind === "buy" && r.refs.includes(ref)) { const refs = r.refs.filter(x => x !== ref); store.update(r.id, { refs }); if (!refs.length) cancel(r.id); }
  }

  let ticking = false;
  async function tick() {
    if (ticking) return; ticking = true;
    try {
      for (const r of store.open()) {
        if (r.kind === "smelt") { if (r.status === "queued" || !r.ext?.ruleId) startSmelt(r); else watchSmelt(r); continue; }
        if (r.kind === "buy") { if (r.status === "queued" || !r.ext?.orderId) startBuy(r); else watchBuy(r); continue; }
        if (r.status === "queued" && !running.has(`req:${r.id}`)) runGather(r).catch(e => log("warn", `[controller] request #${r.id}: ${e.message}`));
      }
    } finally { ticking = false; }
  }

  // Resend a failed or cancelled request by hand: clears its item's cooldown and queues it again.
  function retry(id) {
    const r = store.request(id);
    if (!r || store.OPEN.includes(r.status)) return false;
    clearCooldown(r.kind, r.item);
    const open = store.openFor(r.kind, r.item);
    if (open) return open;
    store.update(id, { status: "queued", bot_id: null, got: 0, ext: null, message: "Sent again by hand" });
    log("info", `[controller] Request #${id} (${r.kind} ${r.item}) sent again by hand; its cooldown is cleared`);
    return store.request(id);
  }
  function cancel(id) {
    const r = store.request(id);
    if (!r || !store.OPEN.includes(r.status)) return false;
    store.update(id, { status: "cancelled", message: "Cancelled" });
    running.get(`req:${id}`)?.cancel();
    if (r.kind === "buy" && r.ext?.orderId) { try { shared().crafting?.cancelBuy?.(r.ext.orderId); } catch {} }
    if (r.kind === "smelt" && r.ext?.ruleId) { try { shared().smelting?.cancelOrder?.(r.ext.ruleId); } catch {} }
    return true;
  }

  // Messages between jobs (the owner, 2026-12-15: the anvil bot tells the librarian bot which books
  // it took and from where). tell(topic, data) hands data to every listen(topic) callback and
  // keeps the last 50 for the Controller page. Returns how many listeners got it.
  const listeners = new Map(), messages = [];
  function listen(topic, fn) {
    if (!listeners.has(topic)) listeners.set(topic, new Set());
    listeners.get(topic).add(fn);
    return () => listeners.get(topic)?.delete(fn);
  }
  function tell(topic, data = {}) {
    const to = [...(listeners.get(topic) || [])];
    let got = 0;
    for (const fn of to) { try { fn(data); got++; } catch (e) { log("warn", `Controller: a ${topic} listener failed: ${e.message}`); } }
    const text = data.text || describeMessage(topic, data);
    messages.unshift({ topic, at: now(), text, delivered: got });
    log("info", `[controller] ${text}${got ? "" : " (no job is listening)"}`);
    messages.length = Math.min(messages.length, 50);
    return got;
  }
  function describeMessage(topic, d) {
    if (topic === "book-taken") {
      const lv = Object.entries(d.levels || {}).map(([l, n]) => `${n}x level ${l}`).join(", ");
      const from = d.from?.kind === "storage" ? "storage" : `the "${d.from?.name || d.enchant}" chest${d.from?.x != null ? ` at ${d.from.x}, ${d.from.y}, ${d.from.z}` : ""}`;
      return `${d.by != null ? `${(bots().find(b => b.id === d.by) || {}).name || `bot ${d.by}`} took` : "took"} ${d.count} ${d.enchant} book${d.count === 1 ? "" : "s"}${lv ? ` (${lv})` : ""} from ${from}`;
    }
    return JSON.stringify(d).slice(0, 200);
  }

  function view() {
    return {
      config: store.config(),
      bots: bots().map(b => {
        const s = slots.get(b.id);
        return { id: b.id, name: b.name, online: inGame(b), storageBot: b.id === storageBotId(), ...store.bot(b.id), jobs: jobsOf(b.id),
          lease: s?.lease ? { reason: s.lease.reason, stage: s.lease.stage, since: s.lease.since } : null, waiting: s?.queue.length || 0,
          paused: s?.paused?.label || null };
      }),
      requests: store.requests(100),
      messages: messages.slice(0, 20)
    };
  }

  return { tell, listen, clearCooldown, clearCooldownsFor, retry, allows, jobsOf, mode, acquire, busy, hold, pausedJob, request, supply, need, status, tick, cancel, dropBuys, view, routeFor, gets, gatherable, smeltable, _slots: slots };
}

module.exports = { createController, ON_DEMAND };
