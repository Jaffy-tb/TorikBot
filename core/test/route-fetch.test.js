// A download the server offers goes through the bot's VPN: never from this computer, and never around it.
const { test, after } = require('node:test'); const assert = require('node:assert/strict');
const http = require('node:http'), net = require('node:net'), dns = require('node:dns');
const { through } = require('../src/bot/route-fetch'), vpn = require('../src/bot/vpn');

const open = new Set(), servers = []; after(() => { for (const s of open) s.destroy(); servers.forEach(s => s.close()); });
const listen = async s => { servers.push(s); s.on('connection', c => { open.add(c); c.on('error', () => {}); }); await new Promise(r => s.listen(0, '127.0.0.1', r)); return s.address().port; };
const PACK = Buffer.alloc(3_000_000, 7);
// A stand-in for a VPN container: names ending in .example only exist behind it.
async function setup() {
  const asked = [], from = [], ways = new Set();
  const web = http.createServer((req, res) => {
    from.push(ways.has(req.socket.remotePort)); asked.push(`${req.headers.host}${req.url}`);
    if (req.url === '/moved') return void res.writeHead(302, { location: `http://second.example:${port}/pack.zip` }).end();
    if (req.url === '/loop') return void res.writeHead(302, { location: '/loop' }).end();
    if (req.url === '/gone') return void res.writeHead(404).end('no');
    if (req.url === '/cut') { res.writeHead(200, { 'content-length': 100 }); res.write('abc'); return void setTimeout(() => res.destroy(), 20); }
    if (req.url === '/slow') return;
    res.writeHead(200, { 'content-length': PACK.length }).end(PACK);
  });
  const port = await listen(web), names = [];
  const proxy = http.createServer().on('connect', (req, c) => {
    const [h, p] = req.url.split(':'); names.push(h);
    if (h === 'down.example') return void c.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    const up = net.connect(+p, '127.0.0.1', () => { ways.add(up.localPort); c.write('HTTP/1.1 200 OK\r\n\r\n'); up.pipe(c); c.pipe(up); });
    open.add(up); up.on('error', () => c.destroy()); c.on('close', () => up.destroy());
  });
  const route = { name: 'test', host: '127.0.0.1', port: await listen(proxy) };
  return { port, asked, from, names, fetch: through((h, p) => vpn.tunnel(route, h, p)) };
}

test('fetches a file through the VPN, moves included; the VPN looks the names up', async t => {
  const s = await setup();
  t.mock.method(dns, 'lookup', host => { throw new Error(`looked up ${host} here`); });
  const res = await s.fetch(`http://packs.example:${s.port}/moved`);
  assert.equal(res.ok, true); assert.equal(res.headers.get('Content-Length'), String(PACK.length));
  assert.ok(PACK.equals(Buffer.from(await res.arrayBuffer())));
  assert.deepEqual(s.names, ['packs.example', 'second.example']);
  assert.deepEqual(s.asked, [`packs.example:${s.port}/moved`, `second.example:${s.port}/pack.zip`]);
  assert.ok(s.from.every(Boolean), 'every request came out of the VPN');
});
test('a VPN that is down, a broken download, a loop or a wait that is over ends it; nothing is asked directly', async () => {
  const s = await setup(), at = p => `http://packs.example:${s.port}${p}`;
  await assert.rejects(s.fetch(`http://down.example:${s.port}/pack.zip`), /refused the connection/);
  assert.equal(vpn.downUntil('test'), 0, 'a download never marks the VPN down for the bots');
  assert.deepEqual(s.asked, []);
  await assert.rejects(s.fetch(at('/cut')));
  await assert.rejects(s.fetch(at('/loop')), /too many redirects/);
  await assert.rejects(s.fetch(at('/slow'), { signal: AbortSignal.timeout(100) }), { name: 'TimeoutError' });
  await assert.rejects(s.fetch('ftp://packs.example/x'), /not a web address/);
  const gone = await s.fetch(at('/gone')); assert.equal(gone.ok, false); assert.equal(gone.status, 404);
  assert.ok(s.from.every(Boolean));
});
test('https is checked against the name in the address, inside the VPN', async t => {
  const { execFileSync } = require('node:child_process'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), https = require('node:https'), tls = require('node:tls');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=packs.example', '-addext', 'subjectAltName=DNS:packs.example', '-keyout', path.join(dir, 'k'), '-out', path.join(dir, 'c')], { stdio: 'ignore' }); } catch { return t.skip('no openssl here'); }
  const cert = fs.readFileSync(path.join(dir, 'c')), port = await listen(https.createServer({ key: fs.readFileSync(path.join(dir, 'k')), cert }, (req, res) => res.end('zip')));
  const s = await setup();
  await assert.rejects(s.fetch(`https://packs.example:${port}/p`), /self-signed/);
  const real = tls.connect; t.mock.method(tls, 'connect', o => real({ ...o, ca: cert }));
  assert.equal(Buffer.from(await (await s.fetch(`https://packs.example:${port}/p`)).arrayBuffer()).toString(), 'zip');
  await assert.rejects(s.fetch(`https://other.example:${port}/p`), /does not match/);
});
