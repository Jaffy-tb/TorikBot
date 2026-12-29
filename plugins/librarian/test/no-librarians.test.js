// Nobody to trade with: the error names the real reason and is the same text every time (1.4.32).
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { noLibrarians } = require("../src/runner");
const hall = new Vec3(12, 64, 12);

test("a hall the bot couldn't walk to is reported as that, not as missing librarians", () => {
  const e = noLibrarians({ hall, center: hall, radius: 32, away: 12, walkError: "No path to the goal!" });
  assert.match(e.message, /^Couldn't get to the villager hall at .*: No path to the goal!$/);
});
test("at the hall without librarians: no list of what stands around, so reports stay one problem", () => {
  for (const walkError of [null, "stopped"]) {
    const e = noLibrarians({ hall, center: hall, radius: 32, away: 2, walkError });
    assert.match(e.message, /^No librarians within 32 blocks of /); assert.doesNotMatch(e.message, /sees|Set hall spot/);
  }
});
test("no hall spot set: says how to set one", () => {
  assert.match(noLibrarians({ hall: null, center: hall, radius: 32 }).message, /Set hall spot here/);
});
