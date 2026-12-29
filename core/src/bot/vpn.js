// VPN routing. Each VPN is a Gluetun container (see vpn/README.md) that offers an
// HTTP proxy on port 8888 inside the Docker network. A bot that uses a VPN opens
// its Minecraft TCP connection through that proxy with HTTP CONNECT, so the
// server sees the VPN's IP. Microsoft sign-in still goes out directly.
const http = require("http");
const tls = require("tls");
const route = require("./route");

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

// minecraft-protocol "connect" option: hands the client a socket that runs through the VPN.
// rc.93: Node 22's default HTTP agent gives each socket it opens a 5 s idle timeout, and the
// CONNECT tunnel kept it. After 5 s without traffic (a lagging VPN or server) the socket said
// "timeout"; minecraft-protocol takes that as the end of the connection but leaves the socket
// open. So the bot reconnected while its old connection went on answering the server's
// keep-alives, and the server refused the new one ("You are already connected to this proxy!":
// an anvil bot was locked out for 10 minutes on 12-27). The tunnel now opens without the agent
// and keeps no idle timeout (the 30 s keep-alive check still drops a dead connection), and a
// client's socket is closed as soon as that client ends (route.js).
const open = vpn => (host, port) => tunnel(vpn, host, port);   // for downloads (session.js)
const connector = (vpn, host, port) => route.connector((h, p) => tunnel(vpn, h, p, CONNECT_TIMEOUT_MS, { mark: true }), host, port);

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

// "Any available VPN" (bots.vpn = "auto"): the picker in route.js spreads the bots over the VPNs.
// Bots per VPN (Settings → VPN) is its policy.
const AUTO = "auto";
const picker = route.createPicker({ kind: "VPN", list, cooldownMs: Math.max(60, Number(process.env.VPN_FAIL_COOLDOWN_SECONDS) || 600) * 1000 });
const { markDown, markUp, getPolicy, full } = picker;
function stuckSeconds() { return Math.max(15, Number(process.env.VPN_STUCK_SECONDS) || 45); }
// Why a bot can't connect now: every VPN has its number of bots and overflow is off (it waits)...
const waiting = botId => full(botId) ? { status: "waiting_for_vpn", error: `Every VPN already has ${getPolicy().perVpn} bot(s). Waiting for a free place (or allow overflow in Settings → VPN).` } : null;
// ...or the VPN it is set to isn't there.
const missing = name => name === AUTO ? "This bot is set to use any available VPN, but no VPN is set up. Add one in Settings → VPN, or pick None on the Bots page."
  : `VPN "${name}" is not set up. Add it in Settings → VPN, or pick another VPN on the Bots page.`;

module.exports = { FEATURE: true, KIND: "VPN", VPN_DIR, list, find, tunnel, open, connector, resolveServer: route.resolveServer, exitIp, PROXY_PORT, AUTO, stuckSeconds, waiting, missing, ...picker };
