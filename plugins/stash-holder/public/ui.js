// Stashes page: search everything in all stashes and ask for it like on the Storage page, the stashes
// themselves with "Check stashes", and the settings. Connected stashes also show on the Storage page.
(function () {
  const AT = "/api/stash-holder", RECENT = "torik-stash-recent", DEST = "torik-stash-to";
  const ui = () => window.TorikUI, esc = t => ui().esc(t), num = n => Number(n || 0).toLocaleString(), n1 = (n, one, many = `${one}s`) => `${num(n)} ${Number(n) === 1 ? one : many}`;
  const lines = i => window.itemLines ? window.itemLines(i) : [];
  const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const recents = () => { const r = load(RECENT); return Array.isArray(r) ? r : []; };
  const ago = t => { if (!t) return "never"; const m = Math.max(0, Math.round((Date.now() - new Date(t)) / 60000)); return m < 1 ? "just now" : m < 60 ? `${n1(m, "minute")} ago` : m < 2880 ? `${n1(Math.round(m / 60), "hour")} ago` : `${n1(Math.round(m / 1440), "day")} ago`; };
  const KIND = { call: "Brought to the stash", check: "Check", fetch: "Getting items", back: "Putting things back" };
  const known = new Map();
  let root = null, dialogs = null, data = null, tab = "items", page = 1, pages = 1, seq = 0, timer = null, basket = { stashId: null, items: [] }, lastGrid = "", settingsDirty = false;
  const $ = (sel, from = root) => from.querySelector(sel), D = sel => dialogs.querySelector(sel);
  const stash = id => data?.stashes.find(s => s.id === Number(id)) || null;
  const call = async (path, method = "POST", body = {}) => { const d = await ui().api(`${AT}${path}`, method === "GET" ? undefined : { method, body: JSON.stringify(body) }); if (d?.stashes) { data = d; draw(); } return d; };
  const run = fn => async (...a) => { try { return await fn(...a); } catch (e) { ui().toast(e.message); } };

  const slot = i => `<button type="button" class="inventory-slot ${i.enchanted ? "enchanted-slot" : ""}" data-item="${esc(i.fingerprint)}" title="${esc([i.display_name, ...lines(i), ...(i.lore || []), ...i.stashes.map(s => `${num(s.loose + s.boxed)} in ${s.name}${s.boxed ? ` (${num(s.boxed)} in shulker boxes)` : ""}`)].join("\n"))}"><span class="slot-art"><span class="icon-fallback" aria-hidden="true">?</span><img loading="lazy" decoding="async" src="${esc(i.icon)}" alt="" onload="this.classList.add('loaded')" onerror="this.hidden=true"><span class="slot-count">${num(i.total)}</span></span><span class="slot-name">${esc(i.display_name)}</span><small>${esc(lines(i)[0] || (i.stashes.length === 1 ? i.stashes[0].name : `in ${i.stashes.length} stashes`))}</small></button>`;

  // ---- The page
  const MAIN = `<style>
      #stash-holder .sh-cards{display:grid;gap:10px;margin-top:14px}#stash-holder .sh-signs{margin:6px 0 0;padding-left:18px}
      #stash-holder .page-tabs a{cursor:pointer}#stash-holder .sh-head{display:flex;gap:8px;flex-wrap:wrap}
      .sh-dialog{max-height:92vh;overflow:auto}.sh-dialog form{display:grid;gap:10px}.sh-dialog label:not(.inline){display:grid;gap:6px;font-size:13px}.sh-dialog label.inline{display:flex;gap:8px;align-items:flex-start;font-size:13px}.sh-dialog label.inline input{flex:none;margin-top:2px}.sh-dialog p{margin:0}.sh-dialog input,.sh-dialog select{color-scheme:dark}
      .sh-wide{width:min(760px,94vw)}.sh-visit{border-top:1px solid var(--border);padding:9px 0}.sh-visit p{margin:3px 0}
    </style>
    <div class="section-head"><div><p class="eyebrow">STASH HOLDER</p><h2>Stashes</h2></div><div class="sh-head"><button class="action" type="button" data-act="check-all">Check stashes</button><button class="button" type="button" data-act="new">New stash</button></div></div>
    <div class="rq-live" data-live hidden></div>
    <nav class="page-tabs" aria-label="Stash pages"><a data-tab="items" role="button" tabindex="0">Items</a><a data-tab="stashes" role="button" tabindex="0">Stashes</a><a data-tab="settings" role="button" tabindex="0">Settings</a></nav>
    <div data-pane="items">
      <input class="big-search" type="search" data-search placeholder="Search your stashes: name, enchantment or ID" aria-label="Search your stashes" autocomplete="off" spellcheck="false">
      <div class="rq-again" data-recent hidden></div><div class="rq-live" data-basket hidden></div>
      <div class="inventory-toolbar"><select data-from aria-label="Which stash"></select><span class="muted" data-count></span></div>
      <div class="inventory-grid" data-grid></div>
      <div class="inventory-toolbar" data-pager hidden><button class="action" type="button" data-act="prev">Previous</button><span data-page-no></span><button class="action" type="button" data-act="next">Next</button></div>
    </div>
    <div data-pane="stashes" hidden><div class="sh-cards" data-cards></div></div>
    <div data-pane="settings" hidden><form class="bot-form" data-settings>
      <label style="grid-column:1/-1">Your player names. Only these can call a stash's bot, and only they get items from it<input name="owners" maxlength="400" placeholder="YourName"></label>
      <label>Looks for chests up to (blocks)<input name="radius" type="number" min="4" max="64"></label>
      <label>Waits for you up to (minutes)<input name="waitMinutes" type="number" min="1" max="60"></label>
      <label class="inline" style="grid-column:1/-1"><input name="leaveOnStranger" type="checkbox"> Log off at once when a player comes near who isn't you, a trusted player or one of your bots</label>
      <details style="grid-column:1/-1"><summary class="muted">Commands of your server</summary><div class="bot-form" style="margin:10px 0 0">
        <label>Accept a teleport request<input name="acceptCommand" maxlength="100"></label>
        <label>Ask to teleport to somebody<input name="askCommand" maxlength="100"></label>
        <label>Set a home<input name="setHomeCommand" maxlength="100"></label>
        <label style="grid-column:1/-1">What the server says when somebody asks to teleport, one per line<textarea name="requestMessages" rows="4"></textarea></label></div></details>
      <div style="grid-column:1/-1"><button class="button" type="submit">Save settings</button></div></form></div>`;
  const DIALOGS = `
    <dialog class="sh-dialog" data-d="ask"><form data-form="ask">
      <div class="rq-head"><span class="slot-art" data-art><span class="icon-fallback" aria-hidden="true">?</span><img alt=""></span><div><h2></h2><div class="muted" data-info></div></div></div>
      <label data-row="stash">From<select name="stash"></select></label>
      <label data-row="amount">How many<span class="rq-amount"><input name="quantity" type="number" min="1" inputmode="numeric" required><select name="unit" aria-label="Count in"><option value="items">Items</option><option value="stacks">Stacks</option></select></span></label>
      <div class="rq-presets" data-presets></div><p class="muted" data-total aria-live="polite"></p><p class="muted" data-with></p>
      <label>Deliver to<select name="to"></select></label><p class="muted" data-how></p><p class="warn" data-warn hidden></p>
      <div class="rq-actions"><button class="action" type="button" data-act="close">Cancel</button><button class="action" type="button" data-act="more">Add another item</button><button class="button" type="submit">Get it</button></div></form></dialog>
    <dialog class="sh-dialog" data-d="edit"><form data-form="edit"><h2 style="margin:0"></h2><p class="muted" data-intro></p>
      <label data-row="owner">Your player name in the game<input name="owner" maxlength="32"></label>
      <label>Name of the stash<input name="name" maxlength="40" required placeholder="Hideout"></label>
      <label>Bot that waits there<select name="botId" required></select></label>
      <label class="inline"><input name="connected" type="checkbox"><span>Connect it to the storage network: its items also show on the Storage page, and can be sent to your storage</span></label>
      <label>Command that brings the bot back to the stash, like /home (empty: it never leaves the stash)<input name="returnCommand" maxlength="100"></label>
      <label class="inline" data-row="setHome"><input name="setHome" type="checkbox"><span>Set that home in the stash when the bot gets there. A home it had under the same name is replaced</span></label>
      <label data-row="output">Output chest in the stash<select name="output"></select></label>
      <div class="rq-actions"><button class="action danger" type="button" data-act="delete" style="margin-right:auto">Delete stash</button><button class="action" type="button" data-act="close">Cancel</button><button class="button" type="submit">Save</button></div></form></dialog>
    <dialog class="sh-dialog sh-wide" data-d="details"><button class="action dialog-close" type="button" data-act="close">Close</button><h2 style="margin-top:0"></h2><div data-body></div></dialog>`;

  function mount(section) {
    root = section; root.innerHTML = MAIN; mountDialogs();
    root.addEventListener("click", run(click)); root.addEventListener("keydown", e => { const a = e.target.closest?.("[data-tab]"); if (a && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); show(a.dataset.tab); } });
    let wait = null; $("[data-search]").addEventListener("input", () => { clearTimeout(wait); page = 1; wait = setTimeout(run(search), 200); });
    // preventDefault: without it the same Enter also submits the window it just opened.
    $("[data-search]").addEventListener("keydown", e => { if (e.key !== "Enter") return; e.preventDefault(); $("[data-grid] .inventory-slot")?.click(); });
    $("[data-from]").addEventListener("change", () => { page = 1; run(search)(); });
    $("[data-settings]").addEventListener("input", () => { settingsDirty = true; });
    $("[data-settings]").addEventListener("submit", run(async e => {
      e.preventDefault(); const f = e.target; settingsDirty = false;
      try { await call("/settings", "PUT", { owners: f.owners.value, radius: f.radius.value, waitMinutes: f.waitMinutes.value, leaveOnStranger: f.leaveOnStranger.checked, acceptCommand: f.acceptCommand.value, askCommand: f.askCommand.value, setHomeCommand: f.setHomeCommand.value, requestMessages: f.requestMessages.value }); } catch (err) { settingsDirty = true; throw err; }
      ui().toast("Settings saved");
    }));
  }
  function mountDialogs() {
    if (dialogs) return; dialogs = document.createElement("div"); dialogs.innerHTML = DIALOGS; document.body.append(dialogs);
    if (!root) { const s = document.createElement("style"); s.textContent = /<style>([\s\S]*)<\/style>/.exec(MAIN)[1]; dialogs.append(s); }
    dialogs.addEventListener("click", run(click)); for (const d of dialogs.querySelectorAll("dialog")) d.addEventListener("click", e => { if (e.target === d) d.close(); });
    D("[data-form=ask]").addEventListener("input", e => { if (e.target.name === "stash") pickStash(); else describe(e.target.name === "unit"); });
    D("[data-form=ask]").addEventListener("submit", e => { e.preventDefault(); once(e.target, send); });
    D("[data-form=edit]").addEventListener("submit", e => { e.preventDefault(); once(e.target, saveStash); });
  }
  const once = async (form, fn) => { const b = form.querySelector("button[type=submit]"); if (b.disabled) return; b.disabled = true; try { await run(fn)(); } finally { b.disabled = false; } };
  function show(t) { tab = t; for (const a of root.querySelectorAll("[data-tab]")) { a.classList.toggle("active", a.dataset.tab === t); a.setAttribute("aria-current", a.dataset.tab === t ? "page" : "false"); } for (const p of root.querySelectorAll("[data-pane]")) p.hidden = p.dataset.pane !== t; if (t === "items") run(search)(); }

  async function search() {
    const mine = ++seq, q = $("[data-search]").value.trim(), from = $("[data-from]").value;
    const r = await ui().api(`${AT}/items?q=${encodeURIComponent(q)}&page=${page}${from ? `&stash=${from}` : ""}`); if (mine !== seq) return;
    for (const i of r.items) known.set(i.fingerprint, i); page = r.page; pages = r.pages;
    $("[data-count]").textContent = n1(r.total, "kind of item", "kinds of items"); $("[data-pager]").hidden = pages < 2; $("[data-page-no]").textContent = `Page ${page} / ${pages}`;
    const html = r.items.map(slot).join("") || `<p class="muted" style="grid-column:1/-1">${!data?.stashes.length ? 'No stash yet. Press "New stash", stand in your stash and bring a bot there.' : q ? `Nothing in your stashes matches "${esc(q)}".` : "Nothing listed yet."}</p>`;
    if (html !== lastGrid) { $("[data-grid]").innerHTML = html; lastGrid = html; }
  }

  // ---- What is going on now, on every tab
  function tripRow(s) {
    const t = s.trip, r = data.requests.find(x => x.id === t.requestId), all = r?.items.reduce((n, i) => n + i.quantity, 0) || 0, given = r?.items.reduce((n, i) => n + i.given, 0) || 0, got = r?.items.reduce((n, i) => n + i.got, 0) || 0;
    const words = { login: "Logging on", waiting: "Waiting for you", arrived: "Looking around", reading: "Reading the chests", travel: "On its way", taking: "Taking items", handover: "Handing over", back: "Putting things back", leaving: "Logging off" }[t.phase] || t.phase;
    const what = r ? r.items.map(i => `${num(i.quantity)} ${i.name}`).slice(0, 3).join(", ") : KIND[t.kind];
    const bar = t.phase === "reading" ? `<progress max="${t.total || 1}" value="${t.read}"></progress>` : r ? `<progress max="${all * 2 || 1}" value="${got + given}"></progress>` : "";
    const buttons = t.phase === "waiting" ? `<button type="button" class="action" data-act="ask-owner" data-id="${s.id}">Ask to teleport to me</button><button type="button" class="action" data-act="here" data-id="${s.id}">It stands in the stash</button>` : t.needsYou === "come" ? `<button type="button" class="action" data-copy="/tpa ${esc(botName(s))}">Copy command</button>` : "";
    return `<div class="rq-delivery" style="flex-wrap:wrap"><span><b>${esc(s.name)}: ${esc(what)}</b><small class="${t.needsYou ? "warn" : "muted"}">${esc(words)}${t.detail ? `. ${esc(t.detail)}` : ""}</small>${t.note ? `<small class="muted">${esc(t.note)}</small>` : ""}</span>${bar}${buttons}<button type="button" class="action" data-act="stop" data-id="${s.id}">Stop</button></div>`;
  }
  const botName = s => data.bots.find(b => b.id === s.botId)?.username || s.bot || "the bot";
  let liveHtml = "", cardHtml = "", fromHtml = "", recentHtml = null, basketHtml = null;
  const put = (sel, html, was) => { if (html !== was) { const el = $(sel); el.innerHTML = html; el.hidden = !html; } return html; };
  function draw() {
    if (!root || !data) return;
    const trips = data.stashes.filter(s => s.trip), w = data.sweep, sweeping = w && !w.finished, waiting = data.requests.filter(r => r.status === "waiting");
    const done = w?.list.filter(x => !["waiting", "running"].includes(x.status)).length, results = { waiting: "waiting", running: "being checked", fine: "nothing touched", changed: "something changed", failed: "couldn't be checked", stopped: "stopped" };
    liveHtml = put("[data-live]", (sweeping ? `<div class="rq-delivery"><span><b>Checking your stashes</b><small class="muted">${w.list.map(x => `${esc(x.name)}: ${results[x.status]}`).join(" · ")}</small></span><progress max="${w.list.length}" value="${done}"></progress><button type="button" class="action" data-act="stop-all">Stop</button></div>` : "") + trips.map(tripRow).join("")
      + waiting.map(r => `<div class="rq-delivery"><span><b>${esc(r.items.map(i => `${num(i.quantity)} ${i.name}`).join(", "))}</b> from ${esc(r.stash)}<small class="muted">Waiting its turn</small></span><button type="button" class="action" data-act="stop-request" data-id="${r.id}">Cancel</button></div>`).join("")
      + data.requests.filter(r => ["failed", "part"].includes(r.status) && Date.now() - new Date(r.at) < 3600000).slice(0, 2).map(r => `<div class="rq-delivery"><span><b>${esc(r.items.map(i => `${num(i.given)} of ${num(i.quantity)} ${i.name}`).join(", "))}</b> from ${esc(r.stash)}<small class="warn">${esc(r.message)}</small></span></div>`).join(""), liveHtml);
    $("[data-act=check-all]").disabled = sweeping || !data.stashes.some(s => s.placed);
    const f = `<option value="">All stashes</option>${data.stashes.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}`; if (f !== fromHtml) { const v = $("[data-from]").value; $("[data-from]").innerHTML = fromHtml = f; $("[data-from]").value = stash(v) ? v : ""; }
    cardHtml = put("[data-cards]", data.stashes.map(card).join("") || '<p class="muted">No stash yet. Press "New stash": you pick a bot, stand in the stash and teleport it to you. It lists the chests and logs off right there.</p>', cardHtml);
    const again = recents().filter(r => stash(r.stashId)); recentHtml = put("[data-recent]", again.length ? '<span class="muted">Ask again</span>' + again.map((r, n) => `<button type="button" class="action" data-again="${n}">${r.icon ? `<img src="${esc(r.icon)}" alt="" onerror="this.hidden=true">` : ""}${esc(r.name)} <small>×${num(r.quantity)}</small></button>`).join("") : "", recentHtml);
    if (basket.items.length && !stash(basket.stashId)) basket = { stashId: null, items: [] };
    basketHtml = put("[data-basket]", basket.items.length ? `<div class="rq-delivery"><span><b>${esc(basket.items.map(i => `${num(i.quantity)} ${i.name}`).join(", "))}</b> from ${esc(stash(basket.stashId).name)}<small class="muted">Pick more items, or get these</small></span><button type="button" class="button" data-act="basket">Get these</button><button type="button" class="action" data-act="basket-clear">Clear</button></div>` : "", basketHtml);
    if (!settingsDirty) { const form = $("[data-settings]"), s = data.settings; for (const k of ["radius", "waitMinutes", "acceptCommand", "askCommand", "setHomeCommand"]) form[k].value = s[k]; form.owners.value = s.owners.join(", "); form.leaveOnStranger.checked = s.leaveOnStranger; form.requestMessages.value = s.requestMessages.join("\n"); }
  }
  function card(s) {
    const pill = s.trip ? ["pending", "In the game"] : !s.placed ? ["offline", "Not set up yet"] : s.away ? ["offline", "Bot isn't there"] : s.signs.length ? ["pending", "Something changed"] : ["online", "Bot waits, logged off"], off = s.trip ? "disabled" : "";
    const facts = [s.bot || "no bot", s.placed ? `${n1(s.chests, "chest")}${s.unread ? ` (${num(s.unread)} not read)` : ""}` : null, s.placed ? n1(s.items, "item") : null, s.connected ? "connected to storage" : "separate", `checked ${ago(s.checkedAt)}`].filter(Boolean);
    return `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(s.name)}</b> <span class="pill ${pill[0]}">${pill[1]}</span></div><p class="muted">${facts.map(esc).join(" · ")}</p>
      ${s.last && !s.trip && !(s.signs.length && s.last.signs?.length) ? `<p class="${s.last.ok ? "muted" : "warn"}">${esc(KIND[s.last.kind])}, ${ago(s.last.at)}: ${esc(s.last.message)}</p>` : ""}
      ${s.signs.length ? `<p class="warn" style="margin-bottom:0">It may have been found:</p><ul class="sh-signs warn">${s.signs.map(x => `<li>${esc(x.text)} <small class="muted">${ago(x.at)}</small></li>`).join("")}</ul>` : ""}
      ${s.carrying && !s.trip ? `<p class="warn">The bot still carries ${n1(s.carrying, "item")} from this stash.</p>` : ""}</div>
      <div class="bot-actions">${s.signs.length ? `<button class="action" type="button" data-act="ok" data-id="${s.id}">I've seen it</button>` : ""}${s.carrying ? `<button class="action" type="button" data-act="back" data-id="${s.id}" ${off}>Put it back</button>` : ""}${s.placed && !s.away ? `<button class="button secondary" type="button" data-act="check" data-id="${s.id}" ${off}>Check now</button>` : ""}<button class="${s.placed && !s.away ? "action" : "button"}" type="button" data-act="call" data-id="${s.id}" ${off}>Bring the bot here</button><button class="action" type="button" data-act="details" data-id="${s.id}">Chests and changes</button><button class="action" type="button" data-act="edit" data-id="${s.id}">Edit</button></div></div>`;
  }

  // ---- Asking for an item
  let item = null, want = null;
  const askForm = () => D("[data-form=ask]"), there = () => item && item.stashes.find(s => s.id === Number(askForm().stash.value)), left = () => { const t = there(); return t ? t.loose + t.boxed : 0; };
  const stackOf = () => Number(item?.stack_size) || 1, amount = () => Math.floor(Number(askForm().quantity.value || 0) * (askForm().unit.value === "stacks" ? stackOf() : 1));
  async function openAsk(i, quantity, stashId) {
    if (!data) data = await ui().api(AT); mountDialogs();
    const f = askForm(); item = i; want = quantity || null; const list = i ? i.stashes : [{ id: basket.stashId, name: stash(basket.stashId).name }];
    D("[data-d=ask] h2").textContent = i ? i.display_name : "Get these items"; D("[data-d=ask] h2").classList.toggle("enchanted-text", !!i?.enchanted); D("[data-art]").hidden = !i;
    const img = D("[data-art] img"); img.hidden = false; img.classList.remove("loaded"); img.onload = () => img.classList.add("loaded"); img.onerror = () => { img.hidden = true; }; img.src = i?.icon || "";
    D("[data-info]").innerHTML = i ? [...lines(i), ...(i.lore || [])].map(l => `<div>${esc(l)}</div>`).join("") : "";
    f.stash.innerHTML = list.map(s => `<option value="${s.id}">${esc(s.name)}${i ? `: ${num(s.loose + s.boxed)}` : ""}</option>`).join("");
    const first = stashId || basket.stashId; if (first && list.some(s => s.id === first)) f.stash.value = String(first);
    for (const k of ["stash", "amount"]) D(`[data-row=${k}]`).hidden = !i; f.quantity.required = !!i; D("[data-act=more]").hidden = !i;
    pickStash(); if (!D("[data-d=ask]").open) D("[data-d=ask]").showModal(); if (i) { f.quantity.focus(); f.quantity.select(); }
  }
  function pickStash() {
    const f = askForm(), n = left(), st = stackOf(), s = stash(f.stash.value);
    if (item) {
      f.unit.options[1].disabled = !(st > 1) || n < st; f.unit.value = "items"; f.quantity.value = Math.min(n, want || st);
      const seen = new Set(), list = [[1, "1"], [16, "16"], ...(st > 1 ? [[st, "1 stack"], [st * 2, "2 stacks"], [st * 5, "5 stacks"], [st * 27, "Shulker box (27 stacks)"]] : [])].filter(([k]) => k < n && !seen.has(k) && seen.add(k)).concat([[n, `All ${num(n)}`]]);
      D("[data-presets]").innerHTML = list.map(([k, l]) => `<button type="button" class="action" data-amount="${k}">${esc(l)}</button>`).join("");
    } else D("[data-presets]").innerHTML = "";
    const to = [["me", "Me: I teleport to the bot"], ["chest", s?.hasOutput ? "The output chest in the stash" : "An output chest (pick one under Edit)"], ["bring", "Me: the bot teleports to me"], ["storage", "My storage network"]];
    const no = { chest: !s?.hasOutput, bring: !s?.returnCommand, storage: !s?.connected || !s?.returnCommand };
    f.to.innerHTML = to.map(([v, l]) => `<option value="${v}" ${no[v] ? "disabled" : ""}>${esc(l)}</option>`).join(""); const last = load(DEST); f.to.value = last && !no[last] && to.some(x => x[0] === last) ? last : "me"; describe();
  }
  function describe(unit) {
    const f = askForm(), s = stash(f.stash.value), n = left(), st = stackOf(); if (unit) f.quantity.value = f.unit.value === "stacks" ? 1 : Math.min(n, st);
    const a = amount(), full = st > 1 ? Math.floor(a / st) : 0, rest = full ? a % st : 0, t = there(); f.quantity.max = Math.floor(n / (f.unit.value === "stacks" ? st : 1));
    D("[data-total]").textContent = item ? `${n1(a, "item")}${full ? ` (${n1(full, "stack")}${rest ? ` and ${rest}` : ""})` : ""} of ${num(n)} there${a > (t?.loose || 0) && t?.boxed ? ". Part of it is in shulker boxes: you get the whole box" : ""}` : "";
    for (const b of D("[data-presets]").children) b.setAttribute("aria-pressed", String(Number(b.dataset.amount) === a));
    const also = basket.items.length && basket.stashId === s?.id ? basket.items : []; D("[data-with]").textContent = also.length ? `${item ? "Together with " : ""}${also.map(i => `${num(i.quantity)} ${i.name}`).join(", ")}` : ""; D("[data-with]").hidden = !also.length;
    const name = s ? botName(s) : "the bot"; D("[data-how]").textContent = { me: `${name} logs on and takes the items out. Then teleport to it (/tpa ${name}); it gives them to you and logs off.`, chest: `${name} logs on, puts the items into the output chest and logs off. Nobody has to be there.`, bring: `${name} logs on, takes the items out and asks to teleport to you. Accept it. Afterwards it goes back with ${s?.returnCommand}.`, storage: `${name} logs on, takes the items to your storage chests and goes back with ${s?.returnCommand}.` }[f.to.value];
    const why = s?.away ? "The bot isn't at this stash any more. Bring it there first." : f.to.value === "bring" || f.to.value === "storage" ? "For a moment nobody holds the stash." : ""; D("[data-warn]").textContent = why; D("[data-warn]").hidden = !why;
  }
  const picked = () => { const a = amount(); if (!item) return []; if (!(a > 0)) throw new Error("Enter how many"); return [{ fingerprint: item.fingerprint, quantity: a, name: item.display_name, icon: item.icon }]; };
  const together = id => { const out = basket.stashId === id ? basket.items.map(i => ({ ...i })) : []; for (const p of picked()) { const o = out.find(x => x.fingerprint === p.fingerprint); if (o) o.quantity = p.quantity; else out.push(p); } return out; };
  async function send() {
    const f = askForm(), stashId = Number(f.stash.value), items = together(stashId);
    await call("/requests", "POST", { stashId, to: f.to.value, items: items.map(i => ({ fingerprint: i.fingerprint, quantity: i.quantity })) }); save(DEST, f.to.value);
    save(RECENT, [...items.map(i => ({ ...i, stashId })), ...recents().filter(r => !items.some(i => i.fingerprint === r.fingerprint))].slice(0, 8)); if (basket.stashId === stashId) basket = { stashId: null, items: [] };
    D("[data-d=ask]").close(); draw(); ui().toast(`${stash(stashId)?.bot || "The bot"} logs on to get it`);
  }

  // ---- A stash: new, edit, details
  let editing = null;
  async function openEdit(id) {
    data = await ui().api(AT); const s = id ? await ui().api(`${AT}/stashes/${id}`) : null, f = D("[data-form=edit]"); editing = id || null; f.reset();
    D("[data-d=edit] h2").textContent = s ? `Edit ${s.name}` : "New stash"; D("[data-intro]").textContent = s ? "" : "The bot logs on, you teleport it to you in the stash, it lists what is in the chests and logs off right there.";
    D("[data-intro]").hidden = !!s; D("[data-row=owner]").hidden = !!data.settings.owners.length; f.owner.required = !data.settings.owners.length;
    f.botId.innerHTML = data.bots.map(b => `<option value="${b.id}" ${b.refused && b.id !== s?.botId ? "disabled" : ""}>${esc(b.name)}${b.refused && b.id !== s?.botId ? ` (${esc(b.refused)})` : ""}</option>`).join("") || '<option value="">No bot yet: add one under Manage bots</option>';
    if (!s) { const free = data.bots.find(b => !b.refused); f.botId.value = free ? String(free.id) : ""; } else { f.botId.value = String(s.botId); f.name.value = s.name; f.connected.checked = s.connected; f.returnCommand.value = s.returnCommand; }
    D("[data-row=setHome]").hidden = !!s; D("[data-row=output]").hidden = !s; D("[data-act=delete]").hidden = !s;
    if (s) f.output.innerHTML = `<option value="">None</option>${s.list.map(c => `<option value="${c.id}" ${c.output ? "selected" : ""}>${esc(chestName(c))}</option>`).join("")}`;
    f.querySelector("button[type=submit]").textContent = s ? "Save" : "Log the bot on"; D("[data-d=edit]").showModal();
  }
  async function saveStash() {
    const f = D("[data-form=edit]"), body = { name: f.name.value, botId: Number(f.botId.value), connected: f.connected.checked, returnCommand: f.returnCommand.value };
    if (f.owner.value.trim()) await call("/settings", "PUT", { owners: f.owner.value });
    if (editing) await call(`/stashes/${editing}`, "PUT", { ...body, outputChestId: f.output.value ? Number(f.output.value) : null }); else { await call("/stashes", "POST", { ...body, setHome: f.setHome.checked }); show("stashes"); }
    D("[data-d=edit]").close(); ui().toast(editing ? "Saved" : "The bot logs on. Go to your stash and teleport it to you");
  }
  const kindOf = c => ({ trapped_chest: "Trapped chest", barrel: "Barrel" })[c.block] || (/shulker/.test(c.block || "") ? "Shulker box" : c.slots > 27 ? "Double chest" : "Chest");
  const chestName = c => `#${c.number} ${c.title && !/^(large )?(chest|barrel|trapped chest|shulker box)$/i.test(c.title) ? `${c.title} (${kindOf(c).toLowerCase()})` : kindOf(c)}, ${n1(c.away ?? 0, "block")} from the bot`;
  async function openDetails(id, places = null) {
    const s = await ui().api(`${AT}/stashes/${id}`), at = new Map((places?.chests || []).map(c => [c.id, `${c.x}, ${c.y}, ${c.z}`])); D("[data-d=details] h2").textContent = s.name;
    const few = list => list.slice(0, 12).map(x => `${num(x.count)} ${x.name}`).join(", ") + (list.length > 12 ? ` and ${n1(list.length - 12, "more kind")}` : "");
    const visit = v => `<div class="sh-visit"><b>${esc(KIND[v.kind])}</b> <span class="muted">${ago(v.at)}</span><p class="${v.ok && !v.signs?.length ? "muted" : "warn"}">${esc(v.message)}</p>${v.missing?.length ? `<p>Missing: ${esc(few(v.missing))}</p>` : ""}${v.added?.length ? `<p>Added: ${esc(few(v.added))}</p>` : ""}${v.blocks?.kinds?.length ? `<p>Around the chests: ${esc(v.blocks.kinds.map(k => `${num(k.count)} ${k.name} ${k.what}`).join(", "))}</p>` : ""}${v.players?.length ? `<p>Players near: ${esc(v.players.join(", "))}</p>` : ""}</div>`;
    D("[data-d=details] [data-body]").innerHTML = `<p class="muted">${esc(n1(s.chests, "chest"))}, ${num(s.used)} of ${num(s.slots)} slots used. ${at.size ? `The bot stands at ${esc(`${places.place.x}, ${places.place.y}, ${places.place.z}`)}.` : ""}</p>
      ${s.placed && !at.size ? `<button class="action" type="button" data-act="places" data-id="${s.id}">Show coordinates</button>` : ""}
      <h3>What changed</h3>${s.visits.map(visit).join("") || '<p class="muted">Not visited yet.</p>'}
      <h3>Chests</h3><div class="table-wrap"><table><thead><tr><th>Chest</th><th>Full</th><th>Read</th>${at.size ? "<th>Place</th>" : ""}</tr></thead><tbody>${s.list.map(c => `<tr><td>${esc(chestName(c))}${c.output ? ' <span class="pill online">Output</span>' : ""}${c.problem ? `<small class="item-meta warn">${esc(c.problem)}</small>` : ""}</td><td>${c.slots ? `${c.used} / ${c.slots}` : "?"}</td><td>${ago(c.readAt)}</td>${at.size ? `<td>${esc(at.get(c.id) || "")}</td>` : ""}</tr>`).join("") || '<tr><td class="muted">None yet</td></tr>'}</tbody></table></div>`;
    if (!D("[data-d=details]").open) D("[data-d=details]").showModal();
  }

  async function click(e) {
    const el = e.target.closest("[data-act],[data-item],[data-tab],[data-amount],[data-again],[data-copy]"); if (!el || el.disabled) return; const { act, id } = el.dataset;
    if (el.dataset.tab) return show(el.dataset.tab);
    if (el.dataset.item) { const i = known.get(el.dataset.item); return i && openAsk(i); }
    if (el.dataset.copy) return ui().copy(el.dataset.copy);
    if (el.dataset.amount) { want = null; askForm().unit.value = "items"; askForm().quantity.value = el.dataset.amount; return describe(); }
    if (el.dataset.again !== undefined) {
      const r = recents().filter(x => stash(x.stashId))[Number(el.dataset.again)]; if (!r) return; const found = await ui().api(`${AT}/items?size=250&q=${encodeURIComponent(r.name)}`), i = found.items.find(x => x.fingerprint === r.fingerprint);
      if (!i) throw new Error(`${r.name} is in none of your stashes any more`); known.set(i.fingerprint, i); return openAsk(i, r.quantity, r.stashId);
    }
    if (act === "close") return el.closest("dialog").close();
    if (act === "prev" || act === "next") { page = Math.min(pages, Math.max(1, page + (act === "next" ? 1 : -1))); return search(); }
    if (act === "new") return openEdit(); if (act === "edit") return openEdit(Number(id)); if (act === "details") return openDetails(id);
    if (act === "places") return openDetails(id, await ui().api(`${AT}/stashes/${id}/place`));
    if (act === "more") { const stashId = Number(askForm().stash.value); const items = together(stashId), other = basket.items.length && basket.stashId !== stashId; basket = { stashId, items }; D("[data-d=ask]").close(); draw(); return ui().toast(other ? "One trip goes to one stash: the list starts again with this one" : "Pick the next item"); }
    if (act === "basket") return openAsk(null); if (act === "basket-clear") { basket = { stashId: null, items: [] }; return draw(); }
    if (act === "delete") { const s = stash(editing); if (!confirm(`Delete ${s.name} with its list? The bot stays where it is and can be used for other things.`)) return; await call(`/stashes/${editing}`, "DELETE"); D("[data-d=edit]").close(); return ui().toast("Deleted"); }
    if (act === "check-all") { await call("/check-all"); return ui().toast("The bots log on one after the other, look into the chests and log off again"); }
    if (act === "stop-all") return call("/stop-all"); if (act === "stop-request") return call(`/requests/${id}/stop`);
    await call(`/stashes/${id}/${{ "ask-owner": "ask" }[act] || act}`); if (act === "call") ui().toast("The bot logs on. Go to your stash and teleport it to you");
  }

  // ---- Connected stashes on the Storage page
  let storeSeq = 0;
  async function storageSearch(q) {
    const mine = ++storeSeq, grid = document.getElementById("inventory-grid"); if (!grid) return; let box = document.getElementById("stash-in-storage");
    let r = null; try { r = window.TorikStorages?.shown ? null : await ui().api(`${AT}/items?connected=1&size=24&q=${encodeURIComponent(q || "")}`); } catch {} if (mine !== storeSeq) return;
    if (!r?.items.length) { if (box) box.hidden = true; return; }
    if (!box) { box = document.createElement("div"); box.id = "stash-in-storage"; grid.after(box); box.addEventListener("click", run(click)); }
    for (const i of r.items) known.set(i.fingerprint, i); box.hidden = false;
    const html = `<details ${q ? "open" : ""}><summary>In your connected stashes: ${n1(r.total, "kind of item", "kinds of items")}</summary><div class="inventory-grid">${r.items.map(slot).join("")}</div>${r.total > r.items.length ? '<a href="/stash-holder">See everything under Stashes</a>' : ""}</details>`;
    if (box._html !== html) box.innerHTML = box._html = html;
  }
  window.TorikStashes = { storageSearch };

  const reload = async () => { const before = data?.stashes.map(s => `${s.id}:${s.checkedAt}:${s.items}`).join(); data = await ui().api(AT); draw(); if (tab === "items" && before !== data.stashes.map(s => `${s.id}:${s.checkedAt}:${s.items}`).join()) await search(); };
  TorikUI.registerPage({
    id: "stash-holder", plugin: "stash-holder", title: "Stashes", label: "Stashes", scope: "global", top: true, icon: "chests",
    description: "Search the chests of all your stashes, get items out of them, and check whether somebody found one.",
    mount, async onShow(section) { show(tab); run(reload)(); clearInterval(timer); timer = setInterval(() => { if (section.hidden) return clearInterval(timer); reload().catch(() => {}); }, 2000); }
  });
})();
