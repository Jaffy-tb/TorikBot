// Settings → General and Settings → VPN (core pages). Registered like plugin pages, in
// the "config" section (sidebar "Settings"). General: server address and log in / log
// out times. VPN: bots per VPN and VPNs made from Windscribe locations.
(function () {
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  let data = null, locs = null, schedDirty = false;
  const $s = (sec, q) => sec.querySelector(q);
  const ui = () => window.TorikUI;
  const fmtTime = t => t ? new Date(t).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "";
  const ago = iso => { const s = Math.round((Date.now() - Date.parse(iso)) / 1000); return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : new Date(iso).toLocaleString(); };

  function html(kind) {
    return kind === "general" ? `
<div class="section-head"><div><p class="eyebrow">SETTINGS</p><h2>General</h2></div></div>
<div class="set-block" id="sv-speed">
  <h3>Bot speed</h3>
  <p class="muted">One setting for every bot and every job (clicks, digging, walking, waits).</p>
  <div class="speed-choice">
    <label class="speed-opt"><input type="radio" name="sv-speed" value="vanilla"><span><b>Vanilla</b><small>Normal-player timings: human click pace with a little variation, the normal pause between blocks broken, smooth head turns and a glance at chests. Safest against anticheat.</small></span></label>
    <label class="speed-opt"><input type="radio" name="sv-speed" value="fast"><span><b>Fast (adjusts itself)</b><small>As fast as the server accepts. Each bot speeds up while everything goes through and slows itself down on ghost blocks, ignored clicks, rubber-banding or an anticheat kick, then works back up. No teleporting or speed hacks: it never walks faster than a sprinting player.</small></span></label>
  </div>
  <div id="sv-speed-bots" class="speed-bots"></div>
  <div style="margin-top:8px"><button class="action" type="button" data-speed-reset>Forget learned pace</button></div>
</div>
<div class="set-block" id="sv-fly"></div>
<div class="set-block" id="sv-cores"></div>
<div class="set-block">
  <h3>Minecraft server</h3>
  <p class="muted">The server every bot connects to. A change applies to each bot the next time it connects (switch it off and on to reconnect now).</p>
  <form class="bot-form" id="sv-server">
    <label>Server address<input name="host" placeholder="play.example.org" maxlength="253"></label>
    <label>Port<input name="port" type="number" min="1" max="65535" placeholder="25565"></label>
    <div><button class="button">Save server</button></div>
  </form>
  <p class="muted" id="sv-server-note"></p>
</div>
<div class="set-block">
  <h3>Bot owner</h3>
  <p class="muted">The player the <b>come</b> command walks to. Empty = the nearest visible player.</p>
  <form class="bot-form" id="sv-owner">
    <label>Minecraft name<input name="owner" maxlength="32" autocomplete="off" spellcheck="false"></label>
    <div><button class="button">Save owner</button></div>
  </form>
</div>
<div class="set-block">
  <h3>Dashboard password</h3>
  <p class="muted" id="sv-pass-note"></p>
  <form class="bot-form" id="sv-pass" hidden>
    <label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
    <label>New password<input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="200" required></label>
    <label>New password again<input name="again" type="password" autocomplete="new-password" required></label>
    <div><button class="button">Change password</button></div>
  </form>
</div>
<div class="set-block" id="sv-env" hidden>
  <h3>Leftover lines in .env</h3>
  <p class="muted">TorikBot has saved these itself and no longer needs them in <code>.env</code>. You can delete these lines: <b id="sv-env-names"></b></p>
</div>
<div class="set-block">
  <h3>Log in / log out times</h3>
  <p class="muted">At each time the chosen bots' <b>Log in</b> switch is turned on or off, as if you pressed it: they join or leave one at a time, and stay that way after a restart.</p>
  <form id="sv-sched">
    <div class="bot-form">
      <label class="inline"><input name="enabled" type="checkbox"> Use these times</label>
      <label>Time zone<input name="timezone" list="sv-tz" placeholder="Europe/London"></label>
    </div>
    <datalist id="sv-tz"></datalist>
    <div id="sv-rules" class="sv-rules"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button class="action" type="button" data-add-rule="login">+ Log in time</button><button class="action" type="button" data-add-rule="logout">+ Log out time</button><button class="button">Save times</button></div>
  </form>
</div>
`
    : `
<div class="section-head"><div><p class="eyebrow">SETTINGS</p><h2>VPN</h2></div></div>
<div class="set-block">
  <h3>Bots per VPN</h3>
  <p class="muted">For bots set to <b>Any available VPN</b>. Bots are spread over the VPNs; a VPN that already has the preferred number is skipped while another has room.</p>
  <form class="bot-form" id="sv-policy">
    <label>Preferred bots per VPN (0 = no limit)<input name="perVpn" type="number" min="0" max="100"></label>
    <label class="inline"><input name="overflow" type="checkbox"> When every VPN is full, overflow onto the least busy VPN (off = the bot waits for a free place)</label>
    <div><button class="button">Save</button></div>
  </form>
  <div class="vpn-list" id="sv-usage"></div>
</div>
<div class="set-block">
  <h3>VPNs</h3>
  <div id="sv-folder"></div>
  <div class="vpn-list" id="sv-profiles"></div>
</div>
<div class="set-block">
  <h3>Add Windscribe VPNs</h3>
  <p class="muted">Windscribe doesn't offer a sign-in API for this, but one OpenVPN login works on all of its servers. Get it once at
    <a href="https://windscribe.com/getconfig/openvpn" target="_blank" rel="noopener" style="color:#9fdcb0">windscribe.com → Config Generators → OpenVPN</a>: pick any location, press <b>Get Credentials</b>, and copy the username and password here (they are not your Windscribe sign-in). After that, adding a VPN is just picking a location. No files to download.</p>
  <form class="bot-form" id="sv-creds">
    <label>OpenVPN username<input name="user" autocomplete="off" spellcheck="false"></label>
    <label>OpenVPN password<input name="password" type="password" autocomplete="new-password"></label>
    <div><button class="button">Save login</button> <button class="action" type="button" data-forget-creds hidden>Forget</button></div>
  </form>
  <p class="muted" id="sv-creds-note"></p>
  <form class="bot-form" id="sv-add">
    <label>Location<select name="region"></select></label>
    <label>City<select name="city"></select></label>
    <label>Protocol<select name="protocol"><option value="udp">UDP (faster)</option><option value="tcp">TCP (if UDP is blocked)</option></select></label>
    <label>Name<input name="name" placeholder="automatic, e.g. ws-toronto" maxlength="31"></label>
    <div><button class="button">Add VPN</button></div>
  </form>
  <p class="muted" id="sv-loc-note"></p>
</div>`;
  }

  function ruleRow(r) {
    const bots = data?.bots || [];
    const all = r.bots === "all" || !Array.isArray(r.bots);
    const next = data?.nextRuns?.[r.id];
    return `<div class="sv-rule" data-id="${r.id || ""}">
      <select data-f="action"><option value="login" ${r.action === "login" ? "selected" : ""}>Log in</option><option value="logout" ${r.action === "logout" ? "selected" : ""}>Log out</option></select>
      <input data-f="time" type="time" value="${r.time || ""}" required>
      <span class="sv-days">${DAYS.map((d, i) => `<label><input type="checkbox" data-day="${i}" ${(r.days || []).includes(i) ? "checked" : ""}>${d}</label>`).join("")}</span>
      <select data-f="who"><option value="all" ${all ? "selected" : ""}>All bots</option><option value="some" ${all ? "" : "selected"}>Chosen bots…</option></select>
      <span class="sv-bots" ${all ? "hidden" : ""}>${bots.map(b => `<label><input type="checkbox" data-bot="${b.id}" ${!all && r.bots.includes(b.id) ? "checked" : ""}>${ui().esc(b.name)}</label>`).join("")}</span>
      <small class="muted">${next ? "next: " + fmtTime(next) : ""}</small>
      <button class="action" type="button" data-del-rule>Remove</button></div>`;
  }
  function readRules(sec) {
    return [...sec.querySelectorAll(".sv-rule")].map(row => ({
      id: row.dataset.id || undefined,
      action: row.querySelector("[data-f=action]").value,
      time: row.querySelector("[data-f=time]").value,
      days: [...row.querySelectorAll("[data-day]:checked")].map(i => Number(i.dataset.day)),
      bots: row.querySelector("[data-f=who]").value === "all" ? "all" : [...row.querySelectorAll("[data-bot]:checked")].map(i => Number(i.dataset.bot))
    }));
  }

  function draw(sec) {
    if (!data) return;
    const esc = ui().esc;
    if ($s(sec, "#sv-server")) drawGeneral(sec); else drawVpn(sec);
  }
  function drawGeneral(sec) {
    const sf = $s(sec, "#sv-server");
    if (document.activeElement?.form !== sf) { sf.host.value = data.server.host; sf.port.value = data.server.port; }
    $s(sec, "#sv-server-note").textContent = data.server.host ? `Bots connect to ${data.server.host}:${data.server.port}.` : "No server set yet, so no bot can connect.";
    const of = $s(sec, "#sv-owner");
    if (document.activeElement?.form !== of) of.owner.value = data.owner || "";
    const localOnly = !!window.torikPlugins?.localOnly, firstPass = localOnly && !data.auth;
    $s(sec, "#sv-pass").hidden = !data.auth && !localOnly;
    { const c = $s(sec, "#sv-pass").current; c.required = !firstPass; c.closest("label").hidden = firstPass; $s(sec, "#sv-pass button").textContent = firstPass ? "Set password" : "Change password"; }
    $s(sec, "#sv-pass-note").textContent = localOnly ? (data.auth ? "Changing it signs out every other browser. Only a scrambled copy (a hash) is stored, so it can't be shown again." : "Optional: only this computer can open the dashboard. A password is needed to upload plugins and core updates.") : data.auth ? "Changing it signs out every other browser. Only a scrambled copy (a hash) is stored, so it can't be shown again. Forgot it? Put DASHBOARD_PASSWORD=a-new-one in .env and run docker compose up -d in the TorikBot folder (a plain restart does not re-read .env)." : "No password yet. Put DASHBOARD_PASSWORD=something-long in .env and run docker compose up -d in the TorikBot folder; TorikBot saves it, and you can then delete that line.";
    $s(sec, "#sv-env").hidden = !data.envLeftovers?.length;
    $s(sec, "#sv-env-names").textContent = (data.envLeftovers || []).join(", ");
    const sc = $s(sec, "#sv-sched");
    if (!schedDirty) {
      sc.enabled.checked = data.schedule.enabled; sc.timezone.value = data.schedule.timezone;
      $s(sec, "#sv-rules").innerHTML = data.schedule.rules.length ? data.schedule.rules.map(ruleRow).join("") : '<p class="muted sv-empty">No times yet. Add a log in or log out time.</p>';
    }
  }
  function drawVpn(sec) {
    const esc = ui().esc;
    const pf = $s(sec, "#sv-policy");
    if (document.activeElement?.form !== pf) { pf.perVpn.value = data.policy.perVpn; pf.overflow.checked = data.policy.overflow; }
    $s(sec, "#sv-usage").innerHTML = data.vpns.length ? data.vpns.map(n => { const u = data.usage[n] || []; const lim = data.policy.perVpn; const over = lim && u.length > lim;
      return `<div class="vpn-card"><b>${esc(n)}</b><span class="${over ? "warn" : "muted"}">${u.length}${lim ? ` of ${lim}` : ""} bot(s)${over ? " (overflow)" : ""}</span><small class="muted">${esc(u.join(", ") || "none connected")}</small></div>`; }).join("")
      : '<p class="muted">No VPNs running yet.</p>';
    // Folder / apply
    const f = data.folder;
    let folder;
    if (!f.mounted) folder = `<p class="warn">TorikBot can't reach the <code>vpn/</code> folder on your server yet, so it can only show VPNs here. Add <code>- ./vpn:/app/vpn</code> under <code>volumes:</code> in docker-compose.yml and run <code>docker compose up -d</code> once (see the release notes).</p>`;
    else {
      const last = f.lastApply ? `Last applied ${ago(f.lastApply.at)}: ${f.lastApply.ok ? "OK" : "FAILED"}${f.lastApply.message ? " · " + esc(f.lastApply.message) : ""}` : "Not applied from here yet.";
      const how = f.autoApply ? `Automatic: your server starts and stops VPN containers by itself (set up ${ago(f.autoApply.at)}).` : `To start or stop VPN containers, run this once on the server after changes:<br><code>cd /opt/torikbot && ./vpn/apply.sh</code><br>Or run <code>sudo ./vpn/install-auto-apply.sh</code> once so the button below does it for you.`;
      folder = `<p class="muted">${how}</p><p class="${f.lastApply && !f.lastApply.ok ? "warn" : "muted"}">${f.pendingSince ? "<b>Waiting for the server to apply…</b> " : ""}${last}</p>
        <button class="button" type="button" data-apply ${data.auth ? "" : "disabled"}>${f.autoApply ? "Apply now (start/stop VPN containers)" : "Mark changes to apply"}</button>`;
    }
    $s(sec, "#sv-folder").innerHTML = folder + (data.auth ? "" : '<p class="warn">Set DASHBOARD_PASSWORD in .env to add or remove VPNs from here.</p>');
    $s(sec, "#sv-profiles").innerHTML = data.profiles.length ? data.profiles.map(p => {
      const where = p.region ? `Windscribe ${esc(p.city ? p.city + ", " : "")}${esc(p.region)} · ${esc((p.protocol || "").toUpperCase())}` : esc(p.kind);
      const st = p.removed ? '<span class="warn">removed, still running until applied</span>' : p.active ? '<span class="ok">running</span>' : '<span class="warn">new, not started yet (apply)</span>';
      const u = data.usage[p.name] || [];
      return `<div class="vpn-card"><b>${esc(p.name)}</b><span class="muted">${where}</span>${st}<small class="muted">${u.length} bot(s) connected</small>${p.managed ? `<button class="action" type="button" data-remove="${esc(p.name)}" style="justify-self:start">Remove</button>` : p.removed ? "" : '<small class="muted">set up by hand</small>'}</div>`;
    }).join("") : '<p class="muted">No VPN folders yet.</p>';
    // Windscribe
    const cf = $s(sec, "#sv-creds");
    $s(sec, "[data-forget-creds]").hidden = !data.windscribe.hasCredentials;
    cf.password.placeholder = data.windscribe.hasCredentials ? "saved (type to replace)" : "";
    cf.user.placeholder = data.windscribe.hasCredentials ? "saved (type to replace)" : "";
    $s(sec, "#sv-creds-note").textContent = data.windscribe.hasCredentials ? "Login saved on the server. It is never shown again here." : "No login saved yet.";
    const add = $s(sec, "#sv-add");
    for (const el of add.elements) el.disabled = !data.windscribe.hasCredentials || !f.mounted || !data.auth;
  }

  function drawLocations(sec) {
    const add = $s(sec, "#sv-add");
    if (!locs) return;
    const keep = add.region.value;
    add.region.innerHTML = locs.regions.map(r => `<option>${ui().esc(r.region)}</option>`).join("");
    if (keep) add.region.value = keep;
    drawCities(sec);
    $s(sec, "#sv-loc-note").textContent = `${locs.regions.length} locations, from the ${locs.source}. Tip: VPNs in different cities get different IPs; two in the same city may share one.`;
  }
  function drawCities(sec) {
    const add = $s(sec, "#sv-add");
    const r = locs?.regions.find(x => x.region === add.region.value);
    add.city.innerHTML = `<option value="">Any city</option>` + (r?.cities || []).map(c => `<option>${ui().esc(c.city)}</option>`).join("");
  }

  async function load(sec) {
    data = await ui().api("/api/settings/vpn");
    draw(sec);
  }
  async function send(sec, url, method, body, msg) {
    try { data = await ui().api(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }); draw(sec); if (msg) ui().toast(typeof msg === "function" ? msg(data) : msg); return true; }
    catch (e) { ui().toast(e.message); return false; }
  }

  function mount(sec, kind) {
    sec.innerHTML = html(kind);
    wireClicks(sec);
    if (kind === "general") return mountGeneral(sec);
    $s(sec, "#sv-policy").onsubmit = e => { e.preventDefault(); const f = e.target; send(sec, "/api/settings/vpn-policy", "PUT", { perVpn: Number(f.perVpn.value || 0), overflow: f.overflow.checked }, "Bots per VPN saved"); document.activeElement?.blur(); };
    $s(sec, "#sv-creds").onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      if (await send(sec, "/api/settings/windscribe", "PUT", { user: f.user.value, password: f.password.value }, d => d.updated ? `Login saved and ${d.updated} VPN(s) updated. Apply to restart them` : "Windscribe login saved")) { f.reset(); draw(sec); }
    };
    const add = $s(sec, "#sv-add");
    add.region.onchange = () => drawCities(sec);
    add.onsubmit = e => { e.preventDefault(); const f = e.target; send(sec, "/api/settings/vpn-profiles", "POST", { region: f.region.value, city: f.city.value, protocol: f.protocol.value, name: f.name.value }, d => `VPN ${d.added.name} added. ${d.folder.autoApply ? "Press Apply now to start it" : "Run vpn/apply.sh on the server to start it"}`).then(ok => { if (ok) f.name.value = ""; }); };
  }
  // Bot speed: the choice, and each bot's current pace in fast mode.
  let speed = null;
  const SIGNAL = { "click-ignored": "ignored click", ghost: "ghost block", "dig-failed": "failed dig", setback: "setback", kick: "anticheat kick" };
  function drawSpeed(sec) {
    if (!speed) return;
    for (const i of sec.querySelectorAll('[name="sv-speed"]')) i.checked = i.value === speed.mode;
    const fast = speed.mode === "fast";
    const rows = (speed.bots || []).map(b => {
      const bad = Object.entries(b.counts || {}).filter(([k]) => SIGNAL[k]).map(([k, n]) => `${n} ${SIGNAL[k]}${n > 1 ? "s" : ""}`).join(", ");
      const last = (b.recent || [])[0];
      return `<tr><td><b>${ui().esc(b.name)}</b>${b.online ? "" : ' <span class="muted">(offline)</span>'}</td>
        <td>${fast ? `<span class="pace${b.careful ? " careful" : ""}">${b.pace}%</span>${b.careful ? ' <span class="muted">careful after a kick</span>' : ""}` : '<span class="muted">vanilla</span>'}</td>
        <td>${fast ? ui().esc(b.walking || "sprint + parkour") : '<span class="muted">sprint</span>'}</td>
        <td class="muted">${bad ? ui().esc(bad) : "none"}${last ? `<br><small>last: ${ui().esc(SIGNAL[last.signal] || last.signal)} ${ago(new Date(last.at).toISOString())}</small>` : ""}</td></tr>`;
    }).join("");
    $s(sec, "#sv-speed-bots").innerHTML = rows ? `<table class="speed-table"><thead><tr><th>Bot</th><th title="How fast it works compared with the written timings (100% = as written)">Pace</th><th>Walking</th><th>Problems seen</th></tr></thead><tbody>${rows}</tbody></table>` : "";
  }
  async function loadSpeed(sec) { try { speed = await ui().api("/api/settings/speed"); drawSpeed(sec); } catch {} }
  function mountSpeed(sec) {
    $s(sec, "#sv-speed").addEventListener("change", async e => {
      if (e.target.name !== "sv-speed") return;
      try { speed = await ui().api("/api/settings/speed", { method: "PUT", body: JSON.stringify({ mode: e.target.value }) }); ui().toast(speed.mode === "fast" ? "Fast speed on. Each bot finds its own limit." : "Vanilla speed on. Bots act like normal players."); }
      catch (err) { ui().toast(err.message); }
      drawSpeed(sec);
    });
    $s(sec, "[data-speed-reset]").onclick = async () => {
      if (!confirm("Forget what each bot learned about the server's limits? Fast mode starts again from its default pace.")) return;
      try { speed = await ui().api("/api/settings/speed/reset", { method: "POST" }); drawSpeed(sec); ui().toast("Learned pace cleared"); } catch (err) { ui().toast(err.message); }
    };
    try { ui().socket?.on?.("speed", d => { speed = d; if (!sec.hidden) drawSpeed(sec); }); } catch {}
  }
  // Windows and Linux: TorikBot's window answers /window/updates itself (packaging/windows/window).
  async function mountUpdates(sec) {
    const call = body => fetch("/window/updates", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}).then(r => r.ok ? r.json() : null);
    let now = await call().catch(() => null); if (!now) return;
    const box = document.createElement("div"); box.className = "set-block";
    box.innerHTML = `<h3>Updates</h3><p id="sv-update-note" role="status"></p>
<label class="inline"><input type="checkbox" id="sv-update-auto"> Install updates automatically</label>
<p class="muted">The bots leave the server for a minute or two and come back after the update. TorikBot looks for one every time it starts, before the bots log in, and from time to time while it runs. Then it waits until you haven't used this window for 5 minutes, half an hour at most.</p>
<div style="margin-top:8px"><button class="action" type="button" id="sv-update-go"></button></div>`;
    sec.append(box);
    const auto = $s(box, "#sv-update-auto"), go = $s(box, "#sv-update-go"), note = $s(box, "#sv-update-note");
    // automatic is null on Linux: installing asks for a password there.
    if (now.automatic === null) { auto.parentElement.remove(); $s(box, ".muted").textContent = "Your system asks for your password to install an update. The bots leave the server for a moment and come back."; }
    const show = s => {
      if (!s) return; now = s; const working = s.step !== "idle";
      auto.checked = s.automatic; go.disabled = working; go.textContent = s.latest ? `Update to ${s.latest}` : "Check for updates";
      note.textContent = s.step === "checking" ? "Checking..." : s.step === "downloading" ? `Downloading ${s.latest}: ${s.percent}%` : s.step === "installing" ? "Installing. TorikBot closes and opens again..."
        : `You have ${s.version}. ${s.error ? `${s.error}.` : s.latest ? `${s.latest} is available.${s.failed ? " The last try did not install it." : ""}` : s.checkedAt ? "This is the newest version." : ""}`;
    };
    auto.onchange = () => call({ automatic: auto.checked }).then(show, () => {});
    go.onclick = () => { go.disabled = true; call({ action: now.latest ? "install" : "check" }).then(show, () => {}); };
    show(now); setInterval(() => { if (!sec.hidden) call().then(show, () => {}); }, 2000);
  }
  function mountGeneral(sec) {
    mountSpeed(sec); window.torikFlight?.mount(sec); window.torikCores?.mount(sec);
    if (window.torikPlugins?.localOnly) mountUpdates(sec);
    try { $s(sec, "#sv-tz").innerHTML = (Intl.supportedValuesOf?.("timeZone") || []).map(z => `<option value="${z}">`).join(""); } catch {}
    $s(sec, "#sv-server").onsubmit = e => { e.preventDefault(); const f = e.target; send(sec, "/api/settings/server", "PUT", { host: f.host.value, port: f.port.value }, "Server saved. Bots use it on their next connection"); document.activeElement?.blur(); };
    $s(sec, "#sv-owner").onsubmit = e => { e.preventDefault(); send(sec, "/api/settings/owner", "PUT", { owner: e.target.owner.value }, "Owner saved"); document.activeElement?.blur(); };
    $s(sec, "#sv-pass").onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      if (f.password.value !== f.again.value) return ui().toast("The passwords don't match");
      try { await ui().api("/api/settings/password", { method: "PUT", body: JSON.stringify({ current: f.current.value, password: f.password.value }) }); ui().toast("Password changed"); setTimeout(() => location.reload(), 800); }
      catch (err) { ui().toast(err.message); }
    };
    const sc = $s(sec, "#sv-sched");
    sc.addEventListener("input", () => { schedDirty = true; });
    sc.addEventListener("change", e => { schedDirty = true; if (e.target.dataset.f === "who") e.target.closest(".sv-rule").querySelector(".sv-bots").hidden = e.target.value === "all"; });
    sc.onsubmit = async e => {
      e.preventDefault();
      schedDirty = false;
      const ok = await send(sec, "/api/settings/schedule", "PUT", { enabled: sc.enabled.checked, timezone: sc.timezone.value, rules: readRules(sec) }, d => d.schedule.enabled ? `Times saved (${d.schedule.rules.length})` : "Times saved, but switched off");
      if (!ok) schedDirty = true;
    };
  }
  function wireClicks(sec) {
    sec.addEventListener("click", async e => {
      const t = e.target;
      if (t.closest("[data-add-rule]")) {
        schedDirty = true; $s(sec, ".sv-empty")?.remove();
        $s(sec, "#sv-rules").insertAdjacentHTML("beforeend", ruleRow({ action: t.dataset.addRule, time: t.dataset.addRule === "login" ? "08:00" : "23:00", days: [0, 1, 2, 3, 4, 5, 6], bots: "all" }));
        return;
      }
      if (t.closest("[data-del-rule]")) { schedDirty = true; t.closest(".sv-rule").remove(); return; }
      if (t.closest("[data-forget-creds]")) { if (confirm("Forget the saved Windscribe login? VPNs already made keep working.")) send(sec, "/api/settings/windscribe", "DELETE", undefined, "Windscribe login forgotten"); return; }
      const rm = t.closest("[data-remove]");
      if (rm) { const n = rm.dataset.remove; const users = (data.bots || []).filter(b => b.vpn === n).map(b => b.name);
        if (confirm(`Remove VPN ${n}?${users.length ? `\n${users.join(", ")} ${users.length > 1 ? "are" : "is"} set to use only this VPN and will stop connecting until you pick another one.` : ""}`)) send(sec, `/api/settings/vpn-profiles/${encodeURIComponent(n)}`, "DELETE", undefined, `VPN ${n} removed. Apply to stop its container`);
        return; }
      if (t.closest("[data-apply]")) return send(sec, "/api/settings/vpn-apply", "POST", {}, d => d.folder.autoApply ? "Sent to the server. VPN containers start in about a minute" : "Marked. Now run ./vpn/apply.sh on the server");
    });
  }
  let timer = null;
  const page = (id, title, description) => ui().registerPage({
    id, title, label: title, scope: "global", section: "config", description,
    mount: sec => mount(sec, id),
    async onShow(sec) {
      schedDirty = false;
      if (id === "general") { loadSpeed(sec); window.torikFlight?.load(sec); window.torikCores?.load(sec); }
      try { await load(sec); } catch (e) { ui().toast(e.message); }
      if (id === "vpn" && !locs) ui().api("/api/settings/windscribe/locations").then(l => { locs = l; drawLocations(sec); }).catch(e => { $s(sec, "#sv-loc-note").textContent = "Could not load Windscribe locations: " + e.message; });
      else if (id === "vpn" && !$s(sec, "#sv-add").region.options.length) drawLocations(sec);
      clearInterval(timer);
      timer = setInterval(() => { if (sec.hidden) { clearInterval(timer); return; } ui().api("/api/settings/vpn").then(d => { data = d; draw(sec); }).catch(() => {}); if (id === "general") { loadSpeed(sec); window.torikFlight?.load(sec); window.torikCores?.load(sec); } }, 5000);
    }
  });
  page("general", "General", "Bot speed (Vanilla or Fast), the Minecraft server your bots connect to, and log in / log out times.");
  if (!window.torikPlugins?.proxies) page("vpn", "VPN", "Bots per VPN, and adding Windscribe VPNs from a location list.");
})();
