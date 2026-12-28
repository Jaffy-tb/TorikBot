const { test } = require('node:test'); const assert = require('node:assert/strict');
const http = require('http'), net = require('net');
const { EventEmitter } = require('events');
const vpn = require('../src/bot/vpn');

// A local stand-in for a Gluetun proxy (HTTP CONNECT) in front of an echo server.
function servers() {
  const open = new Set();
  const keep = s => { open.add(s); s.on('close', () => open.delete(s)); s.on('error', () => {}); return s; };
  return new Promise(resolve => {
    const echo = net.createServer(s => { keep(s); s.on('data', d => s.write(d)); }).listen(0, '127.0.0.1', () => {
      const proxy = http.createServer().on('connect', (req, cs) => {
        keep(cs);
        const [h, p] = req.url.split(':');
        const up = keep(net.connect(+p, h, () => { cs.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.pipe(cs); cs.pipe(up); }));
      }).listen(0, '127.0.0.1', () => resolve({
        route: { name: 'test-vpn', host: '127.0.0.1', port: proxy.address().port }, echoPort: echo.address().port,
        close: () => { for (const s of open) s.destroy(); echo.close(); proxy.close(); }
      }));
    });
  });
}

test('a VPN tunnel keeps no idle timeout and still carries data (rc.93)', async () => {
  const s = await servers();
  const socket = await vpn.tunnel(s.route, '127.0.0.1', s.echoPort);
  assert.ok(!socket.timeout, `socket.timeout = ${socket.timeout} (Node's default agent sets 5000)`);
  const back = await new Promise(r => { socket.once('data', d => r(String(d))); socket.write('ping'); });
  assert.equal(back, 'ping');
  socket.destroy(); s.close();
});

test('a client that ends closes its VPN socket, so no old connection lingers (rc.93)', async () => {
  const s = await servers();
  const client = new EventEmitter();
  client.setSocket = sock => { client.socket = sock; };
  const connected = new Promise(r => client.once('connect', r));
  vpn.connector(s.route, '127.0.0.1', s.echoPort)(client);
  await connected;
  assert.equal(client.socket.destroyed, false);
  client.emit('end', 'socketClosed');   // what minecraft-protocol emits on a socket 'timeout', leaving the socket open
  assert.equal(client.socket.destroyed, true);
  s.close();
});
