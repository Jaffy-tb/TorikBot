// Which bot the code that is running now works for (rc.65, several storage bots).
// The queue runs every task inside run(botId, ...): connection.getBot(), cancellation and the
// plugins' per-bot journals then belong to that task's bot, so the same plugin code can run on
// several bots at once without passing a bot around. Outside a task the storage bot is meant.
const { AsyncLocalStorage } = require("async_hooks");
const meter = require("../system/load/meter");   // rc.148: and that bot's share of the processor
const als = new AsyncLocalStorage();

const store = () => als.getStore() || null;
const botId = () => store()?.botId ?? null;
// fn runs as botId; extra fields (the task's cancellation entry) travel with it.
function run(id, fn, extra = {}) { return als.run({ ...extra, botId: id == null ? null : Number(id) }, () => meter.asBot(id == null ? null : Number(id), fn)); }
// fn runs outside any task: new connections, timers and the queue loop must never inherit the
// task that happened to start them (a reconnect started from inside a task would otherwise keep
// that task's bot and cancellation forever).
function detach(fn) { return als.exit(fn); }
module.exports = { store, botId, run, detach };
