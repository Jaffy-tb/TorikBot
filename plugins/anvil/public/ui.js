// Auto anvil page (Jobs) and the menu on the anvil bot's own page.
(function () {
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const roman = n => ROMAN[n] || String(n);
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const note = t => `<p class="muted" style="grid-column:1/-1;margin:0">${t}</p>`;
  const ago = t => { if (!t) return ""; const d = Math.round((Date.now() - t) / 60000); return d < 1 ? "just now" : d < 60 ? `${d} min ago` : `${Math.floor(d / 60)} h ago`; };

  function statusLine(d) {
    const j = d.job;
    if (!d.running) return d.missing ? `Off · ${d.missing}` : "Off";
    if (!j) return "Starting…";
    const bits = [j.detail || j.status];
    if (j.xp) bits.push(`XP level ${j.xp.level}${j.farmTo ? ` → ${j.farmTo}` : ""}`);
    if (j.combines) bits.push(`${j.combines} combines, ${j.levelsSpent} levels spent`);
    if (j.anvilsPlaced) bits.push(`${j.anvilsPlaced} anvils placed`);
    bits.push(`${j.anvilsCarried} spare anvil${j.anvilsCarried === 1 ? "" : "s"} carried`);
    return bits.join(" · ");
  }
  function previewText(d, o) {
    const p = (d.preview || []).find(x => x.id === o.id);
    if (!p) return "";
    const have = p.have.length ? p.have.map(h => `${h.n}x ${roman(h.level)}`).join(", ") : "no books found";
    const seen = d.config.useChest ? (p.chestSeenAt ? ` (chest looked at ${ago(p.chestSeenAt)})` : " (chest not looked at yet)") : "";
    if (p.short) return `Has ${have}${seen} · short ${p.short.n} more ${o.name} ${roman(p.short.level)}`;
    const e = p.estimate;
    return `Has ${have}${seen} · uses ${Object.entries(p.byLevel).map(([k, n]) => `${n}x ${roman(+k)}`).join(" + ")} · ${e.combines} combines, about ${e.levels} levels (${e.points} XP points), most ${e.maxCost} at once`;
  }

  function formHtml() {
    return `
      <form class="bot-form an-form">
        ${h3("Bot and anvil")}
        <label>Bot<select name="botId"></select></label>
        <label>Anvil (x y z of the anvil block; it places a new one there when it breaks)<input name="anvil" placeholder="point the bot at it and press the button"></label>
        <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center"><button class="action" type="button" data-act="anvil-here">Anvil is the block the bot looks at</button><span class="muted an-pos"></span></div>
        <label>Return command to the anvil, when far away<input name="anvilReturnCommand" maxlength="100" placeholder="/home anvil (empty = walk)"></label>
        <label>Teleport warm-up (seconds)<input name="returnWaitSeconds" type="number" min="0" max="120"></label>
        <label>Spare anvils to carry<input name="spareAnvils" type="number" min="0" max="4"></label>
        <label>Anvils per crafting request (when storage has none)<input name="craftAnvils" type="number" min="1" max="16"></label>
        <label>Wait for crafted anvils (minutes)<input name="craftWaitMinutes" type="number" min="1" max="600"></label>
        <label title="While it waits for crafted anvils it farms XP up to this level (0 = just wait)">Farm XP while waiting, up to level<input name="waitFarmLevel" type="number" min="0" max="100"></label>
        ${h3("Books")}
        ${note("Books come from the chest named after the enchantment (the librarian's chests in the villager hall, e.g. \"Fortune\") and from the storage network. Only books with that one enchantment are used.")}
        <label><input type="checkbox" name="useChest"> From the enchantment's chest</label>
        <label><input type="checkbox" name="useStorage"> From storage</label>
        <label>Not enough books<select name="whenShort"><option value="wait">Combine what there is as high as it goes, put it in storage, wait for more</option><option value="stop">Stop the order</option></select></label>
        <label>Look again every (minutes)<input name="shortCheckMinutes" type="number" min="1" max="240"></label>
        <label>Free inventory slots to keep<input name="keepFree" type="number" min="1" max="20"></label>
        ${h3("XP")}
        ${note("It farms with the XP farm plugin (this bot's XP farm settings) up to the price of the next combine and spends it right away: levels cost far fewer XP points low down. Prices the anvil shows are remembered.")}
        <label>Most levels for one combine (0 = no limit)<input name="maxCost" type="number" min="0" max="10000"></label>
        ${h3("Finished books")}
        <label>Put them<select name="output"><option value="storage">Into storage (the dumpchest)</option><option value="chest">Into a chest I pick</option></select></label>
        <label class="an-chest">Output chest (x y z)<input name="outputChest" placeholder="point the bot at it and press the button"></label>
        <div class="an-chest" style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="output-here">Output chest is the block the bot looks at</button></div>
        <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save</button></div>
      </form>`;
  }
  const NUMS = ["returnWaitSeconds", "spareAnvils", "craftAnvils", "craftWaitMinutes", "waitFarmLevel", "shortCheckMinutes", "keepFree", "maxCost"];
  const TEXT = ["anvilReturnCommand", "whenShort", "output"];
  const CHECKS = ["useChest", "useStorage"];
  function fill(f, d) {
    const c = d.config;
    const keep = f.botId.value;
    f.botId.innerHTML = `<option value="">(pick a bot)</option>` + d.bots.map(b => `<option value="${b.id}" ${b.storageBot ? "disabled" : ""}>${TorikUI.esc(b.name)}${b.storageBot ? " (storage bot)" : ""}</option>`).join("");
    // Only a field being typed in blocks the refresh (a clicked "...is the block the bot looks at"
    // button keeps focus inside the form, and the new spot never showed: the owner, 2026-12-14).
    const typing = f.contains(document.activeElement) && document.activeElement.matches("input,select,textarea");
    if (typing || f.dataset.dirty === "1") { f.botId.value = keep; return; }
    f.botId.value = c.botId ?? "";
    for (const k of [...NUMS, ...TEXT]) f[k].value = c[k] ?? "";
    for (const k of CHECKS) f[k].checked = !!c[k];
    f.anvil.value = xyz(c.anvil); f.outputChest.value = xyz(c.outputChest);
    show(f);
  }
  function read(f) {
    const out = { botId: f.botId.value === "" ? null : Number(f.botId.value), anvil: f.anvil.value.trim() || null, outputChest: f.outputChest.value.trim() || null };
    for (const k of NUMS) out[k] = Number(f[k].value);
    for (const k of TEXT) out[k] = f[k].value;
    for (const k of CHECKS) out[k] = f[k].checked;
    return out;
  }
  const show = f => { for (const el of f.querySelectorAll(".an-chest")) el.style.display = f.output.value === "chest" ? "" : "none"; };

  function ordersHtml(d) {
    const { esc } = TorikUI;
    const rows = d.orders.map(o => `<tr>
      <td><b>${esc(o.name)} ${roman(o.level)}</b> × ${o.count}${o.requester ? ` <span class="muted">(for ${esc(o.requester)})</span>` : ""}</td>
      <td>${esc(o.status)}${o.made ? ` · ${o.made}/${o.count}` : ""}<br><span class="muted">${esc(o.message || "")}</span>${o.status !== "done" ? `<br><span class="muted">${esc(previewText(d, o))}</span>` : ""}</td>
      <td style="white-space:nowrap">${o.status === "failed" ? `<button class="action" data-retry="${o.id}">Try again now</button>` : ""}<button class="action danger" data-del="${o.id}">Remove</button></td></tr>`).join("");
    return rows ? `<table class="table"><tbody>${rows}</tbody></table>` : '<p class="muted">No orders yet.</p>';
  }

  let timer = null;
  TorikUI.registerPage({
    id: "anvil", plugin: "anvil", title: "Auto anvil", label: "Auto anvil", scope: "global", section: "jobs",
    description: "Combine enchanted books up to the level you want (2x Fortune III → Fortune IV …), farming XP for it.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Auto anvil</h2></div></div>
        <p class="muted">On this server two books of the same enchantment and level make the next level. Add an order (enchantment and level): the bot gets the books, combines them in pairs in the anvil starting with the lowest levels, farms XP with the XP farm up to each combine's price, places a new anvil when one breaks, and puts the finished book where you choose.</p>
        <p class="plugin-error an-warn" hidden></p>
        <div class="bot-card"><div class="bot-main"><div class="bot-title"><b class="an-name"></b> <span class="muted an-conn"></span></div><p class="muted an-live"></p></div>
          <div class="bot-actions an-actions"></div></div>
        <h3>Orders</h3>
        <form class="bot-form an-add" style="grid-template-columns:2fr 1fr 1fr auto">
          <label>Enchantment<input name="name" list="an-enchants" placeholder="Fortune" maxlength="40"></label>
          <label>Level<input name="level" type="number" min="2" max="30" value="4"></label>
          <label>How many<input name="count" type="number" min="1" max="64" value="1"></label>
          <div style="display:flex;align-items:end"><button class="button" type="submit">Add order</button></div>
        </form>
        <datalist id="an-enchants"></datalist>
        <div class="an-orders"></div>
        ${formHtml()}`;
      let data = null;
      const f = section.querySelector(".an-form"), add = section.querySelector(".an-add");
      f.addEventListener("input", () => { f.dataset.dirty = "1"; show(f); });
      const call = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/anvil${path}`, { method, body: JSON.stringify(body) }); draw(); return data; };
      f.onsubmit = async e => {
        e.preventDefault();
        try { await call("/config", "PUT", read(f)); f.dataset.dirty = "0"; document.activeElement?.blur?.(); draw(); TorikUI.toast("Auto anvil settings saved"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      add.onsubmit = async e => {
        e.preventDefault();
        try { const r = await call("/orders", "POST", { name: add.name.value, level: Number(add.level.value), count: Number(add.count.value) }); TorikUI.toast(r.message || "Order added"); add.name.value = ""; }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.addEventListener("click", async e => {
        const t = e.target.closest("[data-act],[data-del],[data-retry]"); if (!t) return;
        e.preventDefault();
        try {
          if (t.dataset.del) { await call(`/orders/${t.dataset.del}`, "DELETE"); return TorikUI.toast("Order removed"); }
          if (t.dataset.retry) { await call(`/orders/${t.dataset.retry}/retry`); return TorikUI.toast("Queued again"); }
          const act = t.dataset.act;
          if (f.dataset.dirty === "1" && ["start", "anvil-here", "output-here"].includes(act)) { await call("/config", "PUT", read(f)); f.dataset.dirty = "0"; }
          if (act.endsWith("-here")) { f.dataset.dirty = "0"; t.blur(); }
          const r = await call(`/${act}`);
          TorikUI.toast(r.message || { start: "Auto anvil started", stop: "Auto anvil stopped", "output-here": "Output chest saved" }[act] || "Done");
        } catch (err) { TorikUI.toast(err.message); }
      });
      async function reload() { try { data = await TorikUI.api("/api/anvil"); draw(); } catch {} }
      function draw() {
        if (!data) return;
        const { esc } = TorikUI, d = data, b = d.bots.find(x => x.id === d.config.botId);
        const warn = [];
        if (!d.plugins.xpfarm) warn.push("Turn on the XP farm plugin (1.0.7 or newer): the bot farms its levels with it.");
        else if (d.plugins.xpReady && d.config.botId != null) warn.push(`XP farm for this bot: ${d.plugins.xpReady}`);
        if (!d.plugins.storage && d.config.useStorage) warn.push("The storage plugin isn't running: books and anvils only come from chests.");
        if (!d.plugins.crafting) warn.push("The crafting plugin isn't running: it can't ask for new anvils.");
        const w = section.querySelector(".an-warn"); w.hidden = !warn.length; w.innerHTML = warn.map(esc).join("<br>");
        section.querySelector(".an-name").textContent = b ? b.name : "No bot picked";
        section.querySelector(".an-conn").textContent = b ? `· ${b.status}${d.bot ? ` · level ${d.bot.xp} · ${d.bot.anvils} anvil${d.bot.anvils === 1 ? "" : "s"} carried` : ""}` : "";
        section.querySelector(".an-live").textContent = statusLine(d);
        section.querySelector(".an-pos").textContent = d.bot ? `The bot is at ${xyz(d.bot.position)}` : "The bot isn't in game";
        section.querySelector(".an-actions").innerHTML = d.running ? `<button class="action danger" data-act="stop">Stop</button>` : `<button class="button" data-act="start" ${d.missing ? "disabled" : ""}>Start</button>`;
        section.querySelector("#an-enchants").innerHTML = d.enchantments.map(e => `<option value="${esc(e.name)}">${e.custom ? "server enchant" : ""}</option>`).join("");
        section.querySelector(".an-orders").innerHTML = ordersHtml(d);
        fill(f, d);
      }
      section._reload = reload;
    },
    onShow(section) {
      section._reload();
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 3000);
    }
  });

  // On the anvil bot's own page (the "anvil" role): status and a link.
  TorikUI.registerPage({
    id: "anvil-bot", plugin: "anvil", title: "Auto anvil", scope: "role", role: "anvil", roleLabel: "Auto anvil",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Auto anvil</h2></div></div><p class="muted an-b-live"></p>
        <p class="muted">Orders and settings: <a href="/anvil" style="color:#9fdcb0">Auto anvil page</a>.</p>`;
    },
    onShow(section) {
      const refresh = () => TorikUI.api("/api/anvil").then(d => { section.querySelector(".an-b-live").textContent = statusLine(d); }).catch(() => {});
      refresh();
      clearInterval(section._t);
      section._t = setInterval(() => { if (section.hidden) return clearInterval(section._t); refresh(); }, 3000);
    }
  });
})();
