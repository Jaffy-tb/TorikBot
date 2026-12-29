// Downloads through the VPN or proxy a bot uses, for a file its server points it to (a resource pack).
// Such an address belongs to the server, or to someone it picked: a download from this computer's own
// address would tell them which one that is. There is no way back to a direct connection here: when
// the VPN or proxy can't do it, the download fails.
//
// Plugins use bot.torikFetch (session.js sets it for every connection). It takes a web address and
// { signal }, and answers like fetch (ok, status, headers.get, arrayBuffer). null: this bot's
// connection must not carry downloads.
const http = require("http"), tls = require("tls");

const MAX_BYTES = 100 * 1024 * 1024, MAX_HOPS = 5;

// open(host, port) → a socket through the VPN or proxy, which also looks the name up.
const through = open => async function routeFetch(url, { signal } = {}) {
  let u = new URL(url);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!/^https?:$/.test(u.protocol)) throw new Error("not a web address");
    signal?.throwIfAborted();
    const res = await get(open, u, signal);
    if (![301, 302, 303, 307, 308].includes(res.status) || !res.headers.get("location")) return res;
    u = new URL(res.headers.get("location"), u);
  }
  throw new Error("too many redirects");
};

async function get(open, u, signal) {
  const secure = u.protocol === "https:", host = u.hostname.replace(/^\[|\]$/g, "");
  const raw = await open(host, Number(u.port) || (secure ? 443 : 80));
  return new Promise((resolve, reject) => {
    let socket = raw;
    const over = fn => v => { signal?.removeEventListener("abort", stop); socket.destroy(); raw.destroy(); fn(v); };
    const done = over(resolve), fail = over(reject), stop = () => fail(signal.reason);
    raw.on("error", fail);
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop);
    if (secure) socket = tls.connect({ socket: raw, host, servername: /^[\d.]+$|:/.test(host) ? "" : host }).on("error", fail);
    const req = http.get({ createConnection: () => socket, path: u.pathname + u.search, headers: { Host: u.host, Accept: "*/*", Connection: "close" } }, res => {
      const answer = body => ({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, headers: { get: k => res.headers[k.toLowerCase()] ?? null },
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) });
      if (res.statusCode !== 200) return done(answer(Buffer.alloc(0)));
      const parts = []; let size = 0;
      res.on("data", d => { size += d.length; if (size > MAX_BYTES) fail(new Error("the file is over 100 MB")); else parts.push(d); });
      res.on("end", () => res.complete ? done(answer(Buffer.concat(parts))) : fail(new Error("the download broke off")));
      res.on("error", fail);
    });
    req.on("socket", s => s.resume());   // open() may hand over a paused socket
    req.on("error", fail);
  });
}

module.exports = { through };
