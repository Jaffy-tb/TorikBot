// Auto eat: the Utility page (rules for all bots, food choice, where food comes from, how
// much to carry, per-bot switches), a switch on every bot's Bot Control page, and a note
// in place of the storage bot's old food form.
(function () {
  const UI = window.TorikUI;
  const inputStyle = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit";
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const nice = n => n.replace(/_/g, " ").replace(/^./, c => c.toUpperCase());
  const SOURCES = {
    foodchest: ["Food chest", "Food chests (Chest Manager's Food role, or chests named Food / Bot Food) and the chests listed below."],
    home: ["At home", "Goes /home, then takes food from Food chests and any chest or barrel close to where it lands."]
  };
  let data = null;

  function sw(id, on, small) {
    return `<label class="login-switch" title="${on ? "Auto eat is on. Switch off to stop this bot eating by itself" : "Auto eat is off. Switch on to let this bot eat by itself"}"><input type="checkbox" data-ae-switch="${id}" ${on ? "checked" : ""}><span class="ls-track"></span><span class="ls-text">${small ? (on ? "On" : "Off") : (on ? "Auto eat on" : "Auto eat off")}</span></label>`;
  }
  function line(b) {
    const e = b.eater;
    if (b.status !== "online") return "Offline";
    if (!b.enabled) return "Off";
    if (!e) return "Starting…";
    const bits = [`food ${e.food ?? "?"}/20`, `health ${Math.round(e.health ?? 0)}/20`];
    if (e.carried != null) bits.push(`carries ${e.carried} food`);
    const st = e.status === "idle" ? "" : e.status === "managed" ? "eats between storage tasks" : `${e.status}${e.detail ? `: ${e.detail}` : ""}`;
    if (st) bits.push(st);
    if (e.eaten) bits.push(`ate ${e.eaten}×${e.lastFood ? ` (last ${nice(e.lastFood)})` : ""}`);
    return bits.join(" · ");
  }
  async function toggle(id, on, input) {
    if (input) input.disabled = true;
    try { await UI.api(`/api/autoeat/${id}/enabled`, { method: "POST", body: JSON.stringify({ on }) }); UI.toast(`Auto eat ${on ? "on" : "off"}`); }
    catch (e) { UI.toast(e.message); }
    finally { if (input) input.disabled = false; refreshAll(); }
  }
  document.addEventListener("change", e => { const t = e.target; if (t?.dataset?.aeSwitch) toggle(Number(t.dataset.aeSwitch), t.checked, t); });

  // ---------- Utility page ----------
  function formHtml() {
    return `
      <form class="bot-form ae-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px">
        ${h3("When to eat")}
        <label>Eat when food is at or below (of 20)<input name="eatAt" type="number" min="1" max="19"></label>
        <label>Also eat when health is at or below (0 = off)<input name="eatHealthAt" type="number" min="0" max="19"></label>
        <label>Golden apples only at health or below (0 = never)<input name="goldenAt" type="number" min="0" max="19"></label>
        ${h3("Foods it eats and carries")}
        <p class="muted" style="grid-column:1/-1;margin:0">Only plain food (no custom name or lore). The most filling food goes first, the risky ones (marked ⚠) last. Golden apples are never fetched from chests.</p>
        <div style="grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap"><button class="action" type="button" data-act="foods-default">Every safe food</button><button class="action" type="button" data-act="foods-none">Untick all</button></div>
        <div class="ae-foods" style="grid-column:1/-1;display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:4px 12px"></div>
        <label class="inline" style="grid-column:1/-1"><input name="cookRaw" type="checkbox"> <b>Cook raw food</b>: raw meat, fish and potatoes don't count as food to carry. A bot with nothing else cooks them at a free furnace or smoker close by, and eats them raw only when it is hurt or can't get anything cooked</label>
        <label>With Smelting: cook meat and fish from storage when less food than this is ready to eat (0 = never)<input name="cookStock" type="number" min="0" max="100000"></label>
        ${h3("Where it gets food")}
        <div class="ae-sources" style="grid-column:1/-1;display:grid;gap:6px">${Object.entries(SOURCES).map(([k, [t, d]]) => `<label class="inline"><input type="radio" name="source" value="${k}"> <b>${t}</b>: <span class="muted">${d}</span></label>`).join("")}</div>
        <label class="inline" style="grid-column:1/-1"><input name="useStorage" type="checkbox"> <b>Also take food from the storage network</b>: after the Food chests, bots may take allowed food out of any storage chest that holds it. The bot opens the chest itself and the storage counts are updated straight away.</label>
        <p class="muted ae-storage-info" style="grid-column:1/-1;margin:0"></p>
        <label>Food to carry (items)<input name="carry" type="number" min="0" max="640"></label>
        <label>Walk to food chests up to (blocks; farther = /home first)<input name="walkMax" type="number" min="8" max="512"></label>
        <label>"At home": look this far around where /home lands<input name="homeSearch" type="number" min="4" max="48"></label>
        <label>Storage chests count as close by up to (blocks)<input name="storageRange" type="number" min="16" max="512"></label>
        <label style="grid-column:1/-1">Extra food chests (one "x y z" per line)<textarea name="foodChests" rows="2" style="${inputStyle}"></textarea></label>
        ${h3("When it runs out")}
        <label class="inline" style="grid-column:1/-1"><input name="tripWhenOut" type="checkbox"> <b>Go and get food</b> when it's hungry and has none left, then carry on with its job (Gathering makes its own home trip; fishing and mob farm are paused and resumed)</label>
        <label class="inline" style="grid-column:1/-1"><input name="restAtHome" type="checkbox"> <b>Gathering bots don't eat near home</b>, only when they're out. They never starve: at the food level below, or at the health set above, they eat at home too</label>
        <label>Starving: a bot at home, or busy with a job that can't pause (anvil, brewing, trading…), gets food anyway at food (of 20)<input name="starveAt" type="number" min="0" max="19"></label>
        <label>Home command<input name="homeCommand" maxlength="100"></label>
        <label>If /home doesn't go through, first<input name="rtpCommand" maxlength="100" placeholder="/rtp (empty = don't)"></label>
        <label>Teleport warm-up (seconds)<input name="teleportWaitSeconds" type="number" min="0" max="120"></label>
        <div style="grid-column:1/-1"><button class="button" type="submit">Save auto eat settings</button></div>
      </form>`;
  }
  function renderFoods(sec, chosen) {
    const risky = new Set(data.risky), golden = new Set(data.golden), raw = new Set(data.raw || []);
    sec.querySelector(".ae-foods").innerHTML = data.foods.map(n => `<label class="inline"><input type="checkbox" data-food="${UI.esc(n)}" ${chosen.has(n) ? "checked" : ""}> ${UI.esc(nice(n))}${risky.has(n) ? " ⚠" : ""}${golden.has(n) ? " (low health only)" : ""}${raw.has(n) && data.config.cookRaw ? " (cooked first)" : ""}</label>`).join("");
  }
  function fill(sec) {
    const f = sec.querySelector(".ae-form"), c = data.config;
    for (const k of ["eatAt", "eatHealthAt", "goldenAt", "carry", "walkMax", "homeSearch", "storageRange", "starveAt", "cookStock", "homeCommand", "rtpCommand", "teleportWaitSeconds"]) f[k].value = c[k] ?? "";
    f.tripWhenOut.checked = !!c.tripWhenOut; f.restAtHome.checked = !!c.restAtHome; f.cookRaw.checked = !!c.cookRaw;
    f.useStorage.checked = !!c.useStorage;
    storageInfo(sec);
    for (const r of f.querySelectorAll("input[name=source]")) r.checked = r.value === c.source;
    f.foodChests.value = (c.foodChests || []).map(p => `${p.x} ${p.y} ${p.z}`).join("\n");
    renderFoods(sec, new Set(c.foods?.length ? c.foods : data.defaultFoods));
  }
  // What the storage network has for the bots right now (from the storage index).
  function storageInfo(sec) {
    const el = sec.querySelector(".ae-storage-info"), st = data.storage || {};
    if (!el) return;
    if (!st.available) { el.textContent = "The storage plugin isn't running, so the storage network option can't be used."; return; }
    el.textContent = st.items ? `The storage index knows ${st.items} allowed food in ${st.chests} storage chest${st.chests === 1 ? "" : "s"}: ${st.top.map(([n, c]) => `${c} ${nice(n)}`).join(", ")}.` : "The storage index knows no allowed food in storage chests right now (scan or sort first, or tick more foods).";
  }
  function renderBots(sec) {
    sec.querySelector(".ae-bots").innerHTML = data.bots.length ? data.bots.map(b => `
      <div class="home-card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <div><b>${UI.esc(b.name)}</b>${b.storageBot ? ' <small class="muted">(storage bot)</small>' : ""}${b.jobs.length ? ` <small class="muted">· ${UI.esc(b.jobs.join(", "))}</small>` : ""}<br><small class="muted">${UI.esc(line(b))}</small></div>
        <div style="display:flex;gap:8px;align-items:center">${b.status === "online" && b.enabled && !b.storageBot ? `<button class="action" data-refill="${b.id}">Get food now</button>` : ""}${sw(b.id, b.enabled, true)}</div>
      </div>`).join("") : '<p class="muted">No bots yet.</p>';
  }
  async function load(sec, withForm) {
    data = await UI.api("/api/autoeat");
    if (withForm) fill(sec);
    if (!sec.querySelector(".ae-bots input:focus")) renderBots(sec);
    storageInfo(sec);
  }
  let pageTimer = null;
  UI.registerPage({
    id: "autoeat", title: "Auto eat", scope: "global", section: "utility", plugin: "autoeat",
    description: "Every bot eats by itself. Pick the foods, where they get more and how much to carry; switch it off per bot.",
    mount(sec) {
      sec.innerHTML = `<div class="section-head"><div><p class="eyebrow">UTILITY</p><h2>Auto eat</h2></div></div>
        <p class="muted">Every bot eats by itself (switch it off for one bot here or on its Bot Control page). When a bot is hungry and has no food left it goes and gets some, then carries on with what it was doing.</p>
        <h3>Bots</h3><div class="ae-bots" style="display:grid;gap:8px"></div>
        <h3 style="margin-top:18px">Rules for all bots</h3>${formHtml()}`;
      const f = sec.querySelector(".ae-form");
      sec.addEventListener("click", async e => {
        const act = e.target.closest("[data-act]")?.dataset.act, refill = e.target.closest("[data-refill]")?.dataset.refill;
        if (act === "foods-default") renderFoods(sec, new Set(data.defaultFoods));
        if (act === "foods-none") renderFoods(sec, new Set());
        if (refill) { try { const r = await UI.api(`/api/autoeat/${refill}/refill`, { method: "POST" }); UI.toast(r.message); } catch (err) { UI.toast(err.message); } }
      });
      f.addEventListener("submit", async e => {
        e.preventDefault();
        const ticked = [...f.querySelectorAll("[data-food]:checked")].map(i => i.dataset.food);
        if (!ticked.length) return UI.toast("Tick at least one food");
        const same = ticked.length === data.defaultFoods.length && ticked.every(n => data.defaultFoods.includes(n));
        const num = k => Number(f[k].value);
        const body = { eatAt: num("eatAt"), eatHealthAt: num("eatHealthAt"), goldenAt: num("goldenAt"), carry: num("carry"), walkMax: num("walkMax"), homeSearch: num("homeSearch"), storageRange: num("storageRange"), starveAt: num("starveAt"), useStorage: f.useStorage.checked,
          teleportWaitSeconds: num("teleportWaitSeconds"), homeCommand: f.homeCommand.value, rtpCommand: f.rtpCommand.value, tripWhenOut: f.tripWhenOut.checked, restAtHome: f.restAtHome.checked, cookRaw: f.cookRaw.checked, cookStock: num("cookStock"),
          source: f.querySelector("input[name=source]:checked")?.value || "foodchest", foodChests: f.foodChests.value, foods: same ? [] : ticked };
        try { data = await UI.api("/api/autoeat/config", { method: "PUT", body: JSON.stringify(body) }); fill(sec); renderBots(sec); UI.toast("Auto eat settings saved"); }
        catch (err) { UI.toast(err.message); }
      });
    },
    onShow(sec) {
      load(sec, true).catch(e => UI.toast(e.message));
      clearInterval(pageTimer);
      pageTimer = setInterval(() => { if (sec.hidden) { clearInterval(pageTimer); return; } load(sec, false).catch(() => {}); }, 3000);
    }
  });

  // ---------- Switch on each bot's Bot Control page ----------
  const botIdFromUrl = () => { const m = location.pathname.match(/^\/bot\/(\d+)\/bot-control\/?$/); return m ? Number(m[1]) : null; };
  let cardTimer = null;
  async function renderCard() {
    const page = document.getElementById("bot-control");
    const id = botIdFromUrl();
    if (!page || page.hidden || id == null) { clearInterval(cardTimer); cardTimer = null; return; }
    let card = document.getElementById("autoeat-card");
    if (!card) {
      card = document.createElement("div"); card.id = "autoeat-card"; card.className = "home-card";
      card.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 12px";
      const head = page.querySelector(".section-head");
      if (head) head.insertAdjacentElement("afterend", card); else page.prepend(card);
    }
    try {
      const v = await UI.api(`/api/autoeat/${id}`);
      if (botIdFromUrl() !== id) return;
      const b = { id, enabled: v.enabled, status: v.eater ? "online" : "offline", eater: v.eater, storageBot: v.storageBot };
      if (card.querySelector("input:focus")) return;
      card.innerHTML = `<div><b>Auto eat</b> <small class="muted">· <a href="/autoeat">foods and food chests</a></small><br><small class="muted">${UI.esc(line(b))}</small></div>${sw(id, v.enabled)}`;
    } catch { card.innerHTML = '<small class="muted">Auto eat status unavailable</small>'; }
    if (!cardTimer) cardTimer = setInterval(renderCard, 3000);
  }
  function refreshAll() {
    renderCard();
    const sec = document.getElementById("autoeat");
    if (sec && !sec.hidden) load(sec, false).catch(() => {});
  }
  const watchPage = () => {
    const page = document.getElementById("bot-control");
    if (!page) return;
    new MutationObserver(() => { if (!page.hidden) renderCard(); }).observe(page, { attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("popstate", () => setTimeout(renderCard, 50));
    setTimeout(renderCard, 300);
  };

  // ---------- Storage bot's old food form: now set here ----------
  function replaceStorageForm() {
    const form = document.getElementById("food-settings");
    if (!form || form.dataset.aeDone) return;
    form.dataset.aeDone = "1"; form.hidden = true; form.style.display = "none";
    const note = document.createElement("p"); note.className = "muted";
    note.innerHTML = 'Eating is set for all bots on <a href="/autoeat">Utility → Auto eat</a> (foods, where food comes from, how much to carry, and the per-bot switch). The storage bot still eats between its storage tasks and keeps plain food in its hand for opening chests.';
    form.insertAdjacentElement("afterend", note);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { watchPage(); replaceStorageForm(); });
  else { watchPage(); replaceStorageForm(); }
})();
