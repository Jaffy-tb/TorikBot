// Per-bot transfer journals (storage 1.24.0, several storage bots). Each storage bot keeps its
// own journal of what it carries mid-transfer (the "transfer hold"), so one bot's unfinished
// transfer never stops or confuses another bot. The storage bot keeps the old settings keys
// (transfer_hold, storage_shulker_pending), so nothing changes for one-bot setups; a helper's key
// ends in ":<bot id>". Which bot is meant comes from the running task (core rc.65 task context).
const bridge = require('../host/bridge');
const db = () => require('../host/database');
const BASE = 'transfer_hold';

function ids() {
  const b = bridge.get();
  const primary = b.bots?.storageBotId?.() ?? null;
  const id = b.bot?.id?.() ?? primary;
  return { id: id == null ? null : Number(id), primary: primary == null ? null : Number(primary) };
}
// Settings key of `base` for a bot (default: the bot the calling code works for).
function key(base = BASE, botId) {
  const { id, primary } = ids();
  const who = botId === undefined ? id : (botId == null ? null : Number(botId));
  return who == null || who === primary ? base : `${base}:${who}`;
}
// The bot a key belongs to (null: the storage bot).
function botOf(k, base = BASE) { const m = String(k).match(new RegExp(`^${base}:(\\d+)$`)); return m ? Number(m[1]) : null; }

// Same shapes as the SQL they replace: get() -> { value } | undefined.
const get = (base = BASE) => db().prepare('SELECT value FROM settings WHERE key=?').get(key(base));
function json(base = BASE) { const raw = get(base); try { return raw ? JSON.parse(raw.value) : null; } catch { return null; } }
function set(value, base = BASE) { db().prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key(base), typeof value === 'string' ? value : JSON.stringify(value)); }
function update(value, base = BASE) { return db().prepare('UPDATE settings SET value=? WHERE key=?').run(typeof value === 'string' ? value : JSON.stringify(value), key(base)); }
function clear(base = BASE) { db().prepare('DELETE FROM settings WHERE key=?').run(key(base)); }
// Every bot's journal of this kind: [{ key, botId (null = storage bot), value }].
function all(base = BASE) {
  return db().prepare('SELECT key,value FROM settings WHERE key=? OR key LIKE ?').all(base, `${base}:%`).map(r => ({ key: r.key, botId: botOf(r.key, base), value: r.value }));
}
const any = (base = BASE) => all(base).length > 0;
// The bot id to run code as for a journal from all(): its own id, or the storage bot.
function ownerId(entry) { return entry.botId ?? ids().primary; }
module.exports = { BASE, key, botOf, get, json, set, update, clear, all, any, ownerId };
