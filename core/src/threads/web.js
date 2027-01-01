// Dashboard requests about bots that run in a thread (hub.js). They are answered there, over a pipe
// that only this account and only this program can use, and sent on from here as if the main program had
// answered. Pages that list every bot (Combat, Gathering, Base building ...) are put together: the
// main program's answer, with the group's bots and builds as their thread sees them.
const http = require("http");
const { HEADER } = require("../storages");
const HERE = new Set(["login", "start", "stop", "storage", "storage-helper"]);   // about the account and the order of joining: always the main program
const BOTH = /^\/inventory-drop\/dump-all(\/cancel)?$/;                           // for every bot there is
const VIEW_MS = 4000;
const addon = require("./addon-point")(), NOTE = "x-torik-note";
const FLYING = /^\/settings\/(flight|elytra)$/;
const note = req => { const n = addon.mark?.(req); return n == null ? {} : { [NOTE]: Buffer.from(JSON.stringify(n)).toString("base64") }; };

function create({ hub, storages, log }) {
  // Which thread a request belongs to, or null for the main program.
  function target(req) {
    const p = req.path.replace(/\/+$/, ""), num = (re, k = 1) => { const m = re.exec(p); return m ? Number(m[k]) : null; };
    const asked = req.get(HEADER); if (asked && asked !== "main") { const t = hub.ofStorage(asked); if (t) return t; }
    let id = num(/^\/storages\/(\d+)$/); if (id != null) return hub.ofStorage(id);
    const m = /^\/bots\/(\d+)\/([\w-]+)/.exec(p);
    if (m) return HERE.has(m[2]) || (m[2] === "storage-of" && storages.idOf(Number(m[1])) == null) ? null : hub.ofBot(m[1]);
    if ((id = num(/^\/building\/builds\/(\d+)(\/|$)/)) != null) return hub.ofStorage(storages.forBuild(id));
    const plugin = /^\/([\w-]+)/.exec(p)?.[1], known = t => t && (!t.plugins || t.plugins.has(plugin)) ? t : null;
    if ((id = num(/^\/[\w-]+\/(?:bots\/)?(\d+)(\/|$)/)) != null) return known(hub.ofBot(id));
    if (p === "/settings/flight/test") return hub.ofBot(req.body?.id);
    if (req.method !== "GET" && req.body && !Array.isArray(req.body) && Number.isInteger(Number(req.body.bot)) && req.body.bot != null) return known(hub.ofBot(req.body.bot));
    return null;
  }
  function call(t, { method, url, headers = {}, body = null, from = null, timeout = 0 }) {
    return new Promise((ok, no) => {
      const req = http.request({ socketPath: t.pipe, method, path: url, headers: { ...headers, "x-torik-thread": t.token }, agent: false }, ok);
      req.on("error", no); if (timeout) req.setTimeout(timeout, () => req.destroy(new Error("no answer in time")));
      if (from) from.pipe(req); else req.end(body ?? undefined);
    });
  }
  const text = async res => { const parts = []; for await (const c of res) parts.push(c); return Buffer.concat(parts); };
  const isJson = v => /^application\/json\b/i.test(String(v || ""));
  async function pass(t, req, res) {
    const headers = note(req); for (const h of ["content-type", "accept", HEADER]) if (req.headers[h]) headers[h] = req.headers[h];
    const parsed = isJson(req.headers["content-type"]) && req.body !== undefined, body = parsed ? JSON.stringify(req.body) : null, hasBody = !/^(GET|HEAD)$/.test(req.method);
    if (parsed) headers["content-length"] = Buffer.byteLength(body); else if (hasBody && req.headers["content-length"]) headers["content-length"] = req.headers["content-length"];
    try {
      const answer = await call(t, { method: req.method, url: req.originalUrl, headers, body, from: !parsed && hasBody ? req : null });
      res.status(answer.statusCode);
      // Through res.json, so whatever looks after answers here does so for these too.
      if (isJson(answer.headers["content-type"])) { const b = await text(answer); const d = b.length ? JSON.parse(b.toString("utf8")) : null; return res.json(addon.answer ? addon.answer(req, d) : d); }
      for (const h of ["content-type", "cache-control", "content-disposition", "etag", "last-modified"]) if (answer.headers[h]) res.set(h, answer.headers[h]);
      answer.pipe(res);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      res.status(503).json({ error: t.worker && t.ready ? `The bots of ${t.name} didn't answer (${e.message}). Try again.` : `The bots of ${t.name} are still starting. Try again in a moment.` });
    }
  }
  // The group's own bots and builds in a list of all of them.
  function put(list, theirs, mine) { const by = new Map((Array.isArray(theirs) ? theirs : []).filter(x => x && mine(x.id)).map(x => [x.id, x])); return list.map(x => by.get(x?.id) || x); }
  function together(data, parts) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return data;
    const out = { ...data };
    for (const { t, d } of parts) { if (!d) continue; for (const [k, v] of Object.entries(out)) if (Array.isArray(v) && Array.isArray(d[k])) { if (k === "builds") out[k] = put(v, d[k], id => t.storages.has(storages.forBuild(id))); else if (k === "bots") out[k] = put(v, d[k], id => t.bots.has(id)); } }
    return out;
  }
  const running = () => hub.threads.filter(t => t.worker && t.ready && !t.over);
  function middleware(req, res, next) {
    const t = target(req); if (t && !t.over) return pass(t, req, res);
    const p = req.path.replace(/\/+$/, "");
    if (req.method === "GET" && (/^\/[\w-]+$/.test(p) || FLYING.test(p))) {
      const those = running().filter(x => FLYING.test(p) || x.plugins?.has(p.slice(1))); if (!those.length) return next();
      const asked = Promise.all(those.map(async t => { try { const a = await call(t, { method: "GET", url: req.originalUrl, headers: note(req), timeout: VIEW_MS }); const b = await text(a); return { t, d: a.statusCode === 200 && isJson(a.headers["content-type"]) ? JSON.parse(b.toString("utf8")) : null }; } catch { return { t, d: null }; } }));
      const json = res.json; res.json = function (data) { res.json = json; if (res.statusCode !== 200) return json.call(res, data); asked.then(parts => { if (!res.headersSent) json.call(res, together(data, parts)); }).catch(e => { if (!res.headersSent) { log("warn", `Bots in threads: ${e.message}`); json.call(res, data); } }); return res; };
      return next();
    }
    if (req.method !== "GET" && BOTH.test(p)) for (const t of running()) if (t.plugins.has("inventory-drop")) { const body = JSON.stringify(req.body || {}); call(t, { method: req.method, url: req.originalUrl, headers: { ...note(req), "content-type": "application/json", "content-length": Buffer.byteLength(body) }, body, timeout: 10000 }).then(r => r.resume(), () => {}); }
    next();
  }
  return Object.assign(middleware, { target, together });
}
module.exports = { create, NOTE };
