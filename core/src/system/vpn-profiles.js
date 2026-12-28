// VPN profiles made from the dashboard (Settings → VPN).
//
// Windscribe has no official API that hands out OpenVPN configs for an account. What
// it does give every paid account is one OpenVPN username/password (Config Generator →
// Get Credentials) that works on all of its servers, and Gluetun already knows
// Windscribe's server list. So a new VPN is only a folder vpn/<name>/ with a vpn.env:
//   VPN_SERVICE_PROVIDER=windscribe, VPN_TYPE=openvpn, OPENVPN_USER/PASSWORD,
//   SERVER_REGIONS (+ SERVER_CITIES)
// No .ovpn file is downloaded. The credentials are kept server-side only (settings key
// windscribe_openvpn) and in those vpn.env files; they are never sent to the browser
// or written to the log.
//
// TorikBot has no Docker access. Starting the new Gluetun containers is done on the
// host by vpn/apply.sh: either automatically (vpn/install-auto-apply.sh sets up a
// systemd watcher for vpn/.apply-request) or by running it once by hand.
const fs = require("fs");
const path = require("path");
const https = require("https");
const db = require("../database/database");
const vpn = require("../bot/vpn");

const CRED_KEY = "windscribe_openvpn";
const MARKER = "torikbot.json";            // in folders TorikBot made (only those can be removed here)
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const SAFE_VALUE = /^[^\s"'`$\\#]{1,128}$/;  // safe in a Docker Compose env_file without quoting
const PLACE_RE = /^[A-Za-z0-9 .,'()-]{1,48}$/;
const SERVERS_URL = "https://raw.githubusercontent.com/qdm12/gluetun-servers/main/pkg/servers/windscribe.json";
const SNAPSHOT = path.join(__dirname, "windscribe-locations.json");

const dir = () => vpn.VPN_DIR;
function dataDir() { return process.env.TORIKBOT_DATA_DIR || path.resolve(__dirname, "../../../data"); }

// ---- Credentials (server-side only) ----
function creds() { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(CRED_KEY)?.value || "null"); } catch { return null; } }
function hasCredentials() { const c = creds(); return !!(c?.user && c?.password); }
function setCredentials(input = {}) {
  const user = String(input.user ?? "").trim(), password = String(input.password ?? "").trim();
  if (!user || !password) throw new Error("Enter both the OpenVPN username and password from Windscribe's Config Generator.");
  if (!SAFE_VALUE.test(user) || !SAFE_VALUE.test(password)) throw new Error("That doesn't look like Windscribe OpenVPN credentials (no spaces or quotes). Copy them from Config Generator → OpenVPN → Get Credentials.");
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(CRED_KEY, JSON.stringify({ user, password }));
  // Profiles made earlier get the new login too.
  let updated = 0;
  for (const p of profiles()) if (p.managed && p.provider === "windscribe") { writeEnv(p.name, { ...readMarker(p.name), user, password }); updated++; }
  return { updated };
}
function clearCredentials() { db.prepare("DELETE FROM settings WHERE key=?").run(CRED_KEY); }

// ---- Windscribe locations (from Gluetun's server list) ----
let locCache = null;
function summarise(servers) {
  const regions = new Map();
  for (const s of servers) {
    if (s.vpn && s.vpn !== "openvpn") continue;
    if (!s.region) continue;
    const r = regions.get(s.region) || regions.set(s.region, new Map()).get(s.region);
    if (s.city) r.set(s.city, (r.get(s.city) || 0) + 1);
  }
  return [...regions].sort((a, b) => a[0].localeCompare(b[0])).map(([region, cities]) => ({ region, cities: [...cities].sort((a, b) => a[0].localeCompare(b[0])).map(([city, servers]) => ({ city, servers })) }));
}
function fetchJson(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "TorikBot" }, timeout: timeoutMs }, res => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      let body = ""; res.setEncoding("utf8");
      res.on("data", d => { body += d; if (body.length > 5e6) req.destroy(new Error("Too large")); });
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
  });
}
// Fresh list at most once a week (cached in data/), else the copy shipped with TorikBot.
async function locations({ refresh = false, fetcher = fetchJson } = {}) {
  const cacheFile = path.join(dataDir(), "windscribe-locations.json");
  const week = 7 * 86400000;
  if (!refresh && locCache && Date.now() - locCache.at < week) return locCache;
  if (!refresh) { try { const c = JSON.parse(fs.readFileSync(cacheFile, "utf8")); if (Date.now() - c.at < week && c.regions?.length) return (locCache = c); } catch {} }
  try {
    const data = await fetcher(SERVERS_URL);
    const regions = summarise(data.servers || []);
    if (!regions.length) throw new Error("empty list");
    locCache = { at: Date.now(), source: "Gluetun server list (online)", regions };
    try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(locCache)); } catch {}
    return locCache;
  } catch (e) {
    const snap = JSON.parse(fs.readFileSync(SNAPSHOT, "utf8"));
    return (locCache = { at: Date.now(), source: `copy shipped with TorikBot (${snap.date}); online list failed: ${e.message}`, regions: snap.regions });
  }
}

