// One villager hall, shared by all bots that work in it: its spots, which bot has which one, and which
// books are found, held or still missing. A spot's state:
//   empty   no villager there                     look    a villager nobody has looked at yet
//   open    not traded with yet: to reroll        found   offers a wanted book, waits to be locked
//   locked  traded with; its books are its own    stuck   can't be rerolled now, `why` says it
// A spot with `farmer` gets a composter instead of a lectern, and a villager that buys crops (farmers.js).
// The game thinks a villager can walk out under a closed trapdoor. So every jobless one in the hall reserves a
// job block that is set down anywhere, also one that can't get there. Waiting villagers therefore get a plain
// block in front of them (a plug), which is taken out only while a bot works on that spot.
const targets = require("./targets");
const { world } = require("./reach");
const farmers = require("./farmers");
const { shownJob } = require("./shown");
const { looker, states, around, spotOf, key } = require("./place");
const PLUG = /_planks$|^(dirt|cobblestone|cobbled_deepslate|stone|netherrack|end_stone)$/;
const GONE_MS = 30000, NEAR = 24;
// Working out a cell's shape takes hundreds of block lookups, so the answer is kept: the blocks right around
// the cell are compared at most every LOOK_MS, and the whole shape is worked out again when one of them
// changed or the answer is old (the aisle may have changed too; sooner when the cell was no good).
// One scan works out at least MIN_SHAPES and then goes on for BUDGET_MS at most. Whoever wants the rest scans again.
const LOOK_MS = 4000, OLD_MS = 2 * 60000, OLD_BAD_MS = 20000, BUDGET_MS = 6, MIN_SHAPES = 4;

