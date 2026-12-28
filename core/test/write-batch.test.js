const { test } = require('node:test'); const assert = require('node:assert/strict');
const net = require('net');
const wb = require('../src/bot/write-batch');

function pair() {
  return new Promise(resolve => {
    const srv = net.createServer(s => { const got = []; s.on('data', d => got.push(...d)); resolve({ sock, got: () => Buffer.from(got).toString(), srv }); }).listen(0, '127.0.0.1');
    const sock = net.connect(srv.address ? 0 : 0);
    srv.on('listening', () => sock.connect(srv.address().port, '127.0.0.1'));
  });
}
const tick = () => new Promise(r => setImmediate(r));

test('packets written in one moment leave in one socket write, in order; later moments still go out (rc.94)', async () => {
  const srv = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => r(s)); });
  const got = []; srv.on('connection', s => s.on('data', d => got.push(d.toString())));
  const sock = await new Promise(r => { const s = net.connect(srv.address().port, '127.0.0.1', () => r(s)); });
  const client = { socket: sock, write(name) { this.socket.write(Buffer.from(name)); } };
  const bot = { _client: client };
  let writes = 0, writevs = 0;
  const w = sock._write, wv = sock._writev;
  sock._write = function (...a) { writes++; return w.apply(this, a); };
  sock._writev = function (...a) { writevs++; return wv.apply(this, a); };
  assert.equal(wb.install(bot), true); assert.equal(wb.install(bot), false, 'once per connection');
  client.write('pos;'); client.write('look;'); client.write('tick_end;');
  assert.equal(sock.writableCorked, 1, 'held until the moment ends');
  await tick();
  assert.equal(sock.writableCorked, 0);
  assert.equal(writes + writevs, 1, `one write for three packets (write ${writes}, writev ${writevs})`);
  client.write('later;');
  await tick(); await new Promise(r => setTimeout(r, 50));
  assert.equal(got.join(''), 'pos;look;tick_end;later;');
  sock.destroy(); srv.close();
});

test('a closed socket or the TORIKBOT_WRITE_BATCH=off switch: no batching, no errors (rc.94)', async () => {
  const sent = [];
  const fakeSock = { destroyed: true, writable: false, cork() { throw new Error('should not cork'); }, uncork() {}, write(b) { sent.push(b); } };
  const client = { socket: fakeSock, write(name) { this.socket.write(name); } };
  assert.equal(wb.install({ _client: client }), true);
  client.write('x'); await tick();
  assert.deepEqual(sent, ['x']);
  const c2 = { socket: null, write() {} };
  assert.equal(wb.install({ _client: c2 }, { env: { TORIKBOT_WRITE_BATCH: 'off' } }), false);
  assert.equal(c2.torikBatched, undefined);
});
