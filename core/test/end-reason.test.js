"use strict";
// rc.158: a user of 1.2.1 only saw "socketClosed" on the bot's card, whatever the server had said.
const { test } = require("node:test"), assert = require("node:assert/strict"), { EventEmitter } = require("node:events"), { DatabaseSync } = require("node:sqlite");
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
stub("../src/database/database", { prepare: s => d.prepare(s), exec: s => d.exec(s) });
const lines = []; stub("../src/utils/logger", { log: (level, text, details) => lines.push({ level, text, details }), events: { on() {} } });
stub("../src/config/settings", { username: "", auth: "offline", autoStart: false, host: "127.0.0.1", port: 25565, version: "auto", authFolder: "/tmp/x", storageMinY: -64 });
let made = null; stub("mineflayer", { latestSupportedVersion: "1.99", createBot() { const b = made = new EventEmitter(); b.loadPlugin = () => {}; b.quit = b.end = () => {}; b.clearControlStates = () => {}; return b; } });
stub("../src/bot/movement-test", { install() {}, busy: () => false, stop() {} });
stub("mineflayer-pathfinder", { pathfinder() {}, Movements: class { constructor() { this.exclusionAreasStep = []; } }, goals: {} });
process.env.TORIKBOT_VPNS = "";
const { describe } = require("../src/bot/end-reason"), bots = require("../src/bot/bots");
let n = 0;
function run(auth, play) {
  lines.length = 0; const { id } = bots.add({ name: `B${++n}`, username: `bot${n}`, auth }), s = bots.get(id); s.start(); play(made); made.emit("end", "socketClosed");
  const st = s.getState(); s.stop(); return { error: st.error, texts: lines.map(l => l.text).join("\n") };
}
test("a kick: the card keeps the server's words and says what to do; the log line has them too", () => {
  const r = run("offline", b => b.emit("kicked", JSON.stringify({ text: "Failed to verify username!" }), false));
  assert.match(r.error, /^Kicked by the server: "Failed to verify username!" .*login to Microsoft/); assert.match(r.texts, /Bot kicked: Failed to verify username!/); assert.doesNotMatch(r.error, /socketClosed/);
  const part = run("microsoft", b => b.emit("kicked", { type: "compound", value: { translate: { type: "string", value: "multiplayer.disconnect.not_whitelisted" } } }, false));
  assert.match(part.error, /not_whitelisted".*ask its owner to add bot2/);
  assert.match(run("offline", b => b.emit("kicked", { type: "end" }, true)).error, /Kicked by the server: "(?!\[object)/);
});
test("an error: the first one is the cause and stays", () => {
  const r = run("offline", b => { b.emit("error", new Error("Unsupported protocol version '9999'; try updating")); b.emit("error", new Error("Cannot read properties of undefined")); });
  assert.match(r.error, /different Minecraft versions .*up to 1\.99/); assert.equal(lines.filter(l => l.level === "error").length, 1);
  const refused = run("offline", b => b.emit("error", new Error("connect ECONNREFUSED 203.0.113.7:25565"))).error; assert.match(refused, /Nothing answers .*Settings/); assert.doesNotMatch(refused, /203/);
});
test("no reason at all: says so, with the likely ones", () => {
  assert.match(run("offline", () => {}).error, /before the login and gave no reason.*real Minecraft accounts/); assert.match(run("microsoft", () => {}).error, /another Minecraft version/);
  assert.match(run("offline", b => b.emit("login")).error, /right after the login/);
});
test("a server that asks for /register or /login, and a bot without a saved password", () => {
  const says = (text, kick) => b => { b.emit("login"); b.emit("messagestr", text, "system"); if (kick) b.emit("kicked", kick, true); };
  assert.match(run("offline", says("Please register with /register <password> <password>", "Login timeout exceeded!")).error, /^Kicked by the server: "Login timeout exceeded!" .*none saved.*Auto-login on the Bots page/);
  assert.match(run("offline", says("Use /login <password>")).error, /gave no reason\..*none saved/);
  assert.doesNotMatch(run("offline", b => { b.emit("login"); b.emit("messagestr", "try /login", "chat"); b.emit("kicked", "Bye", true); }).error, /password/, "another player's words don't count");
  assert.doesNotMatch(run("offline", says("Type /lobby to leave", "Bye")).error, /password/);
  const k = o => describe({ auth: "offline", kick: "Too slow", hasPassword: true, ...o }); assert.match(k({ asked: "register" }), /isn't registered there yet/); assert.equal(k({ asked: "login" }), 'Kicked by the server: "Too slow"');
  assert.match(describe({ kick: "You are banned", asked: "login" }), /banned this account/, "the server's own reason comes first");
});
test("which words mean what", () => {
  const o = { auth: "offline", username: "Digger" }, k = kick => describe({ ...o, kick });
  for (const [said, means] of [["You are not white-listed", /add Digger/], ["You logged in from another location", /already on the server/], ["Connection throttled! Please wait before reconnecting.", /pause/], ["The server is full!", /tries again/],
    ["You are banned", /banned/], ["Outdated client! Please use 1.20.1", /different Minecraft versions/], ["Please solve the captcha", /keeps bots out/], ["VPN detected", /internet address/]]) assert.match(k(said), means, said);
  assert.equal(k("Bye"), 'Kicked by the server: "Bye"');
  assert.equal(describe({ ...o, said: "The server says the login password is wrong. Fix it on the Bots page.", reason: "socketClosed" }), "The server says the login password is wrong. Fix it on the Bots page.");
  assert.equal(describe({ ...o, reason: "No login within 120s" }), "No login within 120s");
  assert.equal(describe({ ...o, route: true, error: "Proxy one refused the connection" }), "Proxy one refused the connection");
});
