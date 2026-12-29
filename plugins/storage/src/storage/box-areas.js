// Areas where the server refuses more shulker boxes (storage 1.28.4).
//
// Some servers limit how many shulker boxes the chests of an area may hold. The chest has free
// slots, but the box stays in the bot's inventory. Before 1.28.4 the bot took that for a full chest
// and tried the next one, chest after chest.
//
// An area here is a chunk: chests in the next chunk may still take the same boxes. The limit
// itself isn't guessed: a refusal remembers how many boxes the index has in that chunk, and the
// chunk counts as full while it holds that many. Taking boxes out opens it again. If the real area
// is bigger, the next chunk refuses once too and is remembered the same way.
const KEY = 'storage_box_areas';
const HOLD_MS = 2 * 60 * 1000;            // right after a refusal: closed whatever the index says
const FORGET_MS = 12 * 60 * 60 * 1000;    // then try once more (the limit may have been raised)
const isBox = name => /(^|_)shulker_box$/.test(String(name || '').replace(/^minecraft:/, ''));
const areaOf = c => `${c.dimension || ''}:${Math.floor(c.x / 16)},${Math.floor(c.z / 16)}`;
let state = null;   // area -> { count, at }

const db = () => require('../host/database');
function areas() {
  if (state) return state;
  state = new Map();
  try {
    const raw = db().prepare('SELECT value FROM settings WHERE key=?').get(KEY)?.value, o = raw ? JSON.parse(raw) : null;
    if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) if (Number.isFinite(v?.count) && Number.isFinite(v?.at)) state.set(k, { count: v.count, at: v.at });
  } catch {}
  return state;
}
function save() { try { db().prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(KEY, JSON.stringify(Object.fromEntries(areas()))); } catch {} }
// Shulker boxes per area. rows: { chest_id, item_name, count }.
function countBoxes(chests, rows) {
  const at = new Map(chests.map(c => [c.id, areaOf(c)])), out = new Map();
  for (const r of rows) { if (!isBox(r.item_name)) continue; const a = at.get(r.chest_id); if (a) out.set(a, (out.get(a) || 0) + r.count); }
  return out;
}
function indexed(area) {
  try {
    const chests = require('./chest-registry').list().filter(c => areaOf(c) === area);
    const rows = db().prepare("SELECT chest_id,item_name,count FROM chest_contents WHERE item_name LIKE '%shulker_box'").all();
    return countBoxes(chests, rows).get(area) || 0;
  } catch { return 0; }
}
const closed = (rec, count, now) => !!rec && now - rec.at < FORGET_MS && (now - rec.at < HOLD_MS || count >= rec.count);
// A test for one chest: is its area full of shulker boxes? null when no area ever refused one.
function checker({ chests = [], rows = [] } = {}, now = Date.now()) {
  if (!areas().size) return null;
  const counts = countBoxes(chests, rows);
  return c => { const a = areaOf(c); return closed(areas().get(a), counts.get(a) || 0, now); };
}
// The server kept a box out of this chest although it had room.
function refused(chest, { count = null, now = Date.now() } = {}) {
  const a = areaOf(chest), before = areas().get(a), n = count ?? indexed(a);
  areas().set(a, { count: n, at: now }); save();
  if (!before || now - before.at > 10 * 60 * 1000) {
    try { require('../host/logger').log('warn', `The server doesn't take more shulker boxes in the chests around ${chest.detected_name || chest.name || `chest #${chest.id}`} (${n} boxes there). Boxes go to Storage chests in other places until some are taken out.`, { chestId: chest.id, boxes: n }); } catch {}
  }
  return n;
}
// A box went in: with as many boxes as at the last refusal, the limit is higher than thought.
function accepted(chest, { count = null } = {}) {
  const a = areaOf(chest), rec = areas().get(a); if (!rec) return;
  if ((count ?? indexed(a)) > rec.count) { areas().delete(a); save(); }
}
function reset() { state = null; }
module.exports = { isBox, areaOf, checker, refused, accepted, countBoxes, reset, HOLD_MS, FORGET_MS, KEY };
