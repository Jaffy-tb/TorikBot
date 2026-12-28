"use strict";
// rc.98: nothing a bot sends carries coordinates, and console commands typed into the chat are refused.
const path = require("path"), os = require("os");
process.env.DB_PATH = process.env.DB_PATH || path.join(os.tmpdir(), `chat-guard-${process.pid}.db`);
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const guard = require("../src/bot/chat-guard");

// Made-up numbers.
const X = -3141592, Y = 70, Z = 2718281;

// A bot with Mineflayer's shape: chat and whisper both end in the client's chat packets.
function fakeBot({ chat = true } = {}) {
  const bot = new EventEmitter();
  bot.username = "TestBot";
  bot.packets = [];
  bot._client = { write(name, params) { bot.packets.push([name, params]); } };
  const send = m => bot._client.write(m.startsWith("/") ? "chat_command" : "chat_message", m.startsWith("/") ? { command: m.slice(1) } : { message: m });
  bot.raw = send;
  if (chat) { bot.chat = m => send(m); bot.whisper = (u, m) => send(`/tell ${u} ${m}`); }
  return bot;
}
const texts = bot => bot.packets.map(([n, p]) => n === "chat_message" ? p.message : `/${p.command}`);
function setup() { const bot = fakeBot(), logs = []; guard.install(bot, { log: (level, msg) => logs.push({ level, msg }) }); return { bot, logs }; }

test("the 06:00:39 case: plain \"goto x y z\" is never sent, from any route, and is logged as an error", () => {
  const { bot, logs } = setup();
  const line = `goto ${X} ${Y} ${Z}`;
  bot.chat(line);
  assert.deepStrictEqual(bot.packets, [], "bot.chat sent nothing");
  bot._client.write("chat_message", { message: line });
  assert.deepStrictEqual(bot.packets, [], "a chat packet written directly is dropped too");
  assert.strictEqual(logs.length, 2);
  for (const l of logs) {
    assert.strictEqual(l.level, "error");
    assert.match(l.msg, /^Chat guard: refused plain chat that starts like the TorikBot console command "goto"/);
    assert.ok(!l.msg.includes("3141592") && !l.msg.includes("2718281"), "the numbers are masked in the log");
  }
  assert.match(logs[0].msg, /via bot\.chat, from (core\/)?test\/chat-guard\.test\.js:\d+/);
  // The dashboard's chat routes answer with the reason (status 400), so nothing reads "sent".
  assert.throws(() => guard.assertAllowed(line, () => {}, bot), e => e.status === 400 && e.code === "CHAT_GUARD" && /console/.test(e.message));
  // Without the word "goto" it is still three numbers in a row.
  assert.ok(guard.verdict(`${X} ${Y} ${Z}`));
});

test("the server commands the bots use still go out unchanged", () => {
  const { bot, logs } = setup();
  const ok = ["/home", "/home base", "/sethome", "/rtp", "/rtp world", "/spawn", "/sell hand", "/trash", "/warp afk", "/bal",
    "/tpaccept Steve_01", "/tpdeny Alex_02", "/pay Alex 150000", "/pay Alex 1,500,000", "/pay Alex 1234.50",
    "/login hunter2-12345 1 2 3", "/register s3cret99999 s3cret99999", "/msg Stranger hi there", "hello everyone", "gg", "I have 64 diamonds"];
  for (const c of ok) bot.chat(c);
  assert.deepStrictEqual(texts(bot), ok);
  assert.deepStrictEqual(logs, []);
  for (const c of ok) assert.strictEqual(guard.verdict(c), null, c);
  assert.doesNotThrow(() => guard.assertAllowed("/home", () => {}, bot));
});

test("public chat with coordinates is refused however it is written", () => {
  const { bot, logs } = setup();
  const bad = [`base at ${X} ${Y} ${Z}`, `${X}, ${Y}, ${Z}`, `x: ${X} z: ${Z}`, `X=${X} Y=${Y}`, `(${X}/${Y}/${Z})`, `${X} ${Z}`,
    "at 3,141,592 70 2,718,281", "\uff13\uff11\uff14\uff11\uff15\uff19\uff12 \uff17\uff10 \uff12\uff17\uff11\uff18\uff12\uff18\uff11",
    `\u00a7a${X} \u00a7b${Y} \u00a7c${Z}`, "-314\u200b1592 70 271\u200b8281", "\u22123141592 70 2718281", "1.5 64.0 -3.25",
    `come to ${X} ${Z}`, `-3141592,070,2718281`];
  for (const m of bad) { assert.ok(guard.verdict(m), m); bot.chat(m); }
  assert.deepStrictEqual(bot.packets, []);
  assert.strictEqual(logs.length, bad.length);
});

