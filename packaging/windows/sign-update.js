#!/usr/bin/env node
// Describes and signs an installer so installed copies accept it as an update.
//   node packaging/windows/sign-update.js <installer.exe, .deb or Mac .zip> --key <private key.pem> [--notes "What's new"]
// Writes <name>-<version>.update.json (or -linux, -mac-apple, -mac-intel) beside it: publish that file's contents with the installer.
// The key is an Ed25519 private key; its public half belongs in window/edition.json (updateKeys).
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const args = process.argv.slice(2), take = n => { const i = args.indexOf(n); return i < 0 ? "" : args.splice(i, 2)[1]; };
const keyFile = take("--key"), notes = take("--notes"), [file] = args;
if (!file || !keyFile) { console.error('Usage: sign-update.js <installer.exe, .deb or Mac .zip> --key <private key.pem> [--notes "What\'s new"]'); process.exit(2); }
const edition = require("./window/edition.json"), { name, updateKeys } = edition, { check } = require("./window/updates");
const base = path.basename(file), mac = require("../mac/window/mac"), escape = text => text.replace(/[.]/g, "\\.");
// Each kind of download: its name, and what installed copies on that system expect (linux.js, mac.js).
const kinds = [{ name: new RegExp(`^${name}-Setup-(.+)\\.exe$`), app: edition.app, suffix: "" },
  { name: new RegExp(`^${edition.app}_(.+)_amd64\\.deb$`), system: require("../linux/window/linux").updates(edition), suffix: "-linux" },
  ...Object.keys(mac.LABEL).map(which => ({ name: new RegExp(`^${escape(mac.fileName(name, which, "@")).replace("@", "(.+)")}$`), system: mac.updates(edition, { which }), suffix: `-mac-${which}` }))];
const kind = kinds.find(k => k.name.test(base));
if (!kind) { console.error(`The file has to be named ${name}-Setup-<version>.exe, ${edition.app}_<version>_amd64.deb, ${mac.fileName(name, "apple", "<version>")} or ${mac.fileName(name, "intel", "<version>")}`); process.exit(2); }
const [, version] = kind.name.exec(base), app = kind.system ? kind.system.app() : kind.app;
const bytes = fs.readFileSync(file);
const body = Buffer.from(JSON.stringify({ app, version, file: base, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), notes }));
const signed = { update: body.toString("base64"), signature: crypto.sign(null, body, fs.readFileSync(keyFile, "utf8")).toString("base64") };
check(signed, { app, name, keys: updateKeys, ...(kind.system ? { file: kind.system.file() } : {}) });   // the installed copies must accept it
const out = path.join(path.dirname(path.resolve(file)), `${name}-${version}${kind.suffix}.update.json`);
fs.writeFileSync(out, JSON.stringify(signed, null, 2) + "\n");
console.log(out);
