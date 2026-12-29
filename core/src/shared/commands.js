"use strict";
// Commands a server doesn't have, or doesn't let this bot use. Remembered per bot for ten minutes, so
// that nobody waits for a teleport that won't come. Only what the server says right after one counts.
const NO_SUCH = /unknown (or incomplete )?command|command (was )?not found|no such command|(do not|don'?t|no|insufficient|lack)\b.{0,24}\bpermissions?\b|not (allowed|permitted) to (use|run|do|execute)/i;
const KEEP_MS = 10 * 60000, HEAR_MS = 5000;
const root = cmd => String(cmd || "").trim().split(/\s+/)[0].toLowerCase();
const worldOf = bot => String(bot?.game?.dimension || "").replace("minecraft:", "");
const missing = (bot, cmd) => (bot?.torikNoCommands?.get(root(cmd)) || 0) > Date.now();
// Sends it and listens. A teleport that comes through means it works after all.
function send(bot, cmd) {
  bot.chat(cmd); if (typeof bot.on !== "function") return;
  const hear = (text, position) => { if (String(position) === "chat" || !NO_SUCH.test(String(text))) return; (bot.torikNoCommands ||= new Map()).set(root(cmd), Date.now() + KEEP_MS); off(); };
  const off = () => { clearTimeout(t); bot.removeListener("messagestr", hear); }, t = setTimeout(off, HEAR_MS); t.unref?.(); bot.on("messagestr", hear);
}
module.exports = { send, missing, worldOf, NO_SUCH };
