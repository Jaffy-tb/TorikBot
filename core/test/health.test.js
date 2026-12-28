const test = require("node:test");
const assert = require("node:assert");
const Database = require("better-sqlite3");
const health = require("../src/system/health");

function freshDb() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT,status TEXT,payload TEXT,result TEXT,error TEXT,created_at TEXT,started_at TEXT,completed_at TEXT,progress TEXT);CREATE TABLE logs(id INTEGER PRIMARY KEY AUTOINCREMENT,level TEXT,message TEXT,details TEXT,created_at TEXT)");
  return db;
}

test("housekeeping keeps open tasks and the newest finished ones and log lines", async () => {
  const db = freshDb();
  const ins = db.prepare("INSERT INTO tasks(type,status,payload) VALUES('x',?,'{}')");
  for (let i = 0; i < 30; i++) ins.run(i === 3 ? "queued" : i === 4 ? "running" : "completed");
  const logIns = db.prepare("INSERT INTO logs(level,message) VALUES('info','m')");
  for (let i = 0; i < 50; i++) logIns.run();
  process.env.TASK_HISTORY_KEEP = "10"; process.env.LOG_HISTORY_KEEP = "20";
  const lines = [];
  const r = await health.prune(db, (l, m) => lines.push(m));
  delete process.env.TASK_HISTORY_KEEP; delete process.env.LOG_HISTORY_KEEP;
  const left = db.prepare("SELECT id,status FROM tasks ORDER BY id").all();
  assert.ok(left.some(t => t.status === "queued") && left.some(t => t.status === "running"), "open tasks stay");
  assert.strictEqual(left.filter(t => t.status === "completed").length, 10);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM logs").get().n, 20);
  assert.strictEqual(r.tasks, 18); assert.strictEqual(r.logs, 30);
  assert.match(lines.join("\n"), /Housekeeping: removed 18/);
});

test("slow statements are remembered with their SQL", () => {
  const db = freshDb();
  health.watchDatabase(db);
  // A deliberately slow query (recursive count) to cross the 100 ms line.
  db.prepare("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<3000000) SELECT COUNT(*) FROM c").get();
  const s = health.status(db, ":memory:");
  assert.ok(s.slowQueries.some(q => /WITH RECURSIVE/.test(q.sql)), JSON.stringify(s.slowQueries));
  assert.ok(s.database.tasks === 0);
});
