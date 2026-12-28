const test = require("node:test"), assert = require("node:assert/strict"), http = require("node:http");
const express = require("express");
const local = require("../src/web/local-only");
const req = (method, headers) => ({ method, headers });

test("only this computer's addresses are answered, so a website can't point its own name at the dashboard", () => {
  for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "localhost"]) assert.equal(local.refusal(req("GET", { host })), null, host);
  for (const host of ["other.example:3000", "localhost.other.example", "192.168.1.5:3000", "", undefined]) assert.ok(local.refusal(req("GET", { host })), String(host));
});
test("requests sent by other websites are refused, the dashboard's own are not", () => {
  const host = "localhost:3000";
  assert.equal(local.refusal(req("POST", { host, origin: "http://localhost:3000", "sec-fetch-site": "same-origin" })), null);
  assert.equal(local.refusal(req("POST", { host })), null, "no browser");
  assert.ok(local.refusal(req("POST", { host, origin: "https://other.example" })));
  assert.ok(local.refusal(req("POST", { host, origin: "null" })));
  assert.ok(local.refusal(req("POST", { host, origin: "http://localhost:8080" })), "another program's page on this computer");
  assert.ok(local.refusal(req("POST", { host, "sec-fetch-site": "cross-site" })));
  local.allowRequest(req("GET", { host, origin: "https://other.example" }), (err, ok) => { assert.ok(err); assert.equal(ok, false); });
});

function authApp(allowFirst) {
  const rows = new Map();
  const db = { prepare: sql => /^SELECT/.test(sql) ? { get: k => { const key = k || "dashboard_session_key"; return rows.has(key) ? { value: rows.get(key) } : undefined; } }
    : { run: (a, b) => b === undefined ? rows.set("dashboard_session_key", a) : rows.set(a, b) } };
  const auth = require("../src/web/auth").create({ password: "", db, log() {}, allowFirst });
  const app = express(); app.use(express.json()); app.use(auth.middleware); auth.routes(app, __filename); app.get("/api/x", (q, r) => r.json({ ok: 1 }));
  return { auth, app };
}
test("the first password can be set on the dashboard only when allowed, and then it counts at once", async t => {
  for (const allow of [true, false]) {
    const { auth, app } = authApp(allow), server = http.createServer(app).listen(0, "127.0.0.1");
    await new Promise(r => server.once("listening", r)); t.after(() => { server.closeAllConnections(); server.close(); });
    const base = `http://127.0.0.1:${server.address().port}`, put = (body, cookie = "") => fetch(base + "/api/settings/password", { method: "PUT", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) });
    assert.equal(auth.enabled, false);
    const r = await put({ password: "long enough" });
    assert.equal(r.status, allow ? 200 : 403); assert.equal(auth.enabled, allow);
    if (!allow) continue;
    assert.equal((await fetch(base + "/api/x")).status, 401, "locked now");
    const cookie = r.headers.get("set-cookie").split(";")[0];
    assert.equal((await fetch(base + "/api/x", { headers: { cookie } })).status, 200);
    assert.equal((await put({ password: "another one", current: "wrong" }, cookie)).status, 400, "changing it needs the current one");
  }
});
