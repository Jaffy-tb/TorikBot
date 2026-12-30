// One anvil for the main program's bots and those in a thread (src/from-afar.js): whose turn it is.
const { test } = require("node:test"); const assert = require("node:assert/strict");
const { hear } = require("../src/from-afar");
function main({ several = true } = {}) {
  const on = {}, answers = {}, told = []; let ticks = [], time = 1000, busy = null;
  const ctx = { schedule: { every: (ms, fn) => ticks.push(fn) }, threads: { several, on: (k, f) => { on[k] = f; }, answer: (k, f) => { answers[k] = f; }, tell: (k, d) => told.push([k, d]) } }, books = [];
  const line = hear({ ctx, shared: { librarian: { bookTaken: e => books.push(e) } }, free: id => busy || (line.makers().some(([m]) => m !== id) ? "another bot is there" : null), here: () => busy, now: () => time });
  return { line, on, answers, told, books, tick: () => ticks.forEach(f => f()), at: t => { time = t; }, busy: v => { busy = v; } };
}
test("the first bot that asks gets the anvil, and keeps it only while its thread says so", () => {
  const m = main(); assert.deepEqual(m.answers.turn({ id: 5, name: "Fortune", level: 4 }), { why: null }); assert.deepEqual(m.answers.turn({ id: 6, name: "Fortune", level: 4 }), { why: "another bot is there" });
  assert.deepEqual(m.line.makers().map(([id, v]) => [id, v.name, v.view().status]), [[5, "Fortune", "starting"]]);
  m.at(15000); m.on.making({ id: 5, name: "Fortune", level: 4, status: "combining" }); m.at(30000); assert.equal(m.line.makers()[0][1].view().status, "combining"); m.on.made({ id: 5 }); assert.equal(m.line.makers().length, 0);
  m.answers.turn({ id: 6, name: "Fortune", level: 4 }); m.at(60000); assert.equal(m.line.makers().length, 0, "a thread that stopped doesn't keep it");
});
test("threads are told when it is taken here, and say it again so they know somebody is there", () => {
  const m = main(); m.tick(); m.tick(); assert.deepEqual(m.told, [["busy", { why: null }]]); m.busy("lent to kits"); m.tick(); assert.deepEqual(m.told.pop(), ["busy", { why: "lent to kits" }]); assert.deepEqual(m.answers.turn({ id: 5 }), { why: "lent to kits" });
  m.at(9000); m.tick(); assert.equal(m.told.length, 2); m.on["book-taken"]({ name: "Fortune" }); assert.deepEqual(m.books, [{ name: "Fortune" }]);
});
test("without threads nothing runs", () => { const m = main({ several: false }); m.tick(); assert.deepEqual([m.line.makers(), m.told, Object.keys(m.answers)], [[], [], []]); });
