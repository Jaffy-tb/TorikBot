// Short notices between the main program and the threads that run groups of bots (threads/hub.js),
// about what every thread keeps in memory: a setting that was written, a VPN a bot uses, a bot's
// account that changed. Without threads nobody listens and tell() does nothing.
// ask() puts a question to the main program, or from there to the threads.
const { randomBytes } = require("node:crypto");
const hooks = new Map();   // kind of notice -> functions
const me = randomBytes(6).toString("hex"), answers = new Map(), asked = new Map();
let out = null, thread = false, count = 0;
const bus = module.exports = {
  // main: from a thread to the main program only, not to the other threads.
  tell(kind, data, { main = false } = {}) { if (out) out(kind, data, main); },
  on(kind, fn) { (hooks.get(kind) || hooks.set(kind, new Set()).get(kind)).add(fn); return () => hooks.get(kind)?.delete(fn); },
  hear(kind, data) { for (const fn of hooks.get(kind) || []) try { fn(data); } catch (e) { console.error(`Notice from another thread (${kind}): ${e.message}`); } },
  start(fn, { inThread = false } = {}) { out = fn; thread = inThread; },
  active: () => !!out, inThread: () => thread,
  answer(kind, fn) { answers.set(kind, fn); },
  // In a thread: the main program's answer. In the main program: the first thread's that has one. null: none in time.
  ask(kind, data, ms = 5000) {
    const n = ++count; if (!out) return Promise.resolve(null);
    return new Promise(res => { const t = setTimeout(() => { asked.delete(n); res(null); }, ms); asked.set(n, v => { clearTimeout(t); asked.delete(n); res(v ?? null); }); bus.tell("ask", { by: me, up: thread, n, kind, data }, { main: true }); });
  },
  // What a plugin gets (ctx.threads): notices and questions between its copy in the main program and those in threads.
  forPlugin: name => ({
    get several() { return !!out; }, get inThread() { return thread; },
    tell: (kind, data) => bus.tell(`${name}/${kind}`, data, { main: true }), on: (kind, fn) => bus.on(`${name}/${kind}`, fn),
    ask: (kind, data, ms) => bus.ask(`${name}/${kind}`, data, ms), answer: (kind, fn) => bus.answer(`${name}/${kind}`, fn)
  })
};
bus.on("ask", async ({ by, up, n, kind, data }) => {
  if (!!up === thread) return; let value = null; try { value = await answers.get(kind)?.(data); } catch (e) { console.error(`Question from a thread (${kind}): ${e.message}`); }
  if (up || value != null) bus.tell("answer", { by, n, value: value ?? null }, { main: true });
});
bus.on("answer", ({ by, n, value }) => { if (by === me) asked.get(n)?.(value); });
