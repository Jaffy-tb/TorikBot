// Animal farming page (Jobs) and the menu on a ranch bot's own page.
(function () {
  const inp = "background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:5px 8px;font:inherit";
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  const num = n => n == null ? "?" : Number(n).toLocaleString();
  const words = c => Object.entries(c || {}).map(([n, x]) => `${x.adults} grown + ${x.babies} baby ${n}${x.unknown ? ` + ${x.unknown} left alone` : ""}`).join(", ");
  const NUMS = ["chunkMax", "freeSlots", "deliverIdleAt", "feedCarry", "youngFeeds", "youngFloor", "leaveAt", "returnWaitSeconds", "walkMax", "idleSeconds"];

  function statusLine(b) {
    const w = b.work;
    if (!b.pen) return b.storageBot ? "Storage bot (can't farm animals)" : b.otherJob ? (/[.]$/.test(b.otherJob) ? b.otherJob : `Busy ${b.otherJob}`) : "Not farming animals";
    if (b.paused) return "Paused for another job (back to the animals after)";
    if (!w) return b.status === "online" ? "Starting…" : "Waiting for the bot to connect";
    return [w.detail || w.status, words(w.counts), w.bred && `${w.bred} pairs bred`, w.fedYoung && `${w.fedYoung} feedings for the young`, w.sheared && `${w.sheared} sheared`, w.killed && `${w.killed} killed`, w.delivered && `${w.delivered} delivered`, w.food && `food request: ${w.food}`, b.empty != null && `${b.empty} empty slots`].filter(Boolean).join(" · ");
  }
  function formHtml(animals) {
    const check = (n, k, t) => `<label class="inline"><input type="checkbox" data-a="${n}" data-k="${k}"> ${t}</label>`;
    const rows = Object.entries(animals).map(([n, a]) => {
      const goals = Object.entries(a.products).filter(([, p]) => p.by !== "lay");
      return `<tr style="vertical-align:top;border-top:1px solid #26332b">
        <td style="padding:8px 12px 8px 0">${check(n, "on", `<b>${a.label}</b>`)}<div class="muted">${a.feed.length ? `eats ${a.feed.map(f => f.replace(/_/g, " ")).join(", ")}` : "the bot can't breed these"}</div></td>
        <td style="padding:8px 12px 8px 0"><input type="number" min="2" max="200" data-a="${n}" data-k="keep" style="${inp};width:5em"></td>
        <td style="padding:8px 12px 8px 0"><input type="number" min="2" max="400" data-a="${n}" data-k="max" style="${inp};width:5em"></td>
        <td style="padding:8px 12px 8px 0">${a.feed.length ? `${check(n, "breed", "Breed")}<br>${check(n, "feedYoung", "Feed the young")}<br>` : ""}${check(n, "kill", "Kill extras")}${n === "sheep" ? `<br>${check(n, "shear", "Shear")}` : ""}</td>
        <td style="padding:8px 0">${goals.map(([k, p]) => `<label style="display:block">${p.label} <input type="number" min="0" data-a="${n}" data-t="${k}" placeholder="no limit" style="${inp};width:8em"> <span class="muted" data-stock="${n}.${k}"></span></label>`).join("")}</td></tr>`;
    }).join("");
    return `<form class="bot-form rn-form">
      ${h3("Pen")}
      <label>Name<input name="name" maxlength="40"></label><span></span>
      <label>Corner 1, inside the fence (x y z)<input name="corner1"></label>
      <div style="display:flex;align-items:end"><button class="action" type="button" data-act="corner/1">Set corner 1 where the bot stands</button></div>
      <label>Corner 2, the opposite corner (x y z)<input name="corner2"></label>
      <div style="display:flex;align-items:end"><button class="action" type="button" data-act="corner/2">Set corner 2 where the bot stands</button></div>
      <label>Fence gate it goes in through (x y z)<input name="gate" placeholder="empty = no gate, it drops in or walks in"></label>
      <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap"><button class="action" type="button" data-act="gate-here">Use the gate next to the bot</button><button class="action" type="button" data-act="count">Count the animals the bot sees</button></div>
      <p class="muted" style="grid-column:1/-1;margin:0">The bot shuts the gate behind it and leaves with /home, so the gate is only open while it walks in. A pit pen needs no gate: the bot drops in, and it can climb out over a fence post with a carpet on top.</p>
      ${h3("Animals")}
      <label>Most animals per chunk (the server's limit)<input name="chunkMax" type="number" min="2" max="500"></label><span></span>
      <p class="muted" style="grid-column:1/-1;margin:0">It never breeds past the chunk limit. Every animal in the chunk counts, babies and animals outside the pen too. It breeds up to "most in the pen" and kills only grown animals above the breeding stock. Once every stock target you set for an animal is met, it stops killing that animal and only keeps the breeding stock. Babies are never hurt, and other mobs are left alone. It kills with a Fire Aspect sword, the one with the highest Looting in storage, so meat comes out cooked.</p>
      <div style="grid-column:1/-1;overflow-x:auto"><table style="border-collapse:collapse;width:100%"><thead><tr style="text-align:left"><th>Animal</th><th>Breeding stock</th><th>Most in the pen</th><th>Do</th><th>Stock target (in storage now)</th></tr></thead><tbody>${rows}</tbody></table></div>
      <label>Feedings for each young animal (each takes a tenth off the time it still needs: 10 make about 7 minutes out of 20)<input name="youngFeeds" type="number" min="1" max="40"></label>
      <label>Feed the young only while storage has more of that feed than<input name="youngFloor" type="number" min="0"></label>
      <p class="muted" style="grid-column:1/-1;margin:0">"Feed the young" makes them grow faster, one piece of feed at a time. Breeding always comes first. It is off to begin with, because it uses up wheat, carrots, potatoes or seeds that you may want for something else.</p>
      <label style="grid-column:1/-1">Never touch animals named (comma between names)<input name="protectNames"></label>
      <label class="inline" style="grid-column:1/-1"><input name="foodRequests" type="checkbox"> <b>Also farm for food requests.</b> When food is asked for, or the Food chests are low and storage can't fill them, it kills for meat even if the stock targets are met. The breeding stock always stays.</label>
      ${h3("Night")}
      <label class="inline" style="grid-column:1/-1"><input name="workAtNight" type="checkbox"> <b>Work at night too.</b> Off: before dark it drops off what it carries, waits at /home and comes back in the morning. It also leaves when a hostile mob is at the pen.</label>
      <label>Leave the pen from (time of day, sunset is 12000)<input name="leaveAt" type="number" min="9000" max="13000"></label><span></span>
      ${h3("Trips")}
      <label>Take products home when this many empty slots or fewer are left<input name="freeSlots" type="number" min="1" max="30"></label>
      <label>Nothing to do: take them home once it carries at least<input name="deliverIdleAt" type="number" min="1" max="2304"></label>
      <label>Feed it takes from storage at a time<input name="feedCarry" type="number" min="2" max="576"></label>
      <label>Nothing to do: look again after (seconds)<input name="idleSeconds" type="number" min="5" max="600"></label>
      <label>Return command, when the pen is far from home<input name="returnCommand" maxlength="100" placeholder="/home pen (empty = walk only)"></label>
      <label>Teleport warm-up (seconds)<input name="returnWaitSeconds" type="number" min="0" max="120"></label>
      <label>Walks to the pen by itself up to (blocks)<input name="walkMax" type="number" min="0" max="5000"></label><span></span>
      <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save pen</button><button class="button secondary" type="button" data-act="delete">Delete pen</button></div>
    </form>`;
  }
  function fill(f, p, defaults) {
    if (f.contains(document.activeElement) || f.dataset.dirty === "1") return;
    f.elements.name.value = p.name;
    for (const k of ["corner1", "corner2", "gate"]) f.elements[k].value = xyz(p[k]);
    for (const k of [...NUMS, "returnCommand"]) f.elements[k].value = p[k] ?? "";
    f.elements.protectNames.value = (p.protectNames || []).join(", ");
    for (const k of ["workAtNight", "foodRequests"]) f.elements[k].checked = !!p[k];
    for (const el of f.querySelectorAll("[data-a]")) {
      const a = { ...defaults, ...(p.animals[el.dataset.a] || {}) };
      if (el.dataset.t) el.value = a.targets?.[el.dataset.t] || ""; else if (el.type === "checkbox") el.checked = !!a[el.dataset.k]; else el.value = a[el.dataset.k];
    }
  }
  function read(f) {
    const out = { animals: {}, workAtNight: f.elements.workAtNight.checked, foodRequests: f.elements.foodRequests.checked };
    for (const k of ["name", "returnCommand", "protectNames"]) out[k] = f.elements[k].value;
    for (const k of ["corner1", "corner2", "gate"]) out[k] = f.elements[k].value.trim() || null;
    for (const k of NUMS) out[k] = f.elements[k].value;
    for (const el of f.querySelectorAll("[data-a]")) {
      const a = out.animals[el.dataset.a] = out.animals[el.dataset.a] || { targets: {} };
      if (el.dataset.t) a.targets[el.dataset.t] = Number(el.value) || 0; else a[el.dataset.k] = el.type === "checkbox" ? el.checked : el.value;
    }
    return out;
  }

  let timer = null;
  TorikUI.registerPage({
    id: "ranch", plugin: "ranch", title: "Animal farming", label: "Animal farming", scope: "global", section: "jobs",
    description: "Breed animals in a pen and collect meat, leather, wool and eggs.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Animal farming</h2></div></div>
        <p class="muted">Set a pen's two corners and its gate, tick the animals, then start a bot on it. The pen needs at least two of each animal to begin with. It carries on after reconnects and restarts until you press Stop.</p>
        <p class="plugin-error rn-warn" hidden></p>
        <div class="bot-form" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <label>Pen <select id="rn-pen"></select></label><button class="button secondary" type="button" data-act="new">New pen</button>
          <label>Bot <select id="rn-bot"></select></label><span class="muted rn-pos"></span>
        </div>
        <div class="rn-bots"></div><div class="bot-form" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <label>Ask for food (pieces of meat) <input type="number" min="1" class="rn-food" style="${inp};width:7em"></label>
          <button class="button secondary" type="button" data-act="food">Ask</button><button class="action" type="button" data-act="food-clear">Cancel</button><span class="muted rn-foodnow"></span>
        </div><div class="rn-formwrap"></div>`;
      let data = null;
      const q = x => section.querySelector(x), penPick = q("#rn-pen"), botPick = q("#rn-bot"), form = () => q(".rn-form");
      const pen = () => data?.pens.find(p => String(p.id) === penPick.value), bot = () => data?.bots.find(b => String(b.id) === botPick.value);
      const clean = () => { if (form()) form().dataset.dirty = "0"; };
      const api = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/ranch${path}`, { method, body: JSON.stringify(body) }); return data; };
      const save = async () => { if (form().dataset.dirty === "1") { await api(`/pens/${pen().id}`, "PUT", read(form())); clean(); } };
      penPick.addEventListener("change", () => { clean(); draw(); });
      botPick.addEventListener("change", () => draw());
      section.addEventListener("input", e => { if (e.target.closest(".rn-form")) form().dataset.dirty = "1"; });
      section.addEventListener("submit", async e => {
        e.preventDefault();
        try { await api(`/pens/${pen().id}`, "PUT", read(form())); clean(); document.activeElement?.blur?.(); draw(); TorikUI.toast("Pen saved"); } catch (err) { TorikUI.toast(err.message); }
      });
      section.addEventListener("click", async e => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        e.preventDefault();
        const act = b.dataset.act, pid = pen()?.id, bid = Number(b.dataset.bot || bot()?.id);
        let done = "Done";
        try {
          if (act === "new") { const r = await api("/pens"); clean(); draw(); penPick.value = String(r.result.id); done = "New pen added"; }
          else if (act === "delete") { if (!confirm(`Delete ${pen().name}?`)) return; await api(`/pens/${pid}`, "DELETE"); clean(); done = "Pen deleted"; }
          else if (act === "start") { await save(); await api(`/${bid}/start`, "POST", { pen: pid }); done = "Animal farming started"; }
          else if (act === "food") { await api("/food", "POST", { count: q(".rn-food").value }); q(".rn-food").value = ""; done = "Asked for food"; }
          else if (act === "food-clear") { await api("/food", "DELETE"); done = "Food request cancelled"; }
          else if (act === "stop") { await api(`/${bid}/stop`); done = "Animal farming stopped"; }
          else if (act === "deliver") { await api(`/${bid}/deliver`); done = "Taking the products home, then back to the pen"; }
          else { await save(); const r = await api(`/pens/${pid}/${act}`, "POST", { bot: bid }); done = act === "count" ? (words(r.result) || "No farm animals in the pen (is the bot close enough to see it?)") : "Set"; }
          document.activeElement?.blur?.(); draw(); TorikUI.toast(done);
        } catch (err) { TorikUI.toast(err.message); }
      });
      function draw() {
        if (!data) return;
        const { esc } = TorikUI;
        if (!form()) q(".rn-formwrap").innerHTML = formHtml(data.animals);
        const warn = [!data.plugins.homeDump && "Taking products home needs the Drop inventory plugin 1.6.2 or newer.", !data.plugins.storage && "Stock targets and feed from storage need the storage plugin."].filter(Boolean);
        q(".rn-warn").hidden = !warn.length; q(".rn-warn").textContent = warn.join(" ");
        const fillPick = (el, list, html, first) => { const keep = el.value; el.innerHTML = list.map(html).join(""); el.value = list.some(x => String(x.id) === keep) ? keep : String(first?.id ?? ""); };
        fillPick(penPick, data.pens, p => `<option value="${p.id}">${esc(p.name)}</option>`, data.pens[0]);
        fillPick(botPick, data.bots, b => `<option value="${b.id}">${esc(b.name)}${b.pen ? " · animals" : ""}</option>`, data.bots.find(b => b.pen) || data.bots.find(b => !b.storageBot) || data.bots[0]);
        const p = pen(), b = bot(); if (!p) return;
        q(".rn-pos").textContent = b?.position ? `${b.name} is at ${xyz(b.position)}` : b ? `${b.name} isn't in game` : "";
        q(".rn-bots").innerHTML = data.bots.filter(x => x.pen === p.id || x.id === b?.id).map(x => `
          <div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(x.name)}</b> <span class="muted">· ${esc(x.status)}</span></div>
            <p class="muted">${esc(statusLine(x))}${!x.pen && p.missing ? ` · ${esc(p.missing)}` : ""}</p></div>
            <div class="bot-actions">${x.pen === p.id
              ? `<button class="button secondary" data-act="deliver" data-bot="${x.id}">Deliver now</button><button class="action danger" data-act="stop" data-bot="${x.id}">Stop</button>`
              : `<button class="button" data-act="start" data-bot="${x.id}" ${x.storageBot || x.otherJob ? "disabled" : ""}>${x.pen ? "Move to this pen" : "Start here"}</button>`}</div></div>`).join("");
        q(".rn-foodnow").textContent = data.food.asked ? `${num(data.food.asked)} still to deliver` : data.food.needed ? `The Food chests are short of ${num(data.food.needed)}` : "No food request right now";
        fill(form(), p, data.defaults);
        for (const el of form().querySelectorAll("[data-stock]")) el.textContent = `(${num(data.stock[el.dataset.stock])})`;
      }
      section._reload = async () => { try { data = await TorikUI.api("/api/ranch"); draw(); } catch {} };
    },
    onShow(section) {
      section._reload(); clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 3000);
    }
  });

  let botTimer = null;
  function render(section, data) {
    const b = data.bots.find(x => String(x.id) === section.dataset.bot), p = data.pens.find(x => x.id === b?.pen);
    section.querySelector(".rn-one").innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${p ? TorikUI.esc(p.name) : "Not farming animals"}</b></div>
      <p class="muted">${b ? TorikUI.esc(statusLine(b)) : "Unknown bot"}</p></div><div class="bot-actions">${p ? `<button class="button secondary" data-bact="deliver">Deliver now</button><button class="action danger" data-bact="stop">Stop</button>` : ""}</div></div>`;
  }
  TorikUI.registerPage({
    id: "ranch-bot", plugin: "ranch", title: "Animal farming", scope: "role", role: "ranch", roleLabel: "Animals",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Animal farming</h2></div></div><div class="rn-one"></div>
        <p class="muted">Pens, animals and stock targets: <a href="/ranch" style="color:#9fdcb0">Animal farming page</a>.</p>`;
      section.addEventListener("click", async e => {
        const btn = e.target.closest("[data-bact]"); if (!btn) return;
        try { render(section, await TorikUI.api(`/api/ranch/${section.dataset.bot}/${btn.dataset.bact}`, { method: "POST", body: "{}" })); TorikUI.toast("Done"); } catch (err) { TorikUI.toast(err.message); }
      });
    },
    onShow(section, { bot }) {
      section.dataset.bot = bot.id;
      const refresh = () => TorikUI.api("/api/ranch").then(r => render(section, r)).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });
})();
