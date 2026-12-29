// For installs that others can reach over the network (the Windows and Linux programs have local-only.js).
// A browser sends requests for any website that is open in it, so a page from elsewhere could press the
// dashboard's buttons, or listen to its live socket while there is no password. Only the dashboard's own
// pages may do that. Programs that aren't a browser name no origin and are let through, and so is just
// opening a page through a link.
const nameOf = host => String(host || "").trim().toLowerCase().replace(/:\d+$/, "");
const WHY = "Another website tried to use TorikBot, so this was refused. If this is your own dashboard behind a proxy, let the proxy pass the Host header on.";

function refusal(req, { socket = false } = {}) {
  const h = req.headers, origin = h.origin;
  if (!socket && (req.method === "GET" || req.method === "HEAD")) return null;
  // The browser's own word, where it gives it (https and this computer).
  if (h["sec-fetch-site"] === "same-origin" || h["sec-fetch-site"] === "none") return null;
  if (/^(cross-site|same-site)$/.test(h["sec-fetch-site"] || "")) return WHY;
  if (origin === undefined) return null;
  let from; try { from = new URL(origin).host; } catch { return WHY; }   // "null" too
  // Behind a proxy the first address it was asked for may be in X-Forwarded-Host; a page can't set that.
  const asked = [h.host, ...String(h["x-forwarded-host"] || "").split(",")].map(x => String(x || "").trim().toLowerCase());
  if (asked.includes(from) || asked.some(x => /:(80|443)$/.test(x) && nameOf(x) === from)) return null;
  // A proxy that doesn't pass the address on asks for this one by an inside name: localhost, "torikbot:3000".
  // Browsers that open localhost themselves say same-origin or cross-site above, so that isn't one of them.
  if (!socket && /^([a-z0-9_-]+|127\.0\.0\.1|\[::1\])$/.test(nameOf(h.host))) return null;
  return WHY;
}
const middleware = (req, res, next) => { const why = refusal(req); return why ? res.status(403).json({ error: why }) : next(); };
// socket.io: its first request is a plain GET without an origin from the dashboard's own pages.
const allowRequest = (req, done) => { const why = refusal(req, { socket: true }); done(why, !why); };
module.exports = { refusal, middleware, allowRequest };
