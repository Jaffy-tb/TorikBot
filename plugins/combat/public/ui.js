// The Combat & safety page: pick a bot, see how it is doing, change its options.
(function () {
  const NUMBER = (key, label, min, max, step = 1) => ({ key, label, type: "number", min, max, step });
  const TEXT = (key, label, more = {}) => ({ key, label, type: "text", ...more });
  const CHECK = (key, label, help) => ({ key, label, help, type: "check" });
  const PICK = (key, label, options) => ({ key, label, options, type: "pick" });
  const NOTE = html => ({ html, type: "note" });

  const GROUPS = [
    { title: "Hide when traced (tracking protection)", intro: "Some servers say in chat when someone is tracking down your bot. Enter that text and the bot watches for it: it leaves its job, waits at spawn and doesn't use /home until the wait is over. This also works at home.", rows: [
      NOTE('<span data-line="trace"></span>'),
      CHECK("traceHide", "Hide when someone traces this bot"),
      TEXT("traceHideText", "Chat text to watch for (part of the message is enough; empty = never hides)", { help: "Enter it for one bot and the others use it too, unless they have their own.", placeholder: "is following you" }),
      TEXT("traceHideCommand", "Command to hide", { placeholder: "/spawn" }), NUMBER("traceHideMinutes", "Stay hidden (minutes, starts again after every new trace)", 1, 60),
      TEXT("traceReturnCommand", "Way back when it was near home (empty = stay)", { placeholder: "/home" }), TEXT("traceAwayCommand", "Way back when it was somewhere else (empty = stay)", { placeholder: "/rtp" })] },
    { title: "Run away when hurt at home", intro: "Near home a bot doesn't fight mobs that spawn in the base. It leaves, heals, and comes back when it's safe.", rows: [
      CHECK("fleeLow", "Run away when it gets hurt near home"),
      NUMBER("fleeHealth", "Leave below this health (20 = full, 10 = half)", 1, 19), NUMBER("fleeReturnHealth", "Come back at this health", 2, 20),
      TEXT("fleeCommand", "Command to get away", { placeholder: "/rtp" }), NUMBER("fleeMobDistance", "Distance to watch for the mobs below (blocks)", 3, 32),
      TEXT("fleeMobs", "Leave early for these mobs (names or ids, comma-separated)", { wide: true, list: true, help: "It leaves when one comes toward it, gets within 6 blocks, or is near while the bot is hurt. For a Warden it always leaves." }),
      CHECK("fleeWatch", "Stay away while one of them is still there", "Bots near home tell each other where they see one.")] },
    { title: "Save itself", intro: "Whatever job it has, or none. Its job waits until it's safe again.", rows: [
      CHECK("rescue", "Get out of danger", "Swims up before it runs out of air, gets its head out of a block, leaves fire and lava, and puts itself out with a water bucket it carries. When it withers, an enderman hits it, a mob is far too strong or it is below half its health on a trip, it leaves with the run-away command and heals first. It may dig its way out, except near home."),
      CHECK("rescueFight", "Defend itself when a mob attacks", "With a weapon it hits back, also when Kill Aura is off. Without one, or badly hurt, it runs. It doesn't do this near home.")] },
    { title: "After a death", intro: "The bot goes home and gets equipped again before its job goes on.", rows: [
      CHECK("recoverItems", "Pick up its dropped items when it died near home"), CHECK("useKits", "Use a finished kit when a tool is still missing"),
      CHECK("regear", "Take tools and armor from storage", "XP farm bots take the sword with the highest Sharpness, and XP Boost is added to it."), CHECK("storageArmor", "Fill empty armor slots from storage, also without a death"),
      NOTE('<span data-line="kits"></span>')] },
    { title: "Safe at home", intro: "Fighting and flying rest while the bot is near home. NoFall doesn't.", rows: [
      CHECK("homeSafe", "Pause Player escape, Kill Aura, Defend and Flight near home", "NoFall stays on, but it never pours water there."), CHECK("homeAll", "Pause Auto Totem and Auto Armor there too"),
      NOTE("Auto eat rests there too for bots that gather, until one gets really hungry or hurt. That switch is on the <a href=\"/autoeat\">Auto eat</a> page."),
      NUMBER("homeRadius", "Near home means within (blocks)", 8, 5000), TEXT("homeSpot", "Home (x y z, empty = found automatically)", { spot: true, placeholder: "x y z" }),
      NOTE('<span data-line="home"></span><div class="cs-buttons"><button class="action" type="button" data-do="home-here">Home is where the bot is now</button></div>')] },
    { title: "Player escape", rows: [
      CHECK("escapePlayers", "Leave when a player who isn't trusted comes close"),
      TEXT("escapeCommand", "Command to get away", { placeholder: "/rtp" }), NUMBER("escapeRadius", "Distance (blocks)", 4, 256), NUMBER("escapeCooldown", "Wait before the next escape (seconds)", 3, 600)] },
    { title: "Kill Aura", intro: "Villagers, golems, allays, and tamed or saddled animals are never hit.", rows: [
      CHECK("killAura", "Hit mobs that come within reach"),
      NUMBER("auraRange", "Reach (blocks)", 1, 6, .5), NUMBER("auraWallsRange", "Reach through walls (blocks)", 0, 6, .5),
      CHECK("auraHostile", "Hostile mobs"), CHECK("auraNeutral", "Neutral mobs", "Endermen, piglins, wolves, bees, spiders. They fight back, often in groups. A bot that gathers or builds never hits endermen."), CHECK("auraAnimals", "Animals"), CHECK("auraPlayers", "Players who aren't trusted"),
      CHECK("auraHitBack", "Hit back when a neutral mob attacks the bot", "Also when neutral mobs are switched off above."),
      CHECK("auraIgnoreNamed", "Leave mobs with a name tag alone", "A level or health the server writes over a hostile mob, like \"Lv 6 Zombie\", doesn't count as a name."), CHECK("auraIgnoreBabies", "Leave baby animals alone"),
      CHECK("auraDefend", "Defend first: walk up to hostile mobs that come close"), NUMBER("defendRadius", "Defend distance (blocks)", 3, 24),
      CHECK("auraAutoSwitch", "Take the best weapon it carries"),
      TEXT("auraIgnore", "Never hit these mobs (ids, comma-separated)", { wide: true, list: true, placeholder: "zombie_villager, cow" }), TEXT("auraNeverNames", "Never hit mobs with these names (comma-separated)", { wide: true, list: true })] },
    { title: "Auto Armor", rows: [
      CHECK("autoArmor", "Always wear the best armor it carries"),
      NOTE('<div class="cs-buttons"><button class="action" type="button" data-do="armor">Check armor</button><button class="action" type="button" data-do="gear-up">Gear up now</button></div><pre class="cs-report" hidden></pre>')] },
    { title: "Auto Totem", rows: [
      CHECK("autoTotem", "Keep a totem of undying in the off hand"),
      PICK("totemMode", "When", [["strict", "Always"], ["smart", "Only at low health"]]), NUMBER("totemHealth", "Low health is (20 = full)", 1, 20)] },
    { title: "Auto Eat", rows: [NOTE('Eating has its own page: <a href="/autoeat">Auto eat</a>.')] },
    { title: "NoFall", rows: [
      CHECK("noFall", "No damage from falls", "Careful: this is a cheat that anticheat plugins look for. A server that has one can kick or ban your bot for it. If you aren't sure your server allows it, leave it off."),
      PICK("noFallMode", "How", [["packet", "Packet"], ["bucket", "Water bucket"], ["both", "Packet, with the bucket as a backup"]]), NUMBER("noFallMinDistance", "Use the water bucket for falls of at least (blocks)", 2, 20, .5)] },
    { title: "Flight", rows: [
      CHECK("flight", "Fly", "Turn NoFall on too. Doesn't work while the bot is gathering."),
      NUMBER("flightSpeed", "Speed (blocks per second)", 1, 40), CHECK("flightAntiKick", "Sink a little now and then, so the server doesn't kick it for flying"),
      NOTE('<div class="cs-fly" hidden><input data-fly="spot" placeholder="x y z" aria-label="Fly to x y z"><div class="cs-buttons"><button class="action" type="button" data-do="fly-to">Fly to</button><button class="action" type="button" data-do="fly-up">Up 5</button><button class="action" type="button" data-do="fly-down">Down 5</button><button class="action" type="button" data-do="fly-stop">Stop here</button></div></div>')] }
  ];
  const FIELDS = GROUPS.flatMap(g => g.rows).filter(r => r.key);
  const STYLE = `.cs-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:12px 16px}.cs-form fieldset{display:contents}.cs-form h3{grid-column:1/-1;margin:18px 0 0}
    .cs-form p{grid-column:1/-1;margin:0}.cs-form label{display:flex;flex-direction:column;gap:5px;min-width:0}.cs-form label.cs-check{flex-direction:row;align-items:flex-start;gap:9px;padding:5px 0}.cs-form .cs-check input{width:20px;height:20px;flex:none;margin:0}
    .cs-form .cs-wide{grid-column:1/-1}.cs-form input:not([type=checkbox]),.cs-form select{width:100%;min-height:40px;box-sizing:border-box}.cs-form small{display:block;opacity:.75}
    .cs-buttons{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.cs-buttons button{min-height:40px}.cs-report{white-space:pre-wrap;overflow-wrap:anywhere;margin:10px 0 0;font-size:.85em}
    .cs-save{grid-column:1/-1;position:sticky;bottom:0;padding:10px 0;background:var(--surface,#141c17)}.cs-pick{display:block;max-width:420px;margin-bottom:12px}.cs-pick select{width:100%;min-height:40px}`;

  const esc = s => TorikUI.esc(String(s ?? ""));
  const spot = p => p ? `${p.x} ${p.y} ${p.z}` : "";
  function row(r) {
    const help = r.help ? `<small>${esc(r.help)}</small>` : "";
    if (r.type === "note") return `<div class="cs-wide muted">${r.html}</div>`;
    if (r.type === "check") return `<label class="cs-check"><input type="checkbox" name="${r.key}"><span>${esc(r.label)}${help}</span></label>`;
    if (r.type === "pick") return `<label>${esc(r.label)}<select name="${r.key}">${r.options.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join("")}</select></label>`;
    const limits = r.type === "number" ? ` min="${r.min}" max="${r.max}" step="${r.step}" inputmode="decimal"` : ` maxlength="${r.list ? 1000 : 100}" autocomplete="off"`;
    return `<label${r.wide ? ' class="cs-wide"' : ""}>${esc(r.label)}<input type="${r.type}" name="${r.key}"${limits} placeholder="${esc(r.placeholder || "")}">${help}</label>`;
  }
  const show = (r, input, v) => { if (r.type === "check") input.checked = !!v; else input.value = r.spot ? spot(v) : r.list ? (v || []).join(", ") : v ?? ""; };
  const take = (r, input) => r.type === "check" ? input.checked : r.type === "number" ? (input.value === "" ? null : Number(input.value)) : input.value.trim();

  // ---- the line under the bot's name ----
  const OWNERS = { rescue: "Defending itself", flee: "Running away", mobfarm: "Mob farm", bodyguard: "Bodyguard", xpfarm: "XP farm", anvil: "Auto anvil", kits: "Kits", brewing: "Auto brewing" };
  function status(b) {
    if (!b.live) return b.status === "offline" ? "Offline" : "Starting…";
    const c = b.config, l = b.live, bits = [], hp = n => Math.round((n ?? 0) * 10) / 10;
    if (b.regear?.active || b.regear?.pending) bits.push(`GETTING ITS GEAR: ${b.regear.status || "waiting"}`);
    if (b.flee?.active) bits.push(`RUNNING AWAY (${b.flee.why}): ${{ leaving: "getting out", healing: "healing", returning: "going home" }[b.flee.phase] || b.flee.phase}`);
    if (b.hide?.hiding) bits.push(b.hide.phase === "hiding" ? `HIDING FROM A TRACE: ${Math.max(1, Math.ceil(b.hide.left / 60000))} min left` : "Traced: hide over, going back");
    const on = [["killAura", "Kill Aura"], ["escapePlayers", "Player escape"], ["autoArmor", "Auto Armor"], ["autoTotem", "Auto Totem"], ["noFall", "NoFall"], ["flight", "Flight"]].filter(([k]) => c[k]).map(([, t]) => t);
    let first = on.length ? `On: ${on.join(", ")}` : "Everything off";
    if (b.home?.near && on.length) first += c.homeAll ? " (near home: all but NoFall paused)" : " (near home: escape, aura, defend, flight paused)";
    bits.push(first);
    if (l.rescuing) bits.push("SAVING ITSELF"); else if (l.rescues) bits.push(`saved itself ${l.rescues}× (last: ${l.lastRescue})`);
    if (b.forced) bits.push(`${b.forced.by.map(o => OWNERS[o] || o).join(" and ")} ${b.forced.killAura === true ? `keeps Kill Aura on${b.forced.auraOnly?.length ? ` for ${b.forced.auraOnly.join(", ")}` : ""}` : b.forced.killAura === false ? "keeps Kill Aura off" : "changes Kill Aura's targets"}`);
    bits.push(`health ${hp(l.health)}/20`, `food ${hp(l.food)}/20`);
    if (l.totems) bits.push(`${l.totems} totem${l.totems === 1 ? "" : "s"}${l.offhand === "totem_of_undying" ? " (one in hand)" : ""}`);
    if (l.fighting) bits.push(l.chasing ? `going after ${l.chasing}` : `fighting ${l.lastTarget || ""}`); else if (l.hits) bits.push(`${l.hits} hits, ${l.kills} kills`);
    if (b.hide?.traces && !b.hide.hiding) bits.push(`traced ${b.hide.traces}×`);
    if (b.flee?.flees && !b.flee.active) bits.push(`ran away ${b.flee.flees}× (last: ${b.flee.last})`);
    if (l.escapes) bits.push(`escaped ${l.escapes}× (last: ${l.lastStranger})`);
    for (const [what, why] of [["armor", l.armorError], ["totem", l.totemError], ["gear", b.regear?.problem], ["running away", b.flee?.problem], ["hiding", b.hide?.spawnError]]) if (why) bits.push(`${what}: ${why}`);
    if (l.falls) bits.push(`${l.falls} fall${l.falls === 1 ? "" : "s"} caught`);
    if (l.totemsUsed) bits.push(`${l.totemsUsed} totem${l.totemsUsed === 1 ? "" : "s"} used`);
    if (l.flying) bits.push(l.flyingTo ? `flying to ${l.flyingTo}` : "hovering");
    bits.push(`at ${l.position}`);
    return bits.join(" · ");
  }
  function homeLine(b) {
    if (!b.home) return "No home known: set one here, in the gathering job or in Drop inventory";
    return `Home ${spot(b.home)} (from ${b.home.from})${b.home.dist == null ? "" : ` · ${b.home.dist} blocks away`}${b.home.near ? " · paused now" : ""}`;
  }
  function kitsLine(d) {
    if (!d.kitsChest) return "No finished kits chest: set the output chest on the Kits page";
    return `Finished kits chest: ${spot(d.kitsChest)} · ${d.kitsSeen ? `${d.kitsSeen.kits} kits when last opened` : "not opened yet"}`;
  }
  function armorText(r) {
    const lines = [`Auto Armor is ${r.autoArmor ? "on" : "OFF (tick it and press Save)"}`];
    if (r.windowOpen) lines.push("A container is open: armor waits until it's closed");
    for (const s of r.plan) lines.push(`${s.slot}: ${s.worn || "nothing"}${s.wornScore == null ? "" : ` (${s.wornScore.toFixed(1)})`}: ${s.why}${s.options.length ? `. Carried: ${s.options.map(o => `${o.name} ${o.score}${o.usable ? "" : " (worn out or cursed)"}`).join(", ")}` : ""}`);
    if (r.weapons.length) lines.push(`Weapons: ${r.weapons.map(w => `${w.customName || w.name}${w.xpBoost ? `, XP Boost ${w.xpBoost}` : ""}${w.enchants.length ? ` (${w.enchants.join(", ")})` : ""}`).join("; ")}`);
    if (r.lastError) lines.push(`Last problem: ${r.lastError}`);
    lines.push(`In the hand: ${r.held || "nothing"}`, `Inventory: ${r.items.join(", ") || "empty"}`);
    return lines.join("\n");
  }

  // What a bot gets because it gathers, and which of it was chosen otherwise.
  const NAMES = { noFall: "NoFall", killAura: "Kill Aura", auraNeutral: "Neutral mobs", auraAnimals: "Animals", auraHitBack: "Hit back", autoArmor: "Auto Armor", autoTotem: "Auto Totem", homeAll: "Pause Auto Totem and Auto Armor near home" };
  function gatherLine(b) {
    if (!b.gathers) return "";
    const own = b.otherwise.length ? ` You chose something else for: ${b.otherwise.map(k => NAMES[k] || k).join(", ")}.` : "";
    return `This bot gathers or builds, so NoFall, Kill Aura, Auto Armor and Auto Totem start switched on for it. It fights hostile mobs and what attacks it. Near home all of that rests, except NoFall. A server with an anticheat can kick or ban a bot for NoFall or Kill Aura: switch them off here if yours has one.${own}`;
  }
  function traceLine(b) {
    if (!b.config.traceHide) return "Switched off for this bot.";
    return b.config.traceHideText ? "Ready." : "NOT WORKING YET: fill in the chat text below. It's the message your server shows when someone tracks a player, and it's different on every server.";
  }

  let timer = null;
  TorikUI.registerPage({
    id: "combat", plugin: "combat", title: "Combat & safety", label: "Combat & safety", scope: "global",
    description: "Kill Aura, player escape, totems, armor, falls and flight, hiding from traces, running away and getting gear back.",
    mount(section) {
      section.innerHTML = `<style>${STYLE}</style><div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Combat &amp; safety</h2></div></div>
        <p class="muted">What each bot does about mobs, players and danger. Fighting, NoFall and Auto Armor start switched off, except for bots that gather or build; saving itself, hiding, running away and getting gear back start switched on. Changes apply when you press Save.</p>
        <label class="bot-form cs-pick">Bot <select data-pick></select></label>
        <div class="bot-card"><div class="bot-main"><div class="bot-title"><b data-line="name"></b> <span class="muted" data-line="kind"></span></div><p class="muted" data-line="status"></p>
          <div data-gather hidden><p class="muted" data-line="gather"></p><div class="cs-buttons" data-reset><button class="action" type="button" data-do="gathering-options">Use the settings for gathering bots</button></div></div></div></div>
        <form class="bot-form cs-form" novalidate>${GROUPS.map(g => `<fieldset><h3>${esc(g.title)}</h3>${g.intro ? `<p class="muted">${esc(g.intro)}</p>` : ""}${g.rows.map(row).join("")}</fieldset>`).join("")}
        <div class="cs-save"><button class="button" type="submit">Save</button></div></form>`;
      const pick = section.querySelector("[data-pick]"), form = section.querySelector("form"), line = k => section.querySelector(`[data-line="${k}"]`), report = section.querySelector(".cs-report");
      let data = null, shown = null, changed = new Set(), choices = "";
      const bot = () => data?.bots.find(b => String(b.id) === pick.value);
      const input = key => form.elements[key];

      function drawPicker() {
        if (document.activeElement === pick) return;   // it may be open: leave it alone
        const html = data.bots.map(b => `<option value="${b.id}">${esc(b.name)}${b.config.killAura ? " ⚔" : ""}</option>`).join("");
        if (html === choices) return;
        const was = pick.value; choices = html; pick.innerHTML = html;
        if (data.bots.some(b => String(b.id) === was)) pick.value = was;
      }
      function draw() {
        if (!data) return;
        drawPicker();
        const b = bot(); if (!b) return;
        if (shown !== b.id) { shown = b.id; changed.clear(); report.hidden = true; }
        const set = (k, t) => { const el = line(k); if (el.textContent !== t) el.textContent = t; };
        set("name", b.name); set("kind", `· ${b.status}${b.storageBot ? " · storage bot" : ""}${b.gathering ? " · gathering" : ""}`);
        set("status", status(b)); set("home", homeLine(b)); set("kits", kitsLine(data)); set("trace", traceLine(b)); set("gather", gatherLine(b));
        section.querySelector("[data-gather]").hidden = !b.gathers; section.querySelector("[data-reset]").hidden = !b.otherwise.length;
        section.querySelector(".cs-fly").hidden = !b.config.flight;
        // Only what the person isn't changing follows the saved values.
        for (const r of FIELDS) { const el = input(r.key); if (!changed.has(r.key) && el !== document.activeElement) show(r, el, b.config[r.key]); }
      }
      const load = async () => { try { data = await TorikUI.api("/api/combat"); draw(); } catch {} };
      const send = (path, method, body) => TorikUI.api(`/api/combat/${bot().id}/${path}`, { method, body: body && JSON.stringify(body) });
      form.addEventListener("input", e => { if (e.target.name) changed.add(e.target.name); });
      let before = null;
      pick.addEventListener("focus", () => { before = pick.value; });
      pick.addEventListener("change", () => {
        if (changed.size && !confirm("Leave this bot without saving your changes?")) { pick.value = before ?? String(shown); return; }
        before = pick.value; pick.blur(); draw();
      });
      form.addEventListener("submit", async e => {
        e.preventDefault();
        try {
          data = await send("config", "PUT", Object.fromEntries(FIELDS.filter(r => changed.has(r.key)).map(r => [r.key, take(r, input(r.key))])));
          changed.clear(); document.activeElement?.blur?.(); draw(); TorikUI.toast("Combat settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      });
      const flyBox = section.querySelector('[data-fly="spot"]');
      const fly = body => send("fly", "POST", body);
      const ACTIONS = {
        "home-here": async () => { data = await send("home-here", "POST", {}); changed.delete("homeSpot"); TorikUI.toast("Home saved"); },
        "gathering-options": async () => { data = await send("gathering-options", "POST", {}); changed.clear(); TorikUI.toast("This bot has the settings for gathering bots now"); },
        "gear-up": async () => { data = await send("gear-up", "POST", {}); TorikUI.toast("Going home for a finished kit; its job goes on afterwards"); },
        armor: async () => { report.textContent = armorText(await TorikUI.api(`/api/combat/${bot().id}/armor`)); report.hidden = false; },
        "fly-to": async () => { const [x, y, z] = flyBox.value.trim().split(/[\s,]+/); data = await fly({ action: "to", x, y, z }); },
        "fly-up": async () => { data = await fly({ action: "up", blocks: 5 }); }, "fly-down": async () => { data = await fly({ action: "down", blocks: 5 }); }, "fly-stop": async () => { data = await fly({ action: "stop" }); }
      };
      flyBox.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); section.querySelector('[data-do="fly-to"]').click(); } });
      section.addEventListener("click", async e => {
        const b = e.target.closest("[data-do]"); if (!b || !bot()) return;
        b.disabled = true;
        try { await ACTIONS[b.dataset.do](); draw(); } catch (err) { TorikUI.toast(err.message); } finally { b.disabled = false; }
      });
      section._load = load;
    },
    onShow(section) {
      section._load();
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); if (!document.hidden) section._load(); }, 2000);
    }
  });
})();
