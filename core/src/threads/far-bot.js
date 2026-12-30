// Stands in for a bot that another thread runs. Same functions as a session (bot/session.js): what is
// asked of it is passed on, and its state and chat come in from there. getBot() is always null, so
// whoever wants to steer the bot leaves it alone.
const { EventEmitter } = require("events");
function createFar(account, send) {
  const events = new EventEmitter();
  let stops = 0, wanted = false;
  let state = { id: account.id, name: account.name, status: "offline", enabled: false, username: account.username, vpn: account.vpn || null, vpnActive: null, authCode: null, position: null, health: null, food: null, dimension: null, error: null };
  const snapshot = () => ({ ...state }), emit = () => events.emit("state", snapshot());
  const set = patch => { state = { ...state, ...patch }; emit(); };
  return {
    id: account.id, account, events, far: true,
    getBot: () => null, getState: snapshot, stops: () => stops, wanted: () => wanted,
    start() { wanted = true; if (!state.enabled) set({ enabled: true, error: null, ...(state.status === "offline" ? { status: "connecting" } : {}) }); send("start"); return snapshot(); },
    stop() { wanted = false; stops++; set({ enabled: false, status: "offline", position: null, vpnActive: null }); send("stop"); return snapshot(); },
    connect() { send("connect"); }, disconnect() { this.stop(); },
    resetSession: () => false,   // only for whoever holds the bot itself
    update(next) { Object.assign(account, next); set({ name: account.name, username: account.username, vpn: account.vpn || null }); },
    sendChat(message) { if (state.status !== "online") throw new Error("Bot is not connected to the Minecraft server."); send("sendChat", String(message ?? "")); return { id: `${Date.now()}-far`, timestamp: new Date().toISOString(), text: String(message ?? ""), kind: "outgoing", sender: account.username, position: "outgoing" }; },
    notice(text, kind = "alert") { send("notice", String(text), kind); return null; },
    getChatHistory: () => [], clearChatHistory() { send("clearChatHistory"); },
    // From the thread that runs it.
    hear(next) { state = next; if (!next.enabled && next.refused) wanted = false; emit(); },
    lost(why) { set({ enabled: false, status: "offline", position: null, vpnActive: null, error: why }); }
  };
}
module.exports = { createFar };
