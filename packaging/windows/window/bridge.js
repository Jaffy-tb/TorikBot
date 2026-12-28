// The window's only way to TorikBot: requests for its made-up addresses go to TorikBot's pipe.
// Nothing listens on the network, and nothing else is loaded into the window.
const http = require("node:http"), { Readable } = require("node:stream");
const SKIP = /^(host|origin|referer|cookie|connection|content-length|transfer-encoding|keep-alive|upgrade|sec-.*|proxy-.*)$/i;

function createBridge({ session }) {
  const pipes = new Map();   // host name in the window -> pipe
  const local = new Map();   // paths the window program answers itself, under /window/
  const cookies = new Map(); // host -> Map(name -> value); the window's store keeps them for the next start
  const jar = async host => {
    if (!cookies.has(host)) cookies.set(host, new Map((await session.cookies.get({ url: `https://${host}/` })).map(c => [c.name, c.value])));
    return cookies.get(host);
  };
  async function keep(host, lines) {
    const own = await jar(host);
    for (const line of lines) {
      const [pair, ...rest] = line.split(";"), cut = pair.indexOf("="), name = pair.slice(0, cut).trim(), value = pair.slice(cut + 1).trim();
      const age = Number(/^\s*max-age=(-?\d+)/i.exec(rest.find(x => /^\s*max-age=/i.test(x)) || "")?.[1] ?? NaN), url = `https://${host}/`;
      if (age <= 0 || !value) { own.delete(name); await session.cookies.remove(url, name).catch(() => {}); continue; }
      own.set(name, value);
      await session.cookies.set({ url, name, value, httpOnly: true, secure: true, sameSite: "strict", ...(age ? { expirationDate: Date.now() / 1000 + age } : {}) }).catch(() => {});
    }
  }
  // Chromium doesn't follow a redirect given by a handler: a page gets a tiny one that moves on, anything else its target.
  function moved(request, to, hops) {
    if ((request.headers.get("accept") || "").includes("text/html")) return new Response(`<!doctype html><meta http-equiv="refresh" content="0;url=${to.href.replace(/&/g, "&amp;").replace(/"/g, "%22")}">`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    return hops < 5 ? answer(new Request(to.href, { headers: request.headers }), hops + 1) : new Response("Too many redirects", { status: 508 });
  }
  async function answer(request, hops = 0) {
    const url = new URL(request.url), pipe = pipes.get(url.host);
    if (!pipe) return new Response("Not part of TorikBot", { status: 404 });
    if (local.has(url.pathname)) return local.get(url.pathname)(request);
    const headers = { Host: "localhost", Origin: "http://localhost" };
    for (const [k, v] of request.headers) if (!SKIP.test(k)) headers[k] = v;
    const own = await jar(url.host);
    if (own.size) headers.Cookie = [...own].map(([k, v]) => `${k}=${v}`).join("; ");
    return new Promise(resolve => {
      const down = () => resolve(new Response(JSON.stringify({ error: "TorikBot is starting" }), { status: 503, headers: { "content-type": "application/json" } }));
      const req = http.request({ socketPath: pipe, agent: false, method: request.method, path: url.pathname + url.search, headers }, async res => {
        const out = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) if (!/^(set-cookie|connection|keep-alive|transfer-encoding)$/i.test(res.rawHeaders[i])) out.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        if (res.headers["set-cookie"]) await keep(url.host, res.headers["set-cookie"]);
        const to = res.statusCode >= 301 && res.statusCode <= 308 && res.statusCode !== 304 && res.headers.location ? new URL(res.headers.location, url) : null;
        if (to && to.host === url.host) { res.resume(); return resolve(moved(request, to, hops)); }
        const empty = request.method === "HEAD" || [204, 205, 304].includes(res.statusCode);
        if (empty) res.resume();
        res.on("error", () => {});
        resolve(new Response(empty ? null : Readable.toWeb(res), { status: res.statusCode, headers: out }));
      });
      req.on("error", down);
      request.signal?.addEventListener("abort", () => req.destroy());
      if (request.body) Readable.fromWeb(request.body).on("error", () => req.destroy()).pipe(req); else req.end();
    });
  }
  session.protocol.handle("https", request => answer(request));
  // Anything else a page might ask for (other sites, web sockets) is refused before it leaves. A page only
  // gets answers from its own address.
  session.webRequest.onBeforeRequest((d, done) => {
    let ok = /^(file|blob|data|devtools):/.test(d.url);
    if (!ok) try { const u = new URL(d.url); ok = u.protocol === "https:" && pipes.has(u.host) && (d.resourceType === "mainFrame" ? d.method === "GET" : d.frame && new URL(d.frame.url).host === u.host); } catch {}
    done({ cancel: !ok });
  });
  return { open: (host, pipe) => pipes.set(host, pipe), close: host => { pipes.delete(host); cookies.delete(host); }, has: host => pipes.has(host), answer: (path, fn) => local.set(path, fn) };
}
module.exports = { createBridge };
