"use strict";
// Blocks nobody finds a way to: one bot at a time, from another side, and in the end without it.
const { test } = require("node:test"), assert = require("node:assert/strict"), { createTough, TURN, TURNS } = require("../src/tough");
const setup = (open = 3) => { const s = { t: 1000, open }; s.x = createTough({ now: () => s.t, left: () => s.open }); return s; };
test("one bot at a time has its turn at a block nobody gets to, and the next turn is another bot's", () => {
  const s = setup(), { x } = s; assert.ok(x.may(7, "a") && x.may(7, "b")); x.begin([7], "a"); assert.ok(x.may(7, "a")); assert.equal(x.may(7, "b"), false);
  x.end([7], "a"); s.t += 100; assert.equal(x.may(7, "b"), false, "a moment later"); s.t += 4000; assert.equal(x.may(7, "a"), false, "the others first"); assert.ok(x.may(7, "b"));
  x.begin([7], "b"); assert.equal(x.may(7, "a"), false); s.t += TURN; assert.ok(x.may(7, "a"), "a turn that got stuck ends as well");
  s.t += 8000; assert.ok(x.may(7, "b"), "a bot on its own gets every turn");
});
test("the next one comes from another side, the last one from any", () => {
  const s = setup(), { x } = s, at = [4.5, 60, 4.5]; x.begin([7], "a"); x.side([7], at); assert.equal(x.tried(7, at), false, "its own turn"); x.end([7], "a");
  for (let n = 2; n <= TURNS; n++) { s.t += 5000; x.begin([7], n % 2 ? "a" : "b"); assert.equal(x.tried(7, at), n < TURNS, `turn ${n}`); assert.equal(x.tried(7, [9.5, 60, 4.5]), false); x.end([7], n % 2 ? "a" : "b"); }
});
test("after some turns it is left out, but in the middle of a build not so soon", () => {
  for (const open of [3, 900]) { const s = setup(open), { x } = s; for (let n = 1; n <= TURNS; n++) { assert.equal(x.over(7), false, `turn ${n}`); x.begin([7], n % 2 ? "a" : "b"); x.end([7], n % 2 ? "a" : "b"); s.t += 9000; }
    assert.equal(x.over(7), false, "not within a minute"); s.t += 30000; assert.equal(x.over(7), open === 3); s.t += 20 * 60000; assert.ok(x.over(7)); x.done(7); assert.equal(x.over(7), false); assert.equal(x.is(7), false); }
});
test("a block somebody did before anything went wrong never counts", () => {
  const s = setup(), { x } = s; x.begin([1, 2, 3], "a"); x.only([2], "a"); assert.deepEqual([1, 2, 3].map(x.is), [false, true, false]);
  for (let n = 0; n < 9; n++) { s.t += TURN + 9000; x.begin([2], "a"); } s.t += TURN + 9000; assert.equal(x.over(2), false, "nothing went wrong there yet");
});
test("a wall opened for a wall that was opened is where it ends", () => {
  const { x } = setup(); assert.equal(x.walls.deep([1]), 0); x.walls.opened(5, x.walls.deep([1]) + 1); x.walls.opened(6, x.walls.deep([5]) + 1); assert.equal(x.walls.deep([1, 6]), x.walls.most);
});
test("a bot on its own doesn't wait for others to have a turn", () => {
  let t = 0; const x = createTough({ now: () => t, left: () => 3, alone: () => true }); x.begin([7], "a"); x.end([7], "a"); assert.ok(x.may(7, "a"));
});
