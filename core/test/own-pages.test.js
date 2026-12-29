// rc.127: other websites open in the same browser can't use a dashboard that is on the network.
const test = require("node:test"), assert = require("node:assert/strict"), http = require("node:http"), express = require("express");
const { Server } = require("socket.io"), own = require("../src/web/own-pages");
const no = (method, headers, o) => !!own.refusal({ method, headers }, o);

test("the dashboard's own pages, links to it and programs get through", () => {
  const host = "192.168.1.5:3000", origin = "http://192.168.1.5:3000";
  assert.equal(no("POST", { host, origin }), false);
  assert.equal(no("POST", { host }), false, "not a browser");
  assert.equal(no("GET", { host, "sec-fetch-site": "cross-site" }), false, "a link on another page");
  assert.equal(no("POST", { host: "bots.example", origin: "https://bots.example", "sec-fetch-site": "same-origin" }), false);
  assert.equal(no("GET", { host, origin }, { socket: true }), false); assert.equal(no("GET", { host }, { socket: true }), false);
});
test("behind a proxy it works too, whatever address the proxy asks for", () => {
  for (const h of [{ host: "10.0.0.2:3000", "sec-fetch-site": "same-origin" }, { host: "10.0.0.2:3000", "x-forwarded-host": "bots.example" }, { host: "bots.example:443" }, { host: "127.0.0.1:3000" }, { host: "torikbot:3000" }])
    assert.equal(no("POST", { origin: "https://bots.example", ...h }), false, JSON.stringify(h));
});
test("requests from other websites are refused", () => {
  const host = "192.168.1.5:3000";
  for (const h of [{ origin: "https://other.example" }, { origin: "null" }, { origin: "http://192.168.1.5:8080" }, { "sec-fetch-site": "cross-site" }, { origin: "http://192.168.1.5:3000", "sec-fetch-site": "same-site" }])
    assert.equal(no("POST", { host, ...h }), true, JSON.stringify(h));
  assert.equal(no("POST", { host: "localhost:3000", origin: "https://other.example", "sec-fetch-site": "cross-site" }), true);
  for (const at of [host, "localhost:3000"]) assert.equal(no("GET", { host: at, origin: "https://other.example" }, { socket: true }), true, "the live socket");
});
test("on a real server: buttons and the live socket", async t => {
  const app = express(), server = http.createServer(app), io = new Server(server, { allowRequest: own.allowRequest }); app.use(own.middleware);
  let stops = 0; app.post("/api/stop", (q, r) => { stops++; r.json({}); }); app.get("/", (q, r) => r.send("page"));
  await new Promise(r => server.listen(0, "127.0.0.1", r)); t.after(() => { io.close(); server.closeAllConnections(); });
  const port = server.address().port, ask = (method, path, headers) => new Promise((res, bad) => http.request({ port, host: "127.0.0.1", method, path, headers }, r => { r.resume(); res(r.statusCode); }).on("error", bad).end());
  const host = `192.168.1.5:${port}`, mine = { host, origin: `http://${host}` }, other = { host, origin: "https://other.example" }, live = "/socket.io/?EIO=4&transport=polling";
  assert.deepEqual([await ask("POST", "/api/stop", mine), await ask("POST", "/api/stop", other), stops], [200, 403, 1]);
  assert.equal(await ask("GET", "/", other), 200); assert.deepEqual([await ask("GET", live, mine), await ask("GET", live, { host }), await ask("GET", live, other)], [200, 200, 403]);
});