function createHall({ id, info, store, lib, server, farmersHere = () => 0, copiesHere = () => 0, kitHere = () => ({}), gateMs = 20000, now = Date.now }) {
  const spots = new Map(store.spots(id).map(s => [s.id, { ...s, missingSince: null }])),   // since when somebody is missing starts anew: right after a start the figures aren't there yet
     claims = new Map(), loose = new Map();
  let counts = store.counts(id), all = null, wantedList = null, basis = "";
  const save = s => store.saveSpot(id, s);
  const set = (s, change) => { Object.assign(s, change); save(s); return s; };

  // A villager's job, null when it can't be told. The game doesn't send what is still as it was born: once any
  // villager here showed a job, one that shows nothing has none.
  // One that is shown as a player has its job written over it on servers that do so. signs: null until one was seen, false once one was wrong.
  // tells(): the server is heard when a villager shown as a player changes its job (see news in work.js). Kept, so nobody waits long again.
  const tells = yes => { if (yes && !counts.tells) addCounts({ tells: true }); return !!counts.tells; };
  let shows = false, signs = null, registry = null; const distrust = () => { signs = false; }, signed = () => signs === true;
  function jobOf(e) {
    if (e?.type === "player" && signs !== false) { const j = shownJob(registry, e); if (j) signs = true; return j; }
    if (e?.name !== "villager") return null; const j = lib("trade").professions.villagerProfession(e); if (j) shows = true; return j || (shows ? "none" : null);
  }

  // ---- Farmers
  const blockOf = s => s.farmer ? "composter" : "lectern", isFarmer = s => !!s.farmer && s.state !== "empty";
  const farmerSpots = () => [...spots.values()].filter(isFarmer);
  // Villagers become farmers until there are enough: first one that is a farmer already, then the nearest without a job block.
  function assign(bot) {
    const base = farmersHere(); if (!base) return; const own = [...spots.values()].some(s => s.farm), plots = [...spots.values()].filter(s => s.farm && s.state !== "empty"), have = own ? plots.filter(isFarmer) : farmerSpots(), me = bot.entity.position, crops = store.config().crops; if (have.length >= (own ? plots.length : farmers.wanted(base, have, crops))) return;   // a trading hall of its own: everybody in it, and nobody in the librarians' cells
    const { grown } = villagersNear(bot), job = s => jobOf(occupant(grown, s));
    const far = s => Math.hypot(me.x - s.villager.x, me.y - s.villager.y, me.z - s.villager.z), rank = s => job(s) === "farmer" ? 0 : s.hasLectern ? 2 : 1;
    const l = (own ? plots : [...spots.values()]).filter(s => !s.farmer && !claims.has(s.id) && (["look", "open"].includes(s.state) || s.state === "stuck" && s.retryAt) && !s.open && s.seenAt === lastSeen && job(s) !== "nitwit").sort((a, b) => rank(a) - rank(b) || far(a) - far(b));
    for (const s of own ? l : l.slice(0, 1)) set(s, { farmer: true, state: "look", tries: 0, why: null, retryAt: null, offers: null, hasLectern: false });
  }
  function holdFarmer(s) {
    if (!farmers.fits(s.offers, store.config().crops, s.tries || 0)) return null;
    set(s, { state: "found", target: null, book: null, price: null, foundAt: now(), why: null }); sure.set(s.id, now()); return s;
  }

  // ---- Books
  function books() {
    const cfg = store.config(), k = JSON.stringify([cfg.books, cfg.level, server(), store.seen()]);
    if (k !== basis) { basis = k; all = targets.catalogue(server(), store.seen()); wantedList = targets.wanted(all, cfg); }
    return { all, wanted: wantedList };
  }
  // Which spot has which wanted book. A villager this plugin locked counts for its book for good; one
  // that somebody had traded with before counts when its level is good enough.
  function covered() {
    const out = new Map(), { wanted } = books();
    for (const s of spots.values()) if (!s.farmer && (s.state === "locked" || s.state === "found")) {
      if (s.target) { if (!out.has(s.target)) out.set(s.target, s.id); continue; }
      for (const o of s.offers || []) if (targets.isBook(o)) for (const e of o.book) { const t = wanted.find(t => t.key === e.key); if (t && e.level >= t.level && !out.has(t.key)) out.set(t.key, s.id); }
    }
    return out;
  }
  const missing = () => { const c = covered(); return books().wanted.filter(t => !c.has(t.key)); };
  // When a bot last saw that a found villager was still untraded. Only in memory: after a start every one is
  // looked at again, because the program may have stopped between the trade that locks and writing it down.
  const sure = new Map(), CHECK_MS = 10 * 60000;
  const toCheck = s => s.state === "found" && !(now() - sure.get(s.id) < CHECK_MS), checked = s => sure.set(s.id, now()), doubt = s => sure.delete(s.id);
  // With hardly more villagers left than books a kit still needs from this hall, only those are taken.
  function first() {
    const all = missing(), kit = new Set(Object.keys(kitHere()).map(k => k.split("@")[0])), own = kit.size ? all.filter(t => kit.has(t.key)) : []; if (!own.length) return all;
    return [...spots.values()].filter(s => !s.farmer && !s.farm && ["look", "open", "stuck"].includes(s.state)).length <= own.length ? own : all;
  }
  // Takes a wanted book for a spot, if its offers have one that is still missing.
  function hold(s) {
    const hit = targets.match(s.offers || [], first(), store.config(), counts.dry); if (!hit) return null;
    set(s, { state: "found", target: hit.target.key, book: targets.label(hit.target.name, hit.level, hit.target.max), price: hit.price, foundAt: now(), why: null });
    sure.set(s.id, now()); counts = { ...counts, dry: 0 }; store.setCounts(id, counts); return hit;
  }
  function tried(seconds) { counts = { ...counts, tries: counts.tries + 1, dry: counts.dry + 1, seconds: counts.seconds ? counts.seconds * 0.95 + seconds * 0.05 : seconds }; store.setCounts(id, counts); }

  // ---- Spots
  const here = bot => !!info().dimension && world(bot.game?.dimension) === world(info().dimension);
  function add(cell, spot) {
    const k = key(cell); let s = spots.get(k);
    if (!s) spots.set(k, s = { id: k, state: "empty", tries: 0 });
    const changed = JSON.stringify([s.villager, s.lectern, s.stands, s.open]) !== JSON.stringify([spot.villager, spot.lectern, spot.stands, spot.open]);
    if (spot.farm !== undefined && !!s.farm !== spot.farm) set(s, { farm: spot.farm || undefined });
    if (changed) set(s, { villager: spot.villager, lectern: spot.lectern, stands: spot.stands, open: spot.open });
    return s;
  }
  const inCell = (e, c) => Math.abs(e.position.x - c.x - 0.5) < 0.95 && Math.abs(e.position.z - c.z - 0.5) < 0.95 && Math.abs(e.position.y - c.y) < 1.2;
  function villagersNear(bot) {
    registry = bot.registry;
    const v = lib("trade").villagers, me = bot.entity.position, baby = (bot.registry?.entitiesByName?.villager?.metadataKeys || []).indexOf("baby"), grown = [], small = [];
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || (e.name !== "villager" && e.type !== "player")) continue;
      if (e.name === "villager" && baby >= 0 && (e.metadata || [])[baby] === true) small.push(e);
      else if ((e.name === "villager" || v.isRealisticVillager(bot, e)) && e.position.distanceTo(me) <= 64) grown.push(e);
    }
    return { grown, small };
  }
  // The villager in a spot's cell, the one nearest to its middle.
  // A figure that answered no click: something the server forgot to take away may stand in the same cell, so another one there goes first.
  const deaf = new WeakSet(), silent = (e, on) => { if (e) on ? deaf.add(e) : deaf.delete(e); };
  function occupant(grown, s) { let best = null, d = Infinity; for (const e of grown) { if (!inCell(e, s.villager)) continue; const n = away(e, s) + (deaf.has(e) ? 10 : 0); if (n < d) { best = e; d = n; } } return best; }
  const villagerAt = (bot, s) => occupant(villagersNear(bot).grown, s);
  const away = (e, s) => Math.hypot(e.position.x - s.villager.x - 0.5, e.position.z - s.villager.z - 0.5);

  // The shape of a cell: { spot } or { why }, null when it isn't loaded, undefined when this scan has no time left for it.
  const shapes = new Map();
  function shape(bot, cell, state, left) {
    const k = key(cell), t = now(); let m = shapes.get(k); if (m && left && t - m.looked < LOOK_MS) return m.r;
    const sign = around(state, cell); if (sign === null) return null;
    if (m && left && m.sign === sign && t - m.at < (m.r.spot ? OLD_MS : OLD_BAD_MS)) { m.looked = t; return m.r; }
    if (left && !left()) return undefined;
    shapes.set(k, m = { sign, at: t, looked: t, r: spotOf(looker(bot), cell) }); return m.r;
  }
  const planned = (p, r) => add(p.villager, { farm: !!p.farm, villager: p.villager, lectern: p.lectern, stands: [p.stand], open: r?.spot && key(r.spot.lectern) === key(p.lectern) ? r.spot.open : false });
  // Right before a bot works on a spot: is the trapdoor open, or a wall missing?
  function look(bot, s) {
    const r = shape(bot, s.villager, states(bot), null), p = (info().spots || []).find(p => key(p.villager) === s.id); if (!r) return;
    if (p) planned(p, r); else if (r.spot) add(s.villager, r.spot);
  }
  // What this bot sees from where it stands: new spots, villagers that came, and villagers that are gone.
  // people: only who is there. A hall nobody works in and nobody looks at needs no more. True when cells are left to look at.
  let plan = null, lastSeen = 0;
  function scan(bot, { people = false } = {}) {
    if (!here(bot)) return false;
    const h = info(), state = states(bot), { grown, small } = villagersNear(bot), me = bot.entity.position, t = now(); let done = 0, more = false, spent = 0;
    const left = () => { if (done >= MIN_SHAPES && performance.now() - spent > BUDGET_MS) { more = true; return false; } if (!done++) spent = performance.now(); return true; };
    if (h.spots) {
      for (const p of h.spots) {
        const s = spots.get(key(p.villager)); if (s && claims.has(s.id)) continue;
        if (!s && state(p.villager.x, p.villager.y, p.villager.z) === null) continue;
        const r = people ? undefined : shape(bot, p.villager, state, left);
        if (r) planned(p, r); else if (!s || h !== plan) add(p.villager, { farm: !!p.farm, villager: p.villager, lectern: p.lectern, stands: [p.stand], open: !!s?.open });
      }
      plan = h;
    } else for (const e of grown) {
      const cell = e.position.floored(); if (e.position.y - cell.y > 0.9) cell.y++;
      const c = { x: cell.x, y: cell.y, z: cell.z }, k = key(c); if (Math.hypot(c.x - h.x, c.y - h.y, c.z - h.z) > h.radius) continue;
      // Leaning against a wall it still belongs to its own cell.
      let known = null; for (const s of spots.values()) if (inCell(e, s.villager)) { known = s; break; } if (known && claims.has(known.id)) continue;
      const r = shape(bot, known ? known.villager : c, state, left); if (!r) continue;
      if (r.spot) { add(known ? known.villager : c, r.spot); loose.delete(k); } else if (!known) loose.set(k, { why: r.why, at: t });
    }
    for (const [k, l] of loose) if (t - l.at > 60000) loose.delete(k);
    let wanted = null; lastSeen = t; late(); if (!people) twins();
    for (const s of spots.values()) {
      const near = Math.hypot(me.x - s.villager.x, me.y - s.villager.y, me.z - s.villager.z) <= NEAR && state(s.villager.x, s.villager.y, s.villager.z) !== null; if (!near) continue;
      const gap = t - (s.seenAt || 0); s.seenAt = t; const front = bot.registry.blocksByStateId[state(s.lectern.x, s.lectern.y, s.lectern.z)]; s.hasLectern = front?.name === blockOf(s); s.bare = front?.boundingBox === "empty"; s.plug = PLUG.test(front?.name || "") ? front.name : null;
      if (fills.has(s.id)) continue;   // it is being brought in
      if (s.state === "empty" && Object.values(bot.entities).some(e => e.name === "minecart" && e.position && inCell(e, s.villager))) { s.baby = true; continue; }   // still in the cart it came in (Villager rail): when it is grown the cart goes first
      if (s.state === "found" && !s.farmer && !(wanted = wanted || new Set(books().wanted.map(w => w.key))).has(s.target)) set(s, { state: "open", target: null, book: null });
      const e = occupant(grown, s);
      if (e) {
        s.missingSince = null; const uuid = e.name === "villager" ? e.uuid : null;
        if (s.state === "empty") set(s, { state: "look", uuid, why: null, tries: 0 });
        else if (uuid && s.uuid && uuid !== s.uuid) set(s, { state: "look", uuid, target: null, book: null, offers: null, why: null, tries: 0 });
        else if (uuid && !s.uuid) set(s, { uuid });
      } else if (s.state !== "empty") {
        if (!s.missingSince || gap > 2 * 60000) s.missingSince = t;   // nobody looked for a while
        if (t - s.missingSince > GONE_MS && !claims.has(s.id)) set(s, { was: s.state === "locked" ? { target: s.target, book: s.book, price: s.price, tries: s.tries, lockedAt: s.lockedAt, foundAt: s.foundAt, farmer: s.farmer, offers: s.offers } : s.was, state: "empty", target: null, book: null, offers: null, uuid: null, why: null, rest: null, low: null, wins: null, freed: null });
      }
      if (s.state === "empty") s.baby = small.some(e => inCell(e, s.villager));
    }
    return more;
  }
  // Until 1.3.11 a bot could read the neighbour's trades and count a spot as done by them (two of 28, live). Only spots that count as done
  // because somebody had traded with the villager before, and offer just what one next door does: those are looked at once more.
  const deals = s => JSON.stringify((s.offers || []).map(o => [o.pay, o.price, o.also, o.gives, o.count, o.book?.map(b => [b.key, b.level])]));
  const goods = l => JSON.stringify((l || []).map(o => [o.pay, o.gives, o.book?.map(b => [b.key, b.level])]));
  // A locked villager was gone for a moment and is back with the same trades: what was known about it, or null.
  const known = (s, offers) => s.was && goods(s.was.offers.slice(0, offers.length)) === goods(offers.slice(0, s.was.offers.length)) ? s.was : null;
  function twins() {
    for (const s of spots.values()) {
      if (s.state !== "locked" || s.own || s.lockedAt || !s.offers?.length || claims.has(s.id)) continue;
      if ([...spots.values()].some(o => o !== s && o.state === "locked" && Math.abs(o.villager.x - s.villager.x) + Math.abs(o.villager.y - s.villager.y) + Math.abs(o.villager.z - s.villager.z) <= 3 && deals(o) === deals(s))) set(s, { state: "look", why: null, retryAt: null });
    }
  }
  // Two villagers without work at the same time must not be able to take each other's lectern.
  const touches = (a, b) => [[a.lectern, b.villager], [b.lectern, a.villager]].some(([p, q]) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y) + Math.abs(p.z - q.z) <= 2);
  function claim(s, by) { for (const [k, o] of claims) if (o !== by && (k === s.id || touches(spots.get(k), s))) return false; claims.set(s.id, by); return true; }
  function release(by) { for (const [k, o] of claims) if (o === by) claims.delete(k); }
  // The next spot for this bot: villagers nobody looked at, then the ones to reroll; near ones first.
  function next(bot, by, { canPlace }) {
    const me = bot.entity.position, t = now(), need = missing().length > 0, cfg = store.config(), { grown } = villagersNear(bot), job = s => jobOf(occupant(grown, s)), rank = s => {
      if (s.retryAt && t < s.retryAt) return null;
      if (s.state === "look") { const j = job(s); return j && j !== "none" ? 0 : j && !s.hasLectern && !canPlace(s) ? null : 0.25; }   // with a job first: it may be locked on a book that then needn't be found. Without one there is nothing to see but by rerolling
      if (s.state === "stuck") return s.retryAt ? 1.5 + Math.min(9, s.shunned || 0) / 100 : null;   // after the ones nobody tried yet: a few close by that never answer kept a bot from all others
      if (s.state !== "open" || !need && !s.farmer) return null;
      if (s.open && (!cfg.openCells || counts.escaped)) return null;
      return !s.hasLectern && !canPlace(s) ? null : s.farmer ? 0.5 : 1;
    };
    const list = [...spots.values()].map(s => ({ s, r: rank(s), d: Math.hypot(me.x - s.villager.x, me.y - s.villager.y, me.z - s.villager.z) })).filter(o => o.r !== null).sort((a, b) => a.r - b.r || a.d - b.d);
    for (const o of list) if (claim(o.s, by)) return o.s;
    return null;
  }
  // Villagers without any block in front of them. One alone in the hall needs no plug: nobody else is after its job block.
  function unplugged(by) { const all = [...spots.values()].filter(s => s.state !== "empty" && s.bare && !s.open && s.seenAt === lastSeen); return all.length > 1 || all.some(s => s.state === "locked") ? all.filter(s => !claims.has(s.id) || claims.get(s.id) === by) : []; }
  // Job blocks this plugin put in front of a villager that wasn't seen with its job since: it may not have taken it, and then
  // every other one without a job is after it. s.known: its trades were read since the block stands.
  function strays(bot, by) {
    const all = [...spots.values()].filter(s => s.state !== "empty"); if (all.length < 2) return []; const { grown } = villagersNear(bot);
    return all.filter(s => ["look", "open", "stuck"].includes(s.state) && s.hasLectern && s.tries && !s.known && !s.open && s.seenAt === lastSeen && !fills.has(s.id) && (!claims.has(s.id) || claims.get(s.id) === by) && [null, "none"].includes(jobOf(occupant(grown, s))));
  }
  // Librarians this plugin locked whose lectern went on to another one. They keep their trades, but can't restock without it.
  const lenders = () => [...spots.values()].filter(s => s.state === "locked" && s.target && s.hasLectern && !s.keeps && !s.open && !claims.has(s.id));
  const lent = () => [...spots.values()].filter(s => s.state === "locked" && (s.target || s.farmer) && s.hasLectern === false);
  // Somebody brings villagers (Base building's rail): a cell is theirs until they give it back, or stop asking for it.
  const fills = new Map(), late = () => { for (const [k, f] of fills) if (now() > f.until) end(k, f); }, end = (k, f) => { fills.delete(k); if (claims.get(k) === f.by) claims.delete(k); shut(f.by); };
  function fill(k, who, ms = 120000) {
    late(); const s = spots.get(k), by = `fill:${who}`, f = fills.get(k); if (!s) return false;
    if (f) { if (f.by !== by) return false; f.until = now() + ms; open(by); return true; }
    if (s.state !== "empty" || s.baby || claims.has(k) || [...fills.values()].some(f => f.by === by) || !open(by)) return false; if (!claim(s, by)) { shut(by); return false; }
    fills.set(k, { by, until: now() + ms }); return true;
  }
  function filled(k, who) { const f = fills.get(k); if (f?.by !== `fill:${who}`) return false; end(k, f); return true; }
  // The cells, the one that needs a villager most first: two farmers for the emeralds, then the books, then the other farmers.
  function cells() {
    late(); for (const p of info().spots || []) if (!spots.has(key(p.villager))) add(p.villager, { farm: !!p.farm, villager: p.villager, lectern: p.lectern, stands: [p.stand], open: false });
    const list = [...spots.values()], waiting = list.filter(s => !s.farmer && !s.farm && (["look", "open"].includes(s.state) || s.state === "stuck" && s.retryAt || fills.has(s.id))).length; let books = missing().length - waiting, plots = 2 - list.filter(s => s.farm && (s.state !== "empty" || fills.has(s.id))).length;
    return list.map(s => { const empty = s.state === "empty" && !s.baby, free = empty && !fills.has(s.id), wanted = free && (!!s.farm || books-- > 0), rank = !wanted ? 9 : !s.farm ? 1 : plots-- > 0 ? 0 : 2; return { rank, id: s.id, villager: s.villager, lectern: s.lectern, stand: s.stands[0], farm: !!s.farm, empty, busy: claims.has(s.id) && !fills.has(s.id), filling: fills.has(s.id), wanted }; }).sort((a, b) => a.rank - b.rank).map(({ rank, ...c }) => c);
  }
  // Only one cell at a time stands open: two villagers without a job would reserve each other's block. A bot
  // that got lost with it holds the others up for gateMs at most, so whoever needs longer asks again before that. for_: stays shut to the others a moment longer.
  let gate = null;
  function open(by) { if (gate && gate.by !== by && now() < gate.until) return false; gate = { by, until: now() + gateMs }; return true; }
  const stay = by => { if (gate?.by === by && !gate.done) gate.until = now() + gateMs; };   // still at it
  const shut = (by, for_ = 0) => { if (gate?.by !== by) return; if (for_) gate = { by, until: now() + for_, done: true }; else if (!gate.done) gate = null; };
  // Selling crops: when the next round is, which bot does it, and what it brought (kept over restarts, for the page).
  const sale = { at: 0, by: null }, sold = list => { const v = { ...counts.sold }; for (const [k, n] of Object.entries(list)) v[k] = (v[k] || 0) + n; counts = { ...counts, sold: v }; store.setCounts(id, counts); };
  // Buying the finished books: like selling. copies: how many of each are kept. seen: how many there are, for the page.
  const buy = { at: 0, by: null, seen: null }, addCounts = c => { counts = { ...counts, ...c }; store.setCounts(id, counts); };
  const escaped = s => { counts = { ...counts, escaped: s.id }; store.setCounts(id, counts); };
  // Somebody fixed something: try every spot that was given up, and spots with a way out, again.
  function again() { shapes.clear(); counts = { ...counts, escaped: null }; store.setCounts(id, counts); for (const s of spots.values()) { s.slow = s.shunned = 0; s.rest = s.low = s.wins = null; if (s.state === "stuck" || s.retryAt || s.why) set(s, { state: s.state === "stuck" ? "look" : s.state, why: null, retryAt: null }); } }
  function view() {
    const { all, wanted } = books(), c = covered(), list = [...spots.values()], cfg = store.config(), miss = wanted.filter(t => !c.has(t.key));
    return {
      id, name: info().name, build: info().build ?? null, tries: counts.tries, dry: counts.dry, seconds: counts.seconds, escaped: counts.escaped || null, triesLeft: targets.triesLeft(miss, all.filter(t => t.sold).length, cfg),
      wanted: wanted.length, found: wanted.length - miss.length, missing: miss.map(t => ({ key: t.key, name: targets.label(t.name, t.level, t.max) })),
      spots: list.map(s => ({ id: s.id, state: s.state, book: s.book || (s.offers || []).filter(targets.isBook).flatMap(o => o.book.map(e => targets.label(e.name, e.level, e.max))).join(", ") || null, price: s.price ?? (s.state === "locked" ? (s.offers || []).find(targets.isBook)?.price : null) ?? null, why: s.why || (s.baby ? "a baby, waiting until it is grown" : null), tries: s.tries || 0, open: !!s.open, plug: s.state === "empty" ? null : s.plug || null, busy: claims.get(s.id) ?? null, have: s.state === "locked" ? buy.seen?.[s.id] ?? null : null, ours: !!s.target || !!s.farmer, ...(s.farmer ? { farmer: true, buys: farmers.buys(s.offers), sells: (s.offers || []).filter(o => farmers.buys([o]).length).map(o => ({ crop: o.pay, price: o.price, left: o.left, rest: s.rests?.[o.pay] > now() ? s.rests[o.pay] : null })) } : {}) })), farmers: farmerSpots().length, lent: lent().filter(s => !s.farmer).length, sold: counts.sold || {}, copies: copiesHere(),
      loose: [...loose.values()].map(l => l.why)
    };
  }
  return { id, info, spots, claims, blockOf, farmerSpots, assign, holdFarmer, unplugged, lenders, lent, sale, sold, buy, copies: () => copiesHere(), kit: () => kitHere(), addCounts, open, stay, shut, books, covered, missing, first, tells, hold, toCheck, checked, doubt, tried, scan, look, next, claim, release, fill, filled, cells, set, known, villagerAt, silent, strays, distrust, signed, jobOf, inCell, here, escaped, again, view, counts: () => counts };
}
module.exports = { createHall, PLUG };
