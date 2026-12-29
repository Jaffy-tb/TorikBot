// SOCKS5 proxies (bot/proxies.js, bot/socks.js): the list, the checks, free ones, and which one a bot gets.
const { test, after, beforeEach } = require("node:test"); const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
function stub(name, exports) { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; }
const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
stub("../src/database/database", { prepare: s => d.prepare(s), exec: s => d.exec(s) });
const lines = []; stub("../src/utils/logger", { log: (level, m, x) => lines.push(`${m} ${JSON.stringify(x ?? "")}`) });
const target = { host: "127.0.0.1", port: 1 }; stub("../src/bot/server-address", { get: () => target });
stub("../src/bot/vpn", require("../../packaging/windows/without-vpn/core/src/bot/vpn"));
const proxies = require("../src/bot/proxies"), socks = require("../src/bot/socks");
const { socksServer, statusServer } = require("./support/socks-server");
const open = []; const keep = async p => { const s = await p; open.push(s); return s; };
after(() => open.forEach(s => s.close()));
let botsNow = [];
proxies.start(() => botsNow);
const reset = () => { d.exec("DELETE FROM proxies; DELETE FROM settings"); proxies.setFree({ on: false }); for (const p of proxies.list()) proxies.remove(p.id); proxies._picker._down.clear(); proxies._picker._inUse.clear(); proxies._picker._failures.clear(); proxies.setPolicy({ perProxy: 0 }); botsNow = []; };
beforeEach(async () => { await proxies.idle(); reset(); });
const body = text => ({ ok: true, body: (async function* () { yield Buffer.from(text); })() });

test("lists: every common way to write a SOCKS5 proxy, and nothing else", () => {
  const { list, skipped } = proxies.parse("203.0.113.7:1080\nproxy.example.org:1080:me:se:cret\nme:p%40ss@proxy.example.org:2080\nsocks5://me:p%40ss@proxy.example.org:3080/\n[2001:db8::1]:1080\n# note\nhttp://203.0.113.8:80\nsocks4://203.0.113.9:1080\nnonsense\n203.0.113.7:99999\n203.0.113.7:1080");
  assert.deepEqual(list.map(p => [p.host, p.port, p.username, p.password]), [["203.0.113.7", 1080, "", ""], ["proxy.example.org", 1080, "me", "se:cret"], ["proxy.example.org", 2080, "me", "p%40ss"], ["proxy.example.org", 3080, "me", "p@ss"], ["2001:db8::1", 1080, "", ""]]);
  assert.equal(skipped, 4);
});

test("a connection through a proxy, with and without a login; every failure has its reason and no secret", async () => {
  const mc = await keep(statusServer()), plain = await keep(socksServer()), locked = await keep(socksServer({ user: "me", password: "S3cretPw" }));
  const to = (s, more) => ({ name: "p", host: "127.0.0.1", port: s.port, ...more });
  (await socks.open(to(plain), "localhost", mc.port)).destroy();
  assert.equal(plain.seen[0], `localhost:${mc.port}`, "the proxy looks the name up");
  (await socks.open(to(locked, { username: "me", password: "S3cretPw" }), "127.0.0.1", mc.port)).destroy();
  const why = async (p, ms) => { try { await socks.open(p, "127.0.0.1", mc.port, ms); } catch (e) { return [e.message, e.proxyDown]; } };
  assert.deepEqual(await why(to(locked, { username: "me", password: "wrongPw1" })), ["Proxy p refused the user name or password", true]);
  assert.deepEqual(await why(to(locked)), ["Proxy p hung up before it answered", true].map((v, i) => i ? v : "Proxy p needs a user name and password"));
  assert.match((await why(to(await keep(socksServer({ garbage: true })))))[0], /is not a SOCKS5 proxy/);
  assert.match((await why(to(await keep(socksServer({ silent: true }))), 200))[0], /did not answer within 0.2s/);
  assert.deepEqual(await why(to(await keep(socksServer({ reply: 5 })))), ["Proxy p was refused by the server", false]);
  const gone = await socksServer(); gone.close();
  assert.match((await why(to(gone)))[0], /connection refused/);
});

