// Who looks after the endermite over an Enderman grinder, and when (lure.js). The work itself is played by a stand-in here.
const test = require("node:test"), assert = require("node:assert"), { EventEmitter } = require("node:events"), { Vec3 } = require("vec3");
const reg = require("prismarine-registry")("26.1"), planner = require("../src/planner"), loader = require("../src/loader"), { DEFAULTS, validate } = require("../src/store"), E = require("../src/endermite"), { createLures } = require("../src/lure");
const wait = ms => new Promise(r => setTimeout(r, ms));
const plan = (opts, more = {}) => { const conf = planner.validate({ site: "end", rooms: [{ type: "endgrinder", options: opts }], ...more }, planner.DEFAULTS, reg); return { conf, bp: planner.build(conf, reg) }; };

// bots: { id: { job, at } }. results: what the work gives back, one after the other.
function setup({ bots = { 1: {} }, results = [], loaderOn = true, build = {}, waits = {}, ending = false, living = null } = {}) {
  const { conf, bp } = plan({ loader: loaderOn }), store = { lure: null }, seen = [], calls = { halt: [], go: [], replan: 0, notes: [], logs: [] }, jobs = {}, live = new Map();
  let b = { ...DEFAULTS, id: 7, name: "Base", kind: "rooms", plan: conf, at: { x: 0, y: 60, z: 0 }, alone: true, done: true, agreed: true, crew: Object.keys(bots).map(Number), ...build }, plans = bp;
  const l = loader.lines(bp)[0], stock = {};
  for (const [id, x] of Object.entries(bots)) { const bot = new EventEmitter(); Object.assign(bot, { entity: { position: new Vec3(...(x.at || [500, 60, 500])) }, entities: {}, torikStorage: () => ({ stock: n => stock[n] || 0 }) }); live.set(Number(id), bot); if (x.job) (jobs[x.job] ||= { ids: new Set(), has(i) { return this.ids.has(i); }, async pause(i) { calls.halt.push(`pause ${i}`); this.ids.delete(i); }, resume(i) { calls.go.push(`resume ${i}`); this.ids.add(i); } }).ids.add(Number(id)); }
  E.createWorker = o => ({ stop() { seen.at(-1).stopped = true; }, async run({ look }) { seen.push({ id: o.id, look, name: o.name, pay: o.buy("name_tag") }); await wait(5); return results.shift() || { ok: true, name: o.name, used: 20 }; } });
  return { set living(v) { living = v; }, live, stock, seen, calls, jobs, l, store, get b() { return b; }, set b(v) { b = v; }, make() {
    return createLures({ ctx: { log: (k, t) => calls.logs.push(t), bots: { notify: (i, t) => calls.notes.push(t) }, bot: { goals: {} } }, live, info: id => ({ name: `b${id}`, state: { status: "online" } }),
      store: { set: (i, v) => (b = v), builds: () => [b], build: id => id === 7 ? b : null, lure: () => store.lure, setLure: (i, v) => { store.lure = v; }, bots: () => Object.fromEntries((build.working || []).map(i => [i, 7])), homes: () => ({}) },
      shared: () => ({ jobs }), botsOf: () => build.working || [], planOf: () => plans, originOf: () => ({ x: 0, y: 0, z: 0 }), rooms: () => l ? [{ type: "endgrinder", done: true, box: { x1: 0, x2: 200, z1: 0, z2: 200 } }] : [],
      whyNot: () => null, elsewhere: () => false, left: () => !!living && !living.length, busy: () => false, near: () => true, ending: () => ending, running: () => false, halt: id => calls.halt.push(id), go: id => calls.go.push(id), style: () => planner.styleOf(conf, reg),
      replan: async (x, had, next, change) => { calls.replan++; plans = next; b = { ...b, ...change(b) }; }, worldOf: () => null, waits: { rest: 30, settle: 1, gone: 20, ...waits } });
  } };
}
test("a bot of the crew makes one, tells it once, and leaves it be afterwards", async () => {
  const t = setup({ bots: { 1: { job: "gathering" }, 2: {} } }), L = t.make(); L.round(); assert.ok(L.has(2)); assert.ok(L.job.has(2)); assert.match(L.view(t.b).now, /^b2: /); L.round(); await wait(20);
  assert.deepEqual(t.seen.map(x => x.id), [2], "only the one with nothing to do, and once"); assert.ok(E.JOKES.includes(t.store.lure.name)); assert.equal(t.calls.notes.length, 1);
  L.round(); await wait(10); assert.equal(t.seen.length, 1); assert.equal(L.view(t.b).there, true);
});
test("gone: seen by a bot near it, and only after a moment", async () => {
  const t = setup({ bots: { 1: {} }, waits: { gone: 30 } }), L = t.make(); L.round(); await wait(15); const bot = t.live.get(1); bot.entity.position = new Vec3(t.l.end.x, t.l.end.y - 6, t.l.end.z);
  const at = new Vec3(t.l.end.x + 0.5, t.l.end.y, t.l.end.z + 0.5); bot.entities = { 5: { id: 5, name: "endermite", position: at } }; L.round(); await wait(40); L.round(); await wait(10); assert.equal(t.seen.length, 1, "it sits there");
  bot.entities = {}; L.round(); assert.equal(t.store.lure.there, true, "one look isn't enough"); await wait(40); L.round(); assert.equal(t.store.lure.there, false); await wait(15); assert.equal(t.seen.length, 2); assert.equal(t.store.lure.made, 2); assert.notEqual(t.seen[0].name, t.seen[1].name);
});
test("nobody near: once in a while one goes and looks, and makes no new one while it is there", async () => {
  const t = setup({ results: [{ ok: true, name: "X", used: 9 }, { ok: true, was: true, used: 0 }, { ok: false, used: 0 }], waits: { look: 30 } }), L = t.make(); L.round(); await wait(10); L.round(); await wait(5); assert.equal(t.seen.length, 1);
  await wait(40); L.round(); await wait(10); assert.deepEqual(t.seen.map(x => x.look), [false, true]); assert.equal(t.store.lure.made, 1); await wait(40); L.round(); await wait(10); assert.equal(t.store.lure.there, false); L.round(); await wait(10); assert.equal(t.seen.at(-1).look, false, "gone, so a new one"); assert.equal(t.store.lure.made, 2);
});
test("what is missing goes on the crew's list and is said on the page. Once it is there they go on", async () => {
  const short = { ok: false, used: 0, short: true, error: "no name tag: none is in storage", wants: [{ item: "paper", count: 1 }, { item: "anvil", count: 1, build: true }] }, t = setup({ results: [short], waits: { rest: 100000 } }), L = t.make(); L.round(); await wait(10);
  assert.deepEqual(L.wants(7), [{ item: "paper", count: 1 }]); assert.match(L.view(t.b).why, /no name tag/); L.round(); await wait(10); assert.equal(t.seen.length, 1); t.stock.paper = 3; assert.deepEqual(L.wants(7), []); L.round(); await wait(10); assert.equal(t.seen.length, 2); assert.equal(L.view(t.b).why, null);
  t.b = { ...t.b, endermite: false }; assert.deepEqual(L.wants(7), []); assert.equal(L.view(t.b).on, false);
});
test("a server where none ever appears: they stop using up pearls", async () => {
  const t = setup({ results: [1, 2, 3].map(() => ({ ok: false, used: 48, error: "48 ender pearls and no endermite yet" })), waits: { rest: 1 } }), L = t.make(); for (let k = 0; k < 3; k++) { L.round(); await wait(60); }
  assert.equal(t.seen.length, 3); assert.match(t.store.lure.why, /144 ender pearls and not one endermite/); assert.equal(t.store.lure.dry, 0);
});
test("no money is spent when the shop is off, and for a crew only after asking for a while", async () => {
  const off = setup(); off.make().round(); await wait(10); assert.deepEqual(off.seen[0].pay, { on: false });
  const on = setup({ build: { shop: true, shopLimit: 500, shopKeep: 20 } }); on.make().round(); await wait(10); assert.deepEqual(on.seen[0].pay, { on: true, now: false, most: 500, keep: 20, purpose: "building:7" });
});
test("everybody builds: nobody leaves early, at the end one does it and builds on", async () => {
  const early = setup({ bots: { 1: { job: "building" } }, build: { done: false, working: [1] } }); early.make().round(); await wait(10); assert.equal(early.seen.length, 0);
  const t = setup({ bots: { 1: { job: "building" }, 2: { job: "building" } }, build: { done: false, working: [1, 2] }, ending: true }); t.make().round(); await wait(20); assert.equal(t.seen.length, 1); assert.deepEqual(t.calls.halt, t.calls.go); assert.equal(t.calls.halt.length, 1);
});
test("the bot of the librarian hall does it when nobody is free for long, and goes back", async () => {
  const t = setup({ bots: { 1: { job: "librarian-reroll" } }, waits: { borrow: 20 } }), L = t.make(); L.round(); await wait(30); assert.equal(t.seen.length, 0); L.round(); await wait(20); assert.equal(t.seen.length, 1); assert.deepEqual([t.calls.halt, t.calls.go], [["pause 1"], ["resume 1"]]);
});
test("a bot that isn't on a crew does it only when it was chosen", async () => {
  const t = setup({ bots: { 1: {}, 4: {} }, build: { alone: false } }), L = t.make(); L.round(); await wait(10); assert.equal(t.seen.length, 0); assert.ok(L.view(t.b).noBot); t.b = { ...t.b, endermiteBot: 4 }; L.round(); await wait(10); assert.deepEqual(t.seen.map(x => x.id), [4]);
});
test("a base from before gets the loading room by itself, unless somebody said no", async () => {
  const old = o => { const t = setup({ loaderOn: false, ...o }); const r = t.b.plan.rooms[0]; if (!o?.no) t.b = { ...t.b, plan: { ...t.b.plan, rooms: [{ ...r, options: { ...r.options, loader: undefined } }] } }; return t; };
  const t = old(), L = t.make(); assert.equal(L.view(t.b).room, false); L.round(); await wait(20); assert.equal(t.calls.replan, 1); assert.equal(t.b.plan.rooms[0].options.loader, true); assert.equal(L.view(t.b).room, true);
  const no = old({ no: true }); no.make().round(); await wait(20); assert.equal(no.calls.replan, 0);
});
test("stopped in the middle: another bot can go on later", async () => {
  const t = setup({ results: [{ ok: false, used: 11, gone: true, error: "the bot left" }] }), L = t.make(); L.round(); L.forget(1); assert.ok(t.seen[0]?.stopped !== false); await wait(20); assert.ok(!L.has(1)); assert.equal(t.store.lure.dry, 11); assert.equal(t.store.lure.why, null);
});
test("the settings: names in one line, a bot by its number", () => {
  const v = x => validate(x, DEFAULTS, reg); assert.equal(v({}).endermite, true); assert.equal(v({ endermite: 0 }).endermite, false); assert.equal(v({ endermiteName: " §cBig\nBug ".padEnd(80, "x") }).endermiteName.length, 35); assert.ok(!/[§\n]/.test(v({ endermiteName: "§cBig\nBug" }).endermiteName));
  assert.equal(v({ endermiteBot: "3" }).endermiteBot, 3); assert.equal(v({ endermiteBot: "" }).endermiteBot, null); assert.throws(() => v({ endermiteBot: "x" })); assert.ok(E.JOKES.every(n => E.clean(n) === n && n.length <= E.NAME_MAX)); assert.notEqual(E.joke(E.JOKES[0]), E.JOKES[0]);
});
test("a base nobody lives at any more: no room, no work, and one that was planned is put off until somebody does", async () => {
  const t = setup({ loaderOn: false, living: [] }); t.b = { ...t.b, plan: { ...t.b.plan, rooms: t.b.plan.rooms.map(r => ({ ...r, options: { ...r.options, loader: undefined } })) } }; const L = t.make(); L.round(); await wait(10); assert.equal(t.calls.replan, 0); assert.equal(t.seen.length, 0); assert.equal(t.b.done, true); assert.equal(L.view(t.b).left, true); t.living = [1]; L.round(); await wait(10); assert.equal(t.calls.replan, 1, "somebody lives there again");
  const u = setup({ living: [], build: { done: false } }), K = u.make(); K.round(); await wait(10); assert.equal(u.b.done, true, "finished again"); assert.equal(u.seen.length, 0); assert.equal(K.view(u.b).room, false); K.round(); assert.equal(u.calls.logs.length, 1, "said once");
  u.living = [1]; K.round(); assert.equal(u.b.done, false, "bots live there again"); assert.equal(K.view(u.b).room, true);
  // Asked for on the page, or bots at work on it, or another room to be built: left alone.
  for (const more of [{ working: [1] }, { sooner: [3] }, { crew: null }]) { const x = setup({ living: [], build: { done: false, ...more } }); x.make().round(); await wait(5); assert.equal(x.b.done, false, JSON.stringify(more)); }
  const v = setup({ living: [], build: { done: true, loaderLater: true } }), M = v.make(); await M.addRoom(v.b, true); M.round(); assert.equal(v.b.done, false);
});
