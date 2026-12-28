// Trading page (Jobs section) and the per-bot Trading menu. Loaded before the dashboard script.
(function () {
  let state = null, timer = null, botTimer = null, cur = "main";
  const tradeNow = () => (state.tradeList || []).find(t => t.id === cur) || (state.tradeList || [])[0] || state.config;
  const PROF = ["armorer", "butcher", "cartographer", "cleric", "farmer", "fisherman", "fletcher", "leatherworker", "librarian", "mason", "shepherd", "toolsmith", "weaponsmith"];
  const cap = s => String(s).replace(/^./, c => c.toUpperCase());
  const when = t => { if (!t) return ""; const d = Math.round((t - Date.now()) / 60000); return d <= 0 ? "now" : d < 60 ? `in ${d} min` : `in ${Math.floor(d / 60)} h ${d % 60} min`; };
  const ago = t => { if (!t) return ""; const d = Math.round((Date.now() - t) / 60000); return d < 1 ? "just now" : d < 60 ? `${d} min ago` : `${Math.floor(d / 60)} h ago`; };
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const parseXyz = (v, what) => { v = String(v || "").trim(); if (!v) return null; const n = v.split(/[\s,]+/).map(Number); if (n.length !== 3 || n.some(x => !Number.isFinite(x))) throw new Error(`${what}: write x y z, like 120 64 -35`); return { x: n[0], y: n[1], z: n[2] }; };

  function line(b) {
    const { esc } = TorikUI;
    if (b.storageBot) return "Storage bot (can't trade)";
    if (b.running) return `Trading now · ${esc(b.detail || "")}`;
    const parts = [];
    if (b.job) parts.push(b.nextAt ? `Job on · next run ${when(b.nextAt)}` : "Job on · runs only with Run now (timer is 0)");
    if (b.job && (state?.tradeList || []).length > 1) parts.push(b.doing.length ? `does ${b.doing.map(esc).join(" and ")}` : "nothing to do now: helper bots have its trades");
    else if (b.otherJob) parts.push(`Job: ${esc(b.otherJob)}`);
    else parts.push("No trading job");
    if (b.last) parts.push(`last run ${ago(b.last.finished)}: ${esc(b.last.message || "")}`);
    return parts.join(" · ");
  }
  function controls(b) {
    if (b.storageBot) return "";
    const list = state?.tradeList || [];
    const does = list.length > 1 && !b.otherJob ? `<label class="muted" title="All trades = every trade no helper bot has taken. A bot set to one trade takes it over while it's online.">Does <select data-does="${b.id}"><option value="all">All trades</option>${list.map(t => `<option value="${t.id}" ${b.does && b.does.length === 1 && b.does[0] === t.id ? "selected" : ""}>${TorikUI.esc(t.label)}</option>`).join("")}</select></label>` : "";
    return [does,
      b.job ? `<button class="action danger" data-job="${b.id}" data-on="">Stop job</button>` : `<button class="button" data-job="${b.id}" data-on="1" ${b.otherJob ? "disabled" : ""}>Start job</button>`,
      b.running ? `<button class="action danger" data-stop="${b.id}">Stop this run</button>` : `<button class="action" data-run="${b.id}" ${!b.inWorld || b.otherJob ? "disabled" : ""}>Run now</button>`
    ].join("");
  }
  function problems(b) {
    const p = b.last?.problems || [];
    return p.length ? `<p class="plugin-error">${p.slice(0, 3).map(TorikUI.esc).join("<br>")}</p>` : (b.last && b.last.ok === false && !b.last.stopped ? `<p class="plugin-error">${TorikUI.esc(b.last.message)}</p>` : "");
  }

  function render(section) {
    const { esc } = TorikUI, c = state.config;
    const botsEl = section.querySelector("#tr-bots");
    if (!(botsEl.contains(document.activeElement) && document.activeElement.tagName === "SELECT")) botsEl.innerHTML = state.bots.length ? state.bots.map(b => `
      <div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b> <span class="muted">· ${esc(b.status)}</span></div>
        <p class="muted">${line(b)}</p>${b.carrying && Object.keys(b.carrying).length ? `<p class="muted">Carrying ${Object.entries(b.carrying).map(([k, v]) => `${v} ${esc(k)}`).join(", ")}</p>` : ""}${problems(b)}</div>
        <div class="bot-actions">${controls(b)}</div></div>`).join("") : '<p class="muted">No bots yet.</p>';
    renderTabs(section);
    fill(section, false);
    section.querySelector("#tr-dump-name").textContent = state.dumpChestName;
    const sel = section.querySelector("#tr-helper-bot"), keep = sel.value;
    sel.innerHTML = state.bots.filter(b => b.inWorld).map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("") || '<option value="">No bot in game</option>';
    if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
  }
  // Trade tabs (the owner 2026-12-17: pumpkins and sticks, each with its own chests and hall).
  function renderTabs(section) {
    const { esc } = TorikUI, list = state.tradeList || [];
    if (!list.some(t => t.id === cur)) cur = "main";
    section.querySelector("#tr-tabs").innerHTML = list.map(t => `<button type="button" class="${t.id === cur ? "button" : "action"}" data-tab="${t.id}">${esc(t.label)}</button>`).join(" ")
      + ` <button type="button" class="action" data-add-trade>+ Add a trade</button>`;
    section.querySelector("#tr-remove-trade").hidden = cur === "main";
  }
  function fill(section, force) {
    const f = section.querySelector("#tr-settings"), c = state.config, t = tradeNow();
    if (force || !f.contains(document.activeElement)) {
      f.tradeName.value = t.name || ""; f.tradeName.placeholder = `${t.inputItem} (${t.profession})`;
      f.profession.value = t.profession; f.inputItem.value = t.inputItem;
      f.supplyChests.value = (t.supplyChests || []).map(xyz).join("\n");
      f.cycleMinutes.value = c.cycleMinutes;
      f.emeraldTarget.value = c.emeraldTarget;
      f.emeraldChestName.value = c.emeraldChestName; f.emeraldChest.value = xyz(c.emeraldChest);
      f.useStorage.checked = t.useStorage !== false; f.whenOut.value = t.whenOut || (t.inputItem === "stick" ? "request" : "off");
      f.craftWaitMinutes.value = c.craftWaitMinutes ?? 30;
      f.hallSpot.value = xyz(t.hallSpot); f.searchRadius.value = t.searchRadius ?? c.searchRadius; f.fenceMargin.value = c.fenceMargin ?? 16; f.maxVillagers.value = t.maxVillagers ?? c.maxVillagers;
      f.freeSlots.value = c.freeSlots; f.maxRefills.value = c.maxRefills; f.recheckMinutes.value = c.recheckMinutes ?? 10; f.fillPercent.value = c.fillPercent ?? 95; f.autoFindSupply.checked = c.autoFindSupply !== false; f.findRadius.value = c.findRadius ?? 8; f.returnLeftovers.checked = c.returnLeftovers !== false;
      suggest(section);
    }
  }
  function suggest(section) {
    const f = section.querySelector("#tr-settings"), list = (state.trades || {})[f.profession.value] || [];
    section.querySelector("#tr-items").innerHTML = list.map(i => `<option value="${i}">`).join("");
    section.querySelector("#tr-suggest").innerHTML = list.length ? `Usual ${f.profession.value} trades for emeralds: ${list.map(i => `<a href="#" data-item="${i}" style="color:#9fdcb0">${i}</a>`).join(", ")}. The price comes from each villager.` : "";
  }
  async function load(section) { state = await TorikUI.api("/api/trading"); render(section); }
  async function post(section, url, body, ok) {
    try { state = await TorikUI.api(url, { method: "POST", body: JSON.stringify(body || {}) }); if (section) render(section); TorikUI.toast(ok || state.message || "Done"); }
    catch (e) { TorikUI.toast(e.message); }
  }
  function onBotChange(section, e) {
    const d = e.target.closest("[data-does]"); if (!d) return;
    post(section, `/api/trading/${d.dataset.does}/trades`, { trades: d.value === "all" ? null : [d.value] }, d.value === "all" ? "This bot does every trade no helper has taken" : "This bot now does that trade");
  }
  function onBotClick(section, e) {
    const job = e.target.closest("[data-job]"), run = e.target.closest("[data-run]"), stop = e.target.closest("[data-stop]");
    if (job) post(section, `/api/trading/${job.dataset.job}/job`, { on: !!job.dataset.on }, job.dataset.on ? "Trading job on: first run starts now" : "Trading job off");
    if (run) post(section, `/api/trading/${run.dataset.run}/run`, {}, "Trading run started");
    if (stop) post(section, `/api/trading/${stop.dataset.stop}/stop`, {}, "Stopping after the current step");
  }

  TorikUI.registerPage({
    id: "trading", plugin: "trading", title: "Emerald trading", label: "Emerald trading", scope: "global", section: "jobs",
    description: "Trade a resource from supply chests to villagers for emeralds, on a timer.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">JOBS</p><h2>Emerald trading</h2></div></div>
        <p class="muted">A trading bot takes the trade item out of the supply chests, walks to each villager of the chosen type, and does the emerald trade until the villager is sold out or the item runs out (then it refills and carries on). The emeralds go into the chest named <b>Emeralds</b> or the storage network, and what's left of the item goes back to the supply chests. With the job on it runs right away and then on the timer. Any bot except the storage bot can do it.</p>
        <div id="tr-bots" class="bot-list"></div>
        <h3>Trades</h3>
        <p class="muted">Each trade has its own villager type, item, supply chests and villager hall. One bot can do every trade, one after the other, or set a helper bot to one trade (the Does choice on its card) and it takes that trade over.</p>
        <div id="tr-tabs" style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px"></div>
        <form id="tr-settings" class="bot-form">
          <label>Trade name (optional)<input name="tradeName" maxlength="40"></label>
          <label>Villager type<select name="profession">${PROF.map(p => `<option value="${p}">${cap(p)}</option>`).join("")}</select></label>
          <label>Trade: the item it gives for emeralds<input name="inputItem" list="tr-items" maxlength="64" placeholder="wheat"></label>
          <p class="muted" id="tr-suggest" style="grid-column:1/-1"></p>
          <label style="grid-column:1/-1">Supply chests holding that item: one per line, x y z<textarea name="supplyChests" rows="3" placeholder="120 64 -35" style="background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit"></textarea></label>
          <label>Villager hall spot x y z (optional)<input name="hallSpot" placeholder="optional"></label>
          <label>Villagers within (blocks)<input name="searchRadius" type="number" min="4" max="96"></label>
          <label>Most villagers per run<input name="maxVillagers" type="number" min="1" max="200"></label>
          <label class="inline" title="When the supply chests are empty, the bot takes the item from the storage network chests itself (storage counts update as it takes them)."><input name="useStorage" type="checkbox"> Supply chests empty: take it from the storage network</label>
          <label title="Nothing in the supply chests or storage: ask the crafting bot to make a shulker box worth (it goes into storage and the bot takes it from there), or the bot crafts it itself in its own inventory (sticks only: from planks, or logs, in storage).">When there's none in storage either<select name="whenOut"><option value="off">Do nothing</option><option value="request">Ask the crafting bot for a shulker box worth</option><option value="craft">Craft it itself (sticks)</option></select></label>
          <div><button class="action danger" type="button" id="tr-remove-trade">Remove this trade</button></div>
          <h3 style="grid-column:1/-1;margin:10px 0 0">Settings for every trade</h3>
          <label>Run every (minutes, 0 = only Run now)<input name="cycleMinutes" type="number" min="0" max="1440"></label>
          <label>Emeralds go to<select name="emeraldTarget"><option value="chest">A chest with the name below</option><option value="storage">The storage network</option></select></label>
          <label>Emerald chest name<input name="emeraldChestName" maxlength="50"></label>
          <label>Emerald chest x y z (optional; else it looks for the name nearby)<input name="emeraldChest" placeholder="optional"></label>
          <p class="muted" style="grid-column:1/-1">Storage network = the storage bot's drop-off chest named "<span id="tr-dump-name"></span>" (the Drop inventory plugin's name). The storage bot sorts the emeralds into storage and its counts update when it does.</p>
          <label title="Every walk stays inside a box this many blocks around the supply chests, the hall spot and the chests it uses. A bot that starts outside it waits for you to bring it back. 0 = no limit.">Walking area margin (blocks, 0 = no limit)<input name="fenceMargin" type="number" min="0" max="96"></label>
          <label title="When the bot has nothing at all to trade and asked the crafting bot, it waits this long for the order.">Wait for a crafting order (minutes)<input name="craftWaitMinutes" type="number" min="0" max="240"></label>
          <label>Inventory slots kept free for emeralds<input name="freeSlots" type="number" min="1" max="20"></label>
          <label>Refill trips per run<input name="maxRefills" type="number" min="0" max="30"></label>
          <label title="Hoppers refill the supply chests slowly: a chest the bot emptied is skipped for this long. 0 = check every chest every time.">Skip an emptied supply chest for (minutes)<input name="recheckMinutes" type="number" min="0" max="1440"></label>
          <label title="Before going to the villagers, the bot fills at least this much of its free room with the trade item. If the chests it may check don't get it there, it also checks the recently emptied ones in case the hoppers refilled them.">Fill the inventory to at least (%)<input name="fillPercent" type="number" min="0" max="100"></label>
          <label class="inline" title="When the supply chests don't fill the bot, it opens other chests near them; one holding the trade item is added to the supply list. Chests named for emeralds, the dumpchest and storage chests are never used."><input name="autoFindSupply" type="checkbox"> Find more supply chests near the listed ones</label>
          <label>Look for more supply chests within (blocks)<input name="findRadius" type="number" min="1" max="32"></label>
          <label class="inline"><input name="returnLeftovers" type="checkbox"> Put leftover trade items back in the supply chests</label>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>
        <datalist id="tr-items"></datalist>
        <h3>Find coordinates</h3>
        <p class="muted">Stand a bot in the villager hall or next to the chests, then look around it.</p>
        <div class="bot-form"><label>Bot<select id="tr-helper-bot"></select></label><div><button class="action" type="button" id="tr-look">Look around this bot</button></div></div>
        <div id="tr-nearby"></div>`;
      section.querySelector("#tr-bots").onclick = e => onBotClick(section, e);
      section.querySelector("#tr-bots").onchange = e => onBotChange(section, e);
      section.querySelector("#tr-tabs").onclick = async e => {
        const tab = e.target.closest("[data-tab]"), add = e.target.closest("[data-add-trade]");
        if (tab) { cur = tab.dataset.tab; renderTabs(section); fill(section, true); if (nearby) renderNearby(); }
        if (add) {
          try { state = await TorikUI.api("/api/trading/trades", { method: "POST", body: JSON.stringify({}) }); cur = state.added; renderTabs(section); fill(section, true); render(section); TorikUI.toast("Trade added: set its item, supply chests and hall, then Save"); }
          catch (err) { TorikUI.toast(err.message); }
        }
      };
      section.querySelector("#tr-remove-trade").onclick = async () => {
        const t = tradeNow(); if (!t || t.id === "main" || !confirm(`Remove the trade "${t.label}"?`)) return;
        try { state = await TorikUI.api(`/api/trading/trades/${t.id}/remove`, { method: "POST", body: "{}" }); cur = "main"; renderTabs(section); fill(section, true); render(section); TorikUI.toast("Trade removed"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      const f = section.querySelector("#tr-settings");
      f.profession.onchange = () => suggest(section);
      section.querySelector("#tr-suggest").onclick = e => { const a = e.target.closest("[data-item]"); if (!a) return; e.preventDefault(); f.inputItem.value = a.dataset.item; f.inputItem.focus(); };
      f.onsubmit = async e => {
        e.preventDefault();
        try {
          const supplyChests = f.supplyChests.value.split(/\n+/).map(s => s.trim()).filter(Boolean).map((s, i) => parseXyz(s, `Supply chest line ${i + 1}`));
          state = await TorikUI.api("/api/trading/config", { method: "PUT", body: JSON.stringify({
            trade: cur, name: f.tradeName.value, useStorage: f.useStorage.checked, whenOut: f.whenOut.value, craftWaitMinutes: Number(f.craftWaitMinutes.value), profession: f.profession.value, inputItem: f.inputItem.value, supplyChests, cycleMinutes: Number(f.cycleMinutes.value),
            emeraldTarget: f.emeraldTarget.value, emeraldChestName: f.emeraldChestName.value, emeraldChest: parseXyz(f.emeraldChest.value, "Emerald chest"),
            hallSpot: parseXyz(f.hallSpot.value, "Villager hall spot"), searchRadius: Number(f.searchRadius.value), fenceMargin: Number(f.fenceMargin.value), maxVillagers: Number(f.maxVillagers.value),
            freeSlots: Number(f.freeSlots.value), maxRefills: Number(f.maxRefills.value), recheckMinutes: Number(f.recheckMinutes.value), fillPercent: Number(f.fillPercent.value), autoFindSupply: f.autoFindSupply.checked, findRadius: Number(f.findRadius.value), returnLeftovers: f.returnLeftovers.checked }) });
          document.activeElement?.blur?.(); render(section); fill(section, true); TorikUI.toast("Settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      };
      // Chests around the bot. Supply chests already in the list (either half of a double
      // chest) aren't shown, and Add saves right away and takes the row off the list.
      let nearby = null;
      const supplyLines = () => f.supplyChests.value.split(/\n+/).map(x => x.trim()).filter(Boolean);
      const isSupply = c => { const have = new Set(supplyLines().map(l => l.split(/[\s,]+/).join(" "))); return have.has(xyz(c)) || (c.other && have.has(xyz(c.other))); };
      function renderNearby() {
        if (!nearby) return;
        const { esc } = TorikUI, r = nearby;
        const v = Object.entries(r.villagers).map(([k, n]) => `${n} ${esc(k)}`).join(", ") || "none";
        const list = r.containers.filter(c => !isSupply(c));
        const added = r.containers.length - list.length;
        section.querySelector("#tr-nearby").innerHTML = `<p class="muted">Bot stands at <b>${xyz(r.position)}</b> <button class="action" type="button" data-hall="${xyz(r.position)}">Use as hall spot</button></p>
          <p class="muted">Villagers within 48 blocks: ${v}</p>
          ${list.length ? `<p class="muted">Chests within 16 blocks${added ? ` (${added} already supply chests, not shown)` : ""}: <button class="button" type="button" data-supply-all>Add all ${list.length} as supply chests</button></p>${list.map(c => `<div class="muted" style="margin:3px 0">${xyz(c)} · ${c.double ? "double chest" : esc(c.block || "")} · ${c.distance} blocks <button class="action" type="button" data-supply="${xyz(c)}">Add as supply chest</button> <button class="action" type="button" data-emerald="${xyz(c)}">Use as emerald chest</button></div>`).join("")}`
            : `<p class="muted">${r.containers.length ? `All ${r.containers.length} chests within 16 blocks are supply chests of this trade already.` : "No chests within 16 blocks."}</p>`}`;
      }
      async function addSupply(list) {
        try {
          const lines = supplyLines();
          for (const c of list) if (!lines.includes(c)) lines.push(c);
          const supplyChests = lines.map((l, i) => parseXyz(l, `Supply chest line ${i + 1}`));
          state = await TorikUI.api("/api/trading/config", { method: "PUT", body: JSON.stringify({ trade: cur, supplyChests }) });
          f.supplyChests.value = (tradeNow().supplyChests || []).map(xyz).join("\n");
          render(section); renderNearby();
          TorikUI.toast(list.length > 1 ? `Added ${list.length} supply chests` : "Supply chest added and saved");
        } catch (err) { TorikUI.toast(err.message); }
      }
      section.querySelector("#tr-look").onclick = async () => {
        const id = section.querySelector("#tr-helper-bot").value; if (!id) return TorikUI.toast("No bot in game");
        try { nearby = await TorikUI.api(`/api/trading/${id}/nearby`); renderNearby(); } catch (err) { TorikUI.toast(err.message); }
      };
      f.supplyChests.addEventListener("input", renderNearby);
      section.querySelector("#tr-nearby").onclick = e => {
        const s = e.target.closest("[data-supply]"), all = e.target.closest("[data-supply-all]"), em = e.target.closest("[data-emerald]"), h = e.target.closest("[data-hall]");
        if (s) addSupply([s.dataset.supply]);
        if (all) addSupply(nearby.containers.filter(c => !isSupply(c)).map(xyz));
        if (em) f.emeraldChest.value = em.dataset.emerald;
        if (h) f.hallSpot.value = h.dataset.hall;
        if (em || h) { (em ? f.emeraldChest : f.hallSpot).focus(); TorikUI.toast("Filled in. Press Save settings to keep it."); }
      };
    },
    onShow(section) {
      load(section).catch(err => TorikUI.toast(err.message));
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); load(section).catch(() => {}); }, 3000);
    }
  });

  // The Trading menu on a trading bot's own page (the "trading" role).
  function renderBot(section, b) {
    const el = section.querySelector("#tb-body");
    if (!b) { el.innerHTML = '<p class="muted">Not found.</p>'; return; }
    el.innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>Emerald trading</b></div><p class="muted">${line(b)}</p>${problems(b)}</div>
      <div class="bot-actions">${controls(b)}</div></div>
      <p class="muted">Villager type, trade, chests and timer are on the <a href="/trading" style="color:#9fdcb0">Emerald trading</a> page.</p>`;
  }
  TorikUI.registerPage({
    id: "trading-bot", plugin: "trading", title: "Trading", scope: "role", role: "trading", roleLabel: "Trading",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">JOB</p><h2>Trading</h2></div></div><div id="tb-body"></div>`;
      section.addEventListener("click", e => onBotClick(null, e));
    },
    onShow(section, { bot }) {
      const refresh = () => TorikUI.api("/api/trading").then(r => { state = r; renderBot(section, r.bots.find(b => b.id === bot.id)); }).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });
})();
