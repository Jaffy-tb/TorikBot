const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { parseAmount, findBalance, payable } = require("../src/money");
const bank = require("../src/bank");
const { DEFAULTS } = require("../src/store");

test("parses money formats", () => {
  assert.equal(parseAmount("$1,234.56"), 1234.56);
  assert.equal(parseAmount("1.2k"), 1200);
  assert.equal(parseAmount("3.5M"), 3500000);
  assert.equal(parseAmount("€ 42"), 42);
  assert.equal(parseAmount("lots"), null);
  assert.deepEqual(findBalance("Balance: $12,345.67", DEFAULTS.balanceMessages).amount, 12345.67);
  assert.equal(findBalance("Your balance is 1.5k", DEFAULTS.balanceMessages).approximate, true);
  assert.equal(findBalance("Welcome to the server", DEFAULTS.balanceMessages), null);
});

test("payable keeps a reserve and rounds down", () => {
  assert.equal(payable(1234.56, { keep: 0, whole: true, min: 1 }), 1234);
  assert.equal(payable(1234.56, { keep: 0, whole: false, min: 1 }), 1234.56);
  assert.equal(payable(100, { keep: 50, whole: true, min: 1 }), 50);
  assert.equal(payable(0.5, { keep: 0, whole: true, min: 1 }), 0);
});

// A fake server: /bal answers "Balance: $X" as a system message; /pay moves money.
function fakeBot(balance, { payWorks = true, username = "Alt1" } = {}) {
  const bot = new EventEmitter(); bot.username = username; bot.sent = [];
  bot.chat = msg => {
    bot.sent.push(msg);
    setTimeout(() => {
      if (msg === "/bal") bot.emit("messagestr", "Balance: $" + balance.toLocaleString("en-US"), "system");
      const m = /^\/pay (\w+) ([\d.]+)$/.exec(msg);
      if (m) {
        if (payWorks) { balance -= Number(m[2]); bot.emit("messagestr", "$" + m[2] + " has been sent to " + m[1] + ".", "system"); }
        else bot.emit("messagestr", "You do not have enough money.", "system");
      }
    }, 20);
  };
  return bot;
}
const cfg = over => ({ ...DEFAULTS, replyTimeoutSeconds: 2, recipient: "Alex", ...over });

test("reads the balance from the server reply", async () => {
  const bot = fakeBot(5321.5); const feed = bank.attach(bot);
  const r = await bank.checkBalance(bot, feed, cfg());
  assert.equal(r.amount, 5321.5);
});

test("player chat can't fake a balance", async () => {
  const bot = fakeBot(0);
  bot.chat = msg => { bot.sent.push(msg); setTimeout(() => bot.emit("messagestr", "<Griefer> Balance: $999999", "chat"), 10); };
  const feed = bank.attach(bot);
  await assert.rejects(bank.checkBalance(bot, feed, cfg()), /no balance message recognised/);
});

test("unrecognised reply is reported with what the server said", async () => {
  const bot = new EventEmitter(); bot.username = "A";
  bot.chat = () => setTimeout(() => bot.emit("messagestr", "Coins: 55", "system"), 10);
  await assert.rejects(bank.checkBalance(bot, bank.attach(bot), cfg()), /The server said: "Coins: 55"/);
});

test("pays the balance and confirms it left", async () => {
  const bot = fakeBot(1234.56); const feed = bank.attach(bot);
  const r = await bank.payOut(bot, feed, cfg());
  assert.equal(r.amount, 1234); assert.equal(r.ok, true); assert.equal(r.after, 0.56);
  assert.ok(bot.sent.includes("/pay Alex 1234"));
});

test("never pays more than the confirmed amount", async () => {
  const bot = fakeBot(5000);
  const r = await bank.payOut(bot, bank.attach(bot), cfg(), { cap: 1200 });
  assert.equal(r.amount, 1200);
});

test("a payment that doesn't go through is flagged", async () => {
  const bot = fakeBot(800, { payWorks: false });
  const r = await bank.payOut(bot, bank.attach(bot), cfg());
  assert.equal(r.ok, false); assert.match(r.replies.join(), /enough money/);
});

test("skips the recipient's own account and tiny balances", async () => {
  const self = fakeBot(500, { username: "alex" });
  let r = await bank.payOut(self, bank.attach(self), cfg());
  assert.match(r.skipped, /recipient/);
  const bot = fakeBot(0.4);
  r = await bank.payOut(bot, bank.attach(bot), cfg());
  assert.match(r.skipped, /below the minimum/);
});
