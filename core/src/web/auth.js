// Dashboard password. Only a scrypt hash is kept (settings key dashboard_password), so it can
// be checked but not read back. DASHBOARD_PASSWORD in .env sets it: the first time, and again
// whenever that line changes or is added back (the way in after a forgotten password). Setting
// the first one from an open dashboard is refused on purpose: with a password come uploads
// that run code, so whoever reached the page first could take the server over.
// When it is set, every page, API
// call and live socket needs a signed session cookie, which the login page gives out.
// When it is empty the dashboard stays open, as before, but plugin uploads are refused.
const crypto = require("crypto");
const COOKIE = "torik_session";
const MAX_AGE_S = 30 * 24 * 3600;

function create({ password, db, log, allowFirst = false }) {
  const KEY = "dashboard_password";
  const hash = pw => { const salt = crypto.randomBytes(16).toString("hex"); return { salt, hash: crypto.scryptSync(String(pw), salt, 32).toString("hex") }; };
  const matches = (pw, h) => !!h && crypto.timingSafeEqual(crypto.scryptSync(String(pw ?? ""), h.salt, 32), Buffer.from(h.hash, "hex"));
  const save = r => { db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, JSON.stringify(r)); return r; };
  // record: { salt, hash, env }. env = hash of the .env line last copied in.
  let record = null;
  const raw = db.prepare("SELECT value FROM settings WHERE key=?").get(KEY)?.value;
  // A damaged record must stop the start: carrying on would open the dashboard to everyone.
  if (raw) { record = JSON.parse(raw); if (!record?.salt || !record?.hash) throw new Error("The saved dashboard password is damaged. Delete the settings row dashboard_password and set DASHBOARD_PASSWORD in .env."); }
  if (password && !matches(password, record?.env)) {
    const h = hash(password);
    record = save({ ...h, env: h });
    log("info", "Dashboard password copied from .env (saved as a hash)");
  } else if (!password && record?.env) record = save({ salt: record.salt, hash: record.hash });
  let enabled = !!record;
  // A random key kept in the database, so sessions survive restarts. The password hash is
  // part of every signature, so changing it signs everyone out.
  let key = db.prepare("SELECT value FROM settings WHERE key='dashboard_session_key'").get()?.value;
  if (!key) { key = crypto.randomBytes(32).toString("hex"); db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('dashboard_session_key',?)").run(key); }
  const sign = exp => crypto.createHmac("sha256", key).update(`${exp}:${record.hash}`).digest("base64url");
  const issue = () => { const exp = Math.floor(Date.now() / 1000) + MAX_AGE_S; return `${exp}.${sign(exp)}`; };
  function valid(token) {
    const [exp, sig] = String(token || "").split(".");
    if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
    const want = Buffer.from(sign(exp)), got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
  function cookieFrom(header) {
    for (const part of String(header || "").split(";")) { const [k, ...v] = part.trim().split("="); if (k === COOKIE) return decodeURIComponent(v.join("=")); }
    return null;
  }
  const authed = req => !enabled || valid(cookieFrom(req.headers.cookie));
  const samePassword = input => matches(input, record);

  // Slow down password guessing: 10 wrong tries per address, then wait 10 minutes.
  const fails = new Map();
  const blocked = ip => { const f = fails.get(ip); return f && f.count >= 10 && Date.now() - f.first < 600000; };
  const failed = ip => { const f = fails.get(ip); if (!f || Date.now() - f.first > 600000) fails.set(ip, { count: 1, first: Date.now() }); else f.count++; };

  const OPEN = new Set(["/login", "/api/login", "/css/app.css", "/css/theme.css", "/favicon.ico", "/favicon.svg"]);
  function middleware(req, res, next) {
    if (!enabled || OPEN.has(req.path) || authed(req)) return next();
    if (req.path.startsWith("/api/") || req.path.startsWith("/socket.io/")) return res.status(401).json({ error: "Sign in first", login: true });
    res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  }
  const signIn = res => res.set("Set-Cookie", `${COOKIE}=${issue()}; Max-Age=${MAX_AGE_S}; Path=/; HttpOnly; SameSite=Lax`);
  function routes(app, loginPage, { onChanged } = {}) {
    app.get("/login", (req, res) => enabled ? res.sendFile(loginPage) : res.redirect("/"));
    app.post("/api/login", (req, res) => {
      if (!enabled) return res.json({ ok: true });
      const ip = req.socket.remoteAddress || "?";
      if (blocked(ip)) return res.status(429).json({ error: "Too many wrong passwords. Try again in 10 minutes." });
      if (!samePassword(req.body?.password)) { failed(ip); log("warn", `Wrong dashboard password from ${ip}`); return res.status(401).json({ error: "Wrong password" }); }
      fails.delete(ip);
      signIn(res);
      res.json({ ok: true });
    });
    // Changing it needs the current one, and signs out every other browser.
    app.put("/api/settings/password", (req, res) => {
      // The first one may be set here only when nobody but this computer can open the dashboard.
      const first = !enabled && allowFirst;
      if (!enabled && !first) return res.status(403).json({ error: "Set the first password with DASHBOARD_PASSWORD in .env, then run docker compose up -d." });
      const ip = req.socket.remoteAddress || "?", next = String(req.body?.password ?? "");
      if (blocked(ip)) return res.status(429).json({ error: "Too many wrong passwords. Try again in 10 minutes." });
      if (!first && !samePassword(req.body?.current)) { failed(ip); log("warn", `Wrong current password from ${ip} while changing the dashboard password`); return res.status(400).json({ error: "The current password is wrong" }); }
      if (next.length < 8 || next.length > 200) return res.status(400).json({ error: "Use 8 to 200 characters for the new password." });
      fails.delete(ip);
      record = save({ ...hash(next), env: record?.env }); enabled = true;
      log("info", "Dashboard password changed");
      signIn(res);
      res.json({ ok: true });
      onChanged?.();
    });
    app.post("/api/logout", (req, res) => { res.set("Set-Cookie", `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`); res.json({ ok: true }); });
  }
  const socketGuard = (socket, next) => (!enabled || valid(cookieFrom(socket.handshake.headers.cookie))) ? next() : next(new Error("Sign in first"));
  return { get enabled() { return enabled; }, middleware, routes, socketGuard, authed };
}
module.exports = { create };
