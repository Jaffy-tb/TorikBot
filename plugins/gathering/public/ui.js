// The Gathering page (all bots) and the Gathering page in a gathering bot's own menu.
(function () {
  const UI = () => window.TorikUI;
  const esc = s => UI().esc(String(s ?? ""));
  const nice = id => String(id ?? "").split("_").join(" ");
  const coords = p => p ? [p.x, p.y, p.z].filter(v => v !== null && v !== undefined).join(" ") : "";

  // ---- The form: one entry per control. Everything about a setting is in its row. ----
  const FORM = [
    ["What to gather"],
    { name: "resources", kind: "list", area: true, label: "Resources, one per line or separated by commas", hint: "diamond, iron, oak, wood, sand… or any block id" },
    { kind: "resolved" },
    ["Where"],
    { name: "where", kind: "choice", label: "Work place", options: { here: "Where the bot stands when it starts", location: "A set location", rtp: "Random teleport" } },
    { name: "location", kind: "point", label: "Location (x y z, or x z)", when: f => f.elements.where.value === "location", here: true },
    { name: "rtpCommand", kind: "text", label: "Random teleport command", when: f => f.elements.where.value === "rtp" },
    { name: "teleportWaitSeconds", kind: "number", label: "Teleport warm-up (seconds)" },
    { name: "quantity", kind: "number", label: "Stop after this many items (0 = never)" },
    { name: "searchRadius", kind: "number", label: "Search distance (blocks)" },
    { name: "minY", kind: "number", label: "Lowest Y (empty = any)" },
    { name: "maxY", kind: "number", label: "Highest Y (empty = any)" },
    { name: "branchY", kind: "number", label: "Level to tunnel at when nothing is near (empty = the ore's best)" },
    { name: "mineMode", kind: "choice", label: "Mining style", options: { xray: "X-ray (digs to ore it can't see)", legit: "Legit (only what touches air)" } },
    { name: "explore", kind: "tick", label: "Keep looking further when nothing is in range" },
    { name: "noGhostBlocks", kind: "tick", label: "No ghost blocks: a block only counts once the server confirms it" },
    { name: "avoidDanger", kind: "tick", label: "Avoid danger: lava, fire, drowning, mobs" },
    ["Health and food"],
    { name: "healthThreshold", kind: "number", label: "Emergency below this health (of 20)" },
    { name: "emergencyCommand", kind: "text", label: "Command to use in an emergency (leave empty for none)" },
    { name: "healthyAt", kind: "number", label: "Healthy enough to continue from (of 20)" },
    { name: "regainSeconds", kind: "number", label: "Time to recover before going home (seconds)" },
    { kind: "autoeat" },
    { kind: "safety" },
    { name: "eatAt", kind: "number", label: "Eat at this food level or below", own: true },
    { name: "foodChests", kind: "points", area: true, label: "Food chests, one x y z per line", own: true },
    { name: "foodToCarry", kind: "number", label: "Food to carry", own: true },
    ["Home"],
    { name: "homeMethod", kind: "choice", label: "Get home by", options: { command: "A command", walk: "Walking" } },
    { name: "homeCommand", kind: "text", label: "Home command" },
    { name: "homePosition", kind: "point", label: "Home spot next to the chests (x y z)", here: true },
    { name: "chestRadius", kind: "number", label: "How far away chests may be at home (blocks)" },
    { name: "dumpChests", kind: "points", area: true, label: "Chests for the haul, one x y z per line (empty = find them)" },
    { name: "keepBlocks", kind: "number", label: "Building blocks to keep" },
    { name: "healSeconds", kind: "number", label: "Longest wait at home to heal (seconds)" },
    { name: "afterHome", kind: "choice", label: "After a trip home", options: { start: "Go to the work place again", last: "Back to where it worked last" } },
    { name: "keepItems", kind: "list", area: true, label: "Also keep these items" },
    { name: "onlyWanted", kind: "tick", label: "Bring home only what the job or a request asks for (everything else is thrown away at the mine)" },
    { name: "junkItems", kind: "list", area: true, label: "If that is off: junk, thrown away at the mine, never taken home (* stands for any text; what the bot is told to gather is never junk)" },
    { name: "whenFull", kind: "choice", label: "When the inventory is full", options: { home: "Take it home", keep: "Mine on" } },
    { name: "homeAfter", kind: "number", label: "Go home after this many items (0 = when the inventory is full)" },
    { name: "dropUnwanted", kind: "choice", label: "Throw junk away", options: { off: "Never (only counts when it may take other things home)", full: "When nearly full", always: "Right away" } }
  ];
  const settings = FORM.filter(r => r.name);
  const WIDE = "grid-column:1/-1";

  const TO_TEXT = { list: v => (v || []).join(", "), points: v => (v || []).map(coords).join("\n"), point: coords };
  const readControl = (row, el) => row.kind === "tick" ? el.checked : el.value.trim();

  function rowHtml(row) {
    if (Array.isArray(row)) return `<h3 style="${WIDE};margin:10px 0 0">${esc(row[0])}</h3>`;
    if (row.kind === "resolved") return `<div data-part="resolved" class="muted" style="${WIDE}"></div>`;
    if (row.kind === "autoeat") return `<p data-part="autoeat" class="muted" style="${WIDE};margin:0" hidden>Eating and food for the road are handled by <a href="/autoeat">Auto eat</a>.</p>`;
    if (row.kind === "safety") return `<div data-part="safety" class="muted" style="${WIDE}" hidden></div>`;
    if (row.kind === "tick") return `<label class="inline" style="${WIDE}" data-row="${row.name}"><input type="checkbox" name="${row.name}"> ${esc(row.label)}</label>`;
    const input = row.kind === "choice" ? `<select name="${row.name}">${Object.entries(row.options).map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join("")}</select>`
      : row.area ? `<textarea name="${row.name}" rows="3" placeholder="${esc(row.hint)}"></textarea>`
      : `<input name="${row.name}" ${row.kind === "number" ? 'type="number"' : 'maxlength="100"'}>`;
    const button = row.here ? `<button class="action" type="button" data-here="${row.name}">Bot's position</button>` : "";
    return `<label data-row="${row.name}" ${row.area ? `style="${WIDE}"` : ""}>${esc(row.label)}${input}${button}</label>`;
  }

  function describe(b) {
    if (b.storageBot) return "This is the storage bot. It can't gather.";
    const parts = [], j = b.job;
    if (b.request) parts.push(`Request: ${b.request.goals.map(g => `${nice(g.item)} ${g.got} of ${g.count}${g.done ? " (delivered)" : ""}`).join(", ")}${b.running ? "; its own job goes on afterwards" : ""}`);
    if (!b.running && !b.request) return "Not gathering";
    if (b.paused && !b.request) return "Paused for a request or another job; it goes on by itself";
    if (b.status !== "online") return "Switched on; it begins once the bot is online";
    if (j) { parts.push(j.detail ? `${j.status}: ${j.detail}` : j.status); parts.push(`${j.total} items picked up`, `${j.homeTrips} trips home`); }
    return parts.join(" · ") || "Starting";
  }
  function facts(b) {
    const j = b.job; if (!j) return b.homeLanding ? `Home is at ${coords(b.homeLanding)}` : "";
    const some = [[j.emergencies, "emergencies"], [j.escapes, "escapes"], [j.tossed, "items thrown away"], [j.ghostsAvoided, "unconfirmed breaks"]].filter(([n]) => n).map(([n, t]) => `${n} ${t}`);
    return [`Health ${Math.round(j.health)}`, `food ${j.food}`, `${j.freeSlots ?? "?"} free slots`, j.position && `at ${j.position}`, b.homeLanding && `home at ${coords(b.homeLanding)}`, ...some].filter(Boolean).join(" · ");
  }

  // One panel for one bot. `which()` gives the id of the bot to show.
  function createPanel(root, which) {
    root.innerHTML = `
      <div class="bot-card"><div class="bot-main">
        <div class="bot-title"><b data-part="name"></b> <span class="muted" data-part="status"></span></div>
        <div data-part="state"></div><small class="muted" data-part="facts"></small>
      </div><div class="bot-actions">
        <button class="button" type="button" data-do="start">Start gathering</button>
        <button class="action" type="button" data-do="home">Go home now</button>
        <button class="action danger" type="button" data-do="stop">Stop</button>
      </div></div>
      <form class="bot-form">${FORM.map(rowHtml).join("")}<div style="${WIDE}"><button class="button" type="submit">Save</button></div></form>`;
    const form = root.querySelector("form"), part = n => root.querySelector(`[data-part="${n}"]`);
    let bot = null, shown = null, edited = false;

    const arrange = () => {
      const auto = UI().pluginOn("autoeat");
      part("autoeat").hidden = !auto;
      for (const r of settings) root.querySelector(`[data-row="${r.name}"]`).hidden = (r.own && auto) || (r.when ? !r.when(form) : false);
    };
    function fill() {
      for (const r of settings) {
        const el = form.elements[r.name], v = bot.config[r.name];
        if (r.kind === "tick") el.checked = !!v; else el.value = (TO_TEXT[r.kind] || (x => x ?? ""))(v);
      }
      arrange();
    }
    function draw(b) {
      bot = b;
      if (shown !== b.id) { shown = b.id; edited = false; }
      part("name").textContent = b.name; part("status").textContent = b.status;
      part("state").textContent = describe(b); part("facts").textContent = facts(b);
      const notes = (b.safety || []).map(n => `<p style="margin:0 0 4px">${esc(n)}</p>`).join("");
      part("safety").hidden = !notes;
      if (part("safety").dataset.notes !== notes) { part("safety").dataset.notes = notes; part("safety").innerHTML = `${notes}<a href="/combat">Combat &amp; safety</a>`; }
      const on = b.running;
      root.querySelector('[data-do="start"]').hidden = on; root.querySelector('[data-do="start"]').disabled = b.storageBot;
      root.querySelector('[data-do="home"]').hidden = root.querySelector('[data-do="stop"]').hidden = !on;
      const r = b.resolved;
      part("resolved").innerHTML = r ? `${r.blocks.length ? `Goes for ${esc(r.blocks.map(nice).join(", "))}` : ""}${r.unknown.map(u => `<div class="plugin-error">${esc(u)}</div>`).join("")}` : "";
      if (!edited && !form.contains(document.activeElement)) fill();
    }
    const call = async (path, method, body) => {
      const data = await UI().api(`/api/gathering/${bot.id}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
      const mine = data.bots?.find(b => b.id === bot.id); if (mine) draw(mine);
      return data;
    };
    const save = async () => {
      const body = {}; for (const r of settings) body[r.name] = readControl(r, form.elements[r.name]);
      await call("/config", "PUT", body); edited = false; fill();
    };
    const attempt = async (fn, done) => { try { await fn(); if (done) UI().toast(done); } catch (e) { UI().toast(e.message); } };

    form.addEventListener("input", () => { edited = true; arrange(); });
    form.addEventListener("submit", e => { e.preventDefault(); attempt(save, "Saved"); });
    root.addEventListener("click", e => {
      const act = e.target.dataset?.do, field = e.target.dataset?.here;
      if (act === "start") attempt(async () => { if (edited) await save(); await call("/start", "POST"); }, "Gathering is on");
      if (act === "stop") attempt(() => call("/stop", "POST"), "Stopped");
      if (act === "home") attempt(() => call("/home", "POST"), "Going home");
      if (field) attempt(async () => { const p = await UI().api(`/api/gathering/${bot.id}/position`); form.elements[field].value = coords(p); edited = true; }, "Filled in. Press Save to keep it.");
    });
    return { show(data) { const b = data.bots.find(x => String(x.id) === String(which(data))); root.hidden = !b; if (b) draw(b); }, forget() { edited = false; shown = null; } };
  }

  // Load now and every 3 s for as long as the page is visible.
  function keepFresh(section, show) {
    let timer = null;
    const load = async () => {
      if (section.hidden || !section.isConnected) { clearInterval(timer); timer = null; return; }
      if (document.hidden) return;
      try { show(await UI().api("/api/gathering")); } catch (e) { const p = section.querySelector("[data-load-error]"); if (p) p.textContent = e.message; }
    };
    return () => { clearInterval(timer); timer = setInterval(load, 3000); load(); };
  }
  const head = '<div class="section-head"><div><p class="eyebrow">GATHERING</p><h2>Gathering</h2></div></div><p class="plugin-error" data-load-error></p>';

  let picked = null, refreshAll = null, panelAll = null;
  register();
  function register() {
    UI().registerPage({
      id: "gathering", plugin: "gathering", title: "Gathering", label: "Gathering", scope: "global",
      mount(section) {
        section.innerHTML = `${head}<label>Bot <select data-pick></select></label><div data-panel></div>`;
        const select = section.querySelector("[data-pick]");
        panelAll = createPanel(section.querySelector("[data-panel]"), () => picked);
        select.addEventListener("change", () => { picked = select.value; panelAll.forget(); refreshAll(); });
        refreshAll = keepFresh(section, data => {
          if (!data.bots.some(b => String(b.id) === String(picked))) picked = String((data.bots.find(b => b.running) || data.bots.find(b => !b.storageBot) || data.bots[0] || {}).id ?? "");
          if (document.activeElement !== select) {
            select.innerHTML = data.bots.map(b => `<option value="${esc(b.id)}">${esc(b.name)}${b.storageBot ? " (storage bot)" : b.running ? " (gathering)" : ""}</option>`).join("");
            select.value = picked;
          }
          section.querySelector("[data-load-error]").textContent = "";
          panelAll.show(data);
        });
      },
      onShow() { refreshAll(); }
    });
    let current = null, panel = null, refresh = null;
    UI().registerPage({
      id: "gathering-bot", plugin: "gathering", title: "Gathering", label: "Gathering", scope: "role", role: "gathering", roleLabel: "Gathering",
      mount(section) {
        section.innerHTML = `${head}<div data-panel></div>`;
        panel = createPanel(section.querySelector("[data-panel]"), () => current);
        refresh = keepFresh(section, data => { section.querySelector("[data-load-error]").textContent = ""; panel.show(data); });
      },
      onShow(section, { bot } = {}) { const id = typeof bot === "object" && bot ? bot.id : bot; if (id !== current) { current = id; panel.forget(); } refresh(); }
    });
  }
})();
