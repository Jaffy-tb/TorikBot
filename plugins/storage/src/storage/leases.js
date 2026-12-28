// Chest leases (storage 1.24.0): with several storage bots, only one bot uses a chest at a time.
// A bot takes the lease just before it clicks the chest open and keeps it while that window is
// its open window; the lease ends by itself once the window is gone, so a failed open or a
// disconnect never leaves a chest locked. Another bot that wants the chest waits (real pauses,
// paced by the bot speed setting) and the holder is told someone is waiting, so it doesn't sit
// in the chest waiting for more items.
// Claims: an empty Storage chest a bot has planned to fill is claimed for that item group, so a
// second bot doesn't plan to fill the same empty chest with another group.
const cancel = require('../host/cancellation');
const leases = new Map();   // key -> { owner, bot, window, at, wantedAt }
const claims = new Map();   // chest id -> { owner, group, at }
const OPENING_MS = 15000;   // a lease with no window yet lapses after this
const CLAIM_MS = 5 * 60 * 1000;
const WINDOW_MS = 5 * 60 * 1000;   // a lease with a window lapses after this (stale window)

const ownerOf = bot => bot?.username || bot?._client?.username || 'bot';
function live(key) {
  const l = leases.get(key);
  if (!l) return null;
  // 1.26.2: a window that was closed or swapped mid-transfer can stay as the bot's
  // currentWindow, and the dumpchest stayed locked for 10+ minutes (a bot,
  // 2026-12-20). No single chest visit takes 5 minutes: past that the lease is stale.
  const stale = l.window && Date.now() - l.at > WINDOW_MS;
  const gone = !l.bot?.entity || stale || (l.window ? l.bot.currentWindow !== l.window : Date.now() - l.at > OPENING_MS);
  if (gone) {
    leases.delete(key);
    if (stale && l.bot?.currentWindow === l.window) { try { l.bot.closeWindow(l.window); } catch {} }
    return null;
  }
  return l;
}
// Who else holds the chest (their name), or null when it is free or ours.
function heldByOther(bot, key) { const l = live(key); return l && l.owner !== ownerOf(bot) ? l.owner : null; }
function tryAcquire(bot, key) {
  const l = live(key), me = ownerOf(bot);
  if (l && l.owner !== me) { l.wantedAt = Date.now(); return false; }
  leases.set(key, { owner: me, bot, window: null, at: Date.now(), wantedAt: l?.wantedAt || 0 });
  return true;
}
// Waits until the chest is free, then holds it. Throws after maxMs.
async function acquire(bot, key, { what = 'the chest', maxMs = 120000 } = {}) {
  const started = Date.now();
  let told = false;
  while (!tryAcquire(bot, key)) {
    if (Date.now() - started > maxMs) throw Error(`${what} has been in use by ${heldByOther(bot, key) || 'another bot'} for over ${Math.round(maxMs / 1000)} s`);
    if (!told) { told = true; cancel.activity(`Waiting for ${heldByOther(bot, key) || 'another bot'} to finish with ${what}`); }
    await cancel.sleep(require('../config/speed').delay('wait', 500, 250));
  }
}
// The window the lease belongs to: the lease lasts while it is the bot's open window.
function bind(bot, key, window) { const l = leases.get(key); if (l && l.owner === ownerOf(bot)) { l.window = window; l.at = Date.now(); } }
function release(bot, key) { const l = leases.get(key); if (l && l.owner === ownerOf(bot)) leases.delete(key); }
// Another bot asked for this chest in the last few seconds.
function wanted(bot, key) { const l = live(key); return !!l && l.owner === ownerOf(bot) && Date.now() - (l.wantedAt || 0) < 4000; }
function releaseAll(bot) { const me = ownerOf(bot); for (const [k, l] of leases) if (l.owner === me) leases.delete(k); dropClaims(bot); dropUnits(bot); }

function claim(bot, chestId, group) { claims.set(Number(chestId), { owner: ownerOf(bot), group, at: Date.now() }); }
function dropClaims(bot) { const me = ownerOf(bot); for (const [id, c] of claims) if (c.owner === me) claims.delete(id); }
// Empty chests other bots claimed: chest id -> item group.
function claimedByOthers(bot) {
  const me = ownerOf(bot), out = new Map();
  for (const [id, c] of claims) { if (Date.now() - c.at > CLAIM_MS) { claims.delete(id); continue; } if (c.owner !== me) out.set(id, c.group); }
  return out;
}
// Work units (trash & compacting): one bot per trash rule or item group at a time, so two bots
// never trash the same item past its keep limit or pack the same pile. A unit lapses when its bot
// leaves the world or after 20 minutes.
const units = new Map();    // key -> { owner, bot, at }
const UNIT_MS = 20 * 60 * 1000;
function unitLive(key) { const u = units.get(key); if (!u) return null; if (!u.bot?.entity || Date.now() - u.at > UNIT_MS) { units.delete(key); return null; } return u; }
function takeUnit(bot, key) { const u = unitLive(key), me = ownerOf(bot); if (u && u.owner !== me) return false; units.set(key, { owner: me, bot, at: Date.now() }); return true; }
function unitTaken(bot, key) { const u = unitLive(key); return !!u && u.owner !== ownerOf(bot); }
function dropUnit(bot, key) { const u = units.get(key); if (u && u.owner === ownerOf(bot)) units.delete(key); }
function dropUnits(bot) { const me = ownerOf(bot); for (const [k, u] of units) if (u.owner === me) units.delete(k); }

function reset() { leases.clear(); claims.clear(); units.clear(); }
module.exports = { ownerOf, heldByOther, tryAcquire, acquire, bind, release, wanted, releaseAll, claim, dropClaims, claimedByOthers, takeUnit, unitTaken, dropUnit, dropUnits, reset };
