#!/usr/bin/env node
// Builds torikbot_<version>_amd64.deb from this source tree, for Debian, Ubuntu and systems based on them.
//   node packaging/linux/build.js [--out dist]
// Runs on Linux with dpkg-deb, unzip, tar, xz and npm; root isn't needed. Downloads are pinned by checksum.
// The window, the updater and what runs the bots are the same files as on Windows (packaging/windows/window).
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFileSync } = require("child_process");
const { ROOT, run, sha, fetchPinned, extract, copy, program, packages, notices } = require("../shared");
const HERE = __dirname, WINDOWS = path.join(HERE, "../windows");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const OUT = path.resolve(arg("--out", path.join(ROOT, "dist"))), CACHE = process.env.TORIKBOT_BUILD_CACHE || path.join(OUT, "cache"), STAGE = path.join(OUT, "deb");
const version = require(path.join(ROOT, "package.json")).version, edition = require("../windows/window/edition.json"), NAME = edition.app;

const NODE = "22.24.0", ELECTRON = "45.8.2", SQLITE = "11.10.0";
const GET = {
  node: [`https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-x64.tar.xz`, "d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2"],
  electron: [`https://github.com/electron/electron/releases/download/v${ELECTRON}/electron-v${ELECTRON}-linux-x64.zip`, "fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3"],
  sqlite: [`https://github.com/WiseLibs/better-sqlite3/releases/download/v${SQLITE}/better-sqlite3-v${SQLITE}-node-v127-linux-x64.tar.gz`, "ea6a09d12d43cca31782ab0e09ecf442b8e2a49f5a02b219f5f117a6601ed306"],
};
// What Electron's own files load. t64: the names since Debian 13 and Ubuntu 24.04.
const DEPENDS = ["libc6 (>= 2.29)", "libstdc++6", "libgtk-3-0t64 | libgtk-3-0", "libnss3", "libasound2t64 | libasound2", "libatspi2.0-0t64 | libatspi2.0-0", "libcups2t64 | libcups2", "libdbus-1-3", "libdrm2", "libgbm1", "libxkbcommon0", "libxcomposite1", "libxdamage1", "libxfixes3", "libxrandr2", "libnotify4", "libxtst6", "xdg-utils"];

fs.rmSync(STAGE, { recursive: true, force: true });
const opt = path.join(STAGE, "opt", NAME), work = path.join(OUT, "work-linux"), app = path.join(opt, "app"), put = (to, text, mode = 0o644) => { const f = path.join(STAGE, to); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode }); };
fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(opt, { recursive: true });
const [node, electron, sqlite] = ["node", "electron", "sqlite"].map(n => fetchPinned(GET[n], CACHE));
const fill = file => fs.readFileSync(path.join(HERE, "files", file), "utf8").replace(/@(\w+)@/g, (_, k) => ({ NAME, TITLE: edition.name, DATA: edition.dataFolder, VERSION: version })[k]);

// Runtime: the official Node.js program, unchanged.
const n = path.join(extract(node, path.join(work, "node")), `node-v${NODE}-linux-x64`);
fs.mkdirSync(path.join(opt, "runtime")); fs.copyFileSync(path.join(n, "bin/node"), path.join(opt, "runtime/node")); fs.copyFileSync(path.join(n, "LICENSE"), path.join(opt, "runtime/LICENSE"));

program(app, version);
// Window: the official Electron, unchanged, without the languages the window never uses.
const win = extract(electron, path.join(opt, "window"));
fs.renameSync(path.join(win, "electron"), path.join(win, NAME));
for (const f of fs.readdirSync(path.join(win, "locales"))) if (f !== "en-US.pak") fs.rmSync(path.join(win, "locales", f));
fs.rmSync(path.join(win, "resources/default_app.asar"), { force: true });
const inside = path.join(win, "resources/app");
copy(path.join(WINDOWS, "window"), inside); copy(path.join(HERE, "window"), inside);
const about = path.join(inside, "package.json");
fs.writeFileSync(about, JSON.stringify({ ...JSON.parse(fs.readFileSync(about, "utf8")), name: NAME, desktopName: `${NAME}.desktop` }, null, 2));   // ties the window to its icon in the apps menu

