// Notes about failures that happen when the rest of TorikBot can't run: a core that fails to
// start, a frozen main thread, a process that was killed. They wait in data/reports/raw/ and
// never leave the machine as they are: system/reporter.js cleans them on the next chance.
// Uses only Node's built-in modules, because core-guard.js loads it before the app.
const fs = require("fs");
const path = require("path");

const MAX_RAW = 50;
const dirFor = dataDir => path.join(dataDir, "reports");
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(v), { mode: 0o600 }); fs.renameSync(f + ".tmp", f); }

// TORIKBOT_REPORTS=on|off in .env wins over the dashboard switch. Without either: on (reporter.js sends nothing before
// the dashboard has said so). A choice that can't be read counts as a no.
function envChoice(env = process.env) {
  const v = String(env.TORIKBOT_REPORTS || "").trim().toLowerCase();
  return /^(on|true|yes|1)$/.test(v) ? true : /^(off|false|no|0)$/.test(v) ? false : null;
}
function enabled(dir, env = process.env) { 
  const choice = envChoice(env); if (choice !== null) return choice;
  const file = path.join(dir, "config.json"), config = readJson(file);
  return config ? config.enabled !== false : !fs.existsSync(file);
}

let seq = 0;
function note(dir, entry, env) {
  try {
    if (!enabled(dir, env)) return false;
    const raw = path.join(dir, "raw");
    fs.mkdirSync(raw, { recursive: true });
    if (fs.readdirSync(raw).length >= MAX_RAW) return false;
    writeJson(path.join(raw, `${Date.now()}-${process.pid}-${++seq}.json`), { at: new Date().toISOString(), ...entry });
    return true;
  } catch { return false; }
}
function take(dir) {
  const raw = path.join(dir, "raw"), out = [];
  let names = []; try { names = fs.readdirSync(raw).sort(); } catch { return out; }
  for (const n of names) {
    const f = path.join(raw, n);
    if (n.endsWith(".json")) { const e = readJson(f); if (e) out.push(e); }
    try { fs.rmSync(f, { force: true }); } catch {}
  }
  return out;
}
module.exports = { dirFor, note, take, enabled, envChoice, readJson, writeJson };
