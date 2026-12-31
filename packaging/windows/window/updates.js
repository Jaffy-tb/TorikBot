// Finds, checks and installs new versions. An update counts only if its description is signed with the
// key that belongs to this edition (edition.json), names this edition and is newer than this version; the
// installer has to match the size and SHA-256 in that description. A website that was broken into can't
// make TorikBot run anything.
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), { spawn } = require("node:child_process"), { once } = require("node:events");

const MINUTE = 60 * 1000;
const RETRY = [10 * MINUTE, 20 * MINUTE, 60 * MINUTE];   // how long automatic installing waits after a failed download
const AGAIN = 24 * 60 * MINUTE;   // after an update that did not install: once a day, and at every start
const BLOCKED = 60 * MINUTE;       // after one that another program was in the way of: 1, 2, 4, ... hours
const QUIET = 5 * MINUTE, LATEST = 30 * MINUTE, NOTICE = MINUTE;   // moment()

// -1, 0 or 1. 1.1.0 is newer than 1.1.0-beta.5, which is newer than 1.1.0-beta.4. null: not a version.
const VERSION = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
function compare(a, b) {
  const x = VERSION.exec(a), y = VERSION.exec(b); if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) if (+x[i] !== +y[i]) return +x[i] < +y[i] ? -1 : 1;
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0;
  const p = x[4].split("."), q = y[4].split(".");
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1; if (q[i] === undefined) return 1;
    if (p[i] === q[i]) continue;
    const n = /^\d+$/.test(p[i]), m = /^\d+$/.test(q[i]);
    return (n && m ? +p[i] < +q[i] : n !== m ? n : p[i] < q[i]) ? -1 : 1;
  }
  return 0;
}
// How updates are named and installed. Linux has its own (packaging/linux/window/linux.js).
// how: the way the window comes back (BACK in main.js). Unless it was in use, the installer shows nothing either.
const WINDOWS = { app: app => app, file: name => version => `${name}-Setup-${version}.exe`,
  start: (file, how) => [file, [how === "shown" ? "/SILENT" : "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", `/relaunch=${how}`]] };
// The checked description { app, version, file, size, sha256, notes }, or an error that says why not.
function check(described, { app, name, keys, file = WINDOWS.file(name) }) {
  const body = Buffer.from(String(described?.update || ""), "base64"), signature = Buffer.from(String(described?.signature || ""), "base64");
  const signed = signature.length === 64 && keys.some(k => { try { return crypto.verify(null, body, crypto.createPublicKey({ key: Buffer.from(k, "base64"), format: "der", type: "spki" }), signature); } catch { return false; } });
  if (!signed) throw Error("The update's signature is wrong");
  const u = JSON.parse(body.toString("utf8"));
  if (u.app !== app) throw Error("The update is for another program");
  if (!VERSION.test(u.version) || !Number.isSafeInteger(u.size) || u.size <= 0 || u.size > 1024 ** 3 || !/^[0-9a-f]{64}$/.test(u.sha256) || u.file !== file(u.version)) throw Error("The update's description is damaged");
  return { app: u.app, version: u.version, file: u.file, size: u.size, sha256: u.sha256, notes: String(u.notes || "").slice(0, 1000) };
}

// When an update that is ready may go in: "install", "notice" (tell first) or "wait". A window nobody can see
// is no reason to wait. One in view waits for 5 minutes without mouse or keyboard, 30 minutes at the most, and
// then says so for a minute; using the window calls it off, unless the 30 minutes are over.
// since: when the update was ready; used: last mouse or keyboard use; told: when the notice began, or null.
function moment({ now, since, used, inView, told }) {
  if (!inView) return "install";
  if (now - used < QUIET && now - since < LATEST - NOTICE) return "wait";
  return told && now - told >= NOTICE ? "install" : "notice";
}

