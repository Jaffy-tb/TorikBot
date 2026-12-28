"use strict";
// rc.98 (2026-12-27): a walk command typed into the dashboard's per-bot chat
// route went out as public game chat with coordinates in it. Every message a bot
// sends now passes here first: bot.chat and bot.whisper (before Mineflayer splits long text),
// the client's chat function, and, as the last backstop, the client's outgoing chat packets.
// Whatever plugin, page or API route it comes from, a message is dropped, never edited, when it is
//  - public chat, a command that shows its text to other players (/me, /say, /g, ...) or a
//    whisper (/msg, /tell, /w, /r, ...) to anyone who isn't a trusted player, with what looks
//    like coordinates: three numbers in a row, numbers labelled x/y/z, or any number of 5 or
//    more digits;
//  - any other command with three numbers in a row or numbers labelled x/y/z (command spy shows
//    commands to staff); amounts such as /pay name 150000 still go through;
//  - plain chat that starts like a TorikBot console command (goto, come, stop, say, ... and the
//    plugins' console commands): it was meant for the console, not the game chat.
// /login and /register are never looked at (they carry the password). A dropped message is
// logged as an error with its digits masked; core's own chat routes answer with the reason.
const CONSOLE = ["goto", "come", "stop", "halt", "status", "help", "say"];
const AUTH = new Set(["login", "l", "log", "register", "reg", "changepassword", "changepw", "captcha"]);
const WHISPER = new Set(["msg", "tell", "w", "whisper", "m", "t", "pm", "dm", "emsg", "etell", "ewhisper", "message", "privatemessage", "mail", "email"]);
const REPLY = new Set(["r", "reply", "er", "ereply"]);
const PUBLIC = new Set(["me", "say", "broadcast", "bc", "bcast", "ebc", "ebroadcast", "shout", "yell", "g", "global", "local", "ch", "channel",
  "chat", "party", "p", "pc", "partychat", "pchat", "gc", "guildchat", "guild", "tc", "teamchat", "teammsg", "tm", "ac", "adminchat", "a",
  "amsg", "sc", "staffchat", "helpop", "nick", "nickname", "report", "ticket", "ad", "advertise"]);
const PACKETS = new Set(["chat_message", "chat_command", "chat_command_signed", "chat"]);
const MARK = Symbol.for("torikbot.chatGuard");

let consoleWords = () => [];
function setConsoleWords(fn) { if (typeof fn === "function") consoleWords = fn; }

// Trusted players (the Trusted players plugin's table, our own bots included), read at most every 10 s.
let trustedCache = { at: -Infinity, set: new Set() };
function trustedNames() {
  if (Date.now() - trustedCache.at < 10000) return trustedCache.set;
  let set = new Set();
  try { set = new Set(require("../database/database").prepare("SELECT name FROM trusted_players").all().map(r => String(r.name).toLowerCase())); } catch {}
  trustedCache = { at: Date.now(), set };
  return set;
}

function normalize(text) {
  let s = String(text ?? "").replace(/\u00a7./g, "");                                  // colour codes
  s = s.replace(/[\u200b-\u200d\u2060-\u2064\ufeff\u00ad]/g, "");                        // zero-width characters
  s = s.replace(/[\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g, " ");      // other spaces
  s = s.replace(/[\uff10-\uff19]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)); // full-width digits
  s = s.replace(/[\u2212\u2010-\u2015\ufe63\uff0d]/g, "-");                              // minus and dash signs
  s = s.replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d.,])/g, m => m.replace(/,/g, ""));  // 1,500,000 -> 1500000
  return s;
}
const NUM = String.raw`[-+]?\d+(?:\.\d+)?`, SEP = String.raw`(?:\s*[,;/|:]\s*|\s+)`;
const TRIPLE = new RegExp(String.raw`(?<![A-Za-z_\d.])${NUM}${SEP}${NUM}${SEP}${NUM}(?!\d)`);
const LABEL = /(?<![a-z0-9_])([xyz])\s*[:=]?\s*[-+]?\d+/gi;
const BIG = /\d{5,}/;
// What in the text looks like coordinates ("" when nothing does). wide: text other players read.
function coordinates(text, wide) {
  const s = normalize(text);
  if (TRIPLE.test(s)) return "three numbers in a row";
  const axes = new Set(); for (const m of s.matchAll(LABEL)) axes.add(m[1].toLowerCase());
  if (axes.size >= 2) return "x/y/z numbers";
  if (wide && BIG.test(s)) return "a number of 5 or more digits";
  return "";
}

// null when the message may go; otherwise { reason }.
function verdict(message, { trusted = trustedNames, words = consoleWords } = {}) {
  const s = normalize(message).trim();
  if (!s) return null;
  if (s.startsWith("/")) {
    const parts = s.slice(1).trimStart().split(/\s+/), rest = parts.slice(1);
    const cmd = (parts[0] || "").toLowerCase().replace(/^[a-z0-9_.-]+:/, "");
    if (AUTH.has(cmd)) return null;
    if (WHISPER.has(cmd)) {
      const mail = cmd === "mail" || cmd === "email", to = mail ? (rest[0] === "send" ? rest[1] : rest[0]) : rest[0];
      if (to && trusted().has(String(to).toLowerCase())) return null;
      const c = coordinates(rest.slice(mail && rest[0] === "send" ? 2 : 1).join(" "), true);
      return c ? { reason: `a whisper to ${to || "a player"}, who isn't a trusted player, with what looks like coordinates (${c})` } : null;
    }
    if (REPLY.has(cmd)) { const c = coordinates(rest.join(" "), true); return c ? { reason: `a reply (it goes to whoever wrote last) with what looks like coordinates (${c})` } : null; }
    if (PUBLIC.has(cmd)) { const c = coordinates(rest.join(" "), true); return c ? { reason: `/${cmd}, which shows its text to other players, with what looks like coordinates (${c})` } : null; }
    const c = coordinates(rest.join(" "), false);
    return c ? { reason: `the command /${cmd} with what looks like coordinates (${c})` } : null;
  }
  const first = s.split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9_-]+$/, "");
  let console = CONSOLE.includes(first);
  if (!console) try { for (const w of words()) if (String(w).toLowerCase() === first) { console = true; break; } } catch {}
  if (console) return { reason: `plain chat that starts like the TorikBot console command "${first}" (meant for the console, not the game chat)` };
  const c = coordinates(s, true);
  return c ? { reason: `public chat with what looks like coordinates (${c})` } : null;
}

