// What the Windows and the Linux build have in common: checked downloads, the program's own files, its
// packages and the license notices.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFileSync } = require("child_process");
const ROOT = path.resolve(__dirname, ".."), WIN = process.platform === "win32";

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
function fetchPinned([url, want], cache) {
  const file = path.join(cache, path.basename(url));
  fs.mkdirSync(cache, { recursive: true });
  if (!fs.existsSync(file) || sha(file) !== want) run("curl", ["-fsSL", "--retry", "3", "-o", file, url]);
  if (sha(file) !== want) throw Error(`${path.basename(url)} does not match its checksum`);
  return file;
}
// tar on Windows reads zips; on Linux unzip does.
const extract = (file, dir) => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); /\.tar\.[gx]z$/.test(file) || WIN ? run("tar", ["-xf", file, "-C", dir]) : run("unzip", ["-qo", file, "-d", dir]); return dir; };
const copy = (from, to, filter) => fs.cpSync(from, to, { recursive: true, filter });

// Core and plugins without tests and notes, and without the VPN feature (it needs Docker; SOCKS5 proxies
// take its place, core/src/bot/proxies.js).
function program(app, version) {
  const skip = /(^|[\\/])(test|scripts|README\.md|node_modules)$/;
  copy(path.join(ROOT, "core"), path.join(app, "core"), f => !skip.test(path.relative(ROOT, f)));
  // Plugins go in as a library of zips; TorikBot unpacks the ones people want (core/src/plugins/library.js).
  require("./plugin-library").build(path.join(app, "plugin-library"));
  fs.rmSync(path.join(app, "core/src/system/windscribe-locations.json"), { force: true });
  copy(path.join(__dirname, "windows", "without-vpn"), app);
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "torikbot", version, private: true, license: "GPL-3.0-only" }, null, 2));
}

// Exactly the packages in package-lock.json. Install scripts are off; the one native module is its author's
// build for this system (sqlite). Returns the folder the packages were installed in.
function packages({ work, app, sqlite }) {
  const deps = path.join(work, "deps"); fs.mkdirSync(deps, { recursive: true });
  for (const f of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(ROOT, f), path.join(deps, f));
  for (const d of ["core", ...fs.readdirSync(path.join(ROOT, "plugins")).map(p => `plugins/${p}`)]) if (fs.existsSync(path.join(ROOT, d, "package.json"))) { fs.mkdirSync(path.join(deps, d), { recursive: true }); fs.copyFileSync(path.join(ROOT, d, "package.json"), path.join(deps, d, "package.json")); }
  run(WIN ? "npm.cmd" : "npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: deps, shell: WIN });
  const nm = path.join(app, "node_modules");
  copy(path.join(deps, "node_modules"), nm, f => { let st; try { st = fs.lstatSync(f); } catch { return false; } return !st.isSymbolicLink() && path.basename(f) !== ".bin"; });
  const bs = path.join(nm, "better-sqlite3"); for (const d of ["deps", "src", "build", "binding.gyp"]) fs.rmSync(path.join(bs, d), { recursive: true, force: true });
  copy(path.join(extract(sqlite, path.join(work, "sqlite")), "build"), path.join(bs, "build"));
  const before = requires(nm); prune(nm);
  const lost = before.filter(([, f]) => !fs.existsSync(f) && !/[\\/]bedrock[\\/]/.test(f)); if (lost.length) throw Error(`prune() removed files the packages load:\n${lost.slice(0, 20).map(x => x.join(" -> ")).join("\n")}`);
  return deps;
}

// Files the program never reads: docs, tests, type definitions and Minecraft Bedrock's data (400 MB; TorikBot plays Java Edition).
function prune(dir) {
  const bedrock = path.join(dir, "minecraft-data/minecraft-data/data/bedrock");
  if (fs.existsSync(bedrock)) for (const e of fs.readdirSync(bedrock)) if (e !== "common") fs.rmSync(path.join(bedrock, e), { recursive: true, force: true });
  (function walk(d, depth) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name), top = fs.existsSync(path.join(d, "package.json"));
      if (e.isDirectory()) { if (top && /^(\.github|test|tests|__tests__|docs?|examples?|bench(mark)?s?|coverage)$/i.test(e.name)) fs.rmSync(f, { recursive: true, force: true }); else walk(f, depth + 1); }
      else if (/\.(d\.[cm]?ts|map|md|markdown|ya?ml|tsbuildinfo)$|^(\.|tsconfig|HISTORY|CHANGELOG)/i.test(e.name) && !/^(licen[sc]e|notice|copying)/i.test(e.name)) fs.rmSync(f);
    }
  })(dir, 0);
}
// [file, the file it loads] for every relative require/import in the packages' JavaScript.
function requires(dir) {
  const out = [], file = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (!/^(\.github|test|tests|__tests__|docs?|examples?|bench(mark)?s?|coverage)$/i.test(e.name) || !fs.existsSync(path.join(d, "package.json"))) walk(f); continue; }
      if (!/\.[cm]?js$/.test(e.name)) continue;
      for (const m of fs.readFileSync(f, "utf8").matchAll(/(?:require\(\s*|from\s+|import\(\s*)["'](\.[^"']*)["']/g)) {
        const at = path.resolve(d, m[1]), hit = [at, `${at}.js`, `${at}.json`, `${at}.node`, path.join(at, "index.js")].find(file);
        if (hit && !/\.d\.[cm]?ts$/.test(hit)) out.push([f, hit]);
      }
    }
  })(dir);
  return out;
}
// Every package's license text in one file, plus the ones written by hand.
function notices({ deps, to, more, eol = "\n" }) {
  const out = [fs.readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8")], seen = new Set();
  const from = path.join(deps, "node_modules");
  (function walk(d) {
    for (const e of fs.readdirSync(d).sort()) {
      const f = path.join(d, e); if (e.startsWith(".") || fs.lstatSync(f).isSymbolicLink()) continue;
      if (e.startsWith("@")) { walk(f); continue; }
      if (!fs.existsSync(path.join(f, "package.json"))) continue;
      const p = JSON.parse(fs.readFileSync(path.join(f, "package.json"), "utf8")), id = `${p.name} ${p.version}`;
      if (!seen.has(id)) {
        seen.add(id);
        const files = fs.readdirSync(f).filter(x => /^(licen[sc]e|notice|copying)/i.test(x));
        const text = files.map(x => fs.readFileSync(path.join(f, x), "utf8").trim()).join("\n\n");
        const who = typeof p.author === "string" ? p.author : p.author?.name;
        out.push(`${"-".repeat(78)}\n${id}\nLicense: ${typeof p.license === "string" ? p.license : p.license?.type || (p.licenses || []).map(l => l.type).join(", ") || "see below"}${who ? `\nBy: ${who.replace(/\s*<[^>]*>/, "")}` : ""}\n\n${text || "(The package holds no license file; the license is named above.)"}`);
      }
      if (fs.existsSync(path.join(f, "node_modules"))) walk(path.join(f, "node_modules"));
    }
  })(from);
  for (const text of more) out.push(`${"-".repeat(78)}\n${text}`);
  fs.writeFileSync(to, out.join("\n\n").replace(/\r?\n/g, eol));
  console.log(`License notices for ${seen.size} packages`);
}
module.exports = { ROOT, run, sha, fetchPinned, extract, copy, program, packages, notices };
