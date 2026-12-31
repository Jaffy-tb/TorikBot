// Librarian page (Jobs section) and the per-bot Librarian menu. Loaded before the dashboard script.
(function () {
  let state = null, timer = null, botTimer = null, rows = null;
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const key = n => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const when = t => { if (!t) return ""; const d = Math.round((t - Date.now()) / 60000); return d <= 0 ? "now" : d < 60 ? `in ${d} min` : `in ${Math.floor(d / 60)} h ${d % 60} min`; };
  const ago = t => { if (!t) return ""; const d = Math.round((Date.now() - t) / 60000); return d < 1 ? "just now" : d < 60 ? `${d} min ago` : `${Math.floor(d / 60)} h ago`; };
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const parseXyz = (v, what) => { v = String(v || "").trim(); if (!v) return null; const n = v.split(/[\s,]+/).map(Number); if (n.length !== 3 || n.some(x => !Number.isFinite(x))) throw new Error(`${what}: write x y z, like 120 64 -35`); return { x: n[0], y: n[1], z: n[2] }; };
  const input = 'style="background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:5px 8px;font:inherit"';

  function line(b) {
    const { esc } = TorikUI;
    if (b.storageBot) return "Storage bot (can't trade)";
    if (b.running) return `Working Â· ${esc(b.detail || "")}`;
    const parts = [b.job ? (b.nextAt ? `Job on Â· next run ${when(b.nextAt)}` : "Job on Â· runs only with Run now (timer is 0)") : b.otherJob ? `Job: ${esc(b.otherJob)}` : "No librarian job"];
    if (b.job && b.rushAt) parts.push(`anvil rush ${when(b.rushAt)}`);
    if (b.last) parts.push(`last run ${ago(b.last.finished)}: ${esc(b.last.message || "")}`);
    return parts.join(" Â· ");
  }
  function controls(b) {
    if (b.storageBot) return "";
    return [
      b.job ? `<button class="action danger" data-job="${b.id}" data-on="">Stop job</button>` : `<button class="button" data-job="${b.id}" data-on="1" ${b.otherJob ? "disabled" : ""}>Start job</button>`,
      b.running ? `<button class="action danger" data-stop="${b.id}">Stop</button>` : `<button class="action" data-run="${b.id}" ${!b.inWorld || b.otherJob ? "disabled" : ""}>Run now</button><button class="action" data-scan="${b.id}" ${!b.inWorld ? "disabled" : ""}>Look at librarians</button><button class="action" data-hall="${b.id}" ${!b.inWorld ? "disabled" : ""} title="Stand the bot among the librarians first">Set hall spot here</button>`
    ].join("");
  }
  function problems(b) {
    const p = b.last?.problems || [];
    return p.length ? `<p class="plugin-error">${p.slice(0, 3).map(TorikUI.esc).join("<br>")}</p>` : (b.last && b.last.ok === false && !b.last.stopped ? `<p class="plugin-error">${TorikUI.esc(b.last.message)}</p>` : "");
  }
  // How full an enchantment's chest was when the bot last opened it.
  function fillText(name) {
    const f = (state.fills || {})[key(name)], c = state.config;
    if (c.output === "storage") { const n = (state.inStorage || {})[key(name)] || 0; return `<span class="${n >= c.storageKeep ? "" : "muted"}">${n >= c.storageKeep ? "<b>done</b> Â· " : ""}storage has ${n} (goal ${c.storageKeep})</span>`; }
    if (!f) return '<span class="muted">chest not checked yet</span>';
    const goal = Math.ceil(f.slots * c.fillPercent / 100 - 1e-9), done = f.used >= goal;
    return `<span class="${done ? "" : "muted"}">${done ? "<b>full</b>" : "chest"} ${f.used}/${f.slots} (goal ${goal}) Â· ${ago(f.at)}</span>`;
  }
  function showGoal(section, output) {
    section.querySelectorAll("[data-goal]").forEach(el => { el.hidden = el.dataset.goal !== (output === "storage" ? "storage" : "chest"); });
  }
  function renderRows(section) {
    const { esc } = TorikUI, list = state.enchantments;
    section.querySelector("#lb-names").innerHTML = list.map(x => `<option value="${esc(x.name)}">${x.custom ? "custom" : ""}</option>`).join("");
    section.querySelector("#lb-wanted").innerHTML = rows.length ? rows.map((w, i) => {
      const e = list.find(x => key(x.name) === key(w.name));
      const max = e ? e.max : 10;
      return `<div class="muted" style="display:flex;gap:8px;align-items:center;margin:4px 0;flex-wrap:wrap">
        <b style="width:22px">${i + 1}.</b>
        <input data-i="${i}" data-k="name" list="lb-names" value="${esc(w.name)}" placeholder="Enchantment name, e.g. Blindness" style="width:200px" ${input}>
        ${max > 1 ? `level at least <select data-i="${i}" data-k="minLevel" ${input}>${[...Array(max).keys()].map(n => `<option value="${n + 1}" ${n + 1 === w.minLevel ? "selected" : ""}>${ROMAN[n + 1] || n + 1}</option>`).join("")}</select>` : ""}
        pay at most <input data-i="${i}" data-k="maxPrice" type="number" min="1" max="64" value="${w.maxPrice}" style="width:70px" ${input}> emeralds
        <button class="action" type="button" data-up="${i}" ${i ? "" : "disabled"} title="Higher on the list">â†‘</button>
        <button class="action" type="button" data-down="${i}" ${i < rows.length - 1 ? "" : "disabled"} title="Lower on the list">â†“</button>
        <button class="action danger" type="button" data-del="${i}">Remove</button>
        ${fillText(w.name)}</div>`;
    }).join("") : '<p class="muted">No books chosen yet.</p>';
  }
  function render(section) {
    const { esc } = TorikUI, c = state.config;
    section.querySelector("#lb-bots").innerHTML = state.bots.length ? state.bots.map(b => `
      <div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b> <span class="muted">Â· ${esc(b.status)}</span></div>
        <p class="muted">${line(b)}</p>${b.carrying && Object.keys(b.carrying).length ? `<p class="muted">Carrying ${Object.entries(b.carrying).map(([k, v]) => `${v} ${esc(k.replace(/_/g, " "))}`).join(", ")}</p>` : ""}${problems(b)}</div>
        <div class="bot-actions">${controls(b)}</div></div>`).join("") : '<p class="muted">No bots yet.</p>';
    const f = section.querySelector("#lb-settings");
    const wantedEl = section.querySelector("#lb-wanted");
    const dirty = rows && JSON.stringify(rows) !== JSON.stringify(state.savedWanted || c.wanted);
    if (!rows || (!dirty && !wantedEl.contains(document.activeElement))) { rows = c.wanted.map(w => ({ ...w })); renderRows(section); }
    state.savedWanted = c.wanted;
    if (!f.contains(document.activeElement)) {
      for (const k of ["emeraldSource", "emeraldChestName", "bookSource", "bookChestName", "output", "carryEmeralds", "carryBooks", "cycleMinutes", "searchRadius", "maxVillagers", "fenceMargin", "fillPercent", "storageKeep", "craftBooks", "craftWaitMinutes", "perRun", "restockDelaySeconds", "keepFreeSlots", "rushCycleSeconds", "lowPercent", "fillCacheMinutes", "offerCacheMinutes", "emeraldFloor", "hardEmeraldFloor"]) f[k].value = c[k] ?? 0;
      showGoal(section, c.output);
      f.emeraldChest.value = xyz(c.emeraldChest); f.bookChest.value = xyz(c.bookChest); f.hallSpot.value = xyz(c.hallSpot); f.returnLeftovers.checked = c.returnLeftovers !== false;
      f.restockOnTake.checked = c.restockOnTake !== false; f.autoCraft.checked = c.autoCraft !== false; f.anvilRush.checked = c.anvilRush !== false;
    }
    section.querySelector("#lb-dump").textContent = state.dumpChestName;
    section.querySelector("#lb-nostorage").hidden = state.storagePlugin;
    section.querySelector("#lb-nocraft").hidden = state.craftingPlugin;
    const s = state.lastScan;
    section.querySelector("#lb-scan").innerHTML = s ? `<h3>Librarians ${esc(s.bot)} looked at (${ago(s.finished)})</h3>` + (s.librarians.length ? s.librarians.map(l => `<div class="muted">${esc(l.at)}: ${l.error ? `<span class="plugin-error">${esc(l.error)}</span>` : l.note ? esc(l.note) : l.books.length ? l.books.map(o => `${o.wanted ? "<b>" : ""}${esc(o.book)} for ${o.price} emeralds${o.books ? ` + ${o.books} book` : ""} (${o.left} left)${o.wanted ? "</b>" : ""}`).join(", ") : "no enchanted books"}</div>`).join("") + '<p class="muted">Bold = on your list at your price.</p>' : '<p class="muted">No librarians found near it.</p>') : "";
  }
  async function load(section) { state = await TorikUI.api("/api/librarian"); render(section); }
  async function post(section, url, body, ok) {
    try { state = await TorikUI.api(url, { method: "POST", body: JSON.stringify(body || {}) }); if (section) render(section); TorikUI.toast(ok || state.message || "Done"); }
    catch (e) { TorikUI.toast(e.message); }
  }
  function onBotClick(section, e) {
    const hall = e.target.closest("[data-hall]");
    if (hall) { post(section, `/api/librarian/${hall.dataset.hall}/hall`, {}); return; }
    const job = e.target.closest("[data-job]"), run = e.target.closest("[data-run]"), stop = e.target.closest("[data-stop]"), scan = e.target.closest("[data-scan]");
    if (job) post(section, `/api/librarian/${job.dataset.job}/job`, { on: !!job.dataset.on }, job.dataset.on ? "Librarian job on: first run starts now" : "Librarian job off");
    if (run) post(section, `/api/librarian/${run.dataset.run}/run`, {}, "Librarian run started");
    if (scan) post(section, `/api/librarian/${scan.dataset.scan}/scan`, {}, "Looking at the librarians (buys nothing); results show below");
    if (stop) post(section, `/api/librarian/${stop.dataset.stop}/stop`, {}, "Stopping after the current step");
  }

  TorikUI.registerPage({
    id: "librarian", plugin: "librarian", title: "Librarian books", label: "Librarian books", scope: "global", section: "jobs",
    description: "Buy chosen enchanted books from librarians with emeralds and books, on a timer.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">JOBS</p><h2>Librarian books</h2></div></div>
        <p class="muted">The bot takes emeralds and books along (from their chests, or straight from the storage chests, with the storage counts updated as it takes them), visits every librarian, and buys each enchanted book on your list until the librarian is sold out or it runs out of emeralds or books. The books go into a chest named after the enchantment (like <b>Mending</b> or <b>Blindness</b>) or into the storage network. <b>Look at librarians</b> lists what each one sells without buying.</p>
        <div id="lb-bots" class="bot-list"></div>
        <div id="lb-scan"></div>
        <h3>Books to buy</h3>
        <p class="muted">Type the enchantment's name as it shows in game (custom SuperEnchants ones too, like <b>Blindness</b>); the list suggests every enchantment the server has. Books go into the chest named after the enchantment without the level ("Blindness III" goes into <b>Blindness</b>), or into the storage network (set below). With <b>one at a time</b> the bot finishes the first book on the list (its chest at the fill %, or that many books in storage) before it moves on to the next; when nobody has that book left right now it goes on to the next one and comes back next run.</p>
        <datalist id="lb-names"></datalist>
        <div id="lb-wanted"></div>
        <div><button class="action" type="button" id="lb-add">Add a book</button></div>
        <h3>Settings</h3>
        <form id="lb-settings" class="bot-form">
          <label>Emeralds come from<select name="emeraldSource"><option value="chest">A chest with the name below</option><option value="storage">The storage network</option></select></label>
          <label>Emerald chest name<input name="emeraldChestName" maxlength="50"></label>
          <label>Emerald chest x y z (optional)<input name="emeraldChest" placeholder="optional"></label>
          <label>Emeralds to take along<input name="carryEmeralds" type="number" min="1" max="1728"></label>
          <label>Books come from<select name="bookSource"><option value="chest">A chest with the name below</option><option value="storage">The storage network</option></select></label>
          <label>Book chest name<input name="bookChestName" maxlength="50"></label>
          <label>Book chest x y z (optional)<input name="bookChest" placeholder="optional"></label>
          <label>Books to take along<input name="carryBooks" type="number" min="1" max="640"></label>
          <label title="Enchanted books don't stack, so each one bought needs a slot. Fewer emeralds and books are taken along when needed.">Free slots kept for bought books<input name="keepFreeSlots" type="number" min="2" max="30"></label>
          <label>Enchanted books go to<select name="output"><option value="chest">A chest named after the enchantment</option><option value="storage">The storage network</option></select></label>
          <p class="muted" style="grid-column:1/-1">Storage network: the bot walks to the storage chests itself and takes what it needs (storage counts update as it takes them); putting away uses the drop-off chest named "<span id="lb-dump"></span>", which the storage bot sorts. <span id="lb-nostorage" class="plugin-error">The storage plugin isn't running.</span></p>
          <label data-goal="chest">Fill each enchantment chest to (% of its slots)<input name="fillPercent" type="number" min="1" max="100"></label>
          <label data-goal="storage" hidden>Books of each enchantment to keep in storage<input name="storageKeep" type="number" min="1" max="100000"></label>
          <label title="Each librarian sells you every one of these it has, the first on the list first. 1 = one enchantment at a time.">Enchantments per run, in list order (0 = all)<input name="perRun" type="number" min="0" max="100"></label>
          <label class="inline"><input name="restockOnTake" type="checkbox"> Restock an enchantment soon after any bot takes its books (anvil bot, any chest opened by a bot)</label>
          <label>Restock after a take (seconds)<input name="restockDelaySeconds" type="number" min="0" max="3600"></label>
          <label class="inline" title="While the Auto anvil runs and waits for books, buy the books it is missing first, with a quick run every few seconds, and keep the emeralds and books on the bot between runs"><input name="anvilRush" type="checkbox"> Anvil rush: buy the books the Auto anvil is waiting for first and fastest</label>
          <label>Rush run every (seconds)<input name="rushCycleSeconds" type="number" min="10" max="3600"></label>
          <label title="An enchantment chest under this full gets the same rush (0 = off)">Rush a chest under (% full)<input name="lowPercent" type="number" min="0" max="100"></label>
          <label title="Use a chest's fill noted this recently (by any bot) instead of walking to it to look; 0 = always look">Trust chest fill for (minutes)<input name="fillCacheMinutes" type="number" min="0" max="1440"></label>
          <label title="Remember what each librarian sells, so runs walk straight to the sellers; 0 = open every librarian each run">Remember librarians' books for (minutes)<input name="offerCacheMinutes" type="number" min="0" max="1440"></label>
          <label title="With fewer emeralds than this in storage, only rushed books are bought (the anvil or kits waits, or a chest is nearly empty); 0 = off">Save emeralds under<input name="emeraldFloor" type="number" min="0" max="1000000"></label>
          <label title="With fewer emeralds than this in storage (and carried), no run buys books, not even rushed ones; Run now still does; 0 = off">Never spend emeralds under<input name="hardEmeraldFloor" type="number" min="0" max="1000000"></label>
          <label title="On top of the number before this one: only books kits wait for may use these emeralds, so long anvil orders and filling chests stop earlier; Run now ignores it; 0 = off">Emeralds to keep for kits<input name="kitsEmeralds" type="number" min="0" max="1000000"></label>
          <label class="inline"><input name="autoCraft" type="checkbox"> Ask crafting for books (and emeralds from emerald blocks) when they run low</label>
          <label>Books per crafting request<input name="craftBooks" type="number" min="1" max="640"></label>
          <label title="With no books at all, the run waits this long for the crafting order and the storage bot's sorting.">Wait for crafted books (minutes)<input name="craftWaitMinutes" type="number" min="1" max="600"></label>
          <p class="muted" style="grid-column:1/-1">Crafted books go into the dumpchest and the storage bot sorts them; the next run takes them from storage when the book chest runs out. <span id="lb-nocraft" class="plugin-error">The crafting plugin (1.4.1 or newer, with a crafting bot set) isn't running.</span></p>
          <label>Run every (minutes, 0 = only Run now)<input name="cycleMinutes" type="number" min="0" max="1440"></label>
          <label title="Where the librarians are. Easiest: stand the bot in the hall and press Set hall spot here on its card.">Villager hall spot x y z<input name="hallSpot" placeholder="press Set hall spot here"></label>
          <label>Librarians within (blocks)<input name="searchRadius" type="number" min="4" max="96"></label>
          <label title="Every walk stays inside a box this many blocks around the hall spot and the chests it uses. A bot that starts outside it waits for you to bring it back. 0 = no limit.">Walking area margin (blocks, 0 = no limit)<input name="fenceMargin" type="number" min="0" max="96"></label>
          <label>Most librarians per run<input name="maxVillagers" type="number" min="1" max="200"></label>
          <label class="inline"><input name="returnLeftovers" type="checkbox"> Put leftover emeralds and books back where they came from</label>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>`;
      section.querySelector("#lb-bots").onclick = e => onBotClick(section, e);
      const wantedEl = section.querySelector("#lb-wanted");
      wantedEl.onchange = e => { const el = e.target.closest("[data-k]"); if (!el) return; const r = rows[el.dataset.i]; r[el.dataset.k] = el.dataset.k === "name" ? el.value.trim() : Number(el.value); if (el.dataset.k === "name") { r.minLevel = 1; renderRows(section); } };
      wantedEl.onclick = e => {
        const d = e.target.closest("[data-del]"), up = e.target.closest("[data-up]"), down = e.target.closest("[data-down]");
        if (d) rows.splice(Number(d.dataset.del), 1);
        else if (up || down) { const i = Number((up || down).dataset[up ? "up" : "down"]), j = up ? i - 1 : i + 1; [rows[i], rows[j]] = [rows[j], rows[i]]; }
        else return;
        renderRows(section);
      };
      section.querySelector("#lb-add").onclick = () => { rows.push({ name: "", minLevel: 1, maxPrice: 64 }); renderRows(section); const el = wantedEl.querySelector(`[data-i="${rows.length - 1}"][data-k="name"]`); el?.focus(); TorikUI.toast("Type the enchantment name, then Save settings."); };
      // The goal follows the output: % of the named chest, or a number of books in storage.
      section.querySelector("#lb-settings").output.onchange = e => showGoal(section, e.target.value);
      section.querySelector("#lb-settings").onsubmit = async e => {
        e.preventDefault(); const f = e.target;
        try {
          const body = { wanted: rows.filter(r => r.name), restockOnTake: f.restockOnTake.checked, anvilRush: f.anvilRush.checked, autoCraft: f.autoCraft.checked, emeraldChest: parseXyz(f.emeraldChest.value, "Emerald chest"), bookChest: parseXyz(f.bookChest.value, "Book chest"), hallSpot: parseXyz(f.hallSpot.value, "Villager hall spot"), returnLeftovers: f.returnLeftovers.checked };
          for (const k of ["emeraldSource", "emeraldChestName", "bookSource", "bookChestName", "output"]) body[k] = f[k].value;
          for (const k of ["carryEmeralds", "carryBooks", "cycleMinutes", "searchRadius", "maxVillagers", "fenceMargin", "fillPercent", "storageKeep", "craftBooks", "craftWaitMinutes", "perRun", "restockDelaySeconds", "keepFreeSlots", "rushCycleSeconds", "lowPercent", "fillCacheMinutes", "offerCacheMinutes", "emeraldFloor", "hardEmeraldFloor", "kitsEmeralds"]) body[k] = Number(f[k].value);
          state = await TorikUI.api("/api/librarian/config", { method: "PUT", body: JSON.stringify(body) });
          document.activeElement?.blur?.(); render(section); TorikUI.toast("Settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      };
    },
    onShow(section) {
      load(section).catch(err => TorikUI.toast(err.message));
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); load(section).catch(() => {}); }, 3000);
    }
  });

  function renderBot(section, b) {
    const el = section.querySelector("#lbb-body");
    if (!b) { el.innerHTML = '<p class="muted">Not found.</p>'; return; }
    el.innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>Librarian books</b></div><p class="muted">${line(b)}</p>${problems(b)}</div>
      <div class="bot-actions">${controls(b)}</div></div>
      <p class="muted">Books to buy, sources and timer are on the <a href="/librarian" style="color:#9fdcb0">Librarian books</a> page.</p>`;
  }
  TorikUI.registerPage({
    id: "librarian-bot", plugin: "librarian", title: "Librarian", scope: "role", role: "librarian", roleLabel: "Librarian",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">JOB</p><h2>Librarian books</h2></div></div><div id="lbb-body"></div>`;
      section.addEventListener("click", e => onBotClick(null, e));
    },
    onShow(section, { bot }) {
      const refresh = () => TorikUI.api("/api/librarian").then(r => { state = r; renderBot(section, r.bots.find(b => b.id === bot.id)); }).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });
})();
