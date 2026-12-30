// Farming page (Jobs) and the Farming menu on a farming bot's page.
(function () {
  const box = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:5px 8px;font:inherit";
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const num = n => n == null ? "?" : Number(n).toLocaleString();

  function statusLine(b) {
    const w = b.work;
    if (!b.farm) return b.storageBot ? "Storage bot (can't farm)" : b.otherJob ? (/[.]$/.test(b.otherJob) ? b.otherJob : `Busy ${b.otherJob}`) : "Not farming";
    if (b.paused) return "Paused for another job (back to farming after)";
    if (!w) return b.status === "online" ? "Starting…" : "Waiting for the bot to connect";
    const bits = [w.detail || w.status];
    if (w.harvested) bits.push(`${w.harvested} harvested`);
    if (w.planted) bits.push(`${w.planted} planted`);
    if (w.picked) bits.push(`${w.picked} picked`);
    if (w.delivered) bits.push(`${w.delivered} delivered`);
    if (b.empty != null) bits.push(`${b.empty} empty slots`);
    return bits.join(" · ");
  }

  function formHtml(crops) {
    const rows = Object.entries(crops).map(([n, c]) => `
      <tr><td><label class="inline"><input type="checkbox" data-crop="${n}" data-k="on"> ${c.label}</label></td>
        <td><input type="number" min="0" step="1" data-crop="${n}" data-k="target" placeholder="0 = no limit" style="${box};width:9em"></td>
        <td class="muted fm-stock" data-stock="${n}"></td></tr>`).join("");
    return `
      <form class="bot-form fm-form">
        ${h3("Farm")}
        <label>Name<input name="name" maxlength="40"></label>
        <span></span>
        <label>Corner 1 (x y z)<input name="corner1" placeholder="stand the bot there and press Set"></label>
        <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="corner1">Set corner 1 where the bot stands</button></div>
        <label>Corner 2 (x y z)<input name="corner2" placeholder="the opposite corner"></label>
        <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="corner2">Set corner 2 where the bot stands</button></div>
        <p class="muted fm-size" style="grid-column:1/-1;margin:0"></p>
        <label class="inline" style="grid-column:1/-1"><input name="farmAtNight" type="checkbox"> <b>Farm at night too.</b> Off: before dark it drops off what it carries, leaves the farm for its night safe spot (or /home), waits there, and comes back in the morning.</label>
        <label>Night safe spot (x y z, outside the farm; empty = /home)<input name="safeSpot" placeholder="stand the bot there and press the button"></label>
        <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="safe-here">Safe spot is where the bot stands</button></div>
        <label>Leave the farm from (time of day, sunset is 12000)<input name="leaveAt" type="number" min="9000" max="13000"></label>
        <span></span>
        <label>Planting layout<select name="layout"><option value="rows">One crop per row, alternating rows (fastest growth)</option><option value="same">Replant what grew there</option></select></label>
        <label>Rows run along<select name="rowAxis"><option value="auto">The farm's longer side</option><option value="x">East-west (x)</option><option value="z">North-south (z)</option></select></label>
        ${h3("Crops and stock targets")}
        <p class="muted" style="grid-column:1/-1;margin:0">Only ripe crops are broken, and the seeds from the harvest go back in. With a target, the bot stops harvesting that crop once the system holds that many (storage network, or the farm chests as last seen, plus what the bot carries), and starts again when it drops below. Empty soil is always planted.</p>
        <table style="grid-column:1/-1;border-collapse:collapse"><thead><tr><th style="text-align:left">Crop</th><th style="text-align:left">Stock target</th><th style="text-align:left">In the system</th></tr></thead><tbody>${rows}</tbody></table>
        ${h3("Where the crops go")}
        <label>Send crops to<select name="destination"><option value="storage">The storage network (dumpchest, Drop inventory rules)</option><option value="chests">Farm chests (below)</option></select></label>
        <span></span>
        <label style="grid-column:1/-1" class="fm-chests">Farm chests, one per line (x y z)<textarea name="chests" rows="3" style="${box}"></textarea></label>
        <div style="grid-column:1/-1;display:flex;gap:8px" class="fm-chests"><button class="action" type="button" data-act="chest-here">Add the chest the bot looks at</button></div>
        <label>Deliver when this many empty slots or fewer are left<input name="freeSlots" type="number" min="0" max="30"></label>
        <label>Seeds of each kind it keeps for replanting<input name="keepSeeds" type="number" min="0" max="640"></label>
        <label>Nothing ripe: deliver once it carries at least<input name="deliverIdleAt" type="number" min="1" max="2304"></label>
        <label>Nothing ripe: look again after (seconds)<input name="idleSeconds" type="number" min="5" max="600"></label>
        ${h3("Getting back to the farm")}
        <label>Return command, when it's far away (after a home trip or death)<input name="returnCommand" maxlength="100" placeholder="/home farm (empty = walk only)"></label>
        <label>Teleport warm-up (seconds)<input name="returnWaitSeconds" type="number" min="0" max="120"></label>
        <label>Walks back by itself up to (blocks)<input name="walkMax" type="number" min="0" max="5000"></label>
        <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save farm</button><button class="button secondary" type="button" data-act="delete-farm">Delete farm</button></div>
      </form>`;
  }
  const NUMS = ["freeSlots", "keepSeeds", "deliverIdleAt", "idleSeconds", "returnWaitSeconds", "walkMax", "leaveAt"];
  function fill(f, farm) {
    if (f.contains(document.activeElement) || f.dataset.dirty === "1") return;
    f.name.value = farm.name; f.corner1.value = xyz(farm.corner1); f.corner2.value = xyz(farm.corner2);
    f.farmAtNight.checked = !!farm.farmAtNight; f.destination.value = farm.destination;
    f.chests.value = (farm.chests || []).map(xyz).join("\n"); f.returnCommand.value = farm.returnCommand || "";
    f.safeSpot.value = xyz(farm.safeSpot); f.layout.value = farm.layout || "rows"; f.rowAxis.value = farm.rowAxis || "auto";
    for (const k of NUMS) f[k].value = farm[k] ?? "";
    for (const el of f.querySelectorAll("[data-crop]")) {
      const c = farm.crops[el.dataset.crop] || {};
      if (el.dataset.k === "on") el.checked = !!c.on; else el.value = c.target || "";
    }
    showFields(f);
  }
  function read(f) {
    const out = { name: f.name.value, corner1: f.corner1.value.trim() || null, corner2: f.corner2.value.trim() || null,
      farmAtNight: f.farmAtNight.checked, destination: f.destination.value, chests: f.chests.value, returnCommand: f.returnCommand.value, crops: {},
      safeSpot: f.safeSpot.value.trim() || null, layout: f.layout.value, rowAxis: f.rowAxis.value };
    for (const k of NUMS) out[k] = Number(f[k].value);
    for (const el of f.querySelectorAll("[data-crop]")) {
      const c = out.crops[el.dataset.crop] = out.crops[el.dataset.crop] || {};
      if (el.dataset.k === "on") c.on = el.checked; else c.target = Number(el.value) || 0;
    }
    return out;
  }
  function showFields(f) { for (const el of f.querySelectorAll(".fm-chests")) el.style.display = f.destination.value === "chests" ? "" : "none"; }

  let timer = null;
  TorikUI.registerPage({
    id: "farming", plugin: "farming", title: "Farming", label: "Farming", scope: "global", section: "jobs",
    description: "Farm crops between two corners: harvest what's ripe, replant, keep stock targets.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Farming</h2></div></div>
        <p class="muted">Pick a farm, set its two corners and crops, then start bots on it. Bots on the same farm use its settings and split the area between them. Farming carries on after reconnects and restarts until you press Stop.</p>
        <p class="plugin-error fm-warn" hidden></p>
        <div class="fm-bases"></div>
        <div class="bot-form" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <label>Farm <select id="fm-farm"></select></label>
          <button class="button secondary" type="button" data-act="new-farm">New farm</button>
          <label>Bot <select id="fm-bot"></select></label>
          <span class="muted fm-pos"></span>
        </div>
        <div class="fm-bots"></div>
        <div class="fm-formwrap"></div>`;
      let data = null, formBuilt = false;
      const farmPick = section.querySelector("#fm-farm"), botPick = section.querySelector("#fm-bot");
      const farm = () => data?.farms.find(f => String(f.id) === farmPick.value);
      const bot = () => data?.bots.find(b => String(b.id) === botPick.value);
      const form = () => section.querySelector(".fm-form");
      const api = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/farming${path}`, { method, body: JSON.stringify(body) }); draw(); return data; };
      const saveForm = async () => { const f = form(); if (f.dataset.dirty === "1") { await api(`/farms/${farm().id}`, "PUT", read(f)); f.dataset.dirty = "0"; } };
      farmPick.addEventListener("change", () => { if (form()) form().dataset.dirty = "0"; draw(); });
      botPick.addEventListener("change", draw);
      section.addEventListener("input", e => { if (e.target.closest(".fm-form")) { form().dataset.dirty = "1"; showFields(form()); } });
      section.addEventListener("submit", async e => {
        e.preventDefault();
        try { await api(`/farms/${farm().id}`, "PUT", read(form())); form().dataset.dirty = "0"; document.activeElement?.blur?.(); draw(); TorikUI.toast("Farm saved"); }
        catch (err) { TorikUI.toast(err.message); }
      });
      section.addEventListener("click", async e => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        e.preventDefault();
        const act = b.dataset.act, fid = farm()?.id, bid = b.dataset.bot || bot()?.id;
        try {
          if (act === "new-farm") { const r = await api("/farms", "POST", {}); farmPick.value = String(r.result.id); form().dataset.dirty = "0"; draw(); TorikUI.toast("New farm added"); return; }
          if (act === "delete-farm") { if (!confirm(`Delete ${farm().name}?`)) return; await api(`/farms/${fid}`, "DELETE"); farmPick.value = ""; draw(); TorikUI.toast("Farm deleted"); return; }
          if (act === "corner1" || act === "corner2") { await saveForm(); await api(`/farms/${fid}/corner/${act.slice(-1)}`, "POST", { bot: Number(bid) }); form().dataset.dirty = "0"; draw(); TorikUI.toast(`Corner ${act.slice(-1)} set`); return; }
          if (act === "safe-here") { await saveForm(); await api(`/farms/${fid}/safe-here`, "POST", { bot: Number(bid) }); form().dataset.dirty = "0"; draw(); TorikUI.toast("Night safe spot set"); return; }
          if (act === "chest-here") { await saveForm(); await api(`/farms/${fid}/chest-here`, "POST", { bot: Number(bid) }); form().dataset.dirty = "0"; draw(); TorikUI.toast("Chest added"); return; }
          if (act === "start") { await saveForm(); await api(`/${bid}/start`, "POST", { farm: fid }); TorikUI.toast("Farming started"); return; }
          if (act === "bases") { await api("/bases", "PUT", { on: !data.bases.on }); TorikUI.toast(data.bases.on ? "Crews look after their own fields" : "Crews leave their fields alone"); return; }
          if (act === "stop") { await api(`/${bid}/stop`); TorikUI.toast("Farming stopped"); return; }
          if (act === "deliver") { await api(`/${bid}/deliver`); TorikUI.toast("Delivering the crops, then back to the farm"); return; }
        } catch (err) { TorikUI.toast(err.message); }
      });
      async function reload() { try { data = await TorikUI.api("/api/farming"); draw(); } catch {} }
      function draw() {
        if (!data) return;
        const { esc } = TorikUI;
        if (!formBuilt) { section.querySelector(".fm-formwrap").innerHTML = formHtml(data.crops); formBuilt = true; }
        const warn = [!data.plugins.inventoryDrop && "Sending crops to storage needs the Drop inventory plugin.",
          data.plugins.inventoryDrop && !data.plugins.dropWithCrops && "Update Drop inventory to 1.6.2 or newer: older ones keep food on home trips, and crops are food.",
          !data.plugins.storage && "Stock targets for the storage network need the storage plugin."].filter(Boolean);
        const w = section.querySelector(".fm-warn"); w.hidden = !warn.length; w.textContent = warn.join(" ");
        // The crop farms in the bases of crews on their own (Base building).
        const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; }, B = data.bases;
        section.querySelector(".fm-bases").innerHTML = !B?.fields.length ? "" : `<div class="bot-card" style="margin-bottom:12px"><div class="bot-main"><div class="bot-title"><b>Fields in your crews' bases</b></div>
          <p class="muted">${B.on ? "The crew looks after these by itself: when enough is ripe, the bot closest by harvests, plants again, brings the crops to the crew's storage and goes back to work." : "Off: nobody harvests these."}</p>
          ${B.fields.map(x => `<p>${esc(x.name)}: ${x.plants == null ? "not seen yet" : `${x.ripe} of ${x.plants} ripe`}${x.by ? ` · ${esc(x.by)} is harvesting` : x.last ? ` · last harvest ${ago(x.last)}${x.said ? ` (${esc(x.said)})` : ""}` : ""}${!x.by && x.why ? ` · ${esc(x.why)}` : ""}</p>`).join("")}</div>
          <div class="bot-actions"><button class="button secondary" type="button" data-act="bases">${B.on ? "Turn off" : "Turn on"}</button></div></div>`;
        const keepF = farmPick.value;
        farmPick.innerHTML = data.farms.map(f => `<option value="${f.id}">${esc(f.name)}${f.bots.length ? ` · ${f.bots.length} bot${f.bots.length > 1 ? "s" : ""}` : ""}</option>`).join("");
        farmPick.value = keepF && data.farms.some(f => String(f.id) === keepF) ? keepF : String(data.farms[0]?.id ?? "");
        const keepB = botPick.value;
        botPick.innerHTML = data.bots.map(b => `<option value="${b.id}">${esc(b.name)}${b.farm ? " · farming" : ""}</option>`).join("");
        botPick.value = keepB && data.bots.some(b => String(b.id) === keepB) ? keepB : String((data.bots.find(b => b.farm) || data.bots.find(b => !b.storageBot) || data.bots[0])?.id ?? "");
        const f = farm(), b = bot(); if (!f) return;
        section.querySelector(".fm-pos").textContent = b?.position ? `${b.name} is at ${xyz(b.position)}` : b ? `${b.name} isn't in game` : "";
        const farmName = id => data.farms.find(x => x.id === id)?.name || "a farm";
        section.querySelector(".fm-bots").innerHTML = data.bots.filter(x => x.farm === f.id || x.id === b?.id).map(x => `
          <div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(x.name)}</b> <span class="muted">· ${esc(x.status)}${x.farm && x.farm !== f.id ? ` · on ${esc(farmName(x.farm))}` : ""}</span></div>
            <p class="muted">${esc(statusLine(x))}${!x.farm && f.missing ? ` · ${esc(f.missing)}` : ""}</p></div>
            <div class="bot-actions">${x.farm === f.id
              ? `<button class="button secondary" data-act="deliver" data-bot="${x.id}">Deliver now</button><button class="action danger" data-act="stop" data-bot="${x.id}">Stop</button>`
              : `<button class="button" data-act="start" data-bot="${x.id}" ${x.storageBot || x.otherJob ? "disabled" : ""}>${x.farm ? "Move to this farm" : "Start farming here"}</button>`}</div></div>`).join("");
        const fm = form();
        fill(fm, f);
        const size = f.corner1 && f.corner2 ? `${Math.abs(f.corner1.x - f.corner2.x) + 1} × ${Math.abs(f.corner1.z - f.corner2.z) + 1} blocks` : "Set both corners: the bot farms everything between them (from 1 below the lower corner to 3 above the higher one).";
        fm.querySelector(".fm-size").textContent = size;
        for (const el of fm.querySelectorAll("[data-stock]")) {
          const n = el.dataset.stock, have = f.stock[n], t = f.crops[n]?.target;
          el.textContent = `${num(have)} ${data.crops[n].item.replace(/_/g, " ")}${t ? ` of ${num(t)}${have != null && have >= t ? " (target reached)" : ""}` : ""}`;
        }
      }
      section._reload = reload;
    },
    onShow(section) {
      section._reload();
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 2500);
    }
  });

  // The Farming menu on a farming bot's own page (the "farming" role).
  let botTimer = null;
  TorikUI.registerPage({
    id: "farming-bot", plugin: "farming", title: "Farming", scope: "role", role: "farming", roleLabel: "Farming",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Farming</h2></div></div><div id="fmb-body"></div>
        <p class="muted">Corners, crops, stock targets and where crops go: <a href="/farming" style="color:#9fdcb0">Farming page</a>.</p>`;
      section.addEventListener("click", async e => {
        const btn = e.target.closest("[data-bact]"); if (!btn) return;
        try { const r = await TorikUI.api(`/api/farming/${section.dataset.bot}/${btn.dataset.bact}`, { method: "POST", body: "{}" }); render(section, r); TorikUI.toast("Done"); }
        catch (err) { TorikUI.toast(err.message); }
      });
    },
    onShow(section, { bot }) {
      section.dataset.bot = bot.id;
      const refresh = () => TorikUI.api("/api/farming").then(r => render(section, r)).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });
  function render(section, data) {
    const b = data.bots.find(x => String(x.id) === section.dataset.bot), body = section.querySelector("#fmb-body");
    if (!b) { body.innerHTML = '<p class="muted">Unknown bot.</p>'; return; }
    const f = data.farms.find(x => x.id === b.farm);
    body.innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${f ? `Farming ${TorikUI.esc(f.name)}` : "Not farming"}</b></div>
      <p class="muted">${TorikUI.esc(statusLine(b))}</p></div><div class="bot-actions">
      ${f ? `<button class="button secondary" data-bact="deliver">Deliver now</button><button class="action danger" data-bact="stop">Stop</button>` : ""}</div></div>`;
  }
})();
