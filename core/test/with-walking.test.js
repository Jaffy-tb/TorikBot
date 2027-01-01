"use strict";
// The helper for plugin tests (support/with-walking.js) really puts the shared walking into a test's bots.
const test = require("node:test"), assert = require("node:assert"), path = require("node:path"), { execFileSync } = require("node:child_process");
const HELPER = path.join(__dirname, "support/with-walking.js"), WORLD = path.join(__dirname, "support/walk-world.js");
const has = env => execFileSync(process.execPath, ["-r", HELPER, "-e", `(async () => { const { createWorld, Vec3 } = require(${JSON.stringify(WORLD)}); const w = await createWorld({ size: 3, build: b => b.fill([0, 64, 0], [3, 64, 3], "stone") }); const bot = await w.join("walker", new Vec3(1.5, 65, 1.5)); console.log("walking:" + !!bot.torikWalking); process.exit(0); })()`], { cwd: path.resolve(__dirname, "../../plugins/combat"), env: { ...process.env, ...env }, encoding: "utf8", timeout: 60000 });
test("a test's bots get the shared walking, and the plain one when asked for", () => {
  assert.match(has({ PLAIN_WALKING: "" }), /walking:true/); assert.match(has({ PLAIN_WALKING: "1" }), /walking:false/);
});
