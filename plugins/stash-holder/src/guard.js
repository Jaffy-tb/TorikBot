// What a stash's bot does and doesn't while it is in the game: it takes no commands from other
// plugins (one /home or /rtp and the stash is without a bot), answers only its owner's teleport
// requests and only during a trip, and notices who is near.
const lib = require("./core-lib");
const { ask } = require("./util");
const NAME = "([A-Za-z0-9_.*-]{1,32})";
const AUTH = /^\/(login|l|log|register|reg|captcha)\b/i;
const compile = t => new RegExp(`(?:^|[^A-Za-z0-9_.*-])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\\{player\\}", NAME)}`, "i");
const fill = (cmd, player) => cmd.split("{player}").join(player);

// o: { id, name, store, info(): the bot's row, trip(): the running trip or null, trusted(): Set of lower-case names, bots(): the names of our bots, log }
function attach(bot, o) {
  let mine = false;
  const stash = () => o.store.ofBot(o.id);
  bot.torikSecret = () => !!stash();
  const alone = bot.torikAlone, home = bot.torikHome;
  bot.torikAlone = () => stash() ? !o.trip()?.atStorage : !!alone?.();
  bot.torikHome = () => { const s = stash(); return s ? s.place && { x: s.place.x, y: s.place.y, z: s.place.z, dimension: s.place.dimension } : home?.() || null; };

  const say = bot.chat;
  bot.chat = function (message, ...rest) {
    const text = String(message ?? "").trim();
    if (stash() && !mine && !bot.torikManualChat) {
      const login = o.info()?.loginCommand, first = login && login.trim().split(/\s+/)[0].toLowerCase();
      if (!AUTH.test(text) && !(first && text.toLowerCase().startsWith(`${first} `))) { o.log("info", `held back ${text.startsWith("/") ? text.split(/\s/)[0] : "a chat line"}: the bot stays in its stash`); return undefined; }
    }
    return say.call(this, message, ...rest);
  };
  // The owner asked for these, so Combat & safety lets them through like typed ones.
  function send(cmd) { const manual = bot.torikManualChat; mine = true; bot.torikManualChat = true; try { lib("teleport").send(bot, cmd); } finally { mine = false; bot.torikManualChat = manual; } }

  const owners = () => o.store.config().owners.map(n => n.toLowerCase()), isOwner = n => owners().includes(String(n || "").toLowerCase());
  let answered = 0;
  bot.on("messagestr", (message, position) => {
    const t = o.trip(); if (!t || position === "chat" || !stash()) return;
    const cfg = o.store.config(), line = String(message).replace(/§./g, "");
    for (const m of cfg.requestMessages) {
      const player = compile(m).exec(line)?.[1]; if (!player || String(player).toLowerCase() === String(bot.username).toLowerCase()) continue;
      if (!isOwner(player)) { t.say(`${player} asked to teleport and isn't on your list: ignored`); return; }
      if (!t.letsIn() || Date.now() - answered < 2000) return;
      answered = Date.now(); t.accepted();
      setTimeout(() => { if (o.trip() === t && bot.entity) send(fill(cfg.acceptCommand, player)); }, 400);
      return;
    }
  });
  // Where one of the owners stands, when the bot can see them.
  function owner() {
    const me = bot.entity?.position; if (!me) return null; let best = null;
    for (const [n, p] of Object.entries(bot.players || {})) if (p?.entity?.position && isOwner(n)) { const d = me.distanceTo(p.entity.position); if (!best || d < best.distance) best = { name: n, entity: p.entity, distance: d }; }
    return best;
  }
  const ownerOnline = () => Object.keys(bot.players || {}).find(isOwner) || null;
  const villager = e => ask(() => globalThis.TorikBotLib?.trade?.villagers?.isRealisticVillager?.(bot, e), false);
  // Players near that nobody knows: not an owner, not trusted, not one of our bots.
  function strangers() {
    const known = o.trusted(), ours = o.bots(), out = [];
    for (const e of Object.values(bot.entities || {})) {
      if (e.type !== "player" || !e.username || e === bot.entity || e.username === bot.username) continue;
      const n = e.username.toLowerCase(); if (isOwner(n) || known.has(n) || ours.has(n)) continue;
      const row = bot.players?.[e.username]; if (!row || row.listed === false || villager(e)) continue;
      out.push(e.username);
    }
    return out;
  }
  const combat = () => globalThis.TorikBotShared?.combat;
  const inTrouble = () => ask(() => combat()?.isHiding?.(o.id), false) ? { kind: "traced", detail: "somebody traced the bot's connection" } : ask(() => combat()?.isFleeing?.(o.id), false) ? { kind: "hurt", detail: "the bot was running away" } : null;
  return { send, owner, ownerOnline, strangers, inTrouble };
}
module.exports = { attach, compile, fill };
