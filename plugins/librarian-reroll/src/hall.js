// One villager hall, shared by all bots that work in it: its spots, which bot has which one, and which
// books are found, held or still missing. A spot's state:
//   empty   no villager there                     look    a villager nobody has looked at yet
//   open    not traded with yet: to reroll        found   offers a wanted book, waits to be locked
//   locked  traded with; its books are its own    stuck   can't be rerolled now, `why` says it
const targets = require("./targets");
const { world } = require("./reach");
const { looker, spotOf, key } = require("./place");
const GONE_MS = 30000, NEAR = 24;

function createHall({ id, info, store, lib, server, now = Date.now }) {
  const spots = new Map(store.spots(id).map(s => [s.id, s])), claims = new Map(), loose = new Map();
  let counts = store.counts(id), all = null, wantedList = null, basis = "";
  const save = s => store.saveSpot(id, s);
  const set = (s, change) => { Object.assign(s, change); save(s); return s; };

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
    for (const s of spots.values()) if (s.state === "locked" || s.state === "found") {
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
  // Takes a wanted book for a spot, if its offers have one that is still missing.
  function hold(s) {
    const hit = targets.match(s.offers || [], missing(), store.config(), counts.dry); if (!hit) return null;
    set(s, { state: "found", target: hit.target.key, book: targets.label(hit.target.name, hit.level, hit.target.max), price: hit.price, foundAt: now(), why: null });
    sure.set(s.id, now()); counts = { ...counts, dry: 0 }; store.setCounts(id, counts); return hit;
  }
  function tried(seconds) { counts = { tries: counts.tries + 1, dry: counts.dry + 1, seconds: counts.seconds ? counts.seconds * 0.95 + seconds * 0.05 : seconds }; store.setCounts(id, counts); }

  // ---- Spots
  const here = bot => !!info().dimension && world(bot.game?.dimension) === world(info().dimension);
  function add(cell, spot) {
    const k = key(cell); let s = spots.get(k);
    if (!s) spots.set(k, s = { id: k, state: "empty", tries: 0 });
    const changed = JSON.stringify([s.villager, s.lectern, s.stands, s.open]) !== JSON.stringify([spot.villager, spot.lectern, spot.stands, spot.open]);
    if (changed) set(s, { villager: spot.villager, lectern: spot.lectern, stands: spot.stands, open: spot.open });
    return s;
  }
  const inCell = (e, c) => Math.abs(e.position.x - c.x - 0.5) < 0.95 && Math.abs(e.position.z - c.z - 0.5) < 0.95 && Math.abs(e.position.y - c.y) < 1.2;
  function villagersNear(bot) {
    const seen = lib("trade").villagers.findVillagers(bot, { center: bot.entity.position, radius: 64 }).map(v => v.entity), keys = bot.registry?.entitiesByName?.villager?.metadataKeys || [], baby = keys.indexOf("baby");
    const small = Object.values(bot.entities || {}).filter(e => e?.name === "villager" && e.position && baby >= 0 && (e.metadata || [])[baby] === true);
    return { grown: seen, small };
  }
  const villagerAt = (bot, s) => villagersNear(bot).grown.filter(e => inCell(e, s.villager)).sort((a, b) => away(a, s) - away(b, s))[0] || null;
  const away = (e, s) => Math.hypot(e.position.x - s.villager.x - 0.5, e.position.z - s.villager.z - 0.5);

  // What this bot sees from where it stands: new spots, villagers that came, and villagers that are gone.
  function scan(bot) {
    if (!here(bot)) return;
    const h = info(), at = looker(bot), { grown, small } = villagersNear(bot), me = bot.entity.position, t = now();
    if (h.spots) for (const p of h.spots) {
      if (!at(p.villager.x, p.villager.y, p.villager.z)) continue;
      const cell = spotOf(at, p.villager).spot;   // is the trapdoor open, or a wall missing?
      add(p.villager, { villager: p.villager, lectern: p.lectern, stands: [p.stand], open: cell && key(cell.lectern) === key(p.lectern) ? cell.open : false });
    } else for (const e of grown) {
      const cell = e.position.floored(); if (e.position.y - cell.y > 0.9) cell.y++;
      const c = { x: cell.x, y: cell.y, z: cell.z }, k = key(c); if (Math.hypot(c.x - h.x, c.y - h.y, c.z - h.z) > h.radius) continue;
      // Leaning against a wall it still belongs to its own cell.
      const known = [...spots.values()].find(s => inCell(e, s.villager)); if (known && claims.has(known.id)) continue;
      const r = spotOf(at, known ? known.villager : c);
      if (r.spot) { add(known ? known.villager : c, r.spot); loose.delete(k); } else if (!known) loose.set(k, { why: r.why, at: t });
    }
    for (const [k, l] of loose) if (t - l.at > 60000) loose.delete(k);
    for (const s of spots.values()) {
      const near = Math.hypot(me.x - s.villager.x, me.y - s.villager.y, me.z - s.villager.z) <= NEAR && at(s.villager.x, s.villager.y, s.villager.z); if (!near) continue;
      s.seenAt = t; s.hasLectern = at(s.lectern.x, s.lectern.y, s.lectern.z)?.name === "lectern";
      if (s.state === "found" && !books().wanted.some(w => w.key === s.target)) set(s, { state: "open", target: null, book: null });
      const e = grown.filter(e => inCell(e, s.villager)).sort((a, b) => away(a, s) - away(b, s))[0];
      if (e) {
        s.missingSince = null; const uuid = e.name === "villager" ? e.uuid : null;
        if (s.state === "empty") set(s, { state: "look", uuid, why: null, tries: 0 });
        else if (uuid && s.uuid && uuid !== s.uuid) set(s, { state: "look", uuid, target: null, book: null, offers: null, why: null, tries: 0 });
        else if (uuid && !s.uuid) set(s, { uuid });
      } else if (s.state !== "empty") {
        s.missingSince = s.missingSince || t;
        if (t - s.missingSince > GONE_MS && !claims.has(s.id)) set(s, { state: "empty", target: null, book: null, offers: null, uuid: null, why: null });
      }
      if (s.state === "empty") s.baby = small.some(e => inCell(e, s.villager));
    }
  }
  // Two villagers without work at the same time must not be able to take each other's lectern.
  const touches = (a, b) => [[a.lectern, b.villager], [b.lectern, a.villager]].some(([p, q]) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y) + Math.abs(p.z - q.z) <= 2);
  function claim(s, by) { for (const [k, o] of claims) if (o !== by && (k === s.id || touches(spots.get(k), s))) return false; claims.set(s.id, by); return true; }
  function release(by) { for (const [k, o] of claims) if (o === by) claims.delete(k); }
  // The next spot for this bot: villagers nobody looked at, then the ones to reroll; near ones first.
  function next(bot, by, { canPlace }) {
    const me = bot.entity.position, t = now(), need = missing().length > 0, cfg = store.config(), rank = s => {
      if (s.retryAt && t < s.retryAt) return null;
      if (s.state === "look") return 0;
      if (s.state === "stuck") return s.retryAt ? 1 : null;
      if (s.state !== "open" || !need) return null;
      if (s.open && (!cfg.openCells || counts.escaped)) return null;
      return !s.hasLectern && !canPlace ? null : 1;
    };
    const list = [...spots.values()].map(s => ({ s, r: rank(s), d: Math.hypot(me.x - s.villager.x, me.y - s.villager.y, me.z - s.villager.z) })).filter(o => o.r !== null).sort((a, b) => a.r - b.r || a.d - b.d);
    for (const o of list) if (claim(o.s, by)) return o.s;
    return null;
  }
  const escaped = s => { counts = { ...counts, escaped: s.id }; store.setCounts(id, counts); };
  // Somebody fixed something: try every spot that was given up, and spots with a way out, again.
  function again() { counts = { ...counts, escaped: null }; store.setCounts(id, counts); for (const s of spots.values()) { s.slow = 0; if (s.state === "stuck" || s.retryAt || s.why) set(s, { state: s.state === "stuck" ? "look" : s.state, why: null, retryAt: null }); } }
  function view() {
    const { all, wanted } = books(), c = covered(), list = [...spots.values()], cfg = store.config(), miss = wanted.filter(t => !c.has(t.key));
    return {
      id, name: info().name, build: info().build ?? null, tries: counts.tries, dry: counts.dry, seconds: counts.seconds, escaped: counts.escaped || null, triesLeft: targets.triesLeft(miss, all.filter(t => t.sold).length, cfg),
      wanted: wanted.length, found: wanted.length - miss.length, missing: miss.map(t => ({ key: t.key, name: targets.label(t.name, t.level, t.max) })),
      spots: list.map(s => ({ id: s.id, state: s.state, book: s.book || (s.offers || []).filter(targets.isBook).flatMap(o => o.book.map(e => targets.label(e.name, e.level, e.max))).join(", ") || null, price: s.price ?? null, why: s.why || (s.baby ? "a baby, waiting until it is grown" : null), tries: s.tries || 0, open: !!s.open, busy: claims.get(s.id) ?? null, ours: !!s.target })),
      loose: [...loose.values()].map(l => l.why)
    };
  }
  return { id, info, spots, claims, books, covered, missing, hold, toCheck, checked, doubt, tried, scan, next, claim, release, set, villagerAt, inCell, here, escaped, again, view, counts: () => counts };
}
module.exports = { createHall };
