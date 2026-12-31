// A bot set to a proxy: it never connects without one, stops when the server refuses it, and gets a login
// password of its own before a free proxy sees it.
const { test, beforeEach } = require("node:test"); const assert = require("node:assert/strict"); const { EventEmitter } = require("node:events"); const { DatabaseSync } = require("node:sqlite");
function stub(name, exports) { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; }
const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
stub("../src/database/database", { prepare: s => d.prepare(s), exec: s => d.exec(s) });
const lines = []; stub("../src/utils/logger", { log: (level, m, x) => lines.push(`${m} ${JSON.stringify(x ?? "")}`) });
stub("../src/config/settings", { username: "", auth: "offline", autoStart: false, host: "127.0.0.1", port: 25566, version: "auto", authFolder: "/tmp/x", storageMinY: -64 });
const made = [];
stub("mineflayer", { createBot(options) { const b = new EventEmitter(); Object.assign(b, { options, sent: [], pathfinder: { setMovements() {}, setGoal() {} }, chat: t => { b.sent.push(t); b.answer?.(t); }, loadPlugin() {}, clearControlStates() {}, end: r => { b.ended = r; setImmediate(() => b.emit("end", r)); } }); b.quit = b.end; made.push(b); return b; } });
stub("mineflayer-pathfinder", { pathfinder() {}, Movements: class { constructor() { this.exclusionAreasStep = []; } }, goals: {} });
stub("../src/bot/movement-test", { install() {}, busy: () => false, stop() {} });
stub("../src/bot/vpn", require("../../packaging/windows/without-vpn/core/src/bot/vpn"));
const proxies = require("../src/bot/proxies"), bots = require("../src/bot/bots");
const tick = () => new Promise(r => setImmediate(() => setImmediate(r)));
const proxy = (n, free = 0) => { d.exec(`INSERT INTO proxies(host,port,state,free) VALUES('203.0.113.${n}',1080,'ok',${free})`); proxies.setPolicy({ perProxy: 0 }); if (!free) proxies.setFree({ on: false }); return Number(d.prepare("SELECT max(id) i FROM proxies").get().i); };
const freeProxy = n => { proxies.setFree({ on: true, agreed: true }); const id = proxy(n, 1); proxies.remove(-1); return id; };
let n = 0; const bot = more => bots.add({ name: `Bot ${++n}`, username: `Bot${n}`, auth: "offline", ...more });
beforeEach(() => { for (const b of bots.list()) { bots.get(b.id).stop(); bots.remove(b.id); } d.exec("DELETE FROM proxies"); proxies.setFree({ on: false }); proxies._picker._failures.clear(); proxies._picker._down.clear(); made.length = 0; lines.length = 0; });

