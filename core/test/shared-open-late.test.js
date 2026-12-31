// rc.172: a server that stands still for a while answers a click on a chest late. The bot clicked again after
// 8 s, the server answered both, and the second window took the place of the first or stayed open (seen with a
// storage bot on 2026-12-30: nothing was sorted for 19 minutes). This server handles the bot's packets in
// order, but not while it stands still; every click that reaches it opens a new window.
const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { Vec3 } = require("vec3");
const speed = require("../src/bot/speed");
const { openChest, LATE } = require("../src/shared/open");
speed.useMode?.("exact");
const real = { ...LATE };
afterEach(() => Object.assign(LATE, real));

function world({ stallMs = 0, ignore = 0, answers = true } = {}) {
  const chest = new Vec3(100, 64, 100), bot = new EventEmitter(), c = new EventEmitter();
  let until = Date.now() + stallMs, id = 0, clicks = 0; const waiting = [], closed = [];
  const run = () => { while (Date.now() >= until && waiting.length) waiting.shift()(); };
  const packet = fn => { waiting.push(fn); setTimeout(run, Math.max(0, until - Date.now()) + 2); };
  c.write = name => { if (name === "client_command" && answers) packet(() => c.emit("statistics", { entries: [] })); };
  Object.assign(bot, {
    _client: c, currentWindow: null, inventory: { slots: [], selectedItem: null }, supportFeature: () => false,
    entity: { position: new Vec3(102.5, 64, 100.5), eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) },
    blockAt: p => p.equals(chest) ? { name: "chest", position: chest, getProperties: () => ({ type: "single", facing: "north" }), shapes: [[.0625, 0, .0625, .9375, .875, .9375]] }
      : { name: "air", position: p, shapes: [], boundingBox: "empty" },
    world: { raycast: () => null }, lookAt: async () => {}, clearControlStates() {}, pathfinder: { setGoal() {} },
    closeWindow(w) { closed.push(w.id); if (bot.currentWindow === w) bot.currentWindow = null; },
    async openContainer() {
      clicks++;
      packet(() => {
        if (ignore > 0) { ignore--; return; }
        const w = { id: ++id, slots: [], selectedItem: null }; bot.currentWindow = w;
        c.emit("open_window", { windowId: w.id }); c.emit("window_items", { windowId: w.id, items: [] }); bot.emit("windowOpen", w);
      });
      const [w] = await once(bot, "windowOpen"); w.close = () => bot.closeWindow(w); return w;
    }
  });
  return { bot, chest, closed, clicks: () => clicks, opened: () => id, stall: ms => { until = Date.now() + ms; },
    settle: (extra = 60) => new Promise(r => setTimeout(r, Math.max(0, until - Date.now()) + extra)), open: () => openChest(bot, chest) };
}

test("a click answered late is not made twice, so no second window is left open", async () => {
  const s = world({ stallMs: 9500 }), w = await s.open(); await s.settle();
  assert.equal(s.clicks(), 1); assert.equal(s.opened(), 1); assert.equal(s.bot.currentWindow, w);
  w.close(); assert.equal(s.bot.currentWindow, null);
});
test("a click the server ignored is made again", async () => {
  const s = world({ ignore: 1 }), w = await s.open();
  assert.equal(s.clicks(), 2); assert.equal(s.opened(), 1); assert.equal(s.bot.currentWindow, w);
});
test("clicked twice after all: the window of the last click is the one used", async () => {
  LATE.askMs = 300; const s = world({ stallMs: 10500 }), w = await s.open(); await s.settle();
  assert.equal(s.clicks(), 2); assert.equal(s.opened(), 2); assert.equal(s.bot.currentWindow, w); assert.equal(w.id, 2);
});
test("given up: windows that come later are closed, except one something else waits for", async () => {
  LATE.askMs = 100;
  const s = world({ stallMs: 19000 });
  await assert.rejects(s.open(), /didn't open/); assert.equal(s.clicks(), 2);
  await s.settle();
  assert.equal(s.opened(), 2); assert.equal(s.bot.currentWindow, null, "nothing left open"); assert.deepEqual([...new Set(s.closed)], [1, 2]);
  const o = world({ stallMs: 19000 });
  await assert.rejects(o.open(), /didn't open/);
  const other = once(o.bot, "windowOpen"); const [w] = await other;
  assert.equal(o.closed.includes(w.id), false, "the other waiter's window stays");
});
test("a server that never answers the question: two tries as before", async () => {
  const s = world({ ignore: 1, answers: false }), w = await s.open();
  assert.equal(s.clicks(), 2); assert.equal(s.bot.currentWindow, w);
});
