// Smelting page (Jobs section). Loaded by TorikBot before the dashboard script.
(function () {
  const PAGE = "smelting";
  let data = null, timer = null;
  const esc = s => TorikUI.esc(String(s ?? ""));
  const num = n => n == null ? "?" : Number(n).toLocaleString();
  const ago = iso => { if (!iso) return "never"; const s = Math.round((Date.now() - new Date(iso)) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
  const box = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit";
  const KIND = { furnace: "Furnace", blast_furnace: "Blast furnace", smoker: "Smoker" };

  async function call(url, method = "GET", body) {
    try {
      const r = await TorikUI.api(url, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      if (r.message) TorikUI.toast(r.message);
      data = r; return r;
    } catch (e) { TorikUI.toast(e.message); throw e; }
  }

  function outputs() { const m = new Map(); for (const r of data.recipes) if (!m.has(r.output)) m.set(r.output, r.outputLabel); return [...m].sort((a, b) => a[1].localeCompare(b[1])); }
  function inputOptions(output) { return data.recipes.filter(r => r.output === output).map(r => `<option value="${esc(r.input)}">${esc(r.inputLabel)}</option>`).join(""); }

  function ruleLine(r) {
    let what, progress;
    if (r.type === "all") { what = `Always smelt all <b>${esc(r.inputLabel)}</b> → ${esc(r.outputLabel)}`; progress = `${num(r.inStorage)} in storage · ${num(r.smelted || 0)} smelted so far`; }
    else if (r.type === "keep") { what = `Keep <b>${num(r.target)} ${esc(r.outputLabel)}</b> <span class="muted">from ${esc(r.inputLabel)}</span>`; progress = `${num(r.have)} in the system${r.cooking ? ` + ${num(r.cooking)} in furnaces` : ""}${r.need ? ` · needs ${num(r.need)}` : " · stocked"} · ${num(r.inStorage)} input in storage`; }
    else { what = `Order: <b>${num(r.amount)} ${esc(r.outputLabel)}</b> <span class="muted">from ${esc(r.inputLabel)}</span>`; progress = `${r.status === "done" ? "Done" : r.status === "smelting" ? "All loaded, smelting" : r.loaded ? "Running" : "Waiting"} · ${num(r.loaded || 0)} loaded · ${num(r.collected || 0)} collected`; }
    return `<div class="bot-card"><div class="bot-main"><div class="bot-title">${what}</div>
      <p class="muted">${progress}${r.note && r.enabled && r.status !== "done" ? ` · <span class="warn">${esc(r.note)}</span>` : ""}</p></div>
      <div class="bot-actions">
        ${r.type === "keep" ? `<input type="number" min="1" value="${r.target}" data-target="${r.id}" style="width:90px">` : ""}
        ${r.type !== "order" || r.status !== "done" ? `<button class="action" data-toggle="${r.id}">${r.enabled ? "Pause" : "Resume"}</button>` : ""}
        <button class="action danger" data-remove="${r.id}">${r.type === "order" && r.status !== "done" ? "Cancel" : "Remove"}</button></div></div>`;
  }
  function slot(s) { return s ? `${num(s.count)} ${esc(s.name.replace(/_/g, " "))}` : "empty"; }
  function furnaceLine(f) {
    const s = f.state;
    return `<tr><td>#${f.id}</td><td>${KIND[f.kind] || esc(f.kind)}</td><td>${f.x}, ${f.y}, ${f.z}</td>
      <td>${s ? `in: ${slot(s.input)} · fuel: ${slot(s.fuel)} · out: ${slot(s.output)} <small class="muted">(${ago(new Date(s.visitedAt).toISOString())})</small>${s.input?.count || s.output?.count ? `<br><small>${!s.eta || Date.now() >= s.eta ? "<b>Done: collecting it next</b>" : `Done in about ${Math.ceil((s.eta - Date.now()) / 60000)} min (${new Date(s.eta).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})`}</small>` : ""}` : '<span class="muted">not looked at yet</span>'}
      ${f.problem ? `<br><small class="warn">${esc(f.problem)}</small>` : ""}</td>
      <td><button class="action" data-furnace-toggle="${f.id}">${f.enabled ? "Turn off" : "Turn on"}</button><button class="action danger" data-furnace-remove="${f.id}">Remove</button></td></tr>`;
  }

  function render(section) {
    if (!data) return;
    const st = data.status || {}, sb = data.storageBot;
    section.querySelector("#sm-status").innerHTML = `
      ${data.storageOn ? "" : '<p class="warn">The storage plugin (1.17.0 or newer) must be on: smelting takes its input and fuel out of storage.</p>'}
      ${data.smelter ? `<p><b>${esc(data.smelter.name)}</b> smelts (${data.smelter.online ? "online" : "offline"}). It takes items from the chests itself${data.ownChests ? "" : " and tells the storage bot what it took"}.
        ${data.smelter.stage ? `<b>Running: ${esc(data.smelter.stage)}</b>` : ""}</p>${data.reportContents ? "" : '<p class="warn">A smelting bot other than the storage bot needs the storage plugin 1.18.0 or newer.</p>'}`
      : data.ownChests ? '<p class="warn">Choose the bot that smelts below.</p>' : `<p>Runs on the storage bot${sb ? ` <b>${esc(sb.name)}</b> (${sb.online ? "online" : "offline"})` : ""}, as a task in its queue between sorting jobs.
      ${data.queued.length ? `<b>Run ${data.queued[0].status === "running" ? "in progress" : "queued"} (task #${data.queued[0].id}).</b>` : ""}</p>`}
      <p class="muted">Last run ${ago(st.lastRunAt)}${st.lastMessage ? `: ${esc(st.lastMessage)}` : ""}</p>
      ${st.lastError ? `<p class="warn">Last run failed: ${esc(st.lastError)}</p>` : ""}
      ${data.next?.visit?.length ? `<p class="muted">Next run: ${data.next.visit.length} furnace(s)${Object.keys(data.next.take).length ? `; takes ${Object.entries(data.next.take).map(([n, c]) => `${c} ${n.replace(/_/g, " ")}`).join(", ")}` : ""}${Object.keys(data.next.fuel).length ? `; fuel ${Object.entries(data.next.fuel).map(([n, c]) => `${c} ${n.replace(/_/g, " ")}`).join(", ")}` : ""}</p>` : '<p class="muted">Nothing to do right now.</p>'}`;
    section.querySelector("#sm-auto").checked = !!data.config.enabled;
    if (!section.querySelector("#sm-source").contains(document.activeElement)) fillSource(section);
    if (!section.querySelector("#sm-bot").contains(document.activeElement)) fillBot(section);
    const groups = { order: [], keep: [], all: [] };
    for (const r of data.rules) groups[r.type].push(r);
    section.querySelector("#sm-rules").innerHTML = (["order", "keep", "all"].map(t => groups[t].map(ruleLine).join("")).join("")) || '<p class="muted">No rules yet. Add one below.</p>';
    section.querySelector("#sm-furnaces").innerHTML = data.furnaces.length
      ? `<div class="table-wrap"><table><thead><tr><th>#</th><th>Kind</th><th>Where</th><th>Contents (last seen)</th><th></th></tr></thead><tbody>${data.furnaces.map(furnaceLine).join("")}</tbody></table></div>`
      : `<p class="muted">No furnaces yet. Stand ${data.ownChests ? "the smelting bot" : "the storage bot"} near them and press Find furnaces, or add one by its coordinates.</p>`;
  }

  function fillForms(section) {
    const ins = data.recipes.slice().sort((a, b) => a.inputLabel.localeCompare(b.inputLabel));
    section.querySelector("#sm-all-input").innerHTML = ins.map(r => `<option value="${esc(r.input)}">${esc(r.inputLabel)} → ${esc(r.outputLabel)}</option>`).join("");
    const outs = outputs().map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
    for (const id of ["#sm-keep-output", "#sm-order-output"]) section.querySelector(id).innerHTML = outs;
    const syncIn = (outSel, inSel) => { const o = section.querySelector(outSel), i = section.querySelector(inSel); const f = () => { i.innerHTML = `<option value="*">Any that smelts into it</option>${inputOptions(o.value)}`; }; o.onchange = f; f(); };
    syncIn("#sm-keep-output", "#sm-keep-input"); syncIn("#sm-order-output", "#sm-order-input");
    const glass = [...section.querySelector("#sm-keep-output").options].find(o => o.value === "glass"); if (glass) { glass.selected = true; section.querySelector("#sm-keep-output").onchange(); }
    const c = data.config, f = section.querySelector("#sm-settings");
    f.perFurnace.value = c.perFurnace; f.intervalSeconds.value = c.intervalSeconds; f.collectMinutes.value = c.collectMinutes; f.maxFurnaces.value = c.maxFurnaces; f.dumpChestName.value = c.dumpChestName;
    section.querySelector("#sm-fuels").innerHTML = data.fuels.map(x => `<label class="inline"><input type="checkbox" name="fuel" value="${x.key}" ${c.fuels.includes(x.key) ? "checked" : ""}> ${esc(x.label)} <small class="muted">(smelts ${x.per} · ${num(x.inStorage)} in storage)</small></label>`).join("");
    f.customRecipes.value = (c.customRecipes || []).map(r => `${r.input} -> ${r.output}${r.kinds?.length && r.kinds.join(",") !== "furnace" ? " " + r.kinds.join(",") : ""}`).join("\n");
  }

  function fillBot(section) {
    const f = section.querySelector("#sm-bot"), c = data.config;
    const sb = data.bots.find(b => b.storage);
    f.bot.innerHTML = `<option value="">${data.ownChests ? "Choose a bot" : "The storage bot"}${sb ? ` (${esc(sb.name)})` : ""}</option>` + data.bots.filter(b => !b.storage).map(b =>
      `<option value="${b.id}" ${b.jobs.length && c.botId !== b.id ? "disabled" : ""}>${esc(b.name)}${b.online ? "" : " (offline)"}${b.jobs.length ? ` (${esc(b.jobs.join(", "))})` : ""}</option>`).join("");
    f.bot.value = data.smelter ? String(data.smelter.id) : "";
    section.querySelector("#sm-bot-note").textContent = data.ownChests ? "This bot takes the input and fuel from your chests, loads the furnaces and puts the results into your chests. Bots with another job are greyed out." : data.smelter
      ? "This bot walks to the storage chests, takes the input and fuel, reports what it took so the counts stay right, loads the furnaces and puts the results into the dumpchest."
      : "The storage bot does it between its sorting jobs. Pick another bot to keep the storage bot free. Bots with another job are greyed out.";
  }
  function fillSource(section) {
    const f = section.querySelector("#sm-source"), c = data.config;
    f.chest.innerHTML = `<option value="">Pick a chest…</option>` + data.chests.map(x => `<option value="${x.id}">${esc(x.name)} (#${x.id}, ${esc(x.role)}, ${x.x} ${x.y} ${x.z})</option>`).join("");
    f.chest.value = c.sourceChestId || "";
    for (const el of f.querySelectorAll('input[name="source"]')) el.checked = el.value === (c.source || "network");
    section.querySelector("#sm-source-note").innerHTML = c.source === "chest" && !data.chestPick
      ? '<span class="warn">Taking from one chest needs the storage plugin 1.18.0 or newer.</span>'
      : "Either way, each chest's count in storage is updated as soon as the bot takes from it. Smelted items always go to the dumpchest.";
  }
  async function load(section, forms) { data = await TorikUI.api("/api/smelting"); render(section); if (forms) fillForms(section); }

  TorikUI.registerPage({
    id: PAGE, plugin: PAGE, title: "Smelting", label: "Smelting", scope: "global", section: "jobs",
    description: "Smelt items from storage in your furnaces: always smelt an item, keep a stock level, or one-off orders.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">JOBS</p><h2>Smelting</h2></div>
          <div><label class="inline" style="margin-right:12px"><input type="checkbox" id="sm-auto"> Automatic</label><button class="button" id="sm-run">Run now</button> <button class="button secondary" id="sm-stop">Stop</button></div></div>
        <p class="muted">The smelting bot takes input and fuel out of storage (the item list updates as it goes) or out of one chest you pick, loads your furnaces, and puts what comes out into the dumpchest, where it gets sorted as usual. Only plain items are used (no custom names or lore).</p>
        <form id="sm-bot" class="bot-form"><label>Smelting bot <select name="bot"></select></label><p class="muted" id="sm-bot-note" style="grid-column:1/-1;margin:0"></p></form>
        <form id="sm-source" class="bot-form"><div style="grid-column:1/-1"><b>Take input and fuel from</b></div>
          <label class="inline"><input type="radio" name="source" value="network"> The whole storage network (it looks up which chests hold what)</label>
          <label class="inline"><input type="radio" name="source" value="chest"> One chest: <select name="chest" style="margin-left:6px"></select></label>
          <p class="muted" id="sm-source-note" style="grid-column:1/-1;margin:0"></p></form>
        <div id="sm-status"></div>
        <h3>Rules</h3>
        <div id="sm-rules" class="bot-list"></div>
        <h3>Add a rule</h3>
        <form id="sm-add-order" class="bot-form"><label>One-off order: smelt <input name="amount" type="number" min="1" value="100" style="width:100px"></label>
          <label>of <select id="sm-order-output" name="output"></select></label><label>from <select id="sm-order-input" name="input"></select></label>
          <div><button class="button" type="submit">Add order</button></div></form>
        <form id="sm-add-keep" class="bot-form"><label>Keep <input name="target" type="number" min="1" value="1000" style="width:100px"></label>
          <label>of <select id="sm-keep-output" name="output"></select></label><label>in the system, smelting <select id="sm-keep-input" name="input"></select></label>
          <div><button class="button" type="submit">Add keep-stock rule</button></div></form>
        <form id="sm-add-all" class="bot-form"><label>Always smelt all <select id="sm-all-input" name="input"></select></label>
          <div><button class="button" type="submit">Add always-smelt rule</button></div></form>
        <p class="muted">Orders go first (oldest first), then keep-stock rules, then always-smelt rules. "Keep" counts the item in Storage and Drop-Off chests plus what's already in the furnaces.</p>
        <h3>Furnaces</h3>
        <form id="sm-find" class="bot-form"><label>Find furnaces, blast furnaces and smokers within <input name="radius" type="number" min="4" max="48" value="24" style="width:70px"> blocks of the ${window.torikPlugins?.yourChests ? "smelting" : "storage"} bot</label><div><button class="button" type="submit">Find furnaces</button></div></form>
        <form id="sm-add-furnace" class="bot-form"><label>X <input name="x" type="number" required style="width:110px"></label><label>Y <input name="y" type="number" required style="width:80px"></label><label>Z <input name="z" type="number" required style="width:110px"></label><div><button class="button secondary" type="submit">Add by coordinates</button></div></form>
        <div id="sm-furnaces"></div>
        <p class="muted">Blast furnaces only take ores, raw metal and iron or gold gear; smokers only take food. Both work twice as fast, so they're used first for those.</p>
        <h3>Settings</h3>
        <form id="sm-settings" class="bot-form">
          <div style="grid-column:1/-1"><b>Fuel</b> <span class="muted">(used in this order)</span><div id="sm-fuels" style="display:grid;gap:4px;margin-top:6px"></div></div>
          <label>Most items per furnace at a time<input name="perFurnace" type="number" min="1" max="64"></label>
          <label>Look for work every (seconds)<input name="intervalSeconds" type="number" min="15" max="3600"></label>
          <label>Collect part-done furnaces after (minutes)<input name="collectMinutes" type="number" min="1" max="120"></label>
          <label>Most furnaces per run<input name="maxFurnaces" type="number" min="1" max="64"></label>
          <label>Put smelted items into the chest named<input name="dumpChestName" maxlength="60"></label>
          <label style="grid-column:1/-1">Extra recipes, one per line: <code>input -> output</code>, optionally followed by kinds (furnace,blast_furnace,smoker)<textarea name="customRecipes" rows="3" style="${box}" placeholder="raw_tin -> tin_ingot furnace,blast_furnace"></textarea></label>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>`;
      const $ = s => section.querySelector(s);
      const saveSource = () => { const f = $("#sm-source"); const source = f.querySelector('input[name="source"]:checked')?.value || "network";
        if (source === "chest" && !f.chest.value) { TorikUI.toast("Pick the chest"); return; }
        call("/api/smelting/config", "PUT", { source, sourceChestId: f.chest.value || null }).then(() => { TorikUI.toast(source === "chest" ? "Takes from that chest" : "Takes from the whole storage network"); render(section); }).catch(() => fillSource(section)); };
      $("#sm-source").onchange = e => { if (e.target.name === "chest" && e.target.value) $("#sm-source").querySelector('input[value="chest"]').checked = true; saveSource(); };
      $("#sm-bot").onchange = e => call("/api/smelting/config", "PUT", { botId: e.target.value || null }).then(() => { TorikUI.toast(data.smelter ? `${data.smelter.name} smelts now` : data.ownChests ? "No bot smelts now" : "The storage bot smelts now"); render(section); }).catch(() => fillBot(section));
      $("#sm-stop").onclick = () => call("/api/smelting/stop", "POST", {}).then(() => render(section)).catch(() => {});
      $("#sm-run").onclick = () => call("/api/smelting/run", "POST", {}).then(() => render(section)).catch(() => {});
      $("#sm-auto").onchange = e => call("/api/smelting/config", "PUT", { enabled: e.target.checked }).then(() => render(section)).catch(() => {});
      $("#sm-add-order").onsubmit = e => { e.preventDefault(); const f = e.target; call("/api/smelting/rules", "POST", { type: "order", output: f.output.value, input: f.input.value, amount: f.amount.value }).then(() => { TorikUI.toast("Order added"); render(section); }).catch(() => {}); };
      $("#sm-add-keep").onsubmit = e => { e.preventDefault(); const f = e.target; call("/api/smelting/rules", "POST", { type: "keep", output: f.output.value, input: f.input.value, target: f.target.value }).then(() => { TorikUI.toast("Keep-stock rule added"); render(section); }).catch(() => {}); };
      $("#sm-add-all").onsubmit = e => { e.preventDefault(); call("/api/smelting/rules", "POST", { type: "all", input: e.target.input.value }).then(() => { TorikUI.toast("Always-smelt rule added"); render(section); }).catch(() => {}); };
      $("#sm-find").onsubmit = e => { e.preventDefault(); call("/api/smelting/furnaces/find", "POST", { radius: e.target.radius.value }).then(() => render(section)).catch(() => {}); };
      $("#sm-add-furnace").onsubmit = e => { e.preventDefault(); const f = e.target; call("/api/smelting/furnaces", "POST", { x: f.x.value, y: f.y.value, z: f.z.value }).then(() => { f.reset(); render(section); }).catch(() => {}); };
      $("#sm-settings").onsubmit = e => {
        e.preventDefault(); const f = e.target;
        const customRecipes = f.customRecipes.value.split("\n").map(l => l.trim()).filter(Boolean).map(l => { const m = /^(\S+)\s*->\s*(\S+)(?:\s+(\S+))?$/.exec(l); return m ? { input: m[1], output: m[2], kinds: m[3] ? m[3].split(",") : ["furnace"] } : null; }).filter(Boolean);
        call("/api/smelting/config", "PUT", { fuels: [...f.querySelectorAll('input[name="fuel"]:checked')].map(x => x.value), perFurnace: f.perFurnace.value, intervalSeconds: f.intervalSeconds.value,
          collectMinutes: f.collectMinutes.value, maxFurnaces: f.maxFurnaces.value, dumpChestName: f.dumpChestName.value, customRecipes })
          .then(() => { TorikUI.toast("Settings saved"); render(section); fillForms(section); }).catch(() => {});
      };
      section.addEventListener("click", e => {
        const t = e.target.closest("button"); if (!t) return;
        if (t.dataset.toggle) { const r = data.rules.find(x => x.id === t.dataset.toggle); call(`/api/smelting/rules/${r.id}`, "PUT", { enabled: !r.enabled }).then(() => render(section)).catch(() => {}); }
        if (t.dataset.remove) call(`/api/smelting/rules/${t.dataset.remove}`, "DELETE").then(() => render(section)).catch(() => {});
        if (t.dataset.furnaceToggle) { const f = data.furnaces.find(x => String(x.id) === t.dataset.furnaceToggle); call(`/api/smelting/furnaces/${f.id}`, "PUT", { enabled: !f.enabled }).then(() => render(section)).catch(() => {}); }
        if (t.dataset.furnaceRemove) call(`/api/smelting/furnaces/${t.dataset.furnaceRemove}`, "DELETE").then(() => render(section)).catch(() => {});
      });
      section.addEventListener("change", e => {
        if (e.target.dataset.target) call(`/api/smelting/rules/${e.target.dataset.target}`, "PUT", { target: e.target.value }).then(() => { TorikUI.toast("Amount saved"); render(section); }).catch(() => {});
      });
    },
    onShow(section) {
      load(section, true).catch(e => TorikUI.toast(e.message));
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) { clearInterval(timer); return; } if (section.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return; load(section, false).catch(() => {}); }, 5000);
    }
  });
})();
