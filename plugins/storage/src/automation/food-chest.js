// Food chest refill (storage 1.25.0, the owner 2026-12-17: "make the storage bot keep the food chest
// stocked with food"). The Food chests are the chests with the Food role in Chest Manager, the
// ones Auto eat sends bots to on food trips. Every few minutes (while the storage bots are idle
// or between tasks) the index is checked: a Food chest with less than `min` allowed food, or one
// the bot hasn't looked in yet, gets a refill task. The task opens the Food chest first (the
// window is the truth), then carries allowed plain food from Storage until it holds `fill`.
// It takes whichever allowed food Storage has the most of, so no single pile runs out. Food that is ready to
// eat goes first (1.29.26): bots only eat raw potatoes when nothing else is left.
// Moving the food uses the same verified transfer as deliveries (recovery hold, journal).
const db = require('../host/database');
const registry = require('../storage/chest-registry');
const index = require('../storage/inventory-index');
const cancel = require('../host/cancellation');
const { log } = require('../host/logger');
const { plainDesc } = require('../storage/item-identity');
const { storageMinY } = require('../config/settings');

const KEY = 'food_chest_refill';
const DEFAULTS = { enabled: true, min: 192, fill: 576, checkMinutes: 5 };
const MAX = 54 * 64;
const int = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
function validate(input = {}, base = DEFAULTS) {
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : base.enabled;
  const min = int(input.min ?? base.min, 0, MAX, DEFAULTS.min);
  const fill = Math.max(min, int(input.fill ?? base.fill, 1, MAX, DEFAULTS.fill));
  const checkMinutes = int(input.checkMinutes ?? base.checkMinutes, 1, 120, DEFAULTS.checkMinutes);
  return { enabled, min, fill, checkMinutes };
}
function config() {
  try { const row = db.prepare('SELECT value FROM settings WHERE key=?').get(KEY); if (row) return validate(JSON.parse(row.value)); } catch {}
  return { ...DEFAULTS };
}
function setConfig(input) {
  const next = validate(input || {}, config());
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(KEY, JSON.stringify(next));
  state.nextCheck = 0; state.lastResult = null;
  log('info', next.enabled ? `Food chest refill on: below ${next.min} food, fill up to ${next.fill}` : 'Food chest refill off');
  return next;
}

// Allowed food: what Auto eat (or the storage food settings) lets bots eat, never golden apples.
function foodNames(bot) {
  const foods = bot?.registry?.foodsByName || {};
  let excl = [];
  try { excl = require('./food').getSettings().exclusions || []; } catch {}
  return Object.keys(foods).filter(n => foods[n]?.foodPoints > 0 && !excl.includes(n) && !/golden_apple$/.test(n));
}
const rawNames = () => { try { return new Set(require('./food').getSettings().raw || []); } catch { return new Set(); } };
// What counts as food in a Food chest: raw food only while Storage has nothing ready to eat.
function counted(bot) {
  const names = foodNames(bot), raw = rawNames(); if (!raw.size) return names;
  const best = storageFood(bot)[0]; return best && !raw.has(best.name) ? names.filter(n => !raw.has(n)) : names;
}
const parse = j => { try { return JSON.parse(j); } catch { return null; } };
const placeholders = a => a.map(() => '?').join(',');
const chests = () => registry.list().filter(c => c.enabled && c.role === 'food');
// Allowed plain food in a chest, from the index.
function countIn(chestId, names) {
  if (!names.length) return 0;
  return db.prepare(`SELECT count,item_json FROM chest_contents WHERE chest_id=? AND item_name IN (${placeholders(names)})`).all(chestId, ...names)
    .reduce((n, r) => n + (plainDesc(parse(r.item_json)) ? r.count : 0), 0);
}
// Food chests that need food (or a first look): [{ chest, count|null }].
function low(bot, cfg = config()) {
  const names = counted(bot);
  return chests().map(c => ({ chest: c, count: c.last_scanned_at ? countIn(c.id, names) : null })).filter(x => x.count == null || x.count < cfg.min);
}
// Loose allowed plain food in Storage, ready to eat first, then most first: [{ fingerprint, name, total }].
function storageFood(bot, skip = new Set()) {
  const names = foodNames(bot), raw = rawNames(); if (!names.length) return [];
  const rows = db.prepare(`SELECT cc.fingerprint,cc.item_name,MIN(cc.item_json) AS item_json,SUM(cc.count) AS n FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id
    WHERE c.role='storage' AND c.enabled=1 AND c.y >= ${storageMinY} AND c.last_scanned_at IS NOT NULL AND cc.item_name IN (${placeholders(names)})
    GROUP BY cc.fingerprint HAVING n>0 ORDER BY n DESC`).all(...names);
  return rows.filter(r => !skip.has(r.fingerprint) && plainDesc(parse(r.item_json))).map(r => ({ fingerprint: r.fingerprint, name: r.item_name, total: r.n })).sort((a, b) => Number(raw.has(a.name)) - Number(raw.has(b.name)));
}

