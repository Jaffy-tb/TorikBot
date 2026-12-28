// TorikBot payout plugin: checks each bot's /bal and pays it to the player you choose.
// From the Pay out page: "Check balances" shows what each bot has, "Pay" asks you to
// confirm the amounts first. An optional schedule pays everything every N hours.
const store = require("./src/store");
const bank = require("./src/bank");

module.exports = {
  name: "payout",
  description: "Checks each bot's /bal and pays it to a player you choose.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map();   // id -> { bot, feed }
    const last = new Map();   // id -> { balance, raw, at, error, paid }
    let running = false;
    const info = id => ctx.bots.list().find(b => b.id === id);
    const online = id => info(id)?.state?.status === "online" && !!live.get(id)?.bot.entity;

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, { bot, feed: bank.attach(bot) });
      bot.once("end", () => { if (live.get(b.id)?.bot === bot) live.delete(b.id); });
    });

    async function each(ids, fn) {
      if (running) throw Object.assign(new Error("Already checking or paying, wait a moment"), { status: 409 });
      running = true;
      try {
        for (const id of ids) {
          if (!online(id)) { last.set(id, { ...last.get(id), error: "not in game", at: Date.now() }); continue; }
          try { await fn(id, live.get(id)); } catch (e) { last.set(id, { ...last.get(id), error: e.message, at: Date.now() }); ctx.bots.notify(id, `Pay out: ${e.message}`, "alert"); }
          await new Promise(r => setTimeout(r, 1200));
        }
      } finally { running = false; }
    }
    const allIds = () => ctx.bots.list().map(b => b.id);

    async function checkAll(ids = allIds()) {
      const cfg = s.config();
      await each(ids, async (id, { bot, feed }) => {
        const r = await bank.checkBalance(bot, feed, cfg);
        last.set(id, { balance: r.amount, raw: r.raw, approximate: r.approximate, at: Date.now(), error: null });
      });
    }
    async function payAll(ids = allIds(), confirmed = null, why = "dashboard") {
      const cfg = s.config();
      let total = 0;
      await each(ids, async (id, { bot, feed }) => {
        const cap = confirmed ? Number(confirmed[id]) : null;
        if (confirmed && !(cap > 0)) return;
        const r = await bank.payOut(bot, feed, cfg, { cap });
        const name = info(id)?.name;
        if (r.skipped) { last.set(id, { ...last.get(id), balance: r.before ?? last.get(id)?.balance, error: null, note: r.skipped, at: Date.now() }); return; }
        last.set(id, { balance: r.after ?? r.before - r.amount, at: Date.now(), error: r.ok === false ? "the balance didn't go down; the payment may have failed" : null, paid: r.amount, note: r.ok == null ? "couldn't re-check the balance" : null });
        if (r.ok !== false) total += r.amount;
        const msg = r.ok === false
          ? `Pay out: sent ${cfg.payCommand.split(" ")[0]} for ${r.amount} to ${cfg.recipient}, but the balance didn't go down (${r.before} → ${r.after}). Server said: ${r.replies.map(t => `"${t.slice(0, 100)}"`).join(", ") || "nothing"}`
          : `Pay out: paid ${r.amount} to ${cfg.recipient}${r.after != null ? `, balance now ${r.after}` : ""}`;
        ctx.bots.notify(id, msg, r.ok === false ? "alert" : "info");
        ctx.log(r.ok === false ? "warn" : "info", `[${name}] ${msg}`);
      });
      s.setState({ lastRun: Date.now(), lastWhy: why, lastTotal: total });
      return total;
    }

    // Optional schedule.
    ctx.schedule.every(60000, () => {
      const cfg = s.config();
      if (!cfg.scheduleHours || !cfg.recipient || running) return;
      if (Date.now() - (s.state().lastRun || 0) < cfg.scheduleHours * 3600000) return;
      payAll(allIds(), null, "schedule").catch(e => ctx.log("warn", `Scheduled pay out failed: ${e.message}`));
    });

    const view = () => ({
      config: s.config(), running, state: s.state(),
      bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, username: b.username, online: online(b.id), ...(last.get(b.id) || {}) }))
    });
    const ids = body => Array.isArray(body?.ids) ? body.ids.map(Number) : allIds();
    const send = (res, p) => p.then(() => res.json(view())).catch(e => res.status(e.status || 500).json({ error: e.message }));
    ctx.http.get("/payout", (req, res) => res.json(view()));
    ctx.http.post("/payout/check", (req, res) => send(res, checkAll(ids(req.body))));
    ctx.http.post("/payout/pay", (req, res) => {
      const confirmed = req.body?.amounts;
      if (!confirmed || typeof confirmed !== "object") return res.status(400).json({ error: "Confirm the amounts first" });
      send(res, payAll(Object.keys(confirmed).map(Number), confirmed));
    });
    ctx.http.put("/payout/config", (req, res) => { try { s.setConfig(req.body || {}); res.json(view()); } catch (e) { res.status(400).json({ error: e.message }); } });
  }
};
