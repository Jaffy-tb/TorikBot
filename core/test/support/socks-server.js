// A small SOCKS5 server and a Minecraft server that only answers status requests, for the proxy tests.
const net = require("node:net");
const listen = s => new Promise(r => s.listen(0, "127.0.0.1", () => r(s.address().port)));

// seen: the addresses asked for; ports: where its own connections to them come from. options: user, password (asks for them), reply (answers a connect with this error code), garbage, silent.
async function socksServer(options = {}) {
  const seen = [], ports = new Set(), open = new Set();
  const server = net.createServer(c => {
    open.add(c); c.on("close", () => open.delete(c)); c.on("error", () => {});
    if (options.silent) return;
    if (options.garbage) return void c.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    let step = 0, got = Buffer.alloc(0);
    c.on("data", function read(d) {
      got = Buffer.concat([got, d]);
      if (step === 0) { if (got.length < 2 + got[1]) return; const ways = [...got.subarray(2, 2 + got[1])]; got = got.subarray(2 + got[1]);
        if (options.user) { if (!ways.includes(2)) return void c.end(Buffer.from([5, 255])); step = 1; c.write(Buffer.from([5, 2])); } else { step = 2; c.write(Buffer.from([5, 0])); } if (!got.length) return; }
      if (step === 1) { const u = got[1]; if (got.length < 3 + u || got.length < 3 + u + got[2 + u]) return; const user = String(got.subarray(2, 2 + u)), pass = String(got.subarray(3 + u, 3 + u + got[2 + u])); got = got.subarray(3 + u + got[2 + u]);
        if (user !== options.user || pass !== options.password) return void c.end(Buffer.from([1, 1])); step = 2; c.write(Buffer.from([1, 0])); if (!got.length) return; }
      if (step === 2) {
        if (got.length < 5) return;
        const [host, at] = got[3] === 1 ? [[...got.subarray(4, 8)].join("."), 8] : got[3] === 3 ? [String(got.subarray(5, 5 + got[4])), 5 + got[4]] : ["v6", 20], port = got.readUInt16BE(at);
        const rest = got.subarray(at + 2); seen.push(`${host}:${port}`); step = 3;
        if (options.reply) return void c.end(Buffer.from([5, options.reply, 0, 1, 0, 0, 0, 0, 0, 0]));
        c.removeListener("data", read);
        const up = net.connect(port, options.to || "127.0.0.1", () => { ports.add(up.localPort); c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); if (rest.length) up.write(rest); c.pipe(up); up.pipe(c); });
        open.add(up); up.on("error", () => c.destroy()); up.on("close", () => { open.delete(up); c.destroy(); }); c.on("close", () => up.destroy());
      }
    });
  });
  const port = await listen(server);
  return { port, seen, ports, options, close: () => { for (const s of open) s.destroy(); server.close(); } };
}

const varint = n => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return Buffer.from(o); };
const frame = (id, body) => Buffer.concat([varint(1 + body.length), Buffer.from([id]), body]);
async function statusServer({ answer } = {}) {
  const from = [], open = new Set(), text = Buffer.from(answer ?? JSON.stringify({ version: { name: "test", protocol: 767 }, players: { max: 1, online: 0 }, description: "hi" }));
  const server = net.createServer(c => {
    open.add(c); c.on("close", () => open.delete(c)); c.on("error", () => {}); from.push(c.remotePort);
    let first = true;
    c.on("data", d => { if (first) { first = false; c.write(frame(0, Buffer.concat([varint(text.length), text]))); } else c.write(frame(1, d.subarray(-8))); });
  });
  const port = await listen(server);
  return { port, from, close: () => { for (const s of open) s.destroy(); server.close(); } };
}
module.exports = { socksServer, statusServer };
