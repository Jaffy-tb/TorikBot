// Asks one bot for its balance and pays it out. Only server messages count: player chat
// is ignored, so nobody can fake a balance by typing it.
const { findBalance, payable, formatForCommand } = require("./money");
const wait = ms => new Promise(r => setTimeout(r, ms));

function attach(bot) {
  const recent = [];   // { at, text } server messages, newest last
  const waiters = new Set();
  bot.on("messagestr", (text, position) => {
    if (position === "chat") return;
    const item = { at: Date.now(), text: String(text) };
    recent.push(item); if (recent.length > 50) recent.shift();
    for (const w of [...waiters]) w(item);
  });
  return { recent, waiters };
}

// Sends the balance command and waits for a message matching a template.
async function checkBalance(bot, feed, cfg) {
  const sentAt = Date.now();
  const seen = [];
  const result = await new Promise(resolve => {
    const timer = setTimeout(() => { feed.waiters.delete(on); resolve(null); }, cfg.replyTimeoutSeconds * 1000);
    function on(item) {
      if (item.at < sentAt) return;
      seen.push(item.text);
      const found = findBalance(item.text, cfg.balanceMessages);
      if (found) { clearTimeout(timer); feed.waiters.delete(on); resolve({ ...found, message: item.text }); }
    }
    feed.waiters.add(on);
    bot.chat(cfg.balanceCommand);
  });
  if (!result) {
    const lines = seen.slice(-5).map(t => `"${t.slice(0, 120)}"`).join(", ");
    throw new Error(`no balance message recognised after ${cfg.balanceCommand}${lines ? `. The server said: ${lines}` : " (the server sent nothing)"}`);
  }
  return result;
}

// Re-checks the balance, pays (balance - keep), capped at `cap` when given (the amount
// you confirmed), then checks the balance again to see that the money left.
async function payOut(bot, feed, cfg, { cap } = {}) {
  if (!cfg.recipient) throw new Error("choose who gets the money first");
  if (String(bot.username).toLowerCase() === cfg.recipient.toLowerCase()) return { skipped: "this bot is the recipient" };
  const before = await checkBalance(bot, feed, cfg);
  let amount = payable(before.amount, { keep: cfg.keep, whole: cfg.wholeNumbers || before.approximate, min: cfg.minimum });
  if (cap != null) amount = Math.min(amount, cap);
  if (!amount) return { skipped: `balance ${before.raw} is below the minimum`, before: before.amount };
  const sentAt = Date.now();
  bot.chat(cfg.payCommand.split("{player}").join(cfg.recipient).split("{amount}").join(formatForCommand(amount)));
  await wait(1500);
  const replies = feed.recent.filter(m => m.at >= sentAt).map(m => m.text);
  const after = await checkBalance(bot, feed, cfg).catch(() => null);
  const ok = after ? after.amount <= before.amount - amount * 0.99 || (before.approximate && after.amount < before.amount) : null;
  return { amount, before: before.amount, after: after?.amount ?? null, ok, replies: replies.slice(0, 3) };
}
module.exports = { attach, checkBalance, payOut };
