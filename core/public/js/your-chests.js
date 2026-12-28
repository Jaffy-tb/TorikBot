// Your chests: which chests the bots take from and put into when the storage plugin isn't used,
// and the home command when Drop inventory isn't. Loaded by /api/plugins.js only then.
(function () {
  const picks = window.torikPlugins.yourChests;
  const USES = [["take", "Take from"], ["put", "Put into"], ["both", "Take from and put into"], ["food", "Food for the bots"]];
  const inp = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:5px 8px;font:inherit";
  const page = { data: null, found: [], el: null, timer: null };
  const $ = s => page.el.querySelector(s), esc = s => TorikUI.esc(String(s ?? ""));
  const options = v => USES.map(([k, t]) => `<option value="${k}" ${k === v ? "selected" : ""}>${t}</option>`).join("");
  const post = (path, method, body) => TorikUI.api(`/api/your-chests${path}`, { method, body: JSON.stringify(body || {}) });
  const ago = t => { if (!t) return "not looked into yet"; const m = Math.round((Date.now() - Date.parse(t)) / 60000); return m < 1 ? "looked into just now" : m < 60 ? `looked into ${m} min ago` : m < 1440 ? `looked into ${Math.round(m / 60)} h ago` : `looked into ${Math.round(m / 1440)} d ago`; };

  const html = `
    <div class="section-head"><div><p class="eyebrow">CHESTS</p><h2>${picks ? "Your chests" : "Going home"}</h2></div></div>
    <div data-picks ${picks ? "" : "hidden"}>
      <p class="muted">Pick the chests your bots may use. Jobs take what they need from the ones marked <b>take from</b> and leave what they make in the ones marked <b>put into</b>. A bot looks inside by itself before it starts work. Want the bots to sort everything for you? Add the Storage plugin on the <a href="/plugins">Plugins page</a>; it carries on with these chests.</p>
      <p class="warn" data-missing hidden></p>
      <div class="plugin-list" data-list></div>
      <h3>Add chests</h3>
      <div class="plugin-upload">
        <p class="muted">Stand a bot near your chests and let it find them, or type where a chest is. A double chest counts as one.</p>
        <div class="upload-row"><select data-bot aria-label="Bot" style="${inp}"></select>
          <button class="button" type="button" data-act="find">Find chests near this bot</button>
          <button class="action" type="button" data-act="look">Look inside my chests now</button></div>
        <p class="muted" data-look aria-live="polite"></p>
        <div data-found></div>
        <form class="upload-row" data-add style="margin-top:12px">
          ${["x", "y", "z"].map(k => `<input name="${k}" type="number" placeholder="${k}" aria-label="${k}" required style="${inp};width:6em">`).join("")}
          <input name="name" maxlength="50" placeholder="Name (optional)" aria-label="Name" style="${inp}">
          <select name="use" aria-label="What for" style="${inp}">${options("both")}</select><button class="action" type="submit">Add</button></form>
      </div>
    </div>
    <div data-trip hidden><h3 ${picks ? "" : "hidden"}>Going home</h3>
      <form class="plugin-upload" data-config>
        <p class="muted">When a bot is far from the chests it uses this command, then puts its things into the nearest chest that takes them. Food, tools and armor stay with the bot.</p>
        <div class="upload-row"><label>Home command <input name="homeCommand" maxlength="100" placeholder="empty = none" style="${inp}"></label>
          <label class="inline"><input name="homeWhenFull" type="checkbox"> Go home when the inventory is full</label><button class="button" type="submit">Save</button></div>
      </form></div>`;

  function render() {
    const d = page.data; if (!d) return;
    const list = $("[data-list]");
    if (!list.contains(document.activeElement) || document.activeElement.tagName !== "SELECT") list.innerHTML = d.chests.map(c => `<article class="plugin-card"><div class="plugin-info"><div class="plugin-title"><b>${esc(c.name)}</b><small>${c.x}, ${c.y}, ${c.z}</small></div>
      <p class="muted">${c.lookedAt ? `${c.used}${c.slots ? ` of ${c.slots}` : ""} slots used, ` : ""}${ago(c.lookedAt)}</p><p class="muted" data-items="${c.id}" hidden></p></div>
      <div class="bot-actions"><select data-use="${c.id}" aria-label="What for" style="${inp}">${options(c.use)}</select>${c.lookedAt ? `<button class="action" type="button" data-show="${c.id}">What's inside</button>` : ""}<button class="action danger" type="button" data-remove="${c.id}">Remove</button></div></article>`).join("") || '<p class="muted">No chests yet.</p>';
    const uses = new Set(d.chests.map(c => c.use)), has = (...k) => k.some(x => uses.has(x));
    const missing = !has("take", "both") && !has("put", "both") ? "The bots have no chest to take from or put into yet." : !has("take", "both") ? "The bots have no chest to take from yet." : !has("put", "both") ? "The bots have no chest to put things into yet." : "";
    $("[data-missing]").hidden = !missing; $("[data-missing]").textContent = missing;
    const pick = $("[data-bot]"), keep = pick.value;
    if (document.activeElement !== pick) pick.innerHTML = d.bots.map(b => `<option value="${b.id}" ${b.online ? "" : "disabled"}>${esc(b.name)}${b.online ? "" : " (offline)"}</option>`).join("") || "<option value=\"\">No bots yet</option>";
    if ([...pick.options].some(o => o.value === keep && !o.disabled)) pick.value = keep;
    const run = d.looks[pick.value];
    $("[data-look]").textContent = !run ? "" : run.running ? "Looking into the chests…" : `Looked into ${run.looked} chest${run.looked === 1 ? "" : "s"}.${run.problems.length ? ` Not reached: ${run.problems.join("; ")}` : ""}`;
    $("[data-trip]").hidden = !d.homeTrip;
    const f = $("[data-config]");
    if (!f.contains(document.activeElement)) { f.elements.homeCommand.value = d.config.homeCommand; f.elements.homeWhenFull.checked = d.config.homeWhenFull; }
  }
  function renderFound(message) {
    $("[data-found]").innerHTML = page.found.length ? `<div class="plugin-list" style="margin-top:12px">${page.found.map((c, i) => `<div class="upload-row"><span style="min-width:14em">${c.double ? "Double chest" : c.block === "barrel" ? "Barrel" : "Chest"} at ${c.x}, ${c.y}, ${c.z}</span><select data-found-use="${i}" aria-label="What for" style="${inp}"><option value="">Don't use</option>${options("")}</select></div>`).join("")}</div>
      <div class="upload-row" style="margin-top:12px"><button class="button" type="button" data-act="add-found">Add the chosen chests</button></div>` : message ? `<p class="muted">${esc(message)}</p>` : "";
  }
  const load = async () => { page.data = await TorikUI.api("/api/your-chests"); render(); };
  const run = fn => async e => { try { await fn(e); } catch (err) { TorikUI.toast(err.message); } };

  TorikUI.registerPage({
    id: "your-chests", title: picks ? "Your chests" : "Going home", scope: "global", section: picks ? undefined : "utility",
    description: "The home command the bots use to bring things home.",
    mount(section) {
      page.el = section; section.innerHTML = html;
      section.addEventListener("click", run(async e => {
        const b = e.target.closest("button"); if (!b) return;
        const bot = $("[data-bot]").value, d = b.dataset;
        if (d.remove && confirm("Take this chest off the list? The chest itself stays as it is.")) { page.data = await post(`/${d.remove}`, "DELETE"); render(); }
        else if (d.show) { const p = $(`[data-items="${d.show}"]`); p.hidden = !p.hidden; if (!p.hidden) { const { items } = await TorikUI.api(`/api/your-chests/${d.show}/items`); p.textContent = items.map(i => `${i.count} ${i.label || i.name}`).join(", ") || "Empty"; } }
        else if (d.act === "find") { if (!bot) throw new Error("No bot is in the game right now"); b.disabled = true; try { page.found = (await TorikUI.api(`/api/your-chests/near?bot=${bot}&radius=24`)).found; renderFound("No other chests within 24 blocks of that bot."); } finally { b.disabled = false; } }
        else if (d.act === "look") { if (!bot) throw new Error("No bot is in the game right now"); page.data = await post("/look", "POST", { bot }); render(); }
        else if (d.act === "add-found") {
          const chests = [...section.querySelectorAll("[data-found-use]")].filter(s => s.value).map(s => ({ ...page.found[s.dataset.foundUse], use: s.value }));
          if (!chests.length) throw new Error("Choose what at least one chest is for");
          page.data = await post("", "POST", { chests }); page.found = []; renderFound(); render();
        }
      }));
      section.addEventListener("change", run(async e => { const id = e.target.dataset?.use; if (id) { page.data = await post(`/${id}`, "PUT", { use: e.target.value }); e.target.blur(); render(); } }));
      $("[data-add]").addEventListener("submit", run(async e => { e.preventDefault(); const f = e.target; page.data = await post("", "POST", Object.fromEntries(new FormData(f))); f.reset(); render(); }));
      $("[data-config]").addEventListener("submit", run(async e => { e.preventDefault(); const f = e.target.elements; document.activeElement?.blur(); page.data = await post("/config", "PUT", { homeCommand: f.homeCommand.value, homeWhenFull: f.homeWhenFull.checked }); render(); TorikUI.toast("Saved"); }));
    },
    onShow() {
      load().catch(e => TorikUI.toast(e.message));
      clearInterval(page.timer); page.timer = setInterval(() => page.el.hidden ? clearInterval(page.timer) : load().catch(() => {}), 5000);
    }
  });
})();
