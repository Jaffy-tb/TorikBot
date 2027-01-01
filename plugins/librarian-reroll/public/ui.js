// Librarian reroll page (Jobs): the halls with what was found and what is missing, the bots, and the
// settings all halls share.
(function () {
  const wide = 'style="grid-column:1/-1"', h3 = t => `<h3 ${wide.replace('"', '"margin:10px 0 0;')}>${t}</h3>`;
  const CROP = { potato: "Potatoes", carrot: "Carrots", wheat: "Wheat", beetroot: "Beetroots", pumpkin: "Pumpkins", melon: "Melons" };
  const FORM = `<form class="bot-form lr-form">
    ${h3("Books")}
    <label>Level<select name="level"><option value="top">Highest only</option><option value="near">Highest or one below</option><option value="any">Any level</option></select></label>
    <label>Price<select name="price"><option value="good">Good (cheaper half)</option><option value="any">Any price</option><option value="max">Up to a set price</option></select></label>
    <label class="lr-max">Highest price (emeralds)<input name="maxPrice" type="number" min="1" max="64"></label>
    <details ${wide} class="lr-books"><summary></summary>
      <p class="muted">Every book the server's librarians sell is wanted once. Untick the ones you don't need, or set another level for one.</p>
      <p><input type="search" class="lr-find" placeholder="Find a book" aria-label="Find a book"> <button class="action" type="button" data-act="all">Tick all</button> <button class="action" type="button" data-act="none">Untick all</button></p>
      <div class="lr-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr));gap:4px 16px;max-height:340px;overflow:auto"></div></details>
    ${h3("Supplies")}
    <label>Chest near the hall is called<input name="chestName" maxlength="50"></label>
    <label class="inline" ${wide}><input name="useStorage" type="checkbox"> Also take from storage and Your chests within 128 blocks of the hall</label>
    <label class="inline" ${wide}><input name="shop" type="checkbox"> Buy the first lectern in the server's /shop when there is nothing to make one from</label>
    ${h3("Farmers")}
    <p class="muted" ${wide}>Farmers buy crops for emeralds. The first villagers in the hall become farmers, and the bots sell them crops from storage and from farms made by Base building.</p>
    <label>Farmers in a hall (empty = 3 at a base with bots of its own, else none)<input name="farmers" type="number" min="0" max="20"></label>
    <label>Keep in storage, of each crop<input name="keepCrops" type="number" min="0"></label>
    <div ${wide} class="lr-crops">Sell: ${["potato", "carrot", "wheat", "beetroot", "pumpkin", "melon"].map(c => `<label class="inline" style="display:inline-flex;margin-right:12px"><input type="checkbox" data-crop="${c}"> ${CROP[c]}</label>`).join("")}</div>
    ${h3("Books for storage")}
    <p class="muted" ${wide}>Once librarians are locked, one bot buys their books with the emeralds the farmers bring, and puts them into the storage of the hall's base. It buys the book there are fewest of first.</p>
    <label>Keep of each book (empty = 4 at a base with bots of its own, else none)<input name="copies" type="number" min="0" max="1000"></label>
    ${h3("Working")}
    <label class="inline" ${wide}><input name="auto" type="checkbox"> Start by itself in halls made by Base building, once villagers are in them</label>
    <label class="inline" ${wide}><input name="openCells" type="checkbox"> Also work on cells with a way out over the lectern. The villager can get out while its lectern is away.</label>
    <label ${wide}>Command back to the hall after a death (empty = walks)<input name="homeCommand" maxlength="100" placeholder="/home"></label>
    <div ${wide}><button class="button" type="submit">Save settings</button></div></form>`;
  const PLAIN = ["level", "price", "maxPrice", "chestName", "homeCommand", "farmers", "keepCrops", "copies"], TICKS = ["useStorage", "auto", "openCells", "shop"];
  const STATE = { empty: "Empty", look: "To look at", open: "Being rerolled", found: "Found, not locked yet", locked: "Locked", stuck: "Needs help" };
  const many = (n, one, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
  const span = s => s < 90 ? "about a minute" : s < 5400 ? `about ${Math.round(s / 60)} minutes` : `about ${Math.round(s / 3600)} hours`;

  // What a hall needs from the person, if anything. The most useful sentence comes first.
  function advice(h) {
    const out = [], n = s => h.spots.filter(x => x.state === s).length, usable = h.spots.length - h.spots.filter(s => s.state === "locked" && !s.ours && !s.book).length;
    if (h.escaped) out.push("A villager got out of its cell. Cells with a way out are left alone until you press \"Try again\". Put a closed trapdoor in the upper half of the block above each lectern.");
    if (!h.spots.length) out.push(h.loose.length ? "No villager here has a cell of its own yet." : "No villagers seen yet. New ones are noticed by themselves.");
    else if (h.missing.length > n("open") + n("look")) { const more = h.missing.length - n("open") - n("look"); out.push(`${many(more, "more villager")} needed for the books that are missing.`); }
    if (n("found") && h.bots.length) out.push(`${many(n("found"), "villager")} wait${n("found") === 1 ? "s" : ""} for ${h.spots.some(s => s.state === "found" && !s.farmer) ? "paper or emeralds" : "crops"} to be locked. They are kept as they are.`);
    if (h.spots.some(s => s.open) && !h.escaped) out.push("Some cells have a way out over the lectern. A closed trapdoor there keeps the villager in.");
    // Without this, blocks in front of villagers look like a mistake of the bots.
    const shut = h.spots.filter(s => s.plug), lent = shut.filter(s => s.state === "locked" && s.ours).length, kinds = [...new Set(shut.map(s => s.plug.replace(/_/g, " ")))].join(" and ");
    if (shut.length) out.push(`The ${kinds} in front of ${many(shut.length, "villager")} ${/s$/.test(kinds) || kinds.includes(" and ") ? "are" : "is"} there on purpose: villagers without a job take any free job block in the hall, also one meant for a neighbour. The bot opens one cell at a time and puts the ${h.spots.every(s => s.farmer) ? "composter" : h.spots.some(s => s.farmer) ? "lectern or composter" : "lectern"} in.${lent ? ` ${many(lent, "villager is", "villagers are")} locked already, and the block that belongs there comes back at the end.` : ""}`);
    if (n("stuck")) out.push(`${many(n("stuck"), "spot needs", "spots need")} a look. The list of spots says why.`);
    return out;
  }
  function eta(h) {
    if (!h.missing.length) return "Every wanted book is in the hall";
    const per = h.tries >= 10 ? h.seconds / h.tries : 8, bots = Math.max(1, h.bots.length), left = h.triesLeft * per / bots;
    return h.triesLeft ? `Roughly ${many(Math.round(h.triesLeft), "more try", "more tries")}, ${span(left)} with ${many(bots, "bot")}` : "";
  }
  function work(b) {
    if (b.storageBot && !b.hall) return "Storage bot (can't do this)"; if (!b.hall) return b.otherJob || "Free";
    if (b.paused) return "Waiting while another job has this bot"; const w = b.work; if (!w) return b.status === "online" ? "Starting…" : "Waiting for the bot to connect";
    return [`${w.status}${w.detail ? `: ${w.detail}` : ""}`, many(w.tries, "try", "tries"), many(w.lecterns, "lectern"), `${w.paper} paper`, many(w.emeralds, "emerald")].join(" · ");
  }
  let timer = null;
  TorikUI.registerPage({
    id: "librarian-reroll", plugin: "librarian-reroll", title: "Librarian reroll", label: "Librarian reroll", scope: "global", section: "jobs",
    description: "Reroll librarians until every wanted enchanted book is in the hall.",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Librarian reroll</h2></div></div>
        <p class="muted">Takes a librarian's lectern away and puts it back until the villager sells a book the hall doesn't have yet, trades once so it stays, and goes on to the next. Villagers somebody has traded with are never touched. Each villager needs its own closed cell with room for a lectern in front.</p>
        <div class="lr-halls"></div><div class="lr-mark"></div><h3>Bots</h3><div class="lr-bots"></div><div class="lr-wrap">${FORM}</div>`;
      const { esc } = TorikUI, $ = q => section.querySelector(q), f = $(".lr-form"), drawn = {}, open = new Set(), picks = {};
      let data = null, dirty = false;
      // Only redraws what changed, so an open list or a chosen hall isn't lost every few seconds.
      const put = (q, html) => {
        if (drawn[q] === html) return; const el = $(q), focus = el.contains(document.activeElement) ? document.activeElement : null; if (focus?.tagName === "SELECT") return;
        const top = {}; for (const s of el.querySelectorAll("[data-scroll]")) top[s.dataset.scroll] = s.scrollTop;
        drawn[q] = html; el.innerHTML = html;
        for (const s of el.querySelectorAll("[data-scroll]")) s.scrollTop = top[s.dataset.scroll] || 0;
        for (const s of el.querySelectorAll("[data-pick]")) if ([...s.options].some(o => o.value === picks[s.dataset.pick])) s.value = picks[s.dataset.pick];
      };
      const fold = (id, title, body) => `<details data-fold="${esc(id)}" ${open.has(id) ? "open" : ""}><summary>${title}</summary>${body}</details>`;
      const inGame = () => data.bots.filter(b => b.status === "online");
      const picker = (id, bots, label) => `<select data-pick="${esc(id)}" aria-label="${label}">${bots.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select>`;
      function hall(h) {
        const pct = h.wanted ? Math.round(100 * h.found / h.wanted) : 0, rows = h.spots.slice().sort((a, b) => ["stuck", "found", "open", "look", "locked", "empty"].indexOf(a.state) - ["stuck", "found", "open", "look", "locked", "empty"].indexOf(b.state));
        const says = advice(h), online = inGame();
        return `<div class="bot-card" style="display:block"><div class="bot-title"><b>${esc(h.name)}</b> <span class="muted">· ${h.found} of ${many(h.wanted, "book")} found</span></div>
          <div role="progressbar" aria-label="Books found" aria-valuenow="${h.found}" aria-valuemin="0" aria-valuemax="${h.wanted}" style="height:8px;border-radius:4px;background:rgba(128,128,128,.25);overflow:hidden;margin:8px 0"><div style="height:100%;width:${pct}%;background:#3fb950"></div></div>
          <p class="muted">${esc(eta(h))}${h.farmers ? ` · ${many(h.farmers, "farmer")}` : ""}${h.lent ? ` · ${many(h.lent, "lectern")} on loan to other spots` : ""}${h.tries ? ` · ${many(h.tries, "try", "tries")} so far` : ""}${h.chests ? ` · ${many(h.chests, "supply chest")}` : ""}</p>
          ${Object.keys(h.sold || {}).length ? `<p class="muted">Emeralds from crops: ${esc(Object.entries(h.sold).map(([c, n]) => `${n.toLocaleString()} for ${(CROP[c] || c).toLowerCase()}`).join(", "))}</p>` : ""}
          ${says.map(t => `<p>${esc(t)}</p>`).join("")}
          ${h.missing.length ? fold(`${h.id}:missing`, `Missing books (${h.missing.length})`, `<p class="muted">${esc(h.missing.map(m => m.name).join(", "))}</p>`) : ""}
          ${h.spots.length ? fold(`${h.id}:spots`, `Villager spots (${h.spots.length})`, `<div data-scroll="${esc(h.id)}" style="max-height:320px;overflow:auto"><table style="width:100%;text-align:left"><thead><tr><th>Book</th><th>State</th><th>Tries</th><th>Place</th></tr></thead><tbody>${rows.map(s => `<tr><td>${s.farmer ? `Farmer${s.buys.length ? ` <span class="muted">buys ${esc((s.sells || s.buys.map(crop => ({ crop }))).map(o => `${(CROP[o.crop] || o.crop).toLowerCase()}${o.price ? ` (${o.price} for an emerald, ${o.left ? `${o.left} left` : "sold out"}${o.rest ? `, again at ${new Date(o.rest).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""})` : ""}`).join(", "))}</span>` : ""}` : s.book ? esc(s.book) + (s.price ? ` <span class="muted">${s.price} emeralds</span>` : "") + (h.copies && s.have != null ? ` <span class="muted">· ${s.have} in storage</span>` : "") : "–"}</td><td>${esc(s.state === "locked" && !s.ours ? "Traded with before" : STATE[s.state] || s.state)}${s.busy ? ` <span class="muted">(${esc(data.bots.find(b => b.id === s.busy)?.name || "a bot")} is there)</span>` : ""}${s.plug ? ` <span class="muted">(${s.state !== "locked" ? "blocked off until its turn" : s.ours ? "its block comes back later" : "blocked off"})</span>` : ""}${s.why ? `<br><span class="muted">${esc(s.why)}</span>` : ""}</td><td>${s.tries || ""}</td><td class="muted">${esc(s.id.replace(/,/g, " "))}</td></tr>`).join("")}</tbody></table></div>`) : ""}
          ${h.loose.length ? fold(`${h.id}:loose`, `Villagers left alone (${h.loose.length})`, `<p class="muted">${esc([...new Set(h.loose)].map(why => `${h.loose.filter(x => x === why).length} × ${why}`).join("; "))}</p>`) : ""}
          <div class="actions" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px"><button class="button secondary" data-act="again" data-hall="${esc(h.id)}">Try again</button>
          ${online.length ? `${picker(`chest:${h.id}`, online, "Bot beside the chest")}<button class="button secondary" data-act="chest" data-hall="${esc(h.id)}">Use the chest beside this bot</button>` : ""}
          ${h.build == null ? `<button class="action danger" data-act="remove" data-hall="${esc(h.id)}">Forget this hall</button>` : ""}</div></div>`;
      }
      const show = () => { f.querySelector(".lr-max").style.display = f.price.value === "max" ? "" : "none"; const l = [...f.querySelectorAll("[data-book]")], n = l.filter(e => e.checked).length; f.querySelector(".lr-books summary").textContent = l.length ? `Wanted books: ${n} of ${l.length}` : "Wanted books"; };
      const filter = () => { const q = $(".lr-find").value.trim().toLowerCase(); for (const el of f.querySelectorAll(".lr-list > div")) el.style.display = el.dataset.name.includes(q) ? "flex" : "none"; };
      function draw() {
        if (!data) return; const online = inGame(), halls = data.halls;
        put(".lr-halls", halls.map(hall).join(""));
        put(".lr-mark", online.length ? `<p>${halls.length ? "Another hall? " : "Walk a bot into the hall. "}${picker("mark", online, "Bot in the hall")} <button class="button ${halls.length ? "secondary" : ""}" data-act="mark">The hall is here</button></p>` : halls.length ? "" : '<p class="muted">Connect a bot and bring it into your villager hall. Halls made by Base building show up by themselves.</p>');
        put(".lr-bots", data.bots.map(b => `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b> <span class="muted">· ${esc(b.status)}${b.hall && halls.length > 1 ? ` · ${esc(halls.find(h => h.id === b.hall)?.name || "")}` : ""}</span></div><p class="muted">${esc(work(b))}</p></div><div class="actions">${b.hall
          ? `<button class="action danger" data-act="stop" data-bot="${b.id}">Stop</button>`
          : `${halls.length > 1 ? `<select data-pick="hall:${b.id}" aria-label="Hall" style="margin-right:8px">${halls.map(h => `<option value="${esc(h.id)}">${esc(h.name)}</option>`).join("")}</select> ` : ""}<button class="button" data-act="start" data-bot="${b.id}" ${b.storageBot || b.otherJob || !halls.length ? "disabled" : ""}>Start</button>`}</div></div>`).join("") || '<p class="muted">No bots yet.</p>');
        if (dirty) return;
        const s = data.settings; for (const k of PLAIN) if (document.activeElement !== f[k]) f[k].value = s[k]; for (const k of TICKS) f[k].checked = s[k]; for (const el of f.querySelectorAll("[data-crop]")) el.checked = s.crops.includes(el.dataset.crop);
        const books = data.books.map(b => { const o = s.books[b.key] || (b.sold ? {} : { skip: true }), lv = o.level || ""; return `<div data-name="${esc(b.name.toLowerCase())}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:36px"><label class="inline"><input type="checkbox" data-book="${b.key}" ${o.skip ? "" : "checked"}> ${esc(b.name)}</label>${b.max > 1 ? ` <select data-level="${b.key}" aria-label="Level of ${esc(b.name)}"><option value="">as above</option>${Array.from({ length: Math.min(b.max, 20) }, (_, i) => `<option value="${i + 1}" ${lv === i + 1 ? "selected" : ""}>level ${i + 1}${i + 1 < b.max ? " or more" : ""}</option>`).join("")}</select>` : ""}</div>`; }).join("");
        put(".lr-list", books || '<p class="muted">The list comes from the server when a bot connects.</p>'); filter(); show();
      }
      const api = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/librarian-reroll${path}`, { method, body: JSON.stringify(body) }); draw(); };
      const save = async () => {
        const out = { books: {}, crops: [...f.querySelectorAll("[data-crop]")].filter(el => el.checked).map(el => el.dataset.crop) }; for (const k of PLAIN) out[k] = f[k].value; for (const k of TICKS) out[k] = f[k].checked; if (out.price !== "max") delete out.maxPrice; else out.maxPrice = Number(out.maxPrice);
        // Only what differs is stored, so books the server adds later are wanted by themselves.
        for (const el of f.querySelectorAll("[data-book]")) { const k = el.dataset.book, level = f.querySelector(`[data-level="${k}"]`)?.value, sold = data.books.find(b => b.key === k)?.sold; if (!el.checked) { if (sold) out.books[k] = { skip: true }; } else if (level) out.books[k] = { level: Number(level) }; else if (!sold) out.books[k] = {}; }
        const was = dirty; dirty = false; try { await api("/settings", "PUT", out); } catch (e) { dirty = was; throw e; }
      };
      section.addEventListener("toggle", e => { const k = e.target.dataset?.fold; if (k) e.target.open ? open.add(k) : open.delete(k); }, true);
      section.addEventListener("input", e => { if (e.target.classList.contains("lr-find")) return filter(); if (e.target.dataset.pick) { picks[e.target.dataset.pick] = e.target.value; return; } if (e.target.closest(".lr-form")) { dirty = true; show(); } });
      section.addEventListener("submit", async e => { e.preventDefault(); try { await save(); TorikUI.toast("Settings saved"); } catch (err) { TorikUI.toast(err.message); } });
      section.addEventListener("click", async e => {
        const b = e.target.closest("[data-act]"); if (!b) return; const { act, hall: h, bot } = b.dataset, pick = k => section.querySelector(`[data-pick="${k}"]`)?.value;
        try {
          if (act === "all" || act === "none") { for (const el of f.querySelectorAll("[data-book]")) if (el.closest("div").style.display !== "none") el.checked = act === "all"; dirty = true; return show(); }
          if (act === "remove" && !confirm("Forget this hall? The villagers and their trades stay as they are.")) return;
          if (act === "start") { if (dirty) await save(); await api(`/bots/${bot}/start`, "POST", { hall: pick(`hall:${bot}`) }); }
          else if (act === "stop") await api(`/bots/${bot}/stop`);
          else if (act === "mark") await api("/halls", "POST", { bot: pick("mark") });
          else if (act === "chest") await api(`/halls/${h}/chest`, "POST", { bot: pick(`chest:${h}`) });
          else await api(`/halls/${h}/${act}`);
          TorikUI.toast({ start: "Started", stop: "Stopped", mark: "Hall added", chest: "Chest added", again: "It tries every spot again", remove: "Hall forgotten" }[act]);
        } catch (err) { TorikUI.toast(err.message); }
      });
      section._reload = async () => { try { data = await TorikUI.api("/api/librarian-reroll"); draw(); } catch {} };
    },
    onShow(section) { section._reload(); clearInterval(timer); timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 2500); }
  });
})();
