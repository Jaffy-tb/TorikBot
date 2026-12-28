const { test } = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path'); const { DatabaseSync } = require('node:sqlite');
function stub(name, exports) { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; }
const d = new DatabaseSync(':memory:'); d.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
stub('../src/database/database', { prepare: s => d.prepare(s), exec: s => d.exec(s) });
const logs = []; stub('../src/utils/logger', { log(...a) { logs.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); } });
stub('../src/config/settings', { host: 'env.example.org', port: 25565 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'torik-vpn-'));
process.env.TORIKBOT_VPN_DIR = tmp; process.env.TORIKBOT_DATA_DIR = path.join(tmp, '.data'); process.env.TORIKBOT_VPNS = 'old1';
fs.writeFileSync(path.join(tmp, 'README.md'), 'x');
const vpn = require('../src/bot/vpn');
const policy = require('../src/bot/vpn-policy');
const serverAddress = require('../src/bot/server-address');
const schedule = require('../src/bot/schedule');
const profiles = require('../src/system/vpn-profiles');

test('VPN list comes from vpn/active.txt when it exists, else TORIKBOT_VPNS', () => {
  assert.deepEqual(vpn.list().map(v => v.name), ['old1']);
  fs.writeFileSync(path.join(tmp, 'active.txt'), 'a\nb\nBad Name\nc\n');
  assert.deepEqual(vpn.list().map(v => [v.name, v.host]), [['a', 'gluetun-a'], ['b', 'gluetun-b'], ['c', 'gluetun-c']]);
});

test('bots per VPN: preferred count first, then overflow or wait', () => {
  vpn._inUse.clear(); vpn._failures.clear();
  policy.set({ perVpn: 2, overflow: true });
  // fill a and b with 2 each, c with 1
  [[1, 'a'], [2, 'a'], [3, 'b'], [4, 'b'], [5, 'c']].forEach(([id, n]) => vpn.use(id, n));
  assert.equal(vpn.pick(9).name, 'c');
  vpn.use(6, 'c');
  // all at 2: overflow picks one of the least busy (all equal) rather than null
  assert.ok(['a', 'b', 'c'].includes(vpn.pick(9).name));
  assert.equal(vpn.full(9), false);
  policy.set({ perVpn: 2, overflow: false });
  assert.equal(vpn.pick(9), null); assert.equal(vpn.full(9), true);
  // a bot already on a VPN doesn't count against itself
  assert.equal(vpn.pick(6).name, 'c');
  vpn.use(1, null);
  assert.equal(vpn.pick(9).name, 'a');
  policy.set({ perVpn: 0, overflow: true });
  assert.equal(vpn.full(9), false);
  assert.throws(() => policy.set({ perVpn: -1 }));
  vpn._inUse.clear();
});

test('server address: copied from .env once, then the saved one is used', () => {
  assert.equal(serverAddress.importEnv(), true); assert.equal(serverAddress.get().host, 'env.example.org'); assert.equal(serverAddress.get().custom, true);
  serverAddress.set({ host: 'Mc.Example.org', port: '25570' });
  assert.equal(serverAddress.get().host, 'mc.example.org'); assert.equal(serverAddress.get().port, 25570); assert.equal(serverAddress.get().custom, true);
  assert.throws(() => serverAddress.set({ host: 'http://x.org' }));
  assert.throws(() => serverAddress.set({ host: 'x.org', port: 70000 }));
  assert.throws(() => serverAddress.set({ host: '' }));
  assert.equal(serverAddress.importEnv(), false); assert.equal(serverAddress.get().host, 'mc.example.org');
});

test('schedule runs each rule once at its minute in the chosen time zone', () => {
  const s = schedule.set({ enabled: true, timezone: 'America/Costa_Rica', rules: [{ time: '08:00', action: 'login', days: [0, 1, 2, 3, 4, 5, 6], bots: 'all' }, { time: '23:30', action: 'logout', days: [5], bots: [1, 2, 99] }] }, { botIds: [1, 2, 3] });
  assert.deepEqual(s.rules[1].bots, [1, 2]);
  const ran = [];
  // Regina is UTC-6 all year: 08:00 local = 14:00 UTC.
  const at = Date.UTC(2026, 11, 11, 14, 0, 10); // Friday
  assert.equal(schedule.tick({ now: at, runRule: r => ran.push(r.action) }).length, 1);
  assert.equal(schedule.tick({ now: at + 20000, runRule: r => ran.push(r.action) }).length, 0); // same minute: once
  // Friday 23:30 Regina = Saturday 05:30 UTC
  schedule.tick({ now: Date.UTC(2026, 11, 12, 5, 30, 5), runRule: r => ran.push(r.action + ':' + r.bots.join(',')) });
  assert.deepEqual(ran, ['login', 'logout:1,2']);
  const next = schedule.nextRuns(Date.UTC(2026, 11, 11, 15, 0), schedule.get());
  assert.equal(next[s.rules[0].id], Date.UTC(2026, 11, 12, 14, 0));
  assert.equal(next[s.rules[1].id], Date.UTC(2026, 11, 12, 5, 30));
  assert.throws(() => schedule.set({ timezone: 'Mars/Base', rules: [] }));
  assert.throws(() => schedule.set({ rules: [{ time: '25:00', action: 'login', days: [1] }] }));
  schedule.set({ enabled: false, rules: [] });
});

