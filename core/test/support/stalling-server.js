// A server that stands still at times, for tests of /sell hand. It handles a bot's packets (change of
// hand, statistics request) in the order they came, but not while it stands still. Commands don't wait
// in that order: they run at once with the hand the server knows, or, with late, right after a stall and
// after the packets that waited. answers: false = it never answers statistics requests.
// bot.chat has to sell what is in the hand of the bot; here it gets the server's hand for that moment.
const { EventEmitter } = require("node:events");
function stalling(bot, { answers = true, late = false } = {}) {
  const c = bot._client = new EventEmitter(), turn = bot.setQuickBarSlot, chat = bot.chat, packets = [], commands = [];
  let hand = bot.quickBarSlot, until = 0, stallNext = 0, asked = 0; const sold = [];
  const run = () => { while (Date.now() >= until && (packets.length || commands.length)) (packets.shift() || commands.shift())(); };
  const later = () => setTimeout(run, Math.max(0, until - Date.now()) + 1);
  const packet = fn => { packets.push(fn); later(); };
  setInterval(() => { if (Date.now() >= until) c.emit("packet", {}, {}); }, 20).unref();   // all the other things a server sends
  c.write = name => { if (name !== "client_command") return; asked++; if (answers) packet(() => c.emit("statistics", { entries: [] })); };
  bot.supportFeature = bot.supportFeature || (() => false);
  bot.setQuickBarSlot = n => { if (n !== bot.quickBarSlot) packet(() => { hand = n; }); turn(n); };
  bot.chat = text => {
    if (stallNext) { until = Date.now() + stallNext; stallNext = 0; }
    const command = () => {
      sold.push(bot.inventory?.slots[36 + hand]?.name ?? hand);
      const mine = bot.quickBarSlot; bot.quickBarSlot = hand; try { chat?.(text); } finally { bot.quickBarSlot = mine; }
    };
    if (late && Date.now() < until) { commands.push(command); later(); } else command();
  };
  return { sold, asked: () => asked, stall(ms) { until = Date.now() + ms; }, stallAtCommand(ms) { stallNext = ms; } };
}
module.exports = { stalling };
