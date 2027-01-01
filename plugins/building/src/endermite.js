// The endermite over an Enderman grinder: one bot gets what it takes, names the tag in an anvil, climbs into the loading room
// (loader.js), throws ender pearls at its own feet until an endermite appears, names it, and sends it out to its place over the
// hole in a minecart. Whoever holds the pit never goes outside, so nothing can push it down.
//
// What the game does (tried on a real server): one pearl in 20 leaves an endermite where the thrower stood. A pearl hurts with five
// points. Without a name an endermite is gone after two minutes, with one it stays. It bites whoever stands next to it.
const { Vec3 } = require("vec3");
const lib = require("./core-lib"), handmade = require("./handmade");
const OWNER = "enderman-lure", LOAD = 48, LEAST = 16, CARTS = 2, COOL = 1050, SAFE = 17, NAME_MAX = 35;
const PAPER = 1, NUGGETS = ["iron_nugget", "gold_nugget", "copper_nugget"], words = n => String(n).replace(/_/g, " ");
const JOKES = ["Mite Wazowski", "Mitey Mouse", "Luke Skycrawler", "Obi-Wan Kenomite", "Darth Mite", "Buzz Mityear", "Bilbo Buggins", "Indiana Bugs", "Harry Pester", "Bug Lightyear", "The Mitey Ducks", "Sherlock Crawlmes", "Dwight Mitey", "Optimus Pest", "Mitey Morphin", "Bugs Bunnymite"];   // nobody real
// What a user types: one line, no color codes, as long as an anvil takes.
const clean = v => String(v ?? "").replace(/§./g, "").replace(/[\u0000-\u001f\u007f§]/g, "").trim().slice(0, NAME_MAX);
const joke = (last = null) => { const l = JOKES.filter(n => n !== last); return l[Math.floor(Math.random() * l.length)]; };

const sleep = ms => new Promise(done => setTimeout(done, ms)), ask = (fn, none = null) => { try { return fn() ?? none; } catch { return none; } };
class Stop extends Error { constructor(kind, text) { super(text || kind); this.kind = kind; this.cancelled = true; } }
const short = (text, wants = []) => Object.assign(new Error(text), { short: true, wants });

// Who sits in what: mineflayer doesn't keep a rider's vehicle up to date, so the server's own word is noted from when the bot joined on.
const seats = new WeakMap();
function ridersOf(bot) {
  if (seats.has(bot)) return seats.get(bot); const riders = new Map(), out = v => { for (const [r, c] of riders) if (c === v) riders.delete(r); }; seats.set(bot, riders);
  for (const e of Object.values(bot.entities || {})) if (e.vehicle && bot.entities[e.vehicle.id]) riders.set(e.id, e.vehicle.id);
  bot._client?.on?.("set_passengers", p => { out(p.entityId); for (const r of p.passengers || []) riders.set(r, p.entityId); }); bot.on("entityGone", e => { out(e.id); riders.delete(e.id); }); return riders;
}
const mid = p => new Vec3(p.x + 0.5, p.y, p.z + 0.5), flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
// The endermite at its place, as this bot sees it. A rider's own position isn't kept up to date, its cart's is.
const cartsOf = bot => Object.values(bot.entities || {}).filter(e => e.name === "minecart" && e.position), mitesOf = bot => Object.values(bot.entities || {}).filter(e => e.name === "endermite" && e.position && e.isValid !== false);
function whereIs(bot, e) { const v = ridersOf(bot).get(e.id), c = v !== undefined && bot.entities[v]; return c ? c.position : e.position; }
const atEnd = (p, line) => flat(p, mid(line.end)) < 1.1 && Math.abs(p.y - line.end.y) < 1.5;
const sits = (bot, line) => mitesOf(bot).find(e => atEnd(whereIs(bot, e), line)) || null;

