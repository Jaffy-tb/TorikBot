// Finds, checks and installs new versions. An update counts only if its description is signed with the
// key that belongs to this edition (edition.json), names this edition and is newer than this version; the
// installer has to match the size and SHA-256 in that description. A website that was broken into can't
// make TorikBot run anything.
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), { spawn } = require("node:child_process"), { once } = require("node:events");

const RETRY_MS = 60 * 60 * 1000;   // how long automatic installing waits after a failed try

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
const WINDOWS = { app: app => app, file: name => version => `${name}-Setup-${version}.exe`,
  start: (file, hidden) => [file, ["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", `/relaunch=${hidden ? "hidden" : "shown"}`]] };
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

// source: update-source.js. saved/save: the window's own settings. onChange(state) after every step.
function create({ edition, version, folder, source, saved, save, onChange = () => {}, run = spawn, system = WINDOWS, onInstalled = null }) {
  const state = { version, latest: null, notes: "", step: "idle", percent: 0, error: "", checkedAt: null };   // step: idle, checking, downloading, installing
  const set = change => { Object.assign(state, change); onChange(state); };
  let found = null, busy = null, waitUntil = 0;

  async function look() {
    set({ step: "checking", error: "" });
    try {
      const described = await source.describe();
      const u = described ? check(described, { app: system.app(edition.app), name: edition.name, keys: edition.updateKeys || [], file: system.file(edition.name) }) : null;
      found = u && compare(u.version, version) === 1 ? { ...u, described } : null;
      set({ step: "idle", latest: found?.version || null, notes: found?.notes || "", checkedAt: Date.now() });
    } catch (e) { set({ step: "idle", error: e.message }); }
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
  // Downloads, checks and starts the installer. The installer itself asks TorikBot to stop, so the bots
  // leave properly, and starts it again afterwards, also when it could not install.
  async function install({ hidden = false } = {}) {
    if (!found) throw Error("There is no update to install");
    // Asks again first: a newer version may be out by now, and then the older download is gone.
    await look();
    if (state.error) { waitUntil = Date.now() + RETRY_MS; throw Error(state.error); }
    if (!found) throw Error("There is no update to install");
    const u = found;
    set({ step: "downloading", percent: 0, error: "" });
    try {
      const file = await fetchInstaller(u);
      save({ installing: { version: u.version, tries: (saved.installing?.version === u.version ? saved.installing.tries : 0) + 1 } });
      set({ step: "installing" });
      await new Promise((ok, no) => {
        const child = run(...system.start(file, hidden), { detached: true, stdio: "ignore", cwd: path.dirname(folder) });
        child.once("error", no); child.once("spawn", () => { child.unref(); ok(); });
        // Still here when the installer has ended: it stopped before it could replace anything.
        // onInstalled: this program goes on while the update is installed, and starts again after it.
        child.once("exit", code => onInstalled && code === 0 ? onInstalled() : setTimeout(() => set({ step: "idle", error: "The update was not installed" }), 3000).unref?.());
      });
    } catch (e) { waitUntil = Date.now() + Math.max(RETRY_MS, e.retryAfterMs || 0); set({ step: "idle", error: e.message }); throw e; }
  }
  const alone = work => busy ||= work().finally(() => { busy = null; });
  // What became of the last update, once: "installed", "failed" or null.
  function outcome() {
    const last = saved.installing; if (!last) return null;
    if (compare(version, last.version) >= 0) { save({ installing: null }); fs.rmSync(folder, { recursive: true, force: true }); return "installed"; }
    if (last.told) return null;
    save({ installing: { ...last, told: true } }); return "failed";
  }
  return { state, look: () => alone(look), install: o => alone(() => install(o)), outcome, get found() { return found; }, get page() { return found ? source.page?.(found.described) || null : null; },
    // Automatic installing waits a while after any trouble, and gives up on a version that failed twice;
    // the button still works.
    get gaveUp() { return !!found && saved.installing?.version === found.version && saved.installing.tries >= 2; },
    get mayInstall() { return !!found && !busy && Date.now() >= waitUntil && !source.page?.(found.described) && !this.gaveUp; } };
}
// Updates install by themselves unless someone switched that off.
const automatic = saved => saved.autoUpdate !== false;
module.exports = { create, check, compare, automatic };
