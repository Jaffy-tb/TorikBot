// Auto brewing page (Jobs) and the menu on the brewing bot's own page.
(function () {
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const note = t => `<p class="muted" style="grid-column:1/-1;margin:0">${t}</p>`;
  const nice = n => String(n).replace(/_/g, " ");
  const VARIANT = { base: "", long: " (long)", strong: " II" };
  const FORM = { drink: "", splash: "Splash ", lingering: "Lingering " };
  const orderName = (d, o) => { const p = (d.potions || []).find(x => x.id === o.potion); return `${FORM[o.form] || ""}${p ? (o.potion === "awkward" ? "Awkward Potion" : `Potion of ${p.label}`) : nice(o.potion)}${VARIANT[o.variant] || ""}`; };

  function statusLine(d) {
    const j = d.job;
    if (!d.running) return d.missing ? `Off · ${d.missing}` : "Off";
    if (!j) return "Starting…";
    const bits = [j.detail || j.status];
    if (j.made) bits.push(`${j.made} potions delivered since start`);
    return bits.join(" · ");
  }
  function previewText(d, o) {
    const p = (d.preview || []).find(x => x.id === o.id);
    if (!p) return "";
    if (p.error) return p.error;
    return `Steps: water → ${p.steps.map(nice).join(" → ")} · needs ${p.needs.map(n => `${n.n} ${nice(n.item)}${n.have < n.n ? ` (has ${n.have})` : ""}`).join(", ")} + blaze powder fuel`;
  }

  function formHtml() {
    return `
      <form class="bot-form bw-form">
        ${h3("Bot, stands and water")}
        <label>Bot<select name="botId"></select></label>
        <label style="grid-column:1/-1">Brewing stands (x y z, one per line; one load of 3 bottles each at a time)<textarea name="stands" rows="3" placeholder="point the bot at a stand and press the button"></textarea></label>
        <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center"><button class="action" type="button" data-act="stand-here">Add the stand the bot looks at</button><button class="action" type="button" data-act="find-stands">Find stands nearby</button><span class="muted bw-pos"></span></div>
        <label><input type="checkbox" name="findStands"> Look for brewing stands nearby by itself (around the water and the bot) and add them</label>
        <label>Search radius (blocks)<input name="findRadius" type="number" min="4" max="48"></label>
        <label>Water (x y z of a still water source block or a water cauldron)<input name="water" placeholder="stand the bot next to it and press the button"></label>
        <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="water-here">Water is next to the bot</button></div>
        ${h3("Ingredients")}
        ${note("Ingredients, glass bottles and blaze powder come out of the storage network (the bot opens the storage chests itself). Only plain items count, no custom ones. What storage doesn't have it asks for, and it brews what it can meanwhile.")}
        <label><input type="checkbox" name="askCrafting"> Ask the crafting bot (glass bottles, blaze powder, fermented spider eyes, glistering melons, golden carrots, magma cream, sugar …)</label>
        <label><input type="checkbox" name="askSmelting"> Ask the smelting plugin (glass for the bottles when the controller doesn't)</label>
        <label><input type="checkbox" name="reusePotions"> Use potions from storage: finish part-made ones (e.g. Fire Resistance → splash, Strength → Strength II) and take finished ones first</label>
        <label>Short of ingredients: look again every (minutes)<input name="shortCheckMinutes" type="number" min="1" max="240"></label>
        <label>Free inventory slots to keep<input name="keepFree" type="number" min="1" max="20"></label>
        ${h3("Finished potions")}
        <label>Put them<select name="output"><option value="storage">Into storage (the dumpchest)</option><option value="chest">Into a chest I pick</option></select></label>
        <label class="bw-chest">Output chest (x y z)<input name="outputChest" placeholder="point the bot at it and press the button"></label>
        <div class="bw-chest" style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="output-here">Output chest is the block the bot looks at</button></div>
        <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save</button></div>
      </form>`;
  }
  const NUMS = ["shortCheckMinutes", "keepFree", "findRadius"], TEXT = ["output"], CHECKS = ["askCrafting", "askSmelting", "findStands", "reusePotions"];
  function fill(f, d) {
    const c = d.config, keep = f.botId.value;
    f.botId.innerHTML = `<option value="">(pick a bot)</option>` + d.bots.map(b => `<option value="${b.id}" ${b.storageBot ? "disabled" : ""}>${TorikUI.esc(b.name)}${b.storageBot ? " (storage bot)" : ""}</option>`).join("");
    const typing = f.contains(document.activeElement) && document.activeElement.matches("input,select,textarea");
    if (typing || f.dataset.dirty === "1") { f.botId.value = keep; return; }
    f.botId.value = c.botId ?? "";
    for (const k of [...NUMS, ...TEXT]) f[k].value = c[k] ?? "";
    for (const k of CHECKS) f[k].checked = !!c[k];
    f.stands.value = (c.stands || []).map(xyz).join("\n"); f.water.value = xyz(c.water); f.outputChest.value = xyz(c.outputChest);
    show(f);
  }
  function read(f) {
    const out = { botId: f.botId.value === "" ? null : Number(f.botId.value), stands: f.stands.value, water: f.water.value.trim() || null, outputChest: f.outputChest.value.trim() || null };
    for (const k of NUMS) out[k] = Number(f[k].value);
    for (const k of TEXT) out[k] = f[k].value;
    for (const k of CHECKS) out[k] = f[k].checked;
    return out;
  }
  const show = f => { for (const el of f.querySelectorAll(".bw-chest")) el.style.display = f.output.value === "chest" ? "" : "none"; };

  function ordersHtml(d) {
    const { esc } = TorikUI;
    const rows = d.orders.map(o => `<tr>
      <td><b>${esc(orderName(d, o))}</b> × ${o.count}${o.rule ? `<br><span class="muted">for keep rule #${o.rule} (into ${xyz(o.chest)})</span>` : ""}</td>
      <td>${esc(o.status)}${o.made ? ` · ${o.made}/${o.count}` : ""}<br><span class="muted">${esc(o.message || "")}</span>${o.status !== "done" ? `<br><span class="muted">${esc(previewText(d, o))}</span>` : ""}</td>
      <td style="white-space:nowrap">${["failed", "waiting"].includes(o.status) ? `<button class="action" data-retry="${o.id}">${o.status === "waiting" ? "Look now" : "Try again"}</button>` : ""}<button class="action danger" data-del="${o.id}">Remove</button></td></tr>`).join("");
    return rows ? `<table class="table"><tbody>${rows}</tbody></table>` : '<p class="muted">No orders yet.</p>';
  }
  function rulesHtml(d) {
    const { esc } = TorikUI;
    const rows = (d.rules || []).map(r => `<tr>
      <td><b>${esc(r.label)}</b><br><span class="muted">${r.full ? "keep the chest full" : `keep ${r.keep}`} · chest ${xyz(r.chest)} · every ${r.everyMinutes} min</span></td>
      <td>${r.enabled ? "on" : "off"}${r.lastCheck ? ` · looked ${Math.max(0, Math.round((Date.now() - r.lastCheck) / 60000))} min ago` : " · not looked yet"}<br><span class="muted">${esc(r.note || "")}</span></td>
      <td style="white-space:nowrap"><button class="action" data-rcheck="${r.id}">Check now</button><button class="action" data-rtoggle="${r.id}">${r.enabled ? "Pause" : "Resume"}</button><button class="action danger" data-rdel="${r.id}">Remove</button></td></tr>`).join("");
    const off = rows && !d.running ? `<p class="plugin-error">Auto brewing is off, so these chests aren't being checked. ${esc(d.missing ? `Still needed: ${d.missing}` : "Press Start at the top.")}</p>` : "";
    return rows ? `${off}<table class="table"><tbody>${rows}</tbody></table>` : '<p class="muted">No keep rules yet.</p>';
  }
  function syncVariants(add, d) {
    const p = (d.potions || []).find(x => x.id === add.potion.value), v = add.variant;
    for (const o of v.options) o.disabled = (o.value === "long" && !p?.long) || (o.value === "strong" && !p?.strong);
    if (v.selectedOptions[0]?.disabled) v.value = "base";
  }

  let timer = null;
  TorikUI.registerPage({
    id: "brewing", plugin: "brewing", title: "Auto brewing", label: "Auto brewing", scope: "global", section: "jobs",
    description: "Brew potions: water bottles, the right ingredients in order, fuel, and the finished potions stored.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Auto brewing</h2></div></div>
        <p class="muted">Add an order: the bot gets the ingredients from storage (and asks crafting or smelting for what's missing), fills glass bottles with water, puts nether wart, the potion's ingredient and any redstone, glowstone, fermented spider eye, gunpowder or dragon's breath into its brewing stands in the right order, keeps them fuelled with blaze powder, and puts the finished potions where you choose.</p>
        <p class="plugin-error bw-warn" hidden></p>
        <div class="bot-card"><div class="bot-main"><div class="bot-title"><b class="bw-name"></b> <span class="muted bw-conn"></span></div><p class="muted bw-live"></p></div>
          <div class="bot-actions bw-actions"></div></div>
        <h3>Orders</h3>
        <form class="bot-form bw-add" style="grid-template-columns:2fr 1fr 1fr 1fr auto">
          <label>Potion<select name="potion"></select></label>
          <label>Strength<select name="variant"><option value="base">Normal</option><option value="long">Long (redstone)</option><option value="strong">II (glowstone)</option></select></label>
          <label>Bottle<select name="form"><option value="drink">Drinkable</option><option value="splash">Splash (gunpowder)</option><option value="lingering">Lingering (dragon's breath)</option></select></label>
          <label>How many<input name="count" type="number" min="1" max="1000" value="3"></label>
          <div style="display:flex;align-items:end"><button class="button" type="submit">Add order</button></div>
        </form>
        <div class="bw-orders"></div>
        <h3>Keep a chest stocked</h3>
        <p class="muted">The bot looks in the chest every few minutes, counts that potion, and brews what's missing straight into the chest.</p>
        <form class="bot-form bw-rule" style="grid-template-columns:2fr 1fr 1fr 1fr 1fr">
          <label>Potion<select name="potion"></select></label>
          <label>Strength<select name="variant"><option value="base">Normal</option><option value="long">Long (redstone)</option><option value="strong">II (glowstone)</option></select></label>
          <label>Bottle<select name="form"><option value="splash">Splash (gunpowder)</option><option value="drink">Drinkable</option><option value="lingering">Lingering (dragon's breath)</option></select></label>
          <label>How many to keep<input name="keep" type="number" min="1" max="1000" value="27"></label>
          <label><input type="checkbox" name="full"> Keep the chest full</label>
          <label>Chest (x y z)<input name="chest" placeholder="point the bot at it and press the button"></label>
          <div style="display:flex;align-items:end"><button class="action" type="button" data-rule-chest="1">Chest is the block the bot looks at</button></div>
          <label>Check every (minutes)<input name="everyMinutes" type="number" min="1" max="1440" value="10"></label>
          <div style="display:flex;align-items:end"><button class="button" type="submit">Add rule</button></div>
        </form>
        <div class="bw-rules"></div>
        ${formHtml()}`;
      let data = null;
      const f = section.querySelector(".bw-form"), add = section.querySelector(".bw-add"), rule = section.querySelector(".bw-rule");
      rule.potion.addEventListener("change", () => data && syncVariants(rule, data));
      rule.full.addEventListener("change", () => { rule.keep.disabled = rule.full.checked; });
      rule.onsubmit = async e => {
        e.preventDefault();
        try { const r = await call("/rules", "POST", { potion: rule.potion.value, variant: rule.variant.value, form: rule.form.value, keep: Number(rule.keep.value), full: rule.full.checked, chest: rule.chest.value, everyMinutes: Number(rule.everyMinutes.value) }); TorikUI.toast(r.message || "Rule added"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      f.addEventListener("input", () => { f.dataset.dirty = "1"; show(f); });
      add.potion.addEventListener("change", () => data && syncVariants(add, data));
      const call = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/brewing${path}`, { method, body: JSON.stringify(body) }); draw(); return data; };
      f.onsubmit = async e => {
        e.preventDefault();
        try { await call("/config", "PUT", read(f)); f.dataset.dirty = "0"; document.activeElement?.blur?.(); draw(); TorikUI.toast("Auto brewing settings saved"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      add.onsubmit = async e => {
        e.preventDefault();
        try { const r = await call("/orders", "POST", { potion: add.potion.value, variant: add.variant.value, form: add.form.value, count: Number(add.count.value) }); TorikUI.toast(r.message || "Order added"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.addEventListener("click", async e => {
        const t = e.target.closest("[data-act],[data-del],[data-retry],[data-rdel],[data-rtoggle],[data-rcheck],[data-rule-chest]"); if (!t || t.closest(".bw-add")) return;
        e.preventDefault();
        try {
          if (t.dataset.ruleChest) { const r = await TorikUI.api("/api/brewing/look-chest", { method: "POST", body: "{}" }); rule.chest.value = xyz(r.chest); return TorikUI.toast(`Chest ${xyz(r.chest)}`); }
          if (t.dataset.rdel) { await call(`/rules/${t.dataset.rdel}`, "DELETE"); return TorikUI.toast("Rule removed"); }
          if (t.dataset.rtoggle) { await call(`/rules/${t.dataset.rtoggle}/toggle`); return TorikUI.toast("Rule changed"); }
          if (t.dataset.rcheck) { const r = await call(`/rules/${t.dataset.rcheck}/check`); return TorikUI.toast(r.message || "Checking"); }
          if (t.dataset.del) { await call(`/orders/${t.dataset.del}`, "DELETE"); return TorikUI.toast("Order removed"); }
          if (t.dataset.retry) { await call(`/orders/${t.dataset.retry}/retry`); return TorikUI.toast("Queued again"); }
          const act = t.dataset.act;
          if (f.dataset.dirty === "1" && ["start", "stand-here", "find-stands", "water-here", "output-here"].includes(act)) { await call("/config", "PUT", read(f)); f.dataset.dirty = "0"; }
          if (act.endsWith("-here") || act === "find-stands") { f.dataset.dirty = "0"; t.blur(); }
          const r = await call(`/${act}`);
          TorikUI.toast(r.message || { start: "Auto brewing started", stop: "Auto brewing stopped" }[act] || "Done");
        } catch (err) { TorikUI.toast(err.message); }
      });
      async function reload() { try { data = await TorikUI.api("/api/brewing"); draw(); } catch {} }
      function draw() {
        if (!data) return;
        const { esc } = TorikUI, d = data, b = d.bots.find(x => x.id === d.config.botId);
        const warn = [];
        if (!d.plugins.core) warn.push("Auto brewing needs TorikBot core rc.48 or newer (it opens brewing stands). Upload the new core on the Plugins page.");
        if (!d.plugins.storage) warn.push("The storage plugin isn't running: the bot can only use what it carries.");
        if (!d.plugins.crafting && d.config.askCrafting) warn.push("The crafting plugin isn't running: it can't ask for glass bottles, blaze powder and the like.");
        if (d.job?.problems?.length) warn.push(...d.job.problems.slice(-3));
        const w = section.querySelector(".bw-warn"); w.hidden = !warn.length; w.innerHTML = warn.map(esc).join("<br>");
        section.querySelector(".bw-name").textContent = b ? b.name : "No bot picked";
        section.querySelector(".bw-conn").textContent = b ? `· ${b.status}${b.otherJob ? ` · also ${b.otherJob}` : ""}` : "";
        section.querySelector(".bw-live").textContent = statusLine(d);
        section.querySelector(".bw-pos").textContent = d.bot ? `The bot is at ${xyz(d.bot.position)}` : "The bot isn't in game";
        section.querySelector(".bw-actions").innerHTML = d.running ? `<button class="action danger" data-act="stop">Stop</button>` : `<button class="button" data-act="start" ${d.missing ? "disabled" : ""}>Start</button>`;
        if (!add.potion.options.length) { add.potion.innerHTML = d.potions.map(p => `<option value="${p.id}">${esc(p.id === "awkward" ? "Awkward Potion" : p.label.replace(/^the /, ""))}</option>`).join(""); add.potion.value = "strength"; }
        if (!rule.potion.options.length) { rule.potion.innerHTML = add.potion.innerHTML; rule.potion.value = "healing"; }
        syncVariants(add, d); syncVariants(rule, d);
        section.querySelector(".bw-orders").innerHTML = ordersHtml(d);
        section.querySelector(".bw-rules").innerHTML = rulesHtml(d);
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

  TorikUI.registerPage({
    id: "brewing-bot", plugin: "brewing", title: "Auto brewing", scope: "role", role: "brewing", roleLabel: "Auto brewing",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Auto brewing</h2></div></div><p class="muted bw-b-live"></p>
        <p class="muted">Orders and settings: <a href="/brewing" style="color:#9fdcb0">Auto brewing page</a>.</p>`;
    },
    onShow(section) {
      const refresh = () => TorikUI.api("/api/brewing").then(d => { section.querySelector(".bw-b-live").textContent = statusLine(d); }).catch(() => {});
      refresh();
      clearInterval(section._t);
      section._t = setInterval(() => { if (section.hidden) return clearInterval(section._t); refresh(); }, 3000);
    }
  });
})();
