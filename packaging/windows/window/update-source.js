// Where updates come from: TorikBot's website. Only plain requests go out, with nothing about this
// computer, its bots or its version in them. updates.js checks everything that comes back.
const https = require("node:https"), tls = require("node:tls");
const SITE = "https://www.toriknet.workers.dev", LATEST = `/api/v1/updates/torikbot${process.platform === "linux" ? "-linux" : process.platform === "darwin" ? require("./mac").SUFFIX : ""}`;

// Some antivirus programs check secure connections with their own certificate, which only Windows knows.
let ca; const trusted = () => { if (ca === undefined) { try { ca = [...new Set([...tls.getCACertificates("default"), ...tls.getCACertificates("system")])]; } catch { ca = null; } } return ca ? { ca } : {}; };
function get(url, hops = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "TorikBot" }, timeout: 30000, ...trusted() }, res => {
      if (![301, 302, 303, 307, 308].includes(res.statusCode)) return resolve(res);
      res.resume();
      const to = new URL(res.headers.location || "", url);
      if (!hops || to.origin !== SITE) return reject(Error("The website sent the download somewhere else"));
      resolve(get(to, hops - 1));
    });
    req.on("timeout", () => req.destroy(Error("The website didn't answer"))).on("error", reject);
  });
}
// { update, signature, download } or { update, signature, page } (people download it on that page themselves), or null when the website offers none.
async function describe() {
  const res = await get(new URL(LATEST, SITE));
  if (res.statusCode === 404 || res.statusCode === 204) { res.resume(); return null; }
  if (res.statusCode !== 200) { res.resume(); throw Error(`The website answered ${res.statusCode}`); }
  let text = "";
  for await (const part of res) { text += part; if (text.length > 65536) { res.destroy(); throw Error("The website's answer is too long"); } }
  return JSON.parse(text);
}
// The installer as a stream. described: what describe() returned.
async function download(described) {
  const url = new URL(described.download, SITE);
  if (url.origin !== SITE) throw Error("The download isn't on TorikBot's website");
  const res = await get(url);
  if (res.statusCode === 429) {
    res.resume();
    const seconds = Math.min(86400, Math.max(60, Number(res.headers["retry-after"]) || 3600)), minutes = Math.ceil(seconds / 60);
    throw Object.assign(Error(`The website allows only a few downloads an hour. Try again in ${minutes === 1 ? "a minute" : `${minutes} minutes`}`), { retryAfterMs: seconds * 1000 });
  }
  if (res.statusCode !== 200) { res.resume(); throw Error(`The website answered ${res.statusCode}`); }
  return res;
}
// The page to open instead, when the website wants people to sign in for downloads.
function page(described) {
  if (described.download || !described.page) return null;
  const url = new URL(described.page, SITE);
  return url.origin === SITE ? url.href : null;
}
module.exports = { describe, download, page };
