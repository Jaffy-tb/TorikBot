// Settings → General → Flying (mounted by settings-vpn.js).
(function () {
  const ui = () => window.TorikUI, when = t => new Date(t).toLocaleDateString([], { day: "numeric", month: "short" });
  let now = null;
  const HTML = `<h3>Flying</h3>
  <p class="muted">Some servers let players fly. Bots can use that to save themselves from the void, lava and deadly falls, and with Fast speed also to get around. They walk everywhere else, and nothing they do needs flying.</p>
  <div class="speed-choice">
    <label class="speed-opt"><input type="radio" name="sv-fly" value="off"><span><b>Never fly</b><small>Bots always walk.</small></span></label>
    <label class="speed-opt"><input type="radio" name="sv-fly" value="permission"><span><b>Only with the server's permission</b><small>One bot sends /fly once to see if the server has it for your bots. Nothing else is tried.</small></span></label>
    <label class="speed-opt"><input type="radio" name="sv-fly" value="try"><span><b>Also try it</b><small>One bot tries it for a few seconds, low over the ground and away from its home. If the server takes it, all bots fly. If not, nobody tries again for a week or longer. <b>Risk: many servers see this as cheating and can kick or ban the bot.</b> Use it only where flying is allowed.</small></span></label>
  </div>
  <p id="sv-fly-now" role="status"></p>
  <div style="margin-top:8px"><span data-fly-try hidden><select aria-label="Bot that tries it"></select> <button class="action" type="button" data-fly-test>Try it now</button></span> <button class="action" type="button" data-fly-forget>Forget what was found out</button></div>`;
  function said(s) {
    if (s.choice === "off") return "";
    const out = [];
    if (s.only) out.push(`Only ${s.names.filter(b => s.only.includes(b.id)).map(b => b.name).join(", ") || "one bot"} may fly for now. Choose again here to include all bots.`);
    if (s.testing) out.push(`${s.testing} is trying it now.`);
    if (s.command === "yes") out.push("This server has /fly for your bots.");
    else if (s.command === "no") out.push("This server has no /fly for your bots.");
    if (s.choice === "try") out.push(s.plain === "yes" ? `Flying works on this server (tried ${when(s.at)}).` : s.plain === "no" ? `This server doesn't allow flying: ${s.why}. The next try is after ${when(s.until)}.` : "Not tried on this server yet.");
    if (s.resting) out.push("The server pulled bots back, so they walk for a while.");
    const flights = s.bots.reduce((n, b) => n + b.flights, 0), saved = s.bots.reduce((n, b) => n + b.saved, 0);
    if (flights) out.push(`${flights} flight${flights > 1 ? "s" : ""} by the bots online now.`);
    if (saved) out.push(`${saved} time${saved > 1 ? "s" : ""} flying saved a bot.`);
    return out.join(" ");
  }
  function draw(box) {
    if (!now) return;
    for (const i of box.querySelectorAll('[name="sv-fly"]')) i.checked = i.value === now.choice;
    box.querySelector("#sv-fly-now").textContent = said(now);
    const pick = box.querySelector("select"), had = pick.value, list = JSON.stringify(now.names);
    box.querySelector("[data-fly-try]").hidden = now.choice !== "try" || !now.names.length;
    if (pick.dataset.list !== list) { pick.dataset.list = list; pick.innerHTML = now.names.map(b => `<option value="${b.id}">${ui().esc(b.name)}</option>`).join(""); if (had) pick.value = had; }
  }
  const call = (path, method, body) => ui().api(`/api/settings/flight${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  window.torikFlight = {
    async load(sec) { const box = sec.querySelector("#sv-fly"); try { now = await call("", "GET"); draw(box); } catch {} },
    mount(sec) {
      const box = sec.querySelector("#sv-fly"); if (!box) return;
      box.innerHTML = HTML;
      box.addEventListener("change", async e => {
        if (e.target.name !== "sv-fly") return;
        try { now = await call("", "PUT", { choice: e.target.value }); ui().toast({ off: "Bots don't fly", permission: "Bots fly where the server gives permission", try: "One bot will try flying when it is out and about" }[now.choice]); } catch (err) { ui().toast(err.message); }
        draw(box);
      });
      const test = box.querySelector("[data-fly-test]");
      test.onclick = async () => {
        test.disabled = true; test.textContent = "Trying...";
        try { now = await call("/test", "POST", { id: Number(box.querySelector("select").value) }); const why = now.why; draw(box); ui().toast(now.result === "yes" ? "Flying works here" : now.result === "no" ? `Not allowed here: ${why}` : `Not tried: ${why}`); } catch (err) { ui().toast(err.message); }
        test.disabled = false; test.textContent = "Try it now";
      };
      box.querySelector("[data-fly-forget]").onclick = async () => { try { now = await call("/forget", "POST"); draw(box); ui().toast("Forgotten"); } catch (err) { ui().toast(err.message); } };
      try { ui().socket?.on?.("flight", d => { now = d; if (!sec.hidden) draw(box); }); } catch {}
    }
  };
})();
