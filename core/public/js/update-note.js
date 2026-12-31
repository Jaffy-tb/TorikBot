// Windows and Linux: a line on every page while an update is waiting, so that nobody has to look for the button.
// TorikBot's window answers /window/updates itself (packaging/windows/window).
(function () {
  if (!window.torikPlugins?.localOnly) return;
  const LATER = "torik-update-later", el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const call = body => fetch("/window/updates", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}).then(r => r.ok ? r.json() : null);
  const text = el("span"), go = el("button", { type: "button", className: "button", textContent: "Update now" }), later = el("button", { type: "button", className: "button secondary", textContent: "Later" });
  const line = el("div", { className: "update-line", hidden: true }, text, el("span", {}, go, " ", later)); line.setAttribute("role", "status");
  document.querySelector("main > header").after(line);
  let now = null, timer = null;
  function show(s) {
    now = s; if (!s) return;
    const working = s.step === "downloading" || s.step === "installing";
    line.hidden = !working && !s.installsAt && (!s.latest || sessionStorage.getItem(LATER) === s.latest);
    text.textContent = s.step === "downloading" ? `Downloading ${s.latest}: ${s.percent}%${s.first ? ". The bots log in after the update." : ""}` : s.step === "installing" ? "Installing. TorikBot closes and opens again..." : s.installsAt ? `Version ${s.latest} installs within a minute. The bots leave the server and come back after it.` : `Version ${s.latest} is ready.${s.blocked ? ` The last try did not install it. ${s.blocked}` : s.failed ? " The last try did not install it." : ""}${s.automatic ? s.failed || s.blocked ? " It tries again by itself." : " It installs by itself once you stop using this window for 5 minutes, or within half an hour." : ""}`;
    go.hidden = later.hidden = working; go.disabled = false;
  }
  function look() { clearTimeout(timer); call().then(show, () => {}).finally(() => { if (now) timer = setTimeout(look, now.step === "idle" ? 15000 : 2000); }); }
  go.onclick = () => { go.disabled = true; call({ action: "install" }).then(s => { show(s); clearTimeout(timer); timer = setTimeout(look, 1000); }, () => { go.disabled = false; }); };
  later.onclick = () => { sessionStorage.setItem(LATER, now.latest); line.hidden = true; };
  document.addEventListener("visibilitychange", () => { if (!document.hidden && now) look(); });
  look();
})();
