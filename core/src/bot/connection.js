// The storage bot's connection. The task queue, navigation and plugins act
// through this module, so they always work with whichever bot is currently the
// storage bot (chosen on the Bots page). Other bots are reached via bots.js.
const { EventEmitter } = require("events");
const { goals } = require("./session");
const bots = require("./bots");

const events = new EventEmitter();   // "state", "chat", "chat-cleared" for the storage bot only
const NO_BOT = { id: null, name: null, status: "needs_configuration", enabled: false, username: "", vpn: null, authCode: null, position: null, health: null, food: null, dimension: null, error: "Add a bot on the Bots page." };

const context = require("../tasks/context");
// rc.65: inside a task this is the bot running that task (a storage helper too); anywhere else
// the storage bot.
const current = () => { const id = context.botId(); return id != null ? bots.get(id) : bots.storageBot(); };
// The bot id the calling code works for, and a way to run code as another storage bot.
const botId = () => context.botId() ?? bots.storageBotId();
const runAs = (id, fn) => context.run(id, fn);
bots.events.on("state", state => { if (state.id === bots.storageBotId()) events.emit("state", state); });
bots.events.on("chat", (id, entry) => { if (id === bots.storageBotId()) events.emit("chat", entry); });
bots.events.on("chat-cleared", id => { if (id === bots.storageBotId()) events.emit("chat-cleared"); });
bots.events.on("storage-bot", () => { events.emit("state", getState()); events.emit("chat-cleared"); });

function getBot() { return current()?.getBot() || null; }
function getState() { return current()?.getState() || { ...NO_BOT }; }
function start() { return current()?.start() || { ...NO_BOT }; }
function stop() { return current()?.stop() || { ...NO_BOT }; }
function connect() { current()?.connect(); }
function sendChat(message) { const s = current(); if (!s) throw new Error(NO_BOT.error); return s.sendChat(message); }
function getChatHistory() { return current()?.getChatHistory() || []; }
function clearChatHistory() { current()?.clearChatHistory(); }
// Ends whichever session owns this Mineflayer bot (normally the storage bot).
function resetSession(bot, reason) {
  for (const b of bots.list()) { const s = bots.get(b.id); if (s.getBot() === bot) return s.resetSession(bot, reason); }
  return false;
}
function disconnect(options) { return bots.stopAll(options); }
function autoStart() { return bots.autoStart(); }

module.exports = { botId, runAs, resetSession, connect, start, stop, getBot, getState, getChatHistory, clearChatHistory, sendChat, disconnect, autoStart, events, goals };
