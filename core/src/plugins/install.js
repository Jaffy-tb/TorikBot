// Installs or updates a plugin from an uploaded zip. The zip holds one plugin folder
// (like plugins-storage.zip holds storage/), or the plugin's files at its top level.
// Files go to plugins/<name>/, replacing the old copy; the change loads on restart.
const fs = require("fs");
const path = require("path");
const { readZip } = require("./zip");

const NAME = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const RESERVED = new Set(["core", "node_modules", "public", "data", "vpn"]);

function cleanPath(name) {
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new Error(`Unsafe path in zip: ${name}`);
  const parts = name.split("/").filter(s => s && s !== ".");
  if (parts.some(s => s === "..")) throw new Error(`Unsafe path in zip: ${name}`);
  return parts;
}

// Reads a plugin zip and checks that it is one, without writing anything.
// expect: { name, version } the zip has to hold. complete: refuse a plugin whose packages aren't installed.
function readPlugin(buffer, pluginsDir, { requireFrom, expect = null, complete = false } = {}) {
  const entries = readZip(buffer)
    .map(e => ({ ...e, parts: cleanPath(e.name) }))
    .filter(e => e.parts.length && e.parts[0] !== "__MACOSX" && !e.parts.includes(".DS_Store"));
  const files = entries.filter(e => !e.isDir);
  if (!files.length) throw new Error("The zip is empty");

  // One top folder (the usual case) or files at the top level.
  const tops = new Set(files.map(e => e.parts.length > 1 ? e.parts[0] : ""));
  const nested = tops.size === 1 && !tops.has("");
  const strip = nested ? 1 : 0;
  const rel = e => e.parts.slice(strip).join("/");
  const find = n => files.find(e => rel(e) === n);
  const pkgEntry = find("package.json");
  if (!pkgEntry || !find("index.js")) throw new Error(nested
    ? `The folder "${[...tops][0]}" in the zip has no index.js and package.json, so it is not a TorikBot plugin`
    : "The zip needs one plugin folder with index.js and package.json inside");
  let pkg;
  try { pkg = JSON.parse(pkgEntry.data().toString("utf8")); } catch { throw new Error("The plugin's package.json is not valid JSON"); }
  const name = nested ? [...tops][0] : String(pkg.name || "").replace(/^torikbot-/, "");
  if (!NAME.test(name) || RESERVED.has(name)) throw new Error(`"${name}" can't be used as a plugin folder name (lowercase letters, numbers, - and _ only)`);
  if (expect && (name !== expect.name || pkg.version !== expect.version)) throw new Error(`The zip holds ${name} ${pkg.version}, not ${expect.name} ${expect.version}`);
  // Packages the plugin needs that aren't installed: those need a rebuild.
  const packagesMissing = () => Object.keys(pkg.dependencies || {}).filter(dep => {
    for (const id of [`${dep}/package.json`, dep]) { try { require.resolve(id, { paths: [path.join(pluginsDir, name), ...(requireFrom ? [requireFrom] : [])] }); return false; } catch {} }
    return true;
  });
  if (complete && packagesMissing().length) throw new Error(`${name} ${pkg.version} needs a newer TorikBot. Update TorikBot first`);
  return { name, version: pkg.version || null, pkg, files, rel, packagesMissing };
}
function installZip(buffer, pluginsDir, options) {
  const { name, pkg, files, rel, packagesMissing } = readPlugin(buffer, pluginsDir, options);
  fs.mkdirSync(pluginsDir, { recursive: true });
  const stamp = Date.now().toString(36);
  const incoming = path.join(pluginsDir, `.incoming-${name}-${stamp}`);
  const target = path.join(pluginsDir, name);
  const old = path.join(pluginsDir, `.old-${name}-${stamp}`);
  let previousVersion = null;
  try {
    for (const e of files) {
      const out = path.join(incoming, rel(e));
      if (!out.startsWith(incoming + path.sep)) throw new Error(`Unsafe path in zip: ${e.name}`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, e.data());
    }
    const replaced = fs.existsSync(target);
    if (replaced) {
      try { previousVersion = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).version || null; } catch {}
      // Keep the old plugin's installed packages if the zip didn't bring its own.
      if (fs.existsSync(path.join(target, "node_modules")) && !fs.existsSync(path.join(incoming, "node_modules")))
        fs.renameSync(path.join(target, "node_modules"), path.join(incoming, "node_modules"));
      fs.renameSync(target, old);
    }
    fs.renameSync(incoming, target);
    if (replaced) fs.rmSync(old, { recursive: true, force: true });
    return { name, version: pkg.version || null, previousVersion, replaced, files: files.length, missingPackages: packagesMissing() };
  } catch (e) {
    fs.rmSync(incoming, { recursive: true, force: true });
    if (fs.existsSync(old) && !fs.existsSync(target)) fs.renameSync(old, target);
    throw e;
  }
}

// An update of a plugin that may be running waits beside it as .next-<name>.zip and is put in place by
// installWaiting(), before any plugin loads: running plugins still read their files now and then.
const WAITING = /^\.next-([a-z0-9][a-z0-9_-]{0,40})\.zip$/;
const waitingFile = (pluginsDir, name) => path.join(pluginsDir, `.next-${name}.zip`);
function putAside(buffer, pluginsDir, options) {
  const { name, pkg } = readPlugin(buffer, pluginsDir, options), file = waitingFile(pluginsDir, name);
  fs.writeFileSync(`${file}.part`, buffer); fs.renameSync(`${file}.part`, file);
  return { name, version: pkg.version || null };
}
const waitingVersion = (pluginsDir, name) => { try { return readPlugin(fs.readFileSync(waitingFile(pluginsDir, name)), pluginsDir).pkg.version || null; } catch { return null; } };
const dropWaiting = (pluginsDir, name) => fs.rmSync(waitingFile(pluginsDir, name), { force: true });
function installWaiting(pluginsDir, { requireFrom, log = () => {} } = {}) {
  const done = [];
  for (const f of fs.existsSync(pluginsDir) ? fs.readdirSync(pluginsDir) : []) {
    const name = WAITING.exec(f)?.[1]; if (!name) continue;
    try { const r = installZip(fs.readFileSync(path.join(pluginsDir, f)), pluginsDir, { requireFrom, complete: true }); done.push(name); log("info", `Plugin ${name} updated${r.previousVersion ? ` from ${r.previousVersion}` : ""} to ${r.version}`); }
    catch (e) { log("error", `The update of plugin ${name} was not put in place: ${e.message}`); }
    fs.rmSync(path.join(pluginsDir, f), { force: true });   // also after a failure: the page offers it again
  }
  return done;
}

// True when plugins/ is a folder from the host (a Docker volume), so uploads survive rebuilds.
function isMounted(dir) {
  try {
    const real = fs.realpathSync(dir);
    return fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n").some(l => l.split(" ")[4] === real);
  } catch { return null; }
}
module.exports = { readPlugin, installZip, putAside, waitingVersion, dropWaiting, installWaiting, isMounted };
