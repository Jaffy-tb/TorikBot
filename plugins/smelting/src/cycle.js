// One smelting run, as a task on the storage bot's queue ("smelt_cycle"):
//  1. empty the bot's own inventory into storage (its usual self-sort), if needed;
//  2. plan: what each rule needs, which furnace gets what, how much input and fuel;
//  3. take the input and fuel out of Storage chests (the storage index is rewritten
//     for every chest it opens, so the Item Storage page stays right);
//  4. visit the furnaces: take out what's smelted, load input, top up fuel;
//  5. put everything it carries (smelted items and any leftovers) into the dumpchest,
//     where the storage bot sorts it as usual.
const recipes = require("./recipes");
const { plan } = require("./planner");
const { storageOps } = require("./ops-storage");

const kindOf = w => { const t = String(w?.type || "").replace(/^minecraft:/, ""); return recipes.KINDS.includes(t) ? t : null; };
const slotInfo = i => i ? { name: i.name, count: i.count } : null;

// Where input and fuel come from: every Storage chest (the storage index says which
// ones hold what), or one chosen chest (needs storage 1.18.0, which knows chestIds).
function chestPick(S) { return !!S?.basic || /chestIds/.test(String(S?.withdraw || "")); }
function sourceOf(cfg, S) {
  if (cfg.source !== "chest" || !cfg.sourceChestId) return { opts: { plain: true }, label: "storage" };
  if (!chestPick(S)) throw new Error("Taking from a chosen chest needs the storage plugin 1.18.0 or newer. Update it, or set the source back to the whole storage network");
  return { opts: { plain: true, chestIds: [cfg.sourceChestId] }, label: `chest #${cfg.sourceChestId}` };
}
function freeSlots(bot) {
  let n = 0; for (let s = 9; s < 45; s++) if (!bot.inventory.slots[s]) n++;
  return Math.max(0, n - 1);
}

