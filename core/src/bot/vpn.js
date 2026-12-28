// VPN routing. Each VPN is a Gluetun container (see vpn/README.md) that offers an
// HTTP proxy on port 8888 inside the Docker network. A bot that uses a VPN opens
// its Minecraft TCP connection through that proxy with HTTP CONNECT, so the
// server sees the VPN's IP. Microsoft sign-in still goes out directly.
const http = require("http");
const tls = require("tls");
const dns = require("dns").promises;

const PROXY_PORT = 8888;
const CONNECT_TIMEOUT_MS = 15000;

// VPN names: vpn/setup.sh writes them to vpn/active.txt, which TorikBot reads live
// when the vpn/ folder is mounted (so adding a VPN doesn't restart TorikBot). Without
// that file, TORIKBOT_VPNS from the generated compose file is used, as before.
// Each name maps to the Gluetun service "gluetun-<name>" unless TORIKBOT_VPN_HOST_<NAME> overrides it.
const fs = require("fs");
const path = require("path");
const VPN_DIR = process.env.TORIKBOT_VPN_DIR || path.resolve(__dirname, "../../../vpn");
let activeCache = { mtime: -1, names: null };
function activeNames() {
  const file = path.join(VPN_DIR, "active.txt");
  let st; try { st = fs.statSync(file); } catch { return null; }
  if (st.mtimeMs !== activeCache.mtime) {
    try { activeCache = { mtime: st.mtimeMs, names: fs.readFileSync(file, "utf8").split(/[\s,]+/).map(s => s.trim()).filter(n => /^[a-z0-9][a-z0-9-]{0,30}$/.test(n)) }; }
    catch { return null; }
  }
  return activeCache.names;
}
function names() { return activeNames() ?? (process.env.TORIKBOT_VPNS || "").split(",").map(s => s.trim()).filter(Boolean); }
function list() {
  return names().map(name => ({
    name,
    host: process.env[`TORIKBOT_VPN_HOST_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`] || `gluetun-${name}`,
    port: PROXY_PORT
  }));
}
function find(name) { return name ? list().find(v => v.name === name) || null : null; }

// Open a raw TCP tunnel to target host:port through the VPN's HTTP proxy.
// rc.92: with { mark: true } (bot connections), a failure of the VPN itself (proxy answers 503,
// refuses, hangs up, isn't there, or doesn't answer) marks it down for every bot (markDown below).
// HTTP 502/504 (the proxy couldn't reach the server) doesn't: that is usually the server. A
// tunnel that opens clears the mark, whoever opened it.
function tunnel(vpn, host, port, timeoutMs = CONNECT_TIMEOUT_MS, { mark = false } = {}) {
  return new Promise((resolve, reject) => {
    const fail = (err, vpnDown) => { if (vpnDown) { err.vpnDown = true; if (mark) markDown(vpn.name, Date.now(), err.message.replace(`VPN ${vpn.name} `, "")); } reject(err); };
    const req = http.request({ host: vpn.host, port: vpn.port, method: "CONNECT", path: `${host}:${port}`, headers: { Host: `${host}:${port}` }, agent: false });   // rc.93: no agent idle timeout (connector)
    const timer = setTimeout(() => { req.destroy(new Error(`VPN ${vpn.name} did not answer within ${timeoutMs / 1000}s`)); }, timeoutMs);
    req.once("connect", (res, socket) => {
      clearTimeout(timer);
      if (res.statusCode !== 200) { socket.destroy(); return fail(new Error(res.statusCode === 502 || res.statusCode === 504 ? `VPN ${vpn.name} is running but could not reach ${host} (HTTP ${res.statusCode}). Check its VPN connection: docker logs torikbot-vpn-${vpn.name}` : `VPN ${vpn.name} refused the connection (HTTP ${res.statusCode})`), res.statusCode !== 502 && res.statusCode !== 504); }
      markUp(vpn.name);
      socket.setTimeout(0);   // rc.93: the tunnel keeps no idle timeout (see connector)
      resolve(socket);
    });
    req.once("error", err => {
      clearTimeout(timer);
      fail(err.code === "ENOTFOUND" || err.code === "EAI_AGAIN"
        ? new Error(`VPN ${vpn.name} is not running (no container named ${vpn.host}). Run vpn/setup.sh and docker compose up -d.`)
        : err.code === "ECONNREFUSED" ? new Error(`VPN ${vpn.name} is starting or its proxy is off (connection refused)`)
        // Gluetun's proxy accepted the request and then hung up without answering: its VPN
        // tunnel is down or reconnecting (2026-12-16: "socket hang up" on a trading bot).
        : err.code === "ECONNRESET" || /socket hang up/i.test(err.message) ? new Error(`VPN ${vpn.name} hung up before reaching ${host} (socket hang up); its VPN tunnel is probably down or reconnecting. Check: docker logs torikbot-vpn-${vpn.name}`)
        : err, true);
    });
    req.end();
  });
}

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

