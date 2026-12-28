// Reading money amounts out of server messages.
const SUFFIX = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
const AMOUNT = String.raw`[$€£]?\s*-?\d[\d,]*(?:\.\d+)?\s*[kmbtKMBT]?(?![A-Za-z])`;
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// "$1,234.56" -> 1234.56, "1.2k" -> 1200, "3M" -> 3000000. null if it isn't a number.
function parseAmount(text) {
  const m = /^[$€£]?\s*(-?\d[\d,]*(?:\.\d+)?)\s*([kmbt])?$/i.exec(String(text).trim());
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, "")) * (m[2] ? SUFFIX[m[2].toLowerCase()] : 1);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
// "Balance: {amount}" -> regex with the amount captured.
const compile = templates => templates.map(t => new RegExp(escapeRe(t).replace(escapeRe("{amount}"), `(${AMOUNT})`), "i"));
function findBalance(message, templates) {
  for (const re of compile(templates)) {
    const m = re.exec(message);
    if (m) { const n = parseAmount(m[1]); if (n != null) return { amount: n, raw: m[1].trim(), approximate: /[kmbt]\s*$/i.test(m[1]) }; }
  }
  return null;
}
// What to pay: balance minus what to keep, rounded down (whole numbers or cents).
function payable(balance, { keep = 0, whole = true, min = 1 } = {}) {
  let n = Math.max(0, balance - keep);
  n = whole ? Math.floor(n) : Math.floor(n * 100) / 100;
  return n >= min ? n : 0;
}
const formatForCommand = n => Number.isInteger(n) ? String(n) : n.toFixed(2);
module.exports = { parseAmount, findBalance, payable, formatForCommand, compile };