async function runCycle({ ctx, store, storage, ops = null, report = () => {}, reason = "scheduled" }) {
  const S = storage();
  if (!S) throw new Error("Smelting needs the storage plugin 1.17.0 or newer, switched on: it takes the input and fuel out of storage");
  const cfg = store.config();
  const log = (level, text, details) => ctx.log(level, `[smelting] ${text}`, details);
  // Default: the storage bot (inside its queue task). The other-bot runner passes its own ops.
  const o = ops || storageOps({ ctx, S, cfg, log: (l, t) => log(l, t) });
  const bot = o.bot;
  const say = (text, kind = "info") => { try { ctx.bots.notify(o.botId, `Smelting: ${text}`, kind); } catch {} };
  const stackOf = name => bot.registry?.itemsByName?.[name]?.stackSize || 64;
  const from = sourceOf(cfg, S);
  if (S.basic && !S.dropoffChest(bot)) throw new Error("no chest to put the smelted items into. Pick one on the Your chests page");

  report({ phase: "smelting", stage: "getting ready", done: 0, total: 1 });
  await o.prepare();
  o.check();
  // Auto eat plugin (a bot that isn't the storage bot): eat if hungry; out of food -> take
  // some from a Food chest close by, before the baseline so that food stays with it.
  const ae = globalThis.TorikBotShared?.autoeat;
  if (o.kind === "bot" && ae?.safePoint && !bot.currentWindow) { try { await ae.safePoint(bot, { say: (t, kind) => say(t, kind) }); } catch (e) { log("warn", `auto eat: ${e.message}`); } o.check(); }
  // Without the storage plugin (core's Your chests): see what the chests really hold first.
  if (S.refresh) { report({ phase: "smelting", stage: "looking into the chests", done: 0, total: 1 }); await S.refresh(bot, { check: o.check, say }); o.check(); }
  // What the bot carries now (its food, gear) stays with it at the end.
  const baseline = new Map();
  for (let s = 9; s < 45; s++) { const i = bot.inventory.slots[s]; if (i) baseline.set(s, o.fp(i)); }

  try {
    const p = plan({ rules: store.rules(), furnaces: store.furnaces(), config: cfg, stackOf, freeSlots: freeSlots(bot),
      stockOf: name => S.stock(name, from.opts), totalOf: name => S.totals(name) });
    store.setStatus({ needs: p.needs, plannedAt: new Date().toISOString() });
    if (!p.visit.length) return { message: "Nothing to smelt or collect right now", visited: 0 };

    // Take input and fuel out of storage.
    const wanted = {};
    for (const [n, c] of Object.entries(p.take)) wanted[n] = (wanted[n] || 0) + c;
    for (const [n, c] of Object.entries(p.fuel)) wanted[n] = (wanted[n] || 0) + c;
    const got = {};
    const names = Object.keys(wanted);
    for (let k = 0; k < names.length; k++) {
      o.check();
      const name = names[k];
      report({ phase: "smelting", stage: `taking ${wanted[name]} ${name} out of storage`, done: k, total: names.length + p.visit.length });
      const r = await o.withdraw(name, wanted[name], from.opts);
      got[name] = r.taken;
      if (r.short) log("warn", `Took ${r.taken} of ${wanted[name]} ${name} out of ${from.label} (the rest wasn't there or wouldn't fit)`);
    }
    if (Object.values(got).some(Boolean)) say(`took ${Object.entries(got).filter(([, c]) => c).map(([n, c]) => `${c} ${n}`).join(", ")} out of ${from.label}`);

    // Visit the furnaces.
    const collected = {}, loaded = {};
    const rules = store.rules();
    let visited = 0; const problems = [];
    for (let k = 0; k < p.visit.length; k++) {
      o.check();
      const v = p.visit[k];
      const f = store.furnaces().find(x => x.id === v.id);
      if (!f) continue;
      const load = p.loads[v.id];
      report({ phase: "smelting", stage: `furnace #${f.id} (${v.why})`, done: names.length + k, total: names.length + p.visit.length });
      let fw = null;
      try {
        fw = await o.openFurnace(f);
        const w = fw.w;
        visited++;
        // 1. Smelted items out.
        for (const [n, c] of Object.entries(await fw.takeOutput())) collected[n] = (collected[n] || 0) + c;
        // 2. Input in. Note the fuel first: loading input into an idle furnace lights it, and
        // the server burns the fuel piece straight away, so right after the put the fuel slot
        // can read empty while that piece is smelting the load.
        const fuelBefore = slotInfo(w.slots[1]);
        let put = 0;
        if (load?.input && load.count) {
          const limit = Math.min(cfg.perFurnace || 64, stackOf(load.input));
          if (w.slots[0] && w.slots[0].name !== load.input) log("info", `Furnace #${f.id} already holds ${w.slots[0].count} ${w.slots[0].name}; not loading ${load.input}`);
          else {
            const want = Math.min(load.count, limit - (w.slots[0]?.count || 0));
            if (want > 0) put = await fw.put(0, load.input, want);
            if (put) loaded[load.input] = (loaded[load.input] || 0) + put;
          }
        }
        // 3. Fuel for everything in it.
        const queued = w.slots[0]?.count || 0, fuelSlot = w.slots[1];
        const covNow = fuelSlot ? fuelSlot.count * recipes.perFuel(fuelSlot.name) : 0;
        const covBefore = fuelBefore && (!fuelSlot || fuelSlot.name === fuelBefore.name) ? fuelBefore.count * recipes.perFuel(fuelBefore.name) : 0;
        const coverage = Math.max(covNow, covBefore);
        if (queued > coverage) {
          let fuelled = 0;
          const choices = fuelSlot ? [fuelSlot.name] : (cfg.fuels || []).flatMap(key => recipes.FUELS[key]?.names || []);
          for (const name of choices) {
            const per = recipes.perFuel(name); if (!per) continue;
            if (!bot.inventory.slots.some((i, s) => s >= 9 && i?.name === name)) continue;
            const want = Math.min(Math.ceil((queued - coverage) / per), stackOf(name) - (fuelSlot?.count || 0));
            if (want > 0) fuelled = await fw.put(1, name, want);
            if (fuelled) break;
          }
          if (!fuelled && !fuelSlot && !covBefore) {
            const fuelNames = (cfg.fuels || []).flatMap(key => recipes.FUELS[key]?.names || []);
            let inStorage = 0; for (const n of fuelNames) { try { inStorage += S.stock(n, from.opts) || 0; } catch {} }
            problems.push(inStorage ? `furnace #${f.id} needs more fuel than the bot brought; the next run brings it`
              : `furnace #${f.id} has no fuel (none of your fuels were in storage)`);
          }
        }
        const kind = kindOf(w) || f.kind;
        const now = Date.now();
        // burn: items the fuel piece already burning covers (it left the slot when the load lit it).
        const fNow = w.slots[1], burn = fuelBefore && (!fNow || fNow.name === fuelBefore.name) && (fNow?.count || 0) < fuelBefore.count
          ? (fuelBefore.count - (fNow?.count || 0)) * recipes.perFuel(fuelBefore.name) : 0;
        const state = { input: slotInfo(w.slots[0]), fuel: slotInfo(w.slots[1]), output: slotInfo(w.slots[2]), visitedAt: now, burn,
          // Done when every item in it has smelted, plus a few seconds' margin.
        eta: now + (w.slots[0]?.count || 0) * (recipes.SECONDS[kind] || 10) * 1000 + (w.slots[0]?.count ? 3000 : 0) };
        store.updateFurnace(f.id, { state, kind, problem: null });
        if (put) {
          // Credit the loaded items to the rules that asked for them (orders count them).
          let left = put;
          for (const [rid, n] of Object.entries(load.ruleIds || {})) {
            const r = rules.find(x => x.id === rid); if (!r || left <= 0) continue;
            const give = Math.min(n, left); left -= give;
            if (r.type === "order") { r.loaded = (r.loaded || 0) + give; r.status = r.loaded >= r.amount ? "smelting" : "running"; }
          }
        }
      } catch (e) {
        if (o.isCancel(e)) throw e;
        if (fw?.stuck?.()) throw e;
        if (o.windowOpen() && bot.currentWindow !== fw?.w) throw e;
        problems.push(`furnace #${f.id}: ${e.message}`);
        store.updateFurnace(f.id, { problem: e.message, ...(e.gone ? { enabled: false, state: null } : {}) });
        log("warn", `Furnace #${f.id} at ${f.x}, ${f.y}, ${f.z}: ${e.message}`);
      } finally {
        if (fw) await fw.close();
      }
    }

    // Credit what came out: orders first (oldest first), then the first matching rule.
    for (const [name, n0] of Object.entries(collected)) {
      let n = n0; globalThis.TorikBotShared?.tally?.(o.botId, "made", name, n0);
      for (const r of rules.filter(x => x.type === "order" && x.output === name && x.status !== "done").sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
        const give = Math.min(n, Math.max(0, (r.loaded || 0) - (r.collected || 0)));
        if (give <= 0) continue;
        r.collected = (r.collected || 0) + give; r.smelted = (r.smelted || 0) + give; n -= give;
      }
      const other = rules.find(x => x.type !== "order" && x.output === name);
      if (n > 0 && other) other.smelted = (other.smelted || 0) + n;
    }
    // An order is done once everything it loaded came back out, or once nothing for it is
    // left in any furnace.
    const furnacesNow = store.furnaces();
    for (const r of rules.filter(x => x.type === "order" && x.status !== "done")) {
      if ((r.collected || 0) >= r.amount) { r.status = "done"; r.doneAt = new Date().toISOString(); continue; }
      if ((r.loaded || 0) >= r.amount) {
        const busy = furnacesNow.some(f => f.enabled && f.state && ((f.state.input && recipes.byInput(f.state.input.name)?.output === r.output) || f.state.output?.name === r.output));
        if (!busy) { r.status = "done"; r.doneAt = new Date().toISOString(); }
      }
    }
    // Save rule progress (keep rules the user added or removed meanwhile).
    const latest = store.rules();
    store.saveRules(latest.map(r => { const mine = rules.find(x => x.id === r.id); return mine ? { ...r, loaded: mine.loaded, collected: mine.collected, status: mine.status, smelted: mine.smelted, doneAt: mine.doneAt } : r; }));

    // Everything carried goes into the dumpchest (smelted items and leftovers).
    let dumped = null;
    const carrying = () => { for (let s = 9; s < 45; s++) { const i = bot.inventory.slots[s]; if (i && baseline.get(s) !== o.fp(i)) return true; } return false; };
    if (carrying()) {
      o.check();
      report({ phase: "smelting", stage: `putting items into ${cfg.dumpChestName}`, done: names.length + p.visit.length, total: names.length + p.visit.length + 1 });
      try {
        dumped = await o.deposit((i, slot) => baseline.get(slot) === o.fp(i));
        if (dumped.left && o.kind === "bot") problems.push(`${dumped.left} items didn't fit in ${dumped.chest}`);
      } catch (e) {
        if (o.isCancel(e)) throw e;
        if (o.windowOpen()) throw e;
        log("warn", `Couldn't put the items into ${cfg.dumpChestName}: ${e.message}`);
        problems.push(`dumpchest: ${e.message}`);
        await o.fallback();
      }
    }

    const parts = [];
    if (Object.keys(collected).length) parts.push(`collected ${Object.entries(collected).map(([n, c]) => `${c} ${n}`).join(", ")}`);
    if (Object.keys(loaded).length) parts.push(`loaded ${Object.entries(loaded).map(([n, c]) => `${c} ${n}`).join(", ")}`);
    if (dumped?.stored) parts.push(`put ${dumped.stored} items into ${dumped.chest}`);
    const message = `${visited} furnace${visited === 1 ? "" : "s"} visited${parts.length ? ": " + parts.join("; ") : ""}${problems.length ? `. Problems: ${problems.join("; ")}` : ""}`;
    say(message, problems.length ? "alert" : "info");
    log(problems.length ? "warn" : "info", message);
    return { message, visited, collected, loaded, problems, reason };
  } catch (e) {
    // Another bot: nothing stays outside the network. Put what it carries into the dumpchest.
    if (o.kind === "bot" && o.live()) {
      try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
      try { const r = await o.deposit((i, slot) => baseline.get(slot) === o.fp(i), { force: true }); if (r.stored) say(`put ${r.stored} items it was carrying into ${r.chest}`, "alert"); }
      catch (d) { log("warn", `Couldn't put what it carries into ${cfg.dumpChestName}: ${d.message}`); }
    }
    throw e;
  }
}
module.exports = { runCycle, sourceOf, chestPick };
