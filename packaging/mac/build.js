#!/usr/bin/env node
// Builds TorikBot-Mac-Apple-<version>.zip and TorikBot-Mac-Intel-<version>.zip from this source tree: TorikBot.app for
// Macs with an Apple chip (M1 or later) and for Intel Macs, macOS 13 or later.
//   node packaging/mac/build.js [--out dist] [--chip apple|intel]
// Runs on Linux (x64) with unzip, zip, tar, xz and npm; no Mac is needed. Downloads are pinned by checksum.
// The window, the updater and what runs the bots are the same files as on Windows (packaging/windows/window).
// Signature: "ad hoc", which says that the app is undamaged but not who made it. Macs with an Apple chip run
// nothing without one. macOS warns people the first time they open it; only an Apple developer account avoids that.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFileSync } = require("child_process");
const { ROOT, run, sha, fetchPinned, extract, copy, program, packages, notices } = require("../shared");
const { LABEL, fileName } = require("./window/mac");
const HERE = __dirname, WINDOWS = path.join(HERE, "../windows");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const OUT = path.resolve(arg("--out", path.join(ROOT, "dist"))), CACHE = process.env.TORIKBOT_BUILD_CACHE || path.join(OUT, "cache");
const version = require(path.join(ROOT, "package.json")).version, edition = require("../windows/window/edition.json"), NAME = edition.name;

const NODE = "22.24.0", ELECTRON = "45.8.2", SQLITE = "11.10.0", SIGNER = "0.29.0";
const node = (cpu, sum) => [`https://nodejs.org/dist/v${NODE}/node-v${NODE}-darwin-${cpu}.tar.xz`, sum];
const electron = (cpu, sum) => [`https://github.com/electron/electron/releases/download/v${ELECTRON}/electron-v${ELECTRON}-darwin-${cpu}.zip`, sum];
const sqlite = (cpu, sum) => [`https://github.com/WiseLibs/better-sqlite3/releases/download/v${SQLITE}/better-sqlite3-v${SQLITE}-node-v127-darwin-${cpu}.tar.gz`, sum];
const GET = {
  apple: { cpu: "arm64", node: node("arm64", "f9ae3f7a1f6b2824904a30a5c9bb0b9cd9ef0d8fbc1f1c9545adaa5bc8f071b8"), electron: electron("arm64", "4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e"), sqlite: sqlite("arm64", "63241aadcd63e71febe5aff617f2dbac7ad461896241f479b11ec746d805bb7a") },
  intel: { cpu: "x64", node: node("x64", "69056ebc84cffca68420333923a49f5add99040b42d3245d72d55f21b0f09322"), electron: electron("x64", "5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f"), sqlite: sqlite("x64", "0ae1a474d577ff3b68ed7988deaee814253e90b3052837657cbbd68194bf58a7") },
};
// Signs Mac programs on any system (https://github.com/indygreg/apple-platform-rs).
const SIGN = [`https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F${SIGNER}/apple-codesign-${SIGNER}-x86_64-unknown-linux-musl.tar.gz`, "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002"];
const date = Number(process.env.SOURCE_DATE_EPOCH) || (() => { try { return Number(execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] })); } catch { return 1767225600; } })();

// Info.plist, the app's description for macOS.
const K = "key", xml = v => v === true ? "<true/>" : `<string>${String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`;
function plist(file, set, drop = []) {
  let text = fs.readFileSync(file, "utf8");
  const without = key => { text = text.replace(new RegExp(`\\t<${K}>${key}</${K}>\\n\\t(<(true|false)/>|<string>[^<]*</string>|<dict>[\\s\\S]*?\\n\\t</dict>)\\n`), ""); if (text.includes(`\t<${K}>${key}</${K}>\n`) && !text.includes(`\t\t<${K}>${key}</${K}>`)) throw Error(`${key} is still in ${path.basename(path.dirname(path.dirname(file)))}`); };
  for (const key of [...drop, ...Object.keys(set)]) without(key);
  text = text.replace(/<\/dict>\s*<\/plist>\s*$/, `${Object.entries(set).map(([k, v]) => `\t<${K}>${k}</${K}>\n\t${xml(v)}\n`).join("")}</dict>\n</plist>\n`);
  fs.writeFileSync(file, text);
}

