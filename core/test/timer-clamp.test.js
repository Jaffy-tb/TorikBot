const test = require("node:test");
const assert = require("node:assert");
const util = require("util");
require("../src/system/timer-clamp");
test("an oversized timeout waits instead of firing at once", async () => {
  let fired = false;
  const t = setTimeout(() => { fired = true; }, 3000000000.5);
  await new Promise(r => setTimeout(r, 50));
  clearTimeout(t);
  assert.strictEqual(fired, false);
});
test("Infinity does not fire at once either", async () => {
  let fired = false;
  const t = setTimeout(() => { fired = true; }, Infinity);
  await new Promise(r => setTimeout(r, 50));
  clearTimeout(t);
  assert.strictEqual(fired, false);
});
test("normal timeouts and promisify still work", async () => {
  const sleep = util.promisify(setTimeout);
  const t0 = Date.now(); await sleep(20, "x").then(v => assert.strictEqual(v, "x"));
  assert.ok(Date.now() - t0 >= 15);
  let n = 0; const i = setInterval(() => n++, 5); await sleep(40); clearInterval(i); assert.ok(n >= 2);
});
test("the timers module hands out the clamped setTimeout", async () => {
  const timers = require("timers");
  let fired = false;
  const t = timers.setTimeout(() => { fired = true; }, 3000000000.5);
  await new Promise(r => setTimeout(r, 50));
  clearTimeout(t);
  assert.strictEqual(fired, false);
});
