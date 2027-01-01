"use strict";
// Plugin tests with the bots walking as they do in the program: every bot a test makes gets the shared walking,
// the route fixes and the catching of falls, as session.js installs them. Without it a plugin's own test bots have
// the plain mineflayer-pathfinder. From a plugin's folder:
//   node -r ../../core/test/support/with-walking.js --test --test-force-exit test/*.test.js
// PLAIN_WALKING=1 leaves it out, to compare. WALKING_LOG=<file> gets a line for each bot that has it: no lines, no
// walking in those tests (some make no bot with a pathfinder).
const path = require("node:path"), fs = require("node:fs"), pf = require("mineflayer-pathfinder");
const bots = name => require(path.join(__dirname, "../../src/bot", name));
if (process.env.PLAIN_WALKING !== "1" && !pf.pathfinder.torikTest) {
  const plain = pf.pathfinder;
  pf.pathfinder = function (bot, options) {
    plain(bot, options);
    for (const name of ["route-resets", "walking", "catch"]) bots(name).install(bot);   // an error here has to fail the test
    if (process.env.WALKING_LOG) fs.appendFileSync(process.env.WALKING_LOG, `${path.basename(process.cwd())}/${path.basename(process.argv[1] || "")}\n`);
  };
  pf.pathfinder.torikTest = true;
}
