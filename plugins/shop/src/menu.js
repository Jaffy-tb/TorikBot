// The open menu of one bot: opens it, clicks, and waits for what the server makes of a click. The bot
// never guesses what a click did: each one goes out so that the server answers with the whole window.
const lib = require("./core-lib");
const { read, readItem, leads } = require("./read");
const { NO_SUCH } = require("./money");
const { tidy, plain: component } = require("./text");
const wait = ms => new Promise(r => setTimeout(r, ms));
const T = { open: 7000, answer: 10000, quiet: 250, grace: 900, click: 450, restless: 1100, again: 2000, most: 10000, tries: 3, patience: 90000, round: 15000, calm: 4000 };   // calm: how long a page may take to look as it should before a click; restless: how long a page has to keep still before a click where pages are drawn anew late; again: the least between two shop commands of one bot; most: the longest wait a server may ask for; patience: how long a click may stay unanswered before the bot gives up
const err = (message, code) => Object.assign(new Error(message), { code });
const same = (a, b) => a.item === b.item && a.label.replace(/[\d.,]+/g, "#") === b.label.replace(/[\d.,]+/g, "#");
const plainItem = i => { try { return lib("clicks").plain(i); } catch { return !!i && !i.customName; } };

// When each bot last sent the shop's command, and whether that has opened a menu before.
const sent = new WeakMap(), worked = new WeakSet();
const turn = bot => Math.max(0, (sent.get(bot) || 0) + T.again - Date.now()), stamp = bot => { sent.set(bot, Date.now()); };