// o: { bot, id, line: the rails in the world's own numbers (loader.js lines), room(): the grinder's view (index.js), anvils(): [{ x, y, z }], storage(): where the bot's things come from,
//   name: for the tag, buy(item): { most, keep, purpose } | null, mayBuy(item), shared(), goals, online(), show(text), log(level, text), waits, tools: for tests }
function createWorker({ bot, id, line, room = () => null, anvils = () => [], storage = () => null, name, buy = () => null, shared, goals, online = () => true, show = () => {}, log = () => {}, waits = {} }) {
  const T = lib("trade"), inv = T.inventory, A = lib("anvil"), riders = ridersOf(bot), now = Date.now; let stopped = null, dead = false, used = 0; const waiting = new Set(), named = new Set();
  const cool = waits.cool ?? COOL;

  // ---- It can be broken off at any moment, also in the middle of a walk
  const why = () => stopped || (!online() || !bot.entity ? new Stop("stop", "the bot left") : dead || !(bot.health > 0) ? new Stop("dead", "the bot died") : bot.torikHold ? new Stop("hold", "Combat & safety has the bot") : null);
  const check = () => { const w = why(); if (w) throw w; };
  async function race(p) { Promise.resolve(p).catch(() => {}); check(); let no; const broken = new Promise((_, r) => { no = r; waiting.add(r); }); broken.catch(() => {}); try { return await Promise.race([p, broken]); } finally { waiting.delete(no); } }
  const poke = () => { const w = why(); if (w) for (const no of [...waiting]) no(w); }, pause = ms => race(sleep(ms));
  const until = async (test, ms, every = 50) => { const end = now() + ms; for (;;) { const v = test(); if (v) return v; if (now() >= end) return null; await pause(every); } };
  const walk = (goal, label, ms = 90000) => race(T.fence.walk(bot, goal, { ms, label, cancelled: () => !!why(), alive: online })), common = { goals, walk, say: () => {}, check };
  const items = () => bot.inventory.items(), count = n => items().reduce((c, i) => c + (i.name === n ? i.count : 0), 0), level = () => bot.experience?.level || 0;
  const tagName = i => ask(() => clean(textOf(i.customName)), ""), isTagged = i => i?.name === "name_tag" && !!i.customName;
  async function hold(test) { for (let k = 0; k < 4; k++) { const i = items().find(test); if (!i) return false; if (bot.heldItem && test(bot.heldItem)) return true; await race(bot.equip(i, "hand")); if (bot.heldItem && test(bot.heldItem)) return true; await pause(150); } return false; }

  // ---- What it takes: from storage first, then made by hand, and bought last
  async function fetch(item, need, pick = null) {
    const more = need - count(item), api = storage(); if (more <= 0 || !api) return; const r = await T.chests.takeFromNetwork(bot, { api, item, need: more, ...common, by: OWNER, keepFree: 2, exact: true, ...(pick ? { pick } : {}) }); check(); return r.got;
  }
  const benches = () => ask(() => bot.findBlocks({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 96, count: 8 }), []).map(p => [p.x, p.y, p.z]), makes = item => handmade.ways(bot.registry, item).length > 0;
  async function make(item, n) {
    const tables = benches(), at = tables.length ? { at: { tables, furnaces: [], walk: (x, y, z) => walk(new goals.GoalNear(x, y, z, 2), "the crafting table") } } : {}; show(`making a ${words(item)}`);
    await race(handmade.make(bot, item, n, { say: () => {}, check, log: () => {}, ...at }));
  }
  async function cart() {
    await fetch("minecart", CARTS); const lack = CARTS - count("minecart"); if (lack <= 0) return;
    await fetch("iron_ingot", 5 * lack); const n = Math.min(lack, Math.floor(count("iron_ingot") / 5)); if (n) await make("minecart", n);
    if (!count("minecart")) throw short("no minecart, and no 5 iron ingots to make one", [{ item: "iron_ingot", count: 5 * CARTS }]);
  }
  async function tag() {
    if (count("name_tag")) return; show("getting a name tag"); await fetch("name_tag", 1, () => true); if (count("name_tag")) return;
    let can = makes("name_tag"), no = null; const wants = [];
    if (can) {
      await fetch("paper", PAPER); if (count("paper") < PAPER) wants.push({ item: "paper", count: PAPER });
      const has = () => [...NUGGETS, "iron_ingot"].some(n => count(n)); for (const n of [...NUGGETS, "iron_ingot"]) if (!has()) await fetch(n, 1); if (!has()) wants.push({ item: "iron_ingot", count: 1 });
      if (!wants.length) { try { if (!NUGGETS.some(n => count(n))) await make("iron_nugget", 1); await make("name_tag", 1); } catch (e) { check(); no = `crafting one didn't work: ${e.message}`; } if (count("name_tag")) return; can = false; }   // an older server behind a newer connection knows no recipe
    }
    const pay = buy("name_tag"), S = shared().shop;
    if (pay?.on && S && (!can || pay.now)) {
      show("buying a name tag"); const io = { check, say: () => {} }, l = await race(S.look(id, io)); if (!l.ok) no = l.why;
      else if (!(S.price("name_tag").buyEach > 0)) no = "the shop doesn't sell name tags";
      else { const has = await race(S.balance(id, io)), most = Math.min(pay.most, has === null ? 0 : has - pay.keep); if (!(most > 0)) no = "there is no money for one"; else { const r = await race(S.buy(id, "name_tag", 1, { maxCost: most, mostCost: most, purpose: pay.purpose, ...io })); if (r.got) log("info", `bought a name tag for ${r.spent}`); else no = r.why; } }
      if (count("name_tag")) return;
    }
    throw short(`no name tag: none is in storage, ${wants.length ? `and there is no ${wants.map(w => words(w.item)).join(" or ")} to make one` : can === makes("name_tag") ? "and this version of the game has no recipe for it" : "and it couldn't make one"}${no ? `. ${no[0].toUpperCase()}${no.slice(1)}` : pay?.on ? "" : ". Buying is switched off for this base"}`, wants);
  }
  // Pearls: what the bots have in storage, and what lies in the grinder's own chest.
  async function pearls(need = LOAD) {
    if (count("ender_pearl") >= need) return; show("getting ender pearls"); await fetch("ender_pearl", need); if (count("ender_pearl") >= need) return;
    const c = room()?.chests?.[0]; if (c) await T.chests.useChest(bot, c, { ...common, label: "the grinder's chest" }, w => inv.takeFromChest(bot, w, "ender_pearl", { keepFree: 2, check, max: need - count("ender_pearl"), exact: true })); check();
  }
  // In front of the shaft: it hits what comes down, until it has the pearls (they fall into the grinder's chest) and the level it needs.
  async function farm(ok, what) {
    const p = room()?.stand, c = shared().combat; if (!p || !c?.setOverride) throw short(`${what}, and without Combat & safety it can't get ${/level/.test(what) ? "one" : "them"} at the grinder`); const end = now() + (waits.farm ?? 12 * 60000), at = new goals.GoalNear(p.x, p.y, p.z, 0.8);
    show(`${what}: hitting endermen at the grinder`); await walk(at, "the grinder");
    while (!ok() && now() < end) {
      try { c.setOverride(id, OWNER, { killAura: true, auraDefend: false, auraAutoSwitch: true, auraIgnoreNamed: false, auraOnly: ["enderman"], autoArmor: false }); await until(ok, waits.round ?? 60000, 1000); } finally { c.setOverride(id, OWNER, QUIET); }
      if (!ok()) { await pearls(); await walk(at, "the grinder"); }
    }
    if (!ok()) throw short(`${what}. None came at the grinder either: too few endermen fall down`);
  }
  // The name goes on in an anvil, for one level. Without it a tag does nothing.
  async function rename() {
    const has = items().find(isTagged); if (has) return tagName(has) || name; if (level() < 1) await farm(() => level() >= 1, "it has no level for the anvil");
    const a = [...anvils(), ...ask(() => bot.findBlocks({ matching: ["anvil", "chipped_anvil", "damaged_anvil"].map(n => bot.registry.blocksByName[n].id), maxDistance: 64, count: 4 }), [])].filter(p => { const b = bot.blockAt(new Vec3(p.x, p.y, p.z)); return !b || /anvil$/.test(b.name); }).sort((p, q) => bot.entity.position.distanceTo(mid(p)) - bot.entity.position.distanceTo(mid(q)))[0];
    if (!a) throw short("no anvil: the name tag needs one to get its name. Add the Anvil room", [{ item: "anvil", count: 1, build: true }]);
    show(`writing "${name}" on the name tag`); if (bot.entity.position.distanceTo(mid(a)) > 6) await walk(new goals.GoalNear(a.x, a.y, a.z, 3), "the anvil");
    for (let k = 0; k < 3; k++) {
      const w = await race(A.openAnvil(bot, a, common));
      try {
        const C = lib("clicks").create(bot, w, { delayMs: 200, check, log: () => {} }); for (const s of [0, 1]) if (w.slots[s]) await C.shift(s);
        const slot = inv.playerSlots(w).find(s => w.slots[s]?.name === "name_tag"); if (slot === undefined) throw new Error("the name tag isn't in the bag any more");
        await C.shift(slot); if (w.slots[0]?.name !== "name_tag") continue;
        bot._client.write("name_item", { name });
        await until(() => w.slots[2]?.name === "name_tag" && w.slots[2].customName, 3000); if (!w.slots[2]) await C.sync(); if (!w.slots[2]) { await C.shift(0); continue; }
        await C.shift(2); await C.sync();
      } finally { if (bot.currentWindow === w) { try { bot.closeWindow(w); } catch {} } A.syncInventory(bot, w); await lib.pace(bot, "window", 300); }
      if (await until(() => items().find(isTagged), 1500)) return name;
    }
    throw new Error("the anvil didn't put the name on the tag");
  }

  // ---- Up and down the ladder, and the two steps at the top. The way is one block wide with walls all round, so it is walked by hand.
  const me = () => bot.entity.position, inRoom = () => Math.abs(me().y - line.pit.y) < 1.3 && (flat(me(), mid(line.pit)) < 0.8 || flat(me(), mid(line.step)) < 0.8), inShaft = () => flat(me(), mid(line.top)) < 0.75 && me().y > line.foot.y + 0.6;
  const keys = l => { for (const k of ["forward", "back", "left", "right", "jump", "sneak", "sprint"]) bot.setControlState(k, l.includes(k)); };
  async function go(p, near = 0.15, more = [], ms = 4000) {
    const to = mid(p), end = now() + ms; try { while (flat(me(), to) > near) { if (now() > end) return false; await race(bot.look(Math.atan2(me().x - to.x, me().z - to.z), 0, true)); keys(["forward", ...(flat(me(), to) < 0.5 ? ["sneak"] : []), ...more]); await pause(50); } return true; } finally { keys([]); }
  }
  async function up() {
    if (inRoom()) return; const W = line.wall;
    for (let k = 0; k < 3 && !inRoom(); k++) {
      if (!inShaft()) { show("climbing to the loading room"); await walk(new goals.GoalNear(line.foot.x, line.foot.y, line.foot.z, 1), "the ladder of the grinder"); if (!await go(line.foot, 0.25)) continue; }
      await race(bot.look(Math.atan2(-W[0], -W[1]), 0, true)); let best = me().y, since = now();
      try { keys(["forward", "jump"]); while (me().y < line.pit.y + 0.05 && now() - since < 3000) { await pause(50); if (me().y > best + 0.05) { best = me().y; since = now(); } } } finally { if (me().y < line.pit.y) keys([]); }
      if (me().y >= line.pit.y) await go(line.step, 0.25, ["jump"]);
    }
    if (!inRoom()) throw new Error("it doesn't get up the ladder into the loading room. Does all of it stand?");
  }
  async function down() {
    if (inRoom()) { if (flat(me(), mid(line.pit)) < 0.8) await go(line.step, 0.2); await go(line.top, 0.2); } if (!inShaft()) return;
    const end = now() + 60000; keys([]); while (me().y > line.foot.y + 0.1 && now() < end) await pause(100); await go({ x: line.foot.x - line.wall[0], y: line.foot.y, z: line.foot.z - line.wall[1] }, 0.3, [], 2500);
  }

  // ---- In the pit
  const stands = p => bot.blockAt(new Vec3(p.x, p.y, p.z))?.name, look = dx => race(bot.lookAt(dx, true));
  // An empty cart at the end, or one left in the pit: hit until it breaks. It is within reach from the pit.
  async function clear() {
    const old = () => cartsOf(bot).find(c => ![...riders].some(([r, v]) => v === c.id && bot.entities[r]) && (atEnd(c.position, line) || flat(c.position, mid(line.pit)) < 3.2 && Math.abs(c.position.y - line.pit.y) < 1)); if (!old()) return;
    const front = { x: line.pit.x + line.way[0] * 0.2, y: line.pit.y, z: line.pit.z + line.way[1] * 0.2 }; await go(front, 0.08, [], 1500); const weapon = items().find(i => /_(sword|axe|pickaxe)$/.test(i.name)); if (weapon) await race(bot.equip(weapon, "hand"));
    for (let k = 0; k < 12; k++) { const c = old(); if (!c) return; await look(c.position.offset(0, 0.35, 0)); bot.attack(c); await pause(300); }
    if (old()) throw new Error("an old minecart stands on the rail over the hole and doesn't break");
  }
  const mine = () => mitesOf(bot).filter(e => !atEnd(whereIs(bot, e), line) && flat(whereIs(bot, e), mid(line.pit)) < 2.6 && Math.abs(whereIs(bot, e).y - line.pit.y) < 1.6).sort((a, b) => flat(a.position, me()) - flat(b.position, me()))[0] || null;
  // Every pearl costs it five points: it eats, and waits until it can take another one.
  async function strength() {
    const E = shared().autoeat; let best = bot.health, since = now();
    while (bot.health < SAFE) { show(`healing, ${Math.floor(bot.health)} of ${SAFE}, ${used} pearls so far`); if (bot.food < 19 && E?.eatNow) await race(E.eatNow(bot, { lowHealth: true }).catch(() => null)); await pause(500); if (mine()) return; if (bot.health > best) { best = bot.health; since = now(); } else if (bot.health < best) best = bot.health; if (now() - since > (waits.heal ?? 90000)) throw short("it doesn't heal: it has nothing to eat left"); }
  }
  async function pearl() {
    const had = count("ender_pearl"), at0 = now(); if (!await hold(i => i.name === "ender_pearl")) return false; await race(bot.look(bot.entity.yaw, -Math.PI / 2, true)); await pause(60); bot.activateItem(); used++;
    await until(() => mine(), Math.max(0, cool - (now() - at0))); await pause(50); return count("ender_pearl") < had;
  }
  async function send(m) {
    if (!named.has(m.id)) {
      show("naming the endermite"); const had = count("name_tag");
      for (let k = 0; k < 14 && !named.has(m.id); k++) { if (!bot.entities[m.id]) return false; if (!await hold(isTagged)) throw new Error("the name tag is gone"); await look(m.position.offset(0, 0.15, 0)); await race(bot.activateEntity(m)); if (await until(() => count("name_tag") < had, 350)) named.add(m.id); }
      if (!named.has(m.id)) return false; log("info", `the endermite is called ${name}`);
    }
    show("sending the endermite out"); const before = new Set(cartsOf(bot).map(c => c.id)), fresh = () => cartsOf(bot).find(c => !before.has(c.id)), rail = bot.blockAt(new Vec3(line.pit.x, line.pit.y, line.pit.z));
    await go(line.pit, 0.2, [], 1000); await until(() => flat(m.position, mid(line.pit)) < 0.75, 4000);
    for (let k = 0; k < 4 && !fresh(); k++) { if (!await hold(i => i.name === "minecart")) return false; await look(mid(line.pit).offset(0, 0.1, 0)); await race(bot.activateBlock(rail, new Vec3(0, 1, 0), new Vec3(0.5, 0.1, 0.5)).catch(() => {})); await until(fresh, 700); }
    const c = fresh(); if (!c) throw new Error("the minecart doesn't go onto the rail");
    const there = await until(() => riders.get(m.id) === c.id && atEnd(c.position, line), 5000); if (there) { await pause(waits.settle ?? 1500); if (sits(bot, line)) return true; } await clear(); return false;
  }
  // Nothing may stay in the room: it would come down the ladder and bite whoever stands at the grinder.
  async function rid(m) { const w = items().find(i => /_(sword|axe)$/.test(i.name)); if (w) await race(bot.equip(w, "hand")); for (let k = 0; k < 20 && bot.entities[m.id]; k++) { await look(m.position.offset(0, 0.15, 0)); bot.attack(m); await pause(650); } }
  async function bring() {
    for (const [p, n] of [[line.pit, "powered_rail"], [line.end, "powered_rail"]]) if (stands(p) !== n) throw new Error("the rails of the loading room aren't all there"); if (sits(bot, line)) return true;
    await go(line.pit, 0.2); await clear(); let refused = 0;
    for (;;) {
      check(); const m = mine();
      if (m) { if (count("minecart")) { if (await send(m)) return true; continue; } await rid(m); throw short("the endermite didn't get into the minecart", [{ item: "iron_ingot", count: 5 * CARTS }]); }
      if (!count("minecart")) throw short("no minecart left", [{ item: "iron_ingot", count: 5 * CARTS }]); if (!items().some(isTagged)) throw short("the name tag is used up"); if (!count("ender_pearl")) return false;
      if (bot.health < SAFE) { await strength(); continue; } if (flat(me(), mid(line.pit)) > 0.3) await go(line.pit, 0.2);
      show(`throwing ender pearls, ${used} so far, about 20 on average`); if (await pearl()) refused = 0; else if (++refused >= 4) throw new Error("the server doesn't let it throw ender pearls there");
    }
  }

  // What is left over goes back to where the others can use it.
  async function leftovers() {
    const mine = i => /^(ender_pearl|minecart|name_tag)$/.test(i.name), c = ask(() => storage()?.dropoffChest?.(bot)); if (!c || !items().some(mine)) return;
    try { await T.chests.useChest(bot, c, { ...common, label: "the drop-off chest" }, w => inv.putIntoChest(bot, w, mine, { check })); } catch (e) { check(); log("info", `couldn't put the rest away: ${e.message}`); }
  }
  const QUIET = { killAura: false, auraDefend: false, autoArmor: false };   // an endermite without a name yet is fair game for Kill Aura
  const onDeath = () => { dead = true; poke(); };
  return {
    used: () => used,
    // -> { ok, was, name, used, error, short, wants }. look: only whether it is there.
    async run({ look: only = false } = {}) {
      const c = shared().combat, timer = setInterval(poke, 250); timer.unref?.(); bot.on("death", onDeath); try { c?.setOverride?.(id, OWNER, QUIET); } catch {}
      try {
        if (inRoom() || inShaft()) await down();   // from an earlier try
        const p = room()?.stand; if (p && flat(me(), mid(p)) > 24) { show("going to the grinder"); await walk(new goals.GoalNear(p.x, p.y, p.z, 2), "the grinder", 180000); }
        if (await until(() => sits(bot, line), waits.look ?? 4000)) return { ok: true, was: true, used }; if (only) return { ok: false, used };
        await tag(); const text = await rename(); await cart(); await pearls(); if (count("ender_pearl") < LEAST) await farm(() => count("ender_pearl") >= LEAST, "too few ender pearls");
        try { if (shared().autoeat?.restock) await race(shared().autoeat.restock(bot, { travel: false, check, say: () => {} })); } catch (e) { check(); }
        let ok = false; try { await up(); ok = await bring(); } finally { if (!why()) await down().catch(e => log("info", `coming down: ${e.message}`)); }
        await leftovers(); return ok ? { ok: true, name: text, used } : { ok: false, used, error: `${used} ender pearls and no endermite yet` };
      } catch (e) { return { ok: false, used, error: dead ? "the bot died" : e.message, short: !!e.short, wants: e.wants || [], gone: e instanceof Stop || dead }; }
      finally { clearInterval(timer); bot.removeListener("death", onDeath); try { keys([]); bot.pathfinder?.setGoal(null); } catch {} try { c?.clearOverride?.(id, OWNER); } catch {} }
    },
    stop() { stopped ||= new Stop("stop", "stopped"); poke(); }
  };
}
// The words of a name, whichever way the version writes it.
function textOf(v) { if (v == null) return ""; if (typeof v === "string") { try { return textOf(JSON.parse(v)); } catch { return v; } } if (Array.isArray(v)) return v.map(textOf).join(""); if (typeof v !== "object") return String(v); if (v.type === "string" || v.type === "compound") return textOf(v.value); return textOf(v.text) + textOf(v.extra); }
module.exports = { createWorker, sits, ridersOf, clean, joke, JOKES, OWNER, NAME_MAX };
