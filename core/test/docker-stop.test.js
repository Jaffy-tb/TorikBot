// "docker compose up -d" cut off every bot at once. The container ran "npm start", and npm gives
// Docker's stop signal to a shell, which ends without passing it on: the program never heard that it should stop.
const test = require("node:test"), assert = require("node:assert"), fs = require("node:fs"), path = require("node:path");
const ROOT = path.join(__dirname, "..", ".."), read = f => fs.readFileSync(path.join(ROOT, f), "utf8"), skip = !fs.existsSync(path.join(ROOT, "Dockerfile"));
test("the container starts node itself, so a stop reaches it", { skip }, () => {
  const cmd = JSON.parse(read("Dockerfile").match(/^CMD (.+)$/m)[1]);
  assert.equal(cmd[0], "node"); assert.ok(fs.existsSync(path.join(ROOT, cmd[1]))); assert.equal(`${cmd.join(" ")}`, JSON.parse(read("package.json")).scripts.start);
  assert.ok(!/^\s*(command|entrypoint):/m.test(read("docker-compose.yml")));
});
test("Docker waits longer than the bots may take to leave", { skip }, () => {
  const yml = read("docker-compose.yml"), leave = Number(yml.match(/STOP_STAGGER_MAX_SECONDS: "(\d+)"/)[1]), grace = Number(yml.match(/stop_grace_period: (\d+)s/)[1]);
  assert.ok(grace >= leave + 15 + 5, `${grace} s is too short: the program itself gives up after ${leave + 15} s`);
});
