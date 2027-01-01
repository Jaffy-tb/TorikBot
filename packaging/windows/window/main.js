// TorikBot's window on Windows, Linux and Mac (Electron's main process). backend.js runs TorikBot itself, bridge.js
// connects the window to it. Everything TorikBot saves is in %LOCALAPPDATA%\TorikBot, never in the
// program folder. What Linux and Macs do differently is in linux.js and mac.js (packaging/linux/window, packaging/mac/window).
const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, powerMonitor, screen, session, shell } = require("electron");
const fs = require("node:fs"), path = require("node:path");
const edition = require("./edition.json"), { name: NAME, appId, dataFolder, origin: ORIGIN } = edition;
const backend = require("./backend"), { createBridge } = require("./bridge"), updating = require("./updates"), updateSource = require("./update-source");

const linux = process.platform === "linux" ? require("./linux") : null, mac = process.platform === "darwin" ? require("./mac") : null, own = linux || mac;
const HOME = process.env.TORIKBOT_HOME || path.join(mac ? app.getPath("appData") : process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData", "Local"), dataFolder);
const PROGRAM = mac ? path.join(process.resourcesPath, "torikbot") : path.resolve(process.resourcesPath, "..", ".."), ROOT = own ? HOME : PROGRAM;   // on Linux and Macs the program's own files must stay as they are, so TorikBot runs from a copy
const SAVED = path.join(HOME, "window", "window.json"), ICON = path.join(PROGRAM, own ? "torikbot.png" : "torikbot.ico");
const VERSION = (() => { try { return require(path.join(PROGRAM, "app", "package.json")).version; } catch { return "0.0.0"; } })();
const CHECK_EVERY = (edition.updateCheckMinutes || 60) * 60 * 1000;
// How the window comes back after an update: as it was, never in front of what somebody is doing (updates.js, installer.iss).
const BACK = { hidden: "--hidden", minimized: "--minimized", behind: "--behind" };
const how = Object.keys(BACK).find(k => process.argv.includes(BACK[k])) || "shown";
const HIDDEN_FOR = 10 * 60 * 1000;   // a window hidden this long is closed for real, which frees its memory

fs.mkdirSync(path.join(HOME, "window"), { recursive: true });
app.setPath("userData", path.join(HOME, "window"));
app.setName(NAME); app.setAppUserModelId(appId);
app.commandLine.appendSwitch("lang", "en-US");
// The window itself never needs the network (bridge.js answers all of it), so Chromium gets none.
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND"); app.commandLine.appendSwitch("no-proxy-server");
if (!app.requestSingleInstanceLock()) app.exit(0); else main();

function main() {
  let win = null, tray = null, bots = null, bridge = null, state = "starting", detail = "", page = `${ORIGIN}/`, freeing = null, quitting = false, openAgain = false, updates = null, offering = false, offered = "", used = Date.now(), readySince = 0, told = null;
  const saved = (() => { try { return JSON.parse(fs.readFileSync(SAVED, "utf8")); } catch { return {}; } })();
  const save = change => { Object.assign(saved, change); try { fs.writeFileSync(SAVED, JSON.stringify(saved)); } catch {} };
  const ours = url => { try { const u = new URL(url); return u.protocol === "https:" && bridge.has(u.host); } catch { return false; } };
  const outside = url => { if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {}); };

  // ---- the window
  function status() {
    const text = { starting: ["Starting TorikBot", "", 1], restarting: ["Restarting TorikBot", detail, 1], failed: ["TorikBot could not start", `${detail}\nDetails are in ${path.join(HOME, "logs", "torikbot.log")}\n${own ? "Quit TorikBot, then start it again." : "Quit TorikBot from its icon by the clock, then start it again."}`, 0] }[state];
    return { query: { title: text[0], text: text[1], busy: String(text[2]) } };
  }
  const show = () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } else open(); };
  const load = () => { if (!win || win.isDestroyed()) return; (state === "ready" ? win.loadURL(page) : win.loadFile(path.join(__dirname, "status.html"), status())).catch(() => {}); };
  function place() {
    const b = saved.bounds; if (!b) return { width: 1320, height: 860 };
    const area = screen.getDisplayMatching(b).workArea;   // the screen it was on may be gone
    return b.x < area.x + area.width - 80 && b.x + b.width > area.x + 80 && b.y >= area.y - 10 && b.y < area.y + area.height - 80 ? b : { width: b.width, height: b.height };
  }
  function open(back = "shown") {
    win = new BrowserWindow({ ...place(), minWidth: 480, minHeight: 400, show: false, title: NAME, icon: ICON, backgroundColor: "#0f1412", autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false, spellcheck: false } });
    const mine = win, wc = win.webContents; mine.coming = back;   // until it is shown
    // Maximizing takes the focus, so a window that comes back without it does that once somebody goes to it.
    let big = !!saved.maximized;
    if (big && back === "shown") win.maximize(); else if (big) win.once("focus", () => { if (!mine.isDestroyed()) mine.maximize(); });
    win.on("maximize", () => { big = true; }); win.on("unmaximize", () => { big = false; });
    win.once("ready-to-show", () => { if (mine.isDestroyed()) return; mine.coming = null; if (quitting || mine.isVisible()) return; if (back === "minimized") mine.minimize(); else if (back === "behind") mine.showInactive(); else mine.show(); });
    wc.on("input-event", () => { used = Date.now(); });
    win.on("focus", () => offer());
    wc.on("dom-ready", () => { if (ours(wc.getURL())) wc.insertCSS("html{scrollbar-color:#3a4d43 #0f1412}").catch(() => {}); });   // dark scroll bars
    win.on("page-title-updated", e => { e.preventDefault(); });
    win.on("show", () => clearTimeout(freeing));
    const remember = win.remember = () => { if (!mine.isDestroyed()) save({ maximized: big, bounds: mine.getNormalBounds() }); };
    win.on("close", e => {
      remember();
      if (quitting) return;
      e.preventDefault(); closing(mine);
    });
    win.on("session-end", () => quit());   // Windows is shutting down or signing out
    win.on("closed", () => { if (win === mine) win = null; });
    wc.on("did-navigate", (_e, url) => { if (ours(url)) page = url; });
    wc.on("did-navigate-in-page", (_e, url, top) => { if (top && ours(url)) page = url; });
    wc.on("will-navigate", e => { if (!ours(e.url)) { e.preventDefault(); outside(e.url); } });
    wc.setWindowOpenHandler(({ url }) => { if (ours(url)) win?.loadURL(url).catch(() => {}); else outside(url); return { action: "deny" }; });
    wc.on("render-process-gone", (_e, d) => { if (d.reason !== "clean-exit" && !quitting) setTimeout(load, 500); });
    wc.on("before-input-event", (e, k) => {
      if (k.type !== "keyDown") return;
      const key = k.key.toLowerCase(), zoom = { "=": 0.5, "+": 0.5, "-": -0.5, 0: 0 }[key], ctrl = mac ? k.meta : k.control;
      if (key === "f5" || (ctrl && !k.shift && !k.alt && key === "r")) { e.preventDefault(); load(); }
      else if (ctrl && !k.alt && zoom !== undefined) { e.preventDefault(); wc.setZoomLevel(zoom ? Math.min(4, Math.max(-3, wc.getZoomLevel() + zoom)) : 0); }
      else if (mac ? ctrl && key === "[" : k.alt && key === "arrowleft") { e.preventDefault(); wc.navigationHistory.goBack(); }
      else if (mac ? ctrl && key === "]" : k.alt && key === "arrowright") { e.preventDefault(); wc.navigationHistory.goForward(); }
    });
    wc.on("context-menu", (_e, p) => {
      const items = [];
      if (p.isEditable) items.push({ role: "cut", enabled: p.editFlags.canCut });
      if (p.isEditable || p.selectionText) items.push({ role: "copy", enabled: p.editFlags.canCopy });
      if (p.isEditable) items.push({ role: "paste", enabled: p.editFlags.canPaste }, { role: "selectAll" });
      if (items.length) Menu.buildFromTemplate(items).popup({ window: mine });
    });
    load();
  }
  // Closing asks once whether the bots should go on playing; the answer can be changed on the icon's menu.
  async function closing(w) {
    if (typeof saved.keepRunning !== "boolean") {
      const { response, checkboxChecked } = await dialog.showMessageBox(w, { type: "question", title: NAME, message: "Keep the bots running?",
        detail: `${NAME} can go on in the background. ${own ? own.BACKGROUND : "Its icon by the clock opens it again or quits it."}`, buttons: ["Keep running", `Quit ${NAME}`, "Cancel"], defaultId: 0, cancelId: 2, noLink: true, checkboxLabel: "Remember my answer", checkboxChecked: true });
      if (response === 2) return;
      if (checkboxChecked) { save({ keepRunning: response === 0 }); menu(); }
      if (response === 1) return quit();
    } else if (!saved.keepRunning) return quit();
    if (w.isDestroyed()) return;
    if (mac && w.isFullScreen()) { w.once("leave-full-screen", () => { if (!w.isDestroyed()) w.hide(); }); w.setFullScreen(false); }   // hiding a full screen window on a Mac leaves a black screen
    else w.hide();
    clearTimeout(freeing); freeing = setTimeout(() => { if (win === w && !w.isDestroyed() && !w.isVisible()) w.destroy(); }, HIDDEN_FOR);
  }

  // ---- the icon by the clock (on a Mac: in the menu bar)
  function menu() {
    if (mac) mac.menu({ Menu, name: NAME, quitting, ready: updates?.state.step === "idle", automatic: isAutomatic(), onCheck: () => checkNow(), onAutomatic: automatic, onQuit: () => quit() });
    tray?.setToolTip(quitting ? `${NAME}: the bots are leaving the server...` : NAME);
    tray?.setContextMenu(Menu.buildFromTemplate(quitting ? [{ label: "Stopping: the bots are leaving the server...", enabled: false }] : [
      { label: `Open ${NAME}`, click: show },
      { label: "Keep running when the window closes", type: "checkbox", checked: saved.keepRunning !== false, click: i => save({ keepRunning: i.checked }) },
      { type: "separator" },
      updates?.state.latest ? { label: `Update to ${updates.state.latest}`, enabled: updates.state.step === "idle", click: () => update() } : { label: "Check for updates", enabled: updates?.state.step === "idle", click: () => checkNow() },
      ...(linux ? [] : [{ label: "Install updates automatically", type: "checkbox", checked: isAutomatic(), click: i => automatic(i.checked) }]),
      { type: "separator" }, { label: `Quit ${NAME}`, click: () => quit() }]));
  }
  async function quit() {
    if (quitting) return; quitting = true; menu();
    const updated = updates?.state.step === "installing", back = wayBack();
    if (win && !win.isDestroyed()) { win.remember(); win.hide(); }
    if (updated) save({ page });
    await bots?.stop();
    // On Windows the installer starts the new version itself. Starting this one now would keep its files in use.
    // On Linux somebody has just typed the password, so there it may come to the front.
    if (updated && own) app.relaunch({ args: [...process.argv.slice(1).filter(a => !Object.values(BACK).includes(a)), ...(BACK[back] && !(linux && back === "behind") && !openAgain ? [BACK[back]] : [])] });
    else if (openAgain && !updated) app.relaunch();
    app.exit(0);
  }

  // ---- updates (updates.js)
  const say = (message, detail = "") => { const o = { type: "info", title: NAME, message, detail, buttons: ["OK"], noLink: true }; return win?.isVisible() ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o); };
  const isAutomatic = () => !linux && updating.automatic(saved);   // Linux asks for a password, so never by itself there
  const automatic = on => { save({ autoUpdate: on }); if (!on) { told = null; updates.set({ installsAt: null }); } menu(); if (on) idleUpdate(); };
  const inView = () => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  const wayBack = () => !win || win.isDestroyed() ? "hidden" : win.coming ? win.coming : win.isMinimized() ? "minimized" : !win.isVisible() ? "hidden" : win.isFocused() ? "shown" : "behind";
  const update = async () => updates.page ? outside(updates.page) : updates.install({ how: wayBack() }).catch(e => say("The update could not be installed", `${e.message}. ${NAME} goes on as it was.`));
  async function checkNow() {
    await updates.look();
    if (updates.found) offer(true); else say(updates.state.error ? "Could not check for updates" : `${NAME} ${VERSION} is the newest version`, updates.state.error);
  }
  // The pop-up: once for each version and start, when the window is in use. Never by itself with automatic
  // updates on: those try again on their own, and every page has a line about it (update-note.js).
  async function offer(asked = false) {
    const u = updates?.found;
    if (!u || offering || quitting || updates.state.step !== "idle" || (!asked && (offered === u.version || isAutomatic() || !win?.isVisible()))) return;
    offering = true; offered = u.version;
    const o = { type: "info", title: NAME, message: `${NAME} ${u.version} is available`, detail: `${u.notes ? `${u.notes}\n\n` : ""}You have ${VERSION}. ${updates.page ? "Its page on the website opens, where you can download it." : "The bots leave the server for a minute or two and come back after the update."} Your data stays.`,
      buttons: [updates.page ? "Open the website" : "Update", "Later"], defaultId: 0, cancelId: 1, noLink: true, ...(linux ? {} : { checkboxLabel: "Install updates automatically from now on", checkboxChecked: isAutomatic() }) };
    const { response, checkboxChecked } = await (win?.isVisible() ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o)).finally(() => { offering = false; });
    if (!linux && checkboxChecked !== isAutomatic()) { save({ autoUpdate: checkboxChecked }); menu(); }
    if (response === 0) update();
  }
  // Automatic: downloads as soon as a version is found, then installs at a good moment (moment() in updates.js).
  function idleUpdate() {
    if (!isAutomatic() || quitting || updates.state.step !== "idle" || !updates.due()) return;
    if (updates.state.ready !== updates.found.version) return void updates.fetch("automatic").then(idleUpdate, () => {});
    readySince ||= Date.now();
    const now = Date.now(), what = updating.moment({ now, since: readySince, used, inView: inView(), told });
    if (what === "wait") { if (told) { told = null; updates.set({ installsAt: null }); } return; }
    if (what === "notice") { if (!told) { told = now; updates.set({ installsAt: now + updating.NOTICE }); } return; }
    told = null; updates.install({ how: wayBack(), by: "automatic" }).catch(() => {});
  }
  const within = (work, ms) => Promise.race([work, new Promise(ok => { setTimeout(ok, ms); })]);
  // At every start: looks for a new version and installs it before any bot logs in, whether the window is in
  // use or not. A website that is slow or can't be reached holds the bots up for 5 seconds at most, a slow
  // download for 3 minutes; the update then goes in later. justFailed: the installer has only just started this
  // version again, so trying at once would go round in circles. Without automatic updates (and on Linux) the bots
  // don't wait: nothing goes in before somebody presses Update.
  async function updateFirst(justFailed) {
    const auto = isAutomatic(); if (!auto) bots.join();
    try {
      await within(updateSource.ready, 20000);   // some editions can only ask once TorikBot itself runs
      await within(updates.look(), 5000);
      if (!auto || !isAutomatic() || justFailed || quitting || !updates.due({ atStart: true })) return;
      updates.set({ first: true });
      if (await within(updates.fetch("automatic").then(() => true), 3 * 60000) !== true || quitting || !isAutomatic()) return;
      await updates.install({ how: wayBack(), by: "automatic" });
      for (let i = 0; i < 120 && !quitting && updates.state.step === "installing"; i++) await new Promise(ok => setTimeout(ok, 1000));   // the installer asks TorikBot to stop
    } catch {} finally { updates.set({ first: false }); if (!quitting) bots.join(); }
  }
  function startUpdates() {
    let shown = "";
    updates = updating.create({ edition, version: VERSION, folder: path.join(HOME, "window", "update"), source: updateSource, saved, save, log: line => { try { fs.appendFileSync(path.join(bots.logs, "updates.log"), `${new Date().toISOString()} ${line}\n`); } catch {} }, ...(own ? { system: own.updates(edition, { exe: process.execPath }), onInstalled: () => quit() } : {}), onChange(s) {
      const now = `${s.step} ${s.latest}`; if (now !== shown) { shown = now; menu(); }
      if (win && !win.isDestroyed()) win.setProgressBar(s.step === "downloading" ? s.percent / 100 : -1);
    } });
    const at = saved.installing?.at || 0, last = updates.outcome();
    if (last === "installed") tray?.displayBalloon?.({ title: NAME, content: `Updated to ${VERSION}.`, iconType: "info" });
    const again = () => setTimeout(async () => { await updates.look(); done(); }, updates.nextLook(CHECK_EVERY) * (0.9 + Math.random() * 0.2));
    const done = () => { offer(); idleUpdate(); again(); };
    updateFirst(last === "failed" && Date.now() - at < 15 * 60000).then(done);
    setInterval(idleUpdate, 10000);
    const answer = () => Response.json({ ...updates.state, automatic: linux ? null : isAutomatic(), failed: last === "failed" });
    bridge.answer("/window/updates", async request => {
      if (request.method === "POST") {
        const { automatic: on, action } = await request.json().catch(() => ({}));
        if (typeof on === "boolean") automatic(on);
        if (action === "check") await updates.look();
        if (action === "install" && updates.found && updates.state.step === "idle") update();
      }
      return answer();
    });
    menu();
  }

  app.on("second-instance", (_e, args) => { if (args.some(a => Object.values(BACK).includes(a))) return; if (quitting) openAgain = true; else if (app.isReady()) show(); });
  app.on("window-all-closed", () => {});
  app.on("before-quit", e => { if (!quitting) { e.preventDefault(); quit(); } });
  process.on("uncaughtException", e => { try { fs.appendFileSync(path.join(HOME, "logs", "window.log"), `${new Date().toISOString()} ${e.stack}\n`); } catch {} });
  app.whenReady().then(async () => {
    if (own && !await own.start({ app, dialog, shell, program: PROGRAM, home: HOME, name: NAME })) return app.exit(0);
    const s = session.defaultSession;
    if (mac) { app.on("activate", () => { if (quitting) openAgain = true; else show(); }); powerMonitor.on("shutdown", e => { e.preventDefault(); quit(); }); }   // a click on its icon in the Dock; the Mac is shutting down
    else Menu.setApplicationMenu(null);
    s.setSpellCheckerEnabled(false);
    const allowed = new Set(["clipboard-sanitized-write"]);
    s.setPermissionRequestHandler((_wc, what, done) => done(allowed.has(what)));
    s.setPermissionCheckHandler((_wc, what) => allowed.has(what));
    bridge = createBridge({ session: s });
    bots = backend.create({ root: ROOT, home: HOME, name: dataFolder.toLowerCase(), edition, holdJoin: true, onState(now, why = "") {
      if (now === "stop-asked") return quit();
      const first = state !== "ready" && now === "ready"; state = now; detail = why;
      // An open page waits for a restart by itself; only the page about starting has to change.
      if (now === "failed" || (first && !ours(win?.webContents.getURL() || "")) || (now !== "ready" && !ours(win?.webContents.getURL() || ""))) load();
    } });
    bridge.open(new URL(ORIGIN).host, bots.pipe);
    try { tray = new Tray(mac ? mac.ICON : nativeImage.createFromPath(ICON)); if (!mac) tray.on("click", show); menu(); }
    catch { save({ keepRunning: false }); }   // no icon to come back from: closing quits
    if (saved.page) { if (ours(saved.page)) page = saved.page; save({ page: undefined }); }   // the page that was open before an update
    if (how !== "hidden" || !tray) open(how === "hidden" ? "shown" : how);
    startUpdates();
  });
}