function build(which) {
  const get = GET[which], work = path.join(OUT, `work-mac-${which}`), stage = path.join(OUT, `mac-${which}`);
  for (const d of [work, stage]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  const [nodeFile, electronFile, sqliteFile, signFile] = [get.node, get.electron, get.sqlite, SIGN].map(g => fetchPinned(g, CACHE));

  // Window: the official Electron under this app's name, without the languages the window never uses.
  const from = extract(electronFile, path.join(work, "electron")), bundle = path.join(stage, `${NAME}.app`), contents = path.join(bundle, "Contents"), frameworks = path.join(contents, "Frameworks"), resources = path.join(contents, "Resources");
  fs.renameSync(path.join(from, "Electron.app"), bundle);
  fs.renameSync(path.join(contents, "MacOS/Electron"), path.join(contents, "MacOS", NAME));
  for (const e of fs.readdirSync(frameworks)) {
    const m = /^Electron Helper(.*)\.app$/.exec(e); if (!m) continue;
    const helper = `${NAME} Helper${m[1]}`, to = path.join(frameworks, `${helper}.app`);
    fs.renameSync(path.join(frameworks, e), to);
    fs.renameSync(path.join(to, "Contents/MacOS", `Electron Helper${m[1]}`), path.join(to, "Contents/MacOS", helper));
    plist(path.join(to, "Contents/Info.plist"), { CFBundleIdentifier: `${edition.appId}.helper`, CFBundleName: helper, CFBundleDisplayName: helper, CFBundleExecutable: helper });
  }
  for (const d of [resources, path.join(frameworks, "Electron Framework.framework/Versions/A/Resources")]) for (const f of fs.readdirSync(d)) if (/\.lproj$/.test(f) && !/^en(_(FEMININE|MASCULINE|NEUTER))?\.lproj$/.test(f)) fs.rmSync(path.join(d, f), { recursive: true });
  for (const f of ["default_app.asar", "electron.icns"]) fs.rmSync(path.join(resources, f));
  fs.copyFileSync(path.join(HERE, "assets/torikbot.icns"), path.join(resources, "torikbot.icns"));
  const [short] = version.split("-");
  plist(path.join(contents, "Info.plist"), { CFBundleName: NAME, CFBundleDisplayName: NAME, CFBundleExecutable: NAME, CFBundleIdentifier: edition.appId, CFBundleIconFile: "torikbot.icns", CFBundleShortVersionString: version, CFBundleVersion: short,
    LSApplicationCategoryType: "public.app-category.games", LSAppNapIsDisabled: true,   // else macOS slows the bots down while the window is hidden
    NSLocalNetworkUsageDescription: "Your bots need this to join a Minecraft server in your own network." },
  ["ElectronAsarIntegrity", "NSAudioCaptureUsageDescription", "NSBluetoothAlwaysUsageDescription", "NSBluetoothPeripheralUsageDescription", "NSCameraUsageDescription", "NSMicrophoneUsageDescription"]);

  const inside = path.join(resources, "app");
  copy(path.join(WINDOWS, "window"), inside); copy(path.join(HERE, "../linux/window/linux.js"), path.join(inside, "linux.js")); copy(path.join(HERE, "window"), inside);
  const about = path.join(inside, "package.json");
  fs.writeFileSync(about, JSON.stringify({ ...JSON.parse(fs.readFileSync(about, "utf8")), name: edition.app, productName: NAME, version }, null, 2));

  // What runs the bots: the official Node.js program with its own signature, unchanged, and TorikBot itself.
  const own = path.join(resources, "torikbot"), app = path.join(own, "app"), n = path.join(extract(nodeFile, path.join(work, "node")), `node-v${NODE}-darwin-${get.cpu}`);
  fs.mkdirSync(path.join(own, "runtime"), { recursive: true }); fs.copyFileSync(path.join(n, "bin/node"), path.join(own, "runtime/node")); fs.copyFileSync(path.join(n, "LICENSE"), path.join(own, "runtime/LICENSE"));
  program(app, version);
  const deps = packages({ work, app, sqlite: sqliteFile });
  for (const f of ["LICENSE", "LICENSES.chromium.html"]) fs.copyFileSync(path.join(from, f), path.join(own, f === "LICENSE" ? "LICENSE.electron.txt" : f));
  notices({ deps, to: path.join(own, "THIRD_PARTY_NOTICES.txt"), more: [
    `Node.js ${NODE}: its license, and those of the software inside it, are in runtime/LICENSE.`,
    `Electron ${ELECTRON} (the window): its license is in LICENSE.electron.txt, and those of Chromium and the software inside it are in LICENSES.chromium.html. Only its name, icon, languages and signature were changed; its source code, FFmpeg's (LGPL) included, is at https://github.com/electron/electron/tree/v${ELECTRON} and in the repositories it names.`] });
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(own, "LICENSE.txt"));
  const ico = fs.readFileSync(path.join(WINDOWS, "assets/torikbot.ico"));
  fs.writeFileSync(path.join(own, "torikbot.png"), ico.subarray(ico.indexOf("\x89PNG", 0, "latin1")));

  // Which build this is: linux.js renews people's copies of the program when it changes.
  const h = crypto.createHash("sha256");
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else h.update(`${path.relative(app, f)}\0`).update(fs.readFileSync(f)); } })(path.join(app, "core"));
  fs.writeFileSync(path.join(app, ".build"), `${version} ${h.digest("hex").slice(0, 16)}\n`);

  // Readable for all; what is a program may run. Signing comes last: any change after it breaks the app.
  const magic = f => { const b = Buffer.alloc(4), fd = fs.openSync(f); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.readUInt32LE(0) === 0xfeedfacf; };
  const walk = (d, each) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f, each); each(f, e); } };
  walk(bundle, (f, e) => { if (!e.isSymbolicLink()) fs.chmodSync(f, e.isDirectory() || magic(f) ? 0o755 : 0o644); });
  const signer = path.join(extract(signFile, path.join(work, "signer")), `apple-codesign-${SIGNER}-x86_64-unknown-linux-musl`, "rcodesign");
  run(signer, ["sign", "--exclude", "**/torikbot/runtime/node", bundle]);
  fs.writeFileSync(path.join(stage, "Read me first.txt"), fs.readFileSync(path.join(HERE, "files/README.txt"), "utf8").replace(/@(\w+)@/g, (_, k) => ({ TITLE: NAME, DATA: edition.dataFolder })[k]));
  walk(stage, (f, e) => fs.lutimesSync(f, date, date));

  const zip = path.join(OUT, fileName(NAME, which, version)); fs.rmSync(zip, { force: true });
  run("sh", ["-c", 'find "$1.app" "Read me first.txt" | LC_ALL=C sort | TZ=UTC zip -q -9 -X -y "$2" -@', "sh", NAME, zip], { cwd: stage });   // -y: the links inside the frameworks stay links
  fs.rmSync(work, { recursive: true, force: true });
  fs.writeFileSync(`${zip}.sha256`, `${sha(zip)}  ${path.basename(zip)}\n`);
  console.log(`${zip}\n${(fs.statSync(zip).size / 1048576).toFixed(1)} MB, sha256 ${sha(zip)}`);
}
const only = arg("--chip", null);
if (only && !LABEL[only]) throw Error("--chip is apple or intel");
for (const which of only ? [only] : Object.keys(GET)) build(which);
