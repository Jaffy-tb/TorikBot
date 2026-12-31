// Buying and selling, one step at a time. Only what really arrives in the inventory counts as bought, and
// nothing is asked for a second time because an answer was slow: first the bot finds out what the first did.
const lib = require("./core-lib");
const { moneyIn, NO_SUCH } = require("./money");
const { err } = require("./menu");
const { clean, plain: component } = require("./text");
const wait = ms => new Promise(r => setTimeout(r, ms));
const T = { goods: 10000, late: 30000, sold: 6000, between: 1200, slow: 1.25 };
const words = n => String(n).replace(/_/g, " ");
const FULL = /inventory (is |was )?(too )?full|(no|not enough|insufficient|free up) (inventory )?(space|room|slots?)/i, POOR = /not enough (money|funds|coins|balance|cash)|insufficient (funds|money|balance)|can(?:'?t|not) afford|don'?t have enough|do not have enough|need \W?[\d.,]+\w? more|too poor/i;
const NO = /can(?:'?t|not)|not (sold|for sale|sellable|allowed)|no permission|limit|sold out|out of stock|unable|failed|denied|wait|cooldown|error|worthless|no (price|value|worth)|unsellable/i, WAITS = /\b(wait|cooldown|slow down|too fast|combat)\b/i;
const refusal = l => { for (const t of l) { if (FULL.test(t)) return { code: "full", t }; if (POOR.test(t)) return { code: "no-money", t }; if (NO.test(t) && !/\b(you (have )?(bought|purchased|sold))\b/i.test(t)) return { code: "refused", t }; } return null; };
const deal = l => { for (const t of l) if (/\b(bought|purchased|buy|paid|spent|sold|sell|received|taken|deducted|charged|for)\b/i.test(t)) { const n = moneyIn(t); if (n !== null) return n; } return null; };

// How many pieces the server says it handed over: "You bought 64x Leather for $300". null: it doesn't say.
const pieces = l => { for (const t of l) { const m = /\b(?:bought|purchased|received)\W+(?:[a-z']+\W+){0,4}?x?(\d[\d,]*)\s?x?\b/i.exec(t.replace(/[$€£]\s*[\d.,]+\w?/g, "").replace(/\b(?:for|at)\b.*/i, "")); if (m) return Number(m[1].replace(/,/g, "")); } return null; };
const money2 = n => Math.round(n * 100) / 100;

// Many servers write and tell whole amounts only. Within that rounding the price from the menu is the better number.
const near = (said, cost) => said !== null && cost > 0 && Number.isInteger(said) && Math.abs(said - cost) <= 1 ? cost : said, rough = (...l) => l.every(Number.isInteger) ? 1 : 1e-6;

function createTrade(bot, { menu, ears, mem, balance, log = () => {}, say = () => {} }) {
  const command = () => mem.settings().shopCommand;

  // Waits for goods: { gain } once they stop coming in, { no } when the server says no, {} when nothing happened.
  async function goods(item, had, at, ms = T.goods) {
    let next = Date.now() + 2500; const got = () => menu.carried(item) - had;
    for (const end = at + ms; Date.now() < end;) {
      menu.live(); if (got() > 0) { try { await menu.done(); } catch (e) { if (e.code !== "later") throw e; } for (const till = Date.now() + 5000; got() < (pieces(ears.since(at)) || 0) && Date.now() < till;) { menu.live(); await wait(50); } let g = got(); for (let n = 0; n < 6; n++) { await wait(150); if (got() === g) { if (n > 1) break; } else { g = got(); n = 0; } } return { gain: got() }; }
      const no = refusal(ears.since(at)); if (no) { await wait(300); return got() > 0 ? { gain: got() } : { no }; }
      if (Date.now() > next) { next = Date.now() + 2500; await menu.sync(); } await wait(50);
    }
    return {};
  }
  const cheapest = (l, item) => l.filter(g => g.plain && g.item === item && g.buy).sort((a, b) => a.buy.each - b.buy.each);
  // The click that gives the most at once without going over n. small: the least at once, to try a price out.
  // worst: how many pieces it may bring at most if the menu doesn't say. Resolves { how } or { code, why }.
  function way(g, n, small, { worst, room, item }) {
    const l = mem.buttons(g).map(h => ({ ...h, ...mem.clickOf(item, g, h), said: h.count })), few = l.filter(h => h.n <= n); if (!few.length) return { code: "over-cost", why: `the shop sells ${words(item)} only in larger amounts` };
    const safe = few.filter(h => h.most <= worst), most = Math.min(...few.map(h => h.most)); if (!safe.length) return { code: "over-cost", why: `the menu doesn't say how many ${words(item)} one click buys. It could be ${most} for ${money2(most * g.buy.each)}, more than may be spent`, unsure: true };
    const fit = safe.filter(h => h.most <= room); if (!fit.length) return { code: "full", why: `no room for ${Math.min(...safe.map(h => h.most))} ${words(item)}, which one click could bring` };
    return { how: fit.sort((a, b) => b.known - a.known || (small ? a.n - b.n : b.n - a.n))[0] };
  }
  // Selling in the menu: a click that doesn't say how many it sells is only for selling everything there is.
  function wayOut(g, n, all) { return (g.how?.sell || []).filter(h => h.count !== "all" && (typeof h.count === "number" ? h.count <= n : all)).map(h => ({ ...h, n: h.count || 1 })).sort((a, b) => b.n - a.n)[0] || null; }
  // From a window that asks how many: presses its buttons until it says n, or as near below as it gets. Every press has to
  // show on the page before the next one goes out. One that doesn't, although the server has done all it was asked, throws
  // "stuck" with what was reached: it may still come late, so nothing may be bought in that window any more.
  // Some menus show the new amount for a moment only and then the first page again, although the new one counts. So every
  // state of the page is looked at, not just the last. back: that happened.
  const said = (q, each) => q.wanted ?? (q.total && each ? Math.round(q.total / each) : null);
  async function setAmount(p, n, each) {
    const full = Math.max(0, ...p.buttons.map(b => b.set || 0)); if (full > 1 && n > full) n = full;   // one press sets a whole stack: the rest is another purchase, that takes fewer presses
    const start = said(p, each), steps = []; let now = start || 1, back = false, seen = [];
    menu.watch(q => { if (q?.kind === "amount") { const v = said(q, each); if (v !== null && seen[seen.length - 1] !== v) seen.push(v); } });
    try {
      for (let i = 0; i < 80 && now !== n; i++) {
        const b = p.buttons.filter(x => !x.confirm), exact = b.find(x => x.set === n); let use = exact; const d = n - now;
        if (!use && d > 0) use = [...b.filter(x => x.add > 0 && x.add <= d).map(x => ({ x, to: now + x.add })), ...b.filter(x => x.set > now && x.set <= n).map(x => ({ x, to: x.set }))].sort((a, c) => c.to - a.to)[0]?.x; if (!use && d < 0) use = b.filter(x => x.add < 0 && now + x.add >= 1).sort((a, c) => Math.abs(d - a.add) - Math.abs(d - c.add))[0] || b.filter(x => x.set <= n).sort((a, c) => c.set - a.set)[0];
        if (!use) break; const was = now, to = use.set ?? now + use.add, there = () => seen.includes(to); seen = [];
        let r = await menu.click(use, undefined, { may: x => x.label === use.label, on: q => { const v = said(q, each); if (v !== was && v !== start) return false; seen = []; return true; }, until: x => there() || (x.closed && Date.now() - x.at > 1500) }), q = menu.page();
        for (let k = 0; k < 3 && q && !there(); k++) { await menu.done(); await menu.wait(k * 500); q = menu.page(); }
        steps.push(`${use.set ? `set ${use.set}` : `${use.add > 0 ? "+" : ""}${use.add}`}: ${seen.join(", ") || "nothing new"}`);
        if (!q || q.kind !== "amount") throw err("the window for the amount closed", "changed"); p = q; const then = said(p, each); if (then === null) throw err("the menu doesn't say how many it would be", "unread");
        // Any other amount than the old, the new and the first one: something else is going on there.
        if (!there() || seen.some(v => v !== to && v !== was && v !== start)) throw Object.assign(err(`the shop's page goes to ${seen.join(", ") || was} instead of ${to}`, "stuck"), { reached: Math.max(1, Math.min(was, n - 1)) }); if (then !== to) back = true; now = to;
      }
    } finally { menu.watch(null); if (steps.length) log("info", `setting the amount to ${n}, from ${start}: ${steps.join("; ")}`); }
    return { p, n: now, start, back };
  }

  // What a page says, for the log: without the lines about somebody's money, and without the bot's name.
  function show(q, what) {
    const safe = t => String(t).split(bot.username || "\u0000").join("(bot)"), money = /\b(balance|wallet|purse|your money|you have)\b/i, all = [...q.goods, ...q.links, ...q.buttons, q.next, q.back].filter(Boolean), seen = new Set(), l = [];
    for (const e of all) { if (seen.has(e.slot)) continue; seen.add(e.slot); l.push(`${e.slot} ${e.count > 1 ? `${e.count}x ` : ""}${e.item} "${safe(e.label)}"${e.lore.length ? ` (${e.lore.filter(t => !money.test(t)).slice(0, 6).map(safe).join(" / ")})` : ""}`); }
    mem.unclear({ what, title: safe(q.title), kind: q.kind, lines: l.slice(0, 54) }); for (let i = 0; i < Math.min(l.length, 40); i += 8) log("info", `${what}${i ? " (more)" : ` "${safe(q.title)}"`}: ${l.slice(i, i + 8).join(", ")}`);
  }
  // One purchase of at most n for at most money, and for at most `most` if the click does the worst it could.
  // Resolves { gain, cost (expected), paid (what the server said), how (the button, when it bought right away), code, why }.
  let onSend = () => {};
  const out = v => { sent = v; const { got, spent, balance } = tally(); onSend({ ...v, got, spent, balance }); };
  let sent = null;   // a click that buys is out, and what came of it isn't known yet
  let tally = () => ({ got: 0, spent: 0, balance: null, start: 0 });   // what this purchase has brought so far, also when it is cut off
  async function once(item, n, money, small, most, room, top = Infinity) {
    let p = menu.page(), g = p && (p.kind === "goods" || p.kind === "choices") && cheapest(p.goods, item)[0];
    if (!g) {
      const offer = mem.offers(item, "buy")[0]; if (!offer) return { code: "not-sold", why: `the shop doesn't sell ${words(item)}` };
      p = await menu.go(command(), offer.path); g = cheapest(p.goods, item)[0]; if (!g && offer.via !== "window") throw err(`the menu changed: no ${words(item)} there any more`, "changed");
    }
    const puzzled = () => { const q = menu.page(); if (q && q.sig !== p.sig) show(q, "after the click the shop shows"); };
    const unsure = (q, why) => { show(q, `${why}. The page`); return { code: "over-cost", why }; };
    const had = menu.carried(item); let win = false, each = g?.buy.each ?? mem.offers(item, "buy")[0]?.buy.each, at = 0, expect = 0, cost = 0, r = null, by = null, from = null;
    const dear = c => c > money + 1e-6 ? { code: "price-changed", why: `${words(item)} costs ${Math.round(c * 100) / 100} now, more than allowed` } : null;
    for (let stage = 0; stage < 4; stage++) {
      const own = p.kind === "amount" || p.kind === "confirm"; menu.live();
      if (p.kind === "goods" || p.kind === "choices") {
        let pick, how; by = null;
        if (p.kind === "choices" && p.goods.every(x => !x.how.buy?.some(h => h.count))) { const l = p.goods.filter(x => x.buy && x.item === item).map(x => ({ x, n: x.buy.per > 1 ? x.buy.per : x.count })).filter(x => x.n <= n).sort((a, b) => small ? a.n - b.n : a.x.buy.each - b.x.buy.each || b.n - a.n); if (!l.length) return { code: "over-cost", why: `the shop sells ${words(item)} only in larger amounts` }; pick = l[0].x; how = { button: 0, mode: 0, n: l[0].n }; }
        else { pick = cheapest(p.goods, item)[0]; if (!pick) throw err(`the menu changed: no ${words(item)} there any more`, "changed"); const w = way(pick, n, small, { item, room, worst: pick.buy.each > 0 ? Math.floor((most + 1e-6) / pick.buy.each) : Infinity }); if (!w.how) { if (w.unsure) log("info", `${w.why}. The button says: ${[pick.label, ...pick.lore].join(" / ")}`); return w; } how = by = w.how; }
        if (pick.stock === 0) return { code: "not-sold", why: `${words(item)} is sold out` }; each = pick.buy.each; expect = how.n; cost = each * how.n; const no = dear(cost); if (no) return no;
        const was = p.full; await menu.done(); at = Date.now(); const buys = !(how.opens && !how.usual); r = await menu.click(pick, how, { ms: T.goods, sending: () => { if (buys) out({ item, had, expect, each, at }); }, may: x => x.plain && x.buy && Math.abs(x.buy.each - pick.buy.each) < 1e-6 && x.count === pick.count && JSON.stringify(x.how) === JSON.stringify(pick.how), until: x => menu.carried(item) > had || refusal(ears.since(at)) || (x.page && x.page.full !== was && /amount|confirm|choices/.test(x.page.kind) && x.page.sig !== p.sig) || (x.closed && Date.now() - at > 1500) });
        // Neither goods nor a page yet: whatever that click does comes once the server gets to it.
        const asks = q => q && q.full !== was && q.sig !== p.sig && /amount|confirm|choices/.test(q.kind); if (menu.carried(item) <= had && !asks(r.page) && !refusal(ears.since(at))) { await menu.done(); r = { ...r, page: menu.page() }; }
        if (menu.carried(item) <= had && asks(r.page)) { p = r.page; win = p.kind === "amount"; sent = null; if (by) { if (!by.opens || by.usual) mem.clicked(item, by, "window"); if (p.kind === "amount" && p.buttons.some(b => b.add || b.set)) mem.asks(by, true); if (!by.opens) show(p, "the window for buying"); } from = by; by = null; continue; }
        if (menu.carried(item) <= had) puzzled(); else if (by) mem.asks(by, false); break;
      }
      if (own) {
        if (p.shown && p.shown.item !== item) throw err(`the shop shows ${words(p.shown.item)} instead of ${words(item)}`, "unread"); const seen = p.shown?.buy; if (seen) each = !each || (p.wanted || 1) === 1 ? seen.each : Math.abs(seen.price - each * p.wanted) < Math.abs(seen.price - each) ? seen.price / p.wanted : seen.price;   // some pages show the price of all that is set, others that of one piece
        const first = p.wanted || expect || 1, stack = bot.registry.itemsByName[item]?.stackSize || 64; let k = first, moved = false, amounts = [first];
        if (p.kind === "amount" && p.buttons.some(b => b.add || b.set)) { const cap = Math.min(n, top), afford = each ? Math.max(1, Math.floor((money + 1e-6) / each)) : cap; const s = await setAmount(p, Math.min(cap, afford), each); moved = s.n !== k; p = s.p; k = s.n; amounts = s.back || s.start < s.n ? [s.n, s.start] : [s.n]; }   // the first amount may show again at any moment, and it is the smaller one
        // Every button that buys tells for itself how many and for how much. One that says it plainly goes before one that doesn't.
        const l = p.buttons.filter(b => b.confirm && b.side !== "sell" && !b.vague).map(b => ({ ...b, n: b.n ?? (each && b.cost && b.cost > each * 1.5 && Math.abs(b.cost / each - Math.round(b.cost / each)) < 0.02 * b.cost / each ? Math.round(b.cost / each) : null) }));
        if (!l.length) { show(p, "no button there says plainly what it buys. The page"); throw err("the menu has no button that says plainly what it buys", "unread"); }
        const told = l.filter(b => b.n && b.n <= n).sort((a, b) => (b.side === "buy") - (a.side === "buy") || (small ? a.n - b.n : b.n - a.n))[0], mute = l.filter(b => !b.n).sort((a, b) => (b.side === "buy") - (a.side === "buy"))[0], ok = told || mute;
        if (!ok) return unsure(p, `the shop sells ${words(item)} only in larger amounts`);
        if (told) k = moved || p.told ? Math.max(k, told.n) : told.n; if (k > n) return unsure(p, `the shop sells ${words(item)} only in larger amounts`);
        const total = ok.cost ?? p.total ?? (each ? Math.max(each * k, p.shown?.buy?.price || 0) : null); if (total === null) throw err("the menu doesn't say what it costs", "unread");
        // The amount has to be plain: in words, on the button, by a total that fits, or because it went along with the plus and minus buttons.
        // If it isn't, the click counts as the worst it could be. The same when an earlier press brought something else than the page said.
        const fits = !each || total <= each * k * 1.25 + 1, sure = fits && (told || moved || p.told || (p.total !== null && !!each)), was0 = from && mem.pressed(item, from), full = was0 || Math.max(k, stack);
        if (!fits) return unsure(p, `the page speaks of ${k} ${words(item)}, but of ${money2(total)} for them`);
        if (was0 && was0 !== k) { if (was0 > n) return unsure(p, `one click on that page buys ${was0} ${words(item)}`); k = was0; }
        const real = Math.max(total, (each || 0) * k), no = dear(real); if (no) return no; if (!sure && full * (each || total) > most + 1e-6) return unsure(p, `the menu doesn't say how many ${words(item)} that would be. It could be ${full} for ${money2(full * (each || total))}, more than may be spent`);
        if (!sure && full > room) return { code: "full", why: `no room for ${full} ${words(item)}, which one click could bring` }; expect = k; cost = real;
        await menu.done(); const was = p.sig; at = Date.now(); r = await menu.click(ok, undefined, { ms: T.goods, sending: () => { out({ item, had, expect, each, at }); }, may: x => x.label === ok.label && x.lore.join("|") === ok.lore.join("|"), on: q => said(q, each) === null || amounts.includes(said(q, each)), until: x => menu.carried(item) > had || refusal(ears.since(at)) || (x.page && x.page.sig !== was && x.page.kind === "confirm") || (x.closed && Date.now() - at > 1500) });
        if (menu.carried(item) <= had && r.page && r.page.kind === "confirm" && r.page.sig !== was) { p = r.page; sent = null; continue; } break;
      }
      throw err("the menu went somewhere the bot doesn't understand", "unread");
    }
    if (!at) throw err("the menu asks too many questions", "unread"); menu.owes();
    const g1 = await goods(item, had, at); if (g1.gain || g1.no) sent = null; return { ...g1, had, at, win, how: by, from, said: pieces(ears.since(at)), expect, cost, each, paid: deal(ears.since(at)), code: g1.no?.code, why: g1.no?.t };
  }

  // count: how many, maxCost: for how much at most, mostCost: how much it may cost at most if a click brings more than the menu
  // lets expect. Resolves { got, spent, code, why, surprise }. surprise: what went differently than it should have, or null.
  async function buy(item, count, { maxCost = Infinity, mostCost = maxCost } = {}) {
    const stop = mem.refused(item, "buy"); if (stop) return { got: 0, spent: 0, code: "refused", why: stop.why }; const b0 = await balance(); let got = 0, sum = 0, exact = true, tries = 0, redo = 0, top = Infinity, odd1 = 0, code = null, why = null, trusted = mem.price(item).proven.buy, surprise = null; const start = menu.carried(item); tally = () => ({ got, spent: sum, balance: b0 === null ? null : b0 - sum, start });
    const custom0 = menu.carried(item, true) - menu.carried(item);
    while (got < count) {
      const left = count - got, lot = mem.price(item).lot, want = Math.max(left, lot), each = mem.price(item).buyEach || 0, has = b0 === null ? Infinity : b0 - sum, money = Math.min(maxCost - sum, has), room = menu.room(item); menu.live();
      if (room < lot) { code = "full"; why = "no room left in the inventory"; break; }
      if (each && each * lot > money + 1e-6) { const poor = b0 !== null && b0 - sum < maxCost - sum; code = poor ? "no-money" : got ? "over-cost" : "price-changed"; why = poor ? `not enough money for ${words(item)}` : `${words(item)} costs more than allowed`; break; }
      say(`buying ${words(item)}, ${got} of ${count}`); let r;
      try { r = await once(item, Math.min(want, room, each ? Math.max(lot, Math.floor((money + 1e-6) / each)) : want), money, !trusted, Math.max(mostCost, maxCost) - sum, room, top); }
      catch (e) {
        // The page didn't take an amount. That window is given up with everything pressed in it, and a new one asks for less.
        if (e.code === "stuck" && !sent) { log("info", `${e.message}. Starts again with a new page`); await menu.close(); if (e.reached < top && tries < 3) { top = e.reached; tries++; continue; } code = "refused"; why = e.message; break; }
        // Once more from the start, if no click that buys is out. The whole shop is only read again when that doesn't help either: it takes a minute or more.
        if (e.code !== "changed" || sent || redo >= 2) throw e; log("info", `${e.message}. Starts again with a new page`); await menu.close(); if (redo++ && !await relook()) throw e; continue; }
      if (r.gain > 0) {
        got += r.gain; mem.step(r.win ? 64 : r.gain); const came = r.said > r.gain ? r.said : r.gain; if (r.how) mem.clicked(item, r.how, came); else if (r.from && came !== r.expect) mem.press(item, r.from, came); const cost = r.cost * (r.gain / (r.expect || r.gain)); let paid = near(r.paid, cost); if (paid !== null && r.cost && (paid > r.cost * 20 || paid < r.cost / 20)) paid = null; if (paid === null && !trusted) { const b = await balance(true).catch(e => { sum += cost; throw e; }); if (b !== null && b0 !== null && b0 - sum - b >= -1) paid = near(Math.round(b0 - sum - b), cost) === cost && rough(b0, b) === 1 ? cost : Math.max(0, b0 - sum - b); }
        const real = paid ?? cost; if (paid === null) exact = false; sum += real; if (r.gain < r.expect) log("info", `one click bought ${r.gain} ${words(item)}, not ${r.expect}`);
        const e = real / r.gain, was = r.each || e; if (paid !== null) { mem.real(item, "buy", e); trusted = true; } else trusted = true; if (e > was * T.slow) { code = got >= count ? null : "price-changed"; why = `${words(item)} really costs ${Math.round(e * 100) / 100} each, not ${Math.round(was * 100) / 100}`; log("warn", why); surprise = why; } const more = r.gain > r.expect;
        // More than expected, but all of it was wanted, at the price shown: nothing is lost by it. Twice in a row ends the purchase all the same.
        if (more && !surprise && got <= count && sum <= maxCost + 1) { log("warn", `one click bought ${r.gain} ${words(item)}, not ${r.expect}. They were wanted anyway`); if (++odd1 > 1 && got < count) { code = "refused"; why = `the shop sells other amounts of ${words(item)} than it says`; break; } }
        else if (more) { code = "too-many"; why = surprise = `one click bought ${r.gain} ${words(item)} for ${money2(real)}, not ${r.expect}`; log("warn", why); } if (surprise) break; continue;
      }
      if (r.code) { code = r.code; why = r.why; if (code === "refused" && !WAITS.test(why)) mem.refuse(item, "buy", why, 6 * 3600000); break; }
      // No goods and no word. Did it cost anything? First the server has to have done it.
      try { await menu.done(); } catch (e) { if (e.code !== "later") throw e; }
      log("info", `no answer to buying ${words(item)}; finding out what became of it`); let b = await balance(true); const paidNow = () => b !== null && b0 !== null && b < b0 - sum - rough(b0, b);
      if (!paidNow() && b !== null && b0 !== null) { const late = await goods(item, r.had, Date.now(), 5000); if (late.gain) { got += late.gain; sum += r.cost; exact = false; code = "refused"; why = "the shop answers very slowly"; break; } b = await balance(true); }
      if (b !== null && b0 !== null && !paidNow()) { code = "refused"; why = `the shop didn't react to buying ${words(item)}`; mem.refuse(item, "buy", why, 15 * 60000); break; }
      const late = await goods(item, r.had, Date.now(), T.late); if (late.gain) { got += late.gain; sum += b === null || b0 === null ? r.cost : b0 - sum - b; exact = false; code = got >= count ? null : "refused"; why = "the shop answers very slowly"; break; }
      const odd = menu.carried(item, true) - menu.carried(item) > custom0; if (odd) mem.refuse(item, "buy", "what the shop sells under that name isn't the ordinary item", 30 * 24 * 3600000);
      sum += b !== null && b0 !== null ? b0 - sum - b : r.cost; code = "unclear"; surprise = why = odd ? `the shop's ${words(item)} isn't the ordinary item` : b !== null && b0 !== null ? `paid for ${words(item)}, but nothing arrived` : `no way to tell whether ${words(item)} was paid for`; exact = true; break;
    }
    await menu.close(); sent = null;
    // What came after the bot had stopped counting.
    const extra = menu.carried(item) - start - got; if (got && extra > 0) { got += extra; sum += extra * (mem.price(item).buyEach || 0); exact = false; if (got > Math.max(count, mem.price(item).lot)) { code = "too-many"; why = surprise = `${got} ${words(item)} came, not ${count}`; } }
    if (!exact || sum) { const b = await balance(true); if (b !== null && b0 !== null && b0 - b >= 0 && !exact && b0 - b < sum * 3 + 1) sum = b0 - b; }
    if (!surprise && sum > Math.max(mostCost, maxCost) + 1) { surprise = `${got} ${words(item)} cost ${money2(sum)}, more than was allowed`; log("warn", surprise); }
    const done = got >= count && code !== "too-many"; return { got, spent: money2(sum), code: done ? null : code, why: done ? null : why, surprise };
  }
  let relook = async () => false;

  // ---- Selling
  const slots = () => bot.inventory.slots, clicks = () => lib("clicks"), mine = (i, item) => i?.name === item && clicks().plain(i);
  // A stack of at most n in a hotbar slot; splits one when all are bigger. Returns the hotbar number, or null.
  async function intoHand(item, n) {
    const C = clicks().create(bot, bot.inventory, { check: menu.live, log, delayMs: 200 }), stacks = () => bot.inventory.items().filter(i => i.slot >= 9 && i.slot < 45 && mine(i, item)); await C.sync();
    let s = stacks().filter(i => i.count <= n).sort((a, b) => b.count - a.count || (b.slot >= 36) - (a.slot >= 36))[0];
    if (!s) {   // too big, all of them: the smaller part goes over one by one
      const big = stacks().sort((a, b) => a.count - b.count)[0]; if (!big) return null; const to = [...Array(36).keys()].map(k => 9 + (k + 27) % 36).find(k => !slots()[k]); if (to === undefined) throw err("no free slot to split a stack", "full");
      const src = big.slot, total = big.count, less = Math.min(n, total - n), few = less === n; await C.click(src, 0, 0); await C.sync(); for (let k = 0; k < less && bot.inventory.selectedItem; k++) await C.click(to, 1, 0, 50); await C.sync(); if (bot.inventory.selectedItem) { await C.click(src, 0, 0); await C.sync(); } if (bot.inventory.selectedItem) await C.clearCursor(src);
      s = slots()[few ? to : src]; if (!mine(s, item) || s.count > n) throw err("couldn't split a stack", "hand-changed"); s = { slot: few ? to : src, count: s.count };
    }
    if (s.slot >= 36) return s.slot - 36; const q = [...Array(9).keys()].find(k => !slots()[36 + k]) ?? [...Array(9).keys()].reverse().find(k => k !== bot.quickBarSlot && !lib("hands").GEAR.test(slots()[36 + k].name) && !bot.registry.foodsByName?.[slots()[36 + k].name]) ?? 8;
    await C.click(s.slot, q, 2); await C.sync(); return mine(slots()[36 + q], item) ? q : null;
  }
  async function sellHand(item, count, cmd) {
    const was = bot.quickBarSlot; let sold = 0, earned = 0, wrong = 0, slow = 0, last = 0, known = true, open = false; await menu.close();
    try {
      for (let guard = 0; guard < 80 && sold < count; guard++) {
        menu.live(); const q = await intoHand(item, count - sold); if (q === null) return { sold, earned, known, code: sold ? null : "none", why: `no ${words(item)} to sell` };
        await menu.wait(Math.max(0, last + T.between - Date.now())); const still = await lib("hands").steady(bot, q, { check: menu.live }), held = slots()[36 + q];
        if (!still || bot.quickBarSlot !== q || !mine(held, item) || held.count > count - sold) return { sold, earned, known, code: "hand-changed", why: still ? "something else turned the hand" : "the hand didn't stay still, or the server didn't answer in time" };
        const had = held.count, at = last = Date.now(); open = true; bot.chat(cmd); say(`selling ${words(item)}, ${sold} of ${count}`);
        const left = () => mine(slots()[36 + q], item) ? slots()[36 + q].count : 0; for (const end = at + T.sold; left() >= had && Date.now() < end && !ears.since(at).some(t => NO_SUCH.test(t));) { menu.live(); await wait(50); } await wait(250);
        // Nothing happened? A server that stands still may carry the command out later, with whatever is in the hand by then.
        if (left() >= had && !ears.since(at).some(t => NO_SUCH.test(t))) { open = !await lib("hands").commandDone(bot); await wait(250); } else open = false;
        const gone = had - left(), said = ears.since(at), n = deal(said);
        if (gone > 0) { sold += gone; if (n === null) known = false; else earned += n; wrong = 0; continue; }
        if (said.some(t => NO_SUCH.test(t))) return { sold, earned, known, code: "no-command", why: said.find(t => NO_SUCH.test(t)) };
        if (said.some(t => lib("hands").wrongHand(t))) { if (++wrong < 2) continue; return { sold, earned, known, code: "hand-changed", why: "the server saw something else in the hand" }; }
        const ms = ears.waits(at); if (ms !== null && ms <= 10000 && ++slow <= 3) { await menu.wait(ms + 1000); continue; }
        const no = said.find(t => NO.test(t) || /\b(sell|sold|worth|price)\b/i.test(t)); return { sold, earned, known, code: no ? WAITS.test(no) ? "no-answer" : "not-bought" : "no-answer", why: no || `no answer to ${cmd}` };
      }
      return { sold, earned, known, code: null };
    } finally {   // cut off after the command went out: the hand only turns once the server is done with it
      if (open) open = !await lib("hands").commandDone(bot).catch(() => false);
      if (!open) try { bot.setQuickBarSlot(was); } catch {}
    }
  }
  async function sellMenu(item, count) {
    const offer = mem.offers(item, "sell").find(g => (g.how?.sell || []).length || g.via === "window"); if (!offer) return { sold: 0, earned: 0, known: true, code: "not-bought", why: `the shop doesn't say how to sell ${words(item)}` };
    let sold = 0, earned = 0, known = true, p = await menu.go(command(), offer.path);
    while (sold < count) {
      menu.live(); const had = menu.carried(item), left = Math.min(count - sold, had), every = menu.carried(item, true) === had; if (!left) break; let at = 0, r = null;
      const less = () => menu.carried(item) < had || refusal(ears.since(at)), final = (x, was) => less() || (x.page && x.page.sig !== was && /amount|confirm/.test(x.page.kind));
      if (p.kind === "goods" || p.kind === "choices") {
        const g = p.goods.find(x => x.plain && x.item === item && x.sell); if (!g) throw err(`the menu changed: no ${words(item)} there any more`, "changed"); const all = g.how.sell?.find(h => h.count === "all"), how = wayOut(g, left, every && left === had) || (all && every && left === had ? all : null), use = all && every && left === had ? all : how; if (!use) return { sold, earned, known, code: "not-bought", why: `the shop only buys more ${words(item)} at once` };
        const was = p.sig; at = Date.now(); r = await menu.click(g, use, { may: x => x.plain && !!x.sell && JSON.stringify(x.how) === JSON.stringify(g.how), until: x => final(x, was) }); if (menu.carried(item) >= had && r.page && r.page.sig !== was && /amount|confirm/.test(r.page.kind)) p = r.page;
      }
      if (menu.carried(item) >= had && (p.kind === "amount" || p.kind === "confirm")) {
        if (p.shown && p.shown.item !== item) throw err("the shop shows something else", "unread"); let k = p.wanted || 1; if (p.kind === "amount") { const s = await setAmount(p, left, p.shown?.sell?.each); p = s.p; k = s.n; } const ok = p.buttons.find(b => b.confirm && b.side === "sell"); if (!ok || k > left) return { sold, earned, known, code: "not-bought", why: "the menu has no button for selling that" };
        at = Date.now(); r = await menu.click(ok, undefined, { may: x => x.label === ok.label && x.lore.join("|") === ok.lore.join("|"), until: less });
      }
      for (const end = at + T.goods; at && !less() && Date.now() < end;) { menu.live(); await wait(100); if (Date.now() - at > 3000) await menu.sync(); } await wait(250);
      const gone = had - menu.carried(item), said = ears.since(at), n = deal(said); if (gone <= 0) { const no = refusal(said); await menu.close(); return { sold, earned, known, code: no ? "not-bought" : "no-answer", why: no?.t || "the shop didn't react to the sale" }; }
      sold += gone; if (n === null) known = false; else earned += n; p = menu.page(); if (sold < count && (!p || !["goods", "choices"].includes(p.kind) || !p.goods.some(g => g.item === item))) p = await menu.go(command(), offer.path);
    }
    await menu.close(); return { sold, earned, known, code: null };
  }
  async function sell(item, count) {
    const had = menu.carried(item); if (!had) return { sold: 0, earned: 0, code: "none", why: `no ${words(item)} to sell` }; const b0 = await balance(), cmd = mem.settings().sellCommand, m = mem.mine(), skip = !cmd || (m.sellHand?.until || 0) > Date.now(); count = Math.min(count, had);
    let r = skip ? null : await sellHand(item, count, cmd); if (r?.code === "no-command") { m.sellHand = { until: Date.now() + 24 * 3600000 }; mem.save(); }
    if ((!r || (/no-command|not-bought/.test(r.code || "") && !r.sold)) && mem.offers(item, "sell").length) r = await sellMenu(item, count); if (!r || r.code === "no-command") r = { sold: 0, earned: 0, known: true, code: "not-bought", why: r?.why || "this server has no way to sell things that the bot knows" };
    if (r.sold && (!r.known || !r.earned)) { const b = await balance(true); if (b !== null && b0 !== null && b >= b0) r.earned = b - b0; }
    if (r.sold && r.earned) mem.real(item, "sell", mem.offers(item, "sell").map(g => g.sell.each).find(e => Math.abs(e * r.sold - r.earned) <= Math.ceil(r.sold / 64)) ?? r.earned / r.sold); if (!r.sold && r.code === "not-bought") mem.refuse(item, "sell", r.why, 6 * 3600000);
    return { sold: r.sold, earned: Math.round(r.earned * 100) / 100, code: r.sold >= count ? null : r.code, why: r.sold >= count ? null : r.why };
  }
  return { buy, sell, sent: () => sent, tally: () => tally(), onSend: fn => { onSend = fn; }, onRelook: fn => { relook = fn; } };
}
module.exports = { createTrade, refusal, deal, near, pieces, T };
