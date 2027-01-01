// Crafting page (Jobs). Loaded by TorikBot before the dashboard script.
(function () {
  const inputStyle = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit";
  let data = null, items = null, timer = null;

  const statusText = { queued: "Waiting", waiting: "Getting ingredients", running: "Crafting", done: "Done", failed: "Stopped", cancelled: "Cancelled" };

  // "oak planks 64", "64 oak_planks", "oak_planks x64", "stick, 32" -> { name, count }
  function parseLines(text) {
    return String(text).split(/\n|;/).map(l => l.trim()).filter(Boolean).map(l => {
      let m = /^(\d+)\s*x?\s+(.+)$/i.exec(l) || null;
      if (m) return { name: m[2].trim(), count: Number(m[1]) };
      m = /^(.+?)[\s,]*x?\s*(\d+)$/i.exec(l);
      if (m) return { name: m[1].replace(/[,\s]+$/, "").trim(), count: Number(m[2]) };
      return { name: l, count: 1 };
    });
  }

  function orderRow(o) {
    const { esc } = TorikUI;
    const pct = o.count ? Math.round(100 * o.made / o.count) : 0;
    const buttons = [
      ["queued", "waiting", "running"].includes(o.status) ? `<button class="action danger" data-cancel="${o.id}">Cancel</button>` : "",
      ["failed", "cancelled"].includes(o.status) ? `<button class="action" data-retry="${o.id}">Try again</button>` : "",
      o.status !== "running" ? `<button class="action" data-remove="${o.id}">Remove</button>` : ""
    ].join(" ");
    return `<tr><td>#${o.id}</td><td><b>${esc(o.label)}</b>${o.buy ? ' <span class="muted">(from the shop)</span>' : ""}${o.fromRule ? ' <span class="muted">(rule)</span>' : o.requester ? ` <span class="muted">(for ${esc(o.requester)})</span>` : ""}</td><td>${o.made} / ${o.count}${(o.status === "running" || o.made) && pct <= 100 ? ` <span class="muted">(${pct}%)</span>` : ""}</td>
      <td>${esc(o.buy && o.status === "running" ? "Buying" : o.buy && o.status === "waiting" ? "Later" : statusText[o.status] || o.status)}</td><td class="muted">${esc(o.message || "")}</td><td style="white-space:nowrap">${buttons}</td></tr>`;
  }

  function render(section) {
    const { esc } = TorikUI;
    if (!data) return;
    const c = data.config;
    const warn = [];
    if (!data.storageApi) warn.push("The storage plugin 1.17.0 or newer is needed: crafting gets its ingredients through it. Update it on the Plugins page.");
    if (c.botId == null) warn.push("Choose the crafting bot below.");
    if (c.source === "supply" && !window.torikPlugins?.yourChests && !data.supplyChests.length) warn.push("Set up a supply chest: in Chest Manager give a chest next to a crafting table the role Bring-To. The storage bot brings the ingredients there.");
    const cond = data.condenser;
    if (cond?.role && cond.role !== "ignore") warn.push(`The Matter Condenser is registered as a ${cond.role} chest. Set it to Ignore in Chest Manager, or the storage bot puts items in it.`);
    section.querySelector("#cr-condenser").innerHTML = !cond ? "" : cond.stopped || cond.stoppedDark
      ? `<p class="warn">Matter Condenser stopped${cond.stopped ? "" : " for Dark Matter"}: ${esc(cond.stopped || cond.stoppedDark)}. Look at the condenser first. <button class="action" type="button" data-condenser-resume>Resume</button></p>`
      : `<p class="muted">Matter Condenser: ${cond.pending ? `${cond.pending} diamond blocks are in it` : cond.lastBatch ? `last batch made ${cond.lastBatch.dark ? `${cond.lastBatch.dark} dark matter` : `${cond.lastBatch.red} red matter`} from ${cond.lastBatch.blocks} diamond blocks` : "ready; the first batch is a test with 19 diamond blocks"}.</p>`;
    const buy = data.buying || {}, sellLabel = c.buy.sell.replace(/_/g, " ");
    if (c.buy.enabled && !buy.shop) warn.push("Buying needs a newer Shop plugin. Update it on the Plugins page.");
    section.querySelector("#cr-buying").innerHTML = !c.buy.enabled ? "" : buy.stopped
      ? `<p class="warn">Buying stopped: ${esc(buy.stopped)}. Look at the bot and storage first. <button class="action" type="button" data-buying-resume>Resume</button>${buy.shopStopped ? ' Then press "Allow buying again" on the Shop page too.' : ""}</p>`
      : buy.shopStopped ? `<p class="warn">The Shop plugin stopped buying for this bot: ${esc(buy.shopStopped)}. Look at the bot first, then press "Allow buying again" on the Shop page.</p>`
      : `<p class="muted">Buying: ${buy.soldToday || 0} of at most ${c.buy.daily} ${esc(sellLabel)} sold today, and ${(buy.spentToday || 0).toLocaleString()} ${buy.maySpend != null ? `of at most ${buy.maySpend.toLocaleString()} ` : ""}spent (money the bot already had counts too). ${c.buy.keep} always stay in storage.${buy.notFor?.length ? ` Never bought to trade with villagers, nor what it's made of: ${esc(buy.notFor.map(n => n.replace(/_/g, " ")).join(", "))}.` : ""}</p>`;
    section.querySelector("#cr-warn").innerHTML = warn.map(w => `<p class="warn">${esc(w)}</p>`).join("");

    const f = section.querySelector("#cr-settings");
    if (!f.dataset.touched) {
      f.botId.innerHTML = `<option value="">Choose a bot</option>` + data.bots.map(b => `<option value="${b.id}" ${b.storage ? "disabled" : ""}>${esc(b.name)}${b.storage ? " (storage bot)" : b.online ? "" : " (offline)"}</option>`).join("");
      f.botId.value = c.botId ?? "";
      f.source.value = c.source || "network";
      f.supplyChestId.closest("label").hidden = f.source.value !== "supply";
      f.supplyChestId.innerHTML = `<option value="">${data.supplyChests.length ? "Choose a Bring-To chest" : "No Bring-To chest yet"}</option>` + data.supplyChests.map(s => `<option value="${s.id}">${esc(s.name)} (${s.x}, ${s.y}, ${s.z})</option>`).join("");
      f.supplyChestId.value = c.supplyChestId ?? (data.supplyChests.length === 1 ? data.supplyChests[0].id : "");
      f.table.value = c.table ? `${c.table.x} ${c.table.y} ${c.table.z}` : "";
      f.tableRadius.value = c.tableRadius;
      f.condenser.value = c.condenser ? `${c.condenser.x} ${c.condenser.y} ${c.condenser.z}` : "";
      f.condenserKeepBlocks.value = c.condenserKeepBlocks;
      f.dumpChestName.value = c.dumpChestName;
      f.buyEnabled.checked = !!c.buy.enabled; f.buySell.value = c.buy.sell; f.buyKeep.value = c.buy.keep; f.buyDaily.value = c.buy.daily;
      f.buyAlways.value = c.buy.always.join(", "); f.buyNever.value = c.buy.never.join(", ");
    }
    const r = data.running;
    const bot = data.bots.find(b => b.id === c.botId);
    section.querySelector("#cr-now").innerHTML = c.paused
      ? `<b>Paused.</b> Orders wait until you press Resume.`
      : r ? `<b>${esc(bot?.name || "Crafting bot")}</b>: ${esc(r.stage || "working")}${r.orderId ? ` (order #${r.orderId})` : ""}`
      : `${bot ? `<b>${esc(bot.name)}</b> is ${bot.online ? "ready" : "offline"}.` : "No crafting bot chosen."} ${data.orders.some(o => o.status === "queued") ? "" : "Nothing waiting."}`;
    section.querySelector("#cr-pause").textContent = c.paused ? "Resume" : "Pause";
    const rl = section.querySelector("#cr-rules");
    if (!rl.contains(document.activeElement)) rl.innerHTML = (data.rules || []).length ? data.rules.map(ruleLine).join("") : '<p class="muted">No rules yet.</p>';
    section.querySelector("#cr-orders").innerHTML = data.orders.length
      ? `<div class="table-wrap"><table><thead><tr><th>#</th><th>Item</th><th>Made</th><th>Status</th><th>Details</th><th></th></tr></thead><tbody>${data.orders.map(orderRow).join("")}</tbody></table></div>`
      : `<p class="muted">No orders yet.</p>`;
  }

  function ruleLine(r) {
    const { esc } = TorikUI;
    const num = (key, v) => `<input type="number" min="${key === "keep" ? 0 : 1}" value="${v}" data-rule-${key}="${esc(r.id)}" style="${inputStyle};width:110px">`;
    const what = r.type === "all"
      ? `Craft all of it, but keep ${num("keep", r.keep || 0)} ${esc(r.ingredients || "of the ingredient")}`
      : `Keep ${num("target", r.target)} in storage`;
    return `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(r.label)}</b>${r.enabled ? "" : ' <span class="muted">(off)</span>'}</div>
      <p>${what}</p><p class="muted">${esc(r.note || "")}</p></div>
      <div class="bot-actions"><button class="action" data-rule-toggle="${esc(r.id)}">${r.enabled ? "Turn off" : "Turn on"}</button> <button class="action danger" data-rule-remove="${esc(r.id)}">Remove</button></div></div>`;
  }

  async function load(section) {
    data = await TorikUI.api("/api/crafting");
    render(section);
    if (!items) {
      try { items = (await TorikUI.api("/api/crafting/items")).items; section.querySelector("#cr-items").innerHTML = items.map(i => `<option value="${TorikUI.esc(i.label)}">`).join(""); }
      catch { items = null; }
    }
  }

  function showPlan(section, p) {
    const { esc } = TorikUI;
    const list = l => l.map(x => `${x.count} ${esc(x.label)}`).join(", ");
    section.querySelector("#cr-plan").innerHTML = `
      ${p.missing.length ? `<p class="warn">Missing from storage: ${list(p.missing)}</p>` : `<p>Everything is in storage.</p>`}
      ${p.take.length ? `<p><b>Taken out of storage:</b> ${list(p.take)}</p>` : ""}
      ${p.steps.length ? `<p><b>Crafts, in order:</b></p><ol>${p.steps.map(s => `<li>${s.makes} ${esc(s.label)} <span class="muted">from ${s.uses.map(u => `${u.count} ${esc(u.label)}`).join(" + ")}</span></li>`).join("")}</ol>` : ""}
      ${p.extra.length ? `<p class="muted">Also left over (goes back to storage): ${list(p.extra)}</p>` : ""}
      <p class="muted">Needs about ${p.slots} inventory slots${p.slots > 30 ? "; it will craft in several rounds" : ""}.</p>`;
  }

  function mount(section) {
    section.innerHTML = `
      <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Crafting</h2></div></div>
      <p class="muted">Tell it what to craft, as many items as you like. The crafting bot gets the ingredients out of storage: by default it asks the storage bot where they are, takes them from those storage chests itself and reports what it took, so the Item Storage counts are right straight away. Or choose a supply chest in Settings and the storage bot brings them there. Then it crafts at the nearest crafting table (making planks, sticks and other in-between items too) and puts everything it made into the dumpchest, where the storage bot sorts it back in. Big orders are done in several rounds.</p>
      <div id="cr-warn"></div>
      <p id="cr-now"></p>
      <div id="cr-condenser"></div>
      <div id="cr-buying"></div>
      <h3>Craft</h3>
      <form id="cr-add" class="bot-form">
        <label>Item<input name="item" list="cr-items" placeholder="Chest" autocomplete="off"></label>
        <label>How many<input name="count" type="number" min="1" max="100000" value="1"></label>
        <label style="grid-column:1/-1">Or several at once, one per line ("chest 16", "64 torch", "iron pickaxe 2")<textarea name="many" rows="3" style="${inputStyle}"></textarea></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="button" type="submit">Add to queue</button><button class="button secondary" type="button" id="cr-check">Check what it needs</button></div>
        <datalist id="cr-items"></datalist>
      </form>
      <div id="cr-plan"></div>
      <h3>Queue</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px"><button class="button secondary" id="cr-pause" type="button">Pause</button><button class="button secondary" id="cr-clear" type="button">Remove finished</button><button class="button secondary" id="cr-empty" type="button">Return supply chest to storage</button></div>
      <div id="cr-orders"></div>
      <h3>Auto-crafting rules</h3>
      <p class="muted">Rules run by themselves. What you, kits or other plugins order goes first; a rule's order is made in small parts and steps aside in between. If orders keep coming, rules still get a part every 5 minutes. Keep-in-stock rules go first, then craft-all rules. Each check queues one order (up to 2000 items), and when it's done the rule checks storage again. Rules only use what storage has; they never send other bots to fetch ingredients. If buying is on, a keep-in-stock rule may have what only the shop sells bought.</p>
      <div id="cr-rules" class="bot-list"></div>
      <form id="cr-add-all" class="bot-form">
        <label>Craft everything into<input name="output" list="cr-items" placeholder="Block of Diamond" autocomplete="off"></label>
        <label>But keep this many of the ingredient<input name="keep" type="number" min="0" value="0"></label>
        <div><button class="button" type="submit">Add craft-all rule</button></div>
      </form>
      <form id="cr-add-keep" class="bot-form">
        <label>Keep in stock<input name="output" list="cr-items" placeholder="Torch" autocomplete="off"></label>
        <label>How many<input name="target" type="number" min="1" value="64"></label>
        <div><button class="button" type="submit">Add keep-in-stock rule</button></div>
      </form>
      <h3>Settings</h3>
      <form id="cr-settings" class="bot-form">
        <label>Crafting bot (not the storage bot)<select name="botId"></select></label>
        <label>Get ingredients from<select name="source"><option value="network">The whole storage network: the crafting bot takes them from the storage chests itself</option><option value="supply">A supply chest: the storage bot brings them there</option></select></label>
        <label>Supply chest (a Bring-To chest by the crafting table)<select name="supplyChestId"></select></label>
        <label>Crafting table position (blank = the nearest one)<input name="table" placeholder="x y z"></label>
        <label>Look for a crafting table within (blocks of the supply chest; whole network: of the bot, at least 32)<input name="tableRadius" type="number" min="4" max="32"></label>
        <label>Matter Condenser position (makes Red Matter from diamond blocks, at most one shulker box at a time, and Dark Matter, at most 6 blocks at a time)<input name="condenser" placeholder="x y z"></label>
        <label>Diamond blocks the condenser always leaves in storage<input name="condenserKeepBlocks" type="number" min="0"></label>
        <label>Put results in the Drop-Off chest named<input name="dumpChestName" maxlength="40"></label>
        <label class="inline" style="grid-column:1/-1"><input type="checkbox" name="buyEnabled"> Buy what no bot can gather, smelt or craft from the server's shop (needs the Shop and Controller plugins). The crafting bot sells just enough of the item below to pay for it.</label>
        <label>Item to sell for the money<input name="buySell" placeholder="diamond_block"></label>
        <label>Always keep this many of it in storage<input name="buyKeep" type="number" min="0"></label>
        <label>Sell and spend at most this many of it a day<input name="buyDaily" type="number" min="0"></label>
        <label>Buy these even if a bot could get them (item names, commas between)<input name="buyAlways" placeholder="string, feather"></label>
        <label>Never buy these<input name="buyNever" placeholder="elytra"></label>
        <p class="muted">Click speed follows <a href="/general">Settings → General → Bot speed</a>.</p>
        <div><button class="button" type="submit">Save settings</button></div>
      </form>`;

    const ruleCall = async (url, method, body, done) => {
      try { const r = await TorikUI.api(url, { method, body: body ? JSON.stringify(body) : undefined }); TorikUI.toast(done || r.message); await load(section); }
      catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-add-all").onsubmit = e => { e.preventDefault(); const f = e.target; ruleCall("/api/crafting/rules", "POST", { type: "all", output: f.output.value, keep: f.keep.value }).then(() => f.reset()); };
    section.querySelector("#cr-add-keep").onsubmit = e => { e.preventDefault(); const f = e.target; ruleCall("/api/crafting/rules", "POST", { type: "keep", output: f.output.value, target: f.target.value }).then(() => f.reset()); };
    const rl = section.querySelector("#cr-rules");
    rl.onclick = e => {
      const t = e.target.closest("button"); if (!t) return;
      if (t.dataset.ruleToggle) { const r = data.rules.find(x => x.id === t.dataset.ruleToggle); ruleCall(`/api/crafting/rules/${r.id}`, "PUT", { enabled: !r.enabled }); }
      if (t.dataset.ruleRemove && confirm("Remove this rule?")) ruleCall(`/api/crafting/rules/${t.dataset.ruleRemove}`, "DELETE");
    };
    rl.onchange = e => {
      const t = e.target;
      if (t.dataset.ruleKeep) ruleCall(`/api/crafting/rules/${t.dataset.ruleKeep}`, "PUT", { keep: t.value }, "Saved");
      if (t.dataset.ruleTarget) ruleCall(`/api/crafting/rules/${t.dataset.ruleTarget}`, "PUT", { target: t.value }, "Saved");
    };

    const orderItems = f => {
      const many = parseLines(f.many.value);
      if (many.length) return many;
      if (!f.item.value.trim()) throw new Error("Say what to craft");
      return [{ name: f.item.value.trim(), count: Number(f.count.value) || 1 }];
    };
    const add = section.querySelector("#cr-add");
    add.onsubmit = async e => {
      e.preventDefault();
      try {
        const r = await TorikUI.api("/api/crafting/orders", { method: "POST", body: JSON.stringify({ items: orderItems(add) }) });
        add.many.value = ""; TorikUI.toast(r.message); section.querySelector("#cr-plan").innerHTML = ""; await load(section);
      } catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-check").onclick = async () => {
      try { showPlan(section, await TorikUI.api("/api/crafting/preview", { method: "POST", body: JSON.stringify({ items: orderItems(add) }) })); }
      catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-orders").onclick = async e => {
      const b = e.target.closest("button"); if (!b) return;
      try {
        let r;
        if (b.dataset.cancel) r = await TorikUI.api(`/api/crafting/orders/${b.dataset.cancel}/cancel`, { method: "POST" });
        else if (b.dataset.retry) r = await TorikUI.api(`/api/crafting/orders/${b.dataset.retry}/retry`, { method: "POST" });
        else if (b.dataset.remove) r = await TorikUI.api(`/api/crafting/orders/${b.dataset.remove}`, { method: "DELETE" });
        if (r) { TorikUI.toast(r.message); await load(section); }
      } catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-pause").onclick = async () => {
      try { const r = await TorikUI.api("/api/crafting/pause", { method: "POST", body: JSON.stringify({ paused: !data?.config?.paused }) }); TorikUI.toast(r.message); await load(section); }
      catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-clear").onclick = async () => {
      try { const r = await TorikUI.api("/api/crafting/orders/clear", { method: "POST" }); TorikUI.toast(r.message); await load(section); }
      catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-empty").onclick = async () => {
      if (!confirm("The crafting bot takes everything out of the supply chest and puts it in the dumpchest. Go?")) return;
      try { TorikUI.toast("Emptying the supply chest…"); const r = await TorikUI.api("/api/crafting/empty-supply", { method: "POST" }); TorikUI.toast(r.message); await load(section); }
      catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-condenser").onclick = async e => {
      if (!e.target.closest("[data-condenser-resume]")) return;
      try { const r = await TorikUI.api("/api/crafting/condenser/resume", { method: "POST" }); TorikUI.toast(r.message); await load(section); }
      catch (err) { TorikUI.toast(err.message); }
    };
    section.querySelector("#cr-buying").onclick = async e => {
      if (!e.target.closest("[data-buying-resume]")) return;
      try { const r = await TorikUI.api("/api/crafting/buying/resume", { method: "POST" }); TorikUI.toast(r.message); await load(section); }
      catch (err) { TorikUI.toast(err.message); }
    };
    const s = section.querySelector("#cr-settings");
    s.oninput = () => { s.dataset.touched = "1"; s.supplyChestId.closest("label").hidden = s.source.value !== "supply"; };
    s.onsubmit = async e => {
      e.preventDefault();
      const parts = s.table.value.trim().split(/[\s,]+/).filter(Boolean);
      const cp = s.condenser.value.trim().split(/[\s,]+/).filter(Boolean);
      if (cp.length && cp.length !== 3) { TorikUI.toast("The condenser position needs three numbers: x y z"); return; }
      try {
        const r = await TorikUI.api("/api/crafting/config", { method: "PUT", body: JSON.stringify({
          botId: s.botId.value, source: s.source.value, supplyChestId: s.supplyChestId.value,
          table: parts.length === 3 ? { x: parts[0], y: parts[1], z: parts[2] } : null,
          condenser: cp.length === 3 ? { x: cp[0], y: cp[1], z: cp[2] } : null, condenserKeepBlocks: Number(s.condenserKeepBlocks.value),
          tableRadius: Number(s.tableRadius.value), dumpChestName: s.dumpChestName.value,
          buy: { enabled: s.buyEnabled.checked, sell: s.buySell.value, keep: Number(s.buyKeep.value), daily: Number(s.buyDaily.value), always: s.buyAlways.value, never: s.buyNever.value }
        }) });
        delete s.dataset.touched; items = null; TorikUI.toast(r.message); await load(section);
      } catch (err) { TorikUI.toast(err.message); }
    };
  }

  const page = {
    plugin: "crafting", title: "Crafting", label: "Crafting",
    description: "Craft items from storage at a crafting table; results go back to the dumpchest.",
    mount,
    onShow(section) {
      load(section).catch(e => TorikUI.toast(e.message));
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden || !document.body.contains(section)) { clearInterval(timer); return; } load(section).catch(() => {}); }, 3000);
    }
  };
  TorikUI.registerPage({ ...page, id: "crafting", scope: "global", section: "jobs" });
  TorikUI.registerPage({ ...page, id: "crafting-bot", scope: "role", role: "crafting", roleLabel: "Crafting" });
})();
