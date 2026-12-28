const { test, beforeEach } = require('node:test'); const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const d = new DatabaseSync(':memory:'); d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
const db = { prepare: s => d.prepare(s), exec: s => d.exec(s) };
function stub(name, exports) { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; }
const settings = { host: '', port: 25565, owner: '' };
stub('../src/database/database', db); stub('../src/config/settings', settings);
const server = require('../src/bot/server-address'), owner = require('../src/bot/owner'), env = require('../src/system/env-import');
const { create } = require('../src/web/auth');
const logs = []; const log = (l, m) => logs.push(m);
const dump = () => JSON.stringify(d.prepare('SELECT * FROM settings').all());
beforeEach(() => { d.exec('DELETE FROM settings'); logs.length = 0; Object.assign(settings, { host: '', port: 25565, owner: '' }); for (const n of ['MC_HOST', 'MC_PORT', 'MC_USERNAME', 'MC_AUTH', 'BOT_OWNER', 'DASHBOARD_PASSWORD', 'SESSION_SECRET']) delete process.env[n]; });
// A small app: call one route, get { status, body, cookie }.
function site(password) {
  const routes = {}; let changed = 0;
  const auth = create({ password, db, log });
  const app = {}; for (const m of ['get', 'post', 'put']) app[m] = (p, f) => { routes[m + p] = f; };
  auth.routes(app, 'login.html', { onChanged: () => changed++ });
  const call = (r, body, ip = '1') => { const o = { status: 200 }; const res = { status(s) { o.status = s; return res; }, json(b) { o.body = b; return res; }, set(k, v) { o.cookie = v.split(';')[0]; return res; }, redirect() {}, sendFile() {} }; routes[r]({ body, headers: {}, socket: { remoteAddress: ip } }, res); return o; };
  return { auth, call, changed: () => changed, in: c => auth.authed({ headers: { cookie: c } }) };
}

test('.env values are copied once, survive removing the lines, and never reach the log', () => {
  Object.assign(settings, { host: 'secret.example.org', port: 25570, owner: 'SecretOwner' });
  env.run({ log });
  Object.assign(settings, { host: '', port: 25565, owner: '' });
  env.run({ log });
  assert.equal(server.get().host, 'secret.example.org'); assert.equal(server.get().port, 25570); assert.equal(owner.get(), 'SecretOwner');
  assert.equal(logs.length, 2); assert.doesNotMatch(logs.join(), /secret/i);
});
test('saved values win over .env, and a cleared owner stays cleared', () => {
  server.set({ host: 'saved.example.org' }); owner.set('');
  Object.assign(settings, { host: 'env.example.org', owner: 'EnvOwner' });
  env.run({ log });
  assert.equal(server.get().host, 'saved.example.org'); assert.equal(owner.get(), '');
});
test('fresh install has no server and no owner', () => { env.run({ log }); assert.equal(server.get().host, ''); assert.equal(owner.get(), ''); });
test('leftover .env lines are listed only once their values are saved', () => {
  Object.assign(process.env, { MC_HOST: 'x', MC_USERNAME: 'u', BOT_OWNER: 'o', DASHBOARD_PASSWORD: 'p' });
  assert.deepEqual(env.leftovers({ auth: { enabled: false }, botCount: 0 }), []);
  server.set({ host: 'x.org' }); owner.set('o');
  assert.deepEqual(env.leftovers({ auth: { enabled: true }, botCount: 1 }), ['MC_HOST', 'MC_USERNAME', 'BOT_OWNER', 'DASHBOARD_PASSWORD']);
});
test('password: hashed, still works without the .env line, and stays locked', () => {
  site('first-password'); assert.doesNotMatch(dump(), /first-password/);
  const s = site('');
  assert.equal(s.auth.enabled, true); assert.equal(s.in(''), false);
  assert.equal(s.call('post/api/login', { password: 'nope' }).status, 401);
  assert.equal(s.in(s.call('post/api/login', { password: 'first-password' }).cookie), true);
});
test('changing the password needs the current one and signs others out', () => {
  let s = site('first-password'); const old = s.call('post/api/login', { password: 'first-password' }).cookie;
  assert.equal(s.call('put/api/settings/password', { current: 'x', password: 'second-password' }).status, 400);
  assert.equal(s.call('put/api/settings/password', { current: 'first-password', password: 'short' }).status, 400);
  assert.equal(s.changed(), 0);
  const r = s.call('put/api/settings/password', { current: 'first-password', password: 'second-password' });
  assert.equal(r.status, 200); assert.equal(s.changed(), 1); assert.equal(s.in(r.cookie), true); assert.equal(s.in(old), false);
  // The unchanged .env line doesn't undo it at the next start.
  s = site('first-password'); assert.equal(s.call('post/api/login', { password: 'second-password' }).status, 200);
  // Forgotten: line removed, then the same line added back, resets it.
  site(''); s = site('first-password'); assert.equal(s.call('post/api/login', { password: 'first-password' }).status, 200);
});
test('no password: open, and a first one cannot be set from the page', () => {
  const s = site(''); assert.equal(s.auth.enabled, false); assert.equal(s.in(''), true);
  assert.equal(s.call('put/api/settings/password', { current: '', password: 'second-password' }).status, 403);
});
test('a damaged password record stops the start instead of opening the dashboard', () => {
  d.prepare('INSERT INTO settings VALUES(?,?)').run('dashboard_password', '{}'); assert.throws(() => site(''));
});
