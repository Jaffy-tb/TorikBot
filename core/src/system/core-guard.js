// Installs a core update uploaded on the dashboard, and puts the old core back if the
// new one doesn't start. Runs first thing in src/server.js, before the rest of TorikBot
// is loaded, and uses only Node's built-in modules.
//
// An upload waits in data/core-update/staged/. On the next start this copies core/ to
// data/core-update/backups/<time>/, puts the new files in core/ and loads them. The new
// core is on trial until its dashboard has been up for TRIAL_MS. If it throws while
// loading, the backup goes back at once and the process exits so Docker starts the old
// core. If it keeps dying some other way, the backup goes back on the next start after
// MAX_ATTEMPTS tries.
const fs = require("fs");
const path = require("path");
// Error reports (built-in modules only too). Never a reason not to start.
let spool = null; try { spool = require("./report-spool"); } catch {}

const TRIAL_MS = 15000;
const MAX_ATTEMPTS = 3;
const KEEP_BACKUPS = 3;
const SKIP = new Set(["node_modules", ".backup.json"]);   // never copied, removed or replaced in core/

function paths(core = path.resolve(__dirname, "../.."), dataDir = process.env.TORIKBOT_DATA_DIR || path.join(core, "..", "data")) {
  const dir = path.join(dataDir, "core-update");
  return { core, dir, staged: path.join(dir, "staged"), stagedInfo: path.join(dir, "staged.json"),
    backups: path.join(dir, "backups"), trial: path.join(dir, "trial.json"), last: path.join(dir, "last.json") };
}
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(v, null, 2)); fs.renameSync(f + ".tmp", f); };
const say = msg => { try { fs.writeSync(1, `[core-update] ${msg}\n`); } catch {} };
const now = () => new Date().toISOString();

// Replace the contents of `to` with those of `from`. core/ can be a Docker mount point,
// so the folder itself is never renamed. node_modules in `to` is left alone.
function copyContents(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(to)) if (!SKIP.has(name)) fs.rmSync(path.join(to, name), { recursive: true, force: true });
  for (const name of fs.readdirSync(from)) if (!SKIP.has(name)) fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true });
}

function applyStaged(p) {
  const info = readJson(p.stagedInfo);
  if (!info) return null;
  fs.rmSync(p.stagedInfo, { force: true });   // whatever happens next, never try the same upload twice
  if (!fs.existsSync(path.join(p.staged, "src", "server.js"))) {
    writeJson(p.last, { ok: false, at: now(), version: info.version, build: info.build, error: "The staged core had no src/server.js, so it was not installed", seen: false });
    return null;
  }
  const backup = path.join(p.backups, now().replace(/[:.]/g, "-"));
  const previousVersion = readJson(path.join(p.core, "package.json"))?.version || null;
  fs.mkdirSync(backup, { recursive: true });
  for (const name of fs.readdirSync(p.core)) if (!SKIP.has(name)) fs.cpSync(path.join(p.core, name), path.join(backup, name), { recursive: true });
  writeJson(path.join(backup, ".backup.json"), { version: previousVersion, at: now() });
  try { copyContents(p.staged, p.core); }
  catch (e) { copyContents(backup, p.core); fs.rmSync(backup, { recursive: true, force: true }); throw e; }
  fs.rmSync(p.staged, { recursive: true, force: true });
  const trial = { backup, version: info.version, build: info.build || null, previousVersion, fromBackup: info.fromBackup || null, startedAt: now(), attempts: 0 };
  writeJson(p.trial, trial);
  say(`Installed core ${info.version || "?"}${info.build ? ` (build ${info.build})` : ""} over ${previousVersion || "?"}; backup in ${backup}`);
  return trial;
}

function rollback(p, trial, reason) {
  say(`New core ${trial.version || "?"} failed (${reason}). Putting back the previous core.`);
  copyContents(trial.backup, p.core);
  fs.rmSync(trial.backup, { recursive: true, force: true });   // it's the live core again
  fs.rmSync(p.trial, { force: true });
  writeJson(p.last, { ok: false, rolledBack: true, at: now(), version: trial.version, build: trial.build, previousVersion: trial.previousVersion, error: reason, seen: false });
}

function passTrial(p, trial) {
  fs.rmSync(p.trial, { force: true });
  writeJson(p.last, { ok: true, at: now(), version: trial.version, build: trial.build, previousVersion: trial.previousVersion, fromBackup: trial.fromBackup, seen: false });
  try {
    const all = fs.readdirSync(p.backups).filter(n => !n.startsWith(".")).sort();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) fs.rmSync(path.join(p.backups, old), { recursive: true, force: true });
  } catch {}
  say(`Core ${trial.version || "?"} started fine; update kept`);
}

// The useful part of an error: its message and the first place in core/ it came from.
function summary(err) {
  const lines = String(err?.stack || err?.message || err).split("\n");
  const at = lines.find(l => /^\s+at .*[\\/]core[\\/]/.test(l) && !/node_modules/.test(l));
  return `${lines[0]}${at ? ` (${at.trim().replace(/^at\s+/, "")})` : ""}`.slice(0, 600);
}

let current = null, currentPaths = null, trialMs = TRIAL_MS;

// A failed start can't report itself: leave a note that the next good start sends.
function noteFailure(p, err) {
  try { spool?.note(path.join(p.dir, "..", "reports"), { kind: "startup", component: "core", version: readJson(path.join(p.core, "package.json"))?.version, message: `TorikBot failed to start: ${err?.message || err}`, stack: err?.stack || null }); } catch {}
}

function start(loadApp, { core, dataDir, maxAttempts = MAX_ATTEMPTS, trialTime = TRIAL_MS, exit = code => process.exit(code) } = {}) {
  const p = currentPaths = paths(core, dataDir);
  trialMs = trialTime;
  let trial = readJson(p.trial);
  try { const t = applyStaged(p); if (t) trial = t; }
  catch (e) { say(`Could not install the uploaded core: ${e.message}`); writeJson(p.last, { ok: false, at: now(), error: `Could not install: ${e.message}`, seen: false }); }
  if (trial) {
    trial.attempts = (trial.attempts || 0) + 1;
    if (trial.attempts > maxAttempts) {
      rollback(p, trial, `it didn't stay up in ${maxAttempts} starts${trial.lastError ? `; last error: ${trial.lastError}` : ""}`);
      say("The previous core is back. Exiting so it starts fresh.");
      return exit(1);
    }
    writeJson(p.trial, trial);
    // Remember the last error, so a rollback can say why.
    process.on("uncaughtExceptionMonitor", err => { if (current) { try { writeJson(p.trial, { ...current, lastError: summary(err) }); current.lastError = summary(err); } catch {} } });
  }
  current = trial;
  try { loadApp(); }
  catch (e) {
    console.error(e?.stack || e);
    noteFailure(p, e);
    if (current) { rollback(p, current, `it failed to start: ${summary(e)}`); current = null; say("The previous core is back. Exiting so it starts fresh."); }
    return exit(1);
  }
}

// Called by the app once the dashboard is listening.
function ready() {
  const trial = current;
  if (!trial) return;
  setTimeout(() => { if (current === trial) { passTrial(currentPaths, trial); current = null; } }, trialMs).unref();
}

module.exports = { start, ready, paths, applyStaged, rollback, copyContents, summary };
