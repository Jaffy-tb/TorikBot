// Settings → Proxies: SOCKS5 proxies for the programs without VPN containers (core/src/bot/proxies.js).
(function () {
  if (!window.torikPlugins?.proxies) return;
  let data = null, timer = null;
  const ui = () => window.TorikUI, esc = s => ui().esc(s), $p = (sec, q) => sec.querySelector(q);
  const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : new Date(t).toLocaleString(); };
  const count = n => `${n} ${n === 1 ? "proxy" : "proxies"}`;

  const html = `
<div class="section-head"><div><p class="eyebrow">SETTINGS</p><h2>Proxies</h2></div></div>
<div class="set-block">
  <p class="muted">A SOCKS5 proxy passes a bot's game connection on, so the server sees the proxy's address instead of yours. Pick one for each bot on <a href="/bots">Manage bots</a>. A bot that is set to a proxy never joins from your own address: without a proxy that works it waits. Some servers don't allow proxies, so check the rules of yours.</p>
  <div id="px-list"></div>
  <p class="muted" id="px-work" role="status"></p>
  <div class="px-actions"><button class="action" type="button" data-check-all>Check all</button><button class="action danger" type="button" data-remove-dead>Remove the ones that don't work</button></div>
</div>
<div class="set-block">
  <h3>Add a proxy</h3>
  <form class="bot-form" id="px-add">
    <label>Address<input name="host" placeholder="proxy.example.org" maxlength="253" autocomplete="off" spellcheck="false" required></label>
    <label>Port<input name="port" type="number" min="1" max="65535" placeholder="1080" required></label>
    <label>User name (if it has one)<input name="username" maxlength="255" autocomplete="off" spellcheck="false"></label>
    <label>Password (if it has one)<input name="password" type="password" maxlength="255" autocomplete="new-password"></label>
    <div><button class="button">Add</button></div>
  </form>
  <p class="muted">TorikBot checks a new proxy by asking your Minecraft server for its status through it. Passwords are kept on this computer and never shown again.</p>
</div>
<div class="set-block">
  <h3>Add many</h3>
  <form id="px-many">
    <div class="px-many">
      <label>One on each line<textarea name="text" rows="5" spellcheck="false" placeholder="203.0.113.7:1080&#10;proxy.example.org:1080:user:password&#10;socks5://user:password@proxy.example.org:1080"></textarea></label>
      <label>Or the address of a list<input name="url" type="text" placeholder="https://..." autocomplete="off" spellcheck="false"></label>
      <label>Who runs them?<select name="from"><option value="own">Me, or a provider I trust</option><option value="free">Free and public: anyone could</option></select></label>
    </div>
    <button class="button">Add them</button>
  </form>
  <p class="muted">Proxies from a list that don't reach your server are left out. The list's address isn't saved.</p>
</div>
<div class="set-block">
  <h3>Bots per proxy</h3>
  <p class="muted">For bots set to <b>Any of my proxies</b> or <b>Any free public proxy</b>. They are spread over the proxies that work.</p>
  <form class="bot-form" id="px-policy">
    <label>Preferred bots per proxy (0 = no limit)<input name="perProxy" type="number" min="0" max="100"></label>
    <label class="inline"><input name="overflow" type="checkbox"> When every proxy has that many, put more on the least busy one (off = the bot waits for a free place)</label>
    <div><button class="button">Save</button></div>
  </form>
</div>
<div class="set-block">
  <h3>Free public proxies <span class="plugin-state" id="px-free-state"></span></h3>
  <div class="px-warning">
    <p><b>Read this before you turn them on.</b> Anyone can run a free proxy, and nobody checks who does.</p>
    <ul>
      <li>On a server without Microsoft login, whoever runs the proxy can read and change everything the bot sends and gets. That includes its <code>/login</code> password, and with that they can play as your bot and take what it has.</li>
      <li>On a server with Microsoft login the game connection is encrypted, but they still see which server you play on.</li>
      <li>They are slow, most stop working within hours, and many servers block them.</li>
    </ul>
    <p>TorikBot sends only the game connection through them, never your Microsoft sign-in, and only for bots you set to one. Give such a bot a password you use nowhere else; TorikBot offers to make one.</p>
  </div>
  <div id="px-free"></div>
  <p class="muted">The proxies come from ProxyScrape's public list (<a href="https://github.com/proxyscrape/free-proxy-list" target="_blank" rel="noopener">github.com/proxyscrape/free-proxy-list</a>), which collects them from public sources and promises nothing about them. TorikBot tries some until it has about 10 that reach your server, removes the ones that stop working, and looks for new ones when a bot needs them.</p>
</div>`;

  function row(p) {
    const state = p.state === "ok" ? `<span class="${p.down ? "warn" : "ok"}">${p.down ? "failed just now" : "works"}</span>` : p.state === "dead" ? '<span class="plugin-error">doesn\'t work</span>' : '<span class="muted">not checked yet</span>';
    const why = p.error ? `<br><small class="muted">${esc(p.error)}</small>` : "";
    const used = [...new Set([...p.bots, ...p.pinned.map(n => p.bots.includes(n) ? n : `${n} (not connected)`)])];
    return `<tr><td><b>${esc(p.name)}</b>${p.free ? ' <span class="plugin-state">Free</span>' : ""}${p.login ? '<br><small class="muted">with a login</small>' : ""}</td>
      <td>${state}${why}</td><td>${p.state === "ok" && p.ms ? `${p.ms} ms` : "–"}${p.checkedAt ? `<br><small class="muted">${esc(ago(p.checkedAt))}</small>` : ""}</td>
      <td class="muted">${esc(used.join(", ") || "no bot")}</td>
      <td class="px-buttons"><button class="action" type="button" data-check="${p.id}">Check</button> <button class="action danger" type="button" data-remove="${p.id}">Remove</button></td></tr>`;
  }
  function draw(sec) {
    if (!data) return;
    $p(sec, "#px-list").innerHTML = data.proxies.length ? `<table class="speed-table"><thead><tr><th>Proxy</th><th>State</th><th>Speed</th><th>Used by</th><th></th></tr></thead><tbody>${data.proxies.map(row).join("")}</tbody></table>` : '<p class="muted">No proxies yet. Every bot joins from your own address.</p>';
    const w = data.work;
    $p(sec, "#px-work").textContent = w?.running ? `Checking: ${w.done} of ${w.total} done, ${w.working} working.` : w?.note || "";
    $p(sec, "[data-check-all]").disabled = !data.proxies.length || !!w?.running;
    $p(sec, "[data-remove-dead]").hidden = !data.proxies.some(p => p.state === "dead");
    const f = $p(sec, "#px-policy");
    if (document.activeElement?.form !== f) { f.perProxy.value = data.policy.perProxy; f.overflow.checked = data.policy.overflow; }
    const st = $p(sec, "#px-free-state"), box = $p(sec, "#px-free"), want = data.free ? "on" : "off";
    st.textContent = data.free ? "On" : "Off"; st.classList.toggle("running", data.free);
    if (box.dataset.for !== want) {   // redrawn only when it changes, so a tick in the box stays
      box.dataset.for = want;
      box.innerHTML = data.free ? '<div class="px-actions"><button class="button" type="button" data-free-find>Find more</button><button class="action danger" type="button" data-free-off>Turn off and remove them</button></div>'
        : '<label class="inline px-agree"><input type="checkbox" data-free-agree> I understand that whoever runs a free proxy can read what my bot sends, its login password included</label><div class="px-actions"><button class="button" type="button" data-free-on disabled>Turn on free proxies</button></div>';
    }
    if (data.free) $p(box, "[data-free-find]").disabled = !!w?.running;
  }
  async function send(sec, url, method, body, msg) {
    try { data = await ui().api(url, { method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(40000) }); draw(sec); if (msg) ui().toast(typeof msg === "function" ? msg(data) : msg); return true; }
    catch (e) { ui().toast(e.message); return false; }
  }
  const said = ({ result: r }) => `${count(r.added)} added${r.known ? `, ${r.known} you had already` : ""}${r.skipped ? `, ${r.skipped} line${r.skipped === 1 ? "" : "s"} not SOCKS5` : ""}${r.full ? ". The list is full" : ""}`;

  function mount(sec) {
    sec.innerHTML = html;
    const U = "/api/settings/proxies";
    $p(sec, "#px-add").onsubmit = async e => { e.preventDefault(); const f = e.target; if (await send(sec, U, "POST", { host: f.host.value, port: f.port.value, username: f.username.value, password: f.password.value }, "Added. Checking it now")) f.reset(); };
    $p(sec, "#px-many").onsubmit = async e => {
      e.preventDefault(); const f = e.target, free = f.from.value === "free", text = f.text.value.trim(), url = f.url.value.trim();
      if (!text && !url) return ui().toast("Paste some proxies, or enter the address of a list");
      if (text && await send(sec, U + "/paste", "POST", { text, free }, said)) f.text.value = "";
      if (url && await send(sec, U + "/import", "POST", { url, free }, said)) f.url.value = "";
    };
    $p(sec, "#px-policy").onsubmit = e => { e.preventDefault(); const f = e.target; send(sec, U + "/policy", "PUT", { perProxy: Number(f.perProxy.value || 0), overflow: f.overflow.checked }, "Bots per proxy saved"); document.activeElement?.blur(); };
    sec.addEventListener("change", e => { if (e.target.matches("[data-free-agree]")) $p(sec, "[data-free-on]").disabled = !e.target.checked; });
    sec.addEventListener("click", e => {
      const t = e.target, by = n => data?.proxies.find(p => p.id === Number(n));
      if (t.matches("[data-check-all]")) return send(sec, U + "/check", "POST", {});
      if (t.matches("[data-check]")) return send(sec, U + "/check", "POST", { id: Number(t.dataset.check) });
      if (t.matches("[data-remove-dead]")) return send(sec, U + "/dead", "DELETE", undefined, d => `${count(d.removed)} removed`);
      if (t.matches("[data-remove]")) {
        const p = by(t.dataset.remove); if (!p) return;
        const warn = p.pinned.length ? `\n${p.pinned.join(", ")} ${p.pinned.length > 1 ? "are" : "is"} set to this proxy and will wait until you pick another way.` : p.bots.length ? `\n${p.bots.join(", ")} will leave the server and come back through another proxy.` : "";
        if (confirm(`Remove ${p.name}?${warn}`)) send(sec, `${U}/${p.id}`, "DELETE", undefined, "Removed");
      } else if (t.matches("[data-free-on]")) send(sec, U + "/free", "PUT", { on: true, agreed: $p(sec, "[data-free-agree]").checked }, "Free proxies are on. Looking for some that work");
      else if (t.matches("[data-free-off]")) { if (confirm("Turn off free proxies and remove them? Bots set to one leave the server and wait until you pick another way.")) send(sec, U + "/free", "PUT", { on: false }, "Free proxies are off"); }
      else if (t.matches("[data-free-find]")) send(sec, U + "/free/find", "POST", {}, "Looking for more");
    });
  }
  ui().registerPage({
    id: "proxies", title: "Proxies", label: "Proxies", scope: "global", section: "config", description: "SOCKS5 proxies your bots can join through, how fast they are, and how many bots use each.", mount,
    async onShow(sec) {
      const load = async () => { data = await ui().api("/api/settings/proxies"); draw(sec); };
      try { await load(); } catch (e) { ui().toast(e.message); }
      clearInterval(timer); timer = setInterval(() => { if (sec.hidden) clearInterval(timer); else load().catch(() => {}); }, 2000);
    }
  });
})();