test("connects through the proxy, and says what it is; without a proxy it never connects at all", () => {
  const id = proxy(1), s = bot({ vpn: `proxy:${id}` }); s.start();
  assert.equal(typeof made[0].options.connect, "function"); assert.notEqual(made[0].torikFetch, globalThis.fetch); assert.equal(s.getState().vpnActive, "203.0.113.1:1080");
  s.stop(); proxies.remove(id); made.length = 0; s.start();
  assert.equal(made.length, 0); assert.equal(s.getState().status, "needs_configuration"); assert.match(s.getState().error, /no longer in the list/);
  bots.update(s.id, { autoStart: false }); assert.equal(s.account.autoStart, false, "its other settings can still be changed");
  const plain = bot(); plain.start(); assert.equal(made[0].options.connect, undefined); assert.equal(made[0].torikFetch, globalThis.fetch);
});
test("a resource pack the server offers comes through the bot's own proxy, and never through a free one", async t => {
  const http = require("node:http"), { socksServer } = require("./support/socks-server"), from = [];
  const web = http.createServer((req, res) => { from.push(req.socket.remotePort); res.end("pack"); }); await new Promise(r => web.listen(0, "127.0.0.1", r));
  const socks = await socksServer(); t.after(() => { web.close(); web.closeAllConnections(); socks.close(); });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("direct"); });
  const id = proxy(1); d.exec(`UPDATE proxies SET host='127.0.0.1',port=${socks.port} WHERE id=${id}`); proxies.setPolicy({ perProxy: 0 }); proxies.setFree({ on: false });
  bot({ vpn: `proxy:${id}` }).start(); const url = `http://packs.example:${web.address().port}/p.zip`;
  assert.equal(Buffer.from(await (await made[0].torikFetch(url)).arrayBuffer()).toString(), "pack");
  assert.deepEqual(socks.seen, [`packs.example:${web.address().port}`]); assert.ok(socks.ports.has(from[0]) && from.length === 1);
  socks.options.reply = 2; await assert.rejects(made[0].torikFetch(url), /doesn't allow/);
  assert.equal(proxies._picker.downUntil(`127.0.0.1:${socks.port}`), 0, "a proxy that only takes the game stays in use"); assert.equal(from.length, 1);
  const free = freeProxy(9); made.length = 0; bot({ vpn: `proxy:${free}` }).start(); bot({ vpn: "proxy:free" }).start();
  assert.deepEqual(made.map(b => b.torikFetch), [null, null]);
});
test("any of my proxies: when none works the bot waits instead of joining from the owner's address", () => {
  const id = proxy(1), s = bot({ vpn: "proxy:auto" }); d.exec("UPDATE proxies SET state='dead'"); proxies.setFree({ on: false }); s.start();
  assert.equal(made.length, 0); assert.equal(s.getState().status, "waiting_for_proxy"); assert.match(s.getState().error, /doesn't join from your own address/);
  assert.ok(proxies.find(id)); s.stop();
  assert.throws(() => bot({ vpn: "proxy:free" }), /off/); assert.throws(() => bot({ vpn: "proxy:999" }), /no longer/);
});
test("a ban, a refusal of proxies or the account limit: the bot stops with the server's words and tries no other proxy", async t => {
  proxy(1); proxy(2);
  for (const said of ["You are banned from this server", "VPN or proxy detected! Turn it off to join.", "Proxies are not allowed here", "Too many accounts from your IP"]) {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] }); made.length = 0;
    const s = bot({ vpn: "proxy:auto" }); s.start(); made[0].emit("kicked", JSON.stringify({ text: said })); await tick(); t.mock.timers.tick(120000);
    assert.equal(made.length, 1, said); assert.equal(s.getState().enabled, false); assert.ok(s.getState().error.includes(said)); assert.ok(s.getState().refused.includes(said)); assert.equal(s.account.autoStart, false);
    t.mock.timers.reset();
  }
});
test("another kick: it comes back through the same proxy; a proxy that fails is changed", async t => {
  for (let i = 1; i <= 5; i++) proxy(i);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const s = bot({ vpn: "proxy:auto" }); s.start(); const first = s.getState().vpnActive;
  for (let i = 1; i <= 4; i++) { made.at(-1).emit("kicked", "Server is restarting"); made.at(-1).emit("end", "x"); t.mock.timers.tick(15000); assert.equal(made.length, i + 1); assert.equal(s.getState().vpnActive, first); }
  made.at(-1).emit("end", "Proxy hung up"); t.mock.timers.tick(5000); assert.equal(made.length, 6); assert.notEqual(s.getState().vpnActive, first);
});
test("a shared login password isn't sent through a free proxy without asking", () => {
  const free = freeProxy(1), a = bot({ loginPassword: "Shared11" }), b = bot({ loginPassword: "Shared11" }), c = bot({ loginPassword: "Only4Me99" });
  for (const vpn of ["proxy:free", `proxy:${free}`]) { assert.match(bots.freeProxyQuestion({ vpn }, a.id), /can read this bot's login password/); assert.equal(bots.freeProxyQuestion({ vpn }, c.id), null); }
  assert.equal(bots.freeProxyQuestion({ vpn: null }, a.id), null); assert.equal(bots.freeProxyQuestion({ vpn: "proxy:free", auth: "microsoft" }), null);
  assert.ok(bots.freeProxyQuestion({ vpn: "proxy:free", auth: "offline", loginPassword: "Shared11" })); assert.ok(b);
});
test("a password of its own: the server confirms, refuses, or says nothing", async t => {
  const online = async s => { s.start(); const b = made.at(-1); b.emit("login"); b.entity = null; b.emit("spawn"); b.emit("messagestr", "Successfully logged in"); await tick(); return b; };
  const s = bot({ loginPassword: "Shared11" }); await assert.rejects(bots.ownPassword(s.id), /Log this bot in first/);
  const b = await online(s); assert.equal(s.getState().status, "online");
  b.answer = () => setImmediate(() => b.emit("messagestr", "Unknown command")); let r = await bots.ownPassword(s.id);
  assert.equal(r.result, "refused"); assert.equal(s.account.loginPassword, "Shared11"); assert.equal(s.account.loginPasswordNext, "");
  b.answer = () => setImmediate(() => b.emit("messagestr", "Password changed successfully!")); r = await bots.ownPassword(s.id);
  const next = s.account.loginPassword; assert.equal(r.result, "changed"); assert.match(next, /^[A-Za-z0-9]{16}$/); assert.equal(b.sent.at(-1), `/changepassword Shared11 ${next}`);
  assert.equal(d.prepare("SELECT login_password p FROM bots WHERE id=?").get(s.id).p, next); assert.ok(!JSON.stringify([bots.list(), lines, s.getChatHistory()]).includes(next));
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] }); b.answer = null;
  const p = bots.ownPassword(s.id); t.mock.timers.tick(10000); assert.equal((await p).result, "unsure");
  const pending = s.account.loginPasswordNext; assert.ok(pending && s.account.loginPassword === next); assert.ok(!JSON.stringify(bots.list()).includes(pending));
  s.stop(); s.start(); const again = made.at(-1); again.emit("login"); t.mock.timers.tick(3000); assert.equal(again.sent[0], `/login ${next}`);
  again.emit("messagestr", "Wrong password!"); assert.equal(s.account.loginPassword, pending, "the server had taken the new one"); assert.equal(s.account.loginPasswordNext, "");
  again.emit("end", "x"); t.mock.timers.tick(5000); made.at(-1).emit("login"); t.mock.timers.tick(3000); assert.equal(made.at(-1).sent[0], `/login ${pending}`);
});
test("a new account for a free proxy gets a random password when asked for", () => {
  freeProxy(1); bots.setNewAccountDefaults({ password: "Default11" });
  const own = bots.generateAccount({ vpn: "proxy:free", ownPassword: true }), usual = bots.generateAccount({});
  assert.match(own.account.loginPassword, /^[A-Za-z0-9]{16}$/); assert.equal(usual.account.loginPassword, "Default11"); assert.equal(usual.account.vpn, null);
});
// Live (2026-12-30): two builders went on for minutes with the connection they had before their proxy was changed.
test("a changed proxy: plugins hear that the old connection is over before they get the new one, and hear it once", async () => {
  const one = proxy(1), two = proxy(2), heard = [], live = new Map(); let count = 0;
  bots.onConnect((b, { id }) => { b.nr = ++count; heard.push(`new ${b.nr}`); live.set(id, b); b.once("end", () => { heard.push(`end ${b.nr}`); if (live.get(id) === b) live.delete(id); }); });
  const s = bot({ vpn: `proxy:${one}` }); s.start(); bots.update(s.id, { vpn: `proxy:${two}` }); assert.equal(made.length, 2);
  assert.deepEqual(heard, ["new 1", "end 1", "new 2"]); assert.equal(live.get(s.id), made[1]); assert.equal(s.getState().vpnActive, "203.0.113.2:1080");
  await tick(); assert.deepEqual(heard, ["new 1", "end 1", "new 2"], "the old one's own end came later"); assert.equal(live.get(s.id), made[1]); assert.equal(s.getState().vpnActive, "203.0.113.2:1080");
  s.stop(); await tick(); assert.deepEqual(heard.slice(3), ["end 2"]); assert.equal(live.size, 0);
});
