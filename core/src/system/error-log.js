// Recent errors and warnings, kept in memory for the dashboard's Errors page.
// Every entry is tagged with the plugin and the bot it came from (when known),
// so the page can show and copy just one bot's or one plugin's errors.
//
// Sources: logger warn/error lines (plugins' ctx.log is tagged with the plugin
// name by the plugin host), console.error/console.warn (with the stack's plugin
// folder), bot state errors not already logged, and plugin console alerts.
const util = require("util");

const MAX = 600;
const MERGE_WINDOW = 10 * 60 * 1000;
let entries = [];            // newest first
let seq = 0;
const listeners = new Set();
let resolveBots = () => [];
let pluginNames = new Set();
let taskInfo = () => null;
let storageBotId = () => null;

function configure(opts = {}) {
  if (opts.bots) resolveBots = opts.bots;
  if (opts.plugins) pluginNames = new Set(opts.plugins);
  if (opts.taskInfo) taskInfo = opts.taskInfo;
  if (opts.storageBotId) storageBotId = opts.storageBotId;
}
const onEntry = fn => { listeners.add(fn); return () => listeners.delete(fn); };

function findBot(token) {
  if (token == null || token === "") return null;
  const t = String(token).toLowerCase();
  for (const b of resolveBots() || []) {
    if (String(b.id) === t || String(b.name || "").toLowerCase() === t || String(b.username || "").toLowerCase() === t) return b;
  }
  return null;
}

// Reads leading "[tag] [tag] " prefixes: plugin names and bot names.
function tagsFrom(message) {
  const out = { plugin: null, bot: null };
  const re = /^\s*\[([^\]\n]{1,40})\]\s*/;
  let rest = String(message || ""), m, guard = 0;
  while ((m = re.exec(rest)) && guard++ < 4) {
    const tok = m[1].trim();
    if (!out.plugin && pluginNames.has(tok)) out.plugin = tok;
    else if (!out.bot) { const b = findBot(tok); if (b) out.bot = b; }
    rest = rest.slice(m[0].length);
  }
  return out;
}

function pluginFromStack(text) {
  const m = /[\\/]plugins[\\/]([^\\/\s]+)[\\/]/.exec(String(text || ""));
  return m ? m[1] : null;
}

function botFromDetails(d) {
  if (!d || typeof d !== "object") return null;
  for (const k of ["botId", "bot_id", "bot", "botName", "username"]) {
    if (d[k] != null && typeof d[k] !== "object") { const b = findBot(d[k]); if (b) return b; }
  }
  return null;
}

function detailText(details) {
  if (details == null) return "";
  if (typeof details === "string") return details;
  try { const one = JSON.stringify(details); return one.length > 160 ? JSON.stringify(details, null, 2) : one; } catch { return String(details); }
}

