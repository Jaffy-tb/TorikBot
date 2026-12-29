// A SOCKS5 client (RFC 1928, passwords RFC 1929): one TCP connection through a proxy.
// Errors never hold the user name or password.
const net = require("net");

const REPLIES = { 1: "failed", 2: "doesn't allow this connection", 3: "can't reach that network", 4: "can't reach the server", 5: "was refused by the server", 6: "gave up waiting for the server", 7: "can't make connections", 8: "can't look up names" };

function address(host) {
  const kind = net.isIP(host);
  if (kind === 4) return Buffer.from([1, ...host.split(".").map(Number)]);
  if (kind === 6) {
    const [head, tail = null] = host.split("::"), words = s => s ? s.split(":") : [];
    const a = words(head), b = tail === null ? [] : words(tail), all = tail === null ? a : [...a, ...Array(8 - a.length - b.length).fill("0"), ...b];
    return Buffer.from([4, ...all.flatMap(w => { const n = parseInt(w, 16); return [n >> 8, n & 255]; })]);
  }
  const name = Buffer.from(host, "ascii");
  if (!name.length || name.length > 255) throw new Error("That server address is too long.");
  return Buffer.concat([Buffer.from([3, name.length]), name]);   // the proxy looks the name up
}

// proxy: { name, host, port, username, password }. Resolves to the open socket. err.proxyDown:
// the proxy itself is the problem, not the way from it to the server.
function open(proxy, host, port, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    socket.setNoDelay(true);
    let step = "hello", got = Buffer.alloc(0), over = false;
    const timer = setTimeout(() => fail(`did not answer within ${timeoutMs / 1000}s`), timeoutMs);
    function done() { over = true; clearTimeout(timer); for (const e of ["connect", "data", "error", "close"]) socket.removeAllListeners(e); }
    function fail(why, proxyDown = true) {
      if (over) return; done();
      socket.on("error", () => {}); socket.destroy();
      reject(Object.assign(new Error(`Proxy ${proxy.name} ${why}`), { proxyDown }));
    }
    const ask = () => { step = "connect"; try { socket.write(Buffer.concat([Buffer.from([5, 1, 0]), address(host), Buffer.from([port >> 8, port & 255])])); } catch (e) { fail(e.message, false); } };
    const take = n => { if (got.length < n) return null; const b = got.subarray(0, n); got = got.subarray(n); return b; };
    function read() {
      if (step === "hello") {
        const b = take(2); if (!b) return;
        if (b[0] !== 5) return fail("is not a SOCKS5 proxy");
        if (b[1] === 0) return ask(), read();
        if (b[1] !== 2) return fail(proxy.username ? "doesn't take a user name and password" : "needs a user name and password");
        if (!proxy.username) return fail("needs a user name and password");
        const u = Buffer.from(proxy.username), p = Buffer.from(proxy.password || "");
        step = "password"; socket.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
      } else if (step === "password") {
        const b = take(2); if (!b) return;
        if (b[1] !== 0) return fail("refused the user name or password");
        ask(); read();
      } else {
        if (got.length < 5) return;
        if (got[0] !== 5) return fail("gave an answer that isn't SOCKS5");
        if (got[1] !== 0) return fail(REPLIES[got[1]] || "failed", [1, 2, 7].includes(got[1]));
        const size = got[3] === 1 ? 10 : got[3] === 4 ? 22 : got[3] === 3 ? 7 + got[4] : 0;
        if (!size) return fail("gave an answer that isn't SOCKS5");
        if (!take(size)) return;
        done(); socket.pause();
        if (got.length) socket.unshift(got);
        resolve(socket);
      }
    }
    socket.once("connect", () => socket.write(Buffer.from(proxy.username ? [5, 2, 0, 2] : [5, 1, 0])));
    socket.on("data", d => { got = Buffer.concat([got, d]); if (got.length > 4096 && step !== "connect") return fail("is not a SOCKS5 proxy"); read(); });
    socket.on("error", e => fail(e.code === "ECONNREFUSED" ? "is off (connection refused)" : e.code === "ENOTFOUND" || e.code === "EAI_AGAIN" ? "has an address that doesn't exist" : `can't be reached (${e.code || "connection error"})`));
    socket.on("close", () => fail("hung up before it answered"));
  });
}

module.exports = { open };