test("whispers: only trusted players may be sent coordinates", () => {
  const db = require("../src/database/database");
  db.exec("CREATE TABLE IF NOT EXISTS trusted_players (name TEXT PRIMARY KEY COLLATE NOCASE, note TEXT, added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, is_bot INTEGER NOT NULL DEFAULT 0)");
  db.prepare("INSERT OR IGNORE INTO trusted_players (name) VALUES (?)").run("TrustedFriend");
  guard._resetTrusted();
  const { bot, logs } = setup();
  bot.whisper("Stranger", `${X} ${Y} ${Z}`);
  bot.chat(`/msg Stranger come to ${X} ${Z}`);
  bot.chat(`/r ${X} ${Y} ${Z}`);
  bot.chat(`/minecraft:tell Stranger ${X} ${Y} ${Z}`);
  bot.chat(`/tell @a ${X} ${Y} ${Z}`);
  bot.chat(`/me is at ${X} ${Y} ${Z}`);
  bot.chat(`/say ${X} ${Y} ${Z}`);
  bot.chat(`/g ${X} ${Z}`);
  bot.chat(`/mail send Stranger ${X} ${Y} ${Z}`);
  assert.deepStrictEqual(bot.packets, []);
  assert.strictEqual(logs.length, 9);
  assert.match(logs[0].msg, /a whisper to Stranger, who isn't a trusted player/);
  bot.whisper("TrustedFriend", `${X} ${Y} ${Z}`);
  bot.chat(`/msg trustedfriend x ${X} z ${Z}`);
  assert.deepStrictEqual(texts(bot), [`/tell TrustedFriend ${X} ${Y} ${Z}`, `/msg trustedfriend x ${X} z ${Z}`]);
  assert.strictEqual(logs.length, 9);
});

test("other commands: no x y z, but amounts and names with digits pass", () => {
  const { bot, logs } = setup();
  bot.chat(`/sometp ${X} ${Y} ${Z}`);
  bot.chat(`/whatever x ${X} z ${Z}`);
  assert.deepStrictEqual(bot.packets, []);
  bot.chat("/pay Steve_01 250000");
  bot.chat("/tpaccept Player12345");
  assert.deepStrictEqual(texts(bot), ["/pay Steve_01 250000", "/tpaccept Player12345"]);
  assert.strictEqual(logs.length, 2);
});

test("plain chat that starts like a console command is refused; other chat is not", () => {
  const { bot, logs } = setup();
  for (const m of ["come", "come here", "stop", "Halt!", "say hello", "status", "help me", "GOTO home"]) bot.chat(m);
  guard.setConsoleWords(() => new Map([["scan", () => {}]]).keys());
  bot.chat("scan now");
  bot.chat("scanning is fun");
  bot.chat("welcome back");
  guard.setConsoleWords(() => []);
  assert.deepStrictEqual(texts(bot), ["scanning is fun", "welcome back"]);
  assert.strictEqual(logs.length, 9);
});

test("the client backstop catches what goes around bot.chat, and leaves every other packet alone", () => {
  const { bot, logs } = setup();
  bot._client.write("chat_message", { message: `${X} ${Y} ${Z}` });
  bot._client.write("chat_command", { command: `msg Stranger ${X} ${Y} ${Z}` });
  bot._client.write("chat_command_signed", { command: `tp ${X} ${Y} ${Z}` });
  bot._client.write("chat", { message: `x ${X} z ${Z}` });
  assert.deepStrictEqual(bot.packets, []);
  const pos = { x: X, y: Y, z: Z, onGround: true };
  bot._client.write("position", pos);
  bot._client.write("chat_command", { command: "home" });
  assert.strictEqual(bot.packets[0][1], pos, "other packets pass untouched");
  assert.deepStrictEqual(bot.packets[1], ["chat_command", { command: "home" }]);
  assert.strictEqual(logs.length, 4);
  assert.match(logs[0].msg, /via chat_message packet/);
  // minecraft-protocol's client.chat (attached at login) is checked before it touches its counters.
  let ran = 0;
  bot._client.chat = () => { ran++; };
  bot.emit("login");
  bot._client.chat(`${X} ${Y} ${Z}`);
  bot._client.chat("/rtp");
  assert.strictEqual(ran, 1);
  assert.strictEqual(logs.length, 5);
});

test("install: chat is wrapped once, when Mineflayer makes it, and stays under plugins' wrappers", () => {
  const bot = fakeBot({ chat: false }), logs = [];
  guard.install(bot, { log: (level, msg) => logs.push({ level, msg }) });
  bot.chat = m => bot.raw(m); bot.whisper = (u, m) => bot.raw(`/tell ${u} ${m}`);
  bot.emit("inject_allowed");
  bot.chat(`${X} ${Y} ${Z}`);
  assert.deepStrictEqual(bot.packets, []);
  // A plugin wraps chat at spawn (Combat & safety does): the guard isn't added a second time.
  const inner = bot.chat; bot.chat = function (m) { return inner.call(this, m); };
  // write-batch style: a wrapper over the client's write after the guard; checked again at login.
  const w = bot._client.write; bot._client.write = function (...a) { return w.apply(this, a); };
  bot.emit("spawn"); bot.emit("login");
  bot.chat(`${X} ${Y} ${Z}`);
  bot._client.write("chat_message", { message: `${X} ${Y} ${Z}` });
  assert.deepStrictEqual(bot.packets, []);
  assert.strictEqual(logs.length, 3, "one error per refused message");
  bot.chat("/home");
  assert.deepStrictEqual(texts(bot), ["/home"]);
});
