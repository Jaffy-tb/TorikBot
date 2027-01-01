// What TorikBot's window does differently on Linux (packaging/windows/window/main.js loads it there).
// The package's files in /opt/torikbot belong to the system (on a Mac, changing the app breaks its signature). TorikBot adds plugins to its own program folder
// and can update its core, so each person runs a copy of that part: <home>/app, with the packages linked.
const fs = require("node:fs"), path = require("node:path");
const { files, alive } = require(fs.existsSync(path.join(__dirname, "backend.js")) ? "./backend" : "../../windows/window/backend");   // beside it in the package, not in the source

const BACKGROUND = "Open it again from your apps menu. To quit it, right-click its icon there or by the clock.";

// Puts the program's files in home. After an update they are replaced; plugins and data stay (core brings
// the plugins up to date itself).
function prepare(program, home) {
  const app = path.join(home, "app"), from = path.join(program, "app"), mark = path.join(app, ".build"), build = fs.readFileSync(path.join(from, ".build"), "utf8");
  const link = (to, at) => { let now = null; try { now = fs.readlinkSync(at); } catch {} if (now !== to) { fs.rmSync(at, { recursive: true, force: true }); fs.symlinkSync(to, at); } };
  fs.mkdirSync(app, { recursive: true, mode: 0o700 });
  link(path.join(program, "runtime"), path.join(home, "runtime"));
  link(path.join(from, "node_modules"), path.join(app, "node_modules"));
  link(path.join(from, "plugin-library"), path.join(app, "plugin-library"));
  let have = ""; try { have = fs.readFileSync(mark, "utf8"); } catch {}
  if (have === build) return false;
  fs.rmSync(mark, { force: true });   // written last, so a copy that was cut short is made again
  fs.rmSync(path.join(app, "core"), { recursive: true, force: true });
  fs.cpSync(path.join(from, "core"), path.join(app, "core"), { recursive: true });
  fs.copyFileSync(path.join(from, "package.json"), path.join(app, "package.json"));
  fs.writeFileSync(mark, build);
  return true;
}

// TorikBot already running for this person: { server: port or null }, or null.
function running(home) {
  let r; try { r = JSON.parse(fs.readFileSync(files(home).running, "utf8")); } catch { return null; }
  if (r.pid === process.pid || !alive(r.pid)) return null;
  let command = ""; try { command = fs.readFileSync(`/proc/${r.pid}/cmdline`, "latin1"); } catch {}
  return /torikbot/i.test(command) ? { server: r.port || null } : null;   // else the number belongs to another program now
}

const isNew = home => !fs.existsSync(path.join(files(home).data, "storage.db"));
// Before anything runs. False: it runs already, or the person closed the question.
async function start({ dialog, shell, program, home, name }) {
  const other = running(home);
  if (other) {
    const { response } = await dialog.showMessageBox({ type: "info", title: name, message: `${name} is already running as a server`, detail: other.server ? `Its dashboard is at http://localhost:${other.server}. To use this window instead, stop the server first: torikbot --quit` : "Quit it first: torikbot --quit", buttons: other.server ? ["Open the dashboard", "Close"] : ["Close"], defaultId: 0, cancelId: other.server ? 1 : 0, noLink: true });
    if (other.server && response === 0) await shell.openExternal(`http://localhost:${other.server}`).catch(() => {});
    return false;
  }
  return firstStart({ dialog, program, home, name });
}
// Puts the files in place and, the first time, asks which plugins to start with (Macs do this too, mac.js).
async function firstStart({ dialog, program, home, name }) {
  try { prepare(program, home); }
  catch (e) { dialog.showErrorBox(name, `${name} could not prepare its files in ${home}.\n${e.message}`); return false; }
  const choice = path.join(files(home).data, "plugins-choice.txt");
  if (isNew(home) && !fs.existsSync(choice)) {
    const { response } = await dialog.showMessageBox({ type: "question", title: name, message: "Which plugins do you want to start with?", detail: "Every job a bot can do is a plugin, such as storage, crafting or farming. You can add and remove plugins at any time on the Plugins page.",
      buttons: ["All plugins (recommended)", "No plugins", "Cancel"], defaultId: 0, cancelId: 2, noLink: true });
    if (response === 2) return false;
    fs.mkdirSync(path.dirname(choice), { recursive: true }); fs.writeFileSync(choice, response === 1 ? "none" : "all");
  }
  return true;
}

// Updates (updates.js): a .deb of its own, never the Windows installer. The system's package manager
// installs it and asks for the password.
const updates = ({ app }) => ({ app: () => `${app}-linux`, file: () => version => `${app}_${version}_amd64.deb`,
  start: file => ["pkexec", ["/usr/bin/apt-get", "install", "-y", "-o", "DPkg::Lock::Timeout=60", file]] });

module.exports = { BACKGROUND, prepare, running, start, firstStart, updates };
