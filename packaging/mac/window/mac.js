// What TorikBot's window does differently on a Mac (packaging/windows/window/main.js loads it there).
// The app is signed as a whole, so nothing in it may change. As on Linux, TorikBot runs from a copy in
// ~/Library/Application Support/TorikBot, which plugins and core updates can change.
const fs = require("node:fs"), path = require("node:path"), { execFileSync } = require("node:child_process");
const { firstStart } = require(fs.existsSync(path.join(__dirname, "linux.js")) ? "./linux" : "../../linux/window/linux");   // beside it in the app, not in the source

const BACKGROUND = "Its icon in the menu bar or in the Dock opens it again. Quit it from the menu bar.";
const ICON = path.join(__dirname, "menuTemplate.png");   // "Template": macOS colors it to fit the menu bar; menuTemplate@2x.png is for sharp screens

// The app comes in two builds. The Intel one also runs on an Apple chip; its next update then is the Apple one.
function chip() {
  if (process.arch === "arm64") return "apple";
  try { return execFileSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() === "1" ? "apple" : "intel"; } catch { return "intel"; }
}
const CHIP = chip(), SUFFIX = `-mac-${CHIP}`, LABEL = { apple: "Apple", intel: "Intel" };
const fileName = (name, which, version) => `${name}-Mac-${LABEL[which]}-${version}.zip`;

// Before anything runs. False: the app starts again from the Applications folder, or the person closed the question.
async function start({ app, dialog, program, home, name }) {
  // Opened where it was downloaded, macOS runs a hidden read-only copy of it, which can't be updated.
  if (!app.isInApplicationsFolder() && !process.env.TORIKBOT_HOME) {
    const { response } = await dialog.showMessageBox({ type: "question", title: name, message: `Move ${name} to your Applications folder?`, detail: `From there ${name} can update itself.`, buttons: ["Move to Applications", "Not now"], defaultId: 0, cancelId: 1, noLink: true });
    if (response === 0) {
      try { if (app.moveToApplicationsFolder()) return false; }   // that starts the moved app
      catch (e) { await dialog.showMessageBox({ type: "info", title: name, message: `${name} could not be moved`, detail: `${e.message}\nYou can drag it to your Applications folder yourself later.`, buttons: ["OK"], noLink: true }); }
    }
  }
  return firstStart({ dialog, program, home, name });
}

// The menus at the top of the screen. Without the Edit menu, copy and paste don't work in the window.
function menu({ Menu, name, quitting, ready, automatic, onCheck, onAutomatic, onQuit }) {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: name, submenu: [
      { role: "about", label: `About ${name}` }, { type: "separator" },
      { label: "Check for Updates...", enabled: ready && !quitting, click: onCheck },
      { label: "Install Updates Automatically", type: "checkbox", checked: automatic, click: i => onAutomatic(i.checked) }, { type: "separator" },
      { role: "hide", label: `Hide ${name}` }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" },
      { label: `Quit ${name}`, accelerator: "Command+Q", enabled: !quitting, click: onQuit }] },
    { role: "editMenu" }, { role: "windowMenu" }]));
}

// Updates (updates.js): a zip with the whole app. update.sh puts it in the old one's place while TorikBot
// still runs; TorikBot then stops and starts as the new version. exe: .../TorikBot.app/Contents/MacOS/TorikBot
const updates = ({ app, name }, { exe = "", which = CHIP } = {}) => ({ app: () => `${app}-mac-${which}`, file: () => version => fileName(name, which, version),
  start: file => ["/bin/sh", [path.join(__dirname, "update.sh"), file, path.resolve(exe, "../../.."), name, path.join(path.dirname(path.dirname(file)), "update-problem.txt")]] });

module.exports = { BACKGROUND, ICON, SUFFIX, LABEL, fileName, start, menu, updates };
