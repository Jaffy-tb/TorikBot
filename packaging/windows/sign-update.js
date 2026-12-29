#!/usr/bin/env node
// Describes and signs an installer so installed copies accept it as an update.
//   node packaging/windows/sign-update.js <installer.exe or .deb> --key <private key.pem> [--notes "What's new"]
// Writes <name>-<version>.update.json (or -linux.update.json) beside it: publish that file's contents with the installer.
// The key is an Ed25519 private key; its public half belongs in window/edition.json (updateKeys).
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const args = process.argv.slice(2), take = n => { const i = args.indexOf(n); return i < 0 ? "" : args.splice(i, 2)[1]; };
const keyFile = take("--key"), notes = take("--notes"), [file] = args;
if (!file || !keyFile) { console.error('Usage: sign-update.js <installer.exe or .deb> --key <private key.pem> [--notes "What\'s new"]'); process.exit(2); }
const edition = require("./window/edition.json"), { name, updateKeys } = edition, { check } = require("./window/updates");
const linux = /\.deb$/.test(file) ? require("../linux/window/linux").updates(edition) : null, app = linux ? linux.app(edition.app) : edition.app;
const m = (linux ? /^[a-z]+_(.+)_amd64\.deb$/ : new RegExp(`^${name}-Setup-(.+)\\.exe$`)).exec(path.basename(file));
if (!m) { console.error(`The installer has to be named ${name}-Setup-<version>.exe or ${edition.app}_<version>_amd64.deb`); process.exit(2); }
const bytes = fs.readFileSync(file);
const body = Buffer.from(JSON.stringify({ app, version: m[1], file: path.basename(file), size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), notes }));
const signed = { update: body.toString("base64"), signature: crypto.sign(null, body, fs.readFileSync(keyFile, "utf8")).toString("base64") };
check(signed, { app, name, keys: updateKeys, ...(linux ? { file: linux.file(name) } : {}) });   // the installed copies must accept it
const out = path.join(path.dirname(path.resolve(file)), `${name}-${m[1]}${linux ? "-linux" : ""}.update.json`);
fs.writeFileSync(out, JSON.stringify(signed, null, 2) + "\n");
console.log(out);
