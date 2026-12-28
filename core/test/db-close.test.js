"use strict";
// rc.108: the database is closed when TorikBot exits (database.js), so what was still in
// storage.db-wal is in storage.db afterwards and a copy of storage.db alone is complete. Before,
// a backup that copied only storage.db could miss the latest rows (found by the Windows .exe work).
// A log line written after the close (an exit handler that logs) goes to the console only and
// doesn't break the exit (logger.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const Database = require("better-sqlite3");

const CORE = path.join(__dirname, "..");
const ROWS = 50;

// A child process with the real database.js and logger.js on a fresh database in its own folder.
function child(body, { killWhen = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbclose-"));
  const script = `
    const db = require(${JSON.stringify(path.join(CORE, "src", "database", "database.js"))});
    const { log } = require(${JSON.stringify(path.join(CORE, "src", "utils", "logger.js"))});
    ${body}`;
  const env = { ...process.env, DB_PATH: path.join(dir, "storage.db"), TORIKBOT_DATA_DIR: dir };
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ["-e", script], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; if (killWhen && out.includes(killWhen)) c.kill("SIGKILL"); });
    c.stderr.on("data", d => { err += d; });
    const timer = setTimeout(() => { c.kill("SIGKILL"); reject(new Error("child didn't finish: " + err)); }, 60000);
    c.on("close", (code, signal) => { clearTimeout(timer); resolve({ dir, code, signal, out, err }); });
  });
}
const writeRows = `for (let i = 0; i < ${ROWS}; i++) log("info", "row " + i, { i });`;
const walSize = dir => { try { return fs.statSync(path.join(dir, "storage.db-wal")).size; } catch { return 0; } };
// Rows a copy of storage.db alone has (no -wal, no -shm beside it). A copy taken while the tables
// themselves are still only in the WAL has no logs table at all: 0 rows then.
function rowsInCopyOfMainFile(dir) {
  const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbcopy-"));
  const copy = path.join(copyDir, "storage.db");
  fs.copyFileSync(path.join(dir, "storage.db"), copy);
  const db = new Database(copy);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'logs'").get()) return 0;
    return db.prepare("SELECT COUNT(*) AS n FROM logs WHERE message LIKE 'row %'").get().n;
  } finally { db.close(); fs.rmSync(copyDir, { recursive: true, force: true }); }
}
function rowsInDatabase(dir) {
  const db = new Database(path.join(dir, "storage.db"));
  try { return db.prepare("SELECT COUNT(*) AS n FROM logs WHERE message LIKE 'row %'").get().n; }
  finally { db.close(); }
}
const cleanup = dir => fs.rmSync(dir, { recursive: true, force: true });

test("rc.108: after process.exit, storage.db alone holds every row and no WAL is left", async () => {
  const r = await child(`${writeRows}; process.exit(0);`);
  try {
    assert.equal(r.code, 0, r.err);
    assert.equal(walSize(r.dir), 0, "nothing left in storage.db-wal");
    assert.equal(rowsInCopyOfMainFile(r.dir), ROWS, "a copy of storage.db alone has every row");
  } finally { cleanup(r.dir); }
});

// (Here better-sqlite3 closes the database by itself as Node shuts down; process.exit, which
// TorikBot's stop uses, skips that, which is why the close in database.js is needed.)
test("rc.108: the same when the process simply runs out of work", async () => {
  const r = await child(writeRows);
  try {
    assert.equal(r.code, 0, r.err);
    assert.equal(walSize(r.dir), 0);
    assert.equal(rowsInCopyOfMainFile(r.dir), ROWS);
  } finally { cleanup(r.dir); }
});

test("rc.108: a killed process still leaves its rows in storage.db-wal (what closing fixes for normal stops)", async () => {
  const r = await child(`${writeRows}; console.log("written"); setInterval(() => {}, 1000);`, { killWhen: "written" });
  try {
    assert.equal(r.signal, "SIGKILL");
    assert.ok(walSize(r.dir) > 0, "the rows are still in storage.db-wal");
    assert.ok(rowsInCopyOfMainFile(r.dir) < ROWS, "so a copy of storage.db alone misses some");
    assert.equal(rowsInDatabase(r.dir), ROWS, "nothing is lost: opened with its WAL, every row is there");
  } finally { cleanup(r.dir); }
});

test("rc.108: a log line after the close goes to the console only and the exit stays clean", async () => {
  const r = await child(`${writeRows}; process.on("exit", () => { log("info", "late line after the close"); }); process.exit(0);`);
  try {
    assert.equal(r.code, 0, "exit code: " + r.err);
    assert.ok(r.out.includes("late line after the close"), "the late line was printed");
    assert.ok(!/not open|TypeError|Error:/.test(r.err), "no error: " + r.err);
    assert.equal(walSize(r.dir), 0);
    assert.equal(rowsInCopyOfMainFile(r.dir), ROWS);
  } finally { cleanup(r.dir); }
});

test("rc.108: database.js closes on exit, after its pragmas", () => {
  const src = fs.readFileSync(path.join(CORE, "src", "database", "database.js"), "utf8");
  const close = src.indexOf('process.once("exit", () => { try { db.close(); } catch {} });');
  assert.ok(close > src.indexOf('db.pragma("synchronous = NORMAL");'), "the close is registered after the pragmas");
});