// ---- The vpn/ folder ----
function folderState() {
  const d = dir();
  const exists = fs.existsSync(d);
  let writable = false;
  if (exists) { try { fs.accessSync(d, fs.constants.W_OK); const probe = path.join(d, `.probe-${process.pid}`); fs.writeFileSync(probe, ""); fs.unlinkSync(probe); writable = true; } catch {} }
  // The image itself carries vpn/setup.sh only. A real mount also has active.txt or profile folders.
  const mounted = exists && writable && (fs.existsSync(path.join(d, "active.txt")) || fs.existsSync(path.join(d, "README.md")) || fs.readdirSync(d).some(n => !n.startsWith(".") && fs.statSync(path.join(d, n)).isDirectory()));
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(d, f), "utf8")); } catch { return null; } };
  let pending = null; try { pending = fs.statSync(path.join(d, ".apply-request")).mtimeMs; } catch {}
  const lastApply = read(".apply-status.json");
  return { dir: d, mounted, writable, autoApply: read(".auto-apply.json"), lastApply, pendingSince: pending && (!lastApply?.at || Date.parse(lastApply.at) < pending) ? pending : null };
}
function requireFolder() {
  const f = folderState();
  if (!f.mounted) throw new Error("TorikBot can't reach the vpn/ folder yet. Add the ./vpn volume to docker-compose.yml (see the release notes), then run docker compose up -d once.");
  return f;
}
function readMarker(name) { try { return JSON.parse(fs.readFileSync(path.join(dir(), name, MARKER), "utf8")); } catch { return null; } }
function profiles() {
  const d = dir(); const active = new Set(vpn.list().map(v => v.name));
  let names = []; try { names = fs.readdirSync(d).filter(n => NAME_RE.test(n) && fs.statSync(path.join(d, n)).isDirectory()); } catch {}
  const listed = names.map(name => {
    const files = fs.readdirSync(path.join(d, name));
    const m = readMarker(name);
    const kind = files.some(f => f.endsWith(".conf")) ? "WireGuard file" : files.some(f => f.endsWith(".ovpn")) ? "OpenVPN file" : files.includes("vpn.env") ? "Provider settings" : "Empty";
    return { name, kind, managed: !!m, provider: m?.provider || null, region: m?.region || null, city: m?.city || null, protocol: m?.protocol || null, created: m?.created || null, active: active.has(name) };
  });
  // Running VPNs whose folder is gone (removed, not yet applied).
  for (const n of active) if (!names.includes(n)) listed.push({ name: n, kind: "Removed", managed: false, active: true, removed: true });
  return listed;
}
// Files TorikBot writes belong to whoever owns vpn/, so the host's docker compose can read them.
function own(p) { try { const st = fs.statSync(dir()); fs.chownSync(p, st.uid, st.gid); } catch {} }
function writeEnv(name, { user, password, region, city, protocol }) {
  const lines = ["# Made by TorikBot (Settings → VPN). Holds your Windscribe OpenVPN login: keep it private.",
    "VPN_SERVICE_PROVIDER=windscribe", "VPN_TYPE=openvpn", `OPENVPN_USER=${user}`, `OPENVPN_PASSWORD=${password}`, `OPENVPN_PROTOCOL=${protocol}`, `SERVER_REGIONS=${region}`];
  if (city) lines.push(`SERVER_CITIES=${city}`);
  const file = path.join(dir(), name, "vpn.env");
  fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
  fs.chmodSync(file, 0o600); own(file);
}
async function addWindscribe(input = {}, { locationList } = {}) {
  requireFolder();
  const c = creds();
  if (!c?.user || !c?.password) throw new Error("Save your Windscribe OpenVPN username and password first.");
  const region = String(input.region || "").trim(), city = String(input.city || "").trim();
  const protocol = input.protocol === "tcp" ? "tcp" : "udp";
  if (!PLACE_RE.test(region) || (city && !PLACE_RE.test(city))) throw new Error("Pick a location from the list.");
  const list = locationList || (await locations()).regions;
  const r = list.find(x => x.region === region);
  if (!r) throw new Error(`Windscribe has no location "${region}" in the current server list.`);
  if (city && !r.cities.some(x => x.city === city)) throw new Error(`"${city}" is not a ${region} city in the current server list.`);
  const slug = s => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  let name = String(input.name || "").trim().toLowerCase() || `ws-${slug(city || region)}`.slice(0, 31).replace(/-$/, "");
  if (!NAME_RE.test(name)) throw new Error("Name: lowercase letters, numbers and dashes only, up to 31 characters (e.g. ws-toronto).");
  if (!input.name) { const base = name; for (let i = 2; fs.existsSync(path.join(dir(), name)); i++) name = `${base.slice(0, 28)}-${i}`; }
  if (fs.existsSync(path.join(dir(), name))) throw new Error(`There is already a VPN folder called ${name}. Pick another name.`);
  const folder = path.join(dir(), name);
  fs.mkdirSync(folder, { mode: 0o700 }); own(folder);
  const meta = { provider: "windscribe", region, city: city || null, protocol, created: new Date().toISOString() };
  fs.writeFileSync(path.join(folder, MARKER), JSON.stringify(meta, null, 2) + "\n"); own(path.join(folder, MARKER));
  writeEnv(name, { ...meta, user: c.user, password: c.password });
  return { name, ...meta };
}
function remove(name) {
  requireFolder();
  if (!NAME_RE.test(String(name))) throw new Error("No such VPN");
  const folder = path.join(dir(), name);
  if (!fs.existsSync(folder)) throw new Error("No such VPN");
  if (!readMarker(name)) throw new Error(`${name} was set up by hand, so TorikBot leaves it alone. Delete vpn/${name} on the server to remove it.`);
  fs.rmSync(folder, { recursive: true, force: true });
  return { name };
}
// Ask the host to run vpn/apply.sh (setup.sh + docker compose up -d --remove-orphans).
function requestApply() {
  requireFolder();
  const file = path.join(dir(), ".apply-request");
  fs.writeFileSync(file, new Date().toISOString() + "\n"); own(file);
  return folderState();
}
module.exports = { hasCredentials, setCredentials, clearCredentials, locations, summarise, folderState, profiles, addWindscribe, remove, requestApply, SERVERS_URL, _creds: creds };
