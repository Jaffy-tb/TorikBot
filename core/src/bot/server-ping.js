// Asks a Minecraft server for its status over an open connection, as the server list in the game
// does. Resolves to the round trip in ms. Used to check a proxy: only an answer from a Minecraft
// server counts. Written by hand because the answer comes through machines nobody vouches for.
const MAX = 1024 * 1024;

const varint = n => { const out = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return Buffer.from(out); };
function readVarint(b, at) { let n = 0; for (let i = 0; i < 5; i++) { if (at + i >= b.length) return null; const c = b[at + i]; n |= (c & 127) << (7 * i); if (!(c & 128)) return { n: n >>> 0, at: at + i + 1 }; } throw new Error("bad number"); }
const packet = (id, ...parts) => { const body = Buffer.concat([varint(id), ...parts]); return Buffer.concat([varint(body.length), body]); };

function ping(socket, host, port, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let got = Buffer.alloc(0), asked = 0, over = false;
    const began = Date.now();
    const end = (err, ms) => { if (over) return; over = true; clearTimeout(timer); socket.removeAllListeners("data"); socket.removeAllListeners("close"); socket.on("error", () => {}); socket.destroy(); err ? reject(new Error(err)) : resolve(ms); };
    const timer = setTimeout(() => end(asked ? "The server stopped answering" : "The server did not answer"), timeoutMs);
    socket.on("error", () => end("The connection broke")); socket.on("close", () => asked ? end(null, Math.max(1, asked - began)) : end("The connection was closed without an answer"));
    socket.on("data", d => {
      got = Buffer.concat([got, d]);
      if (got.length > MAX) return end("The answer isn't a Minecraft server's");
      try {
        const size = readVarint(got, 0); if (!size) return;
        if (size.n > MAX) return end("The answer isn't a Minecraft server's");
        if (got.length < size.at + size.n) return;
        const body = got.subarray(size.at, size.at + size.n); got = got.subarray(size.at + size.n);
        const id = readVarint(body, 0);
        if (asked) return end(id?.n === 1 ? null : "The answer isn't a Minecraft server's", Math.max(1, Date.now() - asked));
        const text = readVarint(body, id.at), status = JSON.parse(body.subarray(text.at, text.at + text.n).toString("utf8"));
        if (id.n !== 0 || typeof status?.version?.protocol !== "number") throw new Error();
        asked = Date.now(); socket.write(packet(1, Buffer.alloc(8)));
      } catch { end("The answer isn't a Minecraft server's"); }
    });
    const name = Buffer.from(host);
    socket.write(Buffer.concat([packet(0, varint(767), varint(name.length), name, Buffer.from([port >> 8, port & 255]), varint(1)), packet(0)]));
    socket.resume();
  });
}
module.exports = { ping };
