// Tree harvester page (Jobs): one set of settings for all tree bots, and the bots.
(function () {
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`, wide = 'style="grid-column:1/-1"';
  const form = species => `<form class="bot-form th-form">
    ${h3("Trees")}
    <div ${wide} class="th-species"><div style="display:flex;flex-wrap:wrap;gap:4px 16px">${species.map(s => `<label class="inline"><input type="checkbox" data-wood="${s}"> ${s.replace(/_/g, " ")}</label>`).join("")}</div><p class="muted" style="margin:4px 0 0">None ticked: every kind.</p></div>
    <label>Looks for trees up to (blocks)<input name="radius" type="number" min="16" max="64"></label>
    <label>Stop after this many logs (0 = goes on)<input name="logLimit" type="number" min="0"></label>
    <label class="inline" ${wide}><input name="climb" type="checkbox"> Clear leaves in the way and build steps up to high logs. It takes its steps away again, and never does this within 96 blocks of home.</label>
    ${h3("Getting to a forest")}
    <label>Random teleport command (empty = goes on on foot)<input name="rtpCommand" maxlength="100"></label>
    <label>Seconds between two teleports<input name="rtpCooldown" type="number" min="5" max="1800"></label>
    <label ${wide} class="th-return">Command back to the forest after a trip home (empty = walks, up to 300 blocks)<input name="returnCommand" maxlength="100"></label>
    ${h3("The wood")}
    <label>When the inventory is full<select name="output"><option value="home">Bring it home</option><option value="sell">Sell it</option></select></label>
    <label>Full means this many empty slots or fewer<input name="freeSlots" type="number" min="0" max="20"></label>
    <label class="th-sell">Sell command, for the stack in the hand<input name="sellCommand" maxlength="100"></label>
    <p class="muted th-sell th-refused" ${wide}></p>
    <label ${wide}>Throw away (item names, * stands for anything)<input name="junk"></label>
    ${h3("Axe")}
    <label>Prefer an axe called<input name="axeName" maxlength="60" placeholder="any axe"></label>
    <label class="inline"><input name="axeOnly" type="checkbox"> Use only that one</label>
    <div ${wide}><button class="button" type="submit">Save settings</button></div></form>`;
  const PLAIN = ["radius", "logLimit", "rtpCommand", "rtpCooldown", "returnCommand", "output", "freeSlots", "sellCommand", "axeName"];
  function line(b) {
    if (!b.running) return b.storageBot ? "Storage bot (can't cut trees)" : b.otherJob || "Not cutting trees";
    if (b.paused) return "Waiting while another job has this bot";
    const w = b.work; if (!w) return b.status === "online" ? "Starting…" : "Waiting for the bot to connect";
    const bits = [`${w.status}${w.detail ? `: ${w.detail}` : ""}`, `${w.trees} ${w.trees === 1 ? "tree" : "trees"}`, `${w.logs} logs cut`];
    if (w.delivered) bits.push(`${w.delivered} brought home`); if (w.sold) bits.push(`${w.sold} sold`);
    bits.push(`carries ${w.wood}`, w.axe ? w.axe.name : "no axe"); if (w.fells) bits.push("the axe fells whole trees");
    return bits.join(" · ");
  }
  let timer = null;
  TorikUI.registerPage({
    id: "tree-harvester", plugin: "tree-harvester", title: "Tree harvester", label: "Tree harvester", scope: "global", section: "jobs",
    description: "Cut whole trees, forest after forest, and bring the wood home or sell it.",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Tree harvester</h2></div></div>
        <p class="muted">Cuts whole natural trees and moves on when a forest is empty. Buildings, stripped logs and trees with placed leaves are left alone. All tree bots share these settings. To gather a set amount of wood or other things, use Gathering.</p>
        <div class="th-bots"></div><div class="th-wrap"></div>`;
      let data = null, dirty = false; const f = () => section.querySelector(".th-form"), { esc } = TorikUI;
      const show = () => { const sell = f().output.value === "sell"; for (const el of f().querySelectorAll(".th-sell")) el.style.display = sell ? "" : "none"; f().querySelector(".th-return").style.display = f().rtpCommand.value.trim() ? "none" : ""; };
      function draw() {
        if (!data) return;
        if (!f()) section.querySelector(".th-wrap").innerHTML = form(data.species);
        section.querySelector(".th-bots").innerHTML = data.bots.map(b => `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b> <span class="muted">· ${esc(b.status)}</span></div><p class="muted">${esc(line(b))}</p></div><div class="bot-actions">${b.running
          ? `<button class="button secondary" data-act="home" data-bot="${b.id}">Bring wood home</button><button class="action danger" data-act="stop" data-bot="${b.id}">Stop</button>`
          : `<button class="button" data-act="start" data-bot="${b.id}" ${b.storageBot || b.otherJob ? "disabled" : ""}>Start</button>`}</div></div>`).join("") || '<p class="muted">No bots yet.</p>';
        f().querySelector(".th-refused").innerHTML = data.refused.length ? `The server doesn't buy: ${esc(data.refused.join(", ").replace(/_/g, " "))}. That wood goes home. <button class="action" type="button" data-act="refused">Try selling it again</button>` : "Wood the server doesn't buy goes home.";
        if (dirty) return;
        const s = data.settings; for (const k of PLAIN) f()[k].value = s[k];
        f().climb.checked = s.climb; f().axeOnly.checked = s.axeOnly; f().junk.value = s.junk.join(", ");
        for (const el of f().querySelectorAll("[data-wood]")) el.checked = s.wood.includes(el.dataset.wood);
        show();
      }
      const api = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/tree-harvester${path}`, { method, body: JSON.stringify(body) }); draw(); };
      const save = async () => {
        const out = { climb: f().climb.checked, axeOnly: f().axeOnly.checked, junk: f().junk.value, wood: [...f().querySelectorAll("[data-wood]")].filter(e => e.checked).map(e => e.dataset.wood) };
        for (const k of PLAIN) out[k] = f()[k].value;
        const was = dirty; dirty = false; try { await api("/settings", "PUT", out); } catch (e) { dirty = was; throw e; }
      };
      section.addEventListener("input", e => { if (e.target.closest(".th-form")) { dirty = true; show(); } });
      section.addEventListener("submit", async e => { e.preventDefault(); try { await save(); TorikUI.toast("Settings saved"); } catch (err) { TorikUI.toast(err.message); } });
      section.addEventListener("click", async e => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        const act = b.dataset.act;
        try {
          if (act === "refused") { await api("/refused/clear"); return; }
          if (act === "start" && dirty) await save();
          await api(`/${b.dataset.bot}/${act}`); TorikUI.toast({ start: "Started", stop: "Stopped", home: "It brings its wood home, then goes on" }[act]);
        } catch (err) { TorikUI.toast(err.message); }
      });
      section._reload = async () => { try { data = await TorikUI.api("/api/tree-harvester"); draw(); } catch {} };
    },
    onShow(section) { section._reload(); clearInterval(timer); timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 2500); }
  });
})();
