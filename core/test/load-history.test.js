"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const meter = require("../src/system/load/meter");
const { createHistory } = require("../src/system/load/history");
const { createMachine } = require("../src/system/load/machine");
const { describe, findings } = require("../src/system/load/advice");
before(() => meter.start()); after(() => meter.stop());
const wait = ms => new Promise(r => setTimeout(r, ms));
function work(ms) { const end = performance.now() + ms; while (performance.now() < end); }

test("a stand-still is written down with whose work it was, and the last minute adds up", { timeout: 20000 }, async () => {
  const h = createHistory(); h.start();
  try {
    await wait(300);
    meter.forBot(1, () => setTimeout(() => meter.forPart("plugin:slow", () => work(700)), 1));
    const t = setInterval(() => meter.forBot(2, () => work(10)), 100);
    await wait(5600); clearInterval(t);
    const r = h.report(1);
    const f = r.freezes.find(x => x.who[0]?.part === "plugin:slow");
    assert.ok(f, JSON.stringify(r.freezes)); assert.equal(f.who[0].bot, 1); assert.ok(f.ms >= 500 && f.ms < 1500, String(f.ms)); assert.equal(f.cause, "work");
    assert.equal(r.bots.length, 2);
    const [a, b] = [r.bots.find(x => x.id === 1), r.bots.find(x => x.id === 2)];
    assert.ok(a.share > 0.1 && a.share < 0.2, `bot 1: ${a.share}`); assert.ok(b.share > 0.05 && b.share < 0.13, `bot 2: ${b.share}`);
    assert.ok(r.busy >= a.share + b.share - 0.01 && r.busy < 0.6, `busy ${r.busy}`);
    assert.ok(r.late >= 500 && r.memory.rssMb > 0 && r.machine.memory.totalMb > 0 && r.machine.cores.length > 0 && r.line.length === 1);
    assert.equal(JSON.parse(JSON.stringify(r)).bots.length, 2, "plain data");
  } finally { h.stop(); }
});
test("a stand-still the program didn't work in isn't blamed on a bot", { timeout: 10000 }, async () => {
  const h = createHistory(); h.start();
  try {
    await wait(250);
    meter.forBot(3, () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600));   // stuck without using the processor
    await wait(300);
    const f = h.report(1).freezes.at(-1);
    assert.equal(f.cause, "computer"); assert.deepEqual(f.who, []);
  } finally { h.stop(); }
});
test("the computer's cores and a container's own memory limit", () => {
  let n = 0; const times = [[{ user: 0, idle: 0 }, { user: 0, idle: 0 }], [{ user: 75, idle: 25 }, { user: 0, idle: 100 }]];
  const m = createMachine({ cpus: () => times[n++].map(t => ({ times: t })), total: () => 8 * 2 ** 30, free: () => 2 ** 30, limit: () => 2 * 2 ** 30, available: () => 2 ** 29 });
  assert.equal(m.cores(), null); assert.deepEqual(m.cores(), [0.75, 0]);
  assert.deepEqual(m.memory(), { totalMb: 8192, freeMb: 512, limitMb: 2048 });
});

const report = extra => ({ name: null, measuring: true, busy: 0.2, cpu: 0.2, cleaning: 0, bots: [], shared: [], plugins: [], freezes: [], memory: { heapMb: 100, heapLimitMb: 4000 }, machine: { cores: [0.1, 0.1], memory: { totalMb: 8000, freeMb: 4000 } }, ...extra });
const bot = (name, share, part) => ({ id: 1, name, share, parts: [{ part, share, ...describe(part) }] });
test("the words: quiet, full, a heavy bot, a check that is for no single bot, stand-stills, other programs", () => {
  assert.deepEqual(findings(report()), [{ level: "good", text: "Nothing is slow: TorikBot is busy 20% of the time." }]);
  const heavy = { part: "plugin:reroll", share: 0.25, ...describe("plugin:reroll", () => "Librarian reroll") };
  const l = findings(report({ busy: 0.95, bots: [bot("Digger", 0.3, "routes")], plugins: [heavy], shared: [heavy], freezes: [{ at: 1, ms: 3200, by: "Digger: the Kits plugin" }] }));
  const text = l.map(f => f.text).join("\n");
  assert.equal(l[0].level, "bad");
  for (const want of [/at its limit: it is busy 95%/, /Digger uses the most, 30% of a core: mostly searching for a way/, /Librarian reroll plugin uses 25% of a core over all bots\. Most of that is not for any single bot/, /stood still for a second or more once, 3\.2 s at the longest \(Digger: the Kits plugin\)/]) assert.match(text, want);
  assert.match(findings(report({ machine: { cores: [1, 0.9], memory: { totalMb: 8000, freeMb: 100 } } })).map(f => f.text).join(" "), /95% in use over all its cores\. Most of that is other programs\..*only 100 MB of memory left/);
  assert.match(findings(report({ measuring: false }))[0].text, /switched off/);
});
