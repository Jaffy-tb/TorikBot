// Ride pages. Loaded by TorikBot before the dashboard script.
(function () {
  let timer = null, botTimer = null;
  const line = b => b.seat ? `Sitting in a ${b.seat}` : b.busy ? "Getting in…" : (b.note || (b.keep ? "Will sit down when a vehicle is free" : "Standing"));
  const buttons = (b, disabled) => `
    <button class="button" data-act="sit" data-id="${b.id}" ${disabled || b.seat ? "disabled" : ""}>Sit now</button>
    <button class="button" data-act="keep" data-id="${b.id}" ${disabled || b.keep ? "disabled" : ""}>Keep seated</button>
    <button class="action danger" data-act="stand" data-id="${b.id}" ${!b.keep && !b.seat ? "disabled" : ""}>Stand up</button>`;
  function card(b) {
    const { esc } = TorikUI;
    return `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b> <span class="muted">· ${esc(b.status)}${b.keep ? " · keep seated" : ""}</span></div>
      <p class="muted">${b.storageBot ? "Storage bot (can't sit)" : esc(line(b))}</p></div><div class="bot-actions">${buttons(b, b.storageBot)}</div></div>`;
  }
  function wire(section, after) {
    section.addEventListener("click", async e => {
      const btn = e.target.closest("[data-act]"); if (!btn) return;
      btn.disabled = true;
      try { const r = await TorikUI.api(`/api/ride/${btn.dataset.id}/${btn.dataset.act}`, { method: "POST", signal: AbortSignal.timeout(60000) }); after(r); }
      catch (err) { TorikUI.toast(err.message); btn.disabled = false; }
    });
  }

  TorikUI.registerPage({
    id: "ride-bot", plugin: "ride", title: "Ride", scope: "role", role: "riding", roleLabel: "Riding",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Ride</h2></div></div><div id="rb-body"></div><p class="muted">Search radius and retry time are on the <a href="/ride" style="color:#9fdcb0">Ride page</a>.</p>`;
      wire(section, r => show(section, r));
    },
    onShow(section, { bot }) {
      section.dataset.bot = bot.id;
      const refresh = () => TorikUI.api("/api/ride").then(r => show(section, r)).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });
  function show(section, r) {
    const b = r.bots.find(x => String(x.id) === section.dataset.bot);
    section.querySelector("#rb-body").innerHTML = b ? card(b) : "";
  }

  TorikUI.registerPage({
    id: "ride", plugin: "ride", title: "Ride", label: "Ride", scope: "global",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Ride</h2></div></div>
        <p class="muted">Bots get into a nearby minecart or boat and sit there, for example to load a flying machine. Empty vehicles are picked first, then the nearest. <b>Keep seated</b> gets back in after the bot is knocked out, dies or reconnects.</p>
        <div id="rd-bots" class="bot-list"></div>
        <h3>Settings</h3>
        <form id="rd-settings" class="bot-form">
          <label>Look for vehicles within (blocks)<input name="radius" type="number" min="2" max="64"></label>
          <label>Keep seated: try again after (seconds)<input name="retrySeconds" type="number" min="3" max="600"></label>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>`;
      const render = r => {
        section.querySelector("#rd-bots").innerHTML = r.bots.map(card).join("") || '<p class="muted">No bots yet.</p>';
        const f = section.querySelector("#rd-settings");
        if (!f.contains(document.activeElement)) { f.radius.value = r.config.radius; f.retrySeconds.value = r.config.retrySeconds; }
      };
      section._render = render;
      wire(section, render);
      section.querySelector("#rd-settings").onsubmit = async e => {
        e.preventDefault(); const f = e.target;
        try { render(await TorikUI.api("/api/ride-config", { method: "PUT", body: JSON.stringify({ radius: Number(f.radius.value), retrySeconds: Number(f.retrySeconds.value) }) })); TorikUI.toast("Settings saved"); }
        catch (err) { TorikUI.toast(err.message); }
      };
    },
    onShow(section) {
      const refresh = () => TorikUI.api("/api/ride").then(section._render).catch(() => {});
      refresh(); clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); refresh(); }, 3000);
    }
  });
})();
