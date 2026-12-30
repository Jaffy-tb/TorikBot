// The memory warning goes by the low points between clean-ups, not by single peaks (rc.141).
const test = require("node:test");
const assert = require("node:assert");
const { createWatch, WINDOW, REPEAT_MS } = require("../src/system/memory-watch");
const MB = 1048576;
function setup(limit = 4000) {
  const said = []; let t = 0;
  const check = createWatch({ limit: limit * MB, warn: m => said.push(m), now: () => t });
  return { said, run: (...heaps) => { for (const h of heaps) { t += 60000; check({ heapUsed: h * MB, rss: (h + 900) * MB }); } }, skip: ms => { t += ms; } };
}
const times = (n, v) => Array(n).fill(v);

test("high peaks that fall back are no reason for a warning", () => {
  const w = setup();
  for (let i = 0; i < 12; i++) w.run(600, 1700, 3500, 3600, 800);
  assert.deepStrictEqual(w.said, []);
});
test("memory that stays near the limit gives one warning with the low point", () => {
  const w = setup();
  w.run(...times(WINDOW - 1, 3500)); assert.strictEqual(w.said.length, 0);
  w.run(3200, ...times(60, 3500));
  assert.strictEqual(w.said.length, 1);
  assert.match(w.said[0], /^\[memory\] .*at least 3200 of 4000 MB in use for 10 minutes/);
});
test("it warns again after a while, or after it had gone down", () => {
  const w = setup();
  w.run(...times(WINDOW, 3500)); w.skip(REPEAT_MS); w.run(3500); assert.strictEqual(w.said.length, 2);
  w.run(500, ...times(WINDOW, 3500)); assert.strictEqual(w.said.length, 3);
});
test("a smaller limit counts too", () => {
  const w = setup(1000); w.run(...times(WINDOW, 900)); assert.strictEqual(w.said.length, 1);
});
