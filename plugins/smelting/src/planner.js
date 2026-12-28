// Works out one smelting run: what each rule still needs, which furnace gets which
// input, and how much input and fuel to take out of storage. Pure: no bot, no clicks.
//
// Rule order: one-off orders first (oldest first), then keep-stock rules, then
// always-smelt-everything rules. Every smelt is 1 input -> 1 output.
const recipes = require("./recipes");

const FAST = { blast_furnace: 0, smoker: 0, furnace: 1 };

// What's sitting in furnaces that will become (or already is) `output`.
function inFurnaces(furnaces, output) {
  let n = 0;
  for (const f of furnaces) {
    const s = f.state; if (!s || !f.enabled) continue;
    if (s.input?.count && recipes.byInput(s.input.name)?.output === output) n += s.input.count;
    if (s.output?.name === output) n += s.output.count || 0;
  }
  return n;
}
// How many of what a rule still needs, and which inputs it may use.
function need(rule, { furnaces, stockOf, totalOf }) {
  if (!rule.enabled) return { need: 0, inputs: [], note: "off" };
  const inputs = rule.type === "all" || (rule.input && rule.input !== "*") ? [rule.input] : recipes.byOutput(rule.output).map(r => r.input);
  if (rule.type === "order") {
    if (rule.status === "done") return { need: 0, inputs, note: "done" };
    return { need: Math.max(0, (rule.amount || 0) - (rule.loaded || 0)), inputs };
  }
  if (rule.type === "keep") {
    const have = totalOf(rule.output), cooking = inFurnaces(furnaces, rule.output);
    return { need: Math.max(0, (rule.target || 0) - have - cooking), inputs, have, cooking };
  }
  return { need: stockOf(rule.input), inputs };
}

// Is a furnace's load finished (its smelt time is up)?
function due(f, now = Date.now()) { const s = f.state; return !!(s && (s.input?.count || s.output?.count) && now >= (s.eta || 0)); }
// When the next load finishes (ms timestamp), or null.
function nextDue(furnaces) { let t = null; for (const f of furnaces) { const s = f.state; if (f.enabled && s?.input?.count && s.eta && (t == null || s.eta < t)) t = s.eta; } return t; }

// 1.4.5: each item's stock is read once per plan. avail() asked for the same items again and again
// (every sort, every furnace), and each answer listed every storage chest from the database (about
// 2% of all CPU in the 12-26 profile). Nothing can change storage while a plan is worked out.
const once = fn => { if (typeof fn !== "function") return fn; const seen = new Map(); return name => { if (seen.has(name)) return seen.get(name); const v = fn(name); seen.set(name, v); return v; }; };