const deps = packages({ work, app, sqlite });
notices({ deps, to: path.join(opt, "THIRD_PARTY_NOTICES.txt"), more: [
  `Node.js ${NODE}: its license, and those of the software inside it, are in runtime/LICENSE.`,
  `Electron ${ELECTRON} (the window): its license is in window/LICENSE, and those of Chromium and the software inside it are in window/LICENSES.chromium.html. Its files are the official ones, unchanged; their source code, FFmpeg's (LGPL) included, is at https://github.com/electron/electron/tree/v${ELECTRON} and in the repositories it names.`] });
fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(opt, "LICENSE.txt"));
// The picture in the Windows icon's largest size is a PNG.
const ico = fs.readFileSync(path.join(WINDOWS, "assets/torikbot.ico")), png = ico.subarray(ico.indexOf("\x89PNG", 0, "latin1"));
if (png.readUInt32BE(16) !== 256 || !png.subarray(-8).includes("IEND")) throw Error("The icon has no 256 pixel PNG at its end");
fs.writeFileSync(path.join(opt, "torikbot.png"), png);
put(`usr/share/icons/hicolor/256x256/apps/${NAME}.png`, png);
put(`usr/share/applications/${NAME}.desktop`, fill("app.desktop"));
put(`usr/lib/systemd/user/${NAME}.service`, fill("app.service"));
put(`usr/bin/${NAME}`, fill("start.sh"), 0o755);
put(`usr/share/doc/${NAME}/README`, fill("README"));
put(`usr/share/doc/${NAME}/copyright`, fill("copyright"));

// Which build this is: linux.js renews people's copies of the program when it changes.
const h = crypto.createHash("sha256");
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else h.update(`${path.relative(app, f)}\0`).update(fs.readFileSync(f)); } })(path.join(app, "core"));
fs.writeFileSync(path.join(app, ".build"), `${version} ${h.digest("hex").slice(0, 16)}\n`);

// Everything readable for all and writable only for root, whatever this computer's own habits are.
let bytes = 0; const date = Number(process.env.SOURCE_DATE_EPOCH) || (() => { try { return Number(execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] })); } catch { return 1767225600; } })();
const runs = new Set([`usr/bin/${NAME}`, `opt/${NAME}/runtime/node`, `opt/${NAME}/window/${NAME}`, `opt/${NAME}/window/chrome_crashpad_handler`]);
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name), rel = path.relative(STAGE, f);
    if (e.isSymbolicLink()) throw Error(`A link in the package: ${rel}`);
    if (e.isDirectory()) { walk(f); fs.chmodSync(f, 0o755); }
    // Chromium's sandbox helper needs root's rights to shut web content in where the system doesn't let programs do that themselves.
    else { bytes += Math.ceil(fs.statSync(f).size / 1024); fs.chmodSync(f, rel === `opt/${NAME}/window/chrome-sandbox` ? 0o4755 : runs.has(rel) || /\.so(\.\d+)*$/.test(e.name) ? 0o755 : 0o644); }
    fs.utimesSync(f, date, date);
  }
})(STAGE);

put("DEBIAN/control", `Package: ${NAME}
Version: ${version.replace("-", "~")}
Architecture: amd64
Maintainer: TorikNet <noreply@toriknet.workers.dev>
Installed-Size: ${bytes}
Depends: ${DEPENDS.join(", ")}
Recommends: pkexec | policykit-1, libayatana-appindicator3-1
Section: games
Priority: optional
Homepage: https://www.toriknet.workers.dev
Description: Minecraft (Java Edition) bots with a dashboard
 Bots that sort storage, craft, smelt, gather, farm, trade and more. Each job is
 a plugin you can switch on or off. It runs in its own window, or as a server
 with a web dashboard (${NAME} --server).
`);
put("DEBIAN/prerm", fill("prerm"), 0o755);
for (const f of ["", "control", "prerm"]) fs.utimesSync(path.join(STAGE, "DEBIAN", f), date, date);
fs.chmodSync(path.join(STAGE, "DEBIAN"), 0o755); fs.chmodSync(STAGE, 0o755); fs.utimesSync(STAGE, date, date);
fs.rmSync(work, { recursive: true, force: true });

const deb = path.join(OUT, `${NAME}_${version}_amd64.deb`);
run("dpkg-deb", ["--root-owner-group", "-Zxz", "--build", STAGE, deb], { env: { ...process.env, SOURCE_DATE_EPOCH: String(date) } });
fs.writeFileSync(`${deb}.sha256`, `${sha(deb)}  ${path.basename(deb)}\n`);
console.log(`${deb}\n${(fs.statSync(deb).size / 1048576).toFixed(1)} MB, sha256 ${sha(deb)}`);
