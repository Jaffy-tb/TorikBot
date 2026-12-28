// rc.92: a VPN that fails a bot's connection is skipped by every bot for a while (vpn.js markDown).
const { test } = require('node:test'); const assert = require('node:assert/strict');
const http = require('node:http'); const net = require('node:net');
function stub(name, exports) { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; }
const logs = []; stub('../src/utils/logger', { log: (level, message) => logs.push([level, message]) });
process.env.TORIKBOT_VPNS = 'nl,us,de'; process.env.TORIKBOT_VPN_DIR = '/nonexistent-torikbot-vpn-dir';
const vpn = require('../src/bot/vpn');
const reset = () => { vpn._inUse.clear(); vpn._failures.clear(); vpn._down.clear(); logs.length = 0; vpn.setPolicy({ perVpn: 0, overflow: true }); };
const first = { random: () => 0 };

test('a VPN marked down is skipped by every bot until it works again', () => {
  reset(); vpn.use(1, 'nl'); vpn.use(2, 'us');
  assert.equal(vpn.pick(3, first).name, 'de', 'the emptiest VPN first');
  vpn.markDown('de');
  assert.equal(vpn.pick(3, first).name, 'nl');
  assert.equal(vpn.pick(4, first).name, 'nl', 'for every bot, not only the one that tried it');
  assert.ok(logs.some(([l, m]) => l === 'warn' && /VPN de looks down/.test(m) && /1 min/.test(m)));
  assert.equal(vpn.markUp('de'), true);
  assert.ok(logs.some(([l, m]) => l === 'info' && m === 'VPN de works again'));
  assert.equal(vpn.pick(4, first).name, 'de');
  assert.equal(vpn.markUp('de'), false, 'nothing to clear');
});

test('down for 1 minute, then 2, 4, up to 10 while it keeps failing; failures in the same period count once; old ones are forgotten', () => {
  reset(); let t = 5_000_000;
  assert.equal(vpn.markDown('nl', t), 60000);
  for (let i = 0; i < 20; i++) vpn.markDown('nl', t + 1000 + i);
  assert.equal(vpn.downUntil('nl', t + 59000), t + 60000, '20 bots failing in the same minute keep it at 1 minute');
  assert.equal(logs.filter(([l]) => l === 'warn').length, 1, 'said once per period');
  t += 60001; assert.equal(vpn.downUntil('nl', t), 0, 'over after a minute');
  assert.equal(vpn.markDown('nl', t), 120000); t += 120001;
  assert.equal(vpn.markDown('nl', t), 240000); t += 240001;
  assert.equal(vpn.markDown('nl', t), 480000); t += 480001;
  assert.equal(vpn.markDown('nl', t), 600000); t += 600001;
  assert.equal(vpn.markDown('nl', t), 600000, 'never more than 10 minutes');
  t += 600000 + 31 * 60000;
  assert.equal(vpn.markDown('nl', t), 60000, 'a failure long after the last one starts again at 1 minute');
});

test('the up VPN wins over a down one even with more bots; when every VPN is down, bots spread over them as before', () => {
  reset(); vpn.use(1, 'nl'); vpn.use(2, 'nl'); vpn.use(3, 'us');
  vpn.markDown('de'); vpn.markDown('us');
  assert.equal(vpn.pick(9, first).name, 'nl');
  vpn.markDown('nl');
  assert.equal(vpn.pick(9, first).name, 'de', 'all down: fewest bots, exactly as without the marks');
  vpn.markFailed(9, 'de');
  assert.equal(vpn.pick(9, first).name, 'us', "a bot's own cooldowns still come first");
  vpn.markUp('nl');
  assert.equal(vpn.pick(9, first).name, 'nl');
  // Bots per VPN without overflow: a full VPN is still never used.
  reset(); vpn.setPolicy({ perVpn: 1, overflow: false }); vpn.use(1, 'nl'); vpn.use(2, 'us');
  vpn.markDown('de');
  assert.equal(vpn.pick(9, first).name, 'de', 'the only VPN with room, even though it is down');
  vpn.use(3, 'de'); assert.equal(vpn.pick(9, first), null); assert.equal(vpn.full(9), true);
  vpn.setPolicy({ perVpn: 0, overflow: true });
});