const state = { nextCheck: 0, lastResult: null };
const label = c => c.detected_name || c.name;
// Called from the storage plugin's 2 s tick: queue a refill when one is due.
function check(bot, tasks) {
  const cfg = config();
  if (!cfg.enabled || Date.now() < state.nextCheck || !bot?.registry) return null;
  state.nextCheck = Date.now() + cfg.checkMinutes * 60000;
  if (tasks.active('stock_food_chest').length) return null;
  const need = low(bot, cfg); if (!need.length) return null;
  if (!storageFood(bot).length) { state.lastResult = { at: new Date().toISOString(), message: 'Storage has no allowed food to put in the Food chest' }; return null; }
  log('info', `Food chest refill: ${need.map(x => `${label(x.chest)} (${x.count == null ? 'not looked in yet' : `${x.count} food`})`).join(', ')} below ${cfg.min}; queued`);
  return tasks.enqueue('stock_food_chest', {});
}

async function run(payload, task, report = () => {}) {
  const conn = require('../host/connection'), T = require('../storage/transfer');
  const bot = conn.getBot(), cfg = config(), names = counted(bot);
  if (!names.length) throw Error('No allowed food (check the Auto eat food list)');
  const p = bot.entity.position;
  const list = chests().sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y, a.z - p.z) - Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z));
  if (!list.length) throw Error('No Food chest. Give a chest the Food role in Chest Manager');
  const done = [];
  let total = 0;
  for (const dest of list) {
    cancel.check();
    // Look in the Food chest first: the index may be old, and a full chest needs nothing.
    report({ phase: 'food chest', stage: 'checking the Food chest', current: label(dest), moved: total });
    try { await T.withWindow(bot, dest, async w => { T.snapshot(dest, w); }); }
    catch (e) { if (e instanceof cancel.CancelledError) throw e; log('warn', `Food chest refill: couldn't open ${label(dest)}`, { error: e.message }); done.push(`${label(dest)}: couldn't open it (${e.message})`); continue; }
    const have = countIn(dest.id, names);
    if (have >= cfg.min && !payload?.manual) { done.push(`${label(dest)}: has ${have}`); continue; }
    let need = cfg.fill - have, moved = 0, full = false;
    const skip = new Set();
    while (need > 0 && !full) {
      cancel.check();
      const pick = storageFood(bot, skip)[0];
      if (!pick) break;
      const ids = new Set(index.locations(pick.fingerprint).map(r => r.chest_id)), q = bot.entity.position;
      const sources = registry.list().filter(c => ids.has(c.id) && c.enabled && c.role === 'storage')
        .sort((a, b) => Math.hypot(a.x - q.x, a.y - q.y, a.z - q.z) - Math.hypot(b.x - q.x, b.y - q.y, b.z - q.z));
      let n = 0;
      for (const source of sources) {
        cancel.check();
        log('info', `Food chest refill: ${pick.name} ${label(source)} (#${source.id}) -> ${label(dest)} (#${dest.id})`, { want: need });
        try { n = await T.transfer(bot, source, dest, pick.fingerprint, need, x => report({ phase: 'food chest', target: label(dest), moved: total + moved, ...x })); }
        catch (e) {
          if (e instanceof cancel.CancelledError) throw e;
          if (e.safePreflight && e.transferStage === 'destination') { full = true; break; }
          if (e.safePreflight && e.transferStage === 'source') { log('warn', `Food chest refill: skipping ${label(source)}`, { error: e.message }); continue; }
          throw Error(`Put ${total + moved} food in the Food chest; ${e.message}`);
        }
        if (n) break;
      }
      if (!n) { skip.add(pick.fingerprint); continue; }
      moved += n; need -= n;
    }
    total += moved;
    done.push(`${label(dest)}: ${have} -> ${have + moved}${full ? ' (full)' : ''}${need > 0 && !full && !moved ? ' (no food left in Storage)' : ''}`);
  }
  const message = `Food chest refill: put ${total} food in. ${done.join('; ')}`;
  state.lastResult = { at: new Date().toISOString(), message };
  log('info', message);
  return { moved: total, message };
}
// 1.29.27: a refill that waits behind a long Drop-Off sort is done between two of its trips, by the bot that sorts.
// Live (2027-01-01) a base's one storage bot sorted for over half an hour while the Food chest stood empty.
// Called with an empty bag and no open window. A refill that fails doesn't end the sort; the next check queues another.
async function between(tasks, report = () => {}) {
  const t = tasks.active?.('stock_food_chest').find(t => t.status === 'queued' && t.pin == null && !t.bot_id);
  if (!t || tasks.active('stock_food_chest').some(t => t.status === 'running')) return false;
  const bot = require('../host/connection').getBot();
  if (bot?.currentWindow || bot?.inventory?.selectedItem || require('./self-sort').hasCargo(bot)) return false;
  const claim = db.prepare("UPDATE tasks SET status='cancelled',error=?,completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run('Done in between the Drop-Off sort that was running', t.id);
  if (!claim.changes) return false;
  log('info', `Food chest refill #${t.id}: goes in between the running Drop-Off sort`);
  try { let payload = {}; try { payload = JSON.parse(t.payload || '{}') || {}; } catch {} await run(payload, t, report); return true; }
  catch (e) { if (e instanceof cancel.CancelledError || require('../storage/holds').get() || bot.currentWindow || bot.inventory?.selectedItem) throw e; log('warn', 'Food chest refill between sorting trips failed', { error: e.message }); return false; }
}
function status() { return { ...config(), last: state.lastResult, nextCheck: state.nextCheck ? new Date(state.nextCheck).toISOString() : null }; }
module.exports = { DEFAULTS, validate, config, setConfig, foodNames, countIn, low, storageFood, check, run, between, status, state };
