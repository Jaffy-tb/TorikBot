// Understands one page of a shop menu from its texts: what is sold and bought there and at what price,
// which clicks do it, and which buttons lead on. No fixed slots: every server lays its menus out in its own way.
const { plain: component, tidy, lore } = require("./text");
const { amounts } = require("./money");
const VERB = /\b(buying|buys?|purchas(?:e|ing)|prices?|costs?|sell(?:ing|s)?|sold|sale)\b/gi;
const sideOf = v => /^(sell|sold|sale)/i.test(v) ? "sell" : "buy";
const NOT = /\b(cannot|can'?t|can not|not|never|un|no)\b.{0,12}\b(sold|sell|sellable|sale|buy|bought|purchas\w*|buyable|available)\b|\bunsellable\b|\bunbuyable\b|\bnot for sale\b|\bn\/a\b|\bdisabled\b|\bnone\b|[✘✖✗❌]/i;
const CLICK = /\b(shift)?[\s+-]*(left|right|middle|double|any)?[\s-]*(?:(mouse)[\s-]*)?(click(?:ing)?|lmb|rmb|mmb)\b|\bpress(?:ing)? (?:\[?q\]?|drop)\b|\b(?:drop key|\[q\])/gi;
// A button that says it only leads on to the amounts: "Click to choose an amount", "click to view".
const OPENS = /\bclick\w*\W+(?:here\W+)?(?:to|for)\W+(?:(?:view|open|browse|see|choose)\b|(?:select|pick|set)\b.*\b(?:amount|quantity|how many|options?)\b)/i;
const TRADE = /\b(buy(?:s|ing)?|purchas\w*|sell(?:s|ing)?|price[sd]?|costs?|pay|order)\b|[$€£]\s*\d|\d\s*[$€£]/i, MENU = /\b(?:menu|category|categories|section|page)\b/i;
// May a bot that only looks round click this? Only when it plainly leads on. Nothing with a price or with a click that buys or
// sells, nothing that speaks of buying without saying that it opens something, and nothing that is just an item by its own name:
// that may be something for sale whose text isn't there yet.
function leads(e) {
  if (!e || e.buy || e.sell || e.other || e.how?.buy || e.how?.sell || AVOID.test(e.label)) return false; const all = [e.label, ...e.lore].join(" "), on = e.opens || e.lore.some(l => /\bclick\b/i.test(l) && MENU.test(l)) || BACK.test(e.label) || NEXT.test(e.label);
  if (/[$€£]\s*\d|\d\s*[$€£]/.test(all) || TRADE.test(e.label)) return false; return on || !TRADE.test(all) && !e.plain;
}
const isFiller = it => !it || /^(air|barrier|light|structure_void)$/.test(it.name) || /_stained_glass_pane$|^glass_pane$/.test(it.name);
const words = n => String(n).replace(/_/g, " ");
const labelOf = it => tidy(component(it.customName)) || tidy(component(it.displayName));
const custom = it => tidy(component(it.customName));

function clickOf(text) {
  const t = text.toLowerCase(); if (/press|drop key|\[q\]/.test(t)) return { button: 0, mode: 4 }; if (/double/.test(t)) return null;
  const right = /right|rmb/.test(t), middle = /middle|mmb/.test(t); if (middle) return { button: 2, mode: 3 }; return { button: right ? 1 : 0, mode: /shift/.test(t) ? 1 : 0 };
}
// How many items a piece of text is about: "x64", "64x", "64 for", "per stack", "each". null: it doesn't say.
function perOf(t, max) {
  if (/\b(each|ea|per (item|unit|piece|block|one|1))\b|\/ ?(ea|item|unit|each|1)\b/i.test(t)) return 1;
  const m = /\bx ?(\d{1,4})\b/i.exec(t) || /\b(\d{1,4}) ?x\b/i.exec(t) || /\b(?:per|for|\/) ?(\d{1,4})(?= ?(?:items?|blocks?|pieces?|units?)\b)/i.exec(t) || /\b(?:buy|sell|purchase|of) (\d{1,4})\b(?! ?(?:coins?|dollars?|money)| ?[$€£])/i.exec(t) || /\b(\d{1,4}) (?:items? |blocks? )?(?:for|at)\b/i.exec(t);
  if (m) return Number(m[1]) || null; if (/\b(?:a|per|1|one|full) stack\b|\/ ?stack\b/i.test(t)) return max; return null;
}
// One line of lore can say several things: "Buy: $5 | Sell: $2", "Left-click to buy 64 for $320".
function readLine(line, out, max) {
  const t = tidy(line); if (!t) return; const stock = /\b(?:stock|remaining|available|left)\b\W*(\d[\d,]*)/i.exec(t) || /(\d[\d,]*) (?:left|in stock|remaining)\b/i.exec(t); if (stock) out.stock = Number(stock[1].replace(/,/g, "")); if (/out of stock|sold out/i.test(t)) out.stock = 0;
  if (/\b(balance|your money|you have|wallet|purse)\b/i.test(t)) { const a = amounts(t).find(x => !x.other); if (a) out.balance = a.n; out.last = null; return; }
  if (/\b(limit|per day|daily|cooldown|tax|discount|level required|requires?)\b/i.test(t) && !/\b(buy|sell|price)\b/i.test(t)) return;
  const marks = [...t.matchAll(VERB)].filter(m => !/^sale$/i.test(m[0]) || !/\bfor sale\b/i.test(t)).map(m => ({ kind: "verb", side: sideOf(m[1]), word: m[1].toLowerCase(), at: m.index, end: m.index + m[0].length }));
  const clicks = [...t.matchAll(CLICK)].map(m => ({ kind: "click", how: clickOf(m[0]), at: m.index, end: m.index + m[0].length })).filter(c => c.how);
  // "Buy price", "Sell price", "Sell value": one thing, not two. "Price to sell" too.
  for (let i = marks.length - 1; i > 0; i--) if (/^(price|cost)s?$/.test(marks[i].word) && marks[i].at - marks[i - 1].end < 3 && !/^(price|cost)/.test(marks[i - 1].word)) marks.splice(i, 1);
  const both = /\b(?:buy\s*[/|&]\s*sell|sell\s*[/|&]\s*buy)\b/i.exec(t), list = amounts(t).filter(a => !/^\s*(%|page)/.test(t.slice(a.end)));
  if (both && list.length >= 2 && marks.length === 2) { const l = list.slice(-2); marks.forEach((m, i) => { out[m.side] = l[i].other ? { other: true } : { price: l[i].n, per: null }; }); return; }
  // Which click does what: either "left-click to buy" or "buy: left-click".
  const row = [...marks, ...clicks].sort((a, b) => a.at - b.at);
  if (clicks.length && marks.length) {
    const first = row[0].kind; for (let i = 0; i < row.length; i++) if (row[i].kind === "click") { const v = first === "click" ? row.slice(i + 1).find(x => x.kind === "verb") : row.slice(0, i).reverse().find(x => x.kind === "verb"); if (!v) continue;
      const upto = row.slice(row.indexOf(v) + 1).find(x => x.kind === (first === "click" ? "click" : "verb"))?.at ?? t.length, part = t.slice(v.at, upto), all = /\b(all|everything|max|inventory)\b/i.test(part); (out.how[v.side] ||= []).push({ ...row[i].how, count: all ? "all" : perOf(part.replace(/[$€£]\s*[\d.,]+/g, ""), max) }); }
  }
  if (!marks.length) {   // an amount on its own: under "Buy price:" it belongs to that, else it is the price
    const a = list.find(x => x.money || x.other) || (out.last && list.length === 1 ? list[0] : null); if (!a) { if (!list.length) out.last = null; return; }
    const side = out.last || (out.buy ? null : "buy"); if (side && !(out[side]?.price >= 0)) { out[side] = a.other ? { other: true } : { price: a.n, per: perOf(t.slice(0, a.at) + " " + t.slice(a.end), max), bare: !out.last }; } out.last = null; return;
  }
  out.last = null;
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i], end = marks[i + 1]?.at ?? t.length, part = t.slice(m.at, end), before = i ? "" : t.slice(0, m.at), l = list.filter(a => a.at >= m.at && a.at < end);
    if (NOT.test(before.slice(-14) + part) && !l.some(a => a.money)) { out[m.side] = false; continue; }
    // A bare number is a price only behind a colon or an arrow: "Click to buy 64" names no price.
    const a = l.find(x => x.money) || l.find(x => x.other) || l.find(x => /[:=»>➜→➤➥|-]\s*$/.test(t.slice(m.at, x.at))) || (/^(price|cost)s?$/.test(m.word) && l.length === 1 ? l[0] : null) || (!l.length && i === 0 && marks.length === 1 && list.find(x => x.money && x.end <= m.at));
    if (!a) { if (!clicks.length && /[:=»>➜→]\s*$/.test(part)) out.last = m.side; continue; }
    if (out[m.side]?.price >= 0) continue;
    const rest = a.at >= m.at ? part.slice(0, a.at - m.at) + " " + part.slice(a.end - m.at) : t.slice(0, a.at) + t.slice(a.end);
    out[m.side] = a.other ? { other: true } : { price: a.n, per: perOf(rest, max) };
  }
}
function readItem(it, slot, registry) {
  const def = registry?.itemsByName?.[it.name], max = def?.stackSize || 64, out = { how: {}, last: null }, label = labelOf(it), lines = lore(it);
  if (/[$€£]|\b(price|cost)\b/i.test(custom(it))) readLine(custom(it), out, max);
  for (const l of lines) readLine(l, out, max);
  // The very item, not something special that only looks like it.
  const own = tidy(def?.displayName || words(it.name)).toLowerCase(), said = custom(it).toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\b(buy|sell|purchase|x ?\d+|\d+ ?x|\d+|for|coins?|each)\b/g, " ").replace(/\s+/g, " ").trim();
  const same = !said || said === own || said === words(it.name) || said === `${own}s` || said.replace(/s$/, "") === own.replace(/s$/, "");
  const enchanted = (Array.isArray(it.components) ? it.components : []).some(c => /^(minecraft:)?(enchantments|stored_enchantments|potion_contents|custom_data_item)$/.test(String(c?.type)) && JSON.stringify(c.data ?? "").replace(/[^0-9a-z]/gi, "").length > 14 && /potion|enchant/.test(String(c.type)) && (/potion|enchanted_book|tipped/.test(it.name) || (Array.isArray(c.data) ? c.data.length : c.data?.enchantments?.length)));
  const each = p => p && p.price >= 0 && !p.other ? { each: p.price / (p.per || it.count || 1), price: p.price, per: p.per || it.count || 1 } : p === false || p?.other ? false : null;
  return { slot, item: it.name, count: it.count, label, named: !!(custom(it) || lines.length), lore: lines, plain: same && !enchanted, buy: each(out.buy), sell: each(out.sell), bare: !!out.buy?.bare, other: !!(out.buy?.other || out.sell?.other), how: out.how, opens: lines.some(l => OPENS.test(tidy(l))), stock: out.stock ?? null, balance: out.balance ?? null };
}

