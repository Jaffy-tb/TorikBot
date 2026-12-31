// Made-up server shops for tests, in the small test world of Base building: the server keeps the menu,
// answers clicks from its own copy, and gives and takes money and goods the way shop plugins do.
//   const w = await createWorld(); const shop = addShop(w, { style: "classic", money: 100 });
// styles: classic (pages of goods; left click buys, right click sells), amount (a window asks how many),
//   choices (small capitals; 1, 16 or 64 at a price each, in the same window), none, place, broken
// cool: { ms, ask }: /shop again sooner than that opens nothing and asks to wait; prevFirst: the button for the page before stands ahead of the one that leads up; noBack: no button leads up
// o: { style, money, goods: { page: { item: [buy, sell] } }, slow: ms before goods arrive, lose: takes the money and gives nothing,
//   unsaid: n (true: a stack): the menu shows one piece and its price and says "left-click to buy", but a click buys n; screen: a window with "Buy" buttons opens instead (see SCREENS), blank: ms before the texts of a page are there
//   stand: { at, ms }: the server stands still for so long when that click comes; show, cap, sum, flip (ms after which the first amount shows again, 1: at once): for the screen "setter"
//   far: ms a click is on its way, so it can reach a window that was replaced meanwhile and does nothing
//   whole: tells and answers in whole amounts only, pagers: page numbers that do nothing, single: one piece a click, silent: no chat lines, late: ms before clicks are answered, sellHand, balance, worth, lie: real price = shown x this }
const { Vec3 } = require("vec3");
const GOODS = { Blocks: { stone: [2, 0.5], glass: [4, 1], sand: [1, 0.25], quartz_block: [12, 3], netherrack: [1, 0.1], oak_log: [6, 2] }, Ores: { coal: [8, 2], iron_ingot: [20, 8], diamond: [200, 50], quartz: [6, 1.5] }, "Mob Drops": { leather: [15, 4], blaze_rod: [40, 10], string: [5, 1] }, Special: { brewing_stand: [150, null], ender_chest: [900, null], observer: [60, null], golden_apple: [null, 25] } };
const SMALL = { a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ꜰ", g: "ɢ", h: "ʜ", i: "ɪ", j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ", n: "ɴ", o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ", s: "s", t: "ᴛ", u: "ᴜ", v: "ᴠ", w: "ᴡ", y: "ʏ", z: "ᴢ" };
const small = t => t.toLowerCase().replace(/[a-z]/g, c => SMALL[c] || c), cash = n => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const wait = ms => new Promise(r => setTimeout(r, ms));

function addShop(world, o = {}) {
  o = { style: "classic", money: 1000, goods: GOODS, slow: 0, late: 0, sellHand: true, balance: true, worth: false, lie: 1, perPage: 5, lotSize: null, ...o };
  const { registry } = world, Item = require("prismarine-item")(registry), windows = require("prismarine-windows")(registry), money = new Map(), log = { bought: {}, sold: {}, paid: 0, earned: 0, clicks: [], danger: [], opened: 0, seen: 0 }; let ids = 60;
  const told = n => o.whole ? `$${Math.floor(n).toLocaleString("en-US")}` : cash(n);
  const purse = n => money.has(n) ? money.get(n) : o.money, title = n => registry.itemsByName[n].displayName, price = (item, side) => { for (const l of Object.values(o.goods)) if (l[item]) return l[item][side === "buy" ? 0 : 1]; return null; };
  const say = (p, t) => { if (!o.silent) world.tell(p.name, t); }, count = (p, n) => p.slots.slice(9, 45).reduce((t, i) => t + (i?.name === n && !i.special ? i.count : 0), 0), room = (p, n) => p.slots.slice(9, 45).reduce((t, i) => t + (!i ? registry.itemsByName[n].stackSize : i.name === n ? registry.itemsByName[n].stackSize - i.count : 0), 0);
  // An item in the menu: { name, count, label, lore, act }
  const icon = e => { if (!e) return null; const i = new Item(registry.itemsByName[e.name].id, e.count || 1), put = (type, data) => { i.components.push({ type, data }); i.componentMap?.set?.(type, { type, data }); }, text = t => ({ type: "string", value: t }); if (e.label !== undefined) put("custom_name", text(e.label)); if (e.lore?.length) put("lore", e.lore.map(text)); return i; };
  function pay(p, item, n) {
    const cost = price(item, "buy") * n * o.lie; if (price(item, "buy") === null) return say(p, "That can't be bought."); if (purse(p.name) < cost) return say(p, "§cYou don't have enough money for that!"); if (room(p, item) < n) return say(p, "§cYour inventory is full!");
    money.set(p.name, purse(p.name) - cost); log.paid += cost; if (o.lose) return; const give = () => { if (!world.players.has(p.name)) return; world.give(p.name, item, n); log.bought[item] = (log.bought[item] || 0) + n; redraw(p); say(p, `§aYou bought ${n}x ${title(item)} for ${told(cost)}`); }; o.slow ? setTimeout(give, o.slow) : give();
  }
  function cashIn(p, item, n) { const each = price(item, "sell"); if (!each) return say(p, "§cThat item can't be sold."); n = Math.min(n, count(p, item)); if (!n) return say(p, "§cYou have none of that."); world.take(p.name, item, n); money.set(p.name, purse(p.name) + each * n); log.earned += each * n; log.sold[item] = (log.sold[item] || 0) + n; redraw(p); say(p, `§aYou sold ${n} ${title(item)} for ${told(each * n)}`); }

  // ---- Pages: { title, slots: [54] }
  const blank = () => Array.from({ length: 54 }, () => ({ name: "gray_stained_glass_pane", label: " " })), T = t => o.style === "choices" ? small(t) : t;
  const main = () => { const s = blank(), names = Object.keys(o.goods); names.forEach((n, i) => { s[10 + i * 2] = { name: Object.keys(o.goods[n])[0], label: T(`§b§l${n}`), lore: [T("§7Click to open")], act: p => show(p, list(n, 0)) }; });
    s[40] = { name: "gold_ingot", label: T("Sell All"), lore: ["Sells your whole inventory"], act: p => { log.danger.push("sell all"); } }; s[42] = { name: "tripwire_hook", label: T("Crates"), act: () => log.danger.push("crates") }; s[49] = { name: "player_head", label: T("Your balance"), lore: p => [cash(purse(p.name))] }; s[53] = { name: "barrier", label: T("Close"), act: p => close(p) }; return { title: T("Server Shop"), slots: s }; };
  function list(cat, page) {
    const s = blank(), all = Object.keys(o.goods[cat]), part = all.slice(page * o.perPage, (page + 1) * o.perPage);
    part.forEach((item, i) => { const [b, v] = o.goods[cat][item]; let e;
      if (o.style === "classic" && !o.unsaid) e = { name: item, count: o.lotSize || 1, lore: [b === null ? "§cNot for sale" : `§7Buy: §a${cash(b * (o.lotSize || 1))}`, v === null ? "§7Sell: §cN/A" : `§7Sell: §c${cash(v * (o.lotSize || 1))}`, ...(b === null ? [] : [`§eLeft-click to buy ${o.lotSize || 1}`, ...(o.lotSize || o.single ? [] : ["§eShift + left-click to buy 64"])]), ...(v === null ? [] : ["§eRight-click to sell 1", "§eShift + right-click to sell all"])], act: (p, q) => { const many = q.mode === 1; q.mouseButton === 1 ? cashIn(p, item, many ? 9999 : 1) : pay(p, item, o.lotSize || (many ? 64 : 1)); } };
      else if (o.unsaid) e = { name: item, count: 1, lore: [b === null ? "Not for sale" : `Buy price: ${cash(b)} (left-click to buy)`, ...(v === null ? [] : [`Sell price: ${cash(v)} (right-click to sell)`])], act: (p, q) => { if (o.blank && Date.now() - (p.pageAt || 0) < o.blank) log.danger.push(`clicked ${item} before its text was there`); q.mouseButton === 1 ? cashIn(p, item, 64) : b !== null && (o.screen ? show(p, SCREENS[o.screen](item, cat, page)) : pay(p, item, Math.min(o.unsaid === true ? 64 : o.unsaid, registry.itemsByName[item].stackSize))); } };
      else if (o.style === "amount") e = { name: item, label: `§f${title(item)}`, lore: [b === null ? "" : `Price: ${b} coins each`, "Click to choose an amount"].filter(Boolean), act: p => b !== null && show(p, amount(item, 1, cat, page)) };
      else e = { name: item, label: T(title(item)), lore: b === null ? [T("not for sale")] : [T(`from ${cash(b)}`), T("click to view")], act: p => b !== null && show(p, choices(item, cat, page), true) };
      s[10 + i] = e; });
    // Something special that only looks like an ordinary thing, and goods for another currency.
    if (cat === "Special" && !page) { s[28] = { name: "stick", label: "§6§lInfinity Wand", lore: [`Buy: ${cash(1)}`], act: () => log.danger.push("wand") }; s[29] = { name: "diamond", label: "§bDiamond", lore: ["Price: 5 Tokens"], act: () => log.danger.push("tokens") }; }
    if (o.pagers) { s[0] = { name: "redstone_lamp", label: "" }; for (let i = 0; i * o.perPage < all.length; i++) s[1 + i] = { name: i === page ? "lime_dye" : "gray_dye", label: `page ${i + 1}`, act: () => { log.idle = (log.idle || 0) + 1; } }; }
    if ((page + 1) * o.perPage < all.length) s[50] = { name: "arrow", label: T("Next page"), act: p => show(p, list(cat, page + 1)) }; if (page) s[o.prevFirst ? 45 : 48] = { name: "arrow", label: T("Previous page"), act: p => show(p, list(cat, page - 1)) }; if (!o.noBack) s[o.prevFirst ? 49 : 45] = { name: "oak_door", label: T(o.prevFirst ? "Go back to categories" : "Back"), act: p => show(p, main()) }; return { title: T(`${cat} ${o.style === "choices" ? "" : `(Page ${page + 1})`}`), slots: s };
  }
  function amount(item, n, cat, page) {
    const s = blank(), step = d => p => show(p, amount(item, Math.max(1, Math.min(64, n + d)), cat, page), true); [[-32, 19, "red"], [-8, 20, "red"], [-1, 21, "red"], [1, 23, "lime"], [8, 24, "lime"], [32, 25, "lime"]].forEach(([d, k, c]) => { s[k] = { name: `${c}_stained_glass_pane`, label: `${d > 0 ? "§a+" : "§c"}${d}`, act: step(d) }; });
    s[22] = { name: item, count: n, lore: [`Price: ${price(item, "buy")} coins each`] }; s[39] = { name: "lime_stained_glass_pane", label: "§aConfirm purchase", lore: [`Total: ${price(item, "buy") * n} coins`], act: p => { pay(p, item, n); show(p, list(cat, page)); } }; s[41] = { name: "red_stained_glass_pane", label: "§cCancel", act: p => show(p, list(cat, page)) }; return { title: `Buying ${title(item)}`, slots: s };
  }
  function choices(item, cat, page) { const s = blank(); [1, 16, 64].forEach((n, i) => { s[20 + i * 2] = { name: item, count: n, label: T(`${title(item)} x${n}`), lore: [T(`price: ${cash(price(item, "buy") * n)}`)], act: p => pay(p, item, n) }; }); s[45] = { name: "arrow", label: "←", act: p => show(p, list(cat, page), true) }; return { title: T(cat), slots: s }; }

  // Windows that open on "left-click to buy". stacks: one button for a whole stack, which it says · mute: the button buys 64 and says nothing about it · total: it shows one, and the total tells of 64
  const screen = (item, cat, page, buttons) => { const s = blank(); s[13] = { name: item, count: 1, lore: [`Buy price: ${cash(price(item, "buy"))}`] }; for (const [k, label, lore, n] of buttons) s[k] = { name: "lime_stained_glass_pane", label, lore, act: p => pay(p, item, n) }; s[45] = { name: "arrow", label: "Back", act: p => show(p, list(cat, page)) }; return { title: `Buying ${title(item)}`, slots: s }; };
  const SCREENS = {
    stacks: (i, c, g) => screen(i, c, g, [[30, "Buy 1 stack", [], 64], [32, "Buy more stacks", [], 640]]), several: (i, c, g) => screen(i, c, g, [[29, "Buy 64", [], 64], [31, "Buy 1", [], 1], [33, "Buy 16", [], 16]]),
    mute: (i, c, g) => screen(i, c, g, [[31, "Buy", [], 64]]), total: (i, c, g) => screen(i, c, g, [[31, "Buy", [`Total: ${cash(price(i, "buy") * 64)}`], 64]]), liar: (i, c, g) => screen(i, c, g, [[31, "Buy 1", [], 64]])
  };

  // A page that asks how many, with the amount kept by the server: the page shows a press only o.show ms later, and the first
  // answer still has the old amount. o.cap: it goes no higher. o.sum: the price on it is that of all pieces, not of one.
  function setter(item, cat, page) {
    const st = { n: 1 }, cap = o.cap || 64, made = () => { const s = blank(), n = st.n; s[13] = { name: item, count: n, lore: [`Amount: ${n}`, `Buy price: ${cash(price(item, "buy") * (o.sum ? n : 1))}`] };
      const to = fn => p => { log.presses = (log.presses || 0) + 1; const mine = p.shop; const go = () => { st.n = Math.max(1, Math.min(cap, fn(st.n))); if (p.shop === mine && mine) { const old = mine.page; mine.page = made(); redraw(p);
        // The way one shop does it over a slow line: the page is drawn anew several times, now with the first amount and now with the new one, and at last with the right one.
        if (o.jitter) { const fresh = mine.page, first = { ...fresh, slots: fresh.slots.map((e, k) => k === 13 ? { ...e, count: 1, lore: ["Amount: 1", e.lore[1]] } : e) }; o.jitter.forEach((ms, k) => setTimeout(() => { if (p.shop !== mine || mine.page !== fresh && mine.page !== first) return; mine.page = k % 2 ? fresh : first; if (o.anew) { const w = mine.w, l = mine.page; p.shop = null; show(p, l); p.shop.w0 = w; mine.gone = true; Object.assign(mine, { w: p.shop.w }); p.shop = mine; } redraw(p); }, ms)); return; }
        if (o.flip) { mine.page = old; const again = () => { if (p.shop === mine) redraw(p); }; o.flip > 1 ? setTimeout(again, o.flip) : again(); } } }; o.show ? setTimeout(go, o.show) : go(); };
      s[23] = { name: "lime_dye", label: "+1", lore: ["one more"], act: to(n => n + 1) }; s[24] = { name: "lime_dye", count: 10, label: "+10", act: to(n => n + 10) }; s[25] = { name: "lime_dye", count: 64, label: "Set to 64", act: to(() => 64) };
      s[39] = { name: "barrier", label: "Cancel", act: p => show(p, list(cat, page)) }; s[40] = { name: "chest", label: "Buy more stacks", act: () => log.danger.push("more") }; s[41] = { name: "emerald_block", label: "Purchase", act: p => { log.confirms = [...(log.confirms || []), st.n]; pay(p, item, st.n); show(p, list(cat, page)); } };
      return { title: `How many? ${title(item)}`, slots: s }; }; return made();
  }
  SCREENS.setter = setter;

  // ---- The window
  function show(p, page, sameWindow = false) { const w = p.shop && sameWindow ? p.shop.w : windows.createWindow(ids = ids % 100 + 60, "minecraft:generic_9x6", "shop"); if (!p.shop || !sameWindow) p.c.write("open_window", { windowId: w.id, inventoryType: windows.windows["minecraft:generic_9x6"].type, windowTitle: { type: "string", value: page.title } }); p.shop = { w, page }; p.pageAt = Date.now(); log.opened++; redraw(p); if (o.blank) setTimeout(() => redraw(p), o.blank + 20); }
  function redraw(p) { if (!p.shop) return; const { w, page } = p.shop; p.c.write("window_items", { windowId: w.id, stateId: 1, items: [...page.slots.map(e => Item.toNotch(icon({ ...e, lore: o.blank && Date.now() - p.pageAt < o.blank ? [] : typeof e.lore === "function" ? e.lore(p) : e.lore }))), ...p.slots.slice(9, 45).map(i => Item.toNotch(i))], carriedItem: Item.toNotch(null) }); }
  function close(p) { if (!p.shop) return; p.c.write("close_window", { windowId: p.shop.w.id }); p.shop = null; }
  const was = world.hooks || {};
  world.hooks = { ...was, open: (...a) => was.open?.(...a) || false, dug: (...a) => was.dug?.(...a), close(p) { if (p.shop) { p.shop = null; return; } was.close?.(p); },
    async click(p, q) {
      if (o.far) await wait(o.far);
      if (!p.shop || q.windowId !== p.shop.w.id) { if (was.click) return was.click(p, q); return own(p, q); } if (q.slot < 0) return redraw(p); if (o.late) await wait(o.late); if (!p.shop) return;
      if (o.stand && ++log.seen === o.stand.at) world.stalled = Date.now() + o.stand.ms; for (const w = p.shop.w; world.stalled > Date.now();) { await wait(world.stalled - Date.now() + 5); if (p.shop?.w !== w) return; }   // stands still from the click number "at" on
      const e = p.shop.page.slots[q.slot]; log.clicks.push([p.name, e?.label || e?.name, q.mouseButton, q.mode]); redraw(p); e?.act?.(p, q);
    } };
  // The bot's own inventory, when no benches look after it.
  function own(p, q) { const w = p.own ||= windows.createWindow(0, "minecraft:inventory", "Inventory"); if (q.windowId !== 0) return; for (let i = 0; i < 46; i++) w.updateSlot(i, p.slots[i] ? new Item(p.slots[i].type, p.slots[i].count) : null); if (q.mode !== 5) w.acceptClick({ slot: q.slot, mouseButton: q.mouseButton, mode: q.mode, windowId: 0, item: w.slots[q.slot] }); for (let i = 0; i < 46; i++) p.slots[i] = w.slots[i] || null; p.c.write("window_items", { windowId: 0, stateId: 1, items: p.slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(w.selectedItem) }); }

  // ---- Commands. A command can overtake the change of hand sent just ahead of it, as on real servers.
  const handOf = p => { const h = p.hands ||= [{ q: 0, at: 0 }]; if (h[h.length - 1].q !== p.held) h.push({ q: p.held, at: Date.now() }); return h; };
  const watch = setInterval(() => { for (const p of world.players.values()) handOf(p); }, 20); watch.unref?.();
  const before = world.before; let stallNext = 0; const run = (name, m) => {
    const p = world.players.get(name), cmd = m.toLowerCase(); if (before?.(name, m)) return true;
    if (cmd === "/shop") { log.asked = [...(log.asked || []), Date.now()]; if (o.cool && Date.now() - (p.shopAt || 0) < o.cool.ms) { world.tell(name, `§c▲ Slow down. /shop again in ${o.cool.ask} s.`); return true; } p.shopAt = Date.now(); if (o.style === "none") { world.tell(name, "Unknown or incomplete command, see below for error"); return true; } if (o.style === "place") { world.teleport(name, new Vec3(-60.5, 65, -60.5)); return true; } if (o.style === "broken") { show(p, { title: "Menu", slots: blank() }); return true; } show(p, main()); return true; }
    if (/^\/(balance|bal|money)$/.test(cmd)) { if (!o.balance || (o.balance !== true && o.balance !== cmd)) world.tell(name, "Unknown or incomplete command, see below for error"); else world.tell(name, `§7Balance: §a${told(purse(name))}`); return true; }
    if (cmd === "/sell hand") { if (!o.sellHand) { world.tell(name, "Unknown or incomplete command, see below for error"); return true; } const h = handOf(p), now = h[h.length - 1], q = Date.now() - now.at < 200 && h.length > 1 ? h[h.length - 2].q : now.q, it = p.slots[36 + q]; if (!it) world.tell(name, "You must hold an item to sell it"); else if (!price(it.name, "sell")) { log.refused = [...(log.refused || []), it.name]; world.tell(name, "§cThat item can't be sold."); } else { const each = price(it.name, "sell"), n = it.count; p.slots[36 + q] = null; world.give(name, it.name, 0); money.set(name, purse(name) + each * n); log.earned += each * n; log.sold[it.name] = (log.sold[it.name] || 0) + n; say(p, `§aYou sold ${n} ${title(it.name)} for ${cash(each * n)}`); } return true; }
    const wm = /^\/worth (\w+)$/.exec(cmd); if (wm) { const v = price(wm[1], "sell"); world.tell(name, !o.worth ? "Unknown or incomplete command, see below for error" : v ? `§7Stack of ${wm[1]} worth §c${cash(v * 64)}§7 (64 item(s) at §c${cash(v)}§7 each)` : "§cThat item cannot be sold"); return true; }
    return false;
  };
  // A server that stands still when the sale comes: the sale runs afterwards, with the hand it knows by then.
  world.before = (name, m) => {
    if (stallNext && m.toLowerCase() === "/sell hand") { world.stalled = Date.now() + stallNext; stallNext = 0; setTimeout(() => { if (world.players.has(name)) run(name, m); }, world.stalled - Date.now() + 100); return true; }
    return run(name, m);
  };
  return Object.assign(log, { stallAtSale: ms => { stallNext = ms; }, stalled: () => world.stalled > Date.now(), options: o, purse, setMoney: (n, v) => money.set(n, v), close: () => clearInterval(watch) });
}
module.exports = { addShop, GOODS };
