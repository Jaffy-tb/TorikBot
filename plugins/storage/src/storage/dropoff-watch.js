// Notices when somebody closes a Drop-Off chest (storage 1.28.4).
//
// The Drop-Off chests were only looked at every DROP_OFF_SCAN_SECONDS (30 s), so items lay there
// up to half a minute before a storage bot started. The server tells every nearby player when a
// chest lid opens or closes (block_action: byte1 = 1, byte2 = players looking inside), so a storage
// bot near the chest hears at once that a player or another bot is done with it. The timer stays
// for bots that are too far away to hear it.
const lids = new Map();    // "x,y,z" -> when somebody else closed that chest
const own = new Map();     // "x,y,z" -> when one of the storage bots closed it
const OWN_MS = 1500;       // a lid closing this soon after our own close was ours
const watched = new WeakSet();
const keyOf = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
let drops = new Map(), readAt = 0;   // key -> chest id
function dropoffs(now = Date.now()) {
  if (now - readAt > 5000) {
    readAt = now;
    try { drops = new Map(require('./chest-registry').list().filter(c => c.enabled && c.role === 'dropoff').map(c => [keyOf(c), c.id])); } catch {}
  }
  return drops;
}
function onLid(p, now = Date.now()) {
  const l = p?.location; if (!l || Number(p.byte1) !== 1 || Number(p.byte2) !== 0) return false;
  const k = keyOf(l); if (!dropoffs(now).has(k)) return false;
  if (now - (own.get(k) || 0) < OWN_MS) return false;
  lids.set(k, now); return true;
}
function watch(bot) {
  const c = bot?._client; if (!c?.on || watched.has(c)) return;
  watched.add(c); c.on('block_action', p => { try { onLid(p); } catch {} });
}
// A storage bot closed this Drop-Off chest itself (it saw everything that was in it).
function closedByUs(chest, now = Date.now()) { if (chest && chest.role === 'dropoff' && Number.isFinite(Number(chest.x))) own.set(keyOf(chest), now); }
// Drop-Off chests somebody used since a storage bot last looked inside; forgets them.
function take(now = Date.now()) {
  const ids = [], at = dropoffs(now);
  for (const [k, t] of lids) { lids.delete(k); const id = at.get(k); if (id != null && t > (own.get(k) || 0)) ids.push(id); }
  return ids;
}
const waiting = () => lids.size > 0;
function reset() { lids.clear(); own.clear(); drops = new Map(); readAt = 0; }
module.exports = { watch, onLid, closedByUs, take, waiting, reset, OWN_MS };
