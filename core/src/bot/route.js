// What VPNs (vpn.js) and SOCKS5 proxies (proxies.js) have in common: choosing one for a bot and
// handing the game connection to minecraft-protocol. Nothing here opens a connection by itself.
const dns = require("dns").promises;
const bus = require("../threads/bus");

// Minecraft servers often publish their real address in an SRV record. When a
// custom connect function is used, minecraft-protocol skips that lookup, so do it here.
async function resolveServer(host, port) {
  if (port !== 25565 || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host === "localhost") return { host, port };
  try {
    const [record] = await dns.resolveSrv(`_minecraft._tcp.${host}`);
    if (record) return { host: record.name, port: record.port };
  } catch {}
  return { host, port };
}

// minecraft-protocol "connect" option: hands the client the socket that open(host, port) gives.
// A client's socket is closed as soon as that client ends, whatever ended it (rc.93): otherwise the
// server still sees the old connection when the bot comes back.
function connector(open, host, port) {
  return client => {
    resolveServer(host, port)
      .then(target => open(target.host, target.port))
      .then(socket => {
        client.once("end", () => { if (!socket.destroyed) socket.destroy(); });
        client.setSocket(socket); client.emit("connect");
      })
      .catch(err => { client.emit("error", err); client.emit("end", err.message); });
  };
}

function say(level, message) { try { require("../utils/logger").log(level, message); } catch {} }

// Spreads bots over the routes list() names. kind is the word used in the log ("VPN", "Proxy").
//
// A route fewer bots are using is preferred, and one that recently failed for this bot (could not
// connect, or left it stuck on "logged in") is skipped until its cooldown ends.
// rc.92 (2026-12-27): a route that is down for one bot is down for all of them. After a Docker
// restart two VPNs sat on dead servers for half an hour, and since the picker prefers the one with
// the fewest bots (a dead one has none), every bot that connected tried them first. A route that
// fails a bot's connection is now skipped by every bot for 1 minute; if it fails again once
// that is over, 2, then 4, up to 10 minutes. More bots failing in the same period don't make it
// longer, a failure 30 minutes after the last period starts again at 1 minute, and the first
// connection that opens through it clears it. When every one a bot may use is down, it picks among
// them as before (fewest bots), so a server outage doesn't crowd the bots onto one.
const DOWN_MIN_MS = 60000, DOWN_MAX_MS = 600000, DOWN_FORGET_MS = 30 * 60000;
function createPicker({ kind, list, cooldownMs = 600000 }) {
  // Bots in several threads (threads/hub.js) share the routes: each thread hears what the others do.
  let hearing = false; const tell = (what, ...args) => { if (!hearing) bus.tell("route", { kind, what, args }); };
  const say_ = (level, message) => { if (!hearing) say(level, message); };
  bus.on("route", m => { if (m.kind !== kind || !SHARED[m.what]) return; hearing = true; try { SHARED[m.what](...m.args); } finally { hearing = false; } });
  const inUse = new Map();          // botId -> name of the route it is connected through
  const failures = new Map();       // `${botId}|${name}` -> retry-after time
  const down = new Map();           // name -> { until, strikes }
  function markFailed(botId, name, ms = cooldownMs) { failures.set(`${botId}|${name}`, Date.now() + ms); tell("markFailed", botId, name, ms); }
  function cooling(botId, name) { const t = failures.get(`${botId}|${name}`); return t && t > Date.now() ? t : 0; }
  function markDown(name, now = Date.now(), reason = "") {
    const d = down.get(name);
    if (d && d.until > now) return d.until - now;
    const strikes = d && now - d.until < DOWN_FORGET_MS ? d.strikes + 1 : 1;
    const ms = Math.min(DOWN_MAX_MS, DOWN_MIN_MS * 2 ** (strikes - 1));
    down.set(name, { until: now + ms, strikes });
    tell("markDown", name, now, ""); say_("warn", `${kind} ${name} looks down${reason ? ` (${reason})` : ""}; every bot skips it for ${ms / 60000} min unless it works sooner`);
    return ms;
  }
  function markUp(name) { const d = down.get(name); if (!d) return false; down.delete(name); tell("markUp", name); if (d.until > Date.now()) say_("info", `${kind} ${name} works again`); return true; }
  function downUntil(name, now = Date.now()) { const d = down.get(name); return d && d.until > now ? d.until : 0; }
  function use(botId, name) { if (name) inUse.set(botId, name); else inUse.delete(botId); tell("use", botId, name || null); }
  function users(name, exceptId) { let n = 0; for (const [id, v] of inUse) if (v === name && id !== exceptId) n++; return n; }
  // Bots per route: perVpn = preferred most bots on one (0 = no limit). When every one has that
  // many, overflow decides: true = still use the least busy one, false = wait until a place frees
  // up (pick returns null and full() is true).
  let policy = { perVpn: 0, overflow: true };
  function setPolicy(p = {}) { policy = { perVpn: Math.max(0, Math.floor(Number(p.perVpn) || 0)), overflow: p.overflow !== false }; return policy; }
  function getPolicy() { return { ...policy }; }
  function full(botId, all = list()) {
    return !!all.length && policy.perVpn > 0 && !policy.overflow && all.every(v => users(v.name, botId) >= policy.perVpn);
  }
  function pick(botId, { random = Math.random, among: all = list() } = {}) {
    if (!all.length) return null;
    const limit = policy.perVpn;
    // With overflow off, one that already has its preferred number of bots is never used.
    const open = limit > 0 && !policy.overflow ? all.filter(v => users(v.name, botId) < limit) : all;
    if (!open.length) return null;
    const ready = open.filter(v => !cooling(botId, v.name));
    // Every one failed recently: retry the one whose cooldown ends first.
    if (!ready.length) return open.slice().sort((a, b) => cooling(botId, a.name) - cooling(botId, b.name))[0];
    // rc.92: skip those that are down for every bot; when all of them are, pick among them as before.
    const up = ready.filter(v => !downUntil(v.name));
    const usable = up.length ? up : ready;
    // Prefer those under the preferred count; among those (or all, when overflowing), the least busy.
    const under = limit > 0 ? usable.filter(v => users(v.name, botId) < limit) : usable;
    const pool = under.length ? under : usable;
    const fewest = Math.min(...pool.map(v => users(v.name, botId)));
    const best = pool.filter(v => users(v.name, botId) === fewest);
    return best[Math.floor(random() * best.length)];
  }
  const SHARED = { use, markFailed, markDown, markUp };
  return { pick, full, setPolicy, getPolicy, markFailed, cooling, use, users, markDown, markUp, downUntil, _failures: failures, _inUse: inUse, _down: down };
}

module.exports = { resolveServer, connector, createPicker };
