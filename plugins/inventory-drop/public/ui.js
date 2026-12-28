// Drop inventory page. Loaded by TorikBot before the dashboard script.
(function () {
  let state = null, timer = null;
  const MODES = { auto: "Chest, else trusted player", chest: "Chest only", player: "Trusted player only" };
  // The drop mode picked per bot. The list is redrawn every 3 s, so the choice is kept here
  // (and in the browser) instead of in the select itself.
  const modes = (() => { try { return JSON.parse(localStorage.getItem("torik-drop-modes") || "{}"); } catch { return {}; } })();
  const modeOf = id => modes[id] || "auto";
  const BASE_JOBS = { storage: "Storage", fishing: "Fishing", gathering: "Gathering" };
  let JOBS = BASE_JOBS;   // plus jobs other plugins registered (Mob farm, ...), from the server
  const STEP = { waiting: "waiting its turn", going: "dumping now…", done: "done, back to its job", partial: "done, but some items didn't fit", failed: "failed", skipped: "skipped", cancelled: "not done (stopped)" };
  // Dump all bots: the button, and one line per bot while it runs (and after it finishes).
  function renderQueue(section) {
    const { esc } = TorikUI, q = state.dumpAll, el = section.querySelector("#id-all-status");
    const busy = q && !q.finished;
    section.querySelector("#id-all-go").disabled = !!busy;
    section.querySelector("#id-all-stop").hidden = !busy || q.cancelled;
    el.innerHTML = q ? `<p class="muted">${busy ? (q.cancelled ? "Stopping after the bot that's dumping now…" : "Running, one bot at a time:") : `Finished ${new Date(q.finished).toLocaleTimeString()}:`}</p>
      <ul style="margin:4px 0 0 18px">${q.list.map(e => `<li><b>${esc(e.name)}</b>${e.job ? ` <span class="muted">(${esc(JOBS[e.job] || e.job)})</span>` : ""}: ${esc(STEP[e.status] || e.status)}${e.message && e.status !== "waiting" && e.status !== "going" ? ` <span class="muted">· ${esc(e.message)}</span>` : ""}</li>`).join("")}</ul>` : "";
  }

  function render(section) {
    const { esc } = TorikUI;
    const c = state.config;
    JOBS = { ...BASE_JOBS, ...(state.jobLabels || {}) };
    section.querySelector("#id-warn").hidden = state.trustedPlugin;
    section.querySelector("#id-bots").innerHTML = state.bots.length ? state.bots.map(b => `
      <div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b></div>
        <p class="muted">Job: ${esc(JOBS[b.job] || "none")} · ${b.inWorld ? `${b.items} items in inventory` : esc(b.status)}${b.running === "home" ? " · on a home trip…" : b.running ? " · dropping now…" : ""}</p></div>
        <div class="bot-actions"><select data-mode="${b.id}">${Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${modeOf(b.id) === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>
        <button class="button" data-drop="${b.id}" ${b.inWorld && !b.running ? "" : "disabled"}>Drop inventory</button>
        ${b.storageBot ? "" : `<button class="button secondary" data-home="${b.id}" ${b.inWorld && !b.running ? "" : "disabled"} title="Go home (or to the home spot), put the inventory in the dump chest${b.job === "fishing" ? ", keep the fishing rod, then go back to fishing" : b.job === "gathering" ? ", keep tools, then go back to gathering" : b.job ? `, keep tools, then go back to ${JOBS[b.job] || b.job}` : ""}">Send home &amp; dump</button>`}</div></div>`).join("")
      : '<p class="muted">No bots yet.</p>';
    renderKeep(section);
    renderQueue(section);
    const f = section.querySelector("#id-settings");
    if (!f.contains(document.activeElement)) {
      f.radius.value = c.radius; f.keepFood.checked = c.keepFood; f.skipStorageChests.checked = c.skipStorageChests;
      f.whisperEnabled.checked = c.whisperEnabled; f.whisperCommand.value = c.whisperCommand;
    }
    const h = section.querySelector("#id-home");
    if (!h.contains(document.activeElement)) {
      for (const r of h.querySelectorAll('[name="tripMethod"]')) r.checked = r.value === c.tripMethod;
      h.homeCommand.value = c.homeCommand; h.rtpCommand.value = c.rtpCommand ?? "/rtp"; h.tripWaitSeconds.value = c.tripWaitSeconds; h.autoWhenFull.checked = c.autoWhenFull;
      h.onlyNamedChest.checked = c.onlyNamedChest !== false; h.dumpChestName.value = c.dumpChestName || "dumpchest";
      h.hx.value = c.homeSpot?.x ?? ""; h.hy.value = c.homeSpot?.y ?? ""; h.hz.value = c.homeSpot?.z ?? "";
      h.posBot.innerHTML = state.bots.filter(b => b.inWorld).map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("");
    }
  }
  // "Never drop" list: chips with a remove button, plus one-click adds from what the bots carry now.
  function renderKeep(section) {
    const { esc } = TorikUI;
    const keep = state.config.keepItems || [];
    section.querySelector("#id-keep-list").innerHTML = keep.length
      ? keep.map(k => `<button type="button" class="action" data-unkeep="${esc(k)}" title="Remove: this item will be dropped again">${esc(k)} ✕</button>`).join("")
      : '<span class="muted">Nothing yet. Everything is dropped (except food, if Keep food is on).</span>';
    const kept = name => (keep || []).some(p => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(name));
    const carried = new Map();
    for (const b of state.bots) for (const i of b.inventory || []) if (!kept(i.name)) carried.set(i.name, { label: i.label, count: (carried.get(i.name)?.count || 0) + i.count });
    section.querySelector("#id-keep-carried").innerHTML = carried.size
      ? '<span class="muted">In the bots\' inventories now, click to keep:</span> ' + [...carried].sort((a, b) => a[1].label.localeCompare(b[1].label))
          .map(([n, v]) => `<button type="button" class="action" data-keep="${esc(n)}" title="${esc(n)}">+ ${esc(v.label)} <span class="muted">×${v.count}</span></button>`).join("")
      : "";
  }
  async function saveKeep(section, list) {
    try { state = await TorikUI.api("/api/inventory-drop/config", { method: "PUT", body: JSON.stringify({ keepItems: list }) }); render(section); return true; }
    catch (err) { TorikUI.toast(err.message); return false; }
  }
  let itemsLoaded = false;
  async function loadItemNames(section) {
    if (itemsLoaded) return;
    const { items } = await TorikUI.api("/api/inventory-drop/items");
    if (!items.length) return;  // no bot online yet: try again next time
    itemsLoaded = true;
    section.querySelector("#id-keep-names").innerHTML = items.map(i => `<option value="${TorikUI.esc(i.name)}">${TorikUI.esc(i.label)}</option>`).join("");
  }
  async function load(section) { state = await TorikUI.api("/api/inventory-drop"); render(section); }

  TorikUI.registerPage({
    id: "inventory-drop", plugin: "inventory-drop", title: "Drop inventory", label: "Drop inventory", scope: "global",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Drop inventory</h2></div></div>
        <p class="muted">Empties a bot's inventory into a chest, trapped chest or barrel close to it. If there isn't one, or they fill up, the bot walks to a trusted player it can see and drops the rest at their feet. A trusted player can also whisper the command to a bot to have it come over and drop everything.</p>
        <p id="id-warn" class="muted" hidden>The Trusted players plugin isn't installed, so only chests can be used.</p>
        <h3>Dump all bots</h3>
        <p class="muted">Every bot in the world takes its turn, one at a time: it pauses its job, goes home, puts everything in the dump chest except what its job needs (fishing rod for fishing; tools and armour for gathering), then goes back to its job. Bots without a job stay home. The storage bot is left out, because its job is sorting the dump chest.</p>
        <div style="display:flex;gap:8px;margin:8px 0"><button class="button" type="button" id="id-all-go">Dump all bots</button><button class="button secondary" type="button" id="id-all-stop" hidden>Stop after this bot</button></div>
        <div id="id-all-status" style="margin-bottom:18px"></div>
        <h3>Bots</h3>
        <div id="id-bots" class="bot-list"></div>
        <h3>Never drop these items</h3>
        <p class="muted">Items on this list stay in the bot's inventory, whether the drop comes from the button or a whisper. Use item ids like <code>diamond_sword</code>, or <code>*</code> as a wildcard, like <code>*_pickaxe</code> or <code>*shulker_box</code>.</p>
        <div id="id-keep-list" style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0"></div>
        <form id="id-keep-add" style="display:flex;gap:8px;margin:8px 0;max-width:520px"><input name="item" list="id-keep-names" placeholder="Item id, e.g. totem_of_undying" maxlength="64" style="flex:1" autocomplete="off"><button class="button" type="submit">Keep</button></form>
        <datalist id="id-keep-names"></datalist>
        <div id="id-keep-carried" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0 18px"></div>
        <h3>Send home &amp; dump</h3>
        <p class="muted">The bot goes home, finds the dump chest there and puts its inventory in. It keeps food (if Keep food is on) and the items above. Fishing bots also keep their fishing rod and their junk-list items (they throw those away), and go back to fishing afterwards. Gathering bots keep their tools and use the home settings on the Gathering page.</p>
        <form id="id-home" class="bot-form">
          <label class="inline"><input type="radio" name="tripMethod" value="home"> Use the home command</label>
          <label>Home command<input name="homeCommand" maxlength="100" placeholder="/home"></label>
          <label>Wait for the teleport (seconds)<input name="tripWaitSeconds" type="number" min="0" max="120"></label>
          <label>If the home command doesn't go through, first run (empty = don't)<input name="rtpCommand" maxlength="100" placeholder="/rtp"></label>
          <label class="inline"><input type="radio" name="tripMethod" value="walk"> Walk to a spot I choose</label>
          <label>Home spot (x y z), near the Drop-Off chest. Also used if the home command doesn't work.
            <span style="display:flex;gap:6px"><input name="hx" type="number" placeholder="x"><input name="hy" type="number" placeholder="y"><input name="hz" type="number" placeholder="z"></span></label>
          <label>Use the position of <span style="display:flex;gap:6px"><select name="posBot"></select><button class="button secondary" type="button" id="id-home-pos">Use position</button></span></label>
          <label class="inline"><input name="onlyNamedChest" type="checkbox"> Dump ONLY into the chest named</label>
          <label>Dump chest name (the bot reads each chest's name when it opens it, and never puts anything in a chest with another name. Off: the storage network's Drop-Off chests)<input name="dumpChestName" maxlength="50" placeholder="dumpchest"></label>
          <label class="inline"><input name="autoWhenFull" type="checkbox"> Auto dump: fishing and gathering bots go home and dump by themselves when the inventory is full, then go back to their job (fishing junk is thrown away first)</label>
          <div><button class="button" type="submit">Save</button></div>
        </form>
        <h3>Settings</h3>
        <form id="id-settings" class="bot-form">
          <label>Look for chests within (blocks)<input name="radius" type="number" min="1" max="32"></label>
          <label class="inline"><input name="keepFood" type="checkbox"> Keep food</label>
          <label class="inline"><input name="skipStorageChests" type="checkbox"> Storage bot: never use registered storage chests</label>
          <label class="inline"><input name="whisperEnabled" type="checkbox"> Trusted players can whisper a bot to drop</label>
          <label>Whisper command<input name="whisperCommand" maxlength="32"></label>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>`;
      section.querySelector("#id-bots").addEventListener("click", async e => {
        const id = e.target.closest("[data-home]")?.dataset.home;
        if (!id) return;
        try { const r = await TorikUI.api(`/api/inventory-drop/${id}/home`, { method: "POST" }); state = r; render(section); TorikUI.toast(r.message); }
        catch (err) { TorikUI.toast(err.message); }
      });
      section.querySelector("#id-all-go").onclick = async () => {
        try { const r = await TorikUI.api("/api/inventory-drop/dump-all", { method: "POST" }); state = r; render(section); TorikUI.toast(r.message); }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.querySelector("#id-all-stop").onclick = async () => {
        try { const r = await TorikUI.api("/api/inventory-drop/dump-all/cancel", { method: "POST" }); state = r; render(section); TorikUI.toast(r.message); }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.querySelector("#id-home-pos").onclick = async () => {
        const h = section.querySelector("#id-home"), id = h.posBot.value; if (!id) return TorikUI.toast("No bot is in game");
        try { const p = await TorikUI.api(`/api/inventory-drop/${id}/position`); h.hx.value = p.x; h.hy.value = p.y; h.hz.value = p.z; TorikUI.toast("Position filled in; press Save"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.querySelector("#id-home").onsubmit = async e => {
        e.preventDefault(); const h = e.target;
        try {
          state = await TorikUI.api("/api/inventory-drop/config", { method: "PUT", body: JSON.stringify({
            tripMethod: h.querySelector('[name="tripMethod"]:checked')?.value || "home", homeCommand: h.homeCommand.value, rtpCommand: h.rtpCommand.value,
            tripWaitSeconds: Number(h.tripWaitSeconds.value), autoWhenFull: h.autoWhenFull.checked,
            onlyNamedChest: h.onlyNamedChest.checked, dumpChestName: h.dumpChestName.value,
            homeSpot: { x: h.hx.value, y: h.hy.value, z: h.hz.value } }) });
          render(section); TorikUI.toast("Home trip settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      };
      section.querySelector("#id-bots").onclick = async e => {
        const id = e.target.closest("[data-drop]")?.dataset.drop;
        if (!id) return;
        const mode = section.querySelector(`[data-mode="${id}"]`).value;
        try { const r = await TorikUI.api("/api/inventory-drop/" + id, { method: "POST", body: JSON.stringify({ mode }) }); state = r; render(section); TorikUI.toast(r.message); }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.querySelector("#id-bots").addEventListener("change", e => {
        const id = e.target.dataset?.mode; if (!id) return;
        modes[id] = e.target.value; try { localStorage.setItem("torik-drop-modes", JSON.stringify(modes)); } catch {}
      });
      section.querySelector("#id-keep-list").onclick = e => {
        const k = e.target.closest("[data-unkeep]")?.dataset.unkeep; if (!k) return;
        saveKeep(section, state.config.keepItems.filter(x => x !== k)).then(ok => ok && TorikUI.toast(`${k} will be dropped again`));
      };
      section.querySelector("#id-keep-carried").onclick = e => {
        const k = e.target.closest("[data-keep]")?.dataset.keep; if (!k) return;
        saveKeep(section, [...state.config.keepItems, k]).then(ok => ok && TorikUI.toast(`${k} will be kept`));
      };
      section.querySelector("#id-keep-add").onsubmit = async e => {
        e.preventDefault(); const input = e.target.item; const k = input.value.trim().toLowerCase().replace(/^minecraft:/, "");
        if (!k) return;
        if (await saveKeep(section, [...state.config.keepItems, k])) { input.value = ""; TorikUI.toast(`${k} will be kept`); }
      };
      section.querySelector("#id-settings").onsubmit = async e => {
        e.preventDefault(); const f = e.target;
        try {
          state = await TorikUI.api("/api/inventory-drop/config", { method: "PUT", body: JSON.stringify({
            radius: Number(f.radius.value), keepFood: f.keepFood.checked, skipStorageChests: f.skipStorageChests.checked,
            whisperEnabled: f.whisperEnabled.checked, whisperCommand: f.whisperCommand.value }) });
          render(section); TorikUI.toast("Settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      };
    },
    onShow(section) {
      load(section).then(() => loadItemNames(section)).catch(err => TorikUI.toast(err.message));
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); load(section).catch(() => {}); }, 3000);
    }
  });
})();
