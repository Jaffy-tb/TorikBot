// Controller page (Utility): Strict / Auto per bot, gathering requests, and the request list.
(function () {
  const inputStyle = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit";
  const statusText = { queued: "Waiting", running: "Working", done: "Done", failed: "Failed", cancelled: "Cancelled" };
  const kindText = { gather: "Gather", smelt: "Smelt", buy: "Buy" };
  let data = null, timer = null;

  function botRow(b) {
    const { esc } = TorikUI;
    const jobs = b.jobs.length ? b.jobs.map(j => `${esc(j.label)}${j.kind === "ongoing" ? "" : " <span class=\"muted\">(on demand)</span>"}`).join(", ") : `<span class="muted">none</span>`;
    const now = b.lease ? `${esc(b.lease.reason)} · ${esc(b.lease.stage)}${b.paused ? ` · ${esc(b.paused)} paused` : ""}${b.waiting ? ` · ${b.waiting} waiting` : ""}`
      : b.paused ? `going back to ${esc(b.paused)}` : `<span class="muted">${b.online ? "its own job" : "offline"}</span>`;
    return `<tr data-bot="${b.id}"><td><b>${esc(b.name)}</b>${b.storageBot ? ` <span class="muted">(storage bot)</span>` : ""}</td>
      <td><select data-mode style="${inputStyle}"><option value="strict" ${b.mode === "strict" ? "selected" : ""}>Strict</option><option value="auto" ${b.mode === "auto" ? "selected" : ""}>Auto</option></select></td>
      <td><label class="inline"><input type="checkbox" data-gather ${b.gatherRequests ? "checked" : ""} ${b.mode !== "auto" || b.storageBot ? "disabled" : ""}> takes them</label></td>
      <td>${jobs}</td><td>${now}</td></tr>`;
  }
  function requestRow(r) {
    const { esc } = TorikUI;
    const open = ["queued", "running"].includes(r.status);
    const chain = r.chain.length ? `<div class="muted">for ${esc(r.chain.join(" → "))}</div>` : r.origin ? `<div class="muted">for ${esc(r.origin)}</div>` : "";
    return `<tr><td>#${r.id}</td><td>${kindText[r.kind] || r.kind}</td><td><b>${esc(r.item)}</b>${chain}</td><td>${r.got} / ${r.count}</td>
      <td>${esc(statusText[r.status] || r.status)}</td><td class="muted">${esc(r.message || "")}</td>
      <td>${open ? `<button class="action danger" data-cancel="${r.id}">Cancel</button>` : r.status === "failed" || r.status === "cancelled" ? `<button class="action" data-retry="${r.id}">Send again</button>` : ""}</td></tr>`;
  }

  function render(section) {
    if (!data) return;
    section.querySelector("#ct-bots").innerHTML = data.bots.map(botRow).join("");
    section.querySelector("#ct-requests").innerHTML = data.requests.length ? data.requests.map(requestRow).join("") : `<tr><td colspan="7" class="muted">No requests yet.</td></tr>`;
    const msgs = data.messages || [];
    const { esc } = TorikUI;
    section.querySelector("#ct-messages").innerHTML = msgs.length ? msgs.map(m => `<tr><td>${esc(new Date(m.at).toLocaleTimeString())}</td><td>${esc(m.text)}</td><td>${m.delivered ? `${m.delivered} job${m.delivered === 1 ? "" : "s"}` : `<span class="muted">nobody</span>`}</td></tr>`).join("") : `<tr><td colspan="3" class="muted">No messages yet.</td></tr>`;
    const f = section.querySelector("#ct-settings");
    if (!f.dataset.touched) {
      const c = data.config;
      f.gatherWhere.value = c.gatherWhere; f.dumpFirst.checked = !!c.dumpFirst; f.roundToStack.checked = c.roundToStack !== false;
      for (const k of ["maxDepth", "cooldownMinutes", "gatherTimeoutMinutes", "smeltTimeoutMinutes", "resumeDelaySeconds", "deliveredGraceMinutes"]) f[k].value = c[k];
    }
  }

  TorikUI.registerPage({
    id: "controller", plugin: "controller", title: "Controller", label: "Controller", scope: "global", section: "utility",
    description: "Give a bot more than one job, and let jobs ask each other for items.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Controller</h2></div></div>
        <p class="muted"><b>Strict</b> bots do exactly the one job you gave them (a fisher always fishes) and never take requests. <b>Auto</b> bots can hold one ongoing job (Fishing, Gathering or Mob farm) plus any on-demand jobs (Crafting, Smelting, Gathering requests). When an on-demand job has work, the bot pauses its ongoing job, goes home and dumps (Drop inventory), does the work, then goes back.</p>
        <p class="muted">Give the jobs themselves on each job's page as usual (Fishing, Crafting, Smelting...). Here you only choose Strict or Auto, and which Auto bots go gathering when another job is short of something.</p>
        <table class="table"><thead><tr><th>Bot</th><th>Mode</th><th>Gathering requests</th><th>Jobs</th><th>Right now</th></tr></thead><tbody id="ct-bots"></tbody></table>

        <h3>Requests</h3>
        <p class="muted">Crafting asks for missing ingredients (a gathering bot mines blocks that drop them, or a smelting order makes them; the crafting bot buys the rest from the server's shop if you switched that on on the Crafting page). Smelting asks a gathering bot for coal when it runs out of fuel; its own keep/all rules never send anyone for their input, but a smelting order that crafting asked for may (raw iron for iron ingots). The same item is never asked for twice in one chain, and an item that just failed isn't asked for again during the cooldown.</p>
        <form id="ct-new" class="bot-form" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <label>Item<input name="item" placeholder="cobblestone" style="${inputStyle}"></label>
          <label>How many<input name="count" type="number" min="1" max="100000" value="64" style="${inputStyle}"></label>
          <label>How<select name="kind" style="${inputStyle}"><option value="">Pick for me</option><option value="gather">Gather</option><option value="smelt">Smelt</option><option value="buy">Buy</option></select></label>
          <button class="button" type="submit">Request</button>
          <button class="button secondary" type="button" id="ct-clear">Clear finished</button>
        </form>
        <table class="table"><thead><tr><th>#</th><th>What</th><th>Item</th><th>Got</th><th>Status</th><th></th><th></th></tr></thead><tbody id="ct-requests"></tbody></table>

        <h3>Messages between jobs</h3>
        <p class="muted">Jobs telling each other things, for example the anvil bot telling the librarian bot which books it took, so the librarian restocks that chest.</p>
        <table class="table"><thead><tr><th>When</th><th>Message</th><th>Heard by</th></tr></thead><tbody id="ct-messages"></tbody></table>

        <h3>Settings</h3>
        <form id="ct-settings" class="bot-form">
          <label>Gathering requests mine<select name="gatherWhere" style="${inputStyle}"><option value="rtp">after a random teleport (away from your base)</option><option value="job">at the bot's own Gathering spot</option></select></label>
          <label class="inline"><input type="checkbox" name="dumpFirst"> Auto bots go home and dump before a request</label>
          <label class="inline"><input type="checkbox" name="roundToStack"> Gathering requests get whole 64s (needing 1 cobblestone gathers 64)</label>
          <label>Longest request chain<input name="maxDepth" type="number" min="1" max="5" style="${inputStyle}"></label>
          <label>Don't ask again for a failed item for (minutes)<input name="cooldownMinutes" type="number" min="0" max="1440" style="${inputStyle}"></label>
          <label>Gathering request gives up after (minutes)<input name="gatherTimeoutMinutes" type="number" min="5" max="600" style="${inputStyle}"></label>
          <label>Smelting request gives up after (minutes)<input name="smeltTimeoutMinutes" type="number" min="5" max="1440" style="${inputStyle}"></label>
          <label>Wait before going back to the paused job (seconds)<input name="resumeDelaySeconds" type="number" min="0" max="120" style="${inputStyle}"></label>
          <label>Items a request just delivered count as on their way for (minutes)<input name="deliveredGraceMinutes" type="number" min="0" max="240" style="${inputStyle}"></label>
          <div style="grid-column:1/-1"><button class="button" type="submit">Save</button></div>
        </form>`;
      const api = async (url, method = "GET", body) => { data = await TorikUI.api(url, method === "GET" ? {} : { method, body: JSON.stringify(body || {}) }); render(section); return data; };
      section.addEventListener("change", async e => {
        const row = e.target.closest("tr[data-bot]"); if (!row) return;
        const id = row.dataset.bot;
        try {
          if (e.target.matches("[data-mode]")) { await api(`/api/controller/bots/${id}`, "PUT", { mode: e.target.value }); TorikUI.toast(e.target.value === "auto" ? "Auto bot: it can hold more jobs" : "Strict bot: one job only"); }
          if (e.target.matches("[data-gather]")) { await api(`/api/controller/bots/${id}`, "PUT", { gatherRequests: e.target.checked }); TorikUI.toast(e.target.checked ? "It takes gathering requests" : "No gathering requests"); }
        } catch (err) { TorikUI.toast(err.message); reload(); }
      });
      section.addEventListener("click", async e => {
        const rb = e.target.closest("[data-retry]");
        if (rb) { try { const r = await api(`/api/controller/requests/${rb.dataset.retry}/retry`, "POST"); TorikUI.toast(r.message || "Sent again"); } catch (err) { TorikUI.toast(err.message); } return; }
        const b = e.target.closest("[data-cancel]"); if (!b) return;
        try { await api(`/api/controller/requests/${b.dataset.cancel}/cancel`, "POST"); TorikUI.toast("Cancelled"); } catch (err) { TorikUI.toast(err.message); }
      });
      section.querySelector("#ct-clear").onclick = async () => { try { await api("/api/controller/requests/clear", "POST"); } catch (err) { TorikUI.toast(err.message); } };
      section.querySelector("#ct-new").onsubmit = async e => {
        e.preventDefault(); const f = e.target;
        try { const r = await api("/api/controller/requests", "POST", { item: f.item.value, count: Number(f.count.value), kind: f.kind.value || undefined }); TorikUI.toast(r.message || "Queued"); f.item.value = ""; }
        catch (err) { TorikUI.toast(err.message); }
      };
      const sf = section.querySelector("#ct-settings");
      sf.addEventListener("input", () => { sf.dataset.touched = "1"; });
      sf.onsubmit = async e => {
        e.preventDefault();
        const body = { gatherWhere: sf.gatherWhere.value, dumpFirst: sf.dumpFirst.checked, roundToStack: sf.roundToStack.checked };
        for (const k of ["maxDepth", "cooldownMinutes", "gatherTimeoutMinutes", "smeltTimeoutMinutes", "resumeDelaySeconds", "deliveredGraceMinutes"]) body[k] = Number(sf[k].value);
        try { delete sf.dataset.touched; await api("/api/controller/config", "PUT", body); TorikUI.toast("Saved"); } catch (err) { sf.dataset.touched = "1"; TorikUI.toast(err.message); }
      };
      async function reload() { try { await api("/api/controller"); } catch {} }
      section._reload = reload;
    },
    onShow(section) {
      section._reload();
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); if (!section.contains(document.activeElement) || document.activeElement.tagName === "BUTTON") section._reload(); }, 3000);
    }
  });
})();