const NEXT = /\bnext\b|^(?:→|»|>|>>|➜|➡|⇒|-+>)+$/i, BACK = /\b(back|previous|prev|return|main menu)\b|^(?:←|«|<|<<|⬅)+$/i, CLOSE = /\b(close|exit|leave)\b/i;
const CONFIRM = /\b(confirm|accept|purchase|buy|sell|complete|checkout|check out|proceed|finish|yes|done|ok|okay)\b|^[✔✓✅]/i, CANCEL = /\b(cancel|decline|deny|abort|no|go back|back)\b|^[✘✖✗❌]/i;
// Never clicked while looking round.
const AVOID = /\b(sell (all|everything|inventory|hand|gui)|auto ?sell|sell ?all|trash|dispose|gambl\w*|bet|coin ?flip|lottery|store|donat\w*|web ?shop|website|discord|rank|ranks|upgrade|prestige|teleport|warp|go home|vote|claim|rewards?|crates?|buy all|settings?|search|filter|sort)\b/i;
const ADD = /^\s*\+\s*(\d+)\b|\b(?:add|increase|plus|more)\b\D{0,12}(\d+)/i, TAKE = /^\s*[-−–]\s*(\d+)\b|\b(?:remove|decrease|minus|less|subtract)\b\D{0,12}(\d+)/i, SET = /\bset\b\D{0,16}(\d+)|^x ?(\d+)$|^(\d+) ?x$|^(\d{1,4})$/i;
function buttonOf(e, max) {
  const l = e.label, all = [l, ...e.lore].join(" "), n = m => Number(m.slice(1).find(Boolean)), stack = /\bstack\b/i.test(l);
  let m; if ((m = ADD.exec(l))) return { add: n(m) * (stack ? max : 1) }; if ((m = TAKE.exec(l))) return { add: -n(m) * (stack ? max : 1) }; if ((m = SET.exec(l))) return { set: n(m) * (stack ? max : 1) };
  if (stack && /\badd\b|^\+/i.test(l)) return { add: max }; if (/^(?:set to )?(?:a |full )?stack$/i.test(l)) return { set: max };
  if (CANCEL.test(l) && !/\bconfirm\b/i.test(l)) return { cancel: true }; if (CONFIRM.test(l) && !AVOID.test(l)) return { confirm: true, ...deal(e, max), side: /\bsell\b/i.test(all) && !/\bbuy|purchase\b/i.test(l) ? "sell" : /\b(buy|purchase)\b/i.test(l) ? "buy" : null }; return null;
}