test('tunnel(): 503, a hang-up, a refused or silent proxy mark the VPN down for bot connections; 502 and the dashboard IP check do not; a tunnel that opens clears it', async () => {
  reset();
  let mode = '503';
  const server = http.createServer();
  server.on('connect', (req, socket) => {
    if (mode === '503') socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    else if (mode === '502') socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    else if (mode === 'hangup') socket.destroy();
    else if (mode === 'silent') { /* never answers */ }
    else socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const v = { name: 'nl', host: '127.0.0.1', port: server.address().port };
  try {
    await assert.rejects(vpn.tunnel(v, 'mc.example', 25565, 5000, { mark: true }), e => /refused the connection \(HTTP 503\)/.test(e.message) && e.vpnDown === true);
    assert.ok(vpn.downUntil('nl') > Date.now(), '503 marks it down');
    mode = 'ok'; const s = await vpn.tunnel(v, 'mc.example', 25565, 5000, { mark: true }); s.destroy();
    assert.equal(vpn.downUntil('nl'), 0, 'a tunnel that opens clears it');
    mode = '502'; await assert.rejects(vpn.tunnel(v, 'mc.example', 25565, 5000, { mark: true }), /could not reach mc.example \(HTTP 502\)/);
    assert.equal(vpn.downUntil('nl'), 0, '502 (usually the server) does not mark it');
    mode = 'hangup'; await assert.rejects(vpn.tunnel(v, 'mc.example', 25565, 5000, { mark: true }), /hung up before reaching/);
    assert.ok(vpn.downUntil('nl') > 0, 'a hang-up marks it down');
    vpn.markUp('nl'); mode = 'silent';
    await assert.rejects(vpn.tunnel(v, 'mc.example', 25565, 300, { mark: true }), /did not answer within 0.3s/);
    assert.ok(vpn.downUntil('nl') > 0, 'no answer marks it down');
    vpn.markUp('nl'); mode = '503';
    await assert.rejects(vpn.tunnel(v, 'api.ipify.org', 443, 5000), /HTTP 503/);
    assert.equal(vpn.downUntil('nl'), 0, 'without { mark: true } (the dashboard IP check) nothing is marked');
    vpn.markDown('nl'); mode = 'ok';
    const s2 = await vpn.tunnel(v, 'api.ipify.org', 443, 5000); s2.destroy();
    assert.equal(vpn.downUntil('nl'), 0, 'but a dashboard check that gets through clears it');
  } finally { server.closeAllConnections?.(); server.close(); }
  const closed = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  await assert.rejects(vpn.tunnel({ name: 'us', host: '127.0.0.1', port: closed }, 'mc.example', 25565, 5000, { mark: true }), /connection refused/);
  assert.ok(vpn.downUntil('us') > 0, 'a refused proxy marks it down');
});

test('connector(): a bot connection that fails at the VPN marks it down, so the next bot skips it', async () => {
  reset();
  const server = http.createServer(); server.on('connect', (req, socket) => socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const { EventEmitter } = require('node:events');
    const client = new EventEmitter(); client.setSocket = () => {};
    const ended = new Promise(r => client.once('end', r));
    client.on('error', () => {});
    vpn.connector({ name: 'de', host: '127.0.0.1', port: server.address().port }, '127.0.0.1', 25566)(client);
    await ended;
    assert.ok(vpn.downUntil('de') > 0);
    vpn.use(1, 'nl'); vpn.use(2, 'us');
    assert.notEqual(vpn.pick(3, first).name, 'de', 'the next bot skips it although it has no bots');
  } finally { server.closeAllConnections?.(); server.close(); }
});