// source: update-source.js. saved/save: the window's own settings. onChange(state) after every step.
function create({ edition, version, folder, source, saved, save, onChange = () => {}, log = () => {}, run = spawn, system = WINDOWS, onInstalled = null }) {
  const state = { version, latest: null, notes: "", step: "idle", percent: 0, error: "", checkedAt: null, ready: null, installsAt: null, blocked: "" };   // ready: the version that is downloaded and checked; blocked: what was in the way of the last try; step: idle, checking, downloading, installing
  const set = change => { Object.assign(state, change); onChange(state); };
  let found = null, busy = null, installing = null, waitUntil = 0, failed = 0, readyAt = 0, unreachable = 0, told = "", running = false;   // running: an installer is at work
  // One line for each update: from, to, who started it, what came of it.
  const report = (to, by, result) => { const line = `Update ${version} -> ${to}, ${by || "by button"}: ${result}`; if (line !== told) log(told = line); };

  // Why the installer changed nothing, in its own words (installer.iss): "" without a word from it.
  const problemFile = path.join(path.dirname(folder), "update-problem.txt");
  const problem = () => { try { const text = fs.readFileSync(problemFile, "utf8"); fs.rmSync(problemFile, { force: true }); return text.replace(/^\uFEFF/, "").trim().slice(0, 500); } catch { return ""; } };
  // Remembers that another program was in the way, so the next try comes sooner than after a real failure.
  const blocked = why => { set({ blocked: why }); const last = saved.installing; if (last) save({ installing: { ...last, blocked: (last.blocked || 0) + 1 } }); };

  async function look() {
    set({ step: "checking", error: "" });
    try {
      const described = await source.describe();
      const u = described ? check(described, { app: system.app(edition.app), name: edition.name, keys: edition.updateKeys || [], file: system.file(edition.name) }) : null;
      found = u && compare(u.version, version) === 1 ? { ...u, described } : null; unreachable = 0;
      if (state.ready !== found?.version) set({ ready: null });
      set({ step: "idle", latest: found?.version || null, notes: found?.notes || "", checkedAt: Date.now() });
    } catch (e) { unreachable++; set({ step: "idle", error: e.message }); }
    return found;
  }
  async function matches(file, u) {
    const hash = crypto.createHash("sha256"); let size = 0;
    try { for await (const part of fs.createReadStream(file)) { size += part.length; hash.update(part); } } catch { return false; }
    return size === u.size && hash.digest("hex") === u.sha256;
  }
  async function fetchInstaller(u) {
    const file = path.join(folder, u.file), part = `${file}.part`;
    if (await matches(file, u)) return file;
    fs.rmSync(folder, { recursive: true, force: true }); fs.mkdirSync(folder, { recursive: true });
    const from = await source.download(u.described), to = fs.createWriteStream(part); let size = 0, shown = 0;
    try {
      for await (const chunk of from) {
        size += chunk.length; if (size > u.size) throw Error("The download is larger than it should be");
        if (!to.write(chunk)) await once(to, "drain");
        const percent = Math.floor(size / u.size * 100); if (percent !== shown) set({ percent: shown = percent });
      }
      await new Promise((ok, no) => { to.once("error", no); to.end(ok); });
    } catch (e) { from.destroy?.(); to.destroy(); fs.rmSync(part, { force: true }); throw e; }
    if (!await matches(part, u)) { fs.rmSync(part, { force: true }); throw Error("The download doesn't match the update's checksum"); }
    fs.renameSync(part, file);
    return file;
  }
  // Downloads and checks the newest version. Asks again first: a newer one may be out by now, and then the
  // older download is gone.
  async function fetch(by) {
    if (state.ready && state.ready === found?.version && Date.now() - readyAt < MINUTE) return { u: found, file: await fetchInstaller(found) };   // only just done: checked once more, not asked for again
    if (!found) throw Error("There is no update to install");
    const wait = e => { waitUntil = Date.now() + Math.max(RETRY[Math.min(failed++, RETRY.length - 1)], e.retryAfterMs || 0); return e; };
    await look();
    if (state.error) throw wait(Error(state.error));
    if (!found) throw Error("There is no update to install");
    const u = found;
    set({ step: "downloading", percent: 0, error: "" });
    try { const file = await fetchInstaller(u); failed = 0; readyAt = Date.now(); set({ step: "idle", ready: u.version }); return { u, file }; }
    catch (e) { wait(e); set({ step: "idle", error: e.message }); report(u.version, by, `not downloaded (${e.message})`); throw e; }
  }
  // Downloads if that is still to do, checks and starts the installer. The installer itself asks TorikBot to stop, so the bots
  // leave properly, and starts it again afterwards, also when it could not install.
  // by: "automatic" or "by button", for the log.
  async function install({ how = "shown", by = "by button" } = {}) {
    const { u, file } = await fetch(by);
    problem();   // an old one
    save({ installing: { version: u.version, from: version, by, at: Date.now(), blocked: saved.installing?.version === u.version ? saved.installing.blocked : 0 } });
    set({ step: "installing", installsAt: null, blocked: "" });
    const failure = why => { running = false; set({ step: "idle", error: why }); report(u.version, by, `not installed (${why})`); };
    try {
      await new Promise((ok, no) => {
        const child = run(...system.start(file, how), { detached: true, stdio: "ignore", cwd: path.dirname(folder) });
        child.once("error", no); child.once("spawn", () => { running = true; child.unref(); ok(); });
        // Still here when the installer has ended: it stopped before it could replace anything.
        // onInstalled: this program goes on while the update is installed, and starts again after it.
        child.once("exit", code => onInstalled && code === 0 ? onInstalled() : setTimeout(() => { const why = problem(); if (why) blocked(why); failure(why || "The update was not installed"); }, 3000).unref?.());
      });
    } catch (e) { failure(e.message); throw e; }
  }
  const alone = work => busy ||= work().finally(() => { busy = null; });
  // What became of the last update, once: "installed", "failed" or null.
  function outcome() {
    const last = saved.installing; if (!last) return null;
    const line = result => log(`Update ${last.from || "an older version"} -> ${last.version}, ${last.by || "by button"}: ${result}`);
    if (compare(version, last.version) >= 0) { save({ installing: null }); fs.rmSync(folder, { recursive: true, force: true }); problem(); line("installed"); return "installed"; }
    if (last.told) return null;
    const why = problem();
    save({ installing: { ...last, told: true } }); if (why) blocked(why);
    line(`not installed, still ${version}${why ? ` (${why})` : ""}`); return "failed";
  }
  // May it be installed without anybody asking? atStart: the program was just started, by a person.
  function due({ atStart = false } = {}) {
    if (!found || installing || source.page?.(found.described)) return false;
    if (atStart) return true;
    const last = saved.installing;
    return Date.now() >= waitUntil && !(last?.version === found.version && Date.now() - (last.at || 0) < (last.blocked ? Math.min(AGAIN, BLOCKED * 2 ** (last.blocked - 1)) : AGAIN));
  }
  return { state, set, look: () => alone(look), fetch: by => alone(() => fetch(by)), outcome, due,
    // Waits for a check or a download under way, then installs. Pressing twice installs once, also while the installer is already at work.
    install: o => running ? Promise.resolve() : installing ||= (async () => { while (busy) await busy.catch(() => {}); return alone(() => install(o)); })().finally(() => { installing = null; }),
    get found() { return found; }, get page() { return found ? source.page?.(found.described) || null : null; },
    // When to look for a new version again: soon after the website could not be reached, else as usual.
    nextLook: usual => unreachable ? Math.min(usual, 5 * MINUTE * 2 ** Math.min(unreachable - 1, 6)) : usual };
}
// Updates install by themselves unless someone switched that off.
const automatic = saved => saved.autoUpdate !== false;
module.exports = { create, check, compare, automatic, moment, NOTICE };
