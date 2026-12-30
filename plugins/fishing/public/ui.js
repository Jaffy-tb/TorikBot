// Fishing page. Loaded by TorikBot before the dashboard script.
(function () {
  let state = null, timer = null;
  const MODE = { auto: "Auto fish", afk: "Server AFK fish" };

  function render(section) {
    const { esc } = TorikUI, c = state.config;
    section.querySelector("#fi-bots").innerHTML = state.bots.length ? state.bots.map(b => {
      const f = b.fishing;
      const line = b.mode
        ? `${MODE[b.mode]} · ${esc(f?.detail || f?.status || "waiting for the bot to connect")}${b.mode === "auto" && f ? ` · ${f.catches} caught` : ""}${f?.junkTossed ? ` · ${f.junkTossed} junk tossed` : ""}`
        : b.storageBot ? "Storage bot (can't fish)" : (b.hasRod === false ? "No fishing rod in the inventory" : "Not fishing");
      const controls = b.mode
        ? `<button class="action danger" data-stop="${b.id}">Stop</button>`
        : `<button class="button" data-start="${b.id}" data-mode="auto" ${b.storageBot ? "disabled" : ""}>Auto fish</button><button class="button" data-start="${b.id}" data-mode="afk" ${b.storageBot ? "disabled" : ""}>AFK fish</button>`;
      return `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b> <span class="muted">· ${esc(b.status)}</span></div><p class="muted">${line}</p></div><div class="bot-actions">${controls}</div></div>`;
    }).join("") : '<p class="muted">No bots yet.</p>';
    const f = section.querySelector("#fi-settings");
    if (!f.contains(document.activeElement)) {
      f.warpCommand.value = c.warpCommand; f.warpWaitSeconds.value = c.warpWaitSeconds; f.searchRadius.value = c.searchRadius; f.walkTimeoutSeconds.value = c.walkTimeoutSeconds;
      f.checkSeconds.value = c.checkSeconds; f.biteTimeoutSeconds.value = c.biteTimeoutSeconds; f.recastIfNoBobber.checked = c.recastIfNoBobber;
      f.junkItems.value = (c.junkItems || []).map(id => "minecraft:" + id).join("\n");
    }
  }
  async function load(section) { state = await TorikUI.api("/api/fishing"); render(section); }
  async function setMode(section, id, mode) {
    try { state = await TorikUI.api("/api/fishing/" + id, { method: "POST", body: JSON.stringify({ mode }) }); render(section); TorikUI.toast(mode ? `${MODE[mode]} started` : "Fishing stopped"); }
    catch (e) { TorikUI.toast(e.message); }
  }

  // The Fishing menu on a fishing bot's own page (the "fishing" role).
  let botTimer = null;
  function renderBot(section, b) {
    const { esc } = TorikUI;
    if (!b) { section.querySelector("#fb-body").innerHTML = '<p class="muted">This bot is not fishing.</p>'; return; }
    const f = b.fishing;
    section.querySelector("#fb-body").innerHTML = `
      <div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${b.mode ? MODE[b.mode] : "Not fishing"}</b></div>
        <p class="muted">${esc(f?.detail || f?.status || (b.mode ? "waiting for the bot to connect" : ""))}</p>
        ${b.mode === "auto" && f ? `<p class="muted">${f.catches} caught since it started</p>` : ""}
        ${f?.junkTossed ? `<p class="muted">${f.junkTossed} junk items tossed back</p>` : ""}
        ${b.hasRod === false ? '<p class="plugin-error">No fishing rod in the inventory</p>' : ""}</div>
        <div class="bot-actions">
          ${b.mode !== "auto" ? `<button class="button" data-bmode="auto">Switch to auto fish</button>` : ""}
          ${b.mode !== "afk" ? `<button class="button" data-bmode="afk">Switch to AFK fish</button>` : ""}
          ${b.mode ? `<button class="action danger" data-bmode="">Stop fishing</button>` : ""}
        </div></div>
      <p class="muted">Warp command, search distance and timings are shared by all bots: <a href="/fishing" style="color:#9fdcb0">Fishing settings</a>.</p>`;
  }
  TorikUI.registerPage({
    id: "fishing-bot", plugin: "fishing", title: "Fishing", scope: "role", role: "fishing", roleLabel: "Fishing",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Fishing</h2></div></div><div id="fb-body"></div>`;
      section.addEventListener("click", async e => {
        const btn = e.target.closest("[data-bmode]"); if (!btn) return;
        const id = section.dataset.bot, mode = btn.dataset.bmode || null;
        try { const r = await TorikUI.api("/api/fishing/" + id, { method: "POST", body: JSON.stringify({ mode }) }); renderBot(section, r.bots.find(b => String(b.id) === id)); TorikUI.toast(mode ? `${MODE[mode]} started` : "Fishing stopped"); }
        catch (err) { TorikUI.toast(err.message); }
      });
    },
    onShow(section, { bot }) {
      section.dataset.bot = bot.id;
      const refresh = () => TorikUI.api("/api/fishing").then(r => renderBot(section, r.bots.find(b => b.id === bot.id))).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });

  TorikUI.registerPage({
    id: "fishing", plugin: "fishing", title: "Fishing", label: "Fishing", scope: "global",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Fishing</h2></div></div>
        <p class="muted"><b>Auto fish</b>: the bot walks to the nearest open water and fishes, reeling in each bite. <b>Server AFK fish</b>: the bot runs the warp command, walks to the nearest open water, casts once, and the server's AFK fishing does the rest. Either keeps going after reconnects and restarts until you press Stop. The bot needs a fishing rod.</p>
        <div id="fi-bots" class="bot-list"></div>
        <h3>Settings</h3>
        <form id="fi-settings" class="bot-form">
          <label>AFK warp command<input name="warpCommand" maxlength="100"></label>
          <label>Wait after warping (seconds)<input name="warpWaitSeconds" type="number" min="1" max="60"></label>
          <label>Look for water within (blocks)<input name="searchRadius" type="number" min="4" max="64"></label>
          <label>Give up walking after (seconds)<input name="walkTimeoutSeconds" type="number" min="10" max="300"></label>
          <label>AFK: retry / check every (seconds)<input name="checkSeconds" type="number" min="15" max="3600"></label>
          <label>Auto: reel in if no bite after (seconds)<input name="biteTimeoutSeconds" type="number" min="20" max="600"></label>
          <label class="inline"><input name="recastIfNoBobber" type="checkbox"> AFK: recast if the line isn't in the water</label>
          <label style="grid-column:1/-1">Junk to throw back into the water: item IDs, one per line (like minecraft:rotten_flesh). The rod and items with a name, enchantments or data of their own are never thrown.<textarea name="junkItems" rows="4" style="background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit"></textarea></label>
          <div><button class="action" type="button" id="fi-common-junk">Add common fishing junk</button></div>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>`;
      section.querySelector("#fi-bots").onclick = e => {
        const start = e.target.closest("[data-start]"), stop = e.target.closest("[data-stop]");
        if (start) setMode(section, start.dataset.start, start.dataset.mode);
        if (stop) setMode(section, stop.dataset.stop, null);
      };
      section.querySelector("#fi-common-junk").onclick = () => {
        const f = section.querySelector("#fi-settings");
        const have = new Set(f.junkItems.value.split(/[\n,]+/).map(s => s.trim().toLowerCase().replace(/^minecraft:/, "")).filter(Boolean));
        for (const id of state.commonJunk || []) have.add(id);
        f.junkItems.value = [...have].map(id => "minecraft:" + id).join("\n");
        f.junkItems.focus();
        TorikUI.toast("Added common junk. Remove any you want to keep, then Save settings.");
      };
      section.querySelector("#fi-settings").onsubmit = async e => {
        e.preventDefault(); const f = e.target;
        try {
          state = await TorikUI.api("/api/fishing-config", { method: "PUT", body: JSON.stringify({
            warpCommand: f.warpCommand.value, warpWaitSeconds: Number(f.warpWaitSeconds.value), searchRadius: Number(f.searchRadius.value), walkTimeoutSeconds: Number(f.walkTimeoutSeconds.value),
            checkSeconds: Number(f.checkSeconds.value), biteTimeoutSeconds: Number(f.biteTimeoutSeconds.value), recastIfNoBobber: f.recastIfNoBobber.checked,
            junkItems: f.junkItems.value.split(/[\n,]+/) }) });
          render(section); TorikUI.toast("Settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      };
    },
    onShow(section) {
      load(section).catch(err => TorikUI.toast(err.message));
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); load(section).catch(() => {}); }, 3000);
    }
  });
})();