function plan({ rules = [], furnaces = [], config, stockOf, totalOf, stackOf = () => 64, now = Date.now(), freeSlots = 34 }) {
  stockOf = once(stockOf); totalOf = once(totalOf);
  const per = Math.max(1, Math.min(64, config.perFurnace || 64));
  const usable = furnaces.filter(f => f.enabled);
  const take = new Map();      // input name -> count to take out of storage
  const fuelTake = new Map();  // fuel item name -> count
  const loads = new Map();     // furnace id -> { input, count, ruleIds: Map(ruleId -> n) }
  const reasons = new Map();   // rule id -> note shown on the page
  const taken = name => take.get(name) || 0;
  const avail = name => Math.max(0, stockOf(name) - taken(name) - (fuelTake.get(name) || 0));
  const stacks = () => { let n = 0; for (const [k, v] of take) n += Math.ceil(v / Math.max(1, stackOf(k))); for (const [k, v] of fuelTake) n += Math.ceil(v / Math.max(1, stackOf(k))); return n; };

  // Room left in a furnace's input slot for `input` (0 when it holds something else).
  const room = (f, input) => {
    const s = f.state, load = loads.get(f.id);
    if (load && load.input !== input) return 0;
    const limit = Math.min(per, stackOf(input));
    const inSlot = s?.input?.count ? (s.input.name === input ? s.input.count : Infinity) : 0;
    return Math.max(0, limit - inSlot - (load?.count || 0));
  };
  // Fuel a furnace needs to smelt everything in it after this load: { name, count } or null.
  const fuelFor = (f, extra) => {
    const s = f.state || {};
    const queued = (s.input?.count || 0) + extra;
    if (!queued) return null;
    // burn: the fuel piece that was already burning when the bot left (it smelts the load too).
    const coverage = (s.fuel?.count ? s.fuel.count * recipes.perFuel(s.fuel.name) : 0) + (s.input?.count && now < (s.eta || 0) ? (s.burn || 0) : 0);   // a burning piece is spent once its eta is past
    if (coverage >= queued) return null;
    const names = s.fuel?.count ? [s.fuel.name] : (config.fuels || []).flatMap(k => recipes.FUELS[k]?.names || []);
    for (const name of names) {
      const p = recipes.perFuel(name); if (!p) continue;
      const want = Math.ceil((queued - coverage) / p);
      const fits = Math.max(0, stackOf(name) - (s.fuel?.count || 0));
      const n = Math.min(want, fits);
      if (n > 0 && avail(name) >= n) return { name, count: n };
    }
    return { name: null, count: 0, missing: true };
  };

  // Items one piece of the preferred fuel in storage smelts, as a whole number (coal: 8;
  // planks smelt 1.5 each, so 3 per 2 planks).
  const fuelUnit = () => {
    const names = (config.fuels || []).flatMap(k => recipes.FUELS[k]?.names || []);
    const name = names.find(n => avail(n) > 0) || names[0];
    const p = name ? recipes.perFuel(name) : 8;
    for (let k = 1; k <= 4; k++) if (Number.isInteger(p * k)) return Math.max(1, p * k);
    return Math.max(1, Math.round(p));
  };
  const order = [...rules.filter(r => r.type === "order").sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
    ...rules.filter(r => r.type === "keep"), ...rules.filter(r => r.type === "all")];
  const needs = new Map();
  for (const rule of order) {
    const n = need(rule, { furnaces: usable, stockOf, totalOf });
    needs.set(rule.id, n);
    let left = n.need;
    if (!left) continue;
    const inputs = n.inputs.filter(i => recipes.byInput(i)).sort((a, b) => avail(b) - avail(a));
    let noFurnace = false, noFuel = false, noRoom = false;
    for (const input of inputs) {
      const rec = recipes.byInput(input);
      const fits = usable.filter(f => rec.kinds.includes(f.kind)).sort((a, b) => (FAST[a.kind] ?? 1) - (FAST[b.kind] ?? 1));
      if (!fits.length) { noFurnace = true; continue; }
      // Spread the work over every furnace that has room, in whole fuel units (the owner: a stack of
      // iron = 8 in each of 8 furnaces with 1 coal each). First pass: an even share per furnace,
      // rounded up to whole fuel units; second pass: anything left where there's still room.
      const unit = fuelUnit();
      const open = fits.filter(f => room(f, input) > 0);
      const amount = Math.min(left, avail(input));
      const share = open.length ? Math.ceil(Math.ceil(amount / unit) / open.length) * unit : Infinity;
      for (const cap of [share, Infinity]) for (const f of fits) {
        if (left <= 0 || avail(input) <= 0) break;
        let n2 = Math.min(left, avail(input), room(f, input), Math.max(0, cap - (loads.get(f.id)?.count || 0)));
        if (n2 <= 0) continue;
        // Fuel for this furnace with this load (re-planned at the furnace, from what is really in it).
        const prevFuel = loads.get(f.id)?.fuel;
        if (prevFuel) fuelTake.set(prevFuel.name, (fuelTake.get(prevFuel.name) || 0) - prevFuel.count);
        const fuel = fuelFor(f, (loads.get(f.id)?.count || 0) + n2);
        if (fuel?.missing) { if (prevFuel) fuelTake.set(prevFuel.name, (fuelTake.get(prevFuel.name) || 0) + prevFuel.count); noFuel = true; continue; }
        // Inventory room for the input and fuel.
        take.set(input, taken(input) + n2); if (fuel) fuelTake.set(fuel.name, (fuelTake.get(fuel.name) || 0) + fuel.count);
        if (stacks() > freeSlots) {
          take.set(input, taken(input) - n2); if (fuel) fuelTake.set(fuel.name, fuelTake.get(fuel.name) - fuel.count);
          if (prevFuel) fuelTake.set(prevFuel.name, (fuelTake.get(prevFuel.name) || 0) + prevFuel.count);
          noRoom = true; break;
        }
        const load = loads.get(f.id) || { input, count: 0, ruleIds: {} };
        load.count += n2; load.ruleIds[rule.id] = (load.ruleIds[rule.id] || 0) + n2; load.fuel = fuel;
        loads.set(f.id, load);
        left -= n2;
      }
      if (left <= 0 || noRoom) break;
    }
    if (left > 0) {
      const stockLeft = inputs.reduce((a, i) => a + avail(i), 0);
      reasons.set(rule.id, noFurnace && !usable.some(f => inputs.some(i => recipes.byInput(i)?.kinds.includes(f.kind))) ? "no furnace of a kind that can smelt this"
        : noFuel ? "no fuel in storage" : noRoom ? "bot inventory full this run; more next run"
        : !stockLeft ? (n.need === left ? "nothing to smelt in storage" : "storage ran out") : "furnaces are full; more next run");
    }
  }
  for (const [k, v] of fuelTake) if (v <= 0) fuelTake.delete(k);

  // Furnaces to visit: loads, fuel top-ups, finished (or long-running) furnaces to empty,
  // and furnaces never looked at.
  const visit = [];
  const collectMs = (config.collectMinutes || 10) * 60000;
  for (const f of usable) {
    const s = f.state;
    let why = null;
    if (loads.has(f.id)) why = "load";
    else if (!s) why = "look";
    // Collect once the load's smelt time is up (eta, set when it was loaded: items x 10 s in a
    // furnace, 5 s in a blast furnace or smoker). The output slot was empty when the bot
    // loaded it, so the time is what says it's done, not the last-seen output.
    else if ((s.input?.count || s.output?.count) && (due(f, now) || !s.input?.count || now - (s.visitedAt || 0) >= collectMs || s.output?.count >= 32)) {
      why = "collect";
      // A collect visit brings fuel too when what's left in it isn't covered (else a furnace
      // with input and no fuel gets "collected" every run and never lit).
      const fuel = s.input?.count ? fuelFor(f, 0) : null;
      if (fuel && !fuel.missing) { fuelTake.set(fuel.name, (fuelTake.get(fuel.name) || 0) + fuel.count); loads.set(f.id, { input: null, count: 0, ruleIds: {}, fuel }); }
    }
    else if (s.input?.count && !loads.has(f.id)) {
      const fuel = fuelFor(f, 0);
      if (fuel && !fuel.missing) { why = "fuel"; fuelTake.set(fuel.name, (fuelTake.get(fuel.name) || 0) + fuel.count); loads.set(f.id, { input: null, count: 0, ruleIds: {}, fuel }); }
    }
    if (why) visit.push({ id: f.id, why });
  }
  visit.sort((a, b) => ["collect", "load", "fuel", "look"].indexOf(a.why) - ["collect", "load", "fuel", "look"].indexOf(b.why));
  const limited = visit.slice(0, Math.max(1, config.maxFurnaces || 12));
  // Take only what the furnaces visited this run will get.
  const kept = [...loads].filter(([id]) => limited.some(v => v.id === id));
  const takeOut = {}, fuelOut = {};
  for (const [, l] of kept) {
    if (l.input && l.count) takeOut[l.input] = (takeOut[l.input] || 0) + l.count;
    if (l.fuel?.name && l.fuel.count) fuelOut[l.fuel.name] = (fuelOut[l.fuel.name] || 0) + l.fuel.count;
  }
  return {
    loads: Object.fromEntries(kept),
    take: takeOut,
    fuel: fuelOut,
    visit: limited,
    needs: Object.fromEntries([...needs].map(([id, n]) => [id, { ...n, note: reasons.get(id) || n.note || null }]))
  };
}
module.exports = { plan, need, inFurnaces, due, nextDue };
