// Runs TorikBot itself (the bots and their screens) as a hidden process beside the window:
// starts it, starts it again after a restart or a crash, and stops it so the bots leave properly.
// It listens on a randomly named pipe, not on a network port, so no browser can open its screens.
const { spawn } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path"), http = require("node:http"), crypto = require("node:crypto"), os = require("node:os");

const WIN = process.platform === "win32", MAX_LOG = 5 * 1024 * 1024;
// On Linux a program that has ended can stay listed (state Z) until its parent looks.
const ended = pid => { try { return / Z /.test(fs.readFileSync(`/proc/${pid}/stat`, "latin1").replace(/^.*\)/s, "")); } catch { return false; } };
const alive = pid => { try { process.kill(pid, 0); return WIN || !ended(pid); } catch (e) { return e.code === "EPERM"; } };
const newPipe = name => { const id = `${name}-${crypto.randomBytes(16).toString("hex")}`; return WIN ? `\\\\.\\pipe\\${id}` : path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), `${id}.sock`); };
// at: a pipe, or a port on this computer (the Linux server, packaging/linux/window/server.js).
const answers = at => new Promise(done => {
  const req = http.get({ ...(typeof at === "number" ? { host: "127.0.0.1", port: at } : { socketPath: at }), path: "/api/plugins.js", timeout: 1500, agent: false, headers: { Host: "localhost" } }, res => { res.resume(); done(res.statusCode < 500); });
  req.on("timeout", () => req.destroy()).on("error", () => done(false));
});
const files = home => ({ data: path.join(home, "data"), logs: path.join(home, "logs"), running: path.join(home, "running.json"), stop: path.join(home, "stop-request") });

// onState(state, detail): "starting", "ready", "restarting", "failed", "stop-asked".
// web: settings for a dashboard on a port instead of the window's pipe.
// holdJoin: no bot logs in by itself before join() is called (an update may go in first).
// edition: its pluginStore and updateKeys say where Get plugins looks and whose signature counts.
function create({ root, home, name, edition = {}, web = null, holdJoin = false, onState = () => {} }) {
  const at = files(home), pipe = newPipe(name), node = WIN ? path.join(root, "runtime", "node.exe") : fs.existsSync(path.join(root, "runtime", "node")) ? path.join(root, "runtime", "node") : "node";
  let child = null, stopping = null, stopped = () => {}, quickFails = 0, retry = null, held = holdJoin;
  const env = { ...process.env, NODE_ENV: "production", TORIKBOT_EDITION: "windows", TORIKBOT_LOCAL_ONLY: "true", TORIKBOT_SUPERVISED: "true", TORIKBOT_PIPE: pipe,
    TORIKBOT_DATA_DIR: at.data, DB_PATH: path.join(at.data, "storage.db"), MC_AUTH_FOLDER: path.join(at.data, "minecraft-auth"), STOP_STAGGER_MAX_SECONDS: "4" };
  for (const k of ["TORIKBOT_PLUGIN_STORE", "TORIKBOT_PLUGIN_STORE_KEYS", "TORIKBOT_HOLD_JOIN"]) delete env[k];
  if (edition.pluginStore) Object.assign(env, { TORIKBOT_PLUGIN_STORE: edition.pluginStore, TORIKBOT_PLUGIN_STORE_KEYS: (edition.updateKeys || []).join(",") });
  if (!WIN) env.TORIKBOT_EDITION = process.platform === "darwin" ? "mac" : "linux";
  if (web) { delete env.TORIKBOT_PIPE; Object.assign(env, web); }
  for (const k of Object.keys(env)) if (/^(NODE_OPTIONS|ELECTRON_.*|CHROME_.*)$/i.test(k)) delete env[k];

  function openLog() {
    const file = path.join(at.logs, "torikbot.log");
    try { if (fs.statSync(file).size > MAX_LOG) fs.renameSync(file, path.join(at.logs, "torikbot-previous.log")); } catch {}
    return fs.openSync(file, "a");
  }
  function start() {
    retry = null;
    const began = Date.now(), log = openLog();
    const mine = child = spawn(node, ["--require", path.join(__dirname, "stop-hook.js"), path.join(root, "app", "core", "src", "server.js")], { cwd: home, env: held ? { ...env, TORIKBOT_HOLD_JOIN: "1" } : env, stdio: ["ignore", log, log, "ipc"], windowsHide: true, detached: !WIN });
    fs.closeSync(log);
    let over = false;   // detached: Ctrl+C in a terminal reaches only this program, which then stops it properly
    const ended = code => {
      if (over) return; over = true; child = null;
      if (stopping) return stopped();
      quickFails = code && Date.now() - began < 60000 ? quickFails + 1 : 0;
      // Up to 5: a core update that fails is rolled back on the fourth start.
      if (quickFails >= 5) return onState("failed", "TorikBot keeps stopping right after it starts.");
      onState("restarting", code ? "TorikBot stopped unexpectedly. Starting it again..." : "Restarting...");
      retry = setTimeout(start, code ? 1000 * 2 ** quickFails : 500);
    };
    mine.on("error", e => { fs.appendFileSync(path.join(at.logs, "torikbot.log"), `Could not start: ${e.message}\n`); ended(1); });
    mine.on("exit", code => ended(code ?? 1));
    (async () => {
      for (let i = 0; i < 240 && child === mine; i++) {
        if (await answers(web ? Number(web.WEB_PORT) : pipe)) { if (child === mine) onState("ready"); return; }
        await new Promise(r => setTimeout(r, 250));
      }
    })();
  }
  // Asks TorikBot to stop and waits for it; after 25 seconds it is ended.
  function stop() {
    return stopping ||= new Promise(resolve => {
      clearTimeout(retry); clearInterval(watch);
      stopped = () => { clearTimeout(limit); fs.rmSync(at.running, { force: true }); resolve(); };
      const limit = setTimeout(() => { child?.kill(); stopped(); }, 25000);
      if (!child) return stopped();
      if (child.connected) child.send("stop"); else child.kill();
    });
  }
  function join() { if (!held) return; held = false; if (child?.connected) child.send("join"); }
  fs.mkdirSync(at.data, { recursive: true }); fs.mkdirSync(at.logs, { recursive: true });
  fs.rmSync(at.stop, { force: true });
  fs.writeFileSync(at.running, JSON.stringify({ pid: process.pid, pipe }));
  // stop.js (the installer and the uninstaller) asks through this file.
  const watch = setInterval(() => { if (fs.existsSync(at.stop)) { fs.rmSync(at.stop, { force: true }); onState("stop-asked"); } }, 1000);
  start();
  return { pipe, stop, join, logs: at.logs, get running() { return !!child; } };
}
module.exports = { create, files, alive, answers };
