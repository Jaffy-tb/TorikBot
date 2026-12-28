// Per bot connection: accept /tpa from trusted players, and alert (in that bot's
// console) when an untrusted player comes into render distance.
const NAME = "[A-Za-z0-9_]{1,16}";
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "{player} has requested to teleport to you" -> regex capturing the name.
function compile(templates) {
  return templates.map(t => new RegExp(escapeRe(t).replace(escapeRe("{player}"), `(${NAME})`), "i"));
}
const fill = (cmd, player) => cmd.split("{player}").join(player);

// A RealisticVillagers villager (core rc.33+ knows them: player entity with no listed tab entry).
function isFakeVillager(bot, entity) {
  try { const v = globalThis.TorikBotLib?.trade?.villagers; if (v?.isRealisticVillager) return v.isRealisticVillager(bot, entity); } catch {}
  const i = bot.players?.[entity.username];
  return !i || i.listed === false;
}
// Near home per Combat & safety's home setting (its home spot and distance).
const atHome = id => { try { return !!globalThis.TorikBotShared?.combat?.isNearHome?.(id); } catch { return false; } };

function attach(bot, info, { isTrusted, config, notify, log }) {
  const lastAlert = new Map();
  const handled = new Map();   // player -> time, so one request isn't answered twice

  // Only server/system messages count. Player chat is ignored, so nobody can fake a
  // request by typing the text in public chat; the accept command also names the player.
  bot.on("messagestr", (message, position) => {
    if (position === "chat") return;
    const cfg = config();
    for (const re of compile(cfg.tpaMessages)) {
      const m = re.exec(message);
      if (!m) continue;
      const player = m[1];
      if (player.toLowerCase() === String(bot.username).toLowerCase()) return;
      const now = Date.now();
      if (now - (handled.get(player.toLowerCase()) || 0) < 3000) return;
      handled.set(player.toLowerCase(), now);
      if (isTrusted(player)) {
        setTimeout(() => { try { bot.chat(fill(cfg.acceptCommand, player)); } catch {} }, 400);
        notify(info.id, `Accepted a TPA request from ${player} (trusted)`, "info");
        log("info", `[${info.name}] Accepted TPA from trusted player ${player}`);
      } else {
        if (cfg.denyUntrusted) setTimeout(() => { try { bot.chat(fill(cfg.denyCommand, player)); } catch {} }, 400);
        notify(info.id, `TPA request from ${player} (not trusted): ${cfg.denyUntrusted ? "denied" : "ignored"}`, "alert");
        log("warn", `[${info.name}] TPA request from untrusted player ${player} ${cfg.denyUntrusted ? "denied" : "ignored"}`);
      }
      return;
    }
  });

  bot.on("entitySpawn", entity => {
    if (entity?.type !== "player" || !entity.username || entity.username === bot.username) return;
    const cfg = config();
    if (!cfg.alertUntrusted || isTrusted(entity.username)) return;
    // RealisticVillagers' villagers are fake players with made-up names (the owner's villager
    // halls set this off nonstop), and at home nobody gets an alert (the owner, 2026-12-14).
    if (isFakeVillager(bot, entity)) return;
    if (atHome(info.id)) return;
    const key = entity.username.toLowerCase(), now = Date.now();
    if (now - (lastAlert.get(key) || 0) < cfg.alertCooldownSeconds * 1000) return;
    lastAlert.set(key, now);
    const p = entity.position, me = bot.entity?.position;
    const where = p ? ` at ${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}` : "";
    const dist = p && me ? ` (${Math.round(me.distanceTo ? me.distanceTo(p) : Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z))} blocks away)` : "";
    notify(info.id, `⚠ ${entity.username} entered render distance${where}${dist}`, "alert");
    log("warn", `[${info.name}] Untrusted player ${entity.username} entered render distance${where}`);
  });
}
module.exports = { attach, compile, isFakeVillager };