test('Windscribe: credentials stay server-side, profiles are vpn.env folders', async () => {
  const locationList = profiles.summarise([{ vpn: 'openvpn', region: 'Canada East', city: 'Toronto' }, { vpn: 'openvpn', region: 'Canada East', city: 'Montreal' }, { vpn: 'wireguard', region: 'Mars', city: 'X' }]);
  assert.deepEqual(locationList.map(r => r.region), ['Canada East']);
  await assert.rejects(profiles.addWindscribe({ region: 'Canada East' }, { locationList }), /OpenVPN username and password first/);
  assert.throws(() => profiles.setCredentials({ user: 'abc', password: 'has space' }));
  profiles.setCredentials({ user: 'wsuser123', password: 'Secr3tPass' });
  assert.equal(profiles.hasCredentials(), true);
  const p = await profiles.addWindscribe({ region: 'Canada East', city: 'Toronto', protocol: 'tcp' }, { locationList });
  assert.equal(p.name, 'ws-toronto');
  const env = fs.readFileSync(path.join(tmp, 'ws-toronto', 'vpn.env'), 'utf8');
  assert.match(env, /VPN_SERVICE_PROVIDER=windscribe/); assert.match(env, /OPENVPN_USER=wsuser123/); assert.match(env, /SERVER_CITIES=Toronto/); assert.match(env, /OPENVPN_PROTOCOL=tcp/);
  assert.equal(fs.statSync(path.join(tmp, 'ws-toronto', 'vpn.env')).mode & 0o777, 0o600);
  const p2 = await profiles.addWindscribe({ region: 'Canada East', city: 'Toronto' }, { locationList });
  assert.equal(p2.name, 'ws-toronto-2');
  await assert.rejects(profiles.addWindscribe({ region: 'Atlantis' }, { locationList }), /no location/);
  await assert.rejects(profiles.addWindscribe({ region: 'Canada East', name: 'ws-toronto' }, { locationList }), /already/);
  // New login rewrites made profiles
  assert.equal(profiles.setCredentials({ user: 'newuser', password: 'newpass' }).updated, 2);
  assert.match(fs.readFileSync(path.join(tmp, 'ws-toronto-2', 'vpn.env'), 'utf8'), /OPENVPN_USER=newuser/);
  // Nothing the dashboard sees carries the password
  const seen = JSON.stringify({ p: profiles.profiles(), f: profiles.folderState() });
  assert.ok(!seen.includes('newpass') && !seen.includes('newuser'));
  assert.ok(!logs.join('\n').includes('newpass'));
  // Hand-made folders are left alone
  fs.mkdirSync(path.join(tmp, 'manual')); fs.writeFileSync(path.join(tmp, 'manual', 'wg0.conf'), '');
  assert.throws(() => profiles.remove('manual'), /by hand/);
  profiles.remove('ws-toronto-2'); assert.ok(!fs.existsSync(path.join(tmp, 'ws-toronto-2')));
  const listed = profiles.profiles();
  assert.deepEqual(listed.filter(x => !x.removed).map(x => [x.name, x.managed, x.active]).sort(), [['manual', false, false], ['ws-toronto', true, false]]);
  assert.ok(listed.some(x => x.name === 'a' && x.removed));
  const st = profiles.requestApply();
  assert.ok(st.mounted && st.pendingSince);
  fs.writeFileSync(path.join(tmp, '.apply-status.json'), JSON.stringify({ at: new Date(Date.now() + 1000).toISOString(), ok: true, message: 'VPNs: a' }));
  assert.equal(profiles.folderState().pendingSince, null);
});

test('locations fall back to the shipped copy when the online list fails', async () => {
  const l = await profiles.locations({ refresh: true, fetcher: async () => { throw new Error('offline'); } });
  assert.match(l.source, /shipped/); assert.ok(l.regions.length > 50);
  const l2 = await profiles.locations({ refresh: true, fetcher: async () => ({ servers: [{ vpn: 'openvpn', region: 'Testland', city: 'T' }] }) });
  assert.deepEqual(l2.regions.map(r => r.region), ['Testland']);
});
