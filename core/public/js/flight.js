// Settings → General → Flying (mounted by settings-vpn.js).
(function () {
  const ui = () => window.TorikUI, when = t => new Date(t).toLocaleDateString([], { day: "numeric", month: "short" });
  const at = t => new Date(t).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  let now = null;
  const HTML = `<h3>Flying</h3>
  <p class="muted">Some servers let players fly. Bots can use that to save themselves from the void, lava and deadly falls, and with Fast speed also to get around away from home. They walk everywhere else, and nothing they do needs flying.</p>
  <div class="speed-choice">
    <label class="speed-opt"><input type="radio" name="sv-fly" value="off"><span><b>Never fly</b><small>Bots always walk.</small></span></label>
    <label class="speed-opt"><input type="radio" name="sv-fly" value="save"><span><b>Only to save themselves</b><small>A bot flies only when it would die otherwise: out of the void, out of lava, or before a deadly fall. It walks everywhere, and nothing is tried beforehand. <b>Risk: a server that forbids flying can still kick or ban a bot for it.</b></small></span></label>
    <label class="speed-opt"><input type="radio" name="sv-fly" value="permission"><span><b>Only with the server's permission</b><small>One bot sends /fly once to see if the server has it for your bots. Nothing else is tried.</small></span></label>
    <label class="speed-opt"><input type="radio" name="sv-fly" value="try"><span><b>Also try it</b><small>One bot tries it for a few seconds, low over the ground and away from its home. If the server takes it, all bots fly. If not, nobody tries again for a week or longer. <b>Risk: many servers see this as cheating and can kick or ban the bot.</b> Use it only where flying is allowed.</small></span></label>
  </div>
  <p id="sv-fly-now" role="status"></p>
  <div style="margin-top:8px"><span data-fly-try hidden><select aria-label="Bot that tries it"></select> <button class="action" type="button" data-fly-test>Try it now</button></span> <button class="action" type="button" data-fly-forget>Forget what was found out</button></div>
  <h3 style="margin-top:18px">Long trips with an elytra</h3>
  <div class="speed-choice">
    <label class="speed-opt"><input type="checkbox" name="sv-elytra"><span><b>Glide on long trips</b><small>A bot that carries an elytra and at least 3 firework rockets (without a star) glides when it has more than 200 blocks to go. It lands in time when rockets or the elytra run low, and walks the rest. It puts its chestplate back on after landing. What it lacks it takes out of the storage chests within 64 blocks before it sets off, and it makes rockets from paper and gunpowder if there are none. When the chests have nothing for it, it walks. Nothing is bought.</small></span></label>
  </div>
  <p id="sv-elytra-now" role="status"></p>`;
  // "Only to save themselves" is saved as: also try it, with no bot that flies around.
  const chosen = s => s.choice === "try" && s.only && !s.only.length ? "save" : s.choice;
  function said(s) {
    if (s.choice === "off") return "";
    const out = [], rescueOnly = chosen(s) === "save";
    const who = l => l.length ? `Only ${s.names.filter(b => l.includes(b.id)).map(b => b.name).join(", ") || `${l.length} bot${l.length > 1 ? "s" : ""}`}` : "No bot";
    if (s.only && !rescueOnly) out.push(`${who(s.only)} may fly around for now.`);
    if (s.saves) out.push(`${who(s.saves)} may save itself by flying for now.`);
    if (s.saves || s.only && !rescueOnly) out.push("Choose again here to include all bots.");
    if (rescueOnly) { if (s.plain === "no") out.push(`This server doesn't allow flying: ${s.why}. Bots won't use it before ${when(s.until)}.`); }
    else if (s.rest) out.push(`Bots walk until ${at(s.rest.until)}: ${s.rest.why}. Choose again here to fly sooner.`);
    else if (s.over) out.push("The time for flying around is up, so bots walk. Choose again here to go on.");
    else if (s.ends) out.push(`Flying around ends at ${at(s.ends)}.`);
    if (s.testing) out.push(`${s.testing} is trying it now.`);
    if (s.command === "yes") out.push("This server has /fly for your bots.");
    else if (s.command === "no") out.push("This server has no /fly for your bots.");
    if (s.choice === "try" && !rescueOnly) out.push(s.plain === "yes" ? `Flying works on this server (tried ${when(s.at)}).` : s.plain === "no" ? `This server doesn't allow flying: ${s.why}. The next try is after ${when(s.until)}.` : "Not tried on this server yet.");
    if (s.resting) out.push("The server pulled bots back, so they walk for a while.");
    const flights = s.bots.reduce((n, b) => n + b.flights, 0), saved = s.bots.reduce((n, b) => n + b.saved, 0);
    if (flights) out.push(`${flights} flight${flights > 1 ? "s" : ""} by the bots online now.`);
    if (saved) out.push(`${saved} time${saved > 1 ? "s" : ""} flying saved a bot.`);
    return out.join(" ");
  }
  function draw(box) {
    if (!now) return;
    for (const i of box.querySelectorAll('[name="sv-fly"]')) i.checked = i.value === chosen(now);
    box.querySelector("#sv-fly-now").textContent = said(now);
    const pick = box.querySelector("select"), had = pick.value, list = JSON.stringify(now.names);
    box.querySelector("[data-fly-try]").hidden = chosen(now) !== "try" || !now.names.length;
    if (pick.dataset.list !== list) { pick.dataset.list = list; pick.innerHTML = now.names.map(b => `<option value="${b.id}">${ui().esc(b.name)}</option>`).join(""); if (had) pick.value = had; }
  }
  // ---- long trips with an elytra ----
  let glides = null;
  const glide = async (method, body) => { glides = await ui().api("/api/settings/elytra", { method, ...(body ? { body: JSON.stringify(body) } : {}) }); };
  function drawGlides(box) {
    if (!glides) return; const s = glides, out = [], n = (k, one, more) => `${k} ${k === 1 ? one : more}`;
    box.querySelector('[name="sv-elytra"]').checked = s.on;
    if (s.on) {
      if (s.only) out.push(`${s.only.length ? `Only ${s.names.filter(b => s.only.includes(b.id)).map(b => b.name).join(", ") || n(s.only.length, "bot", "bots")}` : "No bot"} may glide for now. Switch it off and on again to include all bots.`);
      if (s.rest) out.push(`Bots walk until ${at(s.rest.until)}: ${s.rest.why}. Switch it off and on again to glide sooner.`);
      const air = s.bots.filter(b => b.flying).map(b => b.name), flights = s.bots.reduce((k, b) => k + b.flights, 0), blocks = s.bots.reduce((k, b) => k + b.blocks, 0), can = s.bots.filter(b => !b.why).length;
      if (air.length) out.push(`${air.join(", ")} ${air.length > 1 ? "are" : "is"} in the air now.`);
      const old = s.bots.find(b => /update first/.test(b.why));
      if (!s.rest && s.bots.length && !air.length) out.push(!can && old ? `${old.why}.` : can ? `${n(can, "bot has", "bots have")} an elytra and enough rockets.` : "No bot that is online can glide right now. It needs an elytra and at least 3 rockets.");
      if (flights) out.push(`${n(flights, "flight", "flights")} over ${blocks.toLocaleString()} blocks by the bots online now.`);
    }
    box.querySelector("#sv-elytra-now").textContent = out.join(" ");
  }
  const freshGlides = async box => { try { await glide("GET"); drawGlides(box); } catch {} };

  const call = (path, method, body) => ui().api(`/api/settings/flight${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  // The answers and notices of the main program don't count the bots of other threads; asking does.
  const fresh = async box => { try { now = await call("", "GET"); draw(box); } catch {} };
  window.torikFlight = {
    async load(sec) { const box = sec.querySelector("#sv-fly"); freshGlides(box); try { now = await call("", "GET"); draw(box); } catch {} },
    mount(sec) {
      const box = sec.querySelector("#sv-fly"); if (!box) return;
      box.innerHTML = HTML;
      const choose = async e => {
        try { now = await call("", "PUT", e.target.value === "save" ? { choice: "try", bots: [] } : { choice: e.target.value }); ui().toast({ off: "Bots don't fly", save: "Bots fly only to save themselves", permission: "Bots fly where the server gives permission", try: "One bot will try flying when it is out and about" }[chosen(now)]); } catch (err) { ui().toast(err.message); }
        draw(box); fresh(box);
      };
      const chooseGlides = async on => { try { await glide("PUT", { on }); ui().toast(on ? "Bots with an elytra glide on long trips" : "Bots walk long trips"); } catch (err) { ui().toast(err.message); } drawGlides(box); freshGlides(box); };
      box.addEventListener("change", e => { if (e.target.name === "sv-fly") choose(e); if (e.target.name === "sv-elytra") chooseGlides(e.target.checked); });
      // Choosing what is chosen already: for all bots again, or after a rest.
      box.addEventListener("click", e => { if (e.target.name === "sv-fly" && now && e.target.value === chosen(now) && (now.saves || now.rest || now.ends || (now.only && now.only.length))) choose(e); });
      const test = box.querySelector("[data-fly-test]");
      test.onclick = async () => {
        test.disabled = true; test.textContent = "Trying...";
        try { now = await call("/test", "POST", { id: Number(box.querySelector("select").value) }); const why = now.why; draw(box); ui().toast(now.result === "yes" ? "Flying works here" : now.result === "no" ? `Not allowed here: ${why}` : `Not tried: ${why}`); } catch (err) { ui().toast(err.message); }
        test.disabled = false; test.textContent = "Try it now";
      };
      box.querySelector("[data-fly-forget]").onclick = async () => { try { now = await call("/forget", "POST"); draw(box); ui().toast("Forgotten"); } catch (err) { ui().toast(err.message); } };
      try { ui().socket?.on?.("flight", () => { if (!sec.hidden) fresh(box); }); ui().socket?.on?.("elytra", () => { if (!sec.hidden) freshGlides(box); }); } catch {}
    }
  };
})();
