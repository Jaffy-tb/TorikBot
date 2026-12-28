const { goals } = require("mineflayer-pathfinder");
const { log } = require("../utils/logger");

// Manual navigation, tracked per Mineflayer bot so every account can be steered.
const manual = new Map();
// Without an argument: is the storage bot being steered by hand? (blocks the task queue)
function isNavigating(bot=require("./connection").getBot()){return !!bot&&manual.has(bot);}
function startNavigation(bot,goal){
 if(manual.has(bot))throw Error('Manual navigation already running; use Stop moving first');
 const run={bot};manual.set(bot,run);
 const timeout=setTimeout(()=>{if(manual.get(bot)===run){manual.delete(bot);bot.pathfinder.setGoal(null);bot.clearControlStates();log("warn","Manual navigation timed out");}},45000);
 Promise.resolve().then(()=>{if(manual.get(bot)===run)return bot.pathfinder.goto(goal);}).catch(e=>log('warn','Manual navigation ended',{error:e.message})).finally(()=>{clearTimeout(timeout);if(manual.get(bot)===run){manual.delete(bot);bot.pathfinder.setGoal(null);bot.clearControlStates();}});
}
function stopNavigation(bot){manual.delete(bot);bot.pathfinder.setGoal(null);bot.clearControlStates();}

function helpText() {
  return [
    "Available commands:",
    "help — show this command list",
    "status — show connection and position",
    "stop — stop current movement (does not disconnect)",
    "come — walk toward the bot owner (Settings → General), or the nearest visible player",
    "goto <x> <y> <z> — walk to coordinates",
    "say <message> — send a normal in-game chat message"
  ].join("\n");
}

// session: the bot to command (defaults to the storage bot).
async function execute(commandText, session = require("./connection")) {
  const input = String(commandText || "").trim();
  if (!input) throw new Error("Enter a command. Type help to see available commands.");
  const [command, ...args] = input.split(/\s+/);
  const name = command.toLowerCase();
  const bot = session.getBot();

  if (name === "help") return { message: helpText() };
  if (name === "status") {
    const s = session.getState();
    return { message: `Bot ${s.status}${s.position ? ` at ${s.position.x.toFixed(1)}, ${s.position.y.toFixed(1)}, ${s.position.z.toFixed(1)}` : ""}.` };
  }
  if (!bot || !bot.entity) throw new Error("Bot is not connected to the world.");
  if (name === "stop" || name === "halt") {
    stopNavigation(bot);
    return { message: "Movement stopped. The Minecraft connection remains online." };
  }
  if (name === "goto") {
    if (args.length !== 3 || args.some(v => !Number.isFinite(Number(v)))) {
      throw new Error("Usage: goto <x> <y> <z>");
    }
    const [x,y,z] = args.map(Number);
    if (Math.abs(x) > 30000000 || Math.abs(z) > 30000000 || y < -64 || y > 320) {
      throw new Error("Coordinates are outside the allowed safety bounds.");
    }
    startNavigation(bot,new goals.GoalNear(Math.floor(x), Math.floor(y), Math.floor(z), 1));
    log("info", "Web command: navigate to coordinates", { x, y, z });
    return { message: `Navigating toward ${x}, ${y}, ${z}.` };
  }
  if (name === "come") {
    const owner = require("./owner").get();
    const preferred = owner && bot.players[owner]?.entity;
    const candidate = preferred || Object.values(bot.players)
      .filter(p => p.username !== bot.username && p.entity)
      .sort((a,b) => bot.entity.position.distanceTo(a.entity.position) - bot.entity.position.distanceTo(b.entity.position))[0]?.entity;
    if (!candidate) throw new Error("No visible player found. Set the bot owner in Settings → General, or make sure a player is nearby.");
    const p = candidate.position;
    startNavigation(bot,new goals.GoalNear(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z), 2));
    return { message: `Coming to player near ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}.` };
  }
  if (name === "say") {
    const message = input.slice(command.length).trim();
    if (!message) throw new Error("Usage: say <message>");
    if (message.startsWith("/") || message.length > 200) {
      throw new Error("Slash commands are disabled; normal chat messages are limited to 200 characters.");
    }
    require("./chat-guard").assertAllowed(message, null, bot);   // rc.98: no coordinates in the game chat
    bot.chat(message);
    return { message: "Chat message sent." };
  }
  throw new Error(`Unknown command "${name}". Type help to see available commands.`);
}
module.exports = { execute, helpText, isNavigating };