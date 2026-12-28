// Player escape: a player who isn't trusted comes into sight, the bot leaves at once.
const { distSq } = require("./nearby");
const { at } = require("./text");
const lib = require("./core-lib");
const EVERY = 5, LEFT = 32, UNDER_WAY_MS = 15000;

module.exports = function createEscape(guard) {
  const { bot } = guard;
  let sentAt = 0, sentFrom = null;
  const self = { label: "Player escape", count: 0, last: null, on: o => o.escapePlayers, run, isEscaping };

  function stranger(e) {
    const name = e.username;
    if (!name || guard.who.own(name) || guard.who.trusted(name) || bot.players?.[name]?.gamemode === 3) return false;
    try { return !lib("trade").villagers.isRealisticVillager(bot, e); } catch { return true; }
  }
  function run(o) {
    if (sentAt && Date.now() - sentAt < o.escapeCooldown * 1000) return EVERY;
    const found = guard.people.within(o.escapeRadius, stranger)[0];
    if (!found) return EVERY;
    guard.refresh();                       // just teleported home? Then it's safe here
    if (!guard.options.escapePlayers) return EVERY;
    const name = found.entity.username, far = Math.round(found.distance);
    sentAt = Date.now(); sentFrom = bot.entity.position.clone();
    self.count++; self.last = name;
    guard.flight.drop();
    guard.hold.anyway(() => { guard.stopMoving(); bot.chat(o.escapeCommand); });
    guard.log("warn", `Escape: untrusted player ${name} ${far} blocks away at ${at(found.entity.position)}; ran ${o.escapeCommand}`);
    guard.tell(`Player ${name} spotted ${far} blocks away (not trusted): ran ${o.escapeCommand}`);
    return EVERY;
  }
  function isEscaping() {
    if (!sentFrom || Date.now() - sentAt > UNDER_WAY_MS || !bot.entity?.position) return false;
    if (distSq(bot.entity.position, sentFrom) >= LEFT * LEFT) { sentFrom = null; return false; }
    return true;
  }
  return self;
};
