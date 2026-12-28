#!/usr/bin/env node
// Builds TorikBot-Setup-<version>.exe from this source tree.
//   node packaging/windows/build.js [--out dist] [--stage-only]
// Runs on Windows, or on Linux with Wine (for the Inno Setup compiler), unzip and npm. Downloads are pinned
// by checksum. No packer or obfuscator: the programs in it are Node.js's own signed node.exe and Electron's
// own electron.exe (byte for byte, only named TorikBot.exe), and the rest is readable files.
// Signing: set TORIKBOT_SIGN to a signtool command line with $f where the file goes.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFileSync } = require("child_process");
const HERE = __dirname, ROOT = path.resolve(HERE, "../.."), WIN = process.platform === "win32";
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const OUT = path.resolve(arg("--out", path.join(ROOT, "dist"))), CACHE = process.env.TORIKBOT_BUILD_CACHE || path.join(OUT, "cache"), STAGE = path.join(OUT, "stage");
const version = require(path.join(ROOT, "package.json")).version;
const fileVersion = (() => { const [a, b, c, pre] = /^(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?/.exec(version).slice(1); return `${a}.${b}.${c}.${pre || 1000}`; })();   // a final release counts higher than its betas

const NODE = "22.24.0", ELECTRON = "45.8.2", SQLITE = "11.10.0", INNO = "6.7.3";
const edition = require("./window/edition.json");
const GET = {
  node: [`https://nodejs.org/dist/v${NODE}/node-v${NODE}-win-x64.zip`, "4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366"],
  electron: [`https://github.com/electron/electron/releases/download/v${ELECTRON}/electron-v${ELECTRON}-win32-x64.zip`, "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3"],
  sqlite: [`https://github.com/WiseLibs/better-sqlite3/releases/download/v${SQLITE}/better-sqlite3-v${SQLITE}-node-v127-win32-x64.tar.gz`, "94bdd2d44203759a4e1b76f4f7e91750cfeca4190e9fe356b05c1f73599124e9"],
  inno: [`https://api.nuget.org/v3-flatcontainer/tools.innosetup/${INNO}/tools.innosetup.${INNO}.nupkg`, "f780898e402ff80612cc8d9fcb8c6e02932bd1cb4c900ffdaa31f9341cfb49f4"],
};
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
function fetchPinned(name) {
  const [url, want] = GET[name], file = path.join(CACHE, path.basename(url));
  fs.mkdirSync(CACHE, { recursive: true });
  if (!fs.existsSync(file) || sha(file) !== want) run("curl", ["-fsSL", "--retry", "3", "-o", file, url]);
  if (sha(file) !== want) throw Error(`${path.basename(url)} does not match its checksum`);
  return file;
}
// tar on Windows reads zips; on Linux unzip does.
const extract = (file, dir) => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); /\.tar\.gz$/.test(file) || WIN ? run("tar", ["-xf", file, "-C", dir]) : run("unzip", ["-qo", file, "-d", dir]); return dir; };
const copy = (from, to, filter) => fs.cpSync(from, to, { recursive: true, filter });

fs.rmSync(STAGE, { recursive: true, force: true }); fs.mkdirSync(STAGE, { recursive: true });
const [node, electron, sqlite] = ["node", "electron", "sqlite"].map(fetchPinned), work = path.join(OUT, "work"); fs.rmSync(work, { recursive: true, force: true });

// Runtime: the official Node.js program, unchanged, so its own signature stays valid.
const n = path.join(extract(node, path.join(work, "node")), `node-v${NODE}-win-x64`);
fs.mkdirSync(path.join(STAGE, "runtime")); for (const f of ["node.exe", "LICENSE"]) fs.copyFileSync(path.join(n, f), path.join(STAGE, "runtime", f));

// Program: core and plugins without tests and notes, and without the VPN feature (it needs Docker).
const app = path.join(STAGE, "app"), skip = /(^|[\\/])(test|scripts|README\.md|node_modules)$/;
copy(path.join(ROOT, "core"), path.join(app, "core"), f => !skip.test(path.relative(ROOT, f)));
// Plugins go in as a library of zips; TorikBot unpacks the ones people want (core/src/plugins/library.js).
require("../plugin-library").build(path.join(app, "plugin-library"));
fs.rmSync(path.join(app, "core/src/system/windscribe-locations.json"), { force: true });
copy(path.join(HERE, "without-vpn"), app);
fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "torikbot", version, private: true, license: "GPL-3.0-only" }, null, 2));
// Window: the official Electron, unchanged, without the languages and the WebGPU compiler the window never uses.
const win = extract(electron, path.join(STAGE, "window"));
fs.renameSync(path.join(win, "electron.exe"), path.join(win, `${edition.name}.exe`));
for (const f of fs.readdirSync(path.join(win, "locales"))) if (f !== "en-US.pak") fs.rmSync(path.join(win, "locales", f));
for (const f of ["resources/default_app.asar", "dxcompiler.dll", "dxil.dll"]) fs.rmSync(path.join(win, f), { force: true });
copy(path.join(HERE, "window"), path.join(win, "resources", "app"));

