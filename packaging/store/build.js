#!/usr/bin/env node
// Makes the files for "Get plugins", the plugin page of the website and the app:
//   node packaging/store/build.js <output folder> --key <private key.pem> --words <file> [--previous <plugins.json of the last one>]
// It writes one zip per plugin (the same ones the program comes with) and plugins.json: the signed list of them.
// The words file has one word or phrase per line that must not be in the list (lines starting with # are notes).
// The key is the one that signs updates (packaging/windows/sign-update.js). Texts, needs and recommendations are
// in plugins.json beside this file; a plugin that isn't in there stops the build, so nothing gets out by accident.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const ROOT = path.resolve(__dirname, "../.."), library = require("../plugin-library");
const { KIND, check } = require("../../core/src/plugins/store");

const list = (names, what, title) => Object.entries(names || {}).map(([name, why]) => ({ name, title: title(name, what), why }));
function catalog(plugins, texts, made = Date.now()) {
  const of = n => plugins.find(p => p.name === n), wrong = [];
  for (const p of plugins) if (!texts.plugins[p.name]) wrong.push(`${p.name} has no texts in packaging/store/plugins.json`);
  for (const n of Object.keys(texts.plugins)) if (!of(n)) wrong.push(`${n} has texts, but there is no such plugin`);
  if (wrong.length) throw Error(wrong.join("\n"));
  const title = (n, what) => { if (!of(n)) throw Error(`${what} names "${n}", which is no plugin`); return of(n).title; };
  return { kind: KIND, serial: Math.floor(made / 1000), made: new Date(made).toISOString(), groups: texts.groups,
    plugins: plugins.map(p => {
      const t = texts.plugins[p.name], missing = p.needs.filter(n => !t.needs?.[n]);
      if (missing.length) throw Error(`${p.name} needs ${missing.join(", ")}: say why in packaging/store/plugins.json`);
      if (!texts.groups.includes(t.group) || !t.summary || !t.about) throw Error(`${p.name} needs a group, a summary and an about`);
      return { name: p.name, title: p.title, version: p.version, group: t.group, summary: t.summary, about: t.about,
        needs: list(t.needs, `${p.name} needs`, title), recommends: list(t.recommends, `${p.name} recommends`, title),
        apiVersion: 1, minCore: t.minCore || texts.minCore, minApp: t.minApp || texts.minApp, file: p.file, size: p.size, sha256: p.sha256 };
    }) };
}
// What the website refuses too, so that it shows here first. words: what must not be in the list.
function publishable(body, words) {
  const names = new Set(body.plugins.map(p => p.name)), text = x => typeof x === "string" && x.trim() !== "", wrong = [];
  for (const p of body.plugins) {
    if (!body.groups.includes(p.group)) wrong.push(`${p.name}: its group isn't in the list of groups`);
    if (![p.title, p.summary, p.about].every(text)) wrong.push(`${p.name}: title, summary and about have to be text`);
    for (const x of [...p.needs, ...p.recommends]) if (!names.has(x.name) || !text(x.why)) wrong.push(`${p.name}: ${x.name} isn't in the list, or has no reason`);
  }
  const all = JSON.stringify(body).toLowerCase(), hits = words.filter(w => new RegExp(`(?<![a-z0-9])${w.replace(/[^a-z0-9 ]/g, "\\$&")}(?![a-z0-9])`).test(all));
  if (hits.length) wrong.push(`The list holds ${hits.length} of the words that must not be in it`);
  if (wrong.length) throw Error(wrong.join("\n"));
  return body;
}
function sign(body, pem) {
  const bytes = Buffer.from(JSON.stringify(body));
  return { catalog: bytes.toString("base64"), signature: crypto.sign(null, bytes, pem).toString("base64") };
}
module.exports = { catalog, publishable, sign };
if (require.main === module) {
  const args = process.argv.slice(2), take = n => { const i = args.indexOf(n); return i < 0 ? "" : args.splice(i, 2)[1]; };
  const key = take("--key"), wordsFile = take("--words"), previous = take("--previous"), [to] = args;
  if (!to || !key || !wordsFile) { console.error("Usage: build.js <output folder> --key <private key.pem> --words <file> [--previous <plugins.json>]"); process.exit(2); }
  // Read before anything is written: without these words the check would pass unnoticed.
  let words; try { words = fs.readFileSync(wordsFile, "utf8").split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(l => l && !l.startsWith("#")); } catch (e) { console.error(`The words file can't be read: ${e.message}`); process.exit(1); }
  if (!words.length) { console.error("The words file has no words in it"); process.exit(1); }
  const out = path.resolve(to), keys = require("../windows/window/edition.json").updateKeys;
  const plugins = library.build(out).map(p => ({ ...p, size: fs.statSync(path.join(out, p.file)).size }));
  fs.rmSync(path.join(out, "index.json"));
  const body = publishable(catalog(plugins, JSON.parse(fs.readFileSync(path.join(__dirname, "plugins.json"), "utf8"))), words);
  // A version that is out never changes: installed copies would not notice, and the website keeps the old file.
  if (previous) {
    const old = check(JSON.parse(fs.readFileSync(previous, "utf8")), keys), changed = body.plugins.filter(p => old.plugins.some(o => o.name === p.name && o.version === p.version && o.sha256 !== p.sha256));
    if (changed.length) { console.error(`Changed since the last list, but with the same version: ${changed.map(p => p.name).join(", ")}. Raise their versions.`); process.exit(1); }
  }
  const signed = sign(body, fs.readFileSync(key, "utf8")); check(signed, keys);   // the installed copies must accept it
  fs.writeFileSync(path.join(out, "plugins.json"), JSON.stringify(signed, null, 2) + "\n");
  const sum = f => crypto.createHash("sha256").update(fs.readFileSync(path.join(out, f))).digest("hex");
  fs.writeFileSync(path.join(out, "SHA256SUMS.txt"), ["plugins.json", ...plugins.map(p => p.file)].map(f => `${sum(f)}  ${f}\n`).join(""));
  console.log(`${plugins.length} plugins in ${out}, list ${body.serial}`);
}
