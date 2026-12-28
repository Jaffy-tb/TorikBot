// Starts TorikBot on Windows (the Start menu shortcut runs this with the bundled Node.js).
// Opens the dashboard, starts TorikBot again after a restart, and stops it with this window.
// Everything TorikBot saves is in %LOCALAPPDATA%\TorikBot, never in the program folder.
const { spawn } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path"), http = require("node:http"), net = require("node:net");

const APP = path.resolve(__dirname, "..", "app");
const HOME = process.env.TORIKBOT_HOME || path.join(process.env.LOCALAPPDATA || path.join(require("node:os").homedir(), "AppData", "Local"), "TorikBot");
const DATA = path.join(HOME, "data"), LOGS = path.join(HOME, "logs"), RUNNING = path.join(HOME, "running.json"), STOP = path.join(HOME, "stop-request");
const FIRST_PORT = 3000, LAST_PORT = 3020, MAX_LOG = 5 * 1024 * 1024;
const version = (() => { try { return require(path.join(APP, "package.json")).version; } catch { return ""; } })();
const quiet = process.argv.includes("--no-browser");
const say = s => console.log(s);
const url = port => `http://localhost:${port}`;

function openBrowser(port) {
  if (quiet) return;
  try { spawn("cmd.exe", ["/c", "start", "", url(port)], { stdio: "ignore", windowsHide: true }).on("error", () => {}); } catch {}
}
const answers = port => new Promise(done => {
  const req = http.get({ host: "127.0.0.1", port, path: "/api/plugins.js", timeout: 1500, headers: { Host: `localhost:${port}` } }, res => {
    res.resume(); done(res.statusCode < 500);
  });
  req.on("timeout", () => req.destroy()).on("error", () => done(false));
});
const free = port => new Promise(done => {
  const s = net.createServer().once("error", () => done(false)).once("listening", () => s.close(() => done(true)));
  s.listen({ host: "127.0.0.1", port, exclusive: true });
});
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function logStream() {
  fs.mkdirSync(LOGS, { recursive: true });
  const file = path.join(LOGS, "torikbot.log");
  try { if (fs.statSync(file).size > MAX_LOG) fs.renameSync(file, path.join(LOGS, "torikbot-previous.log")); } catch {}
  return fs.openSync(file, "a");
}

// "launch.js --stop": asks a running TorikBot to stop and waits for it. The installer and the
// uninstaller use this, so no files are in use and the bots leave the server properly.
async function stopRunning() {
  let r; try { r = JSON.parse(fs.readFileSync(RUNNING, "utf8")); } catch { return 0; }
  if (!alive(r.pid) || !await answers(r.port)) return 0;
  fs.writeFileSync(STOP, "");
  for (let i = 0; i < 80; i++) { await new Promise(f => setTimeout(f, 500)); if (!alive(r.pid)) return 0; }
  return 1;
}

async function main() {
  if (process.argv.includes("--stop")) return process.exit(await stopRunning());
  process.title = "TorikBot";
  fs.mkdirSync(DATA, { recursive: true });
  // Already running: show it instead of starting a second one on the same accounts.
  try {
    const r = JSON.parse(fs.readFileSync(RUNNING, "utf8"));
    if (r.pid !== process.pid && alive(r.pid) && await answers(r.port)) { say(`TorikBot is already running: ${url(r.port)}`); openBrowser(r.port); return; }
  } catch {}

  let port = 0;
  for (let p = FIRST_PORT; p <= LAST_PORT && !port; p++) if (await free(p)) port = p;
  if (!port) return fail(`No free port between ${FIRST_PORT} and ${LAST_PORT}. Close another program and try again.`);
  fs.rmSync(STOP, { force: true });
  fs.writeFileSync(RUNNING, JSON.stringify({ pid: process.pid, port }));

  say(`TorikBot ${version}\n`);
  say("Starting...");
  let child = null, stopping = false, opened = false, quickFails = 0;
  const env = { ...process.env, NODE_ENV: "production", TORIKBOT_EDITION: "windows", TORIKBOT_LOCAL_ONLY: "true", TORIKBOT_SUPERVISED: "true",
    WEB_HOST: "127.0.0.1", WEB_PORT: String(port), TORIKBOT_DATA_DIR: DATA, DB_PATH: path.join(DATA, "storage.db"), MC_AUTH_FOLDER: path.join(DATA, "minecraft-auth"),
    STOP_STAGGER_MAX_SECONDS: "4" };
  delete env.NODE_OPTIONS;

  function start() {
    const began = Date.now(), log = logStream();
    child = spawn(process.execPath, ["--require", path.join(__dirname, "stop-hook.js"), path.join(APP, "core", "src", "server.js")], { cwd: HOME, env, stdio: ["ignore", log, log, "ipc"], windowsHide: true });
    fs.closeSync(log);
    child.on("error", e => say(`Could not start: ${e.message}`));
    child.on("exit", code => {
      child = null;
      if (stopping) return done();
      const lived = Date.now() - began;
      quickFails = code && lived < 60000 ? quickFails + 1 : 0;
      // Up to 5: a core update that fails is rolled back on the fourth start.
      if (quickFails >= 5) return fail("TorikBot keeps stopping right after it starts.");
      say(code ? "TorikBot stopped unexpectedly. Starting it again..." : "Restarting...");
      setTimeout(() => { if (!stopping) start(); }, code ? 1000 * 2 ** quickFails : 500);
    });
    ready();
  }
  async function ready() {
    const mine = child;
    for (let i = 0; i < 240 && child === mine && mine; i++) {
      if (await answers(port)) {
        say(`\nTorikBot is running.\n\n  Dashboard:   ${url(port)}\n  Your data:   ${HOME}\n\nKeep this window open while the bots play. Close it, or press Ctrl+C, to stop TorikBot.\n`);
        if (!opened) { opened = true; openBrowser(port); }
        return;
      }
      await new Promise(r => setTimeout(r, 500));
    }
  }
  function done() { try { fs.rmSync(RUNNING, { force: true }); } catch {} process.exit(0); }
  // The window's Ctrl+C and close reach TorikBot itself too; this only waits for it.
  function stop(signal) {
    if (stopping) { child?.kill(); return done(); }
    stopping = true;
    if (!child) return done();
    say("Stopping: the bots are leaving the server...");
    if (process.platform !== "win32") child.kill(signal === "request" ? "SIGTERM" : signal);
    else if (signal === "request" && child.connected) child.send("stop");
    setTimeout(() => { child?.kill(); done(); }, 25000).unref();
  }
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) { try { process.on(s, () => stop(s)); } catch {} }
  setInterval(() => { if (!stopping && fs.existsSync(STOP)) { fs.rmSync(STOP, { force: true }); stop("request"); } }, 1000).unref();
  start();
}
function fail(message) {
  say(`\n${message}\nDetails are in ${path.join(LOGS, "torikbot.log")}\n\nPress Enter to close.`);
  try { fs.rmSync(RUNNING, { force: true }); } catch {}
  process.exitCode = 1;
  if (process.stdin.isTTY) process.stdin.once("data", () => process.exit(1)); else process.exit(1);
}
main().catch(e => fail(`Could not start TorikBot: ${e.message}`));
