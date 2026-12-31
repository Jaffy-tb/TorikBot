// Shop page: what the server's /shop sells and buys, and the commands for it.
(function () {
  let state = null, timer = null, filter = "";
  const { esc } = TorikUI, money = n => n == null ? '<span class="muted">-</span>' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }), words = n => String(n).replace(/_/g, " ");
  function rows(section) {
    const l = state.goods.filter(g => words(g.item).includes(filter));
    section.querySelector("#sh-rows").innerHTML = l.slice(0, 300).map(g => `<tr><td><b>${esc(words(g.item))}</b></td><td>${money(g.buy)}${g.buy != null && g.lot > 1 ? ` <span class="muted">in lots of ${g.lot}</span>` : ""}</td><td>${money(g.sell)}</td><td class="muted">${g.no ? esc(g.no) : g.proven.buy || g.proven.sell ? "checked by a real purchase or sale" : ""}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">${state.goods.length ? "Nothing by that name." : "Nothing read yet."}</td></tr>`;
  }
  function render(section) {
    const s = state.state, f = section.querySelector("#sh-settings"), pick = section.querySelector("#sh-bot"), on = state.bots.filter(b => b.online), had = pick.value;
    pick.innerHTML = on.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("") || "<option value=\"\">no bot in the game</option>"; if (on.some(b => String(b.id) === had)) pick.value = had;
    section.querySelector("#sh-read").disabled = !on.length || !!state.reading;
    const old = section.querySelector("#sh-old"); old.hidden = !state.cannotSell; old.textContent = state.cannotSell ? `${state.cannotSell[0].toUpperCase()}${state.cannotSell.slice(1)}.` : ""; section.querySelector("#sh-status").textContent = state.reading ? state.reading.text : s.ok ? `${s.goods} things, read ${new Date(s.at).toLocaleString()}${s.cut ? " (the shop is so big that some of it is missing)" : s.partial ? ". That is a part of the shop, the rest is read next time" : ""}.` : s.why ? `${s.why[0].toUpperCase()}${s.why.slice(1)}.` : "No bot has read the shop yet. That happens by itself when a job needs it.";
    const held = section.querySelector("#sh-stopped"); held.innerHTML = state.stopped.map(x => `<p><b>${esc(x.name)} buys nothing more</b> since ${esc(new Date(x.at).toLocaleString())}: ${esc(x.why)}. Look at what it bought and paid first. <button class="button secondary" data-allow="${Number(x.id)}">Allow buying again</button></p>`).join("");
    for (const b of held.querySelectorAll("[data-allow]")) b.onclick = async () => { try { state = await TorikUI.api(`/api/shop/${b.dataset.allow}/allow`, { method: "POST", body: "{}" }); render(section); } catch (e) { TorikUI.toast(e.message); } };
    section.querySelector("#sh-spent").innerHTML = state.purposes.map(p => `<p class="muted" style="margin:4px 0"><b>${esc(p.name.replace(/^building:(\d+)$/, "Base building, build $1"))}</b>: spent ${money(p.spent)}, earned ${money(p.earned)}${p.last.length ? `. Last: ${p.last.slice(0, 3).map(x => `${x.spent !== undefined ? "bought" : "sold"} ${x.count} ${esc(words(x.item))} for ${money(x.spent ?? x.earned)}`).join(", ")}` : ""}</p>`).join("") || `<p class="muted">Nothing bought or sold yet.</p>`;
    rows(section); if (!f.contains(document.activeElement)) for (const k of ["shopCommand", "sellCommand", "balanceCommand", "worthCommand", "refreshHours"]) f[k].value = state.settings[k];
  }
  const load = async section => { state = await TorikUI.api("/api/shop"); render(section); };
  TorikUI.registerPage({
    id: "shop", plugin: "shop", title: "Shop", label: "Shop", scope: "global", section: "utility",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Shop</h2></div><div><select id="sh-bot" aria-label="Bot"></select> <button id="sh-read" class="button secondary">Read the shop now</button></div></div>
        <p class="muted">What the server's shop menu sells and buys. Reading it buys nothing. Bots only buy or sell for a job where you switched that on, such as a build on the Base building page.</p>
        <p id="sh-status" class="muted" aria-live="polite"></p><p id="sh-old" hidden></p><div id="sh-stopped" aria-live="polite"></div>
        <h3>Spent and earned</h3><div id="sh-spent"></div>
        <h3>Prices for one</h3><input id="sh-find" placeholder="Find an item" aria-label="Find an item" style="max-width:260px">
        <table><thead><tr><th>Item</th><th>Costs</th><th>Brings</th><th></th></tr></thead><tbody id="sh-rows"></tbody></table>
        <h3>Commands</h3>
        <form id="sh-settings" class="bot-form">
          <label>Opens the shop<input name="shopCommand" maxlength="60"></label>
          <label>Sells what is in the hand (empty: only in the menu)<input name="sellCommand" maxlength="60"></label>
          <label>Balance (empty: finds it by itself)<input name="balanceCommand" maxlength="60"></label>
          <label>Tells what an item is worth (empty: never asked)<input name="worthCommand" maxlength="60"></label>
          <label>Read the prices again after (hours)<input name="refreshHours" type="number" min="1" max="720"></label>
          <div><button class="button" type="submit">Save</button></div>
        </form>`;
      section.querySelector("#sh-find").oninput = e => { filter = e.target.value.trim().toLowerCase(); if (state) rows(section); };
      section.querySelector("#sh-read").onclick = async () => { const id = section.querySelector("#sh-bot").value; if (!id) return; try { state = await TorikUI.api(`/api/shop/${id}/read`, { method: "POST", body: "{}" }); render(section); } catch (e) { TorikUI.toast(e.message); } };
      section.querySelector("#sh-settings").onsubmit = async e => { e.preventDefault(); const f = e.target, body = {}; for (const k of ["shopCommand", "sellCommand", "balanceCommand", "worthCommand"]) body[k] = f[k].value; body.refreshHours = Number(f.refreshHours.value); try { state = await TorikUI.api("/api/shop/settings", { method: "PUT", body: JSON.stringify(body) }); render(section); TorikUI.toast("Saved"); } catch (err) { TorikUI.toast(err.message); } };
    },
    onShow(section) { load(section).catch(e => TorikUI.toast(e.message)); clearInterval(timer); timer = setInterval(() => { if (section.hidden) return clearInterval(timer); load(section).catch(() => {}); }, 4000); }
  });
})();
