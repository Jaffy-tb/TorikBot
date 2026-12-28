// Put XP Boost on the farm sword (the owner, 2026-12-24: "go for a sword that has the highest
// sharpness level on it then add on xp boost onto that sword"). Takes the best XP Boost book
// storage has that raises the sword, and puts it on at the Auto anvil's (or the kits bot's)
// anvil once the bot has the levels the anvil asks. A better or an equal book later raises it
// again (III + III = IV), up to MAX. 1.4.1: a Sharpness book above 8 that raises the sword goes on
// too (the owner: "put any lvl sharpness above 8 onto that sword"), once it has XP Boost, but only for
// a bot with "sharpBooks" on (1.4.2: another bot took the XIV book first).
const swordLib = require("./sword");
const lib = require("./core-lib");
const MAX = 5, SHARP_FROM = 9, SHARP_TOP = 15, SHARP_STEP = 3, FIRST_LEVEL = 5, RETRY = 600000, BLOCKED = 6 * 3600000;
const isBook = it => it?.name === "enchanted_book";
// 1.5.3: when to look again, and the book kinds the anvil refused, are kept per bot (its
// Mineflayer bot object), not per booster: every farmTo for the Auto anvil or kits makes a new
// runner and booster, and each one read storage's 636 book rows three times at its start.
const PER_BOT = new WeakMap();

