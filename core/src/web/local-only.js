// For installs on a normal computer (TORIKBOT_LOCAL_ONLY=true, set by the Windows and Linux programs).
// The dashboard then listens on this computer only and needs no password, so other websites open
// in the same browser must not be able to reach it: every request has to name localhost as its
// address, and anything a page sends has to come from the dashboard itself.
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

function refusal(req) {
  const host = String(req.headers.host || "");
  if (!LOCAL.test(host)) return "TorikBot only answers on this computer. Open it as http://localhost.";
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return "Another website tried to use TorikBot, so this was refused.";
  if (req.method !== "GET" && req.method !== "HEAD" && /^(cross-site|same-site)$/.test(req.headers["sec-fetch-site"] || "")) return "Another website tried to use TorikBot, so this was refused.";
  return null;
}
const middleware = (req, res, next) => { const why = refusal(req); return why ? res.status(403).json({ error: why }) : next(); };
const allowRequest = (req, done) => { const why = refusal(req); done(why, !why); };   // socket.io
module.exports = { refusal, middleware, allowRequest };
