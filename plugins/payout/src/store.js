const DEFAULTS = {
  recipient: "",
  balanceCommand: "/bal",
  // What the server says after /bal. {amount} marks the number.
  balanceMessages: ["Balance: {amount}", "Your balance is {amount}", "You have {amount}", "Money: {amount}"],
  payCommand: "/pay {player} {amount}",
  keep: 0,
  minimum: 1,
  wholeNumbers: true,
  scheduleHours: 0,      // 0 = only when you press the button
  replyTimeoutSeconds: 5
};
const NAME = /^[A-Za-z0-9_]{1,16}$/;
function create(db) {
  const get = k => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "null"); } catch { return null; } };
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
  const config = () => ({ ...DEFAULTS, ...(get("payout_config") || {}) });
  function setConfig(input = {}) {
    const next = config();
    if (input.recipient !== undefined) {
      const v = String(input.recipient).trim();
      if (v && !NAME.test(v)) throw new Error("Enter a Minecraft username: 1 to 16 letters, numbers or underscores.");
      next.recipient = v;
    }
    for (const k of ["balanceCommand", "payCommand"]) if (input[k] !== undefined) {
      const v = String(input[k]).trim();
      if (!v.startsWith("/") || v.length > 100) throw new Error("Commands must start with /.");
      if (k === "payCommand" && (!v.includes("{player}") || !v.includes("{amount}"))) throw new Error("The pay command needs {player} and {amount}, like /pay {player} {amount}.");
      next[k] = v;
    }
    if (input.balanceMessages !== undefined) {
      const lines = [].concat(input.balanceMessages).map(s => String(s).trim()).filter(Boolean);
      if (!lines.length || lines.some(l => !l.includes("{amount}") || l.length > 200)) throw new Error("Each balance message needs {amount} where the number goes.");
      next.balanceMessages = lines.slice(0, 10);
    }
    const num = (k, lo, hi) => { if (input[k] !== undefined) { const n = Number(input[k]); if (!Number.isFinite(n)) throw new Error(`${k} must be a number`); next[k] = Math.max(lo, Math.min(hi, n)); } };
    num("keep", 0, 1e15); num("minimum", 0, 1e15); num("scheduleHours", 0, 168); num("replyTimeoutSeconds", 2, 30);
    if (input.wholeNumbers !== undefined) next.wholeNumbers = !!input.wholeNumbers;
    put("payout_config", next);
    return next;
  }
  const state = () => get("payout_state") || {};
  const setState = patch => { const s = { ...state(), ...patch }; put("payout_state", s); return s; };
  return { config, setConfig, state, setState };
}
module.exports = { create, DEFAULTS, NAME };
