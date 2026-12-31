// Kits page (Jobs): gear presets, kits, orders and settings.
(function () {
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const roman = n => ROMAN[n] || String(n);
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const note = t => `<p class="muted" style="grid-column:1/-1;margin:0">${t}</p>`;
  const row = "display:flex;gap:6px;align-items:end;flex-wrap:wrap;grid-column:1/-1";

  function statusLine(d) {
    const j = d.job;
    if (!d.running) return "Off";
    if (!j) return d.anvil?.botId == null ? "Waiting: pick the kits bot first (Settings)" : "Starting…";
    const bits = [j.detail || j.status];
    if (j.piece) bits.push(`working on ${j.piece}`);
    if (j.steps?.length) bits.push(`anvil steps ${j.steps.filter(s => s.done).length}/${j.steps.length}`);
    if (j.xp) bits.push(`XP level ${j.xp.level}${j.farmTo ? ` → ${j.farmTo}` : ""}`);
    if (j.combines) bits.push(`${j.combines} anvil steps, ${j.levelsSpent} levels spent`);
    return bits.join(" · ");
  }
  let maxOf = {};   // enchantment name (lower case) -> most levels, from the last load
  const enchText = es => es.length ? es.map(e => e.level === 1 && (maxOf[String(e.name).toLowerCase()] || 1) <= 1 ? e.name : `${e.name} ${roman(e.level)}`).join(", ") : "no enchantments";
  const estText = e => e.tooExpensive ? "an anvil step would go over the level limit (Settings: set most levels for one step to 0 if your server has no limit)" : e.steps ? `${e.steps} anvil steps, about ${e.levels} levels (${e.points} XP points), at most ${e.maxStep} at once${e.overLimit ? " — over your level limit: set \"most levels for one step\" to 0 if the server allows it" : ""}` : "no anvil work";

  function enchRow(e = {}) { return `<div class="kt-ench" style="${row}"><label>Enchantment<input name="ename" list="kt-enchants" value="${TorikUI.esc(e.name || "")}" maxlength="40" placeholder="Protection"></label><label>Level<input name="elevel" type="number" min="1" max="30" value="${e.level || 1}" style="width:5em"></label><label class="inline" title="Ticked: a kit waits until this book is there. Not ticked: when no bot can get the book for a while, the kit is made without it."><input name="emust" type="checkbox" ${e.must ? "checked" : ""}> Must have</label><button class="action danger" type="button" data-rm>×</button></div>`; }
  function gearRow(d, x = {}) { return `<div class="kt-kg" style="${row}"><label>Gear preset<select name="gid">${d.gear.map(g => `<option value="${g.id}" ${g.id === x.gearId ? "selected" : ""}>${TorikUI.esc(g.name)}</option>`).join("")}</select></label><label>How many<input name="gcount" type="number" min="1" max="27" value="${x.count || 1}" style="width:5em"></label><button class="action danger" type="button" data-rm>×</button></div>`; }
  function extraRow(x = {}) { return `<div class="kt-kx" style="${row}"><label>Item<input name="xitem" list="kt-items" value="${TorikUI.esc(x.label || x.item || "")}" placeholder="Golden Apple"></label><label>How many<input name="xcount" type="number" min="1" max="1728" value="${x.count || 1}" style="width:6em"></label><label class="inline" title="Ticked: a kit waits until there is enough of it. Not ticked: when no bot can get it for a while, the kit is made with what there is."><input name="xmust" type="checkbox" ${x.must ? "checked" : ""}> Must have</label><button class="action danger" type="button" data-rm>×</button></div>`; }

  // What no bot can get right now, why, and what that means for the kits.
  const day = t => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  function missingRow(m, d) {
    const { esc } = TorikUI, must = m.mustFor, opt = m.optionalFor, says = [];
    if (must.length) says.push(`Kits wait for it: it's a must for ${must.join(", ")}.`);
    if (opt.length || !must.length) says.push(d.config.leaveOut === false ? "Kits wait for it." : m.over ? `${must.length ? `${opt.join(", ")}: made` : "Kits are made"} without it until it's there again.` : `${must.length ? `${opt.join(", ")}: made` : "Kits are made"} without it from ${day(m.leaveAt)}, if it isn't there by then.`);
    if (m.left) says.push(`${m.left} made without it so far.`);
    return `<div class="bot-card kt-miss"><div class="bot-main"><div class="bot-title"><b>${esc(m.what)}</b> <span class="muted">· missing since ${esc(day(m.since))}</span></div><p class="muted">${esc(m.why.charAt(0).toUpperCase() + m.why.slice(1))}. ${esc(says.join(" "))}</p></div>${opt.length && !m.over && d.config.leaveOut !== false ? `<div class="bot-actions"><button class="action" data-leave="${esc(m.key)}">Don't wait for it</button></div>` : ""}</div>`;
  }

  let timer = null;
  TorikUI.registerPage({
    id: "kits", plugin: "kits", title: "Kits", label: "Kits", scope: "global", section: "jobs",
    description: "Order enchanted gear, or whole kits packed in a shulker box.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Kits</h2></div></div>
        <p class="muted">Make gear presets (armour, tools and weapons with the enchantments you want) and kits (presets plus food, totems and anything else). Order a kit and it arrives packed in a shulker box, or order one piece on its own. The kits bot does it at its own anvil, with the Auto anvil plugin's code (the Auto anvil's own bot keeps doing its own orders). Missing gear is crafted (ProjectE red matter gear too), and the kits bot makes missing books itself from the librarian's books. The books go on in the cheapest order, and the bot farms XP for each step with the XP farm.</p>
        <p class="plugin-error kt-warn" hidden></p>
        <div class="bot-card"><div class="bot-main"><div class="bot-title"><b class="kt-name"></b> <span class="muted kt-conn"></span></div><p class="muted kt-live"></p></div><div class="bot-actions kt-actions"></div></div>
        <div class="kt-helpers"></div>
        <div class="kt-missing" hidden></div>
        <h3>Order</h3>
        <form class="bot-form kt-order" style="grid-template-columns:2fr 1fr auto">
          <label>Kit or gear preset<select name="what"></select></label>
          <label>How many<input name="count" type="number" min="1" max="64" value="1"></label>
          <div style="display:flex;align-items:end"><button class="button" type="submit">Order</button></div>
        </form>
        <div class="kt-orders"></div>
        <h3>Gear presets</h3>
        <div class="kt-gear-list"></div>
        <form class="bot-form kt-gear">
          <input type="hidden" name="id">
          <label>Preset name<input name="name" maxlength="40" placeholder="PvP sword"></label>
          <label>Item (ProjectE gear too, e.g. Red Matter Sword)<input name="item" list="kt-gear-items" placeholder="Netherite Sword"></label>
          <div class="kt-enchs" style="grid-column:1/-1;display:grid;gap:6px"></div>
          <div style="${row}"><button class="action" type="button" data-add-ench>Add enchantment</button><button class="button" type="submit">Save preset</button><button class="action" type="button" data-new-gear>New preset</button></div>
        </form>
        <h3>Kits</h3>
        <div class="kt-kit-list"></div>
        <form class="bot-form kt-kit">
          <input type="hidden" name="id">
          <label>Kit name<input name="name" maxlength="40" placeholder="PvP kit"></label>
          <label>Shulker box<select name="shulker"></select></label>
          ${note("Gear (each piece takes one slot)")}
          <div class="kt-kgs" style="grid-column:1/-1;display:grid;gap:6px"></div>
          <div style="${row}"><button class="action" type="button" data-add-kg>Add gear</button></div>
          ${note("Extras: food, totems, blocks, anything plain from storage (a stack per slot). A shulker box holds 27 slots.")}
          <div class="kt-kxs" style="grid-column:1/-1;display:grid;gap:6px"></div>
          <div style="${row}"><button class="action" type="button" data-add-kx>Add extra</button><button class="button" type="submit">Save kit</button><button class="action" type="button" data-new-kit>New kit</button></div>
        </form>
        <datalist id="kt-enchants"></datalist><datalist id="kt-gear-items"></datalist><datalist id="kt-items"></datalist>
        <form class="bot-form kt-form">
          ${h3("Settings")}
          <label>Kits bot<select name="botId"></select></label>
          <label>Kits anvil (x y z; first taken from the Auto anvil's spot)<input name="anvil" placeholder="point the kits bot at the anvil and press the button"></label>
          <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="anvil-here">Anvil is the block the bot looks at</button></div>
          <label>Packing spot (x y z: it places the shulker box here, fills it and breaks it)<input name="packSpot" placeholder="point the bot at the floor and press the button"></label>
          <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="pack-here">On top of the block the bot looks at</button></div>
          <label>Finished kits and gear go<select name="output"><option value="storage">Into storage (the dumpchest)</option><option value="chest">Into a chest I pick</option></select></label>
          <label class="kt-chest">Output chest (x y z)<input name="outputChest" placeholder="point the bot at it and press the button"></label>
          <div class="kt-chest" style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="output-here">Output chest is the block the bot looks at</button></div>
          <label><input type="checkbox" name="craftGear"> Ask the crafting plugin for gear storage hasn't got</label>
          <label><input type="checkbox" name="craftShulkers"> Ask the crafting plugin for a shulker box when storage has no empty one</label>
          <label><input type="checkbox" name="namedShulkers"> Use an empty shulker box that has a name (like "Starter Kit") when storage has no plain one; the kit keeps that name</label>
          <label>Take books first from<select name="bookFirst"><option value="chest">the enchantment's own chest (the librarian's "Critical" chest)</option><option value="storage">the storage network</option></select></label>
          <label><input type="checkbox" name="mergeBooks"> Combine books with each other first (fewer XP levels in total; off = every book goes straight onto the piece)</label>
          <label><input type="checkbox" name="askAnvil"> Ask the Auto anvil for books storage hasn't got (level II and up)</label>
          <label>Look again at waiting orders every (minutes)<input name="checkMinutes" type="number" min="1" max="240"></label>
          <label title="Leave at 0 when the server never says Too Expensive!">Most levels for one anvil step (0 = no limit)<input name="limit" type="number" min="0" max="10000"></label>
          <label title="Your server caps anvil prices instead of saying Too Expensive!. Estimates and XP farming use this; a higher real price raises it.">The server's highest anvil price (0 = no cap)<input name="costCap" type="number" min="0" max="10000"></label>
          <label>Free inventory slots to keep<input name="keepFree" type="number" min="1" max="20"></label>
          <label><input type="checkbox" name="leaveOut"> Make a kit without what can't be had for a while (everything that isn't ticked "Must have")</label>
          <label>How long to wait for it first (minutes)<input name="leaveOutMinutes" type="number" min="5" max="10080"></label>
          ${h3("Helper bots")}
          ${note("Extra bots share the work: each takes a piece whose gear and books are ready, enchants it at the same anvil and puts it in storage; the Auto anvil's bot packs the kits. Only one bot farms at an XP farm stand spot at a time (they'd fight over the mobs), so give a helper its own stand spot on the XP farm page to farm at the same time.")}
          <div class="kt-helper-picks" style="grid-column:1/-1;display:flex;gap:14px;flex-wrap:wrap"></div>
          <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save settings</button></div>
        </form>`;
      let data = null;
      const $ = q => section.querySelector(q);
      const f = $(".kt-form"), gf = $(".kt-gear"), kf = $(".kt-kit"), of = $(".kt-order");
      const call = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/kits${path}`, { method, body: JSON.stringify(body) }); draw(); return data; };
      f.addEventListener("input", () => { f.dataset.dirty = "1"; showChest(); });
      const showChest = () => { for (const el of f.querySelectorAll(".kt-chest")) el.style.display = f.output.value === "chest" ? "" : "none"; };
      const readCfg = () => ({ botId: f.botId.value ? Number(f.botId.value) : null, anvil: f.anvil.value.trim() || null, packSpot: f.packSpot.value.trim() || null, output: f.output.value, outputChest: f.outputChest.value.trim() || null,
        bookFirst: f.bookFirst.value, craftGear: f.craftGear.checked, craftShulkers: f.craftShulkers.checked, namedShulkers: f.namedShulkers.checked, askAnvil: f.askAnvil.checked, mergeBooks: f.mergeBooks.checked, leaveOut: f.leaveOut.checked, leaveOutMinutes: Number(f.leaveOutMinutes.value), helpers: [...f.querySelectorAll("[name=helper]:checked")].map(x => Number(x.value)), checkMinutes: Number(f.checkMinutes.value), limit: Number(f.limit.value), costCap: Number(f.costCap.value), keepFree: Number(f.keepFree.value) });
      f.onsubmit = async e => { e.preventDefault(); try { await call("/config", "PUT", readCfg()); f.dataset.dirty = "0"; document.activeElement?.blur?.(); draw(); TorikUI.toast("Kits settings saved"); } catch (err) { TorikUI.toast(err.message); } };
      of.onsubmit = async e => {
        e.preventDefault();
        const [type, ref] = of.what.value.split(":");
        try { const r = await call("/orders", "POST", { type, ref: Number(ref), count: Number(of.count.value) }); TorikUI.toast(r.message || "Ordered"); } catch (err) { TorikUI.toast(err.message); }
      };
      gf.onsubmit = async e => {
        e.preventDefault();
        const enchants = [...gf.querySelectorAll(".kt-ench")].map(r => ({ name: r.querySelector("[name=ename]").value, level: Number(r.querySelector("[name=elevel]").value), must: r.querySelector("[name=emust]").checked })).filter(x => x.name.trim());
        try { const r = await call("/gear", "POST", { id: gf.id.value ? Number(gf.id.value) : undefined, name: gf.name.value, item: gf.item.value, enchants }); TorikUI.toast(r.message); clearGear(); } catch (err) { TorikUI.toast(err.message); }
      };
      kf.onsubmit = async e => {
        e.preventDefault();
        const gear = [...kf.querySelectorAll(".kt-kg")].map(r => ({ gearId: Number(r.querySelector("[name=gid]").value), count: Number(r.querySelector("[name=gcount]").value) }));
        const extras = [...kf.querySelectorAll(".kt-kx")].map(r => ({ item: r.querySelector("[name=xitem]").value, count: Number(r.querySelector("[name=xcount]").value), must: r.querySelector("[name=xmust]").checked })).filter(x => x.item.trim());
        try { const r = await call("/kits", "POST", { id: kf.id.value ? Number(kf.id.value) : undefined, name: kf.name.value, shulker: kf.shulker.value, gear, extras }); TorikUI.toast(r.message); clearKit(); } catch (err) { TorikUI.toast(err.message); }
      };
      function clearGear() { gf.id.value = ""; gf.name.value = ""; gf.item.value = ""; $(".kt-enchs").innerHTML = enchRow(); }
      function clearKit() { kf.id.value = ""; kf.name.value = ""; kf.shulker.value = "any"; $(".kt-kgs").innerHTML = ""; $(".kt-kxs").innerHTML = ""; }
      clearGear();
      // A new name gets the usual tick for it, until the tick is set by hand.
      section.addEventListener("change", e => {
        const t = e.target, row = t.closest?.(".kt-ench,.kt-kx"); if (!row || !data) return;
        if (/^[ex]must$/.test(t.name)) { row.dataset.set = "1"; return; }
        if (row.dataset.set || !/^(ename|xitem)$/.test(t.name)) return;
        const plain = t.value.toLowerCase().replace(/[^a-z0-9]+/g, "");
        if (t.name === "ename") row.querySelector("[name=emust]").checked = (data.mustNames || []).includes(plain);
        else row.querySelector("[name=xmust]").checked = (data.mustItems || []).some(i => i.replace(/_/g, "") === plain);
      });
      section.addEventListener("click", async e => {
        const t = e.target.closest("[data-act],[data-del],[data-retry],[data-rm],[data-add-ench],[data-add-kg],[data-add-kx],[data-new-gear],[data-new-kit],[data-edit-gear],[data-del-gear],[data-edit-kit],[data-del-kit],[data-order],[data-leave]"); if (!t) return;
        e.preventDefault();
        const d = t.dataset;
        try {
          if (d.rm !== undefined) return t.parentElement.remove();
          if (d.addEnch !== undefined) return $(".kt-enchs").insertAdjacentHTML("beforeend", enchRow());
          if (d.addKg !== undefined) { if (!data.gear.length) return TorikUI.toast("Make a gear preset first"); return $(".kt-kgs").insertAdjacentHTML("beforeend", gearRow(data)); }
          if (d.addKx !== undefined) return $(".kt-kxs").insertAdjacentHTML("beforeend", extraRow());
          if (d.newGear !== undefined) return clearGear();
          if (d.newKit !== undefined) return clearKit();
          if (d.editGear) { const g = data.gear.find(x => x.id === Number(d.editGear)); gf.id.value = g.id; gf.name.value = g.name; gf.item.value = g.label; $(".kt-enchs").innerHTML = g.enchants.map(enchRow).join("") || enchRow(); gf.scrollIntoView({ behavior: "smooth" }); return; }
          if (d.editKit) { const k = data.kits.find(x => x.id === Number(d.editKit)); kf.id.value = k.id; kf.name.value = k.name; kf.shulker.value = k.shulker; $(".kt-kgs").innerHTML = k.gear.map(x => gearRow(data, x)).join(""); $(".kt-kxs").innerHTML = k.extras.map(extraRow).join(""); kf.scrollIntoView({ behavior: "smooth" }); return; }
          if (d.delGear) { await call(`/gear/${d.delGear}`, "DELETE"); return TorikUI.toast("Preset removed"); }
          if (d.delKit) { await call(`/kits/${d.delKit}`, "DELETE"); return TorikUI.toast("Kit removed"); }
          if (d.order) { const [type, ref] = d.order.split(":"); const r = await call("/orders", "POST", { type, ref: Number(ref), count: 1 }); return TorikUI.toast(r.message); }
          if (d.leave) { const r = await call(`/missing/${encodeURIComponent(d.leave)}/leave-out`); return TorikUI.toast(r.message); }
          if (d.del) { await call(`/orders/${d.del}`, "DELETE"); return TorikUI.toast("Order removed"); }
          if (d.retry) { await call(`/orders/${d.retry}/retry`); return TorikUI.toast("Queued again"); }
          const act = d.act;
          if (f.dataset.dirty === "1" && ["start", "pack-here", "output-here", "anvil-here"].includes(act)) { await call("/config", "PUT", readCfg()); f.dataset.dirty = "0"; }
          if (act.endsWith("-here")) { f.dataset.dirty = "0"; t.blur(); }
          const r = await call(`/${act}`);
          TorikUI.toast(r.message || { start: "Kits started", stop: "Kits stopped", "output-here": "Output chest saved" }[act] || "Done");
        } catch (err) { TorikUI.toast(err.message); }
      });
      async function reload() { try { data = await TorikUI.api("/api/kits"); draw(); } catch {} }
      function draw() {
        if (!data) return;
        const { esc } = TorikUI, d = data;
        const warn = [];
        if (!d.plugins.anvil) warn.push("Turn on the Auto anvil plugin (1.2.0 or newer): kits use its code for the books and the anvil.");
        if (d.anvil?.botId == null) warn.push("Pick the kits bot in Settings below.");
        else if (d.anvil?.autoAnvilBot === d.anvil.botId && d.anvil.running) warn.push("The kits bot also runs the Auto anvil job: pick another bot for one of them.");
        if (!d.plugins.xpfarm) warn.push("Turn on the XP farm plugin: the bot farms the levels for the anvil with it.");
        else if (d.plugins.xpReady) warn.push(`XP farm for this bot: ${d.plugins.xpReady}`);
        if (!d.plugins.storage) warn.push("The storage plugin isn't running: gear, books and extras come from storage.");
        else if (!d.plugins.storageKeys) warn.push("Update the storage plugin to 1.21.1 and core to rc.50 for ProjectE gear from storage.");
        if (!d.plugins.crafting) warn.push("The crafting plugin isn't running: missing gear and shulker boxes can't be crafted.");
        const w = $(".kt-warn"); w.hidden = !warn.length; w.innerHTML = warn.map(esc).join("<br>");
        $(".kt-name").textContent = d.anvil?.botName || "No kits bot";
        $(".kt-conn").textContent = d.bot ? `· ${d.bot.status} · level ${d.bot.xp}${d.job?.order ? ` · ${d.job.status === "farming XP" ? "farming XP at the XP farm" : d.job.status === "enchanting" ? "at the anvil" : d.job.status === "making books" ? "making books" : "on a kits order"}` : ""}` : "· not in game";
        $(".kt-live").textContent = statusLine(d);
        $(".kt-helpers").innerHTML = (d.helpers || []).map(h => `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(h.name)}</b> <span class="muted">· helper · ${h.online ? `level ${h.xp ?? "?"}` : "not in game"}</span></div><p class="muted">${esc(h.job ? statusLine({ running: d.running, job: h.job }) : d.running ? (h.online ? "starting…" : "waiting for it to log in") : "Off")}${h.xpReady ? ` · XP farm: ${esc(h.xpReady)}` : ""}</p></div></div>`).join("");
        const miss = $(".kt-missing"); miss.hidden = !d.missing?.length; miss.innerHTML = d.missing?.length ? `<h3>Missing right now</h3>${d.missing.map(m => missingRow(m, d)).join("")}` : "";
        $(".kt-actions").innerHTML = d.running ? `<button class="action danger" data-act="stop">Stop</button>` : `<button class="button" data-act="start">Start</button>`;
        maxOf = Object.fromEntries(d.enchantments.map(e => [String(e.name).toLowerCase(), e.max || 1]));
        $("#kt-enchants").innerHTML = d.enchantments.map(e => `<option value="${esc(e.name)}">${e.custom ? "server enchant" : ""}${e.max > 1 ? ` (max ${roman(e.max)})` : ""}</option>`).join("");
        $("#kt-gear-items").innerHTML = d.gearItems.map(i => `<option value="${esc(i.label)}">${i.projecte ? "ProjectE" : ""}</option>`).join("");
        if (!$("#kt-items").children.length) TorikUI.api("/api/crafting/items").then(r => { $("#kt-items").innerHTML = (r.items || []).map(i => `<option value="${esc(i.label)}">`).join(""); }).catch(() => {});
        const keep = of.what.value;
        of.what.innerHTML = [...d.kits.map(k => `<option value="kit:${k.id}">Kit: ${esc(k.name)}</option>`), ...d.gear.map(g => `<option value="gear:${g.id}">${esc(g.name)} (${esc(g.label)})</option>`)].join("") || `<option value="">Make a preset or kit first</option>`;
        if (keep && [...of.what.options].some(o => o.value === keep)) of.what.value = keep;
        if (!kf.shulker.options.length) kf.shulker.innerHTML = `<option value="any">Any colour</option>` + d.shulkers.map(s => `<option value="${s}">${s.replace(/_/g, " ")}</option>`).join("");
        const rows = d.orders.map(o => `<tr><td><b>${esc(o.name)}</b> ${o.type === "kit" ? "kit" : ""} × ${o.count}</td>
          <td>${esc(o.status)}${o.made ? ` · ${o.made}/${o.count}` : ""}<br><span class="muted">${esc(o.message || "")}${o.leftOut?.length && o.status !== "done" ? ` · so far without ${esc(o.leftOut.join(", "))}` : ""}</span></td>
          <td style="white-space:nowrap">${["failed", "waiting"].includes(o.status) ? `<button class="action" data-retry="${o.id}">${o.status === "waiting" ? "Look now" : "Try again"}</button>` : ""}<button class="action danger" data-del="${o.id}">Remove</button></td></tr>`).join("");
        $(".kt-orders").innerHTML = rows ? `<table class="table"><tbody>${rows}</tbody></table>` : '<p class="muted">No orders yet.</p>';
        $(".kt-gear-list").innerHTML = d.gear.length ? `<table class="table"><tbody>${d.gear.map(g => `<tr><td><b>${esc(g.name)}</b><br><span class="muted">${esc(g.label)}</span></td><td>${esc(enchText(g.enchants))}${g.enchants.some(e => !e.must) && d.config.leaveOut !== false ? `<br><span class="muted">Can be left out: ${esc(enchText(g.enchants.filter(e => !e.must)))}</span>` : ""}<br><span class="muted">${esc(estText(g.estimate))}</span></td>
          <td style="white-space:nowrap"><button class="button" data-order="gear:${g.id}">Order one</button><button class="action" data-edit-gear="${g.id}">Edit</button><button class="action danger" data-del-gear="${g.id}">Remove</button></td></tr>`).join("")}</tbody></table>` : '<p class="muted">No gear presets yet.</p>';
        const gName = id => d.gear.find(g => g.id === id)?.name || "?";
        $(".kt-kit-list").innerHTML = d.kits.length ? `<table class="table"><tbody>${d.kits.map(k => `<tr><td><b>${esc(k.name)}</b><br><span class="muted">${k.slots}/27 slots · ${esc(k.shulker === "any" ? "any shulker box" : k.shulker.replace(/_/g, " "))}</span></td>
          <td>${esc([...k.gear.map(x => `${x.count > 1 ? `${x.count}x ` : ""}${gName(x.gearId)}`), ...k.extras.map(x => `${x.count} ${x.label}`)].join(", "))}</td>
          <td style="white-space:nowrap"><button class="button" data-order="kit:${k.id}">Order one</button><button class="action" data-edit-kit="${k.id}">Edit</button><button class="action danger" data-del-kit="${k.id}">Remove</button></td></tr>`).join("")}</tbody></table>` : '<p class="muted">No kits yet.</p>';
        const typing = f.contains(document.activeElement) && document.activeElement.matches("input,select,textarea");
        if (!typing && f.dataset.dirty !== "1") {
          const c = d.config;
          f.botId.innerHTML = `<option value="">Pick a bot</option>` + (d.bots || []).map(b => `<option value="${b.id}" ${b.id === c.botId ? "selected" : ""}>${esc(b.name)}</option>`).join("");
          f.anvil.value = xyz(c.anvil);
          f.packSpot.value = xyz(c.packSpot); f.output.value = c.output; f.bookFirst.value = c.bookFirst || "chest"; f.outputChest.value = xyz(c.outputChest);
          for (const k of ["craftGear", "craftShulkers", "namedShulkers", "askAnvil", "mergeBooks", "leaveOut"]) f[k].checked = !!c[k];
          for (const k of ["checkMinutes", "limit", "costCap", "keepFree", "leaveOutMinutes"]) f[k].value = c[k];
          $(".kt-helper-picks").innerHTML = (d.bots || []).filter(b => b.id !== c.botId).map(b => `<label><input type="checkbox" name="helper" value="${b.id}" ${(c.helpers || []).includes(b.id) ? "checked" : ""}> ${esc(b.name)}</label>`).join("") || '<span class="muted">No other bots yet.</span>';
          showChest();
        }
      }
      section._reload = reload;
    },
    onShow(section) {
      section._reload();
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 3000);
    }
  });
})();
