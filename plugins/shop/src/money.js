// Amounts of money in what a server writes, and asking it for a bot's balance.
const { tidy } = require("./text");
const TIMES = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
// "1,234.50", "1.234,50", "1 234", "12", "1.5k". Not part of a word, a longer number or a version.
const NUM = String.raw`\d+(?:[.,' ]\d{3})*(?:[.,]\d+)?`, SIGN = String.raw`[$€£¥₽⛃⛂◎]`;
const MONEY_WORD = String.raw`(?:coins?|dollars?|money|bucks|cash|euros?)\b`;
// Paid with something that isn't the server's money. Nothing is ever bought with these.
const OTHER_WORD = /^\s*x?\s*(?:mob ?coins?|tokens?|gems?|crystals?|credits?|points?|pts|shards?|emeralds?|diamonds?|xp|exp|experience|levels?|lvls?|votes?|keys?|souls?|orbs?|rubies|ruby|dust|tickets?|stars?|hearts?|kills?|playtime|robux)\b/i;
function number(text) {
  let s = String(text).trim().replace(/[' ]/g, ""); const m = /^(.*?)([kmbt])$/i.exec(s), by = m ? TIMES[m[2].toLowerCase()] : 1; if (m) s = m[1];
  const comma = s.lastIndexOf(","), dot = s.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (comma >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, "");
  const n = Number(s); return Number.isFinite(n) ? Math.round(n * by * 1e4) / 1e4 : null;
}
// All numbers of a text: [{ n, money: has a currency sign or word, other: another currency, at, end }].
function amounts(text) {
  const t = tidy(text), out = [], re = new RegExp(String.raw`(${SIGN}\s*)?(?<![\w.,])(${NUM}\s?[kmbtKMBT]?(?![A-Za-z0-9]))(\s*(?:${SIGN}|${MONEY_WORD}))?`, "gi");
  for (const m of t.matchAll(re)) { const n = number(m[2]); if (n === null) continue; const end = m.index + m[0].length; out.push({ n, money: !!(m[1] || m[3]), other: !m[1] && !m[3] && OTHER_WORD.test(t.slice(end)), at: m.index, end, short: /[kmbt]$/i.test(m[2].trim()) }); }
  return out;
}
// The amount of money a message names, or null. Without a currency sign: only right after a word such as "balance:".
function moneyIn(text) { const l = amounts(text), m = l.find(a => a.money); return m ? m.n : null; }
const BALANCE = /\b(balance|money|purse|wallet|bank|funds|cash|coins)\b/i;
function balanceIn(text) {
  const t = tidy(text); if (!BALANCE.test(t) && !/^you (?:currently )?have\b/i.test(t)) return null;
  if (/\b(won|paid|sent|received|sold|bought|earned|baltop|top)\b/i.test(t)) return null;
  const l = amounts(t).filter(a => !a.other), m = l.find(a => a.money) || (l.length === 1 ? l[0] : null); return m ? m.n : null;
}

// ---- What the server itself says to one bot. Never what a player wrote.
function listen(bot) {
  const heard = [], fn = (text, position, _json, sender) => {
    if (position === "chat") return;
    if (sender && !/^[0-]+$/.test(String(sender))) return;   // a player wrote it, whatever it looks like
    const bar = position === "game_info";   // over the hotbar
    const t = tidy(text); if (!t || /^</.test(t) || /^\S+(?: \S+){0,3} ?[»:>] /.test(t) && Object.keys(bot.players || {}).some(n => n !== bot.username && t.slice(0, 60).includes(n))) return;
    heard.push({ at: Date.now(), t, bar }); if (heard.length > 60) heard.shift();
  };
  bot.on("messagestr", fn); return { since: at => heard.filter(h => h.at >= at && !h.bar).map(h => h.t), waits: at => longest(heard.filter(h => h.at >= at).map(h => h.t)), stop: () => bot.removeListener("messagestr", fn) };
}
const NO_SUCH = /unknown (or incomplete )?command|command (was )?not found|no such command|(do not|don'?t|no|insufficient|lack)\b.{0,24}\b(permissions?|access)\b|not (allowed|permitted) to (use|run|do|execute)/i;
const wait = ms => new Promise(r => setTimeout(r, ms));
// How long a line asks to wait before the next try, in ms, or null when it doesn't ask that. In any
// server's words: "again in 1 s", "Please wait 2.5 seconds", "cooldown: 0:04", "one more second".
const CUE = /\b(wait|slow(?:er)?|cool ?-?down|again|too (?:fast|quick(?:ly)?|soon|often)|remaining|left|another|more|before|spam\w*|warte\w*|erneut|espera\w*|patiente\w*|attend\w*)\b/i;
const UNIT = [[/^ms|^milli/i, 1], [/^h/i, 3600000], [/^m/i, 60000], [/^s/i, 1000]], COUNT = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function waitIn(text) {
  const t = tidy(text).replace(/\b(a|one|two|three|four|five|six|seven|eight|nine|ten)(?= (?:more )?(?:sec|min))/gi, w => COUNT[w.toLowerCase()]).replace(/(\d) more (?=sec|min)/gi, "$1 "); if (/teleport/i.test(t)) return null;
  const cue = CUE.test(tidy(text)); let ms = 0, any = false;
  for (const m of t.matchAll(/(?<![\w.,:])(\d+(?:[.,]\d+)?)\s?(ms|milliseconds?|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|sekunden?|sek|segundos?|seg|secondes?|s)(?![a-z0-9])/gi)) { ms += Number(m[1].replace(",", ".")) * UNIT.find(u => u[0].test(m[2]))[1]; any = true; }
  const clock = !any && /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/.exec(t); if (clock) { ms = (Number(clock[1]) * 60 + Number(clock[2])) * 1000; any = true; }
  if (any) return cue || ms <= 10000 && t.length < 30 ? Math.round(ms) : null; if (!cue || !/\b(wait|slow|cool ?-?down|too (?:fast|quick(?:ly)?|soon|often)|spam)/i.test(t)) return null;
  const bare = /(?:wait|down|for)\W{1,3}(\d{1,2})(?![\w.,]?\d)/i.exec(t); return bare ? Number(bare[1]) * 1000 : 3000;
}
// The longest of these, or null.
const longest = lines => lines.map(waitIn).filter(n => n !== null).reduce((a, b) => Math.max(a ?? 0, b), null);
const COMMANDS = ["/balance", "/bal", "/money"];
// Asks for the balance. first: the command that worked before. Resolves { n, command } or null.
async function askBalance(bot, ears, { first = null, waitMs = 5000, check = () => {} } = {}) {
  for (const command of [...new Set([first, ...(first ? [] : COMMANDS)].filter(Boolean))]) {
   for (let k = 0; k < 3; k++) {
    const at = Date.now(); let slow = null; bot.chat(command);
    for (const end = at + waitMs; Date.now() < end; await wait(50)) {
      check(); const l = ears.since(at), n = l.map(balanceIn).find(x => x !== null) ?? (l.length === 1 && l[0].length < 40 ? moneyIn(l[0]) : null);
      if (n !== null && n !== undefined) return { n, command }; if (l.some(t => NO_SUCH.test(t))) break; if ((slow = ears.waits?.(at) ?? null) !== null) break;
    }
    if (slow === null || slow > 10000) { await wait(600); break; } for (const end = Date.now() + slow + 1000; Date.now() < end;) { check(); await wait(100); }   // asked too soon: once more
   }
  }
  return null;
}
module.exports = { number, amounts, moneyIn, balanceIn, listen, askBalance, waitIn, NO_SUCH, OTHER_WORD };
