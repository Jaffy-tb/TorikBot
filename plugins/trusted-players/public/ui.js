// Trusted players page. Loaded by TorikBot before the dashboard script.
(function () {
  const PAGE = "trusted-players";
  let state = { players: [], config: null };

  function render(section) {
    const { esc } = TorikUI;
    const c = state.config || {};
    section.querySelector("#tp-list").innerHTML = state.players.length
      ? state.players.map(p => `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(p.name)}</b>${p.bot ? ' <span class="pill" style="display:inline-block;margin-left:6px;padding:1px 8px;border-radius:999px;background:#24432f;color:#9fe0b0;font-size:11px;font-weight:700;letter-spacing:.05em">BOT</span>' : ""}</div>${p.note && !p.bot ? `<p class="muted">${esc(p.note)}</p>` : ""}<p class="muted">Added ${esc(p.added_at)}</p></div><div class="bot-actions"><button class="action danger" data-remove="${esc(p.name)}">Remove</button></div></div>`).join("")
      : '<p class="muted">No trusted players yet. Add one below.</p>';
    const f = section.querySelector("#tp-settings");
    f.tpaMessages.value = (c.tpaMessages || []).join("\n");
    f.acceptCommand.value = c.acceptCommand || "";
    f.denyUntrusted.checked = !!c.denyUntrusted;
    f.denyCommand.value = c.denyCommand || "";
    f.alertUntrusted.checked = !!c.alertUntrusted;
    f.alertCooldownSeconds.value = c.alertCooldownSeconds ?? 120;
    f.autoTrustBots.checked = c.autoTrustBots !== false;
  }

  async function load(section) {
    state = await TorikUI.api("/api/trusted-players");
    render(section);
  }

  TorikUI.registerPage({
    id: PAGE,
    plugin: PAGE,
    title: "Trusted players",
    label: "Trusted players",
    scope: "global",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Trusted players</h2></div></div>
        <p class="muted">Every bot auto-accepts teleport requests from these players, and stays quiet when they come near. Anyone else who enters a bot's render distance shows up as an alert in that bot's console.</p>
        <div id="tp-list" class="bot-list"></div>
        <h3>Add a trusted player</h3>
        <form id="tp-add" class="bot-form">
          <label>Minecraft username<input name="name" required maxlength="16" pattern="[A-Za-z0-9_]{1,16}" placeholder="Steve"></label>
          <label>Note (optional)<input name="note" maxlength="100" placeholder="Base mate"></label>
          <div><button class="button" type="submit">Add</button></div>
        </form>
        <h3>Settings</h3>
        <form id="tp-settings" class="bot-form">
          <label style="grid-column:1/-1">TPA request messages, one per line. Put {player} where the name goes.<textarea name="tpaMessages" rows="3" style="background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit"></textarea></label>
          <label>Accept command<input name="acceptCommand" maxlength="100"></label>
          <label class="inline"><input name="alertUntrusted" type="checkbox"> Alert when an untrusted player comes near</label>
          <label>Alert again for the same player after (seconds)<input name="alertCooldownSeconds" type="number" min="0" max="3600"></label>
          <label class="inline"><input name="autoTrustBots" type="checkbox"> Trust all TorikBot bots automatically, now and new ones (tagged BOT). A bot you remove comes back while this is on.</label>
          <label class="inline"><input name="denyUntrusted" type="checkbox"> Deny TPA requests from untrusted players</label>
          <label>Deny command<input name="denyCommand" maxlength="100"></label>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>`;
      section.querySelector("#tp-add").onsubmit = async e => {
        e.preventDefault();
        const f = e.target;
        try {
          state = await TorikUI.api("/api/trusted-players", { method: "POST", body: JSON.stringify({ name: f.name.value, note: f.note.value }) });
          f.reset(); render(section); TorikUI.toast("Player trusted");
        } catch (err) { TorikUI.toast(err.message); }
      };
      section.querySelector("#tp-list").onclick = async e => {
        const name = e.target.closest("[data-remove]")?.dataset.remove;
        if (!name || !confirm(`Stop trusting ${name}?`)) return;
        try { state = await TorikUI.api("/api/trusted-players/" + encodeURIComponent(name), { method: "DELETE" }); render(section); TorikUI.toast("Removed " + name); }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.querySelector("#tp-settings").onsubmit = async e => {
        e.preventDefault();
        const f = e.target;
        try {
          state = await TorikUI.api("/api/trusted-players/config", { method: "PUT", body: JSON.stringify({
            tpaMessages: f.tpaMessages.value.split("\n"),
            acceptCommand: f.acceptCommand.value,
            denyUntrusted: f.denyUntrusted.checked,
            denyCommand: f.denyCommand.value,
            alertUntrusted: f.alertUntrusted.checked, autoTrustBots: f.autoTrustBots.checked,
            alertCooldownSeconds: Number(f.alertCooldownSeconds.value)
          }) });
          render(section); TorikUI.toast("Settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      };

    },
    onShow(section) { load(section).catch(err => TorikUI.toast(err.message)); }
  });
})();
