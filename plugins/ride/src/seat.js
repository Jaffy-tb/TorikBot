// Finding a seat and getting into it. Works on any mineflayer bot.
const wait = ms => new Promise(r => setTimeout(r, ms));

// Rideable vehicles and how many can sit in each. Chest/hopper/TNT minecarts can't be
// ridden; chest boats seat one.
function seats(entity) {
  const n = entity?.name || "";
  if (n === "minecart") return 1;
  if (/chest_(boat|raft)$/.test(n)) return 1;
  if (/(^|_)boat$|_raft$|^raft$/.test(n)) return 2;
  return 0;
}
const label = e => (e.name || "vehicle").replace(/_/g, " ");
const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;

// Nearby rideable vehicles with a free seat, empty ones first, then nearest.
function findVehicles(bot, radius = 16) {
  const me = bot.entity.position;
  return Object.values(bot.entities || {})
    .filter(e => e !== bot.entity && e.position && seats(e) > 0 && e.position.distanceTo(me) <= radius)
    .map(e => ({ e, used: (e.passengers || []).length, d: e.position.distanceTo(me) }))
    .filter(x => x.used < seats(x.e))
    .sort((a, b) => (a.used > 0) - (b.used > 0) || a.d - b.d)
    .map(x => x.e);
}

async function walkNear(bot, goals, pos, timeoutMs = 30000) {
  if (bot.entity.position.distanceTo(pos) <= 3) return;
  if (!bot.pathfinder) throw new Error("pathfinder is not loaded on this bot");
  let timer;
  try {
    await Promise.race([bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 2)),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("walking took too long")), timeoutMs); })]);
  } finally { clearTimeout(timer); try { bot.pathfinder.setGoal(null); bot.clearControlStates?.(); } catch {} }
  // The pathfinder says "done" even when it found no path, so check.
  if (bot.entity.position.distanceTo(pos) > 3.5) throw new Error(`couldn't get close (stopped ${bot.entity.position.distanceTo(pos).toFixed(1)} blocks away)`);
}

// Get into one vehicle. Resolves with it once the server confirms the bot is seated.
async function mountOne(bot, goals, vehicle, { confirmMs = 2500 } = {}) {
  await walkNear(bot, goals, vehicle.position);
  if (!bot.entities[vehicle.id]) throw new Error("it's gone");
  await bot.lookAt(vehicle.position.offset(0, 0.3, 0), true);
  const seated = new Promise(res => {
    const t = setTimeout(() => { bot.removeListener("mount", on); res(false); }, confirmMs);
    function on() { clearTimeout(t); res(true); }
    bot.once("mount", on);
  });
  bot.mount(vehicle);
  if (!(await seated) || !bot.vehicle) throw new Error("the server didn't seat the bot");
  return bot.vehicle;
}

// Tries the best few vehicles in turn. Returns { vehicle } or { reason, tried }.
async function sitDown(bot, goals, { radius = 16, tries = 3, confirmMs } = {}) {
  if (bot.vehicle) return { vehicle: bot.vehicle, already: true };
  const options = findVehicles(bot, radius);
  if (!options.length) return { reason: `no free minecart or boat within ${radius} blocks` };
  const tried = [];
  for (const v of options.slice(0, tries)) {
    try { return { vehicle: await mountOne(bot, goals, v, { confirmMs }) }; }
    catch (e) { tried.push(`${label(v)} at ${fmt(v.position)}: ${e.message}`); await wait(300); }
  }
  return { reason: `couldn't get in (${tried.join("; ")})`, tried };
}
module.exports = { seats, findVehicles, sitDown, mountOne, label, fmt };