// What a button that buys says about itself. n: how many pieces, null: it doesn't say. vague: "buy more", "fill inventory", a page of stacks.
// cost: an amount of money on it that isn't the price of one piece.
function deal(e, max) {
  const l = [e.label, ...e.lore], all = l.join(" | ").replace(/[$€£]\s*[\d.,]+\w?|[\d.,]+\w?\s*[$€£]/g, " "); let n = null, m; const num = t => Number(String(t).replace(/,/g, ""));
  if ((m = /(\d+)\s*(?:x\s*)?(?:full\s+)?stacks?\b/i.exec(all))) n = num(m[1]) * max; else if ((m = /\bx\s?(\d[\d,]*)\b|\b(\d[\d,]*)\s?x\b|\b(?:buy|purchase|confirm|amount|quantity|qty)\W*(\d[\d,]*)\b(?!\s*(?:coins?|dollars?|money))|\b(\d[\d,]*)\s+(?:items?|pieces?|blocks?|units?)\b/i.exec(all))) n = num(m.slice(1).find(Boolean)); else if (/\bstack\b/i.test(all)) n = max;
  const cost = l.filter(t => !/\b(each|per|balance|sell)\b/i.test(t)).flatMap(t => amounts(t).filter(a => !a.other && (a.money || /\btotal\b/i.test(t)))).map(a => a.n);
  return { n, vague: n === null && /\b(all|max\w*|fill|inventory|everything|stacks|more|custom|other)\b/i.test(all), cost: cost.length ? Math.max(...cost) : null };
}

