// Core updates from the dashboard. An uploaded core zip (like releases/core.zip, which
// holds one core/ folder) is checked and unpacked to data/core-update/staged/.
// system/core-guard.js installs it on the next start, keeps a backup, and puts the old
// core back if the new one fails to start.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { readZip } = require("../plugins/zip");

const ROOT = path.resolve(__dirname, "../../..");

function paths(root = ROOT, dataDir = process.env.TORIKBOT_DATA_DIR || path.join(root, "data")) {
  const dir = path.join(dataDir, "core-update");
  return { root, core: path.join(root, "core"), dir, staged: path.join(dir, "staged"), stagedInfo: path.join(dir, "staged.json"),
    backups: path.join(dir, "backups"), trial: path.join(dir, "trial.json"), last: path.join(dir, "last.json") };
}
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(v, null, 2)); fs.renameSync(f + ".tmp", f); };
const IGNORED = new Set(["node_modules", ".backup.json", ".DS_Store", "__MACOSX"]);

function listFiles(dir, base = dir, out = []) {
  for (const name of fs.readdirSync(dir).sort()) {
    if (IGNORED.has(name)) continue;
    const full = path.join(dir, name), st = fs.statSync(full);
    if (st.isDirectory()) listFiles(full, base, out); else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}
// Short fingerprint of a core folder's files, so two builds with the same version
// number can be told apart on the dashboard.
function buildId(dir) {
  try {
    const h = crypto.createHash("sha1");
    for (const rel of listFiles(dir)) { h.update(rel + "\0"); h.update(fs.readFileSync(path.join(dir, rel))); h.update("\0"); }
    return h.digest("hex").slice(0, 8);
  } catch { return null; }
}

function cleanPath(name) {
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new Error(`Unsafe path in zip: ${name}`);
  const parts = name.split("/").filter(s => s && s !== ".");
  if (parts.some(s => s === "..")) throw new Error(`Unsafe path in zip: ${name}`);
  return parts;
}

// Packages listed in the new core's package.json that this install doesn't have.
function missingPackages(pkg, root) {
  return Object.keys(pkg.dependencies || {}).filter(dep => {
    for (const id of [`${dep}/package.json`, dep]) { try { require.resolve(id, { paths: [path.join(root, "core"), root] }); return false; } catch {} }
    return true;
  });
}

// Syntax-check the server-side JavaScript so an obvious mistake is refused at upload
// time instead of costing a restart and a rollback. rc.163: a few files at a time beside the running
// program, which stood still for all of them before (every bot with it).
const CHECKS = 4;
const checkFile = file => new Promise(done => execFile(process.execPath, ["--check", file], { encoding: "utf8", timeout: 15000 }, (error, out, stderr) => done({ error, stderr })));
async function syntaxErrors(dir) {
  const files = listFiles(path.join(dir, "src")).filter(f => f.endsWith(".js"));
  const errors = [];
  const next = async () => { for (let rel; errors.length < 3 && (rel = files.shift());) {
    const r = await checkFile(path.join(dir, "src", rel));
    if (r.error) {
      const lines = String(r.stderr || r.error?.message || "").split("\n").map(l => l.trim()).filter(Boolean);
      const where = (lines[0] || "").match(/:(\d+)$/)?.[1];
      errors.push(`src/${rel}${where ? ` line ${where}` : ""}: ${lines.find(l => /Error\b/.test(l)) || "syntax error"}`);
    }
  } };
  await Promise.all(Array.from({ length: CHECKS }, next));
  return errors.slice(0, 3);
}

async function stageZip(buffer, { root = ROOT, dataDir } = {}) {
  const p = paths(root, dataDir);
  const files = readZip(buffer)
    .map(e => ({ ...e, parts: cleanPath(e.name) }))
    .filter(e => e.parts.length && !e.isDir && !e.parts.some(s => IGNORED.has(s)));
  if (!files.length) throw new Error("The zip is empty");
  // releases/core.zip holds one core/ folder; files at the top level work too.
  const tops = new Set(files.map(e => e.parts.length > 1 ? e.parts[0] : ""));
  const strip = tops.size === 1 && !tops.has("") ? 1 : 0;
  const rel = e => e.parts.slice(strip).join("/");
  const pkgEntry = files.find(e => rel(e) === "package.json");
  if (!pkgEntry || !files.some(e => rel(e) === "src/server.js"))
    throw new Error("This isn't a TorikBot core zip: it needs package.json and src/server.js (inside one core/ folder, like releases/core.zip). For a plugin, use the plugin upload instead.");
  let pkg;
  try { pkg = JSON.parse(pkgEntry.data().toString("utf8")); } catch { throw new Error("The core's package.json is not valid JSON"); }
  if (!files.some(e => rel(e) === "src/system/core-guard.js"))
    throw new Error("This core is older than dashboard core updates (it has no src/system/core-guard.js). Installing it would switch this feature off, so install it by hand on the server instead.");
  if (pkg.name !== "torikbot-core") throw new Error(`This zip's package.json is for "${pkg.name || "unnamed"}", not torikbot-core. For a plugin, use the plugin upload instead.`);

  fs.mkdirSync(p.dir, { recursive: true });
  const incoming = path.join(p.dir, `.incoming-${Date.now().toString(36)}`);
  try {
    for (const e of files) {
      const out = path.join(incoming, rel(e));
      if (!out.startsWith(incoming + path.sep)) throw new Error(`Unsafe path in zip: ${e.name}`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, e.data());
    }
    const errors = await syntaxErrors(incoming);
    if (errors.length) throw new Error(`The new core has errors, so it was not staged: ${errors.join("; ")}`);
    const current = readJson(path.join(p.core, "package.json")) || {};
    const info = { version: pkg.version || null, build: buildId(incoming), uploadedAt: new Date().toISOString(), files: files.length,
      previousVersion: current.version || null, missingPackages: missingPackages(pkg, root),
      dependenciesChanged: JSON.stringify(pkg.dependencies || {}) !== JSON.stringify(current.dependencies || {}) };
    fs.rmSync(p.staged, { recursive: true, force: true });
    fs.renameSync(incoming, p.staged);
    writeJson(p.stagedInfo, info);
    return info;
  } catch (e) {
    fs.rmSync(incoming, { recursive: true, force: true });
    throw e;
  }
}

function backups(p) {
  try {
    return fs.readdirSync(p.backups).filter(n => !n.startsWith(".")).sort().reverse()
      .map(id => ({ id, ...(readJson(path.join(p.backups, id, ".backup.json")) || {}) }));
  } catch { return []; }
}

// Stage the newest backup (the core that ran before the last update), so a restart goes back to it.
function stageBackup({ root = ROOT, dataDir, id } = {}) {
  const p = paths(root, dataDir);
  const list = backups(p);
  const pick = id ? list.find(b => b.id === id) : list[0];
  if (!pick) throw new Error("There's no earlier core to go back to yet");
  const from = path.join(p.backups, pick.id);
  if (!fs.existsSync(path.join(from, "src", "server.js"))) throw new Error("That backup is incomplete");
  if (!fs.existsSync(path.join(from, "src", "system", "core-guard.js"))) throw new Error("The previous core is older than dashboard core updates, so going back to it has to be done by hand on the server");
  const incoming = path.join(p.dir, `.incoming-${Date.now().toString(36)}`);
  fs.cpSync(from, incoming, { recursive: true });
  fs.rmSync(path.join(incoming, ".backup.json"), { force: true });
  const pkg = readJson(path.join(incoming, "package.json")) || {};
  fs.rmSync(p.staged, { recursive: true, force: true });
  fs.renameSync(incoming, p.staged);
  const info = { version: pkg.version || null, build: buildId(p.staged), uploadedAt: new Date().toISOString(), fromBackup: pick.id,
    previousVersion: (readJson(path.join(p.core, "package.json")) || {}).version || null, missingPackages: missingPackages(pkg, root), dependenciesChanged: false };
  writeJson(p.stagedInfo, info);
  return info;
}

function discardStaged({ root = ROOT, dataDir } = {}) {
  const p = paths(root, dataDir);
  const had = fs.existsSync(p.stagedInfo);
  fs.rmSync(p.stagedInfo, { force: true });
  fs.rmSync(p.staged, { recursive: true, force: true });
  return had;
}

// The result of the last install, once: the caller logs it to the Activity Log.
function takeUnseenResult({ root = ROOT, dataDir } = {}) {
  const p = paths(root, dataDir);
  const last = readJson(p.last);
  if (!last || last.seen !== false) return null;
  writeJson(p.last, { ...last, seen: true });
  return last;
}

function status({ root = ROOT, dataDir, runningBuild } = {}) {
  const p = paths(root, dataDir);
  const last = readJson(p.last);
  return {
    supervised: String(process.env.TORIKBOT_SUPERVISED || "").toLowerCase() === "true",
    version: (readJson(path.join(p.core, "package.json")) || {}).version || null,
    build: runningBuild || null,
    staged: readJson(p.stagedInfo),
    last: last ? { ok: last.ok, rolledBack: !!last.rolledBack, at: last.at, version: last.version, build: last.build, previousVersion: last.previousVersion, error: last.error || null, fromBackup: last.fromBackup || null } : null,
    backups: backups(p).map(b => ({ id: b.id, version: b.version || null, at: b.at || null }))
  };
}

module.exports = { stageZip, stageBackup, discardStaged, takeUnseenResult, status, buildId, paths };
