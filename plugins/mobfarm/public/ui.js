// Mob farm page (Jobs) and the Mob farm menu on a farming bot's page.
(function () {
  const inputStyle = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit";
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const WHEN = { sell: "Sell, then throw the rest away here", sellHome: "Sell, then dump the rest at home", home: "Dump everything at home (no selling)" };

  function statusLine(b) {
    const f = b.farm;
    if (!b.running) return b.storageBot ? "Storage bot (can't mob farm)" : b.otherJob ? (/[.]$/.test(b.otherJob) ? b.otherJob : `Busy ${b.otherJob}`) : "Not farming";
    if (!f) return b.status === "online" ? "Starting…" : "Waiting for the bot to connect";
    const bits = [f.detail || f.status];
    if (f.xp) bits.push(`XP level ${f.xp.level}`);
    if (f.sells) bits.push(`sold ${f.sold} items in ${f.sells} sells`);
    if (f.discarded) bits.push(`${f.discarded} thrown away`);
    if (f.homeTrips) bits.push(`${f.homeTrips} home trips`);
    if (b.inventory) bits.push(`${b.inventory.empty} empty slots`);
    return bits.join(" · ");
  }

  function formHtml() {
    return `
      <form class="bot-form mf-form">
        ${h3("AFK spot")}
        <label>AFK spot (x y z of the block the bot stands in)<input name="spot" placeholder="stand the bot there and press the button"></label>
        <label>Walk back when it drifts more than (blocks)<input name="tolerance" type="number" min="0" max="8"></label>
        <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center"><button class="action" type="button" data-act="spot-here">AFK spot is where the bot is now</button><span class="muted mf-pos"></span></div>
        <label>Return command, when it's far away (after /home, a death, an escape)<input name="returnCommand" maxlength="100" placeholder="/home farm (empty = walk only)"></label>
        <label>Teleport warm-up (seconds)<input name="returnWaitSeconds" type="number" min="0" max="120"></label>
        <label>Walks back by itself up to (blocks)<input name="walkMax" type="number" min="0" max="2000"></label>
        <label class="inline" style="grid-column:1/-1"><input name="killAura" type="checkbox"> <b>Kill Aura on at the AFK spot</b>, even inside Combat's Safe-at-home distance, without Defend chases off the spot. Which mobs it hits, range and weapon switching come from the Combat &amp; safety page</label>
        ${h3("When the inventory is full")}
        <label>Full means this many empty slots or fewer<input name="freeSlots" type="number" min="0" max="20"></label>
        <label>Then<select name="whenFull">${Object.entries(WHEN).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label>Sell command (empty = don't sell)<input name="sellCommand" maxlength="100" placeholder="/sell all"></label>
        <label>Wait after selling (seconds)<input name="sellWaitSeconds" type="number" min="0" max="60"></label>
        ${h3("Getting rid of what didn't sell")}
        <p class="muted" style="grid-column:1/-1;margin:0">Thrown items fly 2 to 4 blocks, so point it at lava, the void, cactus or a hopper the bot can't reach. Or put them straight into a hopper, chest or dropper within reach of the spot.</p>
        <label>How<select name="discardMethod"><option value="toss">Throw them</option><option value="container">Put them in a container (hopper, chest, dropper)</option></select></label>
        <label>Throw toward<select name="discardDirection"><option value="north">North (-Z)</option><option value="south">South (+Z)</option><option value="east">East (+X)</option><option value="west">West (-X)</option><option value="spot">The discard block below</option></select></label>
        <label>Discard block (x y z)<input name="discardSpot" placeholder="lava, hopper or chest"></label>
        <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="discard-here">Use the block the bot looks at</button></div>
        ${h3("Always kept")}
        <p class="muted" style="grid-column:1/-1;margin:0">Tools, weapons, armour, totems, shields and elytras are never sold, thrown or dumped.</p>
        <label class="inline"><input name="keepFood" type="checkbox"> Keep food</label>
        <label style="grid-column:1/-1">Also keep (item ids, comma-separated, * wildcard)<input name="keepItems" placeholder="golden_apple, ender_pearl"></label>
        <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save</button></div>
      </form>`;
  }
  const NUMS = ["tolerance", "returnWaitSeconds", "walkMax", "freeSlots", "sellWaitSeconds"];
  const TEXT = ["returnCommand", "sellCommand", "whenFull", "discardMethod", "discardDirection"];
  function fill(f, c) {
    if (f.contains(document.activeElement) || f.dataset.dirty === "1") return;
    for (const k of [...NUMS, ...TEXT]) f[k].value = c[k] ?? "";
    f.spot.value = xyz(c.spot); f.discardSpot.value = xyz(c.discardSpot);
    f.keepFood.checked = !!c.keepFood; f.killAura.checked = !!c.killAura;
    f.keepItems.value = (c.keepItems || []).join(", ");
    showFields(f);
  }
  function read(f) {
    const out = {};
    for (const k of NUMS) out[k] = Number(f[k].value);
    for (const k of TEXT) out[k] = f[k].value;
    out.spot = f.spot.value.trim() || null; out.discardSpot = f.discardSpot.value.trim() || null;
    out.keepFood = f.keepFood.checked; out.killAura = f.killAura.checked; out.keepItems = f.keepItems.value;
    return out;
  }
  function showFields(f) {
    const throwing = f.discardMethod.value === "toss";
    f.discardDirection.closest("label").style.display = throwing ? "" : "none";
  }

  let timer = null;
  TorikUI.registerPage({
    id: "mobfarm", plugin: "mobfarm", title: "Mob farm", label: "Mob farm", scope: "global", section: "jobs",
    description: "Stand at a mob farm, kill mobs with Kill Aura, sell when full and throw away or dump the rest.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Mob farm</h2></div></div>
        <p class="muted">The bot stands at its AFK spot and Combat's Kill Aura kills what comes in range, for XP and drops. When the inventory is full it runs the sell command, then throws away what didn't sell (or dumps it at home with the Drop inventory home trip) and carries on. It keeps going after reconnects and restarts until you press Stop.</p>
        <p class="plugin-error mf-warn" hidden></p>
        <label class="bot-form" style="display:block">Bot <select id="mf-pick"></select></label>
        <div class="bot-card"><div class="bot-main"><div class="bot-title"><b class="mf-name"></b> <span class="muted mf-conn"></span></div><p class="muted mf-live"></p></div>
          <div class="bot-actions mf-actions"></div></div>
        ${formHtml()}`;
      let data = null;
      const pick = section.querySelector("#mf-pick"), f = section.querySelector("form");
      const getBot = () => data?.bots.find(b => String(b.id) === pick.value);
      f.addEventListener("input", () => { f.dataset.dirty = "1"; showFields(f); });
      pick.addEventListener("change", () => { f.dataset.dirty = "0"; draw(); });
      const call = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/mobfarm/${getBot().id}/${path}`, { method, body: JSON.stringify(body) }); draw(); };
      f.onsubmit = async e => {
        e.preventDefault();
        try { await call("config", "PUT", read(f)); f.dataset.dirty = "0"; document.activeElement?.blur?.(); draw(); TorikUI.toast("Mob farm settings saved"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      const TOASTS = { start: "Mob farm started", stop: "Mob farm stopped", flush: "Selling and emptying now", home: "Going home to dump, then back", "spot-here": "AFK spot saved", "discard-here": "Discard block saved" };
      section.addEventListener("click", async e => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        e.preventDefault();
        try {
          if (f.dataset.dirty === "1" && (b.dataset.act === "start")) { await call("config", "PUT", read(f)); f.dataset.dirty = "0"; }
          if (b.dataset.act.endsWith("-here")) f.dataset.dirty = "0";
          await call(b.dataset.act); TorikUI.toast(TOASTS[b.dataset.act] || "Done");
        } catch (err) { TorikUI.toast(err.message); }
      });
      async function reload() { try { data = await TorikUI.api("/api/mobfarm"); draw(); } catch {} }
      function draw() {
        if (!data) return;
        const { esc } = TorikUI;
        const warn = [!data.plugins.combat && "Turn on the Combat plugin (version 1.4.0 or newer): Kill Aura does the killing.",
          !data.plugins.inventoryDrop && "Home dumps need the Drop inventory plugin (version 1.5.0 or newer)."].filter(Boolean);
        const w = section.querySelector(".mf-warn"); w.hidden = !warn.length; w.textContent = warn.join(" ");
        const keep = pick.value;
        pick.innerHTML = data.bots.map(b => `<option value="${b.id}">${esc(b.name)}${b.running ? " · farming" : ""}</option>`).join("");
        pick.value = keep && data.bots.some(b => String(b.id) === keep) ? keep : String((data.bots.find(b => b.running) || data.bots.find(b => !b.storageBot) || data.bots[0])?.id ?? "");
        const b = getBot(); if (!b) return;
        section.querySelector(".mf-name").textContent = b.name;
        section.querySelector(".mf-conn").textContent = `· ${b.status}${b.storageBot ? " · storage bot" : ""}`;
        section.querySelector(".mf-live").textContent = statusLine(b) + (!b.running && b.missing ? ` · ${b.missing}` : "");
        section.querySelector(".mf-pos").textContent = b.position ? `The bot is at ${xyz(b.position)}` : "The bot isn't in game";
        section.querySelector(".mf-actions").innerHTML = b.running
          ? `<button class="button secondary" data-act="flush">Sell &amp; empty now</button><button class="button secondary" data-act="home">Send home &amp; dump</button><button class="action danger" data-act="stop">Stop</button>`
          : `<button class="button" data-act="start" ${b.storageBot || b.otherJob ? "disabled" : ""}>Start mob farm</button>`;
        fill(f, b.config);
      }
      section._reload = reload;
    },
    onShow(section) {
      section._reload();
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 2000);
    }
  });

  // The Mob farm menu on a farming bot's own page (the "mobfarm" role).
  let botTimer = null;
  TorikUI.registerPage({
    id: "mobfarm-bot", plugin: "mobfarm", title: "Mob farm", scope: "role", role: "mobfarm", roleLabel: "Mob farm",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Mob farm</h2></div></div><div id="mfb-body"></div>
        <p class="muted">AFK spot, sell command and discard settings: <a href="/mobfarm" style="color:#9fdcb0">Mob farm page</a>.</p>`;
      section.addEventListener("click", async e => {
        const btn = e.target.closest("[data-bact]"); if (!btn) return;
        try { const r = await TorikUI.api(`/api/mobfarm/${section.dataset.bot}/${btn.dataset.bact}`, { method: "POST", body: "{}" }); render(section, r.bots.find(b => String(b.id) === section.dataset.bot)); TorikUI.toast("Done"); }
        catch (err) { TorikUI.toast(err.message); }
      });
    },
    onShow(section, { bot }) {
      section.dataset.bot = bot.id;
      const refresh = () => TorikUI.api("/api/mobfarm").then(r => render(section, r.bots.find(b => b.id === bot.id))).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });
  function render(section, b) {
    const body = section.querySelector("#mfb-body");
    if (!b) { body.innerHTML = '<p class="muted">Unknown bot.</p>'; return; }
    body.innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${b.running ? "Mob farming" : "Not mob farming"}</b></div>
      <p class="muted">${TorikUI.esc(statusLine(b))}</p></div><div class="bot-actions">
      ${b.running ? `<button class="button secondary" data-bact="flush">Sell &amp; empty now</button><button class="button secondary" data-bact="home">Send home &amp; dump</button><button class="action danger" data-bact="stop">Stop</button>`
        : `<button class="button" data-bact="start">Start mob farm</button>`}</div></div>`;
  }
})();
