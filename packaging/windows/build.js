#!/usr/bin/env node
// Builds TorikBot-Setup-<version>.exe from this source tree.
//   node packaging/windows/build.js [--out dist] [--stage-only]
// Runs on Windows, or on Linux with Wine (for the Inno Setup compiler), unzip and npm. Downloads are pinned
// by checksum. No packer or obfuscator: the programs in it are Node.js's own signed node.exe and Electron's
// own electron.exe (byte for byte, only named TorikBot.exe), and the rest is readable files.
// Signing: set TORIKBOT_SIGN to a signtool command line with $f where the file goes.
const fs = require("fs"), path = require("path");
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
const { run, sha, fetchPinned: pinned, extract, copy, program, packages, notices } = require("../shared"), fetchPinned = name => pinned(GET[name], CACHE);

fs.rmSync(STAGE, { recursive: true, force: true }); fs.mkdirSync(STAGE, { recursive: true });
const [node, electron, sqlite] = ["node", "electron", "sqlite"].map(fetchPinned), work = path.join(OUT, "work"); fs.rmSync(work, { recursive: true, force: true });

// Runtime: the official Node.js program, unchanged, so its own signature stays valid.
const n = path.join(extract(node, path.join(work, "node")), `node-v${NODE}-win-x64`);
fs.mkdirSync(path.join(STAGE, "runtime")); for (const f of ["node.exe", "LICENSE"]) fs.copyFileSync(path.join(n, f), path.join(STAGE, "runtime", f));

// Program: core and plugins without tests and notes, and without the VPN feature (it needs Docker).
const app = path.join(STAGE, "app");
program(app, version);
// Window: the official Electron, unchanged, without the languages and the WebGPU compiler the window never uses.
const win = extract(electron, path.join(STAGE, "window"));
fs.renameSync(path.join(win, "electron.exe"), path.join(win, `${edition.name}.exe`));
for (const f of fs.readdirSync(path.join(win, "locales"))) if (f !== "en-US.pak") fs.rmSync(path.join(win, "locales", f));
for (const f of ["resources/default_app.asar", "dxcompiler.dll", "dxil.dll"]) fs.rmSync(path.join(win, f), { force: true });
copy(path.join(HERE, "window"), path.join(win, "resources", "app"));

const deps = packages({ work, app, sqlite });
notices({ deps, to: path.join(STAGE, "THIRD_PARTY_NOTICES.txt"), eol: "\r\n", more: [
  `Node.js ${NODE}: its license, and those of the software inside it, are in runtime\\LICENSE.`,
  `Electron ${ELECTRON} (the window): its license is in window\\LICENSE, and those of Chromium and the software inside it are in window\\LICENSES.chromium.html. Its files are the official ones, unchanged; their source code, FFmpeg's (LGPL) included, is at https://github.com/electron/electron/tree/v${ELECTRON} and in the repositories it names.`] });

fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(STAGE, "LICENSE.txt"));
fs.copyFileSync(path.join(HERE, "README.txt"), path.join(STAGE, "README.txt"));
fs.copyFileSync(path.join(HERE, "assets", "torikbot.ico"), path.join(STAGE, "torikbot.ico"));
fs.rmSync(work, { recursive: true, force: true });
// The installer moves the old files aside by name (Parts in installer.iss), so it has to know all of them.
const known = fs.readFileSync(path.join(HERE, "installer.iss"), "utf8"), unknown = [...fs.readdirSync(STAGE).filter(f => f !== "app"), ...fs.readdirSync(app).map(f => `app\\${f}`)].filter(f => !known.includes(`'${f}'`));
if (unknown.length) throw Error(`Parts in installer.iss doesn't name ${unknown.join(", ")}`);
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
