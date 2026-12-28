// Spots private messages ("Alex whispers to you: !drop", "[Alex -> me] !drop",
// "Alex -> me: !drop"). A message that arrives as signed player chat must come from the
// player it names, so nobody can fake a whisper by typing that text in public chat.
const PATTERNS = [
  /^([A-Za-z0-9_]{1,16}) whispers(?: to you)?:? (.*)$/,
  /^\[([A-Za-z0-9_]{1,16}) -> [^\]]+\] (.*)$/,
  /^([A-Za-z0-9_]{1,16}) -> (?:me|you): (.*)$/i
];
function parse(text) {
  for (const re of PATTERNS) { const m = re.exec(String(text).trim()); if (m) return { username: m[1], message: m[2].trim() }; }
  return null;
}
function onWhisper(bot, fn) {
  bot.on("messagestr", (text, position, _json, sender) => {
    const w = parse(text);
    if (!w || w.username.toLowerCase() === String(bot.username).toLowerCase()) return;
    if (position === "chat") {
      const uuid = Object.values(bot.players || {}).find(p => p.username?.toLowerCase() === w.username.toLowerCase())?.uuid;
      if (!sender || !uuid || String(sender).replace(/-/g, "") !== String(uuid).replace(/-/g, "")) return;
    }
    fn(w.username, w.message);
  });
}
module.exports = { parse, onWhisper };
