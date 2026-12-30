// Settings → General → Several cores (mounted by settings-vpn.js; the server side is src/threads).
(function () {
  const ui = () => window.TorikUI; let now = null;
  const HTML = `<h3>Several cores</h3>
  <p class="muted">All bots normally share one core of this computer. A base with its own storage and its own bots can run on another core, so the two don't slow each other down. One core always stays free. Anything that goes wrong there puts those bots back with the others.</p>
  <label class="speed-opt"><input type="checkbox" id="sv-cores-on"><span><b>Spread the bots over several cores</b><small>Counts from the next start of the program.</small></span></label>
  <label class="speed-opt"><input type="checkbox" id="sv-cores-jobs"><span><b>Gathering bots on a core of their own</b><small>Bots that only gather, in Strict mode. A bot that gets another job goes back to the others by itself. Counts from the next start of the program.</small></span></label>
  <p id="sv-cores-now" role="status"></p>`;
  function said(s) {
    const out = s.threads.map(t => `${t.name}: ${t.bots.length} bot${t.bots.length === 1 ? "" : "s"} on a core of ${t.bots.length === 1 ? "its" : "their"} own${t.ready ? "" : " (starting)"}.`);
    if (s.why) out.push(s.why); if (s.restartNeeded) out.push(`Restart the program for this to count.`); return out.join(" ");
  }
  function draw(box) { if (!now) return; box.querySelector("#sv-cores-on").checked = now.on; box.querySelector("#sv-cores-jobs").checked = !!now.jobs; box.querySelector("#sv-cores-now").textContent = said(now); }
  const call = (method, body) => ui().api("/api/settings/threads", { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  window.torikCores = {
    async load(sec) { const box = sec.querySelector("#sv-cores"); if (box) try { now = await call("GET"); draw(box); } catch {} },
    mount(sec) {
      const box = sec.querySelector("#sv-cores"); if (!box) return; box.innerHTML = HTML;
      for (const [id, key] of [["on", "on"], ["jobs", "jobs"]]) box.querySelector(`#sv-cores-${id}`).addEventListener("change", async e => { try { now = await call("PUT", { [key]: e.target.checked }); ui().toast(now.restartNeeded ? "Saved. It counts from the next start" : "Saved"); } catch (err) { ui().toast(err.message); } draw(box); });
    }
  };
})();