// minecraft-protocol "connect" option: hands the client a socket that runs through the VPN.
// rc.93: Node 22's default HTTP agent gives each socket it opens a 5 s idle timeout, and the
// CONNECT tunnel kept it. After 5 s without traffic (a lagging VPN or server) the socket said
// "timeout"; minecraft-protocol takes that as the end of the connection but leaves the socket
// open. So the bot reconnected while its old connection went on answering the server's
// keep-alives, and the server refused the new one ("You are already connected to this proxy!":
// an anvil bot was locked out for 10 minutes on 12-27). The tunnel now opens without the agent
// and keeps no idle timeout (the 30 s keep-alive check still drops a dead connection), and a
// client's socket is closed as soon as that client ends, whatever ended it.
function connector(vpn, host, port) {
  return client => {
    resolveServer(host, port)
      .then(target => tunnel(vpn, target.host, target.port, CONNECT_TIMEOUT_MS, { mark: true }))
      .then(socket => {
        client.once("end", () => { if (!socket.destroyed) socket.destroy(); });
        client.setSocket(socket); client.emit("connect");
      })
      .catch(err => { client.emit("error", err); client.emit("end", err.message); });
  };
}

// Ask a public "what is my IP" service through the VPN. Cached briefly.
const ipCache = new Map();
async function exitIp(vpn, { maxAgeMs = 60000 } = {}) {
  const cached = ipCache.get(vpn.name);
  if (cached && Date.now() - cached.at < maxAgeMs) return cached;
  const result = { at: Date.now(), ip: null, error: null };
  try {
    const raw = await tunnel(vpn, "api.ipify.org", 443, 10000);
    result.ip = await new Promise((resolve, reject) => {
      const socket = tls.connect({ socket: raw, servername: "api.ipify.org" }, () => {
        socket.write("GET /?format=json HTTP/1.1\r\nHost: api.ipify.org\r\nUser-Agent: TorikBot\r\nConnection: close\r\n\r\n");
      });
      let body = "";
      socket.setTimeout(10000, () => socket.destroy(new Error("Timed out reading the VPN's IP")));
      socket.on("data", d => { body += d; });
      socket.on("end", () => { const ip = /"ip"\s*:\s*"([0-9a-fA-F.:]+)"/.exec(body)?.[1]; ip ? resolve(ip) : reject(new Error("Could not read the VPN's IP")); });
      socket.on("error", reject);
    });
  } catch (e) { result.error = e.message; }
  ipCache.set(vpn.name, result);
  return result;
}

