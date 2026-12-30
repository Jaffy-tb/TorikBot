// A core switch that is off at the start is logged while the database module is still loading.
// The logger then kept an empty module, and no log line was saved until the next restart.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("node:child_process");

for (const off of [false, true]) test(`log lines are saved with ${off ? "a switch off" : "every switch on"} at the start`, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "torik-log-")), env = { ...process.env, DB_PATH: path.join(dir, "t.db"), TORIKBOT_DATA_DIR: dir };
  const node = code => execFileSync(process.execPath, ["-e", code], { cwd: path.join(__dirname, ".."), env, encoding: "utf8" });
  node(`const db = require("./src/database/database"); ${off ? `db.prepare("INSERT INTO settings VALUES('core_walking_ways','off')").run();` : ""} process.exit(0)`);
  const out = node(`const db = require("./src/database/database"); require("./src/utils/logger").log("info", "still here");
    console.log("ROWS " + JSON.stringify(db.prepare("SELECT message FROM logs").all().map(r => r.message))); process.exit(0)`);
  const rows = JSON.parse(/ROWS (.*)/.exec(out)[1]);
  assert.ok(rows.includes("still here"), `saved: ${rows}`);
  if (off) assert.ok(rows.some(m => /walking_ways switched off/.test(m)), `saved: ${rows}`);
  fs.rmSync(dir, { recursive: true, force: true });
});
