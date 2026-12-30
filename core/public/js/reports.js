// Errors page: the switch for sending error reports to the TorikNet website, a look at what
// would be sent, and the notice on first use. On unless someone switches it off.
(function () {
  const page = document.getElementById("errors"), main = document.querySelector("main");
  if (!page || !main) return;
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const call = async (url, options) => { const r = await fetch(url, options); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`); return d; };
  const WHAT = "When something goes wrong, a report goes to toriknet.workers.dev. It holds the error text, where in the code it happened, version numbers, a random id for this install and the address of the Minecraft server your bots play on, so the developer can visit that server and find out which of its plugins causes a problem. Addresses in a home network are left out. Bot names, coordinates and logins are taken out first, and so are the names of players TorikBot has seen online.";

  const state = el("p", { className: "muted" }), box = el("input", { type: "checkbox", id: "reports-on" }), list = el("div");
  const addr = el("input", { type: "checkbox", id: "reports-server" });
  let now = {};
  const look = el("button", { type: "button", className: "button secondary", textContent: "Show what would be sent" });
  page.querySelector(".section-head").after(el("div", { className: "set-block" }, el("h3", { textContent: "Error reports" }), el("label", {}, box, " Send errors and crashes to the TorikNet website"), el("label", {}, addr, " Include the Minecraft server's address"), el("p", { className: "muted", textContent: WHAT }), state, look, list));

  // The notice for whoever hasn't chosen yet: "all", or "server" for those who chose reports before the address
  // was part of them. Its switches count at once; it stays until OK. It only counts as shown once someone uses
  // the mouse or keyboard with it in view: a hidden window can call itself visible.
  let banner = null, said = false;
  const inView = () => { const r = banner?.getBoundingClientRect(); return !!r?.height && r.bottom > 0 && r.top < innerHeight; };
  const seen = e => { if (!said && e.isTrusted && document.visibilityState === "visible" && inView()) { said = true; call("/api/settings/reports", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ told: true }) }).catch(() => { said = false; }); } };
  for (const kind of ["pointermove", "pointerdown", "keydown", "wheel"]) document.addEventListener(kind, seen, { passive: true });
  function tell(what, s) {
    if (!what || banner) return;
    const all = what === "all", on = el("input", { type: "checkbox", id: "notice-on", checked: s.enabled }), where = el("input", { type: "checkbox", id: "notice-server", checked: s.server }), ok = el("button", { type: "button", className: "button", textContent: "OK" });
    on.onchange = () => { where.disabled = !on.checked; save({ enabled: on.checked }); };
    where.onchange = () => save({ server: where.checked });
    ok.onclick = async () => { const done = await save({ ...(all ? { enabled: on.checked } : {}), server: where.checked }); if (done) { banner?.remove(); banner = null; } };
    banner = el("section", { className: "panel", id: "reports-notice" }, el("h3", { textContent: all ? "TorikBot sends error reports" : "Error reports now include your Minecraft server's address" }),
      el("p", { className: "muted", textContent: `${WHAT} Nothing is sent until five minutes after you first see this notice, unless you press OK sooner. You can change this at any time on the Errors page.` }),
      ...(all ? [el("label", { className: "inline" }, on, " Send error reports"), " "] : []), el("label", { className: "inline" }, where, " Include the Minecraft server's address"), el("div", { style: "margin-top:12px" }, ok));
    main.querySelector("header").after(banner);
  }
  function show(s) {
    box.checked = s.enabled; box.disabled = s.fixedByEnv;
    now = s; addr.checked = s.server; addr.disabled = !s.enabled;
    tell(s.notice, s);
    const when = t => new Date(t).toLocaleString();
    state.textContent = [s.fixedByEnv ? "Set by TORIKBOT_REPORTS in .env." : "",
      !s.enabled ? "Off: nothing is sent." : s.stopped ? "The website asked this version to stop. Update TorikBot, then switch this off and on." : !s.ready ? "On, but no website address is set yet, so reports wait here." : s.waitsForNotice ? `On. ${s.waiting} waiting. Nothing is sent until you have been shown the notice about it, and five minutes after that.` : `On. ${s.waiting} waiting to be sent.${s.lastSentAt ? ` Last sent ${when(s.lastSentAt)}.` : ""}`,
      s.enabled && s.lastError ? `Last problem: ${s.lastError}.` : ""].filter(Boolean).join(" ");
  }
  const failed = e => { state.textContent = e.message; };
  const load = () => call("/api/settings/reports").then(show).catch(failed);
  const save = change => call("/api/settings/reports", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }).then(s => { show(s); return true; }).catch(e => { failed(e); box.checked = !!now.enabled; addr.checked = !!now.server; return false; });
  box.onchange = () => save({ enabled: box.checked });
  addr.onchange = () => save({ server: addr.checked });
  look.onclick = async () => {
    try {
      const { reports, server } = await call("/api/settings/reports/preview");
      list.replaceChildren(...(reports.length ? reports.map(r => el("pre", { textContent: `${r.component} ${r.componentVersion || ""} (${r.kind})\n${server ? `Minecraft server: ${server}\n` : ""}${r.message}${r.stack ? "\n" + r.stack : ""}` })) : [el("p", { className: "muted", textContent: "No errors since the last restart." })]));
    } catch (e) { failed(e); }
  };
  load(); setInterval(() => { if (!page.hidden) load(); }, 30000);
})();
