// Cooks the raw food a bot carries at furnaces and smokers that stand close by, and takes it back
// out. It only uses ones that are empty: somebody else's smelting stays as it is. The load is
// spread over a few of them, so the bot stands there for about a minute, not for ten.
const { Vec3 } = require("vec3");
const food = require("./food");
const clicks = require("./clicks");
const wait = ms => new Promise(r => setTimeout(r, ms));
// How many items one piece cooks. Wood comes last, and not from a bot on its own: it builds with that.
const FUEL = { coal: 8, charcoal: 8, dried_kelp_block: 20, blaze_rod: 12, coal_block: 80 };
const WOOD = /^(?!stripped_)\w+_(planks|log)$/, WOOD_PER = 1.5;
const KINDS = ["smoker", "furnace"];
const PER = 8, OVENS = 4;          // one piece of coal each
const key = p => `${Math.floor(p.x ?? p[0])},${Math.floor(p.y ?? p[1])},${Math.floor(p.z ?? p[2])}`;
const words = n => String(n).replace(/_/g, " ");
const perFuel = n => FUEL[n] || (WOOD.test(n) ? WOOD_PER : 0);

// taken(): furnaces the Smelting plugin works with ([{ x, y, z }]), never used here.
function createCook({ goals = null, taken = () => [], log = () => {}, itemMs = { smoker: 5000, furnace: 10000 }, stepMs = 500 } = {}) {
  const inUse = new Map();   // furnace -> the bot cooking there, so two bots never share one

  const spoken = skip => { let not = []; try { not = (typeof skip === "function" ? skip() : skip) || []; } catch {} return new Set([...not, ...taken()].map(key)); };
  function ovens(bot, range, skip) {
    const ids = KINDS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(id => id !== undefined);
    if (!ids.length || typeof bot.findBlocks !== "function") return [];
    const no = spoken(skip);
    let found = []; try { found = bot.findBlocks({ matching: ids, maxDistance: range, count: 32 }); } catch {}
    const me = bot.entity.position, kind = p => bot.blockAt(p)?.name;
    return found.filter(p => KINDS.includes(kind(p)) && !no.has(key(p)) && !inUse.has(key(p))).map(p => ({ pos: new Vec3(p.x, p.y, p.z), kind: kind(p) }))
      .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.pos.distanceTo(me) - b.pos.distanceTo(me));
  }
  const fuels = bot => {
    const names = [...new Set((bot.inventory?.items?.() || []).filter(i => food.plain(i) || !i.customName && !(i.enchants || []).length).map(i => i.name))];
    const wood = names.filter(n => WOOD.test(n)).sort((a, b) => /_log$/.test(a) - /_log$/.test(b));
    return [...Object.keys(FUEL).filter(n => names.includes(n)), ...(bot.torikAlone?.() ? [] : wood)];
  };

  // { cooked, left, message }. Throws only what check() throws, after it has emptied its furnaces.
  async function cook(bot, cfg, { say = () => {}, check = () => {}, skip = [], range = 24, max = 64 } = {}) {
    const raw0 = bot.entity ? food.rawCount(bot, cfg) : 0;
    const done = (cooked, message) => ({ cooked, left: bot.entity ? food.rawCount(bot, cfg) : 0, message });
    if (!raw0) return done(0, "carries no raw food");
    if (bot.currentWindow) return done(0, "a container is open");
    const all = ovens(bot, range, skip); if (!all.length) return done(0, `no free furnace or smoker within ${range} blocks to cook its ${raw0} raw food`);
    const hands = require("./core-lib")("hands"), walk = hands.walker(bot);
    let todo = Math.min(max, raw0), cooked = 0, noFuel = false, over = false; const jobs = [], before = bot.torikCooking;

    // Opens one, does something in it, closes it again.
    async function at(o, fn, { quiet = false } = {}) {
      const look = quiet ? () => {} : check; look();
      if (bot.entity.position.distanceTo(o.pos.offset(0.5, 0.5, 0.5)) > 3.5 && goals) await walk(new goals.GoalGetToBlock(o.pos.x, o.pos.y, o.pos.z), `the ${o.kind}`, 20000);
      look();
      await hands.holdSafe(bot, { isFood: (b, i) => food.isFood(b, i) && food.plain(i) });
      const block = bot.blockAt(o.pos); if (block?.name !== o.kind) throw new Error(`the ${o.kind} is gone`);
      let t; const late = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`the ${o.kind} didn't open`)), 8000); });
      let w; try { w = await Promise.race([bot.openBlock(block), late]); } finally { clearTimeout(t); }
      try { const c = clicks.create(bot, w, { delayMs: 250, check: look, log }); await c.sync(); return await fn(w, c); }
      finally { try { if (bot.currentWindow === w) bot.closeWindow(w); } catch {} await require("./core-lib").pace(bot, "window", 300); }
    }
    // The next load, if there is any. false: nothing went in.
    async function load(o, w, c) {
      const set = food.allowedSet(cfg, bot), stacks = new Map();
      for (const s of c.inv()) { const i = w.slots[s]; if (i && food.cookable(bot, i, cfg, set)) stacks.set(i.name, (stacks.get(i.name) || 0) + i.count); }
      const next = [...stacks].sort((a, b) => b[1] - a[1])[0]; if (!next || todo <= 0) return false;
      const want = Math.min(PER, todo, next[1]);
      const f = w.slots[1]?.name, name = f && perFuel(f) ? f : fuels(bot)[0], per = perFuel(name);
      if (!f && !name) { noFuel = true; return false; }
      // The fuel first: put under food that is there already, it is gone at once and looks as if it was never put in.
      const need = Math.ceil(want / per); let there = w.slots[1]?.count || 0;
      if (there < need) there = await c.fill(1, [name], need);
      if (!there) { noFuel = true; return false; }
      // From here on something may be in there, also when it is stopped in the middle of it.
      Object.assign(o, { in: next[0], busy: true, seen: Infinity, due: 0 });
      const got = await c.fill(0, [next[0]], Math.min(want, Math.floor(there * per))); if (!got) { o.busy = false; return false; }
      todo -= got; o.due = Date.now() + got * itemMs[o.kind] + 500;
      return true;
    }
    async function out(o, w, c) { if (w.slots[2] && food.COOKED[o.in] === w.slots[2].name) cooked += await c.shift(2); }

    // Everything out. One more may get done while the bot takes the raw ones, so the cooked ones last.
    async function clear(o, w, c) { await out(o, w, c); if (w.slots[0]?.name === o.in) await c.shift(0); await out(o, w, c); }

    try {
      bot.torikCooking = true;   // food.js: no raw bites meanwhile
      for (const o of all) {
        if (jobs.length >= OVENS || todo <= 0 || noFuel) break;
        const k = key(o.pos); if (inUse.has(k) || spoken(skip).has(k)) continue;   // somebody may have come for it since
        inUse.set(k, bot); let mine = false;
        try { mine = await at(o, async (w, c) => { if (w.slots[0] || w.slots[2]) return false; return load(o, w, c); }); }
        catch (e) { if (o.busy) jobs.push(o); check(); log("info", `cooking at the ${o.kind} at ${key(o.pos)}: ${e.message}`); mine = o.busy; }
        if (mine) { if (!jobs.includes(o)) jobs.push(o); if (jobs.length === 1) say(`cooking its raw food at a ${o.kind} (${raw0} pieces)`); } else inUse.delete(k);
      }
      if (!jobs.length) return done(0, noFuel ? `has nothing to burn, so its ${raw0} raw food stays raw` : "every furnace close by is in use or out of reach");
      while (jobs.some(o => o.busy)) {
        check(); if (!bot.entity) break;
        const o = jobs.filter(x => x.busy && Date.now() >= x.due).sort((a, b) => a.due - b.due)[0];
        if (!o) { await wait(stepMs); continue; }
        try {
          await at(o, async (w, c) => {
            await out(o, w, c);
            const rest = w.slots[0]?.count || 0;
            if (rest && rest < o.seen) { o.seen = rest; o.due = Date.now() + (rest + 1) * itemMs[o.kind]; return; }   // a slow server; as long as it gets less
            if (rest) { await clear(o, w, c); o.busy = false; return; }   // it burns no more: the raw food comes back
            o.busy = false;
            await load(o, w, c);
          });
        } catch (e) { check(); o.failed = (o.failed || 0) + 1; o.due = Date.now() + 3000; if (o.failed > 2) { log("warn", `couldn't get the food out of the ${o.kind} at ${key(o.pos)}: ${e.message}`); o.busy = false; } }
      }
      over = true;
    } finally {
      bot.torikCooking = before;
      // Stopped half way: what is in there comes out again, cooked or not.
      if (!over && bot.entity) for (const o of jobs) if (o.busy) try { await at(o, async (w, c) => { await clear(o, w, c); }, { quiet: true }); } catch (e) { log("warn", `left ${words(o.in)} in the ${o.kind} at ${key(o.pos)}: ${e.message}`); }
      for (const [k, b] of inUse) if (b === bot) inUse.delete(k);
    }
    return done(cooked, cooked ? `cooked ${cooked} food at a furnace close by` : "nothing came out of the furnace");
  }
  // The furnaces something cooks in right now, [[x, y, z], ...].
  const using = () => [...inUse.keys()].map(k => k.split(",").map(Number));
  return { cook, ovens, using };
}
module.exports = { createCook, FUEL, perFuel };