// The whole page: { title, kind, goods, links, next, back, balance, buttons, sig }.
// kind: menu (leads on) · goods (prices) · amount (how many, then confirm) · choices (the same thing in several amounts, each with its price) · confirm · empty
function read(w, registry) {
  const top = w.inventoryStart ?? w.slots.length, title = tidy(component(w.title)), res = { title, kind: "empty", goods: [], links: [], buttons: [], next: null, back: null, up: null, balance: null };   // up: out of a list with several pages, not to the page before
  const all = []; for (let s = 0; s < top; s++) { const it = w.slots[s]; if (!it) continue; const c = custom(it), pane = isFiller(it); if (pane && !/[a-z0-9+✔✓✘✖→←»«<>]/i.test(c)) continue; if (!pane && it.customName && !c && !lore(it).length) continue; all.push(Object.assign(readItem(it, s, registry), { pane })); }
  const stepper = all.filter(e => { const b = buttonOf(e, 64); return b && b.add; }).length >= 1;
  for (const e of all) {
    if (e.balance !== null && res.balance === null) res.balance = e.balance;
    const page = /\bpage\b/i.test(e.label), b = buttonOf(e, registry?.itemsByName?.[e.item]?.stackSize || 64);
    if (NEXT.test(e.label) || (page && /\bnext\b/i.test(e.lore.join(" ")))) { res.next ??= e; continue; } if (BACK.test(e.label) && !e.buy && !e.sell) { res.back ??= e; if (!/\b(prev|previous|page)\b/i.test(e.label) && /[a-z]/i.test(e.label)) res.up ??= e; if (b?.cancel) res.buttons.push({ ...e, ...b }); continue; } if (CLOSE.test(e.label) && !e.buy) continue;
    if (b && (stepper || !e.buy && !e.sell || e.pane || !e.plain)) { res.buttons.push({ ...e, ...b }); if (b.add || b.set || b.confirm || b.cancel) continue; }
    if (e.pane) continue;
    if (e.balance !== null && !e.buy && !e.sell) continue;
    if (e.buy || e.sell || e.other || e.buy === false || e.sell === false) { if (!e.other || e.buy || e.sell) res.goods.push(e); continue; }
    if (!AVOID.test(e.label)) res.links.push(e);
  }
  const confirm = res.buttons.find(b => b.confirm), kinds = new Map(); for (const g of res.goods) if (g.plain) kinds.set(g.item, (kinds.get(g.item) || 0) + 1);
  if (confirm && (res.buttons.some(b => b.add > 0 || b.set > 0))) res.kind = "amount"; else if (confirm && res.goods.length + res.links.length <= 2) res.kind = "confirm";
  else if (kinds.size === 1 && res.goods.length > 1 && res.goods.length === [...kinds.values()][0] && new Set(res.goods.map(g => g.count)).size > 1) res.kind = "choices"; else if (res.goods.length) res.kind = "goods"; else if (res.links.length || res.next) res.kind = "menu";
  // Without prices of its own such a window still shows the thing it is about.
  if (res.kind === "amount" || res.kind === "confirm") { res.shown = res.goods.find(g => g.plain) || res.links.find(l => l.plain) || null; res.total = totalOf([...all]); const c = countOf(all); res.told = c !== null; res.wanted = c ?? res.shown?.count ?? null; }   // told: the page has it in words
  res.sig = title + "|" + all.map(e => `${e.slot}:${e.item}:${e.label.replace(/[\d.,]+/g, "#")}`).join(";");
  res.full = title + "|" + all.map(e => `${e.slot}:${e.item}:${e.count}:${e.label}:${e.lore.join("~")}`).join(";");
  return res;
}
// What the confirm button or the shown item says the whole order costs, or null.
function totalOf(all) { for (const e of all) for (const l of [e.label, ...e.lore]) if (/\btotal\b|\bfor\b.*[$€£]|\bprice to pay\b/i.test(tidy(l))) { const a = amounts(l).filter(x => !x.other), m = a.find(x => x.money) || (/\btotal\b/i.test(l) ? a[a.length - 1] : null); if (m) return m.n; } return null; }
function countOf(all) { for (const e of all) for (const l of [e.label, ...e.lore]) { const m = /\b(?:amount|quantity|qty|buying|selling)\b\W*x?(\d[\d,]*)/i.exec(tidy(l)); if (m) return Number(m[1].replace(/,/g, "")); } return null; }
module.exports = { read, leads, readItem, readLine, labelOf, isFiller, AVOID };