// Packages: exactly those in package-lock.json. Install scripts are off; the one native module is the author's Windows build.
const deps = path.join(work, "deps"); fs.mkdirSync(deps, { recursive: true });
for (const f of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(ROOT, f), path.join(deps, f));
for (const d of ["core", ...fs.readdirSync(path.join(ROOT, "plugins")).map(p => `plugins/${p}`)]) if (fs.existsSync(path.join(ROOT, d, "package.json"))) { fs.mkdirSync(path.join(deps, d), { recursive: true }); fs.copyFileSync(path.join(ROOT, d, "package.json"), path.join(deps, d, "package.json")); }
run(WIN ? "npm.cmd" : "npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: deps, shell: WIN });
const nm = path.join(app, "node_modules");
copy(path.join(deps, "node_modules"), nm, f => { let st; try { st = fs.lstatSync(f); } catch { return false; } return !st.isSymbolicLink() && path.basename(f) !== ".bin"; });
const bs = path.join(nm, "better-sqlite3"); for (const d of ["deps", "src", "build", "binding.gyp"]) fs.rmSync(path.join(bs, d), { recursive: true, force: true });
copy(path.join(extract(sqlite, path.join(work, "sqlite")), "build"), path.join(bs, "build"));
{ const before = requires(nm); prune(nm); const lost = before.filter(([, f]) => !fs.existsSync(f) && !/[\\/]bedrock[\\/]/.test(f)); if (lost.length) throw Error(`prune() removed files the packages load:\n${lost.slice(0, 20).map(x => x.join(" -> ")).join("\n")}`); }
notices();

fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(STAGE, "LICENSE.txt"));
fs.copyFileSync(path.join(HERE, "README.txt"), path.join(STAGE, "README.txt"));
fs.copyFileSync(path.join(HERE, "assets", "torikbot.ico"), path.join(STAGE, "torikbot.ico"));
fs.rmSync(work, { recursive: true, force: true });
if (process.argv.includes("--stage-only")) { console.log(`Staged in ${STAGE}`); process.exit(0); }

const inno = path.join(extract(fetchPinned("inno"), path.join(OUT, "inno")), "tools", "ISCC.exe");
const w = p => WIN ? p : "Z:" + p.replace(/\//g, "\\");
const args = [`/DAppName=${edition.name}`, `/DAppUserModelID=${edition.appId}`, `/DDataFolder=${edition.dataFolder}`, `/DAppVersion=${version}`, `/DFileVersion=${fileVersion}`, `/DStage=${w(STAGE)}`, `/DOut=${w(OUT)}`, "/Qp"];
if (process.env.TORIKBOT_SIGN) args.push("/DSign", `/Storikbot=${process.env.TORIKBOT_SIGN}`);
args.push(w(path.join(HERE, "installer.iss")));
WIN ? run(inno, args) : run("wine", [inno, ...args], { env: { ...process.env, WINEDEBUG: "-all", XDG_RUNTIME_DIR: "" } })   // Wine 9 crashes when that names a missing folder;
const exe = path.join(OUT, `${edition.name}-Setup-${version}.exe`);
fs.writeFileSync(exe + ".sha256", `${sha(exe)}  ${path.basename(exe)}\n`);
console.log(`${exe}\n${(fs.statSync(exe).size / 1048576).toFixed(1)} MB, sha256 ${sha(exe)}`);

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
function notices() {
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
  out.push(`${"-".repeat(78)}\nNode.js ${NODE}: its license, and those of the software inside it, are in runtime\\LICENSE.`);
  out.push(`${"-".repeat(78)}\nElectron ${ELECTRON} (the window): its license is in window\\LICENSE, and those of Chromium and the software inside it are in window\\LICENSES.chromium.html. Its files are the official ones, unchanged; their source code, FFmpeg's (LGPL) included, is at https://github.com/electron/electron/tree/v${ELECTRON} and in the repositories it names.`);
  fs.writeFileSync(path.join(STAGE, "THIRD_PARTY_NOTICES.txt"), out.join("\n\n").replace(/\r?\n/g, "\r\n"));
  console.log(`License notices for ${seen.size} packages`);
}
