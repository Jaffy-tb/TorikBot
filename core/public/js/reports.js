// Errors page: the switch for sending error reports to the TorikNet website, a look at what
// would be sent, and a question on first use. Off until someone says yes.
(function () {
  const page = document.getElementById("errors"), main = document.querySelector("main");
  if (!page || !main) return;
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const call = async (url, options) => { const r = await fetch(url, options); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`); return d; };
  const WHAT = "Reports go to toriknet.workers.dev and hold the error text, where in the code it happened, version numbers, a random id for this install and the address of the Minecraft server your bots play on. The address is there so the developer can visit the server and find out which of its plugins causes a problem. Bot names, coordinates and logins are taken out first, and so are the names of players TorikBot has seen online.";

  const state = el("p", { className: "muted" }), box = el("input", { type: "checkbox", id: "reports-on" }), list = el("div");
  const addr = el("input", { type: "checkbox", id: "reports-server" });
  let now = {};
  const look = el("button", { type: "button", className: "button secondary", textContent: "Show what would be sent" });
  page.querySelector(".section-head").after(el("div", { className: "set-block" }, el("h3", { textContent: "Error reports" }), el("label", {}, box, " Send errors and crashes to the TorikNet website"), el("label", {}, addr, " Include the Minecraft server's address"), el("p", { className: "muted", textContent: WHAT }), state, look, list));

  // "all": never asked. "server": said yes before the address was part of a report.
  let banner = null, asking = null;
  function ask(what) {
    if (what === asking) return;
    banner?.remove(); banner = null; asking = what;
    if (!what) return;
    if (what === "server") {
      const yes = el("button", { type: "button", className: "button", textContent: "Yes, include it" }), no = el("button", { type: "button", className: "button secondary", textContent: "No, leave it out" });
      yes.onclick = () => save({ server: true }); no.onclick = () => save({ server: false });
      banner = el("section", { className: "panel" }, el("h3", { textContent: "Include your Minecraft server's address in error reports?" }), el("p", { className: "muted", textContent: "You already send error reports. They can now also hold the address of the Minecraft server your bots play on, so the developer can visit it and find out which of its plugins causes a problem. Until you say yes, reports go without it. You can change this on the Errors page." }), yes, " ", no);
      main.querySelector("header").after(banner);
      return;
    }
    const yes = el("button", { type: "button", className: "button", textContent: "Yes, send reports" }), no = el("button", { type: "button", className: "button secondary", textContent: "No thanks" });
    yes.onclick = () => save({ enabled: true, server: true }); no.onclick = () => save({ enabled: false });
    banner = el("section", { className: "panel" }, el("h3", { textContent: "Send error reports to help fix bugs?" }), el("p", { className: "muted", textContent: WHAT + " You can change this on the Errors page." }), yes, " ", no);
    main.querySelector("header").after(banner);
  }
  function show(s) {
    box.checked = s.enabled; box.disabled = s.fixedByEnv;
    now = s; addr.checked = s.server === true; addr.disabled = !s.enabled;
    ask(!s.ready ? null : !s.asked ? "all" : s.enabled && s.server === null ? "server" : null);
    const when = t => new Date(t).toLocaleString();
    state.textContent = [s.fixedByEnv ? "Set by TORIKBOT_REPORTS in .env." : "",
      !s.enabled ? "Off: nothing is sent." : s.stopped ? "The website asked this version to stop. Update TorikBot, then switch this off and on." : !s.ready ? "On, but no website address is set yet, so reports wait here." : `On. ${s.waiting} waiting to be sent.${s.lastSentAt ? ` Last sent ${when(s.lastSentAt)}.` : ""}`,
      s.enabled && s.lastError ? `Last problem: ${s.lastError}.` : ""].filter(Boolean).join(" ");
  }
  const failed = e => { state.textContent = e.message; };
  const load = () => call("/api/settings/reports").then(show).catch(failed);
  const save = change => call("/api/settings/reports", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }).then(show).catch(e => { failed(e); box.checked = !!now.enabled; addr.checked = now.server === true; });
  // The text beside the switch names the address, so a first yes here covers it too.
  box.onchange = () => save(box.checked && now.server === null ? { enabled: true, server: true } : { enabled: box.checked });
  addr.onchange = () => save({ server: addr.checked });
  look.onclick = async () => {
    try {
      const { reports, server } = await call("/api/settings/reports/preview");
      list.replaceChildren(...(reports.length ? reports.map(r => el("pre", { textContent: `${r.component} ${r.componentVersion || ""} (${r.kind})\n${server ? `Minecraft server: ${server}\n` : ""}${r.message}${r.stack ? "\n" + r.stack : ""}` })) : [el("p", { className: "muted", textContent: "No errors since the last restart." })]));
    } catch (e) { failed(e); }
  };
  load(); setInterval(() => { if (!page.hidden) load(); }, 30000);
})();
