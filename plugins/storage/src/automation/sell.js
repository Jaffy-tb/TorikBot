// Selling what is over a rule's limit with the server's /sell hand (storage 1.28.4).
//
// For servers that buy items: a trash rule with "sell" on is sold instead of trashed. Only plain
// items of that rule are ever sold: a rule for named, enchanted or exact items can't have it, and
// the stack in the hand is checked again in the same tick as the command, so nothing else can be
// sold. What the server doesn't buy goes back into Storage and that rule waits a few hours.
const db = require('../host/database');
const cancel = require('../host/cancellation');
const { log } = require('../host/logger');
const { describeItem, plainDesc } = require('../storage/item-identity');
const KEY = 'storage_sell_stats';
const REFUSED_MS = 6 * 60 * 60 * 1000;   // before asking again about an item the server didn't buy
const GAP_MS = 1200;                     // between two commands: faster chat gets a player kicked
const WAIT_MS = 4000;                    // for the stack to leave the hand
const NO_ANSWER_MS = 15 * 60 * 1000;     // no answer at all: a slow server, ask again sooner
// Keeping the hand still before the command: core/src/shared/hands.js.
const hands = () => require('../host/bridge').get().lib.hands;
const refusedUntil = new Map();          // item name -> ms
const waiting = rule => (refusedUntil.get(rule.name) || 0) > Date.now();
const wait = ms => new Promise(r => setTimeout(r, ms));

// "You sold 64 tuff for $12.80" -> 12.8; null when the reply names no amount of money.
function money(text) {
  const t = String(text || '').replace(/§./g, '');
  const m = t.match(/[$€£]\s*([\d][\d,]*(?:\.\d+)?)\s*([kmb])?/i) || t.match(/([\d][\d,]*(?:\.\d+)?)\s*([kmb])?\s*(?:[$€£]|coins?\b|money\b|dollars?\b)/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, '')) * ({ k: 1e3, m: 1e6, b: 1e9 }[String(m[2] || '').toLowerCase()] || 1);
  return Number.isFinite(n) ? n : null;
}
const sellReply = t => /\b(sold|sell|sale|worth|price|buy)\b/i.test(t) && !/^\s*(<|\[[^\]]*\]\s*\S+\s*[:»>])/.test(t);

function stats() {
  let s = {}; try { s = JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(KEY)?.value || '{}') || {}; } catch {}
  return { total: Number(s.total) || 0, money: Number(s.money) || 0, since: s.since || null, items: s.items && typeof s.items === 'object' ? s.items : {}, recent: Array.isArray(s.recent) ? s.recent : [], lastReply: s.lastReply || null };
}
function record(label, n, earned, reply) {
  if (!(n > 0)) return;
  const s = stats(), i = s.items[label] || { n: 0, money: 0 };
  s.total += n; s.money = Math.round((s.money + (earned || 0)) * 100) / 100; s.since = s.since || new Date().toISOString();
  s.items[label] = { n: i.n + n, money: Math.round((i.money + (earned || 0)) * 100) / 100 };
  s.recent = [{ label, n, money: earned, at: new Date().toISOString() }, ...s.recent].slice(0, 50);
  if (reply) s.lastReply = String(reply).slice(0, 160);
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(KEY, JSON.stringify(s));
}

const MAIN = i => i && i.slot >= 9 && i.slot < 45;
// Sell the bot's stacks of a rule, one /sell hand each, at most `most` items (whole stacks; the last
// one may be bigger than what is left only when it is a single stack too many: never, it stops).
// Resolves { sold, money, refused, reply }.
async function sellStacks(bot, rule, { command = '/sell hand', most = Infinity, stop = () => null, report = () => {} } = {}) {
  const ok = i => { if (!i || i.name !== rule.name) return false; const d = describeItem(i, bot.registry); return d.name === rule.name && plainDesc(d); };
  const food = bot.quickBarSlot;   // the hand food stays where it is
  const out = { sold: 0, money: 0, refused: null, reply: null };
  let replies = [];
  const hear = t => { const s = String(t || ''); if (sellReply(s)) replies.push(s); };
  bot.on?.('messagestr', hear);
  let last = 0, wrong = 0;
  try {
    for (let guard = 0; guard < 60; guard++) {
      if (cancel.requested() || stop() || bot.currentWindow) break;
      const it = bot.inventory.items().filter(i => MAIN(i) && i.slot !== 36 + food && ok(i) && i.count <= most - out.sold)
        .sort((a, b) => (b.slot >= 36) - (a.slot >= 36) || b.count - a.count)[0];
      if (!it) break;
      let hb = it.slot >= 36 ? it.slot - 36 : -1;
      if (hb < 0) {
        // An empty hotbar slot, else the one next to the food (the swap puts its stack where this one was).
        for (let i = 0; i < 9 && hb < 0; i++) if (i !== food && !bot.inventory.slots[36 + i]) hb = i;
        if (hb < 0) hb = (food + 1) % 9;
        await cancel.network(() => bot.clickWindow(it.slot, hb, 2), 10000, 'Moving a stack into the hand timed out', bot);
        await wait(600);   // the swap has to reach the server before the command too
      }
      await wait(Math.max(0, last + GAP_MS - hands().STEADY.ms - Date.now()));   // the rest of the gap passes while the hand is kept still
      // Checked in the same tick as the command (steady returns without another wait).
      const still = await hands().steady(bot, hb);
      const held = bot.inventory.slots[36 + hb];
      if (!still || bot.quickBarSlot !== hb || !ok(held) || held.count > most - out.sold) { out.refused = `the hand changed before ${command}, or the server didn't answer; nothing sold`; break; }
      const before = held.count; replies = []; last = Date.now();
      bot.chat(command);
      const left = () => { const n = bot.inventory.slots[36 + hb]; return n && n.name === held.name ? n.count : 0; }, answered = () => left() < before || replies.length;
      for (const until = Date.now() + WAIT_MS; left() >= before && Date.now() < until;) await wait(50);
      await wait(150);   // the reply may come just after the slot update
      // Nothing at all: the server may be standing still and sell later, with the food in the hand by then.
      if (!answered()) await hands().commandDone(bot);
      const gone = before - left(), reply = replies[replies.length - 1] || null;
      if (gone <= 0) {
        if (reply && hands().wrongHand(reply)) {
          log('warn', `${command} for ${rule.label || rule.name}: the server still had something else in the hand (${reply.slice(0, 120)})`);
          if (++wrong < 2) continue;
          out.refused = `the hand changed before ${command}`; break;
        }
        out.refused = reply || `${command} didn't take the ${rule.name}`; out.silent = !reply; break;
      }
      const m = replies.map(money).find(x => x != null);
      out.sold += gone; if (m != null) out.money += m; if (reply) out.reply = reply;
      report({ stage: `selling ${rule.label || rule.name}`, done: out.sold });
    }
  } finally {
    bot.removeListener?.('messagestr', hear);
    try { bot.setQuickBarSlot(food); } catch {}
  }
  if (!out.sold && out.refused && !/hand changed/.test(out.refused)) {
    refusedUntil.set(rule.name, Date.now() + (out.silent ? NO_ANSWER_MS : REFUSED_MS));
    log('warn', `The server didn't buy ${rule.label || rule.name}: ${out.refused.slice(0, 160)}. It stays in Storage; next try in ${out.silent ? '15 minutes' : '6 hours'}`);
  }
  record(rule.label || rule.name, out.sold, out.money, out.reply);
  return out;
}
module.exports = { sellStacks, stats, record, money, sellReply, waiting, _refused: refusedUntil };
