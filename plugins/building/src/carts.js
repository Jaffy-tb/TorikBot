// Minecarts: the last thing a room gets. A cart goes on its rail once everything else in the room stands and
// no helper block is left on its track. What tells that it is done is the cart itself, seen near its track.
const place = require("./place");
const OUTLINE = [[0, 0, 0, 1, 0.125, 1]];   // rails have no body to walk into, but there is something to click on
// Where on the rail at t a bot with its feet there can click, or null.
function sightOn(at, feet, t, reach = place.REACH) {
  const see = (x, y, z) => { const d = at(x, y, z); return d && x === t[0] && y === t[1] && z === t[2] ? { ...d, boxes: OUTLINE } : d; };
  return place.sight(see, feet, t, { faces: ["up"], reach }) || place.sight(see, feet, t, { reach });
}
const near = (c, p) => p.x >= c.box.x1 && p.x < c.box.x2 + 1 && p.y >= c.box.y1 - 0.5 && p.y < c.box.y2 + 1.5 && p.z >= c.box.z1 && p.z < c.box.z2 + 1;
const riderOf = (bot, c) => Object.values(bot.entities || {}).find(e => e?.position && e.name === c.name && near(c, e.position)) || null;
const crooked = (c, project, at) => c.rails.filter(p => { const d = at(...p), w = project.wantAt(...p); return d && w && (d.name !== w.name || d.props.shape !== w.props.shape); });
const far = (bot, c) => Math.hypot(...c.at.map((v, k) => v + 0.5 - [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z][k]));

// io: what the runner lends: { bot, id, project, claims, at, feet, carried, hold, aim, approach, check, set, nap, waitFor, click, log, now }
// -> true when it did something for a cart.
async function step(io) {
  const { bot, id, project, claims, at, feet, now, log } = io;
  for (const c of project.cartsLeft()) if (far(bot, c) < 24 && riderOf(bot, c)) project.riding(c);   // it stands there already, also after a restart
  const c = project.cartsDue().find(c => { const t = claims.get(c.k); return !(t && t.until > now() && (t.bot !== id || t.rest)); }); if (!c || !io.carried(c.name)) return false;
  const rest = ms => claims.set(c.k, { bot: id, until: now() + ms, rest: true }); claims.set(c.k, { bot: id, until: now() + 60000 });
  io.set("building", `putting a ${c.name.replace(/_/g, " ")} on its rails`);
  try {
    if (!sightOn(at, feet(), c.at)) await io.approach([{ p: c.at, i: project.cellAt(...c.at) }], (_, f) => !!sightOn(at, f, c.at)); io.check();
    if (far(bot, c) < 12) { for (let k = 0; k < 4 && !riderOf(bot, c); k++) await io.nap(250); if (riderOf(bot, c)) { project.riding(c); claims.delete(c.k); return true; } }   // another bot, or it was still on its way here
    const bad = crooked(c, project, at); if (bad.length) log("warn", `${bad.length} rail${bad.length > 1 ? "s" : ""} of the track in "${project.name}" don't join as planned, the cart may stop there`);
    const s = sightOn(at, feet(), c.at); if (!s) { rest(5000); return true; }
    if (!await io.hold(c.name)) { rest(5000); return true; } io.check();
    const had = io.carried(c.name); await io.aim(s.point); await io.click(c.at, s);
    if (await io.waitFor(() => !!riderOf(bot, c) || io.carried(c.name) < had, 1500)) { project.riding(c); claims.delete(c.k); } else { rest(10000); log("info", "the server didn't take the minecart, it tries again in a moment"); }
  } catch (e) { rest(6000); if (e.cancelled || e.hold) throw e; log("info", `couldn't get to the rails: ${e.message}`); }
  return true;
}
module.exports = { step, sightOn, crooked, riderOf };
