// Plugins from TorikBot's website: a signed list (plugins.json, made by packaging/store/build.js) and one zip
// per plugin. A list counts only when it is signed with the key that also signs updates, and a zip only when it
// has the size and SHA-256 of that list, so a website that was broken into can't make TorikBot run anything.
// Only plain requests go out, with nothing about this computer, its bots or its plugins in them.
// Off unless settings.pluginStore has an address: the Windows and Linux programs set it (edition.json), Docker users can (env.example).
const http = require("node:http"), https = require("node:https"), tls = require("node:tls"), crypto = require("node:crypto");

const KIND = "torikbot-plugins", SAVED = "plugin_store", FRESH_MS = 10 * 60 * 1000, MAX_LIST = 1024 * 1024, MAX_ZIP = 60 * 1024 * 1024;
const NO_NET = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "EPIPE"]);
const NAME = /^[a-z0-9][a-z0-9_-]{0,40}$/, VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(-[a-z]+\.\d{1,6})?$/;
const sha256 = b => crypto.createHash("sha256").update(b).digest("hex");
// Is this version (1.0.0-rc.117) at least that one? The same numbers without an ending are newer than with one.
function atLeast(have, want) {
  const cut = v => { const m = /^(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?/.exec(v || ""); return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]] : null; }, a = cut(have), b = cut(want);
  if (!a || !b) return false;
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}
// The checked list, or an error that says why not.
function check(signed, keys) {
  const bytes = Buffer.from(String(signed?.catalog || ""), "base64"), signature = Buffer.from(String(signed?.signature || ""), "base64");
  const good = signature.length === 64 && keys.some(k => { try { return crypto.verify(null, bytes, crypto.createPublicKey({ key: Buffer.from(k, "base64"), format: "der", type: "spki" }), signature); } catch { return false; } });
  if (!good) throw Error("The plugin list's signature is wrong");
  const c = JSON.parse(bytes.toString("utf8"));
  if (c.kind !== KIND) throw Error("That is not a list of plugins");
  const links = l => Array.isArray(l) && l.every(x => NAME.test(x?.name || "") && typeof x.title === "string" && typeof x.why === "string");
  const fine = p => NAME.test(p?.name || "") && VERSION.test(p.version || "") && p.file === `${p.name}-${p.version}.zip` && Number.isSafeInteger(p.size) && p.size > 0 && p.size <= MAX_ZIP
    && /^[0-9a-f]{64}$/.test(p.sha256 || "") && typeof p.title === "string" && links(p.needs) && links(p.recommends);
  if (!Number.isSafeInteger(c.serial) || !Array.isArray(c.plugins) || !c.plugins.every(fine)) throw Error("The plugin list is damaged");
  return c;
}

// Some antivirus programs check secure connections with their own certificate, which only Windows knows.
let ca; const trusted = () => { if (ca === undefined) { try { ca = [...new Set([...tls.getCACertificates("default"), ...tls.getCACertificates("system")])]; } catch { ca = null; } } return ca ? { ca } : {}; };
const local = u => u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname);   // for tests
function get(address, max, hops = 3) {
  const url = new URL(address);
  if (url.protocol !== "https:" && !local(url)) return Promise.reject(Error("The plugin address must start with https://"));
  return new Promise((resolve, reject) => {
    const slow = setTimeout(() => req.destroy(Error("The website didn't answer in time")), 120000);
    const done = fn => v => { clearTimeout(slow); fn(v); };
    const req = (local(url) ? http : https).get(url, { headers: { "User-Agent": "TorikBot" }, timeout: 30000, ...(local(url) ? {} : trusted()) }, res => {
      const no = message => { res.resume(); done(reject)(Error(message)); };
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        const to = new URL(res.headers.location || "", url);
        if (!hops || to.origin !== url.origin) return no("The website sent the download somewhere else");
        res.resume(); return done(resolve)(get(to, max, hops - 1));
      }
      if (res.statusCode === 429) { const m = Math.ceil(Math.min(86400, Math.max(60, Number(res.headers["retry-after"]) || 3600)) / 60); return no(`The website allows only so many downloads an hour. Try again in ${m === 1 ? "a minute" : `${m} minutes`}`); }
      if (res.statusCode === 404) return no("The website has no such file");
      if (res.statusCode !== 200) return no(`The website answered ${res.statusCode}`);
      const parts = []; let size = 0;
      res.on("data", d => { size += d.length; if (size > max) { req.destroy(); return done(reject)(Error("The download is larger than it should be")); } parts.push(d); });
      res.on("end", () => done(resolve)(Buffer.concat(parts))).on("error", done(reject));
    });
    req.on("timeout", () => req.destroy(Error("The website didn't answer"))).on("error", done(reject));
  });
}

function create({ url = "", keys = [], db, now = Date.now, fetch = get }) {
  const on = !!url && keys.length > 0, base = url.replace(/\/+$/, "");
  let list = null, checkedAt = 0, error = "", asking = null;
  if (on) try { list = check(JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(SAVED)?.value || "null"), keys); } catch {}
  // Asks the website, at most every ten minutes. Without an answer the last list stays.
  function refresh({ force = false } = {}) {
    if (!on || (!force && now() - checkedAt < FRESH_MS)) return Promise.resolve(list);
    return asking ||= (async () => {
      try {
        const signed = JSON.parse((await fetch(`${base}/plugins.json`, MAX_LIST)).toString("utf8")), c = check(signed, keys);
        // An older list, signed or not, could bring back a version with a known fault.
        if (list && c.serial < list.serial) throw Error("The website's plugin list is older than the one from before");
        list = c; error = "";
        db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(SAVED, JSON.stringify({ catalog: signed.catalog, signature: signed.signature }));
      } catch (e) { error = e instanceof SyntaxError ? "The website's plugin list can't be read" : NO_NET.has(e.code) ? "there is no connection to it" : e.message; }
      checkedAt = now(); return list;
    })().finally(() => { asking = null; });
  }
  async function download(p) {
    const zip = await fetch(`${base}/${p.file}`, p.size);
    if (zip.length !== p.size || sha256(zip) !== p.sha256) throw Error(`The download of ${p.title} doesn't match its checksum, so it was not used`);
    return zip;
  }
  const official = zip => { const h = sha256(zip); return !!list?.plugins.some(p => p.sha256 === h); };
  return { on, refresh, download, official, get list() { return list; }, status: () => ({ on, checkedAt: checkedAt || null, error }) };
}
module.exports = { KIND, check, create, atLeast };