function create({ bot, id, goals, walk, shared, log = () => {}, now = Date.now, active = () => true, sharpBooks = () => false, db = null, busy = () => {} }) {
  let need = 0, needAt = 0;   // the levels the anvil asked for, and when
  const mem = (() => { let m = bot && PER_BOT.get(bot); if (!m) { m = { next: 0, blocked: new Map() }; if (bot && typeof bot === "object") PER_BOT.set(bot, m); } return m; })();
  const B = () => lib("trade").books, CH = () => lib("trade").chests, INV = () => lib("trade").inventory;
  const level = () => bot.experience?.level ?? 0;
  const say = (t, k) => log(k === "alert" ? "warn" : "info", `XP farm: sword: ${t}`);
  const check = () => { if (!active()) throw new Error("the XP farm stopped"); };
  const blocked = mem.blocked;   // book kind -> when it may be tried again after the anvil refused it
  // What a book does if it has only that one enchantment: { kind: "xp" | "sharp", lv }, else null.
  const KINDS = { xpboost: "xp", sharpness: "sharp" }, NAME = { xp: "XP Boost", sharp: "Sharpness" };
  function bookOf(it) {
    if (!isBook(it)) return null;
    const e = B().storedEnchants(it, B().enchantNamer(bot.torikEnchants || undefined)), kind = e.length === 1 ? KINDS[B().key(e[0].name)] : null;
    return kind ? { kind, lv: e[0].level } : null;
  }
  const same = (it, b) => { const x = bookOf(it); return !!x && x.kind === b.kind && x.lv === b.lv; };
  // The farm sword; never a piece this bot is making for a kit order (kits 1.1.30).
  const sword = () => swordLib.best(bot.inventory.items().filter(i => { try { return !shared().jobs?.kits?.making?.(id, i); } catch { return true; } }), bot.registry);
  const helps = (b, s) => {
    if (!b || now() < (blocked.get(b.kind) || 0)) return false;
    if (b.kind === "xp") return s.xp < MAX && b.lv >= Math.max(1, s.xp);
    // Not every small step: the Auto anvil combines the books in between into higher ones.
    return sharpBooks() && s.xp > 0 && b.lv >= SHARP_FROM && b.lv > s.sharp && (b.lv >= SHARP_TOP || b.lv >= s.sharp + SHARP_STEP);
  };
  const better = (b, than) => !than || (b.kind === than.kind ? b.lv > than.lv : b.kind === "xp");
  const anvilSpot = () => { const sh = shared(); try { const a = sh.anvil?.config?.()?.anvil; if (a) return a; } catch {} return null; };
  // The best book for this sword: carried first, else in storage.
  function find(s) {
    let best = null;
    for (const it of bot.inventory.items()) { const b = bookOf(it); if (helps(b, s) && better(b, best)) best = { ...b, carried: true }; }
    if (best) return best;
    let rows = []; try { rows = shared().storage?.sources?.("enchanted_book", { plain: false }) || []; } catch {}
    for (const r of rows) { if (!r.desc) continue; const b = bookOf({ ...r.desc, name: "enchanted_book" }); if (helps(b, s) && better(b, best)) best = { ...b, chest: r.chest }; }
    // The librarian's enchantment chests (named "Sharpness"...) too: they aren't Storage chests.
    const own = db ? CH().indexRows(db, "enchanted_book", { roles: ["storage", "destination"] }) : [];   // 1.5.3: read once, not once per kind
    for (const kind of Object.keys(NAME)) for (const r of own) {
      if (![r.chest.name, r.chest.detected_name].some(n => n && B().key(n) === B().key(NAME[kind]))) continue;
      const b = bookOf(r.item); if (b?.kind === kind && helps(b, s) && better(b, best)) best = { ...b, chest: r.chest };
    }
    return best;
  }
  const due = () => now() >= mem.next && level() >= Math.max(FIRST_LEVEL, need) && shared().combat?.regearOn?.(id) !== false;

  // Returns true when it left the stand spot (the caller walks back).
  async function step() {
    if (!due()) return false;
    mem.next = now() + RETRY;
    const s = sword(); if (!s) { need = 0; return false; }
    const spot = anvilSpot(); if (!spot) return false;
    const book = find(s); if (!book) { need = 0; return false; }
    busy(`putting ${NAME[book.kind]} ${book.lv} on ${swordLib.label(s.item)} (Sharpness ${s.sharp}, XP Boost ${s.xp})`);
    try {
      if (!book.carried) {
        const r = await CH().takeFromNetwork(bot, { api: shared().storage, item: "enchanted_book", need: 1, exact: true, pick: it => same(it, book), chests: [book.chest], goals, walk, say, check, by: "xpfarm", keepFree: 1 });
        if (!r.got) { say(`couldn't get the book: ${r.problems[0] || "it wasn't there"}`, "alert"); return true; }
      }
      check();
      const A = lib("anvil"), w = await A.openAnvil(bot, spot, { goals, walk, say });
      let r;
      try {
        const slots = INV().playerSlots(w);
        const a = slots.find(i => { const x = swordLib.rate(w.slots[i], bot.registry); return x.score === s.score && !shared().jobs?.kits?.making?.(id, w.slots[i]); }), b = slots.find(i => same(w.slots[i], book));
        if (a === undefined || b === undefined) throw new Error("the sword or the book isn't in the inventory any more");
        const expect = it => { const x = swordLib.rate(it, bot.registry); return x[book.kind] > s[book.kind] && x.xp >= s.xp && x.sharp >= s.sharp; };
        r = await A.combine(bot, w, a, b, { expect, level, check, say, log });
        A.syncInventory(bot, w, log);
      } finally { INV().closeWin(bot, w); await lib.pace(bot, "window", 300); }
      if (r.status === "done" || r.status === "broke") {
        need = 0; mem.next = 0;   // look for the next book right away
        const x = sword();
        log("info", `XP farm: the sword now has XP Boost ${x?.xp ?? "?"} and Sharpness ${x?.sharp ?? "?"} (${r.cost ?? "?"} levels)`);
        if (r.status === "broke") mem.next = now() + RETRY;
      } else if (r.status === "need-level") { if (need !== r.cost) needAt = now(); need = r.cost; mem.next = 0; say(`the anvil asks ${r.cost} levels; farming on to that`); }
      else {
        blocked.set(book.kind, now() + BLOCKED); need = 0;
        say(`the anvil didn't take it (${r.status}${r.cost != null ? `, ${r.cost} levels` : ""}); no more ${NAME[book.kind]} books for 6 hours`, "alert");
        let dump = null; try { dump = shared().storage?.dropoffChest?.(bot); } catch {}
        try { await CH().depositNamed(bot, { goals, walk, say, check, name: "dumpchest", known: [dump], pick: it => same(it, book) }); } catch {}
      }
    } catch (e) { check(); say(e.message, "alert"); }
    return true;
  }
  // Farm a little past the asked level for the book it carries (never far).
  const wantsLevel = () => need && need <= 39 && now() < needAt + 3 * RETRY ? need : 0;
  return { step, due: () => { const s = due() && sword(); return !!s && !!find(s); }, wantsLevel, bookOf, find };
}
module.exports = { create, MAX };
