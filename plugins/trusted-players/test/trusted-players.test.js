const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const store = require("../src/store");
const watcher = require("../src/watcher");

function db() {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  return { prepare: s => d.prepare(s), exec: s => d.exec(s) };
}
function fakeBot() {
  const bot = new EventEmitter();
  bot.username = "TorikBot"; bot.chats = [];
  bot.chat = m => bot.chats.push(m);
  bot.entity = { position: { x: 0, y: 64, z: 0 } };
  return bot;
}
const wait = ms => new Promise(r => setTimeout(r, ms));

function setup() {
  const s = store.create(db());
  const bot = fakeBot(); const notes = [];
  watcher.attach(bot, { id: 1, name: "Main" }, { isTrusted: s.isTrusted, config: s.config, notify: (id, text, kind) => notes.push({ id, text, kind }), log: () => {} });
  return { s, bot, notes };
}

test("store adds, lists case-insensitively and removes", () => {
  const s = store.create(db());
  s.add("Steve", "base mate");
  assert.ok(s.isTrusted("steve"));
  s.add("STEVE");
  assert.equal(s.list().length, 1);
  assert.throws(() => s.add("bad name!"));
  s.remove("sTeVe");
  assert.ok(!s.isTrusted("Steve"));
});

test("config validates commands and messages", () => {
  const s = store.create(db());
  assert.throws(() => s.setConfig({ acceptCommand: "tpaccept" }));
  assert.throws(() => s.setConfig({ tpaMessages: ["no placeholder"] }));
  const c = s.setConfig({ tpaMessages: ["[TPA] {player} wants to come"], acceptCommand: "/tpyes {player}", alertCooldownSeconds: 9999 });
  assert.equal(c.alertCooldownSeconds, 3600);
  assert.equal(s.config().acceptCommand, "/tpyes {player}");
});

test("trusted player's tpa request is accepted once", async () => {
  const { s, bot, notes } = setup();
  s.add("Alex");
  bot.emit("messagestr", "Alex has requested to teleport to you.", "system");
  bot.emit("messagestr", "Alex has requested to teleport to you.", "system");
  await wait(500);
  assert.deepEqual(bot.chats, ["/tpaccept Alex"]);
  assert.equal(notes[0].kind, "info");
});

test("untrusted request is not accepted; deny when enabled", async () => {
  const { s, bot, notes } = setup();
  bot.emit("messagestr", "Griefer has requested to teleport to you.", "system");
  await wait(500);
  assert.deepEqual(bot.chats, []);
  assert.equal(notes[0].kind, "alert");
  s.setConfig({ denyUntrusted: true });
  bot.emit("messagestr", "Other wants to teleport to you", "system");
  await wait(500);
  assert.deepEqual(bot.chats, ["/tpdeny Other"]);
});

test("player chat cannot fake a request", async () => {
  const { s, bot } = setup();
  s.add("Alex");
  bot.emit("messagestr", "<Griefer> Alex has requested to teleport to you", "chat");
  await wait(500);
  assert.deepEqual(bot.chats, []);
});

test("render-distance alerts only for untrusted players, with cooldown", () => {
  const { s, bot, notes } = setup();
  s.add("Friend");
  bot.emit("entitySpawn", { type: "player", username: "Friend", position: { x: 10, y: 64, z: 0 } });
  bot.emit("entitySpawn", { type: "player", username: "TorikBot", position: { x: 0, y: 64, z: 0 } });
  bot.emit("entitySpawn", { type: "mob", username: undefined });
  assert.equal(notes.length, 0);
  bot.players = { Stranger: { username: "Stranger", listed: true, gamemode: 0, ping: 80 }, Another: { username: "Another", listed: true, gamemode: 0, ping: 80 }, Villy: { username: "Villy", listed: false, gamemode: 1, ping: 20 } };
  // RealisticVillagers villager: a player entity with an unlisted tab entry.
  bot.emit("entitySpawn", { type: "player", username: "Villy", position: { x: 3, y: 64, z: 0 } });
  bot.emit("entitySpawn", { type: "player", username: "abcdefghijklmnño", position: { x: 3, y: 64, z: 0 } });
  assert.equal(notes.length, 0, "fake villager players don't alert");
  // At home (Combat & safety's home): no alerts.
  globalThis.TorikBotShared = { combat: { isNearHome: () => true } };
  bot.emit("entitySpawn", { type: "player", username: "Stranger", position: { x: 30, y: 64, z: 40 } });
  assert.equal(notes.length, 0, "no alerts at home");
  delete globalThis.TorikBotShared;
  bot.emit("entitySpawn", { type: "player", username: "Stranger", position: { x: 30, y: 64, z: 40 } });
  bot.emit("entitySpawn", { type: "player", username: "Stranger", position: { x: 30, y: 64, z: 40 } });
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /Stranger entered render distance at 30, 64, 40 \(50 blocks away\)/);
  s.setConfig({ alertUntrusted: false });
  bot.emit("entitySpawn", { type: "player", username: "Another", position: { x: 1, y: 1, z: 1 } });
  assert.equal(notes.length, 1);
});

test("bots are trusted automatically and tagged; invalid names skipped; setting can turn it off", () => {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const store = require("../src/store");
  const s = store.create(db);
  s.add("Steve", "friend");
  assert.equal(s.addBots(["TorikMiner", "me@example.com", "torikminer", "Steve"]), 2);
  assert.ok(s.isTrusted("torikminer"));
  const l = s.list();
  assert.deepEqual(l.map(p => [p.name, p.bot]), [["Steve", true], ["TorikMiner", true]].sort((a, b) => a[0].localeCompare(b[0])));
  assert.equal(s.addBots(["TorikMiner"]), 0);
  s.setConfig({ autoTrustBots: false });
  assert.equal(s.addBots(["Other_Bot"]), 0);
  assert.ok(!s.isTrusted("Other_Bot"));
  const again = store.create(db);   // migration runs twice without error
  assert.equal(again.list().length, 2);
});