// "Any available VPN" (bots.vpn = "auto"). Bots are spread over the VPNs: a VPN
// fewer bots are using is preferred, and one that recently failed for this bot (could
// not connect, or left it stuck on "logged in") is skipped until its cooldown ends.
const AUTO = "auto";
const inUse = new Map();          // botId -> VPN name it is connected through
const failures = new Map();       // `${botId}|${vpn}` -> retry-after time
const COOLDOWN_MS = Math.max(60, Number(process.env.VPN_FAIL_COOLDOWN_SECONDS) || 600) * 1000;
function markFailed(botId, name, ms = COOLDOWN_MS) { failures.set(`${botId}|${name}`, Date.now() + ms); }
function cooling(botId, name) { const t = failures.get(`${botId}|${name}`); return t && t > Date.now() ? t : 0; }
// rc.92 (2026-12-27): a VPN that is down for one bot is down for all of them. After a Docker
// restart two VPNs sat on dead servers for half an hour, and since the picker prefers the VPN with
// the fewest bots (a dead one has none), every bot that connected tried them first. A VPN whose
// proxy fails a bot's connection is now skipped by every bot for 1 minute; if it fails again once
// that is over, 2, then 4, up to 10 minutes. More bots failing in the same period don't make it
// longer, a failure 30 minutes after the last period starts again at 1 minute, and the first
// tunnel that opens through it clears it. When every VPN a bot may use is down, it picks among
// them as before (fewest bots), so a server outage doesn't crowd the bots onto one VPN.
const down = new Map();           // VPN name -> { until, strikes }
const DOWN_MIN_MS = 60000, DOWN_MAX_MS = 600000, DOWN_FORGET_MS = 30 * 60000;
function say(level, message) { try { require("../utils/logger").log(level, message); } catch {} }
function markDown(name, now = Date.now(), reason = "") {
  const d = down.get(name);
  if (d && d.until > now) return d.until - now;
  const strikes = d && now - d.until < DOWN_FORGET_MS ? d.strikes + 1 : 1;
  const ms = Math.min(DOWN_MAX_MS, DOWN_MIN_MS * 2 ** (strikes - 1));
  down.set(name, { until: now + ms, strikes });
  say("warn", `VPN ${name} looks down${reason ? ` (${reason})` : ""}; every bot skips it for ${ms / 60000} min unless it works sooner`);
  return ms;
}
function markUp(name) { const d = down.get(name); if (!d) return false; down.delete(name); if (d.until > Date.now()) say("info", `VPN ${name} works again`); return true; }
function downUntil(name, now = Date.now()) { const d = down.get(name); return d && d.until > now ? d.until : 0; }
function use(botId, name) { if (name) inUse.set(botId, name); else inUse.delete(botId); }
function users(name, exceptId) { let n = 0; for (const [id, v] of inUse) if (v === name && id !== exceptId) n++; return n; }
// Bots per VPN (Settings → VPN): perVpn = preferred most bots on one VPN (0 = no limit).
// When every VPN has that many, overflow decides: true = still use the least busy one,
// false = wait until a place frees up (pick returns null and full() is true).
let policy = { perVpn: 0, overflow: true };
function setPolicy(p = {}) { policy = { perVpn: Math.max(0, Math.floor(Number(p.perVpn) || 0)), overflow: p.overflow !== false }; return policy; }
function getPolicy() { return { ...policy }; }
function full(botId) {
  const all = list();
  return !!all.length && policy.perVpn > 0 && !policy.overflow && all.every(v => users(v.name, botId) >= policy.perVpn);
}
function pick(botId, { random = Math.random } = {}) {
  const all = list();
  if (!all.length) return null;
  const limit = policy.perVpn;
  // With overflow off, a VPN that already has its preferred number of bots is never used.
  const open = limit > 0 && !policy.overflow ? all.filter(v => users(v.name, botId) < limit) : all;
  if (!open.length) return null;
  const ready = open.filter(v => !cooling(botId, v.name));
  // Every VPN failed recently: retry the one whose cooldown ends first.
  if (!ready.length) return open.slice().sort((a, b) => cooling(botId, a.name) - cooling(botId, b.name))[0];
  // rc.92: skip VPNs that are down for every bot; when all of them are, pick among them as before.
  const up = ready.filter(v => !downUntil(v.name));
  const usable = up.length ? up : ready;
  // Prefer VPNs under the preferred count; among those (or all, when overflowing), the least busy.
  const under = limit > 0 ? usable.filter(v => users(v.name, botId) < limit) : usable;
  const pool = under.length ? under : usable;
  const fewest = Math.min(...pool.map(v => users(v.name, botId)));
  const best = pool.filter(v => users(v.name, botId) === fewest);
  return best[Math.floor(random() * best.length)];
}
function stuckSeconds() { return Math.max(15, Number(process.env.VPN_STUCK_SECONDS) || 45); }

module.exports = { VPN_DIR, setPolicy, getPolicy, full, list, find, tunnel, connector, resolveServer, exitIp, PROXY_PORT, AUTO, pick, markFailed, cooling, use, users, stuckSeconds, markDown, markUp, downUntil, _failures: failures, _inUse: inUse, _down: down };
