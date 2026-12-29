// XP farm page (Jobs) and the XP farm menu on a farming bot's page.
(function () {
  const h3 = t => `<h3 style="grid-column:1/-1;margin:10px 0 0">${t}</h3>`;
  const xyz = p => p ? `${p.x} ${p.y} ${p.z}` : "";

  function statusLine(b) {
    const f = b.farm;
    if (!b.running && f?.forJob) return `Farming for ${f.forJob} up to level ${f.toLevel}: ${f.detail || f.status}${f.xp ? ` · XP level ${f.xp.level}` : ""}${b.config?.type === "grinder" ? "" : ` · ${f.presses || 0} presses, ${f.waves || 0} with silverfish${f.lastPressInfo ? ` · last press: ${f.lastPressInfo}` : ""}`}`;
    if (!b.running) return b.storageBot ? "Storage bot (can't XP farm)" : b.otherJob ? (/[.]$/.test(b.otherJob) ? b.otherJob : `Busy with ${b.otherJob}`) : "Not farming";
    if (!f) return b.status === "online" ? "Starting…" : "Waiting for the bot to connect";
    const bits = [f.detail || f.status];
    if (f.xp) bits.push(`XP level ${f.xp.level}${f.xp.gained ? ` (+${f.xp.gained})` : ""}`);
    if (f.presses) bits.push(`${f.presses} presses, ${f.waves} waves`);
    if (f.emptyPresses) bits.push(`${f.emptyPresses} presses with no silverfish`);
    if (f.lastPressInfo) bits.push(`last press: ${f.lastPressInfo}`);
    return bits.join(" · ");
  }

  function formHtml() {
    return `
      <form class="bot-form xf-form" data-type="infestation" hidden>
        ${h3("Stand spot")}
        <p class="muted" style="grid-column:1/-1;margin:0">Stand the bot inside the kill area, where the silverfish come and the XP orbs reach it.</p>
        <label>Stand spot (x y z of the block the bot stands in)<input name="spot" placeholder="stand the bot there and press the button"></label>
        <label>Walk back when it drifts more than (blocks)<input name="tolerance" type="number" min="0" max="8"></label>
        <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center"><button class="action" type="button" data-act="spot-here">Stand spot is where the bot is now</button><span class="muted xf-pos"></span></div>
        <label>Return command, when it's far away (after /home, a death, an escape)<input name="returnCommand" maxlength="100" placeholder="/home xp (empty = walk only)"></label>
        <label>Teleport warm-up (seconds)<input name="returnWaitSeconds" type="number" min="0" max="120"></label>
        <label>Walks back by itself up to (blocks)<input name="walkMax" type="number" min="0" max="2000"></label>
        ${h3("Button")}
        <p class="muted" style="grid-column:1/-1;margin:0">The button (or lever) that makes the dispenser splash the armadillos. If it's out of reach from the stand spot (more than about 5 blocks) the bot walks to the press spot, presses it and walks back. It never digs or places blocks on the way.</p>
        <label>Button (x y z)<input name="button" placeholder="point the bot at it and press the button"></label>
        <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="button-here">Button is the block the bot looks at</button></div>
        <label>Press from (x y z; only when the button is more than 5 blocks from the stand spot, empty = walk up to the button)<input name="pressSpot" placeholder="where the bot stands to press it"></label>
        <div style="display:flex;gap:8px;align-items:end"><button class="action" type="button" data-act="press-spot-here">Press spot is where the bot is now</button></div>
        ${h3("When to press")}
        <label>Press<select name="pressMode"><option value="clear">Again once the silverfish are all dead</option><option value="timer">On a timer</option></select></label>
        <label>Never more often than every (seconds; on a timer: every)<input name="pressEverySeconds" type="number" min="3" max="3600"></label>
        <label class="xf-clear">No silverfish left for (seconds)<input name="clearSeconds" type="number" min="0" max="60"></label>
        <label class="xf-clear">Press anyway after (seconds)<input name="maxWaitSeconds" type="number" min="10" max="3600"></label>
        <label>Count silverfish within (blocks of the stand spot)<input name="watchRadius" type="number" min="3" max="32"></label>
        <label>Warn after this many presses with no silverfish<input name="noSpawnPresses" type="number" min="1" max="50"></label>
        ${h3("Killing")}
        <p class="muted" style="grid-column:1/-1;margin:0">While it farms, Combat's Kill Aura is on for <b>silverfish only</b>: never the armadillos, players or villagers (RealisticVillagers ones included), no Defend chases. It switches to its best sword or axe and times sword hits so they never sweep (a sweep would hit the armadillos). Auto eat, Auto Totem and Auto Armor work as usual.</p>
        <label>Kill Aura reach (blocks)<input name="auraRange" type="number" min="2" max="6" step="0.5"></label>
        <label>Never attack mobs named (comma-separated)<input name="protectNames" placeholder="Rex"></label>
        <label>Stop at XP level (0 = never)<input name="stopAtLevel" type="number" min="0" max="10000"></label>
        <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save</button></div>
      </form>`;
  }
  const TYPE_NAMES = { infestation: "Silverfish / Infestation farm", grinder: "Mob grinder" };
  function typePicker() {
    return `<div class="xf-types" style="display:flex;gap:10px;flex-wrap:wrap;margin:12px 0">
      ${Object.entries(TYPE_NAMES).map(([t, n]) => `<button type="button" class="button secondary xf-type" data-type="${t}" style="flex:1;min-width:220px;text-align:left;padding:12px">
        <b>${n}</b><br><span class="muted" style="font-size:.9em">${t === "grinder" ? "Stand in one spot and Kill Aura the mobs on its own Y level. Pick which mobs." : "Press the dispenser button, kill only the silverfish that come out of the armadillos."}</span></button>`).join("")}
    </div><p class="muted xf-typenote" style="margin:0 0 8px"></p>`;
  }
  function grinderHtml() {
    return `
      <form class="bot-form xg-form" data-type="grinder" hidden>
        ${h3("Stand spot")}
        <p class="muted" style="grid-column:1/-1;margin:0">Stand the bot where the grinder brings the mobs, close enough to hit them and for the XP to reach it.</p>
        <label>Stand spot (x y z of the block the bot stands in)<input name="spot" placeholder="stand the bot there and press the button"></label>
        <label>Walk back when it drifts more than (blocks)<input name="tolerance" type="number" min="0" max="8"></label>
        <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center"><button class="action" type="button" data-act="spot-here">Stand spot is where the bot is now</button><span class="muted xf-pos"></span></div>
        <label>Return command, when it's far away (after /home, a death, an escape)<input name="returnCommand" maxlength="100" placeholder="/home grinder (empty = walk only)"></label>
        <label>Teleport warm-up (seconds)<input name="returnWaitSeconds" type="number" min="0" max="120"></label>
        <label>Walks back by itself up to (blocks)<input name="walkMax" type="number" min="0" max="2000"></label>
        ${h3("Which mobs")}
        <label style="grid-column:1/-1">Only these mobs (mob ids, comma-separated; empty = the groups below)<input name="targets" placeholder="zombie, skeleton, spider, creeper"></label>
        <label class="inline"><input name="hostile" type="checkbox"> Hostile mobs</label>
        <label class="inline"><input name="neutral" type="checkbox"> Neutral mobs (endermen, piglins, spiders…)</label>
        <label class="inline"><input name="animals" type="checkbox"> Animals</label>
        <label style="grid-column:1/-1">Never attack mobs named (comma-separated)<input name="protectNames" placeholder="Rex"></label>
        <p class="muted" style="grid-column:1/-1;margin:0">Never players, villagers (RealisticVillagers ones included), golems or mobs with the names above, whatever is picked. No Defend chases: it stays on its spot.</p>
        ${h3("Killing")}
        <p class="muted" style="grid-column:1/-1;margin:0">Kill Aura, but only on mobs standing on the bot's own Y level, so it leaves the mobs above and below alone.</p>
        <label>Same Y level, give or take (blocks)<input name="yTolerance" type="number" min="0" max="10"></label>
        <label>Kill Aura reach (blocks)<input name="auraRange" type="number" min="2" max="6" step="0.5"></label>
        <label class="inline"><input name="sweep" type="checkbox"> Sword sweeps (also hit the mobs next to the target)</label>
        <label>Stop at XP level (0 = never)<input name="stopAtLevel" type="number" min="0" max="10000"></label>
        <label class="inline" style="grid-column:1/-1"><input name="sharpBooks" type="checkbox"> Put Sharpness books above VIII from storage on this bot's XP Boost sword</label>
        ${h3("Mob drops")}
        <label class="inline" style="grid-column:1/-1"><input name="trash" type="checkbox"> Put the mob drops in the server's trash (it runs the command and shift-clicks ONLY the drops below into the trash window)</label>
        <label class="inline" style="grid-column:1/-1"><input name="mobDrops" type="checkbox"> Everything the zombies and skeletons drop: flesh, bones, arrows, iron, carrots, potatoes and their worn-out bows, swords and armor</label>
        <label>Trash command<input name="trashCommand" maxlength="100" placeholder="/trash"></label>
        <label>Trash once a drop reaches (items; a stack is 64)<input name="trashAt" type="number" min="1" max="2304"></label>
        <label>Or sooner, at this many empty slots or fewer<input name="trashWhenFree" type="number" min="0" max="35"></label>
        <label style="grid-column:1/-1">And always these items (item ids, comma-separated)<input name="trashItems" placeholder="rotten_flesh"></label>
        <label class="inline" style="grid-column:1/-1"><input name="sellHand" type="checkbox"> If the trash doesn't work: hold each drop and sell it with</label>
        <label>Sell command<input name="sellHandCommand" maxlength="100" placeholder="/sell hand"></label>
        <label class="inline" style="grid-column:1/-1"><input name="storeFallback" type="checkbox"> If selling doesn't work either: put the mob drops into storage (dumpchest). Off: they stay with the bot and you get a message when its inventory is full</label>
        <p class="muted" style="grid-column:1/-1;margin:0">What the bot brought along stays: its sword, armor and food, pieces of a kit order, diamond and netherite gear, and anything with a name, lore or a custom look.</p>
        <div style="grid-column:1/-1;display:flex;gap:8px"><button class="button" type="submit">Save</button></div>
      </form>`;
  }
  const G_NUMS = ["tolerance", "returnWaitSeconds", "walkMax", "yTolerance", "auraRange", "stopAtLevel", "trashAt", "trashWhenFree"], G_BOOLS = ["hostile", "neutral", "animals", "sweep", "trash", "mobDrops", "sellHand", "storeFallback", "sharpBooks"];
  function fillGrinder(f, c) {
    if (f.contains(document.activeElement) || f.dataset.dirty === "1") return;
    for (const k of G_NUMS) f[k].value = c[k] ?? "";
    for (const k of G_BOOLS) f[k].checked = !!c[k];
    f.returnCommand.value = c.returnCommand || ""; f.spot.value = xyz(c.spot); f.targets.value = (c.targets || []).join(", "); f.protectNames.value = (c.protectNames || []).join(", ");
    f.trashCommand.value = c.trashCommand || ""; f.sellHandCommand.value = c.sellHandCommand || ""; f.trashItems.value = (c.trashItems || []).join(", ");
  }
  function readGrinder(f) {
    const out = { type: "grinder" };
    for (const k of G_NUMS) out[k] = Number(f[k].value);
    for (const k of G_BOOLS) out[k] = f[k].checked;
    out.returnCommand = f.returnCommand.value; out.spot = f.spot.value.trim() || null; out.targets = f.targets.value; out.protectNames = f.protectNames.value; out.trashCommand = f.trashCommand.value; out.sellHandCommand = f.sellHandCommand.value; out.trashItems = f.trashItems.value;
    return out;
  }
  const NUMS = ["tolerance", "returnWaitSeconds", "walkMax", "pressEverySeconds", "clearSeconds", "maxWaitSeconds", "watchRadius", "noSpawnPresses", "auraRange", "stopAtLevel"];
  const TEXT = ["returnCommand", "pressMode"];
  function fill(f, c) {
    if (f.contains(document.activeElement) || f.dataset.dirty === "1") return;
    for (const k of [...NUMS, ...TEXT]) f[k].value = c[k] ?? "";
    f.spot.value = xyz(c.spot); f.button.value = xyz(c.button); f.pressSpot.value = xyz(c.pressSpot); f.protectNames.value = (c.protectNames || []).join(", ");
    showFields(f);
  }
  function read(f) {
    const out = { type: "infestation" };
    for (const k of NUMS) out[k] = Number(f[k].value);
    for (const k of TEXT) out[k] = f[k].value;
    out.spot = f.spot.value.trim() || null; out.button = f.button.value.trim() || null; out.pressSpot = f.pressSpot.value.trim() || null; out.protectNames = f.protectNames.value;
    return out;
  }
  function showFields(f) { for (const el of f.querySelectorAll(".xf-clear")) el.style.display = f.pressMode.value === "clear" ? "" : "none"; }
  const actions = (b, attr) => b.running
    ? `${b.config?.type === "grinder" ? `<button class="button secondary" ${attr}="trash">Trash the drops now</button>` : `<button class="button secondary" ${attr}="press">Press the button now</button>`}<button class="action danger" ${attr}="stop">Stop</button>`
    : `<button class="button secondary" ${attr}="sword">Upgrade the sword now</button><button class="button" ${attr}="start" ${b.storageBot || b.otherJob ? "disabled" : ""}>Start XP farm</button>`;

  let timer = null;
  TorikUI.registerPage({
    id: "xpfarm", plugin: "xpfarm", title: "XP farm", label: "XP farm", scope: "global", section: "jobs",
    description: "Farm XP: an armadillo + Infestation farm (silverfish only) or a mob grinder.",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>XP farm</h2></div></div>
        <p class="muted">Pick the type of XP farm for the bot, then its settings. Kill Aura does the killing and the XP flies to the bot. It keeps going after reconnects and restarts until you press Stop.</p>
        <p class="plugin-error xf-warn" hidden></p>
        <label class="bot-form" style="display:block">Bot <select id="xf-pick"></select></label>
        <div class="bot-card"><div class="bot-main"><div class="bot-title"><b class="xf-name"></b> <span class="muted xf-conn"></span></div><p class="muted xf-live"></p></div>
          <div class="bot-actions xf-actions"></div></div>
        ${typePicker()}
        ${formHtml()}
        ${grinderHtml()}`;
      let data = null;
      const pick = section.querySelector("#xf-pick"), f = section.querySelector(".xf-form"), g = section.querySelector(".xg-form");
      g.addEventListener("input", () => { g.dataset.dirty = "1"; });
      g.onsubmit = async e => {
        e.preventDefault();
        try { await call("config", "PUT", readGrinder(g)); g.dataset.dirty = "0"; document.activeElement?.blur?.(); draw(); TorikUI.toast("Mob grinder settings saved"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      section.addEventListener("click", async e => {
        const t = e.target.closest(".xf-type"); if (!t) return;
        e.preventDefault();
        try { f.dataset.dirty = g.dataset.dirty = "0"; await call("type", "POST", { type: t.dataset.type }); TorikUI.toast(`XP farm type: ${TYPE_NAMES[t.dataset.type]}`); }
        catch (err) { TorikUI.toast(err.message); }
      });
      const getBot = () => data?.bots.find(b => String(b.id) === pick.value);
      f.addEventListener("input", () => { f.dataset.dirty = "1"; showFields(f); });
      pick.addEventListener("change", () => { f.dataset.dirty = "0"; draw(); });
      const call = async (path, method = "POST", body = {}) => { data = await TorikUI.api(`/api/xpfarm/${getBot().id}/${path}`, { method, body: JSON.stringify(body) }); draw(); };
      f.onsubmit = async e => {
        e.preventDefault();
        try { await call("config", "PUT", read(f)); f.dataset.dirty = "0"; document.activeElement?.blur?.(); draw(); TorikUI.toast("XP farm settings saved"); }
        catch (err) { TorikUI.toast(err.message); }
      };
      const TOASTS = { start: "XP farm started", stop: "XP farm stopped", press: "Pressing the button", "spot-here": "Stand spot saved", "button-here": "Button saved", "press-spot-here": "Press spot saved", trash: "Trashing the drops", sword: "Upgrading the sword" };
      section.addEventListener("click", async e => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        e.preventDefault();
        try {
          const grinding = getBot()?.config?.type === "grinder", form = grinding ? g : f;
          if (form.dataset.dirty === "1" && b.dataset.act === "start") { await call("config", "PUT", grinding ? readGrinder(g) : read(f)); form.dataset.dirty = "0"; }
          if (b.dataset.act.endsWith("-here")) form.dataset.dirty = "0";
          await call(b.dataset.act, "POST", { type: b.closest("form")?.dataset.type }); TorikUI.toast(TOASTS[b.dataset.act] || "Done");
        } catch (err) { TorikUI.toast(err.message); }
      });
      async function reload() { try { data = await TorikUI.api("/api/xpfarm"); draw(); } catch {} }
      function draw() {
        if (!data) return;
        const { esc } = TorikUI;
        const w = section.querySelector(".xf-warn");
        w.hidden = !!data.plugins.combat; w.textContent = "Turn on the Combat plugin (version 1.6.0 or newer): Kill Aura does the killing.";
        const keep = pick.value;
        pick.innerHTML = data.bots.map(b => `<option value="${b.id}">${esc(b.name)}${b.running ? " · farming" : ""}</option>`).join("");
        pick.value = keep && data.bots.some(b => String(b.id) === keep) ? keep : String((data.bots.find(b => b.running) || data.bots.find(b => !b.storageBot) || data.bots[0])?.id ?? "");
        const b = getBot(); if (!b) return;
        section.querySelector(".xf-name").textContent = b.name;
        section.querySelector(".xf-conn").textContent = `· ${b.status}${b.storageBot ? " · storage bot" : ""}${b.xp ? ` · level ${b.xp.level}` : ""}`;
        section.querySelector(".xf-live").textContent = statusLine(b) + (!b.running && b.missing ? ` · ${b.missing}` : "");
        for (const el of section.querySelectorAll(".xf-pos")) el.textContent = b.position ? `The bot is at ${xyz(b.position)}` : "The bot isn't in game";
        section.querySelector(".xf-actions").innerHTML = actions(b, "data-act");
        const type = b.config?.type || "infestation";
        for (const el of section.querySelectorAll(".xf-type")) { const on = el.dataset.type === type; el.classList.toggle("secondary", !on); el.style.outline = on ? "2px solid #9fdcb0" : ""; }
        section.querySelector(".xf-typenote").textContent = `This bot farms with the ${TYPE_NAMES[type]}${b.running ? " (switching type switches the running farm at once)" : ""}.`;
        f.hidden = type !== "infestation"; g.hidden = type !== "grinder";
        fill(f, b.configs?.infestation || b.config);
        if (b.configs?.grinder) fillGrinder(g, b.configs.grinder);
      }
      section._reload = reload;
    },
    onShow(section) {
      section._reload();
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); section._reload(); }, 2000);
    }
  });

  // The XP farm menu on a farming bot's own page (the "xpfarm" role).
  let botTimer = null;
  TorikUI.registerPage({
    id: "xpfarm-bot", plugin: "xpfarm", title: "XP farm", scope: "role", role: "xpfarm", roleLabel: "XP farm",
    mount(section) {
      section.innerHTML = `<div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>XP farm</h2></div></div><div id="xfb-body"></div>
        <p class="muted">Farm type, stand spot and settings: <a href="/xpfarm" style="color:#9fdcb0">XP farm page</a>.</p>`;
      section.addEventListener("click", async e => {
        const btn = e.target.closest("[data-bact]"); if (!btn) return;
        try { const r = await TorikUI.api(`/api/xpfarm/${section.dataset.bot}/${btn.dataset.bact}`, { method: "POST", body: "{}" }); render(section, r.bots.find(b => String(b.id) === section.dataset.bot)); TorikUI.toast("Done"); }
        catch (err) { TorikUI.toast(err.message); }
      });
    },
    onShow(section, { bot }) {
      section.dataset.bot = bot.id;
      const refresh = () => TorikUI.api("/api/xpfarm").then(r => render(section, r.bots.find(b => b.id === bot.id))).catch(() => {});
      refresh(); clearInterval(botTimer);
      botTimer = setInterval(() => { if (section.hidden) return clearInterval(botTimer); refresh(); }, 3000);
    }
  });
  function render(section, b) {
    const body = section.querySelector("#xfb-body");
    if (!b) { body.innerHTML = '<p class="muted">Unknown bot.</p>'; return; }
    body.innerHTML = `<div class="bot-card"><div class="bot-main"><div class="bot-title"><b>${b.running ? "XP farming" : "Not XP farming"}</b></div>
      <p class="muted">${TorikUI.esc(statusLine(b))}</p></div><div class="bot-actions">${actions(b, "data-bact")}</div></div>`;
  }
})();
