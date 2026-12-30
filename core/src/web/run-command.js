// What is typed in a bot's console on the dashboard. Plugin commands (scan, sort) and the task-queue
// movement guard only apply to a storage bot.
const botCommands = require("../bot/commands");
const movementTest = () => require("../bot/movement-test");
module.exports = ({ storages, registry, queue }) => async function runCommand(session, isStorageBot, req, res) {
  try {
    const command = String(req.body?.command || "").trim();
    if (!command) return res.status(400).json({ ok: false, error: "Enter an application control command." });
    // Slash-prefixed input is always forwarded to Minecraft, never interpreted locally.
    if (command.startsWith("/")) {
      const entry = session.sendChat(command);
      return res.json({ ok: true, message: "Minecraft command sent to the server.", entry });
    }
    const normalized = command.toLowerCase();
    // Commands added by plugins (e.g. storage's "scan" and "sort").
    const other = storages.workerFor(session.id);   // the storage bot of another storage: scan and sort mean that one
    const pluginCommand = (other?.registry || registry).commands.get(normalized);
    if (pluginCommand) {
      if (!isStorageBot && !other) return res.status(409).json({ ok: false, error: `"${normalized}" runs on the storage bot. Switch to it, or make this bot the storage bot on the Bots page.` });
      try { return res.json({ ok: true, ...(await pluginCommand(command)) }); }
      catch (err) { return res.status(err.status || 400).json({ ok: false, error: err.message }); }
    }
    const appControls = /^(help|status|stop|halt|come|say|goto)(\s|$)/i;
    if (!appControls.test(command)) {
      const entry = session.sendChat(command);
      return res.json({ ok: true, message: "Chat message sent to the Minecraft server.", entry });
    }
    if ((isStorageBot || other) && ((other?.queue || queue).busy() || movementTest().busy()) && /^(goto|come|stop|halt)(\s|$)/i.test(command)) throw new Error("Wait for the active task before issuing movement commands.");
    const result = await botCommands.execute(command, session);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
};