const mask = text => normalize(text).replace(/\d/g, "#").slice(0, 120);
// Who sent it: the first few callers outside the guard, Mineflayer and minecraft-protocol.
function callers() {
  const out = [];
  for (const l of String(new Error().stack || "").split("\n").slice(2)) {
    if (/chat-guard\.js|write-batch\.js|node_modules[\\/](mineflayer|minecraft-protocol)[\\/]|node:internal|\(native\)/.test(l)) continue;
    const m = /\(?((?:\/|[A-Za-z]:\\)[^():]+):(\d+):\d+\)?\s*$/.exec(l);
    if (m) out.push(`${m[1].replace(/^.*?[\\/](core|plugins|test)[\\/]/, "$1/")}:${m[2]}`);
    if (out.length === 3) break;
  }
  return out.join(" ← ") || "unknown";
}
const stats = { refused: 0, last: null };
function report(bot, log, v, message, via) {
  stats.refused++;
  const from = callers();
  stats.last = { at: new Date().toISOString(), bot: bot && bot.username, reason: v.reason, via, from };
  try { log("error", `Chat guard: refused ${v.reason}; not sent ("${mask(message)}", via ${via}, from ${from})`); } catch {}
}

// bot.chat and bot.whisper, once per bot (wrappers a plugin puts on top still end up here).
function wrapChat(bot, log) {
  if (!bot || bot.__torikChatGuard || typeof bot.chat !== "function") return false;
  const chat = bot.chat;
  bot.chat = function guardedChat(message, ...rest) {
    const text = typeof message === "number" ? String(message) : message;
    const v = typeof text === "string" ? verdict(text) : null;
    if (v) { report(bot, log, v, text, "bot.chat"); return; }
    return chat.call(this, message, ...rest);
  };
  if (typeof bot.whisper === "function") {
    const whisper = bot.whisper;
    bot.whisper = function guardedWhisper(username, message, ...rest) {
      const text = `/tell ${username} ${message}`;
      const v = verdict(text);
      if (v) { report(bot, log, v, text, "bot.whisper"); return; }
      return whisper.call(this, username, message, ...rest);
    };
  }
  bot.__torikChatGuard = true;
  return true;
}
// The client: its chat function (minecraft-protocol attaches it at login) and its packet writes.
function wrapClient(bot, log) {
  const client = bot && bot._client;
  if (!client) return false;
  let done = false;
  if (typeof client.chat === "function" && !client.chat[MARK]) {
    const chat = client.chat;
    const guarded = function guardedClientChat(message, ...rest) {
      const v = typeof message === "string" ? verdict(message) : null;
      if (v) { report(bot, log, v, message, "client.chat"); return; }
      return chat.call(this, message, ...rest);
    };
    guarded[MARK] = true; client.chat = guarded; done = true;
  }
  if (typeof client.write === "function" && !client.write[MARK]) {
    const write = client.write;
    const guarded = function guardedWrite(name, params, ...rest) {
      if (PACKETS.has(name) && params) {
        const text = name === "chat_message" || name === "chat" ? String(params.message ?? "") : `/${params.command ?? ""}`;
        const v = verdict(text);
        if (v) { report(bot, log, v, text, `${name} packet`); return; }
      }
      return write.call(this, name, params, ...rest);
    };
    guarded[MARK] = true; client.write = guarded; done = true;
  }
  return done;
}
// Right after createBot: the packet backstop at once; bot.chat, bot.whisper and client.chat as
// soon as they exist (Mineflayer's plugins load at inject_allowed, minecraft-protocol attaches
// client.chat at login), checked again at login and spawn.
function install(bot, { log = () => {} } = {}) {
  wrapClient(bot, log);
  wrapChat(bot, log);
  if (bot && typeof bot.once === "function") for (const ev of ["inject_allowed", "login", "spawn"]) bot.once(ev, () => { wrapClient(bot, log); wrapChat(bot, log); });
  return bot;
}
// For core's own chat routes: refused with the reason instead of dropped quietly.
function assertAllowed(message, log, bot) {
  const v = verdict(message);
  if (!v) return;
  const name = bot && bot.username ? `[${bot.username}] ` : "";
  report(bot, log || ((level, text) => { try { require("../utils/logger").log(level, name + text); } catch {} }), v, message, "dashboard");
  throw Object.assign(new Error(`Not sent: ${v.reason}. Commands for the bot go in its console (goto, come, stop), not the game chat.`), { status: 400, code: "CHAT_GUARD" });
}
const _resetTrusted = () => { trustedCache = { at: -Infinity, set: new Set() }; };
module.exports = { install, verdict, coordinates, normalize, assertAllowed, setConsoleWords, stats, _resetTrusted, _wrapChat: wrapChat, _wrapClient: wrapClient };
