// The plugins that come with the program: plugin-library/ holds one zip per plugin and an
// index.json ({ plugins: [{ name, title, version, description, needs, worksWith, group, summary, about, recommends, file, sha256 }] }),
// made by packaging/plugin-library.js. The Plugins page adds and removes them one by one, without
// internet. sync() runs before any plugin loads: it carries out removals, unpacks the first choice
// (all or none) and brings installed plugins up to the library's version after an update.
// An install without a plugin-library/ folder works as before.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { installZip } = require("./install");

const NAME = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const KEY = "plugin_library";
const fail = (status, message) => Object.assign(new Error(message), { status });
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const sha256 = buffer => crypto.createHash("sha256").update(buffer).digest("hex");
// 1.10.0 is newer than 1.9.0. With the same numbers, 1.9.0-beta.4 is newer than 1.9.0-beta.3, and 1.9.0
// is newer than both. Any other ending (somebody's own copy) counts as the version itself.
const BEFORE = ["alpha", "beta", "rc"];
function newer(a, b) {
  const cut = v => {
    const [numbers, ending = ""] = String(v || "0").split(/-(.*)/s), m = /^([a-z]+)\.(\d+)$/.exec(ending), stage = m ? BEFORE.indexOf(m[1]) : -1;
    return [0, 1, 2].map(i => Number(numbers.split(".")[i]) || 0).concat(stage < 0 ? [BEFORE.length, 0] : [stage, Number(m[2])]);
  }, x = cut(a), y = cut(b), i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

function create({ db, dir, pluginsDir, choiceFile = null, log = () => {} }) {
  const entries = (readJson(path.join(dir, "index.json"))?.plugins || []).filter(p => NAME.test(p?.name || "") && /^[\w.-]+\.zip$/.test(p.file || ""));
  const available = entries.length > 0;
  const entry = name => entries.find(p => p.name === name) || null;
  const state = () => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(KEY)?.value || "null"); } catch { return null; } };
  const save = s => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, JSON.stringify(s));
  const folder = name => path.join(pluginsDir, name);
  const installed = name => fs.existsSync(path.join(folder(name), "index.js"));
  const versionOf = name => readJson(path.join(folder(name), "package.json"))?.version || null;
  const needsOf = name => entry(name)?.needs || readJson(path.join(folder(name), "package.json"))?.torikbot?.needs || [];

  function zipOf(p) {
    const zip = fs.readFileSync(path.join(dir, p.file));
    if (sha256(zip) !== p.sha256) throw fail(500, `${p.title || p.name} doesn't match the checksum it came with. Install TorikBot again`);
    return zip;
  }
  function unpack(p) {
    const zip = zipOf(p), r = installZip(zip, pluginsDir, { requireFrom: __dirname });
    if (r.name !== p.name) throw fail(500, `The library's ${p.file} holds "${r.name}", not "${p.name}"`);
    return r;
  }
  function sync() {
    if (!available) return { choice: null, added: [], updated: [], removed: [] };
    const out = { added: [], updated: [], removed: [], problems: [] };
    const attempt = (what, fn) => { try { fn(); } catch (e) { out.problems.push(`${what}: ${e.message}`); } };
    let s = state();
    const first = !s;
    if (first) {
      // An install from before the library has its plugins in place: it keeps getting all of them.
      const had = fs.existsSync(pluginsDir) && fs.readdirSync(pluginsDir).some(installed);
      const word = (() => { try { return fs.readFileSync(choiceFile, "utf8").replace(/^\uFEFF/, "").trim().toLowerCase(); } catch { return ""; } })();
      s = { choice: word === "none" && !had ? "none" : "all", known: [], remove: [] };
    }
    const left = [];
    for (const name of s.remove || []) attempt(`Removing ${name}`, () => {
      if (!NAME.test(name)) return;
      try { fs.rmSync(folder(name), { recursive: true, force: true }); out.removed.push(name); } catch (e) { left.push(name); throw e; }
    });
    s.remove = left;
    const known = new Set(s.known || []);
    for (const p of entries) attempt(p.name, () => {
      if (installed(p.name)) { if (newer(p.version, versionOf(p.name))) { unpack(p); out.updated.push(p.name); } }
      else if (s.choice === "all" && !known.has(p.name) && !left.includes(p.name)) { unpack(p); out.added.push(p.name); }
      known.add(p.name);
    });
    save({ ...s, known: [...known].sort() });
    for (const [word, list] of [["added", out.added], ["updated", out.updated], ["removed", out.removed]]) if (list.length) log("info", `Plugins ${word}: ${list.join(", ")}`);
    for (const text of out.problems) log("error", `Plugin library: ${text}`);
    return { choice: s.choice, ...out };
  }

  // Add a plugin, and first the ones it can't work without. Loads on the next start.
  function add(name, seen = new Set()) {
    const p = entry(name);
    if (!p) throw fail(404, "That plugin isn't in this version's library");
    if (seen.has(name)) return [];
    seen.add(name);
    const done = (p.needs || []).flatMap(n => entry(n) ? add(n, seen) : []);
    const s = state() || { choice: "all", known: entries.map(e => e.name), remove: [] };
    save({ ...s, remove: (s.remove || []).filter(n => n !== name) });
    if (!installed(name)) { unpack(p); done.push(name); }
    return done;
  }
  // Files go on the next start: the running program may still be reading them. Saved data stays.
  function remove(name) {
    if (!NAME.test(name) || !installed(name)) throw fail(404, "That plugin isn't installed");
    const gone = new Set([...(state()?.remove || []), name]);
    const users = fs.readdirSync(pluginsDir).filter(n => installed(n) && !gone.has(n) && needsOf(n).includes(name));
    if (users.length) throw fail(409, `${users.map(n => entry(n)?.title || n).join(" and ")} can't work without it. Remove ${users.length > 1 ? "those" : "that"} first`);
    save({ ...(state() || { choice: "all", known: entries.map(e => e.name) }), remove: [...gone] });
  }
  const keep = name => { const s = state(); if (s) save({ ...s, remove: (s.remove || []).filter(n => n !== name) }); };
  const removing = name => (state()?.remove || []).includes(name);
  const list = () => entries.map(({ file, sha256: _, ...p }) => ({ ...p, installed: installed(p.name), installedVersion: installed(p.name) ? versionOf(p.name) : null, removing: removing(p.name) }));
  // Is this uploaded zip exactly one of the plugins that came with the program?
  const official = buffer => { const h = sha256(buffer); return entries.some(p => p.sha256 === h); };
  return { available, sync, list, entry, add, remove, keep, removing, official, zipOf, versionOf: name => installed(name) ? versionOf(name) || "0.0.0" : null };
}
module.exports = { create, newer };