test("checking: only an answer from the Minecraft server counts; what works gets its speed", async () => {
  const mc = await keep(statusServer()), good = await keep(socksServer()), bad = await keep(socksServer({ garbage: true })); target.port = mc.port;
  const a = proxies.add({ host: "127.0.0.1", port: good.port }), b = proxies.add({ host: "127.0.0.1", port: bad.port }); await proxies.idle();
  assert.equal(proxies.find(a).state, "ok"); assert.ok(proxies.find(a).ms >= 1);
  assert.equal(proxies.find(b).state, "dead"); assert.match(proxies.find(b).error, /not a SOCKS5/);
  assert.equal(proxies.lane("proxy:auto").pick(1).id, a, "a dead one is never picked");
  assert.equal(proxies.removeDead(), 1); assert.equal(proxies.list().length, 1);
  const web = await keep(statusServer({ answer: "<html>" })); target.port = web.port;
  const c = proxies.add({ host: "localhost", port: good.port }); await proxies.idle();
  assert.equal(proxies.find(c).state, "dead"); assert.match(proxies.find(c).error, /isn't a Minecraft server/);
});

test("when the server itself is down, proxies that worked stay", async () => {
  const mc = await statusServer(), good = await keep(socksServer()); target.port = mc.port;
  const a = proxies.add({ host: "127.0.0.1", port: good.port }); await proxies.idle();
  mc.close(); await new Promise(r => setTimeout(r, 20));
  proxies.check(null, { drop: true }); await proxies.idle();
  assert.equal(proxies.find(a).state, "ok"); assert.match(proxies.view().work.note, /server may be down/);
});

test("a list from an address: dead ones are left out, the address isn't kept, a web page is told apart", async () => {
  const mc = await keep(statusServer()), good = await keep(socksServer()), bad = await keep(socksServer({ reply: 1 })); target.port = mc.port;
  const fetch = async () => body(`127.0.0.1:${good.port}\n127.0.0.1:${bad.port}\n`);
  const r = await proxies.importFrom("https://provider.example/list?key=TOPKEY", { free: false, fetch }); await proxies.idle();
  assert.equal(r.added, 2); assert.deepEqual(proxies.list().map(p => p.port), [good.port]);
  assert.ok(!lines.join().includes("TOPKEY") && !JSON.stringify(d.prepare("SELECT * FROM settings").all()).includes("TOPKEY"));
  await assert.rejects(proxies.importFrom("https://provider.example/", { free: false, fetch: async () => body("<!DOCTYPE html><html>") }), /web page, not a list/);
  await assert.rejects(proxies.importFrom("file:///etc/passwd", { free: false }), /https/);
  await assert.rejects(proxies.importFrom("https://x.example/free-proxy-list.txt", { free: false, fetch }), /Free public proxies are off/, "a free list counts as free whatever was ticked");
});

test("free proxies: off until agreed, never mixed into the owner's own, gone when switched off", async () => {
  const mc = await keep(statusServer()), one = await keep(socksServer()), own = await keep(socksServer()); target.port = mc.port;
  const list = `socks5://127.0.0.1:${one.port}\nsocks5://127.0.0.1:9\nhttp://127.0.0.1:80`;
  assert.throws(() => proxies.addMany("203.0.113.7:1080", { free: true }), /off/); await assert.rejects(proxies.findFree({ fetch: async () => body(list) }), /off/);
  assert.throws(() => proxies.setFree({ on: true }), /warning/); assert.throws(() => proxies.validate("proxy:free"), /off/);
  assert.match(proxies.lane("proxy:free").missing("proxy:free"), /off/); assert.equal(proxies.lane("proxy:free").pick(1), null); assert.equal(proxies.lane("proxy:free").waiting(1), null);
  proxies.setFree({ on: true, agreed: true }); let asked = null;
  await assert.rejects(proxies.findFree({ fetch: async () => ({ ok: false, status: 503 }) }), /HTTP 503/); assert.match(proxies.view().work.note, /could not be read/);
  await proxies.findFree({ fetch: async u => { asked = u; return body(list); } }); await proxies.idle();
  assert.equal(asked, proxies.FREE_LIST); assert.equal(proxies.list().length, 1); assert.equal(proxies.list()[0].free, true);
  const mine = proxies.add({ host: "127.0.0.1", port: own.port }); await proxies.idle();
  for (let i = 0; i < 20; i++) { assert.equal(proxies.lane("proxy:auto").pick(i).id, mine); assert.equal(proxies.lane("proxy:free").pick(i).free, true); }
  const free = proxies.list().find(p => p.free); assert.equal(proxies.isFree(`proxy:${free.id}`), true); assert.equal(proxies.isFree("proxy:auto"), false);
  proxies.setFree({ on: false }); assert.deepEqual(proxies.list().map(p => p.id), [mine]);
  assert.equal(proxies.lane(`proxy:${free.id}`).find(`proxy:${free.id}`), null);
});

test("bots per proxy: spread, then wait for a place", () => {
  d.exec("INSERT INTO proxies(host,port,state) VALUES('203.0.113.1',1080,'ok'),('203.0.113.2',1080,'ok')"); proxies.setFree({ on: false }); proxies.setPolicy({ perProxy: 1, overflow: false });
  const lane = proxies.lane("proxy:auto"), a = lane.pick(1); lane.use(1, a.name); const b = lane.pick(2); lane.use(2, b.name);
  assert.notEqual(a.name, b.name); assert.equal(lane.pick(3), null); assert.equal(lane.waiting(3).status, "waiting_for_proxy");
  proxies.setPolicy({ perProxy: 1, overflow: true }); assert.ok(lane.pick(3));
});

test("user names and passwords never reach the page or the log; reports know what to hide", async () => {
  const locked = await keep(socksServer({ user: "customer77", password: "S3cretPw" }));
  proxies.add({ host: "127.0.0.1", port: locked.port, username: "customer77", password: "wrongPw1" }); await proxies.idle();
  const shown = JSON.stringify([proxies.view(), proxies.choices(), lines]);
  assert.ok(!/customer77|wrongPw1/.test(shown)); assert.equal(proxies.view().proxies[0].login, true);
  assert.ok(["customer77", "wrongPw1"].every(w => proxies.words().includes(w)));
  proxies.addMany(`127.0.0.1:${locked.port}:other88:pw`); await proxies.idle();
  assert.equal(new Set(proxies.list().map(p => p.name)).size, 2, "the same address twice still has two names"); assert.ok(!JSON.stringify(proxies.view()).includes("other88"));
});
