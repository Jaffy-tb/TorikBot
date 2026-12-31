// "Has the server done everything sent so far?" The server handles a bot's packets in the order they
// came, and it answers a statistics request, so once that answer is here everything sent before it has
// been handled. (Mineflayer checks creative-mode slots the same way.) Chat commands don't wait in that
// order: hands.js uses this before /sell hand, the Storage plugin after its clicks (via ctx.lib).
// One list per connection, whoever asks: an answer belongs to the oldest request, and a request that
// timed out keeps its place, so a late answer is never taken for a newer request's.
const LOST_MS = 30000;   // an answer this late never comes any more
const lists = new WeakMap();
const isRequest = p => !!p && (p.actionId === "request_stats" || p.actionId === 1 || p.payload === 1);

// The connection's list: replies = answers so far, off = it stopped answering (two in a row missing).
function of(c) {
  let s = lists.get(c); if (s) return s;
  s = { q: [], next: null, replies: 0, dry: 0, off: false };
  lists.set(c, s);
  const sent = () => {
    const e = s.next || { done: null, at: Date.now() }; s.next = null;
    while (s.q.length && !s.q[0].done && Date.now() - s.q[0].at > LOST_MS) s.q.shift();
    s.q.push(e);
  };
  const write = c.write;
  c.write = function (name, params, ...rest) { if (name === "client_command" && isRequest(params)) sent(); return write.call(this, name, params, ...rest); };
  // Any answer, also a late one, shows that the server does answer.
  c.on("statistics", () => { s.replies++; s.dry = 0; s.off = false; s.q.shift()?.done?.(true); });
  return s;
}
// From the start of the connection, so that no request goes uncounted (bot/session.js).
const install = bot => { if (can(bot)) of(bot._client); };
const can = bot => typeof bot?._client?.write === "function" && typeof bot._client.on === "function";

// Resolves true once the server has answered, false after ms (firstMs until the connection's first answer).
function ask(bot, ms, { firstMs = ms } = {}) {
  const c = bot._client, s = of(c);
  return new Promise(res => {
    const e = { done: null, at: Date.now() }, before = s.replies; let t = null;
    e.done = ok => { e.done = null; clearTimeout(t); res(ok); };
    s.next = e;
    try { c.write("client_command", bot.supportFeature?.("respawnIsPayload") ? { payload: 1 } : { actionId: "request_stats" }); }
    catch { s.next = null; s.q = s.q.filter(x => x !== e); e.done?.(false); return; }
    if (e.done) t = setTimeout(() => {
      e.done = null;
      if (s.replies === before && ++s.dry >= 2) s.off = true;
      res(false);
    }, Math.max(1, s.replies ? ms : Math.min(ms, firstMs)));
  });
}
// The same question for code that can go on without an answer: false at once when this server never
// answers, or for a bot that can't ask.
async function caughtUp(bot, ms) {
  if (!can(bot) || of(bot._client).off) return false;
  try { return await ask(bot, ms, { firstMs: Math.min(ms, 2000) }); } catch { return false; }
}
module.exports = { ask, of, can, install, caughtUp };
