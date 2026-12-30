// The anvil for bots in another thread (1.2.20, core threads/hub.js). There is one anvil and one line for
// it: the main program says whose turn it is. A bot in a thread asks before it goes there and says every
// few seconds that it is still at it, so a thread that stops never keeps the anvil.
const store = require("./store"), { createMaker } = require("./maker");
const SAY_MS = 2000, GONE_MS = 20000, LOOK_MS = 1000;

// In the main program. free(id): why the anvil isn't free for that bot, or null. here(): the same for a bot
// in a thread, which knows about its own thread's bots itself. -> makers(): the threads' bots at the anvil.
function hear({ ctx, shared, free, here, now = Date.now }) {
  const at = new Map(), t = ctx.threads; if (!t?.several) return { makers: () => [] };
  const take = m => at.set(m.id, { name: m.name, level: m.level, seen: now(), view: () => ({ status: m.status }) });
  t.answer("turn", m => { const why = free(m.id); if (!why) take({ ...m, status: "starting" }); return { why }; });
  t.on("making", take); t.on("made", ({ id }) => at.delete(id));
  // Which books a bot took, for the librarian (runner.js reportTaken).
  t.on("book-taken", e => { if (shared.controller?.tell) shared.controller.tell("book-taken", e); else shared.librarian?.bookTaken?.(e); });
  let last, said = 0;
  const say = () => { let why = null; try { why = here(); } catch {} if (why === last && now() - said < SAY_MS * 2) return; last = why; said = now(); t.tell("busy", { why }); };
  ctx.schedule.every(LOOK_MS, say);
  return { makers: () => { for (const [id, m] of at) if (now() - m.seen > GONE_MS) at.delete(id); return [...at]; } };
}

// In a thread.
function install(ctx, { now = Date.now } = {}) {
  const s = store.create(ctx.db), live = new Map(), t = ctx.threads, info = id => ctx.bots.list().find(b => b.id === id);
  ctx.bots.onConnect((bot, b) => { live.set(b.id, bot); bot.once("end", () => { if (live.get(b.id) === bot) live.delete(b.id); }); });
  let main = { why: "the main program hasn't said yet whether the anvil is free", at: now() };
  t.on("busy", m => { main = { why: m.why, at: now() }; });
  const all = globalThis.TorikBotShared = globalThis.TorikBotShared || {}, away = st => ["farming XP", "waiting", "idle", "stopped", "failed"].includes(st);
  const view = Object.create(all, { librarian: { value: { bookTaken: e => t.tell("book-taken", e) } }, controller: { value: undefined } });
  const statusOf = m => { try { return m.view().status; } catch { return null; } };
  const maker = createMaker({ ctx, s, live, info, shared: () => view, turn: async (id, name, level) => {
    const a = await t.ask("turn", { id, name, level }, 8000); return a ? a.why : "the main program didn't say whether the anvil is free"; } });
  function makeOn(bot, id, job) {
    const run = maker.makeOn(bot, id, job), say = () => { const m = maker.makers.get(id); if (m) t.tell("making", { id, name: m.name, level: m.level, status: statusOf(m) }); };
    const timer = setInterval(say, SAY_MS); run.promise = run.promise.finally(() => { clearInterval(timer); t.tell("made", { id }); }); return run;
  }
  all.anvil = {
    version: 3, fromAfar: true, isBusy: () => false, running: () => s.running(), botId: () => s.config().botId, config: () => s.config(), lentTo: () => null,
    makeOn, combineReady: maker.combineReady,
    busyAtAnvil(forId) {
      for (const [id, m] of maker.makers) if (id !== forId && !away(statusOf(m))) return `${info(id)?.name || `bot ${id}`} is making ${m.name} books there`;
      return now() - main.at > GONE_MS ? "the main program doesn't answer" : main.why;
    }
  };
}
module.exports = { hear, install };