let far = null;   // in a thread with a group of bots (threads/group.js): the main program keeps the list
function add({ level = "error", message, details = null, plugin = null, bot = null, source = "log", away = false }) {
  away = away || level === "error" && require("../bot/waiting-world").about({ message, details, bot });   // rc.157
  if (far) { const id = bot && typeof bot === "object" ? bot.id : bot; far({ level, message: String(message ?? ""), details: typeof details === "string" ? details : detailText(details), plugin, bot: id ?? null, source, away }); return null; }
  const { hide } = require("./secret-places");   // rc.125
  message = hide(String(message ?? "")).slice(0, 4000); details = typeof details === "string" ? hide(details) : require("./secret-places").hideDetails(details);
  if (!message) return null;
  const tags = tagsFrom(message);
  plugin = plugin || tags.plugin || null;
  let b = bot != null ? (typeof bot === "object" ? bot : findBot(bot)) : null;
  b = b || tags.bot || botFromDetails(details);
  const t = /^Task #(\d+) failed/.exec(message);
  if (t) {
    const info = taskInfo(Number(t[1]));
    if (info) { plugin = plugin || info.plugin || null; b = b || findBot(info.botId) || null; if (info.type && !message.includes(`(${info.type})`)) message += ` (${info.type})`; }
    if (!b) b = findBot(storageBotId());
  }
  const detailsText = detailText(details).slice(0, 8000);
  const now = Date.now();
  const botId = b ? b.id : null, botName = b ? (b.name || b.username || `Bot ${b.id}`) : null;
  // Same line again soon: count it instead of filling the list.
  const same = entries.findIndex((e, i) => i < 40 && e.message === message && e.level === level && e.plugin === plugin && e.botId === botId && now - e.lastMs < MERGE_WINDOW);
  let entry;
  if (same >= 0) {
    entry = entries[same];
    entries.splice(same, 1);
    entry.count++; entry.lastMs = now; entry.last = new Date(now).toISOString();
    if (detailsText) entry.details = detailsText;
  } else {
    entry = { id: ++seq, level, message, details: detailsText, plugin, botId, botName, source, count: 1, first: new Date(now).toISOString(), last: new Date(now).toISOString(), lastMs: now };
  }
  entry.away = away;   // the bot was in the server's waiting world: not reported
  entries.unshift(entry);
  if (entries.length > MAX) entries.length = MAX;
  for (const fn of listeners) { try { fn(entry); } catch {} }
  return entry;
}

// True when a recent entry for that bot already says this text (avoids a
// second copy of a bot error that was logged as well as put in its state).
function recentlySaid(botId, text, ms = 60000) {
  const now = Date.now();
  return entries.some((e, i) => i < 60 && now - e.lastMs < ms && (botId == null || e.botId === botId) && (e.message.includes(text) || e.details.includes(text)));
}

function list({ bot, plugin, level, since, limit = 300 } = {}) {
  let out = entries;
  if (bot === "none") out = out.filter(e => e.botId == null);
  else if (bot != null && bot !== "") out = out.filter(e => String(e.botId) === String(bot));
  if (plugin === "core") out = out.filter(e => !e.plugin);
  else if (plugin) out = out.filter(e => e.plugin === plugin);
  if (level === "error") out = out.filter(e => e.level === "error");
  if (since) out = out.filter(e => e.lastMs > Number(since));
  return out.slice(0, Math.max(1, Math.min(MAX, Number(limit) || 300)));
}

function clear({ bot, plugin } = {}) {
  const before = entries.length;
  if (bot == null && !plugin) entries = [];
  else entries = entries.filter(e => !((bot == null || bot === "" || String(e.botId) === String(bot)) && (!plugin || (plugin === "core" ? !e.plugin : e.plugin === plugin))));
  return before - entries.length;
}

// console.error / console.warn from anywhere (plugins included). Lines the
// logger prints itself ("[error] ...") are skipped: they arrive from the logger.
let consoleHooked = false;
function hookConsole() {
  if (consoleHooked) return;
  consoleHooked = true;
  let inside = false;
  for (const name of ["error", "warn"]) {
    const orig = console[name].bind(console);
    console[name] = (...args) => {
      orig(...args);
      if (inside) return;
      inside = true;
      try {
        const first = typeof args[0] === "string" ? args[0] : "";
        if (/^\[(error|warn)\] /.test(first)) return;
        const text = util.format(...args);
        const stack = args.map(a => (a && a.stack) || "").join("\n") || new Error().stack.split("\n").slice(2, 10).join("\n");
        const [head, ...more] = text.split("\n");
        add({ level: name === "error" && !/^\(node:\d+\) \w*Warning/.test(head) ? "error" : "warn", message: head, details: more.join("\n") || null, plugin: pluginFromStack(text) || pluginFromStack(stack), source: "console" });
      } catch {} finally { inside = false; }
    };
  }
}

module.exports = { sendTo: fn => { far = fn; }, configure, add, list, clear, onEntry, recentlySaid, hookConsole, tagsFrom, _reset: () => { entries = []; seq = 0; } };
