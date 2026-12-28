// Pay out page. Loaded by TorikBot before the dashboard script.
(function () {
  let state = null, timer = null;
  const money = n => n == null ? "?" : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  function toPay(b, c) {
    if (b.balance == null || (c.recipient && b.username?.toLowerCase() === c.recipient.toLowerCase())) return 0;
    let n = Math.max(0, b.balance - c.keep);
    n = c.wholeNumbers || b.approximate ? Math.floor(n) : Math.floor(n * 100) / 100;
    return n >= c.minimum ? n : 0;
  }
  function render(section) {
    const { esc } = TorikUI, c = state.config;
    const rows = state.bots.map(b => {
      const pay = toPay(b, c);
      const status = b.error ? `<span class="plugin-error">${esc(b.error)}</span>` : b.note ? esc(b.note) : b.paid ? `paid ${money(b.paid)}` : "";
      return `<tr><td><b>${esc(b.name)}</b>${b.online ? "" : ' <span class="muted">· offline</span>'}</td><td>${b.balance == null ? '<span class="muted">not checked</span>' : (b.approximate ? "≈ " : "") + money(b.balance)}</td><td>${pay ? money(pay) : '<span class="muted">-</span>'}</td><td class="muted">${status}</td><td><button class="action" data-pay="${b.id}" ${pay && c.recipient && !state.running ? "" : "disabled"}>Pay</button></td></tr>`;
    }).join("");
    section.querySelector("#po-rows").innerHTML = rows || '<tr><td colspan="5" class="muted">No bots yet.</td></tr>';
    const total = state.bots.reduce((n, b) => n + toPay(b, c), 0);
    section.querySelector("#po-pay-all").disabled = !total || !c.recipient || state.running;
    section.querySelector("#po-pay-all").textContent = total ? `Pay ${money(total)} to ${c.recipient || "…"}` : "Pay all";
    section.querySelector("#po-check").disabled = state.running;
    section.querySelector("#po-status").textContent = state.running ? "Working… (each bot takes a few seconds)" : state.state.lastRun ? `Last pay out: ${new Date(state.state.lastRun).toLocaleString()} (${state.state.lastWhy}), ${money(state.state.lastTotal)} paid.` : "";
    const f = section.querySelector("#po-settings");
    if (!f.contains(document.activeElement)) {
      f.recipient.value = c.recipient; f.balanceCommand.value = c.balanceCommand; f.balanceMessages.value = c.balanceMessages.join("\n");
      f.payCommand.value = c.payCommand; f.keep.value = c.keep; f.minimum.value = c.minimum; f.wholeNumbers.checked = c.wholeNumbers;
      f.scheduleHours.value = c.scheduleHours;
    }
  }
  async function load(section) { state = await TorikUI.api("/api/payout"); render(section); }
  async function call(section, url, body, done) {
    try { state = await TorikUI.api(url, { method: "POST", body: JSON.stringify(body || {}), signal: AbortSignal.timeout(300000) }); render(section); if (done) TorikUI.toast(done); }
    catch (e) { TorikUI.toast(e.message); load(section).catch(() => {}); }
  }
  async function pay(section, ids) {
    const c = state.config, amounts = {};
    const lines = state.bots.filter(b => ids.includes(b.id)).map(b => { const n = toPay(b, c); if (n) amounts[b.id] = n; return n ? `${b.name}: ${money(n)}` : null; }).filter(Boolean);
    if (!lines.length) return TorikUI.toast("Nothing to pay. Check balances first.");
    if (!confirm(`Pay these amounts to ${c.recipient}?\n\n${lines.join("\n")}\n\nEach bot checks its balance again first and never pays more than shown.`)) return;
    await call(section, "/api/payout/pay", { amounts }, "Pay out finished, see results below");
  }

  TorikUI.registerPage({
    id: "payout", plugin: "payout", title: "Pay out", label: "Pay out", scope: "global",
    mount(section) {
      section.innerHTML = `
        <div class="section-head"><div><p class="eyebrow">PLUGIN</p><h2>Pay out</h2></div><div><button id="po-check" class="button secondary">Check balances</button> <button id="po-pay-all" class="button">Pay all</button></div></div>
        <p class="muted">Checks each bot's balance with the balance command, then pays it to the player below with the pay command. You confirm the amounts before anything is paid, and each payment is checked by reading the balance again.</p>
        <p id="po-status" class="muted" aria-live="polite"></p>
        <table><thead><tr><th>Bot</th><th>Balance</th><th>To pay</th><th>Result</th><th></th></tr></thead><tbody id="po-rows"></tbody></table>
        <h3>Settings</h3>
        <form id="po-settings" class="bot-form">
          <label>Pay to (Minecraft username)<input name="recipient" maxlength="16" placeholder="YourName"></label>
          <label>Balance command<input name="balanceCommand" maxlength="100"></label>
          <label>Pay command<input name="payCommand" maxlength="100"></label>
          <label>Keep on each bot<input name="keep" type="number" min="0" step="any"></label>
          <label>Only pay if at least<input name="minimum" type="number" min="0" step="any"></label>
          <label class="inline"><input name="wholeNumbers" type="checkbox"> Pay whole numbers only</label>
          <label>Pay out automatically every (hours, 0 = off)<input name="scheduleHours" type="number" min="0" max="168" step="any"></label>
          <label style="grid-column:1/-1">Balance messages, one per line. Put {amount} where the number goes.<textarea name="balanceMessages" rows="4" style="background:#101913;border:1px solid #35443a;color:#e8eee9;border-radius:7px;padding:7px 9px;font:inherit"></textarea></label>
          <div><button class="button" type="submit">Save settings</button></div>
        </form>`;
      section.querySelector("#po-check").onclick = () => call(section, "/api/payout/check", {}, "Balances checked");
      section.querySelector("#po-pay-all").onclick = () => pay(section, state.bots.map(b => b.id));
      section.querySelector("#po-rows").onclick = e => { const id = e.target.closest("[data-pay]")?.dataset.pay; if (id) pay(section, [Number(id)]); };
      section.querySelector("#po-settings").onsubmit = async e => {
        e.preventDefault(); const f = e.target;
        try {
          state = await TorikUI.api("/api/payout/config", { method: "PUT", body: JSON.stringify({
            recipient: f.recipient.value, balanceCommand: f.balanceCommand.value, payCommand: f.payCommand.value,
            balanceMessages: f.balanceMessages.value.split("\n"), keep: Number(f.keep.value), minimum: Number(f.minimum.value),
            wholeNumbers: f.wholeNumbers.checked, scheduleHours: Number(f.scheduleHours.value) }) });
          render(section); TorikUI.toast("Settings saved");
        } catch (err) { TorikUI.toast(err.message); }
      };
    },
    onShow(section) {
      load(section).catch(err => TorikUI.toast(err.message));
      clearInterval(timer);
      timer = setInterval(() => { if (section.hidden) return clearInterval(timer); load(section).catch(() => {}); }, 4000);
    }
  });
})();