function createMenu(bot, { ears, check = () => {}, log = () => {} }) {
  let owed = false, cancelled = false, last = 0, health = bot.health ?? 20, writes = 0, opens = 0, stopped = false, shown = null, asked = 0, prior = 0;   // asked: when it last sent something that may open a window, prior: the windows opened until then
  let see = null; const saw = () => { if (see && bot.currentWindow) see(page()); };   // see: gets every state of the page, also one that is there for a moment only
  // Drawn or opened anew a while after the click had been answered: this shop does that, and may again. A click that is on its
  // way meanwhile reaches a window that is gone, and does nothing. So from then on the page has to keep still for longer.
  let restless = false, first = 0, asking = 0; const late = () => { if (!asked || first < asked) first = Date.now(); else if (bot.currentWindow && !asking && Date.now() - first > 100) restless = true; }, still = () => restless ? T.restless : T.click;
  const onItems = () => { last = Date.now(); writes++; late(); saw(); }, onSlot = () => { last = Date.now(); saw(); }, onOpen = () => { last = Date.now(); opens++; late(); if (!stopped) shown = bot.currentWindow; };
  bot._client.on("window_items", onItems); bot._client.on("set_slot", onSlot); bot.on("windowOpen", onOpen); bot.on("windowClose", onSlot);
  const live = () => { try { check(); } catch (e) { stopped = cancelled = true; throw e; } if (!bot.entity) throw err("not in the game", "gone"); if ((bot.health ?? 20) < health - 3) throw err("the bot is being hurt", "hurt"); if (bot.torikHold) throw err(bot.torikParked ? "the bot has only just joined, or waits in the server's waiting world" : "Combat & safety has the bot", "hurt"); health = Math.max(health, bot.health ?? 20); };
  const settled = async (ms = T.quiet) => { const end = Date.now() + 3000; while (Date.now() - last < ms && Date.now() < end) { live(); await wait(30); } };
  const page = () => (shown = bot.currentWindow || null) ? read(bot.currentWindow, bot.registry) : null;
  // Once it was stopped, a window that came up since then belongs to whoever has the bot now.
  const ours = () => !stopped || bot.currentWindow === shown;
  // What it carries, from whichever window shows it right now. all: also stacks that aren't the plain item.
  function carried(name, all = false) {
    const w = bot.currentWindow, l = w ? w.slots.slice(w.inventoryStart, w.inventoryEnd) : bot.inventory.slots.slice(9, 46); let n = 0; for (const i of l) if (i?.name === name && (all || plainItem(i))) n += i.count; return n;
  }
  const room = name => { const w = bot.currentWindow, l = w ? w.slots.slice(w.inventoryStart, w.inventoryEnd) : bot.inventory.slots.slice(9, 45), max = bot.registry.itemsByName[name]?.stackSize || 64; let n = 0; for (const i of l) n += !i ? max : i.name === name && plainItem(i) ? Math.max(0, max - i.count) : 0; return n; };
  const free = () => { const w = bot.currentWindow, l = w ? w.slots.slice(w.inventoryStart, w.inventoryEnd) : bot.inventory.slots.slice(9, 45); return l.filter(i => !i).length; };
  async function sync() { const w = bot.currentWindow || bot.inventory; if (!bot._syncWindow || !bot.supportFeature?.("stateIdUsed")) return; const n = writes; asking++; try { await Promise.race([bot._syncWindow(w).catch(() => {}), wait(4000)]); } finally { asking--; } return writes > n; }
  // Resolves once the server has done everything this bot sent before, however long that takes. No click goes out before that:
  // a server that stands still would do both, and the bot would have seen only one of them.
  async function done() {
    const ask = lib("hands").commandDone; if (!ask) { await sync(); await sync(); owed = false; return; }
    for (const end = Date.now() + T.patience; ;) {
      let ok = null; ask(bot).then(v => { ok = !!v; }, () => { ok = false; }); while (ok === null) { live(); await wait(20); } if (ok) { owed = false; return; }
      if (Date.now() > end) throw err("the server hasn't answered the last click", "later"); log("debug", "still waiting for the server to answer the last click");
    }
  }
  async function close() {
    // Stopped right after a click: the page that click opens is still on its way, and is the shop's too.
    if (stopped && opens === prior) { while (Date.now() - asked < 1500 && opens === prior) await wait(30); if (opens > prior) shown = bot.currentWindow; }
    prior = -1; if (bot.currentWindow && ours()) { const w = bot.currentWindow; try { bot.closeWindow(w); } catch {} await wait(250); } }

  // The command, and the page it opens. place: it took the bot somewhere instead.
  async function open(command) {
    for (let k = 0; ; k++) {
      try { return await once(command); }
      catch (e) { if (e.code !== "later" || !(e.wait <= T.most) || k >= T.tries) throw e; log("debug", `${e.message}, trying again`); await pause(e.wait + 1000); }
    }
  }
  const pause = async ms => { for (const end = Date.now() + ms; Date.now() < end;) { live(); await wait(Math.min(100, Math.max(10, end - Date.now()))); } };
  async function once(command) {
    live(); await close(); await pause(turn(bot)); stamp(bot); const p0 = bot.entity.position.clone(), world = bot.game?.dimension, at = Date.now(), n = opens;
    prior = opens; asked = at; bot.chat(command); let end = at + T.open, slow = null;
    while (Date.now() < end) {
      live(); if (opens > n && bot.currentWindow) { await settled(); if (bot.currentWindow) { worked.add(bot); return page(); } }
      if (bot.entity.position.distanceTo(p0) > 40 || bot.game?.dimension !== world) throw err(`${command} took the bot somewhere instead of opening a menu`, "place");
      if (ears.since(at).some(t => NO_SUCH.test(t))) throw err(`the server has no ${command}, or this bot may not use it`, "no-shop");
      if (slow === null && (slow = ears.waits(at)) !== null) end = Math.min(end, Date.now() + 700); await wait(40);   // a menu may still come
    }
    const said = ears.since(at)[0]; throw Object.assign(err(`${command} opened no menu${said ? ` ("${said.slice(0, 100)}")` : ""}`, slow !== null || worked.has(bot) || /\bcombat\b/i.test(said || "") ? "later" : "no-shop"), { wait: slow });
  }
  // One click. Resolves { answered, opened, closed, changed, page, at } once the server has answered and
  // things are quiet again. until(): it may also be over earlier or take longer (goods that arrive late).
  async function click(e, how = { button: 0, mode: 0 }, { until = null, ms = T.answer, may = leads, on = () => true, sending = () => {} } = {}) {
    live(); if (owed) await done(); let w, why;
    // Some shops draw their page over and over after a click, for a moment with an old amount on it, or open it anew, and over a
    // slow connection that comes late. Nothing has been sent yet, so it waits until the page is as it should be, and stays so.
    // What the button says at this very moment counts, not what it said when the page was read. may: which ones are allowed; without
    // anything else said, only those that lead to another page.
    for (const end = Date.now() + T.calm; ;) {
      await wait(Math.max(0, still() - (Date.now() - last))); live(); w = bot.currentWindow; const it = w?.slots[e.slot]; why = null;
      if (Date.now() - last < still() && Date.now() < end) continue;
      if (!w) why = "the menu closed"; else if (!it || it.name !== e.item) why = `the menu changed: ${e.label || e.item} isn't there any more`; else if (!may({ ...readItem(it, e.slot, bot.registry) }, e)) why = `${e.label || e.item} isn't a button that only leads on`; else if (!on(page())) { const q = page(); why = `the menu changed: it shows ${q?.wanted ?? "another page"} now`; }
      if (!why) break; if (Date.now() > end) throw err(why, "changed"); await wait(100);
    }
    const before = page()?.full, n = writes, o = opens, at = Date.now(); prior = o; asked = at; owed = true; sending();
    if (bot.supportFeature?.("stateIdUsed")) bot._client.write("window_click", { windowId: w.id, stateId: -1, slot: e.slot, mouseButton: how.button, mode: how.mode, changedSlots: [], cursorItem: require("prismarine-item")(bot.registry).toNotch(null) });
    else bot.clickWindow(e.slot, how.button, how.mode).catch(() => {});
    const res = () => { const now = page(); return { answered: writes > n || opens > o || bot.currentWindow !== w, opened: opens > o && !!bot.currentWindow, closed: !bot.currentWindow, changed: opens > o || now?.full !== before, page: now, at }; };
    let r, met = false; for (const end = at + ms; Date.now() < end;) { await wait(40); live(); r = res(); if (until) { if (until(r)) { met = true; break; } } else if (r.answered && (r.changed || Date.now() - at > T.grace)) break; }
    // Another page, or just what was waited for: that is the answer. Anything else may still be on its way.
    if (until ? met : r?.opened || r?.changed) owed = false;
    // Some menus close and open again within a moment.
    if (r?.closed && !until) for (const end = Date.now() + 700; Date.now() < end && !bot.currentWindow;) { await wait(40); live(); } await settled(); return res();
  }
  // Only among what leads on, never something for sale.
  const find = (p, e) => { const l = [...p.links, p.next].filter(Boolean); return l.find(x => x.slot === e.slot && same(x, e)) || l.find(x => same(x, e)) || null; };
  // From the first page along a remembered way to another page.
  async function go(command, path) {
    let p = await open(command);
    for (const e of path) { const b = find(p, e); if (!b) throw err(`the menu changed: no ${e.label || e.item} any more`, "changed"); const r = await click(b); if (!r.page || !r.changed) throw err(`${e.label || e.item} doesn't lead on any more`, "changed"); p = r.page; }
    return p;
  }
  return { ours, open, click, go, page, close, carried, room, free, sync, done: () => done(), cancelled: () => cancelled, watch: fn => { see = fn; }, owes: () => { owed = true; }, live, find, bag: () => { const w = bot.currentWindow, l = w ? w.slots.slice(w.inventoryStart, w.inventoryEnd) : bot.inventory.slots.slice(9, 45), m = {}; for (const i of l) if (i) m[i.name] = (m[i.name] || 0) + i.count; return m; }, wait: pause, title: () => tidy(component(bot.currentWindow?.title)),
    end() { bot._client.removeListener("window_items", onItems); bot._client.removeListener("set_slot", onSlot); bot.removeListener("windowOpen", onOpen); bot.removeListener("windowClose", onSlot); } };
}
module.exports = { createMenu, T, err, turn, stamp };
