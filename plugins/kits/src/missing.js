// Books and extras no bot can get for a while (1.1.40, the owner 2026-12-30: the only librarian with
// Overload was sold out for days and every kit waited for it: "put a notification somewhere in the kits
// plugin and if its not super important to the kit just build the kits without it").
// What is missing is kept in settings kits_missing, for all orders together: after `leaveOutMinutes`
// without any progress a kit is made without it, unless it is a must. Must or not: the tick at each
// enchantment and extra of a preset; never ticked or cleared = the lists below.
//   "overload:3" | "item:golden_apple" -> { what, name, level | item, since, at, best, note, triedAt, now, ok, left }
const key = n => String(n ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
// What a piece is made for. Everything else (Thorns, Looting, server enchantments...) can be left out.
const MUST = new Set(["protection", "sharpness", "power", "efficiency", "unbreaking", "mending", "fortune", "silktouch"]);
const MUST_ITEMS = new Set(["totem_of_undying"]);
const mustEnchant = e => e.must ?? MUST.has(key(e.name));
const mustExtra = x => x.must ?? MUST_ITEMS.has(x.item);
const MIN = 60000, HOUR = 60 * MIN;
const many = (n, one, more) => n === 1 ? one : more.replace("#", n);

function create(store, { now = Date.now } = {}) {
  const all = () => store.missing();
  const change = fn => { const m = all(), r = fn(m); store.setMissing(m); return r; };
  const waitMs = () => store.config().leaveOutMinutes * MIN;

  // The preset as it is now decides (ticks changed while an order waits count at once); an enchantment
  // or extra taken out of it since is no must any more. Presets that are gone: the order's own copy.
  // 1.1.41: only the preset the order was really made from. An order from another copy of TorikBot carries that copy's
  // ids, and here the same id can be another preset; its own copy has the ticks it was ordered with.
  // (Copies from before 1.1.41 have no uid: name and item must be the same too.)
  const sameOne = (live, copy) => live.id === copy.id && (copy.uid ? live.uid === copy.uid : live.name === copy.name && live.item === copy.item);
  function gearMust(g, e) {
    const live = store.gear().find(x => sameOne(x, g)); if (!live) return mustEnchant(e);
    const same = live.enchants.find(x => key(x.name) === key(e.name));
    return same ? mustEnchant(same) : false;
  }
  function extraMust(o, x) {
    const live = store.kits().find(k => sameOne(k, o.snapshot)); if (!live) return mustExtra(x);
    const same = live.extras.find(y => y.item === x.item);
    return same ? mustExtra(same) : false;
  }

  // It is missing right now. best: how much of it there is so far (books counted by what they are
  // worth when combined): more than ever before means it is on its way, and the time starts again.
  function gap(k, { best = 0, ...about }) {
    return change(m => {
      const t = now(); let r = m[k];
      if (r?.ok && t - r.ok > 30 * MIN) r = null;   // it was there again for a while
      if (!r) r = { since: t, best, left: 0 };
      else if (best > (r.best || 0)) { r.since = t; r.best = best; delete r.now; }
      delete r.ok;
      return m[k] = Object.assign(r, about, { at: t });
    });
  }
  // Storage says it is there again. The record goes once a bot really has it: a book the index only
  // promises must not start the time again each time the bot looks for it.
  function ok(k) { if (all()[k] && !all()[k].ok) change(m => { m[k].ok = now(); }); }
  function got(k) { if (all()[k]) change(m => { delete m[k]; }); }
  function tried(k, note) { if (all()[k]) change(m => { m[k].triedAt = now(); m[k].note = note || ""; }); }
  const leaveAt = r => r.now ? 0 : r.since + waitMs();
  const over = r => !!r && store.config().leaveOut !== false && now() >= leaveAt(r);
  // Making it was tried lately and it is up for leaving out: no need to walk to the anvil again yet.
  const rested = k => { const r = all()[k]; return over(r) && now() - (r.triedAt || 0) < 30 * MIN; };
  function leaveNow(k) { if (!all()[k]) return false; change(m => { m[k].now = true; }); return true; }
  function countLeft(keys) { if (keys.length) change(m => { for (const k of keys) if (m[k]) m[k].left = (m[k].left || 0) + 1; }); }
  // now and then, without walking: what is back in storage is no longer shown.
  let looked = 0;
  function recheck(there) {
    if (now() - looked < 10 * MIN) return; looked = now();
    for (const [k, r] of Object.entries(all())) {
      if (!r.ok && there(k, r)) ok(k);
      else if (r.ok && now() - r.ok > 24 * HOUR) got(k);
    }
  }

  // Why nobody has it, from what the librarian saw.
  function why(k, r) {
    const note = r.note || "";
    if (r.item) return note || "there isn't enough of it in storage";
    const B = key(r.name), lib = store.librarian(), wanted = (lib?.wanted || []).some(w => key(w.name) === B);
    const extra = note && !/not enough|not made yet/.test(note) ? `; the last try to make it: ${note}` : "";
    if (!lib) return `there is none in your chests, and no librarian job buys it${extra}`;
    if (!wanted) return `it isn't on the librarian's list, so nobody buys it${extra}`;
    const sold = o => o.disabled || (o.maxUses > 0 && o.uses >= o.maxUses);
    const sellers = store.librarianOffers().map(v => (v.offers || []).filter(o => (o.enchants || []).some(e => key(e.name) === B && e.level <= r.level))).filter(l => l.length);
    const out = sellers.filter(l => l.every(sold)).length;
    if (sellers.length && out === sellers.length) return many(out, "the only librarian selling it is sold out", "all # librarians selling it are sold out") + extra;
    if (sellers.length) return `the librarian job hasn't bought enough books of it yet${extra}`;
    const last = store.librarianSaid(B);
    return (last || (store.librarianOffers().length ? "no librarian sells it" : "the librarian job hasn't brought any yet")) + extra;
  }

  // What the Kits page shows: everything missing now, the longest first.
  function list() {
    const m = Object.entries(all()).filter(([, r]) => !r.ok); if (!m.length) return [];
    const gear = store.gear(), kits = store.kits(), on = store.config().leaveOut !== false;
    return m.map(([k, r]) => {
      const users = r.item ? kits.flatMap(x => x.extras.filter(y => y.item === r.item).map(y => ({ name: x.name, must: mustExtra(y) })))
        : gear.flatMap(g => g.enchants.filter(e => `${key(e.name)}:${e.level}` === k).map(e => ({ name: g.name, must: mustEnchant(e) })));
      return { key: k, what: r.what, why: why(k, r), since: r.since, at: r.at, left: r.left || 0, leaveAt: on ? leaveAt(r) : null, over: over(r),
        mustFor: users.filter(u => u.must).map(u => u.name), optionalFor: users.filter(u => !u.must).map(u => u.name) };
    }).filter(r => r.mustFor.length + r.optionalFor.length || now() - r.at < 24 * HOUR).sort((a, b) => a.since - b.since);
  }
  return { gap, ok, got, tried, over, rested, leaveAt, leaveNow, countLeft, recheck, why, list, gearMust, extraMust, get: k => all()[k] || null };
}
module.exports = { create, key, mustEnchant, mustExtra, MUST, MUST_ITEMS };
