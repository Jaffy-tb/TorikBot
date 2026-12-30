"use strict";
// GET /api/system/load?minutes=1|60|360|1440: the Performance page (system/load).
const { model, disk } = require("../system/load/machine");
const CHOICES = [1, 60, 360, 1440];

function register(app, { load, bots, plugins = [], log = () => {}, dataDir }) {
  const { describe, findings } = load.advice;
  const kept = new Map();   // minutes -> { at, value }: several open pages don't make it work it out again
  const titles = () => new Map(plugins.map(p => [p.name, p.torikbot?.title || p.name]));

  function named(r, list, title) {
    const known = new Map(list.map(b => [b.id, b])), part = p => ({ ...p, ...describe(p.part, title) });
    const name = id => known.get(id)?.name || "A removed bot";
    const out = { ...r, bots: r.bots.map(b => ({ ...b, name: name(b.id), online: known.get(b.id)?.state?.status === "online", parts: b.parts.map(part) })), shared: r.shared.map(part) };
    const sums = new Map();
    for (const p of [...r.bots.flatMap(b => b.parts), ...r.shared]) if (load.meter.isPlugin(p.part)) sums.set(p.part, (sums.get(p.part) || 0) + p.share);
    out.plugins = [...sums].map(([p, share]) => part({ part: p, share })).sort((a, b) => b.share - a.share);
    out.freezes = r.freezes.map(f => ({ at: f.at, ms: f.ms, by: f.cause === "computer" ? "the computer was busy with something else" : f.cause === "memory" ? "cleaning up memory"
      : f.who.map(w => { const d = describe(w.part, title), what = d.kind === "plugin" ? `the ${d.title} plugin` : d.title.toLowerCase(); return w.bot === null ? what : `${name(w.bot)}: ${what}`; }).join(", ") || null }));
    return out;
  }
  async function look(minutes) {
    const had = kept.get(minutes);
    if (had && Date.now() - had.at < (minutes === 1 ? 2000 : 30000)) return had.value;
    const list = bots.list(), t = titles(), title = n => t.get(n) || n;
    const [all, space] = await Promise.all([load.reports(minutes), dataDir ? disk(dataDir) : null]);
    const threads = all.map(r => r.silent ? r : named(r, list, title));
    threads[0].disk = space;
    for (const r of threads) if (!r.silent) r.findings = findings(r);
    const value = { minutes, processor: model(), threads };
    kept.set(minutes, { at: Date.now(), value });
    return value;
  }
  app.get("/api/system/load", async (req, res) => {
    const minutes = CHOICES.includes(Number(req.query.minutes)) ? Number(req.query.minutes) : 1;
    try { res.json(await look(minutes)); } catch (e) { log("warn", `Performance page: ${e.message}`); res.status(500).json({ error: e.message }); }
  });
}
module.exports = { register };
