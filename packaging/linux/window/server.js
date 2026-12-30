// torikbot --server: TorikBot without a window, for a computer without a screen. The dashboard is a web page
// that answers on this computer only. WEB_PORT and WEB_HOST in <home>/.env change where it listens; it opens
// to other computers only once the dashboard has a password.
const fs = require("node:fs"), path = require("node:path");
const backend = require("./backend"), { prepare, running } = require("./linux"), edition = require("./edition.json"), { dataFolder } = edition;

const PROGRAM = path.resolve(__dirname, "..", "..", ".."), HOME = process.env.TORIKBOT_HOME;
const end = text => { console.error(text); process.exit(1); };

function hasPassword(env) {
  if (env.DASHBOARD_PASSWORD) return true;
  const file = path.join(backend.files(HOME).data, "storage.db"); if (!fs.existsSync(file)) return false;
  const db = new (require(path.join(PROGRAM, "app", "node_modules", "better-sqlite3")))(file, { readonly: true });
  try { return !!db.prepare("SELECT 1 FROM settings WHERE key='dashboard_password'").get(); } catch { return false; } finally { db.close(); }
}
// The dashboard's notice about error reports (core's reporter.js), for whoever may never open the dashboard.
// Nothing is sent before someone has seen it there; this line doesn't count.
function reportNotice(env) {
  if (String(env.TORIKBOT_REPORTS || process.env.TORIKBOT_REPORTS || "").trim()) return "";
  let c = {}; try { c = JSON.parse(fs.readFileSync(path.join(backend.files(HOME).data, "reports", "config.json"), "utf8")) || {}; } catch {}
  if (c.told || c.enabled === false || (c.enabled === true && typeof c.server === "boolean")) return "";
  return "\nWhen something goes wrong, TorikBot sends an error report to its website, with the address of your Minecraft server.\nNothing is sent before you have seen the notice on the dashboard. Switch it off there, or with TORIKBOT_REPORTS=off in " + path.join(HOME, ".env");
}
function main() {
  if (!HOME) end("Start it with: torikbot --server");
  if (running(HOME)) end("TorikBot is already running. Stop it first: torikbot --quit");
  prepare(PROGRAM, HOME);
  let env = {}; try { env = require(path.join(PROGRAM, "app", "node_modules", "dotenv")).parse(fs.readFileSync(path.join(HOME, ".env"))); } catch {}
  env = { ...env, ...process.env };
  const port = Number(env.WEB_PORT || 3000), host = env.WEB_HOST || "127.0.0.1", here = /^(127\.\d+\.\d+\.\d+|localhost|::1)$/.test(host);
  if (!Number.isInteger(port) || port < 1 || port > 65535) end(`WEB_PORT is not a port: ${env.WEB_PORT}`);
  if (!here && !hasPassword(env)) end(`WEB_HOST=${host} would open the dashboard to other computers without a password.\nPut DASHBOARD_PASSWORD=... in ${path.join(HOME, ".env")} first.`);
  let ready = false;
  const bots = backend.create({ root: HOME, home: HOME, name: dataFolder.toLowerCase(), edition, web: { WEB_PORT: String(port), WEB_HOST: here ? "127.0.0.1" : host, TORIKBOT_LOCAL_ONLY: String(here) }, onState(state, why = "") {
    if (state === "ready") console.log(ready ? "TorikBot is back." : `TorikBot is running. Dashboard: http://localhost:${port}\nStop it with Ctrl+C, or: torikbot --quit${reportNotice(env)}`), ready = true;
    else if (state === "failed") { console.error(`${why} Details are in ${path.join(bots.logs, "torikbot.log")}`); bots.stop().then(() => process.exit(1)); }
    else if (state === "stop-asked") stop();
    else if (why) console.log(why);
  } });
  fs.writeFileSync(backend.files(HOME).running, JSON.stringify({ pid: process.pid, port }));
  let asked = false;
  const stop = () => { if (asked) return; asked = true; console.log("Stopping: the bots are leaving the server..."); bots.stop().then(() => process.exit(0)); };
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, stop);
}
main();
